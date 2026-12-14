import { describe, expect, it } from 'vitest'
import { configZFormularza, KontoError } from '../kanaly/konta'
import { fakeManifest } from './falszywy'
import { POLE_ZAMOWIENIA_OD, problemPunktuCiecia, punktCieciaKonta, ZAMOWIENIA_OD, zamowieniaOdKonta } from './punkt-ciecia-konta'
import { validateAccountConfig } from './rejestr'
import type { AdapterManifest } from './kontrakt'

describe('punkt cięcia konta (zamowieniaOd)', () => {
  it('czyta datę z godziną i strefą; brak, sama data, zły typ albo śmieci = brak punktu cięcia', () => {
    expect(zamowieniaOdKonta({ [ZAMOWIENIA_OD]: '2026-12-11T08:00:00+01:00' })?.toISOString()).toBe('2026-12-11T07:00:00.000Z')
    expect(zamowieniaOdKonta({ [ZAMOWIENIA_OD]: ' 2026-12-11T07:00Z ' })?.toISOString()).toBe('2026-12-11T07:00:00.000Z')
    for (const v of [undefined, '', '2026-12-11', '2026-12-11T08:00', 'jutro', 1765436400000, null]) expect(zamowieniaOdKonta({ [ZAMOWIENIA_OD]: v })).toBeNull()
    expect(zamowieniaOdKonta(undefined)).toBeNull()
    expect(zamowieniaOdKonta({ [ZAMOWIENIA_OD]: '2026-13-45T99:00:00Z' })).toBeNull()
  })

  it('pole manifestu: opcjonalne, formularz przepuszcza tylko datę z godziną i strefą', () => {
    const m = { config: [POLE_ZAMOWIENIA_OD] } as unknown as AdapterManifest
    expect(validateAccountConfig(m, {}).problems).toEqual([])
    expect(validateAccountConfig(m, { [ZAMOWIENIA_OD]: '2026-12-11T08:00:00+01:00' })).toEqual({ config: { [ZAMOWIENIA_OD]: '2026-12-11T08:00:00+01:00' }, problems: [] })
    expect(validateAccountConfig(m, { [ZAMOWIENIA_OD]: '2026-12-11' }).problems).toEqual([`ustawienie ${ZAMOWIENIA_OD} ma zły format`])
  })

  const NOW = new Date('2026-12-10T10:00:00Z')
  const m = { config: [POLE_ZAMOWIENIA_OD] }

  it('zapis ustawień: punkt dalej niż godzina od teraz odrzucony czytelnym zdaniem; do godziny w przód i przeszłość przechodzą', () => {
    expect(problemPunktuCiecia({ [ZAMOWIENIA_OD]: '2027-12-10T10:00:00Z' }, NOW)).toContain('jest w przyszłości')
    expect(problemPunktuCiecia({ [ZAMOWIENIA_OD]: '2026-12-10T11:00:01Z' }, NOW)).not.toBeNull()
    expect(problemPunktuCiecia({ [ZAMOWIENIA_OD]: '2026-12-10T11:00:00Z' }, NOW)).toBeNull()
    expect(problemPunktuCiecia({ [ZAMOWIENIA_OD]: '2026-12-01T08:00:00+01:00' }, NOW)).toBeNull()
    expect(problemPunktuCiecia({}, NOW)).toBeNull()
    // formularz konta (dodanie i zmiana): ten sam warunek, komunikat z prośbą o sprawdzenie roku i strefy
    const fm = fakeManifest('WOO', 'fake.v1', { punktCiecia: true })
    expect(() => configZFormularza(fm, { [ZAMOWIENIA_OD]: '2027-12-10T10:00:00Z' }, {}, {}, NOW)).toThrow(KontoError)
    expect(() => configZFormularza(fm, { [ZAMOWIENIA_OD]: '2027-12-10T10:00:00Z' }, {}, {}, NOW)).toThrow(/strefę czasową/)
    expect(configZFormularza(fm, { [ZAMOWIENIA_OD]: '2026-12-10T10:30:00Z' }, {}, {}, NOW)[ZAMOWIENIA_OD]).toBe('2026-12-10T10:30:00Z')
    // manifest bez pola: wartość spoza manifestu nie jest walidowana ani zapisywana z formularza
    expect(configZFormularza(fakeManifest('WOO'), { [ZAMOWIENIA_OD]: '2027-12-10T10:00:00Z' }, {}, {}, NOW)[ZAMOWIENIA_OD]).toBeUndefined()
  })

  it('host: punkt tylko z manifestem deklarującym pole; data w przyszłości nie jest stosowana, tylko zgłaszana', () => {
    const przeszlosc = { [ZAMOWIENIA_OD]: '2026-12-10T09:00:00Z' }
    expect(punktCieciaKonta(m, przeszlosc, NOW)).toEqual({ od: new Date('2026-12-10T09:00:00Z'), wPrzyszlosci: null })
    expect(punktCieciaKonta({ config: [] }, przeszlosc, NOW)).toEqual({ od: null, wPrzyszlosci: null })
    expect(punktCieciaKonta(null, przeszlosc, NOW)).toEqual({ od: null, wPrzyszlosci: null })
    expect(punktCieciaKonta(m, { [ZAMOWIENIA_OD]: '2026-12-10T11:00:01Z' }, NOW)).toEqual({ od: null, wPrzyszlosci: new Date('2026-12-10T11:00:01Z') })
    // punkt w najbliższej godzinie (formularz go przyjmuje) działa od razu: zamówienia sprzed niego nie wchodzą
    expect(punktCieciaKonta(m, { [ZAMOWIENIA_OD]: '2026-12-10T10:30:00Z' }, NOW)).toEqual({ od: new Date('2026-12-10T10:30:00Z'), wPrzyszlosci: null })
    expect(punktCieciaKonta(m, { [ZAMOWIENIA_OD]: '2026-12-10T10:00:00Z' }, NOW).od).toEqual(NOW)
    expect(punktCieciaKonta(m, {}, NOW)).toEqual({ od: null, wPrzyszlosci: null })
  })
})
