import { describe, expect, it } from 'vitest'
import { defaultOption, deliveryProposal } from '../../tests/allegro-wysylam-atrapa'
import { sprawdzLimityPackety, sprawdzPropozycjeProfilu } from './allegro-profil'
import type { PreparedParcel } from '../adaptery/kontrakt'

const paczka: PreparedParcel = { courierCode: null, gabaryt: 'ALLEGRO_A', sideXCm: 8, sideYCm: 25, sideZCm: 25, weightKg: 0.6, codAmount: 59.9, pickupPoint: null, problems: [], profilPaczkiId: 'mala' }
const zamowienie = { orderId: 'checkout-form', metoda: 'Allegro Wysyłka z Polski do Czech - Odbiór w Punkcie Packeta', kraj: 'CZ', punkt: 'CZ123', waluta: 'CZK' }
function propozycja() {
  const body = deliveryProposal('checkout-form', [defaultOption({ deliveryType: 'PUDO', paymentType: 'POSTPAID', destinationCountry: 'CZ', limits: { dimensions: { length: 50, width: 40, height: 30 }, weight: 10, cashOnDelivery: { amount: '5000.00', currency: 'CZK' } } })])
  const input = body.suggestedInput as Record<string, unknown>
  input.receiver = { countryCode: 'CZ', point: 'CZ123' }
  input.cashOnDelivery = { amount: '59.90', currency: 'CZK' }
  return body
}

describe('profil paczki: zgodność propozycji Allegro z zamówieniem (KOMP-9)', () => {
  it('akceptuje usługę Packeta PL–CZ z zgodnym pobraniem i wymiarami', () => {
    expect(sprawdzPropozycjeProfilu(propozycja(), paczka, zamowienie)).toEqual({ ok: true, wymiary: { length: 25, width: 25, height: 8 } })
  })
  it('akceptuje krajową usługę Allegro ORLEN Paczka bez pobrania', () => {
    const body = deliveryProposal('checkout-form', [defaultOption({ deliveryType: 'PUDO' })])
    const input = body.suggestedInput as Record<string, unknown>
    input.cashOnDelivery = null
    expect(sprawdzPropozycjeProfilu(body, { ...paczka, codAmount: null }, { orderId: 'checkout-form', metoda: 'Allegro ORLEN Paczka', kraj: 'PL', punkt: 'WAW01A' })).toEqual({ ok: true, wymiary: { length: 25, width: 25, height: 8 } })
  })
  it('zatrzymuje brak metody, inny punkt lub kraj', () => {
    for (const z of [{ ...zamowienie, metoda: null }, { ...zamowienie, punkt: 'CZ124' }, { ...zamowienie, kraj: 'PL' }]) {
      expect(sprawdzPropozycjeProfilu(propozycja(), paczka, z)).toMatchObject({ ok: false })
    }
  })
  it('zatrzymuje brak punktu przy dostawie do punktu', () => {
    const body = propozycja()
    ;(body.suggestedInput as Record<string, unknown>).receiver = { countryCode: 'CZ' }
    expect(sprawdzPropozycjeProfilu(body, paczka, { ...zamowienie, punkt: null })).toEqual({ ok: false, blad: expect.stringContaining('Brak punktu') })
  })
  it('respektuje niższy limit API i akceptuje równoważne propozycje', () => {
    expect(sprawdzPropozycjeProfilu(propozycja(), { ...paczka, sideZCm: 51 }, zamowienie)).toEqual({ ok: false, blad: expect.stringContaining('limit') })
    const body = propozycja()
    ;(body.deliveryOptions as unknown[]).push((body.deliveryOptions as unknown[])[0])
    expect(sprawdzPropozycjeProfilu(body, paczka, zamowienie)).toMatchObject({ ok: true })
  })
})

describe('limity Packety z Polski do Czech', () => {
  it('punkt przyjmuje karton 120 cm i sumę 150 cm, a odrzuca każdy przekroczony limit', () => {
    const graniczna = { ...paczka, sideXCm: 10, sideYCm: 20, sideZCm: 120, weightKg: 15 }
    expect(sprawdzLimityPackety(graniczna, 'punkt', [])).toMatchObject({ ok: true })
    for (const p of [{ ...graniczna, sideZCm: 121, sideYCm: 19 }, { ...graniczna, sideYCm: 21 }, { ...graniczna, weightKg: 15.001 }]) {
      expect(sprawdzLimityPackety(p, 'punkt', [])).toMatchObject({ ok: false })
    }
  })

  it('automat akceptuje karton obrócony do skrytki 35 × 45 × 60 cm', () => {
    const graniczna = { ...paczka, sideXCm: 60, sideYCm: 45, sideZCm: 35, weightKg: 15 }
    expect(sprawdzLimityPackety(graniczna, 'automat', [])).toEqual({ ok: true, wymiary: { length: 60, width: 45, height: 35 } })
    expect(sprawdzLimityPackety({ ...graniczna, sideZCm: 36 }, 'automat', [])).toMatchObject({ ok: false })
  })

  it('respektuje częściowy limit wymiarów konkretnej usługi z API', () => {
    const opcje = [defaultOption({ limits: { dimensions: { height: 7 } } })]
    expect(sprawdzLimityPackety(paczka, 'punkt', opcje)).toMatchObject({ ok: false })
    expect(sprawdzLimityPackety({ ...paczka, sideXCm: 7 }, 'punkt', opcje)).toMatchObject({ ok: true })
  })
})
