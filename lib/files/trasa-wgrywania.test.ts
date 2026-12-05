// Trasa wgrywania plików: bramki przed odczytem treści, limit liczony strumieniem, osłona uploadu w środku,
// przekierowanie akcji. Plus bramka stała: każdy formularz z polem pliku w app/ wysyła na trasę, nie akcją serwera.
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { createServer } from 'node:http'
import { join, relative, sep } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { _licznikWgrywanCyfrowych, BEZCZYNNOSC_MS, CALY_ODCZYT_MS, czytajTrescZLimitem, MAX_ROWNOLEGLYCH, MAX_ROWNOLEGLYCH_CYFROWYCH, NODE_REQUEST_TIMEOUT_MS, obsluzWgrywanie, TrescZaDuza, TrescZaWolna, type CelWgrywania } from './trasa-wgrywania'
import { CYFROWY_MAX_BYTES_S3, IMAGE_POLICY, PANEL_BODY_LIMIT_BYTES, readUploads, UPLOAD_ROUTE_MAX_BYTES, UPLOAD_ROUTE_MAX_BYTES_CYFROWE } from './upload-guard'

const ENV = { NODE_ENV: 'test' }
const URL_TRASY = 'http://panel.test/api/wgraj/test'

/** PNG z IHDR 10×10 (osłona czyta tylko nagłówek). */
function png(): Uint8Array<ArrayBuffer> {
  const b = new Uint8Array(40)
  b.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13], 0)
  b.set([...'IHDR'].map((c) => c.charCodeAt(0)), 12)
  new DataView(b.buffer).setUint32(16, 10)
  new DataView(b.buffer).setUint32(20, 10)
  return b
}

/** Treść multipart z FormData (jak z przeglądarki) i jej nagłówki. */
async function multipart(fd: FormData): Promise<{ body: Uint8Array<ArrayBuffer>; ct: string }> {
  const r = new Request('http://x/', { method: 'POST', body: fd })
  return { body: new Uint8Array(await r.arrayBuffer()), ct: r.headers.get('content-type')! }
}

/** Strumień liczący, ile bajtów z niego przeczytano. */
function strumien(bajtow: number, kawalek = 64 * 1024) {
  const licznik = { przeczytane: 0 }
  let zostalo = bajtow
  const s = new ReadableStream<Uint8Array>({
    pull(c) {
      if (zostalo <= 0) return c.close()
      const n = Math.min(kawalek, zostalo)
      zostalo -= n
      licznik.przeczytane += n
      c.enqueue(new Uint8Array(n))
    },
  }, { highWaterMark: 0 }) // bez czytania z wyprzedzeniem: licznik pokazuje, co pobrał kod trasy
  return { s, licznik }
}

function zadanie(body: BodyInit | ReadableStream<Uint8Array> | null, h: Record<string, string>): Request {
  return new Request(URL_TRASY, { method: 'POST', body, headers: { 'sec-fetch-site': 'same-origin', accept: 'application/json', ...h }, duplex: 'half' } as RequestInit)
}

function cel(o: Partial<CelWgrywania> = {}): CelWgrywania {
  return { maxBajtow: 1024 * 1024, sprawdzDostep: async () => null, wykonaj: async () => ({ ok: true }), ...o }
}

afterEach(() => vi.restoreAllMocks())

describe('trasa wgrywania: bramki przed odczytem treści', () => {
  it('żądanie z obcej strony = 403, bez sprawdzania sesji i bez czytania treści', async () => {
    const { s, licznik } = strumien(10)
    const dostep = vi.fn(async () => null)
    const r = await obsluzWgrywanie(zadanie(s, { 'sec-fetch-site': 'cross-site', 'content-length': '10' }), cel({ sprawdzDostep: dostep }), ENV)
    expect(r.status).toBe(403)
    expect(dostep).not.toHaveBeenCalled()
    expect(licznik.przeczytane).toBe(0)
  })

  it('Content-Length ponad limit celu = 413 przed sesją; brak długości = 411', async () => {
    const dostep = vi.fn(async () => null)
    const { s, licznik } = strumien(10)
    const r = await obsluzWgrywanie(zadanie(s, { 'content-length': String(2 * 1024 * 1024) }), cel({ sprawdzDostep: dostep }), ENV)
    expect(r.status).toBe(413)
    expect(await r.json()).toMatchObject({ blad: expect.stringContaining('w kilku turach') })
    expect(dostep).not.toHaveBeenCalled()
    expect(licznik.przeczytane).toBe(0)
    const bez = await obsluzWgrywanie(zadanie(strumien(10).s, {}), cel({ sprawdzDostep: dostep }), ENV)
    expect(bez.status).toBe(411)
  })

  it('bez sesji (podrobione ciasteczko): odmowa z `sprawdzDostep`, treść nieczytana', async () => {
    const { s, licznik } = strumien(512 * 1024)
    const wykonaj = vi.fn()
    const r = await obsluzWgrywanie(zadanie(s, { 'content-length': String(512 * 1024) }), cel({ sprawdzDostep: async () => Response.json({ error: 'Wymagane logowanie' }, { status: 401 }), wykonaj }), ENV)
    expect(r.status).toBe(401)
    expect(wykonaj).not.toHaveBeenCalled()
    expect(licznik.przeczytane).toBe(0)
  })

  it('zaniżony Content-Length: odczyt przerwany tuż po limicie, 413', async () => {
    const { s, licznik } = strumien(50 * 1024 * 1024)
    const wykonaj = vi.fn()
    const r = await obsluzWgrywanie(zadanie(s, { 'content-length': '100' }), cel({ wykonaj }), ENV)
    expect(r.status).toBe(413)
    expect(wykonaj).not.toHaveBeenCalled()
    expect(licznik.przeczytane).toBeLessThanOrEqual(1024 * 1024 + 128 * 1024)
  })

  /** Formularz z plikiem danego rozmiaru: treść ponad PANEL_BODY_LIMIT_BYTES = duże wgrywanie. */
  async function formularz(bajtow: number) {
    const fd = new FormData()
    fd.set('a', '1')
    if (bajtow) fd.set('plik', new File([new Uint8Array(bajtow)], 'p.bin'))
    return multipart(fd)
  }

  it(`duże wgrywania: najwyżej ${MAX_ROWNOLEGLYCH} naraz w procesie, kolejne = 503; licznik wraca po zakończeniu`, async () => {
    const zwolnij: Array<() => void> = []
    const wolny = (firma: string) => cel({ maxBajtow: 8 * 1024 * 1024, sprawdzDostep: async () => ({ firma }), wykonaj: () => new Promise((res) => zwolnij.push(() => res({ ok: true }))) })
    const { body, ct } = await formularz(PANEL_BODY_LIMIT_BYTES + 1024)
    const wyslij = (firma: string) => obsluzWgrywanie(zadanie(body, { 'content-type': ct, 'content-length': String(body.byteLength) }), wolny(firma), ENV)
    const trwajace = Array.from({ length: MAX_ROWNOLEGLYCH }, (_, i) => wyslij(`f${i}`))
    await vi.waitFor(() => expect(zwolnij.length).toBe(MAX_ROWNOLEGLYCH))
    const nadmiar = await wyslij('inna')
    expect(nadmiar.status).toBe(503)
    zwolnij.forEach((f) => f())
    expect((await Promise.all(trwajace)).map((r) => r.status)).toEqual(Array(MAX_ROWNOLEGLYCH).fill(200))
    const potem = wyslij('inna')
    await vi.waitFor(() => expect(zwolnij.length).toBe(MAX_ROWNOLEGLYCH + 1))
    zwolnij.at(-1)!()
    expect((await potem).status).toBe(200)
  })

  it('jedno duże wgrywanie naraz na firmę; inna firma w tym czasie przechodzi', async () => {
    const zwolnij: Array<() => void> = []
    const wolny = (firma: string) => cel({ maxBajtow: 8 * 1024 * 1024, sprawdzDostep: async () => ({ firma }), wykonaj: () => new Promise((res) => zwolnij.push(() => res({ ok: true }))) })
    const { body, ct } = await formularz(PANEL_BODY_LIMIT_BYTES + 1024)
    const wyslij = (firma: string) => obsluzWgrywanie(zadanie(body, { 'content-type': ct, 'content-length': String(body.byteLength) }), wolny(firma), ENV)
    const pierwsze = wyslij('A')
    await vi.waitFor(() => expect(zwolnij.length).toBe(1))
    expect((await wyslij('A')).status).toBe(503)
    const innaFirma = wyslij('B')
    await vi.waitFor(() => expect(zwolnij.length).toBe(2))
    zwolnij.forEach((f) => f())
    expect((await pierwsze).status).toBe(200)
    expect((await innaFirma).status).toBe(200)
  })

  it('przy zajętych wszystkich miejscach formularz bez pliku i z małym plikiem przechodzi', async () => {
    const zwolnij: Array<() => void> = []
    const wolny = cel({ maxBajtow: 8 * 1024 * 1024, sprawdzDostep: async () => ({ firma: 'A' }), wykonaj: () => new Promise((res) => zwolnij.push(() => res({ ok: true }))) })
    const duzy = await formularz(PANEL_BODY_LIMIT_BYTES + 1024)
    const trwajace = Array.from({ length: MAX_ROWNOLEGLYCH }, () =>
      obsluzWgrywanie(zadanie(duzy.body, { 'content-type': duzy.ct, 'content-length': String(duzy.body.byteLength) }), { ...wolny, sprawdzDostep: async () => ({ firma: String(Math.random()) }) }, ENV),
    )
    await vi.waitFor(() => expect(zwolnij.length).toBe(MAX_ROWNOLEGLYCH))
    const szybki = cel({ maxBajtow: 8 * 1024 * 1024, sprawdzDostep: async () => ({ firma: 'A' }) })
    for (const bajtow of [0, 1024]) {
      const { body, ct } = await formularz(bajtow)
      const r = await obsluzWgrywanie(zadanie(body, { 'content-type': ct, 'content-length': String(body.byteLength) }), szybki, ENV)
      expect(r.status).toBe(200)
    }
    zwolnij.forEach((f) => f())
    await Promise.all(trwajace)
  })

  it('małe żądanie (deklarowane do 2 MB) nie przeczyta więcej niż PANEL_BODY_LIMIT_BYTES, nawet przy dużym limicie celu', async () => {
    const { s, licznik } = strumien(10 * 1024 * 1024)
    const r = await obsluzWgrywanie(zadanie(s, { 'content-length': '100' }), cel({ maxBajtow: 64 * 1024 * 1024 }), ENV)
    expect(r.status).toBe(413)
    expect(licznik.przeczytane).toBeLessThanOrEqual(PANEL_BODY_LIMIT_BYTES + 128 * 1024)
  })

  it('wolny klient: po przerwie bez danych odczyt przerwany (408), miejsce zwolnione', async () => {
    await expect(czytajTrescZLimitem(new ReadableStream<Uint8Array>({ pull: () => new Promise(() => {}) }), 1000, { bezczynnoscMs: 30, calyMs: 10_000 })).rejects.toBeInstanceOf(TrescZaWolna)
    // kapie po bajcie: przerwa krótsza niż limit bezczynności, ale cały odczyt ponad limit całkowity
    let anulowany = false
    const kapie = new ReadableStream<Uint8Array>({
      pull: (c) => new Promise<void>((res) => setTimeout(() => res(anulowany ? undefined : c.enqueue(new Uint8Array(1))), 10)),
      cancel: () => {
        anulowany = true
      },
    }, { highWaterMark: 0 })
    await expect(czytajTrescZLimitem(kapie, 1_000_000, { bezczynnoscMs: 1000, calyMs: 80 })).rejects.toBeInstanceOf(TrescZaWolna)
  })

  it('limit całego odczytu mieści komplet zdjęć na łączu 2 Mb/s z narzutem i kończy się przed requestTimeout Node', () => {
    const sekundyPrzy2Mbps = (UPLOAD_ROUTE_MAX_BYTES * 8 * 1.05) / 2_000_000
    expect(CALY_ODCZYT_MS / 1000).toBeGreaterThan(sekundyPrzy2Mbps)
    expect(CALY_ODCZYT_MS).toBeLessThan(NODE_REQUEST_TIMEOUT_MS)
    expect(BEZCZYNNOSC_MS).toBeLessThan(CALY_ODCZYT_MS)
    // Next nie nadpisuje requestTimeout serwera, więc obowiązuje domyślne 300 s Node
    expect(createServer().requestTimeout).toBe(NODE_REQUEST_TIMEOUT_MS)
  })

  it('czytajTrescZLimitem: dokładnie limit przechodzi, bajt więcej = TrescZaDuza', async () => {
    expect((await czytajTrescZLimitem(strumien(1000, 300).s, 1000)).byteLength).toBe(1000)
    await expect(czytajTrescZLimitem(strumien(1001, 300).s, 1000)).rejects.toBeInstanceOf(TrescZaDuza)
  })

  it('czytajTrescZLimitem z zapowiedzianą długością: jeden bufor bez sklejania, te same bajty; więcej niż zapowiedziane (do limitu) też', async () => {
    const zKawalkow = (dane: Uint8Array, kawalek: number) => {
      let o = 0
      return new ReadableStream<Uint8Array>({
        pull(c) {
          if (o >= dane.length) return c.close()
          c.enqueue(dane.slice(o, o + kawalek))
          o += kawalek
        },
      })
    }
    const dane = Uint8Array.from({ length: 1000 }, (_, i) => i % 251)
    const czas = { bezczynnoscMs: BEZCZYNNOSC_MS, calyMs: CALY_ODCZYT_MS }
    const dokladnie = await czytajTrescZLimitem(zKawalkow(dane, 300), 2000, czas, 1000)
    expect(dokladnie.byteLength).toBe(1000)
    expect(dokladnie.buffer.byteLength).toBe(1000)
    expect(Buffer.from(dokladnie).equals(Buffer.from(dane))).toBe(true)
    // klient zaniżył długość: bufor rośnie do limitu, bajty te same
    const zanizone = await czytajTrescZLimitem(zKawalkow(dane, 300), 2000, czas, 400)
    expect(Buffer.from(zanizone).equals(Buffer.from(dane))).toBe(true)
    // klient zawyżył długość: oddane tylko przeczytane bajty
    expect((await czytajTrescZLimitem(zKawalkow(dane, 300), 2000, czas, 1500)).byteLength).toBe(1000)
    await expect(czytajTrescZLimitem(zKawalkow(dane, 300), 999, czas, 900)).rejects.toBeInstanceOf(TrescZaDuza)
  })

  it(`plik produktu cyfrowego: najwyżej ${MAX_ROWNOLEGLYCH_CYFROWYCH} wgranie naraz w procesie (inna firma też czeka), zdjęcia w tym czasie przechodzą`, async () => {
    expect(MAX_ROWNOLEGLYCH_CYFROWYCH).toBe(1)
    const zwolnij: Array<() => void> = []
    const wolny = (firma: string, sufitCyfrowy?: true) =>
      cel({ maxBajtow: 8 * 1024 * 1024, ...(sufitCyfrowy ? { sufitCyfrowy } : {}), sprawdzDostep: async () => ({ firma }), wykonaj: () => new Promise((res) => zwolnij.push(() => res({ ok: true }))) })
    const { body, ct } = await formularz(PANEL_BODY_LIMIT_BYTES + 1024)
    const wyslij = (firma: string, sufitCyfrowy?: true) => obsluzWgrywanie(zadanie(body, { 'content-type': ct, 'content-length': String(body.byteLength) }), wolny(firma, sufitCyfrowy), ENV)
    const pierwsze = wyslij('A', true)
    await vi.waitFor(() => expect(zwolnij.length).toBe(1))
    expect(_licznikWgrywanCyfrowych()).toBe(1)
    expect((await wyslij('B', true)).status).toBe(503)
    // inny cel (zdjęcia) innej firmy dostaje wolne miejsce ogólne
    const zdjecia = wyslij('C')
    await vi.waitFor(() => expect(zwolnij.length).toBe(2))
    zwolnij.forEach((f) => f())
    expect((await pierwsze).status).toBe(200)
    expect((await zdjecia).status).toBe(200)
    expect(_licznikWgrywanCyfrowych()).toBe(0)
    const potem = wyslij('B', true)
    await vi.waitFor(() => expect(zwolnij.length).toBe(3))
    zwolnij.at(-1)!()
    expect((await potem).status).toBe(200)
  })
})

describe('trasa wgrywania: Basic Auth (proxy tej trasy nie obejmuje)', () => {
  const BASIC = { NODE_ENV: 'test', BASIC_AUTH_USER: 'u', BASIC_AUTH_PASSWORD: 'tajne' }
  const naglowek = (u: string, p: string) => `Basic ${Buffer.from(`${u}:${p}`).toString('base64')}`

  it('ustawione BASIC_AUTH_*: bez nagłówka i ze złym hasłem 401 z WWW-Authenticate, bez sesji i bez czytania treści', async () => {
    for (const auth of [null, naglowek('u', 'zle')]) {
      const { s, licznik } = strumien(10)
      const dostep = vi.fn(async () => null)
      const r = await obsluzWgrywanie(zadanie(s, { 'content-length': '10', ...(auth ? { authorization: auth } : {}) }), cel({ sprawdzDostep: dostep }), BASIC)
      expect(r.status).toBe(401)
      expect(r.headers.get('www-authenticate')).toMatch(/^Basic/)
      expect(dostep).not.toHaveBeenCalled()
      expect(licznik.przeczytane).toBe(0)
    }
  })

  it('dobre hasło Basic przechodzi do sesji i akcji', async () => {
    const fd = new FormData()
    fd.set('a', '1')
    const { body, ct } = await multipart(fd)
    const r = await obsluzWgrywanie(zadanie(body, { 'content-type': ct, 'content-length': String(body.byteLength), authorization: naglowek('u', 'tajne') }), cel(), BASIC)
    expect(r.status).toBe(200)
  })

  it('NODE_ENV=production bez zmiennych = 503; z BASIC_AUTH_DISABLED=1 albo poza produkcją bramki nie ma', async () => {
    const dostep = vi.fn(async () => null)
    expect((await obsluzWgrywanie(zadanie('x', { 'content-length': '1' }), cel({ sprawdzDostep: dostep }), { NODE_ENV: 'production' })).status).toBe(503)
    expect(dostep).not.toHaveBeenCalled()
    const fd = new FormData()
    fd.set('a', '1')
    const { body, ct } = await multipart(fd)
    const h = { 'content-type': ct, 'content-length': String(body.byteLength) }
    expect((await obsluzWgrywanie(zadanie(body, h), cel(), { NODE_ENV: 'production', BASIC_AUTH_DISABLED: '1' })).status).toBe(200)
    expect((await obsluzWgrywanie(zadanie(body, h), cel(), { NODE_ENV: 'development' })).status).toBe(200)
  })
})

describe('trasa wgrywania: formularz do funkcji akcji, osłona uploadu w środku', () => {
  async function wgraj(pliki: File[], o: { accept?: string; adresBledu?: (k: string) => string } = {}) {
    const fd = new FormData()
    fd.set('produkt', 'p1')
    for (const f of pliki) fd.append('zdjecia', f)
    const { body, ct } = await multipart(fd)
    const c = cel({
      maxBajtow: 2 * 1024 * 1024,
      adresBledu: o.adresBledu,
      wykonaj: async (form) => {
        const r = await readUploads(form.getAll('zdjecia'), IMAGE_POLICY, { maxFiles: 5 })
        return r.ok ? { pliki: r.files.map((f) => f.fileName), produkt: form.get('produkt') } : { blad: r.message }
      },
    })
    return obsluzWgrywanie(zadanie(body, { 'content-type': ct, 'content-length': String(body.byteLength), accept: o.accept ?? 'application/json' }), c, ENV)
  }

  it('poprawne zdjęcie: stan akcji w JSON, nazwa bez ścieżki (path traversal)', async () => {
    const r = await wgraj([new File([png()], '../../etc/passwd.png', { type: 'image/png' })])
    expect(r.status).toBe(200)
    expect(await r.json()).toEqual({ stan: { pliki: ['passwd.png'], produkt: 'p1' } })
  })

  it('bomba ZIP i podmieniony typ (HTML jako .jpg) = odmowa osłony', async () => {
    const zip = new Uint8Array([0x50, 0x4b, 0x03, 0x04, ...new Array(60).fill(0)])
    const r1 = await wgraj([new File([zip], 'zdjecie.jpg', { type: 'image/jpeg' })])
    expect((await r1.json()).stan.blad).toContain('Archiwa')
    const r2 = await wgraj([new File(['<html><script>alert(1)</script></html>'], 'zdjecie.jpg', { type: 'image/jpeg' })])
    expect((await r2.json()).stan.blad).toContain('SVG i HTML')
  })

  it('za duży plik: ponad limit celu = 413 przed akcją; formularz bez skryptu wraca przekierowaniem z komunikatem', async () => {
    const duzy = new File([new Uint8Array(3 * 1024 * 1024)], 'duze.png', { type: 'image/png' })
    expect((await wgraj([duzy])).status).toBe(413)
    const r = await wgraj([duzy], { accept: 'text/html', adresBledu: (k) => `/ustawienia/firma?blad=${encodeURIComponent(k)}` })
    expect(r.status).toBe(303)
    expect(r.headers.get('location')).toMatch(/^\/ustawienia\/firma\?blad=/)
  })

  it('redirect() z funkcji akcji: JSON z adresem dla fetch, 303 dla zwykłego formularza', async () => {
    const { redirect } = await import('next/navigation')
    const fd = new FormData()
    fd.set('x', '1')
    const { body, ct } = await multipart(fd)
    const c = cel({ wykonaj: async () => redirect('/produkty/abc?dodano=1') })
    const h = { 'content-type': ct, 'content-length': String(body.byteLength) }
    expect(await (await obsluzWgrywanie(zadanie(body, h), c, ENV)).json()).toEqual({ przekierowanie: '/produkty/abc?dodano=1' })
    const r = await obsluzWgrywanie(zadanie(body, { ...h, accept: 'text/html' }), c, ENV)
    expect(r.status).toBe(303)
    expect(r.headers.get('location')).toBe('/produkty/abc?dodano=1')
  })

  it('formularz bez skryptu: brak sesji = 303 na logowanie, inna odmowa = 303 na ekran z komunikatem (nie surowy JSON)', async () => {
    const adresBledu = (k: string) => `/ustawienia/firma?blad=${encodeURIComponent(k)}`
    const h = { 'content-length': '1', accept: 'text/html' }
    const r1 = await obsluzWgrywanie(zadanie('x', h), cel({ adresBledu, sprawdzDostep: async () => Response.json({ error: 'Wymagane logowanie' }, { status: 401 }) }), ENV)
    expect(r1.status).toBe(303)
    expect(r1.headers.get('location')).toBe('/logowanie')
    const r2 = await obsluzWgrywanie(zadanie('x', h), cel({ adresBledu, sprawdzDostep: async () => Response.json({ error: 'Nie znaleziono' }, { status: 404 }) }), ENV)
    expect(r2.status).toBe(303)
    expect(r2.headers.get('location')).toBe(adresBledu('Nie znaleziono'))
    const r3 = await obsluzWgrywanie(zadanie('x', { ...h, 'sec-fetch-site': 'cross-site' }), cel({ adresBledu }), ENV)
    expect(r3.status).toBe(303)
    expect(r3.headers.get('location')).toMatch(/^\/ustawienia\/firma\?blad=/)
    // fetch z panelu nadal dostaje JSON 401
    expect((await obsluzWgrywanie(zadanie('x', { 'content-length': '1' }), cel({ adresBledu, sprawdzDostep: async () => Response.json({ error: 'Wymagane logowanie' }, { status: 401 }) }), ENV)).status).toBe(401)
  })

  it('nieznany cel = 404', async () => {
    expect((await obsluzWgrywanie(zadanie('x', { 'content-length': '1' }), null, ENV)).status).toBe(404)
  })
})

const ROOT = join(__dirname, '..', '..')
function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name.startsWith('.')) continue
    const p = join(dir, name)
    if (statSync(p).isDirectory()) walk(p, out)
    else if (/\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name)) out.push(p)
  }
  return out
}

describe('bramka stała: pliki z formularzy tylko trasą wgrywania', () => {
  const route = readFileSync(join(ROOT, 'app/api/wgraj/[cel]/route.ts'), 'utf8')
  const cele = new Set([...route.matchAll(/^ {2}'?([a-z-]+)'?: \{/gm)].map((m) => m[1]!))

  it('każdy plik w app/ z polem `type="file"` wysyła na /api/wgraj/<istniejący cel>', () => {
    const bad: string[] = []
    const uzyte: string[] = []
    for (const f of walk(join(ROOT, 'app'))) {
      const src = readFileSync(f, 'utf8')
      if (!src.includes('type="file"')) continue
      const rel = relative(ROOT, f).split(sep).join('/')
      const wCele = [...src.matchAll(/(?:useWgrywanie<[^>]+>\(|wyslijDoTrasy<[^>]+>\(|action="\/api\/wgraj\/)'?([a-z-]+)/g)].map((m) => m[1]!)
      if (!wCele.length) bad.push(`${rel}: pole pliku bez trasy wgrywania`)
      for (const c of wCele) {
        uzyte.push(c)
        if (!cele.has(c)) bad.push(`${rel}: nieznany cel ${c}`)
      }
    }
    expect(bad).toEqual([])
    // martwy cel trasy = do usunięcia
    expect([...cele].filter((c) => !uzyte.includes(c))).toEqual([])
  })
})

describe('trasa wgrywania: sufit celu plików produktów cyfrowych', () => {
  it('cel bez sufitu cyfrowego nie przekroczy ogólnego limitu trasy, nawet z większym maxBajtow', async () => {
    const dostep = vi.fn(async () => Response.json({ error: 'Nie znaleziono' }, { status: 404 }))
    const ponad = String(UPLOAD_ROUTE_MAX_BYTES + 1024)
    const r = await obsluzWgrywanie(zadanie(strumien(10).s, { 'content-length': ponad }), cel({ maxBajtow: UPLOAD_ROUTE_MAX_BYTES_CYFROWE, sprawdzDostep: dostep }), ENV)
    expect(r.status).toBe(413)
    expect(dostep).not.toHaveBeenCalled()
    // ten sam rozmiar z sufitem cyfrowym przechodzi do sprawdzenia sesji i uprawnienia
    const z = await obsluzWgrywanie(zadanie(strumien(10).s, { 'content-length': ponad }), cel({ maxBajtow: UPLOAD_ROUTE_MAX_BYTES_CYFROWE, sufitCyfrowy: true, sprawdzDostep: dostep }), ENV)
    expect(z.status).toBe(404)
    expect(dostep).toHaveBeenCalledTimes(1)
  })

  it('sufit cyfrowy też ma górną granicę: więcej niż plik 100 MB z polami formularza = 413', async () => {
    const dostep = vi.fn(async () => null)
    const r = await obsluzWgrywanie(zadanie(strumien(10).s, { 'content-length': String(UPLOAD_ROUTE_MAX_BYTES_CYFROWE + 1) }), cel({ maxBajtow: 10 * UPLOAD_ROUTE_MAX_BYTES_CYFROWE, sufitCyfrowy: true, sprawdzDostep: dostep }), ENV)
    expect(r.status).toBe(413)
    expect(dostep).not.toHaveBeenCalled()
    expect(UPLOAD_ROUTE_MAX_BYTES_CYFROWE).toBeGreaterThan(CYFROWY_MAX_BYTES_S3)
  })

  it('cel z własnym komunikatem 413 podaje go zamiast ogólnego (po nagłówku i po zaniżonej długości)', async () => {
    const komunikat = 'Plik jest za duży (najwyżej 1 MB).'
    const c = cel({ maxBajtow: 1024, komunikatZaDuzy: () => komunikat })
    const r = await obsluzWgrywanie(zadanie(strumien(10).s, { 'content-length': '2048' }), c, ENV)
    expect(r.status).toBe(413)
    expect(await r.json()).toEqual({ blad: komunikat })
    // klient zaniżył długość: odczyt strumieniem przerwany po limicie, ten sam komunikat
    const z = await obsluzWgrywanie(zadanie(strumien(4096).s, { 'content-length': '512' }), c, ENV)
    expect(z.status).toBe(413)
    expect(await z.json()).toEqual({ blad: komunikat })
  })
})
