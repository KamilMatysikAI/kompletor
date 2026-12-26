import { describe, expect, it } from 'vitest'
import { jestEtykietowaKolorowa, jestTermiczna, MAKS_KOPII, MAKS_KOPII_PLIK, parsujZlecenia, porownajRole, TYPY_ZLECEN, WERSJA_AGENTA } from '../src/kontrakt.js'

const dobre = { id: 'Z-1', typ: 'etykieta', format: 'zpl', rola: 'TERMICZNA_1', plikUrl: '/api/druk/pliki/Z-1', kopie: 1 }

describe('kontrakt: odpowiedź GET /api/druk/zlecenia', () => {
  it('przyjmuje poprawne zlecenie (z opcjonalnym czasem utworzenia) i odrzuca nadmiarowe pola', () => {
    const w = parsujZlecenia({ zlecenia: [{ ...dobre, utworzono: '2026-10-25T08:00:00Z', klient: 'Jan Testowy' }] })
    expect(w.bledne).toEqual([])
    expect(w.poprawne).toEqual([{ ...dobre, utworzono: '2026-10-25T08:00:00Z' }])
  })

  it('bez tablicy zlecenia → wyjątek (cała odpowiedź do odrzucenia)', () => {
    expect(() => parsujZlecenia({})).toThrow(/zlecenia/)
    expect(() => parsujZlecenia(null)).toThrow()
  })

  it('każde złe pole opisane po polsku, zlecenie z poprawnym id wraca jako błędne z id', () => {
    const w = parsujZlecenia({
      zlecenia: [{ id: 'Z-2', typ: 'faktura', format: 'docx', rola: 'TERMICZNA_123', plikUrl: '', kopie: 0 }],
    })
    expect(w.poprawne).toEqual([])
    expect(w.bledne).toHaveLength(1)
    expect(w.bledne[0]!.id).toBe('Z-2')
    for (const fragment of ['nieznany typ', 'nieznany format', 'nieznana rola', 'brak adresu pliku', 'liczba kopii'])
      expect(w.bledne[0]!.powod).toContain(fragment)
  })

  it('limit kopii i liczby całkowite', () => {
    const kopie = (k: unknown) => parsujZlecenia({ zlecenia: [{ ...dobre, kopie: k }] }).poprawne.length
    expect(kopie(MAKS_KOPII)).toBe(1)
    expect(kopie(MAKS_KOPII + 1)).toBe(0)
    expect(kopie(1.5)).toBe(0)
    expect(kopie('2')).toBe(0)
  })

  it('id tylko z bezpiecznych znaków (idzie do URL i nazwy pliku)', () => {
    const w = parsujZlecenia({ zlecenia: [{ ...dobre, id: '..\\..\\windows' }, { ...dobre, id: 'a/b' }, 'tekst'] })
    expect(w.poprawne).toEqual([])
    expect(w.bledne.map((b) => b.id)).toEqual([undefined, undefined, undefined])
  })

  it('duplikat id w jednej odpowiedzi drukuje się raz', () => {
    expect(parsujZlecenia({ zlecenia: [dobre, dobre] }).poprawne).toHaveLength(1)
  })

  it('ZPL na A4 odrzucony; PDF na termicznej dozwolony', () => {
    expect(parsujZlecenia({ zlecenia: [{ ...dobre, rola: 'A4' }] }).bledne[0]).toMatchObject({ id: 'Z-1', rola: 'A4' })
    expect(parsujZlecenia({ zlecenia: [{ ...dobre, format: 'pdf' }] }).poprawne).toHaveLength(1)
  })
})

describe('role według wzoru', () => {
  const z = (rola: string, format = 'pdf') => ({ id: `Z-${rola}-${format}`, typ: 'etykieta', format, rola, plikUrl: '/p', kopie: 1 })
  it('TERMICZNA_4 i A4_2 są poprawne; ZPL tylko na termiczną (także nie na A4_2)', () => {
    const w = parsujZlecenia({ zlecenia: [z('TERMICZNA_4', 'zpl'), z('A4_2'), z('A4_2', 'zpl'), z('TERMICZNA_100')] })
    expect(w.poprawne.map((x) => x.id)).toEqual(['Z-TERMICZNA_4-zpl', 'Z-A4_2-pdf'])
    expect(w.bledne.find((b) => b.id === 'Z-A4_2-zpl')?.powod).toMatch(/ZPL nie może iść na drukarkę nietermiczną A4_2/)
    expect(w.bledne.find((b) => b.id === 'Z-TERMICZNA_100-pdf')?.powod).toMatch(/nieznana rola/)
  })
  it('wersja agenta 0.3.0', () => {
    expect(WERSJA_AGENTA).toBe('0.3.0')
  })
})

describe('etykiety kolorowe: rola ETYKIETY_n i typ plik', () => {
  const plik = (z: Record<string, unknown> = {}) => ({ id: 'P-1', typ: 'plik', format: 'pdf', rola: 'ETYKIETY_1', plikUrl: '/p', kopie: 1, ...z })
  const przechodzi = (z: Record<string, unknown>) => parsujZlecenia({ zlecenia: [z] }).poprawne.length === 1

  it('plik na ETYKIETY_1 z 200 kopiami przechodzi; limit pliku 500', () => {
    expect(MAKS_KOPII_PLIK).toBe(500)
    expect(parsujZlecenia({ zlecenia: [plik({ kopie: 200 })] }).poprawne).toEqual([plik({ kopie: 200 })])
    expect(przechodzi(plik({ kopie: MAKS_KOPII_PLIK }))).toBe(true)
    const w = parsujZlecenia({ zlecenia: [plik({ kopie: 501 })] })
    expect(w.poprawne).toEqual([])
    expect(w.bledne[0]).toMatchObject({ id: 'P-1', rola: 'ETYKIETY_1', powod: expect.stringMatching(/od 1 do 500/) })
  })

  it('pozostałe typy dalej do 20 kopii, także na ETYKIETY_1', () => {
    expect(przechodzi({ ...dobre, typ: 'karta', format: 'pdf', rola: 'A4', kopie: 21 })).toBe(false)
    expect(przechodzi({ ...dobre, format: 'pdf', rola: 'ETYKIETY_1', kopie: 21 })).toBe(false)
    expect(parsujZlecenia({ zlecenia: [{ ...dobre, kopie: 21 }] }).bledne[0]!.powod).toMatch(/od 1 do 20/)
  })

  it('plik tylko jako PDF, na każdej rodzinie ról', () => {
    for (const rola of ['A4', 'A4_2', 'TERMICZNA_1', 'ETYKIETY_1', 'ETYKIETY_12']) expect(przechodzi(plik({ rola })), rola).toBe(true)
    const w = parsujZlecenia({ zlecenia: [plik({ format: 'zpl', rola: 'TERMICZNA_1' })] })
    expect(w.bledne[0]!.powod).toMatch(/plik.*tylko PDF/)
  })

  it('ZPL na ETYKIETY_1 odrzucony (drukarka kolorowa nie zna ZPL); rola spoza wzoru odrzucona', () => {
    const w = parsujZlecenia({ zlecenia: [{ ...dobre, rola: 'ETYKIETY_1' }] })
    expect(w.poprawne).toEqual([])
    expect(w.bledne[0]!.powod).toMatch(/ZPL nie może iść na drukarkę nietermiczną ETYKIETY_1/)
    for (const zla of ['ETYKIETY', 'ETYKIETY_', 'ETYKIETY_100', 'etykiety_1'])
      expect(parsujZlecenia({ zlecenia: [plik({ rola: zla })] }).bledne[0]!.powod, zla).toMatch(/nieznana rola/)
  })

  it('drukarka etykiet kolorowych przyjmuje wyłącznie typ plik; karta, lista, spis i etykieta na ETYKIETY_n odrzucone', () => {
    for (const typ of ['karta', 'lista', 'spis', 'etykieta']) {
      const w = parsujZlecenia({ zlecenia: [{ ...dobre, typ, format: 'pdf', rola: 'ETYKIETY_2' }] })
      expect(w.poprawne, typ).toEqual([])
      expect(w.bledne[0], typ).toMatchObject({ id: 'Z-1', rola: 'ETYKIETY_2', powod: expect.stringMatching(/etykiet kolorowych drukuje tylko pliki produktów/) })
    }
    expect(przechodzi(plik({ rola: 'ETYKIETY_2' }))).toBe(true)
  })

  it('kolejność ról: A4…, termiczne, etykiety kolorowe; ETYKIETY_* to nie termiczna', () => {
    const role = ['ETYKIETY_2', 'TERMICZNA_2', 'A4_2', 'ETYKIETY_1', 'A4', 'TERMICZNA_1', 'ETYKIETY_10']
    expect([...role].sort(porownajRole)).toEqual(['A4', 'A4_2', 'TERMICZNA_1', 'TERMICZNA_2', 'ETYKIETY_1', 'ETYKIETY_2', 'ETYKIETY_10'])
    expect(jestEtykietowaKolorowa('ETYKIETY_1')).toBe(true)
    expect(jestEtykietowaKolorowa('TERMICZNA_1')).toBe(false)
    expect(jestEtykietowaKolorowa('A4')).toBe(false)
    expect(jestTermiczna('ETYKIETY_1')).toBe(false)
    expect(TYPY_ZLECEN).toContain('plik')
  })
})
