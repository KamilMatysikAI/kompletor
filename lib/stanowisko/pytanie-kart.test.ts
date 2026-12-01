import { describe, expect, it } from 'vitest'
import { LIMIT_LISTY, pytanieKart } from './pytanie-kart'

// 2026-12-02 10:00 w Warszawie; wydruk „wczoraj 08:59”
const NOW = new Date('2026-12-02T09:00:00Z')
const WCZORAJ = '2026-12-01T07:59:00Z'
const karta = (n: number, kto: string | null = 'Magazyn') => ({ id: `z${n}`, numer: `SK ${1000 + n}`, wydruk: 1, kiedy: WCZORAJ, kto })

describe('pytanie przed ponownym wydrukiem kart', () => {
  it('bez wydrukowanych kart nie ma pytania (druk od razu)', () => {
    expect(pytanieKart({ juz: [], nowe: 16, wszystkie: 16 }, { now: NOW })).toBeNull()
  })

  it('część z kartą: liczby, lista z datą i osobą, ostrzeżenie o unieważnieniu i trzy wyjścia', () => {
    const p = pytanieKart({ juz: [karta(1), karta(2, null)], nowe: 14, wszystkie: 16 }, { now: NOW })!
    expect(p.wstep).toBe('2 z 16 zaznaczonych zamówień mają już wydrukowaną kartę. Pozostałe 14 jeszcze nie mają karty.')
    expect(p.lista).toEqual(['SK 1001: wczoraj 08:59, Magazyn', 'SK 1002: wczoraj 08:59'])
    expect(p.reszta).toBeNull()
    expect(p.ostrzezenie).toMatch(/unieważnia poprzednią kartę/)
    expect(p.tylkoNowe).toBe('Drukuj tylko nowe (14)')
    expect(p.wszystkie).toBe('Drukuj wszystkie (16)')
  })

  it('długa lista: najwyżej 10 pozycji i „i N więcej”', () => {
    const juz = Array.from({ length: 13 }, (_, i) => karta(i))
    const p = pytanieKart({ juz, nowe: 3, wszystkie: 16 }, { now: NOW })!
    expect(p.lista).toHaveLength(LIMIT_LISTY)
    expect(p.reszta).toBe('i 3 więcej')
  })

  it('wszystkie zaznaczone mają kartę: bez przycisku „tylko nowe”', () => {
    const p = pytanieKart({ juz: [karta(1), karta(2)], nowe: 0, wszystkie: 2 }, { now: NOW })!
    expect(p.tytul).toBe('Karty są już wydrukowane')
    expect(p.tylkoNowe).toBeNull()
    expect(p.wszystkie).toBe('Drukuj wszystkie (2)')
  })

  it('jedno zamówienie (karta zamówienia): samo potwierdzenie z kiedy i kto', () => {
    const p = pytanieKart({ juz: [karta(7)], nowe: 0, wszystkie: 1 }, { jedno: true, now: NOW })!
    expect(p.wstep).toBe('Karta zamówienia SK 1007 była drukowana wczoraj 08:59, Magazyn. Wydrukować ją ponownie?')
    expect(p.tylkoNowe).toBeNull()
    expect(p.wszystkie).toBe('Drukuj ponownie')
  })
})
