import { describe, expect, it } from 'vitest'
import { API, AUTH, deliveryProposal, FAKE_CLIENT_ID, FAKE_CLIENT_SECRET, FakeAllegroZapis, UA } from '@/tests/allegro-zapis-atrapa'
import { defaultOption } from '@/tests/allegro-wysylam-atrapa'
import { ALLEGRO_SECRETS } from './allegro'
import { AllegroWysylamZapisAdapter, ALLEGRO_WYSYLAM_ZAPIS_KEY, commandIdUtworzenia } from './allegro-wysylam-zapis'
import { defaultRegistry } from './domyslne'
import type { ShipmentCreateRequest } from './kontrakt'
import { PII_SENTINELS } from './suita-kontraktowa'

const METODA = 'Allegro Wysyłka z Polski do Czech - Odbiór w Punkcie Packeta'
const ORDER = '29a8e3c0-7f1b-11ef-9d6f-0d1c5b7a1e01'
const REF = 'b3c1d9a2-1111-5222-8333-444455556666'
const NOW = new Date('2026-11-06T10:00:00.000Z')
function przygotuj(config: Record<string, unknown> = {}) {
  const fake = new FakeAllegroZapis()
  fake.base.clock = () => NOW.getTime()
  const body = deliveryProposal(ORDER, [defaultOption({ destinationCountry: 'CZ', limits: { dimensions: { length: 50, width: 40, height: 30 }, weight: 10, cashOnDelivery: { amount: '5000.00', currency: 'CZK' } } })])
  const input = body.suggestedInput as Record<string, unknown>
  input.receiver = { ...input.receiver as object, countryCode: 'CZ', point: 'CZ123' }
  input.cashOnDelivery = { amount: '59.90', currency: 'CZK' }
  fake.wys.proposals.set(ORDER, body)
  const pair = fake.base.issuePair()
  const adapter = defaultRegistry().create(ALLEGRO_WYSYLAM_ZAPIS_KEY, {
    integration: { organizationId: 'org', kind: 'carrier', id: 'ALLEGRO/test', name: 'Allegro', channel: 'ALLEGRO', channelAccountId: 'test' },
    rawConfig: { apiUrl: API, authUrl: AUTH, userAgent: UA, zapisWlaczony: true, kontoPobran: '00000000000000000000000000', ...config },
    rawSecrets: { [ALLEGRO_SECRETS.clientId]: FAKE_CLIENT_ID, [ALLEGRO_SECRETS.clientSecret]: FAKE_CLIENT_SECRET, [ALLEGRO_SECRETS.access]: pair.access, [ALLEGRO_SECRETS.refresh]: pair.refresh, [ALLEGRO_SECRETS.expiresAt]: new Date(NOW.getTime() + 600 * 60_000).toISOString() },
    fetch: fake.fetch, now: () => NOW, http: { retry: { attempts: 1, baseDelayMs: 0 }, minIntervalMs: 0, pollDelayMs: 0 }, persistSecrets: async () => {},
  })
  if (!(adapter instanceof AllegroWysylamZapisAdapter)) throw new Error('Zły adapter')
  const req: ShipmentCreateRequest = {
    orderExternalId: ORDER, carrier: 'ALLEGRO', metodaDostawy: METODA, punktOdbioru: 'CZ123', waluta: 'CZK', wartoscZamowienia: 59.9,
    recipient: { imieNazwisko: PII_SENTINELS[0]!, firma: null, ulica: PII_SENTINELS[3]!, numerDomu: '1', numerLokalu: null, kodPocztowy: '11000', miasto: 'Testowo', kraj: 'CZ', telefon: '+420777123456', email: PII_SENTINELS[1]! },
    parcel: { profilPaczkiId: 'mala', courierCode: null, gabaryt: 'ALLEGRO_A', sideXCm: 8, sideYCm: 25, sideZCm: 25, weightKg: 0.6, codAmount: 59.9, pickupPoint: null, problems: [] },
  }
  return { fake, adapter, req }
}

describe('profil Allegro: Packeta z pobraniem zgodnie z KOMP-9', () => {
  it('wysyła zapisane wymiary, walutę i kwotę bez zastępowania metody', async () => {
    const { fake, adapter, req } = przygotuj()
    expect((await adapter.createShipment(req, REF)).kind).toBe('OK')
    const input = fake.createCommands.get(commandIdUtworzenia(REF, 1))!.input
    expect(input.packages).toEqual([{ type: 'PACKAGE', length: { value: 25, unit: 'CENTIMETER' }, width: { value: 25, unit: 'CENTIMETER' }, height: { value: 8, unit: 'CENTIMETER' }, weight: { value: 0.6, unit: 'KILOGRAMS' } }])
    expect(input.cashOnDelivery).toEqual({ amount: '59.90', currency: 'CZK', iban: 'PL00000000000000000000000000' })
    expect(input).not.toHaveProperty('deliveryMethodId')
  })
  it('obraca profil do limitów pól Allegro bez zmniejszania boków', async () => {
    const { fake, adapter, req } = przygotuj()
    fake.wys.proposals.get(ORDER)!.deliveryOptions = [defaultOption({ destinationCountry: 'CZ', limits: { dimensions: { length: 50, width: 40, height: 20 }, weight: 10, cashOnDelivery: { amount: '5000.00', currency: 'CZK' } } })]
    req.parcel.sideXCm = 25
    req.parcel.sideZCm = 8
    expect((await adapter.createShipment(req, REF)).kind).toBe('OK')
    const input = fake.createCommands.get(commandIdUtworzenia(REF, 1))!.input
    expect(input.packages).toEqual([{ type: 'PACKAGE', length: { value: 25, unit: 'CENTIMETER' }, width: { value: 25, unit: 'CENTIMETER' }, height: { value: 8, unit: 'CENTIMETER' }, weight: { value: 0.6, unit: 'KILOGRAMS' } }])
  })
  it('zachowuje e-mail kupującego z propozycji, gdy karta ma inny adres', async () => {
    const { fake, adapter, req } = przygotuj()
    expect((await adapter.createShipment({ ...req, recipient: { ...req.recipient, email: 'zmieniony@example.test' } }, REF)).kind).toBe('OK')
    const input = fake.createCommands.get(commandIdUtworzenia(REF, 1))!.input
    expect(input.receiver).toMatchObject({ email: PII_SENTINELS[1] })
  })
  it('odmawia bez e-maila kupującego potrzebnego do wyboru usługi', async () => {
    const { fake, adapter, req } = przygotuj()
    const body = fake.wys.proposals.get(ORDER)!
    const input = body.suggestedInput as Record<string, unknown>
    input.receiver = { ...input.receiver as object, email: null }
    expect((await adapter.createShipment(req, REF)).kind).toBe('TRWALY')
    expect(fake.createCommands.size).toBe(0)
  })
  it('przy konflikcie punktu nie wysyła komendy', async () => {
    const { fake, adapter, req } = przygotuj()
    expect((await adapter.createShipment({ ...req, punktOdbioru: 'CZ124' }, REF)).kind).toBe('TRWALY')
    expect(fake.createCommands.size).toBe(0)
  })
})


describe('profil Allegro: tylko potwierdzone darmowe ubezpieczenie', () => {
  it.each(['PLN', 'EUR', 'CZK', 'HUF'])('ubezpieczenie i pobranie w %s, bez przeliczania kwot', async (waluta) => {
    const { fake, adapter, req } = przygotuj({ bezplatneUbezpieczenie: `${METODA}:${waluta}:1000` })
    req.waluta = waluta
    const body = fake.wys.proposals.get(ORDER)!
    const input = body.suggestedInput as Record<string, unknown>
    input.insurance = { amount: '50.00', currency: waluta }
    input.cashOnDelivery = { amount: '59.90', currency: waluta }
    body.deliveryOptions = [defaultOption({ destinationCountry: 'CZ', limits: { dimensions: { length: 50, width: 40, height: 30 }, weight: 10, cashOnDelivery: { amount: '5000.00', currency: waluta }, insurance: { amount: '5000.00', currency: waluta } } })]
    expect((await adapter.createShipment(req, REF)).kind).toBe('OK')
    const wyslane = fake.createCommands.get(commandIdUtworzenia(REF, 1))!.input
    expect(wyslane.insurance).toEqual({ amount: '59.90', currency: waluta })
    expect(wyslane.cashOnDelivery).toEqual({ amount: '59.90', currency: waluta, iban: 'PL00000000000000000000000000' })
  })

  it.each([undefined, { amount: '100.00', currency: 'CZK' }])('przy braku zgodnej propozycji %j bierze wartość zamówienia z kosztami dostawy', async (propozycja) => {
    const { fake, adapter, req } = przygotuj({ bezplatneUbezpieczenie: `${METODA}:CZK:1000` })
    const body = fake.wys.proposals.get(ORDER)!
    const input = body.suggestedInput as Record<string, unknown>
    input.insurance = propozycja
    body.deliveryOptions = [defaultOption({ destinationCountry: 'CZ', limits: { dimensions: { length: 50, width: 40, height: 30 }, weight: 10, cashOnDelivery: { amount: '5000.00', currency: 'CZK' }, insurance: { amount: '5000.00', currency: 'CZK' } } })]
    expect((await adapter.createShipment(req, REF)).kind).toBe('OK')
    expect(fake.createCommands.get(commandIdUtworzenia(REF, 1))!.input.insurance).toEqual({ amount: '59.90', currency: 'CZK' })
  })

  it('przedpłata: korzysta ze zgodnej kwoty propozycji bez kosztów dostawy', async () => {
    const { fake, adapter, req } = przygotuj({ bezplatneUbezpieczenie: `${METODA}:CZK:50` })
    req.parcel.codAmount = null
    const body = fake.wys.proposals.get(ORDER)!
    const input = body.suggestedInput as Record<string, unknown>
    input.cashOnDelivery = null
    input.insurance = { amount: '50.00', currency: 'CZK' }
    body.deliveryOptions = [defaultOption({ destinationCountry: 'CZ', limits: { dimensions: { length: 50, width: 40, height: 30 }, weight: 10, insurance: { amount: '5000.00', currency: 'CZK' } } })]
    expect((await adapter.createShipment(req, REF)).kind).toBe('OK')
    expect(fake.createCommands.get(commandIdUtworzenia(REF, 1))!.input.insurance).toEqual({ amount: '50.00', currency: 'CZK' })
  })

  it('inna waluta propozycji: nadaje bez deklarowania ubezpieczenia', async () => {
    const { fake, adapter, req } = przygotuj({ bezplatneUbezpieczenie: `${METODA}:CZK:1000` })
    const body = fake.wys.proposals.get(ORDER)!
    const input = body.suggestedInput as Record<string, unknown>
    input.insurance = { amount: '50.00', currency: 'PLN' }
    body.deliveryOptions = [defaultOption({ destinationCountry: 'CZ', limits: { dimensions: { length: 50, width: 40, height: 30 }, weight: 10, cashOnDelivery: { amount: '5000.00', currency: 'CZK' }, insurance: { amount: '5000.00', currency: 'CZK' } } })]
    expect((await adapter.createShipment(req, REF)).kind).toBe('OK')
    expect(fake.createCommands.get(commandIdUtworzenia(REF, 1))!.input).not.toHaveProperty('insurance')
  })

  it.each([
    ['brak potwierdzonego limitu', '', '5000.00', 'CZK', 59.9],
    ['limit dla innej usługi', 'inna:CZK:1000', '5000.00', 'CZK', 59.9],
    ['inna waluta darmowego limitu', `${METODA}:PLN:1000`, '5000.00', 'CZK', 59.9],
    ['przekroczony darmowy limit', `${METODA}:CZK:40`, '5000.00', 'CZK', 59.9],
    ['przekroczony limit API', `${METODA}:CZK:1000`, '40.00', 'CZK', 59.9],
    ['brak limitu API', `${METODA}:CZK:1000`, null, 'CZK', 59.9],
    ['inna waluta API', `${METODA}:CZK:1000`, '5000.00', 'PLN', 59.9],
    ['brak wartości zamówienia', `${METODA}:CZK:1000`, '5000.00', 'CZK', undefined],
  ])('%s: usuwa propozycję i nadaje bez opcjonalnego ubezpieczenia', async (_opis, config, limit, walutaLimitu, wartosc) => {
    const { fake, adapter, req } = przygotuj({ bezplatneUbezpieczenie: config })
    req.wartoscZamowienia = wartosc as number | undefined
    const body = fake.wys.proposals.get(ORDER)!
    const input = body.suggestedInput as Record<string, unknown>
    delete input.deliveryMethodId
    input.insurance = { amount: '50.00', currency: 'CZK' }
    body.deliveryOptions = [defaultOption({ destinationCountry: 'CZ', limits: { dimensions: { length: 50, width: 40, height: 30 }, weight: 10, cashOnDelivery: { amount: '5000.00', currency: 'CZK' }, insurance: limit === null ? null : { amount: limit, currency: walutaLimitu } } })]
    expect((await adapter.createShipment(req, REF)).kind).toBe('OK')
    expect(fake.createCommands.get(commandIdUtworzenia(REF, 1))!.input).not.toHaveProperty('insurance')
  })
})
