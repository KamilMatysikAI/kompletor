// Punkt cięcia konta (`zamowieniaOd`) w hoście odczytu zamówień: stosowany tylko, gdy manifest adaptera konta deklaruje
// pole; data w przyszłości nie pomija zamówień po cichu (host ją pomija i daje alert konta). Fałszywy kanał, dane fikcyjne.
import { afterAll, beforeEach, describe, expect, it } from 'vitest'
import type { Prisma } from '@prisma/client'
import { FakeChannelState, fakeDefinition, fakeOrder } from '@/lib/adaptery/falszywy'
import { loadChannelAccounts } from '@/lib/adaptery/konta'
import { SPRZED_PUNKTU_CIECIA, ZAMOWIENIA_OD } from '@/lib/adaptery/punkt-ciecia-konta'
import { AdapterRegistry } from '@/lib/adaptery/rejestr'
import { ALERT_PUNKT_CIECIA_W_PRZYSZLOSCI, pollAccount } from '@/lib/cien/odczyt-zamowien'
import { ORG_A, testDb, truncateAll } from './db'
import { offer, product, seedBase } from './rdzen-fixtures'

const db = testDb()
afterAll(() => db.$disconnect())

const T = new Date('2026-10-25T10:00:00.000Z')
const H = 3600_000
const at = (ms: number) => new Date(T.getTime() + ms)
const SRC = { env: {}, envFallback: false }
const where = { organizationId_channel_channelAccountId: { organizationId: ORG_A, channel: 'WOO' as const, channelAccountId: 'sd' } }
const line = [{ externalLineId: '1', offerExternalId: '10', qty: 1, unitPriceGross: 10, vatRate: null }]

let state: FakeChannelState

async function konto(adapterKey: string, config: Record<string, unknown>) {
  await db.channelConfig.update({ where, data: { adapterKey, config: config as Prisma.InputJsonValue } })
  return (await loadChannelAccounts(db)).find((a) => a.channel === 'WOO' && a.channelAccountId === 'sd')!
}

const registry = () =>
  new AdapterRegistry([fakeDefinition(state, 'WOO', 'fake.v1'), fakeDefinition(state, 'WOO', 'fake.punkt.v1', { punktCiecia: true })])

const kopie = async () => (await db.channelOrderSnapshot.findMany({ orderBy: { externalId: 'asc' } })).map((x) => [x.externalId, x.skipReason, x.orderId !== null])

beforeEach(async () => {
  await truncateAll(db)
  await seedBase(db)
  state = new FakeChannelState()
  const a = await product(db, 'A', 5)
  await offer(db, 'WOO_SD', '10', a)
  // złożone 2 h i pół godziny przed odczytem
  state.upsertOrder(fakeOrder({ externalId: '1', createdAt: at(-2 * H), lines: line }))
  state.upsertOrder(fakeOrder({ externalId: '2', createdAt: at(-H / 2), lines: line }))
})

describe('punkt cięcia konta w hoście odczytu', () => {
  it('manifest deklaruje pole, punkt w przeszłości: starsze zamówienie pominięte, nowsze przyjęte, bez alertu', async () => {
    const acc = await konto('fake.punkt.v1', { [ZAMOWIENIA_OD]: at(-H).toISOString() })
    expect(await pollAccount(db, acc, { registry: registry(), secrets: SRC, now: () => T })).toMatchObject({ nowe: 1, pominiete: 1 })
    expect(await kopie()).toEqual([
      ['1', SPRZED_PUNKTU_CIECIA, false],
      ['2', null, true],
    ])
    expect(await db.alert.count({ where: { kind: ALERT_PUNKT_CIECIA_W_PRZYSZLOSCI } })).toBe(0)
  })

  it('punkt w przyszłości (pomyłka w roku): host go nie stosuje, oba zamówienia przyjęte, jeden alert konta na tę wartość', async () => {
    const acc = await konto('fake.punkt.v1', { [ZAMOWIENIA_OD]: '2027-10-25T09:00:00Z' })
    expect(await pollAccount(db, acc, { registry: registry(), secrets: SRC, now: () => T })).toMatchObject({ nowe: 2, pominiete: 0 })
    expect(await kopie()).toEqual([
      ['1', null, true],
      ['2', null, true],
    ])
    const alerty = await db.alert.findMany({ where: { kind: ALERT_PUNKT_CIECIA_W_PRZYSZLOSCI } })
    expect(alerty).toHaveLength(1)
    expect(alerty[0]!.message).toContain('2027-10-25T09:00:00Z')
    expect(alerty[0]!.message).toContain('w przyszłości')
    // kolejny odczyt z tą samą wartością: bez drugiego alertu
    await pollAccount(db, acc, { registry: registry(), secrets: SRC, now: () => at(5 * 60_000) })
    expect(await db.alert.count({ where: { kind: ALERT_PUNKT_CIECIA_W_PRZYSZLOSCI } })).toBe(1)
  })

  it('manifest adaptera konta nie deklaruje pola: wartość w konfiguracji bez wpływu (zamówienie sprzed niej przyjęte, bez alertu)', async () => {
    const acc = await konto('fake.v1', { [ZAMOWIENIA_OD]: at(-H).toISOString() })
    expect(acc.config[ZAMOWIENIA_OD]).toBeDefined()
    expect(await pollAccount(db, acc, { registry: registry(), secrets: SRC, now: () => T })).toMatchObject({ nowe: 2, pominiete: 0 })
    expect(await kopie()).toEqual([
      ['1', null, true],
      ['2', null, true],
    ])
    const acc2 = await konto('fake.v1', { [ZAMOWIENIA_OD]: '2027-10-25T09:00:00Z' })
    await pollAccount(db, acc2, { registry: registry(), secrets: SRC, now: () => at(5 * 60_000) })
    expect(await db.alert.count({ where: { kind: ALERT_PUNKT_CIECIA_W_PRZYSZLOSCI } })).toBe(0)
  })
})
