// Ekrany panelu dla produktów cyfrowych: sekcja „Pliki dla klienta” na karcie produktu (wgranie przez akcję i przez
// trasę wgrywania, typ po treści, link tylko https, usunięcie = archiwum), „Wyślij ponownie” i „Przedłuż” na karcie
// zamówienia, stan linku słowami z powodem czekania, strona ustawień modułu, uprawnienia i izolacja firm.
// Sesja z atrapy kontekstu panelu (bez przeglądarki), dane fikcyjne, zero połączeń z zewnętrznymi usługami.
import { randomBytes } from 'node:crypto'
import type { PrismaClient } from '@prisma/client'
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ORG_A, ORG_B, testDb, testSystemDb, truncateAll } from './db'

const sesja: { db: PrismaClient | null; org: string; uprawnienia: Set<string>; userId: string } = { db: null, org: ORG_A, uprawnienia: new Set(), userId: 'osoba-testowa' }

vi.mock('server-only', () => ({}))
// ciasteczka ustawione przez akcję (treść odmowy z powodem jedzie ciasteczkiem szczegółów karty)
const ciastka = new Map<string, string>()
vi.mock('next/headers', () => ({ cookies: async () => ({ get: () => undefined, set: (n: string, v: string) => void ciastka.set(n, v) }), headers: async () => new Headers() }))
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }))
vi.mock('next/navigation', () => ({
  redirect: (url: string) => {
    throw new Error(`PRZEKIEROWANIE ${url}`)
  },
  // render sekcji „Pliki dla klienta” poza Next (komponent kliencki woła useRouter)
  useRouter: () => ({ push: () => {}, refresh: () => {} }),
}))
const kontekst = () => ({ db: sesja.db, permissions: sesja.uprawnienia, user: { id: sesja.userId }, organization: { organizationId: sesja.org } })
vi.mock('@/lib/panel/kontekst', () => ({
  requireSession: async () => kontekst(),
  requirePermission: async (p: string) => {
    if (!sesja.uprawnienia.has(p)) throw new Error(`brak uprawnienia ${p}`)
    return kontekst()
  },
}))
vi.mock('@/lib/stanowisko/sesja-api', () => ({
  requirePermissionApi: async (p: string) => (sesja.uprawnienia.has(p) ? kontekst() : Response.json({ error: 'Nie znaleziono' }, { status: 404 })),
}))

const { akcjaPlikow } = await import('@/app/(panel)/produkty/[id]/pliki-akcje')
const { przedluzLinkKarta, wyslijLinkPonownieKarta } = await import('@/app/(panel)/zamowienia/[id]/akcje-cyfrowe')
const { zapiszProduktyCyfrowe } = await import('@/app/(panel)/ustawienia/produkty-cyfrowe/akcje')
const { POST } = await import('@/app/api/wgraj/[cel]/route')
const { cyfroweKarty } = await import('@/lib/cyfrowe/karta')
const { oznaczWyslane, przygotujDostarczenia, uniewaznij } = await import('@/lib/cyfrowe/dostarczenia')
const { listaProduktu } = await import('@/lib/cyfrowe/zasoby')
const { ustawieniaFirmy } = await import('@/lib/cyfrowe/dostarczenia')

const a = testDb()
const b = testDb({ organizationId: ORG_B })
const sys = testSystemDb()
const ENV = { APP_ENCRYPTION_KEYS: `1:${randomBytes(32).toString('base64')}`, MAGAZYN_PLIKOW: 'baza', POCZTA_WYSYLKA: '1' }
const T = new Date('2026-12-04T10:00:00Z')
const DZIEN = 24 * 3600_000
const START = { ok: false, komunikat: null }

afterAll(async () => {
  await a.$disconnect()
  await b.$disconnect()
})
beforeEach(async () => {
  await truncateAll()
  for (const [k, v] of Object.entries(ENV)) vi.stubEnv(k, v)
  // akcje karty czytają środowisko procesu: pojedynczy klucz z otoczenia testów kłóciłby się z kluczem v1 z listy
  vi.stubEnv('APP_ENCRYPTION_KEY', '')
  Object.assign(sesja, { db: a, org: ORG_A, uprawnienia: new Set(['panel.podglad', 'produkty.dodawanie', 'zamowienia.edycja_pozycji', 'ustawienia']) })
})
afterEach(() => {
  vi.unstubAllEnvs()
})

const PDF = Buffer.from('%PDF-1.7 poradnik próbny')
function epub(): Buffer {
  const b = Buffer.alloc(30 + 8 + 20 + 32)
  b.set([0x50, 0x4b, 0x03, 0x04], 0)
  b[26] = 8
  b.write('mimetype', 30, 'latin1')
  b.write('application/epub+zip', 38, 'latin1')
  return b
}
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0, 0, 1, 0, 0, 0, 1, 8, 2, 0, 0, 0, 0, 0, 0])

function formularz(o: Record<string, string | File>): FormData {
  const f = new FormData()
  for (const [k, v] of Object.entries(o)) f.set(k, v)
  return f
}
const plik = (bytes: Buffer, nazwa: string, typ: string) => new File([new Uint8Array(bytes)], nazwa, { type: typ })

async function przekierowanie(p: Promise<unknown>): Promise<string> {
  try {
    await p
  } catch (e) {
    const m = /^PRZEKIEROWANIE (.*)$/.exec((e as Error).message)
    if (m) return m[1]!
    throw e
  }
  throw new Error('bez przekierowania')
}

let nr = 0
async function produkt(db: PrismaClient) {
  nr++
  return db.product.create({ data: { sku: `CYF-P-${nr}`, kind: 'DIGITAL', unit: 'SZT', nameAccounting: 'Poradnik próbny', title: 'Poradnik próbny' } })
}

async function zamowienie(db: PrismaClient, productId: string, status: 'NOWE' | 'ANULOWANE' = 'NOWE') {
  nr++
  return db.order.create({
    data: {
      channel: 'RECZNE',
      channelAccountId: 'reczne',
      externalId: `ZP-${nr}`,
      status,
      paymentState: 'PAID',
      paymentMethod: 'przelew',
      totalGross: 39,
      createdAtChannel: T,
      lines: { create: [{ externalLineId: 'L1', productId, qty: 1, unitPriceGross: 39 }] },
    },
    include: { lines: true },
  })
}

async function wlaczModul(org: string, z: Record<string, unknown> = {}) {
  // włączony dawno: zamówienia i pliki z testu są późniejsze od daty włączenia
  await sys.organization.update({ where: { id: org }, data: { settings: { cyfrowe: { wlaczone: true, wlaczoneOd: '2020-01-01T00:00:00.000Z', waznoscDni: 30, limitPobran: 5, ...z } } as object } })
}

/** Produkt z plikiem i opłacone zamówienie z jednym linkiem (wysłanym) w firmie `db`. */
async function zamowienieZLinkiem(db: PrismaClient, org: string) {
  await wlaczModul(org)
  const p = await produkt(db)
  const r = await akcjaPlikowJako(db, org, formularz({ produkt: p.id, co: 'wgraj', plik: plik(PDF, 'Poradnik próbny.pdf', 'application/pdf') }))
  expect(r.ok).toBe(true)
  const o = await zamowienie(db, p.id)
  const w = await przygotujDostarczenia(db, o.id, T, { env: ENV })
  expect(w.nowe).toHaveLength(1)
  await oznaczWyslane(db, w.nowe[0]!.id, T)
  return { produkt: p, zamowienie: o, link: w.nowe[0]! }
}

/** Bramki maila otwarte: poczta firmy włączona i konto sklepu zamówień ręcznych w trybie pracy. */
async function otworzBramki(db: PrismaClient = a) {
  await db.mailSettings.upsert({ where: { organizationId: sesja.org }, create: { enabled: true, fromEmail: 'poczta@example.com' }, update: { enabled: true } })
  await db.channelConfig.upsert({
    where: { organizationId_channel_channelAccountId: { organizationId: sesja.org, channel: 'RECZNE', channelAccountId: 'reczne' } },
    create: { channel: 'RECZNE', channelAccountId: 'reczne', name: 'Zamówienia ręczne', adapterKey: 'reczne.v1', statusMode: 'PRACA' },
    update: { statusMode: 'PRACA' },
  })
}


async function akcjaPlikowJako(db: PrismaClient, org: string, f: FormData) {
  const przed = { db: sesja.db, org: sesja.org }
  Object.assign(sesja, { db, org })
  try {
    return await akcjaPlikow(START, f)
  } finally {
    Object.assign(sesja, przed)
  }
}

describe('karta produktu: pliki dla klienta', () => {
  it('wgranie przez akcję: PDF i EPUB przechodzą (nazwa z rozszerzeniem z treści), PNG i plik udający PDF odrzucone bez zapisu', async () => {
    const p = await produkt(a)
    const ok = await akcjaPlikow(START, formularz({ produkt: p.id, co: 'wgraj', plik: plik(PDF, 'Poradnik próbny.pdf', 'application/pdf') }))
    expect(ok).toMatchObject({ ok: true, komunikat: expect.stringContaining('Poradnik próbny.pdf') })
    const ep = await akcjaPlikow(START, formularz({ produkt: p.id, co: 'wgraj', plik: plik(epub(), 'Poradnik próbny.pdf', 'application/pdf') }))
    expect(ep.ok).toBe(true)
    const lista = await listaProduktu(a, p.id)
    expect(lista.map((z) => [z.kind, z.fileName, z.mime])).toEqual([
      ['PLIK', 'Poradnik próbny.pdf', 'application/pdf'],
      ['PLIK', 'Poradnik próbny.epub', 'application/epub+zip'],
    ])
    const plikow = await a.storedFile.count()
    const png = await akcjaPlikow(START, formularz({ produkt: p.id, co: 'wgraj', plik: plik(PNG, 'okladka.png', 'image/png') }))
    expect(png).toMatchObject({ ok: false, komunikat: expect.stringContaining('Nieobsługiwany rodzaj pliku') })
    const udaje = await akcjaPlikow(START, formularz({ produkt: p.id, co: 'wgraj', plik: plik(Buffer.from('to nie jest e-book'), 'Poradnik.pdf', 'application/pdf') }))
    expect(udaje.ok).toBe(false)
    const brak = await akcjaPlikow(START, formularz({ produkt: p.id, co: 'wgraj' }))
    expect(brak).toMatchObject({ ok: false, komunikat: 'Wybierz plik do wgrania.' })
    expect(await a.storedFile.count()).toBe(plikow)
    expect(await listaProduktu(a, p.id)).toHaveLength(2)
  })

  it('trasa wgrywania produkt-plik-cyfrowy: sesja z uprawnieniem zapisuje plik, bez uprawnienia 404 bez zapisu', async () => {
    const p = await produkt(a)
    const wyslij = async () => {
      // formularz jak z przeglądarki: treść multipart z długością w nagłówku
      const tresc = new Response(formularz({ produkt: p.id, plik: plik(epub(), 'Poradnik.epub', 'application/epub+zip') }))
      const ct = tresc.headers.get('content-type')!
      const body = await tresc.arrayBuffer()
      return new Request('http://panel.test/api/wgraj/produkt-plik-cyfrowy', {
        method: 'POST',
        body,
        headers: { 'sec-fetch-site': 'same-origin', accept: 'application/json', 'content-type': ct, 'content-length': String(body.byteLength) },
      })
    }
    const r = await POST((await wyslij()) as never, { params: Promise.resolve({ cel: 'produkt-plik-cyfrowy' }) })
    expect(r.status).toBe(200)
    expect(await r.json()).toMatchObject({ stan: { ok: true } })
    expect((await listaProduktu(a, p.id)).map((z) => z.fileName)).toEqual(['Poradnik.epub'])
    sesja.uprawnienia = new Set(['panel.podglad'])
    const odmowa = await POST((await wyslij()) as never, { params: Promise.resolve({ cel: 'produkt-plik-cyfrowy' }) })
    expect(odmowa.status).toBe(404)
    expect(await listaProduktu(a, p.id)).toHaveLength(1)
  })

  it('trasa produkt-plik-cyfrowy: limit z magazynu plików (42 MB: w bazie 413 z limitem, przy S3 przechodzi do sesji)', async () => {
    const MIB = 1024 * 1024
    // sama deklarowana długość, bez alokacji dużej treści: trasa odmawia po nagłówku, zanim cokolwiek przeczyta
    const zadanie = (dlugosc: number) =>
      new Request('http://panel.test/api/wgraj/produkt-plik-cyfrowy', {
        method: 'POST',
        body: new ReadableStream<Uint8Array>({ pull: (c) => c.close() }),
        headers: { 'sec-fetch-site': 'same-origin', accept: 'application/json', 'content-type': 'multipart/form-data; boundary=x', 'content-length': String(dlugosc) },
        duplex: 'half',
      } as RequestInit)
    const wyslij = (dlugosc: number) => POST(zadanie(dlugosc) as never, { params: Promise.resolve({ cel: 'produkt-plik-cyfrowy' }) })
    sesja.uprawnienia = new Set(['panel.podglad'])
    vi.stubEnv('MAGAZYN_PLIKOW', '')
    try {
      // limit trasy = limit pliku + 1 MB na pola formularza, więc żądanie 42 MB jest ponad limitem przy magazynie w bazie
      const baza = await wyslij(42 * MIB)
      expect(baza.status).toBe(413)
      expect(await baza.json()).toEqual({ blad: 'Plik jest za duży (najwyżej 40 MB).' })
      vi.stubEnv('MAGAZYN_PLIKOW', 's3')
      // przy S3 ten sam rozmiar mieści się w limicie: odmowa dopiero za brak uprawnienia (404), bez czytania treści
      expect((await wyslij(42 * MIB)).status).toBe(404)
      const ponad = await wyslij(101 * MIB + 1)
      expect(ponad.status).toBe(413)
      expect(await ponad.json()).toEqual({ blad: 'Plik jest za duży (najwyżej 100 MB).' })
    } finally {
      vi.unstubAllEnvs()
    }
  })

  it('link tylko https; usunięcie = archiwum, plik zostaje w magazynie', async () => {
    const p = await produkt(a)
    const http = await akcjaPlikow(START, formularz({ produkt: p.id, co: 'link', nazwa: 'Nagranie', adres: 'http://przyklad.test/nagranie' }))
    expect(http).toMatchObject({ ok: false, komunikat: expect.stringContaining('https://') })
    const https = await akcjaPlikow(START, formularz({ produkt: p.id, co: 'link', nazwa: 'Nagranie', adres: 'https://przyklad.test/nagranie' }))
    expect(https.ok).toBe(true)
    await akcjaPlikow(START, formularz({ produkt: p.id, co: 'wgraj', plik: plik(PDF, 'Poradnik próbny.pdf', 'application/pdf') }))
    const zPlikiem = (await listaProduktu(a, p.id)).find((z) => z.kind === 'PLIK')!
    const usun = await akcjaPlikow(START, formularz({ produkt: p.id, co: 'usun', zasob: zPlikiem.id }))
    expect(usun).toMatchObject({ ok: true, komunikat: expect.stringContaining('archiwum') })
    expect((await listaProduktu(a, p.id)).map((z) => z.kind)).toEqual(['LINK'])
    const wMagazynie = await a.storedFile.findFirst({ where: { key: zPlikiem.fileKey! } })
    expect(wMagazynie).not.toBeNull()
    expect(wMagazynie!.archivedAt).not.toBeNull()
    // drugie usunięcie tego samego: komunikat, bez błędu
    expect(await akcjaPlikow(START, formularz({ produkt: p.id, co: 'usun', zasob: zPlikiem.id }))).toMatchObject({ ok: false })
  })

  it('bez uprawnienia do produktów: odmowa akcji', async () => {
    const p = await produkt(a)
    sesja.uprawnienia = new Set(['panel.podglad', 'ustawienia'])
    await expect(akcjaPlikow(START, formularz({ produkt: p.id, co: 'link', nazwa: 'Nagranie', adres: 'https://przyklad.test/n' }))).rejects.toThrow('brak uprawnienia produkty.dodawanie')
    expect(await listaProduktu(a, p.id)).toHaveLength(0)
  })
})

describe('karta produktu: znak wodny w sekcji „Pliki dla klienta”', () => {
  const MB = 1024 * 1024
  const zasoby = [
    { id: 'z1', rodzaj: 'PLIK' as const, nazwa: 'Poradnik.pdf', mime: 'application/pdf', rozmiar: 2 * MB, dodano: '2026-11-01T10:00:00.000Z' },
    { id: 'z2', rodzaj: 'PLIK' as const, nazwa: 'Album.pdf', mime: 'application/pdf', rozmiar: 35 * MB, dodano: '2026-11-01T10:00:00.000Z' },
    { id: 'z3', rodzaj: 'PLIK' as const, nazwa: 'Materialy.zip', mime: 'application/zip', rozmiar: 60 * MB, dodano: '2026-11-01T10:00:00.000Z' },
  ]
  const render = async (znakWlaczony: boolean) => {
    const { renderToStaticMarkup } = await import('react-dom/server')
    const { createElement } = await import('react')
    const { PlikiCyfrowe } = await import('@/app/(panel)/produkty/[id]/pliki-cyfrowe')
    const { ZNAK_MAX_BAJTOW } = await import('@/lib/cyfrowe/znak-wodny')
    return renderToStaticMarkup(
      createElement(PlikiCyfrowe, { produkt: 'p1', zasoby, canEdit: true, modul: { wlaczone: true, waznoscDni: 30, limitPobran: 5, ustawienia: true }, maxMb: 40, znak: znakWlaczony ? { maxBajtow: ZNAK_MAX_BAJTOW } : null }),
    )
  }

  it('włączony znak: linia informacji z linkiem do ustawień, uwaga tylko przy PDF-ie ponad limit, „Usuń” przy każdej pozycji', async () => {
    const h = await render(true)
    expect(h).toContain('Pliki PDF dostają przy pobraniu stopkę z danymi kupującego')
    expect(h).toContain('href="/ustawienia/produkty-cyfrowe"')
    expect(h.match(/klient dostanie ten plik bez znaku wodnego/g)).toHaveLength(1)
    expect(h.indexOf('bez znaku wodnego')).toBeGreaterThan(h.indexOf('Album.pdf'))
    expect(h.indexOf('bez znaku wodnego')).toBeLessThan(h.indexOf('Materialy.zip'))
    expect(h.match(/aria-label="Usuń: /g)).toHaveLength(3)
  })

  it('wyłączony znak: ani linii informacji, ani uwag przy plikach', async () => {
    const h = await render(false)
    expect(h).not.toContain('stopkę z danymi kupującego')
    expect(h).not.toContain('bez znaku wodnego')
  })
})

describe('karta zamówienia: link do pobrania', () => {
  it('stan słowami i powód czekania z bramek poczty', async () => {
    await wlaczModul(ORG_A)
    const p = await produkt(a)
    await akcjaPlikow(START, formularz({ produkt: p.id, co: 'wgraj', plik: plik(PDF, 'Poradnik próbny.pdf', 'application/pdf') }))
    const o = await zamowienie(a, p.id)
    const w = await przygotujDostarczenia(a, o.id, T, { env: ENV })
    const stan = async () => (await cyfroweKarty(a, { ...o, pendingAction: null }, 'PRACA', { env: ENV, now: new Date(T.getTime() + 60_000) })).linki[0]!.stan
    // poczta firmy nieustawiona
    expect(await stan()).toMatchObject({ rodzaj: 'czeka', tekst: expect.stringContaining('poczta firmy jest wyłączona') })
    expect((await cyfroweKarty(a, { ...o, pendingAction: null }, 'CIEN', { env: { ...ENV, POCZTA_WYSYLKA: '' }, now: T })).linki[0]!.stan.tekst).toContain('wyłączona na tej instalacji')
    await oznaczWyslane(a, w.nowe[0]!.id, T)
    expect(await stan()).toMatchObject({ rodzaj: 'wyslany', tekst: 'Link wysłany 04.12, pobrano 0 z 5, ważny do 03.01.2027' })
    // zamówienie bez produktów bez stanu nie ma linków
    expect((await cyfroweKarty(a, { ...(await zamowienie(a, (await a.product.create({ data: { sku: 'TOW-1', kind: 'STOCKED', unit: 'SZT', nameAccounting: 'Towar', title: 'Towar' } })).id)), pendingAction: null }, 'PRACA', { env: ENV })).linki).toEqual([])
  })

  it('„Wyślij ponownie”: nowy link, licznik od zera, mail do ponownej wysyłki; „Przedłuż”: termin dłuższy, link ten sam', async () => {
    const { zamowienie: o, link } = await zamowienieZLinkiem(a, ORG_A)
    await otworzBramki()
    await a.digitalDelivery.update({ where: { id: link.id }, data: { downloads: 5 } })
    const przed = await a.digitalDelivery.findUniqueOrThrow({ where: { id: link.id } })
    const adres = await przekierowanie(wyslijLinkPonownieKarta(formularz({ zamowienie: o.id, link: link.id })))
    expect(adres).toBe(`/zamowienia/${o.id}?ok=cyfrowe.nowy-link#pliki-klienta`)
    const po = await a.digitalDelivery.findUniqueOrThrow({ where: { id: link.id } })
    expect(po).toMatchObject({ downloads: 0, sentAt: null })
    expect(po.tokenHash).not.toBe(przed.tokenHash)
    expect(await a.orderEvent.count({ where: { orderId: o.id, kind: 'CYFROWE_NOWY_LINK', actorId: sesja.userId } })).toBe(1)

    const termin = po.expiresAt.getTime()
    const adres2 = await przekierowanie(przedluzLinkKarta(formularz({ zamowienie: o.id, link: link.id })))
    expect(adres2).toBe(`/zamowienia/${o.id}?ok=cyfrowe.przedluzone#pliki-klienta`)
    const dluzej = await a.digitalDelivery.findUniqueOrThrow({ where: { id: link.id } })
    expect(dluzej.expiresAt.getTime()).toBe(termin + 30 * DZIEN)
    expect(dluzej.tokenHash).toBe(po.tokenHash)
  })

  it('link unieważniony przy zamówieniu, które nie jest anulowane: karta daje „Wyślij ponownie” i akcja wysyła nowy link', async () => {
    const { zamowienie: o, link } = await zamowienieZLinkiem(a, ORG_A)
    await otworzBramki()
    await uniewaznij(a, o.id, T)
    const karta = async () => (await cyfroweKarty(a, { ...o, pendingAction: null }, 'PRACA', { env: ENV, now: new Date(T.getTime() + 60_000) })).linki[0]!.stan
    expect(await karta()).toMatchObject({ rodzaj: 'uniewazniony', wyslijPonownie: true, przedluz: false })
    const adres = await przekierowanie(wyslijLinkPonownieKarta(formularz({ zamowienie: o.id, link: link.id })))
    expect(adres).toBe(`/zamowienia/${o.id}?ok=cyfrowe.nowy-link#pliki-klienta`)
    // adres powrotu niesie tylko kod, nie link
    expect(adres).not.toMatch(/[A-Za-z0-9_-]{43}/)
    expect(await a.digitalDelivery.findUniqueOrThrow({ where: { id: link.id } })).toMatchObject({ revokedAt: null, sentAt: null, downloads: 0 })
    expect(await karta()).toMatchObject({ rodzaj: 'czeka' })
  })

  it('„Wyślij ponownie” przy zamkniętej bramce maila: działający link zostaje, odmowa mówi, co włączyć; niedziałający dostaje nowy link z informacją, że mail wyjdzie po włączeniu', async () => {
    const { zamowienie: o, link } = await zamowienieZLinkiem(a, ORG_A)
    const hash = async () => (await a.digitalDelivery.findUniqueOrThrow({ where: { id: link.id } })).tokenHash
    const przed = await hash()
    const kartaStan = async () => (await cyfroweKarty(a, { ...o, pendingAction: null }, 'PRACA', { env: ENV, now: new Date() })).mailZamkniety
    // poczta firmy wyłączona: działający, wysłany link nie gaśnie
    await otworzBramki()
    await a.mailSettings.updateMany({ data: { enabled: false } })
    let adres = await przekierowanie(wyslijLinkPonownieKarta(formularz({ zamowienie: o.id, link: link.id })))
    expect(adres).toContain('?blad=szczegoly')
    expect(await hash()).toBe(przed)
    expect(await kartaStan()).toContain('poczta firmy jest wyłączona')
    // konto sklepu w podglądzie: ta sama odmowa, powód słowami
    await otworzBramki()
    expect(await kartaStan()).toBeNull()
    await a.channelConfig.updateMany({ where: { channel: 'RECZNE' }, data: { statusMode: 'CIEN' } })
    adres = await przekierowanie(wyslijLinkPonownieKarta(formularz({ zamowienie: o.id, link: link.id })))
    expect(adres).toContain('?blad=szczegoly')
    expect(await hash()).toBe(przed)
    // moduł wyłączony
    await a.channelConfig.updateMany({ where: { channel: 'RECZNE' }, data: { statusMode: 'PRACA' } })
    await wlaczModul(ORG_A, { wlaczone: false })
    adres = await przekierowanie(wyslijLinkPonownieKarta(formularz({ zamowienie: o.id, link: link.id })))
    expect(adres).toContain('?blad=szczegoly')
    expect(await hash()).toBe(przed)
    expect(await kartaStan()).toContain('moduł produktów cyfrowych jest wyłączony')
    // link już nie działa (limit wykorzystany): nowy od razu, a mail wyjdzie po włączeniu
    await a.digitalDelivery.update({ where: { id: link.id }, data: { downloads: 5 } })
    adres = await przekierowanie(wyslijLinkPonownieKarta(formularz({ zamowienie: o.id, link: link.id })))
    expect(adres).toBe(`/zamowienia/${o.id}?info=cyfrowe.nowy-link-czeka#pliki-klienta`)
    expect(await hash()).not.toBe(przed)
    expect(await a.digitalDelivery.findUniqueOrThrow({ where: { id: link.id } })).toMatchObject({ downloads: 0, sentAt: null })
    // po włączeniu modułu bramki otwarte: karta obiecuje mail w ciągu kilku minut
    await wlaczModul(ORG_A)
    expect(await kartaStan()).toBeNull()
  })

  it('odmowa przy zamkniętej bramce niesie powód słowami: co włączyć i że obecny link działa', async () => {
    const { zamowienie: o, link } = await zamowienieZLinkiem(a, ORG_A)
    const { CIASTKO_SZCZEGOLOW, odkodujSzczegoly } = await import('@/lib/karta/komunikaty-serwer')
    await otworzBramki()
    await a.mailSettings.updateMany({ data: { enabled: false } })
    ciastka.clear()
    expect(await przekierowanie(wyslijLinkPonownieKarta(formularz({ zamowienie: o.id, link: link.id })))).toContain('?blad=szczegoly')
    const tresc = odkodujSzczegoly(ciastka.get(CIASTKO_SZCZEGOLOW))?.tresc
    expect(tresc).toBe('Nowego linku nie wysłano: poczta firmy jest wyłączona (Ustawienia → Komunikacja i poczta → Poczta). Obecny link działa dalej; po włączeniu kliknij „Wyślij ponownie” jeszcze raz.')
    // konto sklepu w podglądzie
    await a.mailSettings.updateMany({ data: { enabled: true } })
    await a.channelConfig.updateMany({ where: { channel: 'RECZNE' }, data: { statusMode: 'CIEN' } })
    await przekierowanie(wyslijLinkPonownieKarta(formularz({ zamowienie: o.id, link: link.id })))
    expect(odkodujSzczegoly(ciastka.get(CIASTKO_SZCZEGOLOW))?.tresc).toContain('Nowego linku nie wysłano: konto sklepu nie jest w trybie aktywnym (Ustawienia → Sprzedaż i kanały → Kanały sprzedaży)')
  })

  it('„Wyślij ponownie”, gdy mail nie wyjdzie z powodu samego zamówienia (anulowanie odłożone, nieopłacone): działający link zostaje, odmowa z powodem', async () => {
    const { zamowienie: o, link } = await zamowienieZLinkiem(a, ORG_A)
    const { CIASTKO_SZCZEGOLOW, odkodujSzczegoly } = await import('@/lib/karta/komunikaty-serwer')
    const hash = async () => (await a.digitalDelivery.findUniqueOrThrow({ where: { id: link.id } })).tokenHash
    const przed = await hash()
    await otworzBramki()
    // anulowanie odłożone (faktura w drodze)
    await a.order.update({ where: { id: o.id }, data: { pendingAction: 'ANULUJ' } })
    ciastka.clear()
    expect(await przekierowanie(wyslijLinkPonownieKarta(formularz({ zamowienie: o.id, link: link.id })))).toContain('?blad=szczegoly')
    expect(odkodujSzczegoly(ciastka.get(CIASTKO_SZCZEGOLOW))?.tresc).toBe(
      'Nowego linku nie wysłano: zamówienie jest w trakcie anulowania. Obecny link działa dalej; gdy to się zmieni, kliknij „Wyślij ponownie” jeszcze raz.',
    )
    expect(await hash()).toBe(przed)
    // zamówienie przestało być opłacone
    await a.order.update({ where: { id: o.id }, data: { pendingAction: null, paymentState: 'UNPAID' } })
    ciastka.clear()
    expect(await przekierowanie(wyslijLinkPonownieKarta(formularz({ zamowienie: o.id, link: link.id })))).toContain('?blad=szczegoly')
    expect(odkodujSzczegoly(ciastka.get(CIASTKO_SZCZEGOLOW))?.tresc).toContain('Nowego linku nie wysłano: zamówienie nie jest opłacone.')
    expect(await hash()).toBe(przed)
    // link już nie działa (limit wykorzystany): nowy link od razu, mail wyjdzie po opłaceniu
    await a.digitalDelivery.update({ where: { id: link.id }, data: { downloads: 5 } })
    expect(await przekierowanie(wyslijLinkPonownieKarta(formularz({ zamowienie: o.id, link: link.id })))).toBe(`/zamowienia/${o.id}?info=cyfrowe.nowy-link-czeka#pliki-klienta`)
    expect(await hash()).not.toBe(przed)
    // zamówienie opłacone, bez przeszkód: zwykły nowy link
    await a.order.update({ where: { id: o.id }, data: { paymentState: 'PAID' } })
    expect(await przekierowanie(wyslijLinkPonownieKarta(formularz({ zamowienie: o.id, link: link.id })))).toBe(`/zamowienia/${o.id}?ok=cyfrowe.nowy-link#pliki-klienta`)
  })

  it('link spoza zamówienia z formularza i zamówienie anulowane: odmowa bez zmian; bez uprawnienia: odmowa', async () => {
    const { zamowienie: o, link } = await zamowienieZLinkiem(a, ORG_A)
    const inne = await zamowienie(a, (await produkt(a)).id)
    const adres = await przekierowanie(wyslijLinkPonownieKarta(formularz({ zamowienie: inne.id, link: link.id })))
    expect(adres).toContain(`/zamowienia/${inne.id}?blad=`)
    expect((await a.digitalDelivery.findUniqueOrThrow({ where: { id: link.id } })).sentAt).not.toBeNull()

    await a.order.update({ where: { id: o.id }, data: { status: 'ANULOWANE' } })
    expect(await przekierowanie(przedluzLinkKarta(formularz({ zamowienie: o.id, link: link.id })))).toContain('?blad=')

    sesja.uprawnienia = new Set(['panel.podglad', 'produkty.dodawanie'])
    await expect(wyslijLinkPonownieKarta(formularz({ zamowienie: o.id, link: link.id }))).rejects.toThrow('brak uprawnienia zamowienia.edycja_pozycji')
  })
})

describe('ustawienia modułu', () => {
  it('zapis z walidacją, „bez zmian” przy tych samych wartościach, historia zmian', async () => {
    const zle = await przekierowanie(zapiszProduktyCyfrowe(formularz({ wlaczone: 'on', waznoscDni: '0', limitPobran: '500' })))
    expect(decodeURIComponent(zle.replace(/\+/g, ' '))).toContain('Ważność linku: liczba dni od 1 do 365.')
    expect((await ustawieniaFirmy(a)).wlaczone).toBe(false)

    expect(await przekierowanie(zapiszProduktyCyfrowe(formularz({ wlaczone: 'on', waznoscDni: '14', limitPobran: '3' })))).toBe('/ustawienia/produkty-cyfrowe?zapisano=1')
    expect(await ustawieniaFirmy(a)).toEqual({ wlaczone: true, wlaczoneOd: expect.any(Date), waznoscDni: 14, limitPobran: 3, znakWodny: false })
    expect(await przekierowanie(zapiszProduktyCyfrowe(formularz({ wlaczone: 'on', waznoscDni: '14', limitPobran: '3' })))).toBe('/ustawienia/produkty-cyfrowe?zapisano=bez-zmian')
    // odznaczony włącznik nie przychodzi w formularzu = wyłączenie
    await przekierowanie(zapiszProduktyCyfrowe(formularz({ waznoscDni: '14', limitPobran: '3' })))
    expect((await ustawieniaFirmy(a)).wlaczone).toBe(false)
    expect(await a.auditLog.count({ where: { entity: 'Organization', actorId: sesja.userId } })).toBe(2)
    // inne sekcje ustawień firmy bez zmian, druga firma bez zmian
    expect((await ustawieniaFirmy(b)).waznoscDni).toBe(30)
  })

  it('data włączenia modułu: ustawiana przy przejściu wyłączony → włączony, zwykły zapis jej nie przesuwa, ponowne włączenie daje nową', async () => {
    await przekierowanie(zapiszProduktyCyfrowe(formularz({ wlaczone: 'on', waznoscDni: '14', limitPobran: '3' })))
    const od = (await ustawieniaFirmy(a)).wlaczoneOd!
    expect(od).toBeInstanceOf(Date)
    await new Promise((r) => setTimeout(r, 20))
    // zwykły zapis (zmiana ważności) przy włączonym module: data bez zmian
    expect(await przekierowanie(zapiszProduktyCyfrowe(formularz({ wlaczone: 'on', waznoscDni: '21', limitPobran: '3' })))).toBe('/ustawienia/produkty-cyfrowe?zapisano=1')
    expect(await ustawieniaFirmy(a)).toMatchObject({ waznoscDni: 21, wlaczoneOd: od })
    // wyłączenie i ponowne włączenie: nowa, późniejsza data (zamówienia z czasu wyłączenia nie dostaną linku)
    await przekierowanie(zapiszProduktyCyfrowe(formularz({ waznoscDni: '21', limitPobran: '3' })))
    expect((await ustawieniaFirmy(a)).wlaczoneOd).toBeNull()
    await new Promise((r) => setTimeout(r, 20))
    await przekierowanie(zapiszProduktyCyfrowe(formularz({ wlaczone: 'on', waznoscDni: '21', limitPobran: '3' })))
    expect((await ustawieniaFirmy(a)).wlaczoneOd!.getTime()).toBeGreaterThan(od.getTime())
  })

  it('znak wodny: zaznaczony przełącznik włącza, odznaczony (pole nie przychodzi) wyłącza; reszta ustawień bez zmian', async () => {
    expect(await przekierowanie(zapiszProduktyCyfrowe(formularz({ wlaczone: 'on', waznoscDni: '14', limitPobran: '3', znakWodny: 'on' })))).toBe('/ustawienia/produkty-cyfrowe?zapisano=1')
    expect(await ustawieniaFirmy(a)).toMatchObject({ wlaczone: true, waznoscDni: 14, limitPobran: 3, znakWodny: true })
    expect(await przekierowanie(zapiszProduktyCyfrowe(formularz({ wlaczone: 'on', waznoscDni: '14', limitPobran: '3' })))).toBe('/ustawienia/produkty-cyfrowe?zapisano=1')
    expect(await ustawieniaFirmy(a)).toMatchObject({ wlaczone: true, waznoscDni: 14, limitPobran: 3, znakWodny: false })
    // przełącznik da się zapisać także przy wyłączonej wysyłce plików
    await przekierowanie(zapiszProduktyCyfrowe(formularz({ waznoscDni: '14', limitPobran: '3', znakWodny: 'on' })))
    expect(await ustawieniaFirmy(a)).toMatchObject({ wlaczone: false, znakWodny: true })
    expect((await ustawieniaFirmy(b)).znakWodny).toBe(false)
  })

  it('wyłączenie znaku zamyka otwarte alerty „bez znaku wodnego” tylko tej firmy; po ponownym włączeniu nieudane oznaczenie daje nowy alert', async () => {
    const { pobierzPlik, resetujLimitPobran } = await import('@/lib/cyfrowe/pobranie')
    const { ALERT_ZNAK_WODNY } = await import('@/lib/cyfrowe/dostarczenia')
    const { BladZnaku } = await import('@/lib/cyfrowe/znak-wodny')
    resetujLimitPobran()
    const zA = await zamowienieZLinkiem(a, ORG_A)
    const zB = await zamowienieZLinkiem(b, ORG_B)
    await wlaczModul(ORG_A, { znakWodny: true })
    await wlaczModul(ORG_B, { znakWodny: true })
    const nieDaSie = async (): Promise<Buffer> => {
      throw new BladZnaku('zaszyfrowany')
    }
    const deps = { sys: () => sys, orgDb: (id: string) => (id === ORG_A ? a : b), now: T, env: ENV, log: () => {}, stempluj: nieDaSie }
    const pobierz = async (db: PrismaClient, z: Awaited<ReturnType<typeof zamowienieZLinkiem>>) => {
      const [zasob] = await listaProduktu(db, z.produkt.id)
      const w = await pobierzPlik(z.link.token, zasob!.id, deps)
      expect(w.ok).toBe(true)
    }
    await pobierz(a, zA)
    await pobierz(b, zB)
    const otwarte = (db: PrismaClient) => db.alert.count({ where: { kind: ALERT_ZNAK_WODNY, closedAt: null } })
    expect(await otwarte(a)).toBe(1)
    expect(await otwarte(b)).toBe(1)

    // firma A wyłącza znak (pole przełącznika nie przychodzi): jej alert zamknięty, bez klucza deduplikacji; firmy B zostaje
    expect(await przekierowanie(zapiszProduktyCyfrowe(formularz({ wlaczone: 'on', waznoscDni: '30', limitPobran: '5' })))).toBe('/ustawienia/produkty-cyfrowe?zapisano=1')
    expect(await otwarte(a)).toBe(0)
    expect(await a.alert.findFirstOrThrow({ where: { kind: ALERT_ZNAK_WODNY } })).toMatchObject({ closedAt: expect.any(Date), dedupeKey: null })
    expect(await otwarte(b)).toBe(1)

    // zapis bez zmiany znaku (już wyłączony) niczego w alertach nie rusza
    expect(await przekierowanie(zapiszProduktyCyfrowe(formularz({ wlaczone: 'on', waznoscDni: '21', limitPobran: '5' })))).toBe('/ustawienia/produkty-cyfrowe?zapisano=1')
    expect(await a.alert.count({ where: { kind: ALERT_ZNAK_WODNY } })).toBe(1)

    // ponowne włączenie: kolejne nieudane oznaczenie tego samego pliku zakłada nowy alert
    await przekierowanie(zapiszProduktyCyfrowe(formularz({ wlaczone: 'on', waznoscDni: '21', limitPobran: '5', znakWodny: 'on' })))
    await pobierz(a, zA)
    expect(await otwarte(a)).toBe(1)
    expect(await a.alert.count({ where: { kind: ALERT_ZNAK_WODNY } })).toBe(2)
  })

  it('bez uprawnienia do ustawień: odmowa', async () => {
    sesja.uprawnienia = new Set(['panel.podglad', 'produkty.dodawanie'])
    await expect(zapiszProduktyCyfrowe(formularz({ wlaczone: 'on' }))).rejects.toThrow('brak uprawnienia ustawienia')
  })
})

describe('izolacja firm', () => {
  it('firma A nie widzi ani nie zmienia plików i linków firmy B', async () => {
    const zB = await zamowienieZLinkiem(b, ORG_B)
    const zasobB = (await listaProduktu(b, zB.produkt.id))[0]!
    // sesja firmy A
    expect(await listaProduktu(a, zB.produkt.id)).toEqual([])
    expect(await akcjaPlikow(START, formularz({ produkt: zB.produkt.id, co: 'usun', zasob: zasobB.id }))).toMatchObject({ ok: false })
    expect(await akcjaPlikow(START, formularz({ produkt: zB.produkt.id, co: 'link', nazwa: 'Obce', adres: 'https://przyklad.test/x' }))).toMatchObject({ ok: false })
    const adres = await przekierowanie(wyslijLinkPonownieKarta(formularz({ zamowienie: zB.zamowienie.id, link: zB.link.id })))
    expect(adres).toContain('?blad=')
    expect(await przekierowanie(przedluzLinkKarta(formularz({ zamowienie: zB.zamowienie.id, link: zB.link.id })))).toContain('?blad=')
    expect((await cyfroweKarty(a, { ...zB.zamowienie, pendingAction: null }, 'PRACA', { env: ENV })).linki).toEqual([])
    // u B nic się nie zmieniło
    expect((await listaProduktu(b, zB.produkt.id)).map((z) => z.id)).toEqual([zasobB.id])
    const d = await b.digitalDelivery.findUniqueOrThrow({ where: { id: zB.link.id } })
    expect(d.sentAt).not.toBeNull()
    expect(d.expiresAt.getTime()).toBe(zB.link.expiresAt.getTime())
  })
})
