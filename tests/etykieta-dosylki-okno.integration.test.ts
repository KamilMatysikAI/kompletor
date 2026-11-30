// Okno „Dodaj przesyłkę” po utworzeniu dodatkowej przesyłki: akcja oddaje id tej nowej przesyłki (do „Drukuj
// etykietę” przy komunikacie z numerem) i powód nieaktywnego druku, gdy etykiety jeszcze nie ma. Host nadania na
// atrapie (bez przewoźnika i bez sieci): zwraca przesyłkę zapisaną wprost w bazie. Dane fikcyjne, klient firmy (RLS).
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Shipment } from '@prisma/client'
import { zaszyfrujEtykiete } from '@/lib/klienci/etykieta'
import { ingestOrder } from '@/lib/rdzen/zamowienia'
import { POWOD_BEZ_ETYKIETY_DODATKOWEJ } from '@/lib/wysylka/masowo-progi'
import { ORG_A, testDb, testSystemDb, truncateAll } from './db'
import { DPD_DEMO, DPD_FID } from './dpd-atrapa'
import { order, product, seedBase, T0 } from './rdzen-fixtures'

const host = vi.hoisted(() => ({ przesylka: null as Shipment | null }))

vi.mock('server-only', () => ({}))
vi.mock('next/headers', () => ({ cookies: async () => ({ get: () => undefined, set: () => undefined }), headers: async () => new Headers() }))
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }))
vi.mock('@/lib/wysylka/nadanie', async (oryginal) => ({
  ...(await oryginal<typeof import('@/lib/wysylka/nadanie')>()),
  utworzDodatkowa: async () => ({ wynik: 'UTWORZONA', przesylka: host.przesylka!, istniala: false, info: null }),
}))
const db = testDb()
const sys = testSystemDb()
vi.mock('@/lib/panel/kontekst', () => ({
  requirePermission: async (p: string) => {
    if (p !== 'pakowanie.stanowisko') throw new Error(`brak uprawnienia ${p}`)
    return { db, permissions: new Set(['pakowanie.stanowisko']), user: { id: 'u-magazyn' } }
  },
}))

const { dodajPrzesylkeAkcja } = await import('@/app/(panel)/zamowienia/[id]/akcje-przesylka')

afterAll(async () => {
  await db.$disconnect()
})

const ENV = { CUSTOMER_DATA_KEYS: `1:${'5'.repeat(64)}` }
const POLA = { numer: 1, regulaId: 'regula1', rodzaj: 'DOSYLKA', powod: 'reklamacja: brak produktu', gabaryt: 'A', koszt: '', potwierdzam: true, potwierdzone: [] }

beforeEach(async () => {
  vi.stubEnv('CUSTOMER_DATA_KEYS', ENV.CUSTOMER_DATA_KEYS)
  await truncateAll()
  await seedBase(db)
  // konto DPD z włączonym nadawaniem (bez sieci: host nadania na atrapie)
  await db.carrierRule.updateMany({ where: { carrier: 'DPD' }, data: { shippingModule: 'DPD_BEZPOSREDNIO', adapterKey: 'dpd.services.zapis.v1', config: { baseUrl: DPD_DEMO, payerFid: DPD_FID, zapisWlaczony: true } } })
})

async function dosylka(etykieta: boolean): Promise<{ orderId: string; id: string }> {
  const pid = await product(db, `HERB-${Math.random().toString(36).slice(2, 8)}`, 50)
  const orderId = (await ingestOrder(db, order([{ productId: pid, qty: 1, unitPriceGross: 30 }], { deliveryMethod: 'Kurier DPD', paymentState: 'PAID', paymentMethod: 'Przelew' }), { now: T0 })).orderId!
  await db.order.update({ where: { id: orderId }, data: { status: 'ODEBRANE' } })
  const s = await sys.shipment.create({
    data: { organizationId: ORG_A, orderId, packageNo: 1, extraNo: 1, extraKind: 'DOSYLKA', extraReason: 'reklamacja: brak produktu', reference: `ref-okno-${orderId}`, adapterKey: 'dpd.services.zapis.v1', carrier: 'DPD', state: 'UTWORZONA', trackingNumber: '00000000000777U', createdAt: T0 },
  })
  if (etykieta) await sys.shipment.update({ where: { id: s.id }, data: { ...zaszyfrujEtykiete(ENV, ORG_A, s.id, Buffer.from('%PDF-1.4 fikcyjna')), labelFormat: 'PDF', labelFetchedAt: T0 } })
  host.przesylka = s
  return { orderId, id: s.id }
}

describe('„Dodaj przesyłkę”: druk etykiety nowej przesyłki z okna', () => {
  it('utworzona z etykietą: id nowej przesyłki do druku; bez etykiety: powód nieaktywnego druku', async () => {
    const z = await dosylka(true)
    const w = await dodajPrzesylkeAkcja(z.orderId, POLA)
    expect(w.blad).toBeNull()
    expect(w.info).toContain('00000000000777U')
    expect(w.dodatkowa).toEqual({ id: z.id, powod: null })

    const bez = await dosylka(false)
    const w2 = await dodajPrzesylkeAkcja(bez.orderId, POLA)
    expect(w2.dodatkowa).toEqual({ id: bez.id, powod: POWOD_BEZ_ETYKIETY_DODATKOWEJ })
  })
})
