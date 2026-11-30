// „Dośle później” z paczki dodatkowej (dosyłki albo paczki z podziału): nowa paczka należy do zamówienia głównego.
// Rodzina zamówienia ma jeden poziom: karta, dane klienta, etykiety i faktury szukają paczek po `parentOrderId` głównego.
import { afterAll, beforeEach, describe, expect, it } from 'vitest'
import { markMissingOnShelf, shipLater } from '@/lib/rdzen/brakuje'
import { applyStockRead } from '@/lib/rdzen/lustro'
import { allocate } from '@/lib/rdzen/przydzial'
import { ingestOrder } from '@/lib/rdzen/zamowienia'
import { testDb, truncateAll } from './db'
import { expectInvariants, order, product, seedBase, T0 } from './rdzen-fixtures'

const db = testDb()
beforeEach(async () => {
  await truncateAll(db)
  await seedBase(db)
})
afterAll(() => db.$disconnect())

const M = 60_000
const at = (ms: number) => new Date(T0.getTime() + ms)

describe('dosłanie z paczki dodatkowej', () => {
  it('brak w dosyłce → kolejna dosyłka ma rodzica = zamówienie główne, kolejny numer paczki; flaga braku zdjęta z dosyłki', async () => {
    const b = await product(db, 'B', 0)
    const r = await ingestOrder(db, order([{ productId: b, qty: 1 }]), { now: T0 })
    const root = await db.order.findUniqueOrThrow({ where: { id: r.orderId! } })
    const lineB = await db.orderLine.findFirstOrThrow({ where: { orderId: root.id, productId: b } })
    const first = await shipLater(db, lineB.id, { now: T0 })
    // towar przychodzi i trafia do dosyłki, a przy zbieraniu okazuje się, że go nie ma
    await applyStockRead(db, { productId: b, countBase: 1, requestSentAt: at(M) }, { now: at(M) })
    await allocate(db, b, { now: at(M) })
    const childLine = await db.orderLine.findFirstOrThrow({ where: { orderId: first.childOrderId } })
    await markMissingOnShelf(db, childLine.id, b, 1, { now: at(2 * M) })
    expect(await db.shortage.count({ where: { orderId: first.childOrderId, state: 'OPEN' } })).toBe(1)

    const second = await shipLater(db, childLine.id, { now: at(3 * M) })
    const child2 = await db.order.findUniqueOrThrow({ where: { id: second.childOrderId } })
    expect(child2).toMatchObject({ parentOrderId: root.id, packageNo: 3, externalId: `${root.externalId}#dosle-3` })
    const child1 = await db.order.findUniqueOrThrow({ where: { id: first.childOrderId } })
    expect((child1.flags as { brakuje?: boolean }).brakuje).toBe(false)
    // żadne zamówienie nie ma rodzica, który sam jest paczką dodatkową
    const drugiPoziom = await db.$queryRaw<{ n: bigint }[]>`
      SELECT count(*) AS n FROM "Order" c JOIN "Order" p ON p.id = c."parentOrderId" WHERE p."parentOrderId" IS NOT NULL`
    expect(Number(drugiPoziom[0]!.n)).toBe(0)
    await expectInvariants(db)
  })
})
