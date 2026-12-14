// „Link do płatności” z karty zamówienia (A-572 cz. 2a): warunki przycisku (uprawnienie, Allegro, pobranie,
// anulowane, moduł wyłączony), kwoty „Do dopłaty” i „Cała kwota” liczone przez serwer z odmową, gdy okno pokazywało
// inną kwotę, „Ponowna wysyłka” jako osobne zamówienie z linkiem „Cała kwota” (cz. 2c: wysłane i zafakturowane = sukces,
// Allegro = odmowa, link nieudany = zamówienie zostaje z komunikatem, podwójne kliknięcie = jedno zamówienie), dane
// karty dla sekcji „Płatność” (źródło i nowe zamówienie), ekran ustawień PayU bez wartości kluczy i wygaszanie linków
// po terminie (drugi przebieg nic nie zmienia). Dane fikcyjne, bez PayU.
import { randomBytes } from 'node:crypto'
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import type { ReactElement } from 'react'
import { permissionsOf } from '@/lib/auth/uprawnienia'
import { createUser, createUserWithHash, grantMembership, login } from '@/lib/auth/sesje'
import type { OrderRecipient } from '@/lib/adaptery/kontrakt'
import { rekordZOdbiorcy } from '@/lib/klienci/rekord'
import { zapiszRekordKlienta } from '@/lib/klienci/zapis'
import { ORG_A, testDb, testSystemDb, truncateAll } from './db'
import { testAppDbUrl, testDbUrl } from './global-setup'
import { order, product, seedBase, T0 } from './rdzen-fixtures'

const awaria = vi.hoisted(() => ({ krok2: false }))
let ciasteczko: string | undefined
vi.mock('server-only', () => ({}))
vi.mock('next/headers', () => ({
  cookies: async () => ({ get: (_n: string) => (ciasteczko ? { value: ciasteczko } : undefined), set: () => undefined }),
  headers: async () => new Headers(),
}))
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }))
vi.mock('next/navigation', () => ({
  redirect: (url: string) => {
    throw new Error(`PRZEKIEROWANIE ${url}`)
  },
  useRouter: () => ({ replace: () => undefined, push: () => undefined, refresh: () => undefined }),
  usePathname: () => '/ustawienia/integracje/platnosci-online',
  useSearchParams: () => new URLSearchParams(),
}))
vi.mock('@/lib/platnosci-online/link', async (orig) => {
  const m = await orig<typeof import('@/lib/platnosci-online/link')>()
  return {
    ...m,
    utworzLink: (...a: Parameters<typeof m.utworzLink>) => (awaria.krok2 ? Promise.resolve({ ok: false as const, blad: 'Awaria testowa linku.' }) : m.utworzLink(...a)),
    linkPonownejWysylki: (...a: Parameters<typeof m.linkPonownejWysylki>) => (awaria.krok2 ? Promise.resolve({ ok: false as const, blad: 'Awaria testowa linku.' }) : m.linkPonownejWysylki(...a)),
  }
})
process.env.DATABASE_URL = testDbUrl()
process.env.APP_DATABASE_URL = testAppDbUrl()

const { utworzLinkKarta } = await import('@/lib/karta/link-platnosci')
const { daneKarty } = await import('@/lib/karta/dane')
const { czytajUstawieniaPayu, zapiszUstawieniaPayu } = await import('@/lib/platnosci-online/konfiguracja')
const { wygasLinki, utworzLink } = await import('@/lib/platnosci-online/link')
const { ingestOrder } = await import('@/lib/rdzen/zamowienia')
const { default: StronaPayu } = await import('@/app/(panel)/ustawienia/integracje/platnosci-online/page')
const { zapiszPayu } = await import('@/app/(panel)/ustawienia/integracje/platnosci-online/akcje')

const db = testDb()
const sys = testSystemDb()
afterAll(async () => {
  await db.$disconnect()
})

const ENV = { EKRANY_PRACA: '1', APP_ENCRYPTION_KEY: randomBytes(32).toString('hex'), APP_PUBLIC_URL: 'https://panel.example.com', APP_MODE: 'self-host', CUSTOMER_DATA_KEYS: `1:${'5'.repeat(64)}`, CUSTOMER_LOOKUP_KEY: 'e'.repeat(64) }
const ODBIORCA: OrderRecipient = {
  dostawa: { imieNazwisko: 'Jan Fikcyjny', firma: null, ulica: 'ul. Testowa', numerDomu: '3', numerLokalu: null, kodPocztowy: '60-003', miasto: 'Poznań', kraj: 'PL', telefon: '+48 500 300 400', email: 'jan@example.test' },
  punktOdbioru: null,
  faktura: null,
  problemy: [],
}
/** Osoba z członkostwem (ponowna wysyłka czyta dane klienta, a odczyt sprawdza uprawnienia w bazie). */
let userId = ''
const WLASCICIEL = permissionsOf({ role: 'WLASCICIEL', permissions: [], deniedPermissions: [] })
const BEZ_PLATNOSCI: ReadonlySet<string> = new Set([...WLASCICIEL].filter((p) => p !== 'zamowienia.oznacz_oplacone'))
const KLUCZ_TESTOWY = ['drugi', 'klucz', 'testowy', 'a572'].join('_')
const SEKRET_TESTOWY = ['sekret', 'oauth', 'testowy', 'a572'].join('_')
const HASLO_TESTOWE = ['test', 'a572', 'haslo', 'lokalne'].join('-')

async function wlacz(wlaczone = 'on'): Promise<void> {
  const r = await zapiszUstawieniaPayu(db, { wlaczone, posId: '300746', sandbox: 'on', waznoscDni: '14', secondKey: KLUCZ_TESTOWY, clientId: '300746', clientSecret: SEKRET_TESTOWY }, 'user:u-test', ENV)
  expect(r).toMatchObject({ ok: true })
}

async function zamowienie(over: Parameters<typeof order>[1] = {}): Promise<string> {
  const a = await product(db, `TEST-A572-${Math.random().toString(36).slice(2, 7)}`, 50)
  return (await ingestOrder(db, order([{ productId: a, qty: 9, unitPriceGross: 10 }], { channel: 'RECZNE', paymentState: 'UNPAID', totalGross: 100, shippingCostGross: 10, ...over }), { now: T0 })).orderId!
}

const link = (orderId: string, wybor: string, extra: { kwota?: string; kwotaBylo?: string; tytul?: string; uprawnienia?: ReadonlySet<string>; klucz?: string } = {}) =>
  utworzLinkKarta(db, { orderId, wybor, kwota: extra.kwota, kwotaBylo: extra.kwotaBylo, tytul: extra.tytul ?? 'Płatność testowa', userId, uprawnienia: extra.uprawnienia ?? WLASCICIEL, klucz: extra.klucz ?? 'okno-karty-0001' }, ENV, new Date())

/** Zamówienie po wysyłce z danymi klienta (paczka wróciła); `zafakturowane` = faktura już wystawiona. */
async function wyslane(over: Parameters<typeof order>[1] = {}, zafakturowane = false): Promise<string> {
  const id = await zamowienie({ paymentState: 'PAID', deliveryMethod: 'Kurier DPD', ...over })
  await zapiszRekordKlienta(db, id, rekordZOdbiorcy(ODBIORCA), { source: 'RECZNE', fetchedAt: T0, env: ENV })
  await db.order.update({ where: { id }, data: { status: zafakturowane ? 'ODEBRANE' : 'WYSLANE' } })
  const o = await db.order.findUniqueOrThrow({ where: { id }, select: { packageNo: true } })
  if (zafakturowane) await db.invoiceAttempt.create({ data: { orderId: id, packageNo: o.packageNo, attemptNo: 1, idExternal: `${id}/${o.packageNo}/1`, state: 'ISSUED', wfirmaDocId: '9001', number: 'FV 1/12/2026' } })
  return id
}

const linki = (orderId: string) => db.paymentLink.findMany({ where: { orderId }, orderBy: { createdAt: 'asc' } })

beforeEach(async () => {
  await truncateAll(db)
  await seedBase(db)
  await db.channelConfig.updateMany({ data: { statusMode: 'PRACA' } })
  awaria.krok2 = false
  ciasteczko = undefined
  const email = `karta-${Math.random().toString(36).slice(2, 8)}@firma-a.test`
  const u = await createUserWithHash(sys, { email, name: 'Właściciel karty', passwordHash: 'x' })
  await grantMembership(sys, { email, organizationId: ORG_A, role: 'WLASCICIEL' })
  userId = u.id
})

describe('link z karty: kiedy wolno', () => {
  it('bez uprawnienia do płatności: odmowa, link nie powstaje', async () => {
    await wlacz()
    const id = await zamowienie()
    expect(await link(id, 'CALOSC', { kwotaBylo: '10000', uprawnienia: BEZ_PLATNOSCI })).toMatchObject({ ok: false })
    expect(await linki(id)).toHaveLength(0)
  })

  it('moduł wyłączony: odmowa z drogą do ustawień', async () => {
    await wlacz('')
    const id = await zamowienie()
    const w = await link(id, 'CALOSC', { kwotaBylo: '10000' })
    expect(w).toMatchObject({ ok: false })
    expect(!w.ok && w.blad).toContain('Płatności online')
  })

  it('pobranie: przycisk widoczny tylko dla ponownej wysyłki, „Cała kwota” odmówiona', async () => {
    await wlacz()
    const cod = await zamowienie({ paymentState: 'COD' })
    const w = await link(cod, 'CALOSC', { kwotaBylo: '10000' })
    expect(w).toMatchObject({ ok: false })
    expect(!w.ok && w.blad).toContain('ponowną wysyłkę')
    const d = (await daneKarty(db, cod, { userId: 'u-test', uprawnienia: WLASCICIEL }, { env: ENV }))!
    expect(d.linkPlatnosci).toMatchObject({ gotowy: true, powodUkrycia: null, powodTylkoWysylka: expect.stringContaining('pobraniem') })
    expect(await db.paymentLink.count()).toBe(0)
  })

  it('Allegro i anulowane: odmowa, a dane karty ukrywają przycisk z powodem', async () => {
    await wlacz()
    const allegro = await zamowienie({ channel: 'ALLEGRO' })
    const anulowane = await zamowienie()
    await db.order.update({ where: { id: anulowane }, data: { status: 'ANULOWANE' } })
    for (const id of [allegro, anulowane]) {
      expect(await link(id, 'CALOSC', { kwotaBylo: '10000' })).toMatchObject({ ok: false })
      const d = (await daneKarty(db, id, { userId: 'u-test', uprawnienia: WLASCICIEL }, { env: ENV }))!
      expect(d.linkPlatnosci.gotowy).toBe(true)
      expect(d.linkPlatnosci.powodUkrycia).not.toBeNull()
    }
    expect(await db.paymentLink.count()).toBe(0)
  })
})

describe('link z karty: kwoty', () => {
  it('„Cała kwota” na nieopłaconym: kwota z serwera; inna kwota z okna = odmowa', async () => {
    await wlacz()
    const id = await zamowienie()
    const zla = await link(id, 'CALOSC', { kwotaBylo: '9000' })
    expect(zla).toMatchObject({ ok: false })
    expect(!zla.ok && zla.blad).toContain('zmieniła się')
    expect(await link(id, 'DOPLATA', { kwotaBylo: '10000' })).toMatchObject({ ok: false })
    const w = await link(id, 'CALOSC', { kwotaBylo: '10000' })
    expect(w).toMatchObject({ ok: true, kwotaGr: 10000 })
    expect(w.ok && w.adres).toMatch(/^https:\/\/panel\.example\.com\/zaplac\//)
    expect((await linki(id)).map((l) => [Number(l.amount), l.reason, l.status])).toEqual([[100, 'CALOSC', 'AKTYWNY']])
  })

  it('„Do dopłaty” na opłaconym z niedopłatą; dane karty pokazują aktywny link', async () => {
    await wlacz()
    const id = await zamowienie({ paymentState: 'PAID' })
    const o = await db.order.findUniqueOrThrow({ where: { id } })
    await db.order.update({ where: { id }, data: { flags: { ...(o.flags as object), kwotaZaplacona: 80 } } })
    const d0 = (await daneKarty(db, id, { userId: 'u-test', uprawnienia: WLASCICIEL }, { env: ENV }))!
    expect(d0.linkPlatnosci).toMatchObject({ gotowy: true, powodUkrycia: null, kwoty: { doplataGr: 2000, caloscGr: 0, domyslny: 'DOPLATA' }, aktywny: null })
    expect(await link(id, 'DOPLATA', { kwotaBylo: '2000' })).toMatchObject({ ok: true, kwotaGr: 2000 })
    const d1 = (await daneKarty(db, id, { userId: 'u-test', uprawnienia: WLASCICIEL }, { env: ENV }))!
    expect(d1.linkPlatnosci.aktywny).toMatchObject({ kwotaGr: 2000, powod: 'DOPLATA' })
  })
})

describe('link z karty: ponowna wysyłka jako osobne zamówienie', () => {
  const wysylka = (id: string, kwota = '18,99', klucz?: string) => link(id, 'WYSYLKA', { kwota, tytul: 'Ponowna wysyłka zamówienia', ...(klucz ? { klucz } : {}) })

  it.each([
    ['wysłane', false],
    ['zafakturowane (odebrane)', true],
  ])('%s: nowe zamówienie z samym kosztem wysyłki i link „Cała kwota” na nie; źródło bez zmian', async (_n, zafakturowane) => {
    await wlacz()
    const src = await wyslane({}, zafakturowane)
    const w = await wysylka(src)
    expect(w).toMatchObject({ ok: true, kwotaGr: 1899, ponowna: { orderId: expect.any(String), numer: expect.stringMatching(/^PW-/) } })
    if (!w.ok || !w.ponowna) return
    const nowe = w.ponowna.orderId
    expect((await linki(nowe)).map((l) => [Number(l.amount), l.reason, l.status])).toEqual([[18.99, 'WYSYLKA', 'AKTYWNY']])
    expect(await linki(src)).toHaveLength(0)
    const s = await db.order.findUniqueOrThrow({ where: { id: src } })
    expect([Number(s.shippingCostGross), Number(s.totalGross)]).toEqual([10, 100])
    // karta źródła: wiersz ponownej wysyłki z linkiem; karta nowego: powiązanie ze źródłem
    const ds = (await daneKarty(db, src, { userId, uprawnienia: WLASCICIEL }, { env: ENV }))!
    expect(ds.linkPlatnosci.ponowne).toEqual([expect.objectContaining({ id: nowe, numer: w.ponowna.numer, status: 'NOWE', paymentState: 'UNPAID', link: expect.objectContaining({ kwotaGr: 1899, powod: 'WYSYLKA' }) })])
    const dn = (await daneKarty(db, nowe, { userId, uprawnienia: WLASCICIEL }, { env: ENV }))!
    expect(dn.linkPlatnosci.zrodlo).toEqual({ orderId: src, numer: expect.any(String) })
  })

  it('podwójne kliknięcie (ten sam klucz okna): jedno zamówienie i jeden link', async () => {
    await wlacz()
    const src = await wyslane()
    const a = await wysylka(src)
    const b = await wysylka(src)
    expect(a.ok && b.ok && a.ponowna?.orderId === b.ponowna?.orderId && a.adres === b.adres).toBe(true)
    expect(await db.order.count({ where: { channel: 'RECZNE', flags: { path: ['ponownaWysylkaZ'], equals: src } } })).toBe(1)
    expect(await db.paymentLink.count()).toBe(1)
  })

  it('Allegro: odmowa, przycisk ponownej wysyłki z powodem, nic nie powstaje', async () => {
    await wlacz()
    const src = await wyslane({ channel: 'ALLEGRO', deliveryMethod: 'Allegro Kurier DPD' })
    expect(await wysylka(src)).toMatchObject({ ok: false })
    expect(await db.order.count({ where: { channel: 'RECZNE' } })).toBe(0)
    expect(await db.paymentLink.count()).toBe(0)
  })

  it('przed wysyłką: odmowa z powodem (ponowna wysyłka dotyczy paczki, która wróciła)', async () => {
    await wlacz()
    const id = await zamowienie({ paymentState: 'PAID', deliveryMethod: 'Kurier DPD' })
    const w = await wysylka(id)
    expect(w).toMatchObject({ ok: false })
    const d = (await daneKarty(db, id, { userId, uprawnienia: WLASCICIEL }, { env: ENV }))!
    expect(d.linkPlatnosci.powodBezWysylki).not.toBeNull()
    expect(await db.order.count({ where: { channel: 'RECZNE', flags: { path: ['ponownaWysylkaZ'], equals: id } } })).toBe(0)
  })

  it('kwota ponad granicę albo zero: odmowa, zamówienie nie powstaje', async () => {
    await wlacz()
    const src = await wyslane()
    expect(await wysylka(src, '999999,995')).toMatchObject({ ok: false })
    expect(await wysylka(src, '1000000')).toMatchObject({ ok: false })
    expect(await wysylka(src, '0')).toMatchObject({ ok: false })
    expect(await db.order.count({ where: { channel: 'RECZNE', flags: { path: ['ponownaWysylkaZ'], equals: src } } })).toBe(0)
  })

  it('link nie powstał: zamówienie zostaje, komunikat każe utworzyć link na jego karcie', async () => {
    await wlacz()
    const src = await wyslane()
    awaria.krok2 = true
    const w = await wysylka(src)
    expect(w).toMatchObject({ ok: false, ponowna: { orderId: expect.any(String) } })
    expect(!w.ok && w.blad).toContain('link nie powstał')
    expect(!w.ok && w.blad).toContain('„Cała kwota”')
    expect(await db.order.count({ where: { channel: 'RECZNE', flags: { path: ['ponownaWysylkaZ'], equals: src } } })).toBe(1)
    expect(await db.paymentLink.count()).toBe(0)
    // ponowienie tym samym oknem po naprawie: to samo zamówienie, teraz z linkiem
    awaria.krok2 = false
    const w2 = await wysylka(src)
    expect(w2).toMatchObject({ ok: true, ponowna: { orderId: !w.ok ? w.ponowna?.orderId : '' } })
    expect(await db.paymentLink.count()).toBe(1)
  })
})

async function zaloguj(): Promise<void> {
  await createUser(sys, { email: 'wlasciciel@firma-a.test', name: 'Właściciel Testowy A', password: HASLO_TESTOWE })
  await grantMembership(sys, { email: 'wlasciciel@firma-a.test', organizationId: ORG_A, role: 'WLASCICIEL' })
  const r = await login(sys, 'wlasciciel@firma-a.test', HASLO_TESTOWE)
  if (!r.ok) throw new Error(`logowanie: ${r.reason}`)
  ciasteczko = r.token
}

async function przekierowanie(p: Promise<unknown>): Promise<string> {
  const e = await p.then(
    () => null,
    (x: unknown) => x,
  )
  const m = e instanceof Error ? /^PRZEKIEROWANIE (.*)$/.exec(e.message) : null
  if (!m) throw e instanceof Error ? e : new Error('akcja bez przekierowania')
  return m[1]!
}

const formularz = (pola: Record<string, string>) => {
  const f = new FormData()
  for (const [k, v] of Object.entries(pola)) f.set(k, v)
  return f
}

describe('ustawienia PayU i wygaszanie', () => {
  it('zapis z ekranu: adres po zapisie bez kluczy, puste pola kluczy = klucze bez zmiany', async () => {
    process.env.APP_ENCRYPTION_KEY = ENV.APP_ENCRYPTION_KEY
    await zaloguj()
    const pelny = { wlaczone: 'on', pos_id: '300746', sandbox: 'on', waznosc_dni: '14', second_key: KLUCZ_TESTOWY, client_id: '300746', client_secret: SEKRET_TESTOWY }
    const url = await przekierowanie(zapiszPayu(formularz(pelny)))
    expect(url).toBe('/ustawienia/integracje/platnosci-online?zapisano=1')
    const zapisane = await db.integrationSecret.findMany({ select: { name: true, updatedAt: true }, orderBy: { name: 'asc' } })
    expect(zapisane.length).toBeGreaterThanOrEqual(3)
    const url2 = await przekierowanie(zapiszPayu(formularz({ ...pelny, waznosc_dni: '7', second_key: '', client_id: '', client_secret: '' })))
    expect(url2).not.toContain(KLUCZ_TESTOWY)
    expect(url2).toBe('/ustawienia/integracje/platnosci-online?zapisano=1')
    expect(await czytajUstawieniaPayu(db)).toMatchObject({ waznoscDni: 7, kompletne: true })
    expect(await db.integrationSecret.findMany({ select: { name: true, updatedAt: true }, orderBy: { name: 'asc' } })).toEqual(zapisane)
  })

  it('ekran ustawień: „zapisany” zamiast wartości kluczy, odczyt ustawień bez sekretów', async () => {
    await wlacz()
    const u = await czytajUstawieniaPayu(db)
    expect(u).toMatchObject({ wlaczone: true, posId: '300746', kompletne: true, klucze: { secondKey: true, clientId: true, clientSecret: true } })
    expect(JSON.stringify(u)).not.toContain(KLUCZ_TESTOWY)
    expect(JSON.stringify(u)).not.toContain(SEKRET_TESTOWY)

    await zaloguj()
    const h = renderToStaticMarkup((await StronaPayu({ searchParams: Promise.resolve({}) })) as ReactElement)
    expect(h).toContain('Płatności online (PayU)')
    expect(h).toContain('Zapisany. Puste pole = bez zmiany.')
    expect(h).toContain('300746')
    expect(h).not.toContain(KLUCZ_TESTOWY)
    expect(h).not.toContain(SEKRET_TESTOWY)
  })

  it('wygaszanie: link po terminie dostaje „wygasł”, drugi przebieg nic nie zmienia', async () => {
    await wlacz()
    const id = await zamowienie()
    const w = await utworzLink(db, { orderId: id, kwotaGr: 10000, tytul: 'Płatność testowa', powod: 'CALOSC', actorId: 'user:u-test' }, ENV, new Date())
    expect(w).toMatchObject({ ok: true })
    const poTerminie = new Date(Date.now() + 15 * 86400_000)
    expect(await wygasLinki(db, poTerminie)).toBe(1)
    expect(await wygasLinki(db, poTerminie)).toBe(0)
    expect((await linki(id)).map((l) => l.status)).toEqual(['WYGASL'])
  })
})
