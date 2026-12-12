import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Carrier, PrismaClient, ShippingModule } from '@prisma/client'
import type { PreparedParcel } from '../adaptery/kontrakt'

vi.mock('server-only', () => ({}))
const h = vi.hoisted(() => ({ zamowienia: vi.fn(), profile: vi.fn(), odbiorca: vi.fn(), praca: vi.fn() }))
vi.mock('../db', () => ({ organizationIdOf: () => 'firma' }))
vi.mock('../stanowisko/zamowienia', () => ({ wczytajZamowienia: h.zamowienia }))
vi.mock('./profile-paczki-baza', () => ({ profilePaczki: h.profile }))
vi.mock('../fakturownia/obieg-zk', () => ({ stanObieguZk: async () => null }))
vi.mock('../praca/wlacznik', () => ({ kontoZamowienia: async () => ({ statusMode: 'PRACA' }), pracaDostepna: h.praca }))
vi.mock('../rdzen/stan', () => ({ advisoryLock: vi.fn(), runTx: async (db: unknown, fn: (tx: unknown) => unknown) => fn(db) }))
vi.mock('../klienci/zapis', () => ({ wersjaRekorduKlienta: async () => 'wersja' }))
vi.mock('../klienci/wejscia', () => ({ odbiorcaPrzesylki: h.odbiorca }))

import { przesylkaDoNadania } from './podglad'
import { bramkaNadania, utworzPrzesylke } from './nadanie'
import { poprawnaRecznaPaczka, recznaDlaModulu } from './profil-paczki'
import { buildShipmentPayload } from './zlecenie-inpost'
import { buildCreateOrderPayload } from './zlecenie'
import { buildPackagesPayload, odbiorcaDpd } from './zlecenie-dpd'
import { defaultRegistry } from '../adaptery/domyslne'

const deps = { secrets: { env: {}, envFallback: false } }
const reczna = { lengthCm: 32, widthCm: 24, heightCm: 12, weightG: 1300 }
const odbiorca = { imieNazwisko: 'Jan Testowy', firma: null, numerLokalu: null, ulica: 'Testowa', numerDomu: '1', kodPocztowy: '00-001', miasto: 'Testowo', kraj: 'PL', telefon: '600100200', email: 'jan@example.test' }
let db: PrismaClient
let zamowienie: Record<string, unknown>
let regula: Record<string, unknown>
let zapis: ReturnType<typeof vi.fn>
let query: ReturnType<typeof vi.fn>

function ustaw(key = 'inpost.shipx.zapis.v1', carrier: Carrier = 'PACZKOMATY', shippingModule: ShippingModule = 'INPOST_SHIPX', metoda = 'Paczkomaty InPost') {
  zamowienie = { id: 'zam', packageNo: 1, channel: 'WOO', channelAccountId: 'konto', status: 'DO_REALIZACJI', carrier, shippingModule, flags: {}, deliveryMethod: metoda, metodaDostawy: metoda, paymentState: 'PAID', paymentMethod: 'Przelew', currency: 'PLN', totalGross: 50, externalId: '123', parentOrderId: null, lines: [], shortages: [], tylkoBezStanu: false, pozycje: [{ ilosc: 1, jednostka: 'szt', wagaSztukiG: 9000 }] }
  regula = { id: 'reg', priority: 1, channel: null, pattern: null, carrier, shippingModule, adapterKey: key, config: { zapisWlaczony: true, defaultWeightKg: 8, defaultSideXCm: 40, defaultSideYCm: 30, defaultSideZCm: 20 } }
  h.zamowienia.mockImplementation(async () => [zamowienie])
  zapis = vi.fn(async () => ({ id: 'przesylka', state: 'TWORZENIE' }))
  query = vi.fn(async () => [{ settings: {} }])
  db = {
    order: { findUnique: async () => zamowienie, findUniqueOrThrow: async () => zamowienie, count: async () => 0 },
    organization: { findUnique: async () => ({ settings: {} }) },
    carrierRule: { findMany: async () => [regula] },
    preparedShipment: { upsert: vi.fn(async () => ({})) },
    shipment: { findFirst: async () => null, count: async () => 0, create: zapis },
    orderEvent: { create: vi.fn(async () => ({})) },
    $queryRaw: query,
  } as unknown as PrismaClient
}

beforeEach(() => {
  vi.clearAllMocks()
  h.profile.mockResolvedValue([])
  h.praca.mockReturnValue(true)
  h.odbiorca.mockResolvedValue({ recipient: odbiorca, punktOdbioru: { kod: 'WAW01A' }, zrodlo: 'BAZA' })
  ustaw()
})

async function przygotuj(punkt: string | null = 'WAW01A'): Promise<PreparedParcel> {
  const w = await przesylkaDoNadania(db, 'zam', null, punkt, odbiorca, reczna)
  expect(w.wynik).toBe('przygotowane')
  if (w.wynik !== 'przygotowane') throw new Error(w.powod)
  expect(w.parcel).toMatchObject({ sideXCm: punkt === null ? 32 : 12, sideYCm: 24, sideZCm: punkt === null ? 12 : 32, weightKg: 1.3, problems: [] })
  expect(h.profile).not.toHaveBeenCalled()
  return w.parcel
}

describe('jedna ręczna paczka', () => {
  it('przyjmuje wyłącznie całkowite dodatnie cm do 300 i gramy do 100000', () => {
    expect(poprawnaRecznaPaczka(reczna)).toBe(true)
    expect(poprawnaRecznaPaczka({ lengthCm: 300, widthCm: 1, heightCm: 1, weightG: 100000 })).toBe(true)
    for (const value of [null, [], 'paczka', ...['lengthCm', 'widthCm', 'heightCm', 'weightG'].flatMap(key => [0, -1, 0.1, NaN, Infinity, '12', undefined, key === 'weightG' ? 100001 : 301].map(v => ({ ...reczna, [key]: v })))]) expect(poprawnaRecznaPaczka(value)).toBe(false)
  })

  it('udostępnia ręczną paczkę wyłącznie obsługiwanym modułom zapisu', async () => {
    expect((await bramkaNadania(db, 'zam'))?.recznaDostepna).toBe(true)
    expect(recznaDlaModulu('inpost.shipx.v1', 'PACZKOMATY')).toBe(false)
    expect(recznaDlaModulu('gls.ade.zapis.v1', 'GLS')).toBe(false)
    expect(recznaDlaModulu('basecourier.zapis.v1', 'DPD')).toBe(false)
    expect(recznaDlaModulu('dpd.services.zapis.v1', 'DPD_EMPIK')).toBe(true)
  })

  it('ShipX wysyła podane wymiary, dobrany gabaryt i wagę zamiast wag produktu i domyślnej', async () => {
    const parcel = await przygotuj()
    expect(buildShipmentPayload(parcel, odbiorca, { sendingMethod: 'dispatch_order' })).toMatchObject({ parcels: [{ template: 'medium', dimensions: { length: 320, width: 240, height: 120, unit: 'mm' }, weight: { amount: 1.3, unit: 'kg' } }] })
  })

  it('Base Courier wysyła rzeczywiste parametry kartonu', async () => {
    ustaw('basecourier.zapis.v1', 'PACZKOMATY', 'BASE_COURIER')
    const parcel = await przygotuj()
    expect(buildCreateOrderPayload(parcel, odbiorca, [], { nadawca: { nazwa: 'Firma Testowa', ulica: 'Testowa', numerDomu: '1', numerLokalu: null, kodPocztowy: '00-001', miasto: 'Testowo', telefon: '600100200', email: 'firma@example.test' }, zawartosc: 'test', kontoPobran: null, platnosc: 'bank', bezPodjazdu: true })).toMatchObject({ CourierSearch: { side_x: 12, side_y: 24, side_z: 32, weight: 1.3 } })
  })

  it('DPD liczy podane wymiary przed walidacją i przekazuje je do API', async () => {
    ustaw('dpd.services.zapis.v1', 'DPD', 'DPD_BEZPOSREDNIO', 'DPD Kurier')
    const parcel = await przygotuj(null)
    expect(parcel).not.toHaveProperty('profilPaczkiId')
    const odb = odbiorcaDpd(odbiorca, false)
    expect(odb.odbiorca).not.toBeNull()
    expect(buildPackagesPayload(parcel, odb.odbiorca!, { name: 'Firma', fullName: 'Firma', address: 'Testowa 1', city: 'Testowo', postalCode: '00-001', countryCode: 'PL', phone: '600100200', email: null }, { payerFid: '123', reference: 'test' })).toMatchObject({ packages: [{ parcels: [{ sizeX: 32, sizeY: 24, sizeZ: 12, weight: 1.3 }] }] })
  })

  it('odrzuca nadmierny karton i nadmierną wagę według limitu przewoźnika', async () => {
    await expect(przesylkaDoNadania(db, 'zam', null, 'WAW01A', odbiorca, { ...reczna, lengthCm: 70 })).rejects.toThrow(/nie mieści/)
    const w = await przesylkaDoNadania(db, 'zam', null, 'WAW01A', odbiorca, { ...reczna, weightG: 26000 })
    expect(w).toMatchObject({ wynik: 'przygotowane', parcel: { weightKg: 26, problems: expect.arrayContaining([expect.objectContaining({ kod: 'waga_limit', poziom: 'BLAD' })]) } })
  })

  it.each([{ gabaryt: 'INPOST_A' }, { gabaryt: 'profil_mala' }, { dodatkoweGabaryty: ['profil_mala'] }, { poPakowaniu: { drillId: 'drill', stationId: 'stan' } }, { recznaPaczka: { ...reczna, weightG: 0 } }])('odmawia mieszania opcji lub błędnych parametrów: %j', async (opcje) => {
    expect(await utworzPrzesylke(db, { orderId: 'zam', userId: 'u', recznaPaczka: reczna, ...opcje })).toMatchObject({ wynik: 'ODMOWA' })
    expect(h.odbiorca).not.toHaveBeenCalled()
    expect(zapis).not.toHaveBeenCalled()
  })

  it('zachowuje bramkę trybu pracy', async () => {
    h.praca.mockReturnValue(false)
    expect(await utworzPrzesylke(db, { orderId: 'zam', userId: 'u', recznaPaczka: reczna })).toMatchObject({ wynik: 'ODMOWA', powod: expect.stringMatching(/praca nie jest jeszcze/) })
    expect(h.odbiorca).not.toHaveBeenCalled()
  })

  it('nie szuka ręcznej paczki w zapisanych profilach podczas rezerwacji', async () => {
    const registry = defaultRegistry()
    const create = vi.spyOn(registry, 'create').mockImplementation(() => { throw new Error('test: zatrzymano przed adapterem') })
    await expect(utworzPrzesylke(db, { orderId: 'zam', userId: 'u', recznaPaczka: reczna }, { ...deps, registry })).rejects.toThrow()
    expect(zapis).toHaveBeenCalledOnce()
    expect(query).not.toHaveBeenCalled()
    create.mockRestore()
  })

  it.each(['deliveryMethod', 'paymentMethod', 'currency'])('ręczna paczka zachowuje kontrolę zmiany %s przy rezerwacji', async (pole) => {
    expect(await utworzPrzesylke(db, { orderId: 'zam', userId: 'u', recznaPaczka: reczna }, { ...deps, poOdczycieOdbiorcy: async () => { zamowienie = { ...zamowienie, [pole]: 'zmiana' } } })).toMatchObject({ wynik: 'ODMOWA', powod: expect.stringMatching(/zmieni/) })
    expect(zapis).not.toHaveBeenCalled()
  })
})
