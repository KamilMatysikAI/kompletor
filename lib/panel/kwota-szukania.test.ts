// kwota na liście zamówień: parser wpisanej kwoty, warunek wyszukiwania (dodatkowy OR) i filtr „Kwota od – do”.
import { describe, expect, it } from 'vitest'
import { groszeZ, kwotaDoPola, kwotaZAdresu, warunekKwotyZFrazy, warunekZakresuKwot } from './kwota-szukania'

describe('groszeZ', () => {
  it('przecinek, kropka, „zł”, spacje', () => {
    expect(groszeZ('201,62')).toEqual({ grosze: 20162, zGroszami: true })
    expect(groszeZ('201.62')).toEqual({ grosze: 20162, zGroszami: true })
    expect(groszeZ('201,62 zł')).toEqual({ grosze: 20162, zGroszami: true })
    expect(groszeZ('201,62zł')).toEqual({ grosze: 20162, zGroszami: true })
    expect(groszeZ('  201,62 PLN ')).toEqual({ grosze: 20162, zGroszami: true })
    expect(groszeZ('201,62 zl')).toEqual({ grosze: 20162, zGroszami: true })
    expect(groszeZ('1 201,62')).toEqual({ grosze: 120162, zGroszami: true })
    expect(groszeZ('1 201,62 zł')).toEqual({ grosze: 120162, zGroszami: true })
    // separator tysięcy skopiowany z wyciągu: twarda spacja i wąska twarda spacja
    expect(groszeZ('1 201,62')).toEqual({ grosze: 120162, zGroszami: true })
    expect(groszeZ('1 201,62')).toEqual({ grosze: 120162, zGroszami: true })
    expect(groszeZ('201,5')).toEqual({ grosze: 20150, zGroszami: true })
    expect(groszeZ('201')).toEqual({ grosze: 20100, zGroszami: false })
    expect(groszeZ('201 zł')).toEqual({ grosze: 20100, zGroszami: false })
    expect(groszeZ('0,99')).toEqual({ grosze: 99, zGroszami: true })
    expect(groszeZ('0')).toEqual({ grosze: 0, zGroszami: false })
  })
  it('liczby ujemne, śmieci i za długie liczby to nie kwota', () => {
    for (const s of ['', '   ', '-201,62', '−5', 'abc', '201,623', '20 1,62', '201,62 eur', 'zł', '1e3', '201,', ',62', '12 34', '123456789', '600 123 456', 'SD 48213', '201..62', '1.201,62'])
      expect(groszeZ(s), s).toBeNull()
  })
})

describe('warunekKwotyZFrazy (wyszukiwarka)', () => {
  it('kwota z groszami: dokładnie ta kwota', () => {
    expect(warunekKwotyZFrazy('201,62 zł')).toEqual({ totalGross: { equals: '201.62' } })
    expect(warunekKwotyZFrazy('201.62')).toEqual({ totalGross: { equals: '201.62' } })
  })
  it('kwota bez groszy: cały złoty (201,00–201,99)', () => {
    expect(warunekKwotyZFrazy('201')).toEqual({ totalGross: { gte: '201.00', lt: '202.00' } })
  })
  it('fraza, która nie jest kwotą, nie daje warunku (numer, telefon, tekst)', () => {
    expect(warunekKwotyZFrazy('SD 48213')).toBeNull()
    expect(warunekKwotyZFrazy('600123456')).toBeNull()
    expect(warunekKwotyZFrazy('kubek')).toBeNull()
    expect(warunekKwotyZFrazy('-10')).toBeNull()
  })
})

describe('filtr „Kwota od – do”', () => {
  it('wartość z adresu normalizowana do zapisu z kropką, śmieci odrzucone', () => {
    expect(kwotaZAdresu('201,62')).toBe('201.62')
    expect(kwotaZAdresu('50')).toBe('50.00')
    expect(kwotaZAdresu('1 000 zł')).toBe('1000.00')
    expect(kwotaZAdresu('-5')).toBeUndefined()
    expect(kwotaZAdresu('DROP')).toBeUndefined()
    expect(kwotaZAdresu(undefined)).toBeUndefined()
  })
  it('pole pokazuje kwotę po polsku', () => {
    expect(kwotaDoPola('201.62')).toBe('201,62')
    expect(kwotaDoPola(undefined)).toBe('')
  })
  it('zakres włącznie; sama dolna albo sama górna granica', () => {
    expect(warunekZakresuKwot('100.00', '201.62')).toEqual({ totalGross: { gte: '100.00', lte: '201.62' } })
    expect(warunekZakresuKwot('100.00', undefined)).toEqual({ totalGross: { gte: '100.00' } })
    expect(warunekZakresuKwot(undefined, '50.00')).toEqual({ totalGross: { lte: '50.00' } })
    expect(warunekZakresuKwot(undefined, undefined)).toBeNull()
  })
  it('od > do: granice zamienione miejscami (nie pusta lista)', () => {
    expect(warunekZakresuKwot('300.00', '100.00')).toEqual({ totalGross: { gte: '100.00', lte: '300.00' } })
  })
})
