// Przedsprzedaż w rdzeniu: znacznik `presale` na braku i wartości domyślne nowych kolumn.
import { afterAll, beforeEach, describe, expect, it } from 'vitest'
import { applyStockRead } from '@/lib/rdzen/lustro'
import { alertyPrzedsprzedazyPoTerminie, processAllocateEvents } from '@/lib/rdzen/przydzial'
import { ingestOrder, runReservationExpiry } from '@/lib/rdzen/zamowienia'
import { ORG_A, testDb, truncateAll } from './db'
import { bundle, expectInvariants, order, product, seedBase, T0 } from './rdzen-fixtures'

const db = testDb()
beforeEach(async () => {
  await truncateAll(db)
  await seedBase(db)
})
afterAll(() => db.$disconnect())

describe('przedsprzedaż: znacznik na braku', () => {
  it('a: produkt w przedsprzedaży bez stanu → brak z presale = true', async () => {
    const a = await product(db, 'A', 0)
    await db.product.update({ where: { id: a }, data: { presale: true, presaleLimit: 100 } })
    const r = await ingestOrder(db, order([{ productId: a, qty: 3 }]), { now: T0 })
    expect(r).toMatchObject({ reservedUnits: 0, shortUnits: 3 })
    const sh = await db.shortage.findMany({ where: { orderId: r.orderId! } })
    expect(sh.map((s) => [s.productId, s.qtyBase, s.state, s.presale])).toEqual([[a, 3, 'OPEN', true]])
    await expectInvariants(db)
  })

  it('b: produkt bez przedsprzedaży bez stanu → brak z presale = false', async () => {
    const a = await product(db, 'A', 0)
    const r = await ingestOrder(db, order([{ productId: a, qty: 2 }]), { now: T0 })
    const sh = await db.shortage.findMany({ where: { orderId: r.orderId! } })
    expect(sh.map((s) => [s.productId, s.qtyBase, s.presale])).toEqual([[a, 2, false]])
    await expectInvariants(db)
  })

  it('c: zestaw, którego brakuje tylko przez składnik w przedsprzedaży → składnik ze stanu też czeka jako przedsprzedaż', async () => {
    const a = await product(db, 'A', 0)
    const b = await product(db, 'B', 5)
    await db.product.update({ where: { id: a }, data: { presale: true } })
    const z = await bundle(db, 'Z', [
      { id: a, qty: 1 },
      { id: b, qty: 2 },
    ])
    const r = await ingestOrder(db, order([{ productId: z, qty: 1 }]), { now: T0 })
    expect(r).toMatchObject({ reservedUnits: 0, shortUnits: 1 })
    const sh = await db.shortage.findMany({ where: { orderId: r.orderId! } })
    const poProdukcie = new Map(sh.map((s) => [s.productId, s]))
    expect(poProdukcie.get(a)).toMatchObject({ qtyBase: 1, presale: true })
    expect(poProdukcie.get(b)).toMatchObject({ qtyBase: 2, presale: true })
    // produkt B nie wchodzi w przedsprzedaż
    expect(await db.product.findUniqueOrThrow({ where: { id: b } })).toMatchObject({ presale: false })
    await expectInvariants(db)
  })

  it('c2: zestaw, w którym brakuje też zwykłego składnika → zwykły składnik zostaje zwykłym brakiem', async () => {
    const a = await product(db, 'A', 0)
    const b = await product(db, 'B', 5)
    const c = await product(db, 'C', 0)
    await db.product.update({ where: { id: a }, data: { presale: true } })
    const z = await bundle(db, 'Z', [
      { id: a, qty: 1 },
      { id: b, qty: 1 },
      { id: c, qty: 1 },
    ])
    const r = await ingestOrder(db, order([{ productId: z, qty: 1 }]), { now: T0 })
    const sh = await db.shortage.findMany({ where: { orderId: r.orderId! } })
    const poProdukcie = new Map(sh.map((s) => [s.productId, s.presale]))
    expect(poProdukcie.get(a)).toBe(true)
    expect(poProdukcie.get(b)).toBe(false)
    expect(poProdukcie.get(c)).toBe(false)
    await expectInvariants(db)
  })

  it('c3: część zestawów zarezerwowana, składnik ze stanu pokrywał całość przed rezerwacją → reszta czeka jako przedsprzedaż', async () => {
    // B ma dokładnie tyle, ile trzeba na 3 zestawy; po rezerwacji 1 zestawu zostają 2, czyli mniej niż 3.
    // O znaczniku decyduje stan sprzed rezerwacji, więc B nie jest zwykłym brakiem.
    const a = await product(db, 'A', 1)
    const b = await product(db, 'B', 3)
    await db.product.update({ where: { id: a }, data: { presale: true } })
    const z = await bundle(db, 'Z', [
      { id: a, qty: 1 },
      { id: b, qty: 1 },
    ])
    const r = await ingestOrder(db, order([{ productId: z, qty: 3 }]), { now: T0 })
    expect(r).toMatchObject({ reservedUnits: 1, shortUnits: 2 })
    const sh = await db.shortage.findMany({ where: { orderId: r.orderId! } })
    const poProdukcie = new Map(sh.map((s) => [s.productId, s]))
    expect(poProdukcie.get(a)).toMatchObject({ qtyBase: 2, presale: true })
    expect(poProdukcie.get(b)).toMatchObject({ qtyBase: 2, presale: true })
    await expectInvariants(db)
  })

  it('c4: część zestawów zarezerwowana, zwykły składnik nie pokrywa całości → zwykły brak', async () => {
    const a = await product(db, 'A', 1)
    const b = await product(db, 'B', 2)
    await db.product.update({ where: { id: a }, data: { presale: true } })
    const z = await bundle(db, 'Z', [
      { id: a, qty: 1 },
      { id: b, qty: 1 },
    ])
    const r = await ingestOrder(db, order([{ productId: z, qty: 3 }]), { now: T0 })
    expect(r).toMatchObject({ reservedUnits: 1, shortUnits: 2 })
    const sh = await db.shortage.findMany({ where: { orderId: r.orderId! } })
    const poProdukcie = new Map(sh.map((s) => [s.productId, s.presale]))
    expect(poProdukcie.get(a)).toBe(true)
    expect(poProdukcie.get(b)).toBe(false)
    await expectInvariants(db)
  })
})

describe('przedsprzedaż: termin oczekiwania i dostawa', () => {
  const DZIEN = 24 * 60 * 60_000
  const at = (ms: number) => new Date(T0.getTime() + ms)
  const wPrzedsprzedazy = async (nazwa: string) => {
    const id = await product(db, nazwa, 0)
    await db.product.update({ where: { id }, data: { presale: true, presaleLimit: 100 } })
    return id
  }

  it('e: zamówienie tylko z przedsprzedaży bez stanu → bez terminu oczekiwania, po 30 dniach nie idzie do wyjaśnienia', async () => {
    const a = await wPrzedsprzedazy('A')
    const r = await ingestOrder(db, order([{ productId: a, qty: 2 }]), { now: T0 })
    const przed = await db.order.findUniqueOrThrow({ where: { id: r.orderId! } })
    expect(przed.shortageWaitUntil).toBeNull()
    await runReservationExpiry(db, { now: at(30 * DZIEN) })
    const po = await db.order.findUniqueOrThrow({ where: { id: r.orderId! } })
    expect(po.status).toBe(przed.status)
    expect(po.status).not.toBe('DO_WYJASNIENIA')
    expect(po.shortageWaitUntil).toBeNull()
    await expectInvariants(db)
  })

  it('f: kontrola, produkt bez przedsprzedaży bez stanu dalej dostaje termin oczekiwania', async () => {
    const a = await product(db, 'A', 0)
    const r = await ingestOrder(db, order([{ productId: a, qty: 1 }]), { now: T0 })
    expect((await db.order.findUniqueOrThrow({ where: { id: r.orderId! } })).shortageWaitUntil).not.toBeNull()
  })

  it('g: dostawa pełna → brak rozwiązany, flaga zdjęta, przedsprzedaż wyłączona z wpisem w historii i alertem', async () => {
    const a = await wPrzedsprzedazy('A')
    const r = await ingestOrder(db, order([{ productId: a, qty: 2 }]), { now: T0 })
    await applyStockRead(db, { productId: a, countBase: 2, requestSentAt: at(60_000) }, { now: at(60_000) })
    await processAllocateEvents(db, { now: at(60_000) })
    expect((await db.shortage.findMany({ where: { orderId: r.orderId! } })).map((s) => s.state)).toEqual(['RESOLVED'])
    const o = await db.order.findUniqueOrThrow({ where: { id: r.orderId! } })
    expect((o.flags as Record<string, unknown> | null)?.brakuje ?? false).toBe(false)
    const p = await db.product.findUniqueOrThrow({ where: { id: a }, select: { presale: true, presaleLimit: true } })
    expect(p).toEqual({ presale: false, presaleLimit: 100 })
    expect(await db.auditLog.count({ where: { entity: 'Product', entityId: a, actorId: 'system:allocate' } })).toBe(1)
    expect(await db.alert.count({ where: { kind: 'PRZEDSPRZEDAZ_ZAKONCZONA', ref: a } })).toBe(1)
    await expectInvariants(db)
  })

  it('h: dostawa częściowa (2 zamówienia po 1 szt., przychodzi 1) → drugie czeka dalej bez terminu, przedsprzedaż wyłączona', async () => {
    const a = await wPrzedsprzedazy('A')
    const r1 = await ingestOrder(db, order([{ productId: a, qty: 1 }], { createdAtChannel: at(0) }), { now: at(0) })
    const r2 = await ingestOrder(db, order([{ productId: a, qty: 1 }], { createdAtChannel: at(60_000) }), { now: at(60_000) })
    await applyStockRead(db, { productId: a, countBase: 1, requestSentAt: at(120_000) }, { now: at(120_000) })
    await processAllocateEvents(db, { now: at(120_000) })
    expect((await db.shortage.findMany({ where: { orderId: r1.orderId! } })).map((s) => s.state)).toEqual(['RESOLVED'])
    const sh2 = await db.shortage.findMany({ where: { orderId: r2.orderId! } })
    expect(sh2.map((s) => [s.state, s.presale])).toEqual([['OPEN', true]])
    expect((await db.order.findUniqueOrThrow({ where: { id: r2.orderId! } })).shortageWaitUntil).toBeNull()
    expect((await db.product.findUniqueOrThrow({ where: { id: a } })).presale).toBe(false)
    await expectInvariants(db)
  })

  it('i: dostawa bez czekających zamówień → przedsprzedaż też gaśnie', async () => {
    const a = await wPrzedsprzedazy('A')
    await applyStockRead(db, { productId: a, countBase: 5, requestSentAt: at(60_000) }, { now: at(60_000) })
    await processAllocateEvents(db, { now: at(60_000) })
    expect((await db.product.findUniqueOrThrow({ where: { id: a } })).presale).toBe(false)
    expect(await db.alert.count({ where: { kind: 'PRZEDSPRZEDAZ_ZAKONCZONA', ref: a } })).toBe(1)
    await expectInvariants(db)
  })

  it('j: tryb bez limitu, dostawa → towar dla czekających, przedsprzedaż zostaje włączona, bez alertu o końcu', async () => {
    const a = await wPrzedsprzedazy('A')
    await db.product.update({ where: { id: a }, data: { presaleUnlimited: true, presaleLimit: 20 } })
    const r = await ingestOrder(db, order([{ productId: a, qty: 2 }]), { now: T0 })
    await applyStockRead(db, { productId: a, countBase: 2, requestSentAt: at(60_000) }, { now: at(60_000) })
    await processAllocateEvents(db, { now: at(60_000) })
    expect((await db.shortage.findMany({ where: { orderId: r.orderId! } })).map((s) => s.state)).toEqual(['RESOLVED'])
    const p = await db.product.findUniqueOrThrow({ where: { id: a }, select: { presale: true, presaleUnlimited: true } })
    expect(p).toEqual({ presale: true, presaleUnlimited: true })
    expect(await db.auditLog.count({ where: { entity: 'Product', entityId: a, actorId: 'system:allocate' } })).toBe(0)
    expect(await db.alert.count({ where: { kind: 'PRZEDSPRZEDAZ_ZAKONCZONA', ref: a } })).toBe(0)
    await expectInvariants(db)
  })
})

describe('przedsprzedaż: wartości domyślne', () => {
  it('d: nowe kolumny produktu, braku i polityki mają wartości domyślne', async () => {
    const a = await product(db, 'A', 0)
    expect(await db.product.findUniqueOrThrow({ where: { id: a }, select: { presale: true, presaleLimit: true, presaleShipFrom: true } })).toEqual({
      presale: false,
      presaleLimit: null,
      presaleShipFrom: null,
    })
    const r = await ingestOrder(db, order([{ productId: a, qty: 1 }]), { now: T0 })
    const brak = await db.shortage.findFirstOrThrow({ where: { orderId: r.orderId! } })
    expect(brak.presale).toBe(false)
    const pol = await db.reservationPolicy.upsert({ where: { organizationId: ORG_A }, create: { organizationId: ORG_A }, update: {} })
    expect(pol.presaleSplitMode).toBe('WAIT_ALL')
  })

  it('d2: limit puli nie może być ujemny (CHECK w migracji)', async () => {
    const a = await product(db, 'A', 0)
    await expect(db.product.update({ where: { id: a }, data: { presaleLimit: -1 } })).rejects.toThrow()
  })
})

describe('przedsprzedaż: alert po terminie wysyłki', () => {
  // T0 = 15.10.2026 w Warszawie
  const WCZORAJ = new Date('2026-10-14T00:00:00Z')
  const DZIS = new Date('2026-10-15T00:00:00Z')
  const ustaw = async (nazwa: string, data: Record<string, unknown>) => {
    const id = await product(db, nazwa, 0)
    await db.product.update({ where: { id }, data })
    return id
  }
  const alerty = (ref: string) => db.alert.findMany({ where: { kind: 'PRZEDSPRZEDAZ_PO_TERMINIE', ref } })

  it('a: pula, data wczoraj → jeden alert, drugi przebieg nie dubluje', async () => {
    const a = await ustaw('A', { presale: true, presaleLimit: 10, presaleShipFrom: WCZORAJ })
    expect(await alertyPrzedsprzedazyPoTerminie(db, T0)).toBe(1)
    await runReservationExpiry(db, { now: T0 })
    const al = await alerty(a)
    expect(al).toHaveLength(1)
    expect(al[0]!.message).toBe('Przedsprzedaż po terminie: wysyłka miała ruszyć 14.10, towaru nie ma na stanie')
    expect(al[0]!.dedupeKey).toBe(`przedsprzedaz-po-terminie:${a}:2026-10-14`)
  })

  it('a2: dzień liczony w Warszawie (23:30 UTC 14.10 to już 15.10)', async () => {
    const a = await ustaw('A', { presale: true, presaleShipFrom: WCZORAJ })
    expect(await alertyPrzedsprzedazyPoTerminie(db, new Date('2026-10-14T23:30:00Z'))).toBe(1)
    expect(await alerty(a)).toHaveLength(1)
  })

  it('b: data dziś → brak alertu', async () => {
    const a = await ustaw('A', { presale: true, presaleShipFrom: DZIS })
    expect(await alertyPrzedsprzedazyPoTerminie(db, T0)).toBe(0)
    expect(await alerty(a)).toHaveLength(0)
  })

  it('c: bez daty → brak alertu', async () => {
    const a = await ustaw('A', { presale: true })
    expect(await alertyPrzedsprzedazyPoTerminie(db, T0)).toBe(0)
    expect(await alerty(a)).toHaveLength(0)
  })

  it('d: bez limitu, data wczoraj, nikt nie czeka → brak alertu', async () => {
    const a = await ustaw('A', { presale: true, presaleUnlimited: true, presaleShipFrom: WCZORAJ })
    expect(await alertyPrzedsprzedazyPoTerminie(db, T0)).toBe(0)
    expect(await alerty(a)).toHaveLength(0)
  })

  it('e: bez limitu, data wczoraj, otwarty brak przedsprzedaży → alert z liczbą zamówień', async () => {
    const a = await ustaw('A', { presale: true, presaleUnlimited: true, presaleShipFrom: WCZORAJ })
    const r = await ingestOrder(db, order([{ productId: a, qty: 2 }]), { now: T0 })
    expect(await db.shortage.count({ where: { orderId: r.orderId!, presale: true, state: 'OPEN' } })).toBe(1)
    expect(await alertyPrzedsprzedazyPoTerminie(db, T0)).toBe(1)
    const al = await alerty(a)
    expect(al.map((x) => x.message)).toEqual(['Przedsprzedaż po terminie: wysyłka miała ruszyć 14.10, towaru nie ma na stanie, czeka zamówień: 1'])
  })

  it('f: produkt bez przedsprzedaży z datą wczoraj → brak alertu', async () => {
    const a = await ustaw('A', { presale: false, presaleShipFrom: WCZORAJ })
    expect(await alertyPrzedsprzedazyPoTerminie(db, T0)).toBe(0)
    expect(await alerty(a)).toHaveLength(0)
  })
})
