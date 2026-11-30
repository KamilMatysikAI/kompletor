// Pola konfiguracji typu `json` (dane nadawcy, kody przewoźników): zapis jako obiekt, odczyt obu postaci
// (obiekt i dawny tekst JSON), zły JSON zachowuje się jak przed zmianą.
import { describe, expect, it } from 'vitest'
import { configZFormularza, polaUstawien } from '../kanaly/konta'
import { tekstPola } from '../pomocniki/json'
import { ALLEGRO_ZAPIS_MANIFEST, kodyPrzewoznikowAllegro } from './allegro-zapis'
import { DPD_ZAPIS_MANIFEST } from './dpd'
import { carrierCodesOf, MIRAKL_EMPIK_ZAPIS_MANIFEST } from './mirakl-empik'
import { validateAccountConfig } from './rejestr'

const DPD_WYMAGANE = { payerFid: '1495' }
const EMPIK_WYMAGANE = { baseUrl: 'https://empik.example/api' }
const NADAWCA = { name: 'Firma Testowa', address: 'Testowa 1', city: 'Miasto', postalCode: '00-001', phone: '500000000' }

describe('pole json w konfiguracji konta', () => {
  it('manifesty: nadawca i kody przewoźników to pola json', () => {
    expect(DPD_ZAPIS_MANIFEST.config.find((f) => f.key === 'nadawca')?.type).toBe('json')
    expect(ALLEGRO_ZAPIS_MANIFEST.config.find((f) => f.key === 'kodyPrzewoznikow')?.type).toBe('json')
    expect(MIRAKL_EMPIK_ZAPIS_MANIFEST.config.find((f) => f.key === 'kodyPrzewoznikow')?.type).toBe('json')
  })

  it('obiekt przechodzi jako obiekt, dawny tekst JSON zamienia się na ten sam obiekt', () => {
    const zObiektu = validateAccountConfig(DPD_ZAPIS_MANIFEST, { ...DPD_WYMAGANE, nadawca: NADAWCA })
    const zTekstu = validateAccountConfig(DPD_ZAPIS_MANIFEST, { ...DPD_WYMAGANE, nadawca: JSON.stringify(NADAWCA) })
    expect(zObiektu.problems).toEqual([])
    expect(zTekstu.problems).toEqual([])
    expect(zObiektu.config['nadawca']).toEqual(NADAWCA)
    expect(zTekstu.config['nadawca']).toEqual(NADAWCA)
  })

  it('zły JSON zostaje tekstem (parser pola traktuje go jak brak, jak przed zmianą)', () => {
    const r = validateAccountConfig(MIRAKL_EMPIK_ZAPIS_MANIFEST, { ...EMPIK_WYMAGANE, kodyPrzewoznikow: '{zły json}' })
    expect(r.problems).toEqual([])
    expect(r.config['kodyPrzewoznikow']).toBe('{zły json}')
    expect(carrierCodesOf(r.config['kodyPrzewoznikow'])).toEqual({})
  })

  it('tekst spoza wzorca pola nadal odrzucony; obiekt sprawdzany tym samym wzorcem po zapisie JSON', () => {
    expect(validateAccountConfig(MIRAKL_EMPIK_ZAPIS_MANIFEST, { ...EMPIK_WYMAGANE, kodyPrzewoznikow: 'DPD=dpd' }).problems).toEqual(['ustawienie kodyPrzewoznikow ma zły format'])
    const duzy = Object.fromEntries(Array.from({ length: 80 }, (_, i) => [`K${i}`, 'kod-przewoznika']))
    expect(validateAccountConfig(MIRAKL_EMPIK_ZAPIS_MANIFEST, { ...EMPIK_WYMAGANE, kodyPrzewoznikow: duzy }).problems).toEqual(['ustawienie kodyPrzewoznikow ma zły format'])
  })

  it('kody przewoźników czytane z obiektu i z dawnego tekstu tak samo', () => {
    const kody = { DPD: 'dpd', NIEZNANY: 'a', DPD_EMPIK: 'x y' }
    expect(carrierCodesOf(kody)).toEqual({ DPD: 'dpd' })
    expect(carrierCodesOf(JSON.stringify(kody))).toEqual({ DPD: 'dpd' })
    const allegro = { DPD: 'DPD', INPOST_KURIER: 'INPOST', ZLY: 'małe litery' }
    expect(kodyPrzewoznikowAllegro(allegro)).toEqual({ DPD: 'DPD', INPOST_KURIER: 'INPOST' })
    expect(kodyPrzewoznikowAllegro(JSON.stringify(allegro))).toEqual({ DPD: 'DPD', INPOST_KURIER: 'INPOST' })
    expect(kodyPrzewoznikowAllegro('nie json')).toEqual({})
    expect(kodyPrzewoznikowAllegro(undefined)).toEqual({})
  })

  it('karta konta: tekst JSON z formularza zapisuje się jako obiekt, a formularz pokazuje go jako JSON', () => {
    const pola = polaUstawien(MIRAKL_EMPIK_ZAPIS_MANIFEST)
    expect(pola.some((f) => f.key === 'kodyPrzewoznikow')).toBe(true)
    const zapis = configZFormularza(MIRAKL_EMPIK_ZAPIS_MANIFEST, { ...EMPIK_WYMAGANE, kodyPrzewoznikow: '{"DPD":"dpd"}' }, {}, { nieznany: 'zostaje' })
    expect(zapis['kodyPrzewoznikow']).toEqual({ DPD: 'dpd' })
    expect(zapis['nieznany']).toBe('zostaje')
    expect(tekstPola(zapis['kodyPrzewoznikow'])).toBe('{"DPD":"dpd"}')
    // dawny wiersz z tekstem pokazuje się bez zmian
    expect(tekstPola('{"DPD":"dpd"}')).toBe('{"DPD":"dpd"}')
  })
})
