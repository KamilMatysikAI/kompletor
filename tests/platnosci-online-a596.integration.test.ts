// Przegląd po fakcie A-596 (link do płatności PayU): W1 link na całą kwotę po opłaceniu zamówienia inną drogą
// (anulowanie przy opłaceniu, strona nieaktualna, alert o nadpłacie) i W3 wpłata z linku niższa niż kwota do zapłaty
// (alert dla obsługi, uczciwy tekst dla klienta). PayU wyłącznie jako atrapa HTTP (podmieniony fetch), klucze testowe.
import { createHash, randomBytes } from 'node:crypto'
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { zmienCenePoBramce } from '@/lib/karta/pozycje'
import { zapiszUstawieniaPayu } from '@/lib/platnosci-online/konfiguracja'
import {
  ALERT_PLATNOSC_ONLINE,
  aktywnyLink,
  linkDoMailaOPlatnosci,
  linkiZamowienia,
  obsluzPowiadomieniePayu,
  resetujLimityLinkow,
  rozliczWplate,
  rozpocznijPlatnosc,
  skrotTokenu,
  stronaLinku,
  tekstPoWplacie,
  utworzLink,
  type ZaleznosciLinku,
} from '@/lib/platnosci-online/link'
import { wyczyscPamiecTokenu } from '@/lib/platnosci-online/payu'
import { ingestOrder, markPaid } from '@/lib/rdzen/zamowienia'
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

const deps = (extra: Partial<ZaleznosciLinku> = {}): ZaleznosciLinku => ({
  sys: () => sys,
  orgDb: (id) => (id === ORG_A ? db : testDb({ organizationId: id })),
  env: ENV,
  fetch: fakeFetch,
  log: () => undefined,
  ...extra,
})

async function wlacz(): Promise<void> {
  const r = await zapiszUstawieniaPayu(db, { wlaczone: 'on', posId: POS, sandbox: 'on', waznoscDni: '14', secondKey: KLUCZ, clientId: POS, clientSecret: 'sekret_testowy' }, AKTOR, ENV)
  expect(r).toMatchObject({ ok: true })
}

/** Zamówienie ze sklepu (dane wejściowe zwracane, żeby test mógł podać kolejną rewizję z kanału). */
async function zamowienie(kwota: number, paymentState: 'UNPAID' | 'PAID' = 'UNPAID') {
  const a = await product(db, `PL-${Math.random().toString(36).slice(2, 8)}`, 10)
  // jedna pozycja w cenie kwoty zamówienia: zmiana ceny na karcie zmienia kwotę o tyle samo
  const wejscie = order([{ productId: a, qty: 1, unitPriceGross: kwota }], { paymentState, totalGross: kwota })
  const id = (await ingestOrder(db, wejscie, { now: T0 })).orderId!
  return { id, wejscie }
}

/** Obsługa zmienia kwotę zamówienia na karcie (cena jedynej pozycji), jak w sekcji „Pozycje”. */
async function zmienKwoteNaKarcie(orderId: string, kwota: number): Promise<void> {
  const l = await db.orderLine.findFirstOrThrow({ where: { orderId } })
  expect(await zmienCenePoBramce(db, orderId, l.id, String(kwota), '', 'u-test')).toMatchObject({ blad: null, zmiana: true })
  expect(Number((await db.order.findUniqueOrThrow({ where: { id: orderId } })).totalGross)).toBe(kwota)
}

async function link(orderId: string, kwotaGr: number, powod = 'CALOSC'): Promise<{ token: string; id: string }> {
  const r = await utworzLink(db, { orderId, kwotaGr, tytul: 'Zapłata za zamówienie', powod, actorId: AKTOR }, ENV)
  if (!r.ok) throw new Error(r.blad)
  return { token: r.token, id: r.link.id }
}

/** Token linku z maila „Brak płatności” (automat poczty): odczyt z adresu na karcie. */
async function linkZMaila(orderId: string): Promise<{ token: string; id: string }> {
  const r = await linkDoMailaOPlatnosci(db, { orderId, tytul: 'Zapłata za zamówienie', actorId: 'system:poczta' }, ENV)
  if (!r.ok) throw new Error(r.powod)
  return { token: r.link.adres!.split('/zaplac/')[1]!, id: r.link.id }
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

async function powiadom(p: { ext: string; payuId: string }) {
  zamowieniaPayu.get(p.payuId)!.status = 'COMPLETED'
  const c = cialo(p, 'COMPLETED')
  return obsluzPowiadomieniePayu({ cialo: c, naglowek: podpis(c) }, deps())
}

const wpisy = (orderId: string) => db.orderPayment.findMany({ where: { orderId }, orderBy: { createdAt: 'asc' } })
const alertyOnline = (orderId: string) => db.alert.findMany({ where: { kind: ALERT_PLATNOSC_ONLINE, ref: orderId } })
/** Spacje twarde z formatowania kwot jako zwykłe (porównania tekstu w testach). */
const tekst = (s: string) => s.replace(/[  ]/g, ' ')

beforeEach(async () => {
  await truncateAll(db)
  await seedBase(db)
  await db.channelConfig.updateMany({ where: { channel: 'WOO', channelAccountId: 'sd' }, data: { statusMode: 'PRACA' } })
  zamowieniaPayu = new Map()
  wyczyscPamiecTokenu()
  resetujLimityLinkow()
})

describe('W1: link na całą kwotę po opłaceniu zamówienia inną drogą', () => {
  it('„Oznacz jako opłacone” anuluje link z maila: strona nieaktualna, start odmawia, karta bez aktywnego linku', async () => {
    await wlacz()
    const { id } = await zamowienie(100)
    const l = await linkZMaila(id)
    expect(await stronaLinku(l.token, deps())).toMatchObject({ ok: true, stan: 'AKTYWNY' })

    await markPaid(db, id, 'PAID', { actorId: AKTOR, now: new Date() })

    expect(await db.paymentLink.findUniqueOrThrow({ where: { id: l.id } })).toMatchObject({ status: 'ANULOWANY', closedById: AKTOR, sealedToken: null })
    const zd = await db.orderEvent.findMany({ where: { orderId: id, kind: 'LINK_PLATNOSCI_ANULOWANY' } })
    expect(zd.map((e) => (e.data as { powod: string }).powod)).toEqual(['zamówienie opłacone'])
    expect(await stronaLinku(l.token, deps())).toMatchObject({ ok: true, stan: 'NIEAKTUALNY' })
    expect(await rozpocznijPlatnosc(l.token, { ip: '203.0.113.5' }, deps())).toMatchObject({ ok: false })
    expect(await aktywnyLink(db, id, ENV)).toBeNull()
    // automat poczty nie zakłada nowego linku na opłacone zamówienie
    expect(await linkDoMailaOPlatnosci(db, { orderId: id, tytul: 'x', actorId: 'system:poczta' }, ENV)).toMatchObject({ ok: false, rodzaj: 'POMIN' })
  })

  it('odczyt kanału „opłacone” anuluje link „Cała kwota”, a link „Dopłata” zostaje', async () => {
    await wlacz()
    const a = await zamowienie(100)
    const calosc = await link(a.id, 10000)
    await ingestOrder(db, { ...a.wejscie, externalRevision: '2', paymentState: 'PAID' }, { now: new Date() })
    expect((await db.order.findUniqueOrThrow({ where: { id: a.id } })).paymentState).toBe('PAID')
    expect(await db.paymentLink.findUniqueOrThrow({ where: { id: calosc.id } })).toMatchObject({ status: 'ANULOWANY', closedById: 'system:test' })

    const b = await zamowienie(100)
    const doplata = await link(b.id, 2000, 'DOPLATA')
    await markPaid(db, b.id, 'PAID', { actorId: AKTOR, now: new Date() })
    expect(await db.paymentLink.findUniqueOrThrow({ where: { id: doplata.id } })).toMatchObject({ status: 'AKTYWNY' })
    expect(await stronaLinku(doplata.token, deps())).toMatchObject({ ok: true, stan: 'AKTYWNY' })
  })

  it('link „Cała kwota” sprzed poprawki przy opłaconym zamówieniu: strona nieaktualna, karta pokazuje anulowany, nowego nie da się założyć', async () => {
    await wlacz()
    const { id } = await zamowienie(100)
    const l = await link(id, 10000)
    // stan jak przed poprawką: zamówienie opłacone, link dalej aktywny w bazie
    await sys.order.update({ where: { id }, data: { paymentState: 'PAID' } })
    expect(await stronaLinku(l.token, deps())).toMatchObject({ ok: true, stan: 'NIEAKTUALNY' })
    expect(await rozpocznijPlatnosc(l.token, { ip: '203.0.113.5' }, deps())).toMatchObject({ ok: false })
    expect(await aktywnyLink(db, id, ENV)).toBeNull()
    expect((await linkiZamowienia(db, id, ENV))[0]).toMatchObject({ id: l.id, status: 'ANULOWANY', adres: null })
    expect(await utworzLink(db, { orderId: id, kwotaGr: 1000, tytul: 'x', powod: 'CALOSC', actorId: AKTOR }, ENV)).toMatchObject({ ok: false, blad: expect.stringMatching(/opłacone/) })
    expect(await utworzLink(db, { orderId: id, kwotaGr: 1000, tytul: 'x', powod: 'DOPLATA', actorId: AKTOR }, ENV)).toMatchObject({ ok: true })
  })

  it('płatność rozpoczęta przed opłaceniem, potwierdzona po nim: jeden wpis i jeden alert z kwotą do zwrotu', async () => {
    await wlacz()
    const { id } = await zamowienie(100)
    const l = await linkZMaila(id)
    const p = await start(l.token)
    await markPaid(db, id, 'PAID', { actorId: AKTOR, now: new Date() })

    expect(await powiadom(p)).toMatchObject({ status: 200, body: { ok: true, wynik: 'doplata' } })
    expect((await wpisy(id)).map((w) => [w.kind, String(w.amount)])).toEqual([['DOPLATA', '100']])
    const a = await alertyOnline(id)
    expect(a).toHaveLength(1)
    expect(tekst(a[0]!.message)).toMatch(/anulowanego/)
    expect(tekst(a[0]!.message)).toMatch(/do zwrotu 100,00/)
    // ponowione powiadomienie: bez drugiego wpisu i alertu
    expect(await powiadom(p)).toMatchObject({ status: 200, body: { duplikat: true } })
    expect(await wpisy(id)).toHaveLength(1)
    expect(await alertyOnline(id)).toHaveLength(1)
  })

  it('wpłata z linku ponad kwotę zamówienia (zamówienie zmniejszone na karcie w trakcie płatności): opłacone i jeden alert z kwotą do zwrotu', async () => {
    await wlacz()
    const { id } = await zamowienie(100)
    const l = await link(id, 10000)
    const p = await start(l.token)
    // obsługa zmniejsza kwotę na karcie, gdy klient jest już w bramce: link anulowany (D2), płatność i tak dochodzi
    await zmienKwoteNaKarcie(id, 80)
    expect((await db.paymentLink.findUniqueOrThrow({ where: { id: l.id } })).status).toBe('ANULOWANY')
    expect(await powiadom(p)).toMatchObject({ status: 200, body: { wynik: 'oplacone' } })
    expect((await db.order.findUniqueOrThrow({ where: { id } })).paymentState).toBe('PAID')
    expect(await wpisy(id)).toHaveLength(1)
    const a = await alertyOnline(id)
    expect(a).toHaveLength(1)
    expect(tekst(a[0]!.message)).toMatch(/z linku anulowanego/)
    expect(tekst(a[0]!.message)).toMatch(/ponad kwotę zamówienia, do zwrotu 20,00/)
    expect(a[0]!.dedupeKey).toBe(`payu-nieaktualny:${p.ext}`)
  })

  it('wpłata z linku „Dopłata” ponad kwotę po zmniejszeniu zamówienia na karcie: link działa dalej, alert o nadpłacie', async () => {
    await wlacz()
    const { id } = await zamowienie(100)
    const l = await link(id, 10000, 'DOPLATA')
    await zmienKwoteNaKarcie(id, 80)
    expect((await db.paymentLink.findUniqueOrThrow({ where: { id: l.id } })).status).toBe('AKTYWNY')
    const p = await start(l.token)
    expect(await powiadom(p)).toMatchObject({ status: 200, body: { wynik: 'oplacone' } })
    const a = await alertyOnline(id)
    expect(a).toHaveLength(1)
    expect(tekst(a[0]!.message)).toMatch(/ponad kwotę zamówienia, do zwrotu 20,00/)
    expect(a[0]!.dedupeKey).toBe(`payu-nadplata:${p.ext}`)
  })
})

describe('W3: wpłata z linku niższa niż kwota do zapłaty', () => {
  it('„Cała kwota” zwiększona na karcie w trakcie płatności: link anulowany, wpłata zapisana, jeden alert z kwotą do dopłaty', async () => {
    await wlacz()
    const { id } = await zamowienie(100)
    const l = await link(id, 10000)
    const p = await start(l.token)
    await zmienKwoteNaKarcie(id, 120)
    expect((await db.paymentLink.findUniqueOrThrow({ where: { id: l.id } })).status).toBe('ANULOWANY')

    expect(await powiadom(p)).toMatchObject({ status: 200, body: { ok: true, wynik: 'czesciowa' } })
    expect((await db.order.findUniqueOrThrow({ where: { id } })).paymentState).toBe('UNPAID')
    expect(await wpisy(id)).toHaveLength(1)
    const a = await alertyOnline(id)
    expect(a).toHaveLength(1)
    expect(tekst(a[0]!.message)).toMatch(/z linku anulowanego/)
    expect(tekst(a[0]!.message)).toMatch(/niższa niż kwota do zapłaty: do dopłaty zostaje 20,00/)
    expect(a[0]!.dedupeKey).toBe(`payu-nieaktualny:${p.ext}`)
    expect(await powiadom(p)).toMatchObject({ status: 200, body: { duplikat: true } })
    expect(await alertyOnline(id)).toHaveLength(1)
  })

  it('alert dla obsługi z kwotą do dopłaty, zamówienie nieopłacone, klient widzi ile zostało; ponowienie bez drugiego alertu', async () => {
    await wlacz()
    const { id } = await zamowienie(100)
    // link „Dopłata” zostaje po zmianie kwoty na karcie (D2 anuluje tylko linki na całą kwotę)
    const l = await link(id, 10000, 'DOPLATA')
    const p = await start(l.token)
    // obsługa dodała do zamówienia po wysłaniu linku: zamówienie na 120
    await zmienKwoteNaKarcie(id, 120)

    expect(await powiadom(p)).toMatchObject({ status: 200, body: { ok: true, wynik: 'czesciowa' } })
    expect((await db.order.findUniqueOrThrow({ where: { id } })).paymentState).toBe('UNPAID')
    expect(await wpisy(id)).toHaveLength(1)
    const a = await alertyOnline(id)
    expect(a).toHaveLength(1)
    expect(tekst(a[0]!.message)).toMatch(/Wpłata PayU 100,00 .* niższa niż kwota do zapłaty: do dopłaty zostaje 20,00/)
    expect(a[0]!.dedupeKey).toBe(`payu-czesciowa:${p.ext}`)

    const s = await stronaLinku(l.token, deps())
    expect(s).toMatchObject({ ok: true, stan: 'OPLACONY', doDoplatyGr: 2000 })
    if (!s.ok) throw new Error('strona')
    const t = tekst(tekstPoWplacie(s))
    expect(t).toMatch(/do dopłaty zostało 20,00/)
    expect(t).toMatch(/odezwie się/)
    expect(t).not.toMatch(/Nic więcej/)

    // ponowione powiadomienie i powtórne rozliczenie tej samej próby: bez drugiego wpisu i alertu
    expect(await powiadom(p)).toMatchObject({ status: 200, body: { duplikat: true } })
    const proba = await sys.paymentLinkAttempt.findUniqueOrThrow({ where: { extOrderId: p.ext } })
    expect(await rozliczWplate(db, proba.id, p.payuId)).toBe('duplikat')
    expect(await wpisy(id)).toHaveLength(1)
    expect(await alertyOnline(id)).toHaveLength(1)
  })

  it('wpłata pokrywająca zamówienie: bez alertu, klient czyta „nic więcej nie musisz robić”', async () => {
    await wlacz()
    const { id } = await zamowienie(100)
    const l = await link(id, 10000)
    expect(await powiadom(await start(l.token))).toMatchObject({ body: { wynik: 'oplacone' } })
    expect(await alertyOnline(id)).toHaveLength(0)
    const s = await stronaLinku(l.token, deps())
    expect(s).toMatchObject({ ok: true, stan: 'OPLACONY', doDoplatyGr: 0 })
    if (!s.ok) throw new Error('strona')
    expect(tekstPoWplacie(s)).toMatch(/Nic więcej nie musisz robić/)
  })
})
