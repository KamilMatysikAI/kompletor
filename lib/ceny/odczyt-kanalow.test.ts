// Ceny z odczytów źródeł (tylko parsowanie, bez sieci): grupy cen wFirmy, promocja Woo, rabat Empik, arkusz XLSX.
import { describe, expect, it } from 'vitest'
import { wfGoodFromApi } from '../import/normalizacja'
import { promocjaWoo, wooOfferFromApi } from '../adaptery/woo'
import { cenaOfertyEmpik } from '../adaptery/mirakl-empik'
import { arkuszCen } from './arkusz'
import type { RaportCen } from './raport'

describe('grupy cen towaru wFirmy', () => {
  it('wszystkie grupy z `good_prices`, detaliczna zostaje ceną produktu', () => {
    const g = wfGoodFromApi(
      {
        id: '11',
        code: 'TEST-1',
        name: 'Towar',
        unit: 'szt.',
        good_prices: {
          '0': { good_price: { name: 'detaliczna', netto: '16.18', brutto: '19.90' } },
          '1': { good_price: { name: 'hurtowa', netto: '10.00', brutto: '12.30' } },
          '2': { good_price: { name: '', netto: '1', brutto: '1' } },
        },
      },
      new Map(),
    )
    expect(g.priceGrossRetail).toBe(19.9)
    expect(g.prices).toEqual([
      { name: 'detaliczna', net: 16.18, gross: 19.9 },
      { name: 'hurtowa', net: 10, gross: 12.3 },
    ])
  })
})

describe('promocja w sklepie Woo', () => {
  const base = { id: 5, sku: 'A', name: 'A', status: 'publish', manage_stock: false, regular_price: '20.00', tax_status: 'taxable', tax_class: '' }

  it('trwająca promocja: cena regularna zostaje ceną oferty, promocyjna osobno', () => {
    const o = wooOfferFromApi({ ...base, on_sale: true, sale_price: '15.00', price: '15.00', date_on_sale_to_gmt: '2026-11-30T22:59:59' }, '5', null, true)
    expect(o.priceGross).toBe(20)
    expect(o.promoPriceGross).toBe(15)
    expect(o.promoUntil?.toISOString()).toBe('2026-11-30T22:59:59.000Z')
  })

  it('bez promocji albo z ceną promocyjną nie niższą: brak pól promocji', () => {
    expect(promocjaWoo({ ...base, on_sale: false, sale_price: '15.00' }, null, true, null)).toEqual({})
    expect(promocjaWoo({ ...base, on_sale: true, sale_price: '' }, null, true, null)).toEqual({})
    expect(promocjaWoo({ ...base, on_sale: true, sale_price: '25.00' }, null, true, null)).toEqual({})
  })

  it('sklep z cenami netto: promocja przeliczona stawką klasy podatkowej', () => {
    expect(promocjaWoo({ ...base, regular_price: '10.00', on_sale: true, sale_price: '8.00' }, null, false, new Map([['standard', '23']]))).toEqual({ promoPriceGross: 9.84, promoUntil: null })
  })
})

describe('cena oferty Empik', () => {
  it('bez rabatu: cena obowiązująca', () => {
    expect(cenaOfertyEmpik({ price: 49.99 })).toEqual({ priceGross: 49.99 })
  })

  it('z rabatem: cena regularna sprzed rabatu, obowiązująca jako promocyjna', () => {
    expect(cenaOfertyEmpik({ price: 39.99, discount: { origin_price: 49.99, discount_price: 39.99, end_date: '2026-12-01T00:00:00Z' } })).toEqual({
      priceGross: 49.99,
      promoPriceGross: 39.99,
      promoUntil: new Date('2026-12-01T00:00:00Z'),
    })
  })

  it('nieczytelna kwota = brak ceny, nie błąd', () => {
    expect(cenaOfertyEmpik({ price: 'abc' })).toEqual({})
    expect(cenaOfertyEmpik({})).toEqual({})
  })

  it('rabat w innym kształcie: bez ceny i bez oznaczenia promocji, nie błąd', () => {
    expect(cenaOfertyEmpik({ price: 39.99, discount: 'x' })).toEqual({})
    expect(cenaOfertyEmpik({ price: 39.99, discount: { discount_price: 39.99 } })).toEqual({})
    expect(cenaOfertyEmpik({ price: 39.99, discount: { origin_price: 'abc' } })).toEqual({})
    expect(cenaOfertyEmpik({ price: 39.99, discount: [49.99] })).toEqual({})
  })

  it('rabat bez obniżki albo pusty: cena obowiązująca', () => {
    expect(cenaOfertyEmpik({ price: 49.99, discount: { origin_price: 49.99 } })).toEqual({ priceGross: 49.99 })
    expect(cenaOfertyEmpik({ price: 49.99, discount: null })).toEqual({ priceGross: 49.99 })
  })
})

describe('arkusz raportu cen', () => {
  it('kwoty w złotych, status po ludzku, promocja tylko przy oznaczonym wierszu', () => {
    const r = {
      wiersze: [
        { kontoNazwa: 'Sklep', externalId: '5', sku: 'A', produkt: 'A', cenaKanaluGr: 2000, walutaKanalu: 'PLN', kanalOdczytAt: null, oczekiwanaGr: 1990, roznicaGr: 10, roznicaProc: 0.5, zrodloOpis: 'cennik Detaliczny', cenaOdczytAt: null, cenaZmianaAt: null, status: 'ROZNICA', promocja: true, promocjaGr: 1500, promocjaDo: null },
      ],
    } as unknown as RaportCen
    const a = arkuszCen(r)[0]!
    expect(a.wiersze[0]).toEqual(['Sklep', '5', 'A', 'A', 20, 'PLN', null, 19.9, 0.1, 0.5, 'cennik Detaliczny', null, null, 'różnica', 15, null])
  })
})
