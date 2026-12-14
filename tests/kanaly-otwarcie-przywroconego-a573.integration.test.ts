// A-573 część 2a: po „Przywróć i oznacz jako opłacone” (zamówienie anulowane przez Kompletor za brak wpłaty w terminie)
// host zapisu zleca kanałowi otwarcie zamówienia: wiersz ChannelWrite STATUS z kluczem PRZYWROCONE, status docelowy
// z manifestu adaptera (`channelBehavior.reopenStatus`), wykonanie z osłoną `reopenCancelled`. Konto bez zapisu albo kanał
// bez deklaracji: bez wiersza, alert na zamówieniu. Błąd trwały nie cofa przywrócenia. Fałszywy kanał, dane fikcyjne.
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Prisma } from '@prisma/client'
import { renderToStaticMarkup } from 'react-dom/server'
import { createElement as h } from 'react'
import { permissionsOf } from '@/lib/auth/uprawnienia'
import { FakeChannelState, fakeDefinition, type FakeOptions } from '@/lib/adaptery/falszywy'
import { AdapterRegistry } from '@/lib/adaptery/rejestr'
import { daneKarty } from '@/lib/karta/dane'
import { oznaczOplacone, PRZYWROCENIE_OPIS, PRZYWROCENIE_OPIS_BEZ_SKLEPU, PRZYWROCENIE_OPIS_SKLEP } from '@/lib/karta/platnosci'
import { ALERT_OTWORZ_RECZNIE, KLUCZ_PRZYWROCENIA, wykonajZapisy, zaplanujZapisy, zlecOtwarcieWKanale } from '@/lib/kanaly/zapis-host'
import { getPolicy, termsFor } from '@/lib/rdzen/polityka'
import { cancelOrder, ingestOrder, markPaid, runReservationExpiry } from '@/lib/rdzen/zamowienia'
import { ORG_A, testDb, truncateAll } from './db'
import { order, product, seedBase, T0 } from './rdzen-fixtures'

vi.mock('server-only', () => ({}))
vi.mock('next/headers', () => ({ cookies: async () => ({ get: () => undefined, set: () => undefined }), headers: async () => new Headers() }))
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }))
vi.mock('@/lib/panel/kontekst', () => ({
  requireSession: async () => {
    throw new Error('akcja nie powinna się wykonać w teście renderu')
  },
  requirePermission: async () => {
    throw new Error('akcja nie powinna się wykonać w teście renderu')
  },
}))

const { Platnosc } = await import('@/app/(panel)/zamowienia/[id]/platnosc')

const db = testDb()
afterAll(async () => {
  await db.$disconnect()
})

const ENV = { EKRANY_PRACA: '1' }
const WLASCICIEL = permissionsOf({ role: 'WLASCICIEL', permissions: [], deniedPermissions: [] })
const w = (orderId: string) => ({ orderId, userId: 'u-a573', uprawnienia: WLASCICIEL })
const SRC = { env: {}, envFallback: false }
const where = { organizationId_channel_channelAccountId: { organizationId: ORG_A, channel: 'WOO' as const, channelAccountId: 'sd' } }

let state: FakeChannelState
let registry: AdapterRegistry

/** Konto WOO/sd na fałszywym kanale w trybie pracy statusów; `fake` = opcje manifestu, `config` = konfiguracja konta. */
async function konto(fake: FakeOptions = { reopenStatus: 'processing' }, config: Record<string, unknown> = { zapisWlaczony: true }) {
  registry = new AdapterRegistry([fakeDefinition(state, 'WOO', 'fake.v1', fake)])
  await db.channelConfig.update({ where, data: { adapterKey: 'fake.v1', statusMode: 'PRACA', config: config as Prisma.InputJsonValue } })
}

async function anulowanePoTerminie(): Promise<{ id: string; ext: string }> {
  const a = await product(db, `A573K-${Math.random().toString(36).slice(2, 7)}`, 3)
  const id = (await ingestOrder(db, order([{ productId: a, qty: 1 }], { paymentState: 'UNPAID', totalGross: 10 }), { now: T0 })).orderId!
  const po = new Date(termsFor(T0, await getPolicy(db)).reservationDeadline.getTime() + 60_000)
  await runReservationExpiry(db, { now: po })
  const o = await db.order.findUniqueOrThrow({ where: { id } })
  expect(o).toMatchObject({ status: 'ANULOWANE', cancelReason: 'EXPIRED_UNPAID' })
  state.statuses.set(o.externalId, 'cancelled') // sklep: anulowane (zapis anulowania nieopłaconego albo ręcznie)
  return { id, ext: o.externalId }
}

const przywroc = (id: string) => oznaczOplacone(db, w(id), ENV, { registry })
const wykonaj = () => wykonajZapisy(db, { registry, secrets: SRC, now: new Date() })
const wiersze = (id: string) => db.channelWrite.findMany({ where: { orderId: id, key: KLUCZ_PRZYWROCENIA } })
const alerty = (id: string) => db.alert.findMany({ where: { kind: ALERT_OTWORZ_RECZNIE, ref: id } })
const render = async (id: string) => renderToStaticMarkup(h(Platnosc, { d: (await daneKarty(db, id, { userId: 'u-a573', uprawnienia: WLASCICIEL }, { env: ENV, registry }))!, uprawnienia: WLASCICIEL }))

beforeEach(async () => {
  await truncateAll(db)
  await seedBase(db)
  state = new FakeChannelState()
  await konto()
})

describe('A-573: otwarcie w sklepie zamówienia przywróconego z karty', () => {
  it('przycisk tworzy jedno zlecenie; wykonanie woła kanał z osłoną otwarcia i statusem z manifestu; drugi klik bez drugiego wiersza', async () => {
    const { id, ext } = await anulowanePoTerminie()
    expect(await render(id)).toContain(PRZYWROCENIE_OPIS_SKLEP.slice(-60))
    expect(await przywroc(id)).toEqual({ blad: null, zmiana: true })
    const [r] = await wiersze(id)
    expect(r).toMatchObject({ kind: 'STATUS', channelStatus: 'processing', mode: 'PRACA', state: 'OCZEKUJE' })
    expect(await render(id)).toContain('Status w sklepie: zmiana czeka na wysłanie')
    // drugi klik i przebieg planu: ten sam jeden wiersz
    expect(await przywroc(id)).toEqual({ blad: null, zmiana: false })
    expect((await zaplanujZapisy(db, registry)).otwarcia).toBe(0)
    expect(await zlecOtwarcieWKanale(db, id, { registry })).toBe('ZLECONE')
    expect(await wiersze(id)).toHaveLength(1)
    const st = await wykonaj()
    expect(st.wyslane).toBe(1)
    expect(state.writeCalls.filter((c) => c.op === 'status')).toEqual([{ op: 'status', reference: r!.reference, target: `${ext}:processing`, guard: { reopenCancelled: true } }])
    expect(state.statuses.get(ext)).toBe('processing')
    expect((await wiersze(id))[0]).toMatchObject({ state: 'WYSLANE' })
    expect(await alerty(id)).toHaveLength(0)
    expect(await render(id)).toContain('Status w sklepie: zmieniony')
    expect(await db.order.findUniqueOrThrow({ where: { id } })).toMatchObject({ status: 'DO_REALIZACJI', paymentState: 'PAID' })
  })

  it('zapis do sklepu wyłączony na koncie: bez wiersza, alert na zamówieniu i na karcie, zdanie „zmień w sklepie”', async () => {
    await konto({ reopenStatus: 'processing' }, {})
    const { id } = await anulowanePoTerminie()
    const przed = await render(id)
    expect(przed).toContain(PRZYWROCENIE_OPIS.slice(-60))
    expect(przed).not.toContain(PRZYWROCENIE_OPIS_SKLEP.slice(-60))
    expect(await przywroc(id)).toEqual({ blad: null, zmiana: true })
    expect(await wiersze(id)).toHaveLength(0)
    const [a] = await alerty(id)
    expect(a!.message).toMatch(/ma nadal status „Anulowano”/)
    expect(a!.message).toMatch(/zapis do sklepu wyłączony/)
    // nazwa konta jak w panelu, nie identyfikator techniczny kanału
    expect(a!.message).not.toMatch(/WOO\//)
    expect(await render(id)).toContain('Zmień status w sklepie')
    // plan nie dokłada zlecenia ani drugiego alertu
    expect((await zaplanujZapisy(db, registry)).otwarcia).toBe(0)
    expect(await alerty(id)).toHaveLength(1)
    expect(state.writeCalls).toEqual([])
  })

  it('kanał bez deklaracji statusu otwarcia: bez wiersza, alert', async () => {
    await konto({})
    const { id } = await anulowanePoTerminie()
    await przywroc(id)
    expect(await wiersze(id)).toHaveLength(0)
    expect((await alerty(id))[0]!.message).toMatch(/nie przyjmuje z Kompletora otwarcia/)
  })

  it('błąd trwały kanału: wiersz BLAD, alert na zamówieniu, zamówienie zostaje „Do realizacji” i opłacone', async () => {
    const { id } = await anulowanePoTerminie()
    await przywroc(id)
    state.writeFailures.push('TRWALY')
    expect((await wykonaj()).bledy).toBe(1)
    expect((await wiersze(id))[0]).toMatchObject({ state: 'BLAD' })
    expect((await alerty(id))[0]!.message).toMatch(/sklep odrzucił zmianę statusu/)
    expect(await db.order.findUniqueOrThrow({ where: { id } })).toMatchObject({ status: 'DO_REALIZACJI', paymentState: 'PAID' })
  })

  it('zwrot w sklepie: kanał odmawia (TRWALY), alert, status w sklepie bez zmian', async () => {
    const { id, ext } = await anulowanePoTerminie()
    state.statuses.set(ext, 'refunded')
    await przywroc(id)
    await wykonaj()
    expect(state.statuses.get(ext)).toBe('refunded')
    expect(await alerty(id)).toHaveLength(1)
  })

  it('zamówienie znów anulowane przed wykonaniem: wiersz pominięty, kanał bez wywołania', async () => {
    const { id } = await anulowanePoTerminie()
    await przywroc(id)
    await cancelOrder(db, id, { actorId: 'user:u-a573', now: new Date() })
    expect((await wykonaj()).pominiete).toBe(1)
    expect((await wiersze(id))[0]!.result).toMatch(/^pominięte/)
    expect(state.writeCalls).toEqual([])
  })

  it('wynik niejednoznaczny nierozstrzygnięty: wiersz NIEJEDNOZNACZNY i alert „zmień status w sklepie” na karcie', async () => {
    const { id } = await anulowanePoTerminie()
    await przywroc(id)
    state.writeFailures.push('NIEJEDNOZNACZNY_NIEWYKONANY')
    state.referenceLookupFailures = 1
    expect((await wykonaj()).niejednoznaczne).toBe(1)
    expect((await wiersze(id))[0]).toMatchObject({ state: 'NIEJEDNOZNACZNY' })
    const [a] = await alerty(id)
    expect(a!.message).toMatch(/nie wiadomo, czy sklep przyjął zmianę statusu/)
    expect(await render(id)).toContain('Zmień status w sklepie')
  })

  it('wynik niejednoznaczny rozstrzygnięty odszukaniem: wiersz WYSLANE z rewizją sklepu, bez alertu', async () => {
    const { id, ext } = await anulowanePoTerminie()
    await przywroc(id)
    state.revisionAfterReopen = '2026-12-10T12:30:00.000Z'
    state.writeFailures.push('NIEJEDNOZNACZNY_WYKONANY')
    expect((await wykonaj()).wyslane).toBe(1)
    expect((await wiersze(id))[0]).toMatchObject({ state: 'WYSLANE', result: 'rewizja:2026-12-10T12:30:00.000Z' })
    expect(state.statuses.get(ext)).toBe('processing')
    expect(await alerty(id)).toHaveLength(0)
  })

  it('zapis porzucony w trakcie (przebieg padł): wiersz NIEJEDNOZNACZNY i alert „zmień status w sklepie”', async () => {
    const { id } = await anulowanePoTerminie()
    await przywroc(id)
    await db.channelWrite.updateMany({ where: { orderId: id, key: KLUCZ_PRZYWROCENIA }, data: { state: 'WYSYLANIE', lockedAt: new Date(Date.now() - 60 * 60_000) } })
    expect((await wykonaj()).porzucone).toBe(1)
    expect((await wiersze(id))[0]).toMatchObject({ state: 'NIEJEDNOZNACZNY' })
    expect((await alerty(id))[0]!.message).toMatch(/przebieg przerwany/)
  })

  it('alert zamknięty przez obsługę, ponowiona próba znów nieudana: nowy otwarty alert; udane otwarcie zamyka go i zwalnia klucz', async () => {
    const { id } = await anulowanePoTerminie()
    await przywroc(id)
    state.writeFailures.push('TRWALY')
    await wykonaj()
    expect(await alerty(id)).toHaveLength(1)
    await db.alert.updateMany({ where: { kind: ALERT_OTWORZ_RECZNIE, ref: id }, data: { closedAt: new Date() } })
    // „Wypchnij teraz”: wiersz wraca do kolejki
    const ponow = () => db.channelWrite.updateMany({ where: { orderId: id, key: KLUCZ_PRZYWROCENIA }, data: { state: 'OCZEKUJE', attempts: 0, nextAttemptAt: new Date(Date.now() - 1000), lastError: null } })
    await ponow()
    state.writeFailures.push('TRWALY')
    await wykonaj()
    const po = await alerty(id)
    expect(po).toHaveLength(2)
    expect(po.filter((a) => a.closedAt === null)).toHaveLength(1)
    expect(await render(id)).toContain('Zmień status w sklepie')
    // drugi nieudany przebieg przy otwartym alercie: bez dubla
    await ponow()
    state.writeFailures.push('TRWALY')
    await wykonaj()
    expect(await alerty(id)).toHaveLength(2)
    await ponow()
    expect((await wykonaj()).wyslane).toBe(1)
    const koniec = await alerty(id)
    expect(koniec.every((a) => a.closedAt !== null && a.dedupeKey === null)).toBe(true)
  })

  it('zamówienie ręczne (bez sklepu): zdanie pod przyciskiem bez sklepu, przywrócenie bez zlecenia i bez alertu, plan go pomija', async () => {
    const a = await product(db, `A573R-${Math.random().toString(36).slice(2, 7)}`, 3)
    const id = (await ingestOrder(db, order([{ productId: a, qty: 1 }], { paymentState: 'UNPAID', totalGross: 10, channel: 'RECZNE' }), { now: T0 })).orderId!
    const po = new Date(termsFor(T0, await getPolicy(db)).reservationDeadline.getTime() + 60_000)
    await runReservationExpiry(db, { now: po })
    const o = await db.order.findUniqueOrThrow({ where: { id } })
    expect(o).toMatchObject({ status: 'ANULOWANE', cancelReason: 'EXPIRED_UNPAID' })
    await db.channelConfig.updateMany({ where: { channel: 'RECZNE', channelAccountId: 'panel' }, data: { statusMode: 'PRACA' } })
    const s = await render(id)
    expect(s).toContain(PRZYWROCENIE_OPIS_BEZ_SKLEPU)
    expect(s).not.toContain('W sklepie status zostaje')
    expect(s).not.toContain('Kompletor sam zmieni status w sklepie')
    expect(await przywroc(id)).toEqual({ blad: null, zmiana: true })
    expect(await wiersze(id)).toHaveLength(0)
    expect(await alerty(id)).toHaveLength(0)
    expect((await zaplanujZapisy(db, registry)).otwarcia ?? 0).toBe(0)
  })

  it('przerwa po przycisku (przywrócone bez zlecenia): plan dokłada zlecenie raz', async () => {
    const { id } = await anulowanePoTerminie()
    await markPaid(db, id, 'PAID', { actorId: 'user:u-a573' })
    expect(await wiersze(id)).toHaveLength(0)
    expect((await zaplanujZapisy(db, registry)).otwarcia).toBe(1)
    expect((await zaplanujZapisy(db, registry)).otwarcia).toBe(0)
    expect(await wiersze(id)).toHaveLength(1)
  })
})
