// opcje pozycji z kanału (`OrderLine.channelOptions`, np. „Mielenie kawy”) — zapis przy przyjęciu,
// zmiana i czyszczenie nową rewizją, brak pola nie kasuje zapisanych, po usunięciu danych klienta opcje nie wracają,
// retencja czyści opcje. Dane wyłącznie fikcyjne.
import { afterAll, beforeEach, describe, expect, it } from 'vitest'
import { usunDaneKlientow } from '@/lib/klienci/retencja'
import { runTx } from '@/lib/rdzen/stan'
import { ingestOrder, zapiszOpisZKanalu } from '@/lib/rdzen/zamowienia'
import { testDb, truncateAll } from './db'
import { expectInvariants, order, product, seedBase, T0 } from './rdzen-fixtures'

const db = testDb()
const ENV = { DANE_KLIENTA_ZAPIS: '1', CUSTOMER_DATA_KEYS: `1:${'1'.repeat(64)}`, CUSTOMER_LOOKUP_KEY: 'a'.repeat(64) }
const MIELENIE = [{ name: 'Mielenie kawy', value: 'Zmielona do filiżanki (3,00 zł)' }]
const ZIARNO = [{ name: 'Mielenie kawy', value: 'Ziarno' }]

beforeEach(async () => {
  await truncateAll(db)
  await seedBase(db)
})
afterAll(() => db.$disconnect())

async function przyjmij(options: unknown) {
  const a = await product(db, 'KAWA-1', 10)
  await db.channelOffer.create({ data: { channel: 'WOO', channelAccountId: 'sd', externalId: '501', productId: a } })
  const o = order([{ offerExternalId: '501', qty: 1, unitPriceGross: 30, externalLineId: 'L1', name: 'Kawa fikcyjna', ...(options === undefined ? {} : { options: options as never }) }], { externalRevision: '1' })
  const { orderId } = await ingestOrder(db, o, { now: T0 })
  return { o, orderId: orderId! }
}
const opcjeLinii = async (orderId: string, ext = 'L1') => (await db.orderLine.findFirstOrThrow({ where: { orderId, externalLineId: ext } })).channelOptions

async function klient(orderId: string, purgedAt: Date | null) {
  await db.orderCustomer.create({
    data: { orderId, keyVersion: 1, ciphertext: Buffer.from('x'), iv: Buffer.from('y'), authTag: Buffer.from('z'), source: 'KANAL', fetchedAt: T0, purgedAt },
  })
}

describe('opcje pozycji z kanału', () => {
  it('nowe zamówienie zapisuje opcje; bez opcji kolumna NULL', async () => {
    const { orderId } = await przyjmij(MIELENIE)
    expect(await opcjeLinii(orderId)).toEqual(MIELENIE)
    const { orderId: bez } = await (async () => {
      const o = order([{ offerExternalId: '501', qty: 1, unitPriceGross: 30, externalLineId: 'L9' }], { externalRevision: '1' })
      return ingestOrder(db, o, { now: T0 })
    })()
    expect(await opcjeLinii(bez!, 'L9')).toBeNull()
    await expectInvariants(db)
  })

  it('nowa rewizja zmienia opcje; linia bez pola options nie kasuje zapisanych; null czyści; zapis idempotentny', async () => {
    const { o, orderId } = await przyjmij(MIELENIE)
    const linia = o.lines[0]!
    await ingestOrder(db, { ...o, externalRevision: '2', lines: [{ ...linia, options: ZIARNO }] }, { now: T0 })
    expect(await opcjeLinii(orderId)).toEqual(ZIARNO)
    const { options: _pominiete, ...bezPola } = linia
    await ingestOrder(db, { ...o, externalRevision: '3', lines: [bezPola] }, { now: T0 })
    expect(await opcjeLinii(orderId)).toEqual(ZIARNO)
    expect(await runTx(db, (tx) => zapiszOpisZKanalu(tx, orderId, { lines: [{ externalLineId: 'L1', options: ZIARNO }] }))).toBe(0)
    await ingestOrder(db, { ...o, externalRevision: '4', lines: [{ ...linia, options: null }] }, { now: T0 })
    expect(await opcjeLinii(orderId)).toBeNull()
    await expectInvariants(db)
  })

  it('pozycja dodana w nowej rewizji dostaje swoje opcje', async () => {
    const { o, orderId } = await przyjmij(MIELENIE)
    await ingestOrder(db, { ...o, externalRevision: '2', lines: [o.lines[0]!, { ...o.lines[0]!, externalLineId: 'L2', options: ZIARNO }] }, { now: T0 })
    expect(await opcjeLinii(orderId, 'L2')).toEqual(ZIARNO)
    expect(await opcjeLinii(orderId, 'L1')).toEqual(MIELENIE)
  })

  it('po usunięciu danych klienta (purgedAt) opcje z kanału nie wracają', async () => {
    const { o, orderId } = await przyjmij(null)
    await klient(orderId, T0)
    await ingestOrder(db, { ...o, externalRevision: '2', lines: [{ ...o.lines[0]!, options: MIELENIE }] }, { now: T0 })
    expect(await opcjeLinii(orderId)).toBeNull()
    expect(await runTx(db, (tx) => zapiszOpisZKanalu(tx, orderId, { lines: [{ externalLineId: 'L1', options: MIELENIE }] }))).toBe(0)
    expect(await opcjeLinii(orderId)).toBeNull()
  })

  it('retencja (usunięcie danych klienta) czyści opcje pozycji', async () => {
    const { orderId } = await przyjmij(MIELENIE)
    await klient(orderId, null)
    expect(await usunDaneKlientow(db, ENV, { where: { purgedAt: null, orderId }, now: T0 })).toEqual({ usuniete: 1, bledy: 0 })
    expect(await opcjeLinii(orderId)).toBeNull()
  })
})
