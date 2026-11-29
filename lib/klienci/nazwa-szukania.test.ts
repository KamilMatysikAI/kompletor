import { describe, expect, it } from 'vitest'
import { NAZWA_MAX, nazwaDoSzukania, normalizujDoSzukania, slowaFrazy } from './nazwa-szukania'
import { PUSTY_REKORD, type RekordKlienta } from './rekord'

const rekord = (z: Partial<RekordKlienta>): RekordKlienta => ({ ...PUSTY_REKORD, problemy: [], ...z })

describe('normalizujDoSzukania', () => {
  it('małe litery, bez polskich znaków, kropki i apostrofy znikają, reszta znaków to odstęp', () => {
    expect(normalizujDoSzukania('Łucja ŻÓŁTOWSKA-Nowak')).toBe('lucja zoltowska nowak')
    expect(normalizujDoSzukania('P.H.U. „Gęś” Sp. z o.o.')).toBe('phu ges sp z oo')
    expect(normalizujDoSzukania("O'Neill & Müller")).toBe('oneill muller')
    expect(normalizujDoSzukania('  ')).toBe('')
    expect(normalizujDoSzukania(null)).toBe('')
  })

  it('wynik nie ma znaków specjalnych LIKE', () => {
    expect(normalizujDoSzukania('50%_rabat\\x')).toBe('50 rabat x')
  })
})

describe('nazwaDoSzukania', () => {
  it('imię i nazwisko nabywcy i odbiorcy, firmy, bez powtórzeń; bez adresu, kontaktu, NIP-u i uwag', () => {
    const k = rekord({
      nabywca: { imieNazwisko: 'Zofia Przykładowa', firma: 'Kwiaciarnia Wzorcowa' },
      dostawa: { imieNazwisko: 'Zofia Przykładowa', firma: 'Kwiaciarnia Wzorcowa', ulica: 'Kwiatowa', numerDomu: '1', numerLokalu: null, kodPocztowy: '00-001', miasto: 'Testowo', kraj: 'PL' },
      faktura: { nazwa: 'Hurtownia Testowa', nip: '5260001246', ulica: 'Kwiatowa', kodPocztowy: '00-001', miasto: 'Testowo', kraj: 'PL' },
      telefon: '500100200',
      email: 'zofia@example.test',
      uwagiKlienta: 'po 16',
      login: 'zofia_login',
    })
    expect(nazwaDoSzukania(k)).toBe('zofia przykladowa | kwiaciarnia wzorcowa | hurtownia testowa')
  })

  it('rekord bez nazw = pusty tekst; długie nazwy ucięte do NAZWA_MAX', () => {
    expect(nazwaDoSzukania(PUSTY_REKORD)).toBe('')
    const d = nazwaDoSzukania(rekord({ nabywca: { imieNazwisko: 'a'.repeat(300), firma: 'b'.repeat(300) } }))
    expect(d.length).toBeLessThanOrEqual(NAZWA_MAX)
  })
})

describe('slowaFrazy', () => {
  it('słowa znormalizowane, bez powtórzeń; potrzebna litera i słowo od 3 znaków', () => {
    expect(slowaFrazy('Zofia  zofia PRZYKŁADOWA')).toEqual(['zofia', 'przykladowa'])
    expect(slowaFrazy('jan k')).toEqual(['jan', 'k'])
    expect(slowaFrazy('ab cd')).toEqual([])
    expect(slowaFrazy('600 700 800')).toEqual([])
    expect(slowaFrazy('%%%')).toEqual([])
  })
})
