// Tryb przedsprzedaży jednego zamówienia z karty (`ustawTrybPrzedsprzedazy`): flaga zamówienia wygrywa z ustawieniem
// firmy, przy „SPLIT” od razu próba wydzielenia dosyłki, zdarzenie w historii tylko przy zmianie. Dane wyłącznie testowe.
import { afterAll, beforeEach, describe, expect, it } from 'vitest'
import { ShortageActionError } from '@/lib/rdzen/brakuje'
import { PRZEDSPRZEDAZ_TRYB, ustawTrybPrzedsprzedazy } from '@/lib/rdzen/przedsprzedaz-split'
import { flagsOf } from '@/lib/rdzen/rezerwacja'
import { ingestOrder } from '@/lib/rdzen/zamowienia'
import { ORG_A, testDb, truncateAll } from './db'
import { expectInvariants, order, product, seedBase, T0 } from './rdzen-fixtures'

const db = testDb()
beforeEach(async () => {
  await truncateAll(db)
  await seedBase(db)
})
afterAll(() => db.$disconnect())

const at = (ms: number) => new Date(T0.getTime() + ms)
const M = 60_000
const OSOBA = 'test-osoba'

async function wPrzedsprzedazy(sku: string) {
  const id = await product(db, sku, 0)
  await db.product.update({ where: { id }, data: { presale: true, presaleLimit: 100 } })
  return id
}

const polityka = (presaleSplitMode: 'SPLIT' | 'WAIT_ALL') =>
  db.reservationPolicy.upsert({ where: { organizationId: ORG_A }, create: { organizationId: ORG_A, presaleSplitMode }, update: { presaleSplitMode } })

async function zamowienie(lines: { productId: string; qty: number }[], over: Parameters<typeof order>[1] = {}) {
  const r = await ingestOrder(db, order(lines, over), { now: T0 })
  return r.orderId!
}

async function mieszane(over: Parameters<typeof order>[1] = {}) {
  const naStanie = await product(db, 'NA-STANIE', 5)
  const presale = await wPrzedsprzedazy('PRZEDSPRZEDAZ')
  return zamowienie([{ productId: naStanie, qty: 1 }, { productId: presale, qty: 2 }], over)
}

const flagi = async (orderId: string) => flagsOf(await db.order.findUniqueOrThrow({ where: { id: orderId } }))
const zdarzeniaTrybu = (orderId: string) => db.orderEvent.findMany({ where: { orderId, kind: PRZEDSPRZEDAZ_TRYB }, orderBy: { createdAt: 'asc' } })

describe('tryb przedsprzedaży zamówienia z karty', () => {
  it('a: firma WAIT_ALL, zamówienie przełączone na SPLIT → podział, flaga SPLIT, zdarzenie w historii', async () => {
    await polityka('WAIT_ALL')
    const orderId = await mieszane()
    const r = await ustawTrybPrzedsprzedazy(db, orderId, 'SPLIT', { actorId: OSOBA, now: at(M) })
    expect(r).toMatchObject({ zmiana: true, tryb: 'SPLIT', wynik: 'PODZIELONE', units: 2 })
    expect((await flagi(orderId)).przedsprzedazTryb).toBe('SPLIT')
    expect(await db.order.count({ where: { parentOrderId: orderId } })).toBe(1)
    const ev = await zdarzeniaTrybu(orderId)
    expect(ev.map((e) => [e.actorId, e.data])).toEqual([[OSOBA, { tryb: 'SPLIT' }]])
    await expectInvariants(db)
  })

  it('b: SPLIT za pobraniem → czeka z powodem; WAIT_ALL → powód znika', async () => {
    await polityka('WAIT_ALL')
    const orderId = await mieszane({ paymentState: 'COD' })
    const r = await ustawTrybPrzedsprzedazy(db, orderId, 'SPLIT', { actorId: OSOBA, now: at(M) })
    expect(r).toEqual({ zmiana: true, tryb: 'SPLIT', wynik: 'CZEKA', powod: 'Zamówienie za pobraniem czeka w całości.' })
    expect(await flagi(orderId)).toMatchObject({ przedsprzedazTryb: 'SPLIT', przedsprzedazPowod: 'Zamówienie za pobraniem czeka w całości.' })
    expect(await db.order.count({ where: { parentOrderId: orderId } })).toBe(0)

    const w = await ustawTrybPrzedsprzedazy(db, orderId, 'WAIT_ALL', { actorId: OSOBA, now: at(2 * M) })
    expect(w).toEqual({ zmiana: true, tryb: 'WAIT_ALL', wynik: 'BEZ_ZMIAN' })
    const f = await flagi(orderId)
    expect(f.przedsprzedazTryb).toBe('WAIT_ALL')
    expect(f.przedsprzedazPowod).toBeUndefined()
    expect((await zdarzeniaTrybu(orderId)).map((e) => e.data)).toEqual([{ tryb: 'SPLIT' }, { tryb: 'WAIT_ALL' }])
    await expectInvariants(db)
  })

  it('c: ten sam tryb drugi raz → bez zmian i bez nowego zdarzenia', async () => {
    await polityka('SPLIT')
    const orderId = await mieszane({ paymentState: 'COD' })
    expect(await ustawTrybPrzedsprzedazy(db, orderId, 'WAIT_ALL', { actorId: OSOBA, now: at(M) })).toMatchObject({ zmiana: true })
    expect(await ustawTrybPrzedsprzedazy(db, orderId, 'WAIT_ALL', { actorId: OSOBA, now: at(2 * M) })).toEqual({ zmiana: false, tryb: 'WAIT_ALL', wynik: 'BEZ_ZMIAN' })
    expect(await zdarzeniaTrybu(orderId)).toHaveLength(1)
  })

  it('d: odmowa dla dosyłki i dla zamówienia bez braku z przedsprzedaży', async () => {
    await polityka('WAIT_ALL')
    const orderId = await mieszane()
    const r = await ustawTrybPrzedsprzedazy(db, orderId, 'SPLIT', { actorId: OSOBA, now: at(M) })
    if (r.wynik !== 'PODZIELONE') throw new Error('oczekiwany podział')
    await expect(ustawTrybPrzedsprzedazy(db, r.childOrderId, 'WAIT_ALL', { actorId: OSOBA, now: at(2 * M) })).rejects.toBeInstanceOf(ShortageActionError)

    const zwykly = await product(db, 'NA-STANIE-2', 5)
    const bezBraku = await zamowienie([{ productId: zwykly, qty: 1 }])
    await expect(ustawTrybPrzedsprzedazy(db, bezBraku, 'SPLIT', { actorId: OSOBA, now: at(3 * M) })).rejects.toBeInstanceOf(ShortageActionError)
    expect(await zdarzeniaTrybu(r.childOrderId)).toHaveLength(0)
    expect(await zdarzeniaTrybu(bezBraku)).toHaveLength(0)
  })
})
