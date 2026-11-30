// Liczba poleceń SQL w miejscach, które kiedyś szły „zapytanie na wiersz”: przy realistycznej liczbie wierszy
// liczba zapytań nie może rosnąć z liczbą wierszy. Wyniki merytoryczne sprawdzają testy poszczególnych modułów;
// tu tylko pułap zapytań i podstawowa poprawność wyniku. Dane fikcyjne.
import { afterAll, beforeEach, describe, expect, it } from 'vitest'
import { DEFAULT_WAREHOUSE } from '@/lib/rdzen/stan'
import { przeniesKategorie, zmienNazweKategorii } from '@/lib/produkty/kategorie'
import type { ChannelAdapter, ChannelOfferRow } from '@/lib/adaptery/kontrakt'
import { pobierzOferty } from '@/lib/kanaly/oferty'
import { ACC, offer, product, T0 } from './rdzen-fixtures'
import { DEFAULT_CHANNEL_ADAPTER } from '@/lib/adaptery'
import { testDb, truncateAll } from './db'
import { policzZapytania } from './licznik-zapytan'

const a = testDb()
const USER = 'uzytkownik-testowy-zbiorcze'

afterAll(async () => {
  await a.$disconnect()
})
beforeEach(async () => {
  await truncateAll()
  await a.warehouse.create({ data: { id: DEFAULT_WAREHOUSE, name: 'Główny (test)' } })
})

describe('kategorie: ścieżki poddrzewa', () => {
  const N = 200
  async function drzewo(): Promise<{ korzen: string; cel: string }> {
    const korzen = await a.productCategory.create({ data: { name: 'Gałąź', path: 'Gałąź', depth: 1, slug: 'galaz', sortOrder: 0 }, select: { id: true } })
    const cel = await a.productCategory.create({ data: { name: 'Cel', path: 'Cel', depth: 1, slug: 'cel', sortOrder: 1 }, select: { id: true } })
    const sep = ' > '
    await a.productCategory.createMany({
      data: Array.from({ length: N }, (_, i) => ({ name: `Liść ${i}`, parentId: korzen.id, path: `Gałąź${sep}Liść ${i}`, depth: 2, slug: `galaz-lisc-${i}`, sortOrder: i })),
    })
    const lisc0 = await a.productCategory.findFirst({ where: { name: 'Liść 0' }, select: { id: true } })
    await a.productCategory.create({ data: { name: 'Wnuk', parentId: lisc0!.id, path: `Gałąź${sep}Liść 0${sep}Wnuk`, depth: 3, slug: 'galaz-lisc-0-wnuk', sortOrder: 0 } })
    return { korzen: korzen.id, cel: cel.id }
  }

  it(`zmiana nazwy i przeniesienie gałęzi z ${N + 1} podkategoriami: stała liczba zapytań, ścieżki i głębokości poprawne`, async () => {
    const { korzen, cel } = await drzewo()
    const zmiana = await policzZapytania(() => zmienNazweKategorii(a, korzen, 'Gałąź nowa', USER))
    expect(zmiana.wynik).toEqual({ ok: true, value: { zmieniona: true } })
    const przeniesienie = await policzZapytania(() => przeniesKategorie(a, korzen, cel, USER))
    expect(przeniesienie.wynik.ok).toBe(true)
    console.log(`[zapytania] kategorie: zmiana nazwy ${zmiana.zapytan}, przeniesienie ${przeniesienie.zapytan}`)
    expect(zmiana.zapytan).toBeLessThan(30)
    expect(przeniesienie.zapytan).toBeLessThan(30)
    const wiersze = await a.productCategory.findMany({ where: { NOT: { id: cel } }, select: { name: true, path: true, depth: true } })
    const po = new Map(wiersze.map((w) => [w.name, w]))
    expect(po.get('Gałąź nowa')).toEqual({ name: 'Gałąź nowa', path: 'Cel > Gałąź nowa', depth: 2 })
    expect(po.get('Liść 7')).toEqual({ name: 'Liść 7', path: 'Cel > Gałąź nowa > Liść 7', depth: 3 })
    expect(po.get('Wnuk')).toEqual({ name: 'Wnuk', path: 'Cel > Gałąź nowa > Liść 0 > Wnuk', depth: 4 })
    expect(wiersze.every((w) => w.path.startsWith('Cel > Gałąź nowa'))).toBe(true)
  })
})

describe('„Pobierz oferty”: odczyty zbiorcze zamiast zapytania i transakcji na ofertę', () => {
  const N = 150
  it(`${N} ofert powiązanych i ${N} bez produktu: najwyżej jedno zapytanie na ofertę (zapis odczytu), wynik bez zmian`, async () => {
    await a.channelConfig.create({ data: { ...ACC.WOO_SD, name: 'Sklep testowy', adapterKey: DEFAULT_CHANNEL_ADAPTER.WOO } })
    const wiersze: ChannelOfferRow[] = []
    for (let i = 0; i < N; i++) {
      const p = await product(a, `ZB-${i}`, 10)
      await offer(a, 'WOO_SD', `p-${i}`, p)
      // co trzecia oferta z ilością inną niż stan: rozjazd na liście
      wiersze.push({ externalId: `p-${i}`, sku: `ZB-${i}`, ean: null, name: `Oferta ${i}`, qty: i % 3 ? 10 : 7, active: true })
    }
    for (let i = 0; i < N; i++) wiersze.push({ externalId: `n-${i}`, sku: `NOWY-${i}`, ean: null, name: `Nowa ${i}`, qty: 1, active: true })
    // jedna z produktem wyłączonym i jedna różniąca się wielkością liter: te same stany co w transakcji
    await a.product.update({ where: { id: await product(a, 'WYL-1', 0) }, data: { active: false } })
    wiersze.push({ externalId: 'w-1', sku: 'WYL-1', ean: null, name: 'Wyłączony', qty: 1, active: true })
    await product(a, 'Duze-1', 0)
    wiersze.push({ externalId: 'd-1', sku: 'DUZE-1', ean: null, name: 'Wielkość liter', qty: 1, active: true })
    const atrapa = { manifest: { capabilities: ['offers.read'] }, listOffers: async () => ({ items: wiersze, nextCursor: null }) } as unknown as ChannelAdapter
    const { wynik, zapytan } = await policzZapytania(() => pobierzOferty(a, ACC.WOO_SD, atrapa, { hasBl: true, hasWfirma: true, actorId: 'test', now: T0 }))
    console.log(`[zapytania] oferty: ${zapytan} na ${wiersze.length} ofert`)
    expect(wynik).toMatchObject({ read: 2 * N + 2, kept: N, bezProduktu: N + 1, wieloznaczne: 1, newOffers: 0, errors: 0 })
    expect(wynik.rozjazdy).toHaveLength(N / 3)
    expect(await a.channelOfferRead.findFirstOrThrow({ where: { externalId: 'w-1' } })).toMatchObject({ state: 'BEZ_PRODUKTU', note: 'produkt o SKU „WYL-1” jest wyłączony: włącz go na karcie produktu albo przypisz ofertę innemu' })
    expect(await a.channelOfferRead.findFirstOrThrow({ where: { externalId: 'd-1' } })).toMatchObject({ state: 'WIELOZNACZNE' })
    expect(await a.channelOfferRead.findFirstOrThrow({ where: { externalId: 'n-0' } })).toMatchObject({ state: 'BEZ_PRODUKTU', note: 'brak produktu o tym SKU: firma z BL albo wFirmą zakłada produkty importem' })
    // pierwsze pobranie: odczyty jeszcze nie istnieją (UPDATE bez wiersza + INSERT)
    expect(zapytan).toBeLessThan(2 * wiersze.length + 60)
    // kolejne pobranie: jedno polecenie na ofertę, ten sam wynik
    const drugie = await policzZapytania(() => pobierzOferty(a, ACC.WOO_SD, atrapa, { hasBl: true, hasWfirma: true, actorId: 'test', now: T0 }))
    console.log(`[zapytania] oferty, drugie pobranie: ${drugie.zapytan} na ${wiersze.length} ofert`)
    expect(drugie.wynik).toMatchObject({ read: 2 * N + 2, kept: N, bezProduktu: N + 1, wieloznaczne: 1, newOffers: 0, errors: 0 })
    expect(await a.channelOfferRead.count()).toBe(wiersze.length)
    expect(drugie.zapytan).toBeLessThan(wiersze.length + 60)
  })
})
