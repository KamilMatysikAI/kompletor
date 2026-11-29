// dni bez towaru odtworzone z ruchów stanu (stan na koniec dnia = stan teraz − ruchy z dni późniejszych).
import { describe, expect, it } from 'vitest'
import { dniStanu, stanyNaKoniecDnia } from './stan-dni'

const DNI = ['2026-11-01', '2026-11-02', '2026-11-03', '2026-11-04', '2026-11-05']

describe('dni bez towaru', () => {
  it('stan na koniec dnia liczony wstecz od stanu teraz, z ruchami po oknie', () => {
    // teraz 15; 02.11 −10 (sprzedaż do zera), 04.11 +20 (dostawa), 06.11 −5 (po oknie)
    const s = stanyNaKoniecDnia(DNI, 15, [
      { dzien: '2026-11-02', delta: -10 },
      { dzien: '2026-11-04', delta: 20 },
      { dzien: '2026-11-06', delta: -5 },
    ])
    expect(s.poczatek).toBe(10)
    expect(s.koniec).toEqual([10, 0, 0, 20, 20])
  })

  it('dzień bez towaru: zero na początku i na końcu dnia; dzień dostawy i dzień wyprzedania się liczą jako z towarem', () => {
    const r = dniStanu(DNI, [{ ilosc: 1, stanTeraz: 15, ruchy: [{ dzien: '2026-11-02', delta: -10 }, { dzien: '2026-11-04', delta: 20 }, { dzien: '2026-11-06', delta: -5 }] }], '2026-10-01')
    // 01: 10/10, 02: 10→0 (z towarem rano), 03: 0→0 (brak), 04: 0→20 (dostawa), 05: 20
    expect(r).toEqual({ bezTowaru: 1, nieznane: 0 })
  })

  it('dni przed początkiem historii stanów są nieznane, bez historii wszystkie', () => {
    expect(dniStanu(DNI, [{ ilosc: 1, stanTeraz: 0, ruchy: [] }], '2026-11-04')).toEqual({ bezTowaru: 2, nieznane: 3 })
    expect(dniStanu(DNI, [{ ilosc: 1, stanTeraz: 0, ruchy: [] }], null)).toEqual({ bezTowaru: 0, nieznane: 5 })
  })

  it('dni przed pierwszym ruchem składnika (import stanu do Kompletora) są nieznane, nie „bez towaru”', () => {
    // firma prowadzi stany od 01.10, ale stan tego produktu wszedł importem dopiero 04.11 (+122): przedtem stan
    // odtworzony wstecz wynosi 0, choć towar był, tylko poza Kompletorem
    const s = { ilosc: 1, stanTeraz: 122, ruchy: [{ dzien: '2026-11-04', delta: 122 }], historiaOd: '2026-11-04' }
    expect(dniStanu(DNI, [s], '2026-10-01')).toEqual({ bezTowaru: 0, nieznane: 3 })
    // stan bez żadnego ruchu i bez wiersza stanu: produkt nigdy nie był prowadzony na stanie, wszystkie dni nieznane
    expect(dniStanu(DNI, [{ ilosc: 1, stanTeraz: 0, ruchy: [], historiaOd: null }], '2026-10-01')).toEqual({ bezTowaru: 0, nieznane: 5 })
    // zestaw: dzień nieznany, gdy nieznany jest stan któregokolwiek składnika
    expect(dniStanu(DNI, [s, { ilosc: 1, stanTeraz: 50, ruchy: [] }], '2026-10-01')).toEqual({ bezTowaru: 0, nieznane: 3 })
  })

  it('zestaw: dzień bez towaru, gdy któregoś składnika jest mniej niż w zestawie', () => {
    const r = dniStanu(
      DNI,
      [
        { ilosc: 2, stanTeraz: 1, ruchy: [] }, // przez całe okno 1 szt., zestaw potrzebuje 2
        { ilosc: 1, stanTeraz: 50, ruchy: [] },
      ],
      '2026-10-01',
    )
    expect(r).toEqual({ bezTowaru: 5, nieznane: 0 })
    expect(dniStanu(DNI, [{ ilosc: 2, stanTeraz: 2, ruchy: [] }], '2026-10-01').bezTowaru).toBe(0)
  })

  it('produkt bez stanu (cyfrowy): brak składników = zawsze z towarem', () => {
    expect(dniStanu(DNI, [], '2026-10-01')).toEqual({ bezTowaru: 0, nieznane: 0 })
  })

  it('dzień ze sprzedażą przy zerowym stanie na początku i końcu dnia jest dniem z towarem; dzień nieznany zostaje nieznany', () => {
    // towar wytwarzany na bieżąco: przyjęcie i wydanie tego samego dnia, stan na granicach dni zawsze 0
    const zero = [{ ilosc: 1, stanTeraz: 0, ruchy: [] }]
    expect(dniStanu(DNI, zero, '2026-10-01')).toEqual({ bezTowaru: 5, nieznane: 0 })
    expect(dniStanu(DNI, zero, '2026-10-01', new Set(DNI))).toEqual({ bezTowaru: 0, nieznane: 0 })
    expect(dniStanu(DNI, zero, '2026-10-01', new Set(['2026-11-02', '2026-11-04']))).toEqual({ bezTowaru: 3, nieznane: 0 })
    // przed początkiem historii stanów sprzedaż nie robi dnia znanym
    expect(dniStanu(DNI, zero, '2026-11-04', new Set(DNI))).toEqual({ bezTowaru: 0, nieznane: 3 })
  })

  it('zestaw: dzień sprzedaży zestawu nie jest dniem bez towaru, choć składnika brakowało na granicach dnia', () => {
    const skl = [
      { ilosc: 2, stanTeraz: 10, ruchy: [] },
      { ilosc: 1, stanTeraz: 0, ruchy: [] },
    ]
    expect(dniStanu(DNI, skl, '2026-10-01', new Set(['2026-11-01']))).toEqual({ bezTowaru: 4, nieznane: 0 })
  })
})
