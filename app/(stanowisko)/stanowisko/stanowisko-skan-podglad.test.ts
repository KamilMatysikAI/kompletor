// @vitest-environment jsdom
// Stanowisko pakowania (A-531): skan czytnikiem przy otwartym podglądzie (zamówienie zablokowane albo już spakowane,
// przyciski wyłączone) działa jak skan przy pustym stanowisku: otwiera zeskanowane zamówienie albo podgląd jego blokady,
// koszyk nie trafia do zamówienia z podglądu, a ta sama karta daje tylko informację. „Chwila, zapisuję…” zostaje wyłącznie
// dla prawdziwego zapisu w toku. Prawdziwy render w DOM (jsdom), akcje serwera zastąpione mockami.
import { createElement as h } from 'react'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { WynikAkcji, ZamowienieEkranu } from './akcje'

const zamowienie = (id: string): ZamowienieEkranu =>
  ({
    id,
    channel: 'WOO',
    channelAccountId: 'konto-test',
    numer: `TEST ${id}`,
    numerKarty: null,
    kodZamowienia: null,
    tryb: 'CIEN',
    kanal: 'Sklep testowy',
    status: 'NEW',
    carrier: null,
    przewoznik: 'Kurier testowy',
    metodaDostawy: null,
    shippingModule: null,
    przewoznikRecznie: false,
    dataZamowienia: new Date('2026-12-01T10:00:00Z'),
    komentarzKlienta: null,
    uwagiBiura: null,
    doWyjasnienia: null,
    kartaNieaktualna: false,
    maBrak: false,
    brakujace: [],
    czekaNaTowar: false,
    tylkoBezStanu: false,
    pozycjeBezStanu: [],
    pozycje: [{ klucz: `l-${id}:p-${id}`, orderLineId: `l-${id}`, productId: `p-${id}`, nazwa: `Produkt testowy ${id}`, dopisek: null, sku: `SKU-${id}`, lokalizacja: null, ilosc: 2, jednostka: 'szt', zdjecie: null }],
    koszyk: null,
  }) as unknown as ZamowienieEkranu

const blokada = (id: string, rodzaj: 'nie_pakuj' | 'spakowane', komunikat: string, czerwona: boolean): WynikAkcji =>
  ({ typ: 'blokada', blokada: { rodzaj, komunikat, czerwona }, zamowienie: { id, numer: `TEST ${id}`, tryb: 'CIEN' } }) as WynikAkcji

const ok = (id: string): WynikAkcji => ({ typ: 'ok', zamowienie: zamowienie(id), cwiczenie: { drillId: `d-${id}`, startedAt: new Date(), printNo: 1, braki: [] } })

// A = „NIE PAKUJ”, B = uwaga biura, S = już spakowane, reszta do pakowania
const stan = (id: string): WynikAkcji =>
  id === 'A' ? blokada('A', 'nie_pakuj', 'TEST A: NIE PAKUJ, brakuje towaru.', true) : id === 'B' ? blokada('B', 'nie_pakuj', 'TEST B: uwaga biura do wyjaśnienia.', false) : id === 'S' ? blokada('S', 'spakowane', 'TEST S: już spakowane.', false) : ok(id)

const otworzZListy = vi.fn(async (id: string): Promise<WynikAkcji> => stan(id))
const podgladZamowienia = vi.fn(async (id: string) => zamowienie(id))
// kod „KARTA-X” = karta zamówienia X; „KOSZYK-7” = koszyk z zamówieniem D
const skanujKarte = vi.fn(async (tekst: string, _wTrakcie: boolean, _biezace?: string | null): Promise<WynikAkcji> => {
  if (tekst === 'KOSZYK-7') return ok('D')
  return stan(tekst.replace('KARTA-', ''))
})
const zapiszWynik = vi.fn(() => new Promise<never>(() => {}))

vi.mock('./akcje', () => ({
  otworzZListy: (id: string) => otworzZListy(id),
  podgladZamowienia: (id: string) => podgladZamowienia(id),
  skanujKarte: (...a: [string, boolean, (string | null)?]) => skanujKarte(...a),
  zapiszWynik: () => zapiszWynik(),
  dolozDoPaczki: vi.fn(),
  przejmijZamowienie: vi.fn(),
  towarUzupelnionyNaStanowisku: vi.fn(),
  usunBrak: vi.fn(),
  wynikTowaruUzupelnionego: vi.fn(),
  zapiszBrak: vi.fn(),
}))
vi.mock('./przyciski-regul', () => ({ PrzyciskiRegulStanowiska: () => null }))
vi.mock('@/app/(panel)/_komponenty/stan-drukarek', () => ({ StanDrukarek: () => null }))
vi.mock('@/app/(panel)/_komponenty/nadanie-przesylki', async () => {
  const { createElement } = await import('react')
  return { NadaniePrzesylki: () => createElement('div', { 'data-testid': 'nadanie-przesylki' }), zapamietaneStanowisko: () => null }
})
vi.mock('@/app/(panel)/_komponenty/przeliczenie-przesylki-zdarzenie', () => ({ ogloszPrzeliczeniePrzesylki: vi.fn() }))
vi.mock('@/app/(panel)/_komponenty/druk', () => ({ useStanowiskaDruku: () => null }))
vi.mock('@/app/(panel)/zamowienia/[id]/akcje-przesylka', () => ({ etykietaOdbioruPoSpakowaniu: vi.fn(), stanNadania: vi.fn(), utworzPrzesylkeAkcja: vi.fn() }))

const { Stanowisko } = await import('./stanowisko')

let root: Root
let kontener: HTMLDivElement

beforeEach(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  Element.prototype.scrollIntoView = function () {}
  otworzZListy.mockClear()
  podgladZamowienia.mockClear()
  skanujKarte.mockClear()
  zapiszWynik.mockClear()
  kontener = document.createElement('div')
  document.body.appendChild(kontener)
  root = createRoot(kontener)
})

afterEach(() => {
  act(() => root.unmount())
  kontener.remove()
})

const czeka = (id: string) => ({ id, numer: `TEST ${id}`, tryb: 'CIEN' as const, printId: null, stan: 'czeka' as const, komunikat: null, czerwona: false })

const czekaj = async (n = 5) => {
  for (let i = 0; i < n; i++) await act(async () => {})
}

async function renderuj(ids: string[]) {
  await act(async () => {
    root.render(h(Stanowisko, { sesjaStart: ids.map(czeka), ustawienia: { powrotDoSkanu: false, powrotPoSekundach: 3, koszykWymagany: false }, kto: 'Osoba testowa', firma: 'Firma testowa', onZamknijNakladke: () => {} }))
  })
  await czekaj()
}

/** Klik zamówienia na liście sesji w oknie (zablokowane i spakowane otwierają się w podglądzie). */
async function otworzZListySesji(numer: string) {
  const b = [...document.querySelectorAll('.st-okno-sesja .st-sesja-otworz')].find((x) => x.textContent?.includes(numer)) as HTMLButtonElement
  expect(b).toBeTruthy()
  await act(async () => b.click())
  await czekaj(3)
}

/** Czytnik: szybkie znaki i Enter na dokumencie (poza polem tekstowym). */
async function zeskanuj(kod: string) {
  await act(async () => {
    for (const key of kod) document.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }))
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
  })
  await czekaj()
}

const pasekOkna = () => document.querySelector('.st-okno-tresc .st-pasek:not(.st-potw)')
const naglowek = () => document.querySelector('h1')?.textContent ?? ''
const przycisk = (tekst: string, w: ParentNode = document) => [...w.querySelectorAll('button')].find((b) => b.textContent?.trim().startsWith(tekst)) as HTMLButtonElement | undefined

describe('stanowisko: skan przy otwartym podglądzie', () => {
  it('podgląd zablokowanego: karta innego zamówienia otwiera je do pakowania, bez „Chwila” i bez paska o odłożonym', async () => {
    await renderuj(['A', 'C'])
    await otworzZListySesji('TEST A')
    expect(naglowek()).toContain('TEST A')
    expect(pasekOkna()?.textContent).toContain('Podgląd: przyciski są zablokowane.')

    await zeskanuj('KARTA-D')
    expect(skanujKarte).toHaveBeenCalledTimes(1)
    expect(skanujKarte.mock.calls[0]).toEqual(['KARTA-D', false])
    expect(naglowek()).toContain('TEST D')
    const p = pasekOkna()?.textContent ?? ''
    expect(p).toContain('TEST D: otwarte do pakowania.')
    expect(p).not.toContain('Chwila')
    expect(p).not.toContain('Przełączono')
    expect(p).not.toContain('Odhaczenia')
    expect(przycisk('Nie spakowano')?.disabled).toBe(false)
  })

  it('podgląd spakowanego: karta innego zamówienia przełącza okno bez paska o „wyzerowanych odhaczeniach”', async () => {
    await renderuj(['S', 'C'])
    await otworzZListySesji('TEST S')
    expect(naglowek()).toContain('TEST S')
    expect(pasekOkna()?.textContent).toContain('już spakowane')

    await zeskanuj('KARTA-D')
    expect(naglowek()).toContain('TEST D')
    const p = pasekOkna()?.textContent ?? ''
    expect(p).toContain('TEST D: otwarte do pakowania.')
    expect(p).not.toContain('Chwila')
    expect(p).not.toContain('Odhaczenia')
    expect(p).not.toContain('zostaje niespakowane')
  })

  it('podgląd zablokowanego: koszyk nie trafia do zamówienia z podglądu, otwiera swoje zamówienie', async () => {
    await renderuj(['A', 'C'])
    await otworzZListySesji('TEST A')
    await zeskanuj('KOSZYK-7')
    expect(skanujKarte.mock.calls[0]).toEqual(['KOSZYK-7', false])
    expect(skanujKarte.mock.calls[0]?.[2]).toBeUndefined()
    expect(naglowek()).toContain('TEST D')
  })

  it('podgląd zablokowanego: karta tego samego zamówienia = informacja, okno bez zmian', async () => {
    await renderuj(['A', 'C'])
    await otworzZListySesji('TEST A')
    await zeskanuj('KARTA-A')
    expect(naglowek()).toContain('TEST A')
    const p = pasekOkna()
    expect(p?.textContent).toContain('TEST A: to zamówienie jest już otwarte (podgląd).')
    expect(p?.classList.contains('info')).toBe(true)
  })

  it('podgląd zablokowanego: karta innego zablokowanego otwiera jego podgląd', async () => {
    await renderuj(['A', 'C'])
    await otworzZListySesji('TEST A')
    await zeskanuj('KARTA-B')
    expect(podgladZamowienia).toHaveBeenLastCalledWith('B')
    expect(naglowek()).toContain('TEST B')
    expect(pasekOkna()?.textContent).toContain('uwaga biura do wyjaśnienia')
    expect(pasekOkna()?.textContent).toContain('Podgląd: przyciski są zablokowane.')
  })

  it('prawdziwy zapis w toku: skan daje „Chwila, zapisuję…” i nie pyta serwera', async () => {
    await renderuj(['C'])
    expect(naglowek()).toContain('TEST C')
    await act(async () => przycisk('Nie spakowano')!.click())
    const modal = document.querySelector('.st-modal') as HTMLElement
    await act(async () => przycisk('Nie spakowano', modal)!.click())
    expect(zapiszWynik).toHaveBeenCalledTimes(1)

    await zeskanuj('KARTA-D')
    expect(skanujKarte).not.toHaveBeenCalled()
    expect(naglowek()).toContain('TEST C')
    expect(pasekOkna()?.textContent).toContain('Chwila, zapisuję bieżące zamówienie.')
  })
})
