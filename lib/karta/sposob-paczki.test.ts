// Sposób wysyłki nowej paczki z pól formularza karty (przedrostek pozycji albo podziału), bez bazy.
import { describe, expect, it } from 'vitest'
import { poleDosylki, sposobZPol } from './sposob-paczki'

const z = (pola: Record<string, string>) => (n: string) => pola[n] ?? null

describe('sposobZPol', () => {
  it('pusty wybór = jak w zamówieniu (null)', () => {
    expect(sposobZPol(z({}), 'paczka_')).toBeNull()
    expect(sposobZPol(z({ paczka_sposob: '  ' }), 'paczka_')).toBeNull()
  })
  it('klucz spoza wzoru: odmowa bez wartości', () => {
    expect(sposobZPol(z({ paczka_sposob: 'dpd; drop' }), 'paczka_')).toEqual({ blad: expect.stringMatching(/z listy/) })
  })
  it('odbiór osobisty i Wysyłam z Allegro: bez danych odbiorcy', () => {
    expect(sposobZPol(z({ paczka_sposob: 'OSOBISTY:BRAK', paczka_ulica: 'x' }), 'paczka_')).toEqual({ klucz: 'OSOBISTY:BRAK', dostawa: null, zrodloPunktu: 'FORMULARZ' })
    expect(sposobZPol(z({ paczka_sposob: 'ALLEGRO:WYSYLAM_Z_ALLEGRO' }), 'paczka_')).toMatchObject({ dostawa: null })
  })
  it('kurier: adres z pól z przedrostkiem pozycji; zły kod pocztowy = komunikat poprawki', () => {
    const p = (k: Parameters<typeof poleDosylki>[1]) => poleDosylki('abc1', k)
    const ok = sposobZPol(z({ [p('sposob')]: 'DPD:DPD_BEZPOSREDNIO', [p('imie')]: 'Jan Testowy', [p('ulica')]: 'ul. Fikcyjna', [p('dom')]: '1', [p('kod')]: '00-001', [p('miasto')]: 'Testowo' }), 'dosylka_abc1_')
    expect(ok).toMatchObject({ klucz: 'DPD:DPD_BEZPOSREDNIO', dostawa: { imieNazwisko: 'Jan Testowy', ulica: 'ul. Fikcyjna', kodPocztowy: '00-001', punkt: null } })
    expect(sposobZPol(z({ [p('sposob')]: 'DPD:DPD_BEZPOSREDNIO', [p('imie')]: 'Jan Testowy', [p('ulica')]: 'ul. Fikcyjna', [p('kod')]: '001', [p('miasto')]: 'Testowo' }), 'dosylka_abc1_')).toEqual({ blad: expect.stringMatching(/Kod pocztowy/) })
  })
  it('paczkomat z wyszukiwarki: źródło punktu WYSZUKIWARKA', () => {
    expect(sposobZPol(z({ paczka_sposob: 'PACZKOMATY:INPOST_SHIPX', paczka_imie: 'Jan Testowy', paczka_punkt: 'TST01M', paczka_punkt_z_wyszukiwarki: 'tak' }), 'paczka_')).toMatchObject({ dostawa: { punkt: 'TST01M' }, zrodloPunktu: 'WYSZUKIWARKA' })
  })
})
