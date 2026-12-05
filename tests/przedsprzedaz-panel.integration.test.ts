// Przedsprzedaż na karcie produktu: włączenie, limit, warunki stanu i rodzaju, wyłączenie przy czekających zamówieniach. Dane fikcyjne.
import { afterAll, beforeEach, describe, expect, it } from 'vitest'
import { edytujProdukt } from '@/lib/produkty/karta'
import { daneAlertow } from '@/lib/panel/alerty-listy'
import { navCounts, viewWhere } from '@/lib/panel/dane'
import { ingestOrder } from '@/lib/rdzen/zamowienia'
import { testDb, truncateAll } from './db'
import { bundle, order, product, seedBase, T0 } from './rdzen-fixtures'

const db = testDb()
const USER = 'uzytkownik-testowy-p549'
beforeEach(async () => {
  await truncateAll(db)
  await seedBase(db)
})
afterAll(() => db.$disconnect())

const presaleOf = (id: string) =>
  db.product.findUniqueOrThrow({ where: { id }, select: { presale: true, presaleLimit: true, presaleShipFrom: true } })
const trybOf = (id: string) => db.product.findUniqueOrThrow({ where: { id }, select: { presale: true, presaleUnlimited: true } })
const zdarzenia = (id: string) => db.outboxEvent.count({ where: { productId: id, kind: 'AVAILABLE_CHANGED' } })
const historia = (id: string) => db.auditLog.count({ where: { entity: 'Product', entityId: id, actorId: USER } })

describe('przedsprzedaż na karcie produktu', () => {
  it('a: włączenie przy stanie 0 z limitem i datą → pola zapisane, historia i przeliczenie puli', async () => {
    const a = await product(db, 'PS-A', 0)
    const przed = await zdarzenia(a)
    const r = await edytujProdukt(db, a, { przedsprzedaz: 'tak', przedsprzedazLimit: '50', przedsprzedazOd: '2027-01-15' }, USER)
    expect(r).toMatchObject({ ok: true })
    expect(r.ok && [...r.zmiany].sort()).toEqual(['presale', 'presaleLimit', 'presaleShipFrom'])
    const p = await presaleOf(a)
    expect(p.presale).toBe(true)
    expect(p.presaleLimit).toBe(50)
    expect(p.presaleShipFrom?.toISOString()).toBe('2027-01-15T00:00:00.000Z')
    expect(await historia(a)).toBe(1)
    expect(await zdarzenia(a)).toBeGreaterThan(przed)
  })

  it('b: włączenie bez limitu → błąd pola limitu, nic nie zapisane', async () => {
    const a = await product(db, 'PS-B', 0)
    const r = await edytujProdukt(db, a, { przedsprzedaz: 'tak', przedsprzedazLimit: '' }, USER)
    expect(r).toMatchObject({ ok: false, field: 'przedsprzedazLimit' })
    expect(await presaleOf(a)).toEqual({ presale: false, presaleLimit: null, presaleShipFrom: null })
    expect(await historia(a)).toBe(0)
  })

  it('c: włączenie przy stanie fizycznym 3 → błąd pola, przedsprzedaż dalej wyłączona', async () => {
    const a = await product(db, 'PS-C', 3)
    const r = await edytujProdukt(db, a, { przedsprzedaz: 'tak', przedsprzedazLimit: '50' }, USER)
    expect(r).toMatchObject({ ok: false, field: 'przedsprzedaz' })
    expect((await presaleOf(a)).presale).toBe(false)
    expect(await historia(a)).toBe(0)
  })

  it('d: włączenie na zestawie → błąd', async () => {
    const s = await product(db, 'PS-D1', 0)
    const z = await bundle(db, 'PS-DZ', [{ id: s, qty: 1 }])
    const r = await edytujProdukt(db, z, { przedsprzedaz: 'tak', przedsprzedazLimit: '50' }, USER)
    expect(r).toMatchObject({ ok: false, field: 'przedsprzedaz' })
    expect((await presaleOf(z)).presale).toBe(false)
  })

  it('e: zmiana limitu 50 → 20 przy włączonej przedsprzedaży → zapisane', async () => {
    const a = await product(db, 'PS-E', 0)
    expect(await edytujProdukt(db, a, { przedsprzedaz: 'tak', przedsprzedazLimit: '50' }, USER)).toMatchObject({ ok: true })
    const r = await edytujProdukt(db, a, { przedsprzedaz: 'tak', przedsprzedazLimit: '20' }, USER)
    expect(r).toMatchObject({ ok: true, zmiany: ['presaleLimit'] })
    expect(await presaleOf(a)).toMatchObject({ presale: true, presaleLimit: 20 })
    expect(await historia(a)).toBe(2)
  })

  it('f: wyłączenie przy czekającym zamówieniu → przechodzi z ostrzeżeniem, brak zostaje', async () => {
    const a = await product(db, 'PS-F', 0)
    expect(await edytujProdukt(db, a, { przedsprzedaz: 'tak', przedsprzedazLimit: '50' }, USER)).toMatchObject({ ok: true })
    const o = await ingestOrder(db, order([{ productId: a, qty: 2 }]), { now: T0 })
    expect(o).toMatchObject({ shortUnits: 2 })
    const r = await edytujProdukt(db, a, { przedsprzedaz: 'nie' }, USER)
    expect(r).toMatchObject({ ok: true, zmiany: ['presale'] })
    const warnings = r.ok && 'warnings' in r ? r.warnings : undefined
    expect(warnings).toHaveLength(1)
    expect(warnings![0]).toContain('czeka 1 zamówienie')
    expect((await presaleOf(a)).presale).toBe(false)
    const sh = await db.shortage.findMany({ where: { orderId: o.orderId! } })
    expect(sh.map((s) => [s.productId, s.presale, s.state])).toEqual([[a, true, 'OPEN']])
  })

  it('g: tryb bez limitu przy stanie fizycznym 3 → włączona, zapisany tryb', async () => {
    const a = await product(db, 'PS-G', 3)
    const r = await edytujProdukt(db, a, { przedsprzedaz: 'tak', przedsprzedazTryb: 'bez-limitu', przedsprzedazLimit: '10' }, USER)
    expect(r).toMatchObject({ ok: true })
    expect(r.ok && [...r.zmiany].sort()).toEqual(['presale', 'presaleLimit', 'presaleUnlimited'])
    expect(await trybOf(a)).toEqual({ presale: true, presaleUnlimited: true })
    expect(await historia(a)).toBe(1)
  })

  it('h: jednorazowa pula przy stanie fizycznym 3 → dalej odrzucona', async () => {
    const a = await product(db, 'PS-H', 3)
    const r = await edytujProdukt(db, a, { przedsprzedaz: 'tak', przedsprzedazTryb: 'pula', przedsprzedazLimit: '10' }, USER)
    expect(r).toMatchObject({ ok: false, field: 'przedsprzedaz' })
    expect(await trybOf(a)).toEqual({ presale: false, presaleUnlimited: false })
    expect(await historia(a)).toBe(0)
  })

  it('i: przełączenie pula → bez limitu przy włączonej przedsprzedaży → zapisane, w historii i przeliczeniu', async () => {
    const a = await product(db, 'PS-I', 0)
    expect(await edytujProdukt(db, a, { przedsprzedaz: 'tak', przedsprzedazTryb: 'pula', przedsprzedazLimit: '50' }, USER)).toMatchObject({ ok: true })
    const przed = await zdarzenia(a)
    const r = await edytujProdukt(db, a, { przedsprzedaz: 'tak', przedsprzedazTryb: 'bez-limitu', przedsprzedazLimit: '50' }, USER)
    expect(r).toMatchObject({ ok: true, zmiany: ['presaleUnlimited'] })
    expect(await trybOf(a)).toEqual({ presale: true, presaleUnlimited: true })
    expect(await historia(a)).toBe(2)
    const wpis = await db.auditLog.findFirstOrThrow({ where: { entity: 'Product', entityId: a, actorId: USER }, orderBy: { createdAt: 'desc' } })
    expect(wpis.before).toEqual({ presaleUnlimited: false })
    expect(wpis.after).toEqual({ presaleUnlimited: true })
    expect(await zdarzenia(a)).toBeGreaterThan(przed)
  })

  it('j: włączona bez limitu przy stanie fizycznym 3 → zmiana na pulę odrzucona, rekord bez zmian', async () => {
    const a = await product(db, 'PS-J', 3)
    expect(await edytujProdukt(db, a, { przedsprzedaz: 'tak', przedsprzedazTryb: 'bez-limitu', przedsprzedazLimit: '10' }, USER)).toMatchObject({ ok: true })
    const r = await edytujProdukt(db, a, { przedsprzedaz: 'tak', przedsprzedazTryb: 'pula', przedsprzedazLimit: '10' }, USER)
    expect(r).toMatchObject({ ok: false, field: 'przedsprzedaz' })
    expect(await trybOf(a)).toEqual({ presale: true, presaleUnlimited: true })
    expect(await historia(a)).toBe(1)
  })

  it('k: włączona bez limitu przy stanie 0 → zmiana na pulę przechodzi', async () => {
    const a = await product(db, 'PS-K', 0)
    expect(await edytujProdukt(db, a, { przedsprzedaz: 'tak', przedsprzedazTryb: 'bez-limitu', przedsprzedazLimit: '10' }, USER)).toMatchObject({ ok: true })
    const r = await edytujProdukt(db, a, { przedsprzedaz: 'tak', przedsprzedazTryb: 'pula', przedsprzedazLimit: '10' }, USER)
    expect(r).toMatchObject({ ok: true, zmiany: ['presaleUnlimited'] })
    expect(await trybOf(a)).toEqual({ presale: true, presaleUnlimited: false })
  })

  it('l: dwa braki z przedsprzedaży w jednym zamówieniu + wyłączenie → ostrzeżenie o 1 zamówieniu', async () => {
    const a = await product(db, 'PS-L', 0)
    expect(await edytujProdukt(db, a, { przedsprzedaz: 'tak', przedsprzedazLimit: '50' }, USER)).toMatchObject({ ok: true })
    const o = await ingestOrder(db, order([{ productId: a, qty: 1 }, { productId: a, qty: 2 }]), { now: T0 })
    expect(await db.shortage.count({ where: { orderId: o.orderId!, productId: a, presale: true } })).toBe(2)
    const r = await edytujProdukt(db, a, { przedsprzedaz: 'nie' }, USER)
    const warnings = r.ok && 'warnings' in r ? r.warnings : undefined
    expect(warnings).toHaveLength(1)
    expect(warnings![0]).toContain('czeka 1 zamówienie')
  })

  it('m: brak z przedsprzedaży nie czeka na decyzję → poza menu, alertem i „Wymaga działania”, w „Czeka na towar”', async () => {
    const a = await product(db, 'PS-M', 0)
    expect(await edytujProdukt(db, a, { przedsprzedaz: 'tak', przedsprzedazLimit: '50' }, USER)).toMatchObject({ ok: true })
    const o = await ingestOrder(db, order([{ productId: a, qty: 1 }]), { now: T0 })
    expect(await db.shortage.count({ where: { orderId: o.orderId!, presale: true, state: 'OPEN' } })).toBe(1)
    expect((await navCounts(db)).shortages).toBe(0)
    expect((await daneAlertow(db, { poTerminie: 0 })).braki).toBe(0)
    expect(await db.order.count({ where: { AND: [{ id: o.orderId! }, viewWhere('wymaga')] } })).toBe(0)
    expect(await db.order.count({ where: { AND: [{ id: o.orderId! }, viewWhere('czeka_na_towar')] } })).toBe(1)
    // zwykły brak dalej liczy się do decyzji
    const b = await product(db, 'PS-M2', 0)
    const o2 = await ingestOrder(db, order([{ productId: b, qty: 1 }]), { now: T0 })
    expect(await db.shortage.count({ where: { orderId: o2.orderId!, presale: false, state: 'OPEN' } })).toBe(1)
    expect((await navCounts(db)).shortages).toBe(1)
    expect((await daneAlertow(db, { poTerminie: 0 })).braki).toBe(1)
    expect(await db.order.count({ where: { AND: [{ id: o2.orderId! }, viewWhere('wymaga')] } })).toBe(1)
  })
})
