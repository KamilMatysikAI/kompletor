// Karta produktu, etykiety z szablonu: zapis pól „Skład / opis na etykietę” i „Masa netto na etykiecie” akcją karty,
// „Wygeneruj i przypnij” (akcja co=generuj: plik przypięty z datą i partią, produkt bez składu pominięty z powodem,
// zła data, brak uprawnienia), trasa podglądu GET /api/produkty/pliki-druku/podglad-szablonu (PDF, zła data 400,
// produkt innej firmy 404, bez sesji 401) i widok sekcji (data na etykiecie, ostrzeżenia, formularz generowania,
// odnośnik do składu). Sesja z atrapy kontekstu panelu, dane fikcyjne.
import type { PrismaClient } from '@prisma/client'
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { DaneKarty } from '@/app/(panel)/produkty/[id]/edycja'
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
const { zapiszKarte } = await import('@/app/(panel)/produkty/[id]/produkt-akcje')
const { GET } = await import('@/app/api/produkty/pliki-druku/podglad-szablonu/route')
const { PlikiDruku } = await import('@/app/(panel)/produkty/[id]/pliki-druku')
const { listaProduktu, zapiszRodzaje } = await import('@/lib/produkty/pliki-druku')

const a = testDb()
const b = testDb({ organizationId: ORG_B })
const START = { ok: false, komunikat: null }
const DATA = '2099-06-30'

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

function formularz(o: Record<string, string>): FormData {
  const f = new FormData()
  for (const [k, v] of Object.entries(o)) f.set(k, v)
  return f
}

let nr = 0
async function produkt(db: PrismaClient, labelText: string | null = 'Skład: składnik 1, składnik 2') {
  nr++
  return db.product.create({ data: { sku: `SZ-P-${nr}`, kind: 'STOCKED', unit: 'SZT', nameAccounting: `Produkt ${nr}`, title: `Produkt ${nr}`, labelText, labelNetWeight: '50 g' } })
}
async function rodzajSzablonu(db: PrismaClient, partia = true) {
  await zapiszRodzaje(db, [{ id: null, name: 'Etykieta tylna', defaultCopies: 1, role: null, widthMm: 60, heightMm: 40, source: 'SZABLON', templateFooter: 'Przechowywać w suchym miejscu.', templateShowBatch: partia }], 'u')
  return (await db.printFileKind.findFirstOrThrow({ where: { name: 'Etykieta tylna' } })).id
}

describe('karta produktu: pola etykiety', () => {
  it('akcja karty zapisuje skład i masę na etykietę, pusty tekst czyści, za długi skład = błąd przy polu', async () => {
    const p = await produkt(a, null)
    const r = await zapiszKarte({ ok: false, error: null, field: null }, formularz({ produkt: p.id, etykieta_sklad: 'Skład: składnik 1\r\nskładnik 2 ', etykieta_masa: ' 50   g ' }))
    expect(r).toMatchObject({ ok: true, zmiany: 1 }) // masa była już „50 g”
    expect(await a.product.findUniqueOrThrow({ where: { id: p.id } })).toMatchObject({ labelText: 'Skład: składnik 1\nskładnik 2', labelNetWeight: '50 g' })
    const zaDlugi = await zapiszKarte({ ok: false, error: null, field: null }, formularz({ produkt: p.id, etykieta_sklad: 'x'.repeat(2001) }))
    expect(zaDlugi).toMatchObject({ ok: false, field: 'etykieta_sklad' })
    await zapiszKarte({ ok: false, error: null, field: null }, formularz({ produkt: p.id, etykieta_sklad: '', etykieta_masa: '' }))
    expect(await a.product.findUniqueOrThrow({ where: { id: p.id } })).toMatchObject({ labelText: null, labelNetWeight: null })
  })
})

describe('karta produktu: tytuł i sposób przygotowania na etykiecie', () => {
  it('akcja karty zapisuje tytuł (dwie linie) i przygotowanie (akapity) z historią zmian; puste czyści; za długie = błąd przy polu', async () => {
    const p = await produkt(a, null)
    const r = await zapiszKarte(
      { ok: false, error: null, field: null },
      formularz({ produkt: p.id, etykieta_tytul: ' Produkt A \r\n\r\n wariant  pierwszy ', etykieta_przygotowanie: 'Sposób przygotowania:\r\n1. krok pierwszy\r\n2. krok drugi ' }),
    )
    expect(r).toMatchObject({ ok: true, zmiany: 2 })
    expect(await a.product.findUniqueOrThrow({ where: { id: p.id } })).toMatchObject({ labelTitle: 'Produkt A\nwariant pierwszy', labelBrewing: 'Sposób przygotowania:\n1. krok pierwszy\n2. krok drugi' })
    const wpis = await a.auditLog.findFirst({ where: { entity: 'Product', entityId: p.id }, orderBy: { createdAt: 'desc' } })
    expect(JSON.stringify(wpis)).toContain('labelBrewing')
    expect(JSON.stringify(wpis)).toContain('labelTitle')
    expect(await zapiszKarte({ ok: false, error: null, field: null }, formularz({ produkt: p.id, etykieta_tytul: 'x'.repeat(121) }))).toMatchObject({ ok: false, field: 'etykieta_tytul' })
    expect(await zapiszKarte({ ok: false, error: null, field: null }, formularz({ produkt: p.id, etykieta_przygotowanie: 'x'.repeat(601) }))).toMatchObject({ ok: false, field: 'etykieta_przygotowanie' })
    await zapiszKarte({ ok: false, error: null, field: null }, formularz({ produkt: p.id, etykieta_tytul: '  ', etykieta_przygotowanie: '' }))
    expect(await a.product.findUniqueOrThrow({ where: { id: p.id } })).toMatchObject({ labelTitle: null, labelBrewing: null })
  })
})

describe('karta produktu: „Wygeneruj i przypnij”', () => {
  it('rodzaj z datą miesięczną: data rrrr-mm, plik z „mm.rrrr”, ostrzeżenie o bieżącym albo następnym miesiącu', async () => {
    await zapiszRodzaje(a, [{ id: null, name: 'Etykieta mała', defaultCopies: 1, role: null, widthMm: 58, heightMm: 43, source: 'SZABLON', templateDateFormat: 'MIESIAC' }], 'u')
    const kindId = (await a.printFileKind.findFirstOrThrow({ where: { name: 'Etykieta mała' } })).id
    const p = await produkt(a)
    const r = await akcjaPlikowDruku(START, formularz({ co: 'generuj', produkt: p.id, rodzaj: kindId, data: '2099-04' }))
    expect(r).toEqual({ ok: true, komunikat: 'Etykieta z datą 04.2099 wygenerowana i przypięta do produktu.' })
    expect((await listaProduktu(a, p.id))[0]).toMatchObject({ labelDate: '04.2099' })
    const teraz = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Warsaw', year: 'numeric', month: '2-digit' }).format(new Date()).slice(0, 7)
    const biezacy = await akcjaPlikowDruku(START, formularz({ co: 'generuj', produkt: p.id, rodzaj: kindId, data: teraz }))
    expect(biezacy.komunikat).toContain('bieżący albo następny miesiąc')
    expect((await akcjaPlikowDruku(START, formularz({ co: 'generuj', produkt: p.id, rodzaj: kindId, data: DATA }))).ok).toBe(false)
  })

  it('generuje etykietę dla produktu, przypina z datą i partią, drugi raz podmienia (poprzedni do archiwum)', async () => {
    const kindId = await rodzajSzablonu(a)
    const p = await produkt(a)
    const r = await akcjaPlikowDruku(START, formularz({ co: 'generuj', produkt: p.id, rodzaj: kindId, data: DATA, partia: '12' }))
    expect(r).toEqual({ ok: true, komunikat: 'Etykieta z datą 30.06.2099 (partia 12) wygenerowana i przypięta do produktu.' })
    const [plik] = await listaProduktu(a, p.id)
    expect(plik).toMatchObject({ kindId, generated: true, labelDate: '30.06.2099', labelBatch: '12', active: true })
    const r2 = await akcjaPlikowDruku(START, formularz({ co: 'generuj', produkt: p.id, rodzaj: kindId, data: '2099-07-31' }))
    expect(r2.ok).toBe(true)
    expect(r2.komunikat).toContain('Poprzedni plik jest w archiwum.')
    expect((await listaProduktu(a, p.id)).map((f) => [f.labelDate, f.labelBatch])).toEqual([['31.07.2099', null]])
  })

  it('produkt bez składu: nic nie powstaje, komunikat z powodem; zła albo miniona data: odmowa', async () => {
    const kindId = await rodzajSzablonu(a)
    const p = await produkt(a, null)
    expect(await akcjaPlikowDruku(START, formularz({ co: 'generuj', produkt: p.id, rodzaj: kindId, data: DATA }))).toEqual({ ok: false, komunikat: 'Nie wygenerowano: Uzupełnij skład / opis na etykietę.' })
    const q = await produkt(a)
    expect(await akcjaPlikowDruku(START, formularz({ co: 'generuj', produkt: q.id, rodzaj: kindId, data: '2000-01-01' }))).toMatchObject({ ok: false, komunikat: 'Data na etykiecie nie może być w przeszłości.' })
    expect(await akcjaPlikowDruku(START, formularz({ co: 'generuj', produkt: q.id, rodzaj: kindId, data: '' }))).toMatchObject({ ok: false })
    expect(await a.productPrintFile.count()).toBe(0)
  })

  it('produkt innej firmy: pominięty, nic nie powstaje', async () => {
    const kindId = await rodzajSzablonu(a)
    const obcy = await produkt(b)
    const r = await akcjaPlikowDruku(START, formularz({ co: 'generuj', produkt: obcy.id, rodzaj: kindId, data: DATA }))
    expect(r).toEqual({ ok: false, komunikat: 'Nie wygenerowano: Nie ma takiego produktu.' })
    expect(await a.productPrintFile.count()).toBe(0)
  })

  it('bez `produkty.dodawanie` akcja odmawia i nic nie zapisuje', async () => {
    const kindId = await rodzajSzablonu(a)
    const p = await produkt(a)
    sesja.uprawnienia = new Set(['panel.podglad', 'pakowanie.stanowisko'])
    await expect(akcjaPlikowDruku(START, formularz({ co: 'generuj', produkt: p.id, rodzaj: kindId, data: DATA }))).rejects.toThrow(/brak uprawnienia produkty.dodawanie/)
    expect(await a.productPrintFile.count()).toBe(0)
  })
})

describe('trasa podglądu etykiety z szablonu', () => {
  const podglad = (q: Record<string, string>) => GET(new Request(`http://localhost/api/produkty/pliki-druku/podglad-szablonu?${new URLSearchParams(q)}`))

  it('200 z PDF-em bez zapisu; zła data 400 z komunikatem; produkt innej firmy 404; bez uprawnienia 404; bez sesji 401', async () => {
    const kindId = await rodzajSzablonu(a)
    const p = await produkt(a)
    const ok = await podglad({ kindId, productId: p.id, data: DATA, partia: 'A1' })
    expect(ok.status).toBe(200)
    expect(ok.headers.get('Content-Type')).toBe('application/pdf')
    expect(ok.headers.get('Cache-Control')).toBe('private, no-store')
    expect(ok.headers.get('X-Content-Type-Options')).toBe('nosniff')
    expect(Buffer.from(await ok.arrayBuffer()).subarray(0, 5).toString()).toBe('%PDF-')
    expect(await a.productPrintFile.count()).toBe(0)

    const zla = await podglad({ kindId, productId: p.id, data: '2099-02-31' })
    expect(zla.status).toBe(400)
    expect(await zla.text()).toBe('Podaj prawdziwą datę w formacie rrrr-mm-dd.')
    expect((await podglad({ kindId, productId: p.id, data: '2000-01-01' })).status).toBe(400)
    const bezSkladu = await produkt(a, null)
    expect((await podglad({ kindId, productId: bezSkladu.id, data: DATA })).status).toBe(400)

    const obcy = await produkt(b)
    expect((await podglad({ kindId, productId: obcy.id, data: DATA })).status).toBe(404)
    expect((await podglad({ kindId: '../x', productId: p.id, data: DATA })).status).toBe(404)

    sesja.uprawnienia = new Set(['panel.podglad', 'pakowanie.stanowisko'])
    expect((await podglad({ kindId, productId: p.id, data: DATA })).status).toBe(404)
    sesja.uprawnienia = null
    expect((await podglad({ kindId, productId: p.id, data: DATA })).status).toBe(401)
  })
})

describe('widok sekcji: rodzaj z szablonu', () => {
  async function html(props: Partial<Parameters<typeof PlikiDruku>[0]>) {
    const { renderToStaticMarkup } = await import('react-dom/server')
    const { createElement } = await import('react')
    return renderToStaticMarkup(createElement(PlikiDruku, { produkt: 'p1', rodzaje: RODZAJE, pliki: [], canEdit: true, canPrint: false, canSettings: true, maxMb: 20, maSklad: true, ...props }))
  }
  const RODZAJE = [{ id: 'r1', nazwa: 'Etykieta tylna', domyslnieSztuk: 1, szerMm: 60, wysMm: 40, zSzablonu: true, partia: true }]
  const PLIK = {
    id: '00000000-0000-4000-8000-000000000001',
    rodzajId: 'r1',
    nazwa: 'Etykieta tylna SZ-P-1 30.06.2027.pdf',
    rozmiar: 2048,
    stron: 1,
    szerMm: 60,
    wysMm: 40,
    dodano: '2026-12-15T10:00:00Z',
    zSzablonu: true,
    dataNaEtykiecie: '30.06.2027',
    partia: '12',
    stanDaty: null,
  } as const

  it('plik z szablonu: data i partia, formularz generowania z datą i partią, wgranie własnego pliku jako mniej eksponowane', async () => {
    const h = await html({ pliki: [PLIK] })
    expect(h).toContain('z szablonu · data na etykiecie <b>30.06.2027</b> · partia 12')
    expect(h).toContain('type="date"')
    expect(h).not.toContain('type="month"')
    expect(h).toContain('name="partia"')
    expect(h).toContain('Podgląd')
    expect(h).toContain('Wygeneruj i przypnij')
    expect(h).toContain('albo wgraj własny plik')
    expect(h).not.toContain('data-data-minela')
    expect(h).not.toContain('data-data-blisko')
  })

  it('rodzaj z datą miesięczną: pole miesiąca zamiast daty', async () => {
    const h = await html({ rodzaje: [{ ...RODZAJE[0]!, dataMiesiac: true }] })
    expect(h).toContain('type="month"')
    expect(h).not.toContain('type="date"')
    expect(h).toContain('Data na etykiecie (miesiąc i rok)')
  })

  it('data minęła: czerwone ostrzeżenie; blisko: spokojne ostrzeżenie', async () => {
    expect(await html({ pliki: [{ ...PLIK, stanDaty: 'minela' }] })).toContain('Data na etykiecie minęła. Wygeneruj etykietę z nową datą.')
    expect(await html({ pliki: [{ ...PLIK, stanDaty: 'blisko' }] })).toContain('Do daty na etykiecie zostało mniej niż 30 dni.')
  })

  it('r1: nieaktualna etykieta ostrzega (bez blokady druku); rodzaj przełączony na PDF z minioną datą nie radzi generowania; formularz mówi o zapisanych danych', async () => {
    const h = await html({ pliki: [{ ...PLIK, nieaktualna: true }] })
    expect(h).toContain('data-nieaktualna')
    expect(h).toContain('Skład albo szablon zmienił się po wygenerowaniu etykiety. Wygeneruj ją ponownie.')
    expect(h).toContain('z zapisanych danych produktu')
    expect(await html({ pliki: [PLIK] })).not.toContain('data-nieaktualna')
    const plik = await html({ rodzaje: [{ ...RODZAJE[0]!, zSzablonu: false }], pliki: [{ ...PLIK, stanDaty: 'minela' }] })
    expect(plik).toContain('Data na etykiecie minęła. Wgraj nowy plik.')
    expect(plik).not.toContain('Wygeneruj etykietę z nową datą')
  })

  it('produkt bez składu: zamiast formularza odnośnik do pola; bez partii w rodzaju: bez pola partii; bez uprawnienia: bez generowania', async () => {
    const bez = await html({ maSklad: false })
    expect(bez).toContain('href="#k-etykieta-sklad"')
    expect(bez).not.toContain('Wygeneruj i przypnij')
    expect(await html({ rodzaje: [{ ...RODZAJE[0]!, partia: false }] })).not.toContain('name="partia"')
    const tylkoDruk = await html({ pliki: [PLIK], canEdit: false, canPrint: true })
    expect(tylkoDruk).not.toContain('Wygeneruj i przypnij')
    expect(tylkoDruk).not.toContain('albo wgraj własny plik')
    expect(tylkoDruk).toContain('data na etykiecie')
  })
})

describe('karta produktu: kolor na etykiecie i krótka nazwa w zestawie', () => {
  it('akcja karty zapisuje kolor (wielkie litery) i krótką nazwę, puste czyści; zły kolor i za długa nazwa = błąd przy polu', async () => {
    const p = await produkt(a)
    const r = await zapiszKarte({ ok: false, error: null, field: null }, formularz({ produkt: p.id, etykieta_kolor: '#bfd15c', etykieta_krotka_nazwa: '  Produkt   A ' }))
    expect(r).toMatchObject({ ok: true, zmiany: 2 })
    expect(await a.product.findUniqueOrThrow({ where: { id: p.id } })).toMatchObject({ labelDotColor: '#BFD15C', labelShortName: 'Produkt A' })
    expect(await zapiszKarte({ ok: false, error: null, field: null }, formularz({ produkt: p.id, etykieta_kolor: 'zielony' }))).toMatchObject({ ok: false, field: 'etykieta_kolor' })
    expect(await zapiszKarte({ ok: false, error: null, field: null }, formularz({ produkt: p.id, etykieta_krotka_nazwa: 'x'.repeat(61) }))).toMatchObject({ ok: false, field: 'etykieta_krotka_nazwa' })
    expect(await a.product.findUniqueOrThrow({ where: { id: p.id } })).toMatchObject({ labelDotColor: '#BFD15C', labelShortName: 'Produkt A' })
    await zapiszKarte({ ok: false, error: null, field: null }, formularz({ produkt: p.id, etykieta_kolor: '', etykieta_krotka_nazwa: ' ' }))
    expect(await a.product.findUniqueOrThrow({ where: { id: p.id } })).toMatchObject({ labelDotColor: null, labelShortName: null })
  })

  it('widok karty: pola z wartościami; zestaw bez własnego składu mówi o składzie ze składników i wymienia SKU bez składu', async () => {
    const { renderToStaticMarkup } = await import('react-dom/server')
    const { EdycjaKarty } = await import('@/app/(panel)/produkty/[id]/edycja')
    const { createElement } = await import('react')
    const d: DaneKarty = {
      id: 'p1', sku: 'ZESTAW-1', kind: 'BUNDLE', unit: 'SZT', zWfirmy: false, skuEdytowalne: true, skuGdzie: null, title: 'Zestaw', nameAccounting: 'Zestaw', ean: '', opis: '',
      etykietaTytul: '', etykietaSklad: '', etykietaPrzygotowanie: '', etykietaMasa: '', etykietaKolor: '#AABBCC', etykietaKrotkaNazwa: 'Krótka', zestawBezSkladu: ['SKL-2', 'SKL-5'],
      pokazEtykiete: true, cena: '', vat: '', netto: '', waga: '', dlugosc: '', szerokosc: '', wysokosc: '', prog: '', lokalizacja: '', grupa: '', maStan: false,
      przedsprzedaz: false, przedsprzedazLimit: '', przedsprzedazOd: '', przedsprzedazBezLimitu: false,
    }
    const html = renderToStaticMarkup(createElement(EdycjaKarty, { d: { ...d }, canEdit: true, ai: false }))
    expect(html).toContain('Kolor na etykiecie')
    expect(html).toContain('name="etykieta_kolor" value="#AABBCC"')
    expect(html).toContain('Krótka nazwa w zestawie')
    expect(html).toContain('name="etykieta_krotka_nazwa" value="Krótka"')
    expect(html).toContain('weźmie pozycje ze składników zestawu')
    expect(html).toContain('Bez składu na etykietę: SKL-2, SKL-5')
    const wszystkie = renderToStaticMarkup(createElement(EdycjaKarty, { d: { ...d, zestawBezSkladu: [] }, canEdit: true, ai: false }))
    expect(wszystkie).toContain('weźmie pozycje ze składników zestawu')
    expect(wszystkie).not.toContain('Bez składu na etykietę')
    const zwykly = renderToStaticMarkup(createElement(EdycjaKarty, { d: { ...d, kind: 'STOCKED', zestawBezSkladu: null }, canEdit: true, ai: false }))
    expect(zwykly).not.toContain('składników zestawu')
    const zWlasnym = renderToStaticMarkup(createElement(EdycjaKarty, { d: { ...d, etykietaSklad: 'Skład: własny' }, canEdit: true, ai: false }))
    expect(zWlasnym).not.toContain('składników zestawu')
    // pusty kolor = bez kropki na etykiecie (etykieta-kolorowa.ts rysuje kropkę tylko z koloru produktu), nie kolor akcentu
    const bezKoloru = renderToStaticMarkup(createElement(EdycjaKarty, { d: { ...d, etykietaKolor: '' }, canEdit: true, ai: false }))
    expect(bezKoloru).toContain('puste = bez kropki')
    expect(bezKoloru).not.toContain('kolor akcentu')
  })
})
