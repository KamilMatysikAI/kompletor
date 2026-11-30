// Kraj odbiorcy a moduł przewoźnika: które moduły nadają za granicę i jak brzmi powód odmowy (wspólny dla podglądu
// przesyłki i odmowy adaptera). Bez danych klienta: tylko kody krajów.
import { describe, expect, it } from 'vitest'
import { kodPocztowyZagraniczny, KRAJE_UE, powodKraju, problemKraju, TERYTORIA_POZA_OBSZAREM_UE, terytoriumPozaObszaremUe, zagraniczny, zasiegModulu } from './kraj'

const BEZ = { punkt: false, pobranie: false }

describe('zasięg modułów', () => {
  it('DPD bezpośrednio = Unia, Wysyłam z Allegro = kanał, reszta tylko Polska', () => {
    expect(zasiegModulu('dpd.services.zapis.v1')).toBe('UE')
    expect(zasiegModulu('dpd.services.v1')).toBe('UE')
    expect(zasiegModulu('allegro.wysylam.zapis.v1')).toBe('KANAL')
    for (const k of ['basecourier.zapis.v1', 'inpost.shipx.zapis.v1', 'gls.v1', 'orlenpaczka.v1', 'pocztapolska.v1', 'nieznany.v1', null]) expect(zasiegModulu(k)).toBe('PL')
  })

  it('Unia ma 27 państw z Polską; Grecja jako GR', () => {
    expect(KRAJE_UE.size).toBe(27)
    expect(KRAJE_UE.has('GR')).toBe(true)
    expect(KRAJE_UE.has('GB')).toBe(false)
    expect(KRAJE_UE.has('NO')).toBe(false)
  })
})

describe('powód odmowy przez kraj', () => {
  it('Polska i brak kraju: bez powodu w każdym module', () => {
    for (const k of [null, '', 'PL', 'pl', ' PL ']) {
      expect(powodKraju('basecourier.zapis.v1', k, BEZ)).toBeNull()
      expect(powodKraju('dpd.services.zapis.v1', k, { punkt: true, pobranie: true })).toBeNull()
    }
    expect(zagraniczny(null)).toBe(false)
    expect(zagraniczny('de')).toBe(true)
  })

  it('moduł krajowy za granicą: mówi, co zrobić (DPD bezpośrednio albo „Wysłane” z numerem)', () => {
    const p = powodKraju('basecourier.zapis.v1', 'de', BEZ)!
    expect(p).toContain('Odbiorca za granicą (DE): Base Courier w Kompletorze nadaje tylko w Polsce')
    expect(p).toContain('DPD Polska (bezpośrednio')
    expect(p).toContain('„Wysłane” z numerem nadania')
    expect(powodKraju('pocztapolska.v1', 'CZ', BEZ)).toContain('Poczta Polska w Kompletorze nadaje tylko w Polsce')
  })

  it('DPD: kraj Unii pod adres przechodzi; punkt, pobranie, kraj spoza Unii = odmowa z powodem', () => {
    expect(powodKraju('dpd.services.zapis.v1', 'DE', BEZ)).toBeNull()
    expect(powodKraju('dpd.services.zapis.v1', 'DE', { punkt: true, pobranie: false })).toContain('Punkt odbioru za granicą (DE)')
    expect(powodKraju('dpd.services.zapis.v1', 'DE', { punkt: false, pobranie: true })).toContain('Pobranie za granicą (DE)')
    expect(powodKraju('dpd.services.zapis.v1', 'GB', BEZ)).toContain('poza Unią Europejską (GB)')
    expect(powodKraju('dpd.services.zapis.v1', 'US', { punkt: true, pobranie: true })).toContain('zgłoszenia celnego')
  })

  // każdy wpis listy osobno: przykładowy kod pocztowy terytorium → odmowa jak poza Unią, z nazwą terytorium
  const PRZYKLADY: [string, string, string][] = [
    ['ES', '35001', 'Wyspy Kanaryjskie'],
    ['ES', '38001', 'Wyspy Kanaryjskie'],
    ['ES', '51001', 'Ceuta'],
    ['ES', '52001', 'Melilla'],
    ['FR', '97100', 'francuskie departamenty i terytoria zamorskie'],
    ['FR', '97200', 'francuskie departamenty i terytoria zamorskie'],
    ['FR', '97300', 'francuskie departamenty i terytoria zamorskie'],
    ['FR', '97400', 'francuskie departamenty i terytoria zamorskie'],
    ['FR', '97500', 'francuskie departamenty i terytoria zamorskie'],
    ['FR', '97600', 'francuskie departamenty i terytoria zamorskie'],
    ['FR', '97133', 'francuskie departamenty i terytoria zamorskie'],
    ['FR', '97150', 'francuskie departamenty i terytoria zamorskie'],
    ['FR', '98400', 'francuskie terytoria zamorskie'],
    ['FR', '98600', 'francuskie terytoria zamorskie'],
    ['FR', '98700', 'francuskie terytoria zamorskie'],
    ['FR', '98800', 'francuskie terytoria zamorskie'],
    ['FI', '22100', 'Wyspy Alandzkie'],
    ['FI', 'AX-22100', 'Wyspy Alandzkie'],
    ['IT', '23041', 'Livigno'],
    ['IT', '22061', "Campione d'Italia"],
    ['DE', '27498', 'Helgoland'],
    ['DE', '78266', 'Büsingen am Hochrhein'],
    ['GR', '630 86', 'Góra Athos'],
    ['DK', '3900', 'Grenlandia'],
    ['DK', 'GL-3900', 'Grenlandia'],
    ['DK', 'FO-100', 'Wyspy Owcze'],
  ]
  it.each(PRZYKLADY)('terytorium poza obszarem celnym albo VAT Unii: %s %s (%s) = odmowa jak poza Unią', (kraj, kod, nazwa) => {
    expect(terytoriumPozaObszaremUe(kraj.toLowerCase(), kod)).toBe(nazwa)
    const p = powodKraju('dpd.services.zapis.v1', kraj, { ...BEZ, kodPocztowy: kod })!
    expect(p).toContain(`poza obszarem celnym albo podatkowym Unii (${nazwa}, ${kraj})`)
    expect(p).toContain('zgłoszenia celnego')
    expect(problemKraju('dpd.services.zapis.v1', kraj, { ...BEZ, kodPocztowy: kod })).toMatchObject({ kod: 'kraj_odbiorcy', poziom: 'BLAD' })
  })

  it('lista terytoriów: każdy prefiks ma przykład w teście; kontynentalne kody tych państw przechodzą; bez kodu bez sprawdzenia', () => {
    for (const [kraj, lista] of Object.entries(TERYTORIA_POZA_OBSZAREM_UE)) {
      for (const t of lista) for (const pre of t.prefiksy) expect(PRZYKLADY.some(([k, kod]) => k === kraj && kod.replace(/[^0-9A-Za-z]/g, '').toUpperCase().startsWith(pre)), `${kraj} ${pre}`).toBe(true)
    }
    for (const [kraj, kod] of [['ES', '28001'], ['FR', '75001'], ['FR', '98000'], ['FI', '00100'], ['IT', '23030'], ['IT', '22060'], ['DE', '10115'], ['DE', '78262'], ['GR', '10431'], ['DK', '2100'], ['DK', '3700'], ['AT', '6691']] as const) {
      expect(terytoriumPozaObszaremUe(kraj, kod)).toBeNull()
      expect(powodKraju('dpd.services.zapis.v1', kraj, { ...BEZ, kodPocztowy: kod })).toBeNull()
    }
    expect(powodKraju('dpd.services.zapis.v1', 'ES', BEZ)).toBeNull()
    expect(powodKraju('dpd.services.zapis.v1', 'ES', { ...BEZ, kodPocztowy: null })).toBeNull()
  })

  it('Wysyłam z Allegro: kraj rozstrzyga Allegro', () => {
    expect(powodKraju('allegro.wysylam.zapis.v1', 'CZ', { punkt: true, pobranie: true })).toBeNull()
  })

  it('kod kraju nie dwuliterowy = prośba o poprawkę kraju', () => {
    expect(powodKraju('dpd.services.zapis.v1', 'Niemcy', BEZ)).toContain('nie jest dwuliterowym kodem kraju')
  })

  it('problem przesyłki: BLAD z kodem kraj_odbiorcy, null gdy w porządku', () => {
    expect(problemKraju('inpost.shipx.zapis.v1', 'DE', { punkt: true, pobranie: false })).toMatchObject({ kod: 'kraj_odbiorcy', poziom: 'BLAD' })
    expect(problemKraju('dpd.services.zapis.v1', 'AT', BEZ)).toBeNull()
  })
})

describe('kod pocztowy za granicą', () => {
  it('litery i cyfry, 4–10 znaków po oczyszczeniu; bez polskiego formatu', () => {
    expect(kodPocztowyZagraniczny('10115')).toBe('10115')
    expect(kodPocztowyZagraniczny('1011 ab')).toBe('1011AB')
    expect(kodPocztowyZagraniczny('D02 X285')).toBe('D02X285')
    expect(kodPocztowyZagraniczny('1000')).toBe('1000')
    expect(kodPocztowyZagraniczny('123')).toBeNull()
    expect(kodPocztowyZagraniczny('12345678901')).toBeNull()
    expect(kodPocztowyZagraniczny('12#45')).toBeNull()
    expect(kodPocztowyZagraniczny(null)).toBeNull()
  })
})
