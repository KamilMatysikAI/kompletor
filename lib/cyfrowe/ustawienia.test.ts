import type { Prisma } from '@prisma/client'
import { describe, expect, it, vi } from 'vitest'
import { LIMIT_POBRAN_DOMYSLNIE, parseUstawieniaCyfrowe, WAZNOSC_DNI_DOMYSLNIE, walidujUstawieniaCyfrowe, zapiszUstawieniaCyfrowe } from './ustawienia'

// zapis bez bazy: zmienUstawieniaFirmy podmienione na funkcję, która trzyma ustawienia w pamięci testu
let pamiec: Prisma.JsonObject = {}
vi.mock('../firma/zmiana-ustawien', () => ({
  zmienUstawieniaFirmy: async (_tx: unknown, _org: string, zmien: (s: Prisma.JsonObject) => Prisma.JsonObject) => {
    pamiec = zmien(pamiec)
  },
}))

describe('ustawienia treści cyfrowej', () => {
  it('bez sekcji: moduł wyłączony, 30 dni, 5 pobrań', () => {
    expect(parseUstawieniaCyfrowe(null)).toEqual({ wlaczone: false, wlaczoneOd: null, waznoscDni: 30, limitPobran: 5, znakWodny: false })
    expect(parseUstawieniaCyfrowe({ faktury: { program: 'ksef' } })).toEqual({ wlaczone: false, wlaczoneOd: null, waznoscDni: WAZNOSC_DNI_DOMYSLNIE, limitPobran: LIMIT_POBRAN_DOMYSLNIE, znakWodny: false })
  })

  it('czyta poprawne wartości', () => {
    expect(parseUstawieniaCyfrowe({ cyfrowe: { wlaczone: true, wlaczoneOd: '2026-11-01T10:00:00.000Z', waznoscDni: 7, limitPobran: 3 } })).toEqual({ wlaczone: true, wlaczoneOd: new Date('2026-11-01T10:00:00.000Z'), waznoscDni: 7, limitPobran: 3, znakWodny: false })
  })

  it('flaga bez poprawnej daty włączenia = moduł wyłączony (nic nie idzie wstecz); data bez flagi nic nie znaczy', () => {
    expect(parseUstawieniaCyfrowe({ cyfrowe: { wlaczone: true, waznoscDni: 7, limitPobran: 3 } })).toEqual({ wlaczone: false, wlaczoneOd: null, waznoscDni: 7, limitPobran: 3, znakWodny: false })
    expect(parseUstawieniaCyfrowe({ cyfrowe: { wlaczone: true, wlaczoneOd: 'wczoraj' } }).wlaczone).toBe(false)
    expect(parseUstawieniaCyfrowe({ cyfrowe: { wlaczone: true, wlaczoneOd: 1764583200000 } }).wlaczone).toBe(false)
    expect(parseUstawieniaCyfrowe({ cyfrowe: { wlaczone: false, wlaczoneOd: '2026-11-01T10:00:00.000Z' } })).toMatchObject({ wlaczone: false, wlaczoneOd: null })
  })

  it('wartości spoza zakresu albo złego typu = domyślne; włączenie tylko jawnym true', () => {
    expect(parseUstawieniaCyfrowe({ cyfrowe: { wlaczone: 'true', wlaczoneOd: '2026-11-01T10:00:00.000Z', waznoscDni: 0, limitPobran: 1000 } })).toEqual({ wlaczone: false, wlaczoneOd: null, waznoscDni: 30, limitPobran: 5, znakWodny: false })
    expect(parseUstawieniaCyfrowe({ cyfrowe: { wlaczone: true, wlaczoneOd: '2026-11-01T10:00:00.000Z', waznoscDni: 2.5, limitPobran: '4' } })).toMatchObject({ wlaczone: true, waznoscDni: 30, limitPobran: 5, znakWodny: false })
    expect(parseUstawieniaCyfrowe({ cyfrowe: 'tak' })).toEqual({ wlaczone: false, wlaczoneOd: null, waznoscDni: 30, limitPobran: 5, znakWodny: false })
  })

  it('walidacja formularza: puste pola = domyślne, tekst z liczbą przechodzi', () => {
    expect(walidujUstawieniaCyfrowe({ wlaczone: 'on', waznoscDni: '', limitPobran: ' 10 ' })).toEqual({ ok: true, wartosc: { wlaczone: true, waznoscDni: 30, limitPobran: 10, znakWodny: false } })
    expect(walidujUstawieniaCyfrowe({})).toEqual({ ok: true, wartosc: { wlaczone: false, waznoscDni: 30, limitPobran: 5, znakWodny: false } })
  })

  it('walidacja formularza: zakresy i zły zapis liczby', () => {
    const r = walidujUstawieniaCyfrowe({ waznoscDni: '366', limitPobran: '0' })
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.bledy).toHaveLength(2)
    expect(walidujUstawieniaCyfrowe({ waznoscDni: '1,5' }).ok).toBe(false)
    expect(walidujUstawieniaCyfrowe({ limitPobran: -1 }).ok).toBe(false)
    expect(walidujUstawieniaCyfrowe({ waznoscDni: 365, limitPobran: 100 }).ok).toBe(true)
  })

  describe('znak wodny', () => {
    it('domyślnie wyłączony: brak sekcji, stary zapis bez pola, wartość inna niż jawne true', () => {
      expect(parseUstawieniaCyfrowe(null).znakWodny).toBe(false)
      expect(parseUstawieniaCyfrowe({ cyfrowe: { wlaczone: true, wlaczoneOd: '2026-11-01T10:00:00.000Z', waznoscDni: 7, limitPobran: 3 } }).znakWodny).toBe(false)
      expect(parseUstawieniaCyfrowe({ cyfrowe: { znakWodny: 'true' } }).znakWodny).toBe(false)
      expect(parseUstawieniaCyfrowe({ cyfrowe: { znakWodny: 1 } }).znakWodny).toBe(false)
      expect(parseUstawieniaCyfrowe({ cyfrowe: { znakWodny: true } }).znakWodny).toBe(true)
    })

    it('znak nie zależy od włączenia modułu (moduł wyłączony nie gasi ustawienia znaku)', () => {
      expect(parseUstawieniaCyfrowe({ cyfrowe: { wlaczone: false, znakWodny: true } })).toMatchObject({ wlaczone: false, znakWodny: true })
    })

    it('walidacja formularza: pole wyboru jak flaga modułu', () => {
      for (const v of [true, 'on', 'true', '1']) {
        const r = walidujUstawieniaCyfrowe({ znakWodny: v })
        expect(r.ok && r.wartosc.znakWodny).toBe(true)
      }
      for (const v of [undefined, false, '', 'off', '0', 'tak']) {
        const r = walidujUstawieniaCyfrowe({ znakWodny: v })
        expect(r.ok && r.wartosc.znakWodny).toBe(false)
      }
    })

    it('zapis i odczyt: pole w sekcji, pozostałe sekcje bez zmian, wyłączenie zapisuje false', async () => {
      pamiec = { faktury: { program: 'ksef' }, cyfrowe: { wlaczone: true, wlaczoneOd: '2026-11-01T10:00:00.000Z', waznoscDni: 30, limitPobran: 5 } }
      const tx = {} as Prisma.TransactionClient
      const po = await zapiszUstawieniaCyfrowe(tx, 'org', { wlaczone: true, waznoscDni: 30, limitPobran: 5, znakWodny: true })
      expect(po).toMatchObject({ znakWodny: true, wlaczoneOd: new Date('2026-11-01T10:00:00.000Z') })
      expect(pamiec['faktury']).toEqual({ program: 'ksef' })
      expect(parseUstawieniaCyfrowe(pamiec)).toMatchObject({ wlaczone: true, znakWodny: true })
      await zapiszUstawieniaCyfrowe(tx, 'org', { wlaczone: true, waznoscDni: 30, limitPobran: 5, znakWodny: false })
      expect((pamiec['cyfrowe'] as Prisma.JsonObject)['znakWodny']).toBe(false)
      expect(parseUstawieniaCyfrowe(pamiec).znakWodny).toBe(false)
    })
  })
})
