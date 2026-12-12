import { describe, expect, it } from 'vitest'
import type { PreparedParcel } from '../adaptery/kontrakt'
import { buildCreateCommandPayload } from './zlecenie-allegro'

const paczka: PreparedParcel = { courierCode: null, gabaryt: 'ALLEGRO_A', sideXCm: 8, sideYCm: 25, sideZCm: 25, weightKg: 1, codAmount: null, pickupPoint: null, problems: [] }
const propozycja = { sender: {}, receiver: {}, referenceNumber: 'stara', cashOnDelivery: { amount: '100.00', currency: 'PLN', iban: 'stare-konto' } }
const opcje = { commandId: '00000000-0000-4000-8000-000000000001', labelFormat: 'PDF' as const }
const input = (p: PreparedParcel = paczka, o: Parameters<typeof buildCreateCommandPayload>[2] = opcje) => buildCreateCommandPayload(p, propozycja, o).input as Record<string, unknown>

describe('kartony w komendzie Allegro', () => {
  it('osobne paczki i jedna kwota pobrania z głównej paczki, rachunek z konfiguracji', () => {
    const wynik = input({ ...paczka, codAmount: 100 }, { ...opcje, kontoPobran: 'PL11 1111 1111 1111 1111 1111 1111', additionalParcels: [{ ...paczka, weightKg: 2, codAmount: 50 }] })
    expect(wynik.packages).toEqual([expect.objectContaining({ weight: { value: 1, unit: 'KILOGRAMS' } }), expect.objectContaining({ weight: { value: 2, unit: 'KILOGRAMS' } })])
    expect(wynik.cashOnDelivery).toEqual({ amount: '100.00', currency: 'PLN', iban: 'PL11111111111111111111111111' })
    expect(JSON.stringify(wynik.packages)).not.toContain('cashOnDelivery')
  })

  it('opłacona: bez pobrania i bez wymagania konta, usuwa dane z propozycji', () => {
    expect(input(paczka, { ...opcje, kontoPobran: 'błędne' })).not.toHaveProperty('cashOnDelivery')
    expect(input()).not.toHaveProperty('referenceNumber')
  })

  it.each([undefined, '', '123'])('COD nie użyje rachunku propozycji przy config=%s', (kontoPobran) => {
    expect(() => input({ ...paczka, codAmount: 100 }, { ...opcje, kontoPobran })).toThrow(/kontoPobran/)
  })

  it('numer Kompletora i źródłowy w obu polach, najwyżej 20 znaków na każdej etykiecie', () => {
    const wynik = input(paczka, { ...opcje, kompletorNo: 123, orderNumber: 'ŹRÓDŁO-123456789012345', additionalParcels: [paczka] })
    expect(wynik.referenceNumber).toBe('K123 / ŹRÓDŁO-123456')
    expect(wynik.packages).toEqual([expect.objectContaining({ textOnLabel: wynik.referenceNumber }), expect.objectContaining({ textOnLabel: wynik.referenceNumber })])
  })

  it.each([
    [{ ...paczka, weightKg: 30.001 }, /Paczka 2.*30 kg/],
    [{ ...paczka, weightKg: Number.NaN }, /Paczka 2.*wagi/],
    [{ ...paczka, sideXCm: Number.POSITIVE_INFINITY }, /Paczka 2.*wymiarem/],
    [{ ...paczka, problems: [{ kod: 'waga', poziom: 'BLAD', tekst: 'błąd' }] }, /Paczka 2.*waga/],
    [{ ...paczka, problems: [{ kod: 'uwaga', poziom: 'OSTRZEZENIE', tekst: 'uwaga' }] }, /Paczka 2.*uwaga/],
  ] as const)('drugi karton walidowany niezależnie: %j', (dodatkowa, blad) => {
    expect(() => input(paczka, { ...opcje, additionalParcels: [dodatkowa as PreparedParcel] })).toThrow(blad)
  })

  it('30 kg na każdy karton przechodzi, 11 kartonów jest odrzucane', () => {
    expect(input({ ...paczka, weightKg: 30 }, { ...opcje, additionalParcels: [{ ...paczka, weightKg: 30 }] }).packages).toHaveLength(2)
    expect(() => input(paczka, { ...opcje, additionalParcels: Array.from({ length: 10 }, () => paczka) })).toThrow(/10 paczek/)
  })
})
