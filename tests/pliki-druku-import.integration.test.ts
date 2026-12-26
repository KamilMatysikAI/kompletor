// Masowe wgrywanie plików do druku (nazwa pliku = SKU, potem EAN) przez trasę /api/wgraj/produkty-pliki-druku:
// paczka z plikami po SKU (inna wielkość liter), po EAN, bez produktu i nie-PDF; ponowne wgranie zastępuje i archiwizuje
// poprzedni; dwa pliki na ten sam produkt = niejednoznaczne; produkt innej firmy o tym samym SKU nie dostaje pliku;
// bez uprawnienia odmowa. Sesja z atrapy kontekstu panelu, dane fikcyjne.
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

const { POST } = await import('@/app/api/wgraj/[cel]/route')
const { listaProduktu, listaRodzajow, zapiszRodzaje } = await import('@/lib/produkty/pliki-druku')
const { importujPaczke, kandydaciDopasowania } = await import('@/lib/produkty/pliki-druku-import-paczka')

const a = testDb()
const b = testDb({ organizationId: ORG_B })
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

async function pdf(stron = 1): Promise<Buffer> {
  const doc = await PDFDocument.create()
  for (let i = 0; i < stron; i++) doc.addPage([76 * PT, 51 * PT])
  return Buffer.from(await doc.save())
}
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0, 0, 1, 0, 0, 0, 1, 8, 2, 0, 0, 0, 0, 0, 0])
const plik = (bytes: Buffer, nazwa: string, typ = 'application/pdf') => new File([new Uint8Array(bytes)], nazwa, { type: typ })

async function produkt(db: PrismaClient, sku: string, ean: string | null = null) {
  return db.product.create({ data: { sku, ean, kind: 'STOCKED', unit: 'SZT', nameAccounting: `Produkt ${sku}`, title: `Produkt ${sku}` } })
}
async function rodzaj(db: PrismaClient) {
  await zapiszRodzaje(db, [{ id: null, name: 'Etykieta', defaultCopies: 1, role: null, widthMm: null, heightMm: null }], 'osoba-testowa')
  return (await listaRodzajow(db))[0]!
}

/** Formularz jak z przeglądarki: treść multipart z długością w nagłówku. */
async function przezTrase(rodzajId: string, pliki: File[]) {
  const f = new FormData()
  f.set('rodzaj', rodzajId)
  for (const p of pliki) f.append('pliki', p)
  const tresc = new Response(f)
  const ct = tresc.headers.get('content-type')!
  const body = await tresc.arrayBuffer()
  const req = new Request('http://panel.test/api/wgraj/produkty-pliki-druku', {
    method: 'POST',
    body,
    headers: { 'sec-fetch-site': 'same-origin', accept: 'application/json', 'content-type': ct, 'content-length': String(body.byteLength) },
  })
  return POST(req as never, { params: Promise.resolve({ cel: 'produkty-pliki-druku' }) })
}
type Wynik = { nazwa: string; stan: string; productId?: string; zastapiono?: boolean; powod?: string }
async function wyniki(r: Response): Promise<Wynik[]> {
  expect(r.status).toBe(200)
  const j = (await r.json()) as { stan: { blad: string | null; wyniki: Wynik[] | null } }
  expect(j.stan.blad).toBeNull()
  return j.stan.wyniki!
}

describe('masowe wgrywanie plików do druku po SKU', () => {
  it('paczka: SKU (inna wielkość liter), EAN, bez produktu, nie-PDF; ponowne wgranie zastępuje', async () => {
    const p1 = await produkt(a, 'AB-123')
    const p2 = await produkt(a, 'CD-9', '5901234123457')
    const p3 = await produkt(a, 'EF-7')
    const r = await rodzaj(a)
    const w = await wyniki(
      await przezTrase(r.id, [plik(await pdf(), 'ab-123.pdf'), plik(await pdf(), '5901234123457.PDF'), plik(await pdf(), 'nie-ma-takiego.pdf'), plik(PNG, 'EF-7.pdf', 'image/png')]),
    )
    expect(w).toEqual([
      { nazwa: 'ab-123.pdf', stan: 'przypiety', productId: p1.id, sku: 'AB-123', po: 'sku', zastapiono: false },
      { nazwa: '5901234123457.PDF', stan: 'przypiety', productId: p2.id, sku: 'CD-9', po: 'ean', zastapiono: false },
      { nazwa: 'nie-ma-takiego.pdf', stan: 'nie-znaleziono' },
      { nazwa: 'EF-7.pdf', stan: 'blad', powod: expect.stringContaining('PDF') },
    ])
    expect(await listaProduktu(a, p1.id)).toHaveLength(1)
    expect(await listaProduktu(a, p2.id)).toHaveLength(1)
    expect(await listaProduktu(a, p3.id)).toHaveLength(0)

    const [stary] = await listaProduktu(a, p1.id)
    const w2 = await wyniki(await przezTrase(r.id, [plik(await pdf(2), 'AB-123.pdf')]))
    expect(w2).toEqual([expect.objectContaining({ stan: 'przypiety', productId: p1.id, zastapiono: true })])
    const aktywne = await listaProduktu(a, p1.id)
    expect(aktywne).toHaveLength(1)
    expect(aktywne[0]!.pages).toBe(2)
    const wszystkie = await listaProduktu(a, p1.id, { zArchiwum: true })
    expect(wszystkie.find((f) => f.id === stary!.id)).toMatchObject({ active: false })
  })

  it('dwa pliki na ten sam produkt w paczce = oba niejednoznaczne, nic nie przypięte', async () => {
    const p = await produkt(a, 'AB-123', '5901234123457')
    const r = await rodzaj(a)
    const w = await wyniki(await przezTrase(r.id, [plik(await pdf(), 'AB-123.pdf'), plik(await pdf(), '5901234123457.pdf')]))
    expect(w.map((x) => x.stan)).toEqual(['niejednoznaczne', 'niejednoznaczne'])
    expect(await listaProduktu(a, p.id)).toHaveLength(0)
  })

  it('produkt innej firmy o tym samym SKU nie dostaje pliku', async () => {
    const obcy = await produkt(b, 'AB-123')
    const r = await rodzaj(a)
    const w = await wyniki(await przezTrase(r.id, [plik(await pdf(), 'AB-123.pdf')]))
    expect(w).toEqual([{ nazwa: 'AB-123.pdf', stan: 'nie-znaleziono' }])
    expect(await listaProduktu(b, obcy.id)).toHaveLength(0)
  })

  it('bez uprawnienia produkty.dodawanie odmowa, bez sesji 401; nic nie zapisane', async () => {
    const p = await produkt(a, 'AB-123')
    const r = await rodzaj(a)
    sesja.uprawnienia = new Set(['panel.podglad'])
    expect((await przezTrase(r.id, [plik(await pdf(), 'AB-123.pdf')])).status).toBe(404)
    sesja.uprawnienia = null
    expect((await przezTrase(r.id, [plik(await pdf(), 'AB-123.pdf')])).status).toBe(401)
    expect(await listaProduktu(a, p.id)).toHaveLength(0)
  })

  it('znaki % i _ w nazwie pliku to zwykłe znaki: dopasowanie tylko do takiego SKU, zapytanie nie pobiera innych produktów', async () => {
    const podkreslnik = await produkt(a, 'AB_12')
    await produkt(a, 'ABX12')
    await produkt(a, 'AB%12')
    const r = await rodzaj(a)
    expect((await kandydaciDopasowania(a, ['ab_12'])).map((x) => x.sku)).toEqual(['AB_12'])
    expect(await kandydaciDopasowania(a, ['%'])).toEqual([])
    expect(await kandydaciDopasowania(a, ['_____'])).toEqual([])
    const w = await wyniki(await przezTrase(r.id, [plik(await pdf(), 'ab_12.pdf'), plik(await pdf(), '%.pdf')]))
    expect(w).toEqual([
      { nazwa: 'ab_12.pdf', stan: 'przypiety', productId: podkreslnik.id, sku: 'AB_12', po: 'sku', zastapiono: false },
      { nazwa: '%.pdf', stan: 'nie-znaleziono' },
    ])
  })

  it('pusty plik jest w raporcie jako błąd; nazwa z macOS (NFD) pasuje do SKU z polskimi znakami (NFC)', async () => {
    const zolw = await produkt(a, 'ŻÓŁW-1')
    await produkt(a, 'AB-123')
    const r = await rodzaj(a)
    const nfd = 'żółw-1.pdf'.normalize('NFD')
    expect(nfd).not.toBe('żółw-1.pdf')
    const w = await wyniki(await przezTrase(r.id, [plik(Buffer.alloc(0), 'AB-123.pdf'), plik(await pdf(), nfd)]))
    expect(w).toEqual([
      { nazwa: 'AB-123.pdf', stan: 'blad', powod: 'Plik jest pusty.' },
      { nazwa: nfd, stan: 'przypiety', productId: zolw.id, sku: 'ŻÓŁW-1', po: 'sku', zastapiono: false },
    ])
    // sam pusty plik: raport z błędem, nie odmowa całości
    expect(await importujPaczke(a, { kindId: r.id, wpisy: [plik(Buffer.alloc(0), 'X.pdf')], actorId: 'osoba-testowa' })).toEqual({ ok: true, wyniki: [{ nazwa: 'X.pdf', stan: 'blad', powod: 'Plik jest pusty.' }] })
  })

  it('funkcja paczki: rodzaj z archiwum i brak plików = odmowa całości, za dużo plików = odmowa', async () => {
    await produkt(a, 'AB-123')
    const r = await rodzaj(a)
    expect(await importujPaczke(a, { kindId: r.id, wpisy: [], actorId: 'osoba-testowa' })).toMatchObject({ ok: false })
    const duzo = Array.from({ length: 21 }, (_, i) => plik(Buffer.from('%PDF-1.4'), `P-${i}.pdf`))
    expect(await importujPaczke(a, { kindId: r.id, wpisy: duzo, actorId: 'osoba-testowa' })).toMatchObject({ ok: false, message: expect.stringContaining('20') })
    await zapiszRodzaje(a, [], 'osoba-testowa')
    expect(await importujPaczke(a, { kindId: r.id, wpisy: [plik(await pdf(), 'AB-123.pdf')], actorId: 'osoba-testowa' })).toMatchObject({ ok: false })
  })
})
