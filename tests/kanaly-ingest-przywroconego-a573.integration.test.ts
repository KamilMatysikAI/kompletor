// Odczyt „anulowane” z kanału po przywróceniu z karty (zamówienie anulowane przez Kompletor za brak wpłaty w terminie,
// potem „Przywróć i oznacz jako opłacone”). Sklep może zwracać stan sprzed naszego otwarcia: rozstrzygnięcie po stanie
// zlecenia otwarcia (ChannelWrite STATUS „PRZYWROCONE”) i po rewizji kanału po zapisie. Do tego kolejność zapisów:
// zwykły status czeka na otwarcie. Fałszywy kanał, dane fikcyjne, rewizje jak w Woo (data zmiany ISO).
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Prisma } from '@prisma/client'
import { permissionsOf } from '@/lib/auth/uprawnienia'
import { FakeChannelState, fakeDefinition, type FakeOptions } from '@/lib/adaptery/falszywy'
import { AdapterRegistry } from '@/lib/adaptery/rejestr'
import { oznaczOplacone } from '@/lib/karta/platnosci'
import { KLUCZ_PRZYWROCENIA, wykonajZapisy, zaplanujZapisy } from '@/lib/kanaly/zapis-host'
import { POWOD_ANULOWANE_W_SKLEPIE_PO_PRZYWROCENIU, ZDARZENIE_ANULOWANIE_POMINIETE } from '@/lib/rdzen/otwarcie-przywroconego'
import { getPolicy, termsFor } from '@/lib/rdzen/polityka'
import { ingestOrder, markPaid, runReservationExpiry, type IncomingOrder } from '@/lib/rdzen/zamowienia'
import { ORG_A, testDb, truncateAll } from './db'
import { order, product, seedBase, T0 } from './rdzen-fixtures'

vi.mock('server-only', () => ({}))
vi.mock('next/headers', () => ({ cookies: async () => ({ get: () => undefined, set: () => undefined }), headers: async () => new Headers() }))
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }))

const db = testDb()
afterAll(async () => {
  await db.$disconnect()
})

const ENV = { EKRANY_PRACA: '1' }
const WLASCICIEL = permissionsOf({ role: 'WLASCICIEL', permissions: [], deniedPermissions: [] })
const SRC = { env: {}, envFallback: false }
const where = { organizationId_channel_channelAccountId: { organizationId: ORG_A, channel: 'WOO' as const, channelAccountId: 'sd' } }
/** rewizja jak w Woo: data zmiany w ISO, minuty po T0 */
const rew = (min: number) => new Date(T0.getTime() + min * 60_000).toISOString()

let state: FakeChannelState
let registry: AdapterRegistry

async function konto(fake: FakeOptions = { reopenStatus: 'processing' }, config: Record<string, unknown> = { zapisWlaczony: true }) {
  registry = new AdapterRegistry([fakeDefinition(state, 'WOO', 'fake.v1', fake)])
  await db.channelConfig.update({ where, data: { adapterKey: 'fake.v1', statusMode: 'PRACA', config: config as Prisma.InputJsonValue } })
}

/** zamówienie anulowane przez Kompletor za brak wpłaty; sklep też ma je anulowane (odczyt rewizji 10 min). */
async function anulowanePoTerminie(): Promise<{ id: string; inp: IncomingOrder; produkt: string }> {
  const produkt = await product(db, `A573I-${Math.random().toString(36).slice(2, 7)}`, 3)
  const inp = order([{ productId: produkt, qty: 1 }], { paymentState: 'UNPAID', totalGross: 10, externalRevision: rew(0) })
  const id = (await ingestOrder(db, inp, { now: T0 })).orderId!
  const po = new Date(termsFor(T0, await getPolicy(db)).reservationDeadline.getTime() + 60_000)
  await runReservationExpiry(db, { now: po })
  await ingestOrder(db, { ...inp, cancelled: true, externalRevision: rew(10) })
  expect(await db.order.findUniqueOrThrow({ where: { id } })).toMatchObject({ status: 'ANULOWANE', cancelReason: 'EXPIRED_UNPAID' })
  state.statuses.set(inp.externalId, 'cancelled')
  return { id, inp, produkt }
}

const przywroc = (id: string) => oznaczOplacone(db, { orderId: id, userId: 'u-a573', uprawnienia: WLASCICIEL }, ENV, { registry })
const wykonaj = (now = new Date()) => wykonajZapisy(db, { registry, secrets: SRC, now })
/** odczyt sklepu: zamówienie anulowane (wpłata zapisana w sklepie) w podanej rewizji */
const odczytAnulowane = (inp: IncomingOrder, r: string) => ingestOrder(db, { ...inp, cancelled: true, paymentState: 'PAID', externalRevision: r })
const zam = (id: string) => db.order.findUniqueOrThrow({ where: { id } })
const zdarzenia = (id: string, kind: string) => db.orderEvent.count({ where: { orderId: id, kind } })
const zarezerwowane = (id: string) => db.reservation.count({ where: { orderId: id, state: 'ACTIVE' } })

beforeEach(async () => {
  await truncateAll(db)
  await seedBase(db)
  state = new FakeChannelState()
  await konto()
})

describe('A-573 2b: odczyt „anulowane” z kanału po przywróceniu z karty', () => {
  it('zlecenie otwarcia w drodze: nowsza rewizja z „anulowane” nie anuluje, rewizja zapisana, zdarzenie raz', async () => {
    const { id, inp } = await anulowanePoTerminie()
    expect(await przywroc(id)).toEqual({ blad: null, zmiana: true })
    const rez = await zarezerwowane(id)
    expect(rez).toBeGreaterThan(0)
    expect((await odczytAnulowane(inp, rew(20))).status).toBe('DO_REALIZACJI')
    expect(await odczytAnulowane(inp, rew(21))).toMatchObject({ outcome: 'ZMIANA', status: 'DO_REALIZACJI' })
    expect(await zam(id)).toMatchObject({ status: 'DO_REALIZACJI', paymentState: 'PAID', externalRevision: rew(21) })
    expect(await zarezerwowane(id)).toBe(rez)
    expect(await zdarzenia(id, ZDARZENIE_ANULOWANIE_POMINIETE)).toBe(1)
    // to samo przy wierszu właśnie wychodzącym
    await db.channelWrite.updateMany({ where: { orderId: id, key: KLUCZ_PRZYWROCENIA }, data: { state: 'WYSYLANIE' } })
    expect((await odczytAnulowane(inp, rew(22))).status).toBe('DO_REALIZACJI')
  })

  it('zlecenie wykonane z rewizją kanału: odczyt sprzed zapisu pominięty, anulowanie w sklepie po zapisie anuluje', async () => {
    const { id, inp } = await anulowanePoTerminie()
    await przywroc(id)
    state.revisionAfterReopen = rew(30)
    expect((await wykonaj()).wyslane).toBe(1)
    expect((await db.channelWrite.findFirstOrThrow({ where: { orderId: id, key: KLUCZ_PRZYWROCENIA } })).result).toBe(`rewizja:${rew(30)}`)
    // odczyt pobrany przed zapisem, przetworzony po nim (nowszy niż zapisana rewizja zamówienia, starszy niż zapis)
    expect((await odczytAnulowane(inp, rew(25))).status).toBe('DO_REALIZACJI')
    expect(await zdarzenia(id, ZDARZENIE_ANULOWANIE_POMINIETE)).toBe(1)
    // odczyt dokładnie w rewizji naszego zapisu (ta sama sekunda w sklepie): to nasz zapis, nie anulowanie
    expect((await odczytAnulowane(inp, rew(30))).status).toBe('DO_REALIZACJI')
    // sklep otwarty, potem ktoś anulował w sklepie
    await ingestOrder(db, { ...inp, paymentState: 'PAID', externalRevision: rew(30) })
    expect((await zam(id)).status).toBe('DO_REALIZACJI')
    expect((await odczytAnulowane(inp, rew(40))).status).toBe('ANULOWANE')
    expect(await zam(id)).toMatchObject({ status: 'ANULOWANE', cancelReason: 'CANCELLED' })
    expect(await zarezerwowane(id)).toBe(0)
  })

  it('zlecenie wykonane bez rewizji kanału (sklep jej nie podał): „Do wyjaśnienia” z powodem, raz', async () => {
    const { id, inp } = await anulowanePoTerminie()
    await przywroc(id)
    await wykonaj()
    expect((await odczytAnulowane(inp, rew(40))).status).toBe('DO_WYJASNIENIA')
    const o = await zam(id)
    expect(o).toMatchObject({ status: 'DO_WYJASNIENIA', statusBeforeClarify: 'DO_REALIZACJI', paymentState: 'PAID' })
    expect(JSON.stringify(o.flags)).toContain(POWOD_ANULOWANE_W_SKLEPIE_PO_PRZYWROCENIU.slice(0, 40))
    expect(await zarezerwowane(id)).toBeGreaterThan(0)
    await odczytAnulowane(inp, rew(41))
    expect(await zdarzenia(id, 'ANULOWANE_W_KANALE_PO_PRZYWROCENIU')).toBe(1)
    expect((await zam(id)).status).toBe('DO_WYJASNIENIA')
  })

  it('konto bez zapisu (brak zlecenia, alert) i nieudane zlecenie: „Do wyjaśnienia”, nie anuluje', async () => {
    await konto({ reopenStatus: 'processing' }, {})
    const a = await anulowanePoTerminie()
    await przywroc(a.id)
    expect(await db.channelWrite.count({ where: { orderId: a.id, key: KLUCZ_PRZYWROCENIA } })).toBe(0)
    expect((await odczytAnulowane(a.inp, rew(40))).status).toBe('DO_WYJASNIENIA')

    await konto()
    const b = await anulowanePoTerminie()
    await przywroc(b.id)
    state.writeFailures.push('TRWALY')
    await wykonaj()
    expect((await db.channelWrite.findFirstOrThrow({ where: { orderId: b.id, key: KLUCZ_PRZYWROCENIA } })).state).toBe('BLAD')
    expect((await odczytAnulowane(b.inp, rew(40))).status).toBe('DO_WYJASNIENIA')
    expect((await zam(b.id)).paymentState).toBe('PAID')
  })

  it('bez przywrócenia z karty: anulowanie w sklepie anuluje jak dotąd; wpłata z kanału też (zdarzenie nie od osoby)', async () => {
    const p = await product(db, `A573N-${Math.random().toString(36).slice(2, 7)}`, 3)
    const inp = order([{ productId: p, qty: 1 }], { externalRevision: rew(0) })
    const id = (await ingestOrder(db, inp, { now: T0 })).orderId!
    expect((await zam(id)).status).toBe('DO_REALIZACJI')
    expect((await odczytAnulowane(inp, rew(5))).status).toBe('ANULOWANE')
    expect(await zam(id)).toMatchObject({ status: 'ANULOWANE', cancelReason: 'CANCELLED' })

    // przywrócenie wpłatą zgłoszoną przez kanał (system), potem anulowanie w sklepie: zwykłe anulowanie
    const { id: id2, inp: inp2 } = await anulowanePoTerminie()
    await markPaid(db, id2, 'PAID', { actorId: 'system:test' })
    expect((await zam(id2)).status).toBe('DO_REALIZACJI')
    expect((await odczytAnulowane(inp2, rew(50))).status).toBe('ANULOWANE')
  })

  it('anulowane w kanale wraca w kanale (reaktywacja) i znów anulowane w kanale: bez zmian w zachowaniu', async () => {
    const p = await product(db, `A573R-${Math.random().toString(36).slice(2, 7)}`, 3)
    const inp = order([{ productId: p, qty: 1 }], { externalRevision: rew(0) })
    const id = (await ingestOrder(db, inp, { now: T0 })).orderId!
    await odczytAnulowane(inp, rew(5))
    expect((await zam(id)).status).toBe('ANULOWANE')
    await ingestOrder(db, { ...inp, cancelled: false, externalRevision: rew(6) })
    expect((await zam(id)).status).toBe('DO_REALIZACJI')
    expect(await zarezerwowane(id)).toBeGreaterThan(0)
    expect((await odczytAnulowane(inp, rew(7))).status).toBe('ANULOWANE')
    expect(await zdarzenia(id, ZDARZENIE_ANULOWANIE_POMINIETE)).toBe(0)
  })
})

describe('A-573 2b: kolejność zapisów po przywróceniu', () => {
  it('status z mapy dla „Do realizacji” czeka na otwarcie w sklepie i wychodzi po nim', async () => {
    await konto({ reopenStatus: 'processing' }, { zapisWlaczony: true, statusy: { DO_REALIZACJI: 'processing' } })
    const { id, inp } = await anulowanePoTerminie()
    const t = new Date()
    await przywroc(id)
    await zaplanujZapisy(db, registry, { now: t })
    const zwykly = await db.channelWrite.findFirstOrThrow({ where: { orderId: id, kind: 'STATUS', key: 'DO_REALIZACJI' } })
    // zwykły wiersz pierwszy w kolejce: odłożony, dopóki otwarcie czeka
    await db.channelWrite.updateMany({ where: { orderId: id, key: KLUCZ_PRZYWROCENIA }, data: { nextAttemptAt: new Date(t.getTime() + 1_000) } })
    const r1 = await wykonaj(t)
    expect(r1.ponowienia).toBe(1)
    expect(state.writeCalls).toEqual([])
    expect(await db.channelWrite.findUniqueOrThrow({ where: { id: zwykly.id } })).toMatchObject({ state: 'OCZEKUJE', attempts: 0, lastError: expect.stringMatching(/otwarcie/) })
    // przebieg po chwili: najpierw otwarcie (z osłoną), wiersz zwykły po minucie
    await wykonaj(new Date(t.getTime() + 2_000))
    expect(state.writeCalls.map((c) => c.guard ?? null)).toEqual([{ reopenCancelled: true }])
    await wykonaj(new Date(t.getTime() + 120_000))
    expect(state.writeCalls).toHaveLength(2)
    expect(state.writeCalls[1]).toMatchObject({ target: `${inp.externalId}:processing` })
    expect(state.writeCalls[1]!.guard).toBeUndefined()
    expect((await db.channelWrite.findUniqueOrThrow({ where: { id: zwykly.id } })).state).toBe('WYSLANE')
  })

  it('zwykły status zakończony „bez zmian” przed zleceniem otwarcia wraca do kolejki po udanym otwarciu', async () => {
    await konto({ reopenStatus: 'processing' }, { zapisWlaczony: true, statusy: { DO_REALIZACJI: 'processing' } })
    const { id, inp } = await anulowanePoTerminie()
    // przerwa po przycisku: przywrócone bez zlecenia, zwykły zapis wyszedł na anulowane zamówienie w sklepie
    await markPaid(db, id, 'PAID', { actorId: 'user:u-a573' })
    const t = new Date()
    await db.channelWrite.create({
      data: { orderId: id, channel: 'WOO', channelAccountId: 'sd', kind: 'STATUS', key: 'DO_REALIZACJI', channelStatus: 'processing', mode: 'PRACA', state: 'WYSLANE', reference: 'ref-a573-2b', nextAttemptAt: t, createdAt: t, doneAt: t, result: 'bez-zmian:cancelled', attempts: 1 },
    })
    expect((await zaplanujZapisy(db, registry, { now: t })).otwarcia).toBe(1)
    await wykonaj(new Date(t.getTime() + 1_000))
    expect(state.statuses.get(inp.externalId)).toBe('processing')
    expect(await db.channelWrite.findFirstOrThrow({ where: { orderId: id, key: 'DO_REALIZACJI' } })).toMatchObject({ state: 'OCZEKUJE', result: null })
    await wykonaj(new Date(t.getTime() + 2_000))
    expect(await db.channelWrite.findFirstOrThrow({ where: { orderId: id, key: 'DO_REALIZACJI' } })).toMatchObject({ state: 'WYSLANE' })
  })

  it('fałszywy kanał jak Woo: osłona dotyczy tylko anulowanego, oczekujące na płatność dostaje status zwykłą drogą', async () => {
    const { id, inp } = await anulowanePoTerminie()
    state.statuses.set(inp.externalId, 'pending')
    // Woo podaje rewizję po każdym zapisie z osłoną otwarcia, także z „pending”
    state.revisionAfterReopen = rew(30)
    await przywroc(id)
    await wykonaj()
    expect(state.statuses.get(inp.externalId)).toBe('processing')
    expect((await db.channelWrite.findFirstOrThrow({ where: { orderId: id, key: KLUCZ_PRZYWROCENIA } })).result).toBe(`rewizja:${rew(30)}`)
  })
})

describe('A-573: zlecenie otwarcia w tej samej transakcji co przywrócenie', () => {
  it('odczyt „anulowane” równolegle z przyciskiem nigdy nie daje „Do wyjaśnienia”', async () => {
    for (let i = 0; i < 4; i++) {
      const { id, inp } = await anulowanePoTerminie()
      await Promise.all([przywroc(id), odczytAnulowane(inp, rew(20 + i))])
      // odczyt przed przyciskiem: zamówienie było anulowane (bez zmian); po przycisku: zlecenie już jest, więc pominięty
      await odczytAnulowane(inp, rew(30 + i))
      const o = await zam(id)
      expect(o).toMatchObject({ status: 'DO_REALIZACJI', paymentState: 'PAID' })
      expect(JSON.stringify(o.flags)).not.toContain(POWOD_ANULOWANE_W_SKLEPIE_PO_PRZYWROCENIU.slice(0, 40))
      expect(await db.channelWrite.count({ where: { orderId: id, key: KLUCZ_PRZYWROCENIA } })).toBe(1)
    }
  })

  it('hak rdzenia: wołany pod blokadą tylko przy faktycznym przywróceniu; błąd w haku cofa całe przywrócenie', async () => {
    const { id } = await anulowanePoTerminie()
    const hak = vi.fn(async (tx: Prisma.TransactionClient) => {
      // w transakcji przywrócenia: zamówienie już przywrócone
      expect((await tx.order.findUniqueOrThrow({ where: { id } })).status).toBe('DO_REALIZACJI')
    })
    await markPaid(db, id, 'PAID', { actorId: 'user:u-a573', poPrzywroceniu: hak })
    expect(hak).toHaveBeenCalledTimes(1)
    // drugie oznaczenie (już opłacone) i zwykła wpłata za nieanulowane: bez haka
    await markPaid(db, id, 'PAID', { actorId: 'user:u-a573', poPrzywroceniu: hak })
    const p = await product(db, `A573H-${Math.random().toString(36).slice(2, 7)}`, 3)
    const nowe = (await ingestOrder(db, order([{ productId: p, qty: 1 }], { paymentState: 'UNPAID', totalGross: 10 }), { now: T0 })).orderId!
    await markPaid(db, nowe, 'PAID', { actorId: 'user:u-a573', poPrzywroceniu: hak })
    expect(hak).toHaveBeenCalledTimes(1)
    expect(await db.channelWrite.count({ where: { orderId: nowe, key: KLUCZ_PRZYWROCENIA } })).toBe(0)

    const b = await anulowanePoTerminie()
    await expect(markPaid(db, b.id, 'PAID', { actorId: 'user:u-a573', poPrzywroceniu: async () => { throw new Error('awaria zapisu') } })).rejects.toThrow('awaria zapisu')
    expect(await zam(b.id)).toMatchObject({ status: 'ANULOWANE', cancelReason: 'EXPIRED_UNPAID', paymentState: 'UNPAID' })
    expect(await zdarzenia(b.id, 'OPLACONE_PO_ANULOWANIU')).toBe(0)
  })
})
