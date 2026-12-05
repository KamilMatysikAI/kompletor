import { describe, expect, it } from 'vitest'
import { dataKrotka, stanDostarczenia, type WierszDostarczenia } from './stan'

const now = new Date('2026-12-04T10:00:00Z')
const wiersz = (z: Partial<WierszDostarczenia> = {}): WierszDostarczenia => ({
  expiresAt: new Date('2027-01-03T10:00:00Z'),
  maxDownloads: 5,
  downloads: 1,
  sentAt: new Date('2026-12-04T09:00:00Z'),
  revokedAt: null,
  ...z,
})

describe('stan dostarczenia słowami', () => {
  it('wysłany: data wysłania, pobrania i termin (rok tylko przy innym roku)', () => {
    const s = stanDostarczenia(wiersz(), now, 'ODEBRANE')
    expect(s).toMatchObject({ rodzaj: 'wyslany', ton: 'sukces', wyslijPonownie: true, przedluz: true })
    expect(s.tekst).toBe('Link wysłany 04.12, pobrano 1 z 5, ważny do 03.01.2027')
    expect(stanDostarczenia(wiersz({ expiresAt: new Date('2026-12-30T10:00:00Z') }), now, 'ODEBRANE').tekst).toBe('Link wysłany 04.12, pobrano 1 z 5, ważny do 30.12')
  })

  it('czeka na wysyłkę: z powodem albo z informacją o kilku minutach', () => {
    expect(stanDostarczenia(wiersz({ sentAt: null }), now, 'DO_REALIZACJI')).toMatchObject({
      rodzaj: 'czeka',
      ton: 'info',
      tekst: 'Link czeka na wysyłkę: mail wyjdzie w ciągu kilku minut',
      wyslijPonownie: false,
      przedluz: true,
    })
    const z = stanDostarczenia(wiersz({ sentAt: null }), now, 'DO_REALIZACJI', 'poczta firmy jest wyłączona')
    expect(z).toMatchObject({ rodzaj: 'czeka', ton: 'ostrzezenie', tekst: 'Link czeka na wysyłkę: poczta firmy jest wyłączona', wyslijPonownie: false })
  })

  it('czeka, a poczta się poddała (np. brak adresu e-mail): błąd i „Wyślij ponownie”, bo mail sam nie wyjdzie', () => {
    const s = stanDostarczenia(wiersz({ sentAt: null }), now, 'DO_REALIZACJI', 'Plik niedostarczony: brak adresu e-mail w danych klienta', true)
    // przedłużenie zostawiłoby ten sam link i tę samą zamkniętą wysyłkę: tylko nowy link
    expect(s).toMatchObject({ rodzaj: 'czeka', ton: 'blad', wyslijPonownie: true, przedluz: false, tekst: 'Link czeka na wysyłkę: Plik niedostarczony: brak adresu e-mail w danych klienta' })
  })

  it('wygasły: termin minął (także dokładnie teraz), oba przyciski', () => {
    const s = stanDostarczenia(wiersz({ expiresAt: new Date('2026-12-01T10:00:00Z') }), now, 'ODEBRANE')
    expect(s).toMatchObject({ rodzaj: 'wygasl', ton: 'ostrzezenie', tekst: 'Link wygasł 01.12, pobrano 1 z 5', wyslijPonownie: true, przedluz: true })
    expect(stanDostarczenia(wiersz({ expiresAt: now }), now, 'ODEBRANE').rodzaj).toBe('wygasl')
  })

  it('wygasły, zanim mail wyszedł: tylko „Wyślij ponownie” (przedłużenie nie wyśle maila)', () => {
    const s = stanDostarczenia(wiersz({ sentAt: null, downloads: 0, expiresAt: new Date('2026-12-01T10:00:00Z') }), now, 'DO_REALIZACJI', 'cokolwiek', false)
    expect(s).toEqual({ rodzaj: 'wygasl', ton: 'blad', tekst: 'Link wygasł 01.12 przed wysyłką maila: wyślij nowy link', wyslijPonownie: true, przedluz: false })
  })

  it('limit pobrań wykorzystany: tylko nowy link (przedłużenie nie dodaje pobrań)', () => {
    const s = stanDostarczenia(wiersz({ downloads: 5 }), now, 'ODEBRANE')
    expect(s).toMatchObject({ rodzaj: 'limit', ton: 'ostrzezenie', wyslijPonownie: true, przedluz: false })
    expect(s.tekst).toBe('Limit pobrań wykorzystany (5 z 5), ważny do 03.01.2027')
  })

  it('unieważniony: anulowane zamówienie ma pierwszeństwo przed terminem i limitem, bez przycisków', () => {
    const s = stanDostarczenia(wiersz({ revokedAt: new Date('2026-12-03T10:00:00Z'), downloads: 5, expiresAt: new Date('2026-12-01T00:00:00Z') }), now, 'ANULOWANE')
    expect(s).toEqual({ rodzaj: 'uniewazniony', ton: 'neutralny', tekst: 'Link unieważniony (zamówienie anulowane)', wyslijPonownie: false, przedluz: false })
    // zamówienie anulowane, zanim system zdążył unieważnić wiersz: ten sam stan
    expect(stanDostarczenia(wiersz(), now, 'ANULOWANE').rodzaj).toBe('uniewazniony')
  })

  it('unieważniony przy zamówieniu, które nie jest anulowane (przywrócone): tylko „Wyślij ponownie”', () => {
    const s = stanDostarczenia(wiersz({ revokedAt: new Date('2026-12-03T10:00:00Z') }), now, 'DO_REALIZACJI')
    expect(s).toEqual({ rodzaj: 'uniewazniony', ton: 'ostrzezenie', tekst: 'Link unieważniony 03.12, zamówienie nie jest anulowane: wyślij nowy link', wyslijPonownie: true, przedluz: false })
  })

  it('data w strefie Polski (późny wieczór UTC to już następny dzień)', () => {
    expect(dataKrotka(new Date('2026-12-04T23:30:00Z'), now)).toBe('05.12')
  })
})
