// Ponowna wysyłka zwróconej paczki (A-572 cz. 2c): osobne zamówienie RECZNE bez pozycji, z samym kosztem wysyłki.
// Funkcja: pola skopiowane ze źródła (klient, adres, przewoźnik, sposób dostawy, waluta), brak pozycji i rezerwacji,
// powiązanie we flagach, ten sam klucz okna = to samo zamówienie, uprawnienia, firma A nie widzi zamówień firmy B.
// Cała droga na danych fikcyjnych: płatność → zbieranie bez towaru → pakowanie → faktura w atrapie wFirmy (jedna
// pozycja dostawy) → „Do wysłania” → przesyłka w atrapie przewoźnika. Bez sieci, bez prawdziwych kluczy.
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PrismaClient } from '@prisma/client'
import type { OrderRecipient } from '@/lib/adaptery/kontrakt'
import { permissionsOf } from '@/lib/auth/uprawnienia'
import { createUserWithHash, grantMembership } from '@/lib/auth/sesje'
import { rekordZOdbiorcy } from '@/lib/klienci/rekord'
import { daneKlientaPaczki } from '@/lib/klienci/odczyt'
import { zapiszRekordKlienta } from '@/lib/klienci/zapis'
import { finishPicking, readyForDispatch, startPicking } from '@/lib/rdzen/przejscia'
import { flagsOf } from '@/lib/rdzen/rezerwacja'
import { packOrder } from '@/lib/rdzen/rozchod'
import { ingestOrder, markPaid } from '@/lib/rdzen/zamowienia'
import { utworzPrzesylke, type DepsNadania } from '@/lib/wysylka/nadanie'
import { przesylkaDoNadania } from '@/lib/wysylka/podglad'
import { ponowneWysylkiZamowienia, tekstDlaPakujacego, utworzPonownaWysylke, zrodloPonownejWysylki } from '@/lib/zamowienia/ponowna-wysylka'
import { wczytajZamowienia } from '@/lib/stanowisko/zamowienia'
import { ORG_A, ORG_B, testDb, testSystemDb, truncateAll } from './db'
import { DPD_DEMO, DPD_FID, DPD_LOGIN, DPD_PASSWORD, dpdAtrapa, NADAWCA_TESTOWY } from './dpd-atrapa'
import { order, product, seedBase, T0 } from './rdzen-fixtures'

const db = testDb()
const dbB = testDb({ organizationId: ORG_B })
const sys = testSystemDb()
afterAll(async () => {
  await db.$disconnect()
  await dbB.$disconnect()
})

const ODBIORCA: OrderRecipient = {
  dostawa: { imieNazwisko: 'Ewa Fikcyjna', firma: null, ulica: 'ul. Przykładowa', numerDomu: '7', numerLokalu: '2', kodPocztowy: '60-001', miasto: 'Poznań', kraj: 'PL', telefon: '+48 500 100 200', email: 'ewa@example.test' },
  punktOdbioru: null,
  faktura: null,
  problemy: [],
}
const ENV = { EKRANY_PRACA: '1', CUSTOMER_DATA_KEYS: `1:${'4'.repeat(64)}`, CUSTOMER_LOOKUP_KEY: 'd'.repeat(64), DPD_LOGIN, DPD_PASSWORD }
const KONFIG_DPD = { baseUrl: DPD_DEMO, payerFid: DPD_FID, zapisWlaczony: true, defaultSideXCm: 40, defaultSideYCm: 30, defaultSideZCm: 20, defaultWeightKg: 1 }
const WLASCICIEL = permissionsOf({ role: 'WLASCICIEL', permissions: [], deniedPermissions: [] })
const bez = (p: string): ReadonlySet<string> => new Set([...WLASCICIEL].filter((x) => x !== p))
const KLUCZ = 'okno-testowe-0001'
/** Osoba z członkostwem w firmie A (odczyt danych klienta sprawdza uprawnienia w bazie, nie w argumencie). */
let userId = ''

/** Zamówienie źródłowe: sklep, opłacone, kurier, z danymi klienta, po wysyłce (paczka wróciła). */
async function zrodlo(c: PrismaClient = db, over: Parameters<typeof order>[1] = {}): Promise<string> {
  const pid = await product(c, `PW-T-${Math.random().toString(36).slice(2, 8)}`, 20)
  const r = await ingestOrder(c, order([{ productId: pid, qty: 2, unitPriceGross: 30 }], { deliveryMethod: 'Kurier DPD', paymentState: 'PAID', paymentMethod: 'Przelew', totalGross: 75, shippingCostGross: 15, ...over }), { now: T0 })
  await zapiszRekordKlienta(c, r.orderId!, rekordZOdbiorcy(ODBIORCA), { source: 'RECZNE', fetchedAt: T0, env: ENV })
  await c.order.update({ where: { id: r.orderId! }, data: { status: 'WYSLANE' } })
  return r.orderId!
}

const utworz = (zrodloId: string, o: { c?: PrismaClient; kosztGr?: number; klucz?: string; uprawnienia?: ReadonlySet<string> } = {}) =>
  utworzPonownaWysylke(o.c ?? db, { zrodloId, kosztGr: o.kosztGr ?? 1899, klucz: o.klucz ?? KLUCZ, userId, uprawnienia: o.uprawnienia ?? WLASCICIEL, now: T0 }, ENV)

beforeEach(async () => {
  await truncateAll(db)
  await seedBase(db)
  await seedBase(dbB)
  await db.channelConfig.updateMany({ data: { statusMode: 'PRACA' } })
  vi.stubEnv('CUSTOMER_DATA_KEYS', ENV.CUSTOMER_DATA_KEYS)
  const email = `wlasciciel-${Math.random().toString(36).slice(2, 8)}@firma-a.test`
  const u = await createUserWithHash(sys, { email, name: 'Właściciel testowy', passwordHash: 'x' })
  await grantMembership(sys, { email, organizationId: ORG_A, role: 'WLASCICIEL' })
  userId = u.id
})
afterEach(() => {
  vi.unstubAllEnvs()
})

describe('ponowna wysyłka: zakładanie zamówienia', () => {
  it('kopiuje klienta, adres, przewoźnika i sposób dostawy; bez pozycji, bez rezerwacji, nieopłacone, z powiązaniem', async () => {
    const src = await zrodlo()
    const w = await utworz(src)
    expect(w).toMatchObject({ ok: true, nowe: true })
    if (!w.ok) return
    expect(w.numer).toMatch(/^PW-/)
    const s = await db.order.findUniqueOrThrow({ where: { id: src } })
    const n = await db.order.findUniqueOrThrow({ where: { id: w.orderId }, include: { lines: true, reservations: true } })
    expect(n).toMatchObject({ channel: 'RECZNE', externalId: w.numer, carrier: s.carrier, deliveryMethod: s.deliveryMethod, currency: s.currency, paymentState: 'UNPAID', status: 'NOWE', parentOrderId: null })
    expect([Number(n.totalGross), Number(n.shippingCostGross)]).toEqual([18.99, 18.99])
    expect(n.lines).toHaveLength(0)
    expect(n.reservations).toHaveLength(0)
    expect(zrodloPonownejWysylki(n)).toEqual({ orderId: src, numer: expect.any(String) })
    expect(flagsOf(n).ponownaWysylkaZ).toBe(src)
    // adres skopiowany z rekordu klienta źródła (odczyt jak przy nadaniu)
    const dane = await daneKlientaPaczki(db, w.orderId, { actorId: userId, zakres: 'PELNY', cel: 'KOPIA', env: ENV })
    expect(JSON.stringify(dane)).toContain('ul. Przykładowa')
    // źródło: zdarzenie i lista na karcie
    expect(await db.orderEvent.count({ where: { orderId: src, kind: 'PONOWNA_WYSYLKA_ZALOZONA' } })).toBe(1)
    expect((await ponowneWysylkiZamowienia(db, src)).map((p) => p.id)).toEqual([w.orderId])
  })

  it('ten sam klucz okna dwa razy = jedno zamówienie; inny klucz = drugie', async () => {
    const src = await zrodlo()
    const a = await utworz(src)
    const b = await utworz(src)
    expect(b).toMatchObject({ ok: true, nowe: false })
    expect(a.ok && b.ok && a.orderId === b.orderId).toBe(true)
    expect(await db.order.count({ where: { channel: 'RECZNE' } })).toBe(1)
    const c = await utworz(src, { klucz: 'okno-testowe-0002' })
    expect(c).toMatchObject({ ok: true, nowe: true })
    expect(await db.order.count({ where: { channel: 'RECZNE' } })).toBe(2)
    expect(await db.orderEvent.count({ where: { orderId: src, kind: 'PONOWNA_WYSYLKA_ZALOZONA' } })).toBe(2)
  })

  it('uprawnienia: bez dodawania zamówień albo bez danych klientów = odmowa, nic nie powstaje', async () => {
    const src = await zrodlo()
    expect(await utworz(src, { uprawnienia: bez('zamowienia.dodawanie') })).toMatchObject({ ok: false })
    expect(await utworz(src, { uprawnienia: bez('klienci.dane') })).toMatchObject({ ok: false })
    expect(await db.order.count({ where: { channel: 'RECZNE' } })).toBe(0)
  })

  it('odmowy: Allegro, anulowane, zła kwota, zły klucz', async () => {
    const allegro = await zrodlo(db, { channel: 'ALLEGRO', deliveryMethod: 'Allegro Kurier DPD' })
    const anulowane = await zrodlo()
    await db.order.update({ where: { id: anulowane }, data: { status: 'ANULOWANE' } })
    const ok = await zrodlo()
    expect(await utworz(allegro)).toMatchObject({ ok: false })
    expect(await utworz(anulowane)).toMatchObject({ ok: false })
    expect(await utworz(ok, { kosztGr: 0 })).toMatchObject({ ok: false })
    expect(await utworz(ok, { kosztGr: 100_000_000 })).toMatchObject({ ok: false })
    expect(await utworz(ok, { klucz: 'x' })).toMatchObject({ ok: false })
    expect(await db.order.count({ where: { channel: 'RECZNE' } })).toBe(0)
  })

  it('firma B nie założy ponownej wysyłki do zamówienia firmy A ani jej nie zobaczy', async () => {
    const src = await zrodlo()
    const w = await utworz(src)
    expect(w.ok).toBe(true)
    expect(await utworz(src, { c: dbB })).toMatchObject({ ok: false })
    expect(await ponowneWysylkiZamowienia(dbB, src)).toEqual([])
    expect(await dbB.order.count()).toBe(0)
  })
})
