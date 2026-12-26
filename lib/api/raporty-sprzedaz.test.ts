// zakres dat raportu sprzedaży: skraje kalendarza nie mogą zapętlić podziału na okresy (czyste funkcje, bez bazy).
import { describe, expect, it } from 'vitest'
import { ApiInputError } from './odpowiedzi'
import { GRUPOWANIA, okresy, parseZapytanieSprzedazy, SPRZEDAZ_MAKS_OKRESOW } from './raporty-sprzedaz'

const zapytaj = (q: string) => parseZapytanieSprzedazy(new URLSearchParams(q), new Date('2026-12-25T12:00:00Z'))

describe('zakres dat raportu sprzedaży', () => {
  it('rok spoza 2000–2100 odrzucony w każdym polu daty i podziale', () => {
    for (const g of GRUPOWANIA) {
      expect(() => zapytaj(`od=9999-12-01&do=9999-12-31&grupuj=${g}`)).toThrow(ApiInputError)
      expect(() => zapytaj(`od=0000-01-01&do=0000-01-31&grupuj=${g}`)).toThrow(ApiInputError)
    }
    expect(() => zapytaj('od=2026-12-01&do=2026-12-24&porownaj=wlasny&porownaj_od=9999-12-01&porownaj_do=9999-12-31')).toThrow(ApiInputError)
    expect(zapytaj('od=2026-12-01&do=2026-12-24&grupuj=dzien')).toMatchObject({ od: '2026-12-01', do: '2026-12-24' })
  })

  it('okresy zawsze się kończą, także wołane bez walidacji', () => {
    for (const g of GRUPOWANIA) expect(okresy('9999-12-01', '9999-12-31', g).length).toBeLessThanOrEqual(SPRZEDAZ_MAKS_OKRESOW + 1)
    expect(okresy('2026-10-15', '2026-12-24', 'miesiac')).toEqual(['2026-10-01', '2026-11-01', '2026-12-01'])
  })
})
