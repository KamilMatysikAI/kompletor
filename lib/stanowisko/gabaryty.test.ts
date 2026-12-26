// Przyciski gabarytów po ustawieniach firmy („Gabaryty paczek”): nazwa firmy, wyłączone schowane (ogólnie i per metoda
// dostawy), wpis metody włącza przycisk wyłączony ogólnie, wybrany gabaryt zostaje, wszystkie wyłączone = pełna lista.
import { describe, expect, it } from 'vitest'
import { ocenaPodpowiedziWlaczonej, podpowiedzWlaczona, przyciskiGabarytow, tekstZaMalyGabaryt, type WpisPrzyciskuGabarytu } from './gabaryty'

const LISTA = ['ALLEGRO_A', 'ALLEGRO_B', 'ALLEGRO_C'] as const

describe('przyciskiGabarytow', () => {
  it('bez wpisów: stałe nazwy, wszystkie przyciski', () => {
    expect(przyciskiGabarytow([], LISTA, 'Allegro One Box')).toEqual([
      { kod: 'ALLEGRO_A', nazwa: 'Allegro A' },
      { kod: 'ALLEGRO_B', nazwa: 'Allegro B' },
      { kod: 'ALLEGRO_C', nazwa: 'Allegro C' },
    ])
  })

  const wpisy: WpisPrzyciskuGabarytu[] = [
    { gabaryt: 'ALLEGRO_A', metoda: null, nazwa: 'A / S' },
    { gabaryt: 'ALLEGRO_C', metoda: null, wylaczony: true },
    { gabaryt: 'ALLEGRO_A', metoda: 'one box', nazwa: 'One Box S' },
    { gabaryt: 'ALLEGRO_B', metoda: 'DPD Pickup', wylaczony: true },
    { gabaryt: 'ALLEGRO_C', metoda: 'Orlen', wylaczony: false },
  ]

  it('nazwa firmy (metoda wygrywa z ogólną, wielkość liter bez znaczenia) i bez wyłączonych', () => {
    expect(przyciskiGabarytow(wpisy, LISTA, 'Allegro One Box, DPD')).toEqual([
      { kod: 'ALLEGRO_A', nazwa: 'One Box S' },
      { kod: 'ALLEGRO_B', nazwa: 'Allegro B' },
    ])
    expect(przyciskiGabarytow(wpisy, LISTA, null).map((p) => p.kod)).toEqual(['ALLEGRO_A', 'ALLEGRO_B'])
  })

  it('wyłączenie tylko dla metody; wpis metody z `wylaczony: false` włącza przycisk wyłączony ogólnie', () => {
    expect(przyciskiGabarytow(wpisy, LISTA, 'Allegro DPD Pickup').map((p) => p.kod)).toEqual(['ALLEGRO_A'])
    expect(przyciskiGabarytow(wpisy, LISTA, 'Allegro Orlen Paczka').map((p) => p.kod)).toEqual(LISTA)
  })

  it('wybrany już gabaryt zostaje mimo wyłączenia (z nazwą firmy)', () => {
    expect(przyciskiGabarytow(wpisy, LISTA, null, 'ALLEGRO_C').map((p) => p.kod)).toEqual(LISTA)
  })

  it('wszystkie wyłączone: pełna lista (ustawienie nie zatrzymuje pakowania)', () => {
    const wszystkie = LISTA.map((gabaryt) => ({ gabaryt, metoda: null, wylaczony: true, nazwa: `X ${gabaryt}` }))
    expect(przyciskiGabarytow(wszystkie, LISTA, null)).toEqual(LISTA.map((kod) => ({ kod, nazwa: `X ${kod}` })))
  })

  it('wszystkie wyłączone i gabaryt z pakowania: dalej pełna lista (można wybrać większy po przepakowaniu)', () => {
    const wszystkie = LISTA.map((gabaryt) => ({ gabaryt, metoda: null, wylaczony: true }))
    expect(przyciskiGabarytow(wszystkie, LISTA, null, 'ALLEGRO_A').map((p) => p.kod)).toEqual(LISTA)
  })
})

describe('podpowiedzWlaczona', () => {
  const INPOST = ['INPOST_A', 'INPOST_B', 'INPOST_C'] as const
  it('bez ustawień firmy (wszystkie włączone) podpowiedź bez zmian, null zostaje null', () => {
    expect(podpowiedzWlaczona('INPOST_B', INPOST, INPOST)).toBe('INPOST_B')
    expect(podpowiedzWlaczona(null, INPOST, INPOST)).toBeNull()
    expect(podpowiedzWlaczona('INPOST_B', INPOST, [])).toBe('INPOST_B')
  })
  it('wyłączona podpowiedź → najbliższy większy włączony', () => {
    expect(podpowiedzWlaczona('INPOST_B', INPOST, ['INPOST_A', 'INPOST_C'])).toBe('INPOST_C')
    expect(podpowiedzWlaczona('INPOST_A', INPOST, ['INPOST_C'])).toBe('INPOST_C')
  })
  it('bez większego włączonego → największy włączony (jedyny przycisk zawsze podświetlony)', () => {
    expect(podpowiedzWlaczona('INPOST_B', INPOST, ['INPOST_A'])).toBe('INPOST_A')
    expect(podpowiedzWlaczona('INPOST_C', INPOST, ['INPOST_A', 'INPOST_B'])).toBe('INPOST_B')
  })
  it('lista mieszana (przewoźnik nieustalony): zostaje w rodzinie podpowiedzi', () => {
    const MIX = ['INPOST_A', 'INPOST_B', 'INPOST_C', 'ALLEGRO_A', 'ALLEGRO_B', 'ALLEGRO_C', 'DPD'] as const
    expect(podpowiedzWlaczona('INPOST_C', MIX, ['INPOST_A', 'ALLEGRO_A', 'DPD'])).toBe('INPOST_A')
  })
})

describe('ocenaPodpowiedziWlaczonej: zejście na mniejszy gabaryt jest oznaczone', () => {
  const INPOST = ['INPOST_A', 'INPOST_B', 'INPOST_C'] as const
  it('podpowiedź włączona albo podniesiona do większego: bez znacznika', () => {
    expect(ocenaPodpowiedziWlaczonej('INPOST_B', INPOST, INPOST)).toEqual({ gabaryt: 'INPOST_B', zaMaly: null })
    expect(ocenaPodpowiedziWlaczonej('INPOST_B', INPOST, ['INPOST_A', 'INPOST_C'])).toEqual({ gabaryt: 'INPOST_C', zaMaly: null })
    expect(ocenaPodpowiedziWlaczonej('INPOST_B', INPOST, [])).toEqual({ gabaryt: 'INPOST_B', zaMaly: null })
    expect(ocenaPodpowiedziWlaczonej(null, INPOST, ['INPOST_A'])).toEqual({ gabaryt: null, zaMaly: null })
  })
  it('bez większego włączonego: mniejszy gabaryt ze znacznikiem wyliczonej podpowiedzi', () => {
    expect(ocenaPodpowiedziWlaczonej('INPOST_C', INPOST, ['INPOST_A', 'INPOST_B'])).toEqual({ gabaryt: 'INPOST_B', zaMaly: 'INPOST_C' })
    expect(ocenaPodpowiedziWlaczonej('INPOST_B', INPOST, ['INPOST_A'])).toEqual({ gabaryt: 'INPOST_A', zaMaly: 'INPOST_B' })
  })
  it('lista mieszana, rodzina bez włączonego: inna rodzina też ze znacznikiem', () => {
    const MIX = ['INPOST_A', 'INPOST_B', 'ALLEGRO_A', 'ALLEGRO_B'] as const
    expect(ocenaPodpowiedziWlaczonej('INPOST_B', MIX, ['ALLEGRO_A'])).toEqual({ gabaryt: 'ALLEGRO_A', zaMaly: 'INPOST_B' })
  })
})

describe('tekstZaMalyGabaryt', () => {
  it('nazwy z ustawień firmy dla metody dostawy, null gdy nie dotyczy', () => {
    const wpisy: WpisPrzyciskuGabarytu[] = [
      { gabaryt: 'INPOST_C', metoda: null, nazwa: 'Duża', wylaczony: true },
      { gabaryt: 'INPOST_B', metoda: 'paczkomat', nazwa: 'Średnia' },
    ]
    const t = tekstZaMalyGabaryt('INPOST_C', 'INPOST_B', wpisy, 'InPost Paczkomat 24/7')
    expect(t).toContain('Podpowiedź wypadła na Duża')
    expect(t).toContain('wybrany jest Średnia')
    expect(t).toContain('Sprawdź, czy paczka się zmieści')
    expect(tekstZaMalyGabaryt('INPOST_C', 'INPOST_B', [], null)).toContain('InPost C')
    expect(tekstZaMalyGabaryt(null, 'INPOST_B', wpisy, null)).toBeNull()
  })
})
