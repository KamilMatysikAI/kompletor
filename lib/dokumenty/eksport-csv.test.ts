// Eksport CSV dla księgowej i filtr stanu listy faktur: czyste funkcje (pole tekstowe bez formuł, kwoty z przecinkiem,
// zakres dat wystawienia, linia pliku, odczyt filtra z adresu).
import { describe, expect, it } from 'vitest'
import { kwotaCsv, liniaCsv, poleTekstowe, zakresWystawienia } from './eksport-csv'
import { ETYKIETA_FILTRU_STANU, FILTRY_STANU, filtrStanu } from './lista'
import { adresFiltrow, parametryZUrl } from './lista-adres'

describe('poleTekstowe (CSV injection)', () => {
  it('znak formuły na początku dostaje apostrof, cudzysłów jest podwojony, nowe linie znikają', () => {
    for (const z of ['=', '+', '-', '@', '\t']) expect(poleTekstowe(`${z}SUMA(A1)`)).toBe(`"'${z}SUMA(A1)"`)
    expect(poleTekstowe('Firma "Test"')).toBe('"Firma ""Test"""')
    expect(poleTekstowe('linia 1\r\nlinia 2')).toBe('"linia 1 linia 2"')
    // powrót karetki na początku zamienia się na spację: tekst nie zaczyna się od formuły
    expect(poleTekstowe('\r=1')).toBe('" =1"')
    expect(poleTekstowe(null)).toBe('""')
    expect(poleTekstowe('Jan Testowy')).toBe('"Jan Testowy"')
  })
})

describe('kwotaCsv', () => {
  it('grosze jako liczba z przecinkiem, ujemne dla korekt, bez separatora tysięcy', () => {
    expect(kwotaCsv(3200)).toBe('32,00')
    expect(kwotaCsv(5)).toBe('0,05')
    expect(kwotaCsv(-1000)).toBe('-10,00')
    expect(kwotaCsv(123456789)).toBe('1234567,89')
    expect(kwotaCsv(0)).toBe('0,00')
  })
})

describe('zakresWystawienia', () => {
  it('miesiąc, grudzień, rok, bez roku', () => {
    expect(zakresWystawienia({ rok: 2026, miesiac: 11 })).toEqual({ od: '2026-11-01', do: '2026-12-01' })
    expect(zakresWystawienia({ rok: 2026, miesiac: 12 })).toEqual({ od: '2026-12-01', do: '2027-01-01' })
    expect(zakresWystawienia({ rok: 2026 })).toEqual({ od: '2026-01-01', do: '2027-01-01' })
    expect(zakresWystawienia({})).toBeNull()
  })
})

describe('liniaCsv', () => {
  it('kolejność kolumn i średnik jako separator; liczby bez cudzysłowów', () => {
    const l = liniaCsv({ numer: '1/11/2026', data: '2026-11-09', rodzaj: 'VAT', status: 'poza KSeF', ksefNumer: null, nabywca: '@Nabywca', nip: null, nettoGr: 2602, vatGr: 598, bruttoGr: 3200, stawka: '23%', waluta: 'PLN', uwagi: '' })
    expect(l).toBe(`"1/11/2026";2026-11-09;VAT;"poza KSeF";"";"'@Nabywca";"";26,02;5,98;32,00;"23%";"PLN";""`)
  })
})

describe('filtr stanu listy faktur', () => {
  it('znane wartości przechodzą, inne = brak filtra; każda ma etykietę', () => {
    for (const f of FILTRY_STANU) {
      expect(filtrStanu(f)).toBe(f)
      expect(ETYKIETA_FILTRU_STANU[f]).toBeTruthy()
    }
    expect(filtrStanu('POZA_KSEF')).toBeNull()
    expect(filtrStanu(undefined)).toBeNull()
  })
  it('adres filtrów dla PDF za filtr i CSV: tylko parametry filtra, bez strony i jawnej frazy nabywcy', () => {
    const p = adresFiltrow(parametryZUrl(new URLSearchParams('rok=2026&mies=11&stan=poza_ksef&strona=3&ile=50&nabywca=Jan&nz=token&seria=FV')))
    expect(Object.fromEntries(p)).toEqual({ rok: '2026', mies: '11', stan: 'poza_ksef', nz: 'token', seria: 'FV' })
  })
})
