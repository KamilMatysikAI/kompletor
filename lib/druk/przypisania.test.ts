// przypisanie rodzaju wydruku do drukarki innego komputera w istniejącym polu `PrintStation.routing`.
import { describe, expect, it } from 'vitest'
import { bladCelu, drukarkiZBazy, jestEtykietowaKolorowa, jestRola, opisCelu, opisRoli, parsujWartoscPrzypisania, porownajRole, przypisaniaStanowiska, rolaDlaTypu, ROUTING_DOMYSLNY, routingDoZapisu, routingStanowiska, TYP_LABEL, TYPY_ZLECEN, wartoscPrzypisania, wersjaCoNajmniej } from './role'

const teraz = new Date('2026-11-04T08:00:00Z')
const drukarki = [{ rola: 'A4', nazwa: 'Drukarka A4', stan: 'DOSTEPNA', zleceniaWKolejce: 0 }]
const cel = { id: 'stbiuro', name: 'Komputer w biurze', disabledAt: null, maToken: true, printers: drukarki, lastReportAt: teraz }

describe('przypisania drukarek', () => {
  it('stary kształt `routing` (same role) działa bez zmian: własne drukarki, brakujące typy domyślnie', () => {
    expect(przypisaniaStanowiska({ karta: 'A4_2', etykieta: 'TERMICZNA_3' })).toEqual({
      karta: { rola: 'A4_2' },
      lista: { rola: 'A4' },
      spis: { rola: 'A4' },
      etykieta: { rola: 'TERMICZNA_3' },
      plik: { rola: 'ETYKIETY_1' },
    })
    expect(routingStanowiska({ karta: 'A4_2' })).toEqual({ karta: 'A4_2', lista: 'A4', spis: 'A4', etykieta: 'TERMICZNA_1', plik: 'ETYKIETY_1' })
    expect(przypisaniaStanowiska(null).karta).toEqual({ rola: 'A4' })
  })

  it('wskazanie innego stanowiska; samo siebie = własna drukarka; śmieci = domyślna rola na własnym komputerze', () => {
    const p = przypisaniaStanowiska(
      { karta: { stanowisko: 'stbiuro', rola: 'A4' }, lista: { stanowisko: 'stja', rola: 'A4_2' }, spis: { stanowisko: '../x', rola: 'A4' }, etykieta: { rola: 'ZLA' } },
      'stja',
    )
    expect(p).toEqual({ karta: { stanowisko: 'stbiuro', rola: 'A4' }, lista: { rola: 'A4_2' }, spis: { rola: 'A4' }, etykieta: { rola: 'TERMICZNA_1' }, plik: { rola: 'ETYKIETY_1' } })
    // stary odczyt (same role) nie wybucha na nowym kształcie
    expect(routingStanowiska({ karta: { stanowisko: 'stbiuro', rola: 'A4' } }).karta).toBe('A4')
    expect(routingDoZapisu(p)).toEqual({ karta: { stanowisko: 'stbiuro', rola: 'A4' }, lista: 'A4_2', spis: 'A4', etykieta: 'TERMICZNA_1' })
  })

  it('wartość pola formularza: rola albo <id>:<rola>, w obie strony', () => {
    expect(wartoscPrzypisania({ rola: 'A4' })).toBe('A4')
    expect(wartoscPrzypisania({ rola: 'TERMICZNA_1', stanowisko: 'stbiuro' })).toBe('stbiuro:TERMICZNA_1')
    expect(parsujWartoscPrzypisania('A4')).toEqual({ rola: 'A4' })
    expect(parsujWartoscPrzypisania('stbiuro:TERMICZNA_1')).toEqual({ rola: 'TERMICZNA_1', stanowisko: 'stbiuro' })
    for (const zle of ['stbiuro:', ':A4', 'st-biuro:A4', 'stbiuro:A5', 'X', 42, null]) expect(parsujWartoscPrzypisania(zle), String(zle)).toBeNull()
  })

  it('komputer docelowy: wyłączony, bez tokenu, milczący, bez drukarki albo z innej firmy = komunikat z nazwą komputera i drukarki', () => {
    expect(bladCelu('Pakowanie', 'karta', cel, 'A4', teraz)).toBeNull()
    expect(bladCelu('Pakowanie', 'karta', null, 'A4', teraz)).toMatch(/nie ma w tej firmie/)
    expect(bladCelu('Pakowanie', 'karta', { ...cel, disabledAt: teraz }, 'A4', teraz)).toMatch(/Karty zamówień ze stanowiska „Pakowanie” idą na drukarkę A4 komputera „Komputer w biurze”, a to stanowisko jest wyłączone/)
    expect(bladCelu('Pakowanie', 'lista', { ...cel, maToken: false }, 'A4', teraz)).toMatch(/„Komputer w biurze”.*nie ma tokenu/)
    expect(bladCelu('Pakowanie', 'lista', { ...cel, lastReportAt: null }, 'A4', teraz)).toMatch(/jeszcze się nie zgłosił/)
    expect(bladCelu('Pakowanie', 'lista', cel, 'A4', new Date(teraz.getTime() + 4 * 60_000))).toMatch(/nie odpowiada od 4 min/)
    expect(bladCelu('Pakowanie', 'etykieta', cel, 'TERMICZNA_1', teraz)).toMatch(/Termiczna 1 komputera „Komputer w biurze”, a ten komputer nie zgłasza takiej drukarki/)
    expect(opisCelu('Komputer w biurze', 'A4')).toBe('Komputer w biurze, A4')
  })
})

describe('drukarki etykiet kolorowych i pliki produktów', () => {
  it('wzór ról przyjmuje ETYKIETY_1…ETYKIETY_99, odrzuca resztę', () => {
    for (const ok of ['A4', 'A4_2', 'TERMICZNA_1', 'ETYKIETY_1', 'ETYKIETY_12']) expect(jestRola(ok), ok).toBe(true)
    for (const zle of ['ETYKIETY', 'ETYKIETY_', 'ETYKIETY_123', 'ETYKIETY_1 ', 'etykiety_1', 'KOLOROWA_1']) expect(jestRola(zle), zle).toBe(false)
    expect(jestEtykietowaKolorowa('ETYKIETY_2')).toBe(true)
    expect(jestEtykietowaKolorowa('TERMICZNA_2')).toBe(false)
  })

  it('kolejność: A4…, termiczne…, etykiety kolorowe…; opis „Etykiety kolorowe N”', () => {
    expect(['ETYKIETY_2', 'TERMICZNA_2', 'A4_2', 'ETYKIETY_1', 'A4', 'TERMICZNA_1'].sort(porownajRole)).toEqual(['A4', 'A4_2', 'TERMICZNA_1', 'TERMICZNA_2', 'ETYKIETY_1', 'ETYKIETY_2'])
    expect(opisRoli('ETYKIETY_1')).toBe('Etykiety kolorowe 1')
    expect(opisRoli('TERMICZNA_2')).toBe('Termiczna 2')
    expect(opisRoli('A4_2')).toBe('A4 nr 2')
    const z = drukarkiZBazy([{ rola: 'ETYKIETY_1', nazwa: 'Kolorowa', stan: 'DOSTEPNA' }, { rola: 'A4', nazwa: 'A4', stan: 'DOSTEPNA' }])
    expect(z.map((d) => d.rola)).toEqual(['A4', 'ETYKIETY_1'])
  })

  it('typ `plik`: etykieta „Pliki produktów”, domyślnie na ETYKIETY_1; domyślny wpis nie trafia do zapisu routingu', () => {
    expect(TYPY_ZLECEN).toContain('plik')
    expect(TYP_LABEL.plik).toBe('Pliki produktów')
    expect(ROUTING_DOMYSLNY.plik).toBe('ETYKIETY_1')
    expect(routingDoZapisu(przypisaniaStanowiska(ROUTING_DOMYSLNY))).toEqual({ karta: 'A4', lista: 'A4', spis: 'A4', etykieta: 'TERMICZNA_1' })
    expect(routingDoZapisu(przypisaniaStanowiska({ plik: 'TERMICZNA_2' })).plik).toBe('TERMICZNA_2')
    expect(routingDoZapisu(przypisaniaStanowiska({ plik: { stanowisko: 'stbiuro', rola: 'ETYKIETY_1' } }, 'stja')).plik).toEqual({ stanowisko: 'stbiuro', rola: 'ETYKIETY_1' })
    const st = { name: 'Pakowanie', routing: {}, printers: [{ rola: 'ETYKIETY_1', nazwa: 'Kolorowa', stan: 'DOSTEPNA' }], lastReportAt: teraz }
    expect(rolaDlaTypu(st, 'plik')).toEqual({ rola: 'ETYKIETY_1' })
    expect(rolaDlaTypu({ ...st, printers: drukarki }, 'plik')).toEqual({ blad: expect.stringMatching(/nie ma drukarki Etykiety kolorowe 1 \(ETYKIETY_1\)/) })
  })

  it('wersja programu druku: porównanie liczbowe, brak albo nieczytelna = za stara', () => {
    expect(wersjaCoNajmniej('0.3.0', '0.3.0')).toBe(true)
    expect(wersjaCoNajmniej('0.10.0', '0.3.0')).toBe(true)
    expect(wersjaCoNajmniej('1.0.0', '0.3.0')).toBe(true)
    expect(wersjaCoNajmniej('0.3.1-beta', '0.3.0')).toBe(true)
    // semver: wersja przedpremierowa jest starsza niż wydana o tym samym numerze
    expect(wersjaCoNajmniej('0.3.0-beta', '0.3.0')).toBe(false)
    expect(wersjaCoNajmniej('0.3.0-rc.1', '0.3.0')).toBe(false)
    expect(wersjaCoNajmniej('0.3.0+kompilacja.7', '0.3.0')).toBe(true)
    expect(wersjaCoNajmniej('0.3.0-beta', '0.3.0-beta')).toBe(true)
    expect(wersjaCoNajmniej('0.2.9', '0.3.0')).toBe(false)
    expect(wersjaCoNajmniej('0.2.0', '0.3.0')).toBe(false)
    for (const zle of [null, undefined, '', 'nieznana', '0.3']) expect(wersjaCoNajmniej(zle, '0.3.0'), String(zle)).toBe(false)
  })
})
