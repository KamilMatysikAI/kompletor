import { describe, expect, it } from 'vitest'
import { pozycjeWydruku, uwagiKarty, wariantWydruku } from './karty'
import type { ZamowienieStanowiska } from './zamowienia'

type Poz = ZamowienieStanowiska['pozycje'][number]
const poz = (x: Partial<Poz>): Poz => ({ klucz: 'l1:p1', orderLineId: 'l1', productId: 'p1', nazwa: 'Kawa Brazylia', dopisek: null, sku: 'KAW-1', lokalizacja: 'A-1', ilosc: 1, jednostka: 'szt', ...x })

describe('opcje pozycji na wydruku karty', () => {
  it('pozycja z opcjami: linia „Wariant” z „Nazwa: wartość”', () => {
    const opcje = [{ name: 'Mielenie kawy', value: 'Zmielona do filiżanki (3,00 zł)' }, { name: 'Pojemność', value: '50g' }]
    expect(wariantWydruku({ dopisek: null, opcje })).toBe('Mielenie kawy: Zmielona do filiżanki (3,00 zł) · Pojemność: 50g')
    expect(wariantWydruku({ dopisek: 'z zestawu Zestaw', opcje: [opcje[1]!] })).toBe('z zestawu Zestaw · Pojemność: 50g')
    const [w] = pozycjeWydruku({ pozycje: [poz({ opcje })], brakujace: [] })
    expect(w!.opcje).toEqual(opcje)
  })

  it('pozycja bez opcji: wariant jak dotąd (dopisek albo nic), bez pola opcje', () => {
    expect(wariantWydruku({ dopisek: null })).toBeNull()
    expect(wariantWydruku({ dopisek: 'z zestawu Zestaw', opcje: [] })).toBe('z zestawu Zestaw')
    const [w] = pozycjeWydruku({ pozycje: [poz({})], brakujace: [] })
    expect(w).not.toHaveProperty('opcje')
  })

  it('brak z opcjami trafia do uwag „NIE PAKOWAĆ” z wyborem klienta', () => {
    const z = {
      brakujace: [{ klucz: 'l1:p1', orderLineId: 'l1', nazwa: 'Kawa Brazylia', dopisek: null, opcje: [{ name: 'Mielenie kawy', value: 'drobno' }], sku: null, ilosc: 2, jednostka: 'szt' as const }],
      uwagiBiura: null,
    } as unknown as ZamowienieStanowiska
    expect(uwagiKarty(z)).toBe('BRAK, NIE PAKOWAĆ: Kawa Brazylia (Mielenie kawy: drobno): 2 szt.')
  })
})
