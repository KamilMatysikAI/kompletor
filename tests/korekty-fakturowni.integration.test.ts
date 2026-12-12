import { afterAll, beforeEach, expect, it } from 'vitest'
import { PUSTY_REKORD } from '@/lib/klienci/rekord'
import { zapiszRekordKlienta } from '@/lib/klienci/zapis'
import { przebiegFakturowni } from '@/lib/fakturownia/zadanie'
import { packOrder } from '@/lib/rdzen/rozchod'
import { createReturn, receiveReturn, requestCorrection } from '@/lib/rdzen/zwroty'
import { ingestOrder } from '@/lib/rdzen/zamowienia'
import { kartaZwrotu } from '@/lib/zwroty/karta'
import { ORG_A, testDb, truncateAll } from './db'
import { AtrapaSprzedazy, skonfigurujObiegFakturowni } from './fakturownia-obieg-atrapa'
import { ACC, order, product, seedBase, stockOf } from './rdzen-fixtures'

const db = testDb()
const now = new Date('2026-10-15T10:00:00Z')
const env = { APP_ENCRYPTION_KEY: 'aa'.repeat(32), CUSTOMER_DATA_KEYS: '1:' + 'b'.repeat(64), CUSTOMER_LOOKUP_KEY: 'd'.repeat(64) }
const minutyPozniej = (ile: number) => new Date(+now + ile * 60_000)

beforeEach(async () => {
  await truncateAll(db)
  await seedBase(db)
  await db.warehouse.updateMany({ data: { stockSource: 'KOMPLETOR', wfirmaWarehouseId: null } })
  await db.channelConfig.updateMany({ where: ACC.WOO_SD, data: { statusMode: 'PRACA' } })
  await skonfigurujObiegFakturowni(db, env, now)
  const org = await db.organization.findFirstOrThrow({ select: { settings: true } })
  const ustawienia = org.settings as { fakturownia: { korekty?: boolean } }
  await db.organization.updateMany({ data: { settings: { ...ustawienia, fakturownia: { ...ustawienia.fakturownia, korekty: true } } } })
})

afterAll(() => db.$disconnect())

it('po decyzji operatora zapisuje korektę raz, odzyskuje po utracie odpowiedzi i czeka na KSeF', async () => {
  const api = new AtrapaSprzedazy()
  api.towary = [{ id: 101, name: 'Bombka', code: 'BOMBKA-1', tax: 23 }]
  api.ksef = true
  let korekta: Record<string, unknown> | null = null
  let posty = 0
  let ksefKorekty = false
  let wysylkaKsef = false
  async function fetch(url: string, init?: RequestInit): Promise<Response> {
    const { pathname, searchParams } = new URL(url)
    if (pathname === '/invoices.json' && init?.method === 'POST') {
      const body = JSON.parse(String(init.body))
      if (body.invoice.kind === 'correction') {
        posty++
        wysylkaKsef = body.gov_save_and_send === true
        const positions = body.invoice.positions.map((p: Record<string, unknown>) => ({
          ...p, correction_before: p.correction_before_attributes, correction_after: p.correction_after_attributes,
        }))
        korekta = { ...body.invoice, positions, price_gross: '-10.00', id: 600, number: 'KOR/600' }
        return new Response(null, { status: 503 })
      }
    }
    if (pathname === '/invoices/600.json') return Response.json(searchParams.has('fields[invoice]')
      ? ksefKorekty ? { gov_status: 'ok', gov_id: 'nr-testowy' } : { gov_status: 'processing' }
      : korekta)
    if (pathname === '/invoices.json' && searchParams.get('oid')?.startsWith('zwrot/'))
      return Response.json(korekta && korekta.oid === searchParams.get('oid') && searchParams.get('page') === '1' ? [korekta] : [])
    return api.fetch(url, init)
  }
  const przebieg = (czas = now) => przebiegFakturowni(db, { organizationId: ORG_A, secrets: { env, envFallback: false }, fetch, now: czas, minIntervalMs: 0 })
  const p = await product(db, 'BOMBKA-1', 10)
  const orderId = (await ingestOrder(db, order([{ productId: p, qty: 2 }], {
    channel: 'WOO_SD', totalGross: 20, wantInvoiceNip: true, paidAt: now, paidAmount: 20,
  }), { now })).orderId!
  await db.orderLine.updateMany({ where: { orderId }, data: { channelName: 'Bombka', vatRate: '23' } })
  await zapiszRekordKlienta(db, orderId, { ...PUSTY_REKORD,
    dostawa: { imieNazwisko: 'Jan Testowy', firma: null, ulica: 'Testowa 1', numerDomu: null, numerLokalu: null, kodPocztowy: '00-001', miasto: 'Testowo', kraj: 'PL' },
    faktura: { nazwa: 'Firma Testowa', nip: '5260001246', ulica: 'Testowa 1', kodPocztowy: '00-001', miasto: 'Testowo', kraj: 'PL' },
  }, { source: 'KANAL', fetchedAt: now, env })
  expect(await przebieg()).toMatchObject({ rezerwacje: { UTWORZONA: 1 }, bledy: [] })
  await packOrder(db, orderId, { now })
  await db.shipment.create({ data: {
    orderId, packageNo: 1, reference: 'PACZKA-1', adapterKey: 'shipx', carrier: 'PACZKOMATY', state: 'UTWORZONA',
    trackingNumber: '630123456789012345678901', labelFormat: 'PDF', labelFetchedAt: now,
    labelCiphertext: Buffer.from([8]), labelIv: Buffer.alloc(12), labelAuthTag: Buffer.alloc(16), labelKeyVersion: 1,
  } })
  expect(await przebieg()).toMatchObject({ dokumenty: { wystawione: 1 }, bledy: [] })
  const line = await db.orderLine.findFirstOrThrow({ where: { orderId } })
  const z = await createReturn(db, orderId, [{ orderLineId: line.id, qty: 1 }], { now })
  await receiveReturn(db, z, 'NA_STAN', { now })
  const magazyn = await stockOf(db, p)
  expect(await kartaZwrotu(db, z)).toMatchObject({ korekta: { zlecenie: true, doKsef: true } })
  expect((await przebieg()).bledy).toEqual([])
  expect(posty).toBe(0)
  await db.channelConfig.updateMany({ where: ACC.WOO_SD, data: { statusMode: 'CIEN' } })
  await expect(requestCorrection(db, z, { fakturownia: true })).rejects.toThrow('tryb Aktywny')
  await db.channelConfig.updateMany({ where: ACC.WOO_SD, data: { statusMode: 'PRACA' } })
  await requestCorrection(db, z, { fakturownia: true, actorId: 'user:operator' })
  expect((await przebieg()).korekty).toMatchObject({ wToku: 1 })
  expect(await db.return.findUnique({ where: { id: z } })).toMatchObject({ status: 'KOREKTA', correctionState: 'UNKNOWN' })
  expect(posty).toBe(1)
  expect(wysylkaKsef).toBe(true)
  expect(korekta).toMatchObject({ kind: 'correction', exclude_from_stock_level: true, positions: [{ quantity: '-1', total_price_gross: '-10.00' }] })
  expect((await przebieg(minutyPozniej(1))).korekty).toMatchObject({ odzyskane: 0, wystawione: 0 })
  ksefKorekty = true
  expect((await przebieg(minutyPozniej(3))).korekty).toMatchObject({ odzyskane: 1, wystawione: 0 })
  expect(await db.return.findUnique({ where: { id: z } })).toMatchObject({ status: 'ZAKONCZONY', correctionState: 'ISSUED', correctionDocId: '600', lastError: null })
  await expect(requestCorrection(db, z, { fakturownia: true })).rejects.toThrow('raz')
  const kolejny = await createReturn(db, orderId, [{ orderLineId: line.id, qty: 1 }], { now })
  await receiveReturn(db, kolejny, 'USZKODZONE', { now })
  await expect(requestCorrection(db, kolejny, { fakturownia: true })).rejects.toThrow('Inny zwrot')
  expect(await stockOf(db, p)).toEqual(magazyn)
  expect(posty).toBe(1)
})
