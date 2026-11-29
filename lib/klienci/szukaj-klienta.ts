// Zamówienia klienta z jednej frazy, wspólne dla listy zamówień (pole „Szukaj”) i listy faktur (filtr „Nabywca”):
//  - pełny e-mail, telefon albo NIP → skróty HMAC (`emailHash`/`phoneHash`/`nipHash`), bez odszyfrowania;
//  - fragment imienia, nazwiska albo nazwy firmy (także środek słowa, bez wielkości liter i polskich znaków) → jawne
//    pole `searchName` z indeksem trygramów (lib/klienci/nazwa-szukania.ts), każde słowo frazy musi wystąpić.
// Wynik to suma obu, od najnowszych zamówień, najwyżej `limit` (z flagą obcięcia). Wymaga `klienci.dane` (sprawdzane
// tutaj). Do przeglądarki wracają tylko identyfikatory zamówień; lista pokazuje tyle danych, ile dana rola widzi dziś.
// Dziennik podglądów: jeden wpis `cel: WYSZUKIWANIE` z liczbą trafień, bez frazy — zawsze przy pełnej wartości
// (jak dotąd), a przy samym szukaniu po nazwie tylko wtedy, gdy coś znaleziono (nazwa produktu czy numer, który nie
// trafia w żadnego klienta, nie pisze wpisu przy każdym odświeżeniu listy).
import type { Prisma, PrismaClient } from '@prisma/client'
import { organizationIdOf } from '../db'
import type { Env } from '../sekrety'
import { slowaFrazy } from './nazwa-szukania'
import { PODGLAD_AUDIT, uprawnieniaOsoby } from './odczyt'
import { kluczSkrotowZEnv, odczytaniaFrazy, skrot } from './skroty'

/** Najwięcej zamówień jednego wyszukania (najnowsze). */
export const ZAMOWIEN_KLIENTA_MAX = 500

export type WynikSzukaniaKlienta =
  | { stan: 'OK'; orderIds: string[]; obciete: boolean; poNazwie: boolean; rodzaje: ('email' | 'telefon' | 'nip')[] }
  | { stan: 'INNA_FRAZA' }
  | { stan: 'BEZ_UPRAWNIEN' }
  | { stan: 'BRAK_KLUCZA' }

export async function zamowieniaKlienta(db: PrismaClient, fraza: string, o: { actorId: string; env?: Env; limit?: number }): Promise<WynikSzukaniaKlienta> {
  const p = await uprawnieniaOsoby(db, o.actorId)
  if (!p.has('klienci.dane')) return { stan: 'BEZ_UPRAWNIEN' }
  const f = String(fraza ?? '').slice(0, 120)
  const slowa = slowaFrazy(f)
  const odczytania = odczytaniaFrazy(f)
  if (!odczytania.length && !slowa.length) return { stan: 'INNA_FRAZA' }
  const key = kluczSkrotowZEnv(o.env ?? process.env)
  if (!key) {
    // bez klucza skrótów zostaje samo szukanie po nazwie (jawne pole nie potrzebuje klucza); fraza będąca pełnym
    // e-mailem, telefonem albo NIP-em dostaje komunikat o kluczu zamiast pustego wyniku
    if (odczytania.length) return { stan: 'BRAK_KLUCZA' }
  }
  const org = organizationIdOf(db)
  const pole = { email: 'emailHash', telefon: 'phoneHash', nip: 'nipHash' } as const
  const warunki: Prisma.OrderCustomerWhereInput[] = odczytania.map((x) => ({ [pole[x.rodzaj]]: skrot(key!, org, x.rodzaj, x.wartosc)! }))
  if (slowa.length) warunki.push({ AND: slowa.map((s) => ({ searchName: { contains: s } })) })
  const limit = Math.max(1, Math.min(o.limit ?? 200, ZAMOWIEN_KLIENTA_MAX))
  const rows = await db.orderCustomer.findMany({
    where: { purgedAt: null, OR: warunki },
    orderBy: [{ order: { createdAtChannel: 'desc' } }, { orderId: 'desc' }],
    take: limit + 1,
    select: { orderId: true },
  })
  const obciete = rows.length > limit
  const orderIds = rows.slice(0, limit).map((r) => r.orderId)
  if (odczytania.length || orderIds.length) {
    await db.auditLog.create({ data: { entity: PODGLAD_AUDIT, entityId: 'wyszukiwanie', actorId: o.actorId, after: { cel: 'WYSZUKIWANIE', trafienia: orderIds.length, ...(slowa.length ? { zakres: 'NAZWA' } : {}) } } })
  }
  return { stan: 'OK', orderIds, obciete, poNazwie: slowa.length > 0, rodzaje: odczytania.map((x) => x.rodzaj) }
}
