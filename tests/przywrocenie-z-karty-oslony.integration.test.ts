// Osłony przywrócenia z karty („Przywróć i oznacz jako opłacone” dla zamówienia anulowanego przez Kompletor za brak
// wpłaty w terminie): faktura już wystawiona (odmowa, także pod blokadą, i nieaktywny przycisk), konto sklepu wyłączone
// po błędach (wiersz otwarcia czeka, alert na zamówieniu bez dubli), alert zamykany odczytem „otwarte” ze sklepu
// i późniejsze anulowanie w sklepie, osobny tekst alertu przy zwrocie w sklepie. Fałszywy kanał, dane fikcyjne.
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Prisma } from '@prisma/client'
import { renderToStaticMarkup } from 'react-dom/server'
import { createElement as h } from 'react'
import { permissionsOf } from '@/lib/auth/uprawnienia'
import { FakeChannelState, fakeDefinition, type FakeOptions } from '@/lib/adaptery/falszywy'
import { AdapterRegistry } from '@/lib/adaptery/rejestr'
import { kluczKanalu, zapiszPorazke } from '@/lib/integracje/zdrowie'
import { daneKarty } from '@/lib/karta/dane'
import { oplacZPrzywroceniem, oznaczOplacone, PRZYWROCENIE_PO_FAKTURZE } from '@/lib/karta/platnosci'
import { ALERT_OTWORZ_RECZNIE, KLUCZ_PRZYWROCENIA, POWOD_OTWARCIA_KONTO_WYLACZONE, wykonajZapisy } from '@/lib/kanaly/zapis-host'
import { flagsOf } from '@/lib/rdzen/rezerwacja'
import { getPolicy, termsFor } from '@/lib/rdzen/polityka'
import { ingestOrder, runReservationExpiry, type IncomingOrder } from '@/lib/rdzen/zamowienia'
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
const SRC = { env: {}, envFallback: false }
const where = { organizationId_channel_channelAccountId: { organizationId: ORG_A, channel: 'WOO' as const, channelAccountId: 'sd' } }
const rew = (min: number) => new Date(T0.getTime() + min * 60_000).toISOString()

let state: FakeChannelState
let registry: AdapterRegistry

async function konto(fake: FakeOptions = { reopenStatus: 'processing' }, config: Record<string, unknown> = { zapisWlaczony: true }) {
  registry = new AdapterRegistry([fakeDefinition(state, 'WOO', 'fake.v1', fake)])
  await db.channelConfig.update({ where, data: { adapterKey: 'fake.v1', statusMode: 'PRACA', config: config as Prisma.InputJsonValue } })
}

async function anulowanePoTerminie(): Promise<{ id: string; inp: IncomingOrder }> {
  const p = await product(db, `PRZW-${Math.random().toString(36).slice(2, 7)}`, 3)
  const inp = order([{ productId: p, qty: 1 }], { paymentState: 'UNPAID', totalGross: 10, externalRevision: rew(0) })
  const id = (await ingestOrder(db, inp, { now: T0 })).orderId!
  const po = new Date(termsFor(T0, await getPolicy(db)).reservationDeadline.getTime() + 60_000)
  await runReservationExpiry(db, { now: po })
  await ingestOrder(db, { ...inp, cancelled: true, externalRevision: rew(10) })
  expect(await db.order.findUniqueOrThrow({ where: { id } })).toMatchObject({ status: 'ANULOWANE', cancelReason: 'EXPIRED_UNPAID' })
  state.statuses.set(inp.externalId, 'cancelled')
  return { id, inp }
}

const przywroc = (id: string) => oznaczOplacone(db, { orderId: id, userId: 'u-osl', uprawnienia: WLASCICIEL }, ENV, { registry })
const wykonaj = () => wykonajZapisy(db, { registry, secrets: SRC, now: new Date() })
const zam = (id: string) => db.order.findUniqueOrThrow({ where: { id } })
const otwarte = (id: string) => db.alert.findMany({ where: { kind: ALERT_OTWORZ_RECZNIE, ref: id, closedAt: null } })
const wiersz = (id: string) => db.channelWrite.findFirst({ where: { orderId: id, key: KLUCZ_PRZYWROCENIA } })
const render = async (id: string) => renderToStaticMarkup(h(Platnosc, { d: (await daneKarty(db, id, { userId: 'u-osl', uprawnienia: WLASCICIEL }, { env: ENV, registry }))!, uprawnienia: WLASCICIEL }))
const faktura = (orderId: string, state: 'ISSUED' | 'FAILED', n = 1) =>
  db.invoiceAttempt.create({ data: { orderId, packageNo: 1, attemptNo: n, idExternal: `${orderId}/1/${n}`, state } })
const wylaczKonto = async () => {
  for (let i = 0; i < 5; i++) await zapiszPorazke(db, { klucz: kluczKanalu('WOO', 'sd'), rodzaj: 'channel', nazwa: 'sd' }, 'HTTP 401', new Date())
}
const wlaczKonto = () => db.integrationHealth.deleteMany({})

beforeEach(async () => {
  await truncateAll(db)
  await seedBase(db)
  state = new FakeChannelState()
  await konto()
})

describe('przywrócenie z karty: osłony', () => {
  it('faktura wystawiona: odmowa bez zmian w bazie, przycisk nieaktywny z powodem; nieudana próba faktury nie blokuje', async () => {
    const { id } = await anulowanePoTerminie()
    await faktura(id, 'ISSUED')
    expect(await przywroc(id)).toEqual({ blad: PRZYWROCENIE_PO_FAKTURZE, zmiana: false })
    expect(await zam(id)).toMatchObject({ status: 'ANULOWANE', paymentState: 'UNPAID' })
    expect(await db.reservation.count({ where: { orderId: id, state: 'ACTIVE' } })).toBe(0)
    expect(await wiersz(id)).toBeNull()
    const html = await render(id)
    expect(html).toContain('Przywróć i oznacz jako opłacone')
    expect(html).toContain(PRZYWROCENIE_PO_FAKTURZE)
    expect(html).toContain(`aria-disabled="true" title="${PRZYWROCENIE_PO_FAKTURZE}"`)
    expect(html).not.toContain('Kompletor sam zmieni status')

    const b = await anulowanePoTerminie()
    await faktura(b.id, 'FAILED')
    expect(await przywroc(b.id)).toEqual({ blad: null, zmiana: true })
    expect((await zam(b.id)).paymentState).toBe('PAID')
  })

  it('faktura powstała po odczycie karty: warunek pod blokadą cofa przywrócenie (odczyt „Nowe”, w bazie już anulowane)', async () => {
    const { id } = await anulowanePoTerminie()
    const o = await zam(id)
    await faktura(id, 'ISSUED')
    // odczyt sprzed wygaszenia: wstępne sprawdzenie go przepuszcza, rozstrzyga hak pod blokadą
    expect(await oplacZPrzywroceniem(db, { ...o, status: 'NOWE', cancelReason: null }, 'user:u-osl', { registry })).toEqual({ blad: PRZYWROCENIE_PO_FAKTURZE, zmiana: false })
    expect(await zam(id)).toMatchObject({ status: 'ANULOWANE', paymentState: 'UNPAID' })
    expect(await db.orderEvent.count({ where: { orderId: id, kind: 'OPLACONE_PO_ANULOWANIU' } })).toBe(0)
    expect(await wiersz(id)).toBeNull()
  })

  it('konto wyłączone po błędach przy przycisku: wiersz czeka, jeden alert przez kolejne przebiegi, po włączeniu zapis i alert zamknięty', async () => {
    const { id } = await anulowanePoTerminie()
    await wylaczKonto()
    expect(await przywroc(id)).toEqual({ blad: null, zmiana: true })
    expect((await wiersz(id))?.state).toBe('OCZEKUJE')
    let a = await otwarte(id)
    expect(a).toHaveLength(1)
    expect(a[0]!.message).toContain(POWOD_OTWARCIA_KONTO_WYLACZONE)
    await db.channelWrite.updateMany({ where: { orderId: id }, data: { nextAttemptAt: new Date(0) } })
    await wykonaj()
    await db.channelWrite.updateMany({ where: { orderId: id }, data: { nextAttemptAt: new Date(0) } })
    await wykonaj()
    expect((await wiersz(id))?.state).toBe('OCZEKUJE')
    expect(await db.alert.count({ where: { kind: ALERT_OTWORZ_RECZNIE, ref: id } })).toBe(1)
    expect(state.writeCalls.filter((c) => c.op === 'status')).toHaveLength(0)

    await wlaczKonto()
    await db.channelWrite.updateMany({ where: { orderId: id }, data: { nextAttemptAt: new Date(0) } })
    await wykonaj()
    expect((await wiersz(id))?.state).toBe('WYSLANE')
    a = await otwarte(id)
    expect(a).toHaveLength(0)
  })

  it('konto wyłączone po błędach po zleceniu: przebieg odkłada wiersz i zakłada alert', async () => {
    const { id } = await anulowanePoTerminie()
    await przywroc(id)
    expect(await otwarte(id)).toHaveLength(0)
    await wylaczKonto()
    await wykonaj()
    expect((await wiersz(id))?.state).toBe('OCZEKUJE')
    expect((await otwarte(id))[0]!.message).toContain(POWOD_OTWARCIA_KONTO_WYLACZONE)
  })

  it('konto bez zapisu: odczyt „otwarte” ze sklepu zamyka alert i zdejmuje znacznik; późniejsze anulowanie w sklepie anuluje', async () => {
    await konto({ reopenStatus: 'processing' }, {})
    const { id, inp } = await anulowanePoTerminie()
    await przywroc(id)
    expect(await otwarte(id)).toHaveLength(1)
    expect(flagsOf(await zam(id)).otworzRecznie).toBe(true)
    // obsługa zmieniła status w sklepie: odczyt nieanulowany
    await ingestOrder(db, { ...inp, cancelled: false, paymentState: 'PAID', externalRevision: rew(40) })
    expect(await otwarte(id)).toHaveLength(0)
    const f = flagsOf(await zam(id))
    expect(f.otworzRecznie).toBeUndefined()
    expect(f.sklepOtwartyRewizja).toBe(rew(40))
    expect((await zam(id)).status).toBe('DO_REALIZACJI')
    // ktoś anulował w sklepie później: zwykłe anulowanie, nie „Do wyjaśnienia”
    expect((await ingestOrder(db, { ...inp, cancelled: true, paymentState: 'PAID', externalRevision: rew(50) })).status).toBe('ANULOWANE')
  })

  it('konto bez zapisu: odczyt otwarty, ale nieopłacony nic nie zamyka; późniejsze anulowanie w sklepie daje „Do wyjaśnienia”', async () => {
    await konto({ reopenStatus: 'processing' }, {})
    const { id, inp } = await anulowanePoTerminie()
    await przywroc(id)
    expect(await otwarte(id)).toHaveLength(1)
    // sklep zmienił zamówienie, które dalej czeka na wpłatę (np. nieudana płatność)
    await ingestOrder(db, { ...inp, cancelled: false, paymentState: 'UNPAID', externalRevision: rew(40) })
    expect(await otwarte(id)).toHaveLength(1)
    const f = flagsOf(await zam(id))
    expect(f.otworzRecznie).toBe(true)
    expect(f.sklepOtwartyRewizja).toBeUndefined()
    expect(await zam(id)).toMatchObject({ status: 'DO_REALIZACJI', paymentState: 'PAID' })
    // sklep sam anulował nieopłacone: u nas opłacone, więc decyzja obsługi, nie ciche anulowanie
    expect((await ingestOrder(db, { ...inp, cancelled: true, paymentState: 'UNPAID', externalRevision: rew(50) })).status).toBe('DO_WYJASNIENIA')
    expect(await zam(id)).toMatchObject({ status: 'DO_WYJASNIENIA', paymentState: 'PAID' })
  })

  it('znacznik alertu z przebiegu zapisów idzie pod blokadą zamówienia: równoległa zmiana flag starą kopią go nie kasuje', async () => {
    const { id } = await anulowanePoTerminie()
    await przywroc(id)
    expect(await otwarte(id)).toHaveLength(0)
    await wylaczKonto()
    const o = await zam(id)
    let przebieg: Promise<unknown> | null = null
    await db.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT 1 AS ok FROM (SELECT pg_advisory_xact_lock(hashtextextended(${`order:${o.organizationId}:${o.channel}:${o.channelAccountId}:${o.externalId}`}, 0))) s`
      const stare = (await tx.order.findUniqueOrThrow({ where: { id } })).flags as Prisma.JsonObject
      przebieg = wykonaj()
      await new Promise((r) => setTimeout(r, 500))
      // jak odczyt z kanału: zapis pełnych flag z kopii wczytanej przed alertem
      await tx.order.update({ where: { id }, data: { flags: { ...stare, testowyZnacznik: true } } })
    }, { timeout: 20_000 })
    await przebieg
    const f = flagsOf(await zam(id))
    expect(f.otworzRecznie).toBe(true)
    expect((f as Record<string, unknown>).testowyZnacznik).toBe(true)
    expect(await otwarte(id)).toHaveLength(1)
  })

  it('konto bez zapisu: odczyt dalej „anulowane” (obsługa nie zmieniła) zostawia alert i daje „Do wyjaśnienia”', async () => {
    await konto({ reopenStatus: 'processing' }, {})
    const { id, inp } = await anulowanePoTerminie()
    await przywroc(id)
    expect((await ingestOrder(db, { ...inp, cancelled: true, paymentState: 'PAID', externalRevision: rew(40) })).status).toBe('DO_WYJASNIENIA')
    expect(await otwarte(id)).toHaveLength(1)
  })

  it('zwrot w sklepie: alert z osobnym zdaniem, bez rady „zmień na opłacone”; zastępuje treść wcześniejszego alertu', async () => {
    const { id, inp } = await anulowanePoTerminie()
    await wylaczKonto()
    await przywroc(id)
    expect(await otwarte(id)).toHaveLength(1)
    await wlaczKonto()
    state.statuses.set(inp.externalId, 'refunded')
    await db.channelWrite.updateMany({ where: { orderId: id }, data: { nextAttemptAt: new Date(0) } })
    await wykonaj()
    expect((await wiersz(id))?.state).toBe('BLAD')
    const a = await otwarte(id)
    expect(a).toHaveLength(1)
    expect(a[0]!.message).toMatch(/zamówienie \S+ jest zwrócone albo usunięte\. Wyjaśnij to, zanim wyślesz towar\.$/)
    expect(a[0]!.message).not.toContain('opłacone w realizacji')
  })
})
