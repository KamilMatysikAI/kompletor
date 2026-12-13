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
import { runWfirmaQueue } from '@/lib/rdzen/kolejka-wfirmy'
import { finishPicking, readyForDispatch, startPicking } from '@/lib/rdzen/przejscia'
import { flagsOf } from '@/lib/rdzen/rezerwacja'
import { packOrder } from '@/lib/rdzen/rozchod'
import { ingestOrder, markPaid } from '@/lib/rdzen/zamowienia'
import { FakturyWfirmaZapis } from '@/lib/wfirma/adapter-zapis'
import { utworzPrzesylke, type DepsNadania } from '@/lib/wysylka/nadanie'
import { przesylkaDoNadania } from '@/lib/wysylka/podglad'
import { ponowneWysylkiZamowienia, tekstDlaPakujacego, utworzPonownaWysylke, zrodloPonownejWysylki } from '@/lib/zamowienia/ponowna-wysylka'
import { WfirmaReadOnly } from '@/lib/zrodla/wfirma'
import { WfirmaZapis } from '@/lib/zrodla/wfirma-zapis'
import { wczytajZamowienia } from '@/lib/stanowisko/zamowienia'
import { ORG_A, ORG_B, testDb, testSystemDb, truncateAll } from './db'
import { DPD_DEMO, DPD_FID, DPD_LOGIN, DPD_PASSWORD, dpdAtrapa, NADAWCA_TESTOWY } from './dpd-atrapa'
import { order, product, seedBase, T0 } from './rdzen-fixtures'
import { KLUCZE_TESTOWE, WfirmaHttpAtrapa } from './wfirma-http-atrapa'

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

describe('ponowna wysyłka: cała droga na atrapach', () => {
  async function firma(): Promise<void> {
    await db.carrierRule.updateMany({ where: { carrier: 'DPD' }, data: { shippingModule: 'DPD_BEZPOSREDNIO', adapterKey: 'dpd.services.zapis.v1', config: KONFIG_DPD as object } })
    await sys.organization.update({
      where: { id: ORG_A },
      data: { settings: { nadawca: NADAWCA_TESTOWY, faktury: { kodyVat: { '23': 222, '8': 223, '5': 224, '0': 234 }, program: 'wfirma', fakturyWlaczone: true, fakturyWlaczoneOd: T0.toISOString() } } as never },
    })
  }

  it('płatność → zbieranie bez towaru → pakowanie → faktura z samą dostawą → „Do wysłania” → przesyłka', async () => {
    await firma()
    const src = await zrodlo()
    const w = await utworz(src)
    if (!w.ok) throw new Error(w.blad)
    const id = w.orderId
    const t = (m: number) => new Date(T0.getTime() + m * 60_000)

    // stanowisko: zamówienie bez pozycji ma tekst dla pakującego
    const [z] = await wczytajZamowienia(db, [id])
    expect(z).toMatchObject({ pozycje: [], ponownaWysylka: expect.any(String) })
    expect(tekstDlaPakujacego(z!.ponownaWysylka!)).toContain('bez zbierania towaru')

    expect(await markPaid(db, id, 'PAID', { now: t(1) })).toBe('DO_REALIZACJI')
    await startPicking(db, id, { now: t(2) })
    await finishPicking(db, id, { now: t(3) })
    await packOrder(db, id, { now: t(4) })
    expect((await db.order.findUniqueOrThrow({ where: { id } })).status).toBe('SPAKOWANE')
    // bez faktury nie przechodzi do wysłania
    await expect(readyForDispatch(db, id, { now: t(5) })).rejects.toThrow(/faktur/i)

    const atrapaF = new WfirmaHttpAtrapa()
    const odbiorca = async () => ODBIORCA
    const faktury = new FakturyWfirmaZapis(new WfirmaReadOnly(KLUCZE_TESTOWE, atrapaF.fetch, 0), db, { zapis: new WfirmaZapis(KLUCZE_TESTOWE, atrapaF.fetch, 0), odbiorca })
    const st = await runWfirmaQueue(db, { faktury }, { now: t(6), tylkoPraca: true })
    expect(st.invoices).toBe(1)
    expect(atrapaF.faktury).toHaveLength(1)
    const poz = atrapaF.faktury[0]!.pozycje
    expect(poz).toHaveLength(1)
    expect(poz[0]).toMatchObject({ count: 1, price: '18.99' })

    expect(await readyForDispatch(db, id, { now: t(7) })).toBe('DO_WYSLANIA')

    // ostrzeżenie o wadze mówi o zwróconej paczce, nie o produktach bez wagi
    const prz = await przesylkaDoNadania(db, id)
    expect(prz.wynik).toBe('przygotowane')
    if (prz.wynik === 'przygotowane') expect(prz.parcel.problems.find((o) => o.kod === 'waga_domyslna')?.tekst).toMatch(/^Paczka ponownej wysyłki: sprawdź wagę i wymiary zwróconej paczki/)

    const atrapa = dpdAtrapa()
    const deps: DepsNadania = { fetch: atrapa.fetchImpl, env: ENV, secrets: { env: ENV, envFallback: true } }
    const p = await utworzPrzesylke(db, { orderId: id, potwierdzoneOstrzezenia: ['waga_domyslna', 'gabaryt_podpowiedz'], userId }, deps)
    expect(p).toMatchObject({ wynik: 'UTWORZONA', przesylka: { carrier: 'DPD' } })
    // bez towaru waga z ustawień przewoźnika (domyślna), potwierdzona ostrzeżeniem „waga_domyslna”
    expect(Number((await db.shipment.findFirstOrThrow({ where: { orderId: id } })).weightKg)).toBe(1)
    expect(await db.shipment.count({ where: { orderId: id } })).toBe(1)
    // przesyłka źródła bez zmian
    expect(await db.shipment.count({ where: { orderId: src } })).toBe(0)
  })
})
