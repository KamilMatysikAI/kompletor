// A-572 cz. 2b: wpłata linkiem do płatności online zapisana w Kompletorze idzie do sklepu jako status „opłacone” (klucz mapy OPLACONE, w Woo domyślnie „W trakcie realizacji”). Fałszywy adapter
// (kanał w pamięci, bez sieci). „Oznacz jako opłacone” i wpłata odczytana ze sklepu bez zmian, konto bez zgody na zapis nic nie
// dostaje, spóźniony wiersz nie cofa statusu nowszego etapu. Żadnych prawdziwych sklepów ani danych klientów.
import { afterAll, beforeEach, describe, expect, it } from 'vitest'
import type { Prisma } from '@prisma/client'
import { FakeChannelState, fakeDefinition } from '@/lib/adaptery/falszywy'
import { AdapterRegistry } from '@/lib/adaptery/rejestr'
import { STATUS as WOO_STATUS, WOO_BEHAVIOR } from '@/lib/adaptery/woo'
import { AKTOR_PAYU } from '@/lib/platnosci-online/link'
import {
  AKTOR_WPLATY_ONLINE,
  etapyDlaOplaconego,
  etapyFirmyZamowienia,
  KLUCZ_OPLACONE,
  mapaStatusow,
  nazwaKluczaZapisu,
  oplaconeWEtapie,
  przebiegZapisuKanalow,
  zaplanujZapisy,
  zapiszMapeStatusow,
} from '@/lib/kanaly/zapis-host'
import { ingestOrder, markPaid } from '@/lib/rdzen/zamowienia'
import { ORG_A, testDb, truncateAll } from './db'
import { ACC, order, product, seedBase, T0 } from './rdzen-fixtures'

const db = testDb()
afterAll(() => db.$disconnect())

const SRC = { env: {}, envFallback: false }
const M = 60_000
const at = (ms: number) => new Date(T0.getTime() + ms)
const SD = ACC.WOO_SD
const where = { organizationId_channel_channelAccountId: { organizationId: ORG_A, ...SD } }
const MAPA = { OPLACONE: 'processing', WYSLANE: 'completed' }

let state: FakeChannelState
let registry: AdapterRegistry

async function konto(data: { statusMode?: 'CIEN' | 'PRACA'; config?: Record<string, unknown> }) {
  const { config, ...modes } = data
  await db.channelConfig.update({ where, data: { adapterKey: 'fake.v1', ...modes, ...(config ? { config: config as Prisma.InputJsonValue } : {}) } })
}

/** zamówienie ze sklepu bez wpłaty, potem wpłata zapisana w Kompletorze przez `actorId` (null = bez wpłaty). */
async function nieoplacone(actorId: string | null, kiedy = at(M)) {
  const a = await product(db, `P-${Math.random().toString(36).slice(2, 8)}`, 5)
  const r = await ingestOrder(db, order([{ productId: a, qty: 1 }], { paymentState: 'UNPAID' }), { now: T0 })
  if (actorId) await markPaid(db, r.orderId!, 'PAID', { actorId, now: kiedy })
  return db.order.findUniqueOrThrow({ where: { id: r.orderId! } })
}

const ctx = (now: Date) => ({ registry, secrets: SRC, now })
const wywolania = () => state.writeCalls.filter((c) => c.op === 'status')

beforeEach(async () => {
  await truncateAll(db)
  await seedBase(db)
  state = new FakeChannelState()
  registry = new AdapterRegistry([fakeDefinition(state, 'WOO')])
})

describe('preset Woo i klucz mapy', () => {
  it('Woo: wpłata zapisana w Kompletorze → „W trakcie realizacji”, wyżej niż oczekujące, niżej niż zrealizowane', () => {
    expect(WOO_BEHAVIOR.defaultStatusMap?.OPLACONE).toBe('processing')
    expect(WOO_STATUS['processing']!.rank!).toBeGreaterThan(WOO_STATUS['on-hold']!.rank!)
    expect(WOO_STATUS['processing']!.rank!).toBeLessThan(WOO_STATUS['completed']!.rank!)
    expect(AKTOR_WPLATY_ONLINE).toBe(AKTOR_PAYU)
    expect(nazwaKluczaZapisu(KLUCZ_OPLACONE, [])).toBe('Opłacone linkiem do płatności')
  })

  it('niepusta mapa zapisana przed A-572 bierze „opłacone” z presetu; puste pole z formularza wyłącza je na stałe', () => {
    const m = { channelBehavior: { stockModel: 'self-decrementing' as const, defaultStatusMap: { OPLACONE: 'processing', WYSLANE: 'completed' } } }
    const manifest = m as unknown as Parameters<typeof mapaStatusow>[1]
    expect(mapaStatusow({}, manifest).mapa).toEqual({ OPLACONE: 'processing', WYSLANE: 'completed' })
    expect(mapaStatusow({ statusy: { WYSLANE: 'completed' } }, manifest).mapa).toEqual({ WYSLANE: 'completed', OPLACONE: 'processing' })
    expect(mapaStatusow({ statusy: { WYSLANE: 'completed', OPLACONE: '' } }, manifest).mapa).toEqual({ WYSLANE: 'completed' })
    expect(mapaStatusow({ statusy: {} }, manifest).mapa).toEqual({}) // pusta mapa = nic nie wysyłamy
  })

  it('etapy: prefiks ścieżki do pierwszego etapu z własnym statusem w sklepie (mapa konta albo status firmy)', () => {
    expect(etapyDlaOplaconego({})).toEqual(['NOWE', 'DO_REALIZACJI', 'ZBIERANIE', 'ZEBRANE', 'SPAKOWANE', 'DO_WYSLANIA', 'DO_ODBIORU'])
    // poprawki cz. 2, WAŻNE 3: własny wpis „Do realizacji” odcina wszystko od niego, a wpis „Zbieranie” także ZEBRANE i SPAKOWANE
    expect(etapyDlaOplaconego({ DO_REALIZACJI: 'x' })).toEqual(['NOWE'])
    expect(etapyDlaOplaconego({ ZBIERANIE: 'x' })).toEqual(['NOWE', 'DO_REALIZACJI'])
    expect(etapyDlaOplaconego({ SPAKOWANE: 'x' })).toEqual(['NOWE', 'DO_REALIZACJI', 'ZBIERANIE', 'ZEBRANE'])
    expect(etapyDlaOplaconego({ WYSLANE: 'x', OPLACONE: 'y' })).toHaveLength(7)
    expect(etapyDlaOplaconego({}, new Set(['ZBIERANIE']))).toEqual(['NOWE', 'DO_REALIZACJI'])
    for (const s of ['WYSLANE', 'ODEBRANE', 'ANULOWANE', 'REKLAMACJA', 'DO_WYJASNIENIA']) expect(etapyDlaOplaconego({})).not.toContain(s)
    // statusy firmy: liczą się tylko nadpisane w koncie, z etapu, który idzie do sklepu, i wybrane dla tego zamówienia
    const def = (key: string, baseStatus: 'ZBIERANIE' | 'NOWE' | 'SPAKOWANE' | 'DO_REALIZACJI', o: { carriers?: ('DPD' | 'OSOBISTY')[]; active?: boolean } = {}) => ({ key, name: key, color: 'szary', sortOrder: 0, baseStatus, carriers: o.carriers ?? [], active: o.active ?? true })
    const defs = [def('k-zbieranie', 'ZBIERANIE'), def('k-nowe', 'NOWE'), def('k-pakowanie', 'SPAKOWANE')]
    const zam = (carrier: 'DPD' | 'OSOBISTY' | null = null, companyStatus: string | null = null) => ({ status: 'DO_REALIZACJI' as const, statusBeforeClarify: null, carrier, companyStatus })
    expect([...etapyFirmyZamowienia({ 'k-zbieranie': 'w-kompletacji', 'k-nowe': 'nowe-x' }, defs, zam())]).toEqual(['ZBIERANIE'])
    // poprawki r2 cz. 2, WAŻNE 1: status firmy innego przewoźnika i nieaktywna definicja nie odcinają
    const osobisty = [def('k-real-osobisty', 'DO_REALIZACJI', { carriers: ['OSOBISTY'] }), def('k-real-stary', 'ZBIERANIE', { active: false })]
    const mapaF = { 'k-real-osobisty': 'osobisty-x', 'k-real-stary': 'stary-x' }
    expect([...etapyFirmyZamowienia(mapaF, osobisty, zam('DPD'))]).toEqual([])
    expect([...etapyFirmyZamowienia(mapaF, osobisty, zam('OSOBISTY'))]).toEqual(['DO_REALIZACJI'])
    // nieaktywny status przypisany wprost na bieżącym etapie idzie do sklepu (jak `zapisStatusu`), więc odcina
    expect([...etapyFirmyZamowienia(mapaF, osobisty, { status: 'ZBIERANIE', statusBeforeClarify: null, carrier: 'DPD', companyStatus: 'k-real-stary' })]).toEqual(['ZBIERANIE'])
    expect([...etapyFirmyZamowienia({}, osobisty, zam('OSOBISTY'))]).toEqual([])
    // „Do wyjaśnienia” liczy się etapem sprzed wyjaśnienia
    const e = etapyDlaOplaconego({ ZBIERANIE: 'x' })
    expect(oplaconeWEtapie({ status: 'DO_WYJASNIENIA', statusBeforeClarify: 'ZBIERANIE' }, e)).toBe(false)
    expect(oplaconeWEtapie({ status: 'DO_WYJASNIENIA', statusBeforeClarify: 'DO_REALIZACJI' }, e)).toBe(true)
    expect(oplaconeWEtapie({ status: 'DO_WYJASNIENIA', statusBeforeClarify: null }, e)).toBe(true)
    expect(oplaconeWEtapie({ status: 'ZEBRANE', statusBeforeClarify: null }, e)).toBe(false)
  })
})

describe('wpłata zapisana w Kompletorze idzie do sklepu (A-572)', () => {
  it('wpłata z linku → status „opłacone” raz, także przy dwóch przebiegach naraz i powtórce', async () => {
    await konto({ statusMode: 'PRACA', config: { zapisWlaczony: true, statusy: MAPA } })
    const online = await nieoplacone(AKTOR_PAYU)
    const drugie = await nieoplacone(AKTOR_PAYU)
    expect(online.paymentState).toBe('PAID')
    await Promise.all([przebiegZapisuKanalow(db, ctx(at(2 * M))), przebiegZapisuKanalow(db, ctx(at(2 * M)))])
    await przebiegZapisuKanalow(db, ctx(at(3 * M)))
    expect(state.statuses.get(online.externalId)).toBe('processing')
    expect(state.statuses.get(drugie.externalId)).toBe('processing')
    expect(wywolania()).toHaveLength(2)
    const w = await db.channelWrite.findMany({ where: { key: KLUCZ_OPLACONE } })
    expect(w).toHaveLength(2)
    expect(w.every((x) => x.state === 'WYSLANE' && x.channelStatus === 'processing' && x.attempts === 1)).toBe(true)
  })

  it('„Oznacz jako opłacone” i wpłata odczytana ze sklepu bez zmian; zamówienie bez wpłaty też nie', async () => {
    await konto({ statusMode: 'PRACA', config: { zapisWlaczony: true, statusy: MAPA } })
    const zeSklepu = await nieoplacone('system:test')
    await nieoplacone('user:u1')
    await nieoplacone(null)
    expect(zeSklepu.paymentState).toBe('PAID')
    await przebiegZapisuKanalow(db, ctx(at(2 * M)))
    expect(wywolania()).toEqual([])
    expect(await db.channelWrite.count()).toBe(0)
  })

  it('konto bez zgody na zapis: zero wierszy i wywołań; konto w podglądzie: „wysłałbym”, bez wywołań', async () => {
    await konto({ statusMode: 'PRACA', config: { statusy: MAPA } })
    await nieoplacone(AKTOR_PAYU)
    await przebiegZapisuKanalow(db, ctx(at(2 * M)))
    expect(await db.channelWrite.count()).toBe(0)
    await konto({ statusMode: 'CIEN', config: { zapisWlaczony: true, statusy: MAPA } })
    await przebiegZapisuKanalow(db, ctx(at(3 * M)))
    expect(await db.channelWrite.findMany({ select: { key: true, state: true } })).toEqual([{ key: KLUCZ_OPLACONE, state: 'CIEN' }])
    expect(wywolania()).toEqual([])
  })

  it('preset kanału bez wpisu w mapie konta: włączone; puste pole „Opłacone” w formularzu: wyłączone', async () => {
    const d = fakeDefinition(state, 'WOO')
    d.manifest.channelBehavior = { ...d.manifest.channelBehavior!, defaultStatusMap: { ...d.manifest.channelBehavior!.defaultStatusMap, OPLACONE: 'processing' } }
    registry = new AdapterRegistry([d])
    await konto({ statusMode: 'PRACA', config: { zapisWlaczony: true, statusy: { WYSLANE: 'completed' } } })
    const o1 = await nieoplacone(AKTOR_PAYU)
    await przebiegZapisuKanalow(db, ctx(at(2 * M)))
    expect(state.statuses.get(o1.externalId)).toBe('processing')

    await zapiszMapeStatusow(db, SD, { status_OPLACONE: '', status_WYSLANE: 'completed' }, { registry, actorId: 'test' })
    const cfg = await db.channelConfig.findUniqueOrThrow({ where })
    expect((cfg.config as Record<string, unknown>)['statusy']).toEqual({ OPLACONE: '', WYSLANE: 'completed' })
    const o2 = await nieoplacone(AKTOR_PAYU, at(3 * M))
    await przebiegZapisuKanalow(db, ctx(at(4 * M)))
    expect(state.statuses.has(o2.externalId)).toBe(false)
  })

  it('spóźnione: zamówienie już wysłane nie dostaje „opłacone”; cofnięta wpłata po planie = pominięte bez wywołania', async () => {
    await konto({ statusMode: 'PRACA', config: { zapisWlaczony: true, statusy: { OPLACONE: 'processing' } } })
    const wyslane = await nieoplacone(AKTOR_PAYU)
    await db.order.update({ where: { id: wyslane.id }, data: { status: 'WYSLANE' } })
    const cofniete = await nieoplacone(AKTOR_PAYU)
    expect((await zaplanujZapisy(db, registry, { now: at(2 * M) })).statusy).toBe(1)
    await db.order.update({ where: { id: cofniete.id }, data: { paymentState: 'UNPAID' } })
    await przebiegZapisuKanalow(db, ctx(at(2 * M)))
    expect(wywolania()).toEqual([])
    const w = await db.channelWrite.findFirstOrThrow({ where: { orderId: cofniete.id } })
    expect(w).toMatchObject({ state: 'WYSLANE', result: expect.stringMatching(/^pominięte: zamówienie nie jest już opłacone/) })
  })

  it('etap z własnym wpisem w mapie (zbieranie) wygrywa: „opłacone” nie idzie po nim', async () => {
    await konto({ statusMode: 'PRACA', config: { zapisWlaczony: true, statusy: { OPLACONE: 'processing', ZBIERANIE: 'zbieranie' } } })
    const o = await nieoplacone(AKTOR_PAYU)
    await db.order.update({ where: { id: o.id }, data: { status: 'ZBIERANIE' } })
    await przebiegZapisuKanalow(db, ctx(at(2 * M)))
    expect(await db.channelWrite.findMany({ where: { orderId: o.id }, select: { key: true } })).toEqual([{ key: 'ZBIERANIE' }])
    expect(state.statuses.get(o.externalId)).toBe('zbieranie')
  })

  it('wpłata sprzed okna planowania (2 doby) nie wychodzi', async () => {
    await konto({ statusMode: 'PRACA', config: { zapisWlaczony: true, statusy: MAPA } })
    const o = await nieoplacone(AKTOR_PAYU, at(M))
    // zdarzenie wpłaty ma czas z bazy: ustawiamy je na chwilę wpłaty w czasie testu
    await db.orderEvent.updateMany({ where: { orderId: o.id, kind: 'OPLACONE' }, data: { createdAt: at(M) } })
    await przebiegZapisuKanalow(db, ctx(at(3 * 24 * 60 * M)))
    expect(await db.channelWrite.count({ where: { key: KLUCZ_OPLACONE } })).toBe(0)
  })
})

describe('poprawki cz. 2, WAŻNE 3: „opłacone” nie cofa późniejszego ani własnego statusu', () => {
  it('konto z własnym statusem „Do realizacji”: idzie tylko ten status, bez „opłacone”', async () => {
    await konto({ statusMode: 'PRACA', config: { zapisWlaczony: true, statusy: { OPLACONE: 'processing', DO_REALIZACJI: 'gotowe-do-realizacji' } } })
    const o = await nieoplacone(AKTOR_PAYU)
    expect(o.status).toBe('DO_REALIZACJI')
    await przebiegZapisuKanalow(db, ctx(at(2 * M)))
    expect(await db.channelWrite.findMany({ where: { orderId: o.id }, select: { key: true } })).toEqual([{ key: 'DO_REALIZACJI' }])
    expect(state.statuses.get(o.externalId)).toBe('gotowe-do-realizacji')
  })

  it('zmapowane „Zbieranie”, bez wpisu dla spakowania: zamówienie spakowane nie dostaje „opłacone”', async () => {
    await konto({ statusMode: 'PRACA', config: { zapisWlaczony: true, statusy: { OPLACONE: 'processing', ZBIERANIE: 'w-kompletacji' } } })
    const zebrane = await nieoplacone(AKTOR_PAYU)
    const spakowane = await nieoplacone(AKTOR_PAYU)
    await db.order.update({ where: { id: zebrane.id }, data: { status: 'ZEBRANE' } })
    await db.order.update({ where: { id: spakowane.id }, data: { status: 'SPAKOWANE' } })
    await zaplanujZapisy(db, registry, { now: at(2 * M) })
    expect(await db.channelWrite.count({ where: { key: KLUCZ_OPLACONE } })).toBe(0)
  })

  it('nadpisanie statusu firmy w koncie dla etapu zbierania odcina „opłacone” od tego etapu', async () => {
    await db.orderStatusDef.create({ data: { key: 'W_KOMPLETACJI_TEST', name: 'W kompletacji', baseStatus: 'ZBIERANIE' } })
    await konto({ statusMode: 'PRACA', config: { zapisWlaczony: true, statusy: { OPLACONE: 'processing' }, statusyFirmy: { 'W_KOMPLETACJI_TEST': 'w-kompletacji' } } })
    const przed = await nieoplacone(AKTOR_PAYU)
    const w = await nieoplacone(AKTOR_PAYU)
    await db.order.update({ where: { id: w.id }, data: { status: 'ZEBRANE' } })
    await zaplanujZapisy(db, registry, { now: at(2 * M) })
    expect((await db.channelWrite.findMany({ where: { key: KLUCZ_OPLACONE }, select: { orderId: true } })).map((x) => x.orderId)).toEqual([przed.id])
  })

  it('status nowszego etapu poszedł albo czeka: plan pomija „opłacone”, a wiersz zaplanowany wcześniej jest pomijany przy wykonaniu', async () => {
    await konto({ statusMode: 'PRACA', config: { zapisWlaczony: true, statusy: { OPLACONE: 'processing', ZBIERANIE: 'w-kompletacji' } } })
    // zbieranie cofnięte: sklep ma już „w kompletacji”, zamówienie wróciło do „Do realizacji”
    const cofniete = await nieoplacone(AKTOR_PAYU)
    await db.channelWrite.create({ data: { orderId: cofniete.id, ...SD, kind: 'STATUS', key: 'ZBIERANIE', mode: 'PRACA', state: 'WYSLANE', channelStatus: 'w-kompletacji', reference: 'ref-test-zbieranie-1', nextAttemptAt: at(M), createdAt: at(M) } })
    // drugie: „opłacone” w kolejce, potem status nowszego etapu czeka przed nim
    const kolejka = await nieoplacone(AKTOR_PAYU)
    expect((await zaplanujZapisy(db, registry, { now: at(2 * M) })).statusy).toBe(1)
    expect(await db.channelWrite.findFirst({ where: { orderId: cofniete.id, key: KLUCZ_OPLACONE } })).toBeNull()
    await db.channelWrite.create({ data: { orderId: kolejka.id, ...SD, kind: 'STATUS', key: 'ZBIERANIE', mode: 'PRACA', state: 'OCZEKUJE', channelStatus: 'w-kompletacji', reference: 'ref-test-zbieranie-2', nextAttemptAt: at(60 * M), createdAt: at(2 * M) } })
    await przebiegZapisuKanalow(db, ctx(at(3 * M)))
    expect(wywolania()).toEqual([])
    const w = await db.channelWrite.findFirstOrThrow({ where: { orderId: kolejka.id, key: KLUCZ_OPLACONE } })
    expect(w.result).toMatch(/^pominięte: status nowszego etapu/)
  })
})

describe('poprawki r2 cz. 2: status firmy per zamówienie i wiersze pominięte', () => {
  /** zamówienie z przewoźnikiem ustawionym przed wpłatą linkiem. */
  async function zPrzewoznikiem(carrier: 'DPD' | 'OSOBISTY') {
    const a = await product(db, `P-${Math.random().toString(36).slice(2, 8)}`, 5)
    const r = await ingestOrder(db, order([{ productId: a, qty: 1 }], { paymentState: 'UNPAID' }), { now: T0 })
    await db.order.update({ where: { id: r.orderId! }, data: { carrier } })
    await markPaid(db, r.orderId!, 'PAID', { actorId: AKTOR_PAYU, now: at(M) })
    return db.order.findUniqueOrThrow({ where: { id: r.orderId! } })
  }

  it('WAŻNE 1: status firmy tylko dla jednego przewoźnika: zamówienie innego przewoźnika dostaje „opłacone”, tego przewoźnika status firmy', async () => {
    await db.orderStatusDef.create({ data: { key: 'REAL_OSOBISTY_TEST', name: 'Do realizacji (odbiór)', baseStatus: 'DO_REALIZACJI', carriers: ['OSOBISTY'] } })
    await konto({ statusMode: 'PRACA', config: { zapisWlaczony: true, statusy: { OPLACONE: 'processing' }, statusyFirmy: { REAL_OSOBISTY_TEST: 'odbior-osobisty' } } })
    const kurier = await zPrzewoznikiem('DPD')
    const odbior = await zPrzewoznikiem('OSOBISTY')
    expect([kurier.status, odbior.status]).toEqual(['DO_REALIZACJI', 'DO_REALIZACJI'])
    await przebiegZapisuKanalow(db, ctx(at(2 * M)))
    expect(await db.channelWrite.findMany({ where: { orderId: kurier.id }, select: { key: true } })).toEqual([{ key: KLUCZ_OPLACONE }])
    expect(await db.channelWrite.findMany({ where: { orderId: odbior.id }, select: { key: true } })).toEqual([{ key: 'F:REAL_OSOBISTY_TEST' }])
    expect(state.statuses.get(kurier.externalId)).toBe('processing')
    expect(state.statuses.get(odbior.externalId)).toBe('odbior-osobisty')
  })

  it('WAŻNE 1: nieaktywny status firmy z wpisem w koncie nie odcina „opłacone”', async () => {
    await db.orderStatusDef.create({ data: { key: 'REAL_STARY_TEST', name: 'Stary', baseStatus: 'DO_REALIZACJI', active: false } })
    await konto({ statusMode: 'PRACA', config: { zapisWlaczony: true, statusy: { OPLACONE: 'processing' }, statusyFirmy: { REAL_STARY_TEST: 'stary-x' } } })
    const o = await zPrzewoznikiem('DPD')
    await przebiegZapisuKanalow(db, ctx(at(2 * M)))
    expect(await db.channelWrite.findMany({ where: { orderId: o.id }, select: { key: true } })).toEqual([{ key: KLUCZ_OPLACONE }])
    expect(state.statuses.get(o.externalId)).toBe('processing')
  })

  it('WAŻNE 2: wcześniejszy wiersz pominięty (nic nie wysłał) nie blokuje „opłacone” ani w planie, ani przy wykonaniu', async () => {
    await konto({ statusMode: 'PRACA', config: { zapisWlaczony: true, statusy: { OPLACONE: 'processing', ZBIERANIE: 'w-kompletacji' } } })
    const o = await nieoplacone(AKTOR_PAYU)
    const pominiety = { orderId: o.id, ...SD, kind: 'STATUS' as const, mode: 'PRACA' as const, state: 'WYSLANE' as const, channelStatus: 'w-kompletacji', result: 'pominięte: zamówienie poszło dalej', nextAttemptAt: at(M), createdAt: at(M) }
    await db.channelWrite.create({ data: { ...pominiety, key: 'ZBIERANIE', reference: 'ref-test-pominiete-1' } })
    expect((await zaplanujZapisy(db, registry, { now: at(2 * M) })).statusy).toBe(1)
    // drugi pominięty po planie: wykonanie też go nie liczy
    await db.channelWrite.create({ data: { ...pominiety, key: 'ANULOWANE_NIEOPLACONE', reference: 'ref-test-pominiete-2' } })
    await przebiegZapisuKanalow(db, ctx(at(3 * M)))
    expect(state.statuses.get(o.externalId)).toBe('processing')
    expect(await db.channelWrite.findFirstOrThrow({ where: { orderId: o.id, key: KLUCZ_OPLACONE } })).toMatchObject({ state: 'WYSLANE' })
  })
})
