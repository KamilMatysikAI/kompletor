// Karta produktu → „Pliki do druku”: wgranie PDF-u przez trasę wgrywania (cel produkt-plik-druku) i przez akcję,
// podmiana (poprzedni do archiwum), „Usuń” (archiwum), odmowy (nie-PDF, za duży, brak uprawnienia), trasa podglądu
// GET /api/produkty/pliki-druku/<id> (nagłówki, plik z archiwum i innej firmy = 404, bez sesji odmowa) i widok sekcji
// (ostrzeżenie o wymiarze, przyciski według uprawnień, firma bez rodzajów). Sesja z atrapy kontekstu panelu, dane fikcyjne.
import type { PrismaClient } from '@prisma/client'
import { PDFDocument } from 'pdf-lib'
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ORG_A, ORG_B, testDb, truncateAll } from './db'

const sesja: { db: PrismaClient | null; org: string; uprawnienia: Set<string> | null; userId: string } = { db: null, org: ORG_A, uprawnienia: new Set(), userId: 'osoba-testowa' }

vi.mock('server-only', () => ({}))
vi.mock('next/headers', () => ({ cookies: async () => ({ get: () => undefined, set: () => {} }), headers: async () => new Headers() }))
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }))
vi.mock('next/navigation', () => ({
  redirect: (url: string) => {
    throw new Error(`PRZEKIEROWANIE ${url}`)
  },
  useRouter: () => ({ push: () => {}, refresh: () => {} }),
}))
const kontekst = () => ({ db: sesja.db, permissions: sesja.uprawnienia, user: { id: sesja.userId }, organization: { organizationId: sesja.org } })
vi.mock('@/lib/panel/kontekst', () => ({
  requireSession: async () => kontekst(),
  requirePermission: async (p: string) => {
    if (!sesja.uprawnienia?.has(p)) throw new Error(`brak uprawnienia ${p}`)
    return kontekst()
  },
}))
// jak lib/stanowisko/sesja-api.ts: bez sesji 401, bez uprawnienia (albo bez podglądu panelu) 404
vi.mock('@/lib/stanowisko/sesja-api', () => ({
  requirePermissionApi: async (p: string) => {
    if (!sesja.uprawnienia) return Response.json({ error: 'Wymagane logowanie' }, { status: 401 })
    return sesja.uprawnienia.has('panel.podglad') && sesja.uprawnienia.has(p) ? kontekst() : Response.json({ error: 'Nie znaleziono' }, { status: 404 })
  },
}))

const { akcjaPlikowDruku } = await import('@/app/(panel)/produkty/[id]/pliki-druku-akcje')
const { POST } = await import('@/app/api/wgraj/[cel]/route')
const { GET } = await import('@/app/api/produkty/pliki-druku/[id]/route')
const { PlikiDruku } = await import('@/app/(panel)/produkty/[id]/pliki-druku')
const { listaProduktu, listaRodzajow, zapiszRodzaje } = await import('@/lib/produkty/pliki-druku')
const { PLIK_DRUKU_POLICY } = await import('@/lib/files/upload-guard')

const a = testDb()
const b = testDb({ organizationId: ORG_B })
const START = { ok: false, komunikat: null }
const PT = 72 / 25.4

afterAll(async () => {
  await a.$disconnect()
  await b.$disconnect()
})
beforeEach(async () => {
  await truncateAll()
  vi.stubEnv('MAGAZYN_PLIKOW', 'baza')
  Object.assign(sesja, { db: a, org: ORG_A, uprawnienia: new Set(['panel.podglad', 'produkty.dodawanie']) })
})
afterEach(() => {
  vi.unstubAllEnvs()
})

async function pdf(szerMm: number, wysMm: number, stron = 1): Promise<Buffer> {
  const doc = await PDFDocument.create()
  for (let i = 0; i < stron; i++) doc.addPage([szerMm * PT, wysMm * PT])
  return Buffer.from(await doc.save())
}
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0, 0, 1, 0, 0, 0, 1, 8, 2, 0, 0, 0, 0, 0, 0])
const plik = (bytes: Buffer, nazwa: string, typ = 'application/pdf') => new File([new Uint8Array(bytes)], nazwa, { type: typ })
function formularz(o: Record<string, string | File>): FormData {
  const f = new FormData()
  for (const [k, v] of Object.entries(o)) f.set(k, v)
  return f
}

let nr = 0
async function produkt(db: PrismaClient) {
  nr++
  return db.product.create({ data: { sku: `PD-P-${nr}`, kind: 'STOCKED', unit: 'SZT', nameAccounting: `Produkt ${nr}`, title: `Produkt ${nr}` } })
}
async function rodzaj(db: PrismaClient, name = 'Etykieta', o: { widthMm?: number; heightMm?: number } = {}) {
  await zapiszRodzaje(db, [{ id: null, name, defaultCopies: 3, role: null, widthMm: o.widthMm ?? null, heightMm: o.heightMm ?? null }], 'osoba-testowa')
  return (await listaRodzajow(db))[0]!
}

/** Formularz jak z przeglądarki: treść multipart z długością w nagłówku, na trasę /api/wgraj/produkt-plik-druku. */
async function przezTrase(pola: Record<string, string | File>) {
  const tresc = new Response(formularz(pola))
  const ct = tresc.headers.get('content-type')!
  const body = await tresc.arrayBuffer()
  const req = new Request('http://panel.test/api/wgraj/produkt-plik-druku', {
    method: 'POST',
    body,
    headers: { 'sec-fetch-site': 'same-origin', accept: 'application/json', 'content-type': ct, 'content-length': String(body.byteLength) },
  })
  return POST(req as never, { params: Promise.resolve({ cel: 'produkt-plik-druku' }) })
}
const podglad = (id: string) => GET(new Request(`http://panel.test/api/produkty/pliki-druku/${id}`), { params: Promise.resolve({ id }) })

describe('wgrywanie i usuwanie z karty produktu', () => {
  it('trasa produkt-plik-druku: PDF przy produkcie fizycznym, potem podmiana archiwizuje poprzedni', async () => {
    const p = await produkt(a)
    const r = await rodzaj(a)
    const pierwszy = await przezTrase({ produkt: p.id, rodzaj: r.id, plik: plik(await pdf(76, 51), 'Etykieta.pdf') })
    expect(pierwszy.status).toBe(200)
    expect(await pierwszy.json()).toMatchObject({ stan: { ok: true, komunikat: expect.stringContaining('dodany') } })
    const [f1] = await listaProduktu(a, p.id)
    expect(f1).toMatchObject({ productId: p.id, kindId: r.id, fileName: 'Etykieta.pdf', pages: 1 })
    expect(Number(f1!.pageWidthMm)).toBeCloseTo(76, 0)

    const drugi = await przezTrase({ produkt: p.id, rodzaj: r.id, plik: plik(await pdf(76, 51, 2), 'Etykieta nowa.pdf') })
    expect(await drugi.json()).toMatchObject({ stan: { ok: true, komunikat: expect.stringContaining('podmieniony') } })
    const aktywne = await listaProduktu(a, p.id)
    expect(aktywne.map((f) => f.fileName)).toEqual(['Etykieta nowa.pdf'])
    const wszystkie = await listaProduktu(a, p.id, { zArchiwum: true })
    expect(wszystkie.find((f) => f.id === f1!.id)).toMatchObject({ active: false })
  })

  it('akcja „Usuń”: plik do archiwum (bajty zostają), drugi raz i cudzy produkt = komunikat bez zmian', async () => {
    const p = await produkt(a)
    const inny = await produkt(a)
    const r = await rodzaj(a)
    expect(await akcjaPlikowDruku(START, formularz({ co: 'wgraj', produkt: p.id, rodzaj: r.id, plik: plik(await pdf(76, 51), 'E.pdf') }))).toMatchObject({ ok: true })
    const [f] = await listaProduktu(a, p.id)
    expect(await akcjaPlikowDruku(START, formularz({ co: 'usun', produkt: inny.id, 'plik-id': f!.id }))).toMatchObject({ ok: false })
    expect(await listaProduktu(a, p.id)).toHaveLength(1)
    expect(await akcjaPlikowDruku(START, formularz({ co: 'usun', produkt: p.id, 'plik-id': f!.id }))).toMatchObject({ ok: true, komunikat: expect.stringContaining('archiwum') })
    expect(await listaProduktu(a, p.id)).toHaveLength(0)
    expect(await a.storedFile.count({ where: { key: f!.fileKey } })).toBe(1)
    expect(await akcjaPlikowDruku(START, formularz({ co: 'usun', produkt: p.id, 'plik-id': f!.id }))).toMatchObject({ ok: false })
  })

  it('nie-PDF (obraz z nazwą .pdf) odrzucony przez osłonę, nic nie zapisane', async () => {
    const p = await produkt(a)
    const r = await rodzaj(a)
    const s = await akcjaPlikowDruku(START, formularz({ co: 'wgraj', produkt: p.id, rodzaj: r.id, plik: plik(PNG, 'Etykieta.pdf') }))
    expect(s.ok).toBe(false)
    expect(s.komunikat).toBeTruthy()
    expect(await listaProduktu(a, p.id)).toHaveLength(0)
  })

  it('za duży: akcja odmawia z rozmiaru przed odczytem, trasa 413 po samym nagłówku długości', async () => {
    const p = await produkt(a)
    const r = await rodzaj(a)
    const duzy = Buffer.alloc(PLIK_DRUKU_POLICY.maxBytes + 1)
    duzy.write('%PDF-1.7', 0, 'latin1')
    const s = await akcjaPlikowDruku(START, formularz({ co: 'wgraj', produkt: p.id, rodzaj: r.id, plik: plik(duzy, 'Duzy.pdf') }))
    expect(s).toMatchObject({ ok: false, komunikat: expect.stringContaining('20') })
    const req = new Request('http://panel.test/api/wgraj/produkt-plik-druku', {
      method: 'POST',
      body: new Uint8Array(8),
      headers: { 'sec-fetch-site': 'same-origin', accept: 'application/json', 'content-type': 'multipart/form-data; boundary=x', 'content-length': String(PLIK_DRUKU_POLICY.maxBytes + 2 * 1024 * 1024) },
    })
    const odp = await POST(req as never, { params: Promise.resolve({ cel: 'produkt-plik-druku' }) })
    expect(odp.status).toBe(413)
    expect(await listaProduktu(a, p.id)).toHaveLength(0)
  })

  it('bez `produkty.dodawanie`: trasa 404, akcja odmawia; nic nie zapisane', async () => {
    const p = await produkt(a)
    const r = await rodzaj(a)
    sesja.uprawnienia = new Set(['panel.podglad', 'pakowanie.stanowisko'])
    const odp = await przezTrase({ produkt: p.id, rodzaj: r.id, plik: plik(await pdf(76, 51), 'E.pdf') })
    expect(odp.status).toBe(404)
    await expect(akcjaPlikowDruku(START, formularz({ co: 'wgraj', produkt: p.id, rodzaj: r.id, plik: plik(await pdf(76, 51), 'E.pdf') }))).rejects.toThrow(/brak uprawnienia/)
    expect(await listaProduktu(a, p.id)).toHaveLength(0)
  })
})

describe('trasa podglądu GET /api/produkty/pliki-druku/<id>', () => {
  it('aktywny plik: 200, PDF inline z bezpieczną nazwą, bez cache i bez zgadywania typu', async () => {
    const p = await produkt(a)
    const r = await rodzaj(a)
    const bajty = await pdf(76, 51)
    await akcjaPlikowDruku(START, formularz({ co: 'wgraj', produkt: p.id, rodzaj: r.id, plik: plik(bajty, 'Łódka "nowa".pdf') }))
    const [f] = await listaProduktu(a, p.id)
    sesja.uprawnienia = new Set(['panel.podglad', 'pakowanie.stanowisko'])
    const odp = await podglad(f!.id)
    expect(odp.status).toBe(200)
    expect(odp.headers.get('content-type')).toBe('application/pdf')
    expect(odp.headers.get('cache-control')).toBe('private, no-store')
    expect(odp.headers.get('x-content-type-options')).toBe('nosniff')
    const cd = odp.headers.get('content-disposition')!
    expect(cd).toMatch(/^inline; filename="[\x20-\x7e]+"; filename\*=UTF-8''/)
    expect(cd).not.toMatch(/filename="[^"]*"[^;]*"/)
    expect(Buffer.from(await odp.arrayBuffer()).equals(bajty)).toBe(true)
  })

  it('plik z archiwum 404, plik innej firmy 404, zły identyfikator 404, bez sesji 401', async () => {
    const p = await produkt(a)
    const r = await rodzaj(a)
    await akcjaPlikowDruku(START, formularz({ co: 'wgraj', produkt: p.id, rodzaj: r.id, plik: plik(await pdf(76, 51), 'A.pdf') }))
    const [stary] = await listaProduktu(a, p.id)
    await akcjaPlikowDruku(START, formularz({ co: 'wgraj', produkt: p.id, rodzaj: r.id, plik: plik(await pdf(76, 51), 'B.pdf') }))
    expect((await podglad(stary!.id)).status).toBe(404)
    const [nowy] = await listaProduktu(a, p.id)
    expect((await podglad(nowy!.id)).status).toBe(200)
    expect((await podglad('../../etc')).status).toBe(404)
    // ta sama osoba w innej firmie: RLS nie oddaje pliku firmy A
    Object.assign(sesja, { db: b, org: ORG_B })
    expect((await podglad(nowy!.id)).status).toBe(404)
    sesja.uprawnienia = null
    expect((await podglad(nowy!.id)).status).toBe(401)
  })
})

describe('widok sekcji na karcie produktu', () => {
  async function html(props: Partial<Parameters<typeof PlikiDruku>[0]>) {
    const { renderToStaticMarkup } = await import('react-dom/server')
    const { createElement } = await import('react')
    return renderToStaticMarkup(
      createElement(PlikiDruku, { produkt: 'p1', rodzaje: [], pliki: [], canEdit: true, canPrint: true, canSettings: true, maxMb: 20, maSklad: true, ...props }),
    )
  }
  const RODZAJE = [
    { id: 'r1', nazwa: 'Etykieta', domyslnieSztuk: 3, szerMm: 76, wysMm: 51, zSzablonu: false, partia: false },
    { id: 'r2', nazwa: 'Instrukcja', domyslnieSztuk: 1, szerMm: null, wysMm: null, zSzablonu: false, partia: false },
  ]
  const PLIK = { id: '00000000-0000-4000-8000-000000000001', rodzajId: 'r1', nazwa: 'Etykieta.pdf', rozmiar: 2048, stron: 1, szerMm: 85, wysMm: 65, dodano: '2026-12-15T10:00:00Z', zSzablonu: false, dataNaEtykiecie: null, partia: null, stanDaty: null }

  it('wiersz na każdy rodzaj: plik z podglądem i ostrzeżeniem o wymiarze, drugi „Brak pliku” z „Wgraj PDF”', async () => {
    const h = await html({ rodzaje: RODZAJE, pliki: [PLIK] })
    expect(h).toContain('href="/api/produkty/pliki-druku/00000000-0000-4000-8000-000000000001"')
    expect(h).toContain('target="_blank"')
    expect(h).toContain('Strona pliku ma 85 × 65 mm, a rodzaj „Etykieta” przewiduje 76 × 51 mm. Wydruk jest bez skalowania.')
    expect(h).toContain('Podmień plik')
    expect(h).toContain('Usuń')
    expect(h).toContain('Brak pliku')
    expect(h).toContain('Wgraj PDF')
    expect(h.indexOf('Etykieta')).toBeLessThan(h.indexOf('Instrukcja'))
  })

  it('wymiar w tolerancji 1 mm: bez ostrzeżenia', async () => {
    const h = await html({ rodzaje: RODZAJE, pliki: [{ ...PLIK, szerMm: 76.8, wysMm: 50.4 }] })
    expect(h).not.toContain('data-ostrzezenie-wymiaru')
  })

  it('bez `produkty.dodawanie`: bez wgrywania i usuwania (podgląd zostaje)', async () => {
    const h = await html({ rodzaje: RODZAJE, pliki: [PLIK], canEdit: false })
    expect(h).not.toContain('Podmień plik')
    expect(h).not.toContain('Wgraj PDF')
    expect(h).not.toContain('Usuń')
    expect(h).toContain('/api/produkty/pliki-druku/')
  })

  it('firma bez rodzajów: odnośnik do ustawień tylko z uprawnieniem `ustawienia`', async () => {
    expect(await html({ canSettings: true })).toContain('href="/ustawienia/pliki-druku"')
    const bez = await html({ canSettings: false })
    expect(bez).not.toContain('/ustawienia/pliki-druku')
    expect(bez).toContain('Poproś właściciela konta o dodanie rodzajów plików w Ustawieniach.')
  })
})
