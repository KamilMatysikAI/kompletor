// Zapis ceny regularnej (`price.write`) w trzech kanałach na atrapach HTTP: wyłącznik konta, jedna zmiana = jedno
// żądanie zapisu, pusta paczka = zero żądań, cena 0 / ujemna / zła waluta = odmowa bez żądania, Woo nigdy nie wysyła
// ceny promocyjnej, Empik nie rusza oferty z rabatem albo kilkoma cenami. Dane fikcyjne, zero połączeń z kanałami.
import { describe, expect, it } from 'vitest'
import { API, AUTH, FAKE_CLIENT_ID, FAKE_CLIENT_SECRET, FakeAllegroZapis, UA } from '@/tests/allegro-zapis-atrapa'
import { assertAllegroWritePath } from '../zrodla/allegro-zapis'
import type { FetchLike } from '../zrodla/http'
import { ALLEGRO_SECRETS as S } from './allegro'
import { ALLEGRO_ZAPIS_KEY, MAKS_KOMEND_CEN, priceCommands } from './allegro-zapis'
import { defaultRegistry } from './domyslne'
import { CENY_WYLACZONE, type ChannelAdapter, hasPriceWriter, kwotaZGroszy, type PriceImportStatusReader, type PriceWriter } from './kontrakt'
import { bledyRaportuCen, cenaProstaEmpik, powodOdmowyCenyEmpik } from './mirakl-empik'
import { WOO_ZAPIS_KEY } from './woo-zapis'

const NOW = new Date('2026-11-30T10:00:00.000Z')
const FAST = { retry: { attempts: 1, baseDelayMs: 0 }, minIntervalMs: 0, pollDelayMs: 0 }
type Req = { method: string; url: string; body: unknown }
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
const zapisy = (log: Req[]) => log.filter((r) => r.method !== 'GET')

async function tresc(init: RequestInit | undefined): Promise<unknown> {
  const b = init?.body
  if (typeof b === 'string') return JSON.parse(b)
  if (b instanceof FormData) return await (b.get('file') as Blob).text()
  return null
}

// ─── Allegro ────────────────────────────────────────────────────────────────

function allegro(config: Record<string, unknown>, opts: { odrzuc?: string[]; powtorka?: number; odmowPut?: number; komendy?: Map<string, string[]> } = {}) {
  const fake = new FakeAllegroZapis()
  fake.base.clock = () => NOW.getTime()
  const log: Req[] = []
  const komendy = opts.komendy ?? new Map<string, string[]>()
  const fetch: FetchLike = async (url, init) => {
    const u = new URL(String(url))
    const m = /^\/sale\/offer-price-change-commands\/([0-9a-f-]{36})(\/tasks)?$/.exec(u.pathname)
    if (!m) return fake.fetch(url, init)
    const method = init?.method ?? 'GET'
    const body = method === 'GET' ? null : await tresc(init)
    log.push({ method, url: u.pathname, body })
    if (method === 'PUT') {
      const ids = ((body as { offerCriteria: { offers: { id: string }[] }[] }).offerCriteria[0]!.offers ?? []).map((o) => o.id)
      // komenda o tym commandId już jest: kod odpowiedzi z opcji (409 albo 4xx), treść bez zmian
      if (komendy.has(m[1]!) && opts.powtorka) return json({ errors: [{ code: 'X' }] }, opts.powtorka)
      if (opts.odmowPut) return json({ errors: [{ code: 'VALIDATION_ERROR', message: 'zła cena' }] }, opts.odmowPut)
      komendy.set(m[1]!, ids)
      return json({ id: m[1] }, 201)
    }
    const ids = komendy.get(m[1]!)
    if (!ids) return json({ errors: [] }, 404)
    const zle = ids.filter((id) => opts.odrzuc?.includes(id))
    if (m[2]) return json({ tasks: zle.map((id) => ({ offer: { id }, status: 'FAIL', message: 'cena poza zakresem' })) })
    return json({ id: m[1], taskCount: { total: ids.length, success: ids.length - zle.length, failed: zle.length } })
  }
  const pair = fake.base.issuePair()
  const a = defaultRegistry().create(ALLEGRO_ZAPIS_KEY, {
    integration: { organizationId: 'org', kind: 'channel' as const, id: 'ALLEGRO/1', name: 'Allegro', channel: 'ALLEGRO' as const, channelAccountId: '1' },
    rawConfig: { apiUrl: API, authUrl: AUTH, userAgent: UA, ...config },
    rawSecrets: { [S.clientId]: FAKE_CLIENT_ID, [S.clientSecret]: FAKE_CLIENT_SECRET, [S.access]: pair.access, [S.refresh]: pair.refresh, [S.expiresAt]: new Date(NOW.getTime() + 36e5).toISOString() },
    fetch,
    now: () => NOW,
    http: FAST,
    persistSecrets: async () => {},
  })
  return { a: a as ChannelAdapter & PriceWriter, log }
}

describe('ceny Allegro', () => {
  it('deklaruje price.write i wyłącznik cen w konfiguracji', () => {
    const m = defaultRegistry().get(ALLEGRO_ZAPIS_KEY)!.manifest
    expect(m.capabilities).toContain('price.write')
    expect(m.config.some((f) => f.key === 'cenyWlaczone')).toBe(true)
  })

  it('bez wyłącznika cen: zero żądań i powód', async () => {
    const { a, log } = allegro({ zapisWlaczony: true })
    const r = await a.pushPrices([{ offerExternalId: '1001', priceGrossGr: 1990, currency: 'PLN' }], 'ref-1')
    expect(r).toMatchObject({ kind: 'TRWALY', message: CENY_WYLACZONE })
    expect(log).toHaveLength(0)
  })

  it('bez zapisu konta: zero żądań', async () => {
    const { a, log } = allegro({ cenyWlaczone: true })
    expect((await a.pushPrices([{ offerExternalId: '1001', priceGrossGr: 1990, currency: 'PLN' }], 'ref-1')).kind).toBe('TRWALY')
    expect(log).toHaveLength(0)
  })

  it('jedna zmiana ceny = jedno żądanie zapisu FIXED_PRICE w walucie oferty', async () => {
    const { a, log } = allegro({ zapisWlaczony: true, cenyWlaczone: true })
    expect(hasPriceWriter(a)).toBe(true)
    const r = await a.pushPrices([{ offerExternalId: '1001', priceGrossGr: 1990, currency: 'PLN' }], 'ref-1')
    expect(r.kind).toBe('OK')
    expect(zapisy(log)).toHaveLength(1)
    expect(zapisy(log)[0]!.body).toEqual({ modification: { type: 'FIXED_PRICE', price: { amount: '19.90', currency: 'PLN' } }, offerCriteria: [{ type: 'CONTAINS_OFFERS', offers: [{ id: '1001' }] }] })
  })

  it('pusta paczka = zero żądań', async () => {
    const { a, log } = allegro({ zapisWlaczony: true, cenyWlaczone: true })
    expect((await a.pushPrices([], 'ref-0')).kind).toBe('OK')
    expect(log).toHaveLength(0)
  })

  it('cena 0, ujemna, ułamek grosza i zła waluta: odmowa bez żądania', async () => {
    const { a, log } = allegro({ zapisWlaczony: true, cenyWlaczone: true })
    const r = await a.pushPrices(
      [
        { offerExternalId: '1', priceGrossGr: 0, currency: 'PLN' },
        { offerExternalId: '2', priceGrossGr: -100, currency: 'PLN' },
        { offerExternalId: '3', priceGrossGr: 10.5, currency: 'PLN' },
        { offerExternalId: '4', priceGrossGr: 100, currency: 'pln' },
      ],
      'ref-z',
    )
    expect(r.kind).toBe('TRWALY')
    expect(r.kind !== 'OK' && r.failedItems?.map((f) => f.offerExternalId)).toEqual(['1', '2', '3', '4'])
    expect(log).toHaveLength(0)
  })

  it('oferta odrzucona przez Allegro wraca jako pozycja, reszta zapisana', async () => {
    const { a } = allegro({ zapisWlaczony: true, cenyWlaczone: true }, { odrzuc: ['1002'] })
    const r = await a.pushPrices(
      [
        { offerExternalId: '1001', priceGrossGr: 1990, currency: 'PLN' },
        { offerExternalId: '1002', priceGrossGr: 1990, currency: 'PLN' },
      ],
      'ref-2',
    )
    expect(r.kind).toBe('TRWALY')
    expect(r.kind !== 'OK' && r.failedItems).toEqual([expect.objectContaining({ offerExternalId: '1002', kind: 'TRWALY', odstaw: true })])
  })

  it('ponowienie tej samej próby: komenda już w Allegro (422) = wynik komendy, nie fałszywe odrzucenie', async () => {
    const komendy = new Map<string, string[]>()
    const items = [{ offerExternalId: '1001', priceGrossGr: 1990, currency: 'PLN' }]
    await allegro({ zapisWlaczony: true, cenyWlaczone: true }, { komendy }).a.pushPrices(items, 'proba-1')
    for (const kod of [422, 400, 409]) {
      const { a, log } = allegro({ zapisWlaczony: true, cenyWlaczone: true }, { komendy, powtorka: kod })
      const r = await a.pushPrices(items, 'proba-1')
      expect(r.kind).toBe('OK')
      expect(zapisy(log)).toHaveLength(1) // ten sam commandId, bez drugiej komendy
      expect(r.kind === 'OK' && r.refPozycji?.['1001']).toBe(`ALLEGRO-CENY:${priceCommands(items, 'proba-1')[0]!.commandId}`)
    }
  })

  it('4xx dla komendy, której Allegro nie zna: odrzucenie trwałe bez ponowień', async () => {
    const { a } = allegro({ zapisWlaczony: true, cenyWlaczone: true }, { odmowPut: 422 })
    const r = await a.pushPrices([{ offerExternalId: '1001', priceGrossGr: 1990, currency: 'PLN' }], 'proba-2')
    expect(r.kind).toBe('TRWALY')
    expect(r.kind !== 'OK' && r.failedItems).toEqual([expect.objectContaining({ offerExternalId: '1001', kind: 'TRWALY', odstaw: true })])
  })

  it('nowa próba (inna referencja) tej samej ceny = nowa komenda', () => {
    const items = [{ offerExternalId: '1001', priceGrossGr: 1990, currency: 'PLN' }]
    expect(priceCommands(items, 'proba-1')[0]!.commandId).not.toBe(priceCommands(items, 'proba-2')[0]!.commandId)
    expect(priceCommands(items, 'proba-1')[0]!.commandId).toBe(priceCommands(items, 'proba-1')[0]!.commandId)
  })

  it(`ponad ${MAKS_KOMEND_CEN} różnych cen: najwyżej ${MAKS_KOMEND_CEN} komend w wywołaniu, reszta przejściowo bez żądania`, async () => {
    const { a, log } = allegro({ zapisWlaczony: true, cenyWlaczone: true })
    const items = Array.from({ length: MAKS_KOMEND_CEN + 5 }, (_, i) => ({ offerExternalId: String(5000 + i), priceGrossGr: 1000 + i, currency: 'PLN' }))
    const r = await a.pushPrices(items, 'duzo')
    expect(zapisy(log)).toHaveLength(MAKS_KOMEND_CEN)
    expect(r.kind).toBe('PRZEJSCIOWY')
    expect(r.kind !== 'OK' && r.failedItems?.length).toBe(5)
    expect(r.kind !== 'OK' && r.failedItems?.every((f) => f.kind === 'PRZEJSCIOWY' && /następnym/.test(f.message))).toBe(true)
  })

  it('komendy po cenie, commandId deterministyczny, ścieżka na liście zapisu', () => {
    const items = [
      { offerExternalId: '2', priceGrossGr: 500, currency: 'PLN' },
      { offerExternalId: '1', priceGrossGr: 500, currency: 'PLN' },
      { offerExternalId: '3', priceGrossGr: 700, currency: 'PLN' },
    ]
    const a = priceCommands(items, 'r')
    expect(a.map((c) => [c.gr, c.offers])).toEqual([
      [500, ['1', '2']],
      [700, ['3']],
    ])
    expect(priceCommands(items, 'r')).toEqual(a)
    expect(() => assertAllegroWritePath('PUT', `/sale/offer-price-change-commands/${a[0]!.commandId}`)).not.toThrow()
    expect(kwotaZGroszy(5)).toBe('0.05')
  })
})

// ─── Woo ────────────────────────────────────────────────────────────────────

function woo(config: Record<string, unknown>, sklep: { incl?: string; waluta?: string; promo?: Record<number, string>; odczytPada?: boolean } = {}) {
  const log: Req[] = []
  const fetch: FetchLike = async (url, init) => {
    const u = new URL(String(url))
    const method = init?.method ?? 'GET'
    const body = method === 'GET' ? null : await tresc(init)
    log.push({ method, url: u.pathname, body })
    if (u.pathname.endsWith('/settings/tax/woocommerce_prices_include_tax')) return json({ value: sklep.incl ?? 'yes' })
    if (u.pathname.endsWith('/settings/general/woocommerce_currency')) return json({ value: sklep.waluta ?? 'PLN' })
    if (method === 'POST' && /\/batch$/.test(u.pathname)) return json({ update: (body as { update: { id: number }[] }).update.map((x) => ({ id: x.id })) })
    if (method === 'GET' && /\/products(\/\d+\/variations)?$/.test(u.pathname)) {
      if (sklep.odczytPada) return json({ message: 'błąd' }, 500)
      const ids = (u.searchParams.get('include') ?? '').split(',').filter(Boolean).map(Number)
      return json(ids.map((id) => ({ id, regular_price: '10.00', sale_price: sklep.promo?.[id] ?? '' })))
    }
    return json({}, 404)
  }
  const a = defaultRegistry().create(WOO_ZAPIS_KEY, {
    integration: { organizationId: 'org', kind: 'channel' as const, id: 'WOO/s', name: 'Sklep', channel: 'WOO' as const, channelAccountId: 's' },
    rawConfig: { baseUrl: 'https://sklep.example', ...config },
    rawSecrets: { WOO_CONSUMER_KEY: 'ck_o', WOO_CONSUMER_SECRET: 'cs_o', WOO_WRITE_KEY: 'ck_z', WOO_WRITE_SECRET: 'cs_z' },
    fetch,
    now: () => NOW,
    http: FAST,
  })
  return { a: a as ChannelAdapter & PriceWriter, log }
}

describe('ceny Woo', () => {
  it('bez wyłącznika cen: zero żądań', async () => {
    const { a, log } = woo({ zapisWlaczony: true })
    expect(await a.pushPrices([{ offerExternalId: '10', priceGrossGr: 1990, currency: 'PLN' }], 'r')).toMatchObject({ kind: 'TRWALY', message: CENY_WYLACZONE })
    expect(log).toHaveLength(0)
  })

  it('zmiana ceny = jedno żądanie zapisu z samym regular_price; nigdy sale_price ani daty promocji', async () => {
    const { a, log } = woo({ zapisWlaczony: true, cenyWlaczone: true })
    const r = await a.pushPrices(
      [
        { offerExternalId: '10', priceGrossGr: 1990, currency: 'PLN' },
        { offerExternalId: '20/21', priceGrossGr: 2500, currency: 'PLN' },
      ],
      'r',
    )
    expect(r.kind).toBe('OK')
    const w = zapisy(log)
    expect(w.map((x) => x.url)).toEqual(['/wp-json/wc/v3/products/batch', '/wp-json/wc/v3/products/20/variations/batch'])
    expect(w[0]!.body).toEqual({ update: [{ id: 10, regular_price: '19.90' }] })
    expect(w[1]!.body).toEqual({ update: [{ id: 21, regular_price: '25.00' }] })
    const surowe = JSON.stringify(w.map((x) => x.body))
    for (const zakazane of ['sale_price', 'date_on_sale', 'coupon']) expect(surowe).not.toContain(zakazane)
  })

  it('pusta paczka = zero żądań', async () => {
    const { a, log } = woo({ zapisWlaczony: true, cenyWlaczone: true })
    expect((await a.pushPrices([], 'r')).kind).toBe('OK')
    expect(log).toHaveLength(0)
  })

  it('cena promocyjna w sklepie (trwająca albo zaplanowana) równa albo wyższa od nowej: odmowa; niższa: zapis', async () => {
    const { a, log } = woo({ zapisWlaczony: true, cenyWlaczone: true }, { promo: { 10: '19.90', 11: '25.00', 12: '9.99' } })
    const r = await a.pushPrices(
      [
        { offerExternalId: '10', priceGrossGr: 1990, currency: 'PLN' },
        { offerExternalId: '11', priceGrossGr: 1990, currency: 'PLN' },
        { offerExternalId: '12', priceGrossGr: 1990, currency: 'PLN' },
      ],
      'r',
    )
    expect(r.kind !== 'OK' && r.failedItems?.map((f) => [f.offerExternalId, f.kind])).toEqual([
      ['10', 'TRWALY'],
      ['11', 'TRWALY'],
    ])
    expect(zapisy(log).map((x) => x.body)).toEqual([{ update: [{ id: 12, regular_price: '19.90' }] }])
  })

  it('nieudany świeży odczyt promocji albo ustawień sklepu: nic nie wysłano, błąd przejściowy', async () => {
    for (const sklep of [{ odczytPada: true }, { incl: 'x' }]) {
      const { a, log } = woo({ zapisWlaczony: true, cenyWlaczone: true }, sklep)
      const r = await a.pushPrices([{ offerExternalId: '10', priceGrossGr: 1990, currency: 'PLN' }], 'r')
      expect(r.kind).toBe('PRZEJSCIOWY')
      expect(zapisy(log)).toHaveLength(0)
    }
  })

  it('sklep z cenami netto albo w innej walucie: odmowa bez zapisu', async () => {
    for (const sklep of [{ incl: 'no' }, { waluta: 'EUR' }]) {
      const { a, log } = woo({ zapisWlaczony: true, cenyWlaczone: true }, sklep)
      const r = await a.pushPrices([{ offerExternalId: '10', priceGrossGr: 1990, currency: 'PLN' }], 'r')
      expect(r.kind).toBe('TRWALY')
      expect(zapisy(log)).toHaveLength(0)
    }
  })
})

// ─── Empik (Mirakl) ─────────────────────────────────────────────────────────

// kształt cen wg OF21: jedna cena bez rabatu i jeden próg od 1 sztuki
const cenyOF21 = [{ channel_code: null, unit_origin_price: 10, unit_discount_price: null, price: 10, volume_prices: [{ quantity_threshold: 1, unit_origin_price: 10, unit_discount_price: null, price: 10 }] }]
const ofertaEmpik = (sku: string, extra: Record<string, unknown> = {}) => ({ product_sku: sku, shop_sku: `S-${sku}`, offer_id: 1, active: true, quantity: 3, price: 10, currency_iso_code: 'PLN', all_prices: cenyOF21, product_title: 'x', product_references: [], ...extra })

function empik(config: Record<string, unknown>, oferty: Record<string, unknown>[], wynik: { status?: unknown; raport?: string } = {}) {
  const log: Req[] = []
  const fetch: FetchLike = async (url, init) => {
    const u = new URL(String(url))
    const method = init?.method ?? 'GET'
    const body = method === 'GET' ? null : await tresc(init)
    log.push({ method, url: u.pathname, body })
    if (method === 'GET' && u.pathname === '/api/offers') return json({ offers: oferty, total_count: oferty.length })
    if (method === 'POST' && u.pathname === '/api/offers/pricing/imports') return json({ import_id: 77 }, 201)
    if (method === 'GET' && u.pathname === '/api/offers/pricing/imports' && wynik.status) return json(wynik.status)
    if (method === 'GET' && /\/error_report$/.test(u.pathname) && wynik.raport !== undefined) return new Response(wynik.raport, { status: 200, headers: { 'content-type': 'text/csv' } })
    return json({}, 404)
  }
  const a = defaultRegistry().create('mirakl.empik.zapis.v1', {
    integration: { organizationId: 'org', kind: 'channel' as const, id: 'EMPIK/e', name: 'Empik', channel: 'EMPIK' as const, channelAccountId: 'e' },
    rawConfig: { baseUrl: 'https://empik.example/api', ...config },
    rawSecrets: { MIRAKL_API_KEY: 'klucz-testowy' },
    fetch,
    now: () => NOW,
    http: FAST,
  })
  return { a: a as ChannelAdapter & PriceWriter, log }
}

describe('ceny Empik', () => {
  it('bez wyłącznika cen: zero żądań', async () => {
    const { a, log } = empik({ zapisWlaczony: true }, [ofertaEmpik('P1')])
    expect(await a.pushPrices([{ offerExternalId: 'P1', priceGrossGr: 1990, currency: 'PLN' }], 'r')).toMatchObject({ kind: 'TRWALY', message: CENY_WYLACZONE })
    expect(log).toHaveLength(0)
  })

  it('zmiana ceny = jeden import PRI01 z samą ceną; oferta z rabatem albo kilkoma cenami pominięta', async () => {
    const { a, log } = empik({ zapisWlaczony: true, cenyWlaczone: true }, [
      ofertaEmpik('P1'),
      ofertaEmpik('P2', { discount: { origin_price: 12, end_date: '2026-12-24T00:00:00Z' } }),
      ofertaEmpik('P3', { all_prices: [{ unit_origin_price: 10 }, { channel_code: 'X', unit_origin_price: 9 }] }),
      ofertaEmpik('P4', { currency_iso_code: 'EUR' }),
    ])
    const r = await a.pushPrices(['P1', 'P2', 'P3', 'P4'].map((id) => ({ offerExternalId: id, priceGrossGr: 1990, currency: 'PLN' })), 'r')
    const w = zapisy(log)
    expect(w).toHaveLength(1)
    expect(w[0]!.url).toBe('/api/offers/pricing/imports')
    expect(w[0]!.body).toBe('"offer-sku";"price"\n"S-P1";"19.90"\n')
    expect(r.kind).toBe('TRWALY')
    expect(r.kind !== 'OK' && r.failedItems?.map((f) => f.offerExternalId).sort()).toEqual(['P2', 'P3', 'P4'])
    expect(r.kind !== 'OK' && r.externalRef).toBe('PRI01:77')
    // import i linia pliku per oferta: po nich wynik importu wraca do oferty
    expect(r.kind !== 'OK' && r.refPozycji).toEqual({ P1: 'PRI01:77#2#S-P1' })
  })

  it('oferta bez listy cen w odczycie: odmowa bez pliku', async () => {
    const { a, log } = empik({ zapisWlaczony: true, cenyWlaczone: true }, [ofertaEmpik('P1', { all_prices: undefined })])
    const r = await a.pushPrices([{ offerExternalId: 'P1', priceGrossGr: 1990, currency: 'PLN' }], 'r')
    expect(r.kind !== 'OK' && r.failedItems?.[0]?.message).toBe('Empik nie podał listy cen oferty: nie wysłano')
    expect(zapisy(log)).toHaveLength(0)
  })

  it('wszystkie pozycje odrzucone przed plikiem: zero zapisów', async () => {
    const { a, log } = empik({ zapisWlaczony: true, cenyWlaczone: true }, [ofertaEmpik('P2', { discount: { origin_price: 12 } })])
    await a.pushPrices([{ offerExternalId: 'P2', priceGrossGr: 1990, currency: 'PLN' }], 'r')
    expect(zapisy(log)).toHaveLength(0)
  })

  it('cena prosta: odmowa domyślna, zgoda tylko przy pełnym odczycie z jedną ceną bez rabatu i progów', () => {
    const cena = (extra: Record<string, unknown> = {}, prog: Record<string, unknown> = {}) => ({
      price: 10,
      currency_iso_code: 'PLN',
      discount: null,
      all_prices: [{ channel_code: null, unit_origin_price: 10, unit_discount_price: null, discount_start_date: null, discount_end_date: null, volume_prices: [{ quantity_threshold: 1, unit_origin_price: 10, unit_discount_price: null, price: 10, ...prog }], ...extra }],
    })
    expect(powodOdmowyCenyEmpik(cena(), 'PLN')).toBeNull()
    expect(powodOdmowyCenyEmpik({ ...cena(), all_prices: [{ ...cena().all_prices[0], volume_prices: [] }] }, 'PLN')).toBeNull()
    expect(powodOdmowyCenyEmpik(cena({}, { unit_discount_price: 10 }), 'PLN')).toBeNull() // rabat równy cenie = brak rabatu
    // brak listy cen albo nieznany kształt = odmowa (wcześniej przechodziło)
    expect(powodOdmowyCenyEmpik({ price: 10, currency_iso_code: 'PLN' }, 'PLN')).toBe('Empik nie podał listy cen oferty: nie wysłano')
    expect(powodOdmowyCenyEmpik({ ...cena(), all_prices: [] }, 'PLN')).toMatch(/listy cen/)
    expect(powodOdmowyCenyEmpik({ ...cena(), all_prices: ['x'] }, 'PLN')).toMatch(/nieznany kształt/)
    expect(powodOdmowyCenyEmpik(cena({ unit_origin_price: undefined }), 'PLN')).toMatch(/nie podał ceny/)
    expect(powodOdmowyCenyEmpik(cena({ volume_prices: undefined }), 'PLN')).toMatch(/progów/)
    // rabat trwający albo zaplanowany na poziomie wpisu ceny (pola OF21, nie `discount`)
    expect(powodOdmowyCenyEmpik(cena({ unit_discount_price: 8 }), 'PLN')).toMatch(/rabat/)
    expect(powodOdmowyCenyEmpik(cena({ discount_start_date: '2027-01-01T00:00:00Z' }), 'PLN')).toMatch(/rabat/)
    expect(powodOdmowyCenyEmpik(cena({ discount_end_date: '2027-01-31T00:00:00Z' }), 'PLN')).toMatch(/rabat/)
    expect(powodOdmowyCenyEmpik({ ...cena(), discount: { discount_price: 8, start_date: '2027-01-01' } }, 'PLN')).toMatch(/rabat/)
    expect(powodOdmowyCenyEmpik({ ...cena(), discount: { discount_price: null, origin_price: null } }, 'PLN')).toBeNull()
    // progi: jeden próg od 2 sztuk, rabat w progu, kilka progów
    expect(powodOdmowyCenyEmpik(cena({}, { quantity_threshold: 2 }), 'PLN')).toMatch(/progi/)
    expect(powodOdmowyCenyEmpik(cena({}, { unit_discount_price: 7 }), 'PLN')).toMatch(/rabat w progu/)
    expect(powodOdmowyCenyEmpik(cena({ volume_prices: [{ quantity_threshold: 1 }, { quantity_threshold: 5 }] }), 'PLN')).toMatch(/progi/)
    // cena kanałowa, kontekst (grupy klientów, okres), kilka cen
    expect(powodOdmowyCenyEmpik(cena({ channel_code: 'EMPIK' }), 'PLN')).toMatch(/kanału/)
    expect(powodOdmowyCenyEmpik(cena({ context: { start_date: '2027-01-01' } }), 'PLN')).toMatch(/kanału/)
    expect(powodOdmowyCenyEmpik(cena({ context: { channel_codes: [], customer_group_ids: [] } }), 'PLN')).toBeNull()
    expect(powodOdmowyCenyEmpik({ ...cena(), all_prices: [cena().all_prices[0], cena().all_prices[0]] }, 'PLN')).toMatch(/kilka cen/)
    // waluta: brak = odmowa (nie PLN domyślnie), inna = odmowa
    expect(powodOdmowyCenyEmpik({ ...cena(), currency_iso_code: undefined }, 'PLN')).toMatch(/waluty/)
    expect(powodOdmowyCenyEmpik(cena(), 'EUR')).toMatch(/inną walutę/)
    expect(cenaProstaEmpik(cena())).toBe(true)
    expect(cenaProstaEmpik({ price: 10 })).toBe(false)
  })

  it('wynik importu cen: status PRI02 i raport błędów PRI03 po numerze linii', async () => {
    const { a, log } = empik({ zapisWlaczony: true, cenyWlaczone: true }, [ofertaEmpik('P1')], {
      status: { data: [{ import_id: '77', status: 'COMPLETE', lines_in_error: 1, lines_in_success: 1, has_error_report: true }] },
      raport: '"2";"Price is invalid"\n',
    })
    const r = a as unknown as PriceImportStatusReader
    const st = await r.getPriceImportStatus('PRI01:77')
    expect(st.state).toBe('GOTOWE')
    expect(st.state === 'GOTOWE' && [...st.linie]).toEqual([[2, 'Price is invalid']])
    expect(zapisy(log)).toHaveLength(0)
    await expect(r.getPriceImportStatus('STO01:1')).rejects.toThrow(/zły identyfikator/)
  })

  it('wynik importu cen: w toku i odrzucony w całości', async () => {
    for (const [status, stan] of [['RUNNING', 'W_TOKU'], ['WAITING', 'W_TOKU'], ['FAILED', 'NIEUDANE']] as const) {
      const { a } = empik({ zapisWlaczony: true, cenyWlaczone: true }, [], { status: { data: [{ import_id: '5', status }] } })
      expect((await (a as unknown as PriceImportStatusReader).getPriceImportStatus('PRI01:5')).state).toBe(stan)
    }
  })

  it('wynik importu cen: nieznany status i nieznany kształt wyniku nie liczą się jako „przyjęte”', async () => {
    const stan = async (rec: Record<string, unknown>, raport?: string) => {
      const { a } = empik({ zapisWlaczony: true, cenyWlaczone: true }, [], { status: { data: [{ import_id: '5', ...rec }] }, ...(raport !== undefined ? { raport } : {}) })
      return (a as unknown as PriceImportStatusReader).getPriceImportStatus('PRI01:5')
    }
    expect(await stan({ status: 'CANCELLED' })).toMatchObject({ state: 'NIEDOSTEPNY', message: expect.stringMatching(/nieznany status.*CANCELLED/) })
    expect(await stan({ status: 'COMPLETE' })).toMatchObject({ state: 'NIEDOSTEPNY', message: expect.stringMatching(/nieznany kształt wyniku importu/) })
    expect(await stan({ status: 'COMPLETE', lines_in_error: 0, has_error_report: 'no' })).toMatchObject({ state: 'NIEDOSTEPNY', message: expect.stringMatching(/nieznany kształt/) })
    expect(await stan({ status: 'COMPLETE', lines_in_error: 0, has_error_report: false })).toMatchObject({ state: 'GOTOWE', odrzucone: 0 })
    // raport o innym układzie (żaden wiersz nie wraca do oferty) = raport niedostępny, nie „przyjęte”
    expect(await stan({ status: 'COMPLETE', lines_in_error: 2, has_error_report: true }, 'kolumna;inna\nx;y\n')).toMatchObject({ state: 'GOTOWE', odrzucone: 2, raportNiedostepny: true })
  })

  it('raport błędów cen: numer linii albo kolumna offer-sku', () => {
    expect([...bledyRaportuCen('2;zła cena\n4;"brak; oferty"\n').linie]).toEqual([
      [2, 'zła cena'],
      [4, 'brak; oferty'],
    ])
    expect([...bledyRaportuCen('"offer-sku";"price";"error-message"\n"S-P1";"0.00";"Price is invalid"\n').kody]).toEqual([['S-P1', 'Price is invalid']])
  })
})
