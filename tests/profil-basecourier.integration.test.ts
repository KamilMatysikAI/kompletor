import { afterAll, beforeEach, describe, expect, it } from 'vitest'
import type { AdapterDefinition, OrderRecipient } from '@/lib/adaptery/kontrakt'
import { defaultRegistry } from '@/lib/adaptery/domyslne'
import { AdapterRegistry, type CreateInput } from '@/lib/adaptery/rejestr'
import { rekordZOdbiorcy } from '@/lib/klienci/rekord'
import { zapiszRekordKlienta } from '@/lib/klienci/zapis'
import { ingestOrder } from '@/lib/rdzen/zamowienia'
import { bramkaNadania, utworzPrzesylke, wykonajNadanieWTle, ZADANIE_NADANIA } from '@/lib/wysylka/nadanie'
import { zapiszProfilePaczek } from '@/lib/wysylka/profile-paczki-baza'
import { BC_KEY, BC_LOGIN, BC_SANDBOX, bcAtrapa, bcJson } from './basecourier-atrapa'
import { zastosujPresetUmow } from '@/lib/wysylka/preset-umow'
import { ORG_A, testSystemDb, testDb, truncateAll } from './db'
import { NADAWCA_TESTOWY } from './dpd-atrapa'
import { order, product, seedBase, T0 } from './rdzen-fixtures'

const db = testDb()
const env = { EKRANY_PRACA: '1', CUSTOMER_DATA_KEYS: `1:${'3'.repeat(64)}`, CUSTOMER_LOOKUP_KEY: 'c'.repeat(64), BASE_COURIER_LOGIN: BC_LOGIN, BASE_COURIER_API_KEY: BC_KEY }
const profil = { id: 'mala', nazwa: 'Karton 25×25×8', operator: 'basecourier' as const, lengthCm: 25, widthCm: 25, heightCm: 8, weightG: 600 }
const odbiorca: OrderRecipient = {
  dostawa: { imieNazwisko: 'Jan Fikcyjny', firma: null, ulica: 'Atrapowa', numerDomu: '1', numerLokalu: null, kodPocztowy: '00-001', miasto: 'Testowo', kraj: 'PL', telefon: '600100200', email: 'jan@example.test' },
  punktOdbioru: { kod: 'POZ08M', nazwa: null }, faktura: null, problemy: [],
}
const klucz = 'basecourier.zapis.v1'
let bc: ReturnType<typeof bcAtrapa>
const deps = () => ({ fetch: bc.fetchImpl, env, secrets: { env, envFallback: true } })

class RejestrWTle extends AdapterRegistry {
  private readonly baza = defaultRegistry()
  override get(k: string): AdapterDefinition | undefined {
    const d = this.baza.get(k)
    return d && k === klucz ? { ...d, manifest: { ...d.manifest, shipmentCreateInWorker: true } } : d
  }
  override create(k: string, input: CreateInput) { return this.baza.create(k, input) }
}

afterAll(async () => { await db.$disconnect() })
beforeEach(async () => {
  await truncateAll(db)
  await seedBase(db)
  const plan = await testSystemDb().$transaction(tx => zastosujPresetUmow(tx, ORG_A, { przedWlasnymi: true, wykonaj: true, srodowisko: 'sandbox' }))
  expect(plan.nowe).toHaveLength(5)
  bc = bcAtrapa()
  for (const r of await db.carrierRule.findMany({ where: { adapterKey: klucz } })) {
    expect(r.config).toEqual({ baseUrl: BC_SANDBOX, zapisWlaczony: false })
    await db.carrierRule.update({ where: { id: r.id }, data: { config: { ...r.config as object, zapisWlaczony: true } } })
  }
  await db.channelConfig.updateMany({ where: { channel: 'WOO', channelAccountId: 'sd' }, data: { statusMode: 'PRACA' } })
  await db.organization.updateMany({ data: { settings: { nadawca: NADAWCA_TESTOWY } } })
  await zapiszProfilePaczek(db, [profil], 'u')
})

async function zamowienie(metoda = 'Paczkomaty InPost', punkt: string | null = 'POZ08M') {
  const pid = await product(db, `KARTON-${Math.random()}`, 50)
  const r = await ingestOrder(db, order([{ productId: pid, qty: 1, unitPriceGross: 30 }], { deliveryMethod: metoda, paymentState: 'PAID' }), { now: T0 })
  await zapiszRekordKlienta(db, r.orderId!, rekordZOdbiorcy({ ...odbiorca, punktOdbioru: punkt ? { kod: punkt, nazwa: null } : null }), { source: 'RECZNE', fetchedAt: T0, env })
  return r.orderId!
}

const kliknij = (orderId: string) => utworzPrzesylke(db, { orderId, gabaryt: 'profil_mala', userId: 'u' }, deps())

describe('BL Paczka: jeden przycisk kartonu', () => {
  it('pokazuje profil operatora, nadaje paczkomat z dokładnymi wymiarami i wagą oraz nie dubluje etykiety', async () => {
    const id = await zamowienie()
    expect((await bramkaNadania(db, id, deps()))?.gabaryty).toContainEqual({ kod: 'profil_mala', nazwa: profil.nazwa })
    expect(await kliknij(id)).toMatchObject({ wynik: 'UTWORZONA' })
    expect(bc.calls.find((c) => c.endpoint === 'createOrderV2.json')?.body).toMatchObject({ CourierSearch: { courier_code: 'paczkomaty', side_x: 8, side_y: 25, side_z: 25, weight: 0.6 } })
    expect(await kliknij(id)).toMatchObject({ wynik: 'UTWORZONA', istniala: true })
    expect(bc.ile('createOrderV2.json')).toBe(1)
    expect(await db.preparedShipment.findFirst({ where: { orderId: id } })).toMatchObject({ parcelSize: 'INPOST_A', sideXCm: 8, sideYCm: 25, sideZCm: 25 })
  })

  it('kurier InPost przez BL Paczkę przyjmuje karton bez punktu odbioru', async () => {
    const id = await zamowienie('Kurier', null)
    expect((await bramkaNadania(db, id, deps()))?.gabaryty).toContainEqual({ kod: 'profil_mala', nazwa: profil.nazwa })
    expect(await kliknij(id)).toMatchObject({ wynik: 'UTWORZONA' })
    expect(bc.calls.find((c) => c.endpoint === 'createOrderV2.json')?.body).toMatchObject({ CourierSearch: { courier_code: 'inpost', side_x: 8, side_y: 25, side_z: 25, weight: 0.6 } })
  })

  it('kurier InPost przez BL wysyła dwa kartony w jednym zleceniu i zapisuje oba numery', async () => {
    const id = await zamowienie('Kurier', null)
    const { kompletorNo, externalId } = await db.order.findUniqueOrThrow({ where: { id } })
    const numery = ['68000009100002', '68000009100003']
    bc.awarie['getOrderParcels.json'] = [bcJson({ success: true, data: { Parcels: numery.map((waybill_no, i) => ({ lp: i + 1, waybill_no })) } })]
    const z = { orderId: id, gabaryt: 'profil_mala', dodatkoweGabaryty: ['profil_mala'], userId: 'u' }
    expect(await utworzPrzesylke(db, z, deps())).toMatchObject({ wynik: 'UTWORZONA', przesylka: { parcelTrackingNumbers: numery } })
    expect(bc.ile('createOrderV2.json')).toBe(1)
    expect(bc.calls.find(c => c.endpoint === 'createOrderV2.json')?.body).toMatchObject({
      CourierSearch: { courier_code: 'inpost' }, SearchParcel: [{ weight: 0.6 }],
      Cart: [{ Order: { ref_number: `Kompletor #${kompletorNo}; zam. ${externalId}` } }],
    })
  })

  it('pobranie z WooCommerce przekazuje kwotę i bezpłatne ubezpieczenie z ustawień konta BL', async () => {
    const id = await zamowienie('Kurier za pobraniem', null)
    await db.order.update({ where: { id }, data: { paymentState: 'COD', paymentMethod: 'Pobranie', currency: 'PLN', totalGross: 42.55 } })
    const org = await db.organization.findFirstOrThrow()
    const basecourier = { kontoPobran: '1'.repeat(26), bezplatneUbezpieczenie: 'inpost:PLN:100' }
    await db.organization.update({ where: { id: org.id }, data: { settings: { ...org.settings as object, przewoznicy: { ustawienia: { basecourier } } } } })
    expect(await kliknij(id)).toMatchObject({ wynik: 'UTWORZONA' })
    expect(bc.calls.find(c => c.endpoint === 'createOrderV2.json')?.body).toMatchObject({ CourierSearch: { courier_code: 'inpost', uptake: 42.55, cover: 42.55 } })
  })

  it('nie pokazuje profilu ukrytego lub przypisanego do ShipX i nie przyjmuje go przez akcję', async () => {
    const id = await zamowienie()
    await zapiszProfilePaczek(db, [{ ...profil, ukryty: true }, { ...profil, id: 'shipx', operator: 'shipx' }], 'u')
    expect((await bramkaNadania(db, id, deps()))?.gabaryty.some((g) => g.kod.startsWith('profil_'))).toBe(false)
    expect(await kliknij(id)).toMatchObject({ wynik: 'ODMOWA' })
    expect(await utworzPrzesylke(db, { orderId: id, gabaryt: 'profil_shipx', userId: 'u' }, deps())).toMatchObject({ wynik: 'ODMOWA' })
    expect(bc.calls).toEqual([])
  })

  it('odrzuca zbyt duży karton, zbyt dużą wagę oraz brak punktu przed kontaktem z API', async () => {
    const id = await zamowienie()
    await zapiszProfilePaczek(db, [{ ...profil, lengthCm: 70 }], 'u')
    expect(await kliknij(id)).toMatchObject({ wynik: 'ODMOWA', powod: expect.stringMatching(/nie mieści/) })
    await zapiszProfilePaczek(db, [{ ...profil, weightG: 26_000 }], 'u')
    expect(await kliknij(id)).toMatchObject({ wynik: 'ODMOWA', powod: expect.stringMatching(/limit/) })
    await zapiszProfilePaczek(db, [profil], 'u')
    const bezPunktu = await zamowienie('Paczkomaty InPost', null)
    expect(await kliknij(bezPunktu)).toMatchObject({ wynik: 'ODMOWA', powod: expect.stringMatching(/punkt/) })
    expect(bc.calls).toEqual([])
  })

  it('worker dostaje wybrany identyfikator kartonu i nadaje go z tą samą wagą i wymiarami', async () => {
    const id = await zamowienie()
    const registry = new RejestrWTle()
    expect(await utworzPrzesylke(db, { orderId: id, gabaryt: 'profil_mala', userId: 'u' }, { ...deps(), registry, wTle: { czekajMs: 0 } })).toMatchObject({ wynik: 'W_TOKU' })
    expect(bc.calls).toEqual([])
    const job = await db.job.findFirstOrThrow({ where: { kind: ZADANIE_NADANIA } })
    expect(job.payload).toMatchObject({ gabaryt: 'profil_mala' })
    expect(await wykonajNadanieWTle(db, job.payload, { ...deps(), registry })).toMatchObject({ wynik: 'UTWORZONA' })
    expect(bc.calls.find((c) => c.endpoint === 'createOrderV2.json')?.body).toMatchObject({ CourierSearch: { side_x: 8, side_y: 25, side_z: 25, weight: 0.6 } })
  })
})
