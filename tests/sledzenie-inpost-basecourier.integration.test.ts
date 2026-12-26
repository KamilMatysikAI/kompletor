// paczki InPost nadane przez Base Courier w przebiegu śledzenia: stan z publicznego śledzenia InPost, a przy błędzie albo
// nieznanym numerze dotychczasowa droga (Base Courier). Atrapa InPost i Base Courier, baza testowa, dane fikcyjne, zero
// połączeń z przewoźnikami.
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Prisma } from '@prisma/client'
import { sledzeniePrzesylek } from '@/lib/pakowanie/wyslane-po-przyjezdzie'
import { ingestOrder } from '@/lib/rdzen/zamowienia'
import { BASE_COURIER_ZAPIS_KEY } from '@/lib/adaptery/basecourier-zapis'
import { zapiszAutomatyWysylki, zapiszRegulyDrogi } from '@/lib/wysylka/automaty'
import { ALERT_ZWROT_PRZESYLKI } from '@/lib/wysylka/reguly-drogi'
import { INPOST_SLEDZENIE_URL } from '@/lib/wysylka/sledzenie-inpost'
import { BC_KEY, BC_LOGIN, BC_SANDBOX } from './basecourier-atrapa'
import { sledzenieAtrapa } from './dpd-info-atrapa'
import { testDb, truncateAll } from './db'
import { order, product, seedBase, T0 } from './rdzen-fixtures'

const db = testDb()
afterAll(() => db.$disconnect())

const H = 3600_000
const ENV = { EKRANY_PRACA: '1', BASE_COURIER_LOGIN: BC_LOGIN, BASE_COURIER_API_KEY: BC_KEY }
const teraz = () => new Date(Date.now() + 3 * H)
/** Czas zdarzenia u InPost: po utworzeniu przesyłki, przed odczytem. */
const zaGodzin = (h: number) => new Date(Date.now() + h * H).toISOString()

let bc: ReturnType<typeof sledzenieAtrapa>
let inpostCalls: string[]
let inpost: (numer: string) => Response
const deps = (now = teraz) => ({
  fetch: async (url: string, init?: RequestInit) => {
    if (!url.startsWith(`${INPOST_SLEDZENIE_URL}/`)) return bc.fetchImpl(url, init)
    const numer = url.slice(INPOST_SLEDZENIE_URL.length + 1)
    inpostCalls.push(numer)
    return inpost(numer)
  },
  env: ENV,
  secrets: { env: ENV, envFallback: true },
  now,
  inpost: { retry: { attempts: 1, baseDelayMs: 0 } },
})

let nr = 0
/** Zamówienie Paczkomaty po „Wysłane” (albo „Do wysłania”) z przesyłką Base Courier i zamrożonym stanem „Przekazana”. */
async function paczkaBc(status: 'WYSLANE' | 'DO_WYSLANIA' = 'WYSLANE') {
  const pid = await product(db, `P-${++nr}-${Math.random().toString(36).slice(2, 6)}`, 50)
  const r = await ingestOrder(db, order([{ productId: pid, qty: 1, unitPriceGross: 30 }], { paymentState: 'PAID' }), { now: T0 })
  const id = r.orderId!
  await db.order.update({ where: { id }, data: { carrier: 'PACZKOMATY', status } })
  await db.invoiceAttempt.create({ data: { orderId: id, packageNo: 1, attemptNo: 1, idExternal: `${id}/1/1`, state: 'ISSUED', wfirmaDocId: `FV/T/${nr}` } })
  const bcId = String(24_600_000 + nr)
  const numer = `6000000000000000000${10_000 + nr}`
  const s = await db.shipment.create({
    data: {
      orderId: id,
      packageNo: 1,
      reference: `ref-${id}`,
      state: 'UTWORZONA',
      adapterKey: 'basecourier.zapis.v1',
      carrier: 'PACZKOMATY',
      externalRef: bcId,
      trackingNumber: numer,
      ...(status === 'WYSLANE' ? { trackState: 'PRZEKAZANA' as const, trackStateSince: T0, handedOverAt: new Date(), carrierStatus: 'adopted_at_source_branch' } : {}),
    },
  })
  return { id, sid: s.id, bcId, numer }
}
const przesylka = (id: string) => db.shipment.findUniqueOrThrow({ where: { id } })

beforeEach(async () => {
  await truncateAll(db)
  await seedBase(db)
  await db.channelConfig.updateMany({ where: { channel: 'WOO', channelAccountId: 'sd' }, data: { adapterKey: 'fake.v1', statusMode: 'PRACA', trackingMode: 'PRACA', config: { zapisWlaczony: true } as Prisma.InputJsonValue } })
  await db.carrierRule.updateMany({ where: { carrier: 'PACZKOMATY' }, data: { shippingModule: 'BASE_COURIER', adapterKey: 'basecourier.zapis.v1', config: { baseUrl: BC_SANDBOX, zapisWlaczony: true } } })
  await zapiszAutomatyWysylki(db, { wyslanePoPrzyjezdzie: true, sledzenie: true, anulowanieWKanale: true, sledzenieDoDoreczenia: true }, 'u-admin')
  bc = sledzenieAtrapa()
  inpostCalls = []
  inpost = () => new Response('{}', { status: 404 })
})

describe('paczka InPost z Base Courier w przebiegu śledzenia', () => {
  it('zamrożona „Przekazana”, InPost: returned_to_sender = „Zwrot” na osi z kodem; Base Courier niepytany, następny przebieg nie pyta', async () => {
    const p = await paczkaBc()
    bc.bcStatusy.set(p.bcId, [{ status: 'adopted_at_source_branch', kod: 2 }])
    const czas = zaGodzin(2)
    inpost = () => Response.json({ status: 'returned_to_sender', tracking_details: [{ status: 'returned_to_sender', datetime: czas }, { status: 'adopted_at_source_branch', datetime: zaGodzin(1) }] })

    expect(await sledzeniePrzesylek(db, deps())).toMatchObject({ sprawdzone: 1, przeniesione: 0, bledy: [] })
    expect(inpostCalls).toEqual([p.numer])
    expect(bc.bcCalls).toEqual([])
    expect(await przesylka(p.sid)).toMatchObject({ trackState: 'ZWROT', carrierStatus: 'returned_to_sender', trackStateSince: new Date(czas), nextTrackAt: null, trackFailures: 0 })
    expect(await db.shipmentTrackEvent.findMany({ where: { shipmentId: p.sid }, select: { state: true, carrierCode: true, occurredAt: true } })).toEqual([{ state: 'ZWROT', carrierCode: 'returned_to_sender', occurredAt: new Date(czas) }])

    expect(await sledzeniePrzesylek(db, deps(() => new Date(teraz().getTime() + 48 * H)))).toMatchObject({ sprawdzone: 0 })
    expect(inpostCalls).toHaveLength(1)
  })

  const BLAD_500 = 'Śledzenie InPost: 1 odczyt nieudany; paczki przekazane czekają do następnego przebiegu, pozostałe poszły drogą modułu (pierwszy błąd: HTTP 500)'

  it('InPost 500 przy paczce już przekazanej: paczka czeka do następnego przebiegu, Base Courier niepytany, stan bez zmian', async () => {
    const p = await paczkaBc()
    bc.bcStatusy.set(p.bcId, [{ status: 'sent_from_source_branch', kod: 2 }])
    inpost = () => new Response('awaria', { status: 500 })
    expect(await sledzeniePrzesylek(db, deps())).toMatchObject({ sprawdzone: 0, bledy: [BLAD_500] })
    expect(inpostCalls).toHaveLength(1)
    expect(bc.bcCalls).toEqual([])
    expect(await przesylka(p.sid)).toMatchObject({ trackState: 'PRZEKAZANA', carrierStatus: 'adopted_at_source_branch', trackFailures: 0 })
    expect(await db.shipmentTrackEvent.count({ where: { shipmentId: p.sid } })).toBe(0)
    // InPost wraca: ta sama paczka pytana po zwykłym odstępie między odczytami, bez dodatkowej kary za błąd
    const czas = zaGodzin(2)
    inpost = () => Response.json({ status: 'delivered', tracking_details: [{ status: 'delivered', datetime: czas }] })
    expect(await sledzeniePrzesylek(db, deps(() => new Date(teraz().getTime() + H)))).toMatchObject({ sprawdzone: 1, bledy: [] })
    expect((await przesylka(p.sid)).trackState).toBe('DORECZONA')
  })

  it('InPost 500 w kolejce „Do wysłania”: droga Base Courier w tym samym przebiegu, błąd jedną linią w wyniku', async () => {
    const p = await paczkaBc('DO_WYSLANIA')
    bc.bcStatusy.set(p.bcId, [{ status: 'sent_from_source_branch', kod: 2 }])
    inpost = () => new Response('awaria', { status: 500 })
    expect(await sledzeniePrzesylek(db, deps())).toMatchObject({ sprawdzone: 1, bledy: [BLAD_500] })
    expect(bc.bcCalls.map((c) => [c.endpoint, c.id])).toEqual([['getWaybillTracking.json', p.bcId]])
    expect((await przesylka(p.sid)).carrierStatus).toBe('sent_from_source_branch')
  })

  it('delivered po zwrocie w historii InPost = „Zwrot” na osi, nie „Doręczona”', async () => {
    const p = await paczkaBc()
    const zwrot = zaGodzin(2)
    inpost = () => Response.json({ status: 'delivered', tracking_details: [{ status: 'delivered', datetime: zaGodzin(2.5) }, { status: 'returned_to_sender', datetime: zwrot }, { status: 'ready_to_pickup', datetime: zaGodzin(1) }] })
    expect(await sledzeniePrzesylek(db, deps())).toMatchObject({ sprawdzone: 1, bledy: [] })
    expect(await przesylka(p.sid)).toMatchObject({ trackState: 'ZWROT', trackStateSince: new Date(zwrot), deliveredAt: null })
  })

  it('InPost nie zna numeru (404): droga Base Courier bez błędu', async () => {
    const p = await paczkaBc()
    bc.bcStatusy.set(p.bcId, [{ status: 'sent_from_source_branch', kod: 2 }])
    expect(await sledzeniePrzesylek(db, deps())).toMatchObject({ sprawdzone: 1, bledy: [] })
    expect(bc.bcCalls).toHaveLength(1)
    expect((await przesylka(p.sid)).carrierStatus).toBe('sent_from_source_branch')
  })

  it('InPost nie zna numeru, Base Courier podaje returned_to_sender: „Zwrot” na osi i jedno powiadomienie dla biura', async () => {
    await zapiszAutomatyWysylki(db, { wyslanePoPrzyjezdzie: true, sledzenie: true, anulowanieWKanale: true, sledzenieDoDoreczenia: true, odebranePoDoreczeniu: true, powiadomieniaODrodze: true }, 'u-admin')
    await zapiszRegulyDrogi(db, { [BASE_COURIER_ZAPIS_KEY]: true }, [BASE_COURIER_ZAPIS_KEY], 'u-admin')
    const p = await paczkaBc()
    // doręczenie po zwrocie = paczka oddana nadawcy: nie „Odebrane”
    bc.bcStatusy.set(p.bcId, [{ status: 'delivered', kod: 5, delivered: true }, { status: 'returned_to_sender', kod: 2 }, { status: 'collected_from_sender', kod: 2 }])
    expect(await sledzeniePrzesylek(db, deps())).toMatchObject({ sprawdzone: 1, bledy: [] })
    expect(await przesylka(p.sid)).toMatchObject({ trackState: 'ZWROT', deliveredAt: null, nextTrackAt: null, trackRulesPending: false })
    expect((await db.order.findUniqueOrThrow({ where: { id: p.id } })).status).toBe('WYSLANE')
    expect(await db.alert.findMany({ where: { kind: ALERT_ZWROT_PRZESYLKI }, select: { ref: true, closedAt: true } })).toEqual([{ ref: p.id, closedAt: null }])
  })

  it('InPost nie zna numeru, Base Courier podaje ready_to_pickup: „W punkcie” na osi; nieznany kod potem nie zmienia stanu', async () => {
    const p = await paczkaBc()
    bc.bcStatusy.set(p.bcId, [{ status: 'ready_to_pickup', kod: 8 }, { status: 'collected_from_sender', kod: 2 }])
    expect(await sledzeniePrzesylek(db, deps())).toMatchObject({ sprawdzone: 1, bledy: [] })
    expect(await przesylka(p.sid)).toMatchObject({ trackState: 'W_PUNKCIE', carrierStatus: 'ready_to_pickup' })

    const log = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      bc.bcStatusy.set(p.bcId, [{ status: 'nowy_kod_testowy', kod: 0 }])
      expect(await sledzeniePrzesylek(db, deps(() => new Date(teraz().getTime() + 7 * H)))).toMatchObject({ sprawdzone: 1, bledy: [] })
      expect(await przesylka(p.sid)).toMatchObject({ trackState: 'W_PUNKCIE', carrierStatus: 'nowy_kod_testowy', deliveredAt: null, trackingStoppedAt: null })
      expect(log).toHaveBeenCalledTimes(1)
    } finally {
      log.mockRestore()
    }
  })

  it.each([
    [6, 'NIEZNANY'],
    [9, 'PROBLEM'],
  ] as const)('kolejka „Do wysłania”, sam kod wspólny %i: zamówienie zostaje, odpytywanie trwa, późniejsze doręczenie dochodzi', async (kod, trackState) => {
    const log = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      const p = await paczkaBc('DO_WYSLANIA')
      const status = async () => (await db.order.findUniqueOrThrow({ where: { id: p.id } })).status
      const wpis = { status: 'KOD-INNEGO', kod }
      bc.bcStatusy.set(p.bcId, [wpis])
      expect(await sledzeniePrzesylek(db, deps())).toMatchObject({ sprawdzone: 1, przeniesione: 0, bledy: [] })
      expect(await status()).toBe('DO_WYSLANIA')
      const po = await przesylka(p.sid)
      expect(po).toMatchObject({ trackState, handedOverAt: null, deliveredAt: null, trackingStoppedAt: null })
      expect(po.nextTrackAt).not.toBeNull()

      // ten sam kod w kolejnym przebiegu: paczka dalej pytana
      expect(await sledzeniePrzesylek(db, deps(() => new Date(teraz().getTime() + 7 * H)))).toMatchObject({ sprawdzone: 1, przeniesione: 0, bledy: [] })
      expect(await status()).toBe('DO_WYSLANIA')
      expect(bc.bcCalls).toHaveLength(2)

      bc.bcStatusy.set(p.bcId, [{ status: 'KOD-DORECZENIA', kod: 5, delivered: true }, wpis])
      expect(await sledzeniePrzesylek(db, deps(() => new Date(teraz().getTime() + 14 * H)))).toMatchObject({ sprawdzone: 1, przeniesione: 1, bledy: [] })
      expect(await status()).toBe('WYSLANE')
      const koniec = await przesylka(p.sid)
      expect(koniec.trackState).toBe('DORECZONA')
      expect(koniec.deliveredAt).not.toBeNull()
    } finally {
      log.mockRestore()
    }
  })

  it('kolejka „Do wysłania”: odebrana przez kuriera w InPost = „Wysłane”', async () => {
    const p = await paczkaBc('DO_WYSLANIA')
    inpost = () => Response.json({ status: 'collected_from_sender', tracking_details: [{ status: 'collected_from_sender', datetime: zaGodzin(1) }] })
    expect(await sledzeniePrzesylek(db, deps())).toMatchObject({ sprawdzone: 1, przeniesione: 1, bledy: [] })
    expect((await db.order.findUniqueOrThrow({ where: { id: p.id } })).status).toBe('WYSLANE')
    expect(bc.bcCalls).toEqual([])
  })
})
