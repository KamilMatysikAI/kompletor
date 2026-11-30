// Uzupełnienie `Order.currency` po wydaniu. Migracja 20261201110000 uzupełnia kolumnę raz,
// a stary worker albo stary panel działający jeszcze chwilę po migracji może przyjąć zamówienie w walucie obcej bez
// kolumny (stary klient Prismy nie zna pola = domyślne PLN). Ten krok, uruchomiony, gdy panel i worker są już na nowym
// kodzie, wyrównuje kolumnę do dawnej reguły odczytu na żywo: waluta własnej kopii zamówienia kanału, a paczka
// dodatkowa bez własnej kopii — waluta kopii zamówienia głównego (numer bez końcowego `#dosle-n`/`#paczka-n`).
// Zamówienia bez żadnej kopii (ręczne, z API) zostają, jak są: tam kolumna jest jedynym źródłem waluty.
//
// Klient firmy (RLS): każda firma osobno. Powtórka nic nie zmienia. Każde zamówienie osobno, w swojej transakcji z
// blokadą zamówienia; błąd jednego nie zatrzymuje reszty. Wpis w historii i alert po dokumencie: lib/rdzen/zmiana-waluty.ts.
import type { PrismaClient } from '@prisma/client'
import { organizationIdOf } from '../db'
import { advisoryLock, orderLockKey, runTx } from './stan'
import { zmienWaluteZamowienia } from './zmiana-waluty'

/** Zamówienie, którego kolumna waluty różni się od dawnej reguły (kopia zamówienia kanału). */
export interface RozjazdWaluty {
  id: string
  channel: string
  channelAccountId: string
  externalId: string
  /** waluta w kolumnie */
  obecna: string
  /** waluta wg dawnej reguły (kopia kanału) */
  regula: string
}

/**
 * Zapytanie kontrolne (tylko odczyt): zamówienia firmy klienta, w których `Order.currency` ≠ dawna reguła. Ta sama reguła
 * i normalizacja co migracja 20261201110000 i dawny odczyt na żywo; po kroku uzupełnienia ma dać 0 wierszy. Wersja SQL
 * dla psql (wszystkie firmy naraz, rola właściciela) prowadzi operator wydania poza repozytorium.
 */
export async function rozjazdyWaluty(db: PrismaClient): Promise<RozjazdWaluty[]> {
  return db.$queryRaw<RozjazdWaluty[]>`
    WITH k AS (
      SELECT "organizationId", "channel", "channelAccountId", "externalId", coalesce(nullif(upper(btrim("currency")), ''), 'PLN') AS waluta
      FROM "ChannelOrderSnapshot"
    )
    SELECT o.id, o."channel"::text AS "channel", o."channelAccountId", o."externalId", o."currency" AS obecna, coalesce(w.waluta, g.waluta) AS regula
    FROM "Order" o
    LEFT JOIN k w ON w."organizationId" = o."organizationId" AND w."channel" = o."channel" AND w."channelAccountId" = o."channelAccountId" AND w."externalId" = o."externalId"
    LEFT JOIN k g ON w."externalId" IS NULL AND o."externalId" ~ '(#(dosle|paczka)-[0-9]+)+$'
      AND g."organizationId" = o."organizationId" AND g."channel" = o."channel" AND g."channelAccountId" = o."channelAccountId"
      AND g."externalId" = regexp_replace(o."externalId", '(#(dosle|paczka)-[0-9]+)+$', '')
    WHERE coalesce(w.waluta, g.waluta) IS NOT NULL AND coalesce(w.waluta, g.waluta) <> o."currency"
    ORDER BY o."externalId", o.id`
}

export interface WynikUzupelnienia {
  /** zamówienia z rozjazdem przed krokiem */
  doPoprawy: RozjazdWaluty[]
  poprawione: number
  /** alerty dla biura (dokument sprzedaży albo wpłata w starej walucie) */
  alerty: number
  bledy: { id: string; externalId: string; blad: string }[]
}

/** Na sucho: sama lista. Z zapisem: każde zamówienie osobno (bez paczek: każdy wiersz ma własną regułę i własny wpis). */
export async function uzupelnijWalute(db: PrismaClient, o: { naSucho: boolean; actorId?: string }): Promise<WynikUzupelnienia> {
  const organizationId = organizationIdOf(db)
  const doPoprawy = await rozjazdyWaluty(db)
  const wynik: WynikUzupelnienia = { doPoprawy, poprawione: 0, alerty: 0, bledy: [] }
  if (o.naSucho) return wynik
  for (const r of doPoprawy) {
    try {
      const w = await runTx(db, async (tx) => {
        await advisoryLock(tx, orderLockKey({ organizationId, channel: r.channel, channelAccountId: r.channelAccountId, externalId: r.externalId }))
        return zmienWaluteZamowienia(tx, r.id, r.regula, { actorId: o.actorId ?? 'system:uzupelnienie-waluty', zrodlo: 'uzupelnienie', zPaczkami: false })
      })
      if (w.zmienione) wynik.poprawione++
      if (w.alert) wynik.alerty++
    } catch (e) {
      wynik.bledy.push({ id: r.id, externalId: r.externalId, blad: (e instanceof Error ? e.message : String(e)).slice(0, 300) })
    }
  }
  return wynik
}
