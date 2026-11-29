// Uzupełnienie pola szukania po imieniu, nazwisku i firmie (`OrderCustomer.searchName`) w rekordach zapisanych przed
// jego wprowadzeniem: `npm run klienci -- nazwy --firma <slug>` (albo `--wszystkie-firmy`). Partiami po identyfikatorze,
// każdy rekord odszyfrowany raz; zapis warunkowy (ten sam `updatedAt` i pole dalej puste), więc równoległy nowszy zapis
// nie zostanie cofnięty, a powtórka polecenia pomija rekordy już policzone (idempotentnie). Błąd jednego rekordu
// (uszkodzony szyfrogram, brak wersji klucza) = licznik i numer zamówienia w logu, bez danych; przebieg idzie dalej.
// Wynik to same liczby.
import type { PrismaClient } from '@prisma/client'
import { organizationIdOf } from '../db'
import type { Env } from '../sekrety'
import { nazwaDoSzukania } from './nazwa-szukania'
import { kluczeKlientowZEnv, odszyfrujKlienta } from './szyfr'

export interface WynikUzupelnieniaNazw {
  uzupelnione: number
  /** zmienione w trakcie (nowszy zapis policzył pole sam) */
  pominiete: number
  bledy: number
  /** rekordy z danymi wciąż bez pola (po pełnym przebiegu bez błędów 0) */
  pozostale: number
}

export async function uzupelnijNazwyDoSzukania(db: PrismaClient, env: Env, o: { partia?: number; limit?: number } = {}): Promise<WynikUzupelnieniaNazw> {
  const ring = kluczeKlientowZEnv(env)
  const organizationId = organizationIdOf(db)
  const partia = Math.max(1, Math.min(o.partia ?? 200, 1000))
  const limit = o.limit && o.limit > 0 ? o.limit : Number.POSITIVE_INFINITY
  let po: string | undefined
  let przejrzane = 0
  let uzupelnione = 0
  let pominiete = 0
  let bledy = 0
  while (przejrzane < limit) {
    const rows = await db.orderCustomer.findMany({
      where: { purgedAt: null, searchName: null, ...(po ? { id: { gt: po } } : {}) },
      orderBy: { id: 'asc' },
      take: Math.min(partia, limit - przejrzane),
      select: { id: true, orderId: true, ciphertext: true, iv: true, authTag: true, keyVersion: true, updatedAt: true },
    })
    if (!rows.length) break
    po = rows.at(-1)!.id
    przejrzane += rows.length
    for (const r of rows) {
      try {
        const searchName = nazwaDoSzukania(odszyfrujKlienta(ring, organizationId, r.orderId, r))
        // `updatedAt` zostaje bez zmian: uzupełnienie pola pochodnego nie jest zmianą danych klienta (wersja rekordu
        // `revision:updatedAt` porównywana przy rezerwacji przesyłki nie może się od tego przesunąć)
        const u = await db.orderCustomer.updateMany({ where: { id: r.id, updatedAt: r.updatedAt, searchName: null, purgedAt: null }, data: { searchName, updatedAt: r.updatedAt } })
        if (u.count) uzupelnione++
        else pominiete++
      } catch (e) {
        bledy++
        console.warn(`[klienci] pole szukania nie zostało uzupełnione: zamówienie ${r.orderId}, ${e instanceof Error ? e.name : 'nieznany'}`)
      }
    }
  }
  const pozostale = await db.orderCustomer.count({ where: { purgedAt: null, searchName: null } })
  return { uzupelnione, pominiete, bledy, pozostale }
}
