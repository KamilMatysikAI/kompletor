// @vitest-environment jsdom
// Stanowisko pakowania: zamówienie zmienione po wydruku karty (albo skan starszej karty) otwiera się normalnie, z bursztynowym
// paskiem ostrzeżenia; pozycje inne niż na kartce mają oznaczenie „zmienione po wydruku”, „Wszystko w koszyku” ich nie
// zalicza, ale „Spakowano” działa bez ich odhaczania (samo ostrzeżenie). Prawdziwy render w DOM (jsdom), akcje serwera zastąpione mockami.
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

const KOMUNIKAT = 'Zamówienie zmieniło się po wydruku karty: pakuj według ekranu, nie według kartki.'
const otworzZListy = vi.fn(async (id: string): Promise<WynikAkcji> => ({
  typ: 'ok',
  zamowienie: zamowienie(id, {
    kartaNieaktualna: true,
    pozycje: [
      { klucz: 'l-1:p-1', orderLineId: 'l-1', productId: 'p-1', nazwa: 'Produkt testowy stały', dopisek: null, sku: 'SKU-1', lokalizacja: null, ilosc: 2, jednostka: 'szt', zdjecie: null },
      { klucz: 'l-2:p-2', orderLineId: 'l-2', productId: 'p-2', nazwa: 'Produkt testowy zmieniony', dopisek: null, sku: 'SKU-2', lokalizacja: null, ilosc: 1, jednostka: 'szt', zdjecie: null },
    ],
  } as Partial<ZamowienieEkranu>),
  cwiczenie: { drillId: `d-${id}`, startedAt: new Date(), printNo: 1, braki: [], ostrzezenie: { rodzaj: 'zmienione', komunikat: KOMUNIKAT, pozycje: ['l-2'], usuniete: 0 } },
}))

vi.mock('./akcje', () => ({
  otworzZListy: (id: string) => otworzZListy(id),
  podgladZamowienia: vi.fn(),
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
  kontener = document.createElement('div')
  document.body.appendChild(kontener)
  root = createRoot(kontener)
})

afterEach(() => {
  act(() => root.unmount())
  kontener.remove()
})

async function renderuj() {
  await act(async () => {
    root.render(h(Stanowisko, { sesjaStart: [{ id: 'Z', numer: 'TEST Z', tryb: 'CIEN' as const, printId: null, stan: 'czeka' as const, komunikat: null, czerwona: false }], ustawienia: { powrotDoSkanu: false, powrotPoSekundach: 3, koszykWymagany: false }, kto: 'Osoba testowa', firma: 'Firma testowa', onZamknijNakladke: () => {} }))
  })
  for (let i = 0; i < 5; i++) await act(async () => {})
}

const przycisk = (tekst: string) => [...document.querySelectorAll('button')].find((b) => b.textContent?.trim().startsWith(tekst)) as HTMLButtonElement | undefined
const pozycja = (nazwa: string) => [...document.querySelectorAll('li.st-poz')].find((li) => li.textContent?.includes(nazwa)) as HTMLLIElement

describe('stanowisko: zmiana po wydruku karty to ostrzeżenie', () => {
  it('okno otwarte z bursztynowym paskiem i oznaczeniem tylko przy zmienionej pozycji', async () => {
    await renderuj()
    const p = document.querySelector('.st-ostrzezenie-karty')
    expect(p?.textContent).toContain(KOMUNIKAT)
    expect(p?.classList.contains('blad')).toBe(true)
    expect(p?.classList.contains('czerwona')).toBe(false)
    expect(pozycja('zmieniony').textContent).toContain('zmienione po wydruku')
    expect(pozycja('stały').textContent).not.toContain('zmienione po wydruku')
  })

  it('„Wszystko w koszyku” pomija zmienioną pozycję, a „Spakowano” działa bez jej odhaczenia', async () => {
    await renderuj()
    await act(async () => przycisk('Wszystko w koszyku')!.click())
    expect(pozycja('stały').classList.contains('gotowe')).toBe(true)
    expect(pozycja('zmieniony').classList.contains('gotowe')).toBe(false)
    expect(przycisk('Spakowano')?.disabled).toBe(false)
    expect(przycisk('Spakowano')?.textContent).toContain('Sprawdź zmienione pozycje')
    const odhacz = pozycja('zmieniony').querySelector('button[aria-label^="Wszystko:"]') as HTMLButtonElement
    await act(async () => odhacz.click())
    expect(pozycja('zmieniony').classList.contains('gotowe')).toBe(true)
    expect(przycisk('Spakowano')?.disabled).toBe(false)
    expect(przycisk('Spakowano')?.textContent).toContain('Wszystko w paczce')
  })

  it('„Spakowano” bez odhaczenia zmienionej pozycji przechodzi do wyboru gabarytu', async () => {
    await renderuj()
    expect(przycisk('Spakowano')?.disabled).toBe(false)
    await act(async () => przycisk('Spakowano')!.click())
    expect(document.querySelector('.st-gabaryt')).not.toBeNull()
  })
})
