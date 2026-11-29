// Zapis „Spakowano”: kiedy stan pod blokadą pakowania różni się od tego, co pakujący potwierdził, i jak okno
// odświeża pozycje po takiej odmowie. Dane wyłącznie testowe.
import { describe, expect, it } from 'vitest'
import { zmianaWTrakcie } from './zamowienia'
import { poZmianieWTrakcie } from './sesja'

const P = (klucz: string, ilosc: number) => ({ klucz, ilosc })
const stan = (pozycje: { klucz: string; ilosc: number }[], brakujace: { klucz: string; ilosc: number }[] = []) =>
  ({ pozycje, brakujace }) as unknown as Parameters<typeof zmianaWTrakcie>[0]

describe('zmianaWTrakcie', () => {
  const przed = stan([P('a:1', 1), P('b:2', 1)], [P('a:1', 1)])
  it('bez zmiany i z zebranymi w granicach: brak odmowy (zwykłe pakowanie, także z brakiem)', () => {
    expect(zmianaWTrakcie(przed, stan([P('b:2', 1), P('a:1', 1)], [P('a:1', 1)]), { 'a:1': 1, 'b:2': 1 })).toBe(false)
    expect(zmianaWTrakcie(przed, przed, {})).toBe(false)
    // zero dla pozycji spoza zamówienia (okno trzyma klucz pozycji wyjętej brakiem) to nie zmiana
    expect(zmianaWTrakcie(przed, przed, { 'a:1': 1, 'b:2': 1, 'c:3': 0 })).toBe(false)
  })
  it('doszła pozycja, zniknęła albo zmieniła się ilość pod blokadą: zmiana', () => {
    expect(zmianaWTrakcie(przed, stan([P('a:1', 2), P('b:2', 1)]), { 'a:1': 1, 'b:2': 1 })).toBe(true)
    expect(zmianaWTrakcie(przed, stan([P('a:1', 1)], [P('a:1', 1)]), { 'a:1': 1 })).toBe(true)
    expect(zmianaWTrakcie(przed, stan([P('a:1', 1), P('b:2', 1), P('c:3', 1)], [P('a:1', 1)]), { 'a:1': 1, 'b:2': 1 })).toBe(true)
  })
  it('ramka „Brakuje” zmieniona przy tych samych pozycjach: zmiana', () => {
    expect(zmianaWTrakcie(przed, stan([P('a:1', 1), P('b:2', 1)], [P('a:1', 2)]), {})).toBe(true)
    expect(zmianaWTrakcie(przed, stan([P('a:1', 1), P('b:2', 1)]), {})).toBe(true)
  })
  it('okno wysyła więcej, niż jest do zebrania, albo pozycję, której nie ma: zmiana (okno ze starszym stanem)', () => {
    expect(zmianaWTrakcie(przed, przed, { 'a:1': 2, 'b:2': 1 })).toBe(true)
    expect(zmianaWTrakcie(przed, przed, { 'a:1': 1, 'c:3': 1 })).toBe(true)
  })
  it('śmieci w zebranych nie udają zmiany (walidację robi bilans)', () => {
    expect(zmianaWTrakcie(przed, przed, { 'a:1': Number.NaN, 'b:2': -1 })).toBe(false)
  })
})

describe('poZmianieWTrakcie', () => {
  it('PRACA: pozycje z serwera plus braki okna; zmieniona pozycja od zera, niezmieniona zostaje', () => {
    // okno: a = 1 do zebrania + brak okna 1; serwer dołożył a do 2 do zebrania, b bez zmian
    const r = poZmianieWTrakcie({ tryb: 'PRACA', pozycje: [P('a:1', 2), P('b:2', 1)], braki: { 'a:1': { ilosc: 1 } }, zebrane: { 'a:1': 1, 'b:2': 1 } }, [P('a:1', 2), P('b:2', 1)])
    expect(r.pozycje).toEqual([P('a:1', 3), P('b:2', 1)])
    expect(r.zebrane).toEqual({ 'a:1': 0, 'b:2': 1 })
  })
  it('PRACA: pozycja, której nie ma na serwerze ani w brakach okna, znika z okna i z zebranych', () => {
    const r = poZmianieWTrakcie({ tryb: 'PRACA', pozycje: [P('a:1', 1), P('b:2', 1)], braki: {}, zebrane: { 'a:1': 1, 'b:2': 1 } }, [P('a:1', 1)])
    expect(r.pozycje).toEqual([P('a:1', 1)])
    expect(r.zebrane).toEqual({ 'a:1': 1 })
  })
  it('podgląd: pozycje wprost z serwera, nowa pozycja od zera, zebrane nie przekraczają ilości minus braki okna', () => {
    const r = poZmianieWTrakcie({ tryb: 'CIEN', pozycje: [P('a:1', 2)], braki: { 'a:1': { ilosc: 1 } }, zebrane: { 'a:1': 1 } }, [P('a:1', 2), P('c:3', 1)])
    expect(r.pozycje).toEqual([P('a:1', 2), P('c:3', 1)])
    expect(r.zebrane).toEqual({ 'a:1': 1, 'c:3': 0 })
  })
})
