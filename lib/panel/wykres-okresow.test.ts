// geometria wykresu okresów — oś od zera, słupki w obszarze wykresu, rzadkie podpisy, zero bez słupka.
import { describe, expect, it } from 'vitest'
import { dopisekDni, podpowiedzPorownania, punktyPorownania, WO, wykresOkresow } from './wykres-okresow'

describe('wykresOkresow', () => {
  it('oś Y od zera z zapasem nad maksimum, słupki w obszarze, zero bez ścieżki', () => {
    const g = wykresOkresow([{ podpis: '1', wartosc: 0 }, { podpis: '2', wartosc: 950 }, { podpis: '3', wartosc: 300 }])
    expect(g.siatka[0]).toMatchObject({ wartosc: 0, baza: true, y: WO.H - WO.B })
    expect(g.siatka.at(-1)!.wartosc).toBeGreaterThan(950)
    expect(g.slupki[0]!.path).toBe('')
    for (const s of g.slupki) {
      expect(s.x).toBeGreaterThanOrEqual(WO.L)
      expect(s.x + s.w).toBeLessThanOrEqual(WO.W - WO.R + 0.01)
    }
    expect(g.slupki[1]!.path).toMatch(/^M/)
  })

  it('przy 92 okresach najwyżej 8 podpisów osi, pierwszy zawsze', () => {
    const g = wykresOkresow(Array.from({ length: 92 }, (_, i) => ({ podpis: String(i), wartosc: i })))
    const os = g.slupki.filter((s) => s.os)
    expect(os.length).toBeLessThanOrEqual(8)
    expect(os[0]!.i).toBe(0)
  })

  it('wszystkie zera: siatka 0 i jeden krok, bez dzielenia przez zero', () => {
    const g = wykresOkresow([{ podpis: 'a', wartosc: 0 }])
    expect(g.siatka.map((s) => s.wartosc)).toEqual([0, 1])
    expect(g.slupki[0]!.path).toBe('')
  })
})

// okres porównania jako znacznik przy słupku, pary z tabeli okresów (`okres.porownanie`)
describe('punktyPorownania', () => {
  const por = (wartoscBrutto: number, zamowien: number, daneNiepelne = false) => ({ wartoscBrutto, zamowien, daneNiepelne, od: '2025-11-01', do: '2025-11-01' })
  it('para z bazą kont porównywalnych: znacznik zostaje (suma porównania), procent w podpowiedzi z bazy z dopiskiem „bez …”', () => {
    const o = { wartoscBrutto: 300, zamowien: 3, porownanie: { ...por(100, 1), baza: { teraz: { wartoscBrutto: 150, zamowien: 2 }, wczesniej: { wartoscBrutto: 100, zamowien: 1 }, bez: ['Kursy'] } } }
    const [p] = punktyPorownania([o], { bezDanych: false }, 'kwota')
    expect(p).toEqual({ wartosc: 100, stan: 'jest' })
    const t = podpowiedzPorownania(o, p!, { miara: 'kwota', poprzedni: { od: '2025-11-01', do: '2025-11-01' }, rok: '2026', fmt: (v) => `${v} zł`, procent: (v) => `${v} %` })
    expect(t).toContain('100 zł · +50 % bez Kursy') // 150 wobec 100, nie 300 wobec 100
  })
  it('bez porównania: wszystkie punkty bez wartości, stan „brak-trybu”', () => {
    expect(punktyPorownania([{ porownanie: null }], null, 'kwota')).toEqual([{ wartosc: null, stan: 'brak-trybu' }])
  })
  it('kwota i liczba z tej samej pary; okres bez pary i dane niepełne bez wartości na wykresie', () => {
    const okresy = [{ porownanie: por(120, 3) }, { porownanie: null }, { porownanie: por(50, 1, true) }, { porownanie: por(0, 0) }]
    const P = { bezDanych: false }
    expect(punktyPorownania(okresy, P, 'kwota')).toEqual([
      { wartosc: 120, stan: 'jest' },
      { wartosc: null, stan: 'bez-pary' },
      { wartosc: null, stan: 'niepelne' },
      { wartosc: 0, stan: 'jest' },
    ])
    expect(punktyPorownania(okresy, P, 'liczba').map((p) => p.wartosc)).toEqual([3, null, null, 0])
  })
  it('brak danych za cały okres porównania: żadnego znacznika', () => {
    expect(punktyPorownania([{ porownanie: por(10, 1) }], { bezDanych: true }, 'kwota')).toEqual([{ wartosc: null, stan: 'brak-danych' }])
  })
  // para o innej liczbie dni bez znacznika i procentu; dwa pełne miesiące (luty 28/29) porównywalne
  it('inna liczba dni pary: stan „rozna-dlugosc” z liczbą dni; pełny luty z pełnym lutym i równe dni: znacznik', () => {
    const zakres = { od: '2025-02-01', do: '2025-02-28', grupuj: 'dzien' as const }
    const okresy = [
      { okres: '2025-02-27', okresDo: '2025-02-27', porownanie: { ...por(40, 2), od: '2024-02-27', do: '2024-02-27' } },
      { okres: '2025-02-28', okresDo: '2025-02-28', porownanie: { ...por(90, 4), od: '2024-02-28', do: '2024-02-29' } },
    ]
    expect(punktyPorownania(okresy, { bezDanych: false }, 'kwota', zakres)).toEqual([
      { wartosc: 40, stan: 'jest' },
      { wartosc: null, stan: 'rozna-dlugosc', dni: { teraz: 1, wczesniej: 2 } },
    ])
    const luty = [{ okres: '2025-02-01', okresDo: '2025-02-28', porownanie: { ...por(500, 9), od: '2024-02-01', do: '2024-02-29' } }]
    expect(punktyPorownania(luty, { bezDanych: false }, 'liczba', { od: '2025-01-01', do: '2025-03-31', grupuj: 'miesiac' })).toEqual([{ wartosc: 9, stan: 'jest' }])
    // uciety miesiąc (zakres od 15.02) z parą o innej długości: nie jest pełny, więc bez procentu
    const uciety = [{ okres: '2025-02-01', okresDo: '2025-02-28', porownanie: { ...por(500, 9), od: '2024-02-15', do: '2024-02-29' } }]
    expect(punktyPorownania(uciety, { bezDanych: false }, 'kwota', { od: '2025-02-15', do: '2025-03-31', grupuj: 'miesiac' })[0]!.stan).toBe('rozna-dlugosc')
    expect(dopisekDni({ teraz: 1, wczesniej: 2 })).toBe('(1 dzień wobec 2)')
    expect(dopisekDni({ teraz: 7, wczesniej: 1 })).toBe('(7 dni wobec 1)')
  })
})

// tekst porównania w podpowiedzi słupka
describe('podpowiedzPorownania', () => {
  const v = { miara: 'kwota' as const, poprzedni: { od: '2025-11-01', do: '2025-11-25' }, rok: '2026', fmt: (x: number) => `${x} zł`, procent: (x: number) => `${x} %` }
  const o = (wartoscBrutto: number, porownanie: Parameters<typeof podpowiedzPorownania>[0]['porownanie']) => ({ wartoscBrutto, zamowien: 1, porownanie })
  const b = (wartoscBrutto: number, daneNiepelne = false) => ({ wartoscBrutto, zamowien: 1, daneNiepelne, od: '2025-11-02', do: '2025-11-08' })
  it('znak zmiany, minus jako „−”, bez procentu przy zerowej bazie', () => {
    expect(podpowiedzPorownania(o(120, b(100)), { wartosc: 100, stan: 'jest' }, v)).toBe('\nPorównanie (2–8.11.2025): 100 zł · +20 %')
    expect(podpowiedzPorownania(o(80, b(100)), { wartosc: 100, stan: 'jest' }, v)).toBe('\nPorównanie (2–8.11.2025): 100 zł · −20 %')
    expect(podpowiedzPorownania(o(80, b(0)), { wartosc: 0, stan: 'jest' }, v)).toBe('\nPorównanie (2–8.11.2025): 0 zł')
  })
  it('dane niepełne, inna liczba dni, brak pary, brak danych, bez porównania', () => {
    expect(podpowiedzPorownania(o(80, b(50, true)), { wartosc: null, stan: 'niepelne' }, v)).toBe('\nPorównanie (2–8.11.2025): 50 zł (dane niepełne)')
    expect(podpowiedzPorownania(o(80, b(50)), { wartosc: null, stan: 'rozna-dlugosc', dni: { teraz: 1, wczesniej: 2 } }, v)).toBe('\nPorównanie (2–8.11.2025): 50 zł (1 dzień wobec 2)')
    expect(podpowiedzPorownania(o(80, null), { wartosc: null, stan: 'bez-pary' }, v)).toBe('\nPorównanie: brak okresu do porównania')
    expect(podpowiedzPorownania(o(80, b(50)), { wartosc: null, stan: 'brak-danych' }, v)).toBe('\nPorównanie (1–25.11.2025): brak danych')
    expect(podpowiedzPorownania(o(80, null), { wartosc: null, stan: 'brak-trybu' }, { ...v, poprzedni: null })).toBe('')
  })
})

describe('wykresOkresow z porównaniem', () => {
  it('oś Y obejmuje wartość porównania wyższą od słupków; znacznik w szerokości słupka na wysokości porównania', () => {
    const g = wykresOkresow([{ podpis: '1', wartosc: 100, porownanie: 900 }, { podpis: '2', wartosc: 200, porownanie: null }, { podpis: '3', wartosc: 300, porownanie: 0 }])
    expect(g.siatka.at(-1)!.wartosc).toBeGreaterThan(900)
    const z = g.slupki[0]!.znacznik!
    expect(z.x1).toBeCloseTo(g.slupki[0]!.x)
    expect(z.x2).toBeCloseTo(g.slupki[0]!.x + g.slupki[0]!.w)
    expect(z.y).toBeGreaterThanOrEqual(WO.T)
    expect(z.y).toBeLessThan(g.slupki[2]!.znacznik!.y)
    expect(g.slupki[1]!.znacznik).toBeNull()
    expect(g.slupki[2]!.znacznik!.y).toBe(g.bazaY)
  })
  it('ujemna wartość porównania (zwroty większe od sprzedaży): znacznik na linii bazowej jak słupek', () => {
    const g = wykresOkresow([{ podpis: '1', wartosc: 100, porownanie: -40 }])
    expect(g.slupki[0]!.znacznik!.y).toBe(g.bazaY)
    expect(g.siatka[0]!.wartosc).toBe(0)
  })
  it('bez porównania geometria jak dotąd (te same ścieżki słupków)', () => {
    const a = wykresOkresow([{ podpis: '1', wartosc: 100 }, { podpis: '2', wartosc: 250 }])
    const b = wykresOkresow([{ podpis: '1', wartosc: 100, porownanie: null }, { podpis: '2', wartosc: 250, porownanie: null }])
    expect(b.slupki.map((s) => s.path)).toEqual(a.slupki.map((s) => s.path))
    expect(a.slupki.every((s) => s.znacznik === null)).toBe(true)
  })
})
