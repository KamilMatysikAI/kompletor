// Druk plików produktów: zlecenie typu `plik` z panelu (trasa POST /api/wydruki/pliki-produktow i funkcja
// zlecPlikiProduktow) do wierszy PrintJob i PrintJobFile, odbiór przez program druku (lista zleceń i plik z kopiami),
// rola z rodzaju albo z routingu stanowiska, wymagana wersja programu druku, brak pliku, idempotencja, limity,
// granica firm i zapas (drukarka etykiet kolorowych nigdy nie jest zapasem). Sesja z atrapy, dane fikcyjne.
import type { PrismaClient } from '@prisma/client'
import { PDFDocument } from 'pdf-lib'
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { ORG_A, ORG_B, testDb, testSystemDb, truncateAll } from './db'
import { drukarka, fetchDruku, raportStanu, stanowiskoZTokenem, zadanie, zaleznosci } from './druk-pomocnicze'

const sesja: { db: PrismaClient | null; uprawnienia: Set<string> } = { db: null, uprawnienia: new Set(['pakowanie.stanowisko']) }

vi.mock('server-only', () => ({}))
vi.mock('@/lib/stanowisko/sesja-api', () => ({
  requirePermissionApi: async (p: string) =>
    sesja.uprawnienia.has(p) ? { db: sesja.db, permissions: sesja.uprawnienia, user: { id: 'osoba-testowa', name: 'Osoba Testowa' } } : Response.json({ error: 'Nie znaleziono' }, { status: 404 }),
}))

const { POST } = await import('@/app/api/wydruki/pliki-produktow/route')
const { parsujPlikiProduktow, zlecPlikiProduktow, MAKS_POZYCJI_PLIKOW, POWOD_ZA_DUZO_DANYCH } = await import('@/lib/druk/panel')
const { utworzZlecenie } = await import('@/lib/druk/zlecenia')
const { resetLimitowDruku } = await import('@/lib/druk/tokeny')
const { dodajPlik, listaRodzajow, zapiszRodzaje } = await import('@/lib/produkty/pliki-druku')

const a = testDb()
const b = testDb({ organizationId: ORG_B })
const sys = testSystemDb()
const ENV = { MAGAZYN_PLIKOW: 'baza' }
const USER = 'osoba-testowa'
const KTO = { userId: USER, nazwa: 'Osoba Testowa' }
const PT = 72 / 25.4
let teraz = new Date()
const f = fetchDruku(zaleznosci(sys, { [ORG_A]: a, [ORG_B]: b }), () => teraz)
let klik = 0
const klucz = () => `klik-pliki-${String(++klik).padStart(10, '0')}`

beforeEach(async () => {
  await truncateAll()
  resetLimitowDruku()
  vi.stubEnv('MAGAZYN_PLIKOW', 'baza')
  teraz = new Date()
  sesja.db = a
  sesja.uprawnienia = new Set(['pakowanie.stanowisko'])
})
afterAll(async () => {
  await a.$disconnect()
  await b.$disconnect()
})

async function pdf(szerMm: number, wysMm: number, napis = ''): Promise<Buffer> {
  const doc = await PDFDocument.create()
  doc.addPage([szerMm * PT, wysMm * PT])
  doc.setTitle(`plik ${napis}`)
  return Buffer.from(await doc.save())
}

let nr = 0
async function produkt(db: PrismaClient) {
  nr++
  return db.product.create({ data: { sku: `PLIK-${nr}`, kind: 'STOCKED', unit: 'SZT', nameAccounting: `Produkt ${nr}`, title: `Produkt ${nr}` } })
}

/** Dwa rodzaje: „Etykieta przednia” (rola ze stanowiska) i „Etykieta tylna” (jawnie TERMICZNA_2). */
async function slownik(db: PrismaClient) {
  const r = (name: string, role: string | null) => ({ id: null, name, defaultCopies: 1, role, widthMm: null, heightMm: null })
  await zapiszRodzaje(db, [r('Etykieta przednia', null), r('Etykieta tylna', 'TERMICZNA_2')], USER)
  const [przednia, tylna] = await listaRodzajow(db)
  return { przednia: przednia!, tylna: tylna! }
}

async function wgraj(db: PrismaClient, productId: string, kindId: string, bytes: Buffer) {
  const r = await dodajPlik(db, { productId, kindId, fileName: 'Plik.pdf', bytes, actorId: USER }, { env: ENV })
  if (!r.ok) throw new Error(r.message)
  return r.plik
}

/** Stanowisko z programem druku w danej wersji i drukarkami. */
async function stanowisko(db: PrismaClient, code: string, role: string[], wersja = '0.3.0') {
  const s = await stanowiskoZTokenem(db, code, `Stanowisko ${code}`)
  await raportStanu(f, s.token, s.code, role.map((r) => drukarka(r)), wersja)
  return s
}

const zadaniePanelu = (tresc: unknown, naglowki: Record<string, string> = {}) =>
  new Request('https://panel.test/api/wydruki/pliki-produktow', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'sec-fetch-site': 'same-origin', ...naglowki },
    body: typeof tresc === 'string' ? tresc : JSON.stringify(tresc),
  })

type Wynik = { productId: string; kindId: string; stan: string; jobId?: string; powod?: string }
async function przezTrase(tresc: unknown): Promise<{ status: number; json: { wyniki?: Wynik[]; error?: string } }> {
  const r = await POST(zadaniePanelu(tresc) as never)
  return { status: r.status, json: (await r.json()) as { wyniki?: Wynik[]; error?: string } }
}

describe('druk plików produktów', () => {
  it('jedna pozycja ze 120 kopiami przez trasę: zlecenie `plik` (PDF, rola z routingu ETYKIETY_1, OCZEKUJE) z bajtami pliku produktu; program druku dostaje 120 kopii i ten sam plik', async () => {
    const { przednia } = await slownik(a)
    const p = await produkt(a)
    const bajty = await pdf(100, 150, 'przednia')
    await wgraj(a, p.id, przednia.id, bajty)
    const st = await stanowisko(a, 'pakowanie', ['A4', 'TERMICZNA_1', 'ETYKIETY_1'])

    const r = await przezTrase({ stanowisko: st.id, klucz: klucz(), pozycje: [{ productId: p.id, kindId: przednia.id, kopie: 120 }] })
    expect(r.status).toBe(200)
    expect(r.json.wyniki).toHaveLength(1)
    const w = r.json.wyniki![0]!
    expect(w).toMatchObject({ productId: p.id, kindId: przednia.id, stan: 'zlecone' })
    const job = await a.printJob.findUniqueOrThrow({ where: { id: w.jobId! } })
    expect(job).toMatchObject({ type: 'plik', copies: 120, role: 'ETYKIETY_1', format: 'pdf', status: 'OCZEKUJE', source: 'PANEL', stationId: st.id, requestedBy: USER })
    expect(job.summary).toBe(`Etykieta przednia: ${p.sku} × 120`)
    const plik = await a.printJobFile.findUniqueOrThrow({ where: { jobId_format: { jobId: job.id, format: 'pdf' } } })
    expect(Buffer.from(plik.data).equals(bajty)).toBe(true)

    // program druku: lista zleceń i plik
    const lista = await zadanie(f, st.token, 'GET', `/api/druk/zlecenia?stanowisko=${st.code}`)
    expect(lista.status).toBe(200)
    const zlecenia = ((await lista.json()) as { zlecenia: { id: string; typ: string; format: string; rola: string; kopie: number }[] }).zlecenia
    expect(zlecenia).toEqual([expect.objectContaining({ id: job.id, typ: 'plik', format: 'pdf', rola: 'ETYKIETY_1', kopie: 120 })])
    const plikAgenta = await zadanie(f, st.token, 'GET', `/api/druk/pliki/${job.id}`)
    expect(plikAgenta.status).toBe(200)
    expect(Buffer.from(await plikAgenta.arrayBuffer()).equals(bajty)).toBe(true)

    // status pojedynczego zlecenia (istniejąca trasa panelu GET /api/wydruki/zlecenia/<id>)
    const { statusZlecenia } = await import('@/lib/druk/panel')
    expect(await statusZlecenia(a, job.id)).toMatchObject({ id: job.id, typ: 'plik', status: 'OCZEKUJE', rola: 'ETYKIETY_1', cel: 'Stanowisko pakowanie, Etykiety kolorowe 1' })
  })

  it('dwie pozycje, jedna bez pliku: jedna zlecona, druga `brak-pliku` (bez zlecenia); rodzaj z jawną rolą TERMICZNA_2 idzie na nią', async () => {
    const { przednia, tylna } = await slownik(a)
    const p1 = await produkt(a)
    const p2 = await produkt(a)
    await wgraj(a, p1.id, tylna.id, await pdf(50, 30, 'tylna'))
    const st = await stanowisko(a, 'pakowanie', ['A4', 'TERMICZNA_1', 'TERMICZNA_2', 'ETYKIETY_1'])

    const w = await zlecPlikiProduktow(a, KTO, { stationId: st.id, klucz: klucz(), pozycje: [{ productId: p1.id, kindId: tylna.id, kopie: 3 }, { productId: p2.id, kindId: przednia.id, kopie: 5 }] }, { env: ENV })
    expect(w.wyniki.map((x) => x.stan)).toEqual(['zlecone', 'brak-pliku'])
    expect(w.wyniki[1]).toMatchObject({ productId: p2.id, kindId: przednia.id })
    expect(w.wyniki[1]!.jobId).toBeUndefined()
    const joby = await a.printJob.findMany()
    expect(joby).toHaveLength(1)
    expect(joby[0]).toMatchObject({ type: 'plik', role: 'TERMICZNA_2', format: 'pdf', copies: 3 })
  })

  it('rodzaj zarchiwizowany = brak pliku (nie drukujemy)', async () => {
    const { przednia, tylna } = await slownik(a)
    const p = await produkt(a)
    await wgraj(a, p.id, przednia.id, await pdf(100, 150))
    // zapis słownika bez „Etykieta przednia” archiwizuje ten rodzaj
    await zapiszRodzaje(a, [{ id: tylna.id, name: tylna.name, defaultCopies: 1, role: tylna.role, widthMm: null, heightMm: null }], USER)
    const st = await stanowisko(a, 'pakowanie', ['ETYKIETY_1'])
    const w = await zlecPlikiProduktow(a, KTO, { stationId: st.id, klucz: klucz(), pozycje: [{ productId: p.id, kindId: przednia.id, kopie: 1 }] }, { env: ENV })
    expect(w.wyniki[0]!.stan).toBe('brak-pliku')
    expect(await a.printJob.count()).toBe(0)
  })

  it('stanowisko z programem druku 0.2.0 = odmowa całego żądania (409, jeden komunikat o aktualizacji), zlecenia nie powstają', async () => {
    const { przednia } = await slownik(a)
    const p = await produkt(a)
    const p2 = await produkt(a)
    await wgraj(a, p.id, przednia.id, await pdf(100, 150))
    await wgraj(a, p2.id, przednia.id, await pdf(100, 150))
    const st = await stanowisko(a, 'stary', ['A4', 'ETYKIETY_1'], '0.2.0')
    const r = await przezTrase({ stanowisko: st.id, klucz: klucz(), pozycje: [{ productId: p.id, kindId: przednia.id, kopie: 2 }, { productId: p2.id, kindId: przednia.id, kopie: 2 }] })
    expect(r.status).toBe(409)
    expect(r.json.wyniki).toBeUndefined()
    expect(r.json.error).toContain('Zaktualizuj program druku na tym stanowisku (wymagana wersja 0.3.0 lub nowsza).')
    expect(await a.printJob.count()).toBe(0)
    // wersja przedpremierowa 0.3.0-beta jest starsza niż wydana 0.3.0 (semver)
    const beta = await stanowisko(a, 'beta', ['ETYKIETY_1'], '0.3.0-beta')
    await expect(zlecPlikiProduktow(a, KTO, { stationId: beta.id, klucz: klucz(), pozycje: [{ productId: p.id, kindId: przednia.id, kopie: 2 }] }, { env: ENV })).rejects.toMatchObject({ status: 409 })
    expect(await a.printJob.count()).toBe(0)
    // wersja 0.10.0 jest nowsza niż 0.3.0 (porównanie liczbowe, nie tekstowe)
    const nowy = await stanowisko(a, 'nowy', ['ETYKIETY_1'], '0.10.0')
    const w2 = await zlecPlikiProduktow(a, KTO, { stationId: nowy.id, klucz: klucz(), pozycje: [{ productId: p.id, kindId: przednia.id, kopie: 2 }] }, { env: ENV })
    expect(w2.wyniki[0]!.stan).toBe('zlecone')
  })

  it('rola spoza raportu stanowiska = błąd pozycji z komunikatem, pozostałe pozycje idą', async () => {
    const { przednia, tylna } = await slownik(a)
    const p = await produkt(a)
    await wgraj(a, p.id, przednia.id, await pdf(100, 150))
    await wgraj(a, p.id, tylna.id, await pdf(50, 30))
    const st = await stanowisko(a, 'pakowanie', ['A4', 'ETYKIETY_1']) // bez TERMICZNA_2
    const w = await zlecPlikiProduktow(a, KTO, { stationId: st.id, klucz: klucz(), pozycje: [{ productId: p.id, kindId: tylna.id, kopie: 1 }, { productId: p.id, kindId: przednia.id, kopie: 1 }] }, { env: ENV })
    expect(w.wyniki[0]).toMatchObject({ stan: 'blad' })
    expect(w.wyniki[0]!.powod).toMatch(/^Rodzaj „Etykieta tylna” ma ustawioną drukarkę, której nie ma na tym stanowisku/)
    expect(w.wyniki[1]).toMatchObject({ stan: 'zlecone' })
    expect(await a.printJob.count()).toBe(1)
  })

  it('powtórka z tym samym kluczem nie dubluje zleceń (te same id), nowy klucz = nowe zlecenia', async () => {
    const { przednia, tylna } = await slownik(a)
    const p = await produkt(a)
    await wgraj(a, p.id, przednia.id, await pdf(100, 150))
    await wgraj(a, p.id, tylna.id, await pdf(50, 30))
    const st = await stanowisko(a, 'pakowanie', ['TERMICZNA_2', 'ETYKIETY_1'])
    const k = klucz()
    const z = { stationId: st.id, klucz: k, pozycje: [{ productId: p.id, kindId: przednia.id, kopie: 4 }, { productId: p.id, kindId: tylna.id, kopie: 4 }] }
    const w1 = await zlecPlikiProduktow(a, KTO, z, { env: ENV })
    const w2 = await zlecPlikiProduktow(a, KTO, z, { env: ENV })
    expect(w1.wyniki.map((x) => x.stan)).toEqual(['zlecone', 'zlecone'])
    expect(w2.wyniki.map((x) => x.jobId)).toEqual(w1.wyniki.map((x) => x.jobId))
    expect(await a.printJob.count()).toBe(2)
    // klucz pozycji mieści się w limicie i nie zawiera surowego klucza akcji
    for (const j of await a.printJob.findMany()) {
      expect(j.idempotencyKey!.length).toBeLessThanOrEqual(64)
      expect(j.idempotencyKey).not.toContain(k)
    }
    await zlecPlikiProduktow(a, KTO, { ...z, klucz: klucz() }, { env: ENV })
    expect(await a.printJob.count()).toBe(4)
  })

  it('druga firma nie wydrukuje cudzego pliku (brak-pliku, zero zleceń, zero bajtów u siebie)', async () => {
    const { przednia } = await slownik(a)
    const p = await produkt(a)
    await wgraj(a, p.id, przednia.id, await pdf(100, 150))
    const stB = await stanowisko(b, 'pakowanie-b', ['ETYKIETY_1'])
    sesja.db = b
    const r = await przezTrase({ stanowisko: stB.id, klucz: klucz(), pozycje: [{ productId: p.id, kindId: przednia.id, kopie: 1 }] })
    expect(r.status).toBe(200)
    expect(r.json.wyniki![0]!.stan).toBe('brak-pliku')
    expect(await b.printJob.count()).toBe(0)
    expect(await sys.printJob.count()).toBe(0)
    // firma A nie zleci na stanowisko firmy B: całe żądanie 404 (stanowisko spoza firmy = nie istnieje)
    sesja.db = a
    const r2 = await przezTrase({ stanowisko: stB.id, klucz: klucz(), pozycje: [{ productId: p.id, kindId: przednia.id, kopie: 1 }] })
    expect(r2.status).toBe(404)
    expect(r2.json.error).toMatch(/stanowiska/)
    expect(await sys.printJob.count()).toBe(0)
  })

  it('limity: 501 kopii i 0 kopii odrzucone przez trasę (400), 500 przechodzi; ponad 200 pozycji = 400; obce żądanie = 403; bez uprawnienia = 404', async () => {
    const { przednia } = await slownik(a)
    const p = await produkt(a)
    await wgraj(a, p.id, przednia.id, await pdf(100, 150))
    const st = await stanowisko(a, 'pakowanie', ['ETYKIETY_1'])
    const poz = (kopie: unknown) => ({ stanowisko: st.id, klucz: klucz(), pozycje: [{ productId: p.id, kindId: przednia.id, kopie }] })
    for (const zle of [501, 0, 1.5, '3']) {
      const r = await przezTrase(poz(zle))
      expect(r.status, String(zle)).toBe(400)
      expect(r.json.error).toMatch(/od 1 do 500/)
    }
    expect(await a.printJob.count()).toBe(0)
    expect((await przezTrase(poz(500))).json.wyniki![0]!.stan).toBe('zlecone')

    const duzo = Array.from({ length: MAKS_POZYCJI_PLIKOW + 1 }, (_, i) => ({ productId: `prod${i}`, kindId: przednia.id, kopie: 1 }))
    const r = await przezTrase({ stanowisko: st.id, klucz: klucz(), pozycje: duzo })
    expect(r.status).toBe(400)
    expect(r.json.error).toMatch(/200/)
    // 200 pozycji mieści się w limicie treści żądania
    const maks = Array.from({ length: MAKS_POZYCJI_PLIKOW }, (_, i) => ({ productId: `c${'x'.repeat(24)}${i}`.slice(0, 64), kindId: `c${'y'.repeat(24)}`, kopie: 500 }))
    expect(parsujPlikiProduktow({ stanowisko: st.id, klucz: klucz(), pozycje: maks })).not.toHaveProperty('blad')
    const r200 = await przezTrase({ stanowisko: st.id, klucz: klucz(), pozycje: maks })
    expect(r200.status).toBe(200)
    expect(r200.json.wyniki).toHaveLength(200)

    const obce = await POST(zadaniePanelu(poz(1), { 'sec-fetch-site': 'cross-site' }) as never)
    expect(obce.status).toBe(403)
    sesja.uprawnienia = new Set(['panel.podglad'])
    expect((await przezTrase(poz(1))).status).toBe(404)
  })

  it('parser: zła treść, brak stanowiska, zły klucz, pusta lista, zły identyfikator, ta sama pozycja dwa razy', () => {
    const ok = { stanowisko: 'st1', klucz: 'klik-pliki-0000000001', pozycje: [{ productId: 'p1', kindId: 'k1', kopie: 1 }] }
    expect(parsujPlikiProduktow(ok)).toEqual({ stationId: 'st1', klucz: ok.klucz, pozycje: [{ productId: 'p1', kindId: 'k1', kopie: 1 }] })
    for (const zle of [null, [], 'x', { ...ok, stanowisko: '../x' }, { ...ok, klucz: 'krotki' }, { ...ok, pozycje: [] }, { ...ok, pozycje: 'p1' }, { ...ok, pozycje: [{ productId: '../p', kindId: 'k1', kopie: 1 }] }, { ...ok, pozycje: [ok.pozycje[0], ok.pozycje[0]] }])
      expect(parsujPlikiProduktow(zle), JSON.stringify(zle)).toHaveProperty('blad')
  })

  it('zapas: BLAD etykiety kurierskiej z rolą zapasową ETYKIETY_1 nie tworzy zapasu; BLAD zlecenia `plik` nie ma zapasu', async () => {
    const st = await stanowisko(a, 'pakowanie', ['A4', 'TERMICZNA_1', 'ETYKIETY_1'])
    const rysuj = async () => ({ pliki: { pdf: Buffer.from('%PDF-1.7 test'), zpl: Buffer.from('^XA^XZ') } })
    const ety = (await utworzZlecenie(a, { stationId: st.id, typ: 'etykieta', zrodlo: 'PANEL', klucz: klucz(), rysuj })).zlecenie
    expect(ety.role).toBe('TERMICZNA_1')
    const raport = (id: string, rolaZapasowa: string) => zadanie(f, st.token, 'POST', `/api/druk/zlecenia/${id}/wynik`, { stanowisko: st.code, wynik: 'BLAD', komunikat: 'Drukarka nie odpowiada', rolaZapasowa })
    const w = await raport(ety.id, 'ETYKIETY_1')
    expect(w.status).toBe(200)
    expect(await a.printJob.count({ where: { fallbackOfId: ety.id } })).toBe(0)
    expect((await a.printJob.findUniqueOrThrow({ where: { id: ety.id } })).resultMessage).toMatch(/bez zlecenia zapasowego/)
    // dla porównania: A4 nadal jest zapasem etykiety
    const ety2 = (await utworzZlecenie(a, { stationId: st.id, typ: 'etykieta', zrodlo: 'PANEL', klucz: klucz(), rysuj })).zlecenie
    await raport(ety2.id, 'A4')
    expect(await a.printJob.count({ where: { fallbackOfId: ety2.id } })).toBe(1)

    const { przednia } = await slownik(a)
    const p = await produkt(a)
    await wgraj(a, p.id, przednia.id, await pdf(100, 150))
    const wp = await zlecPlikiProduktow(a, KTO, { stationId: st.id, klucz: klucz(), pozycje: [{ productId: p.id, kindId: przednia.id, kopie: 1 }] }, { env: ENV })
    const jobId = wp.wyniki[0]!.jobId!
    await raport(jobId, 'A4')
    expect(await a.printJob.count({ where: { fallbackOfId: jobId } })).toBe(0)
    // bajty kopii pliku produktu znikają zaraz po wyniku (źródło zostaje w magazynie firmy)
    expect(await a.printJobFile.count({ where: { jobId } })).toBe(0)
  })
})

describe('druk masowy z listy produktów (osoba z samym `pakowanie.stanowisko`)', () => {
  it('dwa produkty i dwa rodzaje: pozycje z funkcji listy (nadpisana liczba przy produkcie) → zlecenia z właściwą liczbą kopii; para bez pliku pominięta, a wysłana wprost = brak-pliku', async () => {
    const { pozycjeDrukuListy, POZYCJI_NA_ZADANIE, POWOD_ZA_DUZO_DANYCH: powodListy } = await import('@/lib/produkty/pliki-druku-lista')
    const { plikiProduktow } = await import('@/lib/produkty/pliki-druku')
    expect(POZYCJI_NA_ZADANIE).toBe(MAKS_POZYCJI_PLIKOW)
    expect(powodListy).toBe(POWOD_ZA_DUZO_DANYCH)
    expect(sesja.uprawnienia.has('produkty.dodawanie')).toBe(false)
    const { przednia, tylna } = await slownik(a)
    const p1 = await produkt(a)
    const p2 = await produkt(a)
    await wgraj(a, p1.id, przednia.id, await pdf(100, 150, 'p1-przod'))
    await wgraj(a, p1.id, tylna.id, await pdf(100, 150, 'p1-tyl'))
    await wgraj(a, p2.id, przednia.id, await pdf(100, 150, 'p2-przod'))
    const st = await stanowisko(a, 'pakowanie', ['A4', 'ETYKIETY_1', 'TERMICZNA_2'])

    // mapa produkt → rodzaje z plikiem, jak na stronie listy
    const mapa: Record<string, string[]> = {}
    for (const f of await plikiProduktow(a, [p1.id, p2.id], [przednia.id, tylna.id])) (mapa[f.productId] ??= []).push(f.kindId)
    const plan = pozycjeDrukuListy({ zaznaczone: [p1.id, p2.id], rodzaje: [przednia.id, tylna.id], pliki: mapa, sztuk: '3', nadpisania: { [p1.id]: '', [p2.id]: '7' } })
    expect(plan.ok).toBe(true)
    if (!plan.ok) return
    expect(plan.bezPliku).toEqual([{ productId: p2.id, rodzaje: [tylna.id] }])
    expect(plan.sztukRazem).toBe(13)
    expect(plan.paczki).toHaveLength(1)

    const r = await przezTrase({ stanowisko: st.id, klucz: klucz(), pozycje: plan.paczki[0] })
    expect(r.status).toBe(200)
    expect(r.json.wyniki!.map((w) => w.stan)).toEqual(['zlecone', 'zlecone', 'zlecone'])
    const joby = await a.printJob.findMany({ where: { type: 'plik' }, orderBy: { copies: 'asc' } })
    expect(joby.map((j) => [j.summary, j.copies, j.role])).toEqual(
      expect.arrayContaining([
        [`Etykieta przednia: ${p1.sku} × 3`, 3, 'ETYKIETY_1'],
        [`Etykieta tylna: ${p1.sku} × 3`, 3, 'TERMICZNA_2'],
        [`Etykieta przednia: ${p2.sku} × 7`, 7, 'ETYKIETY_1'],
      ]),
    )
    expect(joby).toHaveLength(3)

    const brak = await przezTrase({ stanowisko: st.id, klucz: klucz(), pozycje: [{ productId: p2.id, kindId: tylna.id, kopie: 1 }] })
    expect(brak.status).toBe(200)
    expect(brak.json.wyniki).toEqual([expect.objectContaining({ productId: p2.id, kindId: tylna.id, stan: 'brak-pliku' })])
    expect(await a.printJob.count({ where: { type: 'plik' } })).toBe(3)
  })
})

describe('druk plików produktów: obciążenie, kolejność i drukarka etykiet kolorowych', () => {
  it('łączny rozmiar plików w jednym żądaniu najwyżej 200 MiB: pozycje ponad próg = błąd bez zlecenia, wcześniejsze idą', async () => {
    const { przednia } = await slownik(a)
    const produkty = [await produkt(a), await produkt(a), await produkt(a), await produkt(a)]
    for (const p of produkty) await wgraj(a, p.id, przednia.id, await pdf(100, 150))
    // rozmiar z wiersza pliku (bez czytania bajtów): trzy pliki po 90 MiB i jeden mały
    await sys.productPrintFile.updateMany({ where: { productId: { in: produkty.slice(0, 3).map((p) => p.id) } }, data: { size: 90 * 1024 * 1024 } })
    const st = await stanowisko(a, 'pakowanie', ['ETYKIETY_1'])
    const r = await przezTrase({ stanowisko: st.id, klucz: klucz(), pozycje: produkty.map((p) => ({ productId: p.id, kindId: przednia.id, kopie: 1 })) })
    expect(r.status).toBe(200)
    expect(r.json.wyniki!.map((w) => w.stan)).toEqual(['zlecone', 'zlecone', 'blad', 'blad'])
    for (const w of r.json.wyniki!.slice(2)) {
      expect(w.powod).toBe('Za dużo danych w jednym zleceniu. Zleć pozostałe pliki osobno.')
      expect(w.jobId).toBeUndefined()
    }
    expect(await a.printJob.count()).toBe(2)
  })

  it('po wyniku OK bajty zlecenia `plik` znikają z kopii zlecenia; sprzątanie usuwa je od razu także po wygaśnięciu; plik produktu zostaje', async () => {
    const { przednia } = await slownik(a)
    const p = await produkt(a)
    await wgraj(a, p.id, przednia.id, await pdf(100, 150))
    const st = await stanowisko(a, 'pakowanie', ['ETYKIETY_1'])
    const w = await zlecPlikiProduktow(a, KTO, { stationId: st.id, klucz: klucz(), pozycje: [{ productId: p.id, kindId: przednia.id, kopie: 1 }] }, { env: ENV })
    const jobId = w.wyniki[0]!.jobId!
    expect(await a.printJobFile.count({ where: { jobId } })).toBe(1)
    const ok = await zadanie(f, st.token, 'POST', `/api/druk/zlecenia/${jobId}/wynik`, { stanowisko: st.code, wynik: 'OK' })
    expect(ok.status).toBe(200)
    expect(await a.printJob.findUniqueOrThrow({ where: { id: jobId } })).toMatchObject({ status: 'OK' })
    expect(await a.printJobFile.count({ where: { jobId } })).toBe(0)
    expect(await a.productPrintFile.count({ where: { productId: p.id, active: true } })).toBe(1)

    const { sprzatajDruk } = await import('@/lib/druk/zlecenia')
    const w2 = await zlecPlikiProduktow(a, KTO, { stationId: st.id, klucz: klucz(), pozycje: [{ productId: p.id, kindId: przednia.id, kopie: 1 }] }, { env: ENV })
    const job2 = w2.wyniki[0]!.jobId!
    await sprzatajDruk(a, new Date(Date.now() + 9 * 3600_000))
    expect(await a.printJob.findUniqueOrThrow({ where: { id: job2 } })).toMatchObject({ status: 'WYGASLO' })
    expect(await a.printJobFile.count({ where: { jobId: job2 } })).toBe(0)
  })

  it('kolejka programu druku: zlecenia `plik` po pozostałych typach; etykieta zlecona po 60 plikach jest pierwsza w pierwszej odpowiedzi (limit 50)', async () => {
    const st = await stanowisko(a, 'pakowanie', ['TERMICZNA_1', 'ETYKIETY_1'])
    const bajty = await pdf(100, 150)
    const start = teraz.getTime() - 120_000
    for (let i = 0; i < 60; i++)
      await utworzZlecenie(a, { stationId: st.id, typ: 'plik', zrodlo: 'PANEL', klucz: klucz(), kopie: 1, now: new Date(start + i * 1000), rysuj: async () => ({ pliki: { pdf: bajty } }) })
    const ety = (await utworzZlecenie(a, { stationId: st.id, typ: 'etykieta', zrodlo: 'PANEL', klucz: klucz(), now: new Date(start + 61_000), rysuj: async () => ({ pliki: { zpl: Buffer.from('^XA^XZ') } }) })).zlecenie
    const lista = await zadanie(f, st.token, 'GET', `/api/druk/zlecenia?stanowisko=${st.code}`)
    expect(lista.status).toBe(200)
    const zlecenia = ((await lista.json()) as { zlecenia: { id: string; typ: string; utworzono: string }[] }).zlecenia
    expect(zlecenia).toHaveLength(50)
    expect(zlecenia[0]).toMatchObject({ id: ety.id, typ: 'etykieta' })
    // pliki w kolejności utworzenia
    const pliki = zlecenia.slice(1).map((z) => z.utworzono)
    expect(pliki).toEqual([...pliki].sort())
    expect(zlecenia.slice(1).every((z) => z.typ === 'plik')).toBe(true)
  })

  it('drukarka etykiet kolorowych tylko dla plików produktów: przypisanie innego rodzaju odrzucone, zlecenie z jawną rolą i z routingu zapisanego z pominięciem formularza też', async () => {
    const { ustawRouting } = await import('@/lib/druk/stanowiska')
    const { rolaDozwolonaDlaTypu, MSG_ETYKIETY_TYLKO_PLIKI } = await import('@/lib/druk/role')
    expect(MSG_ETYKIETY_TYLKO_PLIKI).toBe('Drukarka etykiet kolorowych drukuje tylko pliki produktów.')
    const st = await stanowisko(a, 'pakowanie', ['A4', 'TERMICZNA_1', 'ETYKIETY_1'])
    for (const typ of ['karta', 'lista', 'spis', 'etykieta'] as const) {
      expect(rolaDozwolonaDlaTypu(typ, 'ETYKIETY_1'), typ).toBe(false)
      expect(rolaDozwolonaDlaTypu(typ, 'A4'), typ).toBe(true)
      await expect(ustawRouting(a, st.id, { [typ]: 'ETYKIETY_1' }, USER), typ).rejects.toMatchObject({ status: 400, message: MSG_ETYKIETY_TYLKO_PLIKI })
    }
    // typ `plik` dalej wolno przypisać do A4 i termicznej
    for (const rola of ['ETYKIETY_1', 'A4', 'TERMICZNA_1']) expect(rolaDozwolonaDlaTypu('plik', rola)).toBe(true)
    await ustawRouting(a, st.id, { plik: 'TERMICZNA_1' }, USER)
    await ustawRouting(a, st.id, { plik: 'A4' }, USER)
    expect(((await a.printStation.findUniqueOrThrow({ where: { id: st.id } })).routing as Record<string, unknown>).plik).toBe('A4')

    const rysuj = async () => ({ pliki: { pdf: Buffer.from('%PDF-1.7 test'), zpl: Buffer.from('^XA^XZ') } })
    await expect(utworzZlecenie(a, { stationId: st.id, typ: 'etykieta', zrodlo: 'PANEL', rola: 'ETYKIETY_1', klucz: klucz(), rysuj })).rejects.toMatchObject({ status: 409, message: MSG_ETYKIETY_TYLKO_PLIKI })
    // routing zapisany wprost w bazie (z pominięciem ustawRouting) nie wyśle etykiety kurierskiej na etykiety kolorowe
    await a.printStation.update({ where: { id: st.id }, data: { routing: { etykieta: 'ETYKIETY_1' } } })
    await expect(utworzZlecenie(a, { stationId: st.id, typ: 'etykieta', zrodlo: 'PANEL', klucz: klucz(), rysuj })).rejects.toMatchObject({ status: 409, message: MSG_ETYKIETY_TYLKO_PLIKI })
    expect(await a.printJob.count()).toBe(0)
  })

  it('pliki przypisane do drukarki innego stanowiska ze starym programem druku: odmowa z nazwą tamtego stanowiska, bez zlecenia', async () => {
    const { przednia } = await slownik(a)
    const p = await produkt(a)
    await wgraj(a, p.id, przednia.id, await pdf(100, 150))
    const biuro = await stanowisko(a, 'biuro', ['A4', 'ETYKIETY_1'], '0.2.9')
    const st = await stanowisko(a, 'pakowanie', ['A4', 'TERMICZNA_1'])
    await a.printStation.update({ where: { id: st.id }, data: { routing: { plik: { stanowisko: biuro.id, rola: 'ETYKIETY_1' } } } })
    const r = await przezTrase({ stanowisko: st.id, klucz: klucz(), pozycje: [{ productId: p.id, kindId: przednia.id, kopie: 1 }] })
    expect(r.status).toBe(409)
    expect(r.json.error).toContain('Stanowisko „Stanowisko biuro” ma program druku w wersji 0.2.9')
    expect(await a.printJob.count()).toBe(0)
  })

  it('rodzaj z jawną drukarką, której wybrane stanowisko nie ma: komunikat z nazwą rodzaju i podpowiedzią', async () => {
    const { przednia, tylna } = await slownik(a)
    const p = await produkt(a)
    await wgraj(a, p.id, tylna.id, await pdf(50, 30))
    await wgraj(a, p.id, przednia.id, await pdf(100, 150))
    const st = await stanowisko(a, 'pakowanie', ['ETYKIETY_1'])
    const w = await zlecPlikiProduktow(a, KTO, { stationId: st.id, klucz: klucz(), pozycje: [{ productId: p.id, kindId: tylna.id, kopie: 1 }, { productId: p.id, kindId: przednia.id, kopie: 1 }] }, { env: ENV })
    expect(w.wyniki[0]).toMatchObject({ stan: 'blad', powod: 'Rodzaj „Etykieta tylna” ma ustawioną drukarkę, której nie ma na tym stanowisku. Wybierz inne stanowisko albo zmień drukarkę rodzaju w Ustawieniach.' })
    expect(w.wyniki[1]).toMatchObject({ stan: 'zlecone' })
    // gdy dotyczy to wszystkich pozycji, całe żądanie dostaje jeden komunikat
    const r = await przezTrase({ stanowisko: st.id, klucz: klucz(), pozycje: [{ productId: p.id, kindId: tylna.id, kopie: 1 }] })
    expect(r.status).toBe(409)
    expect(r.json.error).toMatch(/^Rodzaj „Etykieta tylna” ma ustawioną drukarkę/)
  })

  it('stanowisko wyłączone albo nieistniejące = błąd całego żądania; powtórka klucza po błędzie druku zwraca to samo zlecenie jako błąd', async () => {
    const { przednia } = await slownik(a)
    const p = await produkt(a)
    await wgraj(a, p.id, przednia.id, await pdf(100, 150))
    const st = await stanowisko(a, 'pakowanie', ['ETYKIETY_1'])
    const poz = [{ productId: p.id, kindId: przednia.id, kopie: 1 }]
    expect((await przezTrase({ stanowisko: 'nieistniejace', klucz: klucz(), pozycje: poz })).status).toBe(404)

    const k = klucz()
    const w1 = await zlecPlikiProduktow(a, KTO, { stationId: st.id, klucz: k, pozycje: poz }, { env: ENV })
    const jobId = w1.wyniki[0]!.jobId!
    await zadanie(f, st.token, 'POST', `/api/druk/zlecenia/${jobId}/wynik`, { stanowisko: st.code, wynik: 'BLAD', komunikat: 'Brak materiału w drukarce' })
    const w2 = await zlecPlikiProduktow(a, KTO, { stationId: st.id, klucz: k, pozycje: poz }, { env: ENV })
    expect(w2.wyniki[0]).toMatchObject({ stan: 'blad', jobId, powod: expect.stringContaining('Brak materiału w drukarce') })
    expect(await a.printJob.count()).toBe(1)

    await a.printStation.update({ where: { id: st.id }, data: { disabledAt: new Date() } })
    const r = await przezTrase({ stanowisko: st.id, klucz: klucz(), pozycje: poz })
    expect(r.status).toBe(409)
    expect(r.json.error).toMatch(/wyłączone/)
    expect(await a.printJob.count()).toBe(1)
  })

  it('powtórka kliknięcia po zmianie stanu stanowiska: pozycje już zlecone wracają jako te same zlecenia, nowa pozycja dostaje błąd, nic się nie dubluje', async () => {
    const { przednia } = await slownik(a)
    const p1 = await produkt(a)
    const p2 = await produkt(a)
    await wgraj(a, p1.id, przednia.id, await pdf(100, 150))
    await wgraj(a, p2.id, przednia.id, await pdf(100, 150))
    const st = await stanowisko(a, 'pakowanie', ['ETYKIETY_1'])
    const k = klucz()
    const poz1 = { productId: p1.id, kindId: przednia.id, kopie: 4 }
    const poz2 = { productId: p2.id, kindId: przednia.id, kopie: 2 }
    const w1 = await zlecPlikiProduktow(a, KTO, { stationId: st.id, klucz: k, pozycje: [poz1] }, { env: ENV })
    expect(w1.wyniki[0]).toMatchObject({ stan: 'zlecone' })
    const jobId = w1.wyniki[0]!.jobId!

    // drukarka zniknęła z raportu stanowiska (jak po awarii komputera): powtórka nie może zgubić zlecenia
    await a.printStation.update({ where: { id: st.id }, data: { printers: [] } })
    const w2 = await zlecPlikiProduktow(a, KTO, { stationId: st.id, klucz: k, pozycje: [poz1, poz2] }, { env: ENV })
    expect(w2.wyniki[0]).toMatchObject({ stan: 'zlecone', jobId })
    expect(w2.wyniki[1]).toMatchObject({ stan: 'blad' })
    expect(await a.printJob.count()).toBe(1)

    // stanowisko wyłączone: to samo kliknięcie dalej zwraca istniejące zlecenie, nowe kliknięcie = błąd całego żądania
    await a.printStation.update({ where: { id: st.id }, data: { disabledAt: new Date() } })
    const r = await przezTrase({ stanowisko: st.id, klucz: k, pozycje: [poz1, poz2] })
    expect(r.status).toBe(200)
    expect(r.json.wyniki![0]).toMatchObject({ stan: 'zlecone', jobId })
    expect(r.json.wyniki![1]).toMatchObject({ stan: 'blad', powod: expect.stringMatching(/wyłączone/) })
    expect((await przezTrase({ stanowisko: st.id, klucz: klucz(), pozycje: [poz1] })).status).toBe(409)
    expect(await a.printJob.count()).toBe(1)
  })
})
