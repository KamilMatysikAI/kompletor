import { describe, expect, it } from 'vitest'
import { ostrzezenieWymiaru, stanDatyNaEtykiecie, sztukZPola, wymiarMm } from './pliki-druku-karta'

describe('karta produktu: pliki do druku (widok)', () => {
  it('wymiar strony po polsku, brak liczby = null', () => {
    expect(wymiarMm(76, 50.8)).toBe('76 × 50,8 mm')
    expect(wymiarMm(null, 51)).toBeNull()
  })
  it('ostrzeżenie tylko przy różnicy ponad 1 mm na którymkolwiek boku', () => {
    const r = { nazwa: 'Etykieta', szerMm: 76, wysMm: 51 }
    expect(ostrzezenieWymiaru(r, { szerMm: 77, wysMm: 50 })).toBeNull()
    expect(ostrzezenieWymiaru(r, { szerMm: 76, wysMm: 52.5 })).toContain('przewiduje 76 × 51 mm')
    expect(ostrzezenieWymiaru({ ...r, szerMm: null }, { szerMm: 10, wysMm: 10 })).toBeNull()
    expect(ostrzezenieWymiaru(r, { szerMm: null, wysMm: null })).toBeNull()
  })
  it('sztuki: całkowite 1–500', () => {
    expect(sztukZPola('3')).toBe(3)
    expect(sztukZPola(' 500 ')).toBe(500)
    for (const z of ['0', '501', '2.5', '-1', '', 'abc']) expect(sztukZPola(z)).toBeNull()
  })
})

describe('karta produktu: data na etykiecie z szablonu', () => {
  // 15.12.2026 23:30 w Polsce = 22:30 UTC
  const now = new Date('2026-12-15T22:30:00Z')
  it('data przed dziś = minęła, dziś i do 29 dni = blisko, dalej = brak ostrzeżenia', () => {
    expect(stanDatyNaEtykiecie('14.12.2026', now)).toBe('minela')
    expect(stanDatyNaEtykiecie('15.12.2026', now)).toBe('blisko')
    expect(stanDatyNaEtykiecie('13.01.2027', now)).toBe('blisko')
    expect(stanDatyNaEtykiecie('14.01.2027', now)).toBeNull()
    expect(stanDatyNaEtykiecie('30.06.2027', now)).toBeNull()
  })
  it('dzień liczony w strefie Polski, nie UTC', () => {
    // 16.12 00:30 w Polsce = 15.12 23:30 UTC: 15.12 już minęła
    expect(stanDatyNaEtykiecie('15.12.2026', new Date('2026-12-15T23:30:00Z'))).toBe('minela')
  })
  it('brak albo nieczytelna data = brak ostrzeżenia', () => {
    expect(stanDatyNaEtykiecie(null, now)).toBeNull()
    expect(stanDatyNaEtykiecie('2027-06-30', now)).toBeNull()
  })
  it('data miesięczna mm.rrrr mija z końcem miesiąca', () => {
    expect(stanDatyNaEtykiecie('11.2026', now)).toBe('minela')
    expect(stanDatyNaEtykiecie('12.2026', now)).toBe('blisko')
    expect(stanDatyNaEtykiecie('01.2027', now)).toBeNull() // 31.01.2027 = 47 dni od 15.12
    expect(stanDatyNaEtykiecie('04.2027', now)).toBeNull()
    expect(stanDatyNaEtykiecie('12.2026', new Date('2026-12-31T23:30:00Z'))).toBe('minela') // 01.01 00:30 w Polsce
    expect(stanDatyNaEtykiecie('13.2027', now)).toBeNull()
  })
})
