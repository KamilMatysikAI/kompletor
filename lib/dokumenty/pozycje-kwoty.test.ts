import { describe, expect, it } from 'vitest'
import { type PozycjaZamowienia, type WejsciePozycji, zlozPozycjeDokumentu } from './pozycje'

const poz = (o: Partial<PozycjaZamowienia> = {}): PozycjaZamowienia => ({
  sku: 'A1',
  rodzaj: 'STOCKED',
  nazwa: 'Towar testowy A1',
  jednostka: 'SZT',
  wfirmaGoodId: '500',
  qty: 2,
  qtyOdrzucone: 0,
  naOferte: 1,
  cenaBruttoGr: 2000,
  stawkaVat: '23',
  ...o,
})
const wej = (o: Partial<WejsciePozycji> = {}): WejsciePozycji => ({
  totalGross: 40,
  pozycje: [poz()],
  wysylka: { nazwa: 'Wysyłka', stawkaVat: '23' },
  ...o,
})

const kody = (w: WejsciePozycji) => zlozPozycjeDokumentu(w).problemy.map((p) => p.kod)

describe('wartości i ilości w pozycjach dokumentu', () => {
  it('wysyłka: różnica do kwoty zamówienia jako good.id=0 ze stawką z konfiguracji', () => {
    const f = zlozPozycjeDokumentu(wej({ totalGross: 52.99 }))
    expect(f.linie.at(-1)).toMatchObject({ wysylka: true, goodId: 0, bruttoGr: 1299, stawkaVat: '23' })
    expect(f.bruttoGr).toBe(5299)
  })

  it('bez wysyłki, gdy pozycje dają całą kwotę', () => {
    expect(zlozPozycjeDokumentu(wej()).linie.some((l) => l.wysylka)).toBe(false)
  })

  it('zaokrąglenia: oferta na kilka sztuk bazowych dzieli się na dwie linie, suma co do grosza', () => {
    const f = zlozPozycjeDokumentu(wej({ totalGross: 10, pozycje: [poz({ qty: 3, naOferte: 3, cenaBruttoGr: 1000 })] }))
    expect(f.problemy).toEqual([])
    expect(f.linie.map((l) => [l.ilosc, l.cenaBruttoGr])).toEqual([
      [2, 333],
      [1, 334],
    ])
    expect(f.bruttoGr).toBe(1000)
  })

  it('kilogramy: ilość w kg, cena za kg, oferta 50 g liczona za sztukę oferty', () => {
    const f = zlozPozycjeDokumentu(wej({ totalGross: 25, pozycje: [poz({ jednostka: 'KG', qty: 100, naOferte: 50, cenaBruttoGr: 1250 })] }))
    expect(f.problemy).toEqual([])
    expect(f.linie[0]).toMatchObject({ ilosc: 0.1, jednostka: 'kg', cenaBruttoGr: 25000, bruttoGr: 2500, sztukOferty: 2 })
  })

  it('reszta ułamkowej ilości idzie do wysyłki, suma równa totalGross', () => {
    // 2,5 kg za 10,01 zł: żadna cena nie trafia w grosz (400 → 10,00; 401 → 10,03; 399 → 9,98), reszta 1 gr
    const towar = poz({ jednostka: 'KG', qty: 2500, naOferte: 2500, cenaBruttoGr: 1001 })
    const f = zlozPozycjeDokumentu(wej({ totalGross: 15.01, pozycje: [towar] }))
    expect(f.problemy).toEqual([])
    expect(f.linie.map((l) => [l.ilosc, l.cenaBruttoGr, l.bruttoGr, !!l.wysylka])).toEqual([
      [2.5, 400, 1000, false],
      [1, 501, 501, true],
    ])
    expect(f.bruttoGr).toBe(1501)
  })

  it('reszta ułamkowej ilości bez wysyłki = problem, faktury nie ma', () => {
    const towar = poz({ jednostka: 'KG', qty: 2500, naOferte: 2500, cenaBruttoGr: 1001 })
    const f = zlozPozycjeDokumentu(wej({ totalGross: 10.01, pozycje: [towar] }))
    expect(f.problemy.map((p) => [p.kategoria, p.kod, p.nasze])).toEqual([['ZAOKRAGLENIE', 'reszta-bez-wysylki', 1]])
  })

  it('brak stawki VAT = problem jawny, także na składniku zestawu', () => {
    expect(zlozPozycjeDokumentu(wej({ pozycje: [poz({ stawkaVat: null })] })).problemy).toEqual([{ kategoria: 'VAT', kod: 'brak-stawki', sku: 'A1' }])
    const skladniki = [{ sku: 'S1', nazwa: 'S', jednostka: 'SZT' as const, wfirmaGoodId: '601', qty: 1, cenaDetalicznaBrutto: 30, stawkaVat: null }]
    const f = zlozPozycjeDokumentu(wej({ totalGross: 33, pozycje: [poz({ sku: 'Z1', rodzaj: 'BUNDLE', wfirmaGoodId: null, qty: 1, cenaBruttoGr: 3300, stawkaVat: null, skladniki })] }))
    expect(f.problemy).toEqual([{ kategoria: 'VAT', kod: 'brak-stawki', sku: 'S1' }])
  })

  it('zestaw rozbity wg splitBundlePrice, VAT składników, suma równa cenie zestawu', () => {
    const skladniki = [
      { sku: 'S1', nazwa: 'Składnik 1', jednostka: 'SZT' as const, wfirmaGoodId: '601', qty: 1, cenaDetalicznaBrutto: 30, stawkaVat: '23' },
      { sku: 'S2', nazwa: 'Składnik 2', jednostka: 'SZT' as const, wfirmaGoodId: '602', qty: 1, cenaDetalicznaBrutto: 10, stawkaVat: '5' },
    ]
    const f = zlozPozycjeDokumentu(wej({ totalGross: 66, pozycje: [poz({ sku: 'Z1', rodzaj: 'BUNDLE', wfirmaGoodId: null, qty: 2, cenaBruttoGr: 3300, stawkaVat: null, skladniki })] }))
    expect(f.problemy).toEqual([])
    expect(f.linie.map((l) => [l.sku, l.zestawSku, l.ilosc, l.cenaBruttoGr, l.stawkaVat])).toEqual([
      ['S1', 'Z1', 2, 2475, '23'],
      ['S2', 'Z1', 2, 825, '5'],
    ])
    expect(f.bruttoGr).toBe(6600)
  })

  it('zestaw bez ceny do rozbicia i składnik bez powiązania = problemy jawne', () => {
    const c = { sku: 'S1', nazwa: 'S', jednostka: 'SZT' as const, wfirmaGoodId: null, qty: 1, cenaDetalicznaBrutto: 30, stawkaVat: '23' }
    expect(kody(wej({ pozycje: [poz({ sku: 'Z1', rodzaj: 'BUNDLE', skladniki: [] })] }))).toContain('zestaw-bez-rozbicia')
    expect(kody(wej({ pozycje: [poz({ sku: 'Z1', rodzaj: 'BUNDLE', wfirmaGoodId: null, qty: 1, totalGross: 20, skladniki: [c] } as Partial<PozycjaZamowienia>)], totalGross: 20 }))).toContain('brak-towaru-wfirmy')
  })

  it('pozycja RECZNA z katalogu idzie jak każda inna; produkt bez stanu jako usługa', () => {
    const f = zlozPozycjeDokumentu(wej({ totalGross: 60, pozycje: [poz(), poz({ sku: 'E1', rodzaj: 'DIGITAL', wfirmaGoodId: '900', qty: 1, stawkaVat: '5' })] }))
    expect(f.problemy).toEqual([])
    expect(f.linie[1]).toMatchObject({ usluga: true, goodId: 900, stawkaVat: '5' })
  })

  it('usługa bez odpowiednika w wFirmie: good.id=0 z nazwy pozycji, bez problemu (15.1)', () => {
    const f = zlozPozycjeDokumentu(wej({ totalGross: 20, pozycje: [poz({ sku: 'E1', rodzaj: 'DIGITAL', wfirmaGoodId: null, qty: 1 })] }))
    expect(f.problemy).toEqual([])
    expect(f.linie[0]).toMatchObject({ goodId: 0, usluga: true })
  })

  it('brak powiązania z wFirmą i pozycja bez produktu mają odrębne przyczyny', () => {
    const a = zlozPozycjeDokumentu(wej({ pozycje: [poz({ wfirmaGoodId: null })] }))
    expect(a.problemy).toEqual([{ kategoria: 'BRAK_POWIAZANIA', kod: 'brak-towaru-wfirmy', sku: 'A1', dotyczyProgramu: 'wfirma' }])
    expect(kody(wej({ pozycje: [poz({ sku: null, rodzaj: null, wfirmaGoodId: null })] }))).toEqual(['pozycja-bez-produktu'])
  })

  it('stawki VAT są normalizowane przed wyliczeniem netto', () => {
    const dokument = zlozPozycjeDokumentu(wej({ pozycje: [poz({ stawkaVat: '5.00' })] }))
    expect(dokument.linie[0]?.stawkaVat).toBe('5')
    expect(dokument.nettoGr).toBe(3810)
    expect(zlozPozycjeDokumentu(wej({ pozycje: [poz({ stawkaVat: '0' })] })).nettoGr).toBe(4000)
  })

  it('pozycja odrzucona nie wchodzi na fakturę ani do wysyłki', () => {
    const f = zlozPozycjeDokumentu(wej({ totalGross: 52, pozycje: [poz({ qtyOdrzucone: 1 })] }))
    expect(f.problemy).toEqual([])
    expect(f.linie[0]).toMatchObject({ ilosc: 1 })
    expect(f.linie[1]).toMatchObject({ wysylka: true, bruttoGr: 1200 })
    expect(f.bruttoGr).toBe(3200)
  })

  it('pozycje droższe niż zamówienie i brak pozycji = problemy', () => {
    expect(kody(wej({ totalGross: 30 }))).toEqual(['pozycje-drozsze-niz-zamowienie'])
    expect(kody(wej({ pozycje: [], totalGross: 0 }))).toContain('nic-do-faktury')
  })
})
