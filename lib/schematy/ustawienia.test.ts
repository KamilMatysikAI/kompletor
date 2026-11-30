// Schematy odczytu ustawień firmy i konfiguracji konta: przyjmują wszystko, co przyjmowały dawne ręczne parsery
// (nieznane klucze zostają, zła wartość pominięta), oraz stare postaci danych.
import { describe, expect, it } from 'vitest'
import { loadBlStatusMap, parseOrgSettings } from '../organizacje'
import { parseCatalogRules } from '../import/bez-stanu'
import { czytajFeedy } from '../produkty/zdjecia-feed'
import { czytajKonfiguracjeKonta, czytajUstawieniaFirmy, FEED_MAX_ADRESOW } from './ustawienia'

describe('ustawienia firmy (Organization.settings)', () => {
  it('nie-obiekt = puste ustawienia, bez wyjątku', () => {
    for (const v of [null, undefined, 'x', 5, [], [{ baselinker: { inventoryId: '1' } }]]) {
      expect(czytajUstawieniaFirmy(v).baselinker).toBeUndefined()
      expect(parseOrgSettings(v as never)).toEqual({})
    }
  })

  it('nieznane sekcje i klucze zostają bez zmian', () => {
    const s = czytajUstawieniaFirmy({ faktury: { program: 'brak' }, baselinker: { inventoryId: ' 7 ', slad: { x: 1 } }, inne: [1] })
    expect(s['faktury']).toEqual({ program: 'brak' })
    expect(s['inne']).toEqual([1])
    expect(s.baselinker).toMatchObject({ inventoryId: '7', slad: { x: 1 } })
  })

  it('baselinker.inventoryId: przycięty; pusty, nie-tekst albo zła sekcja = brak', () => {
    expect(parseOrgSettings({ baselinker: { inventoryId: ' 123 ' } })).toEqual({ baselinker: { inventoryId: '123' } })
    for (const bl of [{ inventoryId: '   ' }, { inventoryId: 5 }, {}, 'x', [1], null]) expect(parseOrgSettings({ baselinker: bl } as never)).toEqual({})
  })

  it('mapa statusów BL: zły wpis pominięty, pewnosc jako tekst, klucz tylko tekstowy', async () => {
    const settings = {
      baselinker: {
        statusy: {
          '1': { status: 'NEW', nazwa: 'Nowe', pewnosc: 'pewne', klucz: 'nowe' },
          '2': { status: 'PACKED', nazwa: 'Spakowane' },
          '3': { status: 'NEW' },
          '4': 'zły',
          '5': { status: 'NEW', nazwa: 'X', klucz: 7, pewnosc: 3 },
        },
      },
    }
    const db = { organization: { findFirst: async () => ({ settings }) } }
    expect(await loadBlStatusMap(db as never)).toEqual({
      '1': { status: 'NEW', nazwa: 'Nowe', pewnosc: 'pewne', klucz: 'nowe' },
      '2': { status: 'PACKED', nazwa: 'Spakowane', pewnosc: '' },
      '5': { status: 'NEW', nazwa: 'X', pewnosc: '3' },
    })
    const pusta = { organization: { findFirst: async () => ({ settings: { baselinker: { statusy: ['x'] } } }) } }
    expect(await loadBlStatusMap(pusta as never)).toEqual({})
    const brak = { organization: { findFirst: async () => null } }
    expect(await loadBlStatusMap(brak as never)).toEqual({})
  })

  it('catalog: listy przycięte i bez powtórek; śmieci i zła sekcja = puste listy', () => {
    expect(parseCatalogRules({ noStock: { skus: [' A ', 'A', 5, '', 'B'], shopCategories: ['WOO:1'] }, nonOfferSkus: 'x', inne: 1 })).toEqual({
      noStockSkus: ['A', 'B'],
      noStockShopCategories: ['WOO:1'],
      nonOfferSkus: [],
    })
    const puste = { noStockSkus: [], noStockShopCategories: [], nonOfferSkus: [] }
    for (const v of [undefined, null, 'x', [], { noStock: 'x' }, { noStock: [1, 2] }]) expect(parseCatalogRules(v)).toEqual(puste)
    expect(parseCatalogRules({ nonOfferSkus: ['N'] })).toEqual({ ...puste, nonOfferSkus: ['N'] })
  })

  it('feedy: tylko bezpieczne adresy https, zły „konto” pominięty, najwyżej FEED_MAX_ADRESOW', () => {
    const adresy = [
      { url: 'https://sklep.example/feed.xml', konto: 'WOO:1' },
      { url: 'http://sklep.example/feed.xml' },
      { url: 'https://sklep.example/b.xml', konto: 'zle konto' },
      'x',
      { url: 5 },
      ...Array.from({ length: 10 }, (_, i) => ({ url: `https://sklep.example/${i}.xml` })),
    ]
    const f = czytajFeedy({ feedyProduktowe: { adresy } } as never)
    expect(f[0]).toEqual({ url: 'https://sklep.example/feed.xml', konto: 'WOO:1' })
    expect(f[1]).toEqual({ url: 'https://sklep.example/b.xml' })
    expect(f).toHaveLength(FEED_MAX_ADRESOW)
    for (const v of [null, { feedyProduktowe: 'x' }, { feedyProduktowe: { adresy: 'x' } }]) expect(czytajFeedy(v as never)).toEqual([])
  })
})

describe('konfiguracja konta (ChannelConfig.config)', () => {
  it('nie-obiekt = pusty obiekt; klucze bez zmian', () => {
    for (const v of [null, undefined, 'x', 3, [1]]) expect(czytajKonfiguracjeKonta(v)).toEqual({})
    expect(czytajKonfiguracjeKonta({ baseUrl: 'https://a.example', zapisWlaczony: true, envPrefix: 'X', inny: { a: 1 } })).toEqual({
      baseUrl: 'https://a.example',
      zapisWlaczony: true,
      envPrefix: 'X',
      inny: { a: 1 },
    })
  })

  it('pola json: dawny tekst JSON czytany jako obiekt, obiekt bez zmian, zły JSON zostaje tekstem', () => {
    expect(czytajKonfiguracjeKonta({ kodyPrzewoznikow: '{"DPD":"dpd"}' })).toEqual({ kodyPrzewoznikow: { DPD: 'dpd' } })
    expect(czytajKonfiguracjeKonta({ kodyPrzewoznikow: { DPD: 'dpd' } })).toEqual({ kodyPrzewoznikow: { DPD: 'dpd' } })
    expect(czytajKonfiguracjeKonta({ kodyPrzewoznikow: '{zły' })).toEqual({ kodyPrzewoznikow: '{zły' })
    expect(czytajKonfiguracjeKonta({ nadawca: '{"name":"A"}' })).toEqual({ nadawca: { name: 'A' } })
  })
})
