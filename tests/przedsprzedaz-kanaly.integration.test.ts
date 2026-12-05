// Rdzeń: stan wysyłany na kanały dla produktu w przedsprzedaży (fizycznie dostępne + wolna pula limitu).
import { afterAll, beforeEach, describe, expect, it } from 'vitest'
import { swapProduct } from '@/lib/rdzen/brakuje'
import { edytujProdukt } from '@/lib/produkty/karta'
import { runFanout } from '@/lib/rdzen/propagacja'
import { cancelOrder, ingestOrder } from '@/lib/rdzen/zamowienia'
import { testDb, truncateAll } from './db'
import { bundle, offer, order, product, seedBase, T0 } from './rdzen-fixtures'

const db = testDb()
beforeEach(async () => {
  await truncateAll(db)
  await seedBase(db)
})
afterAll(() => db.$disconnect())

const S = 1000
const at = (ms: number) => new Date(T0.getTime() + ms)

async function przedsprzedaz(productId: string, limit: number | null) {
  await db.product.update({ where: { id: productId }, data: { presale: true, presaleLimit: limit } })
}
/** Zdarzenie przeliczenia (jak po zmianie stanu): fanout liczy target tylko dla produktów ze zdarzeniem. */
async function przelicz(productId: string, ms: number) {
  await db.outboxEvent.create({ data: { kind: 'AVAILABLE_CHANGED', productId, createdAt: at(ms) } })
}
const targetOf = async (offerId: string) => (await db.stockSyncJob.findUniqueOrThrow({ where: { offerId } })).targetQty

describe('przedsprzedaż: stan na kanałach', () => {
  it('limit 100, stan 0 → 100; zamówienie na 30 → 70; anulowanie → 100', async () => {
    const a = await product(db, 'P1', 0)
    await przedsprzedaz(a, 100)
    const of = await offer(db, 'WOO_SD', 'wp1', a)
    await przelicz(a, 0)
    await runFanout(db, { now: at(S) })
    expect(await targetOf(of)).toBe(100)

    const r = await ingestOrder(db, order([{ productId: a, qty: 30 }]), { now: at(2 * S) })
    expect(r.shortUnits).toBe(30)
    await runFanout(db, { now: at(3 * S) }) // brak z przedsprzedaży sam budzi przeliczenie (stan 0 → 0)
    expect(await targetOf(of)).toBe(70)

    await cancelOrder(db, r.orderId!, { now: at(4 * S) })
    await runFanout(db, { now: at(5 * S) })
    expect(await targetOf(of)).toBe(100)
  })

  it('limit 10, zamówienie na 10 → 0; zamiana produktu przez biuro → sztuki wracają do puli (10)', async () => {
    const a = await product(db, 'P9', 0)
    const zamiennik = await product(db, 'P10', 10)
    await przedsprzedaz(a, 10)
    const of = await offer(db, 'WOO_SD', 'wp9', a)
    const r = await ingestOrder(db, order([{ productId: a, qty: 10 }]), { now: at(S) })
    expect(r.shortUnits).toBe(10)
    await runFanout(db, { now: at(2 * S) })
    expect(await targetOf(of)).toBe(0)

    const line = await db.orderLine.findFirstOrThrow({ where: { orderId: r.orderId!, productId: a } })
    await swapProduct(db, line.id, zamiennik, { now: at(3 * S) })
    await runFanout(db, { now: at(4 * S) }) // zamknięty brak z przedsprzedaży sam budzi przeliczenie
    expect(await targetOf(of)).toBe(10)
  })

  it('pula wyczerpana → 0', async () => {
    const a = await product(db, 'P2', 0)
    await przedsprzedaz(a, 20)
    const of = await offer(db, 'WOO_SD', 'wp2', a)
    await ingestOrder(db, order([{ productId: a, qty: 20 }]), { now: at(S) })
    await przelicz(a, S)
    await runFanout(db, { now: at(2 * S) })
    expect(await targetOf(of)).toBe(0)
  })

  it('brak limitu przy przedsprzedaży = pula 0, liczy się tylko stan fizyczny', async () => {
    const a = await product(db, 'P3', 4)
    await przedsprzedaz(a, null)
    const of = await offer(db, 'WOO_SD', 'wp3', a)
    await przelicz(a, 0)
    await runFanout(db, { now: at(S) })
    expect(await targetOf(of)).toBe(4)
  })

  it('bufor i przelicznik oferty liczone od sumy stanu i puli', async () => {
    const a = await product(db, 'P4', 4)
    await przedsprzedaz(a, 20)
    const of = await offer(db, 'WOO_SD', 'wp4', a, { safetyBuffer: 2, qtyBasePerOffer: 3 })
    await przelicz(a, 0)
    await runFanout(db, { now: at(S) })
    expect(await targetOf(of)).toBe(7) // floor((4 + 20 − 2) / 3)
  })

  it('zestaw ze składnikiem w przedsprzedaży: minimum po składnikach', async () => {
    const a = await product(db, 'P5', 0)
    await przedsprzedaz(a, 10)
    const b = await product(db, 'P6', 6)
    const z = await bundle(db, 'Z1', [{ id: a, qty: 2 }, { id: b, qty: 1 }])
    const of = await offer(db, 'WOO_SD', 'wz1', z)
    await przelicz(a, 0)
    await runFanout(db, { now: at(S) })
    expect(await targetOf(of)).toBe(5) // min(floor(10 / 2), 6)
  })

  it('produkt bez przedsprzedaży przy stanie 0 → 0', async () => {
    const a = await product(db, 'P7', 0)
    const of = await offer(db, 'WOO_SD', 'wp7', a)
    await przelicz(a, 0)
    await runFanout(db, { now: at(S) })
    expect(await targetOf(of)).toBe(0)
    expect(await db.alert.count({ where: { kind: 'PRZEDSPRZEDAZ_LIMIT' } })).toBe(0)
  })

  it('alert, gdy w puli zostało ≤ 10% limitu', async () => {
    const a = await product(db, 'P8', 0)
    await przedsprzedaz(a, 100)
    await offer(db, 'WOO_SD', 'wp8', a)
    await przelicz(a, 0)
    await runFanout(db, { now: at(S) })
    expect(await db.alert.count({ where: { kind: 'PRZEDSPRZEDAZ_LIMIT' } })).toBe(0)

    await ingestOrder(db, order([{ productId: a, qty: 92 }]), { now: at(2 * S) })
    await runFanout(db, { now: at(3 * S) })
    const alerty = await db.alert.findMany({ where: { kind: 'PRZEDSPRZEDAZ_LIMIT' } })
    expect(alerty).toHaveLength(1)
    expect(alerty[0]).toMatchObject({ ref: a, dedupeKey: `przedsprzedaz-limit:${a}:malo` })
    expect(alerty[0]?.message).toContain('zostało 8 z 100')
  })

  it('alert o puli po podniesieniu limitu na karcie: stary klucz zwolniony, ponowne wyczerpanie daje drugi alert', async () => {
    const a = await product(db, 'P11', 0)
    await przedsprzedaz(a, 100)
    await offer(db, 'WOO_SD', 'wp11', a)
    await ingestOrder(db, order([{ productId: a, qty: 92 }]), { now: at(S) })
    await runFanout(db, { now: at(2 * S) })
    expect(await db.alert.count({ where: { kind: 'PRZEDSPRZEDAZ_LIMIT', ref: a } })).toBe(1)

    expect(await edytujProdukt(db, a, { przedsprzedaz: 'tak', przedsprzedazLimit: '200' }, 'uzytkownik-testowy-kanaly')).toMatchObject({ ok: true, zmiany: ['presaleLimit'] })
    const stary = await db.alert.findFirstOrThrow({ where: { kind: 'PRZEDSPRZEDAZ_LIMIT', ref: a } })
    expect(stary.dedupeKey).toBeNull()
    expect(stary.closedAt).not.toBeNull()

    // 92 + 95 z 200 → zostało 13 (≤ 10% limitu)
    await ingestOrder(db, order([{ productId: a, qty: 95 }]), { now: at(3 * S) })
    await runFanout(db, { now: at(4 * S) })
    const alerty = await db.alert.findMany({ where: { kind: 'PRZEDSPRZEDAZ_LIMIT', ref: a }, orderBy: { createdAt: 'asc' } })
    expect(alerty).toHaveLength(2)
    expect(alerty[1]).toMatchObject({ dedupeKey: `przedsprzedaz-limit:${a}:malo`, closedAt: null })
    expect(alerty[1]?.message).toContain('zostało 13 z 200')
  })
})

describe('przedsprzedaż: tryb bez limitu', () => {
  async function bezLimitu(productId: string, limit: number | null) {
    await db.product.update({ where: { id: productId }, data: { presale: true, presaleUnlimited: true, presaleLimit: limit } })
  }

  it('stan 0, limit 20 → 20; po zamówieniu na 50 szt. dalej 20, bez alertu o puli', async () => {
    const a = await product(db, 'B1', 0)
    await bezLimitu(a, 20)
    const of = await offer(db, 'WOO_SD', 'wb1', a)
    await przelicz(a, 0)
    await runFanout(db, { now: at(S) })
    expect(await targetOf(of)).toBe(20)

    const r = await ingestOrder(db, order([{ productId: a, qty: 50 }]), { now: at(2 * S) })
    expect(r.shortUnits).toBe(50)
    await przelicz(a, 2 * S)
    await runFanout(db, { now: at(3 * S) })
    expect(await targetOf(of)).toBe(20)
    expect(await db.alert.count({ where: { kind: 'PRZEDSPRZEDAZ_LIMIT' } })).toBe(0)
  })

  it('stan fizyczny 5 wolnych, limit 20 → 25', async () => {
    const a = await product(db, 'B2', 5)
    await bezLimitu(a, 20)
    const of = await offer(db, 'WOO_SD', 'wb2', a)
    await przelicz(a, 0)
    await runFanout(db, { now: at(S) })
    expect(await targetOf(of)).toBe(25)
    expect(await db.alert.count({ where: { kind: 'PRZEDSPRZEDAZ_LIMIT' } })).toBe(0)
  })
})
