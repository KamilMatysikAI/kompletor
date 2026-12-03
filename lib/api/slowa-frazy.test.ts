// Podział frazy wyszukiwarek karty na słowa i warianty wielkości liter do ILIKE.
import { describe, expect, it, vi } from 'vitest'

vi.mock('server-only', () => ({}))

const { MAX_SLOW_FRAZY, slowaFrazy, wariantyWielkosci } = await import('./produkty')

describe('slowaFrazy', () => {
  it('dzieli po białych znakach, bez pustych słów', () => {
    expect(slowaFrazy('  towar \t testowy\nzimowy  ')).toEqual(['towar', 'testowy', 'zimowy'])
  })

  it('bez powtórzeń niezależnie od wielkości liter (także polskich), pierwsza postać zostaje', () => {
    expect(slowaFrazy('Świąteczny towar ŚWIĄTECZNY świąteczny TOWAR')).toEqual(['Świąteczny', 'towar'])
  })

  it(`najwyżej ${MAX_SLOW_FRAZY} słów, reszta pominięta`, () => {
    const s = Array.from({ length: 12 }, (_, i) => `s${i}`)
    expect(slowaFrazy(s.join(' '))).toEqual(s.slice(0, MAX_SLOW_FRAZY))
  })

  it('pojedyncze słowo i pusta fraza', () => {
    expect(slowaFrazy('towar')).toEqual(['towar'])
    expect(slowaFrazy('   ')).toEqual([])
  })
})

describe('wariantyWielkosci', () => {
  it('słowo czysto ASCII: jeden wariant (ILIKE składa ASCII w każdej lokalizacji)', () => {
    expect(wariantyWielkosci('Towar')).toEqual(['Towar'])
  })

  it('słowo z polskimi literami: postać wpisana, małe, wielkie i z wielkiej', () => {
    expect(wariantyWielkosci('świąteczna')).toEqual(['świąteczna', 'ŚWIĄTECZNA', 'Świąteczna'])
    expect(wariantyWielkosci('ŻÓŁĆ')).toEqual(['ŻÓŁĆ', 'żółć', 'Żółć'])
    expect(new Set(wariantyWielkosci('ząb')).size).toBe(wariantyWielkosci('ząb').length)
  })
})
