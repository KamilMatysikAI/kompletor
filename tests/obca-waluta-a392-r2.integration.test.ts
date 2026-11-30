// automat KSeF nie bierze w kółko zamówień w obcej walucie (ślad raz,
// zamówienia w PLN nie wypadają z partii), podgląd KSeF na karcie podaje powód waluty zamiast „Przygotuj”, a faktura
// robocza (`scripts/faktura-robocza.ts`, `wystawRobocza`) odmawia zamówieniu w obcej walucie bez żądania do wFirmy.
// Dane fikcyjne, zero połączeń zewnętrznych.
import type { Order } from '@prisma/client'
import { afterAll, beforeEach, describe, expect, it } from 'vitest'
import { parseUstawieniaDokumentow } from '@/lib/dokumenty/ustawienia'
import { podgladKsef } from '@/lib/ksef/szkice'
import { kandydaciKsef } from '@/lib/ksef/wysylka'
import { ALERT_FAKTURA_OBCA_WALUTA, FAKTURA_OBCA_WALUTA, powodFakturyRecznej } from '@/lib/rdzen/waluta'
import { ingestOrder } from '@/lib/rdzen/zamowienia'
import { wystawRobocza } from '@/lib/wfirma/faktura-robocza'
import { WfirmaReadOnly } from '@/lib/zrodla/wfirma'
import { WfirmaZapis } from '@/lib/zrodla/wfirma-zapis'
import { ORG_A, testDb, testSystemDb, truncateAll } from './db'
import { order, product, seedBase, T0 } from './rdzen-fixtures'

const db = testDb()
const sys = testSystemDb()
afterAll(async () => {
  await db.$disconnect()
})

const M = 60_000
const at = (ms: number) => new Date(T0.getTime() + ms)
const POWOD_CZK = powodFakturyRecznej('CZK')

const KSEF = {
  faktury: { program: 'ksef', fakturyWlaczone: true, fakturyWlaczoneOd: T0.toISOString(), wystawiajPrzy: 'SPAKOWANE' },
  ksef: { sprzedawca: { nip: '1111111111', nazwa: 'Sprzedawca Testowy sp. z o.o.', adres: { linia1: 'ul. Fikcyjna 1', linia2: '00-001 Warszawa' } }, seriaKod: 'FV' },
}

/** Waluta zamówienia głównego: paczka dodatkowa dostaje ją przy założeniu (lib/rdzen/brakuje.ts, edycja.ts). */
const walutaGlownego = async (id: string) => (await db.order.findUniqueOrThrow({ where: { id }, select: { currency: true } })).currency

async function kopiaKanalu(o: Pick<Order, 'id' | 'channel' | 'channelAccountId' | 'externalId'>, currency: string): Promise<void> {
  // waluta zamówienia to kolumna `Order.currency` (odczyt kanału zapisuje ją przy przyjęciu); kopia ma tę samą
  await db.order.update({ where: { id: o.id }, data: { currency } })
  await db.channelOrderSnapshot.create({
    data: {
      channel: o.channel,
      channelAccountId: o.channelAccountId,
      externalId: o.externalId,
      revision: '1',
      channelStatus: 'READY_FOR_PROCESSING',
      lifecycle: 'OPEN',
      paymentState: 'PAID',
      totalGross: 10,
      currency,
      lineCount: 1,
      warnings: [],
      createdAtChannel: T0,
      firstSeenAt: T0,
      lastSeenAt: T0,
      orderId: o.id,
    },
  })
}

let n = 0
/** Zamówienie Allegro (1 × 10,00) z kopią kanału w danej walucie (null = bez kopii). */
async function zamowienie(waluta: string | null, over: Parameters<typeof order>[1] = {}): Promise<Order> {
  n++
  const p = await product(db, `TEST-R2-${n}`, 5)
  const r = await ingestOrder(db, order([{ productId: p, qty: 1, unitPriceGross: 10 }], { channel: 'ALLEGRO', totalGross: 10, wantInvoiceNip: true, ...over }), { now: T0 })
  const o = await db.order.findUniqueOrThrow({ where: { id: r.orderId! } })
  if (waluta) await kopiaKanalu(o, waluta)
  return o
}

/** Zamówienie, które doszło do momentu wystawienia (status i zdarzenie po chwili włączenia faktur). */
async function spakowane(o: Order, ms: number): Promise<void> {
  await db.order.update({ where: { id: o.id }, data: { status: 'SPAKOWANE' } })
  await db.orderEvent.create({ data: { orderId: o.id, kind: 'SPAKOWANE', actorId: 'test', createdAt: at(ms) } })
}

beforeEach(async () => {
  await truncateAll(db)
  await seedBase(db)
  await sys.organization.update({ where: { id: ORG_A }, data: { settings: KSEF as never } })
  n = 0
})

const slady = (orderId: string) => db.orderEvent.count({ where: { orderId, kind: FAKTURA_OBCA_WALUTA } })

describe('automat KSeF: kandydaci bez zamówień w obcej walucie', () => {
  it('ponad 20 zamówień w CZK nie wypycha zamówień w PLN z partii; ślad i alert raz, drugi przebieg ich nie bierze', async () => {
    const czk: Order[] = []
    for (let i = 0; i < 22; i++) {
      const o = await zamowienie('CZK')
      await spakowane(o, M)
      czk.push(o)
    }
    // zamówienia PLN zmieniane później (na końcu kolejności „najstarsze najpierw”) i bez kopii kanału (= PLN)
    const pln = await zamowienie('PLN')
    await spakowane(pln, 2 * M)
    const bezKopii = await zamowienie(null)
    await spakowane(bezKopii, 2 * M)

    const u = parseUstawieniaDokumentow(KSEF as never)
    const p1 = await kandydaciKsef(db, u, 20, 'system:worker')
    expect(p1.map((k) => k.id).sort()).toEqual([pln.id, bezKopii.id].sort())
    for (const o of czk) expect(await slady(o.id)).toBe(1)
    expect(await db.alert.count({ where: { kind: ALERT_FAKTURA_OBCA_WALUTA } })).toBe(22)
    expect((await db.orderEvent.findFirstOrThrow({ where: { orderId: czk[0]!.id, kind: FAKTURA_OBCA_WALUTA } })).data).toMatchObject({ waluta: 'CZK', powod: POWOD_CZK })

    const p2 = await kandydaciKsef(db, u, 20, 'system:worker')
    expect(p2.map((k) => k.id).sort()).toEqual([pln.id, bezKopii.id].sort())
    for (const o of czk) expect(await slady(o.id)).toBe(1)
    expect(await db.alert.count({ where: { kind: ALERT_FAKTURA_OBCA_WALUTA } })).toBe(22)
  })

  it('limit partii liczy tylko zamówienia w PLN', async () => {
    for (let i = 0; i < 3; i++) await spakowane(await zamowienie('CZK'), M)
    const pln: string[] = []
    for (let i = 0; i < 3; i++) {
      const o = await zamowienie('PLN')
      await spakowane(o, M)
      pln.push(o.id)
    }
    const k = await kandydaciKsef(db, parseUstawieniaDokumentow(KSEF as never), 2, 'system:worker')
    expect(k).toHaveLength(2)
    for (const x of k) expect(pln).toContain(x.id)
  })

  it('paczka dodatkowa numeru z własnym `#` („…#1#dosle-2”) dziedziczy CZK i też odpada', async () => {
    const g = await zamowienie('CZK', { externalId: 'TEST-R2#1' })
    const p = await zamowienie(null)
    const paczka = await db.order.update({ where: { id: p.id }, data: { externalId: `${g.externalId}#dosle-2`, parentOrderId: g.id, packageNo: 2, currency: await walutaGlownego(g.id) } })
    await spakowane(paczka, M)
    expect(await kandydaciKsef(db, parseUstawieniaDokumentow(KSEF as never), 20, 'system:worker')).toEqual([])
    expect(await slady(paczka.id)).toBe(1)
  })
})

describe('podgląd KSeF na karcie', () => {
  it('CZK: „nie dotyczy” z powodem waluty (bez przycisku „Przygotuj”); PLN bez zmian', async () => {
    const czk = await zamowienie('CZK')
    const pln = await zamowienie('PLN')
    expect(await podgladKsef(db, czk.id)).toMatchObject({ nieDotyczy: POWOD_CZK, zapisany: null })
    expect(await podgladKsef(db, pln.id)).toMatchObject({ nieDotyczy: null, zapisany: null })
  })
})

describe('faktura robocza (scripts/faktura-robocza.ts)', () => {
  it('zamówienie w CZK: odmowa z powodem waluty, bez żadnego żądania do wFirmy', async () => {
    await sys.organization.update({ where: { id: ORG_A }, data: { settings: { faktury: { kodyVat: { '23': 222 }, seriaId: '1' } } as never } })
    const czk = await zamowienie('CZK')
    let zadania = 0
    const fetch = (async () => {
      zadania++
      throw new Error('bez sieci w teście')
    }) as never
    const klucze = { accessKey: 'a', secretKey: 's', appKey: 'p', companyId: '1' }
    const w = await wystawRobocza(db, czk.id, { odczyt: new WfirmaReadOnly(klucze, fetch, 0), zapis: new WfirmaZapis(klucze, fetch, 0), odbiorca: async () => null })
    expect(w).toEqual({ kind: 'ODMOWA', message: POWOD_CZK })
    expect(zadania).toBe(0)
  })
})
