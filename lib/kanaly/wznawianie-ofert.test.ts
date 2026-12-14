// Panel automatycznego wznawiania bez bazy: wartości formularza, opis wyniku przy ofercie i wykrycie kont, które potrafią
// wznawiać (pole w manifeście adaptera). Dane fikcyjne.
import { describe, expect, it } from 'vitest'
import { defaultRegistry } from '../adaptery/domyslne'
import { ofert, opisWznawiania, opisZakonczonej, poleWznawiania, powodZakonczenia, WznawianieError, wartoscWznawiania, wznawianieKont, zdanieWlasnychUstawien } from './wznawianie-ofert'

describe('wartoscWznawiania / poleWznawiania', () => {
  it('trzy stany: jak konto, tak, nie; w obie strony', () => {
    expect(wartoscWznawiania('konto')).toBeNull()
    expect(wartoscWznawiania('tak')).toBe(true)
    expect(wartoscWznawiania('nie')).toBe(false)
    for (const v of [null, true, false] as const) expect(wartoscWznawiania(poleWznawiania(v))).toBe(v)
  })
  it('inna wartość = błąd z naszym tekstem', () => {
    for (const v of ['', 'true', null, undefined, 1]) expect(() => wartoscWznawiania(v)).toThrow(WznawianieError)
  })
})

describe('opisWznawiania', () => {
  it('jak konto pokazuje wynik konta', () => {
    expect(opisWznawiania(null, true)).toEqual({ wynik: true, tekst: 'jak konto: włączone' })
    expect(opisWznawiania(null, false)).toEqual({ wynik: false, tekst: 'jak konto: wyłączone' })
  })
  it('własne ustawienie oferty wygrywa z kontem', () => {
    expect(opisWznawiania(false, true)).toEqual({ wynik: false, tekst: 'nie' })
    expect(opisWznawiania(true, false)).toEqual({ wynik: true, tekst: 'tak' })
  })
})

describe('wznawianieKont', () => {
  const rows = [
    { channel: 'ALLEGRO', channelAccountId: 'a1', adapterKey: 'allegro.zapis.v1', config: { wznawiajPoBrakuStanu: true } },
    { channel: 'ALLEGRO', channelAccountId: 'a2', adapterKey: 'allegro.zapis.v1', config: {} },
    { channel: 'WOO', channelAccountId: 'w1', adapterKey: 'woo.rest.v1', config: { wznawiajPoBrakuStanu: true } },
    { channel: 'ALLEGRO', channelAccountId: 'a3', adapterKey: 'nieznany.v9', config: { wznawiajPoBrakuStanu: true } },
  ]
  const db = { channelConfig: { findMany: async () => rows } } as never

  it('w mapie tylko konta z polem wznawiania w manifeście; włączone tylko przy jawnym „tak”', async () => {
    const m = await wznawianieKont(db, defaultRegistry())
    expect([...m.entries()]).toEqual([
      ['ALLEGRO.a1', { wlaczone: true }],
      ['ALLEGRO.a2', { wlaczone: false }],
    ])
  })
})

describe('lista zakończonych: powód, tekst, odmiana', () => {
  const t = (min: number) => new Date(Date.UTC(2026, 11, 9, 10, min))
  it('powód jak w adapterze: znacznik tylko na koncie kończącym, późniejszy werdykt = ktoś inny', () => {
    expect(powodZakonczenia({ endedByZeroStockAt: t(0), autoResumeSkipEndedAt: null }, true)).toBe('KOMPLETOR')
    expect(powodZakonczenia({ endedByZeroStockAt: t(0), autoResumeSkipEndedAt: null }, false)).toBe('NIEZNANY')
    expect(powodZakonczenia({ endedByZeroStockAt: t(0), autoResumeSkipEndedAt: t(5) }, true)).toBe('KOMPLETOR') // w tolerancji: to samo zakończenie
    expect(powodZakonczenia({ endedByZeroStockAt: t(0), autoResumeSkipEndedAt: t(30) }, true)).toBe('POZNIEJ_INNY')
    expect(powodZakonczenia({ endedByZeroStockAt: null, autoResumeSkipEndedAt: t(0) }, true)).toBe('NIE_WZNAWIAC')
  })
  it('„wznowi” tylko tam, gdzie adapter wznowi; „nie” przy ofercie widać wprost', () => {
    expect(opisZakonczonej('KOMPLETOR', 'nie', false)).toContain('wznowi ją przy najbliższym zapisie')
    expect(opisZakonczonej('POZNIEJ_INNY', 'tak', true)).toContain('nie wznowi')
    expect(opisZakonczonej('NIEZNANY', 'konto', false)).toBe('powód nieznany. Wznawianie na koncie wyłączone: Kompletor sam jej nie wznowi.')
    expect(opisZakonczonej('NIEZNANY', 'nie', true)).toContain('ustawione na „nie”')
    expect(opisZakonczonej('NIEZNANY', 'tak', false)).toContain('wznowi ją, jeśli sklep zakończył ją z braku stanu')
  })
  it('odmiana i zdanie o własnych ustawieniach', () => {
    expect([1, 2, 5, 12, 22, 25].map(ofert)).toEqual(['1 oferta', '2 oferty', '5 ofert', '12 ofert', '22 oferty', '25 ofert'])
    expect(zdanieWlasnychUstawien(0, 0)).toBeNull()
    expect(zdanieWlasnychUstawien(1, 1)).toBe('Własne ustawienie ma 2 oferty: 1 wznawiana zawsze, 1 nigdy.')
    expect(zdanieWlasnychUstawien(5, 0)).toBe('Własne ustawienie ma 5 ofert: 5 wznawianych zawsze.')
  })
})
