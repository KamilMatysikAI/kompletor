// teksty bloku „Nieopłacone już złożone” (odmiana, pominięte, wynik) i warunek samego otwarcia po zapisie.
import { describe, expect, it } from 'vitest'
import { DEFAULT_POLICY } from '@/lib/rdzen/polityka'
import { opisWyniku, podgladDoPokazania, skraca, zamowien } from './skrocenie-terminow-opis'

describe('opis skrócenia terminów', () => {
  it('odmiana „zamówienie”', () => {
    expect([1, 2, 4, 5, 11, 12, 14, 21, 22, 25, 112, 122].map(zamowien)).toEqual([
      '1 zamówienie',
      '2 zamówienia',
      '4 zamówienia',
      '5 zamówień',
      '11 zamówień',
      '12 zamówień',
      '14 zamówień',
      '21 zamówień',
      '22 zamówienia',
      '25 zamówień',
      '112 zamówień',
      '122 zamówienia',
    ])
  })

  it('podgląd: daty w czasie polskim, numer do pokazania, pominięte w jednej linii', () => {
    const p = podgladDoPokazania({
      wersja: 'v1',
      pominiete: { wplata: 1, innaPodstawa: 2, fakturaWDrodze: 0 },
      pozycje: [
        {
          id: 'z1',
          externalId: '987',
          channelNumber: 'T/12/2026',
          createdAtChannel: new Date('2026-11-30T09:00:00Z'),
          staryTermin: new Date('2026-12-07T09:00:00Z'),
          nowyTermin: new Date('2026-12-03T09:00:00Z'),
          sztuk: 4,
          poTerminie: false,
          zapas: false,
          przypomnienieWyslane: false,
        },
      ],
    })
    expect(p.pozycje).toEqual([
      { id: 'z1', numer: 'T/12/2026', zlozone: '30.11 10:00', staryTermin: '07.12 10:00', nowyTermin: '03.12 10:00', sztuk: 4, poTerminie: false, klientDostalTermin: null, domyslnieOdznaczone: false },
    ])
    expect(p.pominiete).toBe('Bez zmian zostają: 1 zamówienie z zapisaną wpłatą, 2 zamówienia z terminem liczonym od przywrócenia albo zmiany płatności.')
    expect(podgladDoPokazania({ wersja: 'v', pozycje: [], pominiete: { wplata: 0, innaPodstawa: 0, fakturaWDrodze: 0 } }).pominiete).toBeNull()
  })

  it('podgląd: klient z przypomnieniem dostaje znacznik z datą i jest domyślnie odznaczony; 0 szt. też odznaczone', () => {
    const baza = { externalId: '1', channelNumber: null, createdAtChannel: new Date('2026-11-30T09:00:00Z'), nowyTermin: new Date('2026-12-03T09:00:00Z'), poTerminie: false, zapas: false }
    const p = podgladDoPokazania({
      wersja: 'v1',
      pominiete: { wplata: 0, innaPodstawa: 0, fakturaWDrodze: 0 },
      pozycje: [
        { ...baza, id: 'a', staryTermin: new Date('2026-12-07T09:00:00Z'), sztuk: 2, przypomnienieWyslane: true },
        { ...baza, id: 'b', staryTermin: new Date('2026-12-07T09:00:00Z'), sztuk: 0, przypomnienieWyslane: false },
        { ...baza, id: 'c', staryTermin: new Date('2026-12-07T09:00:00Z'), sztuk: 1, przypomnienieWyslane: false },
      ],
    })
    expect(p.pozycje.map((o) => [o.id, o.klientDostalTermin, o.domyslnieOdznaczone])).toEqual([
      ['a', '07.12', true],
      ['b', null, true],
      ['c', null, false],
    ])
  })

  it('wynik: zmiana zasad w trakcie, osobny komunikat', () => {
    const r = opisWyniku({ skrocone: ['a'], pominiete: [], bledy: [], przerwaneZmianaZasad: true })
    expect(r).toEqual({ ok: false, komunikat: 'Skrócono terminy: 1 zamówienie. Potem zasady rezerwacji się zmieniły, więc pozostałych zamówień nie zmieniono. Sprawdź listę jeszcze raz.' })
  })

  it('wynik: skrócone, bez zmian i błędy', () => {
    expect(opisWyniku({ skrocone: ['a', 'b'], pominiete: [], bledy: [] })).toEqual({ ok: true, komunikat: 'Skrócono terminy: 2 zamówienia.' })
    const r = opisWyniku({ skrocone: ['a'], pominiete: [{ id: 'b', powod: 'wplata' }], bledy: [{ id: 'c', komunikat: 'x' }] })
    expect(r.ok).toBe(false)
    expect(r.komunikat).toContain('Bez zmian: 1 zamówienie')
    expect(r.komunikat).toContain('Nie udało się: 1 zamówienie')
  })

  it('samo otwarcie podglądu tylko po skróceniu obowiązującego zwolnienia rezerwacji', () => {
    expect(skraca(DEFAULT_POLICY, { ...DEFAULT_POLICY, normalReleaseBusinessDays: 3 })).toBe(true)
    // przełączenie na tryb dużego ruchu z krótszym zwolnieniem (domyślnie 3 zamiast 5)
    expect(skraca(DEFAULT_POLICY, { ...DEFAULT_POLICY, seasonMode: true })).toBe(true)
    // wyłączenie trybu (dłuższe zwolnienie) i zmiana dni trybu nieaktywnego: nic do skrócenia
    expect(skraca({ ...DEFAULT_POLICY, seasonMode: true }, DEFAULT_POLICY)).toBe(false)
    expect(skraca(DEFAULT_POLICY, { ...DEFAULT_POLICY, seasonReleaseBusinessDays: 2 })).toBe(false)
    expect(skraca({ ...DEFAULT_POLICY, seasonMode: true }, { ...DEFAULT_POLICY, seasonMode: true, seasonReleaseBusinessDays: 2 })).toBe(true)
    expect(skraca(DEFAULT_POLICY, { ...DEFAULT_POLICY, normalReleaseBusinessDays: 7 })).toBe(false)
    expect(skraca(DEFAULT_POLICY, { ...DEFAULT_POLICY, normalReminderBusinessDays: 1 })).toBe(false)
  })
})
