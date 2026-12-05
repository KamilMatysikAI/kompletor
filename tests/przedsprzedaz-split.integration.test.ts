// Automat dosyłki przedsprzedaży (tryb „SPLIT”): pozycje czekające na towar z przedsprzedaży przechodzą do jednej
// paczki dosyłki, reszta zamówienia może iść do pakowania. Zamówienia, których nie da się podzielić, czekają
// z powodem we flagach. Dane wyłącznie testowe.
import { afterAll, beforeEach, describe, expect, it } from 'vitest'
import { shipLater } from '@/lib/rdzen/brakuje'
import { dosylkaPrzedsprzedazy, przebiegDosylekPrzedsprzedazy } from '@/lib/rdzen/przedsprzedaz-split'
import { czekaNaPrzedsprzedaz, flagsOf } from '@/lib/rdzen/rezerwacja'
import { ingestOrder, markPaid } from '@/lib/rdzen/zamowienia'
import { ORG_A, testDb, truncateAll } from './db'
import { bundle, expectInvariants, order, product, seedBase, T0 } from './rdzen-fixtures'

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

const polityka = (presaleSplitMode: 'SPLIT' | 'WAIT_ALL') =>
  db.reservationPolicy.upsert({ where: { organizationId: ORG_A }, create: { organizationId: ORG_A, presaleSplitMode }, update: { presaleSplitMode } })

async function zamowienie(lines: { productId: string; qty: number }[], over: Parameters<typeof order>[1] = {}) {
  const r = await ingestOrder(db, order(lines, over), { now: T0 })
  return r.orderId!
}

const powod = async (orderId: string) => flagsOf(await db.order.findUniqueOrThrow({ where: { id: orderId } })).przedsprzedazPowod

describe('dosyłka przedsprzedaży', () => {
  it('a, b: opłacone mieszane w trybie SPLIT → jedna dosyłka z brakiem przedsprzedaży; drugie wywołanie nic nie zmienia', async () => {
    await polityka('SPLIT')
    const naStanie = await product(db, 'NA-STANIE', 5)
    const presale = await wPrzedsprzedazy('PRZEDSPRZEDAZ')
    const orderId = await zamowienie([{ productId: naStanie, qty: 1 }, { productId: presale, qty: 2 }])

    const r = await dosylkaPrzedsprzedazy(db, orderId, { now: at(M) })
    expect(r).toMatchObject({ wynik: 'PODZIELONE', units: 2 })
    if (r.wynik !== 'PODZIELONE') throw new Error('oczekiwany podział')
    const child = await db.order.findUniqueOrThrow({ where: { id: r.childOrderId } })
    expect(child.parentOrderId).toBe(orderId)
    const brakiDziecka = await db.shortage.findMany({ where: { orderId: child.id } })
    expect(brakiDziecka.map((s) => [s.productId, s.state, s.presale, s.qtyBase])).toEqual([[presale, 'SHIP_LATER', true, 2]])
    expect(await db.shortage.count({ where: { orderId, state: { in: ['OPEN', 'SHIP_LATER'] } } })).toBe(0)
    const rodzic = await db.order.findUniqueOrThrow({ where: { id: orderId } })
    expect(await czekaNaPrzedsprzedaz(db, rodzic)).toBe(false)
    expect(flagsOf(rodzic).przedsprzedazPowod).toBeUndefined()
    const zdarzenia = await db.orderEvent.findMany({ where: { orderId, kind: { in: ['DOSLE_POZNIEJ', 'PRZEDSPRZEDAZ_DOSYLKA'] } } })
    expect(zdarzenia.map((e) => [e.kind, e.actorId]).sort()).toEqual([
      ['DOSLE_POZNIEJ', 'system:przedsprzedaz'],
      ['PRZEDSPRZEDAZ_DOSYLKA', 'system:przedsprzedaz'],
    ])

    expect(await dosylkaPrzedsprzedazy(db, orderId, { now: at(2 * M) })).toEqual({ wynik: 'BEZ_ZMIAN' })
    expect(await db.order.count({ where: { parentOrderId: orderId } })).toBe(1)
    await expectInvariants(db)
  })

  it('c: dwie pozycje z przedsprzedaży i jedna zwykła → jedno dziecko z dwiema pozycjami', async () => {
    await polityka('SPLIT')
    const naStanie = await product(db, 'NA-STANIE', 5)
    const p1 = await wPrzedsprzedazy('PRZEDSPRZEDAZ-1')
    const p2 = await wPrzedsprzedazy('PRZEDSPRZEDAZ-2')
    const orderId = await zamowienie([{ productId: naStanie, qty: 1 }, { productId: p1, qty: 1 }, { productId: p2, qty: 3 }])

    const r = await dosylkaPrzedsprzedazy(db, orderId, { now: at(M) })
    expect(r).toMatchObject({ wynik: 'PODZIELONE', units: 4 })
    expect(await db.order.count({ where: { parentOrderId: orderId } })).toBe(1)
    if (r.wynik !== 'PODZIELONE') throw new Error('oczekiwany podział')
    const linie = await db.orderLine.findMany({ where: { orderId: r.childOrderId } })
    expect(linie.map((l) => [l.productId, l.qty]).sort()).toEqual([[p1, 1], [p2, 3]].sort())
    const ev = await db.orderEvent.findFirstOrThrow({ where: { orderId, kind: 'DOSLE_POZNIEJ' } })
    expect((ev.data as { units: number; lines: unknown[] }).units).toBe(4)
    expect((ev.data as { lines: unknown[] }).lines).toHaveLength(2)
    await expectInvariants(db)
  })

  it('d: tryb WAIT_ALL → bez zmian', async () => {
    await polityka('WAIT_ALL')
    const naStanie = await product(db, 'NA-STANIE', 5)
    const presale = await wPrzedsprzedazy('PRZEDSPRZEDAZ')
    const orderId = await zamowienie([{ productId: naStanie, qty: 1 }, { productId: presale, qty: 1 }])
    expect(await dosylkaPrzedsprzedazy(db, orderId, { now: at(M) })).toEqual({ wynik: 'BEZ_ZMIAN' })
    expect(await db.order.count({ where: { parentOrderId: orderId } })).toBe(0)
  })

  it('e: pobranie → czeka z powodem we flagach', async () => {
    await polityka('SPLIT')
    const naStanie = await product(db, 'NA-STANIE', 5)
    const presale = await wPrzedsprzedazy('PRZEDSPRZEDAZ')
    const orderId = await zamowienie([{ productId: naStanie, qty: 1 }, { productId: presale, qty: 1 }], { paymentState: 'COD' })
    const r = await dosylkaPrzedsprzedazy(db, orderId, { now: at(M) })
    expect(r).toEqual({ wynik: 'CZEKA', powod: 'Zamówienie za pobraniem czeka w całości.' })
    expect(await powod(orderId)).toBe('Zamówienie za pobraniem czeka w całości.')
    expect(await db.order.count({ where: { parentOrderId: orderId } })).toBe(0)
  })

  it('f: same pozycje z przedsprzedaży (nic zarezerwowanego) → czeka', async () => {
    await polityka('SPLIT')
    const presale = await wPrzedsprzedazy('PRZEDSPRZEDAZ')
    const orderId = await zamowienie([{ productId: presale, qty: 2 }])
    const r = await dosylkaPrzedsprzedazy(db, orderId, { now: at(M) })
    expect(r).toEqual({ wynik: 'CZEKA', powod: 'Nie ma czego wysłać od razu: całe zamówienie czeka na towar.' })
  })

  it('g: zwykły brak obok przedsprzedaży → czeka', async () => {
    await polityka('SPLIT')
    const naStanie = await product(db, 'NA-STANIE', 5)
    const bezStanu = await product(db, 'BEZ-STANU', 0)
    const presale = await wPrzedsprzedazy('PRZEDSPRZEDAZ')
    const orderId = await zamowienie([{ productId: naStanie, qty: 1 }, { productId: bezStanu, qty: 1 }, { productId: presale, qty: 1 }])
    const r = await dosylkaPrzedsprzedazy(db, orderId, { now: at(M) })
    expect(r).toEqual({ wynik: 'CZEKA', powod: 'Zamówienie ma też zwykły brak towaru: najpierw decyzja o braku.' })
  })

  it('h: nieopłacone czeka, po wpłacie dzieli się i powód znika', async () => {
    await polityka('SPLIT')
    const naStanie = await product(db, 'NA-STANIE', 5)
    const presale = await wPrzedsprzedazy('PRZEDSPRZEDAZ')
    const orderId = await zamowienie([{ productId: naStanie, qty: 1 }, { productId: presale, qty: 1 }], { paymentState: 'UNPAID' })
    expect(await dosylkaPrzedsprzedazy(db, orderId, { now: at(M) })).toEqual({ wynik: 'CZEKA', powod: 'Zamówienie nie jest jeszcze opłacone.' })
    expect(await powod(orderId)).toBe('Zamówienie nie jest jeszcze opłacone.')
    // drugie wywołanie z tym samym powodem nie zmienia zamówienia
    const przed = (await db.order.findUniqueOrThrow({ where: { id: orderId } })).updatedAt
    await dosylkaPrzedsprzedazy(db, orderId, { now: at(2 * M) })
    expect((await db.order.findUniqueOrThrow({ where: { id: orderId } })).updatedAt).toEqual(przed)

    await markPaid(db, orderId, 'PAID', { now: at(3 * M) })
    const r = await dosylkaPrzedsprzedazy(db, orderId, { now: at(4 * M) })
    expect(r).toMatchObject({ wynik: 'PODZIELONE', units: 1 })
    expect(await powod(orderId)).toBeUndefined()
    await expectInvariants(db)
  })

  it('i: ręczne „Dośle później” dla jednej pozycji działa jak dotąd', async () => {
    const b = await product(db, 'BEZ-STANU', 0)
    const orderId = await zamowienie([{ productId: b, qty: 2 }])
    const line = await db.orderLine.findFirstOrThrow({ where: { orderId, productId: b } })
    const r = await shipLater(db, line.id, { now: at(M) })
    expect(Object.keys(r).sort()).toEqual(['childOrderId', 'units'])
    expect(r.units).toBe(2)
    const root = await db.order.findUniqueOrThrow({ where: { id: orderId } })
    const child = await db.order.findUniqueOrThrow({ where: { id: r.childOrderId } })
    expect(child).toMatchObject({ parentOrderId: orderId, packageNo: 2, externalId: `${root.externalId}#dosle-2`, channelNumber: null })
    expect((await db.orderLine.findUniqueOrThrow({ where: { id: line.id } })).qtyRejected).toBe(2)
    const ev = await db.orderEvent.findFirstOrThrow({ where: { orderId, kind: 'DOSLE_POZNIEJ' } })
    expect(ev.data).toEqual({ childOrderId: r.childOrderId, units: 2 })
    expect(ev.actorId).toBe('panel')
    await expect(shipLater(db, line.id, { now: at(2 * M) })).rejects.toThrow('Brak otwartych braków na tej pozycji')
    await expectInvariants(db)
  })

  /** Opłacone zamówienie mieszane (pozycja na stanie + przedsprzedaż) w trybie SPLIT. */
  async function mieszane(over: Parameters<typeof order>[1] = {}) {
    await polityka('SPLIT')
    const naStanie = await product(db, 'NA-STANIE', 5)
    const presale = await wPrzedsprzedazy('PRZEDSPRZEDAZ')
    const orderId = await zamowienie([{ productId: naStanie, qty: 1 }, { productId: presale, qty: 1 }], over)
    const linia = await db.orderLine.findFirstOrThrow({ where: { orderId, productId: presale } })
    return { orderId, linia }
  }

  it('p: decyzja „wyślij resztę” na pozycji z przedsprzedaży → bez dosyłki, bez powodu', async () => {
    const { orderId, linia } = await mieszane()
    await db.shortageDecision.create({ data: { orderId, orderLineId: linia.id, action: 'WYSLIJ_RESZTE', dryRun: false, actorId: 'biuro' } })
    expect(await dosylkaPrzedsprzedazy(db, orderId, { now: at(M) })).toEqual({ wynik: 'BEZ_ZMIAN' })
    expect(await db.order.count({ where: { parentOrderId: orderId } })).toBe(0)
    expect(await powod(orderId)).toBeUndefined()
  })

  it('q: decyzja „poczekaj” na pozycji z przedsprzedaży → czeka w całości', async () => {
    const { orderId, linia } = await mieszane()
    await db.shortageDecision.create({ data: { orderId, orderLineId: linia.id, action: 'POCZEKAJ', dryRun: false, actorId: 'biuro' } })
    const oczekiwany = 'Na pozycji jest decyzja „poczekaj”: zamówienie czeka w całości.'
    expect(await dosylkaPrzedsprzedazy(db, orderId, { now: at(M) })).toEqual({ wynik: 'CZEKA', powod: oczekiwany })
    expect(await powod(orderId)).toBe(oczekiwany)
    expect(await db.order.count({ where: { parentOrderId: orderId } })).toBe(0)
  })

  it('r: wystawiona faktura na zamówienie → czeka', async () => {
    const { orderId } = await mieszane()
    await db.invoiceAttempt.create({ data: { orderId, packageNo: 1, attemptNo: 1, idExternal: `${orderId}/1/1`, state: 'ISSUED', wfirmaDocId: 'FV/T/1' } })
    expect(await dosylkaPrzedsprzedazy(db, orderId, { now: at(M) })).toEqual({ wynik: 'CZEKA', powod: 'Zamówienie ma już dokument sprzedaży: dosyłki nie da się zafakturować osobno.' })
    expect(await db.order.count({ where: { parentOrderId: orderId } })).toBe(0)
  })

  it('s: wysyłka przez Allegro → czeka w całości', async () => {
    const { orderId } = await mieszane()
    await db.order.update({ where: { id: orderId }, data: { carrier: 'ALLEGRO' } })
    expect(await dosylkaPrzedsprzedazy(db, orderId, { now: at(M) })).toEqual({
      wynik: 'CZEKA',
      powod: 'Zamówienie z wysyłką Allegro czeka w całości: drugiej paczki nie da się nadać przez Wysyłam z Allegro.',
    })
    expect(await db.order.count({ where: { parentOrderId: orderId } })).toBe(0)
  })

  it('t: zestaw ze składnikiem w przedsprzedaży i zwykłym na stanie → cały zestaw w dosyłce', async () => {
    await polityka('SPLIT')
    const naStanie = await product(db, 'NA-STANIE', 5)
    const skladnikA = await wPrzedsprzedazy('SKLADNIK-A')
    const skladnikB = await product(db, 'SKLADNIK-B', 10)
    const zestaw = await bundle(db, 'ZESTAW', [{ id: skladnikA, qty: 1 }, { id: skladnikB, qty: 1 }])
    const orderId = await zamowienie([{ productId: naStanie, qty: 1 }, { productId: zestaw, qty: 1 }])
    const r = await dosylkaPrzedsprzedazy(db, orderId, { now: at(M) })
    expect(r).toMatchObject({ wynik: 'PODZIELONE' })
    if (r.wynik !== 'PODZIELONE') throw new Error('oczekiwany podział')
    const linie = await db.orderLine.findMany({ where: { orderId: r.childOrderId } })
    expect(linie.map((l) => [l.productId, l.qty])).toEqual([[zestaw, 1]])
    await expectInvariants(db)
  })
})

describe('przebieg workera: dosyłki przedsprzedaży', () => {
  const praca = (statusMode: 'PRACA' | 'CIEN' = 'PRACA') => db.channelConfig.updateMany({ data: { statusMode } })
  const POZA_OKNEM = new Date('2026-03-02T10:03:00Z')
  const W_OKNIE = new Date('2026-03-02T10:10:00Z')

  async function mieszane(over: Parameters<typeof order>[1] = {}) {
    const naStanie = await product(db, `NA-STANIE-${Math.random().toString(36).slice(2, 8)}`, 5)
    const presale = await wPrzedsprzedazy(`PRZEDSPRZEDAZ-${Math.random().toString(36).slice(2, 8)}`)
    return zamowienie([{ productId: naStanie, qty: 1 }, { productId: presale, qty: 1 }], over)
  }

  it('j: firma bez przedsprzedaży → nic nie sprawdza', async () => {
    await polityka('SPLIT')
    await praca()
    const naStanie = await product(db, 'NA-STANIE', 5)
    await zamowienie([{ productId: naStanie, qty: 1 }])
    expect(await przebiegDosylekPrzedsprzedazy(db, { now: POZA_OKNEM })).toEqual({ sprawdzone: 0, podzielone: 0, czeka: 0, bledy: 0 })
  })

  it('k: konto w PRACY i polityka SPLIT → przyjęte opłacone zamówienie mieszane dzieli się w przebiegu; drugi przebieg nic nie robi', async () => {
    await polityka('SPLIT')
    await praca()
    const orderId = await mieszane()
    expect(await przebiegDosylekPrzedsprzedazy(db, { now: POZA_OKNEM })).toEqual({ sprawdzone: 1, podzielone: 1, czeka: 0, bledy: 0 })
    const dzieci = await db.order.findMany({ where: { parentOrderId: orderId } })
    expect(dzieci.map((d) => d.externalId.endsWith('#dosle-2'))).toEqual([true])
    expect(await czekaNaPrzedsprzedaz(db, { id: orderId })).toBe(false)
    expect(await przebiegDosylekPrzedsprzedazy(db, { now: POZA_OKNEM })).toEqual({ sprawdzone: 0, podzielone: 0, czeka: 0, bledy: 0 })
    expect(await db.order.count({ where: { parentOrderId: orderId } })).toBe(1)
    await expectInvariants(db)
  })

  it('l: konto w podglądzie albo polityka WAIT_ALL → przebieg nie dzieli', async () => {
    await polityka('SPLIT')
    const orderId = await mieszane()
    expect((await przebiegDosylekPrzedsprzedazy(db, { now: POZA_OKNEM })).sprawdzone).toBe(0)
    await praca()
    await polityka('WAIT_ALL')
    expect((await przebiegDosylekPrzedsprzedazy(db, { now: POZA_OKNEM })).sprawdzone).toBe(0)
    expect(await db.order.count({ where: { parentOrderId: orderId } })).toBe(0)
  })

  it('m: polityka WAIT_ALL, ale zamówienie z nadpisaniem SPLIT we flagach → dzieli się', async () => {
    await praca()
    const orderId = await mieszane()
    const o = await db.order.findUniqueOrThrow({ where: { id: orderId }, select: { flags: true } })
    await db.order.update({ where: { id: orderId }, data: { flags: { ...((o.flags as Record<string, unknown> | null) ?? {}), przedsprzedazTryb: 'SPLIT' } } })
    expect((await przebiegDosylekPrzedsprzedazy(db, { now: POZA_OKNEM })).podzielone).toBe(1)
  })

  it('n: nieopłacone dostaje powód i wraca do sprawdzenia dopiero w oknie; po wpłacie dzieli się', async () => {
    await polityka('SPLIT')
    await praca()
    const orderId = await mieszane({ paymentState: 'UNPAID' })
    expect(await przebiegDosylekPrzedsprzedazy(db, { now: POZA_OKNEM })).toEqual({ sprawdzone: 1, podzielone: 0, czeka: 1, bledy: 0 })
    expect(await powod(orderId)).toBe('Zamówienie nie jest jeszcze opłacone.')
    expect((await przebiegDosylekPrzedsprzedazy(db, { now: POZA_OKNEM })).sprawdzone).toBe(0)
    await markPaid(db, orderId, 'PAID', { now: POZA_OKNEM })
    expect(await przebiegDosylekPrzedsprzedazy(db, { now: W_OKNIE })).toEqual({ sprawdzone: 1, podzielone: 1, czeka: 0, bledy: 0 })
    expect(await powod(orderId)).toBeUndefined()
    await expectInvariants(db)
  })

  it('o: dwa zamówienia, jedno za pobraniem → jedno podzielone, drugie czeka; `wszystkie` sprawdza ponownie poza oknem', async () => {
    await polityka('SPLIT')
    await praca()
    await mieszane()
    await mieszane({ paymentState: 'COD' })
    expect(await przebiegDosylekPrzedsprzedazy(db, { now: POZA_OKNEM })).toEqual({ sprawdzone: 2, podzielone: 1, czeka: 1, bledy: 0 })
    expect(await przebiegDosylekPrzedsprzedazy(db, { now: POZA_OKNEM, wszystkie: true })).toEqual({ sprawdzone: 1, podzielone: 0, czeka: 1, bledy: 0 })
  })
})
