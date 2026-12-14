// Panel automatycznego wznawiania (część 2): przełącznik przy ofercie na karcie produktu → powrót stanu → oferta znowu
// aktywna w atrapie Allegro i wpis „wznowiona automatycznie” w dzienniku konta; sekcja „Stan 0” ekranu konta także dla
// konta, które wysyła liczbę 0, oferty zakończone przy wysłanym stanie > 0. Dane fikcyjne, zero połączeń z prawdziwym Allegro.
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PrismaClient } from '@prisma/client'
import { ALLEGRO_SECRETS as S } from '@/lib/adaptery/allegro'
import { defaultRegistry } from '@/lib/adaptery/domyslne'
import { writeAccountSecrets } from '@/lib/adaptery/rotacja-sekretow'
import { adapterStanowKonta, ekranZapisu } from '@/lib/kanaly/zapis-host'
import { ENCJA_DZIENNIKA } from '@/lib/kanaly/stan-zerowy-host'
import { zakonczoneZeStanem, ustawWznawianieOfertyProduktu, WznawianieError } from '@/lib/kanaly/wznawianie-ofert'
import type { PushItem } from '@/lib/rdzen/propagacja'
import { setSecret } from '@/lib/sekrety'
import { API, AUTH, FAKE_CLIENT_ID, FAKE_CLIENT_SECRET, FakeAllegroZapis, UA } from './allegro-zapis-atrapa'
import { ORG_B, testDb, truncateAll } from './db'
import { product, seedBase } from './rdzen-fixtures'

// sesja panelu z atrapy kontekstu (jak tests/zmiana-sposobu-akcja.integration.test.ts): firma i uprawnienia ustawia test
const sesja: { db: PrismaClient | null; uprawnienia: Set<string> } = { db: null, uprawnienia: new Set() }
vi.mock('server-only', () => ({}))
vi.mock('next/headers', () => ({ cookies: async () => ({ get: () => undefined, set: () => undefined }), headers: async () => new Headers() }))
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }))
vi.mock('@/lib/panel/kontekst', () => ({
  requireSession: async () => ({ db: sesja.db, permissions: sesja.uprawnienia, user: { id: 'u-test' } }),
  requirePermission: async (p: string) => {
    if (!sesja.uprawnienia.has(p)) throw new Error(`brak uprawnienia ${p}`)
    return { db: sesja.db, permissions: sesja.uprawnienia, user: { id: 'u-test' } }
  },
}))
const { wznawianieAkcja } = await import('@/app/(panel)/produkty/[id]/powiazania-akcje')

const db = testDb()
const dbB = testDb({ organizationId: ORG_B })
afterAll(async () => {
  await db.$disconnect()
  await dbB.$disconnect()
})

const T = new Date('2026-12-04T10:00:00.000Z')
const at = (min: number) => new Date(T.getTime() + min * 60_000)
const ENV = { APP_ENCRYPTION_KEY: '0'.repeat(64) }
const SRC = { env: ENV, envFallback: false }
const ACC = { channel: 'ALLEGRO' as const, channelAccountId: '71545' }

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
  pid = await product(db, 'P-A545', 0)
})

const ustaw = (offerId: string, wartosc: string, productId = pid) => ustawWznawianieOfertyProduktu(db, defaultRegistry(), { productId, offerId, wartosc, actorId: 'u-test', now: T })

describe('przełącznik przy ofercie (karta produktu → Powiązania)', () => {
  it('„tak” przy koncie wyłączonym → powrót stanu → oferta aktywna, wpis „wznowiona-auto”', async () => {
    await konto()
    fake.putOffer('7001', 'ENDED', 0, at(-600).toISOString(), { endedBy: 'EMPTY_STOCK' })
    const o = await oferta('7001')
    const w = await ustaw(o.id, 'tak')
    expect(w.zmieniono).toBe(true)
    expect(w.info).toContain('7001')
    expect((await db.channelOffer.findUniqueOrThrow({ where: { id: o.id } })).autoResume).toBe(true)
    const r = await push([{ offerId: o.id, externalId: '7001', qty: 12 }])
    expect(r.every((x) => x.ok)).toBe(true)
    expect(fake.publicationOf('7001')).toBe('ACTIVE')
    expect(fake.stock.get('7001')).toBe(12)
    expect(await dziennik()).toEqual([['7001', 'wznowiona-auto']])
  })

  it('„nie” przy koncie włączonym: oferta zostaje zakończona; „konto” wraca do ustawienia konta', async () => {
    await konto({ wznawiajPoBrakuStanu: true })
    fake.putOffer('7002', 'ENDED', 0, at(-600).toISOString(), { endedBy: 'EMPTY_STOCK' })
    const o = await oferta('7002')
    expect((await ustaw(o.id, 'nie')).info).toContain('nie wznowi')
    await push([{ offerId: o.id, externalId: '7002', qty: 3 }])
    expect(fake.publicationOf('7002')).toBe('ENDED')
    expect(await dziennik()).toEqual([])
    expect((await ustaw(o.id, 'konto')).info).toContain('jak konto: włączone')
    expect((await ustaw(o.id, 'konto')).zmieniono).toBe(false)
    expect((await db.channelOffer.findUniqueOrThrow({ where: { id: o.id } })).autoResume).toBeNull()
  })

  it('oferta innego produktu, konto bez tej zdolności i zła wartość: odmowa, bez zapisu', async () => {
    await konto()
    const o = await oferta('7003')
    const inny = await product(db, 'P-A545-B', 0)
    await expect(ustaw(o.id, 'tak', inny)).rejects.toThrow(WznawianieError)
    await expect(ustaw(o.id, 'zawsze')).rejects.toThrow(WznawianieError)
    await db.channelConfig.updateMany({ where: ACC, data: { adapterKey: 'allegro.v1' } })
    await expect(ustaw(o.id, 'tak')).rejects.toThrow('nie wznawia')
    expect((await db.channelOffer.findUniqueOrThrow({ where: { id: o.id } })).autoResume).toBeNull()
    expect(await db.auditLog.count({ where: { entity: 'ChannelOffer' } })).toBe(0)
  })
})

describe('ekran konta: sekcja „Stan 0” z wznawianiem', () => {
  it('konto wysyłające liczbę 0 też widzi sekcję wznawiania z podglądem i listą ofert zakończonych przy stanie > 0', async () => {
    await konto({ stanZerowy: 'WYSLIJ_ZERO' })
    const a = await oferta('7004', { lastPushedQty: 8 })
    await oferta('7005', { lastPushedQty: 2, endedByZeroStockAt: at(-30) })
    await oferta('7006', { lastPushedQty: 0 })
    await oferta('7007', { lastPushedQty: 4, autoResume: false })
    await oferta('7009', { lastPushedQty: 9 }) // szkic w Allegro (INACTIVE): nie jest zakończeniem
    await oferta('7010', { lastPushedQty: 7 }) // odczyt bez statusu (sprzed migracji): liczony jak dawniej
    const odczyt: [string, string | null][] = [['7004', 'ENDED'], ['7005', 'ENDED'], ['7006', 'ENDED'], ['7007', 'ENDED'], ['7009', 'INACTIVE'], ['7010', null]]
    for (const [externalId, channelStatus] of odczyt)
      await db.channelOfferRead.create({ data: { ...ACC, externalId, name: `Oferta ${externalId}`, active: false, channelStatus, state: 'POWIAZANA', runId: 'run-test', seenAt: T } })
    const e = await ekranZapisu(db, defaultRegistry(), ACC, T)
    expect(e?.stanZerowy).toMatchObject({
      konczy: false,
      wznawianie: { wlaczone: false, limit: 100, wznowione24h: 0, pokazLicznik: false, ofertyTak: 0, ofertyNie: 1, podglad: 2, podgladTekst: '2 oferty', zakonczoneZeStanemWszystkich: 4 },
    })
    expect(e?.stanZerowy?.wznawianie?.wlasneZdanie).toBe('Własne ustawienie ma 1 oferta: 1 nigdy.')
    // konto wysyła liczbę 0, więc znacznik Kompletora (7005) nie daje wznowienia: powód z kanału, jak każda inna oferta
    expect(e?.stanZerowy?.wznawianie?.zakonczoneZeStanem.map((x) => [x.externalId, x.powod, x.ustawienie, x.wznawianie, x.stan])).toEqual([
      ['7004', 'NIEZNANY', 'konto', false, 8],
      ['7010', 'NIEZNANY', 'konto', false, 7],
      ['7007', 'NIEZNANY', 'nie', false, 4],
      ['7005', 'NIEZNANY', 'konto', false, 2],
    ])
    const opisy = Object.fromEntries(e!.stanZerowy!.wznawianie!.zakonczoneZeStanem.map((x) => [x.externalId, x.opis]))
    expect(opisy['7004']).toBe('powód nieznany. Wznawianie na koncie wyłączone: Kompletor sam jej nie wznowi.')
    expect(opisy['7007']).toContain('ustawione na „nie”')
    const z = await zakonczoneZeStanem(db, ACC, { config: { wznawiajPoBrakuStanu: true }, konczy: false, limit: 1 })
    expect(z).toMatchObject({ wszystkich: 4, podglad: 2, oferty: [{ id: a.id, wznawianie: true, nazwa: 'Oferta 7004' }] })
    expect(z.oferty[0]!.opis).toBe('powód nieznany. Kompletor wznowi ją, jeśli sklep zakończył ją z braku stanu.')
  })

  it('konto z włączonym wznawianiem: bez podglądu, licznik wznowień doby', async () => {
    await konto({ wznawiajPoBrakuStanu: true })
    fake.putOffer('7008', 'ENDED', 0, at(-600).toISOString(), { endedBy: 'EMPTY_STOCK' })
    const o = await oferta('7008')
    await push([{ offerId: o.id, externalId: '7008', qty: 6 }])
    const e = await ekranZapisu(db, defaultRegistry(), ACC, at(1))
    expect(e?.stanZerowy).toMatchObject({ konczy: true, wznawianie: { wlaczone: true, podglad: null, podgladTekst: null, pokazLicznik: true, wznowione24h: 1 } })
    expect(e?.stanZerowy?.wpisy.map((w) => [w.oferta, w.opis])).toEqual([['7008', 'wznowiona automatycznie po powrocie stanu']])
  })

  it('konto wyłączone, oferta z własnym „tak”: licznik wznowień doby widoczny (ten sam limit)', async () => {
    await konto()
    fake.putOffer('7011', 'ENDED', 0, at(-600).toISOString(), { endedBy: 'EMPTY_STOCK' })
    const o = await oferta('7011')
    await ustaw(o.id, 'tak')
    await push([{ offerId: o.id, externalId: '7011', qty: 2 }])
    const e = await ekranZapisu(db, defaultRegistry(), ACC, at(1))
    expect(e?.stanZerowy?.wznawianie).toMatchObject({ wlaczone: false, pokazLicznik: true, wznowione24h: 1, ofertyTak: 1, wlasneZdanie: 'Własne ustawienie ma 1 oferta: 1 wznawiana zawsze.' })
  })

  it('powód na liście: zakończył Kompletor (wznowi), potem ktoś inny (nie wznowi), werdykt „nie wznawiać”', async () => {
    await konto()
    await oferta('7012', { lastPushedQty: 3, endedByZeroStockAt: at(-120) })
    const pozniej = await oferta('7013', { lastPushedQty: 2, endedByZeroStockAt: at(-120) })
    await db.channelOffer.update({ where: { id: pozniej.id }, data: { autoResumeSkipEndedAt: at(-30) } })
    const werdykt = await oferta('7014', { lastPushedQty: 1, autoResume: false })
    await db.channelOffer.update({ where: { id: werdykt.id }, data: { autoResumeSkipEndedAt: at(-60) } })
    for (const externalId of ['7012', '7013', '7014'])
      await db.channelOfferRead.create({ data: { ...ACC, externalId, name: null, active: false, channelStatus: 'ENDED', state: 'POWIAZANA', runId: 'run-test', seenAt: T } })
    const z = await zakonczoneZeStanem(db, ACC, { config: {}, konczy: true })
    expect(z.oferty.map((x) => [x.externalId, x.powod])).toEqual([
      ['7012', 'KOMPLETOR'],
      ['7013', 'POZNIEJ_INNY'],
      ['7014', 'NIE_WZNAWIAC'],
    ])
    expect(z.oferty[0]!.opis).toContain('wznowi ją przy najbliższym zapisie')
    expect(z.oferty[1]!.opis).toContain('nie wznowi')
    expect(z.oferty[2]!.opis).toContain('ustawione na „nie”')
    expect(z.podglad).toBe(0)
  })

  it('wznawianie wyłączone: Kompletor kończy, sprzedawca wznawia ręcznie, oferta znowu się kończy → lista nie obiecuje wznowienia; po włączeniu adapter pyta od nowa', async () => {
    await konto()
    // Kompletor zakończył ofertę przy stanie 0 (znacznik), potem ktoś ją wznowił i zakończyła się znowu (lista nie podaje kto)
    const o = await oferta('7015', { lastPushedQty: 0, endedByZeroStockAt: at(-120) })
    fake.putOffer('7015', 'ENDED', 0, at(-30).toISOString(), { endedBy: 'EMPTY_STOCK' })
    const r = await push([{ offerId: o.id, externalId: '7015', qty: 5 }])
    expect(r.every((x) => x.ok)).toBe(true)
    // ścieżka zapisu bez zmian: bez flagi ani ilości, ani wznowienia; wpis „zakończona poza” jak przed poprawką
    expect(fake.publicationOf('7015')).toBe('ENDED')
    expect(fake.stock.get('7015') ?? 0).toBe(0)
    expect(await dziennik()).toEqual([['7015', 'zakonczona-poza']])
    expect((await db.channelOffer.findUniqueOrThrow({ where: { id: o.id } })).autoResumeSkipEndedAt).toEqual(at(-30))
    await db.channelOffer.update({ where: { id: o.id }, data: { lastPushedQty: 5 } })
    await db.channelOfferRead.create({ data: { ...ACC, externalId: '7015', name: null, active: false, channelStatus: 'ENDED', state: 'POWIAZANA', runId: 'run-test', seenAt: T } })
    const z = await zakonczoneZeStanem(db, ACC, { config: {}, konczy: true })
    expect(z.oferty.map((x) => [x.externalId, x.powod])).toEqual([['7015', 'POZNIEJ_INNY']])
    expect(z.oferty[0]!.opis).toContain('Kompletor sam jej nie wznowi')
    expect(z.oferty[0]!.opis).not.toContain('wznowi ją przy najbliższym zapisie')
    // włączenie przy ofercie kasuje werdykt zapisany bez flagi: adapter pyta Allegro, kto zakończył, i wznawia (brak stanu)
    await ustaw(o.id, 'tak')
    expect((await db.channelOffer.findUniqueOrThrow({ where: { id: o.id } })).autoResumeSkipEndedAt).toBeNull()
    await push([{ offerId: o.id, externalId: '7015', qty: 5 }])
    expect(fake.publicationOf('7015')).toBe('ACTIVE')
    expect(await dziennik()).toEqual([
      ['7015', 'zakonczona-poza'],
      ['7015', 'wznowiona-auto'],
    ])
  })
})

describe('izolacja firm i akcja panelu', () => {
  it('firma B nie widzi ani nie zmieni oferty firmy A (RLS), także przez akcję panelu', async () => {
    await konto()
    const o = await oferta('7020', { lastPushedQty: 5 })
    await db.channelOfferRead.create({ data: { ...ACC, externalId: '7020', name: 'Oferta 7020', active: false, channelStatus: 'ENDED', state: 'POWIAZANA', runId: 'run-test', seenAt: T } })
    // ten sam produkt i ta sama oferta podane przez firmę B: oferty nie widać, więc odmowa i brak zapisu
    await expect(ustawWznawianieOfertyProduktu(dbB, defaultRegistry(), { productId: pid, offerId: o.id, wartosc: 'tak', actorId: 'u-b', now: T })).rejects.toThrow(WznawianieError)
    expect(await dbB.channelOffer.updateMany({ where: { id: o.id }, data: { autoResume: true } })).toEqual({ count: 0 })
    expect(await zakonczoneZeStanem(dbB, ACC, { config: {}, konczy: true })).toMatchObject({ wszystkich: 0, podglad: 0, oferty: [] })
    sesja.db = dbB
    sesja.uprawnienia = new Set(['produkty.dodawanie'])
    const f = new FormData()
    for (const [k, v] of Object.entries({ produkt: pid, powiazanie: o.id, wznawianie: 'tak' })) f.set(k, v)
    expect(await wznawianieAkcja({ ok: false, komunikat: null }, f)).toMatchObject({ ok: false, komunikat: 'Ta oferta nie jest powiązana z tym produktem.' })
    expect((await db.channelOffer.findUniqueOrThrow({ where: { id: o.id } })).autoResume).toBeNull()
    // firma A widzi swoją ofertę na liście
    expect((await zakonczoneZeStanem(db, ACC, { config: {}, konczy: true })).wszystkich).toBe(1)
  })

  it('akcja bez uprawnienia „produkty.dodawanie”: odmowa przed zapisem; z uprawnieniem zapisuje', async () => {
    await konto()
    const o = await oferta('7021')
    const f = new FormData()
    for (const [k, v] of Object.entries({ produkt: pid, powiazanie: o.id, wznawianie: 'nie' })) f.set(k, v)
    sesja.db = db
    sesja.uprawnienia = new Set(['zamowienia.podglad'])
    await expect(wznawianieAkcja({ ok: false, komunikat: null }, f)).rejects.toThrow('brak uprawnienia produkty.dodawanie')
    expect((await db.channelOffer.findUniqueOrThrow({ where: { id: o.id } })).autoResume).toBeNull()
    expect(await db.auditLog.count({ where: { entity: 'ChannelOffer' } })).toBe(0)
    sesja.uprawnienia = new Set(['produkty.dodawanie'])
    expect(await wznawianieAkcja({ ok: false, komunikat: null }, f)).toMatchObject({ ok: true })
    expect((await db.channelOffer.findUniqueOrThrow({ where: { id: o.id } })).autoResume).toBe(false)
  })
})
