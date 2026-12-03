import { describe, expect, it } from 'vitest'
import { opcjeLinii, opcjePozycjiZKolumny, opcjeTekst } from './opcje-pozycji'

describe('opcjeLinii', () => {
  it('z opcjami = pole, bez albo śmieci = brak pola', () => {
    expect(opcjeLinii([{ name: 'Mielenie kawy', value: 'drobno' }])).toEqual({ opcje: [{ name: 'Mielenie kawy', value: 'drobno' }] })
    expect(opcjeLinii(null)).toEqual({})
    expect(opcjeLinii([{ foo: 1 }])).toEqual({})
  })
})

describe('opcjePozycjiZKolumny', () => {
  it('pozycja z opcjami', () => {
    const o = opcjePozycjiZKolumny([
      { name: 'Mielenie kawy', value: 'Zmielona do filiżanki (3,00 zł)' },
      { name: 'Pojemność', value: '50g' },
    ])
    expect(o).toEqual([
      { name: 'Mielenie kawy', value: 'Zmielona do filiżanki (3,00 zł)' },
      { name: 'Pojemność', value: '50g' },
    ])
    expect(opcjeTekst(o)).toBe('Mielenie kawy: Zmielona do filiżanki (3,00 zł) · Pojemność: 50g')
  })

  it('bez opcji (NULL z bazy, pusta tablica)', () => {
    expect(opcjePozycjiZKolumny(null)).toEqual([])
    expect(opcjePozycjiZKolumny(undefined)).toEqual([])
    expect(opcjePozycjiZKolumny([])).toEqual([])
    expect(opcjeTekst([])).toBe('')
    expect(opcjeTekst(null)).toBe('')
  })

  it('śmieciowy JSON: pomija złe elementy, nie rzuca', () => {
    expect(opcjePozycjiZKolumny('Mielenie: drobno')).toEqual([])
    expect(opcjePozycjiZKolumny({ name: 'a', value: 'b' })).toEqual([])
    expect(
      opcjePozycjiZKolumny([null, 7, 'x', [], { name: '' , value: 'b' }, { name: 'a' }, { name: { x: 1 }, value: 'b' }, { name: '  Kolor  ', value: ' czerwony\n' }, { name: 'Ilość', value: 2 }]),
    ).toEqual([
      { name: 'Kolor', value: 'czerwony' },
      { name: 'Ilość', value: '2' },
    ])
    expect(opcjePozycjiZKolumny(Array.from({ length: 30 }, (_, i) => ({ name: `o${i}`, value: 'v' })))).toHaveLength(20)
  })
})
