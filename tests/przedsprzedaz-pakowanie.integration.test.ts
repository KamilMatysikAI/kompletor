// Przedsprzedaż przy pakowaniu: zamówienie mieszane (towar na stanie + towar w przedsprzedaży bez stanu) czeka na
// dostawę: pakowanie odmawia, kolejka go nie pokazuje, stanowisko widzi „czeka na towar”. Tryb „SPLIT” sam niczego nie
// zwalnia: zamówienie główne idzie do pakowania dopiero po wydzieleniu dosyłki (bez zwrotu pieniędzy) albo po decyzji
// „wyślij resztę”. Zwykły brak (bez przedsprzedaży) zachowuje się jak przed zmianą. Dane wyłącznie testowe.
import { afterAll, beforeEach, describe, expect, it } from 'vitest'
import { zdecydujMasowo } from '@/lib/panel/braki'
import { accounts } from '@/lib/panel/dane'
import { queueRows } from '@/lib/pakowanie/dane'
import { applyStockRead } from '@/lib/rdzen/lustro'
import { processAllocateEvents } from '@/lib/rdzen/przydzial'
import { dosylkaPrzedsprzedazy } from '@/lib/rdzen/przedsprzedaz-split'
import { startPicking } from '@/lib/rdzen/przejscia'
import { PackError, packOrder } from '@/lib/rdzen/rozchod'
import { przeszkodyPakowania, type ZlecenieSciezki } from '@/lib/rdzen/sciezka'
import { TransitionError } from '@/lib/rdzen/statusy'
import { ingestOrder } from '@/lib/rdzen/zamowienia'
import { wczytajZamowienia } from '@/lib/stanowisko/zamowienia'
import { ORG_A, testDb, truncateAll } from './db'
import { expectInvariants, order, product, seedBase, T0 } from './rdzen-fixtures'

const db = testDb()
beforeEach(async () => {
  await truncateAll(db)
  await seedBase(db)
})
afterAll(() => db.$disconnect())

const at = (ms: number) => new Date(T0.getTime() + ms)
const GODZINA = 60 * 60_000

async function wPrzedsprzedazy(sku: string) {
  const id = await product(db, sku, 0)
  await db.product.update({ where: { id }, data: { presale: true, presaleLimit: 100 } })
  return id
}

/** Opłacone zamówienie mieszane: 1 szt. towaru na stanie + 2 szt. towaru w przedsprzedaży bez stanu. */
async function mieszane() {
  const naStanie = await product(db, 'NA-STANIE', 5)
  const presale = await wPrzedsprzedazy('PRZEDSPRZEDAZ')
  const r = await ingestOrder(db, order([{ productId: naStanie, qty: 1 }, { productId: presale, qty: 2 }]), { now: T0 })
  return { orderId: r.orderId!, naStanie, presale }
}

async function idsWKolejce(now = at(GODZINA)) {
  const { rows } = await queueRows(db, now, await accounts(db), 500)
  return rows.map((r) => r.id)
}

const politykaSplit = () =>
  db.reservationPolicy.upsert({ where: { organizationId: ORG_A }, create: { organizationId: ORG_A, presaleSplitMode: 'SPLIT' }, update: { presaleSplitMode: 'SPLIT' } })

describe('przedsprzedaż: wstrzymanie pakowania w trybie WAIT_ALL', () => {
  it('a: pakowanie odmawia, brak zostaje OPEN, rezerwacja towaru na stanie zostaje ACTIVE', async () => {
    const { orderId, naStanie, presale } = await mieszane()
    await expect(packOrder(db, orderId, { now: at(GODZINA) })).rejects.toBeInstanceOf(PackError)
    const braki = await db.shortage.findMany({ where: { orderId } })
    expect(braki.map((s) => [s.productId, s.state, s.presale])).toEqual([[presale, 'OPEN', true]])
    const rez = await db.reservation.findMany({ where: { orderId, productId: naStanie } })
    expect(rez.map((x) => x.state)).toEqual(['ACTIVE'])
    await expectInvariants(db)
  })

  it('b: zamówienie czekające nie jest w kolejce, zamówienie kontrolne bez braków jest', async () => {
    const { orderId } = await mieszane()
    const kontrolny = await product(db, 'KONTROLA', 5)
    const k = await ingestOrder(db, order([{ productId: kontrolny, qty: 1 }]), { now: T0 })
    const ids = await idsWKolejce()
    expect(ids).not.toContain(orderId)
    expect(ids).toContain(k.orderId!)
  })

  it('c: stanowisko widzi przedsprzedaż i czekanie na towar', async () => {
    const { orderId } = await mieszane()
    const [z] = await wczytajZamowienia(db, [orderId])
    expect(z?.przedsprzedaz).toBe(true)
    expect(z?.czekaNaTowar).toBe(true)
  })

  it('d: po dostawie pokrywającej brak zamówienie wraca do kolejki i się pakuje', async () => {
    const { orderId, presale } = await mieszane()
    await applyStockRead(db, { productId: presale, countBase: 2, requestSentAt: at(60_000) }, { now: at(60_000) })
    await processAllocateEvents(db, { now: at(60_000) })
    expect(await idsWKolejce()).toContain(orderId)
    const wynik = await packOrder(db, orderId, { now: at(GODZINA) })
    expect(wynik).toMatchObject({ status: 'SPAKOWANE', refund: 0, codReduced: 0 })
    await expectInvariants(db)
  })

  it('g: ścieżka zwraca przeszkodę PRZEDSPRZEDAZ, także przy zleceniu z brakami', async () => {
    const { orderId } = await mieszane()
    for (const zBrakami of [false, true]) {
      const p = await przeszkodyPakowania(db, orderId, { zBrakami } as ZlecenieSciezki, at(GODZINA))
      expect(p?.kod).toBe('PRZEDSPRZEDAZ')
    }
  })
})

const flagaTrybu = async (orderId: string, tryb: 'WAIT_ALL' | 'SPLIT') => {
  const o = await db.order.findUniqueOrThrow({ where: { id: orderId }, select: { flags: true } })
  await db.order.update({ where: { id: orderId }, data: { flags: { ...((o.flags as Record<string, unknown> | null) ?? {}), przedsprzedazTryb: tryb } } })
}

describe('przedsprzedaż: tryb SPLIT i zwykły brak', () => {
  it('e: polityka SPLIT bez podziału → poza kolejką, pakowanie odmawia, brak zostaje OPEN (bez zwrotu)', async () => {
    await politykaSplit()
    const { orderId } = await mieszane()
    expect(await idsWKolejce()).not.toContain(orderId)
    await expect(packOrder(db, orderId, { now: at(GODZINA) })).rejects.toBeInstanceOf(PackError)
    expect((await db.shortage.findMany({ where: { orderId } })).map((s) => s.state)).toEqual(['OPEN'])
    await expectInvariants(db)
  })

  it('e1: polityka SPLIT po wydzieleniu dosyłki → główne w kolejce i pakuje się bez zwrotu, dosyłka czeka', async () => {
    await politykaSplit()
    const { orderId } = await mieszane()
    const r = await dosylkaPrzedsprzedazy(db, orderId, { now: at(60_000) })
    if (r.wynik !== 'PODZIELONE') throw new Error(`oczekiwany podział, jest ${r.wynik}`)
    const ids = await idsWKolejce()
    expect(ids).toContain(orderId)
    expect(ids).not.toContain(r.childOrderId)
    const wynik = await packOrder(db, orderId, { now: at(GODZINA) })
    expect(wynik).toMatchObject({ status: 'SPAKOWANE', refund: 0, codReduced: 0 })
    expect((await db.shortage.findMany({ where: { orderId } })).map((s) => s.state)).toEqual(['CANCELLED'])
    expect((await db.shortage.findMany({ where: { orderId: r.childOrderId } })).map((s) => [s.state, s.presale])).toEqual([['SHIP_LATER', true]])
    await expect(packOrder(db, r.childOrderId, { now: at(GODZINA) })).rejects.toBeInstanceOf(PackError)
    const [d] = await wczytajZamowienia(db, [r.childOrderId])
    expect(d?.czekaNaTowar).toBe(true)
    await expectInvariants(db)
  })

  it('e2: polityka SPLIT, zamówienie z nadpisaniem WAIT_ALL we flagach → poza kolejką', async () => {
    await politykaSplit()
    const { orderId } = await mieszane()
    await flagaTrybu(orderId, 'WAIT_ALL')
    expect(await idsWKolejce()).not.toContain(orderId)
    await expect(packOrder(db, orderId, { now: at(GODZINA) })).rejects.toBeInstanceOf(PackError)
  })

  it('e3: polityka domyślna, zamówienie z nadpisaniem SPLIT we flagach → dalej czeka, dopóki nie ma dosyłki', async () => {
    const { orderId } = await mieszane()
    await flagaTrybu(orderId, 'SPLIT')
    expect(await idsWKolejce()).not.toContain(orderId)
    await expect(packOrder(db, orderId, { now: at(GODZINA) })).rejects.toBeInstanceOf(PackError)
    expect((await dosylkaPrzedsprzedazy(db, orderId, { now: at(60_000) })).wynik).toBe('PODZIELONE')
    expect(await idsWKolejce()).toContain(orderId)
  })

  it('e4: decyzja „wyślij resztę” na pozycji z przedsprzedaży → pakuje się, brak idzie do zwrotu', async () => {
    const { orderId, presale } = await mieszane()
    const linia = await db.orderLine.findFirstOrThrow({ where: { orderId, productId: presale } })
    await db.shortageDecision.create({ data: { orderId, orderLineId: linia.id, action: 'WYSLIJ_RESZTE', dryRun: false, actorId: 'biuro' } })
    expect(await idsWKolejce()).toContain(orderId)
    const wynik = await packOrder(db, orderId, { now: at(GODZINA) })
    expect(wynik.status).toBe('SPAKOWANE')
    expect(wynik.refund).toBeGreaterThan(0)
    expect((await db.shortage.findMany({ where: { orderId } })).map((s) => s.state)).toEqual(['REFUND_PENDING'])
    await expectInvariants(db)
  })

  it('e5: decyzja „wyślij resztę” tylko w podglądzie (dryRun) niczego nie zwalnia', async () => {
    const { orderId, presale } = await mieszane()
    const linia = await db.orderLine.findFirstOrThrow({ where: { orderId, productId: presale } })
    await db.shortageDecision.create({ data: { orderId, orderLineId: linia.id, action: 'WYSLIJ_RESZTE', dryRun: true, actorId: 'biuro' } })
    await expect(packOrder(db, orderId, { now: at(GODZINA) })).rejects.toBeInstanceOf(PackError)
  })

  it('f: zwykły brak (produkt bez przedsprzedaży) → w kolejce i pakuje się jak dotąd', async () => {
    const naStanie = await product(db, 'NA-STANIE', 5)
    const bezStanu = await product(db, 'BEZ-STANU', 0)
    const r = await ingestOrder(db, order([{ productId: naStanie, qty: 1 }, { productId: bezStanu, qty: 1 }]), { now: T0 })
    const orderId = r.orderId!
    expect(await idsWKolejce()).toContain(orderId)
    const p = await przeszkodyPakowania(db, orderId, { zBrakami: true } as ZlecenieSciezki, at(GODZINA))
    expect(p?.kod).not.toBe('PRZEDSPRZEDAZ')
    const wynik = await packOrder(db, orderId, { now: at(GODZINA) })
    expect(wynik.status).toBe('SPAKOWANE')
    expect((await db.shortage.findMany({ where: { orderId } })).map((s) => [s.state, s.presale])).toEqual([['REFUND_PENDING', false]])
    await expectInvariants(db)
  })
})

describe('przedsprzedaż: przejście do zbierania', () => {
  const status = async (id: string) => (await db.order.findUniqueOrThrow({ where: { id }, select: { status: true } })).status

  it('h: WAIT_ALL z otwartym brakiem przedsprzedaży → zbieranie odrzucone, status bez zmian', async () => {
    const { orderId } = await mieszane()
    const przed = await status(orderId)
    await expect(startPicking(db, orderId, { now: at(GODZINA) })).rejects.toBeInstanceOf(TransitionError)
    await expect(startPicking(db, orderId, { now: at(GODZINA) })).rejects.toThrow(/czeka na towar z przedsprzedaży/)
    expect(await status(orderId)).toBe(przed)
    await expectInvariants(db)
  })

  it('i: nadpisanie SPLIT we flagach → zbieranie dalej odrzucone, a po wydzieleniu dosyłki dozwolone', async () => {
    const { orderId } = await mieszane()
    await flagaTrybu(orderId, 'SPLIT')
    await expect(startPicking(db, orderId, { now: at(GODZINA) })).rejects.toThrow(/czeka na towar z przedsprzedaży/)
    expect((await dosylkaPrzedsprzedazy(db, orderId, { now: at(60_000) })).wynik).toBe('PODZIELONE')
    expect(await startPicking(db, orderId, { now: at(GODZINA) })).toBe('ZBIERANIE')
    expect(await status(orderId)).toBe('ZBIERANIE')
    await expectInvariants(db)
  })

  it('j: zwykły brak (bez przedsprzedaży) → zbieranie dozwolone jak dotąd', async () => {
    const naStanie = await product(db, 'NA-STANIE', 5)
    const bezStanu = await product(db, 'BEZ-STANU', 0)
    const r = await ingestOrder(db, order([{ productId: naStanie, qty: 1 }, { productId: bezStanu, qty: 1 }]), { now: T0 })
    expect(await startPicking(db, r.orderId!, { now: at(GODZINA) })).toBe('ZBIERANIE')
    await expectInvariants(db)
  })
})

describe('przedsprzedaż: decyzje masowe z listy braków', () => {
  it('k: masowe „wyślij resztę” pomija pozycję z przedsprzedaży (zamówienie dalej czeka), zwykły brak dostaje decyzję jak dotąd', async () => {
    const { orderId, presale } = await mieszane()
    const linia = await db.orderLine.findFirstOrThrow({ where: { orderId, productId: presale } })
    const w = await zdecydujMasowo(db, [linia.id], 'WYSLIJ_RESZTE', 'biuro')
    expect(w.zapisane).toBe(0)
    expect(w.bledy.map((b) => b.orderLineId)).toEqual([linia.id])
    expect(await db.shortageDecision.count({ where: { orderLineId: linia.id } })).toBe(0)
    await expect(packOrder(db, orderId, { now: at(GODZINA) })).rejects.toBeInstanceOf(PackError)
  })
})
