// opcje pozycji Woo (wybory klienta przy produkcie, np. „Mielenie kawy”) — funkcje czyste i droga
// przez publiczne mapowanie zamówienia. Dane zmyślone.
import { describe, expect, it } from 'vitest'
import { opcjePozycjiWoo, tekstZHtmlWoo, WOO_OPCJE_MAX_LICZBA, WOO_OPCJE_MAX_NAZWA, WOO_OPCJE_MAX_WARTOSC, wooOrderFromApi } from './woo'

describe('woo: tekstZHtmlWoo', () => {
  it('dekoduje encje liczbowe i twardą spację', () => {
    expect(tekstZHtmlWoo('Zmielona do filiżanki (3,00&nbsp;&#122;&#322;)')).toBe('Zmielona do filiżanki (3,00 zł)')
    expect(tekstZHtmlWoo('A&#x142;a &amp; kot')).toBe('Ała & kot')
    expect(tekstZHtmlWoo('3,00 zł')).toBe('3,00 zł')
  })
  it('usuwa znaczniki HTML i ściska białe znaki', () => {
    expect(tekstZHtmlWoo('<span class="amount"><bdi>3,00&nbsp;<span>zł</span></bdi></span>')).toBe('3,00 zł')
    expect(tekstZHtmlWoo('  <p>Ziarno</p>\n\t<br/>całe  ')).toBe('Ziarno całe')
    expect(tekstZHtmlWoo('<script>alert(1)</script>x')).not.toContain('<')
  })
  it('nieznana encja zostaje, błędny punkt kodowy znika', () => {
    expect(tekstZHtmlWoo('a &foo; b')).toBe('a &foo; b')
    expect(tekstZHtmlWoo('a&#55296;b')).toBe('ab')
    expect(tekstZHtmlWoo('a&#0;b')).toBe('ab')
  })
})

describe('woo: opcjePozycjiWoo', () => {
  it('mielenie kawy z encjami w wartości', () => {
    expect(opcjePozycjiWoo([{ id: 1, key: 'Mielenie kawy', value: 'Zmielona do filiżanki (3,00&nbsp;&#122;&#322;)' }]))
      .toEqual([{ name: 'Mielenie kawy', value: 'Zmielona do filiżanki (3,00 zł)' }])
  })
  it('atrybut wariantu: nazwa z display_key, wartość z display_value', () => {
    expect(opcjePozycjiWoo([{ key: 'pa_pojemnosc', value: '50g', display_key: 'Pojemność', display_value: '50g' }]))
      .toEqual([{ name: 'Pojemność', value: '50g' }])
  })
  it('pomija klucze techniczne z podkreślnikiem', () => {
    expect(opcjePozycjiWoo([
      { key: '_tinvwl_cart_item_key', value: 'abc' },
      { key: '_reduced_stock', value: '1' },
      { key: 'Mielenie kawy', value: 'Ziarno' },
    ])).toEqual([{ name: 'Mielenie kawy', value: 'Ziarno' }])
  })
  it('pomija wartość-obiekt i tablicę, liczba przechodzi', () => {
    expect(opcjePozycjiWoo([
      { key: 'obiekt', value: { a: 1 }, display_value: { a: 1 } },
      { key: 'tablica', value: [1, 2], display_value: [1, 2] },
      { key: 'Ilość gramów', value: 250 },
      { key: 'Nieskończoność', value: Number.POSITIVE_INFINITY },
    ])).toEqual([{ name: 'Ilość gramów', value: '250' }])
  })
  it('pusta nazwa albo wartość po oczyszczeniu = pominięte', () => {
    expect(opcjePozycjiWoo([{ key: 'Pusta', value: '  <br>  ' }, { key: '', value: 'x' }, { key: 'X', display_key: '   ', value: 'y' }]))
      .toEqual([{ name: 'X', value: 'y' }])
  })
  it('meta nie-tablica, null i elementy nie-obiekty → brak opcji bez wyjątku', () => {
    for (const m of [null, undefined, 'tekst', 5, { key: 'a', value: 'b' }]) expect(opcjePozycjiWoo(m)).toBeNull()
    expect(opcjePozycjiWoo([null, 'x', 3, true, undefined])).toBeNull()
    expect(opcjePozycjiWoo([])).toBeNull()
  })
  it('znaczniki HTML w nazwie i wartości usunięte', () => {
    expect(opcjePozycjiWoo([{ key: 'k', display_key: '<b>Mielenie</b>', display_value: '<p>Do <em>kawiarki</em></p>' }]))
      .toEqual([{ name: 'Mielenie', value: 'Do kawiarki' }])
  })
  it('limity długości nazwy i wartości oraz liczby opcji', () => {
    const [o] = opcjePozycjiWoo([{ key: 'n'.repeat(500), value: 'w'.repeat(1000) }]) ?? []
    expect(o!.name).toHaveLength(WOO_OPCJE_MAX_NAZWA)
    expect(o!.value).toHaveLength(WOO_OPCJE_MAX_WARTOSC)
    expect([WOO_OPCJE_MAX_NAZWA, WOO_OPCJE_MAX_WARTOSC, WOO_OPCJE_MAX_LICZBA]).toEqual([100, 300, 20])
    const duzo = Array.from({ length: 50 }, (_, i) => ({ key: `Opcja ${i}`, value: String(i) }))
    const wynik = opcjePozycjiWoo(duzo) ?? []
    expect(wynik).toHaveLength(WOO_OPCJE_MAX_LICZBA)
    expect(wynik[0]).toEqual({ name: 'Opcja 0', value: '0' })
    // pominięte techniczne nie zjadają limitu
    const zTechnicznymi = [...Array.from({ length: 30 }, (_, i) => ({ key: `_t${i}`, value: 'x' })), { key: 'Mielenie', value: 'Ziarno' }]
    expect(opcjePozycjiWoo(zTechnicznymi)).toEqual([{ name: 'Mielenie', value: 'Ziarno' }])
  })
})

describe('woo: opcje pozycji w mapowaniu zamówienia', () => {
  const raw = (lineMeta: unknown) => ({
    id: 900,
    status: 'processing',
    currency: 'PLN',
    date_created_gmt: '2026-10-25T12:00:00',
    date_modified_gmt: '2026-10-25T12:00:00',
    date_paid_gmt: '2026-10-25T12:00:00',
    total: '12.30',
    payment_method: 'blik',
    meta_data: [],
    line_items: [{ id: 9000, product_id: 77, variation_id: 0, quantity: 1, total: '10.00', total_tax: '2.30', name: 'Kawa', meta_data: lineMeta }],
    shipping_lines: [{ method_title: 'Paczkomaty InPost' }],
  })
  it('linia z wyborem klienta ma options', () => {
    const o = wooOrderFromApi(raw([{ key: 'Mielenie kawy', value: 'Zmielona do filiżanki (3,00&nbsp;&#122;&#322;)' }, { key: '_reduced_stock', value: '1' }]))
    expect(o.lines[0]!.options).toEqual([{ name: 'Mielenie kawy', value: 'Zmielona do filiżanki (3,00 zł)' }])
  })
  it('linia bez wyborów ma options: null (pole zawsze obecne)', () => {
    for (const m of [[], undefined, null]) {
      const l = wooOrderFromApi(raw(m)).lines[0]!
      expect(l).toHaveProperty('options')
      expect(l.options).toBeNull()
    }
  })
})
