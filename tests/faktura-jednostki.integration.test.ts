// Ilość i kwota próby dokumentu dla pozycji z przelicznikiem oferty.
import { afterAll, beforeEach, describe, expect, it } from 'vitest'
import { finishPicking, startPicking } from '@/lib/rdzen/przejscia'
import { beginInvoice, type InvoiceLine, packOrder } from '@/lib/rdzen/rozchod'
import { ingestOrder } from '@/lib/rdzen/zamowienia'
import { testDb, testSystemDb, truncateAll } from './db'
import { ACC, bundle, expectInvariants, offer, order, product, seedBase, T0 } from './rdzen-fixtures'

const db = testDb()
afterAll(() => db.$disconnect())

const KODY_VAT = { '23': 222, '8': 223, '5': 224, '0': 234 }
const min = (m: number) => new Date(T0.getTime() + m * 60_000)
const wartosc = (l: InvoiceLine[]) => l.reduce((s, x) => s + x.qty * x.unitGrossGr, 0)
const ilosc = (l: InvoiceLine[], p: string) => l.filter((x) => x.productId === p).reduce((s, x) => s + x.qty, 0)

async function spakowane(lines: { offerExternalId: string; qty: number; unitPriceGross: number }[], totalGross: number): Promise<string> {
  const r = await ingestOrder(db, order(lines, { totalGross }), { now: T0 })
  expect(r.status).toBe('DO_REALIZACJI')
  await startPicking(db, r.orderId!, { now: T0 })
  await finishPicking(db, r.orderId!, { now: T0 })
  await packOrder(db, r.orderId!, { now: T0 })
  return r.orderId!
}

/** Linie rdzenia z samego startu próby (bez wywołania wFirmy). */
async function linieRdzenia(orderId: string): Promise<InvoiceLine[]> {
  const b = await beginInvoice(db, orderId, { now: min(1) })
  if (b.outcome !== 'START') throw new Error(`oczekiwany start faktury, jest ${b.outcome}`)
  return b.lines
}

beforeEach(async () => {
  await truncateAll(db)
  await seedBase(db)
  await db.channelConfig.updateMany({ where: ACC.WOO_SD, data: { statusMode: 'PRACA' } })
  await testSystemDb().organization.update({ where: { id: 'test_a' }, data: { settings: { faktury: { kodyVat: KODY_VAT, program: 'wfirma', fakturyWlaczone: true, fakturyWlaczoneOd: T0.toISOString() } } as never } })
})

describe('kwota i ilość faktury przy qtyBasePerOffer > 1', () => {
  it('towar na wagę: oferta 50 g za 12,50 zł × 2 → linie rdzenia 100 g za 25 zł', async () => {
    const herb = await product(db, 'HERB-WAGA', 1000, { unit: 'KG', wfirmaGoodId: '8101', vatRate: '5' })
    await offer(db, 'WOO_SD', 'W50', herb, { qtyBasePerOffer: 50 })
    const id = await spakowane([{ offerExternalId: 'W50', qty: 2, unitPriceGross: 12.5 }], 37.99)

    const linie = await linieRdzenia(id)
    expect(ilosc(linie, herb)).toBe(100) // gramy: tyle zeszło ze stanu
    expect(wartosc(linie)).toBe(2500) // 25 zł, nie 100 × 12,50 zł = 1250 zł
    expect(linie).toEqual([{ productId: herb, qty: 100, unitGrossGr: 25, vatRate: '5' }])
    await expectInvariants(db)
  })

  it('oferta wielosztukowa: 3 szt. za 30 zł × 2 → 6 szt. po 10 zł, 60 zł', async () => {
    const kubek = await product(db, 'KUBEK-3P', 20, { wfirmaGoodId: '8102' })
    await offer(db, 'WOO_SD', 'K3', kubek, { qtyBasePerOffer: 3 })
    const id = await spakowane([{ offerExternalId: 'K3', qty: 2, unitPriceGross: 30 }], 72.99)

    expect(await linieRdzenia(id)).toEqual([{ productId: kubek, qty: 6, unitGrossGr: 1000, vatRate: '23' }])
    await expectInvariants(db)
  })

  it('cena niepodzielna przez gramy (50 g za 12,99 zł): linie rdzenia sumują się co do grosza', async () => {
    const herb = await product(db, 'HERB-1299', 1000, { unit: 'KG', wfirmaGoodId: '8103', vatRate: '5' })
    await offer(db, 'WOO_SD', 'W1299', herb, { qtyBasePerOffer: 50 })
    const id = await spakowane([{ offerExternalId: 'W1299', qty: 1, unitPriceGross: 12.99 }], 25.98)
    const linie = await linieRdzenia(id)
    expect(ilosc(linie, herb)).toBe(50)
    expect(wartosc(linie)).toBe(1299)
  })

  it('zestaw w ofercie na 2 zestawy: składniki w jednostce bazowej, suma = cena oferty', async () => {
    const a = await product(db, 'ZS-A', 20, { wfirmaGoodId: '8104', priceGross: 20 })
    const b = await product(db, 'ZS-B', 20, { wfirmaGoodId: '8105', priceGross: 10, vatRate: '8' })
    const z = await bundle(db, 'ZESTAW-AB', [{ id: a, qty: 1 }, { id: b, qty: 2 }])
    await offer(db, 'WOO_SD', 'Z2', z, { qtyBasePerOffer: 2 })
    const id = await spakowane([{ offerExternalId: 'Z2', qty: 1, unitPriceGross: 60 }], 72.99)

    const linie = await linieRdzenia(id)
    expect([ilosc(linie, a), ilosc(linie, b)]).toEqual([2, 4])
    expect(wartosc(linie)).toBe(6000) // nie 2 zestawy × 60 zł
    await expectInvariants(db)
  })
})
