// Dosyłka po zmianie zamówienia w sklepie: anulowanie zamówienia głównego (z kanału i z panelu) zabiera dosyłkę
// przed zbieraniem, dosyłka w obróbce idzie do „Do wyjaśnienia”, a usunięcie w sklepie pozycji przeniesionej do
// dosyłki nie przechodzi po cichu. Dane wyłącznie testowe.
import { afterAll, beforeEach, describe, expect, it } from 'vitest'
import { dosylkaPrzedsprzedazy } from '@/lib/rdzen/przedsprzedaz-split'
import { flagsOf } from '@/lib/rdzen/rezerwacja'
import { cancelOrder, ingestOrder, POWOD_DOSYLKA_PO_ANULOWANIU, type IncomingOrder } from '@/lib/rdzen/zamowienia'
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

async function wPrzedsprzedazy(sku: string) {
  const id = await product(db, sku, 0)
  await db.product.update({ where: { id }, data: { presale: true, presaleLimit: 100 } })
  return id
}

const politykaSplit = () =>
  db.reservationPolicy.upsert({ where: { organizationId: ORG_A }, create: { organizationId: ORG_A, presaleSplitMode: 'SPLIT' }, update: { presaleSplitMode: 'SPLIT' } })

/** Zamówienie opłacone: pozycja na stanie (L1) i z przedsprzedaży (L2), automat wydziela dosyłkę. */
async function zDosylka(): Promise<{ input: IncomingOrder; orderId: string; childId: string }> {
  await politykaSplit()
  const naStanie = await product(db, 'NA-STANIE', 5)
  const presale = await wPrzedsprzedazy('PRZEDSPRZEDAZ')
  const input = order([{ productId: naStanie, qty: 1 }, { productId: presale, qty: 2 }])
  const orderId = (await ingestOrder(db, input, { now: T0 })).orderId!
  const r = await dosylkaPrzedsprzedazy(db, orderId, { now: at(M) })
  if (r.wynik !== 'PODZIELONE') throw new Error('oczekiwany podział')
  return { input, orderId, childId: r.childOrderId }
}

async function rodzinaBezRezerwacjiIBrakow(ids: string[]) {
  expect(await db.reservation.count({ where: { orderId: { in: ids }, state: 'ACTIVE' } })).toBe(0)
  expect(await db.shortage.count({ where: { orderId: { in: ids }, state: { in: ['OPEN', 'SHIP_LATER'] } } })).toBe(0)
}

describe('dosyłka po zmianie zamówienia w sklepie', () => {
  it('przywrócenie w sklepie po anulowaniu z dosyłką: główne do wyjaśnienia, dosyłka zostaje anulowana', async () => {
    const { input, orderId, childId } = await zDosylka()
    await ingestOrder(db, { ...input, externalRevision: '2', cancelled: true }, { now: at(2 * M) })
    await ingestOrder(db, { ...input, externalRevision: '3', cancelled: false }, { now: at(3 * M) })
    const glowne = await db.order.findUniqueOrThrow({ where: { id: orderId } })
    expect(glowne.status).toBe('DO_WYJASNIENIA')
    expect(flagsOf(glowne).doWyjasnienia ?? '').toContain('anulowana dosyłka wymaga decyzji')
    expect((await db.order.findUniqueOrThrow({ where: { id: childId } })).status).toBe('ANULOWANE')
  })

  it('anulowanie z kanału zabiera dosyłkę przed zbieraniem', async () => {
    const { input, orderId, childId } = await zDosylka()
    expect((await db.order.findUniqueOrThrow({ where: { id: childId } })).status).toBe('DO_REALIZACJI')

    const r = await ingestOrder(db, { ...input, externalRevision: '2', cancelled: true }, { now: at(2 * M) })
    expect(r.status).toBe('ANULOWANE')
    expect((await db.order.findUniqueOrThrow({ where: { id: orderId } })).status).toBe('ANULOWANE')
    expect((await db.order.findUniqueOrThrow({ where: { id: childId } })).status).toBe('ANULOWANE')
    await rodzinaBezRezerwacjiIBrakow([orderId, childId])
    const ev = await db.orderEvent.findFirstOrThrow({ where: { orderId: childId, kind: 'ANULOWANE' } })
    expect(ev.actorId).toBe('system:test')
    expect(ev.data).toMatchObject({ zGlownym: orderId, powod: 'anulowano razem z zamówieniem głównym' })
    await expectInvariants(db)
  })

  it('anulowanie z panelu zabiera dosyłkę przed zbieraniem', async () => {
    const { orderId, childId } = await zDosylka()
    expect(await cancelOrder(db, orderId, { now: at(2 * M), actorId: 'user:test' })).toBe('ANULOWANE')
    expect((await db.order.findUniqueOrThrow({ where: { id: childId } })).status).toBe('ANULOWANE')
    await rodzinaBezRezerwacjiIBrakow([orderId, childId])
    const ev = await db.orderEvent.findFirstOrThrow({ where: { orderId: childId, kind: 'ANULOWANE' } })
    expect(ev.actorId).toBe('user:test')
    await expectInvariants(db)
  })

  it.each(['ZBIERANIE', 'SPAKOWANE'] as const)('dosyłka w statusie %s nie jest anulowana, idzie do „Do wyjaśnienia”', async (status) => {
    const { input, orderId, childId } = await zDosylka()
    await db.order.update({ where: { id: childId }, data: { status } })

    await ingestOrder(db, { ...input, externalRevision: '2', cancelled: true }, { now: at(2 * M) })
    expect((await db.order.findUniqueOrThrow({ where: { id: orderId } })).status).toBe('ANULOWANE')
    const child = await db.order.findUniqueOrThrow({ where: { id: childId } })
    expect(child.status).toBe('DO_WYJASNIENIA')
    expect(child.statusBeforeClarify).toBe(status)
    expect(flagsOf(child).doWyjasnienia).toContain(POWOD_DOSYLKA_PO_ANULOWANIU)
    expect(await db.orderEvent.count({ where: { orderId: childId, kind: 'DO_WYJASNIENIA' } })).toBe(1)
    // brak dosyłki zostaje (decyzja obsługi)
    expect(await db.shortage.count({ where: { orderId: childId, state: 'SHIP_LATER' } })).toBe(1)
  })

  it('usunięcie w sklepie pozycji przeniesionej do dosyłki → główne w „Do wyjaśnienia”, pozycja zostaje', async () => {
    const { input, orderId, childId } = await zDosylka()
    const bezDosylanej = input.lines.filter((l) => l.externalLineId !== 'L2')
    await ingestOrder(db, { ...input, externalRevision: '2', lines: bezDosylanej }, { now: at(2 * M) })
    const glowne = await db.order.findUniqueOrThrow({ where: { id: orderId } })
    expect(glowne.status).toBe('DO_WYJASNIENIA')
    expect(flagsOf(glowne).doWyjasnienia).toContain('pozycja usunięta w sklepie jest już w dosyłce lub zamianie: L2')
    expect((await db.orderLine.findFirstOrThrow({ where: { orderId, externalLineId: 'L2' } })).removed).toBe(false)
    expect((await db.order.findUniqueOrThrow({ where: { id: childId } })).status).toBe('DO_REALIZACJI')
    await expectInvariants(db)
  })

  it('zamówienie bez dosyłek anuluje się jak dotąd', async () => {
    const naStanie = await product(db, 'NA-STANIE', 5)
    const input = order([{ productId: naStanie, qty: 2 }])
    const orderId = (await ingestOrder(db, input, { now: T0 })).orderId!
    const r = await ingestOrder(db, { ...input, externalRevision: '2', cancelled: true }, { now: at(M) })
    expect(r.status).toBe('ANULOWANE')
    expect(await db.order.count({ where: { parentOrderId: orderId } })).toBe(0)
    await rodzinaBezRezerwacjiIBrakow([orderId])
    expect((await db.stock.findFirstOrThrow({ where: { productId: naStanie } })).reserved).toBe(0)
    await expectInvariants(db)
  })
})
