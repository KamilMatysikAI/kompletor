// Treść wiadomości do klienta (karta zamówienia → „Napisz do klienta”). Wiadomość niesie dane klienta (imię, telefon,
// to, co osoba wpisała), więc w bazie leży zaszyfrowana tym samym pierścieniem co dane klienta (`CUSTOMER_DATA_KEYS`),
// z osobnym AAD „<firma>:wiadomosc:<OrderMessage.id>”: szyfrogramu nie da się przenieść do innej wiadomości, firmy
// ani pomylić z rekordem klienta. Brak klucza = odmowa zapisu (BrakKluczaKlientow): wiadomość nie wychodzi.
// Odczyt treści tylko dla osoby z `klienci.dane`, ze śladem w dzienniku podglądów (KLIENT_PODGLAD, cel PODGLAD) przez
// `zapiszWpisPodgladu` (lib/klienci/dziennik.ts), jak karta zamówienia: firma z zawieszonym kontem hostingu czyta
// klientem tylko do odczytu, a wpis idzie wtedy klientem systemowym w firmie z sesji.
// Usunięcie razem z danymi klienta: lib/klienci/retencja.ts (`usunDaneKlientow`).
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'
import type { PrismaClient } from '@prisma/client'
import { organizationIdOf } from '../db'
import type { Env } from '../sekrety'
import { zapiszWpisPodgladu } from './dziennik'
import { uprawnieniaOsoby } from './odczyt'
import { BladSzyfruKlienta, kluczeKlientowZEnv } from './szyfr'

export interface SzyfrogramWiadomosci {
  bodyCiphertext: Uint8Array<ArrayBuffer>
  bodyIv: Uint8Array<ArrayBuffer>
  bodyAuthTag: Uint8Array<ArrayBuffer>
  bodyKeyVersion: number
}

const bajty = (b: Uint8Array): Uint8Array<ArrayBuffer> => new Uint8Array(b)
const aad = (organizationId: string, messageId: string) => Buffer.from(`${organizationId}:wiadomosc:${messageId}`, 'utf8')

/** Czy na instancji jest klucz danych klientów (bez niego wiadomości nie wysyłamy: treści nie ma gdzie zapisać). */
export function kluczWiadomosciJest(env: Env): boolean {
  try {
    kluczeKlientowZEnv(env)
    return true
  } catch {
    return false
  }
}

export function zaszyfrujWiadomosc(env: Env, organizationId: string, messageId: string, tresc: string): SzyfrogramWiadomosci {
  const ring = kluczeKlientowZEnv(env)
  const iv = randomBytes(12)
  const c = createCipheriv('aes-256-gcm', ring.keys.get(ring.current)!, iv)
  c.setAAD(aad(organizationId, messageId))
  const ct = Buffer.concat([c.update(tresc, 'utf8'), c.final()])
  return { bodyCiphertext: bajty(ct), bodyIv: bajty(iv), bodyAuthTag: bajty(c.getAuthTag()), bodyKeyVersion: ring.current }
}

function odszyfruj(env: Env, organizationId: string, messageId: string, s: { bodyCiphertext: Uint8Array; bodyIv: Uint8Array; bodyAuthTag: Uint8Array; bodyKeyVersion: number }): string {
  const ring = kluczeKlientowZEnv(env)
  const key = ring.keys.get(s.bodyKeyVersion)
  if (!key) throw new BladSzyfruKlienta(`Wiadomość zaszyfrowano kluczem v${s.bodyKeyVersion}, którego nie ma w CUSTOMER_DATA_KEYS`)
  try {
    const d = createDecipheriv('aes-256-gcm', key, Buffer.from(s.bodyIv))
    d.setAAD(aad(organizationId, messageId))
    d.setAuthTag(Buffer.from(s.bodyAuthTag))
    return Buffer.concat([d.update(Buffer.from(s.bodyCiphertext)), d.final()]).toString('utf8')
  } catch {
    throw new BladSzyfruKlienta(`Nie da się odszyfrować wiadomości ${messageId}`)
  }
}

export type TrescWiadomosci =
  | { stan: 'OK'; tresc: string }
  | { stan: 'BEZ_UPRAWNIEN' }
  | { stan: 'BRAK' }
  | { stan: 'USUNIETE'; usunieto: Date }
  | { stan: 'BRAK_KLUCZA' }
  | { stan: 'BLAD_SZYFRU' }

/**
 * Treść jednej wiadomości zamówienia dla osoby z sesji. Bez `klienci.dane` odmowa (ze śladem). Każdy odczyt = jeden
 * wiersz KLIENT_PODGLAD na zamówienie (`after: { cel: 'PODGLAD', zakres: 'WIADOMOSC', wynik? }`), bez treści.
 */
export async function trescWiadomosci(db: PrismaClient, o: { orderId: string; messageId: string; userId: string; env?: Env }): Promise<TrescWiadomosci> {
  const organizationId = organizationIdOf(db)
  const slad = (wynik?: string) => zapiszWpisPodgladu(db, { entityId: o.orderId, actorId: o.userId, after: { cel: 'PODGLAD', zakres: 'WIADOMOSC', ...(wynik ? { wynik } : {}) } })
  if (!(await uprawnieniaOsoby(db, o.userId)).has('klienci.dane')) {
    await slad('ODMOWA')
    return { stan: 'BEZ_UPRAWNIEN' }
  }
  const m = await db.orderMessage.findFirst({ where: { id: o.messageId, orderId: o.orderId }, select: { bodyCiphertext: true, bodyIv: true, bodyAuthTag: true, bodyKeyVersion: true, purgedAt: true } })
  if (!m) return { stan: 'BRAK' }
  if (m.purgedAt) {
    await slad('USUNIETE')
    return { stan: 'USUNIETE', usunieto: m.purgedAt }
  }
  if (!m.bodyCiphertext || !m.bodyIv || !m.bodyAuthTag || m.bodyKeyVersion == null) return { stan: 'BRAK' }
  try {
    const tresc = odszyfruj(o.env ?? process.env, organizationId, o.messageId, { bodyCiphertext: m.bodyCiphertext, bodyIv: m.bodyIv, bodyAuthTag: m.bodyAuthTag, bodyKeyVersion: m.bodyKeyVersion })
    await slad()
    return { stan: 'OK', tresc }
  } catch (e) {
    const brak = e instanceof Error && e.name === 'BrakKluczaKlientow'
    await slad(brak ? 'BRAK_KLUCZA' : 'BLAD_SZYFRU')
    if (brak) return { stan: 'BRAK_KLUCZA' }
    if (e instanceof BladSzyfruKlienta) return { stan: 'BLAD_SZYFRU' }
    throw e
  }
}

/** Zamówienie i wszystkie jego paczki dodatkowe (podzamówienia z `parentOrderId`, także kolejnych poziomów). */
export async function rodzinaZamowienia(db: PrismaClient, orderId: string): Promise<string[]> {
  const ids = new Set([orderId])
  let poziom = [orderId]
  // limit poziomów: zabezpieczenie przed cyklem w danych, w praktyce paczka dodatkowa ma jeden poziom
  for (let i = 0; i < 10 && poziom.length; i++) {
    const dzieci = await db.order.findMany({ where: { parentOrderId: { in: poziom } }, select: { id: true } })
    poziom = dzieci.map((d) => d.id).filter((id) => !ids.has(id))
    for (const id of poziom) ids.add(id)
  }
  return [...ids]
}

/**
 * Usunięcie treści i tematu wiadomości zamówienia (retencja, RODO): wiersz zostaje z `purgedAt`. Obejmuje paczki
 * dodatkowe: nie mają własnych danych klienta (adresat z zamówienia głównego), więc ich wiadomości znikają razem z nim.
 */
export async function usunWiadomosciZamowienia(db: PrismaClient, orderId: string, now: Date): Promise<number> {
  const orderIds = await rodzinaZamowienia(db, orderId)
  const r = await db.orderMessage.updateMany({ where: { orderId: { in: orderIds }, purgedAt: null }, data: { subject: null, bodyCiphertext: null, bodyIv: null, bodyAuthTag: null, bodyKeyVersion: null, purgedAt: now } })
  return r.count
}
