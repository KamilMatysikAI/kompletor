// host zapisu stanów + adapter `allegro.zapis.v1` na atrapie HTTP Allegro: automatyczne wznawianie ofert zakończonych
// przez Allegro z braku stanu. Flaga z pola oferty albo ustawienia konta, wznowienie tylko przy endedBy =
// EMPTY_STOCK, dziennik zmian, wyzwalacz rejestru na nowym polu i wymuszony zapis po włączeniu. Osłony: wznowienie dopiero
// po odczycie zamówień, który zaczął się po zakończeniu oferty; zapamiętany werdykt; dobowy limit; tryb cień nic nie wysyła.
// Dane fikcyjne, zero połączeń z prawdziwym Allegro.
import { afterAll, beforeEach, describe, expect, it } from 'vitest'
import { ALLEGRO_SECRETS as S } from '@/lib/adaptery/allegro'
import { defaultRegistry } from '@/lib/adaptery/domyslne'
import { writeAccountSecrets } from '@/lib/adaptery/rotacja-sekretow'
import { adapterStanowKonta, wyslijStanyKonta } from '@/lib/kanaly/zapis-host'
import { ENCJA_DZIENNIKA } from '@/lib/kanaly/stan-zerowy-host'
import { podgladWznawiania, ustawWznawianieOferty, wymusZapisWznawiania } from '@/lib/kanaly/wznawianie-ofert'
import type { PushItem } from '@/lib/rdzen/propagacja'
import { setSecret } from '@/lib/sekrety'
import { API, AUTH, FAKE_CLIENT_ID, FAKE_CLIENT_SECRET, FakeAllegroZapis, UA } from './allegro-zapis-atrapa'
import { testDb, truncateAll } from './db'
import { product, seedBase } from './rdzen-fixtures'

const db = testDb()
afterAll(() => db.$disconnect())

const T = new Date('2026-12-04T10:00:00.000Z')
const at = (min: number) => new Date(T.getTime() + min * 60_000)
const ENV = { APP_ENCRYPTION_KEY: '0'.repeat(64) }
const SRC = { env: ENV, envFallback: false }
const ACC = { channel: 'ALLEGRO' as const, channelAccountId: '71046' }

let fake: FakeAllegroZapis
let pid: string
const ctx = (now: Date) => ({ registry: defaultRegistry(), secrets: SRC, fetch: fake.fetch, now, http: { pollDelayMs: 0, minIntervalMs: 0, retry: { attempts: 1, baseDelayMs: 0 } } })

async function konto(config: Record<string, unknown> = {}, stockMode: 'PRACA' | 'CIEN' = 'PRACA') {
  await db.channelConfig.updateMany({ where: { channel: 'ALLEGRO' }, data: { active: false } })
  await db.channelConfig.create({
    data: { ...ACC, name: 'Allegro', adapterKey: 'allegro.zapis.v1', stockMode, config: { apiUrl: API, authUrl: AUTH, userAgent: UA, zapisWlaczony: true, ...config } },
  })
  await setSecret(db, S.clientId, FAKE_CLIENT_ID, ENV, ACC)
  await setSecret(db, S.clientSecret, FAKE_CLIENT_SECRET, ENV, ACC)
  const pair = fake.base.issuePair()
  await writeAccountSecrets(db, ACC, { [S.access]: pair.access, [S.refresh]: pair.refresh, [S.expiresAt]: at(600).toISOString() }, ENV)
}

async function oferta(externalId: string, extra: { autoResume?: boolean | null; lastPushedQty?: number; endedByZeroStockAt?: Date } = {}) {
  return db.channelOffer.create({ data: { ...ACC, externalId, productId: pid, qtyBasePerOffer: 1, ...extra } })
}

// odczyt zamówień zaczął się w chwili zapisu (po zakończeniu ofert w testach), chyba że test poda inny
async function push(items: { offerId: string; externalId: string; qty: number }[], now = T, odczytZamowienAt: Date | null = now) {
  const a = await adapterStanowKonta(db, ACC, ctx(now))
  if (!a || 'zablokowane' in a) throw new Error(`konto zablokowane: ${a && 'zablokowane' in a ? a.zablokowane : 'cień'}`)
  return a.push(items.map((i): PushItem => ({ offerId: i.offerId, externalId: i.externalId, channelAccountId: ACC.channelAccountId, targetQty: i.qty, force: true, ...(odczytZamowienAt ? { odczytZamowienAt: odczytZamowienAt.toISOString() } : {}) })))
}

const dziennik = async () => (await db.auditLog.findMany({ where: { entity: ENCJA_DZIENNIKA }, orderBy: { createdAt: 'asc' } })).map((r) => [(r.after as Record<string, unknown>)['oferta'], (r.after as Record<string, unknown>)['akcja']])

beforeEach(async () => {
  await truncateAll(db)
  await seedBase(db)
  fake = new FakeAllegroZapis()
  fake.base.clock = () => T.getTime()
  pid = await product(db, 'P-A544', 0)
})

describe('automatyczne wznawianie przez host', () => {
  it('konto z wznawianiem: oferta zakończona przez Allegro z braku stanu wraca, wpis „wznowiona-auto”; zakończona ręcznie zostaje', async () => {
    await konto({ wznawiajPoBrakuStanu: true })
    fake.putOffer('6001', 'ENDED', 0, at(-600).toISOString(), { endedBy: 'EMPTY_STOCK' })
    fake.putOffer('6002', 'ENDED', 0, at(-600).toISOString(), { endedBy: 'USER' })
    const a = await oferta('6001')
    const b = await oferta('6002')
    const r = await push([
      { offerId: a.id, externalId: '6001', qty: 72 },
      { offerId: b.id, externalId: '6002', qty: 35 },
    ])
    expect(r.every((x) => x.ok)).toBe(true)
    expect(fake.publicationOf('6001')).toBe('ACTIVE')
    expect(fake.publicationOf('6002')).toBe('ENDED')
    expect(fake.stock.get('6002')).toBe(35)
    // kolejność wpisów z jednego przebiegu nie jest częścią kontraktu (ten sam znacznik czasu)
    expect((await dziennik()).sort()).toEqual([
      ['6001', 'wznowiona-auto'],
      ['6002', 'zakonczona-poza'],
    ])
    // ta sama oferta zakończona ręcznie w kolejnym zapisie tej doby: bez drugiego wpisu
    await push([{ offerId: b.id, externalId: '6002', qty: 34 }], at(30))
    expect((await dziennik()).filter(([o]) => o === '6002')).toHaveLength(1)
  })

  it('pole oferty wygrywa z kontem: false = bez wznowienia i bez odczytu szczegółu; true przy koncie wyłączonym = wznowienie', async () => {
    await konto()
    fake.putOffer('6003', 'ENDED', 0, at(-600).toISOString(), { endedBy: 'EMPTY_STOCK' })
    fake.putOffer('6004', 'ENDED', 0, at(-600).toISOString(), { endedBy: 'EMPTY_STOCK' })
    const a = await oferta('6003', { autoResume: false })
    const b = await oferta('6004', { autoResume: true })
    await push([
      { offerId: a.id, externalId: '6003', qty: 5 },
      { offerId: b.id, externalId: '6004', qty: 5 },
    ])
    expect(fake.publicationOf('6003')).toBe('ENDED')
    expect(fake.publicationOf('6004')).toBe('ACTIVE')
    expect(fake.requests.filter((x) => x.startsWith('GET /sale/product-offers/'))).toEqual(['GET /sale/product-offers/6004'])
  })

  it('zmiana pola autoResume kasuje skrót rejestru synchronizacji tej oferty (wyzwalacz w bazie)', async () => {
    await konto()
    const o = await oferta('6005')
    await db.channelSyncState.create({ data: { ...ACC, offerExternalId: '6005', contentHash: 'x', qty: 3, syncedAt: T } })
    await db.channelOffer.update({ where: { id: o.id }, data: { lastPushedQty: 4 } })
    expect(await db.channelSyncState.count({ where: { offerExternalId: '6005' } })).toBe(1)
    await db.channelOffer.update({ where: { id: o.id }, data: { autoResume: true } })
    expect(await db.channelSyncState.count({ where: { offerExternalId: '6005' } })).toBe(0)
  })

  it('włączenie na ofercie: wpis w historii oferty i wymuszony job z ostatnio wysłanym stanem', async () => {
    await konto()
    const o = await oferta('6006', { lastPushedQty: 39 })
    expect(await ustawWznawianieOferty(db, o.id, true, { actorId: 'u-test', now: T })).toBe('ZMIENIONO')
    expect(await ustawWznawianieOferty(db, o.id, true, { actorId: 'u-test', now: T })).toBe('BEZ_ZMIAN')
    expect(await db.stockSyncJob.findUnique({ where: { offerId: o.id } })).toMatchObject({ force: true, targetQty: 39 })
    const h = await db.auditLog.findMany({ where: { entity: 'ChannelOffer', entityId: o.id } })
    expect(h.map((x) => x.after)).toEqual([{ autoResume: true, oferta: '6006' }])
  })

  it('włączenie na koncie: joby wymuszone tylko dla ofert z dodatnim stanem i bez własnego „nie”; istniejący job dostaje force', async () => {
    await konto({ wznawiajPoBrakuStanu: true })
    const a = await oferta('6007', { lastPushedQty: 77 })
    const b = await oferta('6008', { lastPushedQty: 0 })
    const c = await oferta('6009', { lastPushedQty: 12, autoResume: false })
    const d = await oferta('6010', { lastPushedQty: 5 })
    await db.stockSyncJob.create({ data: { offerId: d.id, ...ACC, targetQty: 6, sourceVersion: 1, computedAt: T, firstChangeAt: T, nextAttemptAt: at(60) } })
    expect(await wymusZapisWznawiania(db, ACC, { config: { wznawiajPoBrakuStanu: true }, now: T })).toBe(2)
    const jobs = await db.stockSyncJob.findMany({ orderBy: { targetQty: 'asc' } })
    expect(jobs.map((j) => [j.offerId, j.targetQty, j.force])).toEqual([
      [d.id, 6, true],
      [a.id, 77, true],
    ])
    // job odstawiony nie rusza przed swoim terminem
    expect(jobs[0]?.nextAttemptAt).toEqual(at(60))
    expect([b.id, c.id].every((id) => !jobs.some((j) => j.offerId === id))).toBe(true)
  })
})

describe('osłony automatycznego wznawiania (host i rdzeń)', () => {
  const job = (offerId: string, targetQty: number, kiedy = T) => db.stockSyncJob.create({ data: { offerId, ...ACC, targetQty, sourceVersion: 1, computedAt: kiedy, firstChangeAt: kiedy, nextAttemptAt: kiedy } })
  const odczytZamowien = (start: Date, koniec: Date) => db.channelOrderPoll.create({ data: { ...ACC, startedAt: start, finishedAt: koniec, ok: true } })

  it('spadek stanu tuż po zakończeniu przez Allegro: bez wznowienia do odczytu zamówień, który zaczął się po zakończeniu', async () => {
    await konto({ wznawiajPoBrakuStanu: true })
    // Allegro sprzedało ostatnie sztuki o -1 min; ostatni udany odczyt zamówień zaczął się o -3 min
    fake.putOffer('6020', 'ENDED', 0, at(-1).toISOString(), { endedBy: 'EMPTY_STOCK' })
    const o = await oferta('6020', { lastPushedQty: 3 })
    await odczytZamowien(at(-3), at(-2))
    await job(o.id, 2)
    await wyslijStanyKonta(db, ACC, ctx(T))
    expect(fake.pubActions('ACTIVATE')).toEqual([])
    expect(fake.publicationOf('6020')).toBe('ENDED')
    expect(fake.stock.get('6020')).toBe(2)
    const j = await db.stockSyncJob.findUniqueOrThrow({ where: { offerId: o.id } })
    expect(j.lastError).toContain('wznowię dopiero po odczycie zamówień')
    expect((await db.channelOffer.findUniqueOrThrow({ where: { id: o.id } })).lastPushedQty).toBe(3)
    // odłożone wznowienie to nie awaria kanału: próba się nie liczy, zdrowie konta bez zmian, także po 16 minutach bez odczytu
    expect(j.attempts).toBe(0)
    await wyslijStanyKonta(db, ACC, ctx(at(16)))
    expect(fake.publicationOf('6020')).toBe('ENDED')
    expect((await db.stockSyncJob.findUniqueOrThrow({ where: { offerId: o.id } })).attempts).toBe(0)
    expect((await db.channelHealth.findMany({ where: ACC })).every((h) => h.failingSince === null)).toBe(true)
    expect(await db.alert.count({ where: { kind: 'KANAL_NIEDOSTEPNY' } })).toBe(0)
    // kolejny odczyt zamówień zaczął się po zakończeniu: ponowienie wznawia ofertę
    await odczytZamowien(at(16.5), at(17))
    await wyslijStanyKonta(db, ACC, ctx(at(18)))
    expect(fake.publicationOf('6020')).toBe('ACTIVE')
    expect(fake.pubActions('ACTIVATE')).toEqual(['6020'])
    expect(await dziennik()).toEqual([['6020', 'wznowiona-auto']])
    expect(await db.stockSyncJob.count({ where: { offerId: o.id } })).toBe(0)
  })

  it('tryb cień z włączonym wznawianiem: tylko „wysłałbym”, żadnego żądania do Allegro', async () => {
    await konto({ wznawiajPoBrakuStanu: true }, 'CIEN')
    fake.putOffer('6021', 'ENDED', 0, at(-600).toISOString(), { endedBy: 'EMPTY_STOCK' })
    const o = await oferta('6021', { lastPushedQty: 80, autoResume: true })
    await job(o.id, 72)
    await wyslijStanyKonta(db, ACC, ctx(T))
    expect(fake.requests).toEqual([])
    expect(fake.publicationOf('6021')).toBe('ENDED')
    expect((await db.channelPushLog.findMany({ where: { offerId: o.id } })).map((l) => [l.mode, l.targetQty])).toEqual([['CIEN', 72]])
    expect(await dziennik()).toEqual([])
  })

  it('werdykt „zakończona ręcznie” zapamiętany na ofercie: kolejny zapis bez odczytu szczegółu i bez drugiego wpisu', async () => {
    await konto({ wznawiajPoBrakuStanu: true })
    fake.putOffer('6022', 'ENDED', 0, at(-600).toISOString(), { endedBy: 'USER' })
    const o = await oferta('6022')
    await push([{ offerId: o.id, externalId: '6022', qty: 5 }])
    expect((await db.channelOffer.findUniqueOrThrow({ where: { id: o.id } })).autoResumeSkipEndedAt).toEqual(at(-600))
    await push([{ offerId: o.id, externalId: '6022', qty: 4 }], at(5))
    expect(fake.requests.filter((x) => x.startsWith('GET /sale/product-offers/'))).toEqual(['GET /sale/product-offers/6022'])
    expect(fake.stock.get('6022')).toBe(4)
    expect(await dziennik()).toEqual([['6022', 'zakonczona-poza']])
  })

  it('dobowy limit wznowień z dziennika: ponad limit sama ilość, wpis i alert KANAL_LIMIT_WZNOWIEN', async () => {
    await konto({ wznawiajPoBrakuStanu: true, limitWznowienDoba: 1 })
    fake.putOffer('6023', 'ENDED', 0, at(-600).toISOString(), { endedBy: 'EMPTY_STOCK' })
    fake.putOffer('6024', 'ENDED', 0, at(-600).toISOString(), { endedBy: 'EMPTY_STOCK' })
    const a = await oferta('6023')
    const b = await oferta('6024')
    await push([{ offerId: a.id, externalId: '6023', qty: 3 }])
    await push([{ offerId: b.id, externalId: '6024', qty: 3 }], at(5))
    expect(fake.publicationOf('6023')).toBe('ACTIVE')
    expect(fake.publicationOf('6024')).toBe('ENDED')
    expect(fake.stock.get('6024')).toBe(3)
    expect((await dziennik()).sort()).toEqual([
      ['6023', 'wznowiona-auto'],
      ['6024', 'wznowienie-limit'],
    ])
    expect((await db.alert.findMany()).map((x) => x.kind)).toEqual(['KANAL_LIMIT_WZNOWIEN'])
  })

  it('wymuszenie po włączeniu pomija produkty cyfrowe; podgląd liczy oferty nieaktywne w kanale bez werdyktu', async () => {
    await konto()
    const a = await oferta('6025', { lastPushedQty: 7 })
    const cyfrowy = await product(db, 'P-CYFROWY', 0)
    await db.product.update({ where: { id: cyfrowy }, data: { kind: 'DIGITAL' } })
    const c = await db.channelOffer.create({ data: { ...ACC, externalId: '6026', productId: cyfrowy, qtyBasePerOffer: 1, lastPushedQty: 5 } })
    const d = await oferta('6027', { lastPushedQty: 4 })
    await db.channelOffer.update({ where: { id: d.id }, data: { autoResumeSkipEndedAt: at(-600) } })
    const e = await oferta('6028', { lastPushedQty: 2, autoResume: false })
    expect(await wymusZapisWznawiania(db, ACC, { config: { wznawiajPoBrakuStanu: true }, now: T })).toBe(2)
    expect((await db.stockSyncJob.findMany()).map((j) => j.offerId).sort()).toEqual([a.id, d.id].sort())
    expect(c.id).toBeTruthy()
    const run = 'run-test'
    for (const [externalId, active] of [['6025', false], ['6026', false], ['6027', false], ['6028', false], ['6029', false]] as const)
      await db.channelOfferRead.create({ data: { ...ACC, externalId, active, state: 'POWIAZANA', runId: run, seenAt: T } })
    // 6025: liczona; 6026 cyfrowa, 6027 z werdyktem, 6028 z własnym „nie”, 6029 bez powiązania: nie
    expect(await podgladWznawiania(db, ACC, { config: {} })).toEqual({ najwyzej: 1, limitDoby: 100 })
    expect(e.id).toBeTruthy()
  })
})
