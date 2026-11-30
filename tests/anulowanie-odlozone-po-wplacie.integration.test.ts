// Anulowanie za brak wpłaty odłożone na czas faktury (`CANCEL:EXPIRED_UNPAID`), a klient potem płaci w całości:
// wpłata zdejmuje odłożone anulowanie, więc ani udana, ani nieudana faktura nie anuluje opłaconego zamówienia.
// Anulowanie ręczne odłożone na fakturę (`CANCEL:CANCELLED`) dalej się wykonuje.
import { afterAll, beforeEach, describe, expect, it } from 'vitest'
import { beginInvoice, completeInvoice, failInvoice, packOrder } from '@/lib/rdzen/rozchod'
import { ingestOrder, markPaid } from '@/lib/rdzen/zamowienia'
import { testDb, truncateAll } from './db'
import { expectInvariants, order, seedBase, T0 } from './rdzen-fixtures'

const db = testDb()
afterAll(async () => {
  await db.$disconnect()
})

const EBOOK_DELIVERY = 'Dostawa elektroniczna (test)'

beforeEach(async () => {
  await truncateAll(db)
  await seedBase(db)
  await db.channelConfig.updateMany({ where: { channel: 'WOO', channelAccountId: 'sd' }, data: { statusMode: 'PRACA' } })
})

/** Spakowane zamówienie z fakturą w drodze i odłożonym anulowaniem (stan ustawiony wprost: wygaśnięcie w trakcie faktury). */
async function fakturaWDrodze(sku: string, pending: string): Promise<{ id: string; attemptId: string }> {
  const ebook = (await db.product.create({ data: { sku, kind: 'DIGITAL', unit: 'SZT', nameAccounting: `E-book ${sku}`, title: `E-book ${sku}`, vatRate: '5' } })).id
  const id = (await ingestOrder(db, order([{ productId: ebook, qty: 1 }], { deliveryMethod: EBOOK_DELIVERY }), { now: T0 })).orderId!
  await packOrder(db, id, { now: T0 })
  const b = await beginInvoice(db, id, { now: T0 })
  if (b.outcome !== 'START') throw new Error(b.outcome)
  await db.order.update({ where: { id }, data: { paymentState: 'UNPAID', pendingAction: pending } })
  return { id, attemptId: b.attemptId }
}

const zdarzenia = (orderId: string, kind: string) => db.orderEvent.count({ where: { orderId, kind } })

describe('odłożone anulowanie za brak wpłaty, potem pełna wpłata', () => {
  it('wpłata zdejmuje odłożone anulowanie; udana faktura nie anuluje', async () => {
    const { id, attemptId } = await fakturaWDrodze('ebook-ao1', 'CANCEL:EXPIRED_UNPAID')
    await markPaid(db, id, 'PAID', { actorId: 'user:u-test', now: T0 })
    expect(await db.order.findUniqueOrThrow({ where: { id } })).toMatchObject({ paymentState: 'PAID', pendingAction: null })
    expect(await zdarzenia(id, 'ANULOWANIE_ODLOZONE_ZDJETE')).toBe(1)
    await completeInvoice(db, attemptId, 'FV/1', {}, { now: T0 })
    const o = await db.order.findUniqueOrThrow({ where: { id } })
    expect(o.status).not.toBe('ANULOWANE')
    expect(o.flags).not.toMatchObject({ doKorekty: true })
    expect(await zdarzenia(id, 'ANULOWANE')).toBe(0)
    await expectInvariants(db)
  })

  it('wpłata zdejmuje odłożone anulowanie; nieudana faktura nie anuluje', async () => {
    const { id, attemptId } = await fakturaWDrodze('ebook-ao2', 'CANCEL:EXPIRED_UNPAID')
    await markPaid(db, id, 'PAID', { actorId: 'user:u-test', now: T0 })
    await failInvoice(db, attemptId, 'błąd testowy', { now: T0, definite: true })
    expect((await db.order.findUniqueOrThrow({ where: { id } })).status).not.toBe('ANULOWANE')
    expect(await zdarzenia(id, 'ANULOWANE')).toBe(0)
  })

  it('anulowanie ręczne odłożone na fakturę zostaje mimo wpłaty', async () => {
    const { id, attemptId } = await fakturaWDrodze('ebook-ao3', 'CANCEL:CANCELLED')
    await markPaid(db, id, 'PAID', { actorId: 'user:u-test', now: T0 })
    expect((await db.order.findUniqueOrThrow({ where: { id } })).pendingAction).toBe('CANCEL:CANCELLED')
    await completeInvoice(db, attemptId, 'FV/3', {}, { now: T0 })
    expect(await db.order.findUniqueOrThrow({ where: { id } })).toMatchObject({ status: 'ANULOWANE', pendingAction: null })
  })
})
