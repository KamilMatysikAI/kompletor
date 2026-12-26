// Link do płatności PayU (A-572 cz. 1): ustawienia, utworzenie i anulowanie linku, strona /zaplac, rozpoczęcie płatności
// i rozliczenie powiadomień. PayU wyłącznie jako atrapa HTTP (podmieniony fetch), klucze testowe.
import { createHash, randomBytes } from 'node:crypto'
import type { PrismaClient } from '@prisma/client'
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { nadplataDoPotwierdzenia, rozliczenie } from '@/lib/karta/platnosci'
import { czytajUstawieniaPayu, konfiguracjaPayu, SEKRETY_PAYU, zapiszUstawieniaPayu } from '@/lib/platnosci-online/konfiguracja'
import {
  ALERT_PLATNOSC_ONLINE,
  aktywnyLink,
  anulujLink,
  kluczBleduZapisu,
  linkiZamowienia,
  obsluzPowiadomieniePayu,
  STARTY_NA_IP,
  resetujLimityLinkow,
  rozliczWplate,
  rozpocznijPlatnosc,
  skrotTokenu,
  stronaLinku,
  STARTY_NA_TOKEN,
  utworzLink,
  wygasLinki,
  type ZaleznosciLinku,
} from '@/lib/platnosci-online/link'
import { wyczyscPamiecTokenu } from '@/lib/platnosci-online/payu'
import { flagsOf, mergeFlags } from '@/lib/rdzen/rezerwacja'
import { ALERT_PLATNOSC_PO_ANULOWANIU } from '@/lib/rdzen/wplata-klienta'
import { cancelOrder, ingestOrder } from '@/lib/rdzen/zamowienia'
import { deleteSecret } from '@/lib/sekrety'
import { crossOrgLeaks, ORG_A, ORG_B, testDb, testSystemDb, truncateAll } from './db'
import { order, product, seedBase, T0 } from './rdzen-fixtures'

vi.mock('server-only', () => ({}))

const db = testDb()
const dbB = testDb({ organizationId: ORG_B })
const sys = testSystemDb()
afterAll(async () => {
  await db.$disconnect()
  await dbB.$disconnect()
})

const ENV = { EKRANY_PRACA: '1', APP_ENCRYPTION_KEY: randomBytes(32).toString('hex'), APP_PUBLIC_URL: 'https://panel.example.com', APP_MODE: 'self-host' }
const KLUCZ_A = 'drugi_klucz_a'
const KLUCZ_B = 'drugi_klucz_b'
const POS_A = '300746'
const POS_B = '300747'
const AKTOR = 'user:u-test'

// ─── atrapa PayU: token, zakładanie zamówień, odczyt (status i kwota ustawiane przez test) ───
type ZamPayu = { ext: string; kwota: string; waluta: string; status: string }
let zamowieniaPayu = new Map<string, ZamPayu>()
let licznik = 0
const fakeFetch = (async (url: string | URL | Request, init?: RequestInit) => {
  const u = String(url)
  if (u.endsWith('/pl/standard/user/oauth/authorize')) return Response.json({ access_token: 'tok', expires_in: 43199 })
  if (u.endsWith('/api/v2_1/orders') && init?.method === 'POST') {
    const b = JSON.parse(String(init.body)) as { extOrderId: string; totalAmount: string; currencyCode: string }
    const orderId = `PAYU${String(++licznik).padStart(8, '0')}`
    zamowieniaPayu.set(orderId, { ext: b.extOrderId, kwota: b.totalAmount, waluta: b.currencyCode, status: 'NEW' })
    return new Response(JSON.stringify({ status: { statusCode: 'SUCCESS' }, redirectUri: `https://merch.snd.payu.example/pay/?orderId=${orderId}`, orderId }), { status: 302, headers: { 'content-type': 'application/json' } })
  }
  const m = /\/api\/v2_1\/orders\/([A-Za-z0-9]+)$/.exec(u)
  if (m) {
    const z = zamowieniaPayu.get(m[1]!)
    if (!z) return new Response('{}', { status: 404 })
    return Response.json({ orders: [{ orderId: m[1], extOrderId: z.ext, status: z.status, totalAmount: z.kwota, currencyCode: z.waluta }] })
  }
  return new Response('nie', { status: 404 })
}) as typeof fetch

const logi: string[] = []
const deps = (extra: Partial<ZaleznosciLinku> = {}): ZaleznosciLinku => ({
  sys: () => sys,
  orgDb: (id) => (id === ORG_A ? db : id === ORG_B ? dbB : testDb({ organizationId: id })),
  env: ENV,
  fetch: fakeFetch,
  log: (m) => logi.push(m),
  ...extra,
})

async function wlacz(d: PrismaClient = db, posId = POS_A, secondKey = KLUCZ_A): Promise<void> {
  const r = await zapiszUstawieniaPayu(d, { wlaczone: 'on', posId, sandbox: 'on', waznoscDni: '14', secondKey, clientId: posId, clientSecret: 'sekret_testowy' }, AKTOR, ENV)
  expect(r).toMatchObject({ ok: true })
}

async function zamowienie(kwota: number, paymentState: 'UNPAID' | 'PAID' | 'COD' = 'UNPAID', d: PrismaClient = db): Promise<string> {
  const a = await product(d, `PL-${Math.random().toString(36).slice(2, 8)}`, 10)
  return (await ingestOrder(d, order([{ productId: a, qty: 1 }], { paymentState, totalGross: kwota }), { now: T0 })).orderId!
}

async function link(orderId: string, kwotaGr: number, powod = 'CALOSC', d: PrismaClient = db): Promise<{ token: string; id: string }> {
  const r = await utworzLink(d, { orderId, kwotaGr, tytul: 'Dopłata do zamówienia', powod, actorId: AKTOR }, ENV)
  if (!r.ok) throw new Error(r.blad)
  return { token: r.token, id: r.link.id }
}

/** Rozpoczęcie płatności: zwraca extOrderId i orderId nowej próby. */
async function start(token: string, ip = '203.0.113.5'): Promise<{ ext: string; payuId: string }> {
  const r = await rozpocznijPlatnosc(token, { ip }, deps())
  expect(r).toMatchObject({ ok: true })
  const p = await sys.paymentLinkAttempt.findFirstOrThrow({ where: { link: { tokenHash: skrotTokenu(token) } }, orderBy: { createdAt: 'desc' } })
  return { ext: p.extOrderId, payuId: p.payuOrderId! }
}

function cialoPowiadomienia(p: { ext: string; payuId: string }, status: string, o: { kwota?: string; waluta?: string; posId?: string } = {}): string {
  const z = zamowieniaPayu.get(p.payuId)
  return JSON.stringify({
    order: { orderId: p.payuId, extOrderId: p.ext, merchantPosId: o.posId ?? POS_A, currencyCode: o.waluta ?? z?.waluta ?? 'PLN', totalAmount: o.kwota ?? z?.kwota ?? '0', status, products: [] },
    localReceiptDateTime: '2026-12-10T12:58:14.828+01:00',
  })
}

const podpis = (cialo: string, klucz = KLUCZ_A) => `sender=checkout;signature=${createHash('md5').update(cialo + klucz).digest('hex')};algorithm=MD5;content=DOCUMENT`

async function powiadom(p: { ext: string; payuId: string }, status = 'COMPLETED', o: { kwota?: string; waluta?: string; klucz?: string; posId?: string } = {}) {
  const z = zamowieniaPayu.get(p.payuId)
  if (z && status === 'COMPLETED' && !o.kwota) z.status = 'COMPLETED'
  const cialo = cialoPowiadomienia(p, status, o)
  return obsluzPowiadomieniePayu({ cialo, naglowek: podpis(cialo, o.klucz) }, deps())
}

const wpisy = (orderId: string) => db.orderPayment.findMany({ where: { orderId }, orderBy: { createdAt: 'asc' } })

beforeEach(async () => {
  await truncateAll(db)
  await seedBase(db)
  await seedBase(dbB)
  for (const d of [db, dbB]) await d.channelConfig.updateMany({ where: { channel: 'WOO', channelAccountId: 'sd' }, data: { statusMode: 'PRACA' } })
  zamowieniaPayu = new Map()
  logi.length = 0
  wyczyscPamiecTokenu()
  resetujLimityLinkow()
})

describe('ustawienia PayU firmy', () => {
  it('walidacja, włączenie tylko z kompletem, klucze tylko jako „jest/brak”, dziennik bez wartości', async () => {
    expect(await zapiszUstawieniaPayu(db, { wlaczone: 'on', posId: '300746', sandbox: '', waznoscDni: '14' }, AKTOR, ENV)).toMatchObject({ ok: false, blad: expect.stringMatching(/trzy klucze/) })
    expect(await zapiszUstawieniaPayu(db, { wlaczone: '', posId: 'abc', sandbox: '', waznoscDni: '14' }, AKTOR, ENV)).toMatchObject({ ok: false, blad: expect.stringMatching(/same cyfry/) })
    expect(await zapiszUstawieniaPayu(db, { wlaczone: '', posId: '1', sandbox: '', waznoscDni: '120' }, AKTOR, ENV)).toMatchObject({ ok: false, blad: expect.stringMatching(/Ważność/) })
    expect(await zapiszUstawieniaPayu(db, { wlaczone: '', posId: '1', sandbox: '', waznoscDni: '7', secondKey: 'zły klucz ze spacją' }, AKTOR, ENV)).toMatchObject({ ok: false })
    await wlacz()
    const u = await czytajUstawieniaPayu(db)
    expect(u).toEqual({ wlaczone: true, posId: POS_A, sandbox: true, waznoscDni: 14, klucze: { secondKey: true, clientId: true, clientSecret: true }, kompletne: true })
    expect(JSON.stringify(u)).not.toMatch(/sekret_testowy|drugi_klucz/)
    // puste pola kluczy = bez zmiany zapisanych
    expect(await zapiszUstawieniaPayu(db, { wlaczone: 'on', posId: POS_A, sandbox: '', waznoscDni: '30' }, AKTOR, ENV)).toMatchObject({ ok: true, ustawienia: { sandbox: false, waznoscDni: 30, kompletne: true } })
    expect(await konfiguracjaPayu(db, ENV)).toMatchObject({ posId: POS_A, secondKey: KLUCZ_A, clientSecret: 'sekret_testowy', sandbox: false })
    const dziennik = await db.auditLog.findMany({ where: { entity: 'Organization.platnosciOnline' } })
    expect(dziennik).toHaveLength(2)
    expect(JSON.stringify(dziennik)).not.toMatch(/sekret_testowy|drugi_klucz/)
    // firma B nie widzi ustawień ani kluczy firmy A
    expect(await czytajUstawieniaPayu(dbB)).toMatchObject({ wlaczone: false, kompletne: false })
    expect(await konfiguracjaPayu(dbB, ENV, { nawetWylaczona: true })).toBeNull()
  })
})

describe('utworzenie i anulowanie linku', () => {
  it('wyłączony moduł, pobranie i anulowane zamówienie = odmowa; nowy link anuluje poprzedni; adres z tokenem na karcie', async () => {
    const id = await zamowienie(50)
    expect(await utworzLink(db, { orderId: id, kwotaGr: 5000, tytul: 'Zapłata', powod: 'CALOSC', actorId: AKTOR }, ENV)).toMatchObject({ ok: false, blad: expect.stringMatching(/wyłączone/) })
    await wlacz()
    expect(await utworzLink(db, { orderId: id, kwotaGr: 0, tytul: 'Zapłata', powod: 'CALOSC', actorId: AKTOR }, ENV)).toMatchObject({ ok: false })
    expect(await utworzLink(db, { orderId: id, kwotaGr: 5000, tytul: ' ', powod: 'CALOSC', actorId: AKTOR }, ENV)).toMatchObject({ ok: false })
    expect(await utworzLink(db, { orderId: id, kwotaGr: 5000, tytul: 'x', powod: 'INNY', actorId: AKTOR }, ENV)).toMatchObject({ ok: false })
    const pierwszy = await link(id, 5000)
    const drugi = await link(id, 4000, 'DOPLATA')
    const l = await db.paymentLink.findMany({ where: { orderId: id }, orderBy: { createdAt: 'asc' } })
    expect(l.map((x) => x.status)).toEqual(['ANULOWANY', 'AKTYWNY'])
    expect(l[0]!.sealedToken).toBeNull()
    // w bazie tylko skrót i szyfrogram, nigdy jawny token
    expect(JSON.stringify(l.map((x) => ({ ...x, amount: String(x.amount) })))).not.toContain(drugi.token)
    const a = await aktywnyLink(db, id, ENV)
    expect(a).toMatchObject({ id: drugi.id, kwotaGr: 4000, powod: 'DOPLATA', adres: `https://panel.example.com/zaplac/${drugi.token}` })
    expect(pierwszy.token).not.toBe(drugi.token)
    expect(await anulujLink(db, { orderId: id, actorId: AKTOR })).toEqual({ ok: true, zmiana: true })
    expect(await anulujLink(db, { orderId: id, actorId: AKTOR })).toEqual({ ok: true, zmiana: false })
    expect(await aktywnyLink(db, id, ENV)).toBeNull()
    expect((await db.orderEvent.findMany({ where: { orderId: id, kind: { startsWith: 'LINK_PLATNOSCI' } } })).map((e) => e.kind).sort()).toEqual([
      'LINK_PLATNOSCI_ANULOWANY',
      'LINK_PLATNOSCI_ANULOWANY',
      'LINK_PLATNOSCI_UTWORZONY',
      'LINK_PLATNOSCI_UTWORZONY',
    ])
    const pobranie = await zamowienie(50, 'COD')
    expect(await utworzLink(db, { orderId: pobranie, kwotaGr: 5000, tytul: 'x', powod: 'CALOSC', actorId: AKTOR }, ENV)).toMatchObject({ ok: false, blad: expect.stringMatching(/pobraniem/) })
    const anulowane = await zamowienie(50)
    await cancelOrder(db, anulowane, { actorId: AKTOR, now: T0 })
    expect(await utworzLink(db, { orderId: anulowane, kwotaGr: 5000, tytul: 'x', powod: 'CALOSC', actorId: AKTOR }, ENV)).toMatchObject({ ok: false, blad: expect.stringMatching(/anulowane/) })
  })

  it('jeden aktywny link na zamówienie pilnuje też indeks w bazie', async () => {
    await wlacz()
    const id = await zamowienie(50)
    await link(id, 5000)
    await expect(
      db.paymentLink.create({ data: { orderId: id, amount: '1.00', title: 't', reason: 'CALOSC', tokenHash: 'x'.repeat(64), expiresAt: new Date(Date.now() + 1000), actorId: AKTOR } }),
    ).rejects.toThrow()
  })
})

describe('strona /zaplac i rozpoczęcie płatności', () => {
  it('strona: dane bez danych klienta, zapis otwarcia; nieznany token = zgadywanie; po anulowaniu nieaktualny', async () => {
    await wlacz()
    const id = await zamowienie(50)
    const { token } = await link(id, 5000)
    const s = await stronaLinku(token, deps())
    expect(s).toMatchObject({ ok: true, stan: 'AKTYWNY', kwotaGr: 5000, waluta: 'PLN', tytul: 'Dopłata do zamówienia' })
    expect((await db.paymentLink.findFirstOrThrow({ where: { orderId: id } })).openedAt).not.toBeNull()
    expect(await stronaLinku('A'.repeat(43), deps())).toEqual({ ok: false, zgadywanie: true })
    expect(await stronaLinku('zly', deps())).toEqual({ ok: false, zgadywanie: true })
    await anulujLink(db, { orderId: id, actorId: AKTOR })
    expect(await stronaLinku(token, deps())).toMatchObject({ ok: true, stan: 'NIEAKTUALNY' })
  })

  it('„Zapłać”: nowa próba i zamówienie w PayU na kwotę linku; po terminie odmowa; limit startów na token', async () => {
    await wlacz()
    const id = await zamowienie(50)
    const { token } = await link(id, 1350, 'WYSYLKA')
    const r = await rozpocznijPlatnosc(token, { ip: '203.0.113.5' }, deps())
    expect(r).toMatchObject({ ok: true, url: expect.stringMatching(/^https:\/\/merch\.snd\.payu\.example\//) })
    const p = await db.paymentLinkAttempt.findFirstOrThrow({})
    expect(p).toMatchObject({ status: 'NEW', payuOrderId: expect.stringMatching(/^PAYU/), settledAt: null })
    expect(p.extOrderId).toMatch(/^KP[0-9A-F]{24}$/)
    expect(zamowieniaPayu.get(p.payuOrderId!)).toMatchObject({ kwota: '1350', waluta: 'PLN', ext: p.extOrderId })
    for (let i = 1; i < STARTY_NA_TOKEN; i++) expect((await rozpocznijPlatnosc(token, { ip: `198.51.100.${i}` }, deps())).ok).toBe(true)
    expect(await rozpocznijPlatnosc(token, { ip: '198.51.100.200' }, deps())).toMatchObject({ ok: false, limit: true })
    const id2 = await zamowienie(50)
    const l2 = await link(id2, 5000)
    const poTerminie = new Date(Date.now() + 15 * 86_400_000)
    expect(await rozpocznijPlatnosc(l2.token, { ip: '203.0.113.9' }, deps({ now: poTerminie }))).toMatchObject({ ok: false })
    expect(await rozpocznijPlatnosc('A'.repeat(43), { ip: '203.0.113.9' }, deps())).toMatchObject({ ok: false, zgadywanie: true })
  })
})

describe('powiadomienie PayU i rozliczenie wpłaty', () => {
  it('COMPLETED na całą kwotę: wpis WPLATA „PayU”, zamówienie opłacone, link opłacony; powtórzone = jeden wpis', async () => {
    await wlacz()
    const id = await zamowienie(50)
    const { token } = await link(id, 5000)
    const p = await start(token)
    expect(await powiadom(p, 'PENDING')).toMatchObject({ status: 200 })
    expect(await wpisy(id)).toHaveLength(0)
    expect(await powiadom(p)).toMatchObject({ status: 200, body: { ok: true, wynik: 'oplacone' } })
    expect(await powiadom(p)).toMatchObject({ status: 200, body: { duplikat: true } })
    expect(await rozliczWplate(db, (await db.paymentLinkAttempt.findFirstOrThrow({})).id, p.payuId)).toBe('duplikat')
    const w = await wpisy(id)
    expect(w).toHaveLength(1)
    expect(w[0]).toMatchObject({ kind: 'WPLATA', method: 'PayU', actorId: 'system:payu' })
    expect(String(w[0]!.amount)).toBe('50')
    const o = await db.order.findUniqueOrThrow({ where: { id } })
    expect(o.paymentState).toBe('PAID')
    expect((await db.paymentLink.findFirstOrThrow({ where: { orderId: id } })).status).toBe('OPLACONY')
    expect(await db.orderEvent.count({ where: { orderId: id, kind: 'WPLATA_PAYU' } })).toBe(1)
    // spóźnione PENDING po COMPLETED nie cofa statusu próby
    await powiadom(p, 'PENDING')
    expect((await db.paymentLinkAttempt.findFirstOrThrow({})).status).toBe('COMPLETED')
    expect(await stronaLinku(token, deps())).toMatchObject({ ok: true, stan: 'OPLACONY' })
  })

  it('wyścig dwóch powiadomień COMPLETED: jeden wpis', async () => {
    await wlacz()
    const id = await zamowienie(50)
    const p = await start((await link(id, 5000)).token)
    zamowieniaPayu.get(p.payuId)!.status = 'COMPLETED'
    const cialo = cialoPowiadomienia(p, 'COMPLETED')
    const [a, b] = await Promise.all([obsluzPowiadomieniePayu({ cialo, naglowek: podpis(cialo) }, deps()), obsluzPowiadomieniePayu({ cialo, naglowek: podpis(cialo) }, deps())])
    expect([a.status, b.status]).toEqual([200, 200])
    expect(await wpisy(id)).toHaveLength(1)
  })

  it('opłacone zamówienie: DOPLATA; częściowa wpłata nieopłaconego nie opłaca', async () => {
    await wlacz()
    const oplacone = await zamowienie(50, 'PAID')
    const p = await start((await link(oplacone, 1350, 'DOPLATA')).token)
    expect(await powiadom(p)).toMatchObject({ body: { wynik: 'doplata' } })
    expect((await wpisy(oplacone))[0]).toMatchObject({ kind: 'DOPLATA', method: 'PayU' })
    const nieoplacone = await zamowienie(50)
    const q = await start((await link(nieoplacone, 2000)).token)
    expect(await powiadom(q)).toMatchObject({ body: { wynik: 'czesciowa' } })
    expect((await db.order.findUniqueOrThrow({ where: { id: nieoplacone } })).paymentState).toBe('UNPAID')
  })

  it('zły podpis = 400 bez skutku; nieznana próba i inny punkt płatności = 200 bez skutku', async () => {
    await wlacz()
    const id = await zamowienie(50)
    const p = await start((await link(id, 5000)).token)
    zamowieniaPayu.get(p.payuId)!.status = 'COMPLETED'
    expect(await powiadom(p, 'COMPLETED', { klucz: 'zly' })).toMatchObject({ status: 400 })
    const cialo = cialoPowiadomienia(p, 'COMPLETED')
    expect(await obsluzPowiadomieniePayu({ cialo, naglowek: null }, deps())).toMatchObject({ status: 400 })
    expect(await powiadom({ ext: 'KP' + 'A'.repeat(24), payuId: p.payuId })).toMatchObject({ status: 200, body: { pominieto: 'nieznane' } })
    expect(await powiadom({ ext: 'cokolwiek', payuId: p.payuId })).toMatchObject({ status: 200, body: { pominieto: 'nieznane' } })
    expect(await powiadom(p, 'COMPLETED', { posId: '999' })).toMatchObject({ status: 200, body: { pominieto: 'inny-pos' } })
    expect(await obsluzPowiadomieniePayu({ cialo: '{"order":', naglowek: podpis('{"order":') }, deps())).toMatchObject({ status: 400 })
    expect(await obsluzPowiadomieniePayu({ cialo: 'x'.repeat(70_000), naglowek: null }, deps())).toMatchObject({ status: 413 })
    expect(await wpisy(id)).toHaveLength(0)
    expect(logi.join('\n')).not.toMatch(/drugi_klucz|sekret_testowy/)
  })

  it('zła kwota albo waluta (w powiadomieniu albo w odczycie z PayU) = bez wpisu, alert; brak odczytu = 503', async () => {
    await wlacz()
    const id = await zamowienie(50)
    const p = await start((await link(id, 5000)).token)
    expect(await powiadom(p, 'COMPLETED', { kwota: '4999' })).toMatchObject({ status: 200, body: { wstrzymano: 'kwota' } })
    expect(await powiadom(p, 'COMPLETED', { waluta: 'EUR', kwota: '5000' })).toMatchObject({ status: 200, body: { wstrzymano: 'kwota' } })
    // powiadomienie zgodne, ale PayU przy odczycie podaje inną kwotę
    zamowieniaPayu.get(p.payuId)!.status = 'COMPLETED'
    zamowieniaPayu.get(p.payuId)!.kwota = '100'
    expect(await obsluzPowiadomieniePayu({ cialo: cialoPowiadomienia(p, 'COMPLETED', { kwota: '5000' }), naglowek: podpis(cialoPowiadomienia(p, 'COMPLETED', { kwota: '5000' })) }, deps())).toMatchObject({ body: { wstrzymano: 'kwota' } })
    // PayU jeszcze nie potwierdza COMPLETED: ponowienie
    zamowieniaPayu.get(p.payuId)!.kwota = '5000'
    zamowieniaPayu.get(p.payuId)!.status = 'PENDING'
    const c = cialoPowiadomienia(p, 'COMPLETED', { kwota: '5000' })
    expect(await obsluzPowiadomieniePayu({ cialo: c, naglowek: podpis(c) }, deps())).toMatchObject({ status: 503 })
    expect(await wpisy(id)).toHaveLength(0)
    // jeden alert na próbę (klucz dedupe), mimo trzech niezgodnych powiadomień
    expect(await db.alert.count({ where: { kind: ALERT_PLATNOSC_ONLINE, ref: id } })).toBe(1)
  })

  it('zamówienie anulowane po utworzeniu linku: wpis i alert „płatność po anulowaniu”, status bez zmian', async () => {
    await wlacz()
    const id = await zamowienie(50)
    const p = await start((await link(id, 5000)).token)
    await cancelOrder(db, id, { actorId: AKTOR, now: new Date() })
    expect(await powiadom(p)).toMatchObject({ status: 200, body: { wynik: 'po-anulowaniu' } })
    expect(await wpisy(id)).toHaveLength(1)
    expect((await db.order.findUniqueOrThrow({ where: { id } })).status).toBe('ANULOWANE')
    const a = await db.alert.findFirstOrThrow({ where: { kind: ALERT_PLATNOSC_PO_ANULOWANIU, ref: id, closedAt: null } })
    expect(a.message).toMatch(/50,00/)
  })

  it('wpłata z linku anulowanego albo po terminie: zapisana, z alertem do sprawdzenia', async () => {
    await wlacz()
    const id = await zamowienie(50)
    const stary = await link(id, 5000)
    const p = await start(stary.token)
    const nowy = await link(id, 4000) // nowy link anuluje stary, klient płaci ze starej karty przeglądarki
    expect(await powiadom(p)).toMatchObject({ status: 200, body: { ok: true } })
    expect(await wpisy(id)).toHaveLength(1)
    expect((await db.paymentLink.findUniqueOrThrow({ where: { id: stary.id } })).status).toBe('ANULOWANY')
    expect(await db.alert.count({ where: { kind: ALERT_PLATNOSC_ONLINE, ref: id } })).toBe(1)
    // wpłata ze starego linku opłaciła zamówienie: nowy link na całą kwotę przestaje działać (A-596 W1)
    expect((await db.paymentLink.findUniqueOrThrow({ where: { id: nowy.id } })).status).toBe('ANULOWANY')

    const id2 = await zamowienie(30)
    const l2 = await link(id2, 3000)
    const q = await start(l2.token)
    expect(await wygasLinki(db, new Date(Date.now() + 15 * 86_400_000))).toBe(1)
    expect((await db.paymentLink.findUniqueOrThrow({ where: { id: l2.id } })).status).toBe('WYGASL')
    expect(await powiadom(q)).toMatchObject({ status: 200, body: { ok: true } })
    expect(await wpisy(id2)).toHaveLength(1)
    expect(await db.alert.count({ where: { kind: ALERT_PLATNOSC_ONLINE, ref: id2 } })).toBe(1)
  })

  it('WAITING_FOR_CONFIRMATION: jeden alert o ręcznym odbiorze, bez wpisu', async () => {
    await wlacz()
    const id = await zamowienie(50)
    const p = await start((await link(id, 5000)).token)
    await powiadom(p, 'WAITING_FOR_CONFIRMATION')
    await powiadom(p, 'WAITING_FOR_CONFIRMATION')
    expect(await db.alert.count({ where: { kind: ALERT_PLATNOSC_ONLINE, ref: id } })).toBe(1)
    expect(await wpisy(id)).toHaveLength(0)
  })

  it('firma A nie rozliczy linku firmy B: podpis kluczem firmy próby, klient innej firmy nie widzi próby', async () => {
    await wlacz(db, POS_A, KLUCZ_A)
    await wlacz(dbB, POS_B, KLUCZ_B)
    const idB = await zamowienie(50, 'UNPAID', dbB)
    const { token } = await link(idB, 5000, 'CALOSC', dbB)
    const p = await start(token)
    zamowieniaPayu.get(p.payuId)!.status = 'COMPLETED'
    // podpis kluczem firmy A na próbie firmy B = 400
    expect(await powiadom(p, 'COMPLETED', { klucz: KLUCZ_A, posId: POS_B })).toMatchObject({ status: 400 })
    // klient firmy A nie widzi próby ani linku firmy B
    const proba = await sys.paymentLinkAttempt.findFirstOrThrow({})
    expect(await db.paymentLinkAttempt.count()).toBe(0)
    expect(await db.paymentLink.count()).toBe(0)
    await expect(rozliczWplate(db, proba.id, p.payuId)).rejects.toThrow()
    expect(await dbB.orderPayment.count()).toBe(0)
    // właściwy podpis firmy B rozlicza w firmie B
    expect(await powiadom(p, 'COMPLETED', { klucz: KLUCZ_B, posId: POS_B })).toMatchObject({ status: 200, body: { wynik: 'oplacone' } })
    expect(await dbB.orderPayment.count()).toBe(1)
    expect(await db.orderPayment.count()).toBe(0)
    const przecieki = await crossOrgLeaks(sys)
    expect(przecieki).toMatchObject({ link_platnosci: 0, proba_platnosci: 0 })
    expect(Object.values(przecieki).every((n) => n === 0)).toBe(true)
  })
})

// ─── poprawki z przeglądu części 1 ───

const DZIEN_MS = 86_400_000

/** Atrapa PayU, która odrzuca zakładanie zamówień (próba zostaje bez identyfikatora PayU, status BLAD). */
const fetchOdrzucajacy = (async (url: string | URL | Request, init?: RequestInit) => {
  if (String(url).endsWith('/api/v2_1/orders') && init?.method === 'POST') return new Response('{}', { status: 500 })
  return fakeFetch(url, init)
}) as typeof fetch

async function startNieudany(token: string): Promise<string> {
  expect(await rozpocznijPlatnosc(token, { ip: '203.0.113.6' }, deps({ fetch: fetchOdrzucajacy }))).toMatchObject({ ok: false })
  const p = await sys.paymentLinkAttempt.findFirstOrThrow({ where: { link: { tokenHash: skrotTokenu(token) } }, orderBy: { createdAt: 'desc' } })
  expect(p).toMatchObject({ status: 'BLAD', payuOrderId: null })
  return p.extOrderId
}

const alertyOnline = (orderId: string) => db.alert.findMany({ where: { kind: ALERT_PLATNOSC_ONLINE, ref: orderId } })

describe('WAŻNE 1: identyfikator PayU na próbie', () => {
  it('powiadomienie inne niż COMPLETED zapisuje tylko status, bez identyfikatora PayU', async () => {
    await wlacz()
    const id = await zamowienie(50)
    const ext = await startNieudany((await link(id, 5000)).token)
    expect(await powiadom({ ext, payuId: 'OBCY00000001' }, 'PENDING', { kwota: '5000', waluta: 'PLN' })).toMatchObject({ status: 200 })
    expect(await sys.paymentLinkAttempt.findUniqueOrThrow({ where: { extOrderId: ext } })).toMatchObject({ status: 'PENDING', payuOrderId: null })
  })

  it('ten sam identyfikator PayU w dwóch firmach jest dozwolony, w jednej firmie nie', async () => {
    await wlacz(db, POS_A, KLUCZ_A)
    await wlacz(dbB, POS_B, KLUCZ_B)
    const a = await start((await link(await zamowienie(50), 5000)).token)
    const extB = await startNieudany((await link(await zamowienie(50, 'UNPAID', dbB), 5000, 'CALOSC', dbB)).token)
    await dbB.paymentLinkAttempt.update({ where: { extOrderId: extB }, data: { payuOrderId: a.payuId } })
    expect(await sys.paymentLinkAttempt.count({ where: { payuOrderId: a.payuId } })).toBe(2)
    const extA2 = await startNieudany((await link(await zamowienie(50), 5000)).token)
    await expect(db.paymentLinkAttempt.update({ where: { extOrderId: extA2 }, data: { payuOrderId: a.payuId } })).rejects.toThrow()
  })

  it('identyfikator zajęty przez inną próbę firmy przy rozliczeniu: bez wpisu, alert, 200 zamiast błędu', async () => {
    await wlacz()
    const p1 = await start((await link(await zamowienie(50), 5000)).token)
    const id2 = await zamowienie(50)
    const ext2 = await startNieudany((await link(id2, 5000)).token)
    // PayU (atrapa) potwierdza zamówienie p1.payuId dla próby ext2
    zamowieniaPayu.set(p1.payuId, { ext: ext2, kwota: '5000', waluta: 'PLN', status: 'COMPLETED' })
    expect(await powiadom({ ext: ext2, payuId: p1.payuId }, 'COMPLETED', { kwota: '5000', waluta: 'PLN' })).toMatchObject({ status: 200, body: { ok: false, wstrzymano: 'orderId' } })
    expect(await wpisy(id2)).toHaveLength(0)
    expect(await alertyOnline(id2)).toHaveLength(1)
  })
})

describe('WAŻNE 2: podstawa wpłat przy domknięciu zamówienia wpłatą PayU', () => {
  it('częściowo opłacone w sklepie (wplataKanalu) i link na więcej niż brak: nadpłata zostaje „Do zwrotu”', async () => {
    await wlacz()
    const id = await zamowienie(100)
    const o = await db.order.findUniqueOrThrow({ where: { id } })
    await db.order.update({ where: { id }, data: { paymentState: 'PARTIAL', flags: mergeFlags(o, { wplataKanalu: '40.00' }) } })
    const p = await start((await link(id, 8000, 'DOPLATA')).token)
    expect(await powiadom(p)).toMatchObject({ body: { wynik: 'oplacone' } })
    const po = await db.order.findUniqueOrThrow({ where: { id } })
    expect(po.paymentState).toBe('PAID')
    expect(flagsOf(po).kwotaZaplacona).toBe('40.00')
    expect(rozliczenie(po, await wpisy(id))).toMatchObject({ zaplaconoGr: 12000, roznicaGr: -2000, zwrotMaxGr: 2000 })
  })

  it('częściowo opłacone, link na dokładny brak: rozliczone do zera', async () => {
    await wlacz()
    const id = await zamowienie(100)
    const o = await db.order.findUniqueOrThrow({ where: { id } })
    await db.order.update({ where: { id }, data: { paymentState: 'PARTIAL', flags: mergeFlags(o, { wplataKanalu: '40.00' }) } })
    const p = await start((await link(id, 6000, 'DOPLATA')).token)
    expect(await powiadom(p)).toMatchObject({ body: { wynik: 'oplacone' } })
    expect(rozliczenie(await db.order.findUniqueOrThrow({ where: { id } }), await wpisy(id))).toMatchObject({ zaplaconoGr: 10000, roznicaGr: 0 })
  })

  it('nieopłacone z wcześniejszą dopłatą z karty: podstawa 0, a późniejszy zwrot nadpłaty bez fałszywego ostrzeżenia (DROBNE 6)', async () => {
    await wlacz()
    const id = await zamowienie(100)
    await db.orderPayment.create({ data: { orderId: id, kind: 'DOPLATA', amount: '30.00', method: 'przelew', paidAt: new Date(), actorId: AKTOR, createdAt: new Date(Date.now() - 60_000) } })
    const p = await start((await link(id, 7000, 'DOPLATA')).token)
    expect(await powiadom(p)).toMatchObject({ body: { wynik: 'oplacone' } })
    const po = await db.order.findUniqueOrThrow({ where: { id } })
    expect(flagsOf(po).kwotaZaplacona).toBe('0.00')
    expect(rozliczenie(po, await wpisy(id))).toMatchObject({ zaplaconoGr: 10000, roznicaGr: 0 })
    // zamówienie zmniejszone o 20 zł po opłaceniu: prawdziwa nadpłata, bez ostrzeżenia o pomyłce w rozliczeniu
    await db.order.update({ where: { id }, data: { totalGross: 80 } })
    const w = await wpisy(id)
    const r = rozliczenie(await db.order.findUniqueOrThrow({ where: { id } }), w)
    expect(r.roznicaGr).toBe(-2000)
    expect(await nadplataDoPotwierdzenia(db, id, r, w)).toBe(0)
  })

  it('nieopłacone zmniejszone przed wpłatą: wpłata z linku na starą kwotę daje „Do zwrotu”', async () => {
    await wlacz()
    const id = await zamowienie(100)
    const { token } = await link(id, 10000)
    await db.order.update({ where: { id }, data: { totalGross: 80 } })
    expect(await powiadom(await start(token))).toMatchObject({ body: { wynik: 'oplacone' } })
    expect(rozliczenie(await db.order.findUniqueOrThrow({ where: { id } }), await wpisy(id))).toMatchObject({ zaplaconoGr: 10000, roznicaGr: -2000 })
  })
})

describe('WAŻNE 3–5: pobranie, wyścig z powiadomieniem, zamknięte konto', () => {
  it('zamówienie przełączone na pobranie po utworzeniu linku: strona nieaktualna, start odmawia, wpłata zapisana z alertem', async () => {
    await wlacz()
    const id = await zamowienie(100)
    const { token } = await link(id, 10000)
    const p = await start(token)
    await db.order.update({ where: { id }, data: { paymentState: 'COD' } })
    expect(await stronaLinku(token, deps())).toMatchObject({ ok: true, stan: 'NIEAKTUALNY' })
    expect(await rozpocznijPlatnosc(token, { ip: '203.0.113.7' }, deps())).toMatchObject({ ok: false })
    expect(await powiadom(p)).toMatchObject({ status: 200, body: { ok: true } })
    expect(await wpisy(id)).toHaveLength(1)
    const a = await alertyOnline(id)
    expect(a).toHaveLength(1)
    expect(a[0]!.message).toMatch(/za pobraniem/)
  })

  it('powiadomienie szybsze niż odpowiedź PayU: zapis po odpowiedzi nie cofa statusu (sukces i zerwane połączenie)', async () => {
    await wlacz()
    const zPowiadomieniem = (status: string, potem: 'odpowiedz' | 'blad') =>
      (async (url: string | URL | Request, init?: RequestInit) => {
        if (String(url).endsWith('/api/v2_1/orders') && init?.method === 'POST') {
          const res = await fakeFetch(url, init)
          const { orderId } = (await res.clone().json()) as { orderId: string }
          const ext = (JSON.parse(String(init.body)) as { extOrderId: string }).extOrderId
          if (status === 'COMPLETED') zamowieniaPayu.get(orderId)!.status = 'COMPLETED'
          const cialo = cialoPowiadomienia({ ext, payuId: orderId }, status)
          await obsluzPowiadomieniePayu({ cialo, naglowek: podpis(cialo) }, deps())
          if (potem === 'blad') throw new TypeError('połączenie zerwane')
          return res
        }
        return fakeFetch(url, init)
      }) as typeof fetch
    const id = await zamowienie(50)
    expect(await rozpocznijPlatnosc((await link(id, 5000)).token, { ip: '203.0.113.5' }, deps({ fetch: zPowiadomieniem('COMPLETED', 'odpowiedz') }))).toMatchObject({ ok: true })
    const p = await db.paymentLinkAttempt.findFirstOrThrow({ where: { link: { orderId: id } } })
    expect(p).toMatchObject({ status: 'COMPLETED', payuOrderId: expect.stringMatching(/^PAYU/) })
    expect(p.settledAt).not.toBeNull()
    const id2 = await zamowienie(50)
    expect(await rozpocznijPlatnosc((await link(id2, 5000)).token, { ip: '203.0.113.5' }, deps({ fetch: zPowiadomieniem('PENDING', 'blad') }))).toMatchObject({ ok: false })
    expect(await db.paymentLinkAttempt.findFirstOrThrow({ where: { link: { orderId: id2 } } })).toMatchObject({ status: 'PENDING', payuOrderId: null })
  })

  it('zamknięte konto hostingu: strona i start odmawiają, wpłata już wykonana się zapisuje', async () => {
    await wlacz()
    const id = await zamowienie(50)
    const { token } = await link(id, 5000)
    const p = await start(token)
    await sys.hostingAccount.upsert({ where: { organizationId: ORG_A }, create: { organizationId: ORG_A, stan: 'closed' }, update: { stan: 'closed' } })
    expect(await stronaLinku(token, deps())).toEqual({ ok: false })
    expect(await rozpocznijPlatnosc(token, { ip: '203.0.113.8' }, deps())).toMatchObject({ ok: false })
    expect(await powiadom(p)).toMatchObject({ status: 200, body: { ok: true, wynik: 'oplacone' } })
    expect(await wpisy(id)).toHaveLength(1)
  })
})

describe('DROBNE: termin, waluta, gotowość modułu, limity, alerty, sprawdzenia identyfikatorów', () => {
  it('link aktywny w bazie po terminie: karta bez adresu, wpłata rozlicza się jak po wygaszeniu', async () => {
    await wlacz()
    const id = await zamowienie(50)
    const l = await link(id, 5000)
    const p = await start(l.token)
    const po = new Date(Date.now() + 15 * DZIEN_MS)
    expect((await linkiZamowienia(db, id, ENV))[0]).toMatchObject({ status: 'AKTYWNY', adres: expect.stringContaining(l.token) })
    expect((await linkiZamowienia(db, id, ENV, 10, po))[0]).toMatchObject({ status: 'WYGASL', adres: null })
    zamowieniaPayu.get(p.payuId)!.status = 'COMPLETED'
    const cialo = cialoPowiadomienia(p, 'COMPLETED')
    expect(await obsluzPowiadomieniePayu({ cialo, naglowek: podpis(cialo) }, deps({ now: po }))).toMatchObject({ status: 200, body: { ok: true } })
    const w = await db.paymentLink.findUniqueOrThrow({ where: { id: l.id } })
    expect(w).toMatchObject({ status: 'WYGASL', sealedToken: null })
    expect(w.paidAt).not.toBeNull()
    expect((await alertyOnline(id))[0]!.message).toMatch(/po terminie/)
    expect(await db.orderEvent.count({ where: { orderId: id, kind: 'LINK_PLATNOSCI_WYGASL' } })).toBe(1)
  })

  it('nieczytelny kod waluty zamówienia: odmowa zamiast błędu bazy', async () => {
    await wlacz()
    const id = await zamowienie(50)
    await db.order.update({ where: { id }, data: { currency: 'EURO' } })
    expect(await utworzLink(db, { orderId: id, kwotaGr: 5000, tytul: 'x', powod: 'CALOSC', actorId: AKTOR }, ENV)).toMatchObject({ ok: false, blad: expect.stringMatching(/waluty/) })
  })

  it('moduł włączony, ale bez kompletu kluczy: strona pokazuje link jako nieaktualny', async () => {
    await wlacz()
    const id = await zamowienie(50)
    const { token } = await link(id, 5000)
    await deleteSecret(db, SEKRETY_PAYU.clientSecret)
    expect(await stronaLinku(token, deps())).toMatchObject({ ok: true, stan: 'NIEAKTUALNY' })
  })

  it('odrzucenie limitem adresu IP nie zużywa limitu startów linku', async () => {
    await wlacz()
    const ip = '203.0.113.50'
    let n = 0
    while (n < STARTY_NA_IP) {
      const { token } = await link(await zamowienie(50), 5000)
      for (let i = 0; i < STARTY_NA_TOKEN && n < STARTY_NA_IP; i++, n++) expect((await rozpocznijPlatnosc(token, { ip }, deps())).ok).toBe(true)
    }
    const { token } = await link(await zamowienie(50), 5000)
    for (let i = 0; i < STARTY_NA_TOKEN; i++) expect(await rozpocznijPlatnosc(token, { ip }, deps())).toMatchObject({ ok: false, limit: true })
    expect((await rozpocznijPlatnosc(token, { ip: '198.51.100.77' }, deps())).ok).toBe(true)
  })

  it('wpłata do anulowanego zamówienia opłaconego wcześniej: alert z kwotą wpłaty i sumą wpłat', async () => {
    await wlacz()
    const id = await zamowienie(50, 'PAID')
    const p = await start((await link(id, 1350, 'DOPLATA')).token)
    await cancelOrder(db, id, { actorId: AKTOR, now: new Date() })
    expect(await powiadom(p)).toMatchObject({ body: { wynik: 'po-anulowaniu' } })
    const a = await db.alert.findFirstOrThrow({ where: { kind: ALERT_PLATNOSC_PO_ANULOWANIU, ref: id, closedAt: null } })
    expect(a.message).toMatch(/Wpłata PayU 13,50/)
    expect(a.message).toMatch(/razem wpłacone 63,50/)
  })

  it('niezgodny identyfikator PayU wobec zapisanego przy próbie i niezgodny extOrderId z odczytu: wstrzymane z alertem', async () => {
    await wlacz()
    const id = await zamowienie(50)
    const p = await start((await link(id, 5000)).token)
    expect(await powiadom({ ext: p.ext, payuId: 'INNY00000001' }, 'COMPLETED', { kwota: '5000', waluta: 'PLN' })).toMatchObject({ status: 200, body: { wstrzymano: 'orderId' } })
    const id2 = await zamowienie(50)
    const ext2 = await startNieudany((await link(id2, 5000)).token)
    zamowieniaPayu.set('PAYUX0000001', { ext: `KP${'B'.repeat(24)}`, kwota: '5000', waluta: 'PLN', status: 'COMPLETED' })
    expect(await powiadom({ ext: ext2, payuId: 'PAYUX0000001' }, 'COMPLETED', { kwota: '5000', waluta: 'PLN' })).toMatchObject({ status: 200, body: { wstrzymano: 'extOrderId' } })
    expect(await wpisy(id)).toHaveLength(0)
    expect(await wpisy(id2)).toHaveLength(0)
    expect(await alertyOnline(id)).toHaveLength(1)
    expect(await alertyOnline(id2)).toHaveLength(1)
  })

  it('dwie opłacone próby jednego linku (dwie karty przeglądarki), po kolei i równolegle: obie wpłaty zapisane, druga z alertem', async () => {
    await wlacz()
    const id = await zamowienie(50)
    const { token } = await link(id, 5000)
    const [p1, p2] = [await start(token), await start(token)]
    expect(await powiadom(p1)).toMatchObject({ body: { wynik: 'oplacone' } })
    expect(await powiadom(p2)).toMatchObject({ body: { wynik: 'doplata' } })
    expect((await wpisy(id)).map((w) => w.kind)).toEqual(['WPLATA', 'DOPLATA'])
    expect((await alertyOnline(id))[0]!.message).toMatch(/już opłaconego/)

    const id2 = await zamowienie(50)
    const t2 = (await link(id2, 5000)).token
    const [q1, q2] = [await start(t2), await start(t2)]
    for (const q of [q1, q2]) zamowieniaPayu.get(q.payuId)!.status = 'COMPLETED'
    const c1 = cialoPowiadomienia(q1, 'COMPLETED')
    const c2 = cialoPowiadomienia(q2, 'COMPLETED')
    const wyniki = await Promise.all([obsluzPowiadomieniePayu({ cialo: c1, naglowek: podpis(c1) }, deps()), obsluzPowiadomieniePayu({ cialo: c2, naglowek: podpis(c2) }, deps())])
    expect(wyniki.map((w) => w.body['wynik']).sort()).toEqual(['doplata', 'oplacone'])
    expect(await wpisy(id2)).toHaveLength(2)
    expect(await alertyOnline(id2)).toHaveLength(1)
    expect((await db.order.findUniqueOrThrow({ where: { id: id2 } })).paymentState).toBe('PAID')
  })
})

describe('łączenie: zawężone łapanie unikalności i zdarzenie wygaśnięcia w rozliczeniu', () => {
  it('naruszenie unikalności inne niż identyfikator PayU wraca jako błąd (500, PayU ponowi), bez wpisu; alert o nieudanym zapisie zamknięty po rozliczeniu (A-596 W2)', async () => {
    await wlacz()
    const id = await zamowienie(60)
    const p = await start((await link(id, 5137)).token)
    // wyzwalacz udaje przyszłe naruszenie innego indeksu w transakcji rozliczenia (zapis wpłaty)
    await sys.$executeRawUnsafe(`CREATE OR REPLACE FUNCTION test_a572_unikalnosc() RETURNS trigger AS $$ BEGIN IF NEW.amount = 51.37 THEN RAISE EXCEPTION 'test' USING ERRCODE = 'unique_violation'; END IF; RETURN NEW; END $$ LANGUAGE plpgsql`)
    await sys.$executeRawUnsafe(`CREATE TRIGGER test_a572_unikalnosc BEFORE INSERT ON "OrderPayment" FOR EACH ROW EXECUTE FUNCTION test_a572_unikalnosc()`)
    try {
      await expect(powiadom(p)).rejects.toMatchObject({ code: 'P2002' })
    } finally {
      await sys.$executeRawUnsafe(`DROP TRIGGER IF EXISTS test_a572_unikalnosc ON "OrderPayment"`)
      await sys.$executeRawUnsafe(`DROP FUNCTION IF EXISTS test_a572_unikalnosc()`)
    }
    expect(await wpisy(id)).toHaveLength(0)
    // PayU potwierdza wpłatę, a zapis padł: biuro widzi alert (A-596 W2), otwarty do rozliczenia
    const bladZapisu = () => db.alert.findMany({ where: { kind: ALERT_PLATNOSC_ONLINE, dedupeKey: kluczBleduZapisu(p.ext) } })
    expect(await bladZapisu()).toMatchObject([{ closedAt: null }])
    expect(await sys.paymentLinkAttempt.findUniqueOrThrow({ where: { extOrderId: p.ext } })).toMatchObject({ settledAt: null })
    // po usunięciu przyczyny ponowienie PayU rozlicza wpłatę i zamyka alert o nieudanym zapisie
    expect(await powiadom(p)).toMatchObject({ status: 200, body: { ok: true, wynik: 'czesciowa' } })
    expect(await wpisy(id)).toHaveLength(1)
    const poRozliczeniu = await bladZapisu()
    expect(poRozliczeniu).toHaveLength(1)
    expect(poRozliczeniu[0]?.closedAt).not.toBeNull()
  })

  it('link po terminie przestawiony przez wygaszanie w trakcie rozliczenia: bez drugiego zdarzenia wygaśnięcia', async () => {
    await wlacz()
    const id = await zamowienie(50)
    const l = await link(id, 5000)
    const p = await start(l.token)
    const po = new Date(Date.now() + 15 * DZIEN_MS)
    zamowieniaPayu.get(p.payuId)!.status = 'COMPLETED'
    // wyzwalacz udaje wygaszanie, które przestawiło link między odczytem a aktualizacją w rozliczeniu
    await sys.$executeRawUnsafe(`CREATE OR REPLACE FUNCTION test_a572_wygaszanie() RETURNS trigger AS $$ BEGIN IF NEW."settledAt" IS NOT NULL AND OLD."settledAt" IS NULL THEN UPDATE "PaymentLink" SET status = 'WYGASL' WHERE id = NEW."linkId" AND status = 'AKTYWNY'; END IF; RETURN NEW; END $$ LANGUAGE plpgsql`)
    await sys.$executeRawUnsafe(`CREATE TRIGGER test_a572_wygaszanie AFTER UPDATE ON "PaymentLinkAttempt" FOR EACH ROW EXECUTE FUNCTION test_a572_wygaszanie()`)
    try {
      const cialo = cialoPowiadomienia(p, 'COMPLETED')
      expect(await obsluzPowiadomieniePayu({ cialo, naglowek: podpis(cialo) }, deps({ now: po }))).toMatchObject({ status: 200, body: { ok: true } })
    } finally {
      await sys.$executeRawUnsafe(`DROP TRIGGER IF EXISTS test_a572_wygaszanie ON "PaymentLinkAttempt"`)
      await sys.$executeRawUnsafe(`DROP FUNCTION IF EXISTS test_a572_wygaszanie()`)
    }
    expect(await db.paymentLink.findUniqueOrThrow({ where: { id: l.id } })).toMatchObject({ status: 'WYGASL' })
    expect(await db.orderEvent.count({ where: { orderId: id, kind: 'LINK_PLATNOSCI_WYGASL' } })).toBe(0)
    expect(await wpisy(id)).toHaveLength(1)
  })
})
