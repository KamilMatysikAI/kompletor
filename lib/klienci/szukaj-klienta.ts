// Zamówienia klienta z jednej frazy, wspólne dla listy zamówień (pole „Szukaj”) i listy faktur (filtr „Nabywca”):
//  - pełny e-mail, telefon albo NIP → skróty HMAC (`emailHash`/`phoneHash`/`nipHash`), bez odszyfrowania;
//  - pełny login albo numer konta kupującego w kanale (Allegro) → skróty `buyerLoginHash`/`buyerIdHash`; każda fraza
//    jednym słowem może być loginem, więc ślad w dzienniku tylko przy trafieniu (jak przy nazwie);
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
import { kluczSkrotowZEnv, normalizujKonto, odczytaniaFrazy, skrot } from './skroty'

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
  const konto = normalizujKonto(f)
  if (!odczytania.length && !slowa.length && !konto) return { stan: 'INNA_FRAZA' }
  const key = kluczSkrotowZEnv(o.env ?? process.env)
  if (!key) {
    // bez klucza skrótów zostaje samo szukanie po nazwie (jawne pole nie potrzebuje klucza); fraza będąca pełnym
    // e-mailem, telefonem albo NIP-em dostaje komunikat o kluczu zamiast pustego wyniku
    if (odczytania.length) return { stan: 'BRAK_KLUCZA' }
    if (!slowa.length) return { stan: 'INNA_FRAZA' }
  }
  const org = organizationIdOf(db)
  const pole = { email: 'emailHash', telefon: 'phoneHash', nip: 'nipHash' } as const
  const warunki: Prisma.OrderCustomerWhereInput[] = odczytania.map((x) => ({ [pole[x.rodzaj]]: skrot(key!, org, x.rodzaj, x.wartosc)! }))
  if (key && konto) warunki.push({ buyerLoginHash: skrot(key, org, 'login', konto)! }, { buyerIdHash: skrot(key, org, 'idKonta', konto)! })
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

/**
 * Zamówienia jednego kupującego po pełnym loginie w kanale (link z karty zamówienia): wyłącznie skrót
 * `buyerLoginHash`, bez nazwy i bez numerów, żeby login „kowalski” nie dokładał innych Kowalskich, a login równy
 * nazwie produktu nie dokładał zamówień z tym produktem. Ślad w dzienniku zawsze (pełna wartość, jak e-mail).
 */
export async function zamowieniaKontaKupujacego(db: PrismaClient, login: string, o: { actorId: string; env?: Env; limit?: number }): Promise<WynikSzukaniaKlienta> {
  const p = await uprawnieniaOsoby(db, o.actorId)
  if (!p.has('klienci.dane')) return { stan: 'BEZ_UPRAWNIEN' }
  const konto = normalizujKonto(String(login ?? '').slice(0, 120))
  if (!konto) return { stan: 'INNA_FRAZA' }
  const key = kluczSkrotowZEnv(o.env ?? process.env)
  if (!key) return { stan: 'BRAK_KLUCZA' }
  const limit = Math.max(1, Math.min(o.limit ?? 200, ZAMOWIEN_KLIENTA_MAX))
  const rows = await db.orderCustomer.findMany({
    where: { purgedAt: null, buyerLoginHash: skrot(key, organizationIdOf(db), 'login', konto)! },
    orderBy: [{ order: { createdAtChannel: 'desc' } }, { orderId: 'desc' }],
    take: limit + 1,
    select: { orderId: true },
  })
  const orderIds = rows.slice(0, limit).map((r) => r.orderId)
  await db.auditLog.create({ data: { entity: PODGLAD_AUDIT, entityId: 'wyszukiwanie', actorId: o.actorId, after: { cel: 'WYSZUKIWANIE', trafienia: orderIds.length, zakres: 'KONTO' } } })
  return { stan: 'OK', orderIds, obciete: rows.length > limit, poNazwie: false, rodzaje: [] }
}
