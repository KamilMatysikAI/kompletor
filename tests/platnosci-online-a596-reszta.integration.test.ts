// Przegląd po fakcie A-596, część „reszta”, W1: wpłata PayU do zamówienia anulowanego za brak wpłaty (EXPIRED_UNPAID)
// przy bramce online (`nieudanaPlatnoscOnline`), a potem „Przywróć i oznacz jako opłacone” na karcie. Zapisana wpłata
// PayU spełnia bramkę: przywrócenie bez drugiego wpisu WPLATA i bez fałszywego „Do zwrotu”; kwota z formularza przy
// wpłatach już pokrywających zamówienie = odmowa. PayU wyłącznie jako atrapa HTTP (podmieniony fetch), klucze testowe.
import { createHash, randomBytes } from 'node:crypto'
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { createElement as h } from 'react'
import { permissionsOf } from '@/lib/auth/uprawnienia'
import { BRAMKA_BEZ_POTWIERDZENIA } from '@/lib/karta/bramka-online'
import { daneKarty } from '@/lib/karta/dane'
import { oplacZPrzywroceniem, oznaczOplacone, rozliczenie, zapiszPlatnosc } from '@/lib/karta/platnosci'
import { zapiszUstawieniaPayu } from '@/lib/platnosci-online/konfiguracja'
import { linkDoMailaOPlatnosci, obsluzPowiadomieniePayu, resetujLimityLinkow, rozpocznijPlatnosc, skrotTokenu, type ZaleznosciLinku } from '@/lib/platnosci-online/link'
import { wyczyscPamiecTokenu } from '@/lib/platnosci-online/payu'
import { getPolicy, termsFor } from '@/lib/rdzen/polityka'
import { mergeFlags } from '@/lib/rdzen/rezerwacja'
import { ingestOrder, runReservationExpiry } from '@/lib/rdzen/zamowienia'
import { ORG_A, testDb, testSystemDb, truncateAll } from './db'
import { order, product, seedBase, T0 } from './rdzen-fixtures'

vi.mock('server-only', () => ({}))
vi.mock('next/headers', () => ({ cookies: async () => ({ get: () => undefined, set: () => undefined }), headers: async () => new Headers() }))
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }))
vi.mock('@/lib/panel/kontekst', () => ({
  requireSession: async () => {
    throw new Error('akcja nie powinna się wykonać w teście renderu')
  },
  requirePermission: async () => {
    throw new Error('akcja nie powinna się wykonać w teście renderu')
  },
}))

const { Platnosc } = await import('@/app/(panel)/zamowienia/[id]/platnosc')

const db = testDb()
const sys = testSystemDb()
afterAll(async () => {
  await db.$disconnect()
})

const ENV = { EKRANY_PRACA: '1', APP_ENCRYPTION_KEY: randomBytes(32).toString('hex'), APP_PUBLIC_URL: 'https://panel.example.com', APP_MODE: 'self-host' }
const KLUCZ = 'drugi_klucz_r'
const POS = '300746'
const AKTOR = 'user:u-test'
const WLASCICIEL = permissionsOf({ role: 'WLASCICIEL', permissions: [], deniedPermissions: [] })
const kto = { userId: 'u-test', uprawnienia: WLASCICIEL }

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

const deps = (): ZaleznosciLinku => ({
  sys: () => sys,
  orgDb: (id) => (id === ORG_A ? db : testDb({ organizationId: id })),
  env: ENV,
  fetch: fakeFetch,
  log: () => undefined,
})

async function wlacz(): Promise<void> {
  const r = await zapiszUstawieniaPayu(db, { wlaczone: 'on', posId: POS, sandbox: 'on', waznoscDni: '14', secondKey: KLUCZ, clientId: POS, clientSecret: 'sekret_testowy' }, AKTOR, ENV)
  expect(r).toMatchObject({ ok: true })
}

function cialo(p: { ext: string; payuId: string }, status: string): string {
  const z = zamowieniaPayu.get(p.payuId)
  return JSON.stringify({
    order: { orderId: p.payuId, extOrderId: p.ext, merchantPosId: POS, currencyCode: z?.waluta ?? 'PLN', totalAmount: z?.kwota ?? '0', status, products: [] },
    localReceiptDateTime: '2026-12-10T12:58:14.828+01:00',
  })
}
const podpis = (c: string) => `sender=checkout;signature=${createHash('md5').update(c + KLUCZ).digest('hex')};algorithm=MD5;content=DOCUMENT`

/**
 * Scenariusz z przeglądu: zamówienie ze sklepu 100 zł po nieudanej płatności online (znacznik bramki), link z maila
 * „Nieudana płatność”, klient zaczyna płatność, zamówienie anuluje się za brak wpłaty, a PayU potwierdza wpłatę potem.
 */
async function wplataPoAnulowaniu(): Promise<string> {
  await wlacz()
  const a = await product(db, `R-${Math.random().toString(36).slice(2, 8)}`, 10)
  const id = (await ingestOrder(db, order([{ productId: a, qty: 1, unitPriceGross: 100 }], { paymentState: 'UNPAID', totalGross: 100 }), { now: T0 })).orderId!
  const o = await db.order.findUniqueOrThrow({ where: { id } })
  await db.order.update({ where: { id }, data: { flags: mergeFlags(o, { nieudanaPlatnoscOnline: true }) } })
  const l = await linkDoMailaOPlatnosci(db, { orderId: id, tytul: 'Zapłata za zamówienie', actorId: 'system:poczta' }, ENV)
  if (!l.ok) throw new Error(l.powod)
  const token = l.link.adres!.split('/zaplac/')[1]!
  expect(await rozpocznijPlatnosc(token, { ip: '203.0.113.5' }, deps())).toMatchObject({ ok: true })
  const proba = await sys.paymentLinkAttempt.findFirstOrThrow({ where: { link: { tokenHash: skrotTokenu(token) } }, orderBy: { createdAt: 'desc' } })
  const p = { ext: proba.extOrderId, payuId: proba.payuOrderId! }

  const po = new Date(termsFor(T0, await getPolicy(db)).reservationDeadline.getTime() + 60_000)
  await runReservationExpiry(db, { now: po })
  expect(await db.order.findUniqueOrThrow({ where: { id } })).toMatchObject({ status: 'ANULOWANE', cancelReason: 'EXPIRED_UNPAID', paymentState: 'UNPAID' })

  zamowieniaPayu.get(p.payuId)!.status = 'COMPLETED'
  const c = cialo(p, 'COMPLETED')
  expect(await obsluzPowiadomieniePayu({ cialo: c, naglowek: podpis(c) }, deps())).toMatchObject({ status: 200, body: { wynik: 'po-anulowaniu' } })
  const pa = await db.order.findUniqueOrThrow({ where: { id } })
  expect(pa).toMatchObject({ status: 'ANULOWANE', paymentState: 'UNPAID' })
  expect((pa.flags as Record<string, unknown>).nieudanaPlatnoscOnline).toBe(true)
  return id
}

/** Zamówienie ze sklepu 100 zł po nieudanej płatności online (znacznik bramki), nieopłacone, nieanulowane. */
async function zBramka(): Promise<string> {
  await wlacz()
  const a = await product(db, `R-${Math.random().toString(36).slice(2, 8)}`, 10)
  const id = (await ingestOrder(db, order([{ productId: a, qty: 1, unitPriceGross: 100 }], { paymentState: 'UNPAID', totalGross: 100 }), { now: T0 })).orderId!
  const o = await db.order.findUniqueOrThrow({ where: { id } })
  await db.order.update({ where: { id }, data: { flags: mergeFlags(o, { nieudanaPlatnoscOnline: true }) } })
  return id
}

const wplaty = (orderId: string) => db.orderPayment.findMany({ where: { orderId }, orderBy: { createdAt: 'asc' } })
const render = async (id: string) => renderToStaticMarkup(h(Platnosc, { d: (await daneKarty(db, id, kto, { env: ENV }))!, uprawnienia: WLASCICIEL }))

beforeEach(async () => {
  await truncateAll(db)
  await seedBase(db)
  await db.channelConfig.updateMany({ where: { channel: 'WOO', channelAccountId: 'sd' }, data: { statusMode: 'PRACA' } })
  zamowieniaPayu = new Map()
  wyczyscPamiecTokenu()
  resetujLimityLinkow()
})

describe('A-596 reszta W1: przywrócenie po wpłacie PayU do anulowanego za brak wpłaty, przy bramce online', () => {
  it('karta: zamiast formularza bramki zwykły przycisk z informacją o zapisanych wpłatach', async () => {
    const id = await wplataPoAnulowaniu()
    const html = await render(id)
    expect(html).toContain('Przywróć i oznacz jako opłacone')
    expect(html).toMatch(/Wpłaty zapisane na zamówieniu \(100,00\s?zł\) pokrywają/)
    expect(html).not.toContain('id="ob-kwota"')
  })

  it('„Przywróć i oznacz jako opłacone” bez formularza: przywrócone, opłacone, jeden wpis WPLATA, rozliczone (bez „Do zwrotu”)', async () => {
    const id = await wplataPoAnulowaniu()
    expect(await oznaczOplacone(db, { orderId: id, ...kto }, ENV)).toEqual({ blad: null, zmiana: true })
    const o = await db.order.findUniqueOrThrow({ where: { id } })
    expect(o.status).not.toBe('ANULOWANE')
    expect(o.paymentState).toBe('PAID')
    const w = await wplaty(id)
    expect(w).toHaveLength(1)
    expect(w[0]).toMatchObject({ kind: 'WPLATA', method: 'PayU', actorId: 'system:payu' })
    const r = rozliczenie(o, w)
    expect(r).toMatchObject({ zaplaconoGr: 10000, roznicaGr: 0, zwrotMaxGr: 0 })
    expect(await render(id)).not.toContain('Do zwrotu')
  })

  it('kwota z formularza przy wpłatach już pokrywających zamówienie: odmowa, bez drugiego wpisu, zamówienie dalej anulowane', async () => {
    const id = await wplataPoAnulowaniu()
    const r = await oznaczOplacone(db, { orderId: id, kwota: '100', data: '', metoda: 'przelew', potwierdzenie: 'tak', ...kto }, ENV)
    expect(r.zmiana).toBe(false)
    expect(r.blad).toMatch(/już pokrywają/)
    expect(await wplaty(id)).toHaveLength(1)
    expect(await db.order.findUniqueOrThrow({ where: { id } })).toMatchObject({ status: 'ANULOWANE', paymentState: 'UNPAID' })
  })

  it('bez wpłaty PayU bramka dalej wymaga formularza (regresja A-583)', async () => {
    const id = await zBramka()
    expect(await oznaczOplacone(db, { orderId: id, ...kto }, ENV)).toEqual({ blad: BRAMKA_BEZ_POTWIERDZENIA, zmiana: false })
    expect(await render(id)).toContain('id="ob-kwota"')
  })

  it('W1 (przegląd poprawki): dopłaty z karty 60 + 40 zł pokrywają kwotę → zwykły przycisk, „Oznacz jako opłacone” bez formularza, bez kolejnego wpisu', async () => {
    const id = await zBramka()
    for (const kwota of ['60', '40']) expect(await zapiszPlatnosc(db, { orderId: id, rodzaj: 'DOPLATA', kwota, data: '', metoda: 'przelew', ...kto }, ENV)).toEqual({ blad: null, zmiana: true })
    const html = await render(id)
    expect(html).toContain('Oznacz jako opłacone')
    expect(html).not.toContain('id="ob-kwota"')
    expect(html).toMatch(/Wpłaty zapisane na zamówieniu \(100,00\s?zł\) pokrywają/)
    expect(await oznaczOplacone(db, { orderId: id, ...kto }, ENV)).toEqual({ blad: null, zmiana: true })
    const o = await db.order.findUniqueOrThrow({ where: { id } })
    expect(o.paymentState).toBe('PAID')
    const w = await wplaty(id)
    expect(w.map((x) => x.kind)).toEqual(['DOPLATA', 'DOPLATA'])
    expect(rozliczenie(o, w)).toMatchObject({ zaplaconoGr: 10000, roznicaGr: 0, zwrotMaxGr: 0 })
    expect(await render(id)).not.toContain('Do zwrotu')
  })

  it('W1: odmowa kwoty z formularza wskazuje drogę, która działa (oznaczenie bez kwoty przechodzi, bez nowego wpisu)', async () => {
    const id = await zBramka()
    expect(await zapiszPlatnosc(db, { orderId: id, rodzaj: 'DOPLATA', kwota: '100', data: '', metoda: 'gotówka', ...kto }, ENV)).toMatchObject({ zmiana: true })
    const r = await oznaczOplacone(db, { orderId: id, kwota: '100', data: '', metoda: 'przelew', potwierdzenie: 'tak', ...kto }, ENV)
    expect(r).toMatchObject({ zmiana: false, blad: expect.stringMatching(/już pokrywają/) })
    expect(await wplaty(id)).toHaveLength(1)
    expect(await oznaczOplacone(db, { orderId: id, ...kto }, ENV)).toEqual({ blad: null, zmiana: true })
    expect(await wplaty(id)).toHaveLength(1)
  })

  it('D3: wpłata PayU zwrócona w całości nie spełnia bramki (szybkie sprawdzenie i pod blokadą)', async () => {
    const id = await wplataPoAnulowaniu()
    const stary = await db.order.findUniqueOrThrow({ where: { id } })
    expect(await zapiszPlatnosc(db, { orderId: id, rodzaj: 'ZWROT', kwota: '100', data: '', metoda: 'przelew', ...kto }, ENV)).toEqual({ blad: null, zmiana: true })
    expect(await oznaczOplacone(db, { orderId: id, ...kto }, ENV)).toEqual({ blad: BRAMKA_BEZ_POTWIERDZENIA, zmiana: false })
    // stary wiersz sprzed zwrotu (jak akcja z listy pracy): decyduje sprawdzenie pod blokadą
    expect(await oplacZPrzywroceniem(db, stary, AKTOR)).toEqual({ blad: BRAMKA_BEZ_POTWIERDZENIA, zmiana: false })
    expect(await db.order.findUniqueOrThrow({ where: { id } })).toMatchObject({ status: 'ANULOWANE', paymentState: 'UNPAID' })
    expect(await render(id)).toContain('id="ob-kwota"')
  })

  it('D3: wpłata PayU niższa niż kwota (pozycja dopisana po linku) → formularz bramki, bez niego odmowa, z nim dopłata reszty', async () => {
    const id = await wplataPoAnulowaniu()
    await db.order.update({ where: { id }, data: { totalGross: '120.00' } })
    expect(await render(id)).toContain('id="ob-kwota"')
    expect(await oznaczOplacone(db, { orderId: id, ...kto }, ENV)).toEqual({ blad: BRAMKA_BEZ_POTWIERDZENIA, zmiana: false })
    expect(await oznaczOplacone(db, { orderId: id, kwota: '20', data: '', metoda: 'przelew', potwierdzenie: 'tak', ...kto }, ENV)).toEqual({ blad: null, zmiana: true })
    const o = await db.order.findUniqueOrThrow({ where: { id } })
    expect(o.paymentState).toBe('PAID')
    const w = await wplaty(id)
    expect(w).toHaveLength(2)
    expect(rozliczenie(o, w)).toMatchObject({ zaplaconoGr: 12000, roznicaGr: 0 })
  })
})
