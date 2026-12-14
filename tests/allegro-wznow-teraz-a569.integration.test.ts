// (1) Wznowienie oferty zakończonej przez Kompletor, gdy Allegro kończy komendę po oknie odpytywania („w toku”),
// zostawia wpis w dzienniku konta od razu (wcześniej ponowienie widziało ofertę już aktywną i wpisu nie było);
// (2) „Wznów teraz” na ekranie konta: zlecenie z panelu (uprawnienia, firma B, limit, idempotencja) → worker wznawia ofertę
// zakończoną w atrapie Allegro niezależnie od powodu zakończenia i wpisuje „wznowiona ręcznie z Kompletora”.
// Dane fikcyjne, zero połączeń z prawdziwym Allegro.
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PrismaClient } from '@prisma/client'
import { ALLEGRO_SECRETS as S } from '@/lib/adaptery/allegro'
import { defaultRegistry } from '@/lib/adaptery/domyslne'
import { writeAccountSecrets } from '@/lib/adaptery/rotacja-sekretow'
import { adapterStanowKonta, ekranZapisu, WznowienieReczneError, WZNOWIENIE_W_TOKU_MAX, wyslijStanyKonta, zlecWznowienieReczne } from '@/lib/kanaly/zapis-host'
import { ENCJA_DZIENNIKA } from '@/lib/kanaly/stan-zerowy-host'
import type { PushItem } from '@/lib/rdzen/propagacja'
import { setSecret } from '@/lib/sekrety'
import { API, AUTH, FAKE_CLIENT_ID, FAKE_CLIENT_SECRET, FakeAllegroZapis, UA } from './allegro-zapis-atrapa'
import { ORG_B, testDb, truncateAll } from './db'
import { product, seedBase } from './rdzen-fixtures'

// sesja panelu z atrapy kontekstu: firmę i uprawnienia ustawia test
const sesja: { db: PrismaClient | null; uprawnienia: Set<string> } = { db: null, uprawnienia: new Set() }
vi.mock('server-only', () => ({}))
vi.mock('next/headers', () => ({ cookies: async () => ({ get: () => undefined, set: () => undefined }), headers: async () => new Headers() }))
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }))
vi.mock('next/navigation', () => ({
  redirect: (url: string) => {
    throw new Error(`PRZEKIEROWANIE ${url}`)
  },
  notFound: () => {
    throw new Error('NIE_ZNALEZIONO')
  },
}))
vi.mock('@/lib/panel/kontekst', () => ({
  requirePermission: async (p: string) => {
    if (!sesja.uprawnienia.has(p)) throw new Error(`brak uprawnienia ${p}`)
    return { db: sesja.db, permissions: sesja.uprawnienia, user: { id: 'u-test' } }
  },
}))
const { wznowTerazOferte } = await import('@/app/(panel)/ustawienia/kanaly/[konto]/zapis-akcje')

const db = testDb()
const dbB = testDb({ organizationId: ORG_B })
afterAll(async () => {
  await db.$disconnect()
  await dbB.$disconnect()
})

const T = new Date('2026-12-09T10:00:00.000Z')
const at = (min: number) => new Date(T.getTime() + min * 60_000)
const ENV = { APP_ENCRYPTION_KEY: '0'.repeat(64) }
const SRC = { env: ENV, envFallback: false }
const ACC = { channel: 'ALLEGRO' as const, channelAccountId: '71569' }
const KOD = 'ALLEGRO.71569'

let fake: FakeAllegroZapis
let pid: string
const ctx = (now: Date) => ({ registry: defaultRegistry(), secrets: SRC, fetch: fake.fetch, now, http: { pollDelayMs: 0, minIntervalMs: 0, retry: { attempts: 1, baseDelayMs: 0 } } })

async function konto(config: Record<string, unknown> = {}, stockMode: 'PRACA' | 'CIEN' = 'PRACA', baza: PrismaClient = db) {
  await baza.channelConfig.updateMany({ where: { channel: 'ALLEGRO' }, data: { active: false } })
  await baza.channelConfig.create({
    data: { ...ACC, name: 'Allegro', adapterKey: 'allegro.zapis.v1', stockMode, config: { apiUrl: API, authUrl: AUTH, userAgent: UA, zapisWlaczony: true, ...config } },
  })
  await setSecret(baza, S.clientId, FAKE_CLIENT_ID, ENV, ACC)
  await setSecret(baza, S.clientSecret, FAKE_CLIENT_SECRET, ENV, ACC)
  const pair = fake.base.issuePair()
  await writeAccountSecrets(baza, ACC, { [S.access]: pair.access, [S.refresh]: pair.refresh, [S.expiresAt]: at(600).toISOString() }, ENV)
}

async function oferta(externalId: string, extra: { lastPushedQty?: number; endedByZeroStockAt?: Date; active?: boolean } = {}) {
  return db.channelOffer.create({ data: { ...ACC, externalId, productId: pid, qtyBasePerOffer: 1, lastPushedQty: 4, ...extra } })
}

async function push(items: { offerId: string; externalId: string; qty: number }[], now = T, odczyt: Date = now) {
  const a = await adapterStanowKonta(db, ACC, ctx(now))
  if (!a || 'zablokowane' in a) throw new Error('konto zablokowane')
  return a.push(items.map((i): PushItem => ({ offerId: i.offerId, externalId: i.externalId, channelAccountId: ACC.channelAccountId, targetQty: i.qty, force: true, odczytZamowienAt: odczyt.toISOString() })))
}

/** ostatni odczyt ofert: oferta zakończona w sklepie (lista „Zakończone w sklepie, choć mają stan”). */
const odczyt = (externalId: string) =>
  db.channelOfferRead.create({ data: { ...ACC, externalId, name: `Oferta fikcyjna ${externalId}`, active: false, channelStatus: 'ENDED', state: 'POWIAZANA', runId: 'run-test', seenAt: T } })

const dziennik = async (baza: PrismaClient = db) =>
  (await baza.auditLog.findMany({ where: { entity: ENCJA_DZIENNIKA }, orderBy: { createdAt: 'asc' } })).map((r) => [(r.after as Record<string, unknown>)['oferta'], (r.after as Record<string, unknown>)['akcja'], r.actorId])

const formularz = (offerId: string) => {
  const f = new FormData()
  f.set('konto', KOD)
  f.set('oferta', offerId)
  return f
}
const zlec = (offerId: string, baza: PrismaClient = db, now: Date = T) => zlecWznowienieReczne(baza, ACC, offerId, { registry: defaultRegistry(), actorId: 'u-test', now })

beforeEach(async () => {
  await truncateAll(db)
  await seedBase(db)
  fake = new FakeAllegroZapis()
  fake.base.clock = () => T.getTime()
  pid = await product(db, 'P-A569', 0)
  sesja.db = db
  sesja.uprawnienia = new Set(['ustawienia', 'kanaly.tryb'])
})

describe('wpis w dzienniku przy wznowieniu w toku', () => {
  it('oferta zakończona przez Kompletor, ACTIVATE w toku: wpis „wznowiona” od razu, znacznik do potwierdzenia, ponowienie bez drugiego wpisu', async () => {
    await konto()
    fake.aktywacjaZOpoznieniem = true
    fake.pendingPollsPublikacji = 10
    fake.putOffer('8101', 'ENDED', 0, at(-30).toISOString())
    const o = await oferta('8101', { endedByZeroStockAt: at(-31) })
    const r = await push([{ offerId: o.id, externalId: '8101', qty: 3 }])
    expect(r[0]?.ok).toBe(false)
    expect(await dziennik()).toEqual([['8101', 'wznowiona', 'system']])
    expect((await db.channelOffer.findUniqueOrThrow({ where: { id: o.id } })).endedByZeroStockAt).not.toBeNull()
    // ponowienie tej samej paczki: oferta już aktywuje się w Allegro (AKTYWNA), znacznik skasowany, wpis jeden
    await push([{ offerId: o.id, externalId: '8101', qty: 3 }], at(1))
    expect(await dziennik()).toEqual([['8101', 'wznowiona', 'system']])
    expect((await db.channelOffer.findUniqueOrThrow({ where: { id: o.id } })).endedByZeroStockAt).toBeNull()
  })
})

describe('„Wznów teraz” (ekran konta)', () => {
  it('akcja panelu: zlecenie z wpisem i jobem, drugie kliknięcie bez skutku; worker wznawia ofertę zakończoną ręcznie', async () => {
    await konto()
    fake.putOffer('8201', 'ENDED', 4, at(-600).toISOString(), { endedBy: 'USER' })
    const o = await oferta('8201', { lastPushedQty: 4 })
    await odczyt('8201')
    await expect(wznowTerazOferte(formularz(o.id))).rejects.toThrow(/PRZEKIEROWANIE .*zapisano=wznow-teraz#zapis/)
    const po = await db.channelOffer.findUniqueOrThrow({ where: { id: o.id } })
    expect(po.manualResumeAt).not.toBeNull()
    expect(await db.stockSyncJob.findUnique({ where: { offerId: o.id } })).toMatchObject({ force: true, targetQty: 4 })
    expect(await dziennik()).toEqual([['8201', 'wznowienie-reczne-zlecone', 'u-test']])
    await expect(wznowTerazOferte(formularz(o.id))).rejects.toThrow(/zapisano=wznow-teraz-juz/)
    expect(await dziennik()).toHaveLength(1)
    // ekran konta: oferta na liście ze znakiem „zlecone”, licznik ręcznych
    const e = await ekranZapisu(db, defaultRegistry(), ACC, T)
    expect(e?.stanZerowy?.wznawianie).toMatchObject({ reczne24h: 1, reczneBlokada: null })
    expect(e?.stanZerowy?.wznawianie?.zakonczoneZeStanem.map((x) => [x.externalId, x.zlecone])).toEqual([['8201', true]])
    // worker: zapis stanu z flagą zlecenia → ACTIVATE bez pytania, kto zakończył
    await push([{ offerId: o.id, externalId: '8201', qty: 4 }])
    expect(fake.publicationOf('8201')).toBe('ACTIVE')
    expect((await db.channelOffer.findUniqueOrThrow({ where: { id: o.id } })).manualResumeAt).toBeNull()
    expect((await dziennik()).map(([of, a]) => [of, a])).toEqual([
      ['8201', 'wznowienie-reczne-zlecone'],
      ['8201', 'wznowiona-recznie'],
    ])
    expect((await ekranZapisu(db, defaultRegistry(), ACC, T))?.stanZerowy?.wpisy.map((w) => w.opis)).toContain('wznowiona ręcznie z Kompletora („Wznów teraz”)')
  })

  it('brak uprawnienia: bez zlecenia (kanaly.tryb wymagane, samo „ustawienia” nie wystarcza i odwrotnie)', async () => {
    await konto()
    const o = await oferta('8301')
    sesja.uprawnienia = new Set(['ustawienia'])
    await expect(wznowTerazOferte(formularz(o.id))).rejects.toThrow('brak uprawnienia kanaly.tryb')
    sesja.uprawnienia = new Set(['kanaly.tryb'])
    await expect(wznowTerazOferte(formularz(o.id))).rejects.toThrow('NIE_ZNALEZIONO')
    expect((await db.channelOffer.findUniqueOrThrow({ where: { id: o.id } })).manualResumeAt).toBeNull()
    expect(await dziennik()).toEqual([])
  })

  it('firma B nie zleci wznowienia oferty firmy A (ani przez akcję, ani funkcją)', async () => {
    await konto()
    await konto({}, 'PRACA', dbB)
    const o = await oferta('8401')
    sesja.db = dbB
    await expect(wznowTerazOferte(formularz(o.id))).rejects.toThrow(/PRZEKIEROWANIE .*blad=Nie\+ma\+takiej\+oferty/)
    await expect(zlec(o.id, dbB)).rejects.toThrow(WznowienieReczneError)
    expect((await db.channelOffer.findUniqueOrThrow({ where: { id: o.id } })).manualResumeAt).toBeNull()
    expect(await dziennik()).toEqual([])
    expect(await dziennik(dbB)).toEqual([])
    expect(await dbB.stockSyncJob.count()).toBe(0)
  })

  it('odmowy: konto w podglądzie, stan 0, powiązanie nieaktywne, konto bez wznawiania; dobowy limit', async () => {
    await konto({ limitWznowienDoba: 1 }, 'CIEN')
    const a = await oferta('8501')
    await odczyt('8501')
    await expect(zlec(a.id)).rejects.toThrow('trybie podglądu')
    await db.channelConfig.updateMany({ where: ACC, data: { stockMode: 'PRACA' } })
    const zero = await oferta('8502', { lastPushedQty: 0 })
    await expect(zlec(zero.id)).rejects.toThrow('wysłany stan to 0')
    const wyl = await oferta('8503', { active: false })
    await expect(zlec(wyl.id)).rejects.toThrow('nieaktywne')
    await expect(zlec('zly id')).rejects.toThrow('Nie ma takiej oferty')
    expect((await zlec(a.id)).wynik).toBe('ZLECONO')
    const b = await oferta('8504')
    await odczyt('8504')
    await expect(zlec(b.id)).rejects.toThrow('Dobowy limit wznowień (1)')
    // zlecenie sprzed doby nie liczy się do limitu
    await db.auditLog.updateMany({ where: { entity: ENCJA_DZIENNIKA }, data: { createdAt: at(-25 * 60) } })
    expect((await zlec(b.id)).wynik).toBe('ZLECONO')
    await db.channelConfig.updateMany({ where: ACC, data: { adapterKey: 'allegro.v1' } })
    const c = await oferta('8505')
    await expect(zlec(c.id)).rejects.toThrow('nie wznawia')
  })

  it('oferta już aktywna w sklepie: zlecenie skasowane z wpisem „nic nie zmieniono”; odmowa Allegro: zlecenie skasowane z wpisem', async () => {
    await konto()
    fake.putOffer('8601', 'ACTIVE', 2)
    fake.putOffer('8602', 'ENDED', 0, at(-600).toISOString(), { endedBy: 'USER' })
    fake.rejectOffers.add('8602')
    const a = await oferta('8601')
    const b = await oferta('8602')
    await odczyt('8601')
    await odczyt('8602')
    await zlec(a.id)
    await zlec(b.id)
    await push([
      { offerId: a.id, externalId: '8601', qty: 2 },
      { offerId: b.id, externalId: '8602', qty: 2 },
    ])
    expect((await db.channelOffer.findMany({ where: { id: { in: [a.id, b.id] } } })).map((x) => x.manualResumeAt)).toEqual([null, null])
    const akcje = (await dziennik()).filter(([, ak]) => ak !== 'wznowienie-reczne-zlecone').map(([of, ak]) => [of, ak])
    expect(akcje.sort()).toEqual([
      ['8601', 'wznowienie-reczne-zbedne'],
      ['8602', 'wznowienie-reczne-odmowa'],
    ])
    expect(fake.publicationOf('8602')).toBe('ENDED')
  })
})

// Poprawki po przeglądzie r1: Allegro kończy komendę wznowienia po oknie odpytywania („w toku”), a wynik bywa odmową;
// ponowienie może nieść inną paczkę (inną referencję); zlecenie „Wznów teraz” ma termin ważności.
const opisy = async (now = at(5)) => (await ekranZapisu(db, defaultRegistry(), ACC, now))?.stanZerowy?.wpisy.map((w) => w.opis) ?? []
const akcje = async () => (await dziennik()).map(([of, a]) => [of, a])

describe('w toku, potem wynik po czasie (przegląd r1, W1 i W2)', () => {
  it('„Wznów teraz” w toku: wpis „polecenie przyjęte”, zlecenie zostaje; po czasie odmowa: wpis z powodem, zlecenie skasowane', async () => {
    await konto()
    fake.aktywacjaZOpoznieniem = true
    fake.pendingPollsPublikacji = 10
    fake.putOffer('8701', 'ENDED', 0, at(-600).toISOString(), { endedBy: 'USER' })
    fake.rejectPublication.add('8701')
    const o = await oferta('8701')
    await odczyt('8701')
    await zlec(o.id)
    await push([{ offerId: o.id, externalId: '8701', qty: 4 }])
    expect(await akcje()).toEqual([
      ['8701', 'wznowienie-reczne-zlecone'],
      ['8701', 'wznowiona-recznie'],
    ])
    expect((await db.channelOffer.findUniqueOrThrow({ where: { id: o.id } })).manualResumeAt).not.toBeNull()
    expect(await opisy()).toContain('„Wznów teraz”: polecenie wznowienia przyjęte przez sklep, wynik za chwilę')
    expect(await opisy()).not.toContain('wznowiona ręcznie z Kompletora („Wznów teraz”)')
    // Allegro kończy komendę odmową po kilkunastu sekundach; ponowienie (ta sama paczka) czyta wynik
    fake.dokonczPublikacje()
    const r = await push([{ offerId: o.id, externalId: '8701', qty: 4 }], at(1))
    expect(r[0]).toMatchObject({ ok: false, kind: 'TRWALY', odstaw: true })
    expect((await akcje()).slice(2)).toEqual([['8701', 'wznowienie-reczne-odmowa']])
    expect((await db.channelOffer.findUniqueOrThrow({ where: { id: o.id } })).manualResumeAt).toBeNull()
    expect(await opisy()).toContain('„Wznów teraz”: sklep odmówił wznowienia: Allegro nie wznowiło oferty: Odmowa zmiany publikacji (atrapa)')
    expect(fake.publicationOf('8701')).toBe('ENDED')
  })

  it('„Wznów teraz” w toku, potem aktywna: potwierdzenie (zlecenie skasowane) bez wpisu „nic nie zmieniono”', async () => {
    await konto()
    fake.aktywacjaZOpoznieniem = true
    fake.pendingPollsPublikacji = 10
    fake.putOffer('8711', 'ENDED', 0, at(-600).toISOString(), { endedBy: 'USER' })
    const o = await oferta('8711')
    await odczyt('8711')
    await zlec(o.id)
    await push([{ offerId: o.id, externalId: '8711', qty: 4 }])
    fake.dokonczPublikacje()
    expect(fake.publicationOf('8711')).toBe('ACTIVE')
    await push([{ offerId: o.id, externalId: '8711', qty: 4 }], at(1))
    expect(await akcje()).toEqual([
      ['8711', 'wznowienie-reczne-zlecone'],
      ['8711', 'wznowiona-recznie'],
    ])
    expect((await db.channelOffer.findUniqueOrThrow({ where: { id: o.id } })).manualResumeAt).toBeNull()
    expect(fake.pubActions('ACTIVATE')).toEqual(['8711'])
  })

  it('zwykłe wznowienie (oferta zakończona przez Kompletor) w toku, potem odmowa: dwa wpisy, znacznik zostaje', async () => {
    await konto()
    fake.aktywacjaZOpoznieniem = true
    fake.pendingPollsPublikacji = 10
    fake.putOffer('8721', 'ENDED', 0, at(-30).toISOString())
    fake.rejectPublication.add('8721')
    const o = await oferta('8721', { endedByZeroStockAt: at(-31) })
    await push([{ offerId: o.id, externalId: '8721', qty: 3 }])
    fake.dokonczPublikacje()
    await push([{ offerId: o.id, externalId: '8721', qty: 3 }], at(1))
    expect(await akcje()).toEqual([
      ['8721', 'wznowiona'],
      ['8721', 'wznowienie-odmowa'],
    ])
    expect((await db.channelOffer.findUniqueOrThrow({ where: { id: o.id } })).endedByZeroStockAt).not.toBeNull()
    const op = await opisy()
    expect(op).toContain('polecenie wznowienia przyjęte przez sklep, wynik za chwilę')
    expect(op).toContain('sklep odmówił wznowienia oferty, zostaje zakończona: Allegro nie wznowiło oferty: Odmowa zmiany publikacji (atrapa)')
    expect(op).not.toContain('oferta wznowiona')
  })

  it('automatyczne wznowienie w toku, ponowienie w innej paczce (inna referencja): jeden wpis, limit liczy raz; odmowa po czasie: wpis', async () => {
    await konto({ wznawiajPoBrakuStanu: true })
    fake.aktywacjaZOpoznieniem = true
    fake.pendingPollsPublikacji = 10
    fake.putOffer('8731', 'ENDED', 0, at(-600).toISOString(), { endedBy: 'EMPTY_STOCK' })
    fake.putOffer('8732', 'ACTIVE', 2)
    fake.rejectPublication.add('8731')
    const a = await oferta('8731')
    const b = await oferta('8732')
    // paczka z drugą ofertą, która przechodzi
    await push([
      { offerId: a.id, externalId: '8731', qty: 3 },
      { offerId: b.id, externalId: '8732', qty: 2 },
    ])
    expect(await akcje()).toEqual([['8731', 'wznowiona-auto']])
    // ponowienie samej oferty: inna paczka, nowe polecenie, znów w toku; bez drugiego wpisu
    await push([{ offerId: a.id, externalId: '8731', qty: 3 }], at(1))
    expect(fake.pubActions('ACTIVATE')).toEqual(['8731', '8731'])
    expect(await akcje()).toEqual([['8731', 'wznowiona-auto']])
    expect(await db.auditLog.count({ where: { entity: ENCJA_DZIENNIKA, after: { path: ['akcja'], equals: 'wznowiona-auto' } } })).toBe(1)
    // Allegro kończy obie komendy odmową; ponowienie tej samej (drugiej) paczki czyta wynik
    fake.dokonczPublikacje()
    await push([{ offerId: a.id, externalId: '8731', qty: 3 }], at(2))
    expect(await akcje()).toEqual([
      ['8731', 'wznowiona-auto'],
      ['8731', 'wznowienie-odmowa'],
    ])
  })
})

describe('termin ważności zlecenia „Wznów teraz” (przegląd r1, W3)', () => {
  it('zlecenie bez joba: po 30 min lista bez „zlecone”, ponowne kliknięcie zleca od nowa (przeterminowane = brak)', async () => {
    await konto()
    fake.putOffer('8801', 'ENDED', 4, at(-600).toISOString(), { endedBy: 'USER' })
    const o = await oferta('8801')
    await odczyt('8801')
    expect((await zlec(o.id)).wynik).toBe('ZLECONO')
    // worker zjadł job bez wznowienia (np. stara wersja przy wydaniu); zlecenie zostało
    await db.stockSyncJob.deleteMany({})
    expect((await zlec(o.id, db, at(10))).wynik).toBe('JUZ_ZLECONE')
    const e = await ekranZapisu(db, defaultRegistry(), ACC, at(31))
    expect(e?.stanZerowy?.wznawianie?.zakonczoneZeStanem.map((x) => [x.externalId, x.zlecone])).toEqual([['8801', false]])
    expect((await zlec(o.id, db, at(31))).wynik).toBe('ZLECONO')
    expect((await db.channelOffer.findUniqueOrThrow({ where: { id: o.id } })).manualResumeAt).toEqual(at(31))
    expect(await db.stockSyncJob.count({ where: { offerId: o.id } })).toBe(1)
  })

  it('zlecenie przeterminowane + zapis stanu: bez ACTIVATE, zlecenie skasowane z wpisem „wygasło, nic nie zmieniono”', async () => {
    await konto()
    fake.putOffer('8811', 'ENDED', 0, at(-600).toISOString(), { endedBy: 'USER' })
    const o = await oferta('8811')
    await odczyt('8811')
    await zlec(o.id)
    await push([{ offerId: o.id, externalId: '8811', qty: 4 }], at(31))
    expect(fake.pubActions('ACTIVATE')).toEqual([])
    expect(fake.publicationOf('8811')).toBe('ENDED')
    expect((await db.channelOffer.findUniqueOrThrow({ where: { id: o.id } })).manualResumeAt).toBeNull()
    expect((await akcje()).slice(1)).toEqual([['8811', 'wznowienie-reczne-wygaslo']])
    expect(await opisy(at(32))).toContain('„Wznów teraz” wygasło (30 min bez zapisu stanu), nic nie zmieniono')
  })

  it('oferta spoza listy zakończonych (odczyt aktywny albo brak odczytu): odmowa bez zużycia limitu', async () => {
    await konto()
    const o = await oferta('8821')
    await expect(zlec(o.id)).rejects.toThrow('nie jest zakończona w sklepie')
    await db.channelOfferRead.create({ data: { ...ACC, externalId: '8821', name: 'Oferta fikcyjna 8821', active: true, channelStatus: 'ACTIVE', state: 'POWIAZANA', runId: 'run-test', seenAt: T } })
    await expect(zlec(o.id)).rejects.toThrow('nie jest zakończona w sklepie')
    expect(await dziennik()).toEqual([])
  })

  it('limit dobowy w transakcji: równoległe kliknięcia różnych ofert nie przekraczają limitu', async () => {
    await konto({ limitWznowienDoba: 2 })
    const ids: string[] = []
    for (const n of ['8831', '8832', '8833', '8834']) {
      ids.push((await oferta(n)).id)
      await odczyt(n)
    }
    const wyniki = await Promise.allSettled(ids.map((id) => zlec(id)))
    expect(wyniki.filter((w) => w.status === 'fulfilled')).toHaveLength(2)
    expect(await db.auditLog.count({ where: { entity: ENCJA_DZIENNIKA, after: { path: ['akcja'], equals: 'wznowienie-reczne-zlecone' } } })).toBe(2)
  })
})

describe('osłony przez hosta (przegląd r1, brakujący test 4)', () => {
  it('„Wznów teraz” przy odczycie zamówień starszym niż zakończenie: sama ilość, bez ACTIVATE, zlecenie czeka', async () => {
    await konto()
    fake.putOffer('8901', 'ENDED', 0, at(-5).toISOString(), { endedBy: 'EMPTY_STOCK' })
    const o = await oferta('8901')
    await odczyt('8901')
    await zlec(o.id)
    const r = await push([{ offerId: o.id, externalId: '8901', qty: 2 }], T, at(-10))
    expect(r[0]).toMatchObject({ ok: false, odlozone: true })
    expect(fake.pubActions('ACTIVATE')).toEqual([])
    expect(fake.stock.get('8901')).toBe(2)
    expect((await db.channelOffer.findUniqueOrThrow({ where: { id: o.id } })).manualResumeAt).not.toBeNull()
    // odczyt zamówień po zakończeniu: wznawia
    await push([{ offerId: o.id, externalId: '8901', qty: 2 }], at(1))
    expect(fake.publicationOf('8901')).toBe('ACTIVE')
  })

  it('„Wznów teraz” przy stanie 0 w jobie: bez ACTIVATE, zlecenie skasowane z wpisem „nic nie zmieniono”', async () => {
    await konto()
    fake.putOffer('8911', 'ENDED', 0, at(-600).toISOString(), { endedBy: 'USER' })
    const o = await oferta('8911')
    await odczyt('8911')
    await zlec(o.id)
    await push([{ offerId: o.id, externalId: '8911', qty: 0 }])
    expect(fake.pubActions('ACTIVATE')).toEqual([])
    expect((await db.channelOffer.findUniqueOrThrow({ where: { id: o.id } })).manualResumeAt).toBeNull()
    expect((await akcje()).slice(1)).toEqual([['8911', 'wznowienie-reczne-zbedne']])
  })
})

describe('kształt odpowiedzi Allegro (przegląd r1, brakujący test 5)', () => {
  it('PUT 201, GET z `taskCount.total = 0`, potem wynik: wznowienie bez „w toku”; powtórny PUT 400: odczyt wyniku, nie odmowa', async () => {
    await konto()
    fake.pubZeroTotalReads = 1
    fake.pendingPollsPublikacji = 1
    fake.putOffer('8951', 'ENDED', 0, at(-30).toISOString())
    const a = await oferta('8951', { endedByZeroStockAt: at(-31) })
    expect((await push([{ offerId: a.id, externalId: '8951', qty: 2 }]))[0]?.ok).toBe(true)
    expect(fake.publicationOf('8951')).toBe('ACTIVE')
    expect(await akcje()).toEqual([['8951', 'wznowiona']])
    // druga oferta: w toku, a ponowienie tej samej paczki dostaje 400 na powtórny PUT
    fake.aktywacjaZOpoznieniem = true
    fake.pendingPollsPublikacji = 10
    fake.repeatPutStatusPublikacji = 400
    fake.putOffer('8952', 'ENDED', 0, at(-30).toISOString())
    const b = await oferta('8952', { endedByZeroStockAt: at(-31) })
    await push([{ offerId: b.id, externalId: '8952', qty: 2 }])
    fake.dokonczPublikacje()
    fake.putOffer('8952', 'ENDED', 2, at(-30).toISOString())
    const r = await push([{ offerId: b.id, externalId: '8952', qty: 2 }], at(1))
    expect(r[0]?.ok).toBe(true)
    expect(await akcje()).toEqual([
      ['8951', 'wznowiona'],
      ['8952', 'wznowiona'],
    ])
    expect((await db.channelOffer.findUniqueOrThrow({ where: { id: b.id } })).endedByZeroStockAt).toBeNull()
  })
})

// Przegląd r2, W4: identyfikator komendy Allegro z tożsamości próby (job, zlecenie, zakończenie), nie z samej treści paczki.
describe('identyfikator komendy z tożsamości próby, przez rdzeń i host (przegląd r2, W4)', () => {
  const zamowienia = (start: Date, koniec: Date) => db.channelOrderPoll.create({ data: { ...ACC, startedAt: start, finishedAt: koniec, ok: true } })

  it('„Wznów teraz” po odmowie, poprawka oferty w sklepie, drugie kliknięcie: nowa komenda ACTIVATE i wznowienie', async () => {
    await konto()
    fake.putOffer('8901', 'ENDED', 0, at(-600).toISOString(), { endedBy: 'USER' })
    fake.rejectPublication.add('8901')
    const o = await oferta('8901')
    await odczyt('8901')
    await zamowienia(at(-3), at(-2))
    await zlec(o.id)
    await wyslijStanyKonta(db, ACC, ctx(T))
    expect(fake.publicationOf('8901')).toBe('ENDED')
    expect(await akcje()).toContainEqual(['8901', 'wznowienie-reczne-odmowa'])
    // sprzedawca poprawił ofertę w Allegro i klika jeszcze raz; job po odmowie ten sam (odstawiony), nowe jest zlecenie
    fake.rejectPublication.delete('8901')
    await zlec(o.id, db, at(10))
    await wyslijStanyKonta(db, ACC, ctx(at(10)))
    expect(fake.pubActions('ACTIVATE')).toEqual(['8901', '8901'])
    expect(fake.publicationOf('8901')).toBe('ACTIVE')
    expect(await akcje()).toContainEqual(['8901', 'wznowiona-recznie'])
  })

  it('stan 0, uzupełnienie, znowu 0 (nowe joby, ta sama treść paczki): druga komenda END, oferta nie zostaje aktywna', async () => {
    await konto()
    fake.putOffer('8902', 'ACTIVE', 4)
    const o = await oferta('8902')
    const job = (t: Date, qty: number) =>
      db.stockSyncJob.upsert({
        where: { offerId: o.id },
        create: { offerId: o.id, ...ACC, targetQty: qty, sourceVersion: 1, computedAt: t, firstChangeAt: t, nextAttemptAt: t, force: true },
        update: { targetQty: qty, computedAt: t, firstChangeAt: t, nextAttemptAt: t, force: true, attempts: 0 },
      })
    await job(T, 0)
    await wyslijStanyKonta(db, ACC, ctx(T))
    expect(fake.publicationOf('8902')).toBe('ENDED')
    // towar wrócił i oferta znów sprzedaje (wznowiona w sklepie), potem znowu 0 w innym kanale
    fake.putOffer('8902', 'ACTIVE', 4)
    await job(at(20), 0)
    await wyslijStanyKonta(db, ACC, ctx(at(20)))
    expect(fake.pubActions('END')).toEqual(['8902', '8902'])
    expect(fake.publicationOf('8902')).toBe('ENDED')
  })

  it(`wznowienie własne „w toku” bez końca: po ${WZNOWIENIE_W_TOKU_MAX} próbach job odstawiony z alertem`, async () => {
    await konto()
    fake.aktywacjaZOpoznieniem = true
    fake.pendingPollsPublikacji = 1_000_000
    fake.putOffer('8903', 'ENDED', 0, at(-30).toISOString())
    const o = await oferta('8903', { endedByZeroStockAt: at(-29), lastPushedQty: 0 })
    await zamowienia(at(-3), at(-2))
    await db.stockSyncJob.create({ data: { offerId: o.id, ...ACC, targetQty: 3, sourceVersion: 1, computedAt: at(-5), firstChangeAt: at(-5), nextAttemptAt: T, attempts: WZNOWIENIE_W_TOKU_MAX - 2 } })
    await wyslijStanyKonta(db, ACC, ctx(T))
    let j = await db.stockSyncJob.findUniqueOrThrow({ where: { offerId: o.id } })
    expect(j.lastError).toMatch(/^PRZEJSCIOWY/)
    // lista ofert dalej pokazuje zakończoną (komenda wisi w Allegro), więc ponowienie znów trafia w ACTIVATE w toku
    fake.putOffer('8903', 'ENDED', 3, at(-30).toISOString())
    await wyslijStanyKonta(db, ACC, ctx(j.nextAttemptAt))
    j = await db.stockSyncJob.findUniqueOrThrow({ where: { offerId: o.id } })
    expect(j.lastError).toMatch(/^TRWALY: sklep przyjął wznowienie oferty, ale po 12 próbach/)
    expect(j.nextAttemptAt.getTime() - T.getTime()).toBeGreaterThan(20 * 24 * 3600_000)
    expect(await db.alert.count({ where: { kind: 'KANAL_STAN_BLAD' } })).toBe(1)
    // jedna komenda ACTIVATE przez wszystkie ponowienia tej samej próby
    expect(fake.pubActions('ACTIVATE')).toEqual(['8903'])
  })
})
