// Odbiorca za granicą: moduł krajowy pokazuje powód z podpowiedzią w podglądzie i odmawia nadania bez wywołania
// przewoźnika (atrapa Base Courier, dane fikcyjne).
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { OrderRecipient } from '@/lib/adaptery/kontrakt'
import { rekordZOdbiorcy } from '@/lib/klienci/rekord'
import { zapiszRekordKlienta } from '@/lib/klienci/zapis'
import { ingestOrder } from '@/lib/rdzen/zamowienia'
import { utworzPrzesylke, type DepsNadania } from '@/lib/wysylka/nadanie'
import { podgladPrzesylki, prepareForOrder } from '@/lib/wysylka/podglad'
import { KOD_PROBLEMU_KRAJU } from '@/lib/wysylka/kraj'
import { BC_KEY, BC_LOGIN, BC_SANDBOX, bcAtrapa } from './basecourier-atrapa'
import { ORG_A, testDb, testSystemDb, truncateAll } from './db'
import { NADAWCA_TESTOWY } from './dpd-atrapa'
import { order, product, seedBase, T0 } from './rdzen-fixtures'

const db = testDb()
const sys = testSystemDb()
afterAll(async () => {
  await db.$disconnect()
})

const odbiorca = (kraj: string | null): OrderRecipient => ({
  dostawa: { imieNazwisko: 'Ola Fikcyjna', firma: null, ulica: 'Beispielstraße', numerDomu: '3', numerLokalu: null, kodPocztowy: '10115', miasto: 'Testowo', kraj, telefon: '+49 151 23456789', email: 'ola@example.test' },
  punktOdbioru: { kod: 'POZ01M', nazwa: null },
  faktura: null,
  problemy: [],
})
const ENV = { EKRANY_PRACA: '1', CUSTOMER_DATA_KEYS: `1:${'3'.repeat(64)}`, CUSTOMER_LOOKUP_KEY: 'c'.repeat(64), BASE_COURIER_LOGIN: BC_LOGIN, BASE_COURIER_API_KEY: BC_KEY }
const KONFIG = { baseUrl: BC_SANDBOX, zapisWlaczony: true, kontoPobran: '11 1111 1111 1111 1111 1111 1111', defaultSideXCm: 40, defaultSideYCm: 30, defaultSideZCm: 20, defaultWeightKg: 1 }
const POTWIERDZONE = ['waga_domyslna', 'gabaryt_podpowiedz']

let bc: ReturnType<typeof bcAtrapa>
const deps = (): DepsNadania => ({ fetch: bc.fetchImpl, env: ENV, secrets: { env: ENV, envFallback: true } })

async function zamowienie(kraj: string | null): Promise<string> {
  await db.carrierRule.updateMany({ where: { carrier: 'PACZKOMATY' }, data: { shippingModule: 'BASE_COURIER', adapterKey: 'basecourier.zapis.v1', config: KONFIG as object } })
  await db.channelConfig.updateMany({ where: { channel: 'WOO', channelAccountId: 'sd' }, data: { statusMode: 'PRACA' } })
  await sys.organization.update({ where: { id: ORG_A }, data: { settings: { nadawca: NADAWCA_TESTOWY } as object } })
  const pid = await product(db, `TEST-${Math.random().toString(36).slice(2, 8)}`, 50)
  const r = await ingestOrder(db, order([{ productId: pid, qty: 1, unitPriceGross: 30 }], { deliveryMethod: 'Paczkomaty InPost', paymentState: 'PAID', paymentMethod: 'Przelew' }), { now: T0 })
  await zapiszRekordKlienta(db, r.orderId!, rekordZOdbiorcy(odbiorca(kraj)), { source: 'RECZNE', fetchedAt: T0, env: ENV })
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

describe('odbiorca za granicą a moduł krajowy', () => {
  it('Base Courier: podgląd pokazuje powód z podpowiedzią przed „Utwórz przesyłkę”, nadanie odmawia bez wywołania przewoźnika', async () => {
    const id = await zamowienie('DE')
    const p = await prepareForOrder(db, id, 'INPOST_B')
    const kr = p.wynik === 'przygotowane' ? p.parcel.problems.find((x) => x.kod === KOD_PROBLEMU_KRAJU) : undefined
    expect(kr).toMatchObject({ poziom: 'BLAD', tekst: expect.stringContaining('Odbiorca za granicą (DE)') })
    expect(kr!.tekst).toContain('„Wysłane” z numerem nadania')
    expect((await podgladPrzesylki(db, id))!.zapisana!.problemy.some((x) => x.kod === KOD_PROBLEMU_KRAJU)).toBe(true)
    const w = await utworz(id)
    expect(w).toMatchObject({ wynik: 'ODMOWA', powod: expect.stringContaining('nadaje tylko w Polsce') })
    expect(bc.calls).toEqual([])
    expect(await db.shipment.count({ where: { orderId: id } })).toBe(0)
  })

  it('kraj PL i brak kraju: bez problemu kraju', async () => {
    for (const kraj of ['PL', null]) {
      const id = await zamowienie(kraj)
      const p = await prepareForOrder(db, id, 'INPOST_B')
      expect(p.wynik === 'przygotowane' && p.parcel.problems.some((x) => x.kod === KOD_PROBLEMU_KRAJU)).toBe(false)
    }
  })
})
