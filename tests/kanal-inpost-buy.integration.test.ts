// Konto InPost Buy na bazie, wyłącznie na atrapie fetch (atrapa rzuca błąd przy każdym obcym adresie, zero sieci):
// dodanie konta i sekretu → test połączenia (same odczyty) → „Pobierz oferty” (powiązanie po SKU) → zamówienie z 20
// liniami po sztuce dwóch ofert = 2 pozycje po 10 z rezerwacją → odbiorca: adres zastępczy e-mail kanału bez zmiany
// w `receiver.email` zlecenia paczkomatowego, `target_point` = kod punktu (przez zapisany rekord klienta) → zapis stanu
// w trybie PRACA z włączonym zapisem (komendy PENDING → wiersz ChannelStockImport → odczyt wyniku) → zamówienie sprzed
// punktu cięcia konta (`zamowieniaOd`) nie wchodzi, chyba że system sam widział je nieopłacone już po punkcie (wpłata
// po punkcie). Dane fikcyjne.
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Prisma } from '@prisma/client'
import { defaultRegistry } from '@/lib/adaptery/domyslne'
import { INPOST_BUY_SECRET } from '@/lib/adaptery/inpost-buy'
import { createAccountAdapter, loadChannelAccounts } from '@/lib/adaptery/konta'
import { SPRZED_PUNKTU_CIECIA, ZAMOWIENIA_OD } from '@/lib/adaptery/punkt-ciecia-konta'
import { ALERT_OPLACONE_SPRZED_PUNKTU, OSTRZEZENIE_OPLACONE_PO_PUNKCIE, pollAccount } from '@/lib/cien/odczyt-zamowien'
import { odbiorcaPrzesylki } from '@/lib/klienci/wejscia'
import { przebiegImportowStanow } from '@/lib/kanaly/importy-stanow'
import { pobierzOferty } from '@/lib/kanaly/oferty'
import { adapterStanowKonta, wyslijStanyKonta } from '@/lib/kanaly/zapis-host'
import { fullSyncChannel } from '@/lib/rdzen/propagacja'
import { setSecret } from '@/lib/sekrety'
import { ustawieniaInpost, wyliczPrzesylkeInpost } from '@/lib/wysylka/inpost'
import { buildShipmentPayload } from '@/lib/wysylka/zlecenie-inpost'
import { INPOST_BUY_SRODOWISKA } from '@/lib/zrodla/inpost-buy'
import type { FetchLike } from '@/lib/zrodla/http'
import { dodajKonto, testKonta } from '@/scripts/konto-kanalu'
import { ORG_A, testDb, truncateAll } from './db'
import { product, seedBase, stockOf } from './rdzen-fixtures'

// przyjęcie zamówienia w rdzeniu: domyślnie prawdziwe; `awarieIngest` > 0 = tyle wywołań kończy się błędem przejściowym
// (jak zerwane połączenie z bazą), żeby sprawdzić ponowienie z listy odczytu
const awaria = vi.hoisted(() => ({ ingest: 0 }))
vi.mock('@/lib/rdzen/zamowienia', async (importOriginal) => {
  const orig = await importOriginal<typeof import('@/lib/rdzen/zamowienia')>()
  return {
    ...orig,
    ingestOrder: (...args: Parameters<typeof orig.ingestOrder>) => {
      if (awaria.ingest > 0) {
        awaria.ingest--
        return Promise.reject(new Error('atrapa: przejściowy błąd bazy przy przyjęciu'))
      }
      return orig.ingestOrder(...args)
    },
  }
})

const db = testDb()
afterAll(async () => {
  await db.$disconnect()
})

const T = new Date('2026-12-10T12:00:00.000Z')
const M = 60_000
const at = (ms: number) => new Date(T.getTime() + ms)
const ENV = { APP_ENCRYPTION_KEY: '5'.repeat(64), CUSTOMER_DATA_KEYS: `1:${'6'.repeat(64)}`, CUSTOMER_LOOKUP_KEY: 'e'.repeat(64), DANE_KLIENTA_ZAPIS: '1' }
const SRC = { env: ENV, envFallback: false }
const FAST = { minIntervalMs: 0, retry: { attempts: 1, baseDelayMs: 0 } }
const ORG = '123e4567-e89b-42d3-a456-426614174000'
const CLIENT = 'app-test01'
const SECRET = 'tajny-sekret-testowy'
const IB = { channel: 'INPOST_BUY' as const, channelAccountId: 'ib1' }
const where = { organizationId_channel_channelAccountId: { organizationId: ORG_A, ...IB } }
const OFERTA_A = '0b7c3c1e-0000-4000-8000-00000000000a'
const OFERTA_B = '0b7c3c1e-0000-4000-8000-00000000000b'
const ALIAS = 'Kup.Ab12Cd+X@market.example.invalid'
const PUNKT = 'TST01M'
const registry = defaultRegistry()

interface Komenda {
  status: 'PENDING' | 'SUCCESS' | 'FAILURE'
  offerId: string
}

/** Atrapa API sprzedawcy: token, zamówienia, oferty, PATCH stanów z komendami. Każdy inny adres = błąd (zero sieci). */
function atrapa() {
  const zamowienia = new Map<string, Record<string, unknown>>()
  const oferty = new Map<string, Record<string, unknown>>()
  const komendy = new Map<string, Komenda>()
  const zadania: { metoda: string; sciezka: string; body?: unknown }[] = []
  let nr = 0
  const base = `/inpsa/v1/organizations/${ORG}`
  const fetch: FetchLike = async (url, init) => {
    const metoda = init?.method ?? 'GET'
    if (url === INPOST_BUY_SRODOWISKA.prod.token) {
      if (metoda !== 'POST') throw new Error('atrapa: token tylko POST')
      return Response.json({ access_token: 'tok-testowy', expires_in: 599 })
    }
    const u = new URL(url)
    if (u.origin !== new URL(INPOST_BUY_SRODOWISKA.prod.api).origin || !u.pathname.startsWith(base)) throw new Error(`atrapa: obcy adres ${u.origin}${u.pathname}`)
    const sciezka = u.pathname.slice(base.length)
    const body = init?.body ? (JSON.parse(String(init.body)) as unknown) : undefined
    zadania.push({ metoda, sciezka, ...(body !== undefined ? { body } : {}) })
    const strona = (all: Record<string, unknown>[]) => {
      const limit = Number(u.searchParams.get('limit') ?? 10)
      if (limit > 30) return new Response('{}', { status: 400 })
      const offset = Number(u.searchParams.get('offset') ?? 0)
      return Response.json({ page: { limit, offset, total: all.length }, data: all.slice(offset, offset + limit) })
    }
    if (sciezka === '/offers/stocks' && metoda === 'PATCH') {
      const lista = body as { offerId: string; stock: { quantity: number; unit: string } }[]
      return Response.json(
        lista.map((x) => {
          const commandId = `c0ffee00-0000-4000-8000-${String(++nr).padStart(12, '0')}`
          komendy.set(commandId, { status: 'PENDING', offerId: x.offerId })
          return { offerId: x.offerId, commandId, status: 'PENDING' }
        }),
      )
    }
    if (metoda !== 'GET') throw new Error(`atrapa: nieoczekiwany zapis ${metoda} ${sciezka}`)
    if (sciezka.startsWith('/offers/commands/')) {
      const k = komendy.get(decodeURIComponent(sciezka.slice('/offers/commands/'.length)))
      return k ? Response.json({ id: 'x', status: k.status }) : new Response('{}', { status: 404 })
    }
    if (sciezka === '/offers') return strona([...oferty.values()])
    if (sciezka.startsWith('/offers/')) {
      const o = oferty.get(decodeURIComponent(sciezka.slice('/offers/'.length)))
      return o ? Response.json(o) : new Response('{}', { status: 404 })
    }
    if (sciezka === '/orders') {
      const od = u.searchParams.get('updatedAtGte')
      return strona(
        [...zamowienia.values()]
          .filter((o) => !od || Date.parse(String(o['updatedAt'])) >= Date.parse(od))
          .sort((a, b) => String(a['createdAt']).localeCompare(String(b['createdAt']))),
      )
    }
    if (sciezka.startsWith('/orders/')) {
      const o = zamowienia.get(decodeURIComponent(sciezka.slice('/orders/'.length)))
      return o ? Response.json(o) : new Response('{}', { status: 404 })
    }
    return new Response('{}', { status: 404 })
  }
  return { zamowienia, oferty, komendy, zadania, fetch, zapisy: () => zadania.filter((z) => z.metoda !== 'GET') }
}

function oferta(id: string, sku: string, qty: number) {
  return {
    metadata: { validationErrors: [], rejectionReasons: [] },
    offer: {
      id,
      createdAt: `2026-08-01T10:00:0${id.slice(-1) === 'a' ? 1 : 2}Z`,
      status: 'PUBLISHED',
      externalId: sku,
      product: { name: `Produkt testowy ${sku}`, brand: 'Marka testowa', sku },
      stock: { quantity: qty, unit: 'UNIT' },
      price: { grossPrice: { amount: 10.7, currency: 'PLN' }, finalPrice: { amount: 10.7, currency: 'PLN' } },
    },
  }
}

function linia(offerId: string, sku: string) {
  const cena = { amount: 10.7, currency: 'PLN' }
  return { offer: { offerId, externalId: sku, product: { productId: `p-${sku}`, name: `Produkt testowy ${sku}`, sku, ean: '5901234123457' }, price: cena, finalPrice: cena, basePrice: cena } }
}

/** Zamówienie paczkomatowe opłacone BLIK-iem: 10 linii oferty A i 10 oferty B (jedna linia = jedna sztuka). */
function zamowienie(id: string, createdAt: Date, updatedAt: Date) {
  return {
    id,
    organizationId: ORG,
    createdAt: createdAt.toISOString(),
    updatedAt: updatedAt.toISOString(),
    status: 'ACCEPTED',
    customer: { firstName: 'Anna', lastName: 'Fikcyjna', email: 'inny.alias@market.example.invalid', phoneNumber: '+48600000001' },
    delivery: {
      deliveryType: 'APM',
      deliveryPoint: PUNKT,
      email: ALIAS,
      phoneNumber: '+48600100200',
      address: { street: 'Przykładowa', building: '12', flat: '3', city: 'Testowo', postCode: '00-001', countryCode: 'PL' },
      price: { amount: 12.99, currency: 'PLN' },
      parcels: [],
    },
    orderLines: [...Array.from({ length: 10 }, () => linia(OFERTA_A, 'IB-A')), ...Array.from({ length: 10 }, () => linia(OFERTA_B, 'IB-B'))],
    finalPrice: { amount: 214, currency: 'PLN' },
    basePrice: { amount: 214, currency: 'PLN' },
    paymentDetails: { selectedPaymentType: 'BLIK_CODE', payments: [{ paymentId: `pay-${id}`, paymentType: 'BLIK_CODE', paymentDate: createdAt.toISOString() }] },
  }
}

/** To samo zamówienie jako koszyk bez wpłaty (`CREATED`, pusta lista płatności) = szkic w kanale. */
function szkic(id: string, createdAt: Date, updatedAt: Date) {
  const z = zamowienie(id, createdAt, updatedAt)
  return { ...z, status: 'CREATED', paymentDetails: { selectedPaymentType: 'BLIK_CODE', payments: [] } }
}

/** Opłacone później: wpłata z chwilą `paidAt`, nowa rewizja. */
function oplacone(id: string, createdAt: Date, paidAt: Date) {
  const z = zamowienie(id, createdAt, paidAt)
  return { ...z, paymentDetails: { selectedPaymentType: 'BLIK_CODE', payments: [{ paymentId: `pay-${id}`, paymentType: 'BLIK_CODE', paymentDate: paidAt.toISOString() }] } }
}

let atr: ReturnType<typeof atrapa>
const ctx = (now: Date) => ({ registry, secrets: SRC, now, fetch: atr.fetch, http: FAST })
const konto = async () => (await loadChannelAccounts(db)).find((a) => a.channel === 'INPOST_BUY')!
async function ustawKonfig(zmiana: Record<string, unknown>, tryb?: 'PRACA') {
  const cfg = (await db.channelConfig.findUniqueOrThrow({ where })).config as Record<string, unknown>
  await db.channelConfig.update({ where, data: { config: { ...cfg, ...zmiana } as Prisma.InputJsonValue, ...(tryb ? { stockMode: tryb } : {}) } })
}

beforeEach(async () => {
  await truncateAll(db)
  await seedBase(db)
  atr = atrapa()
  awaria.ingest = 0
})

describe('konto InPost Buy na atrapie', () => {
  it('konto → test połączenia → oferty po SKU → zamówienie 20 linii = 2×10 z rezerwacją → paczkomat z adresem zastępczym → zapis stanu z komendami; sprzed punktu cięcia nie wchodzi', async () => {
    // 1. dodanie konta (wersja z zapisem, zapis wyłączony) i test połączenia: bez sekretu błąd, z sekretem same odczyty
    await dodajKonto(db, registry, { kanal: 'INPOST_BUY', konto: 'ib1', nazwa: 'InPost Buy', adapter: 'inpost.buy.zapis.v1', config: { organizationId: ORG, clientId: CLIENT } }, 'test-a')
    const bez = await testKonta(db, registry, SRC, 'INPOST_BUY/ib1', { fetch: atr.fetch })
    expect(bez.code).toBe(1)
    expect(bez.lines[0]).toContain(INPOST_BUY_SECRET)
    await setSecret(db, INPOST_BUY_SECRET, SECRET, ENV, IB)
    atr.oferty.set(OFERTA_A, oferta(OFERTA_A, 'IB-A', 30))
    atr.oferty.set(OFERTA_B, oferta(OFERTA_B, 'IB-B', 30))
    const ok = await testKonta(db, registry, SRC, 'INPOST_BUY/ib1', { fetch: atr.fetch })
    expect(ok.code).toBe(0)
    expect(ok.lines[0]).toContain('odczyt zamówień i ofert działa')
    expect(((await db.channelConfig.findUniqueOrThrow({ where })).config as Record<string, unknown>)['zapisWlaczony']).toBeUndefined()
    expect(atr.zapisy()).toEqual([])

    // 2. „Pobierz oferty”: powiązanie z produktami po SKU (externalId oferty w kanale)
    const a = await product(db, 'IB-A', 30)
    const b = await product(db, 'IB-B', 30)
    const adapter = await createAccountAdapter(db, registry, await konto(), SRC, { fetch: atr.fetch, now: () => T, http: FAST })
    const w = await pobierzOferty(db, IB, adapter, { hasBl: false, hasWfirma: true, actorId: 'test', now: T })
    expect(w).toMatchObject({ status: 'OK', read: 2, errors: 0, unreadable: 0 })
    const powiazane = await db.channelOffer.findMany({ where: IB, orderBy: { externalId: 'asc' }, select: { externalId: true, productId: true, active: true } })
    expect(powiazane).toEqual([
      { externalId: OFERTA_A, productId: a, active: true },
      { externalId: OFERTA_B, productId: b, active: true },
    ])

    // 3. punkt cięcia konta: zamówienie obsłużone przed podłączeniem (złożone wcześniej, zmienione w kanale w oknie
    // pierwszego odczytu) nie wchodzi; nowe zamówienie wchodzi jako 2 pozycje po 10 z rezerwacją
    await ustawKonfig({ [ZAMOWIENIA_OD]: at(-2 * 3600_000).toISOString() })
    atr.zamowienia.set('OLD0001', zamowienie('OLD0001', new Date('2026-12-06T09:00:00Z'), at(-30 * M)))
    atr.zamowienia.set('NEW0001', zamowienie('NEW0001', at(-60 * M), at(-59 * M)))
    const s = await pollAccount(db, await konto(), { registry, secrets: SRC, fetch: atr.fetch, now: () => T, http: FAST })
    expect(s).toMatchObject({ items: 2, nowe: 1, pominiete: 1, bledyTrwale: 0, doPonowienia: 0 })
    const orders = await db.order.findMany({ where: { channel: 'INPOST_BUY' }, select: { id: true, externalId: true, paymentState: true, lines: { orderBy: { offerId: 'asc' }, select: { offerId: true, qty: true } } } })
    expect(orders).toHaveLength(1)
    expect(orders[0]).toMatchObject({ externalId: 'NEW0001', paymentState: 'PAID', lines: [{ offerId: OFERTA_A, qty: 10 }, { offerId: OFERTA_B, qty: 10 }] })
    expect(await stockOf(db, a)).toMatchObject({ reserved: 10, available: 20 })
    expect(await stockOf(db, b)).toMatchObject({ reserved: 10, available: 20 })
    expect(await db.channelOrderSnapshot.findFirstOrThrow({ where: { ...IB, externalId: 'OLD0001' }, select: { skipReason: true, orderId: true } })).toEqual({ skipReason: SPRZED_PUNKTU_CIECIA, orderId: null })
    // kanał zmienia stare zamówienie jeszcze raz (np. dopisuje paczkę): dalej pominięte, rezerwacje bez zmian
    atr.zamowienia.set('OLD0001', zamowienie('OLD0001', new Date('2026-12-06T09:00:00Z'), at(1 * M)))
    expect(await pollAccount(db, await konto(), { registry, secrets: SRC, fetch: atr.fetch, now: () => at(2 * M), http: FAST })).toMatchObject({ nowe: 0, pominiete: 1, bledyTrwale: 0 })
    expect(await db.order.count({ where: { channel: 'INPOST_BUY' } })).toBe(1)
    expect(await stockOf(db, a)).toMatchObject({ reserved: 10 })

    // 4. odbiorca: adres zastępczy e-mail kanału bez zmiany aż do `receiver.email`, punkt w `target_point`;
    // pierwszy odczyt zapisuje rekord klienta (szyfrowany), drugi czyta go z bazy. Dane odbiorcy tylko z konta w pracy
    await db.channelConfig.update({ where, data: { statusMode: 'PRACA' } })
    const deps = { modul: 'wysylka', registry, secrets: SRC, fetch: atr.fetch, now: () => T, env: ENV }
    const r1 = await odbiorcaPrzesylki(db, orders[0]!.id, deps)
    expect(r1.zrodlo).toBe('KANAL')
    const r2 = await odbiorcaPrzesylki(db, orders[0]!.id, deps)
    expect(r2).toMatchObject({ zrodlo: 'BAZA', recipient: { email: ALIAS }, punktOdbioru: { kod: PUNKT } })
    if (!r2.przejscie.ok) throw new Error(`braki: ${r2.przejscie.braki.join(',')}`)
    const parcel = wyliczPrzesylkeInpost({ carrier: 'PACZKOMATY', gabaryt: 'INPOST_A', weightG: 500, weightComplete: true, paymentState: 'PAID', paymentMethod: 'BLIK', totalGross: 214, codAmountUncertain: null, pickupPoint: r2.punktOdbioru!.kod }, ustawieniaInpost({}))
    const zlecenie = buildShipmentPayload(parcel, { ...r2.przejscie.wartosc, kraj: r2.recipient!.kraj }, { sendingMethod: 'dispatch_order' })
    expect((zlecenie['receiver'] as Record<string, unknown>)['email']).toBe(ALIAS)
    expect((zlecenie['custom_attributes'] as Record<string, unknown>)['target_point']).toBe(PUNKT)

    // 5. zapis stanu: podgląd = brak adaptera; PRACA bez wyłącznika = powód; PRACA + zapis = PATCH z jednostką oferty
    expect(await adapterStanowKonta(db, IB, ctx(at(3 * M)))).toBeNull()
    await ustawKonfig({}, 'PRACA')
    expect(await wyslijStanyKonta(db, IB, ctx(at(3 * M)))).toMatchObject({ zablokowane: expect.stringMatching(/zapis do sklepu wyłączony/) })
    expect(atr.zapisy()).toEqual([])
    await ustawKonfig({ zapisWlaczony: true })
    await fullSyncChannel(db, IB, { now: at(4 * M) })
    // kanał sam zdejmuje stan: oferta świeżo pobrana nie ma `lastPushedQty`, więc pierwszy stan liczy się jak wzrost
    // i czeka na odczyt zamówień nowszy od wyliczenia (sprzedaż w kanale między wyliczeniem a zapisem nie zginie)
    expect(await wyslijStanyKonta(db, IB, ctx(at(4 * M)))).toMatchObject({ sent: 0, failed: 0, waitingForPoll: 2 })
    expect(atr.zapisy()).toEqual([])
    expect(await pollAccount(db, await konto(), { registry, secrets: SRC, fetch: atr.fetch, now: () => at(5 * M), http: FAST })).toMatchObject({ bledyTrwale: 0, doPonowienia: 0 })
    expect(await wyslijStanyKonta(db, IB, ctx(at(5 * M)))).toMatchObject({ sent: 2, failed: 0 })
    const zapisy = atr.zapisy()
    expect(zapisy.map((z) => `${z.metoda} ${z.sciezka}`)).toEqual(['PATCH /offers/stocks'])
    expect(new Set(zapisy[0]!.body as unknown[])).toEqual(
      new Set([
        { offerId: OFERTA_A, stock: { quantity: 20, unit: 'UNIT' } },
        { offerId: OFERTA_B, stock: { quantity: 20, unit: 'UNIT' } },
      ]),
    )
    // komendy PENDING: jeden wiersz importu konta w toku, identyfikator niesie obie komendy (bez obcięcia)
    const imp = await db.channelStockImport.findFirstOrThrow({ where: IB })
    expect(await db.channelStockImport.count({ where: IB })).toBe(1)
    expect(imp).toMatchObject({ state: 'W_TOKU', wierszy: 2 })
    expect(imp.externalRef.startsWith('IPB:')).toBe(true)
    expect(imp.externalRef.slice(4).split('.')).toHaveLength(atr.komendy.size)
    expect(atr.komendy.size).toBeGreaterThan(0)
    for (const o of await db.channelOffer.findMany({ where: IB, select: { lastPushedQty: true } })) expect(o.lastPushedQty).toBe(20)
    // komendy jeszcze w toku: wynik za chwilę, wiersz dalej W_TOKU; po wykonaniu komend import GOTOWE bez odrzuconych
    expect(await przebiegImportowStanow(db, ctx(at(6 * M)))).toMatchObject({ sprawdzone: 1, wToku: 1, bledy: [] })
    expect(await db.channelStockImport.findUniqueOrThrow({ where: { id: imp.id } })).toMatchObject({ state: 'W_TOKU' })
    for (const k of atr.komendy.values()) k.status = 'SUCCESS'
    expect(await przebiegImportowStanow(db, ctx(at(20 * M)))).toMatchObject({ sprawdzone: 1, gotowe: 1, odrzucone: 0, bledy: [] })
    expect(await db.channelStockImport.findUniqueOrThrow({ where: { id: imp.id } })).toMatchObject({ state: 'GOTOWE', odrzucone: 0 })
    expect(await przebiegImportowStanow(db, ctx(at(21 * M)))).toMatchObject({ sprawdzone: 0 })
    // zero zapisów poza stanami (bez numeru nadania i statusu)
    expect(atr.zapisy().map((z) => `${z.metoda} ${z.sciezka}`)).toEqual(['PATCH /offers/stocks'])
  }, 90_000)

  it('punkt cięcia: koszyk złożony przed punktem, widziany nieopłacony po punkcie i opłacony = przyjęty z rezerwacją; opłacone przed punktem i szkic widziany tylko przed punktem dalej pominięte', async () => {
    await dodajKonto(db, registry, { kanal: 'INPOST_BUY', konto: 'ib1', nazwa: 'InPost Buy', adapter: 'inpost.buy.v1', config: { organizationId: ORG, clientId: CLIENT } }, 'test-a')
    await setSecret(db, INPOST_BUY_SECRET, SECRET, ENV, IB)
    atr.oferty.set(OFERTA_A, oferta(OFERTA_A, 'IB-A', 30))
    atr.oferty.set(OFERTA_B, oferta(OFERTA_B, 'IB-B', 30))
    const a = await product(db, 'IB-A', 30)
    const b = await product(db, 'IB-B', 30)
    const adapter = await createAccountAdapter(db, registry, await konto(), SRC, { fetch: atr.fetch, now: () => T, http: FAST })
    expect(await pobierzOferty(db, IB, adapter, { hasBl: false, hasWfirma: true, actorId: 'test', now: T })).toMatchObject({ status: 'OK', read: 2 })
    const poll = async (now: Date) => pollAccount(db, await konto(), { registry, secrets: SRC, fetch: atr.fetch, now: () => now, http: FAST })
    const kopia = (id: string) => db.channelOrderSnapshot.findFirstOrThrow({ where: { ...IB, externalId: id }, select: { skipReason: true, orderId: true, warnings: true } })
    const PUNKT_CIECIA = at(-2 * 3600_000)
    await ustawKonfig({ [ZAMOWIENIA_OD]: PUNKT_CIECIA.toISOString() })

    // 1. pierwszy odczyt (po punkcie): opłacone przed punktem = pominięte; koszyki złożone przed punktem, jeszcze bez wpłaty = szkice
    atr.zamowienia.set('OLD0002', zamowienie('OLD0002', at(-3 * 3600_000), at(-30 * M)))
    atr.zamowienia.set('SZK0001', szkic('SZK0001', at(-150 * M), at(-10 * M)))
    atr.zamowienia.set('SZK0003', szkic('SZK0003', at(-140 * M), at(-9 * M)))
    expect(await poll(T)).toMatchObject({ items: 3, nowe: 0, pominiete: 3, bledyTrwale: 0, doPonowienia: 0 })
    expect(await kopia('OLD0002')).toMatchObject({ skipReason: SPRZED_PUNKTU_CIECIA, orderId: null })
    expect(await kopia('SZK0001')).toMatchObject({ skipReason: 'szkic', orderId: null })

    // 2. wpłata po punkcie: zamówienie wchodzi normalnie, z rezerwacją, z ostrzeżeniem w kopii; bez alertu
    atr.zamowienia.set('SZK0001', oplacone('SZK0001', at(-150 * M), at(1 * M)))
    expect(await poll(at(2 * M))).toMatchObject({ nowe: 1, pominiete: 0, bledyTrwale: 0, doPonowienia: 0 })
    const przyjete = await db.order.findFirstOrThrow({ where: { channel: 'INPOST_BUY', externalId: 'SZK0001' }, select: { id: true, paymentState: true, lines: { orderBy: { offerId: 'asc' }, select: { offerId: true, qty: true } } } })
    expect(przyjete).toMatchObject({ paymentState: 'PAID', lines: [{ offerId: OFERTA_A, qty: 10 }, { offerId: OFERTA_B, qty: 10 }] })
    expect(await stockOf(db, a)).toMatchObject({ reserved: 10, available: 20 })
    expect(await stockOf(db, b)).toMatchObject({ reserved: 10, available: 20 })
    expect(await kopia('SZK0001')).toMatchObject({ skipReason: null, orderId: przyjete.id, warnings: expect.arrayContaining([OSTRZEZENIE_OPLACONE_PO_PUNKCIE]) })
    // opłacone przed punktem dalej pominięte przy kolejnej zmianie w kanale
    atr.zamowienia.set('OLD0002', zamowienie('OLD0002', at(-3 * 3600_000), at(3 * M)))
    expect(await poll(at(4 * M))).toMatchObject({ nowe: 0, pominiete: 1 })
    expect(await kopia('OLD0002')).toMatchObject({ skipReason: SPRZED_PUNKTU_CIECIA, orderId: null })

    // 3. wpłata po punkcie, ale pierwsze przyjęcie pada (błąd przejściowy): ponowienie nie gubi tego, że koszyk był
    // widziany nieopłacony po punkcie, i zamówienie wchodzi
    atr.zamowienia.set('SZK0003', oplacone('SZK0003', at(-140 * M), at(5 * M)))
    awaria.ingest = 1
    expect(await poll(at(6 * M))).toMatchObject({ nowe: 0, doPonowienia: 1 })
    expect(await db.order.count({ where: { channel: 'INPOST_BUY', externalId: 'SZK0003' } })).toBe(0)
    expect(await poll(at(7 * M))).toMatchObject({ ponowione: 1, bledyTrwale: 0, doPonowienia: 0 })
    expect(await db.order.count({ where: { channel: 'INPOST_BUY', externalId: 'SZK0003' } })).toBe(1)
    expect(await stockOf(db, a)).toMatchObject({ reserved: 20 })

    // 4. szkic widziany tylko przed punktem (punkt ustawiony „od pełnej godziny”, w przód), opłacony po punkcie:
    // nie wiadomo, czy nie obsłużył go wcześniejszy system, więc pominięty jak dotąd, ale z alertem konta (raz)
    await ustawKonfig({ [ZAMOWIENIA_OD]: at(50 * M).toISOString() })
    atr.zamowienia.set('SZK0002', szkic('SZK0002', at(8 * M), at(9 * M)))
    expect(await poll(at(10 * M))).toMatchObject({ nowe: 0, pominiete: 1 })
    expect(await kopia('SZK0002')).toMatchObject({ skipReason: 'szkic' })
    atr.zamowienia.set('SZK0002', oplacone('SZK0002', at(8 * M), at(55 * M)))
    expect(await poll(at(60 * M))).toMatchObject({ nowe: 0, pominiete: 1, bledyTrwale: 0 })
    expect(await kopia('SZK0002')).toMatchObject({ skipReason: SPRZED_PUNKTU_CIECIA, orderId: null })
    expect(await db.order.count({ where: { channel: 'INPOST_BUY', externalId: 'SZK0002' } })).toBe(0)
    expect(await stockOf(db, a)).toMatchObject({ reserved: 20 })
    const alerty = await db.alert.findMany({ where: { kind: ALERT_OPLACONE_SPRZED_PUNKTU } })
    expect(alerty).toHaveLength(1)
    expect(alerty[0]!.message).toContain('SZK0002')
    atr.zamowienia.set('SZK0002', oplacone('SZK0002', at(8 * M), at(61 * M)))
    expect(await poll(at(62 * M))).toMatchObject({ nowe: 0, pominiete: 1 })
    expect(await db.alert.count({ where: { kind: ALERT_OPLACONE_SPRZED_PUNKTU } })).toBe(1)
  }, 90_000)
})
