import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { pdfFakturyZamowienia, wystawionaFaktura } from '@/lib/dokumenty/pdf'
import { ingestOrder } from '@/lib/rdzen/zamowienia'
import { testDb, truncateAll } from './db'
import { order, product, seedBase, T0 } from './rdzen-fixtures'

const db = testDb()
afterAll(() => db.$disconnect())

beforeEach(async () => {
  await truncateAll(db)
  await seedBase(db)
})

describe('archiwum faktur wFirmy', () => {
  it('numer dokumentu dostępny, brak lokalnego PDF nie powoduje wywołania wFirmy', async () => {
    const productId = await product(db, 'FV-HIST', 3)
    const { orderId } = await ingestOrder(db, order([{ productId, qty: 1 }]), { now: T0 })
    const a = await db.invoiceAttempt.create({
      data: { orderId: orderId!, packageNo: 1, attemptNo: 1, idExternal: `${orderId}/1/1`, state: 'ISSUED', wfirmaDocId: '412', number: 'FV 18/12/2026', program: 'wfirma' },
    })
    expect(await wystawionaFaktura(db, orderId!, 1)).toMatchObject({ number: a.number, wfirmaDocId: '412' })
    const fetch = vi.fn()
    await expect(pdfFakturyZamowienia(db, orderId!, { actorId: 'test', attemptId: a.id, secrets: { env: {}, envFallback: false }, fetch })).rejects.toMatchObject({
      status: 409,
      message: expect.stringContaining('Brak lokalnej kopii PDF'),
    })
    expect(fetch).not.toHaveBeenCalled()
  })
})
