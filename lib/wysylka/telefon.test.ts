// wspólny odczyt telefonu dla przewoźników (prefiks kraju dla Wysyłam z Allegro, 9 cyfr dla InPost ShipX).
import { describe, expect, it } from 'vitest'
import { KOD_PROBLEMU_TELEFONU, ocenaTelefonu, odczytajTelefon, problemTelefonu, telefonBezPrefiksu, telefonZPrefiksem, wymogTelefonu } from './telefon'

describe('telefonZPrefiksem', () => {
  it('numer polski w różnych zapisach → +48 i 9 cyfr', () => {
    for (const t of ['600 100 200', '600-100-200', '600100200', '+48600100200', '+48 600 100 200', '0048600100200', '0048 600-100-200', '48600100200', '(+48) 600.100.200', ' 600 100 200 '])
      expect(telefonZPrefiksem(t), t).toBe('+48600100200')
  })

  it('numer zagraniczny z „+” albo „00” zostaje ze swoim prefiksem', () => {
    expect(telefonZPrefiksem('+49 151 12345678')).toBe('+4915112345678')
    expect(telefonZPrefiksem('0049 151 12345678')).toBe('+4915112345678')
    expect(telefonZPrefiksem('+420 601 123 456')).toBe('+420601123456')
    expect(odczytajTelefon('+49 151 12345678')).toEqual({ prefiks: null, krajowyPL: null, miedzynarodowy: '+4915112345678' })
  })

  it('śmieci, pusty, za krótki, za długi, numer zagraniczny bez prefiksu = null (bez zgadywania)', () => {
    for (const t of ['', '   ', 'brak', 'tel. 600100200', '600 1OO 200', '60010020', '6001002001', '+48 600 100 20', '+48 600 100 2000', '0600100200', '015112345678', '4915112345678', '+0600100200', '+1234567', '+1234567890123456', '++48600100200', '600100200 wew. 12'])
      expect(telefonZPrefiksem(t), t).toBeNull()
    expect(telefonZPrefiksem(null)).toBeNull()
    expect(telefonZPrefiksem(undefined)).toBeNull()
  })

  it('numer polski: krajowy do ShipX', () => {
    expect(odczytajTelefon('+48 600 100 200')).toEqual({ prefiks: '48', krajowyPL: '600100200', miedzynarodowy: '+48600100200' })
    expect(odczytajTelefon('+48 060 010 020')).toBeNull()
  })

  it('+48 tylko dla kraju PL albo bez kraju; inny kraj bez prefiksu = null', () => {
    expect(odczytajTelefon('601123456', { krajDomyslny: 'CZ' })).toBeNull()
    expect(telefonZPrefiksem('601 123 456', { krajDomyslny: 'cz' })).toBeNull()
    expect(telefonZPrefiksem('48601123456', { krajDomyslny: 'DE' })).toBeNull()
    expect(telefonZPrefiksem('601123456', { krajDomyslny: 'PL' })).toBe('+48601123456')
    expect(telefonZPrefiksem('601123456', { krajDomyslny: ' pl ' })).toBe('+48601123456')
    expect(telefonZPrefiksem('601123456', { krajDomyslny: null })).toBe('+48601123456')
    expect(telefonZPrefiksem('601123456')).toBe('+48601123456')
    expect(telefonZPrefiksem('+420 601 123 456', { krajDomyslny: 'CZ' })).toBe('+420601123456')
    expect(telefonZPrefiksem('00420601123456', { krajDomyslny: 'CZ' })).toBe('+420601123456')
  })

  it('komunikat bez wartości numeru, z przykładem formatu', () => {
    const m = telefonBezPrefiksu('odbiorcy')
    expect(m).toContain('telefon odbiorcy')
    expect(m).toContain('+48')
  })
})

describe('telefon wymagany przed nadaniem', () => {
  const DOWOLNY = { format: 'DOWOLNY' } as const
  const PL = { format: 'PL' } as const

  it('sam prefiks kraju albo pusty = BRAK', () => {
    for (const t of ['+48', ' +48 ', '0048', '+', '', '   ', '+48 ', '(+48)'])
      expect(ocenaTelefonu(t, 'PL', DOWOLNY), t).toBe('BRAK')
    expect(ocenaTelefonu(null, 'PL', DOWOLNY)).toBe('BRAK')
    expect(ocenaTelefonu(undefined, null, PL)).toBe('BRAK')
  })

  it('9 cyfr, ze spacjami, myślnikami i prefiksem = OK', () => {
    for (const t of ['600100200', '600 100 200', '600-100-200', '+48 600-100-200', '0048600100200'])
      for (const w of [DOWOLNY, PL]) expect(ocenaTelefonu(t, 'PL', w), t).toBe('OK')
  })

  it('niepełny albo nieczytelny = ZLY', () => {
    for (const t of ['60010020', '+48 600 100 20', 'brak', '48', '0600100200'])
      expect(ocenaTelefonu(t, 'PL', DOWOLNY), t).toBe('ZLY')
  })

  it('zagraniczny: z „+” przechodzi tam, gdzie wolno; moduł polski = NIE_PL', () => {
    expect(ocenaTelefonu('+49 151 12345678', 'DE', DOWOLNY)).toBe('OK')
    expect(ocenaTelefonu('+49 151 12345678', 'PL', PL)).toBe('NIE_PL')
    // bez prefiksu przy kraju innym niż PL nie zgadujemy +48
    expect(ocenaTelefonu('601123456', 'CZ', DOWOLNY)).toBe('ZLY')
  })

  it('mapa wymagań: rodzina z klucza adaptera', () => {
    expect(wymogTelefonu('basecourier.zapis.v1')).toMatchObject({ format: 'DOWOLNY' })
    expect(wymogTelefonu('basecourier.v1')).toMatchObject({ format: 'DOWOLNY' })
    expect(wymogTelefonu('inpost.shipx.zapis.v1')).toMatchObject({ format: 'PL' })
    expect(wymogTelefonu('orlenpaczka.zapis.v1')).toMatchObject({ format: 'PL' })
    expect(wymogTelefonu('pocztapolska.enadawca.zapis.v1')).toMatchObject({ format: 'PL' })
    for (const k of ['dpd.services.zapis.v1', 'gls.ade.zapis.v1', 'allegro.wysylam.zapis.v1', null, undefined, '']) expect(wymogTelefonu(k), String(k)).toBeNull()
  })

  it('problem BLAD z nazwą usługi i drogą poprawy, bez numeru', () => {
    const p = problemTelefonu('basecourier.zapis.v1', 'Paczkomaty', { telefon: '+48', kraj: 'PL' })
    expect(p).toEqual({ kod: KOD_PROBLEMU_TELEFONU, poziom: 'BLAD', tekst: expect.stringContaining('Brak numeru telefonu klienta (wymagany dla Paczkomaty przez Base Courier)') })
    expect(p!.tekst).toContain('Popraw adres albo punkt odbioru przed nadaniem')
    const zly = problemTelefonu('inpost.shipx.zapis.v1', 'InPost kurier', { telefon: '511 22 3', kraj: 'PL' })
    expect(zly!.tekst).toMatch(/niepełny albo nieczytelny/)
    expect(zly!.tekst).not.toContain('511 22 3')
    expect(zly!.tekst).toContain('wymagany dla InPost kurier,')
    expect(problemTelefonu('orlenpaczka.zapis.v1', 'Orlen Paczka', { telefon: '+49 151 12345678', kraj: 'PL' })!.tekst).toMatch(/^Numer telefonu klienta nie jest polskim numerem.*Orlen Paczka go wymaga/)
    expect(problemTelefonu('basecourier.zapis.v1', 'Paczkomaty', { telefon: '600 100 200', kraj: 'PL' })).toBeNull()
    expect(problemTelefonu('dpd.services.zapis.v1', 'DPD', { telefon: '+48', kraj: 'PL' })).toBeNull()
    expect(problemTelefonu('basecourier.zapis.v1', 'Paczkomaty', null)).toBeNull()
  })

  it('DPD za granicą: podany telefon bez prefiksu kraju = BLAD z podpowiedzią (+49…); pusty i poprawny przechodzą; w kraju bez zmian', () => {
    const p = problemTelefonu('dpd.services.zapis.v1', 'DPD', { telefon: '170 9876 5432', kraj: 'de' })!
    expect(p).toMatchObject({ kod: KOD_PROBLEMU_TELEFONU, poziom: 'BLAD' })
    expect(p.tekst).toContain('z „+” i prefiksem kraju (np. +49')
    expect(p.tekst).not.toContain('9876')
    expect(problemTelefonu('dpd.services.zapis.v1', 'DPD', { telefon: '600100200', kraj: 'CZ' })).toMatchObject({ poziom: 'BLAD' })
    for (const telefon of [null, '', '+49', '+49 151 2345 6789', '0049 151 2345 6789', '+48 600 100 200']) expect(problemTelefonu('dpd.services.zapis.v1', 'DPD', { telefon, kraj: 'DE' })).toBeNull()
    for (const kraj of [null, '', 'PL', 'pl']) expect(problemTelefonu('dpd.services.zapis.v1', 'DPD', { telefon: '600 100 20', kraj })).toBeNull()
  })
})
