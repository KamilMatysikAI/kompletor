// Uzupełnienie skrótów loginu i numeru konta kupującego w kanale (`OrderCustomer.buyerLoginHash`, `buyerIdHash`)
// w rekordach zapisanych przed ich wprowadzeniem: `npm run klienci -- konta --firma <slug>` (albo `--wszystkie-firmy`).
// Domyślnie na sucho: odszyfrowuje i liczy, ile rekordów ma login albo numer, nic nie zapisuje; `--zapisz` zapisuje.
// Partiami po identyfikatorze, każdy rekord odszyfrowany raz; zapis warunkowy (ten sam `updatedAt` i pole dalej puste),
// więc równoległy nowszy zapis nie zostanie cofnięty, a powtórka pomija rekordy już policzone (idempotentnie). Numer
// konta (Allegro `buyer.id`) mają tylko rekordy zapisane po zmianie adaptera: starsze dostaną go przy odświeżeniu
// z kanału, tu zostaje pusty. Błąd jednego rekordu = licznik i numer zamówienia w logu, bez danych; przebieg idzie
// dalej. Wynik to same liczby.
import type { PrismaClient } from '@prisma/client'
import { organizationIdOf } from '../db'
import type { Env } from '../sekrety'
import { BrakKluczaSkrotow, kluczSkrotowZEnv, skrotyKonta } from './skroty'
import { kluczeKlientowZEnv, odszyfrujKlienta } from './szyfr'

export interface WynikUzupelnieniaKont {
  zapis: boolean
  /** rekordy przejrzane w tym przebiegu */
  przejrzane: number
  /** z loginem / z numerem konta (na sucho: ile by dostało skrót) */
  zLoginem: number
  zNumerem: number
  /** zapisane (na sucho 0) */
  uzupelnione: number
  /** zmienione w trakcie (nowszy zapis policzył pole sam) */
  pominiete: number
  bledy: number
  /** rekordy z danymi wciąż bez policzonych skrótów (na sucho: wszystkie nieprzeliczone) */
  pozostale: number
}

export async function uzupelnijSkrotyKont(db: PrismaClient, env: Env, o: { zapisz?: boolean; partia?: number; limit?: number } = {}): Promise<WynikUzupelnieniaKont> {
  const ring = kluczeKlientowZEnv(env)
  const key = kluczSkrotowZEnv(env)
  if (!key) throw new BrakKluczaSkrotow()
  const organizationId = organizationIdOf(db)
  const zapis = o.zapisz === true
  const partia = Math.max(1, Math.min(o.partia ?? 200, 1000))
  const limit = o.limit && o.limit > 0 ? o.limit : Number.POSITIVE_INFINITY
  const w: WynikUzupelnieniaKont = { zapis, przejrzane: 0, zLoginem: 0, zNumerem: 0, uzupelnione: 0, pominiete: 0, bledy: 0, pozostale: 0 }
  let po: string | undefined
  while (w.przejrzane < limit) {
    const rows = await db.orderCustomer.findMany({
      where: { purgedAt: null, buyerLoginHash: null, ...(po ? { id: { gt: po } } : {}) },
      orderBy: { id: 'asc' },
      take: Math.min(partia, limit - w.przejrzane),
      select: { id: true, orderId: true, ciphertext: true, iv: true, authTag: true, keyVersion: true, updatedAt: true },
    })
    if (!rows.length) break
    po = rows.at(-1)!.id
    w.przejrzane += rows.length
    for (const r of rows) {
      try {
        const s = skrotyKonta(key, organizationId, odszyfrujKlienta(ring, organizationId, r.orderId, r))
        if (s.buyerLoginHash) w.zLoginem++
        if (s.buyerIdHash) w.zNumerem++
        if (!zapis) continue
        // `updatedAt` bez zmian: skrót to pole pochodne, nie zmiana danych klienta (wersja rekordu `revision:updatedAt`
        // porównywana przy rezerwacji przesyłki nie może się od tego przesunąć)
        const u = await db.orderCustomer.updateMany({ where: { id: r.id, updatedAt: r.updatedAt, buyerLoginHash: null, purgedAt: null }, data: { ...s, updatedAt: r.updatedAt } })
        if (u.count) w.uzupelnione++
        else w.pominiete++
      } catch (e) {
        w.bledy++
        console.warn(`[klienci] skróty konta nie zostały policzone: zamówienie ${r.orderId}, ${e instanceof Error ? e.name : 'nieznany'}`)
      }
    }
  }
  w.pozostale = await db.orderCustomer.count({ where: { purgedAt: null, buyerLoginHash: null } })
  return w
}
