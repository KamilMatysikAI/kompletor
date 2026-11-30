// formularz „Dodaj zamówienie”: pole waluty opcjonalne (brak = PLN, bez pola w treści), kod spoza ISO 4217 = błąd.
import { describe, expect, it } from 'vitest'
import { BladNowegoZamowienia, zamowienieZFormularza } from './formularz'

function formularz(waluta?: string): FormData {
  const f = new FormData()
  f.set('numer', 'R-20261130-ABC123')
  f.append('poz_id', 'prod1')
  f.append('poz_ilosc', '2')
  f.append('poz_cena', '12,50')
  f.set('platnosc', 'oplacone')
  f.set('przewoznik', 'OSOBISTY')
  if (waluta !== undefined) f.set('waluta', waluta)
  return f
}

describe('waluta w formularzu zamówienia ręcznego', () => {
  it('brak pola i PLN = zamówienie w PLN (bez pola waluty, ten sam klucz powtórki co dotąd)', () => {
    expect(zamowienieZFormularza(formularz(), ['OSOBISTY'])).not.toHaveProperty('waluta')
    expect(zamowienieZFormularza(formularz('PLN'), ['OSOBISTY'])).not.toHaveProperty('waluta')
  })

  it('obca waluta z listy: kod wielkimi literami', () => {
    expect(zamowienieZFormularza(formularz('eur'), ['OSOBISTY']).waluta).toBe('EUR')
  })

  it('kod spoza ISO 4217: błąd dla człowieka', () => {
    expect(() => zamowienieZFormularza(formularz('XYZ'), ['OSOBISTY'])).toThrow(BladNowegoZamowienia)
  })
})
