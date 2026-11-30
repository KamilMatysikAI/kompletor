// Odmowa zamówienia kuriera czytelna dla magazynu: terminy podane przez przewoźnika (zapis adaptera ↔ odczyt ekranu),
// kod techniczny na końcu, błąd okna „Zamów kuriera” i podpowiedź najbliższego dnia z przedziałami. Dane fikcyjne.
import { describe, expect, it } from 'vitest'
import { bezZdaniaTerminow, terminyZOdmowy, zdanieTerminow } from '../adaptery/terminy-odbioru'
import { podsumowanieOdbiorow } from './kurier-podsumowanie'
import { bladOknaKuriera, dzienTerminu, kodyPrzewoznika, najblizszyDzienZPrzedzialami, opisZlecenia, powodPoLudzku, uwagaNajblizszegoDnia, type DostepnoscOkna, type ZlecenieKuriera } from './kurier-widok'
import type { OdbiorKlikniecia } from './zamowienie-kuriera'

const DZIS = '2026-11-27' // piątek
const KOD = 'PICKUP_NOT_AVAILABLE_FOR_SELECTED_DATE'
// komunikat odmowy w kształcie, który zapisuje adapter Wysyłam z Allegro (lastError zlecenia)
const ODMOWA = `zamówienie kuriera Wysyłam z Allegro: Allegro odrzuciło zamówienie odbioru (${KOD}). ${zdanieTerminow('Allegro', '2026-11-30 08:00–16:00, 2026-12-01 08:00–16:00, 2026-12-02 08:00–16:00')}`
const TERMINY = [
  { dzien: '2026-11-30', odMin: 480, doMin: 960 },
  { dzien: '2026-12-01', odMin: 480, doMin: 960 },
  { dzien: '2026-12-02', odMin: 480, doMin: 960 },
]

const zlecenie = (p: Partial<ZlecenieKuriera> = {}): ZlecenieKuriera => ({ id: 'z1', stan: 'BLAD', dzien: DZIS, odMin: 900, doMin: 960, numer: null, powod: ODMOWA, proba: 1, paczki: 1, wagaKg: 0, kto: 'Anna Przykładowa', recznie: false, automat: false, ...p })

describe('terminy przewoźnika z komunikatu odmowy', () => {
  it('czyta terminy zdania z adaptera, bez powtórzeń i po kolei', () => {
    expect(terminyZOdmowy(ODMOWA)).toEqual(TERMINY)
    expect(terminyZOdmowy(`${zdanieTerminow('Allegro', '2026-12-01 08:00–16:00, 2026-11-30 10:00-12:00, 2026-12-01 08:00–16:00')}`)).toEqual([
      { dzien: '2026-11-30', odMin: 600, doMin: 720 },
      { dzien: '2026-12-01', odMin: 480, doMin: 960 },
    ])
  })

  it('pomija terminy bez godzin i złe godziny; bez zdania pusta lista', () => {
    expect(terminyZOdmowy(zdanieTerminow('Allegro', '2026-11-30, 2026-12-01 16:00–08:00, 2026-12-02 25:00–26:00'))).toEqual([])
    expect(terminyZOdmowy('Allegro odrzuciło zamówienie odbioru (OPENNET_ERROR)')).toEqual([])
    expect(terminyZOdmowy(null)).toEqual([])
  })

  it('godziny tylko 00:00–23:59 (24:00 odpada) i daty z kalendarza (bez 31.11 i 29.02 w zwykłym roku)', () => {
    expect(terminyZOdmowy(zdanieTerminow('Allegro', '2026-11-30 16:00–24:00, 2026-11-31 08:00–16:00, 2027-02-29 08:00–16:00, 2026-13-01 08:00–16:00'))).toEqual([])
    expect(terminyZOdmowy(zdanieTerminow('Allegro', '2026-11-30 00:00–23:59, 2028-02-29 08:00–16:00'))).toEqual([
      { dzien: '2026-11-30', odMin: 0, doMin: 23 * 60 + 59 },
      { dzien: '2028-02-29', odMin: 480, doMin: 960 },
    ])
  })

  it('zdanie z terminami kończy się na kropce: dalsze zdanie komunikatu nie wchodzi do listy i zostaje w tekście', () => {
    const t = `${ODMOWA}. Odbiór obejmie: 2026-12-09 08:00–16:00 InPost`
    expect(terminyZOdmowy(t)).toEqual(TERMINY)
    expect(bezZdaniaTerminow(t)).toBe(`zamówienie kuriera Wysyłam z Allegro: Allegro odrzuciło zamówienie odbioru (${KOD}). Odbiór obejmie: 2026-12-09 08:00–16:00 InPost`)
    expect(bezZdaniaTerminow('bez terminów')).toBe('bez terminów')
  })
})

describe('odmowa po ludzku: treść najpierw, kod na końcu', () => {
  it('znany kod odmowy dnia: zdanie dla magazynu z dniami tygodnia, techniczny tekst w szczegółach', () => {
    const p = powodPoLudzku(ODMOWA)!
    expect(p.tekst).toBe('Przewoźnik nie odbiera paczek w wybranym dniu i godzinach. Przewoźnik podał wolne terminy: pon. 30.11 08:00–16:00, wt. 01.12 08:00–16:00, śr. 02.12 08:00–16:00. Wybierz jeden w oknie „Zamów kuriera”.')
    expect(p.tekst).not.toContain(KOD)
    expect(p).toMatchObject({ znany: true, szczegoly: ODMOWA })
    // w oknie terminy są przyciskami: tekst bez zdania z terminami
    expect(powodPoLudzku(ODMOWA, { wOknie: true })!.tekst).toBe('Przewoźnik nie odbiera paczek w wybranym dniu i godzinach.')
  })

  it('pasek: linia odmowy zaczyna się od przewoźnika i terminu, bez surowego kodu', () => {
    const t = opisZlecenia(zlecenie(), 'Allegro', DZIS)
    expect(t).toMatch(/^Allegro: przewoźnik nie przyjął zamówienia na dziś 27\.11 15:00–16:00\. Przewoźnik nie odbiera paczek/)
    expect(t).not.toContain(KOD)
  })

  it('nieznany kod: tekst przewoźnika z kodem przeniesionym na koniec, terminy po ludzku; w oknie bez kodu i terminów', () => {
    const raw = 'zamówienie kuriera Wysyłam z Allegro: Allegro odrzuciło zamówienie odbioru (SOME_NEW_CODE). Terminy odbioru proponowane przez Allegro: 2026-11-30 08:00–16:00'
    const p = powodPoLudzku(raw)!
    expect(p.tekst).toBe('Zamówienie kuriera Wysyłam z Allegro: Allegro odrzuciło zamówienie odbioru. Przewoźnik podał wolne terminy: pon. 30.11 08:00–16:00. Wybierz jeden w oknie „Zamów kuriera”. (kod: SOME_NEW_CODE)')
    expect(p).toMatchObject({ znany: false, szczegoly: raw })
    expect(powodPoLudzku(raw, { wOknie: true })!.tekst).toBe('Zamówienie kuriera Wysyłam z Allegro: Allegro odrzuciło zamówienie odbioru.')
  })

  it('terminy sprzed dziś (czas polski) nie trafiają do zdania pod paskiem', () => {
    // 01.12: 30.11 już minął, zostają 01.12 i 02.12
    expect(powodPoLudzku(ODMOWA, { dzis: '2026-12-01' })!.tekst).toBe('Przewoźnik nie odbiera paczek w wybranym dniu i godzinach. Przewoźnik podał wolne terminy: wt. 01.12 08:00–16:00, śr. 02.12 08:00–16:00. Wybierz jeden w oknie „Zamów kuriera”.')
    // wszystkie minione: bez zdania z terminami
    expect(powodPoLudzku(ODMOWA, { dzis: '2026-12-03' })!.tekst).toBe('Przewoźnik nie odbiera paczek w wybranym dniu i godzinach.')
    // linia pod paskiem liczy „dziś” z opisu zlecenia
    expect(opisZlecenia(zlecenie({ dzien: '2026-12-03' }), 'Allegro', '2026-12-03')).not.toContain('Przewoźnik podał wolne terminy')
    // nieznany kod z samymi minionymi terminami: surowe zdanie z datami też znika, kod na końcu
    const raw = 'Allegro odrzuciło zamówienie odbioru (SOME_NEW_CODE). Terminy odbioru proponowane przez Allegro: 2026-11-30 08:00–16:00'
    expect(powodPoLudzku(raw, { dzis: '2026-12-01' })!.tekst).toBe('Allegro odrzuciło zamówienie odbioru. (kod: SOME_NEW_CODE)')
  })

  it('nieznany powód bez kodu i terminów zostaje bez zmian (bez szczegółów)', () => {
    expect(powodPoLudzku('przewoźnik nie odpowiada')).toEqual({ tekst: 'przewoźnik nie odpowiada', szczegoly: null, znany: false, niewyslane: false })
  })

  it('kody z nawiasów, także HTTP z kodami w środku; bez kodów null', () => {
    expect(kodyPrzewoznika(ODMOWA)).toBe(KOD)
    expect(kodyPrzewoznika('Allegro odrzuciło zamówienie odbioru (HTTP 422 (A_CODE, B_CODE))')).toBe('HTTP 422, A_CODE, B_CODE')
    expect(kodyPrzewoznika('Allegro: HTTP 429 (limit zapytań)')).toBeNull()
  })

  it('dzień terminu z dniem tygodnia; dziś i jutro słowem', () => {
    expect(dzienTerminu('2026-11-30', DZIS)).toBe('pon. 30.11')
    expect(dzienTerminu('2026-11-27', DZIS)).toBe('dziś 27.11')
    expect(dzienTerminu('2026-11-28', DZIS)).toBe('jutro 28.11')
    expect(dzienTerminu('2026-12-06')).toBe('niedz. 06.12')
  })
})

describe('błąd okna „Zamów kuriera”', () => {
  it('terminy z powodów przewoźnika (bez minionych i powtórzeń, najwyżej 6) i kody osobno', () => {
    const stary = zdanieTerminow('Allegro', '2026-11-26 08:00–16:00')
    const b = bladOknaKuriera('Allegro: przewoźnik nie przyjął zamówienia na dziś 27.11 15:00–16:00. Przewoźnik nie odbiera paczek w wybranym dniu i godzinach.', [ODMOWA, ODMOWA, stary, null], DZIS)
    expect(b.terminy).toEqual(TERMINY)
    expect(b.kod).toBe(KOD)
    const wiele = zdanieTerminow('Allegro', ['01', '02', '03', '04', '07', '08', '09'].map((d) => `2026-12-${d} 08:00–16:00`).join(', '))
    expect(bladOknaKuriera('x', [wiele], DZIS).terminy).toHaveLength(6)
  })

  it('osobne odbiory, nieznany kod, nic nie przyjęto: w oknie treść przewoźnika zostaje, kod osobno na końcu', () => {
    const powod = 'zamówienie kuriera Wysyłam z Allegro: Allegro odrzuciło zamówienie odbioru (SOME_NEW_CODE). Terminy odbioru proponowane przez Allegro: 2026-11-30 08:00–16:00'
    const odbiory: OdbiorKlikniecia[] = [{ opis: 'odbiór', grupa: 'ORLEN', przesylek: 2, wynik: { wynik: 'BLAD', zlecenie: zlecenie({ powod, grupa: 'ORLEN' }), powod } }]
    const okno = podsumowanieOdbiorow(odbiory, 'Allegro', DZIS, { wOknie: true })
    expect(okno.komunikat).toContain('Orlen Paczka (2 przesyłki): Zamówienie kuriera Wysyłam z Allegro: Allegro odrzuciło zamówienie odbioru.')
    expect(okno.komunikat).not.toContain('powód przy pasku kuriera')
    expect(okno.komunikat).not.toContain('SOME_NEW_CODE')
    expect(bladOknaKuriera(okno.komunikat, [powod], DZIS)).toMatchObject({ kod: 'SOME_NEW_CODE', terminy: [{ dzien: '2026-11-30', odMin: 480, doMin: 960 }] })
    // linia pod paskiem bez zmian: ogólnik, szczegóły w „szczegóły” przy pasku
    expect(podsumowanieOdbiorow(odbiory, 'Allegro', DZIS).komunikat).toContain('przewoźnik nie przyjął zamówienia (powód przy pasku kuriera)')
  })

  it('bez powodu przewoźnika: sama treść, bez kodu i terminów', () => {
    expect(bladOknaKuriera('Nadawanie jest wyłączone.', [null], DZIS)).toEqual({ tekst: 'Nadawanie jest wyłączone.', kod: null, terminy: [] })
  })
})

describe('najbliższy dzień z przedziałami przewoźnika', () => {
  const lista = (dni: Record<string, { odMin: number; doMin: number }[]>): DostepnoscOkna => ({ tryb: 'LISTA', przedzialy: [], dni })

  it('wybrany dzień bez przedziałów: pierwszy późniejszy dzień z przedziałami', () => {
    const d = lista({ '2026-11-27': [], '2026-11-30': [{ odMin: 480, doMin: 960 }], '2026-12-01': [{ odMin: 480, doMin: 960 }] })
    expect(najblizszyDzienZPrzedzialami(d, DZIS, DZIS)).toBe('2026-11-30')
    expect(uwagaNajblizszegoDnia(DZIS, '2026-11-30', DZIS)).toBe('Przewoźnik nie podał wolnych przedziałów na dziś 27.11. Najbliższy dzień z wolnymi przedziałami: pon. 30.11.')
  })

  it('bez późniejszego: najwcześniejszy od dziś; dni sprzed dziś odpadają', () => {
    const d = lista({ '2026-11-26': [{ odMin: 480, doMin: 960 }], '2026-11-27': [{ odMin: 600, doMin: 720 }] })
    expect(najblizszyDzienZPrzedzialami(d, '2026-12-03', DZIS)).toBe('2026-11-27')
  })

  it('wybrany dzień ma przedziały, przewoźnik bez dni albo bez listy: brak podpowiedzi', () => {
    expect(najblizszyDzienZPrzedzialami(lista({ '2026-11-27': [{ odMin: 600, doMin: 720 }], '2026-11-30': [{ odMin: 480, doMin: 960 }] }), DZIS, DZIS)).toBeNull()
    expect(najblizszyDzienZPrzedzialami(lista({}), DZIS, DZIS)).toBeNull()
    expect(najblizszyDzienZPrzedzialami({ tryb: 'POLA', uwaga: null }, DZIS, DZIS)).toBeNull()
    expect(najblizszyDzienZPrzedzialami(null, DZIS, DZIS)).toBeNull()
  })
})
