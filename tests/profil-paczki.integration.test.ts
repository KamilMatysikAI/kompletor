import { afterAll, beforeEach, describe, expect, it } from 'vitest'
import { PII_SENTINELS } from '@/lib/adaptery/suita-kontraktowa'
import type { OrderRecipient } from '@/lib/adaptery/kontrakt'
import { rekordZOdbiorcy } from '@/lib/klienci/rekord'
import { zapiszRekordKlienta } from '@/lib/klienci/zapis'
import { ingestOrder } from '@/lib/rdzen/zamowienia'
import { bramkaNadania, utworzPrzesylke } from '@/lib/wysylka/nadanie'
import { zapiszProfilePaczek } from '@/lib/wysylka/profile-paczki-baza'
import { testDb, truncateAll } from './db'
import { INPOST_ORG, INPOST_SANDBOX, INPOST_TOKEN, inpostAtrapa } from './inpost-atrapa'
import { order, product, seedBase, T0 } from './rdzen-fixtures'

const db = testDb()
const env = { EKRANY_PRACA: '1', CUSTOMER_DATA_KEYS: `1:${'3'.repeat(64)}`, CUSTOMER_LOOKUP_KEY: 'c'.repeat(64), INPOST_TOKEN }
const odbiorca: OrderRecipient = {
  dostawa: { imieNazwisko: PII_SENTINELS[0]!, firma: null, ulica: PII_SENTINELS[3]!, numerDomu: '1', numerLokalu: null, kodPocztowy: '00-001', miasto: 'Testowo', kraj: 'PL', telefon: PII_SENTINELS[2]!, email: PII_SENTINELS[1]! },
  punktOdbioru: { kod: 'POZ08M', nazwa: null }, faktura: null, problemy: [],
}

afterAll(async () => { await db.$disconnect() })
beforeEach(async () => {
  await truncateAll(db)
  await seedBase(db)
  await db.carrierRule.updateMany({ where: { carrier: 'PACZKOMATY' }, data: { shippingModule: 'INPOST_SHIPX', adapterKey: 'inpost.shipx.zapis.v1', config: { baseUrl: INPOST_SANDBOX, organizationId: INPOST_ORG, zapisWlaczony: true } } })
  await db.channelConfig.updateMany({ where: { channel: 'WOO', channelAccountId: 'sd' }, data: { statusMode: 'PRACA' } })
  await zapiszProfilePaczek(db, [{ id: 'mala', nazwa: '25×25×8 cm', lengthCm: 25, widthCm: 25, heightCm: 8, weightG: 600 }], 'u')
})

async function zamowienie(metoda: string) {
  const pid = await product(db, 'PROFIL-25', 50)
  const r = await ingestOrder(db, order([{ productId: pid, qty: 1, unitPriceGross: 30 }], { deliveryMethod: metoda, paymentState: 'PAID' }), { now: T0 })
  await zapiszRekordKlienta(db, r.orderId!, rekordZOdbiorcy(odbiorca), { source: 'RECZNE', fetchedAt: T0, env })
  return r.orderId!
}

describe('profil paczki i nadanie ShipX według KOMP-9', () => {
  const kartony = [
    ['kart_a', 64, 38, 8, 5, 'small'],
    ['kart_b', 64, 38, 15, 10, 'medium'],
    ['kart_c', 64, 38, 31, 19, 'large'],
    ['kart_35_25_8', 35, 25, 8, 2, 'small'],
    ['kart_45_25_8', 45, 25, 8, 3, 'small'],
    ['kart_45_35_15', 45, 35, 15, 6, 'medium'],
  ] as const

  it.each(kartony)('przycisk %s wysyła właściwy gabaryt, wymiary i wagę gabarytową', async (kod, dl, szer, wys, kg, template) => {
    await zapiszProfilePaczek(db, kartony.map(([id, lengthCm, widthCm, heightCm]) => ({
      id, nazwa: id, lengthCm, widthCm, heightCm, wagaGabarytowa: true, weightG: 0,
    })), 'u')
    const orderId = await zamowienie('Paczkomaty InPost')
    const shipx = inpostAtrapa()
    const deps = { fetch: shipx.fetchImpl, env, secrets: { env, envFallback: true } }
    const gabaryt = `profil_${kod}`
    expect((await bramkaNadania(db, orderId, deps))?.gabaryty).toContainEqual({ kod: gabaryt, nazwa: kod })
    expect(await utworzPrzesylke(db, { orderId, gabaryt, userId: 'u' }, deps)).toMatchObject({ wynik: 'UTWORZONA' })
    expect(shipx.calls.filter(c => c.method === 'POST')).toMatchObject([{ body: { parcels: [{
      template, dimensions: { length: dl * 10, width: szer * 10, height: wys * 10, unit: 'mm' }, weight: { amount: kg, unit: 'kg' },
    }] } }])
  })

  it('pokazuje zapisany przycisk i przekazuje wymiary oraz wagę atrapie', async () => {
    const id = await zamowienie('Paczkomaty InPost')
    const shipx = inpostAtrapa()
    const deps = { fetch: shipx.fetchImpl, env, secrets: { env, envFallback: true } }
    expect((await bramkaNadania(db, id, deps))?.gabaryty).toContainEqual({ kod: 'profil_mala', nazwa: '25×25×8 cm' })
    const w = await utworzPrzesylke(db, { orderId: id, gabaryt: 'profil_mala', userId: 'u' }, deps)
    expect(w.wynik).toBe('UTWORZONA')
    expect(shipx.calls.find((c) => c.method === 'POST')?.body).toMatchObject({ service: 'inpost_locker_standard', parcels: [{ template: 'small', dimensions: { length: 250, width: 250, height: 80, unit: 'mm' }, weight: { amount: 0.6, unit: 'kg' } }], custom_attributes: { target_point: 'POZ08M' } })
  })
  it('pokazuje profile dla reguły ShipX, wybiera parametry klikniętego przycisku i odrzuca obcy profil', async () => {
    const id = await zamowienie('Paczkomaty InPost')
    const wiekszy = { id: 'flakon', nazwa: 'Karton na flakon', operator: 'shipx' as const, lengthCm: 32, widthCm: 24, heightCm: 12, weightG: 1300 }
    await zapiszProfilePaczek(db, (profile) => [...profile, wiekszy, { ...wiekszy, id: 'allegro', operator: 'allegro' }, { ...wiekszy, id: 'ukryty', ukryty: true }], 'u')
    const shipx = inpostAtrapa()
    const deps = { fetch: shipx.fetchImpl, env, secrets: { env, envFallback: true } }
    expect((await bramkaNadania(db, id, deps))?.gabaryty.filter((g) => g.kod.startsWith('profil_'))).toEqual([
      { kod: 'profil_mala', nazwa: '25×25×8 cm' },
      { kod: 'profil_flakon', nazwa: 'Karton na flakon' },
    ])
    const nadaj = (gabaryt: string) => utworzPrzesylke(db, { orderId: id, gabaryt, userId: 'u' }, deps)
    expect(await nadaj('profil_allegro')).toMatchObject({ wynik: 'ODMOWA' })
    expect(await nadaj('profil_ukryty')).toMatchObject({ wynik: 'ODMOWA' })
    expect(shipx.calls.filter((c) => c.method === 'POST')).toEqual([])
    expect(await nadaj('profil_flakon')).toMatchObject({ wynik: 'UTWORZONA' })
    expect(shipx.calls.find((c) => c.method === 'POST')?.body).toMatchObject({
      service: 'inpost_locker_standard',
      parcels: [{ template: 'medium', dimensions: { length: 320, width: 240, height: 120, unit: 'mm' }, weight: { amount: 1.3, unit: 'kg' } }],
    })
  })
  it('nadaje ShipX za pobraniem jednym kliknięciem przy znanym limicie, zweryfikowanym punkcie i darmowym ubezpieczeniu', async () => {
    const id = await zamowienie('Paczkomaty InPost')
    await db.order.update({ where: { id }, data: { paymentState: 'COD', paymentMethod: 'Pobranie', currency: 'PLN', totalGross: 30 } })
    await db.carrierRule.updateMany({ where: { carrier: 'PACZKOMATY' }, data: { config: { baseUrl: INPOST_SANDBOX, organizationId: INPOST_ORG, zapisWlaczony: true, codLimit: 5000, bezplatneUbezpieczenie: 'inpost_locker_standard:PLN:5000' } } })
    const shipx = inpostAtrapa()
    const w = await utworzPrzesylke(db, { orderId: id, gabaryt: 'profil_mala', userId: 'u' }, { fetch: shipx.fetchImpl, env, secrets: { env, envFallback: true } })
    expect(w).toMatchObject({ wynik: 'UTWORZONA' })
    expect(shipx.calls.some((c) => c.path === '/v1/points/POZ08M')).toBe(true)
    expect(shipx.calls.find((c) => c.method === 'POST')?.body).toMatchObject({ cod: { amount: 30, currency: 'PLN' }, insurance: { amount: 30, currency: 'PLN' } })
  })

  it('odmawia ShipX COD przy niepotwierdzonym pobraniu w punkcie, bez POST przesyłki', async () => {
    const id = await zamowienie('Paczkomaty InPost')
    await db.order.update({ where: { id }, data: { paymentState: 'COD', paymentMethod: 'Pobranie', currency: 'PLN', totalGross: 30 } })
    await db.carrierRule.updateMany({ where: { carrier: 'PACZKOMATY' }, data: { config: { baseUrl: INPOST_SANDBOX, organizationId: INPOST_ORG, zapisWlaczony: true, codLimit: 5000, bezplatneUbezpieczenie: 'inpost_locker_standard:PLN:5000' } } })
    const shipx = inpostAtrapa()
    const fetchImpl = async (url: string, init?: RequestInit) => new URL(url).pathname === '/v1/points/POZ08M'
      ? new Response(JSON.stringify({ name: 'POZ08M', type: ['parcel_locker'], status: 'Operating', payment_available: false }), { status: 200, headers: { 'content-type': 'application/json' } })
      : shipx.fetchImpl(url, init)
    const w = await utworzPrzesylke(db, { orderId: id, gabaryt: 'profil_mala', userId: 'u' }, { fetch: fetchImpl, env, secrets: { env, envFallback: true } })
    expect(w.wynik).not.toBe('UTWORZONA')
    expect(shipx.calls.filter((c) => c.method === 'POST')).toEqual([])
  })

  it('odmawia, gdy profil zmienił się w czasie przygotowania nadania', async () => {
    const id = await zamowienie('Paczkomaty InPost')
    const shipx = inpostAtrapa()
    const w = await utworzPrzesylke(db, { orderId: id, gabaryt: 'profil_mala', userId: 'u' }, {
      fetch: shipx.fetchImpl, env, secrets: { env, envFallback: true },
      poOdczycieOdbiorcy: async () => { await zapiszProfilePaczek(db, [{ id: 'mala', nazwa: '25×25×8 cm', lengthCm: 25, widthCm: 25, heightCm: 8, weightG: 900 }], 'u') },
    })
    expect(w.wynik).toBe('ODMOWA')
    expect(shipx.calls.filter((c) => c.method === 'POST')).toEqual([])
  })
  it('odmawia przekroczonego rozmiaru bez żądania do przewoźnika', async () => {
    const id = await zamowienie('Paczkomaty InPost')
    await zapiszProfilePaczek(db, [{ id: 'mala', nazwa: '70×50×50 cm', lengthCm: 70, widthCm: 50, heightCm: 50, weightG: 600 }], 'u')
    const shipx = inpostAtrapa()
    const w = await utworzPrzesylke(db, { orderId: id, gabaryt: 'profil_mala', userId: 'u' }, { fetch: shipx.fetchImpl, env, secrets: { env, envFallback: true } })
    expect(w).toMatchObject({ wynik: 'ODMOWA', powod: expect.stringMatching(/nie mieści/) })
    expect(shipx.calls.filter((c) => c.method === 'POST')).toEqual([])
  })
})
