// Poprawki z przeglądu cz. 2 (A-572): ponowna wysyłka pod blokadą zamówienia (dwa równoległe kliknięcia = jedno
// zamówienie, jeden link, jeden adres, jedno zdarzenie), ten sam klucz okna z inną kwotą = odmowa z numerem i kwotą,
// odzysk powiązania po przerwie między przyjęciem a zapisem flagi, `nowe` z wyniku przyjęcia, odmowa dla zamówienia
// bez paczki albo przed wysyłką, ponowna wysyłka na 0 zł bez faktury, szkic KSeF i dokument Kompletora z samą dostawą.
// Dane fikcyjne, bez sieci, bez prawdziwych kluczy.
import { mkdtemp } from 'node:fs/promises'
import { randomBytes } from 'node:crypto'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { OrderRecipient } from '@/lib/adaptery/kontrakt'
import { permissionsOf } from '@/lib/auth/uprawnienia'
import { createUserWithHash, grantMembership } from '@/lib/auth/sesje'
import { rekordZOdbiorcy } from '@/lib/klienci/rekord'
import { zapiszRekordKlienta } from '@/lib/klienci/zapis'
import { utworzLinkKarta } from '@/lib/karta/link-platnosci'
import { prepareKsefForOrder } from '@/lib/ksef/szkice'
import { zapiszUstawieniaPayu } from '@/lib/platnosci-online/konfiguracja'
import { changeShippingCost } from '@/lib/rdzen/edycja'
import { runWfirmaQueue } from '@/lib/rdzen/kolejka-wfirmy'
import { finishPicking, startPicking } from '@/lib/rdzen/przejscia'
import { beginDocument, beginInvoice, packOrder } from '@/lib/rdzen/rozchod'
import { ingestOrder, markPaid } from '@/lib/rdzen/zamowienia'
import { FakturyWfirmaZapis } from '@/lib/wfirma/adapter-zapis'
import { utworzPonownaWysylke } from '@/lib/zamowienia/ponowna-wysylka'
import { WfirmaReadOnly } from '@/lib/zrodla/wfirma'
import { WfirmaZapis } from '@/lib/zrodla/wfirma-zapis'
import { ORG_A, testDb, testSystemDb, truncateAll } from './db'
import { order, product, seedBase, T0 } from './rdzen-fixtures'
import { KLUCZE_TESTOWE, WfirmaHttpAtrapa } from './wfirma-http-atrapa'

const db = testDb()
const sys = testSystemDb()
afterAll(async () => {
  await db.$disconnect()
})

const ODBIORCA: OrderRecipient = {
  dostawa: { imieNazwisko: 'Ola Fikcyjna', firma: null, ulica: 'ul. Wzorcowa', numerDomu: '9', numerLokalu: null, kodPocztowy: '60-009', miasto: 'Poznań', kraj: 'PL', telefon: '+48 500 900 100', email: 'ola@example.test' },
  punktOdbioru: null,
  faktura: null,
  problemy: [],
}
const ENV = { EKRANY_PRACA: '1', APP_ENCRYPTION_KEY: randomBytes(32).toString('hex'), APP_PUBLIC_URL: 'https://panel.example.com', APP_MODE: 'self-host', CUSTOMER_DATA_KEYS: `1:${'7'.repeat(64)}`, CUSTOMER_LOOKUP_KEY: 'a'.repeat(64) }
const WLASCICIEL = permissionsOf({ role: 'WLASCICIEL', permissions: [], deniedPermissions: [] })
const OKNO = 'okno-cz2-ponowna-0001'
let userId = ''
let xsdPusty = ''

async function zrodlo(over: Parameters<typeof order>[1] = {}, status: 'WYSLANE' | 'NOWE' = 'WYSLANE'): Promise<string> {
  const pid = await product(db, `PW-CZ2-${Math.random().toString(36).slice(2, 8)}`, 20)
  const r = await ingestOrder(db, order([{ productId: pid, qty: 2, unitPriceGross: 30 }], { deliveryMethod: 'Kurier DPD', paymentState: 'PAID', paymentMethod: 'Przelew', totalGross: 75, shippingCostGross: 15, ...over }), { now: T0 })
  await zapiszRekordKlienta(db, r.orderId!, rekordZOdbiorcy(ODBIORCA), { source: 'RECZNE', fetchedAt: T0, env: ENV })
  if (status === 'WYSLANE') await db.order.update({ where: { id: r.orderId! }, data: { status: 'WYSLANE' } })
  return r.orderId!
}

const utworz = (zrodloId: string, o: { kosztGr?: number; klucz?: string } = {}) => utworzPonownaWysylke(db, { zrodloId, kosztGr: o.kosztGr ?? 1899, klucz: o.klucz ?? OKNO, userId, uprawnienia: WLASCICIEL, now: T0 }, ENV)
const kartaWysylka = (zrodloId: string, kwota = '18,99', klucz = OKNO) => utworzLinkKarta(db, { orderId: zrodloId, wybor: 'WYSYLKA', kwota, tytul: 'Ponowna wysyłka zamówienia', userId, uprawnienia: WLASCICIEL, klucz }, ENV, new Date())
const ponowne = (src: string) => db.order.findMany({ where: { channel: 'RECZNE', flags: { path: ['ponownaWysylkaZ'], equals: src } }, select: { id: true } })

beforeAll(async () => {
  xsdPusty = await mkdtemp(path.join(tmpdir(), 'ksef-bez-xsd-cz2-'))
})

beforeEach(async () => {
  await truncateAll(db)
  await seedBase(db)
  await db.channelConfig.updateMany({ data: { statusMode: 'PRACA' } })
  vi.stubEnv('CUSTOMER_DATA_KEYS', ENV.CUSTOMER_DATA_KEYS)
  const email = `wlasciciel-cz2-${Math.random().toString(36).slice(2, 8)}@firma-a.test`
  const u = await createUserWithHash(sys, { email, name: 'Właściciel testowy', passwordHash: 'x' })
  await grantMembership(sys, { email, organizationId: ORG_A, role: 'WLASCICIEL' })
  userId = u.id
})
afterEach(() => {
  vi.unstubAllEnvs()
})

describe('WAŻNE 4: jedno zamówienie i jeden link na okno', () => {
  it('dwa równoległe kliknięcia tym samym oknem: jedno zamówienie, jeden aktywny link, ten sam adres, jedno zdarzenie', async () => {
    const r = await zapiszUstawieniaPayu(db, { wlaczone: 'on', posId: '300746', sandbox: 'on', waznoscDni: '14', secondKey: ['klucz', 'ponowna', 'cz2'].join('_'), clientId: '300746', clientSecret: ['sekret', 'ponowna', 'cz2'].join('_') }, 'user:u-test', ENV)
    expect(r).toMatchObject({ ok: true })
    const src = await zrodlo()
    const [a, b] = await Promise.all([kartaWysylka(src), kartaWysylka(src)])
    expect(a).toMatchObject({ ok: true })
    expect(b).toMatchObject({ ok: true })
    if (!a.ok || !b.ok) return
    expect(a.ponowna?.orderId).toBe(b.ponowna?.orderId)
    expect(a.adres).toBe(b.adres)
    expect(await ponowne(src)).toHaveLength(1)
    expect(await db.paymentLink.count({ where: { status: 'AKTYWNY' } })).toBe(1)
    expect(await db.paymentLink.count()).toBe(1)
    expect(await db.orderEvent.count({ where: { orderId: src, kind: 'PONOWNA_WYSYLKA_ZALOZONA' } })).toBe(1)
  })

  it('ten sam klucz okna z inną kwotą: odmowa z numerem i kwotą istniejącego zamówienia, nic nowego', async () => {
    const src = await zrodlo()
    const a = await utworz(src)
    expect(a).toMatchObject({ ok: true, nowe: true })
    if (!a.ok) return
    const b = await utworz(src, { kosztGr: 2500 })
    expect(b).toMatchObject({ ok: false })
    expect(!b.ok && b.blad).toContain(a.numer)
    expect(!b.ok && b.blad).toContain('18,99')
    expect(await ponowne(src)).toHaveLength(1)
    const n = await db.order.findUniqueOrThrow({ where: { id: a.orderId } })
    expect(Number(n.totalGross)).toBe(18.99)
  })

  it('przerwa po przyjęciu (zamówienie bez powiązania): ponowienie tym samym oknem dopisuje powiązanie i zdarzenie', async () => {
    const src = await zrodlo()
    const a = await utworz(src)
    if (!a.ok) throw new Error(a.blad)
    // stan po przerwie: zamówienie przyjęte, flagi i zdarzenia jeszcze nie ma
    await db.order.update({ where: { id: a.orderId }, data: { flags: {} } })
    await db.orderEvent.deleteMany({ where: { orderId: src, kind: 'PONOWNA_WYSYLKA_ZALOZONA' } })
    const b = await utworz(src)
    expect(b).toMatchObject({ ok: true, orderId: a.orderId, nowe: false })
    expect(await ponowne(src)).toHaveLength(1)
    expect(await db.orderEvent.count({ where: { orderId: src, kind: 'PONOWNA_WYSYLKA_ZALOZONA' } })).toBe(1)
    // kolejne ponowienie niczego nie dubluje
    expect(await utworz(src)).toMatchObject({ ok: true, nowe: false })
    expect(await db.orderEvent.count({ where: { orderId: src, kind: 'PONOWNA_WYSYLKA_ZALOZONA' } })).toBe(1)
  })
})

describe('DROBNE 3: kiedy ponowna wysyłka nie ma sensu', () => {
  it('odbiór osobisty albo zamówienie przed wysyłką: odmowa, nic nie powstaje', async () => {
    const osobisty = await zrodlo({ deliveryMethod: 'Odbiór osobisty' })
    await db.order.update({ where: { id: osobisty }, data: { carrier: 'OSOBISTY' } })
    const nowe = await zrodlo({}, 'NOWE')
    const w1 = await utworz(osobisty)
    expect(w1).toMatchObject({ ok: false })
    expect(!w1.ok && w1.blad).toContain('bez paczki')
    const w2 = await utworz(nowe)
    expect(w2).toMatchObject({ ok: false })
    expect(!w2.ok && w2.blad).toContain('wróciła')
    expect(await db.order.count({ where: { channel: 'RECZNE' } })).toBe(0)
  })
})

describe('DROBNE 4, KSeF i dokument Kompletora', () => {
  async function spakowana(totalGr: number | null = null): Promise<string> {
    const src = await zrodlo()
    const w = await utworz(src)
    if (!w.ok) throw new Error(w.blad)
    const id = w.orderId
    if (totalGr !== null) await db.order.update({ where: { id }, data: { totalGross: totalGr / 100, shippingCostGross: totalGr / 100 } })
    const t = (m: number) => new Date(T0.getTime() + m * 60_000)
    await markPaid(db, id, 'PAID', { now: t(1) })
    await startPicking(db, id, { now: t(2) })
    await finishPicking(db, id, { now: t(3) })
    await packOrder(db, id, { now: t(4) })
    return id
  }

  it('koszt zmieniony na 0 zł: kolejka faktur nie wystawia faktury z samą dostawą za 0 zł', async () => {
    await sys.organization.update({ where: { id: ORG_A }, data: { settings: { faktury: { kodyVat: { '23': 222, '8': 223, '5': 224, '0': 234 }, program: 'wfirma', fakturyWlaczone: true, fakturyWlaczoneOd: T0.toISOString() } } as never } })
    const id = await spakowana(0)
    expect(await beginInvoice(db, id, { now: new Date(T0.getTime() + 5 * 60_000) })).toEqual({ outcome: 'NIC_DO_FAKTURY' })
    const atrapa = new WfirmaHttpAtrapa()
    const faktury = new FakturyWfirmaZapis(new WfirmaReadOnly(KLUCZE_TESTOWE, atrapa.fetch, 0), db, { zapis: new WfirmaZapis(KLUCZE_TESTOWE, atrapa.fetch, 0), odbiorca: async () => ODBIORCA })
    const st = await runWfirmaQueue(db, { faktury }, { now: new Date(T0.getTime() + 6 * 60_000), tylkoPraca: true })
    expect(st.invoices).toBe(0)
    expect(atrapa.faktury).toHaveLength(0)
    expect(await db.invoiceAttempt.count({ where: { orderId: id } })).toBe(0)
  })

  it('szkic KSeF ponownej wysyłki: jedna pozycja dostawy na kwotę zamówienia, nie „nie ma pozycji”', async () => {
    await sys.organization.update({
      where: { id: ORG_A },
      data: { settings: { faktury: { program: 'ksef' }, ksef: { sprzedawca: { nip: '1111111111', nazwa: 'Sprzedawca Testowy sp. z o.o.', adres: { linia1: 'ul. Fikcyjna 1', linia2: '00-001 Warszawa' } }, seriaKod: 'FV', konsumenciDoKsef: true } } },
    })
    const id = await spakowana()
    const r = await prepareKsefForOrder(db, id, { now: new Date(T0.getTime() + 5 * 60_000), xsdDir: xsdPusty })
    expect(r).toMatchObject({ wynik: 'przygotowana' })
    const w = await db.ksefInvoiceDraft.findFirstOrThrow({ where: { orderId: id } })
    expect(w.bruttoGr).toBe(1899)
    expect(w.xml).toContain('<P_7>Wysyłka</P_7>')
    expect(w.xml).toContain('<P_15>18.99</P_15>')
  })

  it('magazyn ze stanem w Kompletorze: dokument ponownej wysyłki startuje mimo braku pozycji towarowych', async () => {
    await db.warehouse.updateMany({ data: { stockSource: 'KOMPLETOR' } })
    const id = await spakowana()
    const o = await db.order.findUniqueOrThrow({ where: { id } })
    const s = await beginDocument(db, id, { now: new Date(T0.getTime() + 5 * 60_000), statusy: [o.status] })
    expect(s.outcome).toBe('START')
    // na 0 zł dokumentu nie ma
    const zero = await spakowana(0)
    const oz = await db.order.findUniqueOrThrow({ where: { id: zero } })
    expect((await beginDocument(db, zero, { now: new Date(T0.getTime() + 5 * 60_000), statusy: [oz.status] })).outcome).toBe('NIC_DO_FAKTURY')
  })
})

describe('poprawki r2 cz. 2, punkt 3: koszt dostawy ponownej wysyłki bez pozycji nie spada do 0 zł', () => {
  it('zmiana na 0 zł: odmowa, kwota zamówienia bez zmian; zmiana na inną kwotę dodatnią przechodzi', async () => {
    const src = await zrodlo()
    const w = await utworz(src)
    if (!w.ok) throw new Error(w.blad)
    await expect(changeShippingCost(db, w.orderId, { kosztGr: 0 }, { now: T0 })).rejects.toThrow(/koszt dostawy musi być większy od zera/)
    const po = await db.order.findUniqueOrThrow({ where: { id: w.orderId } })
    expect([Number(po.shippingCostGross), Number(po.totalGross)]).toEqual([18.99, 18.99])
    expect(await changeShippingCost(db, w.orderId, { kosztGr: 999 }, { now: T0 })).toEqual({ zmiana: true })
    expect(Number((await db.order.findUniqueOrThrow({ where: { id: w.orderId } })).totalGross)).toBe(9.99)
  })
})
