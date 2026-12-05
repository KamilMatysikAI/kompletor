// Faktura z programu wbudowanego (KSeF albo wystawiona poza KSeF) do korekty: po wystawieniu doszedł brak rozliczony
// pieniędzmi (zwrot wpłaty albo mniejsze pobranie) albo zamówienie anulowano, a korekty z numerem jeszcze nie ma.
// Zwykły przypadek przy momencie „po opłaceniu”: faktura obejmuje całe zamówienie, a brak wychodzi przy pakowaniu
// (przedsprzedaż: anulowanie przed wysyłką). Korekta przy zwrocie powstaje tylko z przyjętego zwrotu towaru, więc tu
// Kompletor jej sam nie wystawi: znacznik na liście faktur i karcie zamówienia oraz alert dla biura, bez danych klienta.
import type { PrismaClient } from '@prisma/client'
import { BRAKI_POZA_DOKUMENTEM } from '../dokumenty/pozycje'
import { alert } from '../rdzen/stan'

export interface FakturaDoKorekty {
  id: string
  orderId: string
  numer: string
  /** ANULOWANE = zamówienie anulowane po wystawieniu; BRAK = brak z rozliczeniem po wystawieniu. */
  powod: 'ANULOWANE' | 'BRAK'
}

/** Tekst znacznika (lista, karta, alert): bez kwot i danych klienta. */
export function opisDoKorekty(f: Pick<FakturaDoKorekty, 'powod'>): string {
  return f.powod === 'ANULOWANE'
    ? 'Zamówienie anulowano po wystawieniu faktury: wystaw korektę (faktura obejmuje towar, który nie wyjdzie).'
    : 'Po wystawieniu faktury doszedł brak rozliczony zwrotem pieniędzy albo mniejszym pobraniem: wystaw korektę.'
}

/**
 * Faktury (nie korekty) z numerem, wystawione (przyjęte w KSeF albo poza KSeF), których zamówienie po wystawieniu
 * anulowano albo dostało brak z rozliczeniem, bez korekty z numerem. `ids` = tylko te wiersze (lista, karta).
 */
export async function fakturyDoKorekty(db: PrismaClient, o: { ids?: string[]; limit?: number } = {}): Promise<FakturaDoKorekty[]> {
  if (o.ids && !o.ids.length) return []
  const braki = [...BRAKI_POZA_DOKUMENTEM] as string[]
  const rows = await db.$queryRaw<{ id: string; orderId: string; numer: string; anulowane: boolean }[]>`
    SELECT d.id, d."orderId", d.numer, (z.status::text = 'ANULOWANE') AS anulowane
    FROM "KsefInvoiceDraft" d JOIN "Order" z ON z.id = d."orderId"
    WHERE d.rodzaj = 'VAT' AND d."returnId" = '' AND d.numer IS NOT NULL
      AND d.status IN ('PRZYJETA', 'WYSTAWIONA_POZA_KSEF')
      AND (${!o.ids}::boolean OR d.id = ANY(${o.ids ?? []}::text[]))
      AND NOT EXISTS (SELECT 1 FROM "KsefInvoiceDraft" k WHERE k."orderId" = d."orderId" AND k.rodzaj = 'KOR' AND k.numer IS NOT NULL)
      AND (
        z.status::text = 'ANULOWANE'
        OR EXISTS (
          SELECT 1 FROM "Shortage" s
          WHERE s."orderId" = d."orderId" AND s.state::text = ANY(${braki}::text[])
            AND COALESCE(s."resolvedAt", s."createdAt") > COALESCE(d."wytworzonaAt", d."przyjetaAt", d."updatedAt")
        )
      )
    ORDER BY d."updatedAt" ASC, d.id ASC
    LIMIT ${o.limit ?? 500}`
  return rows.map((r) => ({ id: r.id, orderId: r.orderId, numer: r.numer, powod: r.anulowane ? 'ANULOWANE' : 'BRAK' }))
}

/** Alert dla biura raz na fakturę (deduplikacja po wierszu). Wynik = liczba nowych alertów. */
export async function alertyFakturDoKorekty(db: PrismaClient, limit = 200): Promise<number> {
  let nowe = 0
  for (const f of await fakturyDoKorekty(db, { limit })) {
    if (await alert(db, 'FAKTURA_DO_KOREKTY', f.orderId, `Faktura ${f.numer}: ${opisDoKorekty(f)}`, `faktura-ksef-do-korekty:${f.id}`)) nowe++
  }
  return nowe
}
