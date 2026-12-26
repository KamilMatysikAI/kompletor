// Ustawienia → Pliki do druku, logo i tło rodzaju z szablonu przez publiczne drogi panelu: trasa wgrywania
// /api/wgraj/rodzaj-obraz (uprawnienie `ustawienia`, rodzaj innej firmy, nie-obraz, za duży plik przed wczytaniem
// i po), akcja „Odepnij”, trasa miniatury GET /api/produkty/pliki-druku/rodzaj-obraz (nagłówki, innej firmy = 404,
// bez uprawnienia = 404), zapis listy rodzajów z formularza bez ruszania logo i `brakiObrazowRodzajow` dla ekranu.
// Sesja z atrapy kontekstu panelu, dane fikcyjne.
import type { PrismaClient } from '@prisma/client'
import sharp from 'sharp'
import { NextRequest } from 'next/server'
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ORG_A, ORG_B, testDb, testSystemDb, truncateAll } from './db'

const sesja: { db: PrismaClient | null; org: string; uprawnienia: Set<string> | null; userId: string } = { db: null, org: ORG_A, uprawnienia: new Set(), userId: 'osoba-testowa' }

vi.mock('server-only', () => ({}))
vi.mock('next/headers', () => ({ cookies: async () => ({ get: () => undefined, set: () => {} }), headers: async () => new Headers() }))
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }))
const kontekst = () => ({ db: sesja.db, permissions: sesja.uprawnienia, user: { id: sesja.userId }, organization: { organizationId: sesja.org } })
vi.mock('@/lib/panel/kontekst', () => ({
  requireSession: async () => kontekst(),
  requirePermission: async (p: string) => {
    if (!sesja.uprawnienia?.has(p)) throw new Error(`brak uprawnienia ${p}`)
    return kontekst()
  },
}))
vi.mock('@/lib/stanowisko/sesja-api', () => ({
  requirePermissionApi: async (p: string) => {
    if (!sesja.uprawnienia) return Response.json({ error: 'Wymagane logowanie' }, { status: 401 })
    return sesja.uprawnienia.has('panel.podglad') && sesja.uprawnienia.has(p) ? kontekst() : Response.json({ error: 'Nie znaleziono' }, { status: 404 })
  },
}))

const { POST } = await import('@/app/api/wgraj/[cel]/route')
const { GET } = await import('@/app/api/produkty/pliki-druku/rodzaj-obraz/route')
const { akcjaObrazuRodzaju } = await import('@/app/(panel)/ustawienia/pliki-druku/obrazy-akcje')
const { zapiszRodzajeAkcja } = await import('@/app/(panel)/ustawienia/pliki-druku/akcje')
const { listaRodzajow, MSG_BRAK_RODZAJU, zapiszRodzaje } = await import('@/lib/produkty/pliki-druku')
const { brakiObrazowRodzajow, MSG_NIE_SZABLON, OBRAZ_RODZAJU_POLICY } = await import('@/lib/produkty/pliki-druku-obrazy')
const { ustawObiektyS3DoTestow } = await import('@/lib/files/magazyn')

const a = testDb()
const b = testDb({ organizationId: ORG_B })
const sys = testSystemDb()
const USER = 'osoba-testowa'

afterAll(async () => {
  await a.$disconnect()
  await b.$disconnect()
})
beforeEach(async () => {
  await truncateAll()
  vi.stubEnv('MAGAZYN_PLIKOW', 'baza')
  Object.assign(sesja, { db: a, org: ORG_A, uprawnienia: new Set(['panel.podglad', 'ustawienia']) })
})
afterEach(() => {
  vi.unstubAllEnvs()
})

const png = (w = 40, h = 20) => sharp({ create: { width: w, height: h, channels: 4, background: { r: 120, g: 180, b: 90, alpha: 1 } } }).png().toBuffer()
const jpg = (w = 40, h = 20) => sharp({ create: { width: w, height: h, channels: 3, background: { r: 250, g: 245, b: 230 } } }).jpeg({ quality: 80 }).toBuffer()
const plik = (bytes: Buffer, nazwa: string, typ = 'image/png') => new File([new Uint8Array(bytes)], nazwa, { type: typ })

async function rodzajSzablonu(db: PrismaClient, name = 'Etykieta zestawu') {
  await zapiszRodzaje(db, [{ id: null, name, defaultCopies: 1, role: null, widthMm: 76, heightMm: 51, source: 'SZABLON', templateLook: 'KOLOROWY' }], USER)
  return (await listaRodzajow(db)).find((k) => k.name === name)!
}

/** Formularz jak z przeglądarki: multipart z długością w nagłówku, na trasę /api/wgraj/rodzaj-obraz. */
async function przezTrase(pola: Record<string, string | File>, o: { dlugosc?: number } = {}) {
  const f = new FormData()
  for (const [k, v] of Object.entries(pola)) f.set(k, v)
  const tresc = new Response(f)
  const ct = tresc.headers.get('content-type')!
  const body = await tresc.arrayBuffer()
  const req = new Request('http://panel.test/api/wgraj/rodzaj-obraz', {
    method: 'POST',
    body,
    headers: { 'sec-fetch-site': 'same-origin', accept: 'application/json', 'content-type': ct, 'content-length': String(o.dlugosc ?? body.byteLength) },
  })
  return POST(req as never, { params: Promise.resolve({ cel: 'rodzaj-obraz' }) })
}
const miniatura = (rodzaj: string, k: string) => GET(new NextRequest(`http://panel.test/api/produkty/pliki-druku/rodzaj-obraz?rodzaj=${rodzaj}&k=${k}`))

describe('wgranie logo i tła rodzaju trasą /api/wgraj/rodzaj-obraz', () => {
  it('PNG jako logo i JPG jako tło: zapis, miniatura z nagłówkami bez publicznego cache; podmiana zgłasza archiwum', async () => {
    const k = await rodzajSzablonu(a)
    const logo = await png()
    const r = await przezTrase({ rodzaj: k.id, ktory: 'logo', plik: plik(logo, 'logo.png') })
    expect(r.status).toBe(200)
    expect(await r.json()).toMatchObject({ stan: { ok: true, ma: true, rodzaj: k.id, ktory: 'logo', komunikat: expect.stringContaining('Logo zapisane') } })
    const t = await przezTrase({ rodzaj: k.id, ktory: 'tlo', plik: plik(await jpg(), 'tlo.jpg', 'image/jpeg') })
    expect(await t.json()).toMatchObject({ stan: { ok: true, ma: true, ktory: 'tlo' } })

    const m = await miniatura(k.id, 'logo')
    expect(m.status).toBe(200)
    expect(m.headers.get('content-type')).toBe('image/png')
    expect(m.headers.get('x-content-type-options')).toBe('nosniff')
    expect(m.headers.get('cache-control')).toBe('private, no-store')
    expect(Buffer.from(await m.arrayBuffer()).equals(logo)).toBe(true)
    expect((await miniatura(k.id, 'tlo')).headers.get('content-type')).toBe('image/jpeg')

    const drugi = await przezTrase({ rodzaj: k.id, ktory: 'logo', plik: plik(await png(30, 30), 'nowe.png') })
    expect(await drugi.json()).toMatchObject({ stan: { ok: true, komunikat: expect.stringContaining('archiwum') } })
  })

  it('bez uprawnienia `ustawienia` trasa = 404, bez sesji = 401; nic nie zapisane', async () => {
    const k = await rodzajSzablonu(a)
    sesja.uprawnienia = new Set(['panel.podglad', 'produkty.dodawanie'])
    expect((await przezTrase({ rodzaj: k.id, ktory: 'logo', plik: plik(await png(), 'logo.png') })).status).toBe(404)
    sesja.uprawnienia = null
    expect((await przezTrase({ rodzaj: k.id, ktory: 'logo', plik: plik(await png(), 'logo.png') })).status).toBe(401)
    expect((await listaRodzajow(a))[0]!.templateLogoKey).toBeNull()
  })

  it('rodzaj innej firmy = „nie ma rodzaju”, rodzaj gotowego PDF = odmowa; w obu nic nie zapisane', async () => {
    const obcy = await rodzajSzablonu(b, 'Obca etykieta')
    const r = await przezTrase({ rodzaj: obcy.id, ktory: 'logo', plik: plik(await png(), 'logo.png') })
    expect(await r.json()).toMatchObject({ stan: { ok: false, komunikat: MSG_BRAK_RODZAJU } })
    expect((await listaRodzajow(b))[0]!.templateLogoKey).toBeNull()

    await zapiszRodzaje(a, [{ id: null, name: 'Instrukcja', defaultCopies: 1, role: null, widthMm: null, heightMm: null, source: 'PLIK' }], USER)
    const instr = (await listaRodzajow(a))[0]!
    expect(await (await przezTrase({ rodzaj: instr.id, ktory: 'tlo', plik: plik(await png(), 'tlo.png') })).json()).toMatchObject({ stan: { ok: false, komunikat: MSG_NIE_SZABLON } })
  })

  it('nie-obraz (PDF, SVG z nazwą .png) i brak pliku = komunikat przy logo/tle; zły „ktory” = odmowa', async () => {
    const k = await rodzajSzablonu(a)
    const pdf = Buffer.from('%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF')
    const r1 = await (await przezTrase({ rodzaj: k.id, ktory: 'logo', plik: plik(pdf, 'logo.png') })).json()
    expect(r1).toMatchObject({ stan: { ok: false, komunikat: expect.stringMatching(/^Logo: /) } })
    const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>')
    const r2 = await (await przezTrase({ rodzaj: k.id, ktory: 'tlo', plik: plik(svg, 'tlo.png') })).json()
    expect(r2).toMatchObject({ stan: { ok: false, komunikat: expect.stringMatching(/^Tło: /) } })
    expect(await (await przezTrase({ rodzaj: k.id, ktory: 'logo' })).json()).toMatchObject({ stan: { ok: false, komunikat: expect.stringContaining('wybierz plik') } })
    expect(await (await przezTrase({ rodzaj: k.id, ktory: 'stopka', plik: plik(await png(), 'x.png') })).json()).toMatchObject({ stan: { ok: false } })
    expect((await listaRodzajow(a))[0]).toMatchObject({ templateLogoKey: null, templateBackgroundKey: null })
  })

  it('za duży: długość treści ponad limit = 413 przed wczytaniem; plik ponad 2 MB w limicie treści = odmowa osłony', async () => {
    const k = await rodzajSzablonu(a)
    const male = await przezTrase({ rodzaj: k.id, ktory: 'logo', plik: plik(await png(), 'logo.png') }, { dlugosc: OBRAZ_RODZAJU_POLICY.maxBytes + 2 * 1024 * 1024 })
    expect(male.status).toBe(413)
    const duzy = Buffer.concat([await png(), Buffer.alloc(OBRAZ_RODZAJU_POLICY.maxBytes + 10)])
    const r = await (await przezTrase({ rodzaj: k.id, ktory: 'logo', plik: plik(duzy, 'logo.png') })).json()
    expect(r).toMatchObject({ stan: { ok: false, komunikat: expect.stringContaining('za duży') } })
    expect((await listaRodzajow(a))[0]!.templateLogoKey).toBeNull()
  })
})

describe('miniatura, odpięcie, zapis listy i braki', () => {
  it('miniatura: rodzaj innej firmy = 404, bez uprawnienia = 404, brak pliku = 404, złe parametry = 404', async () => {
    sesja.db = b
    sesja.org = ORG_B
    const obcy = await rodzajSzablonu(b, 'Obca etykieta')
    expect((await przezTrase({ rodzaj: obcy.id, ktory: 'logo', plik: plik(await png(), 'logo.png') })).status).toBe(200)
    expect((await miniatura(obcy.id, 'logo')).status).toBe(200)
    sesja.db = a
    sesja.org = ORG_A
    expect((await miniatura(obcy.id, 'logo')).status).toBe(404)
    const k = await rodzajSzablonu(a)
    expect((await miniatura(k.id, 'logo')).status).toBe(404)
    expect((await miniatura(k.id, 'stopka')).status).toBe(404)
    expect((await miniatura('../x', 'logo')).status).toBe(404)
    await przezTrase({ rodzaj: k.id, ktory: 'logo', plik: plik(await png(), 'logo.png') })
    sesja.uprawnienia = new Set(['panel.podglad', 'produkty.dodawanie'])
    expect((await miniatura(k.id, 'logo')).status).toBe(404)
  })

  it('„Odepnij” akcją: plik odpięty, drugi raz bez zmian; bez uprawnienia odmowa', async () => {
    const k = await rodzajSzablonu(a)
    await przezTrase({ rodzaj: k.id, ktory: 'logo', plik: plik(await png(), 'logo.png') })
    const f = () => {
      const d = new FormData()
      d.set('co', 'odepnij')
      d.set('rodzaj', k.id)
      d.set('ktory', 'logo')
      return d
    }
    expect(await akcjaObrazuRodzaju({ ok: false, komunikat: null }, f())).toMatchObject({ ok: true, ma: false, komunikat: expect.stringContaining('odpięte') })
    expect((await listaRodzajow(a))[0]!.templateLogoKey).toBeNull()
    expect(await akcjaObrazuRodzaju({ ok: false, komunikat: null }, f())).toMatchObject({ ok: true, ma: false, komunikat: expect.stringContaining('nie ma już') })
    sesja.uprawnienia = new Set(['panel.podglad'])
    await expect(akcjaObrazuRodzaju({ ok: false, komunikat: null }, f())).rejects.toThrow('brak uprawnienia ustawienia')
  })

  it('zapis listy rodzajów z formularza (z polami wyglądu) nie rusza logo ani tła', async () => {
    const k = await rodzajSzablonu(a)
    await przezTrase({ rodzaj: k.id, ktory: 'logo', plik: plik(await png(), 'logo.png') })
    await przezTrase({ rodzaj: k.id, ktory: 'tlo', plik: plik(await jpg(), 'tlo.jpg', 'image/jpeg') })
    const przed = (await listaRodzajow(a))[0]!
    const f = new FormData()
    const pola: [string, string][] = [
      ['rodzaj-id', k.id],
      ['rodzaj-nazwa', 'Etykieta zestawu'],
      ['rodzaj-kopie', '2'],
      ['rodzaj-rola', ''],
      ['rodzaj-szerokosc', '76'],
      ['rodzaj-wysokosc', '51'],
      ['rodzaj-zrodlo', 'SZABLON'],
      ['rodzaj-stopka', 'Stopka'],
      ['rodzaj-podpis-daty', 'Najlepiej spożyć przed'],
      ['rodzaj-partia', 'nie'],
      ['rodzaj-format-daty', 'DZIEN'],
      ['rodzaj-wyglad', 'KOLOROWY'],
      ['rodzaj-napis', 'W tym pudełku'],
      ['rodzaj-kolor-akcentu', '#bfd15c'],
      ['rodzaj-kolor-tla', ''],
      ['rodzaj-wolne-z-prawej', '12,5'],
      ['rodzaj-kolory-krokow', '#AABBCC,#112233'],
    ]
    for (const [n, v] of pola) f.append(n, v)
    const r = await zapiszRodzajeAkcja({}, f)
    expect(r).toMatchObject({ ok: true })
    const po = (await listaRodzajow(a))[0]!
    expect(po).toMatchObject({
      templateLogoKey: przed.templateLogoKey,
      templateLogoHash: przed.templateLogoHash,
      templateBackgroundKey: przed.templateBackgroundKey,
      templateBackgroundHash: przed.templateBackgroundHash,
      templateOverline: 'W tym pudełku',
      templateAccentColor: '#BFD15C',
      templateBackgroundColor: null,
      templateStepColors: ['#AABBCC', '#112233'],
    })
    expect(Number(po.templateRightFreeMm)).toBe(12.5)
    expect(r.rodzaje?.[0]).toMatchObject({ maLogo: true, maTlo: true })
  })

  it('brakiObrazowRodzajow: podmienione bajty logo w magazynie = „logo” przy rodzaju; rodzaj bez plików pominięty', async () => {
    const k = await rodzajSzablonu(a)
    // zapis listy podmienia całą listę: drugi rodzaj obok pierwszego
    await zapiszRodzaje(a, [{ id: k.id, name: k.name, defaultCopies: 1, role: null, widthMm: 76, heightMm: 51 }, { id: null, name: 'Bez plików', defaultCopies: 1, role: null, widthMm: 76, heightMm: 51, source: 'SZABLON' }], USER)
    await przezTrase({ rodzaj: k.id, ktory: 'logo', plik: plik(await png(), 'logo.png') })
    expect(await brakiObrazowRodzajow(a)).toEqual({ braki: {}, nieSprawdzone: [] })
    const klucz = (await listaRodzajow(a)).find((x) => x.id === k.id)!.templateLogoKey!
    await sys.storedFile.update({ where: { organizationId_key: { organizationId: ORG_A, key: klucz } }, data: { data: await png(41, 20) } })
    expect(await brakiObrazowRodzajow(a)).toEqual({ braki: { [k.id]: ['logo'] }, nieSprawdzone: [] })
  })

  it('awaria magazynu S3 przy sprawdzaniu logo nie blokuje ekranu ustawień: rodzaj w „nieSprawdzone”, strona się renderuje (D3)', async () => {
    const pliki = new Map<string, Buffer>()
    let awaria = false
    ustawObiektyS3DoTestow({
      put: async (klucz, bajty) => void pliki.set(klucz, bajty),
      get: async (klucz) => {
        if (awaria) throw new Error('S3: przekroczony czas odpowiedzi')
        return pliki.get(klucz) ?? null
      },
      delete: async (klucz) => void pliki.delete(klucz),
    })
    try {
      vi.stubEnv('MAGAZYN_PLIKOW', 's3')
      const k = await rodzajSzablonu(a)
      expect((await przezTrase({ rodzaj: k.id, ktory: 'logo', plik: plik(await png(), 'logo.png') })).status).toBe(200)
      expect(await brakiObrazowRodzajow(a)).toEqual({ braki: {}, nieSprawdzone: [] })
      awaria = true
      const blad = vi.spyOn(console, 'error').mockImplementation(() => {})
      expect(await brakiObrazowRodzajow(a)).toEqual({ braki: {}, nieSprawdzone: [k.id] })
      // ekran: strona ustawień nie rzuca, formularz dostaje listę niesprawdzonych rodzajów
      const { default: PlikiDoDruku } = await import('@/app/(panel)/ustawienia/pliki-druku/page')
      const el = (await PlikiDoDruku()) as { props: { children: Array<{ props: Record<string, unknown> }> } }
      const formularz = el.props.children.find((c) => c?.props && 'nieSprawdzone' in c.props)
      expect(formularz?.props.nieSprawdzone).toEqual([k.id])
      expect(blad).toHaveBeenCalled()
      blad.mockRestore()
    } finally {
      ustawObiektyS3DoTestow(null)
    }
  })
})
