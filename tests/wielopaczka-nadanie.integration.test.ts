import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AdapterDefinition, ChannelAdapter, OrderRecipient, ShipmentCreateRequest, ShipmentCreator, WriteOutcome } from '@/lib/adaptery/kontrakt'
import { defaultRegistry } from '@/lib/adaptery/domyslne'
import { AdapterRegistry, type CreateInput } from '@/lib/adaptery/rejestr'
import { rekordZOdbiorcy } from '@/lib/klienci/rekord'
import { zapiszRekordKlienta } from '@/lib/klienci/zapis'
import { ingestOrder } from '@/lib/rdzen/zamowienia'
import { pobierzEtykiete, utworzPrzesylke, widokPrzesylki, wykonajNadanieWTle, ZADANIE_NADANIA, ZMIANA_PRZED_NADANIEM } from '@/lib/wysylka/nadanie'
import { zapiszProfilePaczek } from '@/lib/wysylka/profile-paczki-baza'
import { BC_KEY, BC_LOGIN } from './basecourier-atrapa'
import { testDb, truncateAll } from './db'
import { order, product, seedBase, T0 } from './rdzen-fixtures'

const db = testDb()
const KLUCZ = 'basecourier.zapis.v1'
const env = { EKRANY_PRACA: '1', CUSTOMER_DATA_KEYS: `1:${'3'.repeat(64)}`, CUSTOMER_LOOKUP_KEY: 'c'.repeat(64), BASE_COURIER_LOGIN: BC_LOGIN, BASE_COURIER_API_KEY: BC_KEY }
const profile = [
  { id: 'maly', nazwa: 'Mały karton', operator: 'basecourier' as const, lengthCm: 25, widthCm: 20, heightCm: 8, weightG: 600 },
  { id: 'duzy', nazwa: 'Duży karton', operator: 'basecourier' as const, lengthCm: 40, widthCm: 30, heightCm: 20, weightG: 1300 },
]
const odbiorca: OrderRecipient = {
  dostawa: { imieNazwisko: 'Jan Fikcyjny', firma: null, ulica: 'Atrapowa', numerDomu: '1', numerLokalu: null, kodPocztowy: '00-001', miasto: 'Testowo', kraj: 'PL', telefon: '600100200', email: 'jan@example.test' },
  punktOdbioru: null, faktura: null, problemy: [],
}

class RejestrPrzesylek extends AdapterRegistry {
  private readonly baza = defaultRegistry()
  wTle = false
  numery = ['BC-1', 'BC-2', 'BC-3']
  wynik: WriteOutcome['kind'] = 'OK'
  nadania: { request: ShipmentCreateRequest; reference: string }[] = []
  pojedynczeNumery = 0
  wszystkieNumery = 0

  override get(k: string): AdapterDefinition | undefined {
    const d = this.baza.get(k)
    return d && k === KLUCZ ? { ...d, manifest: { ...d.manifest, shipmentCreateInWorker: this.wTle } } : d
  }
  override create(k: string, input: CreateInput): ChannelAdapter {
    if (k !== KLUCZ) return this.baza.create(k, input)
    const adapter: ChannelAdapter & ShipmentCreator = {
      manifest: this.get(k)!.manifest,
      testConnection: async () => ({ ok: true, message: 'Atrapa' }),
      createShipment: async (request, reference) => {
        this.nadania.push({ request, reference })
        return this.wynik === 'OK' ? { kind: 'OK', reference, externalRef: 'shipment-1' } : { kind: this.wynik, reference, message: 'Atrapa odmowy' }
      },
      getTrackingNumber: async () => { this.pojedynczeNumery++; return 'BC-1' },
      getTrackingNumbers: async () => { this.wszystkieNumery++; return [...this.numery] },
      getLabel: async () => ({ contentType: 'application/pdf', base64: Buffer.from('%PDF-atrapa').toString('base64') }),
    }
    return adapter
  }
}

let registry: RejestrPrzesylek
const deps = () => ({ registry, env, secrets: { env, envFallback: true }, fetch: vi.fn(async () => { throw new Error('Nieoczekiwane żądanie sieciowe') }) })
const nadaj = (orderId: string, dodatkoweGabaryty = ['profil_duzy', 'profil_maly']) => utworzPrzesylke(db, { orderId, gabaryt: 'profil_maly', dodatkoweGabaryty, userId: 'u' }, deps())

async function zamowienie(o: { pobranie?: boolean; metoda?: string; allegro?: boolean } = {}) {
  const pid = await product(db, `KARTON-${Math.random()}`, 50)
  const r = await ingestOrder(db, order([{ productId: pid, qty: 1, unitPriceGross: 30 }], {
    ...(o.allegro ? { channel: 'ALLEGRO' as const } : {}),
    deliveryMethod: o.metoda ?? 'Kurier InPost', paymentState: o.pobranie ? 'COD' : 'PAID', paymentMethod: o.pobranie ? 'Pobranie' : 'Przelew',
    totalGross: 42.55, shippingCostGross: 12.55,
  }), { now: T0 })
  await zapiszRekordKlienta(db, r.orderId!, rekordZOdbiorcy(odbiorca), { source: 'RECZNE', fetchedAt: T0, env })
  return r.orderId!
}

afterAll(async () => { await db.$disconnect() })
afterEach(() => { vi.unstubAllEnvs() })
beforeEach(async () => {
  await truncateAll(db)
  await seedBase(db)
  registry = new RejestrPrzesylek()
  vi.stubEnv('CUSTOMER_DATA_KEYS', env.CUSTOMER_DATA_KEYS)
  await db.carrierRule.updateMany({ where: { carrier: 'DPD' }, data: { carrier: 'INPOST_KURIER', shippingModule: 'BASE_COURIER', adapterKey: KLUCZ, config: { zapisWlaczony: true, codLimit: 5000, kontoPobran: '1'.repeat(26), bezplatneUbezpieczenie: 'inpost:PLN:100' } } })
  await db.carrierRule.updateMany({ where: { carrier: 'PACZKOMATY' }, data: { adapterKey: KLUCZ, config: { zapisWlaczony: true } } })
  await db.channelConfig.updateMany({ data: { statusMode: 'PRACA' } })
  await zapiszProfilePaczek(db, profile, 'u')
})

describe('jedno nadanie z kartonami wybranymi przez operatora', () => {
  it('nadaje trzy kartony w kolejności z powtórzonym profilem, zapisuje numery i nie dubluje zlecenia', async () => {
    const id = await zamowienie()
    const [a, b] = await Promise.all([nadaj(id), nadaj(id)])
    expect([a.wynik, b.wynik]).toContain('UTWORZONA')
    expect(await nadaj(id)).toMatchObject({ wynik: 'UTWORZONA', istniala: true })
    expect(registry.nadania).toHaveLength(1)
    const { request } = registry.nadania[0]!
    const o = await db.order.findUniqueOrThrow({ where: { id } })
    expect(request).toMatchObject({ kompletorNo: o.kompletorNo, parcel: { profilPaczkiId: 'maly', weightKg: 0.6 }, additionalParcels: [{ profilPaczkiId: 'duzy', weightKg: 1.3, sideZCm: 40 }, { profilPaczkiId: 'maly', weightKg: 0.6, sideZCm: 25 }] })
    expect(await db.shipment.findMany({ where: { orderId: id } })).toMatchObject([{ parcelProfiles: ['profil_maly', 'profil_duzy', 'profil_maly'], trackingNumber: 'BC-1', parcelTrackingNumbers: ['BC-1', 'BC-2', 'BC-3'] }])
    expect(await widokPrzesylki(db, id)).toMatchObject({ numer: 'BC-1', numeryPodpaczek: ['BC-1', 'BC-2', 'BC-3'] })
    expect(registry.pojedynczeNumery).toBe(0)
  })

  it('pobiera brutto towaru i dostawy 42,55 zł raz, a dodatkowe kartony nie mają COD', async () => {
    const id = await zamowienie({ pobranie: true })
    expect(await nadaj(id)).toMatchObject({ wynik: 'UTWORZONA' })
    expect(registry.nadania[0]!.request).toMatchObject({ parcel: { codAmount: 42.55 }, additionalParcels: [{ codAmount: null }, { codAmount: null }] })
    expect(Number((await db.shipment.findFirstOrThrow({ where: { orderId: id } })).codAmount)).toBe(42.55)
  })

  it('nie nadaje nieistniejącego, ukrytego ani obcego profilu dodatkowego kartonu', async () => {
    const id = await zamowienie()
    await zapiszProfilePaczek(db, [...profile, { ...profile[0]!, id: 'ukryty', ukryty: true }, { ...profile[0]!, id: 'obcy', operator: 'shipx' }], 'u')
    for (const kod of ['profil_brak', 'profil_ukryty', 'profil_obcy', 'INPOST_KURIER']) {
      expect(await nadaj(id, [kod])).toMatchObject({ wynik: 'ODMOWA' })
    }
    expect(registry.nadania).toHaveLength(0)
    expect(await db.shipment.count({ where: { orderId: id } })).toBe(0)
  })

  it('odmawia wielopaczki Paczkomatów oraz modułu spoza trzech obsługiwanych', async () => {
    const paczkomat = await zamowienie({ metoda: 'Paczkomaty InPost' })
    expect(await nadaj(paczkomat)).toMatchObject({ wynik: 'ODMOWA', powod: expect.stringMatching(/tylko dla kuriera/) })
    await db.carrierRule.updateMany({ where: { carrier: 'INPOST_KURIER' }, data: { carrier: 'DPD', shippingModule: 'DPD_BEZPOSREDNIO', adapterKey: 'dpd.services.zapis.v1' } })
    const dpd = await zamowienie({ metoda: 'Kurier DPD' })
    expect(await nadaj(dpd)).toMatchObject({ wynik: 'ODMOWA', powod: expect.stringMatching(/InPost ShipX, Base Courier lub Wysyłam z Allegro/) })
    expect(registry.nadania).toHaveLength(0)
  })

  it('odmawia jedenastego kartonu Allegro przed odczytem zamówienia z kanału', async () => {
    await db.carrierRule.updateMany({ where: { carrier: 'ALLEGRO' }, data: { adapterKey: 'allegro.wysylam.zapis.v1', config: { zapisWlaczony: true } } })
    const id = await zamowienie({ allegro: true, metoda: 'Allegro Kurier DPD (AD)' })
    expect(await nadaj(id, Array(10).fill('profil_maly'))).toMatchObject({ wynik: 'ODMOWA', powod: expect.stringMatching(/najwyżej 10/) })
    expect(registry.nadania).toHaveLength(0)
  })

  it('worker przenosi listę kartonów i ponowne wykonanie zadania nie nadaje ich drugi raz', async () => {
    registry.wTle = true
    const id = await zamowienie()
    expect(await utworzPrzesylke(db, { orderId: id, gabaryt: 'profil_maly', dodatkoweGabaryty: ['profil_duzy', 'profil_maly'], userId: 'u' }, { ...deps(), wTle: { czekajMs: 0 } })).toMatchObject({ wynik: 'W_TOKU' })
    const zadanie = await db.job.findFirstOrThrow({ where: { kind: ZADANIE_NADANIA } })
    expect(zadanie.payload).toMatchObject({ dodatkoweGabaryty: ['profil_duzy', 'profil_maly'] })
    expect(registry.nadania).toHaveLength(0)
    expect(await wykonajNadanieWTle(db, zadanie.payload, deps())).toMatchObject({ wynik: 'UTWORZONA' })
    await wykonajNadanieWTle(db, zadanie.payload, deps())
    expect(registry.nadania).toHaveLength(1)
    expect(registry.nadania[0]!.request.additionalParcels).toHaveLength(2)
  })

  it('worker nie zmienia kartonów zarezerwowanego nadania', async () => {
    registry.wTle = true
    const id = await zamowienie()
    await utworzPrzesylke(db, { orderId: id, gabaryt: 'profil_maly', dodatkoweGabaryty: ['profil_duzy'], userId: 'u' }, { ...deps(), wTle: { czekajMs: 0 } })
    const zadanie = await db.job.findFirstOrThrow({ where: { kind: ZADANIE_NADANIA } })
    expect(await wykonajNadanieWTle(db, { ...zadanie.payload as object, dodatkoweGabaryty: ['profil_maly'] }, deps())).toMatchObject({ wynik: 'ODMOWA', powod: ZMIANA_PRZED_NADANIEM })
    expect(registry.nadania).toHaveLength(0)
  })

  it('odmowa przewoźnika ponawia wielopaczkę z tą samą referencją', async () => {
    const id = await zamowienie()
    registry.wynik = 'TRWALY'
    expect(await nadaj(id)).toMatchObject({ wynik: 'BLAD' })
    registry.wynik = 'OK'
    expect(await nadaj(id)).toMatchObject({ wynik: 'UTWORZONA' })
    expect(registry.nadania).toHaveLength(2)
    expect(registry.nadania[1]!.reference).toBe(registry.nadania[0]!.reference)
    expect(registry.nadania[1]!.request).toMatchObject({ ponowienie: true, additionalParcels: [{ profilPaczkiId: 'duzy' }, { profilPaczkiId: 'maly' }] })
    expect(await db.shipment.count({ where: { orderId: id } })).toBe(1)
  })

  it('zachowuje lukę numeru podpaczki i uzupełnia ją przy ponownym pobraniu etykiety', async () => {
    registry.numery = ['BC-1', '', 'BC-3']
    const id = await zamowienie()
    expect(await nadaj(id)).toMatchObject({ wynik: 'UTWORZONA' })
    const s = await db.shipment.findFirstOrThrow({ where: { orderId: id } })
    expect(s.parcelTrackingNumbers).toEqual(['BC-1', '', 'BC-3'])
    registry.numery = ['', 'BC-2', '']
    expect(await pobierzEtykiete(db, s.id, deps())).toEqual({ blad: null })
    expect((await db.shipment.findUniqueOrThrow({ where: { id: s.id } })).parcelTrackingNumbers).toEqual(['BC-1', 'BC-2', 'BC-3'])
    expect(registry.nadania).toHaveLength(1)
    expect(await db.orderEvent.count({ where: { orderId: id, kind: 'PRZESYLKA_UTWORZONA' } })).toBe(1)
  })

  it('pojedyncza paczka zachowuje dotychczasowy odczyt numeru', async () => {
    const id = await zamowienie()
    expect(await nadaj(id, [])).toMatchObject({ wynik: 'UTWORZONA' })
    expect(registry.wszystkieNumery).toBe(0)
    expect(registry.pojedynczeNumery).toBe(1)
    expect(registry.nadania[0]!.request.additionalParcels).toBeUndefined()
    expect((await db.shipment.findFirstOrThrow({ where: { orderId: id } })).parcelTrackingNumbers).toEqual([])
  })
})
