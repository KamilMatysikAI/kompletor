// Rdzeń: stan wysyłany na kanały dla produktu w przedsprzedaży (fizycznie dostępne + wolna pula limitu).
import { afterAll, beforeEach, describe, expect, it } from 'vitest'
import { swapProduct } from '@/lib/rdzen/brakuje'
import { edytujProdukt } from '@/lib/produkty/karta'
import { type PushItem, runFanout, runStockPush } from '@/lib/rdzen/propagacja'
import { cancelOrder, ingestOrder } from '@/lib/rdzen/zamowienia'
import { ORG_A, testDb, truncateAll } from './db'
import { ACC, bundle, offer, order, product, seedBase, T0 } from './rdzen-fixtures'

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

// kanał sam odlicza sprzedane sztuki, a cel „bez limitu” stoi w miejscu → wymuszona ponowna wysyłka celu
describe('przedsprzedaż bez limitu: kanał sam odlicza, Kompletor dosyła cel', () => {
  async function bezLimitu(productId: string, limit: number | null) {
    await db.product.update({ where: { id: productId }, data: { presale: true, presaleUnlimited: true, presaleLimit: limit } })
  }
  /** Stan po udanej wysyłce: oferta ma lastPushedQty = cel, kolejka pusta (jak na produkcji 08.12 10:57). */
  async function wyslane(offerId: string, qty: number, ms: number) {
    await db.channelOffer.update({ where: { id: offerId }, data: { lastPushedQty: qty, lastPushedAt: at(ms) } })
    await db.stockSyncJob.deleteMany({ where: { offerId } })
  }
  const jobOf = (offerId: string) => db.stockSyncJob.findUnique({ where: { offerId } })

  it('stan 0, zapas 30, wysłane 30; zamówienie z Woo z brakiem z przedsprzedaży → job wymuszony z celem 30', async () => {
    const a = await product(db, 'U1', 0)
    await bezLimitu(a, 30)
    const of = await offer(db, 'WOO_SD', 'wu1', a)
    await przelicz(a, 0)
    await runFanout(db, { now: at(S) })
    expect(await targetOf(of)).toBe(30)
    await wyslane(of, 30, 2 * S)

    const r = await ingestOrder(db, order([{ offerExternalId: 'wu1', qty: 6 }]), { now: at(3 * S) })
    expect(r.shortUnits).toBe(6)
    await runFanout(db, { now: at(4 * S) })
    expect(await jobOf(of)).toMatchObject({ targetQty: 30, force: true })

    // wysyłka idzie mimo „ten sam cel < 1 h” (bez wymuszenia rejestr pomijał ją jako skippedSame)
    await db.channelConfig.update({ where: { organizationId_channel_channelAccountId: { organizationId: ORG_A, ...ACC.WOO_SD } }, data: { stockMode: 'PRACA' } })
    const wyslano: PushItem[] = []
    const adapter = { push: async (items: PushItem[]) => { wyslano.push(...items); return items.map((i) => ({ offerId: i.offerId, ok: true })) } }
    expect(await runStockPush(db, ACC.WOO_SD, adapter, { now: at(5 * S) })).toMatchObject({ sent: 1, skippedSame: 0 })
    expect(wyslano).toEqual([expect.objectContaining({ offerId: of, targetQty: 30, force: true })])
  })

  it('Allegro i Empik: to samo; zamówienie ręczne (kanał nie odlicza sam) → bez joba', async () => {
    const a = await product(db, 'U2', 0)
    await bezLimitu(a, 30)
    const al = await offer(db, 'ALLEGRO', 'au2', a)
    const em = await offer(db, 'EMPIK', 'eu2', a)
    await przelicz(a, 0)
    await runFanout(db, { now: at(S) })
    await wyslane(al, 30, 2 * S)
    await wyslane(em, 30, 2 * S)

    await ingestOrder(db, order([{ productId: a, qty: 1 }], { channel: 'RECZNE' }), { now: at(3 * S) })
    await runFanout(db, { now: at(4 * S) })
    expect((await jobOf(al))?.force ?? false).toBe(false)
    expect((await jobOf(em))?.force ?? false).toBe(false)
    expect(await db.outboxEvent.count({ where: { kind: 'FORCE_PUSH' } })).toBe(0)

    await ingestOrder(db, order([{ offerExternalId: 'au2', qty: 2 }], { channel: 'ALLEGRO' }), { now: at(5 * S) })
    await ingestOrder(db, order([{ offerExternalId: 'eu2', qty: 3 }], { channel: 'EMPIK' }), { now: at(5 * S) })
    await runFanout(db, { now: at(6 * S) })
    expect(await jobOf(al)).toMatchObject({ targetQty: 30, force: true })
    expect(await jobOf(em)).toMatchObject({ targetQty: 30, force: true })
  })

  it('część pozycji z rezerwacją, część z brakiem: wymuszona tylko oferta produktu bez limitu', async () => {
    const a = await product(db, 'U3', 0)
    await bezLimitu(a, 30)
    const zwykly = await product(db, 'U4', 10)
    const ofA = await offer(db, 'WOO_SD', 'wu3', a)
    const ofZ = await offer(db, 'WOO_SD', 'wu4', zwykly)
    await przelicz(a, 0)
    await przelicz(zwykly, 0)
    await runFanout(db, { now: at(S) })
    await wyslane(ofA, 30, 2 * S)
    await wyslane(ofZ, 10, 2 * S)

    const r = await ingestOrder(db, order([{ offerExternalId: 'wu4', qty: 2 }, { offerExternalId: 'wu3', qty: 4 }]), { now: at(3 * S) })
    expect(r).toMatchObject({ reservedUnits: 2, shortUnits: 4 })
    await runFanout(db, { now: at(4 * S) })
    expect(await jobOf(ofA)).toMatchObject({ targetQty: 30, force: true })
    expect(await jobOf(ofZ)).toMatchObject({ targetQty: 8, force: false })
  })

  it('stan 2 wolne + zapas 30: zamówienie na 5 (2 z rezerwacji, 3 brak) → job wymuszony z celem 30', async () => {
    const a = await product(db, 'U5', 2)
    await bezLimitu(a, 30)
    const of = await offer(db, 'WOO_SD', 'wu5', a)
    await przelicz(a, 0)
    await runFanout(db, { now: at(S) })
    expect(await targetOf(of)).toBe(32)
    await wyslane(of, 32, 2 * S)

    const r = await ingestOrder(db, order([{ offerExternalId: 'wu5', qty: 5 }]), { now: at(3 * S) })
    expect(r).toMatchObject({ reservedUnits: 2, shortUnits: 3 })
    await runFanout(db, { now: at(4 * S) })
    expect(await jobOf(of)).toMatchObject({ targetQty: 30, force: true })
  })

  it('zestaw ze składnikiem bez limitu: oferta zestawu dostaje job wymuszony', async () => {
    const a = await product(db, 'U6', 0)
    await bezLimitu(a, 30)
    const b = await product(db, 'U7', 100)
    const z = await bundle(db, 'UZ1', [{ id: a, qty: 2 }, { id: b, qty: 1 }])
    const of = await offer(db, 'WOO_SD', 'wuz1', z)
    await przelicz(a, 0)
    await runFanout(db, { now: at(S) })
    expect(await targetOf(of)).toBe(15) // min(floor(30 / 2), 100)
    await wyslane(of, 15, 2 * S)

    const r = await ingestOrder(db, order([{ offerExternalId: 'wuz1', qty: 3 }]), { now: at(3 * S) })
    expect(r.shortUnits).toBe(3)
    await runFanout(db, { now: at(4 * S) })
    expect(await jobOf(of)).toMatchObject({ targetQty: 15, force: true })
  })

  it('zwiększenie ilości pozycji w kanale po przyjęciu → ponowny job wymuszony', async () => {
    const a = await product(db, 'U8', 0)
    await bezLimitu(a, 30)
    const of = await offer(db, 'WOO_SD', 'wu8', a)
    await przelicz(a, 0)
    await runFanout(db, { now: at(S) })
    const zam = order([{ offerExternalId: 'wu8', qty: 2 }])
    await ingestOrder(db, zam, { now: at(2 * S) })
    await runFanout(db, { now: at(3 * S) })
    await wyslane(of, 30, 4 * S)

    await ingestOrder(db, { ...zam, externalRevision: '2', lines: zam.lines.map((l) => ({ ...l, qty: 5 })) }, { now: at(5 * S) })
    await runFanout(db, { now: at(6 * S) })
    expect(await jobOf(of)).toMatchObject({ targetQty: 30, force: true })
  })

  it('tryb puli z limitem: cel maleje razem z kanałem, job bez wymuszenia', async () => {
    const a = await product(db, 'U9', 0)
    await przedsprzedaz(a, 30)
    const of = await offer(db, 'WOO_SD', 'wu9', a)
    await przelicz(a, 0)
    await runFanout(db, { now: at(S) })
    await wyslane(of, 30, 2 * S)

    await ingestOrder(db, order([{ offerExternalId: 'wu9', qty: 6 }]), { now: at(3 * S) })
    await runFanout(db, { now: at(4 * S) })
    expect(await jobOf(of)).toMatchObject({ targetQty: 24, force: false })
    expect(await db.outboxEvent.count({ where: { kind: 'FORCE_PUSH' } })).toBe(0)
  })

  it('produkt bez przedsprzedaży: bez FORCE_PUSH, cel maleje jak dotąd', async () => {
    const a = await product(db, 'U10', 10)
    const of = await offer(db, 'WOO_SD', 'wu10', a)
    await przelicz(a, 0)
    await runFanout(db, { now: at(S) })
    await wyslane(of, 10, 2 * S)

    await ingestOrder(db, order([{ offerExternalId: 'wu10', qty: 3 }]), { now: at(3 * S) })
    await runFanout(db, { now: at(4 * S) })
    expect(await jobOf(of)).toMatchObject({ targetQty: 7, force: false })
    expect(await db.outboxEvent.count({ where: { kind: 'FORCE_PUSH' } })).toBe(0)
  })

  // Woo odlicza stan dopiero przy on-hold, processing albo wpłacie, nie przy pending: wymuszenie przy przyjęciu
  // pending trafia w sklep, który jeszcze nie odliczył, więc kolejna rewizja musi wysłać cel ponownie
  const PENDING_BRAMKA = { paymentState: 'UNPAID' as const, paymentFailedOnline: true, paymentOnlineInProgress: true, channelStatusRank: 10, externalRevision: '1' }
  async function pendingIRewizja(rewizja: Partial<ReturnType<typeof order>>) {
    const a = await product(db, 'UW1', 0)
    await bezLimitu(a, 30)
    const of = await offer(db, 'WOO_SD', 'wuw1', a)
    await przelicz(a, 0)
    await runFanout(db, { now: at(S) })
    const zam = order([{ offerExternalId: 'wuw1', qty: 30 }], PENDING_BRAMKA)
    await ingestOrder(db, zam, { now: at(2 * S) })
    await runFanout(db, { now: at(3 * S) })
    await wyslane(of, 30, 4 * S) // wysyłka po przyjęciu pending, sklep jeszcze nie odliczył
    await db.outboxEvent.updateMany({ where: { processedAt: null }, data: { processedAt: at(4 * S) } })

    await ingestOrder(db, { ...zam, ...rewizja }, { now: at(5 * S) })
    await runFanout(db, { now: at(6 * S) })
    await db.channelConfig.update({ where: { organizationId_channel_channelAccountId: { organizationId: ORG_A, ...ACC.WOO_SD } }, data: { stockMode: 'PRACA' } })
    const wyslano: PushItem[] = []
    const adapter = { push: async (items: PushItem[]) => { wyslano.push(...items); return items.map((i) => ({ offerId: i.offerId, ok: true })) } }
    const st = await runStockPush(db, ACC.WOO_SD, adapter, { now: at(7 * S) })
    return { of, st, wyslano }
  }

  it('Woo pending z bramką → processing (wpłata): cel wysłany ponownie', async () => {
    const { of, st, wyslano } = await pendingIRewizja({ paymentState: 'PAID', paymentFailedOnline: false, paymentOnlineInProgress: false, channelStatusRank: 20, externalRevision: '2' })
    expect(st).toMatchObject({ sent: 1, skippedSame: 0 })
    expect(wyslano).toEqual([expect.objectContaining({ offerId: of, targetQty: 30, force: true })])
  })

  it('Woo pending z bramką → on-hold (ta sama ranga, dalej nieopłacone): cel wysłany ponownie', async () => {
    const { of, st, wyslano } = await pendingIRewizja({ paymentFailedOnline: false, paymentOnlineInProgress: false, paymentOnlineConfirming: true, externalRevision: '2' })
    expect(st).toMatchObject({ sent: 1, skippedSame: 0 })
    expect(wyslano).toEqual([expect.objectContaining({ offerId: of, targetQty: 30, force: true })])
  })

  it('rewizja zamówienia bez produktu bez limitu: bez FORCE_PUSH', async () => {
    const a = await product(db, 'UW2', 10)
    await offer(db, 'WOO_SD', 'wuw2', a)
    const p = await product(db, 'UW3', 0)
    await przedsprzedaz(p, 30)
    await offer(db, 'WOO_SD', 'wuw3', p)
    const zam = order([{ offerExternalId: 'wuw2', qty: 2 }, { offerExternalId: 'wuw3', qty: 1 }], PENDING_BRAMKA)
    await ingestOrder(db, zam, { now: at(S) })
    await ingestOrder(db, { ...zam, paymentState: 'PAID', paymentFailedOnline: false, paymentOnlineInProgress: false, channelStatusRank: 20, externalRevision: '2' }, { now: at(2 * S) })
    expect(await db.outboxEvent.count({ where: { kind: 'FORCE_PUSH' } })).toBe(0)
  })
})
