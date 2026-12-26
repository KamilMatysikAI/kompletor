// Przegląd po fakcie A-596, część W2 i D2 (link do płatności PayU):
// W2a: worker dopytuje PayU o próby bez rozliczenia (powiadomienie nie doszło) i rozlicza je tą samą ścieżką co
//      powiadomienie, idempotentnie i bez dubla przy wyścigu z powiadomieniem;
// W2b: powiadomienie z poprawnym podpisem i COMPLETED, które kończy się 5xx (zapis nieudany, brak odczytu z PayU), daje
//      alert dla biura (`payu-blad:<extOrderId>`), zamykany po udanym rozliczeniu;
// D2:  zmiana kwoty zamówienia z karty anuluje link na całą kwotę.
// PayU wyłącznie jako atrapa HTTP (podmieniony fetch), klucze testowe, dane fikcyjne.
import { createHash, randomBytes } from 'node:crypto'
import type { PrismaClient } from '@prisma/client'
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { zmienCenePoBramce, zmienIloscPoBramce } from '@/lib/karta/pozycje'
import { zapiszUstawieniaPayu } from '@/lib/platnosci-online/konfiguracja'
import {
  ALERT_PLATNOSC_ONLINE,
  aktywnyLink,
  DOPYTANIE_PO_MS,
  dopytajNierozliczone,
  linkDoMailaOPlatnosci,
  obsluzPowiadomieniePayu,
  resetujLimityLinkow,
  rozpocznijPlatnosc,
  skrotTokenu,
  stronaLinku,
  utworzLink,
  type ZaleznosciLinku,
} from '@/lib/platnosci-online/link'
import { wyczyscPamiecTokenu } from '@/lib/platnosci-online/payu'
import { ingestOrder } from '@/lib/rdzen/zamowienia'
import { ORG_A, testDb, testSystemDb, truncateAll } from './db'
import { order, product, seedBase, T0 } from './rdzen-fixtures'

vi.mock('server-only', () => ({}))

const db = testDb()
const sys = testSystemDb()
afterAll(async () => {
  await db.$disconnect()
})

const ENV = { EKRANY_PRACA: '1', APP_ENCRYPTION_KEY: randomBytes(32).toString('hex'), APP_PUBLIC_URL: 'https://panel.example.com', APP_MODE: 'self-host' }
const KLUCZ = 'drugi_klucz_a'
const POS = '300746'
const AKTOR = 'user:u-test'

type ZamPayu = { ext: string; kwota: string; waluta: string; status: string }
let zamowieniaPayu = new Map<string, ZamPayu>()
let licznik = 0
let odczyty = 0
let odczytPada = false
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
    odczyty++
    if (odczytPada) return new Response('{}', { status: 500 })
    const z = zamowieniaPayu.get(m[1]!)
    if (!z) return new Response('{}', { status: 404 })
    return Response.json({ orders: [{ orderId: m[1], extOrderId: z.ext, status: z.status, totalAmount: z.kwota, currencyCode: z.waluta }] })
  }
  return new Response('nie', { status: 404 })
}) as typeof fetch

const deps = (extra: Partial<ZaleznosciLinku> = {}): ZaleznosciLinku => ({
  sys: () => sys,
  orgDb: (id) => (id === ORG_A ? db : testDb({ organizationId: id })),
  env: ENV,
  fetch: fakeFetch,
  log: () => undefined,
  ...extra,
})

/**
 * Osobny klient firmy A (izolacja firm wymaga prawdziwego klienta firmy), w którym zapis wpłaty pada `ile` razy:
 * transakcja kończy się zerwanym połączeniem w środku rozliczenia. Podmieniona tylko `$transaction` tego klienta.
 */
const klienciZPadajacymZapisem: PrismaClient[] = []
afterAll(async () => {
  for (const k of klienciZPadajacymZapisem) await k.$disconnect()
})
function padajacyZapis(ile = Infinity): PrismaClient {
  const k = testDb({ organizationId: ORG_A })
  klienciZPadajacymZapisem.push(k)
  const orig = k.$transaction.bind(k) as (...a: unknown[]) => Promise<unknown>
  let zostalo = ile
  Object.defineProperty(k, '$transaction', {
    configurable: true,
    value: (...a: unknown[]) => (zostalo-- > 0 ? Promise.reject(new Error('zerwane połączenie z bazą')) : orig(...a)),
  })
  return k
}

async function wlacz(): Promise<void> {
  const r = await zapiszUstawieniaPayu(db, { wlaczone: 'on', posId: POS, sandbox: 'on', waznoscDni: '14', secondKey: KLUCZ, clientId: POS, clientSecret: 'sekret_testowy' }, AKTOR, ENV)
  expect(r).toMatchObject({ ok: true })
}

/** Nieopłacone zamówienie ze sklepu z jedną pozycją (cena pozycji = kwota zamówienia). */
async function zamowienie(kwota: number): Promise<{ id: string; lineId: string }> {
  const a = await product(db, `PL-${Math.random().toString(36).slice(2, 8)}`, 10)
  const id = (await ingestOrder(db, order([{ productId: a, qty: 1, unitPriceGross: kwota }], { paymentState: 'UNPAID', totalGross: kwota }), { now: T0 })).orderId!
  const l = await db.orderLine.findFirstOrThrow({ where: { orderId: id } })
  return { id, lineId: l.id }
}

async function link(orderId: string, kwotaGr: number, powod = 'CALOSC'): Promise<{ token: string; id: string }> {
  const r = await utworzLink(db, { orderId, kwotaGr, tytul: 'Zapłata za zamówienie', powod, actorId: AKTOR }, ENV)
  if (!r.ok) throw new Error(r.blad)
  return { token: r.token, id: r.link.id }
}

async function start(token: string): Promise<{ ext: string; payuId: string }> {
  const r = await rozpocznijPlatnosc(token, { ip: '203.0.113.5' }, deps())
  expect(r).toMatchObject({ ok: true })
  const p = await sys.paymentLinkAttempt.findFirstOrThrow({ where: { link: { tokenHash: skrotTokenu(token) } }, orderBy: { createdAt: 'desc' } })
  return { ext: p.extOrderId, payuId: p.payuOrderId! }
}

function cialo(p: { ext: string; payuId: string }, status: string): string {
  const z = zamowieniaPayu.get(p.payuId)
  return JSON.stringify({
    order: { orderId: p.payuId, extOrderId: p.ext, merchantPosId: POS, currencyCode: z?.waluta ?? 'PLN', totalAmount: z?.kwota ?? '0', status, products: [] },
    localReceiptDateTime: '2026-12-10T12:58:14.828+01:00',
  })
}

const podpis = (c: string) => `sender=checkout;signature=${createHash('md5').update(c + KLUCZ).digest('hex')};algorithm=MD5;content=DOCUMENT`

/** Klient zapłacił: PayU ma COMPLETED (bez powiadomienia). */
const zaplacono = (p: { payuId: string }) => {
  zamowieniaPayu.get(p.payuId)!.status = 'COMPLETED'
}

async function powiadom(p: { ext: string; payuId: string }, extra: Partial<ZaleznosciLinku> = {}) {
  zaplacono(p)
  const c = cialo(p, 'COMPLETED')
  return obsluzPowiadomieniePayu({ cialo: c, naglowek: podpis(c) }, deps(extra))
}

/** Przebieg workera po `min` minutach od teraz (próby założone przed chwilą). */
const poMinutach = (min: number) => new Date(Date.now() + min * 60_000)
const dopytaj = (min: number, baza: PrismaClient = db) => dopytajNierozliczone(baza, poMinutach(min), deps())

const wpisy = (orderId: string) => db.orderPayment.findMany({ where: { orderId }, orderBy: { createdAt: 'asc' } })
const alertyOnline = (orderId: string) => db.alert.findMany({ where: { kind: ALERT_PLATNOSC_ONLINE, ref: orderId }, orderBy: { createdAt: 'asc' } })

beforeEach(async () => {
  await truncateAll(db)
  await seedBase(db)
  await db.channelConfig.updateMany({ where: { channel: 'WOO', channelAccountId: 'sd' }, data: { statusMode: 'PRACA' } })
  zamowieniaPayu = new Map()
  odczyty = 0
  odczytPada = false
  wyczyscPamiecTokenu()
  resetujLimityLinkow()
})

describe('W2a: worker dopytuje PayU o próby bez rozliczenia', () => {
  it('PayU ma COMPLETED, powiadomienie nie doszło: jeden wpis i opłacenie; drugi przebieg nic nie zmienia', async () => {
    await wlacz()
    const { id } = await zamowienie(100)
    const l = await link(id, 10000)
    const p = await start(l.token)
    zaplacono(p)

    expect(await dopytaj(15)).toMatchObject({ sprawdzone: 1, rozliczone: 1, bledy: 0 })
    expect((await wpisy(id)).map((w) => [w.kind, String(w.amount), w.method])).toEqual([['WPLATA', '100', 'PayU']])
    expect((await db.order.findUniqueOrThrow({ where: { id } })).paymentState).toBe('PAID')
    expect(await sys.paymentLinkAttempt.findUniqueOrThrow({ where: { extOrderId: p.ext } })).toMatchObject({ status: 'COMPLETED', settledAt: expect.any(Date) })
    expect(await db.paymentLink.findUniqueOrThrow({ where: { id: l.id } })).toMatchObject({ status: 'OPLACONY' })
    expect(await db.orderEvent.count({ where: { orderId: id, kind: 'WPLATA_PAYU' } })).toBe(1)

    // drugi przebieg: próba rozliczona, PayU nie jest pytany, nic się nie zmienia
    const przed = odczyty
    expect(await dopytaj(30)).toMatchObject({ sprawdzone: 0, rozliczone: 0 })
    expect(odczyty).toBe(przed)
    expect(await wpisy(id)).toHaveLength(1)
    expect(await alertyOnline(id)).toHaveLength(0)
    // spóźnione powiadomienie po dopytaniu: duplikat
    expect(await powiadom(p)).toMatchObject({ status: 200, body: { duplikat: true } })
    expect(await wpisy(id)).toHaveLength(1)
  })

  it('próba młodsza niż próg i starsza niż 3 dni nie są dopytywane', async () => {
    await wlacz()
    const { id } = await zamowienie(100)
    const p = await start((await link(id, 10000)).token)
    zaplacono(p)
    expect(await dopytaj(DOPYTANIE_PO_MS / 60_000 - 2)).toMatchObject({ sprawdzone: 0 })
    expect(await dopytaj(4 * 24 * 60)).toMatchObject({ sprawdzone: 0 })
    expect(odczyty).toBe(0)
    expect(await wpisy(id)).toHaveLength(0)
  })

  it('PayU nie ma jeszcze wpłaty: status próby z PayU, po anulowaniu w PayU worker przestaje pytać', async () => {
    await wlacz()
    const { id } = await zamowienie(100)
    const p = await start((await link(id, 10000)).token)
    zamowieniaPayu.get(p.payuId)!.status = 'PENDING'
    expect(await dopytaj(15)).toMatchObject({ sprawdzone: 1, rozliczone: 0, bledy: 0 })
    expect((await sys.paymentLinkAttempt.findUniqueOrThrow({ where: { extOrderId: p.ext } })).status).toBe('PENDING')
    // ten sam przebieg chwilę później: próba sprawdzona przed chwilą czeka do kolejnego okna
    expect(await dopytaj(16)).toMatchObject({ sprawdzone: 0 })

    zamowieniaPayu.get(p.payuId)!.status = 'CANCELED'
    expect(await dopytaj(30)).toMatchObject({ sprawdzone: 1, rozliczone: 0 })
    expect((await sys.paymentLinkAttempt.findUniqueOrThrow({ where: { extOrderId: p.ext } })).status).toBe('CANCELED')
    const przed = odczyty
    expect(await dopytaj(60)).toMatchObject({ sprawdzone: 0 })
    expect(odczyty).toBe(przed)
    expect(await wpisy(id)).toHaveLength(0)
  })

  it('wyścig z powiadomieniem: jeden wpis, jedno zdarzenie', async () => {
    await wlacz()
    const { id } = await zamowienie(100)
    const p = await start((await link(id, 10000)).token)
    zaplacono(p)
    const [n, w] = await Promise.all([powiadom(p), dopytaj(15)])
    expect(n.status).toBe(200)
    expect(w.bledy).toBe(0)
    expect(await wpisy(id)).toHaveLength(1)
    expect(await db.orderEvent.count({ where: { orderId: id, kind: 'WPLATA_PAYU' } })).toBe(1)
    expect((await db.order.findUniqueOrThrow({ where: { id } })).paymentState).toBe('PAID')
  })

  it('kwota z PayU inna niż link: bez wpisu, alert do wyjaśnienia (te same kontrole co powiadomienie)', async () => {
    await wlacz()
    const { id } = await zamowienie(100)
    const p = await start((await link(id, 10000)).token)
    zaplacono(p)
    zamowieniaPayu.get(p.payuId)!.kwota = '9000'
    expect(await dopytaj(15)).toMatchObject({ rozliczone: 0 })
    expect(await wpisy(id)).toHaveLength(0)
    const a = await alertyOnline(id)
    expect(a.map((x) => x.dedupeKey)).toEqual([`payu-kwota:${p.ext}`])
  })

  it('zapis jednej próby pada: alert dla biura, kolejna próba w tym samym przebiegu się rozlicza', async () => {
    await wlacz()
    const a = await zamowienie(100)
    const b = await zamowienie(50)
    const pa = await start((await link(a.id, 10000)).token)
    const pb = await start((await link(b.id, 5000)).token)
    zaplacono(pa)
    zaplacono(pb)
    // kolejność przebiegu: od najdawniej sprawdzanej
    await sys.paymentLinkAttempt.update({ where: { extOrderId: pa.ext }, data: { updatedAt: new Date(Date.now() - 60_000) } })

    expect(await dopytaj(15, padajacyZapis(1))).toMatchObject({ sprawdzone: 2, rozliczone: 1, bledy: 1 })
    expect(await wpisy(a.id)).toHaveLength(0)
    const al = await alertyOnline(a.id)
    expect(al.map((x) => x.dedupeKey)).toEqual([`payu-blad:${pa.ext}`])
    expect(al[0]!.message).toMatch(/PayU potwierdza wpłatę/)
    expect(await wpisy(b.id)).toHaveLength(1)

    // kolejny przebieg: zapis przechodzi, alert o błędzie się zamyka
    expect(await dopytaj(30)).toMatchObject({ rozliczone: 1, bledy: 0 })
    expect(await wpisy(a.id)).toHaveLength(1)
    expect((await db.alert.findFirstOrThrow({ where: { dedupeKey: `payu-blad:${pa.ext}` } })).closedAt).not.toBeNull()
  })

  it('firma bez kompletu kluczy PayU: przebieg bez błędu i bez odczytów', async () => {
    await wlacz()
    const { id } = await zamowienie(100)
    const p = await start((await link(id, 10000)).token)
    zaplacono(p)
    await db.integrationSecret.deleteMany({})
    expect(await dopytaj(15)).toMatchObject({ rozliczone: 0, bledy: 0 })
    expect(odczyty).toBe(0)
  })
})

describe('W2b: powiadomienie COMPLETED kończy się 5xx: alert dla biura', () => {
  it('zapis wpłaty pada: 5xx i jeden alert payu-blad; ponowienie bez drugiego alertu; udane rozliczenie zamyka alert', async () => {
    await wlacz()
    const { id } = await zamowienie(100)
    const p = await start((await link(id, 10000)).token)
    const zla = padajacyZapis()
    const orgDb = (org: string) => (org === ORG_A ? zla : testDb({ organizationId: org }))
    await expect(powiadom(p, { orgDb })).rejects.toThrow(/zerwane połączenie/)
    await expect(powiadom(p, { orgDb })).rejects.toThrow(/zerwane połączenie/)
    expect(await wpisy(id)).toHaveLength(0)
    const a = await alertyOnline(id)
    expect(a).toHaveLength(1)
    expect(a[0]!.dedupeKey).toBe(`payu-blad:${p.ext}`)
    expect(a[0]!.message).toMatch(/PayU potwierdza wpłatę 100,00.*zapis się nie udał/)
    expect(a[0]!.closedAt).toBeNull()

    // PayU ponawia, baza wróciła
    expect(await powiadom(p)).toMatchObject({ status: 200, body: { ok: true, wynik: 'oplacone' } })
    expect(await wpisy(id)).toHaveLength(1)
    expect((await alertyOnline(id))[0]!.closedAt).not.toBeNull()
  })

  it('brak odczytu z PayU przy powiadomieniu COMPLETED: 503 i alert payu-blad', async () => {
    await wlacz()
    const { id } = await zamowienie(100)
    const p = await start((await link(id, 10000)).token)
    odczytPada = true
    expect(await powiadom(p)).toMatchObject({ status: 503 })
    expect(await powiadom(p)).toMatchObject({ status: 503 })
    const a = await alertyOnline(id)
    expect(a.map((x) => x.dedupeKey)).toEqual([`payu-blad:${p.ext}`])
    expect(await wpisy(id)).toHaveLength(0)
  })

  it('zły podpis albo status inny niż COMPLETED: bez alertu payu-blad', async () => {
    await wlacz()
    const { id } = await zamowienie(100)
    const p = await start((await link(id, 10000)).token)
    odczytPada = true
    const c = cialo(p, 'COMPLETED')
    expect(await obsluzPowiadomieniePayu({ cialo: c, naglowek: 'sender=checkout;signature=00;algorithm=MD5' }, deps())).toMatchObject({ status: 400 })
    const c2 = cialo(p, 'PENDING')
    expect(await obsluzPowiadomieniePayu({ cialo: c2, naglowek: podpis(c2) }, deps())).toMatchObject({ status: 200 })
    expect(await alertyOnline(id)).toHaveLength(0)
  })
})

describe('D2: zmiana kwoty zamówienia z karty a aktywny link', () => {
  it('zmiana ceny pozycji anuluje link „Cała kwota”: zdarzenie z powodem, strona nieaktualna, start odmawia', async () => {
    await wlacz()
    const { id, lineId } = await zamowienie(100)
    const l = await link(id, 10000)
    expect(await zmienCenePoBramce(db, id, lineId, '120', '', 'u-test')).toMatchObject({ blad: null, zmiana: true })

    expect(Number((await db.order.findUniqueOrThrow({ where: { id } })).totalGross)).toBe(120)
    expect(await db.paymentLink.findUniqueOrThrow({ where: { id: l.id } })).toMatchObject({ status: 'ANULOWANY', closedById: AKTOR, sealedToken: null })
    const zd = await db.orderEvent.findMany({ where: { orderId: id, kind: 'LINK_PLATNOSCI_ANULOWANY' } })
    expect(zd.map((e) => (e.data as { powod: string }).powod)).toEqual(['zmiana kwoty zamówienia'])
    expect(await stronaLinku(l.token, deps())).toMatchObject({ ok: true, stan: 'NIEAKTUALNY' })
    expect(await rozpocznijPlatnosc(l.token, { ip: '203.0.113.5' }, deps())).toMatchObject({ ok: false })
    expect(await aktywnyLink(db, id, ENV)).toBeNull()
    // nowy link na aktualną kwotę da się założyć
    expect(await utworzLink(db, { orderId: id, kwotaGr: 12000, tytul: 'x', powod: 'CALOSC', actorId: AKTOR }, ENV)).toMatchObject({ ok: true })
  })

  it('zmiana ilości też anuluje; zapis bez zmiany kwoty i link „Dopłata” zostają', async () => {
    await wlacz()
    const a = await zamowienie(100)
    const la = await link(a.id, 10000)
    // ta sama cena: bez zmiany kwoty, link zostaje
    expect(await zmienCenePoBramce(db, a.id, a.lineId, '100', '', 'u-test')).toMatchObject({ zmiana: false })
    expect((await db.paymentLink.findUniqueOrThrow({ where: { id: la.id } })).status).toBe('AKTYWNY')
    expect(await zmienIloscPoBramce(db, a.id, a.lineId, 2, 'u-test')).toMatchObject({ blad: null, zmiana: true })
    expect((await db.paymentLink.findUniqueOrThrow({ where: { id: la.id } })).status).toBe('ANULOWANY')

    const b = await zamowienie(100)
    const lb = await link(b.id, 2000, 'DOPLATA')
    expect(await zmienCenePoBramce(db, b.id, b.lineId, '130', '', 'u-test')).toMatchObject({ zmiana: true })
    expect((await db.paymentLink.findUniqueOrThrow({ where: { id: lb.id } })).status).toBe('AKTYWNY')
  })
})

describe('Poprawki po przeglądzie W2: zmiana kwoty z kanału (W1) i alert po rozliczeniu (D1)', () => {
  /** Nieopłacone zamówienie ze sklepu z jedną pozycją; zwraca wejście do kolejnej rewizji z kanału. */
  async function zamowienieZKanalu(kwota: number) {
    const a = await product(db, `PL-${Math.random().toString(36).slice(2, 8)}`, 10)
    const wej = order([{ productId: a, qty: 1, unitPriceGross: kwota }], { paymentState: 'UNPAID', totalGross: kwota })
    const id = (await ingestOrder(db, wej, { now: T0 })).orderId!
    return { id, wej }
  }

  it('rewizja z kanału z inną sumą anuluje link „Cała kwota”; automat poczty zakłada nowy na aktualną kwotę', async () => {
    await wlacz()
    const { id, wej } = await zamowienieZKanalu(100)
    const l = await link(id, 10000)
    // poczta przed zmianą: aktywny link na tę samą kwotę
    expect(await linkDoMailaOPlatnosci(db, { orderId: id, tytul: 'Zapłata za zamówienie', actorId: 'system:poczta' }, ENV)).toMatchObject({ ok: true, nowy: false })

    await ingestOrder(db, { ...wej, externalRevision: '2', totalGross: 120, lines: [{ ...wej.lines[0]!, unitPriceGross: 120 }] }, { now: T0 })

    expect(Number((await db.order.findUniqueOrThrow({ where: { id } })).totalGross)).toBe(120)
    expect((await db.paymentLink.findUniqueOrThrow({ where: { id: l.id } })).status).toBe('ANULOWANY')
    const zd = await db.orderEvent.findMany({ where: { orderId: id, kind: 'LINK_PLATNOSCI_ANULOWANY' } })
    expect(zd.map((e) => [(e.data as { powod: string }).powod, e.actorId])).toEqual([['zmiana kwoty zamówienia', 'system:test']])
    expect(await stronaLinku(l.token, deps())).toMatchObject({ ok: true, stan: 'NIEAKTUALNY' })
    // kolejny mail o płatności dostaje nowy link na 120 zł, nie „POMIN”
    expect(await linkDoMailaOPlatnosci(db, { orderId: id, tytul: 'Zapłata za zamówienie', actorId: 'system:poczta' }, ENV)).toMatchObject({ ok: true, nowy: true })
    const aktywne = await db.paymentLink.findMany({ where: { orderId: id, status: 'AKTYWNY' } })
    expect(aktywne.map((x) => String(x.amount))).toEqual(['120'])
  })

  it('rewizja z kanału z tą samą sumą (zmiana opisu) nie rusza linku', async () => {
    await wlacz()
    const { id, wej } = await zamowienieZKanalu(100)
    const l = await link(id, 10000)
    await ingestOrder(db, { ...wej, externalRevision: '2', channelNumber: 'NR-2', lines: [{ ...wej.lines[0]!, name: 'Inna nazwa w sklepie' }] }, { now: T0 })
    expect(Number((await db.order.findUniqueOrThrow({ where: { id } })).totalGross)).toBe(100)
    expect((await db.paymentLink.findUniqueOrThrow({ where: { id: l.id } })).status).toBe('AKTYWNY')
    expect(await db.orderEvent.count({ where: { orderId: id, kind: 'LINK_PLATNOSCI_ANULOWANY' } })).toBe(0)
  })

  it('zapis z powiadomienia pada, a próba jest już rozliczona (druga droga zdążyła): bez alertu payu-blad', async () => {
    await wlacz()
    const { id } = await zamowienie(100)
    const p = await start((await link(id, 10000)).token)
    // transakcja rozliczenia przechodzi (wpłata zapisana), a połączenie zrywa się przed odpowiedzią: ten sam stan co
    // wyjątek powiadomienia w chwili, gdy worker albo ponowione powiadomienie rozliczyło próbę
    const k = testDb({ organizationId: ORG_A })
    klienciZPadajacymZapisem.push(k)
    const orig = k.$transaction.bind(k) as (...a: unknown[]) => Promise<unknown>
    Object.defineProperty(k, '$transaction', {
      configurable: true,
      value: async (...a: unknown[]) => {
        await orig(...a)
        throw new Error('zerwane połączenie po zapisie')
      },
    })
    const orgDb = (org: string) => (org === ORG_A ? k : testDb({ organizationId: org }))
    await expect(powiadom(p, { orgDb })).rejects.toThrow(/zerwane połączenie/)
    expect(await wpisy(id)).toHaveLength(1)
    expect(await alertyOnline(id)).toHaveLength(0)
    // ponowienie PayU: duplikat, dalej bez alertu
    expect(await powiadom(p)).toMatchObject({ status: 200, body: { duplikat: true } })
    expect(await alertyOnline(id)).toHaveLength(0)
  })
})
