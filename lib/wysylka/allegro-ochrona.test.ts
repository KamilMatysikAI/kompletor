import { describe, expect, it } from 'vitest'
import type { ShipmentCreateRequest } from '../adaptery/kontrakt'
import { decyzjaOchrony } from './allegro-ochrona'
import { limitDarmowegoUbezpieczenia } from './ubezpieczenie'

const ORDER = 'checkout-form'
const METODA = 'Allegro International Odbiór w Punkcie Czechy, InPost'
const METODA_ID = '04f82d7f-84b9-4222-8ab8-a6c733f5e0bb'

function przygotuj(codAmount: number | null = null) {
  const req: ShipmentCreateRequest = {
    orderExternalId: ORDER, carrier: 'ALLEGRO', metodaDostawy: METODA, punktOdbioru: 'CZ123', waluta: 'CZK', wartoscZamowienia: 59.9,
    recipient: { imieNazwisko: null, firma: null, ulica: null, numerDomu: null, numerLokalu: null, kodPocztowy: null, miasto: null, kraj: 'CZ', telefon: null, email: null },
    parcel: { courierCode: null, gabaryt: 'ALLEGRO_A', sideXCm: 8, sideYCm: 25, sideZCm: 25, weightKg: 0.6, codAmount, pickupPoint: null, problems: [] },
  }
  const opcja = {
    packageType: 'PACKAGE', deliveryType: 'PUDO', paymentType: codAmount === null ? 'PREPAID' : 'POSTPAID', originCountry: 'PL', destinationCountry: 'CZ',
    limits: { cashOnDelivery: codAmount === null ? null : { amount: '1000.00', currency: 'CZK' }, insurance: { amount: '1000.00', currency: 'CZK' } },
  }
  const body = {
    orderId: ORDER,
    suggestedInput: {
      deliveryMethodId: METODA_ID,
      sender: { countryCode: 'PL' },
      receiver: { countryCode: 'CZ', point: 'CZ123' },
      cashOnDelivery: codAmount === null ? null : { amount: codAmount.toFixed(2), currency: 'CZK' },
      insurance: { amount: '50.00', currency: 'CZK' },
    },
    deliveryOptions: [opcja],
  }
  const config = { bezplatneUbezpieczenie: `${METODA}:CZK:60` }
  return { req, body, opcja, config }
}

describe('decyzja o ubezpieczeniu Wysyłam z Allegro', () => {
  it('wybiera limit właściwej usługi PACKAGE, kraju i rodzaju płatności', () => {
    const { req, body, opcja, config } = przygotuj(59.9)
    const limityKonkurencyjne = { ...opcja.limits, insurance: { amount: '2.00', currency: 'CZK' } }
    body.deliveryOptions.unshift(
      { ...opcja, packageType: 'DOX', limits: limityKonkurencyjne },
      { ...opcja, deliveryType: 'APM', limits: limityKonkurencyjne },
      { ...opcja, paymentType: 'PREPAID', limits: limityKonkurencyjne },
      { ...opcja, originCountry: 'SK', limits: limityKonkurencyjne },
      { ...opcja, destinationCountry: 'SK', limits: limityKonkurencyjne },
    )
    expect(decyzjaOchrony(req, body, config)).toEqual({ insurance: { amount: 59.9, currency: 'CZK' } })
    body.deliveryOptions.push({ ...opcja, limits: limityKonkurencyjne })
    expect(decyzjaOchrony(req, body, config)).toEqual({ insurance: null })
  })

  it('stosuje regułę po ID, również gdy wyłączono w niej ochronę', () => {
    const { req, body, config } = przygotuj()
    const wgNazwy = { metoda: METODA, waluta: 'CZK', limit: 500, przedplata: true, pobranie: true, waga: 'profil' }
    const wgId = { ...wgNazwy, metoda: METODA_ID, limit: 40 }
    const sprawdz = (reguly: unknown[]) => decyzjaOchrony(req, body, { ...config, regulyAllegro: JSON.stringify(reguly) })
    expect(sprawdz([wgId, wgNazwy])).toEqual({ insurance: null })
    expect(sprawdz([{ ...wgId, limit: 80, przedplata: false }, wgNazwy])).toEqual({ insurance: null })
    expect(sprawdz([wgNazwy])).toEqual({ insurance: { amount: 50, currency: 'CZK' } })
  })

  it.each(['Packeta', 'Zásilkovna', 'WEDO', 'WE|DO'])('wymaga darmowej ochrony dla usługi %s niezależnie od checkboxów', (metoda) => {
    const { req, body } = przygotuj()
    req.metodaDostawy = `Allegro Odbiór w Punkcie, ${metoda}`
    const regula = { metoda: METODA_ID, waluta: 'CZK', limit: 50, przedplata: false, pobranie: false, waga: 'rzeczywista' }
    expect(decyzjaOchrony(req, body, {})).toHaveProperty('blad')
    expect(decyzjaOchrony(req, body, { regulyAllegro: JSON.stringify([{ ...regula, limit: 0 }]) })).toHaveProperty('blad')
    expect(decyzjaOchrony(req, body, { regulyAllegro: JSON.stringify([regula]) })).toEqual({ insurance: { amount: 50, currency: 'CZK' } })
  })

  it('pomija ochronę opcjonalną bez kwoty towaru i przy rozbieżności pobrania', () => {
    const przedplata = przygotuj()
    delete przedplata.req.wartoscZamowienia
    expect(decyzjaOchrony(przedplata.req, przedplata.body, przedplata.config)).toEqual({ insurance: null })
    przedplata.req.wartoscZamowienia = 59.9
    przedplata.body.suggestedInput.insurance.amount = ''
    expect(decyzjaOchrony(przedplata.req, przedplata.body, przedplata.config)).toEqual({ insurance: null })
    const pobranie = przygotuj(59.9)
    pobranie.body.suggestedInput.cashOnDelivery!.amount = '50.00'
    expect(decyzjaOchrony(pobranie.req, pobranie.body, pobranie.config)).toEqual({ insurance: null })
  })
})

describe('starszy zapis darmowych limitów', () => {
  it('odczytuje dokładną nazwę z przecinkiem pomiędzy innymi usługami', () => {
    const limity = `Kurier:PLN:100, ${METODA}:CZK:59.90, Inna:CZK:1000`
    expect(limitDarmowegoUbezpieczenia(limity, METODA, 'CZK')).toBe(59.9)
    expect(limitDarmowegoUbezpieczenia(limity, 'InPost', 'CZK')).toBeNull()
    expect(limitDarmowegoUbezpieczenia(limity, 'Inna', 'CZK')).toBe(1000)
    expect(limitDarmowegoUbezpieczenia(`${limity}, ${METODA}:CZK:80`, METODA, 'CZK')).toBeNull()
  })
})
