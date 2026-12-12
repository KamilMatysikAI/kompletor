// Plan katalogu Fakturowni na nagranych odpowiedziach: podzbiór, nieobecny w liście = 0, dublet kodu pominięty,
// rezerwacja blokuje zapis stanu, kg → gramy, konflikt ceny, ta sama wartość bez zapisu.
import { describe, expect, it } from 'vitest'
import { CENNIK, MAGAZYN, TOWARY } from './__fixtures__/katalog'
import { BladCennika, cenyZCennika, indeksTowarow, planKatalogu, type ProduktKatalogu, stanyZMagazynu } from './katalog'

const produkt = (sku: string, o: Partial<ProduktKatalogu> = {}): ProduktKatalogu => ({ id: `p-${sku}`, sku, kind: 'STOCKED', unit: 'SZT', stan: 0, zajety: false, cena: null, ...o })

describe('odczyt Fakturowni', () => {
  it('indeks po kodzie bez wielkości liter, dublet osobno', () => {
    const i = indeksTowarow(TOWARY)
    expect(i.poKodzie.get('bombka-1')).toBe(101)
    expect(i.poKodzie.get('bombka-2')).toBe(102)
    expect(i.dublety.has('dubel')).toBe(true)
    expect(i.poKodzie.has('dubel')).toBe(false)
  })
  it('stany i ceny', () => {
    expect(stanyZMagazynu(MAGAZYN)).toEqual(new Map([[101, 7], [105, 2.5]]))
    const c = cenyZCennika(CENNIK, 5407)
    expect(c.get(101)).toBe(12.99)
    expect(c.get(102)).toBeNull() // dwie różne ceny
    expect(c.has(999)).toBe(false)
  })
  it('KOMP-11: pozycja procentowa nie staje się ceną brutto w PLN', () => {
    const pozycje = CENNIK.price_list_positions
    const cena = cenyZCennika({ ...CENNIK, price_list_positions: [{ ...pozycje[0], use_percentage: true }] }, CENNIK.id)
    expect(cena.has(101)).toBe(false)
  })
  it('cennik w innej walucie albo inny id = błąd', () => {
    expect(() => cenyZCennika({ ...CENNIK, currency: 'EUR' }, 5407)).toThrow(BladCennika)
    expect(() => cenyZCennika(CENNIK, 1)).toThrow(BladCennika)
  })
})

describe('planKatalogu', () => {
  const indeks = indeksTowarow(TOWARY)
  const stany = stanyZMagazynu(MAGAZYN)
  const ceny = cenyZCennika(CENNIK, 5407)

  it('tylko podzbiór; nieobecny w liście magazynu = 0; kg w gramach', () => {
    const produkty = [produkt('BOMBKA-1', { stan: 3 }), produkt('bombka-2', { stan: 4 }), produkt('SZYSZKI-KG', { unit: 'KG', stan: 0 }), produkt('POZA', { stan: 9 })]
    const p = planKatalogu({ produkty, podzbior: ['bombka-1', 'bombka-2', 'szyszki-kg'], indeks, stany, ceny: null })
    expect(p.stany).toEqual([
      { productId: 'p-BOMBKA-1', sku: 'BOMBKA-1', z: 3, na: 7 },
      { productId: 'p-bombka-2', sku: 'bombka-2', z: 4, na: 0 },
      { productId: 'p-SZYSZKI-KG', sku: 'SZYSZKI-KG', z: 0, na: 2500 },
    ])
  })

  it('dublet, brak w Fakturowni, brak produktu, rezerwacja: pominięte z powodem', () => {
    const produkty = [produkt('DUBEL'), produkt('BOMBKA-1', { zajety: true }), produkt('NIEMA')]
    const p = planKatalogu({ produkty, podzbior: ['dubel', 'bombka-1', 'niema', 'zgubiony'], indeks, stany, ceny: null })
    expect(p.stany).toEqual([])
    expect(p.pominiete).toEqual([
      { sku: 'dubel', powod: 'DUBLET_KODU' },
      { sku: 'bombka-1', powod: 'REZERWACJA' },
      { sku: 'niema', powod: 'BRAK_W_FAKTUROWNI' },
      { sku: 'zgubiony', powod: 'BRAK_PRODUKTU' },
    ])
  })

  it('nie synchronizuje żadnego z dwóch produktów Kompletora pasujących do tego samego SKU', () => {
    const produkty = [produkt('BOMBKA-1', { stan: 3 }), produkt('bombka-1', { stan: 5 })]
    const p = planKatalogu({ produkty, podzbior: ['bombka-1'], indeks, stany, ceny })
    expect(p).toEqual({ stany: [], ceny: [], pominiete: [{ sku: 'bombka-1', powod: 'DUBLET_KODU' }] })
  })

  it('planuje wyzerowanie starej rezerwacji nawet przy takim samym stanie z Fakturowni', () => {
    const produkty = [produkt('BOMBKA-1', { stan: 7, wyzerujRezerwacje: true })]
    const p = planKatalogu({ produkty, podzbior: ['bombka-1'], indeks, stany, ceny: null })
    expect(p.stany).toEqual([{ productId: 'p-BOMBKA-1', sku: 'BOMBKA-1', z: 7, na: 7 }])
  })

  it('idempotentne: te same wartości = pusty plan', () => {
    const produkty = [produkt('BOMBKA-1', { stan: 7, cena: 12.99 })]
    const p = planKatalogu({ produkty, podzbior: ['bombka-1'], indeks, stany, ceny })
    expect(p.stany).toEqual([])
    expect(p.ceny).toEqual([])
    expect(p.pominiete).toEqual([])
  })

  it('ceny: zmiana, konflikt bez zmiany', () => {
    const produkty = [produkt('BOMBKA-1', { cena: 10 }), produkt('bombka-2', { cena: 15 })]
    const p = planKatalogu({ produkty, podzbior: ['bombka-1', 'bombka-2'], indeks, stany: null, ceny })
    expect(p.ceny).toEqual([{ productId: 'p-BOMBKA-1', sku: 'BOMBKA-1', z: 10, na: 12.99 }])
    expect(p.pominiete).toEqual([{ sku: 'bombka-2', powod: 'KONFLIKT_CENY' }])
  })
})
