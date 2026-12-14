// Rabat na całe zamówienie liczony dopiero na dokumencie (ceny pozycji sprzed rabatu).
// Po podziale faktura głównego i dosyłki stają z `rabat-niepewny-podzial`, więc automat dosyłki zostawia takie
// zamówienie w całości z powodem. Bez rabatu (kwota = pozycje + wysyłka) podział jak dotąd. Dane wyłącznie testowe.
import { afterAll, beforeEach, describe, expect, it } from 'vitest'
import { dosylkaPrzedsprzedazy, RABAT_NA_DOKUMENCIE } from '@/lib/rdzen/przedsprzedaz-split'
import { flagsOf } from '@/lib/rdzen/rezerwacja'
import { ingestOrder } from '@/lib/rdzen/zamowienia'
import { ORG_A, testDb, truncateAll } from './db'
import { expectInvariants, order, product, seedBase, T0 } from './rdzen-fixtures'

const db = testDb()
beforeEach(async () => {
  await truncateAll(db)
  await seedBase(db)
  await db.reservationPolicy.upsert({ where: { organizationId: ORG_A }, create: { organizationId: ORG_A, presaleSplitMode: 'SPLIT' }, update: { presaleSplitMode: 'SPLIT' } })
})
afterAll(() => db.$disconnect())

/** Pozycje: 1 × 10 zł na stanie i 2 × 10 zł z przedsprzedaży (30 zł), wysyłka 10 zł; `totalGross` steruje rabatem. */
async function zamowienie(totalGross: number): Promise<string> {
  const naStanie = await product(db, 'NA-STANIE', 5)
  const presale = await product(db, 'PRZEDSPRZEDAZ', 0)
  await db.product.update({ where: { id: presale }, data: { presale: true, presaleLimit: 100 } })
  const input = order([{ productId: naStanie, qty: 1 }, { productId: presale, qty: 2 }], { totalGross, shippingCostGross: 10 })
  return (await ingestOrder(db, input, { now: T0 })).orderId!
}

describe('dosyłka przedsprzedaży a rabat liczony na dokumencie', () => {
  it('rabat 20% na całość: zamówienie czeka w całości z powodem, bez dosyłki', async () => {
    const id = await zamowienie(34) // towary po rabacie 24 zł z 30 zł
    const r = await dosylkaPrzedsprzedazy(db, id, { now: T0 })
    expect(r).toEqual({ wynik: 'CZEKA', powod: RABAT_NA_DOKUMENCIE })
    expect(await db.order.count({ where: { parentOrderId: id } })).toBe(0)
    expect(flagsOf(await db.order.findUniqueOrThrow({ where: { id } })).przedsprzedazPowod).toBe(RABAT_NA_DOKUMENCIE)
    expect(await db.shortage.count({ where: { orderId: id, presale: true, state: 'OPEN' } })).toBe(1)
    await expectInvariants(db)
  })

  it('bez rabatu (kwota = pozycje + wysyłka): podział jak dotąd', async () => {
    const id = await zamowienie(40)
    const r = await dosylkaPrzedsprzedazy(db, id, { now: T0 })
    expect(r.wynik).toBe('PODZIELONE')
    expect(flagsOf(await db.order.findUniqueOrThrow({ where: { id } })).przedsprzedazPowod).toBeUndefined()
    await expectInvariants(db)
  })

  it('różnica w granicy reszty zaokrągleń (poniżej 1%) nie zatrzymuje podziału', async () => {
    const id = await zamowienie(39.9) // 0,10 zł z 30 zł = 0,33%
    expect((await dosylkaPrzedsprzedazy(db, id, { now: T0 })).wynik).toBe('PODZIELONE')
  })
})
