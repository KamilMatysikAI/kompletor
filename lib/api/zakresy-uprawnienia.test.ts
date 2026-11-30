// Mapa „zakres klucza → uprawnienia panelu”: wyczerpująca (każdy zakres ma wpis), tylko znane uprawnienia, a zakresy
// z raportem sprzedaży, zapisem zamówień i danymi klienta wymagają tych samych uprawnień co ekrany panelu.
import { describe, expect, it } from 'vitest'
import { isPermission, uprawnieniaRoli, type Permission } from '@/lib/auth/uprawnienia'
import { brakujaceDoZakresu, KOLEJNOSC_ZAKRESOW, nazwaUprawnienia, UPRAWNIENIA_ZAKRESU } from './zakresy'

describe('UPRAWNIENIA_ZAKRESU', () => {
  it('każdy zakres ma niepusty wpis ze znanymi uprawnieniami; nic poza zakresami', () => {
    expect(Object.keys(UPRAWNIENIA_ZAKRESU).sort()).toEqual([...KOLEJNOSC_ZAKRESOW].sort())
    for (const s of KOLEJNOSC_ZAKRESOW) {
      expect(UPRAWNIENIA_ZAKRESU[s].length, s).toBeGreaterThan(0)
      for (const p of UPRAWNIENIA_ZAKRESU[s]) expect(isPermission(p), `${s}: ${p}`).toBe(true)
    }
  })

  it('raport sprzedaży, zapis zamówień i obsługa klienta stoją za tymi samymi uprawnieniami co w panelu', () => {
    expect(UPRAWNIENIA_ZAKRESU['raporty:odczyt']).toContain('raporty.sprzedaz')
    expect(UPRAWNIENIA_ZAKRESU['mcp:odczyt']).toContain('raporty.sprzedaz')
    expect(UPRAWNIENIA_ZAKRESU['zamowienia:zapis']).toContain('zamowienia.dodawanie')
    expect(UPRAWNIENIA_ZAKRESU['zamowienia:zapis']).toContain('klienci.dane')
    expect(UPRAWNIENIA_ZAKRESU['obsluga:odczyt']).toContain('klienci.dane')
  })

  it('rola Magazyn z dołożonym `ustawienia` nie założy kluczy z raportem i zapisem; Właściciel założy każdy', () => {
    const mag = new Set<Permission>([...uprawnieniaRoli('MAGAZYN'), 'ustawienia'])
    expect(brakujaceDoZakresu('raporty:odczyt', mag)).toEqual(['raporty.sprzedaz'])
    expect(brakujaceDoZakresu('mcp:odczyt', mag)).toEqual(['raporty.sprzedaz'])
    expect(brakujaceDoZakresu('zamowienia:zapis', mag)).toEqual(['zamowienia.dodawanie', 'klienci.dane'])
    expect(brakujaceDoZakresu('obsluga:odczyt', mag)).toEqual(['klienci.dane'])
    expect(brakujaceDoZakresu('stany:odczyt', mag)).toEqual([])
    expect(brakujaceDoZakresu('zamowienia:odczyt', mag)).toEqual([])
    const wl = uprawnieniaRoli('WLASCICIEL')
    for (const s of KOLEJNOSC_ZAKRESOW) expect(brakujaceDoZakresu(s, wl), s).toEqual([])
  })

  it('krótka nazwa uprawnienia do komunikatu', () => {
    expect(nazwaUprawnienia('raporty.sprzedaz')).toBe('Raporty sprzedaży i marża')
    expect(nazwaUprawnienia('klienci.dane')).toBe('Dane klienta')
    expect(nazwaUprawnienia('zamowienia.dodawanie')).toBe('Dodawanie zamówień ręcznych')
  })
})
