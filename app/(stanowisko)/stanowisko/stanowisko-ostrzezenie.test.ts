// @vitest-environment jsdom
// Stanowisko pakowania: zamówienie zmienione po wydruku karty (albo skan starszej karty) otwiera się normalnie, z bursztynowym
// paskiem ostrzeżenia; pozycje inne niż na kartce mają oznaczenie „zmienione po wydruku”, „Wszystko w koszyku” ich nie
// zalicza, ale „Spakowano” działa bez ich odhaczania (samo ostrzeżenie). Prawdziwy render w DOM (jsdom), akcje serwera zastąpione mockami.
import { createElement as h } from 'react'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { WynikAkcji, ZamowienieEkranu } from './akcje'
import type { StanNadania } from '@/app/(panel)/zamowienia/[id]/akcje-przesylka'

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
let tryb: 'CIEN' | 'PRACA' = 'CIEN'
let daneZamowienia: Partial<ZamowienieEkranu> = {}
const otworzZListy = vi.fn(async (id: string): Promise<WynikAkcji> => ({
  typ: 'ok',
  zamowienie: zamowienie(id, {
    kartaNieaktualna: true,
    tryb,
    carrier: tryb === 'PRACA' ? 'PACZKOMATY' : null,
    pozycje: [
      { klucz: 'l-1:p-1', orderLineId: 'l-1', productId: 'p-1', nazwa: 'Produkt testowy stały', dopisek: null, sku: 'SKU-1', lokalizacja: null, ilosc: 2, jednostka: 'szt', zdjecie: null },
      { klucz: 'l-2:p-2', orderLineId: 'l-2', productId: 'p-2', nazwa: 'Produkt testowy zmieniony', dopisek: null, sku: 'SKU-2', lokalizacja: null, ilosc: 1, jednostka: 'szt', zdjecie: null },
    ],
    ...daneZamowienia,
  } as Partial<ZamowienieEkranu>),
  cwiczenie: { drillId: `d-${id}`, startedAt: new Date(), printNo: 1, braki: [], ostrzezenie: { rodzaj: 'zmienione', komunikat: KOMUNIKAT, pozycje: ['l-2'], usuniete: 0 } },
}))
const stanNadania = vi.fn<() => Promise<StanNadania | null>>()
const utworzPrzesylkeAkcja = vi.fn()
const nadajPoSpakowaniuAkcja = vi.fn()
const zapiszWynik = vi.fn()
const fetchPostep = vi.fn()
const stanDrukuPaczki = vi.fn()
const zapiszDecyzjeDruku = vi.fn()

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
  zapiszWynik: (...args: unknown[]) => zapiszWynik(...args),
}))
vi.mock('./przyciski-regul', () => ({ PrzyciskiRegulStanowiska: () => null }))
vi.mock('./akcje-druku', () => ({ stanDrukuPaczki: () => stanDrukuPaczki(), ponowDrukPaczki: vi.fn(), zapiszDecyzjeDruku: (...a: unknown[]) => zapiszDecyzjeDruku(...a) }))
vi.mock('@/app/(panel)/_komponenty/stan-drukarek', () => ({ StanDrukarek: () => null }))
vi.mock('@/app/(panel)/_komponenty/podzial-adresu-ai', () => ({ PodzialAdresuAi: () => null }))
vi.mock('@/app/(panel)/_komponenty/druk', () => ({ useStanowiskaDruku: () => [{ id: 'stan1' }, { id: 'stan2' }], DrukujNaStanowisku: () => null }))
vi.mock('@/app/(panel)/zamowienia/[id]/akcje-przesylka', () => ({
  uslugiNadaniaAkcja: async () => ({ obecna: 'PACZKOMATY:INPOST_SHIPX', opcje: [], pobranie: false, metoda: 'Paczkomaty InPost' }),
  etykietaOdbioruPoSpakowaniu: vi.fn(),
  stanNadania: () => stanNadania(),
  utworzPrzesylkeAkcja: (...args: unknown[]) => utworzPrzesylkeAkcja(...args),
  nadajPoSpakowaniuAkcja: (...args: unknown[]) => nadajPoSpakowaniuAkcja(...args),
}))

const { Stanowisko } = await import('./stanowisko')

let root: Root
let kontener: HTMLDivElement

beforeEach(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  Element.prototype.scrollIntoView = function () {}
  otworzZListy.mockClear()
  stanNadania.mockReset()
  utworzPrzesylkeAkcja.mockReset()
  nadajPoSpakowaniuAkcja.mockReset()
  zapiszWynik.mockReset()
  stanDrukuPaczki.mockReset().mockResolvedValue(null)
  zapiszDecyzjeDruku.mockReset()
  fetchPostep.mockReset().mockImplementation(async (_url: string, init?: RequestInit) => {
    if (!init?.body) return new Response(null, { status: 204 })
    const p = JSON.parse(String(init.body))
    return Response.json({ typ: 'otwarte', postep: { wersja: p.id, ostatnia: p.id, zebrane: p.zebrane, limity: p.limity } })
  })
  vi.stubGlobal('fetch', fetchPostep)
  tryb = 'CIEN'
  daneZamowienia = {}
  kontener = document.createElement('div')
  document.body.appendChild(kontener)
  root = createRoot(kontener)
})

afterEach(() => {
  act(() => root.unmount())
  kontener.remove()
  window.localStorage.clear()
  window.sessionStorage.clear()
  vi.unstubAllGlobals()
})

async function renderuj(ids = ['Z']) {
  await act(async () => {
    root.render(h(Stanowisko, { sesjaStart: ids.map((id) => ({ id, numer: `TEST ${id}`, tryb, printId: null, stan: 'czeka' as const, komunikat: null, czerwona: false })), ustawienia: { powrotDoSkanu: false, powrotPoSekundach: 3, koszykWymagany: false }, kto: 'Osoba testowa', firma: 'Firma testowa', onZamknijNakladke: () => {} }))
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

it('po spakowaniu stanowisko czeka na wybór profilu i nadaje na zapamiętanej drukarce', async () => {
  tryb = 'PRACA'
  window.localStorage.setItem('kompletor-druk-stanowisko', 'stan2')
  zapiszWynik.mockResolvedValue({ ok: true })
  stanNadania.mockResolvedValue({
    powod: null, nieDotyczy: false, modul: 'InPost ShipX', przesylka: null, moznaPoprawic: false,
    mozeRozstrzygnac: false, poprzednia: null, podzialAdresu: null,
    gabarytZHistorii: 'profil_mala',
    gabaryty: [{ kod: 'INPOST_A', nazwa: 'InPost A' }, { kod: 'profil_mala', nazwa: 'Kartonik' }, { kod: 'profil_flakon', nazwa: 'Pudełko na flakon' }],
  })
  utworzPrzesylkeAkcja.mockResolvedValue({ blad: null, info: 'Przesyłka utworzona.', druk: { id: 'd1', stanowisko: 'Zebra 2' } })
  await renderuj()
  await act(async () => przycisk('Wszystko w koszyku')!.click())
  await act(async () => przycisk('Spakowano')!.click())
  await act(async () => (document.querySelector('.st-gabaryty button') as HTMLButtonElement).click())
  expect(zapiszWynik).toHaveBeenCalledOnce()
  expect(utworzPrzesylkeAkcja).not.toHaveBeenCalled()
  expect(nadajPoSpakowaniuAkcja).not.toHaveBeenCalled()
  expect(przycisk('Kartonik')?.textContent).toContain('Z historii')
  await act(async () => przycisk('Pudełko na flakon')!.click())
  expect(utworzPrzesylkeAkcja).toHaveBeenCalledExactlyOnceWith('Z', 'profil_flakon', [], 'stan2', [], undefined, undefined)
  expect(kontener.textContent).toContain('Etykieta wysłana do druku: Zebra 2.')
})

it('pomija automat dla jednej paczki i nadaje ręcznie na zapamiętanej drukarce', async () => {
  tryb = 'PRACA'
  window.localStorage.setItem('kompletor-druk-stanowisko', 'stan2')
  zapiszWynik.mockResolvedValue({ ok: true })
  stanNadania.mockResolvedValue({
    powod: null, nieDotyczy: false, modul: 'InPost ShipX', przesylka: null, moznaPoprawic: false,
    mozeRozstrzygnac: false, poprzednia: null, podzialAdresu: null, recznaDostepna: true,
    gabaryty: [{ kod: 'profil_mala', nazwa: 'Kartonik' }], autoStanowiska: ['stan2'],
  })
  utworzPrzesylkeAkcja.mockResolvedValue({ blad: null, info: 'Przesyłka utworzona.' })
  await renderuj()
  await act(async () => przycisk('Spakowano')!.click())
  await act(async () => document.querySelector<HTMLInputElement>('.st-gabaryt input[type=checkbox]')!.click())
  await act(async () => document.querySelector<HTMLButtonElement>('.st-gabaryty button')!.click())
  expect(nadajPoSpakowaniuAkcja).not.toHaveBeenCalled()
  await act(async () => przycisk('Nadaj ręcznie')!.click())
  for (const [name, value] of Object.entries({ waga: '1,25', dlugosc: '40', szerokosc: '25', wysokosc: '8' })) {
    document.querySelector<HTMLInputElement>(`input[name="${name}"]`)!.value = value
  }
  await act(async () => przycisk('Nadaj paczkę')!.click())
  expect(utworzPrzesylkeAkcja).toHaveBeenCalledExactlyOnceWith('Z', null, [], 'stan2', [], undefined, { weightG: 1250, lengthCm: 40, widthCm: 25, heightCm: 8 })
})

it('po utracie odpowiedzi odczytuje licznik bez wysyłania potwierdzenia drugi raz', async () => {
  const { zamowienie: z } = await otworzZListy('Z') as Extract<WynikAkcji, { typ: 'ok' }>
  let ostatnia: string | null = null
  fetchPostep.mockImplementation(async (_url: string, init?: RequestInit) => {
    if (!init?.body) return new Response(null, { status: 204 })
    const p = JSON.parse(String(init.body))
    if (p.typ === 'zapisz') {
      ostatnia = p.id
      throw new TypeError('brak odpowiedzi')
    }
    return Response.json({ typ: 'otwarte', z, braki: {}, postep: { wersja: ostatnia, ostatnia, ostatniKlucz: 'l-1:p-1', zebrane: { 'l-1:p-1': 2 }, limity: { 'l-1:p-1': 2, 'l-2:p-2': 1 } } })
  })
  await renderuj()
  await act(async () => przycisk('Wszystko w koszyku')!.click())
  expect(kontener.textContent).toContain('Brak połączenia z serwerem.')
  expect(przycisk('Spakowano')?.disabled).toBe(true)
  await act(async () => przycisk('Sprawdź połączenie')!.click())
  expect(pozycja('stały').classList.contains('gotowe')).toBe(true)
  expect(pozycja('zmieniony').classList.contains('gotowe')).toBe(false)
  expect(fetchPostep.mock.calls.filter(([, init]) => init?.body && JSON.parse(String(init.body)).typ === 'zapisz')).toHaveLength(1)
  expect(kontener.textContent).not.toContain('Brak połączenia z serwerem.')
})

it('po nadaniu z jednym profilem zostaje przy paczce z błędem druku', async () => {
  tryb = 'PRACA'
  window.localStorage.setItem('kompletor-druk-stanowisko', 'stan2')
  zapiszWynik.mockResolvedValue({ ok: true })
  stanNadania.mockResolvedValue({
    powod: null, nieDotyczy: false, modul: 'InPost ShipX', przesylka: null, moznaPoprawic: false,
    mozeRozstrzygnac: false, poprzednia: null, podzialAdresu: null,
    gabaryty: [{ kod: 'INPOST_A', nazwa: 'InPost A' }, { kod: 'profil_mala', nazwa: 'Kartonik' }],
    autoStanowiska: ['stan2'],
  })
  nadajPoSpakowaniuAkcja.mockResolvedValue({ blad: null, info: 'Przesyłka utworzona.' })
  stanDrukuPaczki.mockResolvedValue({ id: 'paczka', stan: 'UTWORZONA', numer: '123', etykieta: true, druk: { id: 'wydruk', status: 'BLAD', tekst: 'Błąd lub nieznany wynik', decyzja: null } })
  zapiszDecyzjeDruku.mockResolvedValue(true)
  await renderuj(['Z', 'D'])
  await act(async () => przycisk('Spakowano')!.click())
  await act(async () => (document.querySelector('.st-gabaryty button') as HTMLButtonElement).click())
  expect(nadajPoSpakowaniuAkcja).toHaveBeenCalledExactlyOnceWith('Z', 'd-Z', 'stan2')
  expect(otworzZListy).not.toHaveBeenCalledWith('D')
  expect(przycisk('Następne zamówienie')).toBeUndefined()
  expect(przycisk('Ponów wydruk tej etykiety')?.disabled).toBe(true)
  await act(async () => przycisk('Odłóż paczkę do wyjaśnienia')!.click())
  expect(zapiszDecyzjeDruku).toHaveBeenCalledExactlyOnceWith('Z', 'paczka', 'odloz')
  expect(przycisk('Następne zamówienie')).toBeDefined()
})

describe('stanowisko: gabaryt z historii nadania', () => {
  it('wyróżnia historię przed heurystyką i pozwala wybrać inny gabaryt', async () => {
    daneZamowienia = { carrier: 'PACZKOMATY', gabarytZHistorii: 'INPOST_C' }
    zapiszWynik.mockResolvedValue({ ok: true })
    await renderuj()
    await act(async () => przycisk('Spakowano')!.click())
    const hint = document.querySelector('.st-gabaryty button.hint')
    expect(hint?.textContent).toBe('InPost CZ historii')
    expect(document.querySelectorAll('.st-gabaryty button.hint')).toHaveLength(1)
    expect(kontener.textContent).toContain('ostatniej udanej wysyłki takiego samego zestawu i dostawy')
    await act(async () => przycisk('InPost A')!.click())
    expect(zapiszWynik).toHaveBeenCalledWith(expect.objectContaining({ gabaryt: 'INPOST_A' }))
  })

  it('zachowuje ostrzeżenie o wymiarach przy podpowiedzi z historii', async () => {
    daneZamowienia = {
      carrier: 'PACZKOMATY', gabarytZHistorii: 'INPOST_C',
      pozycje: [{ klucz: 'l-1:p-1', orderLineId: 'l-1', productId: 'p-1', nazwa: 'Duży produkt', dopisek: null, sku: 'DUZY', lokalizacja: null, ilosc: 1, jednostka: 'szt', zdjecie: null, wymiaryCm: [100, 100, 100] }],
    }
    await renderuj()
    await act(async () => przycisk('Spakowano')!.click())
    expect(document.querySelector('.st-gabaryty button.hint')?.textContent).toBe('InPost CZ historii')
    expect(document.querySelector('.st-gabaryt [role="alert"]')?.textContent).toContain('nie mieści się w największej skrytce')
  })

  it.each([
    { carrier: 'PACZKOMATY', gabarytZHistorii: 'INPOST_C', maBrak: true },
    { carrier: 'PACZKOMATY', gabarytZHistorii: 'ORLEN_L' },
    { carrier: 'DPD', gabarytZHistorii: 'DPD' },
  ] as Partial<ZamowienieEkranu>[])('pomija historię przy brakach, niedostępnym gabarycie lub jednym rozmiarze: %j', async (dane) => {
    daneZamowienia = dane
    await renderuj()
    await act(async () => przycisk('Spakowano')!.click())
    expect(document.querySelector('.st-gabaryty')?.textContent).not.toContain('Z historii')
    expect(document.querySelector('.st-gabaryty button.hint')?.textContent).toContain('podpowiedź')
  })
})
