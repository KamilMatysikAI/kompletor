// Anulowanie zamówienia głównego odłożone na czas faktury (faktura w drodze) a dosyłka przedsprzedaży.
// Po rozstrzygnięciu faktury (wystawiona albo nieudana) anulowanie wykonuje się w `lib/rdzen/rozchod.ts` i musi zabrać
// dosyłkę tak samo jak zwykłe anulowanie (`cancelInTx`): przed zbieraniem anulowana, w obróbce do „Do wyjaśnienia”.
// Dane wyłącznie testowe.
import { afterAll, beforeEach, describe, expect, it } from 'vitest'
import { dosylkaPrzedsprzedazy } from '@/lib/rdzen/przedsprzedaz-split'
import { beginInvoice, completeInvoice, failInvoice, packOrder } from '@/lib/rdzen/rozchod'
import { flagsOf } from '@/lib/rdzen/rezerwacja'
import { cancelOrder, ingestOrder, POWOD_DOSYLKA_PO_ANULOWANIU } from '@/lib/rdzen/zamowienia'
import { ORG_A, testDb, truncateAll } from './db'
import { expectInvariants, order, product, seedBase, T0 } from './rdzen-fixtures'

const db = testDb()
beforeEach(async () => {
  await truncateAll(db)
  await seedBase(db)
  await db.channelConfig.updateMany({ where: { channel: 'WOO', channelAccountId: 'sd' }, data: { statusMode: 'PRACA' } })
})
afterAll(() => db.$disconnect())

const at = (ms: number) => new Date(T0.getTime() + ms)
const M = 60_000

/**
 * Zamówienie opłacone z pozycją na stanie i z przedsprzedaży; automat wydziela dosyłkę, główne spakowane z fakturą
 * w drodze, a anulowanie z panelu czeka na jej wynik.
 */
async function anulowanieOdlozoneZDosylka(): Promise<{ orderId: string; childId: string; attemptId: string }> {
  await db.reservationPolicy.upsert({ where: { organizationId: ORG_A }, create: { organizationId: ORG_A, presaleSplitMode: 'SPLIT' }, update: { presaleSplitMode: 'SPLIT' } })
  const naStanie = await product(db, 'NA-STANIE', 5)
  const presale = await product(db, 'PRZEDSPRZEDAZ', 0)
  await db.product.update({ where: { id: presale }, data: { presale: true, presaleLimit: 100 } })
  const orderId = (await ingestOrder(db, order([{ productId: naStanie, qty: 1 }, { productId: presale, qty: 2 }]), { now: T0 })).orderId!
  const r = await dosylkaPrzedsprzedazy(db, orderId, { now: at(M) })
  if (r.wynik !== 'PODZIELONE') throw new Error(`oczekiwany podział, jest ${r.wynik}`)
  await packOrder(db, orderId, { now: at(2 * M) })
  const b = await beginInvoice(db, orderId, { now: at(3 * M) })
  if (b.outcome !== 'START') throw new Error(b.outcome)
  await cancelOrder(db, orderId, { now: at(4 * M), actorId: 'user:test' })
  const glowne = await db.order.findUniqueOrThrow({ where: { id: orderId } })
  expect(glowne.pendingAction).toBe('CANCEL:CANCELLED')
  expect(glowne.status).not.toBe('ANULOWANE')
  // w czasie odłożenia dosyłka bez zmian (anulowanie jeszcze się nie wykonało)
  expect((await db.order.findUniqueOrThrow({ where: { id: r.childOrderId } })).status).toBe('DO_REALIZACJI')
  return { orderId, childId: r.childOrderId, attemptId: b.attemptId }
}

async function dosylkaAnulowanaZGlownym(orderId: string, childId: string) {
  expect((await db.order.findUniqueOrThrow({ where: { id: orderId } })).status).toBe('ANULOWANE')
  expect((await db.order.findUniqueOrThrow({ where: { id: childId } })).status).toBe('ANULOWANE')
  expect(await db.reservation.count({ where: { orderId: childId, state: 'ACTIVE' } })).toBe(0)
  expect(await db.shortage.count({ where: { orderId: childId, state: { in: ['OPEN', 'SHIP_LATER'] } } })).toBe(0)
  const ev = await db.orderEvent.findFirstOrThrow({ where: { orderId: childId, kind: 'ANULOWANE' } })
  expect(ev.actorId).toBe('system:faktury')
  expect(ev.data).toMatchObject({ zGlownym: orderId, powod: 'anulowano razem z zamówieniem głównym' })
  await expectInvariants(db)
}

describe('anulowanie odłożone na fakturę a dosyłka przedsprzedaży', () => {
  it('faktura wystawiona: anulowanie po fakturze zabiera dosyłkę przed zbieraniem', async () => {
    const { orderId, childId, attemptId } = await anulowanieOdlozoneZDosylka()
    await completeInvoice(db, attemptId, 'FV/T/1', {}, { now: at(5 * M) })
    await dosylkaAnulowanaZGlownym(orderId, childId)
  })

  it('faktura nieudana: anulowanie przed fakturą zabiera dosyłkę przed zbieraniem', async () => {
    const { orderId, childId, attemptId } = await anulowanieOdlozoneZDosylka()
    await failInvoice(db, attemptId, 'błąd testowy', { now: at(5 * M), definite: true })
    await dosylkaAnulowanaZGlownym(orderId, childId)
  })

  it('dosyłka zebrana w czasie odłożenia idzie do „Do wyjaśnienia”, nie do pakowania', async () => {
    const { orderId, childId, attemptId } = await anulowanieOdlozoneZDosylka()
    await db.order.update({ where: { id: childId }, data: { status: 'ZEBRANE' } })
    await completeInvoice(db, attemptId, 'FV/T/2', {}, { now: at(5 * M) })
    expect((await db.order.findUniqueOrThrow({ where: { id: orderId } })).status).toBe('ANULOWANE')
    const child = await db.order.findUniqueOrThrow({ where: { id: childId } })
    expect(child.status).toBe('DO_WYJASNIENIA')
    expect(child.statusBeforeClarify).toBe('ZEBRANE')
    expect(flagsOf(child).doWyjasnienia).toContain(POWOD_DOSYLKA_PO_ANULOWANIU)
  })
})
