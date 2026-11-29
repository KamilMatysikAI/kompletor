// Telefon wymagany przez moduł przewoźnika sprawdzany przed nadaniem: sam „+48”, pusty albo niepełny numer kończy się
// odmową z drogą poprawy na karcie, bez wiersza przesyłki i bez wywołania przewoźnika (Base Courier na atrapie).
// Dane wyłącznie fikcyjne.
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { OrderRecipient } from '@/lib/adaptery/kontrakt'
import { rekordZOdbiorcy } from '@/lib/klienci/rekord'
import { zapiszRekordKlienta } from '@/lib/klienci/zapis'
import { ingestOrder } from '@/lib/rdzen/zamowienia'
import { utworzPrzesylke, type DepsNadania } from '@/lib/wysylka/nadanie'
import { podgladPrzesylki, prepareForOrder, przeliczPodgladPoPoprawceOdbiorcy } from '@/lib/wysylka/podglad'
import { KOD_PROBLEMU_TELEFONU } from '@/lib/wysylka/telefon'
import { BC_KEY, BC_LOGIN, BC_SANDBOX, bcAtrapa } from './basecourier-atrapa'
import { ORG_A, testDb, testSystemDb, truncateAll } from './db'
import { NADAWCA_TESTOWY } from './dpd-atrapa'
import { order, product, seedBase, T0 } from './rdzen-fixtures'

const db = testDb()
const sys = testSystemDb()
afterAll(async () => {
  await db.$disconnect()
})

const odbiorca = (telefon: string | null): OrderRecipient => ({
  dostawa: { imieNazwisko: 'Ola Fikcyjna', firma: null, ulica: 'ul. Przykładowa', numerDomu: '3', numerLokalu: null, kodPocztowy: '60-001', miasto: 'Poznań', kraj: 'PL', telefon, email: 'ola@example.test' },
  punktOdbioru: { kod: 'POZ01M', nazwa: null },
  faktura: null,
  problemy: [],
})
const ENV = { EKRANY_PRACA: '1', CUSTOMER_DATA_KEYS: `1:${'3'.repeat(64)}`, CUSTOMER_LOOKUP_KEY: 'c'.repeat(64), BASE_COURIER_LOGIN: BC_LOGIN, BASE_COURIER_API_KEY: BC_KEY }
const KONFIG = { baseUrl: BC_SANDBOX, zapisWlaczony: true, kontoPobran: '11 1111 1111 1111 1111 1111 1111', defaultSideXCm: 40, defaultSideYCm: 30, defaultSideZCm: 20, defaultWeightKg: 1 }
const POTWIERDZONE = ['waga_domyslna', 'gabaryt_podpowiedz']

let bc: ReturnType<typeof bcAtrapa>
const deps = (): DepsNadania => ({ fetch: bc.fetchImpl, env: ENV, secrets: { env: ENV, envFallback: true } })

async function zamowienie(telefon: string | null): Promise<string> {
  await db.carrierRule.updateMany({ where: { carrier: 'PACZKOMATY' }, data: { shippingModule: 'BASE_COURIER', adapterKey: 'basecourier.zapis.v1', config: KONFIG as object } })
  await db.channelConfig.updateMany({ where: { channel: 'WOO', channelAccountId: 'sd' }, data: { statusMode: 'PRACA' } })
  await sys.organization.update({ where: { id: ORG_A }, data: { settings: { nadawca: NADAWCA_TESTOWY } as object } })
  const pid = await product(db, `TEST-${Math.random().toString(36).slice(2, 8)}`, 50)
  const r = await ingestOrder(db, order([{ productId: pid, qty: 1, unitPriceGross: 30 }], { deliveryMethod: 'Paczkomaty InPost', paymentState: 'PAID', paymentMethod: 'Przelew' }), { now: T0 })
  await zapiszRekordKlienta(db, r.orderId!, rekordZOdbiorcy(odbiorca(telefon)), { source: 'RECZNE', fetchedAt: T0, env: ENV })
  return r.orderId!
}

const utworz = (orderId: string) => utworzPrzesylke(db, { orderId, gabaryt: 'INPOST_B', potwierdzoneOstrzezenia: POTWIERDZONE, userId: 'u-test' }, deps())

beforeEach(async () => {
  await truncateAll(db)
  await seedBase(db)
  bc = bcAtrapa()
  vi.stubEnv('CUSTOMER_DATA_KEYS', ENV.CUSTOMER_DATA_KEYS)
})
afterEach(() => {
  vi.unstubAllEnvs()
})

describe('telefon wymagany przez Base Courier', () => {
  it('sam „+48”: odmowa z drogą poprawy, bez przesyłki i bez wywołania przewoźnika; podgląd pokazuje ten sam błąd', async () => {
    const id = await zamowienie('+48')
    const w = await utworz(id)
    expect(w).toMatchObject({ wynik: 'ODMOWA', powod: expect.stringContaining('Brak numeru telefonu klienta (wymagany dla Paczkomaty przez Base Courier)') })
    expect((w as { powod: string }).powod).toContain('Popraw adres albo punkt odbioru przed nadaniem')
    expect(bc.calls).toEqual([])
    expect(await db.shipment.count({ where: { orderId: id } })).toBe(0)
    // odmowa zapisała problem w podglądzie (karta pokazuje go na liście); sam podgląd z „Policz przesyłkę” telefonu
    // nie czyta (karta ma własny odczyt rekordu), więc go nie liczy
    const widok = await podgladPrzesylki(db, id)
    expect(widok!.zapisana!.problemy.find((x) => x.kod === KOD_PROBLEMU_TELEFONU)).toMatchObject({ poziom: 'BLAD' })
    expect(JSON.stringify(widok)).not.toContain('+48')
    const p = await prepareForOrder(db, id, 'INPOST_B')
    expect(p.wynik === 'przygotowane' && p.parcel.problems.some((x) => x.kod === KOD_PROBLEMU_TELEFONU)).toBe(false)
    // ponowne kliknięcie dalej bez wywołania przewoźnika (nie ma ponowień, bo nie ma wiersza)
    expect((await utworz(id)).wynik).toBe('ODMOWA')
    expect(bc.calls).toEqual([])
    // poprawka telefonu przelicza podgląd: czerwony komunikat znika bez „Policz przesyłkę”, nadanie przechodzi
    expect(await zapiszRekordKlienta(db, id, rekordZOdbiorcy(odbiorca('+48 600 100 200')), { source: 'RECZNE', nadpiszReczne: true, fetchedAt: T0, env: ENV })).toBe('ZAPISANO')
    await przeliczPodgladPoPoprawceOdbiorcy(db, id)
    expect((await podgladPrzesylki(db, id))!.zapisana!.problemy.some((x) => x.kod === KOD_PROBLEMU_TELEFONU)).toBe(false)
    expect(await utworz(id)).toMatchObject({ wynik: 'UTWORZONA' })
    expect(bc.ile('createOrderV2.json')).toBe(1)
  })

  it('pusty i niepełny numer: odmowa bez wywołania; 9 cyfr z myślnikami: przesyłka powstaje', async () => {
    for (const telefon of [null, '511 22 3']) {
      const id = await zamowienie(telefon)
      expect(await utworz(id)).toMatchObject({ wynik: 'ODMOWA', powod: expect.stringMatching(/telefonu klienta/) })
    }
    expect(bc.calls).toEqual([])
    const ok = await zamowienie('600-100-200')
    expect((await utworz(ok)).wynik).toBe('UTWORZONA')
    expect(bc.ile('createOrderV2.json')).toBe(1)
  })
})
