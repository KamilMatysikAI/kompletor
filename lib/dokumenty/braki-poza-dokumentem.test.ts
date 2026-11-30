// Braki po spakowaniu (zwrot, mniejsze pobranie) zdejmują towar z dokumentu sprzedaży paczki: ich
// jednostki liczą się jak odrzucone w `pozycjeZamowienia`, bez zmiany `OrderLine.qtyRejected` w bazie.
import { describe, expect, it } from 'vitest'
import { kwotaZwrotuBrakuGr } from '../zwroty/kwota-braku'
import { type BrakPozaDokumentem, jednostkiBrakowPozaDokumentem, KOD_BRAKOW_ZESTAWU, kluczOferty, komunikatDokumentu, type OrderRow, pozycjeZamowienia, type ProductRow, rabatDokumentu, zestawyZBrakamiNiepelnymi, zlozPozycjeDokumentu } from './pozycje'

const produkt = (id: string, o: Partial<ProductRow> = {}): ProductRow =>
  ({ id, sku: id.toUpperCase(), kind: 'STOCKED', unit: 'SZT', nameAccounting: `Towar ${id}`, wfirmaGoodId: '1', vatRate: '23', priceGross: '10.00', bundleComponents: [], ...o }) as unknown as ProductRow

type Linia = { id: string; externalLineId: string; productId: string | null; qty: number; qtyRejected?: number; removed?: boolean; unitPriceGross: number; offerId?: string }
const zamowienie = (linie: Linia[], totalGross: number): OrderRow =>
  ({
    id: 'o1',
    channel: 'WOO',
    channelAccountId: 'konto',
    totalGross,
    shippingCostGross: null,
    parentOrderId: null,
    lines: linie.map((l) => ({ offerId: null, vatRate: null, qtyRejected: 0, removed: false, ...l })),
  }) as unknown as OrderRow

const W = { nazwa: 'Wysyłka', stawkaVat: '23' }

describe('jednostkiBrakowPozaDokumentem', () => {
  const lizak = produkt('liz')
  const s1 = produkt('s1')
  const s2 = produkt('s2')
  const zestaw = produkt('zest', { kind: 'BUNDLE', bundleComponents: [{ componentId: 's1', qtyBase: 1 }, { componentId: 's2', qtyBase: 2 }] as ProductRow['bundleComponents'] })
  const products = new Map([lizak, s1, s2, zestaw].map((p) => [p.id, p]))
  const o = zamowienie(
    [
      { id: 'l1', externalLineId: 'L1', productId: 'liz', qty: 6, unitPriceGross: 10 },
      { id: 'l2', externalLineId: 'L2', productId: 'zest', qty: 3, unitPriceGross: 50 },
    ],
    210,
  )

  it('pozycja zwykła: sztuki braku; kilka braków tej samej pozycji się sumuje', () => {
    const braki: BrakPozaDokumentem[] = [
      { orderLineId: 'l1', productId: 'liz', qtyBase: 2 },
      { orderLineId: 'l1', productId: 'liz', qtyBase: 1 },
    ]
    expect(jednostkiBrakowPozaDokumentem(o, products, braki)).toEqual(new Map([['l1', 3]]))
  })

  it('zestaw: min po składnikach, w dół; brak tylko jednego składnika nie zdejmuje zestawu', () => {
    expect(jednostkiBrakowPozaDokumentem(o, products, [{ orderLineId: 'l2', productId: 's1', qtyBase: 2 }, { orderLineId: 'l2', productId: 's2', qtyBase: 4 }])).toEqual(new Map([['l2', 2]]))
    expect(jednostkiBrakowPozaDokumentem(o, products, [{ orderLineId: 'l2', productId: 's1', qtyBase: 2 }, { orderLineId: 'l2', productId: 's2', qtyBase: 3 }])).toEqual(new Map([['l2', 1]]))
    expect(jednostkiBrakowPozaDokumentem(o, products, [{ orderLineId: 'l2', productId: 's1', qtyBase: 1 }]).size).toBe(0)
  })

  it('najwyżej tyle, ile pozycja ma na dokumencie; pozycja usunięta, bez produktu albo spoza zamówienia = 0', () => {
    const o2 = zamowienie(
      [
        { id: 'l1', externalLineId: 'L1', productId: 'liz', qty: 6, qtyRejected: 5, unitPriceGross: 10 },
        { id: 'l3', externalLineId: 'L3', productId: 'liz', qty: 2, removed: true, unitPriceGross: 10 },
        { id: 'l4', externalLineId: 'L4', productId: null, qty: 2, unitPriceGross: 10 },
      ],
      80,
    )
    const braki: BrakPozaDokumentem[] = [
      { orderLineId: 'l1', productId: 'liz', qtyBase: 4 },
      { orderLineId: 'l3', productId: 'liz', qtyBase: 2 },
      { orderLineId: 'l4', productId: 'liz', qtyBase: 2 },
      { orderLineId: 'obca', productId: 'liz', qtyBase: 2 },
    ]
    expect(jednostkiBrakowPozaDokumentem(o2, products, braki)).toEqual(new Map([['l1', 1]]))
  })
})

describe('pozycjeZamowienia z brakami po spakowaniu', () => {
  const products = new Map([produkt('liz'), produkt('kub')].map((p) => [p.id, p]))

  it('kwota dokumentu = zamówienie − wartość braków, wysyłka bez zmian, bez problemów; bez braków jak dotąd', () => {
    const o = zamowienie(
      [
        { id: 'l1', externalLineId: 'L1', productId: 'liz', qty: 6, unitPriceGross: 10 },
        { id: 'l2', externalLineId: 'L2', productId: 'kub', qty: 2, unitPriceGross: 20 },
      ],
      110,
    )
    const pelny = zlozPozycjeDokumentu({ totalGross: 110, pozycje: pozycjeZamowienia(o, products, new Map()), wysylka: W })
    expect([pelny.bruttoGr, pelny.problemy]).toEqual([11000, []])
    const poBraku = zlozPozycjeDokumentu({ totalGross: 110, pozycje: pozycjeZamowienia(o, products, new Map(), [{ orderLineId: 'l2', productId: 'kub', qtyBase: 1 }]), wysylka: W })
    expect(poBraku.problemy).toEqual([])
    expect(poBraku.bruttoGr).toBe(9000)
    expect(poBraku.linie.map((l) => [l.sku, l.ilosc, l.bruttoGr])).toEqual([
      ['LIZ', 6, 6000],
      ['KUB', 1, 2000],
      [null, 1, 1000],
    ])
    // baza bez zmian: wejście nietknięte
    expect(o.lines.map((l) => l.qtyRejected)).toEqual([0, 0])
  })

  it('cała pozycja w braku: pozycja znika z dokumentu', () => {
    const o = zamowienie([{ id: 'l1', externalLineId: 'L1', productId: 'liz', qty: 3, unitPriceGross: 10 }, { id: 'l2', externalLineId: 'L2', productId: 'kub', qty: 1, unitPriceGross: 20 }], 60)
    const d = zlozPozycjeDokumentu({ totalGross: 60, pozycje: pozycjeZamowienia(o, products, new Map(), [{ orderLineId: 'l1', productId: 'liz', qtyBase: 3 }]), wysylka: W })
    expect(d.problemy).toEqual([])
    expect(d.linie.map((l) => l.sku)).toEqual(['KUB', null])
    expect(d.bruttoGr).toBe(3000)
  })

  it('rodzina zamian: brak po spakowaniu na zamienniku zmniejsza dokument; zamiennik ponad odrzucone dalej jest błędem', () => {
    // pozycja 6 szt., 2 odrzucone i zastąpione zamiennikiem (ta sama cena), w paczce zabrakło 1 szt. zamiennika
    const o = zamowienie(
      [
        { id: 'l1', externalLineId: 'L1', productId: 'liz', qty: 6, qtyRejected: 2, unitPriceGross: 10 },
        { id: 'z1', externalLineId: 'L1#zamiana-1', productId: 'kub', qty: 2, unitPriceGross: 10 },
      ],
      70,
    )
    const d = zlozPozycjeDokumentu({ totalGross: 70, pozycje: pozycjeZamowienia(o, products, new Map(), [{ orderLineId: 'z1', productId: 'kub', qtyBase: 1 }]), wysylka: W })
    expect(d.problemy).toEqual([])
    expect(d.linie.map((l) => [l.sku, l.ilosc])).toEqual([
      ['LIZ', 4],
      ['KUB', 1],
      [null, 1],
    ])
    expect(d.bruttoGr).toBe(6000)
    // zamiennik 3 szt. przy 2 odrzuconych: błąd zostaje, nawet gdy brak na pozycji pierwotnej podnosi odrzucone w pamięci
    const zle = zamowienie(
      [
        { id: 'l1', externalLineId: 'L1', productId: 'liz', qty: 6, qtyRejected: 2, unitPriceGross: 10 },
        { id: 'z1', externalLineId: 'L1#zamiana-1', productId: 'kub', qty: 3, unitPriceGross: 10 },
      ],
      70,
    )
    const p = pozycjeZamowienia(zle, products, new Map(), [{ orderLineId: 'l1', productId: 'liz', qtyBase: 1 }])
    expect(p.find((x) => x.sku === 'KUB')?.zamiennik).toBe('wiecej-niz-odrzucono')
  })
})

describe('zestaw z brakami składników, które nie dają pełnych zestawów', () => {
  const s1 = produkt('s1')
  const s2 = produkt('s2')
  const zestaw = produkt('zest', { kind: 'BUNDLE', bundleComponents: [{ componentId: 's1', qtyBase: 1 }, { componentId: 's2', qtyBase: 2 }] as ProductRow['bundleComponents'] })
  const products = new Map([s1, s2, zestaw].map((p) => [p.id, p]))
  const o = zamowienie([{ id: 'l2', externalLineId: 'L2', productId: 'zest', qty: 2, unitPriceGross: 50 }], 100)

  it('różna liczba zestawów po składnikach, część zestawu albo produkt spoza składu = niepełne; po równo = pełne', () => {
    expect(zestawyZBrakamiNiepelnymi(o, products, [{ orderLineId: 'l2', productId: 's2', qtyBase: 2 }])).toEqual(new Set(['l2']))
    expect(zestawyZBrakamiNiepelnymi(o, products, [{ orderLineId: 'l2', productId: 's1', qtyBase: 1 }, { orderLineId: 'l2', productId: 's2', qtyBase: 1 }])).toEqual(new Set(['l2']))
    expect(zestawyZBrakamiNiepelnymi(o, products, [{ orderLineId: 'l2', productId: 's1', qtyBase: 1 }, { orderLineId: 'l2', productId: 's2', qtyBase: 2 }, { orderLineId: 'l2', productId: 'obcy', qtyBase: 1 }])).toEqual(new Set(['l2']))
    expect(zestawyZBrakamiNiepelnymi(o, products, [{ orderLineId: 'l2', productId: 's1', qtyBase: 1 }, { orderLineId: 'l2', productId: 's2', qtyBase: 2 }]).size).toBe(0)
  })

  it('dokument staje z czytelnym komunikatem zamiast wyjść na pełny zestaw', () => {
    const d = zlozPozycjeDokumentu({ totalGross: 100, pozycje: pozycjeZamowienia(o, products, new Map(), [{ orderLineId: 'l2', productId: 's2', qtyBase: 2 }]), wysylka: W })
    expect(d.problemy).toContainEqual({ kategoria: 'INNE', kod: KOD_BRAKOW_ZESTAWU, sku: 'ZEST' })
    expect(komunikatDokumentu(d.problemy)).toContain('Braki składników zestawu ZEST nie dają pełnych zestawów')
    // braki po równo: bez problemu, dokument na 1 zestaw
    const ok = zlozPozycjeDokumentu({ totalGross: 100, pozycje: pozycjeZamowienia(o, products, new Map(), [{ orderLineId: 'l2', productId: 's1', qtyBase: 1 }, { orderLineId: 'l2', productId: 's2', qtyBase: 2 }]), wysylka: W })
    expect([ok.problemy, ok.bruttoGr]).toEqual([[], 5000])
  })
})

describe('rabat na dokumencie: kwota zwrotu za brak = spadek dokumentu', () => {
  const products = new Map([produkt('liz'), produkt('kub')].map((p) => [p.id, p]))
  /** Dokument z brakiem i bez, kwota zwrotu z ceny dokumentu (`rabatDokumentu`) jak lista „Do zwrotu”. */
  const policz = (o: OrderRow, offers: Map<string, number>, totalGross: number, brak: BrakPozaDokumentem) => {
    const wejscie = { totalGross, kosztWysylki: 15, wysylka: W }
    const pelne = pozycjeZamowienia(o, products, offers)
    const przed = zlozPozycjeDokumentu({ ...wejscie, pozycje: pelne })
    const po = zlozPozycjeDokumentu({ ...wejscie, pozycje: pozycjeZamowienia(o, products, offers, [brak]) })
    const i = o.lines.findIndex((l) => l.id === brak.orderLineId)
    const cena = rabatDokumentu({ ...wejscie, pozycje: pelne }).ceny[i]!
    const zwrot = kwotaZwrotuBrakuGr({ qtyBase: brak.qtyBase, qtyPozycji: o.lines[i]!.qty, cenaOfertyGr: cena, naOferte: pelne[i]!.naOferte, przesuniecie: 0 })
    return { przed: przed.bruttoGr, po: po.bruttoGr, problemy: [...przed.problemy, ...po.problemy], zwrot, wysylka: po.linie.find((l) => l.wysylka)?.bruttoGr }
  }

  it('naOferte 1: 2 × 10,00 + 1 × 20,00, rabat 10%, brak 1 szt.: dokument −9,00, zwrot 9,00, wysyłka 15,00', () => {
    const o = zamowienie([{ id: 'l1', externalLineId: 'L1', productId: 'liz', qty: 2, unitPriceGross: 10 }, { id: 'l2', externalLineId: 'L2', productId: 'kub', qty: 1, unitPriceGross: 20 }], 51)
    const r = policz(o, new Map(), 51, { orderLineId: 'l1', productId: 'liz', qtyBase: 1 })
    expect(r).toEqual({ przed: 5100, po: 4200, problemy: [], zwrot: 900, wysylka: 1500 })
    // dokument (towar) + zwrot = wartość pozycji po rabacie (36,00)
    expect(r.po - 1500 + r.zwrot).toBe(3600)
  })

  it('naOferte 3: oferta 3 szt. za 10,00 + 1 × 20,00, rabat 10%, brak 1 szt.: dokument −3,00, zwrot 3,00', () => {
    const o = zamowienie([{ id: 'l1', externalLineId: 'L1', productId: 'liz', qty: 3, unitPriceGross: 10, offerId: 'O-3' } as Linia, { id: 'l2', externalLineId: 'L2', productId: 'kub', qty: 1, unitPriceGross: 20 }], 42)
    const r = policz(o, new Map([[kluczOferty('WOO', 'konto', 'O-3'), 3]]), 42, { orderLineId: 'l1', productId: 'liz', qtyBase: 1 })
    expect(r).toEqual({ przed: 4200, po: 3900, problemy: [], zwrot: 300, wysylka: 1500 })
    expect(r.po - 1500 + r.zwrot).toBe(2700)
  })

  it('bez rabatu jak dotąd: naOferte 1 zwrot 10,00; naOferte 3 zwrot 3,33 (dokument −3,33)', () => {
    const o1 = zamowienie([{ id: 'l1', externalLineId: 'L1', productId: 'liz', qty: 2, unitPriceGross: 10 }, { id: 'l2', externalLineId: 'L2', productId: 'kub', qty: 1, unitPriceGross: 20 }], 55)
    expect(policz(o1, new Map(), 55, { orderLineId: 'l1', productId: 'liz', qtyBase: 1 })).toEqual({ przed: 5500, po: 4500, problemy: [], zwrot: 1000, wysylka: 1500 })
    const o3 = zamowienie([{ id: 'l1', externalLineId: 'L1', productId: 'liz', qty: 3, unitPriceGross: 10, offerId: 'O-3' } as Linia, { id: 'l2', externalLineId: 'L2', productId: 'kub', qty: 1, unitPriceGross: 20 }], 45)
    expect(policz(o3, new Map([[kluczOferty('WOO', 'konto', 'O-3'), 3]]), 45, { orderLineId: 'l1', productId: 'liz', qtyBase: 1 })).toEqual({ przed: 4500, po: 4167, problemy: [], zwrot: 333, wysylka: 1500 })
  })
})
