// @vitest-environment jsdom
// Stanowisko pakowania w oknie nad kolejką: zablokowane zamówienia („NIE PAKUJ”, uwaga) przy automatycznym przejściu
// nie znikają po cichu (bursztynowy pasek „Pominięte (N)” nad następnym otwartym), a kliknięte na liście otwierają się
// w podglądzie tylko do odczytu: pozycje, ramka „Brakuje, nie pakuj”, powód na czerwono, przyciski pakowania wyłączone,
// bez nadania przesyłki. Prawdziwy render w DOM (jsdom), akcje serwera i komponenty przesyłki/druku zastąpione mockami.
import { createElement as h } from 'react'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { WynikAkcji, ZamowienieEkranu } from './akcje'

const zamowienie = (id: string, extra: Partial<ZamowienieEkranu> = {}): ZamowienieEkranu =>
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
    ...extra,
  }) as unknown as ZamowienieEkranu

const blokada = (id: string, komunikat: string, czerwona: boolean): WynikAkcji => ({
  typ: 'blokada',
  blokada: { rodzaj: 'nie_pakuj', komunikat, czerwona },
  zamowienie: { id, numer: `TEST ${id}`, tryb: 'CIEN' },
})

const KOMUNIKAT_A = 'TEST A: NIE PAKUJ, brakuje towaru. Odłóż koszyk.'
const KOMUNIKAT_B = 'TEST B: uwaga biura do wyjaśnienia.'

const otworzZListy = vi.fn(async (id: string): Promise<WynikAkcji> => {
  if (id === 'A') return blokada('A', KOMUNIKAT_A, true)
  if (id === 'B') return blokada('B', KOMUNIKAT_B, false)
  return { typ: 'ok', zamowienie: zamowienie(id), cwiczenie: { drillId: `d-${id}`, startedAt: new Date(), printNo: 1, braki: [] } }
})
const podgladZamowienia = vi.fn(async (id: string) =>
  zamowienie(id, { maBrak: true, brakujace: [{ klucz: `l-${id}:p-${id}`, orderLineId: `l-${id}`, nazwa: `Produkt testowy brak ${id}`, dopisek: null, sku: null, ilosc: 1, jednostka: 'szt' }] }),
)

vi.mock('./akcje', () => ({
  otworzZListy: (id: string) => otworzZListy(id),
  podgladZamowienia: (id: string) => podgladZamowienia(id),
  dolozDoPaczki: vi.fn(),
  przejmijZamowienie: vi.fn(),
  skanujKarte: vi.fn(),
  towarUzupelnionyNaStanowisku: vi.fn(),
  usunBrak: vi.fn(),
  wynikTowaruUzupelnionego: vi.fn(),
  zapiszBrak: vi.fn(),
  zapiszWynik: vi.fn(),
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
  kontener = document.createElement('div')
  document.body.appendChild(kontener)
  root = createRoot(kontener)
})

afterEach(() => {
  act(() => root.unmount())
  kontener.remove()
})

const czeka = (id: string) => ({ id, numer: `TEST ${id}`, tryb: 'CIEN' as const, printId: null, stan: 'czeka' as const, komunikat: null, czerwona: false })

async function renderuj(ids: string[]) {
  await act(async () => {
    root.render(h(Stanowisko, { sesjaStart: ids.map(czeka), ustawienia: { powrotDoSkanu: false, powrotPoSekundach: 3, koszykWymagany: false }, kto: 'Osoba testowa', firma: 'Firma testowa', onZamknijNakladke: () => {} }))
  })
  // łańcuch akcji serwera (kolejne zamówienia) kończy się w mikrozadaniach
  for (let i = 0; i < 5; i++) await act(async () => {})
}

const pasekOkna = () => document.querySelector('.st-okno-tresc .st-pasek:not(.st-potw)')
const przycisk = (tekst: string) => [...document.querySelectorAll('button')].find((b) => b.textContent?.trim().startsWith(tekst)) as HTMLButtonElement | undefined

describe('stanowisko: zablokowane zamówienia w sesji', () => {
  it('automatyczne przejście: dwa pominięte opisane na pasku nad otwartym, bez czerwieni', async () => {
    await renderuj(['A', 'B', 'C'])
    expect(otworzZListy.mock.calls.map((c) => c[0])).toEqual(['A', 'B', 'C'])
    expect(document.querySelector('h1')?.textContent).toContain('TEST C')
    const p = pasekOkna()
    expect(p?.textContent).toContain('Pominięte (2)')
    expect(p?.textContent).toContain('NIE PAKUJ, brakuje towaru')
    expect(p?.textContent).toContain('uwaga biura do wyjaśnienia')
    expect(p?.textContent).toContain('Teraz otwarte: TEST C, pakuj normalnie.')
    expect(p?.classList.contains('czerwona')).toBe(false)
    expect(p?.classList.contains('blad')).toBe(true)
  })

  it('jedno pominięte: pasek bez licznika', async () => {
    await renderuj(['A', 'C'])
    expect(pasekOkna()?.textContent).toContain('Pominięte: TEST A: NIE PAKUJ')
  })

  it('klik zablokowanego na liście: podgląd z pozycjami i powodem, przyciski pakowania wyłączone, bez nadania', async () => {
    await renderuj(['A', 'C'])
    const naLiscie = [...document.querySelectorAll('.st-okno-sesja .st-sesja-otworz')].find((b) => b.textContent?.includes('TEST A')) as HTMLButtonElement
    expect(naLiscie).toBeTruthy()
    await act(async () => naLiscie.click())
    for (let i = 0; i < 3; i++) await act(async () => {})
    expect(podgladZamowienia).toHaveBeenCalledWith('A')
    expect(document.querySelector('h1')?.textContent).toContain('TEST A')
    const p = pasekOkna()
    expect(p?.classList.contains('czerwona')).toBe(true)
    expect(p?.textContent).toContain('NIE PAKUJ, brakuje towaru')
    expect(p?.textContent).toContain('Podgląd: przyciski są zablokowane.')
    expect(document.body.textContent).toContain('Brakuje, nie pakuj (1)')
    expect(document.body.textContent).toContain('Produkt testowy brak A')
    expect(document.body.textContent).toContain('Produkt testowy A')
    expect(przycisk('Spakowano')?.disabled).toBe(true)
    expect(przycisk('Spakowano')?.textContent).toContain('Nie pakuj')
    expect(przycisk('Nie spakowano')?.disabled).toBe(true)
    expect(przycisk('Wszystko w koszyku')?.disabled).toBe(true)
    expect(document.querySelector('[data-testid="nadanie-przesylki"]')).toBeNull()
  })
})
