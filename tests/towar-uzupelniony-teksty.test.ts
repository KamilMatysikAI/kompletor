// Teksty wyniku „Towar uzupełniony” przy produkcie (lista Braki towaru): krótki baner i jego ton, zdania w wierszu.
import { describe, expect, it } from 'vitest'
import { krotkoProduktu, wnioskiProduktu } from '@/lib/rdzen/towar-uzupelniony'

const baza = { zrodlo: 'WFIRMA', jednostka: 'SZT', czekalo: 2, brakuje: 3, poZbieraniu: 0, fizycznie: 0, dostepne: 0, wgZrodla: 0, nieOdczytano: false }

describe('krotkoProduktu', () => {
  it('zielony tylko, gdy ktoś dostał towar', () => {
    expect(krotkoProduktu({ ...baza, wynik: 'PRZYDZIELONO', dostalo: 1, czeka: 1 })).toEqual({ tekst: 'towar dostało 1 zamówienie, nadal czeka 1.', ton: 'sukces' })
    expect(krotkoProduktu({ ...baza, wynik: 'BEZ_ZMIAN', dostalo: 0, czeka: 2 }).ton).toBe('ostrzezenie')
    expect(krotkoProduktu({ ...baza, wynik: 'BEZ_BRAKOW' }).ton).toBe('info')
    expect(krotkoProduktu({ ...baza, wynik: 'BLAD', komunikat: 'wFirma nie odpowiada' }).ton).toBe('blad')
  })

  it('baner nie powtarza szczegółów z wiersza', () => {
    const w = { ...baza, wynik: 'BEZ_ZMIAN', dostalo: 0, czeka: 2 }
    const krotko = krotkoProduktu(w).tekst
    expect(krotko).toContain('szczegóły przy produkcie')
    for (const z of wnioskiProduktu(w).slice(1)) expect(krotko).not.toContain(z)
  })
})

describe('wnioskiProduktu', () => {
  it('same zamówienia w zbieraniu: bez „nadal czeka 0”', () => {
    const z = wnioskiProduktu({ ...baza, wynik: 'BEZ_ZMIAN', dostalo: 0, czeka: 0, poZbieraniu: 2 }).join(' ')
    expect(z).not.toContain('nadal czeka 0')
    expect(z).toContain('2 zamówienia z tym brakiem jest już w zbieraniu')
  })

  it('bez przydziału, a zamówienia czekają: zdanie o braku przydziału zostaje', () => {
    expect(wnioskiProduktu({ ...baza, wynik: 'BEZ_ZMIAN', dostalo: 0, czeka: 2 })[0]).toBe('Żadne zamówienie nie dostało towaru, nadal czeka 2.')
  })
})
