// InPost Buy: manifest, rejestracja w kreatorze, token z zakresem, test połączenia, limit zapytań, dziennik i mapowanie
// zamówień, odbiorca, lista ofert, suita kontraktowa — tylko na atrapie fetch (bez sieci), dane fikcyjne.
import { afterEach, describe, expect, it } from 'vitest'
import { DEFAULT_CHANNEL_ADAPTER } from '../adaptery'
import { platformaZAdresu, podzialPol } from '../kanaly/platformy'
import { rekordZOdbiorcy, odbiorcaZRekordu, parseRekord } from '../klienci/rekord'
import { naOdbiorcePrzesylki } from '../odbiorca/przejscia'
import { DEFAULT_CARRIER_RULES } from '../rdzen/przewoznicy'
import { ustawieniaInpost, wyliczPrzesylkeInpost } from '../wysylka/inpost'
import { buildShipmentPayload } from '../wysylka/zlecenie-inpost'
import { ReadOnlyViolation, type FetchLike } from '../zrodla/http'
import { INPOST_BUY_MAKS_PAUZA_LIMITU_MS, INPOST_BUY_ODLOZENIE_429_MS, INPOST_BUY_SCOPE, INPOST_BUY_SRODOWISKA, InpostBuyOdczyt, InpostBuySesja, InpostBuyZapis, inpostBuyQueryString, inpostBuyWyczyscStanyKont } from '../zrodla/inpost-buy'
import { defaultRegistry } from './domyslne'
import {
  INPOST_BUY_DODATKOWE_ZAPISY,
  INPOST_BUY_DOSTAWA,
  INPOST_BUY_MAKS_KOMEND_W_REF,
  INPOST_BUY_MAKS_STAN,
  INPOST_BUY_MANIFEST,
  INPOST_BUY_SECRET,
  INPOST_BUY_ZAPIS_MANIFEST,
  type InpostBuyAdapter,
  InpostBuyZapisAdapter,
  inpostBuyJednostkaOferty,
  inpostBuyKomendyZRef,
  inpostBuyOfferFromApi,
  inpostBuyOrderFromApi,
  inpostBuyRecipientFromApi,
  ZAPIS_WYLACZONY,
} from './inpost-buy'
import { AdapterError, type ChannelAdapter, hasOfferReader, hasOrderFeed, hasRecipientReader, type OrderFeed, type RecipientReader, UnreadableDataError } from './kontrakt'
import { AdapterConfigError, manifestProblems } from './rejestr'
import { type HarnessInstance, PII_SENTINELS, runAdapterContract, type SeedOffer, type SeedOrder } from './suita-kontraktowa'

const ORG = '123e4567-e89b-42d3-a456-426614174000'
const CLIENT = 'app-test01'
const SECRET = 'tajny-sekret-testowy'
const NOW = new Date('2026-12-10T10:00:00Z')
const FAST = { retry: { attempts: 2, baseDelayMs: 0 }, minIntervalMs: 0 }
const ACC = { organizationId: 'org-a', kind: 'channel' as const, id: 'INPOST_BUY/ib1', name: 'InPost Buy', channel: 'INPOST_BUY' as const, channelAccountId: 'ib1' }

interface Zadanie {
  url: string
  method: string
  headers: Record<string, string>
  body: string
}

/** Atrapa API: token (z licznikiem) i listy zamówień i ofert; kolejka wymuszonych odpowiedzi dla GET. */
function atrapa(opts: { tokenStatus?: number; expiresIn?: number; total?: { orders?: number; offers?: number } } = {}) {
  const zadania: Zadanie[] = []
  const wymuszone: { path: string; status: number; headers?: Record<string, string> }[] = []
  let tokenow = 0
  const fetch = async (url: string, init?: RequestInit): Promise<Response> => {
    const headers = Object.fromEntries(Object.entries((init?.headers ?? {}) as Record<string, string>).map(([k, v]) => [k.toLowerCase(), v]))
    zadania.push({ url, method: init?.method ?? 'GET', headers, body: typeof init?.body === 'string' ? init.body : '' })
    if (url === INPOST_BUY_SRODOWISKA.prod.token || url === INPOST_BUY_SRODOWISKA.stage.token) {
      const st = opts.tokenStatus ?? 200
      if (st !== 200) return new Response(JSON.stringify({ error: 'invalid_client' }), { status: st })
      tokenow++
      return Response.json({ access_token: `tok-${tokenow}`, expires_in: opts.expiresIn ?? 599, token_type: 'Bearer' })
    }
    const path = new URL(url).pathname
    const w = wymuszone.findIndex((x) => path.endsWith(x.path))
    if (w >= 0) {
      const [x] = wymuszone.splice(w, 1)
      return new Response(JSON.stringify({ title: 'x' }), { status: x!.status, headers: x!.headers ?? {} })
    }
    if (headers['authorization'] !== `Bearer tok-${tokenow}`) return new Response('{}', { status: 401 })
    if (path.endsWith('/orders')) return Response.json({ page: { limit: 1, offset: 0, total: opts.total?.orders ?? 3 }, data: [] })
    if (path.endsWith('/offers')) return Response.json({ page: { limit: 1, offset: 0, total: opts.total?.offers ?? 1253 }, data: [] })
    return new Response('{}', { status: 404 })
  }
  return {
    fetch,
    zadania,
    tokenow: () => tokenow,
    wymus: (path: string, status: number, headers?: Record<string, string>) => wymuszone.push({ path, status, ...(headers ? { headers } : {}) }),
  }
}

function make(at = atrapa(), config: Record<string, unknown> = {}, now: () => Date = () => NOW) {
  return defaultRegistry().create('inpost.buy.v1', {
    integration: ACC,
    rawConfig: { organizationId: ORG, clientId: CLIENT, ...config },
    rawSecrets: { [INPOST_BUY_SECRET]: SECRET },
    fetch: at.fetch,
    now,
    http: FAST,
  })
}

describe('inpost-buy: manifest i rejestracja', () => {
  it('poprawny manifest, domyślny adapter rodziny, tylko odczyt', () => {
    expect(manifestProblems(INPOST_BUY_MANIFEST)).toEqual([])
    expect(DEFAULT_CHANNEL_ADAPTER.INPOST_BUY).toBe('inpost.buy.v1')
    expect(INPOST_BUY_MANIFEST).toMatchObject({ channel: 'INPOST_BUY', kind: 'channel', readOnly: true })
    expect(INPOST_BUY_MANIFEST.capabilities).not.toContain('stock.write')
  })

  it('kafel „InPost Buy” w kreatorze: w formularzu tylko organizacja, Client ID i Client Secret', () => {
    const p = platformaZAdresu(defaultRegistry(), { platforma: 'inpost-buy' })!
    expect(p).toMatchObject({ channel: 'INPOST_BUY', nazwa: 'InPost Buy', adapterKey: 'inpost.buy.zapis.v1', pomoc: '/pomoc/integracje-inpost-buy' })
    const { podstawowe, zaawansowane, klucze } = podzialPol(INPOST_BUY_ZAPIS_MANIFEST, {})
    expect(podstawowe.map((f) => f.key)).toEqual(['organizationId', 'clientId'])
    expect(klucze.map((s) => s.name)).toEqual([INPOST_BUY_SECRET])
    expect(zaawansowane.map((f) => f.key)).toEqual(expect.arrayContaining(['srodowisko', 'pollIntervalSec']))
    expect(zaawansowane.map((f) => f.key)).not.toContain('envPrefix')
  })

  it('punkt cięcia „zamówienia od” w formularzu konta obu wersji, w „Zaawansowane”; zła wartość = AdapterConfigError', () => {
    for (const m of [INPOST_BUY_MANIFEST, INPOST_BUY_ZAPIS_MANIFEST]) {
      expect(m.config.find((f) => f.key === 'zamowieniaOd'), m.adapterKey).toMatchObject({ type: 'string', required: false })
      expect(podzialPol(m, {}).zaawansowane.map((f) => f.key), m.adapterKey).toContain('zamowieniaOd')
    }
    expect(() => make(atrapa(), { zamowieniaOd: '2026-12-11T08:00:00+01:00' })).not.toThrow()
    expect(() => make(atrapa(), { zamowieniaOd: '2026-12-11' })).toThrow(AdapterConfigError)
  })

  it('test połączenia wersji z zapisem podaje stan wyłącznika zapisWlaczony', async () => {
    expect((await zapisZ(atrapa(), {}).testConnection()).details).toMatchObject({ zapisWlaczony: false })
    expect((await zapisZ(atrapa()).testConnection()).details).toMatchObject({ zapisWlaczony: true, orders: expect.any(Number) })
  })

  it('zła organizacja, złe środowisko, brak sekretu → AdapterConfigError bez wartości sekretu', () => {
    const at = atrapa()
    expect(() => make(at, { organizationId: 'nie-uuid' })).toThrow(AdapterConfigError)
    expect(() => make(at, { srodowisko: 'test' })).toThrow(AdapterConfigError)
    try {
      defaultRegistry().create('inpost.buy.v1', { integration: ACC, rawConfig: { organizationId: ORG, clientId: CLIENT }, rawSecrets: {}, fetch: at.fetch })
      expect.unreachable()
    } catch (e) {
      expect(e).toBeInstanceOf(AdapterConfigError)
      expect((e as Error).message).toContain(INPOST_BUY_SECRET)
    }
    expect(at.zadania).toHaveLength(0)
  })

  it('dziennik zamówień: zdolność w manifeście ma metody', () => {
    expect(INPOST_BUY_MANIFEST.capabilities).toContain('orders.feed')
    expect(hasOrderFeed(make())).toBe(true)
  })

  it('odbiorca i oferty: zdolności w manifeście mają metody', () => {
    expect(INPOST_BUY_MANIFEST.capabilities).toEqual(expect.arrayContaining(['orders.recipient', 'offers.read']))
    expect(hasRecipientReader(make())).toBe(true)
    expect(hasOfferReader(make())).toBe(true)
  })
})

describe('inpost-buy: token i test połączenia (atrapa)', () => {
  it('token z obowiązkowym zakresem w treści POST, sekret nigdy w adresie; GET z Bearer; liczby z page.total', async () => {
    const at = atrapa()
    const t = await make(at).testConnection()
    expect(t).toEqual({ ok: true, message: 'odczyt zamówień i ofert działa', details: { orders: 3, offers: 1253, srodowisko: 'prod' } })
    const tok = at.zadania.filter((z) => z.url === INPOST_BUY_SRODOWISKA.prod.token)
    expect(tok).toHaveLength(1)
    expect(tok[0]!.method).toBe('POST')
    const form = new URLSearchParams(tok[0]!.body)
    expect(form.get('grant_type')).toBe('client_credentials')
    expect(form.get('scope')).toBe(INPOST_BUY_SCOPE)
    expect(form.get('client_id')).toBe(CLIENT)
    expect(form.get('client_secret')).toBe(SECRET)
    for (const z of at.zadania) expect(z.url).not.toContain(SECRET)
    const gety = at.zadania.filter((z) => z.method === 'GET')
    expect(gety.map((z) => new URL(z.url).pathname)).toEqual([`/inpsa/v1/organizations/${ORG}/orders`, `/inpsa/v1/organizations/${ORG}/offers`])
    expect(gety.every((z) => z.headers['authorization'] === 'Bearer tok-1' && new URL(z.url).searchParams.get('limit') === '1')).toBe(true)
  })

  it('środowisko testowe: adres tokenu i API stage', async () => {
    const at = atrapa()
    expect((await make(at, { srodowisko: 'stage' }).testConnection()).ok).toBe(true)
    expect(at.zadania[0]!.url).toBe(INPOST_BUY_SRODOWISKA.stage.token)
    expect(at.zadania[1]!.url.startsWith(`${INPOST_BUY_SRODOWISKA.stage.api}/v1/organizations/`)).toBe(true)
  })

  it('odrzucone Client ID/Secret: komunikat bez sekretu, bez zapytań do API', async () => {
    const at = atrapa({ tokenStatus: 401 })
    const t = await make(at).testConnection()
    expect(t).toEqual({ ok: false, message: 'Client ID albo Client Secret odrzucone przez InPost' })
    expect(JSON.stringify(t)).not.toContain(SECRET)
    expect(at.zadania.filter((z) => z.method === 'GET')).toHaveLength(0)
  })

  it('403 na zamówieniach (token bez zakresu albo obca organizacja): podpowiedź o zakresach', async () => {
    const at = atrapa()
    at.wymus('/orders', 403)
    const t = await make(at).testConnection()
    expect(t.ok).toBe(false)
    expect(t.message).toContain('brak uprawnienia do odczytu: zamówienia')
  })

  it('403 na ofertach: liczba zamówień zostaje w szczegółach', async () => {
    const at = atrapa()
    at.wymus('/offers', 403)
    expect(await make(at).testConnection()).toMatchObject({ ok: false, details: { orders: 3 } })
  })

  it('404 organizacji: komunikat o identyfikatorze', async () => {
    const at = atrapa()
    at.wymus('/orders', 404)
    expect((await make(at).testConnection()).message).toContain('identyfikator organizacji')
  })
})

describe('inpost-buy: sesja i klient odczytu', () => {
  const dostep = { srodowisko: 'prod' as const, organizationId: ORG, clientId: CLIENT, clientSecret: SECRET }

  it('token w pamięci: dwa odczyty jednym tokenem; odnowienie przed wygaśnięciem', async () => {
    const at = atrapa({ expiresIn: 600 })
    let t = NOW.getTime()
    const api = new InpostBuyOdczyt(new InpostBuySesja(dostep, at.fetch, 0, FAST.retry, () => t))
    await api.get('/orders')
    await api.get('/offers')
    expect(at.tokenow()).toBe(1)
    t += 580_000 // 20 s przed końcem: w zapasie, więc nowy token
    await api.get('/orders')
    expect(at.tokenow()).toBe(2)
  })

  it('401 na GET: jeden nowy token i ponowienie; drugi 401 = błąd trwały', async () => {
    const at = atrapa()
    const api = new InpostBuyOdczyt(new InpostBuySesja(dostep, at.fetch, 0, FAST.retry))
    at.wymus('/orders', 401)
    expect((await api.get<{ page: { total: number } }>('/orders')).body?.page.total).toBe(3)
    expect(at.tokenow()).toBe(2)
    at.wymus('/orders', 401)
    at.wymus('/orders', 401)
    await expect(api.get('/orders')).rejects.toMatchObject({ status: 401, retryable: false })
  })

  it('429 = odłożenie bez ponawiania w tej samej próbie: czas z Retry-After, zapasowo z końca okna, zapasowo 60 s', async () => {
    const at = atrapa()
    let t = NOW.getTime()
    const api = new InpostBuyOdczyt(new InpostBuySesja(dostep, at.fetch, 0, { attempts: 3, baseDelayMs: 0 }, () => t))
    at.wymus('/orders', 429, { 'Retry-After': '12' })
    await expect(api.get('/orders')).rejects.toMatchObject({ status: 429, retryable: true, retryAfterMs: 12_000 })
    expect(at.zadania.filter((z) => z.method === 'GET')).toHaveLength(1) // bez ponowienia: nie dokładamy żądań do limitu
    at.wymus('/orders', 429)
    await expect(api.get('/orders')).rejects.toMatchObject({ status: 429, retryAfterMs: INPOST_BUY_ODLOZENIE_429_MS })
    at.wymus('/orders', 429, { 'X-RateLimit-Remaining': '0', 'X-RateLimit-Reset': String(t / 1000 + 40) })
    await expect(api.get('/orders')).rejects.toMatchObject({ status: 429, retryAfterMs: 40_000 })
    t += 41_000
    expect((await api.get('/orders')).status).toBe(200)
  })

  it('X-RateLimit-Remaining 0: następne żądanie nie wychodzi do końca okna (odłożenie), potem normalnie', async () => {
    const at = atrapa()
    let t = NOW.getTime()
    const api = new InpostBuyOdczyt(new InpostBuySesja(dostep, at.fetch, 0, FAST.retry, () => t))
    at.wymus('/orders', 200, { 'X-RateLimit-Remaining': '0', 'X-RateLimit-Reset': String(t / 1000 + 30) })
    await api.get('/orders')
    const przed = at.zadania.length
    await expect(api.get('/offers')).rejects.toMatchObject({ status: 429, retryable: true, retryAfterMs: 30_000 })
    expect(at.zadania.length).toBe(przed)
    t += 31_000
    expect((await api.get('/offers')).status).toBe(200)
    // nieczytelne albo niezerowe nagłówki nie wstrzymują
    at.wymus('/orders', 200, { 'X-RateLimit-Remaining': '3', 'X-RateLimit-Reset': String(t / 1000 + 30) })
    await api.get('/orders')
    expect((await api.get('/offers')).status).toBe(200)
  })

  it('X-RateLimit-Reset w złej jednostce albo daleko w przód: pauza najwyżej 15 min; koniec okna w przeszłości nie wstrzymuje', async () => {
    const at = atrapa()
    let t = NOW.getTime()
    const api = new InpostBuyOdczyt(new InpostBuySesja(dostep, at.fetch, 0, FAST.retry, () => t))
    at.wymus('/orders', 200, { 'X-RateLimit-Remaining': '0', 'X-RateLimit-Reset': String(t + 40_000) }) // ms zamiast s
    await api.get('/orders')
    await expect(api.get('/offers')).rejects.toMatchObject({ status: 429, retryAfterMs: INPOST_BUY_MAKS_PAUZA_LIMITU_MS })
    t += INPOST_BUY_MAKS_PAUZA_LIMITU_MS + 1000
    expect((await api.get('/offers')).status).toBe(200)
    at.wymus('/orders', 200, { 'X-RateLimit-Remaining': '0', 'X-RateLimit-Reset': String(t / 1000 - 30) })
    await api.get('/orders')
    expect((await api.get('/offers')).status).toBe(200)
  })

  it('429 na dzienniku = błąd adaptera PRZEJSCIOWY z czasem ponowienia', async () => {
    const at = atrapa()
    at.wymus('/orders', 429, { 'Retry-After': '9' })
    await expect((make(at) as unknown as OrderFeed).listOrderChanges(null, { initialLookbackMs: 3600_000 })).rejects.toMatchObject({ kind: 'PRZEJSCIOWY', retryAfterMs: 9_000 })
  })

  it('429 z Retry-After i 5xx = przejściowe, 400 = trwały', async () => {
    const at = atrapa()
    const api = new InpostBuyOdczyt(new InpostBuySesja(dostep, at.fetch, 0, { attempts: 1, baseDelayMs: 0 }))
    at.wymus('/orders', 429, { 'Retry-After': '7' })
    await expect(api.get('/orders')).rejects.toMatchObject({ status: 429, retryable: true, retryAfterMs: 7000 })
    at.wymus('/orders', 503)
    await expect(api.get('/orders')).rejects.toMatchObject({ status: 503, retryable: true })
    at.wymus('/orders', 400)
    await expect(api.get('/orders')).rejects.toMatchObject({ status: 400, retryable: false })
  })

  it('tylko GET i tylko ścieżki organizacji; parametr powtórzony dla tablicy', async () => {
    const api = new InpostBuyOdczyt(new InpostBuySesja(dostep, atrapa().fetch, 0, FAST.retry))
    await expect(api.get('/orders', {}, { method: 'PATCH' })).rejects.toBeInstanceOf(ReadOnlyViolation)
    await expect(api.get('/../oauth2/token')).rejects.toThrow(/zła ścieżka/)
    await expect(api.get('/orders?limit=1')).rejects.toThrow(/zła ścieżka/)
    expect(inpostBuyQueryString({ limit: 30, orderStatus: ['ACCEPTED', 'REJECTED'] })).toBe('?limit=30&orderStatus=ACCEPTED&orderStatus=REJECTED')
    expect(inpostBuyQueryString({})).toBe('')
  })

  it('zła organizacja albo środowisko: sesja nie powstaje', () => {
    expect(() => new InpostBuySesja({ ...dostep, organizationId: 'x' })).toThrow(/UUID/)
    expect(() => new InpostBuySesja({ ...dostep, srodowisko: 'dev' as 'prod' })).toThrow(/środowisko/)
    expect(() => new InpostBuySesja({ ...dostep, clientSecret: '' })).toThrow(/Client Secret/)
  })
})

// ─── Mapowanie zamówienia (dane fikcyjne) ────────────────────────────────────

const OFERTA_A = '0b7c3c1e-0000-4000-8000-00000000000a'
const OFERTA_B = '0b7c3c1e-0000-4000-8000-00000000000b'
const ADRES = { street: PII_SENTINELS[3], building: '1', city: 'Testowo', postCode: '00-001', countryCode: 'PL' }

function linia(offerId: string, cena: number, sku = `SKU-${offerId.slice(-1)}`) {
  return {
    offer: {
      offerId,
      externalId: sku,
      product: { productId: `p-${offerId.slice(-1)}`, name: `Produkt testowy ${offerId.slice(-1).toUpperCase()}`, sku, ean: '5901234123457' },
      price: { amount: cena, currency: 'PLN' },
      finalPrice: { amount: cena, currency: 'PLN' },
      basePrice: { amount: cena, currency: 'PLN' },
    },
  }
}

/** Zamówienie w kształcie API: dane osobowe to wartowniki PII (nie mogą przejść do ChannelOrder). */
function surowe(o: { id?: string; status?: string; linie?: unknown[]; platnosci?: unknown[]; wybrana?: string; dostawa?: string; paczki?: string[]; updatedAt?: string; faktura?: boolean; kwota?: number } = {}): Record<string, unknown> {
  return {
    id: o.id ?? 'TST0001',
    organizationId: ORG,
    createdAt: '2026-12-06T09:00:00Z',
    updatedAt: o.updatedAt ?? '2026-12-06T09:05:00Z',
    status: o.status ?? 'ACCEPTED',
    customer: { firstName: 'Jan', lastName: 'Testowy', email: PII_SENTINELS[1], phoneNumber: PII_SENTINELS[2], address: ADRES },
    ...(o.faktura ? { invoice: { legalForm: 'COMPANY', companyName: PII_SENTINELS[0], taxId: PII_SENTINELS[4], email: PII_SENTINELS[1], address: ADRES } } : {}),
    delivery: {
      deliveryType: o.dostawa ?? 'APM',
      deliveryPoint: 'TST01M',
      email: PII_SENTINELS[1],
      phoneNumber: PII_SENTINELS[2],
      address: ADRES,
      price: { amount: 12.99, currency: 'PLN' },
      parcels: (o.paczki ?? []).map((status, i) => ({ trackingNumber: `60000000000000000000000${i}`, createdAt: '2026-12-07T08:00:00Z', status })),
    },
    orderLines: o.linie ?? [linia(OFERTA_A, 10.7)],
    finalPrice: { amount: o.kwota ?? 214, currency: 'PLN' },
    basePrice: { amount: 214, currency: 'PLN' },
    paymentDetails: { selectedPaymentType: o.wybrana ?? 'BLIK_CODE', payments: o.platnosci ?? [{ paymentId: 'pay-1', paymentType: 'BLIK_CODE', paymentDate: '2026-12-06T09:01:00Z' }] },
    comment: PII_SENTINELS[0],
  }
}

describe('inpost-buy: mapowanie zamówienia', () => {
  it('20 linii po sztuce dwóch ofert → 2 pozycje po 10; suma, dostawa, paczkomat, bez danych osobowych', () => {
    const linie = [...Array.from({ length: 10 }, () => linia(OFERTA_A, 10.7)), ...Array.from({ length: 10 }, () => linia(OFERTA_B, 10.7))]
    const o = inpostBuyOrderFromApi(surowe({ linie, kwota: 226.99 }))
    expect(o.lines).toEqual([
      { externalLineId: `${OFERTA_A}:10.70`, offerExternalId: OFERTA_A, qty: 10, unitPriceGross: 10.7, vatRate: null, name: 'Produkt testowy A', sku: 'SKU-a', ean: '5901234123457' },
      { externalLineId: `${OFERTA_B}:10.70`, offerExternalId: OFERTA_B, qty: 10, unitPriceGross: 10.7, vatRate: null, name: 'Produkt testowy B', sku: 'SKU-b', ean: '5901234123457' },
    ])
    expect(o).toMatchObject({
      externalId: 'TST0001',
      revision: '2026-12-06T09:05:00.000Z',
      channelStatus: 'ACCEPTED',
      statusRank: 20,
      lifecycle: 'OPEN',
      paymentState: 'PAID',
      paymentMethod: 'BLIK',
      totalGross: 226.99,
      currency: 'PLN',
      deliveryMethod: 'Paczkomat InPost',
      shippingCostGross: 12.99,
      wantInvoiceNip: false,
      warnings: [],
    })
    const json = JSON.stringify(o)
    for (const p of PII_SENTINELS) expect(json).not.toContain(p)
    expect(json).not.toContain('TST01M') // kod punktu czyta odbiorca, nie dziennik
  })

  it('ta sama oferta w dwóch cenach = dwie pozycje; SKU zapasowo z externalId oferty', () => {
    const bezSku = linia(OFERTA_A, 9.5)
    delete (bezSku.offer.product as { sku?: string }).sku
    const o = inpostBuyOrderFromApi(surowe({ linie: [linia(OFERTA_A, 10.7), bezSku, linia(OFERTA_A, 10.7)] }))
    expect(o.lines.map((l) => [l.offerExternalId, l.unitPriceGross, l.qty, l.sku])).toEqual([
      [OFERTA_A, 10.7, 2, 'SKU-a'],
      [OFERTA_A, 9.5, 1, 'SKU-a'],
    ])
  })

  it('paczkomat trafia w domyślną regułę przewoźnika „paczkomat”; kurier ma nazwę po ludzku', () => {
    const regula = DEFAULT_CARRIER_RULES.find((r) => r.carrier === 'PACZKOMATY')!
    expect(new RegExp(regula.pattern!, 'i').test(INPOST_BUY_DOSTAWA['APM']!)).toBe(true)
    expect(inpostBuyOrderFromApi(surowe({ dostawa: 'COURIER' })).deliveryMethod).toBe('Kurier InPost')
    const nieznana = inpostBuyOrderFromApi(surowe({ dostawa: 'UNKNOWN' }))
    expect(nieznana.deliveryMethod).toBeNull()
    expect(nieznana.warnings.join()).toContain('nieznany sposób dostawy')
  })

  it('nieopłacone (CREATED bez wpłat) = DRAFT, nie rezerwuje; pobranie = COD i otwarte', () => {
    expect(inpostBuyOrderFromApi(surowe({ status: 'CREATED', platnosci: [] }))).toMatchObject({ lifecycle: 'DRAFT', paymentState: 'UNPAID', statusRank: null })
    expect(inpostBuyOrderFromApi(surowe({ status: 'CREATED' }))).toMatchObject({ lifecycle: 'OPEN', paymentState: 'PAID', statusRank: 10 })
    expect(inpostBuyOrderFromApi(surowe({ status: 'CREATED', platnosci: [], wybrana: 'CASH_ON_DELIVERY' }))).toMatchObject({ lifecycle: 'OPEN', paymentState: 'COD', paymentOffline: true, paymentMethod: 'pobranie' })
  })

  it('pobranie z wpisem płatności CASH_ON_DELIVERY = COD (kwota do pobrania), nie opłacone; wpłata kartą przy pobraniu = PAID', () => {
    const cod = { paymentId: 'pay-c', paymentType: 'CASH_ON_DELIVERY', paymentDate: '2026-12-06T09:01:00Z' }
    // kanał zapisuje wpis pobrania przy złożeniu, choć pieniądze odbierze kurier
    const o = inpostBuyOrderFromApi(surowe({ status: 'CREATED', wybrana: 'CASH_ON_DELIVERY', platnosci: [cod] }))
    expect(o).toMatchObject({ paymentState: 'COD', paymentOffline: true, paymentMethod: 'pobranie', lifecycle: 'OPEN', totalGross: 214 })
    // sam wpis pobrania przy innej wybranej metodzie też jest pobraniem
    expect(inpostBuyOrderFromApi(surowe({ status: 'ACCEPTED', wybrana: 'BLIK_CODE', platnosci: [cod] }))).toMatchObject({ paymentState: 'COD', paymentOffline: true })
    // etykieta paczkomatu dostaje kwotę pobrania = kwota zamówienia
    const parcel = wyliczPrzesylkeInpost({ carrier: 'PACZKOMATY', gabaryt: 'INPOST_A', weightG: 500, weightComplete: true, paymentState: o.paymentState, paymentMethod: o.paymentMethod, totalGross: o.totalGross, codAmountUncertain: null, pickupPoint: 'TST01M' }, ustawieniaInpost({}))
    expect(parcel.codAmount).toBe(214)
    // prawdziwa wpłata (karta) obok wpisu pobrania = opłacone, bez pobrania
    const karta = { paymentId: 'pay-k', paymentType: 'CARD', paymentDate: '2026-12-06T09:02:00Z' }
    const p = inpostBuyOrderFromApi(surowe({ wybrana: 'CASH_ON_DELIVERY', platnosci: [cod, karta] }))
    expect(p).toMatchObject({ paymentState: 'PAID', paymentMethod: 'karta' })
    expect(p).not.toHaveProperty('paymentOffline')
  })

  it('odrzucone, odmówione i anulowane = CANCELLED; nieznany status: opłacone = otwarte, bez wpłaty = DRAFT (bez rezerwacji)', () => {
    for (const status of ['REJECTED', 'REFUSED', 'CANCELED']) expect(inpostBuyOrderFromApi(surowe({ status }))).toMatchObject({ lifecycle: 'CANCELLED', channelStatus: status, statusRank: null })
    const u = inpostBuyOrderFromApi(surowe({ status: 'UNKNOWN' }))
    expect(u).toMatchObject({ lifecycle: 'OPEN', statusRank: null })
    expect(u.warnings.join()).toContain('nieznany status')
    const bez = inpostBuyOrderFromApi(surowe({ status: 'UNKNOWN', platnosci: [] }))
    expect(bez).toMatchObject({ lifecycle: 'DRAFT', paymentState: 'UNPAID', statusRank: null })
    expect(bez.warnings.join()).toContain('bez wpłaty')
    expect(inpostBuyOrderFromApi(surowe({ status: 'UNKNOWN', platnosci: [], wybrana: 'CASH_ON_DELIVERY' }))).toMatchObject({ lifecycle: 'OPEN', paymentState: 'COD' })
  })

  it('suma pozycji i dostawy różna od kwoty zamówienia (rabat na zamówienie) = ostrzeżenie; zgodna = bez', () => {
    const zgodna = inpostBuyOrderFromApi(surowe({ kwota: 23.69 })) // 10,70 + 12,99
    expect(zgodna.warnings).toEqual([])
    const rabat = inpostBuyOrderFromApi(surowe({ kwota: 20 }))
    expect(rabat.totalGross).toBe(20)
    expect(rabat.warnings.join()).toContain('suma pozycji i dostawy (23.69) różni się od kwoty zamówienia (20.00)')
  })

  it('wszystkie paczki wysłane = FULFILLED (30), odebrane = 40; paczka nowa = dalej otwarte', () => {
    expect(inpostBuyOrderFromApi(surowe({ paczki: ['NEW'] }))).toMatchObject({ lifecycle: 'OPEN', statusRank: 20 })
    expect(inpostBuyOrderFromApi(surowe({ paczki: ['SENT', 'RECEIVED'] }))).toMatchObject({ lifecycle: 'FULFILLED', statusRank: 30 })
    expect(inpostBuyOrderFromApi(surowe({ paczki: ['RECEIVED'] }))).toMatchObject({ lifecycle: 'FULFILLED', statusRank: 40 })
  })

  it('faktura na firmę z NIP-em = wantInvoiceNip, bez przenoszenia danych firmy', () => {
    const o = inpostBuyOrderFromApi(surowe({ faktura: true }))
    expect(o.wantInvoiceNip).toBe(true)
    for (const p of PII_SENTINELS) expect(JSON.stringify(o)).not.toContain(p)
  })

  it('zmiana updatedAt = nowa, większa rewizja; bez updatedAt rewizja z createdAt', () => {
    const a = inpostBuyOrderFromApi(surowe())
    const b = inpostBuyOrderFromApi(surowe({ updatedAt: '2026-12-06T10:00:00Z' }))
    expect(b.revision > a.revision).toBe(true)
    const bez = surowe()
    delete bez['updatedAt']
    expect(inpostBuyOrderFromApi(bez).revision).toBe('2026-12-06T09:00:00.000Z')
  })

  it('nieczytelne dane = UnreadableDataError, nigdy 0', () => {
    const zle: [string, (r: Record<string, unknown>) => void][] = [
      ['kwota', (r) => ((r['finalPrice'] as Record<string, unknown>)['amount'] = 'abc')],
      ['cena linii', (r) => ((r['orderLines'] as { offer: { finalPrice: { amount: unknown } } }[])[0]!.offer.finalPrice.amount = null)],
      ['linia bez oferty', (r) => (r['orderLines'] = [{ offer: { product: {} } }])],
      ['bez linii', (r) => delete r['orderLines']],
      ['bez płatności', (r) => delete r['paymentDetails']],
      ['bez dostawy', (r) => delete r['delivery']],
      ['bez daty', (r) => delete r['createdAt']],
      ['bez statusu', (r) => delete r['status']],
    ]
    for (const [, zepsuj] of zle) {
      const r = surowe()
      zepsuj(r)
      expect(() => inpostBuyOrderFromApi(r)).toThrow(UnreadableDataError)
    }
  })
})

// ─── Dziennik zamówień (atrapa API w pamięci) ───────────────────────────────

/** Wymuszona odpowiedź jednego `PATCH /offers/stocks`: kod HTTP albo zerwane połączenie przed/po wykonaniu. */
type AwariaZapisu = { status: number; headers?: Record<string, string>; body?: unknown } | 'SIEC_PRZED' | 'SIEC_PO'
/** Komenda zapisu stanu w atrapie; `http` = odczyt komendy kończy się tym kodem (np. 401) za każdym razem. */
interface KomendaAtrapy {
  status: 'PENDING' | 'SUCCESS' | 'FAILURE'
  offerId: string
  errors?: { elementId?: string; message: string }[]
  http?: number
}

/**
 * Atrapa listy zamówień: filtr `updatedAtGte`, sortowanie po `createdAt`, `limit` ≤ 30, `offset`; zapis zapytań.
 * Zapis stanów: `PATCH /offers/stocks` (komenda per oferta, status z `wynikKomendy`; kolejka `zapisy` wymusza wynik
 * kolejnych PATCH), `GET /offers/{id}` (oferta z `oferty`), `GET /offers/commands/{id}` (z `komendy`).
 */
function atrapaZamowien() {
  const sklep = new Map<string, Record<string, unknown>>()
  const oferty = new Map<string, Record<string, unknown>>()
  const zapytania: URL[] = []
  const metody: string[] = []
  const stany = new Map<string, { quantity: number; unit: string }>()
  const komendy = new Map<string, KomendaAtrapy>()
  const patche: { offerId: string; stock: { quantity: number; unit: string } }[][] = []
  const zapisy: (AwariaZapisu | null)[] = []
  const ustawienia: { wynikKomendy: (offerId: string) => KomendaAtrapy['status']; bladOdczytuOferty: number | null; bladListyOfert: number | null; zleOferty: Set<string>; tokenStatus: number | null; tokenBezDostepu: boolean } = {
    wynikKomendy: () => 'SUCCESS',
    // kod odpowiedzi adresu tokenu (null = token wydany), np. 401/400 przy odrzuconym Client Secret
    tokenStatus: null,
    // 200 z adresu tokenu bez access_token (zepsuta odpowiedź, nie odmowa kluczy)
    tokenBezDostepu: false,
    bladOdczytuOferty: null,
    bladListyOfert: null,
    // PATCH z którąkolwiek z tych ofert = 400 całej paczki (jak walidacja kanału)
    zleOferty: new Set(),
  }
  let nrKomendy = 0
  let tokeny = 0
  let awaria: number | null = null
  const fetch: FetchLike = async (url, init) => {
    if (url === INPOST_BUY_SRODOWISKA.prod.token) {
      tokeny++
      if (ustawienia.tokenStatus) return new Response(JSON.stringify({ error: 'invalid_client' }), { status: ustawienia.tokenStatus })
      if (ustawienia.tokenBezDostepu) return Response.json({ expires_in: 599 })
      return Response.json({ access_token: 'tok', expires_in: 599 })
    }
    metody.push(init?.method ?? 'GET')
    const u = new URL(url)
    zapytania.push(u)
    const base = `/inpsa/v1/organizations/${ORG}`
    if (u.pathname === `${base}/offers/stocks` && init?.method === 'PATCH') {
      const w = zapisy.shift() ?? null
      if (w === 'SIEC_PRZED') throw new TypeError('fetch failed')
      if (w && w !== 'SIEC_PO') return new Response(w.body === undefined ? '' : JSON.stringify(w.body), { status: w.status, headers: w.headers ?? {} })
      const body = JSON.parse(String(init.body)) as { offerId: string; stock: { quantity: number; unit: string } }[]
      if (body.some((x) => ustawienia.zleOferty.has(x.offerId))) return Response.json({ errorCode: 'VALIDATION_ERROR', errorMessage: 'zmyślony komunikat atrapy' }, { status: 400 })
      patche.push(body)
      const out = body.map((x) => {
        const commandId = `c0ffee00-0000-4000-8000-${String(++nrKomendy).padStart(12, '0')}`
        const status = ustawienia.wynikKomendy(x.offerId)
        if (status !== 'FAILURE') stany.set(x.offerId, x.stock)
        komendy.set(commandId, { status, offerId: x.offerId, ...(status === 'FAILURE' ? { errors: [{ elementId: x.offerId, message: 'oferta zamknięta' }] } : {}) })
        return { offerId: x.offerId, commandId, status }
      })
      if (w === 'SIEC_PO') throw new TypeError('fetch failed')
      return Response.json(out)
    }
    if (u.pathname.startsWith(`${base}/offers/commands/`)) {
      const k = komendy.get(decodeURIComponent(u.pathname.slice(`${base}/offers/commands/`.length)))
      if (!k) return new Response('{}', { status: 404 })
      if (k.http) return new Response('{}', { status: k.http })
      return Response.json({ id: 'x', status: k.status, ...(k.errors ? { errors: k.errors } : {}) })
    }
    if (u.pathname.startsWith(`${base}/offers/`) && (init?.method ?? 'GET') === 'GET') {
      if (ustawienia.bladOdczytuOferty) return new Response('{}', { status: ustawienia.bladOdczytuOferty })
      const o = oferty.get(decodeURIComponent(u.pathname.slice(`${base}/offers/`.length)))
      return o ? Response.json(o) : new Response('{}', { status: 404 })
    }
    if (u.pathname === `${base}/offers`) {
      if (ustawienia.bladListyOfert) return new Response('{}', { status: ustawienia.bladListyOfert })
      const limit = Number(u.searchParams.get('limit') ?? 10)
      if (limit > 30) return new Response('{}', { status: 400 })
      const offset = Number(u.searchParams.get('offset') ?? 0)
      const statusy = u.searchParams.getAll('offerStatus')
      const wszystkie = [...oferty.values()]
        .filter((o) => !statusy.length || statusy.includes(String((o['offer'] as Record<string, unknown>)['status'])))
        .sort((a, b) => String((a['offer'] as Record<string, unknown>)['createdAt']).localeCompare(String((b['offer'] as Record<string, unknown>)['createdAt'])))
      return Response.json({ page: { limit, offset, total: wszystkie.length }, data: wszystkie.slice(offset, offset + limit) })
    }
    if (awaria) {
      const s = awaria
      awaria = null
      return new Response('{}', { status: s })
    }
    if (u.pathname.startsWith(`${base}/orders/`)) {
      const o = sklep.get(decodeURIComponent(u.pathname.slice(`${base}/orders/`.length)))
      return o ? Response.json(o) : new Response('{}', { status: 404 })
    }
    if (u.pathname !== `${base}/orders`) return new Response('{}', { status: 404 })
    const limit = Number(u.searchParams.get('limit') ?? 10)
    if (limit > 30) return new Response('{}', { status: 400 })
    const offset = Number(u.searchParams.get('offset') ?? 0)
    const od = u.searchParams.get('updatedAtGte')
    const wszystkie = [...sklep.values()]
      .filter((o) => !od || Date.parse(String(o['updatedAt'])) >= Date.parse(od))
      .sort((a, b) => String(a['createdAt']).localeCompare(String(b['createdAt'])) || String(a['id']).localeCompare(String(b['id'])))
    return Response.json({ page: { limit, offset, total: wszystkie.length }, data: wszystkie.slice(offset, offset + limit) })
  }
  return { sklep, oferty, zapytania, metody, fetch, awaria: (s: number) => (awaria = s), stany, komendy, patche, zapisy, ustawienia, tokeny: () => tokeny }
}

function adapterZ(a: { fetch: FetchLike }, now: Date = NOW): ChannelAdapter & OrderFeed & RecipientReader & Pick<InpostBuyAdapter, 'jednostkiOfert' | 'listOffers'> {
  return defaultRegistry().create('inpost.buy.v1', {
    integration: ACC,
    rawConfig: { organizationId: ORG, clientId: CLIENT },
    rawSecrets: { [INPOST_BUY_SECRET]: SECRET },
    fetch: a.fetch,
    now: () => now,
    http: FAST,
  }) as ChannelAdapter & OrderFeed & RecipientReader & Pick<InpostBuyAdapter, 'jednostkiOfert' | 'listOffers'>
}

describe('inpost-buy: dziennik zamówień', () => {
  const LB = { initialLookbackMs: 7 * 24 * 3600_000 }
  const zam = (i: number, updatedAt = `2026-12-0${(i % 3) + 5}T10:${String(i % 60).padStart(2, '0')}:00Z`) =>
    surowe({ id: `T${String(i).padStart(5, '0')}`, updatedAt }) as Record<string, unknown> & { createdAt: string }

  it('stronicowanie po 30: 65 zamówień = 3 strony, kursor przechodzi offsetem, potem zakładka czasowa', async () => {
    const a = atrapaZamowien()
    for (let i = 0; i < 65; i++) {
      const r = zam(i)
      r['createdAt'] = `2026-12-05T08:${String(i % 60).padStart(2, '0')}:${String(Math.floor(i / 60)).padStart(2, '0')}Z`
      a.sklep.set(String(r['id']), r)
    }
    const ad = adapterZ(a)
    const widziane = new Set<string>()
    let cur: string | null = null
    let strony = 0
    for (;;) {
      const p = await ad.listOrderChanges(cur, LB)
      strony++
      for (const it of p.items) {
        expect(it.order).toBeDefined()
        widziane.add(it.externalId)
      }
      cur = p.nextCursor
      if (!p.hasMore) break
    }
    expect(strony).toBe(3)
    expect(widziane.size).toBe(65)
    const q = a.zapytania.filter((u) => u.pathname.endsWith('/orders'))
    expect(q.map((u) => u.searchParams.get('offset'))).toEqual(['0', '30', '60'])
    const pierwsze = q[0]!.searchParams
    expect(pierwsze.get('limit')).toBe('30')
    expect(pierwsze.getAll('sort')).toEqual(['createdAt', 'updatedAt'])
    expect(pierwsze.getAll('paymentStatus')).toEqual(['PAID', 'NOT_PAID'])
    expect(pierwsze.getAll('orderStatus')).toEqual(['CREATED', 'ACCEPTED', 'REFUSED', 'REJECTED', 'CANCELED', 'UNKNOWN'])
    expect(pierwsze.get('updatedAtGte')).toBe(new Date(NOW.getTime() - LB.initialLookbackMs).toISOString())
    // po ostatniej stronie: granica = najnowsza rewizja minus 5 min zakładki
    const c = JSON.parse(cur!) as { a: string; o: number }
    expect(c.o).toBe(0)
    expect(c.a).toBe('2026-12-07T10:54:00.000Z')
    expect(a.metody.every((m) => m === 'GET')).toBe(true)
  })

  it('zmiana updatedAt po zapisanym kursorze = to samo zamówienie z nowszą rewizją', async () => {
    const a = atrapaZamowien()
    a.sklep.set('T00001', zam(1, '2026-12-06T10:00:00Z'))
    const ad = adapterZ(a)
    const p1 = await ad.listOrderChanges(null, LB)
    const rev1 = p1.items[0]!.revision
    a.sklep.set('T00001', { ...zam(1, '2026-12-08T12:00:00Z'), status: 'REJECTED' })
    const p2 = await ad.listOrderChanges(p1.nextCursor, LB)
    expect(p2.items.map((i) => i.externalId)).toEqual(['T00001'])
    expect(p2.items[0]!.revision > rev1).toBe(true)
    expect(p2.items[0]!.order!.lifecycle).toBe('CANCELLED')
  })

  it('zmiana zamówienia z przeczytanej strony w trakcie przebiegu dłuższego niż zakładka: następny przebieg ją czyta', async () => {
    const a = atrapaZamowien()
    // 35 zamówień = 2 strony; X na pierwszej stronie, Y na drugiej
    for (let i = 0; i < 35; i++) {
      const r = zam(i, '2026-12-10T09:00:00Z')
      r['createdAt'] = `2026-12-09T08:${String(i).padStart(2, '0')}:00Z`
      a.sklep.set(String(r['id']), r)
    }
    let zegar = new Date('2026-12-10T10:00:00Z')
    const ad = defaultRegistry().create('inpost.buy.v1', {
      integration: ACC,
      rawConfig: { organizationId: ORG, clientId: CLIENT },
      rawSecrets: { [INPOST_BUY_SECRET]: SECRET },
      fetch: a.fetch,
      now: () => zegar,
      http: FAST,
    }) as ChannelAdapter & OrderFeed
    const p1 = await ad.listOrderChanges(null, LB)
    expect(p1.hasMore).toBe(true)
    // przebieg stoi 20 min (limit zapytań); w tym czasie zmienia się X (strona 1) i później Y (strona 2)
    zegar = new Date('2026-12-10T10:20:00Z')
    a.sklep.set('T00001', { ...a.sklep.get('T00001')!, updatedAt: '2026-12-10T10:05:00Z', status: 'CANCELED' })
    a.sklep.set('T00032', { ...a.sklep.get('T00032')!, updatedAt: '2026-12-10T10:19:00Z' })
    const p2 = await ad.listOrderChanges(p1.nextCursor, LB)
    expect(p2.hasMore).toBe(false)
    expect(p2.items.find((i) => i.externalId === 'T00032')!.revision).toBe('2026-12-10T10:19:00.000Z')
    // granica = start przebiegu (10:00) minus 5 min, nie najnowsza rewizja (10:19) minus 5 min
    expect((JSON.parse(p2.nextCursor!) as { a: string }).a).toBe('2026-12-10T09:55:00.000Z')
    const p3 = await ad.listOrderChanges(p2.nextCursor, LB)
    const x = p3.items.find((i) => i.externalId === 'T00001')
    expect(x?.revision).toBe('2026-12-10T10:05:00.000Z')
    expect(x?.order?.lifecycle).toBe('CANCELLED')
  })

  it('kursor bez chwili startu (zapis sprzed pola): ostatnia strona nie przesuwa granicy', async () => {
    const a = atrapaZamowien()
    a.sklep.set('T00001', zam(1, '2026-12-10T09:00:00Z'))
    const stary = JSON.stringify({ a: '2026-12-09T00:00:00.000Z', o: 1, m: '2026-12-10T09:00:00.000Z' })
    const p = await adapterZ(a).listOrderChanges(stary, { initialLookbackMs: 1 })
    expect((JSON.parse(p.nextCursor!) as { a: string }).a).toBe('2026-12-09T00:00:00.000Z')
    await expect(adapterZ(a).listOrderChanges(JSON.stringify({ a: '2026-12-09T00:00:00.000Z', o: 0, m: '2026-12-09T00:00:00.000Z', s: 'zle' }), { initialLookbackMs: 1 })).rejects.toMatchObject({ kind: 'TRWALY' })
  })

  it('nieczytelne zamówienie na liście: pozycja bez zamówienia (host pobierze osobno), reszta strony przechodzi', async () => {
    const a = atrapaZamowien()
    a.sklep.set('T00001', zam(1))
    const zly = zam(2)
    zly['finalPrice'] = { amount: 'abc', currency: 'PLN' }
    a.sklep.set('T00002', zly)
    const p = await adapterZ(a).listOrderChanges(null, LB)
    expect(p.items.find((i) => i.externalId === 'T00002')).toEqual({ externalId: 'T00002', revision: '' })
    expect(p.items.find((i) => i.externalId === 'T00001')!.order).toBeDefined()
  })

  it('getOrder: ścieżka /orders/{id}, 404 = null, zły numer = błąd przed wysłaniem', async () => {
    const a = atrapaZamowien()
    a.sklep.set('T00001', zam(1))
    const ad = adapterZ(a)
    expect((await ad.getOrder('T00001'))?.externalId).toBe('T00001')
    expect(await ad.getOrder('NIEMA1')).toBeNull()
    const przed = a.zapytania.length
    await expect(ad.getOrder('../offers')).rejects.toBeInstanceOf(AdapterError)
    expect(a.zapytania.length).toBe(przed)
  })

  it('zły kursor = błąd trwały', async () => {
    await expect(adapterZ(atrapaZamowien()).listOrderChanges('{"a":1}', LB)).rejects.toMatchObject({ kind: 'TRWALY' })
  })
})

// ─── Odbiorca zamówienia (dane fikcyjne) ─────────────────────────────────────

/** Adres zastępczy kanału: wielkość liter i kropki celowo „dziwne”, bo muszą dojść na etykietę bez zmiany. */
const ALIAS = 'Kup.Ab12Cd+X@market.example.invalid'

function zamowienieZOdbiorca(o: { dostawa?: Record<string, unknown>; faktura?: Record<string, unknown> | null; klient?: Record<string, unknown> | null; comment?: string } = {}): Record<string, unknown> {
  const r = surowe()
  r['customer'] = o.klient === null ? undefined : { firstName: 'Anna', lastName: 'Fikcyjna', email: 'inny.alias@market.example.invalid', phoneNumber: '+48600000001', address: { street: 'Domowa', building: '9', city: 'Gdziekolwiek', postCode: '99-999', countryCode: 'PL' }, ...o.klient }
  r['delivery'] = {
    deliveryType: 'APM',
    deliveryPoint: 'TST01M',
    email: ALIAS,
    phoneNumber: '+48600100200',
    address: { street: 'Przykładowa', building: '12', flat: '3', city: 'Testowo', postCode: '00-001', countryCode: 'pl' },
    price: { amount: 12.99, currency: 'PLN' },
    parcels: [],
    ...o.dostawa,
  }
  if (o.faktura === null || o.faktura === undefined) delete r['invoice']
  else r['invoice'] = o.faktura
  if (o.comment === undefined) delete r['comment']
  else r['comment'] = o.comment
  return r
}

describe('inpost-buy: odbiorca zamówienia', () => {
  it('paczkomat: punkt z deliveryPoint, adres z delivery.address, e-mail zastępczy kanału bez żadnej zmiany', () => {
    const r = inpostBuyRecipientFromApi(zamowienieZOdbiorca())
    expect(r.punktOdbioru).toEqual({ kod: 'TST01M', nazwa: null })
    expect(r.dostawa).toEqual({
      imieNazwisko: 'Anna Fikcyjna',
      firma: null,
      ulica: 'Przykładowa',
      numerDomu: '12',
      numerLokalu: '3',
      kodPocztowy: '00-001',
      miasto: 'Testowo',
      kraj: 'PL',
      telefon: '+48600100200',
      email: ALIAS,
    })
    expect(r.dostawa!.email).toBe(ALIAS) // ani adres klienta, ani zmiana wielkości liter
    expect(r.faktura).toBeNull()
    expect(r.problemy).toEqual([])
  })

  it('kurier: bez punktu odbioru, adres z budynkiem i lokalem osobno (bez problemu adresu w jednej linii)', () => {
    const r = inpostBuyRecipientFromApi(zamowienieZOdbiorca({ dostawa: { deliveryType: 'COURIER', deliveryPoint: undefined } }))
    expect(r.punktOdbioru).toBeNull()
    expect(r.dostawa).toMatchObject({ ulica: 'Przykładowa', numerDomu: '12', numerLokalu: '3', email: ALIAS })
    expect(r.problemy).toEqual([])
  })

  it('paczkomat bez kodu punktu = punkt_nieznany; brak e-maila dostawy = brak_email (bez zapasowego e-maila klienta)', () => {
    const r = inpostBuyRecipientFromApi(zamowienieZOdbiorca({ dostawa: { deliveryPoint: undefined, email: undefined } }))
    expect(r.punktOdbioru).toBeNull()
    expect(r.dostawa!.email).toBeNull()
    expect(r.problemy).toEqual(['punkt_nieznany', 'brak_email'])
  })

  it('bez adresu dostawy: adres klienta; bez danych klienta: imię z delivery.name, telefon z dostawy', () => {
    const a = inpostBuyRecipientFromApi(zamowienieZOdbiorca({ dostawa: { address: undefined } }))
    expect(a.dostawa).toMatchObject({ ulica: 'Domowa', numerDomu: '9', numerLokalu: null, kodPocztowy: '99-999', miasto: 'Gdziekolwiek' })
    const b = inpostBuyRecipientFromApi(zamowienieZOdbiorca({ klient: null, dostawa: { name: 'Odbiorca Zastępczy' } }))
    expect(b.dostawa).toMatchObject({ imieNazwisko: 'Odbiorca Zastępczy', telefon: '+48600100200', email: ALIAS })
  })

  it('firma z NIP-em: nazwa firmy, NIP bez polskiego przedrostka, adres do faktury w jednej linii', () => {
    const adres = { street: 'Fakturowa', building: '5', flat: '7', city: 'Testowo', postCode: '00-002', countryCode: 'PL' }
    const r = inpostBuyRecipientFromApi(zamowienieZOdbiorca({ faktura: { legalForm: 'COMPANY', companyName: 'Firma Przykładowa', taxIdPrefix: 'PL', taxId: '1234563218', email: ALIAS, address: adres } }))
    expect(r.faktura).toEqual({ nazwa: 'Firma Przykładowa', nip: '1234563218', ulica: 'Fakturowa 5/7', kodPocztowy: '00-002', miasto: 'Testowo', kraj: 'PL' })
    expect(r.problemy).toEqual([])
    const ue = inpostBuyRecipientFromApi(zamowienieZOdbiorca({ faktura: { legalForm: 'COMPANY', companyName: 'Firma Przykładowa', taxIdPrefix: 'DE', taxId: '123456789', email: ALIAS, address: adres } }))
    expect(ue.faktura!.nip).toBe('DE123456789')
    const bez = inpostBuyRecipientFromApi(zamowienieZOdbiorca({ faktura: { legalForm: 'COMPANY', companyName: 'Firma Przykładowa', email: ALIAS, address: adres } }))
    expect(bez.faktura!.nip).toBeNull()
    expect(bez.problemy).toContain('brak_nip')
  })

  it('osoba prywatna: faktura imienna bez NIP-u (nawet gdy kanał przysłał numer); bez invoice = bez danych do faktury', () => {
    const adres = { street: 'Fakturowa', building: '5', city: 'Testowo', postCode: '00-002', countryCode: 'PL' }
    const r = inpostBuyRecipientFromApi(zamowienieZOdbiorca({ faktura: { legalForm: 'PERSON', firstName: 'Anna', lastName: 'Fikcyjna', taxId: '1234563218', email: ALIAS, address: adres } }))
    expect(r.faktura).toEqual({ nazwa: 'Anna Fikcyjna', nip: null, ulica: 'Fakturowa 5', kodPocztowy: '00-002', miasto: 'Testowo', kraj: 'PL' })
    expect(r.problemy).not.toContain('brak_nip')
    expect(inpostBuyRecipientFromApi(zamowienieZOdbiorca({ faktura: null })).faktura).toBeNull()
  })

  it('uwagi: komentarz klienta i notatka dla kuriera', () => {
    const r = inpostBuyRecipientFromApi(zamowienieZOdbiorca({ comment: 'Proszę o szybką wysyłkę', dostawa: { courierNote: 'domofon 12' } }))
    expect(r.uwagi).toBe('Proszę o szybką wysyłkę\nDla kuriera: domofon 12')
    expect(inpostBuyRecipientFromApi(zamowienieZOdbiorca()).uwagi).toBeUndefined()
  })

  it('pole złego typu = UnreadableDataError z nazwą pola, bez wartości', () => {
    const e = (() => {
      try {
        inpostBuyRecipientFromApi(zamowienieZOdbiorca({ dostawa: { email: [PII_SENTINELS[1]] } }))
      } catch (x) {
        return x as Error
      }
    })()
    expect(e).toBeInstanceOf(UnreadableDataError)
    expect(e!.message).toContain('delivery.email')
    for (const p of PII_SENTINELS) expect(e!.message).not.toContain(p)
  })

  it('getOrderRecipient: GET /orders/{id}, brak zamówienia = TRWALY, zły numer bez żądania', async () => {
    const a = atrapaZamowien()
    a.sklep.set('TST0001', zamowienieZOdbiorca())
    const ad = adapterZ(a)
    expect((await ad.getOrderRecipient('TST0001')).dostawa!.email).toBe(ALIAS)
    await expect(ad.getOrderRecipient('BRAK01')).rejects.toMatchObject({ kind: 'TRWALY' })
    const ile = a.zapytania.length
    await expect(ad.getOrderRecipient('../x')).rejects.toBeInstanceOf(AdapterError)
    expect(a.zapytania).toHaveLength(ile)
    expect(new Set(a.metody)).toEqual(new Set(['GET']))
    expect(a.zapytania.map((u) => u.pathname)).toContain(`/inpsa/v1/organizations/${ORG}/orders/TST0001`)
  })

  it('e-mail zastępczy dochodzi bez zmiany do receiver.email etykiety paczkomatu (także przez zapisany rekord klienta)', () => {
    const r = inpostBuyRecipientFromApi(zamowienieZOdbiorca())
    const parcel = wyliczPrzesylkeInpost({ carrier: 'PACZKOMATY', gabaryt: 'INPOST_A', weightG: 500, weightComplete: true, paymentState: 'PAID', paymentMethod: 'BLIK', totalGross: 214, codAmountUncertain: null, pickupPoint: r.punktOdbioru!.kod }, ustawieniaInpost({}))
    const ust = { sendingMethod: 'dispatch_order' }
    // prosto z kanału
    const wprost = naOdbiorcePrzesylki(r)
    if (!wprost.ok) throw new Error(`braki: ${wprost.braki.join(',')}`)
    const b1 = buildShipmentPayload(parcel, { ...wprost.wartosc, kraj: r.dostawa!.kraj }, ust)
    expect((b1['receiver'] as Record<string, unknown>)['email']).toBe(ALIAS)
    expect((b1['custom_attributes'] as Record<string, unknown>)['target_point']).toBe('TST01M')
    // przez rekord klienta (zapis w bazie jest szyfrowany; tu tylko kształt rekordu w obie strony)
    const zBazy = odbiorcaZRekordu(parseRekord(JSON.parse(JSON.stringify(rekordZOdbiorcy(r)))))
    const przez = naOdbiorcePrzesylki(zBazy)
    if (!przez.ok) throw new Error(`braki: ${przez.braki.join(',')}`)
    const b2 = buildShipmentPayload(parcel, { ...przez.wartosc, kraj: zBazy.dostawa!.kraj }, ust)
    expect((b2['receiver'] as Record<string, unknown>)['email']).toBe(ALIAS)
  })
})

// ─── Oferty (dane fikcyjne) ─────────────────────────────────────────────────

let licznikOfert = 0
/** Element `GET /offers` w kształcie API; dane producenta (GPSR) to wartowniki PII, których adapter nie czyta. */
function ofertaSurowa(o: SeedOffer & { status?: string; unit?: string; ean?: string | null; productSku?: string | null; offer?: Record<string, unknown> }): Record<string, unknown> {
  licznikOfert++
  return {
    metadata: { validationErrors: [], rejectionReasons: [] },
    offer: {
      id: o.externalId,
      createdAt: new Date(Date.parse('2026-08-01T10:00:00Z') + licznikOfert * 1000).toISOString(),
      status: o.status ?? 'PUBLISHED',
      ...(o.sku !== null ? { externalId: o.sku } : {}),
      product: { name: o.name, brand: 'Marka testowa', categoryId: '0b7c3c1e-0000-4000-8000-0000000000c1', ...(o.productSku ? { sku: o.productSku } : {}), ...(o.ean ? { ean: o.ean } : {}) },
      ...(o.qty !== null ? { stock: { quantity: o.qty, unit: o.unit ?? 'UNIT' } } : {}),
      price: { grossPrice: { amount: 19.9, currency: 'PLN' }, finalPrice: { amount: 19.9, currency: 'PLN' }, taxRateInfo: 'X' },
      gpsr: { manufacturer: { name: PII_SENTINELS[0], email: PII_SENTINELS[1], phone: PII_SENTINELS[2], address: { street: PII_SENTINELS[3], building: '1', city: 'Testowo', postCode: '00-001', countryCode: 'PL' } } },
      ...o.offer,
    },
  }
}

const idOferty = (i: number) => `0b7c3c1e-0000-4000-8000-${String(i).padStart(12, '0')}`

describe('inpost-buy: lista ofert', () => {
  it('stronicowanie po 30: 65 ofert = 3 strony, kursor = offset, wszystkie statusy, sortowanie po dacie utworzenia', async () => {
    const a = atrapaZamowien()
    for (let i = 1; i <= 65; i++) a.oferty.set(idOferty(i), ofertaSurowa({ externalId: idOferty(i), sku: `SKU-${i}`, name: `Produkt testowy ${i}`, qty: i }))
    const ad = adapterZ(a)
    const p1 = await ad.listOffers(null)
    expect(p1.items).toHaveLength(30)
    expect(p1.nextCursor).toBe('30')
    const p2 = await ad.listOffers(p1.nextCursor)
    expect(p2.nextCursor).toBe('60')
    const p3 = await ad.listOffers(p2.nextCursor)
    expect(p3.items).toHaveLength(5)
    expect(p3.nextCursor).toBeNull()
    const wszystkie = [...p1.items, ...p2.items, ...p3.items]
    expect(new Set(wszystkie.map((o) => o.externalId)).size).toBe(65)
    expect(wszystkie[0]).toMatchObject({ externalId: idOferty(1), sku: 'SKU-1', qty: 1 })
    const q = a.zapytania.filter((u) => u.pathname.endsWith('/offers'))
    expect(q.map((u) => [u.searchParams.get('limit'), u.searchParams.get('offset')])).toEqual([
      ['30', '0'],
      ['30', '30'],
      ['30', '60'],
    ])
    expect(q[0]!.searchParams.getAll('sort')).toEqual(['createdAt', 'updatedAt'])
    expect(q[0]!.searchParams.getAll('offerStatus')).toEqual(['PENDING', 'REJECTED', 'PUBLISHED', 'CLOSED', 'SOLDOUT'])
    expect(new Set(a.metody)).toEqual(new Set(['GET']))
  })

  it('statusy: opublikowana, wyprzedana i w weryfikacji aktywne; odrzucona, zamknięta i nieznana nieaktywne', () => {
    const akt = (status: string, qty = 3) => inpostBuyOfferFromApi(ofertaSurowa({ externalId: idOferty(1), sku: 'S', name: 'N', qty, status }))
    expect(akt('PUBLISHED')).toMatchObject({ active: true, channelStatus: 'PUBLISHED', qty: 3 })
    expect(akt('SOLDOUT', 0)).toMatchObject({ active: true, channelStatus: 'SOLDOUT', qty: 0 })
    expect(akt('PENDING')).toMatchObject({ active: true, channelStatus: 'PENDING' })
    expect(akt('REJECTED')).toMatchObject({ active: false, channelStatus: 'REJECTED' })
    expect(akt('CLOSED')).toMatchObject({ active: false, channelStatus: 'CLOSED' })
    expect(akt('INNY')).toMatchObject({ active: false, channelStatus: 'INNY' })
  })

  it('SKU z externalId oferty, zapasowo z product.sku, bez obu = null; EAN i nazwa z produktu; bez PII', () => {
    const a = inpostBuyOfferFromApi(ofertaSurowa({ externalId: idOferty(2), sku: 'SKU-A', productSku: 'SKU-P', name: 'Produkt A', qty: 4, ean: '5901234123457' }))
    expect(a).toMatchObject({ externalId: idOferty(2), sku: 'SKU-A', ean: '5901234123457', name: 'Produkt A', qty: 4, priceGross: 19.9, currency: 'PLN' })
    expect(inpostBuyOfferFromApi(ofertaSurowa({ externalId: idOferty(3), sku: null, productSku: 'SKU-P', name: 'B', qty: 1 })).sku).toBe('SKU-P')
    const bez = inpostBuyOfferFromApi(ofertaSurowa({ externalId: idOferty(4), sku: null, name: 'C', qty: 1 }))
    expect(bez).toMatchObject({ sku: null, ean: null })
    for (const p of PII_SENTINELS) expect(JSON.stringify([a, bez])).not.toContain(p)
  })

  it('trwająca promocja z niższą ceną końcową = cena promocyjna do końca promocji; promocja przyszła = bez', () => {
    const promo = (status: string) =>
      inpostBuyOfferFromApi(
        ofertaSurowa({
          externalId: idOferty(5),
          sku: 'S',
          name: 'N',
          qty: 1,
          offer: {
            price: { grossPrice: { amount: 20, currency: 'PLN' }, promotionPrice: { amount: 15, currency: 'PLN' }, finalPrice: { amount: 15, currency: 'PLN' }, taxRateInfo: 'X' },
            promotion: { start: '2026-12-01T00:00:00Z', end: '2026-12-24T23:59:59Z', status, mode: 'FIXED_PRICE', value: 15, isVisible: true },
          },
        }),
      )
    expect(promo('ACTIVE')).toMatchObject({ priceGross: 20, promoPriceGross: 15, promoUntil: new Date('2026-12-24T23:59:59Z') })
    expect(promo('PENDING')).not.toHaveProperty('promoPriceGross')
  })

  it('jednostka stanu: z oferty (UNIT/PAIR/SET/OTHER), spoza enuma = null; lista zapamiętuje ją w adapterze', async () => {
    expect(inpostBuyJednostkaOferty(ofertaSurowa({ externalId: idOferty(6), sku: 'S', name: 'N', qty: 1, unit: 'SET' }))).toBe('SET')
    expect(inpostBuyJednostkaOferty(ofertaSurowa({ externalId: idOferty(6), sku: 'S', name: 'N', qty: 1, unit: 'KG' }))).toBeNull()
    expect(inpostBuyJednostkaOferty(ofertaSurowa({ externalId: idOferty(6), sku: 'S', name: 'N', qty: null }))).toBeNull()
    const a = atrapaZamowien()
    a.oferty.set(idOferty(7), ofertaSurowa({ externalId: idOferty(7), sku: 'S7', name: 'N', qty: 2, unit: 'PAIR' }))
    a.oferty.set(idOferty(8), ofertaSurowa({ externalId: idOferty(8), sku: 'S8', name: 'N', qty: 2 }))
    const ad = adapterZ(a)
    await ad.listOffers(null)
    expect(Object.fromEntries(ad.jednostkiOfert)).toEqual({ [idOferty(7)]: 'PAIR', [idOferty(8)]: 'UNIT' })
  })

  it('nieczytelny stan = oferta w unreadable, nigdy stan 0; element bez id = „?”; reszta strony przechodzi', async () => {
    const a = atrapaZamowien()
    a.oferty.set(idOferty(9), ofertaSurowa({ externalId: idOferty(9), sku: 'S9', name: 'N', qty: 2 }))
    const zla = ofertaSurowa({ externalId: idOferty(10), sku: 'S10', name: 'N', qty: 2 })
    ;((zla['offer'] as Record<string, unknown>)['stock'] as Record<string, unknown>)['quantity'] = 1.5
    a.oferty.set(idOferty(10), zla)
    const bezId = ofertaSurowa({ externalId: idOferty(11), sku: 'S11', name: 'N', qty: 2 })
    delete (bezId['offer'] as Record<string, unknown>)['id']
    a.oferty.set('bez-id', bezId)
    const p = await adapterZ(a).listOffers(null)
    expect(p.items.map((o) => o.externalId)).toEqual([idOferty(9)])
    expect(p.unreadable!.map((u) => u.externalId).sort()).toEqual(['?', idOferty(10)].sort())
  })

  it('zły kursor = błąd trwały bez żądania', async () => {
    const a = atrapaZamowien()
    const ad = adapterZ(a)
    await expect(ad.listOffers('abc')).rejects.toMatchObject({ kind: 'TRWALY' })
    await expect(ad.listOffers('-1')).rejects.toMatchObject({ kind: 'TRWALY' })
    expect(a.zapytania).toHaveLength(0)
  })
})

// ─── Suita kontraktowa ──────────────────────────────────────────────────────

const STAN_SUITY: Record<SeedOrder['state'], string> = { open: 'ACCEPTED', cancelled: 'REJECTED', fulfilled: 'ACCEPTED' }

/** Wspólna część uprzęży kontraktowej (odczyt) dla obu kluczy. */
function uprzazOdczytu(a: ReturnType<typeof atrapaZamowien>, adapter: ChannelAdapter): HarnessInstance {
  return {
    adapter,
    putOrder: (o) => {
      const r = surowe({
        id: o.externalId,
        status: STAN_SUITY[o.state],
        linie: Array.from({ length: o.qty }, () => linia(o.offer, 15)),
        paczki: o.state === 'fulfilled' ? ['SENT'] : [],
        updatedAt: o.modifiedAt.toISOString(),
      })
      r['createdAt'] = o.createdAt.toISOString()
      a.sklep.set(o.externalId, r)
    },
    corruptOrder: (id) => {
      ;(a.sklep.get(id)!['finalPrice'] as Record<string, unknown>)['amount'] = 'abc'
    },
    failNextList: (kind) => a.awaria(kind === 'PRZEJSCIOWY' ? 429 : 403), // 429 nie jest ponawiany w tej samej próbie
    corruptRecipient: (id) => {
      ;(a.sklep.get(id)!['delivery'] as Record<string, unknown>)['phoneNumber'] = { numer: PII_SENTINELS[2] }
    },
    putOffer: (o: SeedOffer) => a.oferty.set(o.externalId, ofertaSurowa(o)),
    corruptOffer: (id) => {
      ;((a.oferty.get(id)!['offer'] as Record<string, unknown>)['stock'] as Record<string, unknown>)['quantity'] = 'abc'
    },
    // wymiana Client ID i Client Secret na token (POST) niczego w kanale nie zapisuje: liczymy tylko żądania API
    requests: () => a.metody,
  }
}

runAdapterContract({
  name: 'inpost.buy.v1 (API w pamięci)',
  now: NOW,
  setup() {
    const a = atrapaZamowien()
    return uprzazOdczytu(a, adapterZ(a))
  },
})

// ─── Zapis stanów ofert (`inpost.buy.zapis.v1`, atrapa API w pamięci) ───────

function zapisZ(a: { fetch: FetchLike }, config: Record<string, unknown> = { zapisWlaczony: true }, now: () => Date = () => NOW): InpostBuyZapisAdapter {
  return defaultRegistry().create('inpost.buy.zapis.v1', {
    integration: ACC,
    rawConfig: { organizationId: ORG, clientId: CLIENT, ...config },
    rawSecrets: { [INPOST_BUY_SECRET]: SECRET },
    fetch: a.fetch,
    now,
    http: FAST,
  }) as InpostBuyZapisAdapter
}

runAdapterContract({
  name: 'inpost.buy.zapis.v1 (API w pamięci)',
  now: NOW,
  setup() {
    const a = atrapaZamowien()
    const adapter = zapisZ(a)
    // suita pisze stan oferty „10” bez jej wystawienia: jednostka jak po liście ofert
    adapter.jednostkiOfert.set('10', 'UNIT')
    return {
      ...uprzazOdczytu(a, adapter),
      absoluteStockWrite: true,
      injectWriteFailure: (f) => {
        if (f === 'PRZEJSCIOWY') a.zapisy.push({ status: 503 })
        else if (f === 'TRWALY') a.zapisy.push({ status: 400, body: { errorCode: 'VALIDATION_ERROR', errorMessage: 'zmyślony komunikat atrapy' } })
        else if (f === 'NIEJEDNOZNACZNY_WYKONANY') a.zapisy.push('SIEC_PO')
        else if (f === 'NIEJEDNOZNACZNY_NIEWYKONANY') a.zapisy.push('SIEC_PRZED')
      },
      writeDisabled: () => zapisZ(a, {}),
    }
  },
})

describe('inpost-buy: zapis stanów ofert', () => {
  const zOfertami = (n: number, unit = (i: number) => (i % 2 ? 'UNIT' : 'PAIR')) => {
    const a = atrapaZamowien()
    for (let i = 1; i <= n; i++) a.oferty.set(idOferty(i), ofertaSurowa({ externalId: idOferty(i), sku: `SKU-${i}`, name: `Produkt testowy ${i}`, qty: 1, unit: unit(i) }))
    return a
  }
  const pozycje = (n: number, od = 1) => Array.from({ length: n }, (_, k) => ({ offerExternalId: idOferty(od + k), qty: od + k }))
  /** adapter z jednostkami wszystkich ofert w mapie (jak po liście ofert), bez odczytu ofert */
  const zJednostkami = (a: ReturnType<typeof atrapaZamowien>, n: number) => {
    const ad = zapisZ(a)
    for (let i = 1; i <= n; i++) ad.jednostkiOfert.set(idOferty(i), 'UNIT')
    return ad
  }
  const odczytyOfert = (a: ReturnType<typeof atrapaZamowien>) => a.zapytania.filter((u) => /\/offers\/(?!stocks$|commands\/)[^/]+$/.test(u.pathname))
  const patchy = (a: ReturnType<typeof atrapaZamowien>) => a.metody.filter((m) => m === 'PATCH').length
  const odczytyKomend = (a: ReturnType<typeof atrapaZamowien>) => a.zapytania.filter((u) => u.pathname.includes('/offers/commands/'))

  it('65 ofert = 3 żądania PATCH po 30/30/5; jednostka z listy ofert, bez odczytu oferty; wszystkie SUCCESS = OK bez externalRef', async () => {
    const a = zOfertami(65)
    const ad = zapisZ(a)
    let c: string | null = null
    do c = (await ad.listOffers(c)).nextCursor
    while (c)
    const r = await ad.pushStock(pozycje(65), 'ref-65')
    expect(r).toEqual({ kind: 'OK', reference: 'ref-65' })
    expect(a.patche.map((p) => p.length)).toEqual([30, 30, 5])
    expect(a.patche[0]![0]).toEqual({ offerId: idOferty(1), stock: { quantity: 1, unit: 'UNIT' } })
    expect(a.stany.get(idOferty(2))).toEqual({ quantity: 2, unit: 'PAIR' })
    expect(a.stany.get(idOferty(65))).toEqual({ quantity: 65, unit: 'UNIT' })
    expect(odczytyOfert(a)).toHaveLength(0)
    expect(odczytyKomend(a)).toHaveLength(0)
  })

  it('jednostka dociągnięta z GET /offers/{id} i zapamiętana; brak jednostki i 404 oferty = TRWALY pozycji, reszta idzie', async () => {
    const a = atrapaZamowien()
    a.oferty.set(idOferty(1), ofertaSurowa({ externalId: idOferty(1), sku: 'S1', name: 'N', qty: 1, unit: 'SET' }))
    a.oferty.set(idOferty(2), ofertaSurowa({ externalId: idOferty(2), sku: 'S2', name: 'N', qty: null }))
    const ad = zapisZ(a)
    const r = await ad.pushStock(
      [1, 2, 3].map((i) => ({ offerExternalId: idOferty(i), qty: 4 })),
      'ref-j',
    )
    expect(r.kind).toBe('TRWALY')
    if (r.kind === 'OK') throw new Error('oczekiwany błąd')
    const f = Object.fromEntries((r.failedItems ?? []).map((x) => [x.offerExternalId, x]))
    expect(Object.keys(f).sort()).toEqual([idOferty(2), idOferty(3)])
    expect(f[idOferty(2)]).toMatchObject({ kind: 'TRWALY', message: expect.stringContaining('bez jednostki stanu') })
    expect(f[idOferty(2)]!.odstaw).toBeUndefined()
    expect(f[idOferty(3)]).toMatchObject({ kind: 'TRWALY', odstaw: true, message: expect.stringContaining('oferty nie ma') })
    expect(a.patche).toEqual([[{ offerId: idOferty(1), stock: { quantity: 4, unit: 'SET' } }]])
    expect(ad.jednostkiOfert.get(idOferty(1))).toBe('SET')
    const n = odczytyOfert(a).length
    expect(n).toBe(3)
    expect((await ad.pushStock([{ offerExternalId: idOferty(1), qty: 5 }], 'ref-j2')).kind).toBe('OK')
    expect(odczytyOfert(a)).toHaveLength(n) // jednostka z pamięci
  })

  const listyOfert = (a: ReturnType<typeof atrapaZamowien>) => a.zapytania.filter((u) => u.pathname.endsWith('/offers'))

  it('65 pozycji bez pamięci ofert = 3 GET listy + 3 PATCH, bez odczytu pojedynczych ofert', async () => {
    const a = zOfertami(65)
    expect(await zapisZ(a).pushStock(pozycje(65), 'ref-l')).toEqual({ kind: 'OK', reference: 'ref-l' })
    expect(listyOfert(a)).toHaveLength(3)
    expect(listyOfert(a).map((u) => u.searchParams.get('offset'))).toEqual(['0', '30', '60'])
    expect(listyOfert(a)[0]!.searchParams.getAll('offerStatus')).toEqual(['PENDING', 'REJECTED', 'PUBLISHED', 'CLOSED', 'SOLDOUT'])
    expect(patchy(a)).toBe(3)
    expect(odczytyOfert(a)).toHaveLength(0)
    expect(a.stany.get(idOferty(2))).toEqual({ quantity: 2, unit: 'PAIR' })
  })

  it('przejście listy kończy się, gdy znalazło brakujące, i następna paczka czyta dalej; do 5 brakujących = pojedyncze odczyty', async () => {
    const a = zOfertami(65)
    const ad = zapisZ(a)
    expect((await ad.pushStock(pozycje(10), 'r1')).kind).toBe('OK')
    expect(listyOfert(a).map((u) => u.searchParams.get('offset'))).toEqual(['0'])
    expect((await ad.pushStock(pozycje(10, 31), 'r2')).kind).toBe('OK')
    expect(listyOfert(a).map((u) => u.searchParams.get('offset'))).toEqual(['0', '30'])
    expect((await ad.pushStock(pozycje(3, 61), 'r3')).kind).toBe('OK')
    expect(listyOfert(a)).toHaveLength(2)
    expect(odczytyOfert(a)).toHaveLength(3)
    expect((await ad.pushStock(pozycje(40), 'r4')).kind).toBe('OK') // wszystko w pamięci
    expect(listyOfert(a)).toHaveLength(2)
    expect(odczytyOfert(a)).toHaveLength(3)
  })

  it('pełna lista w ciągu godziny nie jest czytana ponownie; oferty spoza listy = pojedynczy odczyt (404 = TRWALY z odstawieniem)', async () => {
    const a = zOfertami(10)
    const ad = zapisZ(a)
    const r = await ad.pushStock(pozycje(16), 'r1')
    expect(listyOfert(a)).toHaveLength(1) // 10 ofert na jednej stronie = koniec listy
    expect(odczytyOfert(a)).toHaveLength(6)
    if (r.kind === 'OK') throw new Error('oczekiwany błąd')
    expect(r.failedItems).toHaveLength(6)
    for (const f of r.failedItems!) expect(f).toMatchObject({ kind: 'TRWALY', odstaw: true })
    await ad.pushStock(pozycje(6, 11), 'r2')
    expect(listyOfert(a)).toHaveLength(1)
    expect(odczytyOfert(a)).toHaveLength(12)
  })

  it('błąd listy ofert: brakujące pozycje dostają ten błąd bez pojedynczych odczytów i bez PATCH', async () => {
    const a = zOfertami(10)
    a.ustawienia.bladListyOfert = 503
    const r = await zapisZ(a).pushStock(pozycje(10), 'r')
    expect(r.kind).toBe('PRZEJSCIOWY')
    if (r.kind === 'OK') throw new Error('oczekiwany błąd')
    expect(r.failedItems).toHaveLength(10)
    expect(odczytyOfert(a)).toHaveLength(0)
    expect(patchy(a)).toBe(0)
  })

  it('błąd przejściowy odczytu jednostki przerywa dalsze odczyty: pozostałe pozycje ten sam błąd, bez PATCH', async () => {
    const a = zOfertami(3)
    a.ustawienia.bladOdczytuOferty = 503
    const r = await zapisZ(a).pushStock(pozycje(3), 'ref-p')
    expect(r.kind).toBe('PRZEJSCIOWY')
    if (r.kind === 'OK') throw new Error('oczekiwany błąd')
    expect(r.failedItems).toHaveLength(3)
    for (const f of r.failedItems ?? []) expect(f).toMatchObject({ kind: 'PRZEJSCIOWY', message: expect.stringContaining('odczyt jednostki stanu') })
    expect(new Set(odczytyOfert(a).map((u) => u.pathname.split('/').pop()))).toEqual(new Set([idOferty(1)]))
    expect(patchy(a)).toBe(0)
  })

  it('429 w drugiej paczce: paczka 1 zapisana, 2 i 3 PRZEJSCIOWY z czasem ponowienia, trzecia nie wychodzi', async () => {
    const a = atrapaZamowien()
    a.zapisy.push(null, { status: 429, headers: { 'retry-after': '30' } })
    const r = await zJednostkami(a, 65).pushStock(pozycje(65), 'ref-429')
    expect(r).toMatchObject({ kind: 'PRZEJSCIOWY', retryAfterMs: 30_000 })
    if (r.kind === 'OK') throw new Error('oczekiwany błąd')
    expect(r.failedItems).toHaveLength(35)
    expect(r.failedItems!.map((f) => f.offerExternalId)).toEqual(pozycje(35, 31).map((p) => p.offerExternalId))
    for (const f of r.failedItems!) expect(f).toMatchObject({ kind: 'PRZEJSCIOWY', retryAfterMs: 30_000 })
    expect(r).not.toHaveProperty('errorClass')
    expect(patchy(a)).toBe(2)
    expect(a.stany.get(idOferty(30))).toEqual({ quantity: 30, unit: 'UNIT' })
    expect(a.stany.has(idOferty(31))).toBe(false)
  })

  it('400 całej paczki przez jedną ofertę: podział na połowy, 29 zapisanych, TRWALY tylko zła oferta z treścią błędu InPost', async () => {
    const a = atrapaZamowien()
    a.ustawienia.zleOferty.add(idOferty(17))
    const r = await zJednostkami(a, 30).pushStock(pozycje(30), 'ref-400')
    expect(r.kind).toBe('TRWALY')
    if (r.kind === 'OK') throw new Error('oczekiwany błąd')
    expect(r.failedItems).toEqual([{ offerExternalId: idOferty(17), kind: 'TRWALY', message: 'stany InPost Buy (1 ofert): HTTP 400, InPost: „VALIDATION_ERROR: zmyślony komunikat atrapy”' }])
    expect(patchy(a)).toBe(11) // 1 + 10 dodatkowych (30 → 15 → 8 → 4 → 2 → 1)
    expect(a.stany.size).toBe(29)
    expect(a.stany.has(idOferty(17))).toBe(false)
  })

  it('400 jednorazowe: połowy przechodzą; pozostałe paczki idą', async () => {
    const a = atrapaZamowien()
    a.zapisy.push({ status: 400, body: { errorCode: 'VALIDATION_ERROR', errorMessage: 'zmyślony komunikat atrapy' } })
    expect(await zJednostkami(a, 65).pushStock(pozycje(65), 'ref-400')).toEqual({ kind: 'OK', reference: 'ref-400' })
    expect(a.patche.map((p) => p.length)).toEqual([15, 15, 30, 5])
  })

  it('podział ma limit dodatkowych zapisów: dwie złe oferty w paczce = ponad limit część TRWALY w całości, bez pętli', async () => {
    const a = atrapaZamowien()
    a.ustawienia.zleOferty.add(idOferty(1)).add(idOferty(30))
    const r = await zJednostkami(a, 30).pushStock(pozycje(30), 'ref-2')
    if (r.kind === 'OK') throw new Error('oczekiwany błąd')
    expect(patchy(a)).toBe(1 + INPOST_BUY_DODATKOWE_ZAPISY)
    const zle = new Set(r.failedItems!.map((f) => f.offerExternalId))
    expect(zle.has(idOferty(1)) && zle.has(idOferty(30))).toBe(true)
    for (const f of r.failedItems!) expect(f.kind).toBe('TRWALY')
    expect(r.failedItems!.some((f) => f.message.includes('limit dodatkowych zapisów'))).toBe(true)
    expect(a.stany.size + zle.size).toBe(30)
  })

  it('oferta zamknięta albo odrzucona w kanale: TRWALY z odstawieniem, bez wysyłania; reszta idzie', async () => {
    const a = zOfertami(8)
    a.oferty.set(idOferty(3), ofertaSurowa({ externalId: idOferty(3), sku: 'S3', name: 'N', qty: 1, status: 'CLOSED' }))
    a.oferty.set(idOferty(4), ofertaSurowa({ externalId: idOferty(4), sku: 'S4', name: 'N', qty: 1, status: 'REJECTED' }))
    const ad = zapisZ(a)
    const r = await ad.pushStock(pozycje(8), 'ref-z')
    if (r.kind === 'OK') throw new Error('oczekiwany błąd')
    expect(r.kind).toBe('TRWALY')
    expect(r.failedItems!.map((f) => [f.offerExternalId, f.kind, f.odstaw])).toEqual([
      [idOferty(3), 'TRWALY', true],
      [idOferty(4), 'TRWALY', true],
    ])
    expect(r.failedItems![0]!.message).toContain('zamknięta')
    expect(r.failedItems![1]!.message).toContain('odrzucona')
    expect(a.patche.flat().map((x) => x.offerId)).not.toContain(idOferty(3))
    expect(a.patche.flat()).toHaveLength(6)
    // ten sam status z pojedynczego odczytu oferty (do 5 brakujących)
    const b = zOfertami(2)
    b.oferty.set(idOferty(2), ofertaSurowa({ externalId: idOferty(2), sku: 'S2', name: 'N', qty: 1, status: 'CLOSED' }))
    const r2 = await zapisZ(b).pushStock(pozycje(2), 'ref-z2')
    expect(r2.kind !== 'OK' && r2.failedItems).toEqual([expect.objectContaining({ offerExternalId: idOferty(2), odstaw: true })])
    expect(odczytyOfert(b)).toHaveLength(2)
    expect(b.patche.flat()).toHaveLength(1)
  })

  it('zapamiętane zamknięcie oferty wygasa: świeże odmawia bez odczytu, po 10 min oferta czytana ponownie i wznowiona dostaje stan', async () => {
    const a = zOfertami(2)
    a.oferty.set(idOferty(2), ofertaSurowa({ externalId: idOferty(2), sku: 'S2', name: 'N', qty: 1, status: 'CLOSED' }))
    let zegar = NOW
    const ad = zapisZ(a, { zapisWlaczony: true }, () => zegar)
    const r1 = await ad.pushStock(pozycje(2), 'ref-w1')
    expect(r1.kind !== 'OK' && r1.failedItems).toEqual([expect.objectContaining({ offerExternalId: idOferty(2), odstaw: true })])
    expect(r1.kind !== 'OK' && r1.failedItems![0]!.message).toContain('Wypchnij teraz')
    const odczyty = odczytyOfert(a).length
    // sprzedawca wznawia ofertę w portalu; świeży wpis w pamięci jeszcze odmawia, bez nowego odczytu
    a.oferty.set(idOferty(2), ofertaSurowa({ externalId: idOferty(2), sku: 'S2', name: 'N', qty: 1, status: 'PUBLISHED' }))
    zegar = new Date(NOW.getTime() + 9 * 60_000)
    const r2 = await ad.pushStock(pozycje(1, 2), 'ref-w2')
    expect(r2.kind).toBe('TRWALY')
    expect(odczytyOfert(a)).toHaveLength(odczyty)
    // po terminie ważności wpisu: jeden odczyt oferty i stan idzie
    zegar = new Date(NOW.getTime() + 10 * 60_000)
    const r3 = await ad.pushStock(pozycje(1, 2), 'ref-w3')
    expect(r3.kind).toBe('OK')
    expect(odczytyOfert(a)).toHaveLength(odczyty + 1)
    expect(a.stany.get(idOferty(2))).toBeDefined()
  })

  it('401 po odnowieniu tokenu = TRWALY z klasą uwierzytelnienia, dalsze paczki bez wysyłania', async () => {
    const a = atrapaZamowien()
    a.zapisy.push({ status: 401 }, { status: 401 })
    const r = await zJednostkami(a, 35).pushStock(pozycje(35), 'ref-401')
    expect(r).toMatchObject({ kind: 'TRWALY', errorClass: 'UWIERZYTELNIENIE' })
    expect(patchy(a)).toBe(2) // jedno ponowienie z nowym tokenem, druga paczka nie wychodzi
  })

  it('wynik PATCH z identyfikatorem oferty wielkimi literami jest dopasowany do pozycji', async () => {
    const a = atrapaZamowien()
    a.zapisy.push({ status: 200, body: [{ offerId: idOferty(1).toUpperCase(), commandId: 'c0ffee00-0000-4000-8000-00000000abcd', status: 'SUCCESS' }] })
    expect(await zJednostkami(a, 1).pushStock(pozycje(1), 'ref-wielkie')).toEqual({ kind: 'OK', reference: 'ref-wielkie' })
  })

  it('odrzucony Client Secret (token 401) przy ofertach w pamięci = TRWALY z klasą uwierzytelnienia, 0 PATCH, 1 POST tokenu na wywołanie', async () => {
    const a = atrapaZamowien()
    a.ustawienia.tokenStatus = 401
    const ad = zJednostkami(a, 35)
    for (const n of [1, 2]) {
      const r = await ad.pushStock(pozycje(35), `ref-sekret-${n}`)
      expect(r).toMatchObject({ kind: 'TRWALY', errorClass: 'UWIERZYTELNIENIE' })
      if (r.kind === 'OK') throw new Error('oczekiwany błąd')
      expect(r.failedItems).toHaveLength(35)
      expect(r.failedItems!.every((f) => f.kind === 'TRWALY')).toBe(true)
      expect(r.message).not.toContain('brak odpowiedzi')
      expect(a.tokeny()).toBe(n)
    }
    expect(patchy(a)).toBe(0)
  })

  it('odrzucony Client Secret (token 401) przy brakujących jednostkach = TRWALY z klasą uwierzytelnienia, 0 PATCH, 1 POST tokenu', async () => {
    const a = zOfertami(5)
    a.ustawienia.tokenStatus = 401
    const ad = zapisZ(a)
    // część pozycji z jednostką w pamięci konta, reszta do pojedynczego odczytu
    ad.jednostkiOfert.set(idOferty(1), 'UNIT')
    ad.jednostkiOfert.set(idOferty(2), 'UNIT')
    const r = await ad.pushStock(pozycje(5), 'ref-sekret-j')
    expect(r).toMatchObject({ kind: 'TRWALY', errorClass: 'UWIERZYTELNIENIE' })
    if (r.kind === 'OK') throw new Error('oczekiwany błąd')
    expect(r.failedItems).toHaveLength(5)
    expect(r.failedItems!.every((f) => f.kind === 'TRWALY' && !f.odstaw)).toBe(true)
    expect(a.tokeny()).toBe(1)
    expect(patchy(a)).toBe(0)
    // ścieżka przez listę ofert (brakujących więcej niż pojedynczych odczytów)
    const b = zOfertami(12)
    b.ustawienia.tokenStatus = 401
    const r2 = await zapisZ(b).pushStock(pozycje(12), 'ref-sekret-l')
    expect(r2).toMatchObject({ kind: 'TRWALY', errorClass: 'UWIERZYTELNIENIE' })
    expect(b.tokeny()).toBe(1)
    expect(patchy(b)).toBe(0)
  })

  it('400 z adresu tokenu (invalid_client) = klasa uwierzytelnienia w zapisie i w odczycie', async () => {
    const a = atrapaZamowien()
    a.ustawienia.tokenStatus = 400
    const r = await zJednostkami(a, 3).pushStock(pozycje(3), 'ref-400')
    expect(r).toMatchObject({ kind: 'TRWALY', errorClass: 'UWIERZYTELNIENIE' })
    expect(patchy(a)).toBe(0)
    const e = await adapterZ(a).getOrder('ABC1234').catch((x: unknown) => x)
    expect(e).toBeInstanceOf(AdapterError)
    expect(e).toMatchObject({ kind: 'TRWALY', errorClass: 'UWIERZYTELNIENIE' })
  })

  it('200 z adresu tokenu bez access_token przy zapisie = PRZEJSCIOWY bez klasy uwierzytelnienia, 0 PATCH', async () => {
    const a = atrapaZamowien()
    a.ustawienia.tokenBezDostepu = true
    const r = await zJednostkami(a, 35).pushStock(pozycje(35), 'ref-bez-tokenu')
    expect(r).toMatchObject({ kind: 'PRZEJSCIOWY' })
    if (r.kind === 'OK') throw new Error('oczekiwany błąd')
    expect(r.errorClass).toBeUndefined()
    expect(r.failedItems!.every((f) => f.kind === 'PRZEJSCIOWY')).toBe(true)
    expect(patchy(a)).toBe(0)
  })

  it('400 z API (nie z adresu tokenu) nie jest klasą uwierzytelnienia', async () => {
    const a = atrapaZamowien()
    a.awaria(400)
    const e = await adapterZ(a).getOrder('ABC1234').catch((x: unknown) => x)
    expect(e).toBeInstanceOf(AdapterError)
    expect((e as AdapterError).errorClass).toBeUndefined()
  })

  it('5xx i zerwane połączenie (przed i po wykonaniu) = PRZEJSCIOWY; ponowienie tym samym stanem = OK', async () => {
    const a = atrapaZamowien()
    const ad = zJednostkami(a, 1)
    const it1 = [{ offerExternalId: idOferty(1), qty: 7 }]
    a.zapisy.push({ status: 503 })
    expect((await ad.pushStock(it1, 'r')).kind).toBe('PRZEJSCIOWY')
    a.zapisy.push('SIEC_PRZED')
    expect((await ad.pushStock(it1, 'r')).kind).toBe('PRZEJSCIOWY')
    expect(a.stany.has(idOferty(1))).toBe(false)
    a.zapisy.push('SIEC_PO')
    expect((await ad.pushStock(it1, 'r')).kind).toBe('PRZEJSCIOWY')
    expect(a.stany.get(idOferty(1))).toEqual({ quantity: 7, unit: 'UNIT' })
    expect(await ad.pushStock(it1, 'r')).toEqual({ kind: 'OK', reference: 'r' })
    a.zapisy.push({ status: 200, body: { nie: 'lista' } })
    expect((await ad.pushStock(it1, 'r')).kind).toBe('PRZEJSCIOWY')
  })

  it('komendy: SUCCESS = zapisane, PENDING = externalRef z listą komend, FAILURE = TRWALY z treścią komendy', async () => {
    const a = atrapaZamowien()
    a.ustawienia.wynikKomendy = (id) => (id === idOferty(1) ? 'SUCCESS' : id === idOferty(2) ? 'PENDING' : 'FAILURE')
    const r = await zJednostkami(a, 3).pushStock(pozycje(3), 'ref-k')
    expect(r.kind).toBe('TRWALY')
    if (r.kind === 'OK') throw new Error('oczekiwany błąd')
    expect(r.failedItems).toEqual([{ offerExternalId: idOferty(3), kind: 'TRWALY', message: 'InPost odrzucił stan oferty: oferta zamknięta' }])
    expect(r.externalRef).toBe(`IPB:${idOferty(2).replace(/-/g, '')}:${inpostBuyKomendyZRef(r.externalRef!)[0]!.replace(/-/g, '')}`)
    const [komenda] = inpostBuyKomendyZRef(r.externalRef!)
    expect(a.komendy.get(komenda!)).toMatchObject({ status: 'PENDING', offerId: idOferty(2) })
    // same PENDING = OK z listą komend (wzór importu stanów), kolejność jak w paczce
    const b = atrapaZamowien()
    b.ustawienia.wynikKomendy = () => 'PENDING'
    const ok = await zJednostkami(b, 2).pushStock(pozycje(2), 'ref-p')
    expect(ok).toMatchObject({ kind: 'OK', externalRef: expect.stringMatching(/^IPB:[0-9a-f]{32}:[0-9a-f]{32}\.[0-9a-f]{32}:[0-9a-f]{32}$/) })
    const ids = inpostBuyKomendyZRef((ok as { externalRef: string }).externalRef)
    expect(ids.map((id) => b.komendy.get(id)!.offerId)).toEqual([idOferty(1), idOferty(2)])
  })

  it('ponad 30 komend w toku: 30 par oferta:komenda w externalRef (krótszym niż 2000 znaków), nadmiar PRZEJSCIOWY do ponowienia', async () => {
    const a = atrapaZamowien()
    a.ustawienia.wynikKomendy = () => 'PENDING'
    const r = await zJednostkami(a, 60).pushStock(pozycje(60), 'ref-60')
    expect(r.kind).toBe('PRZEJSCIOWY')
    if (r.kind === 'OK') throw new Error('oczekiwany błąd')
    expect(r.failedItems!.map((f) => f.offerExternalId)).toEqual(pozycje(30, 31).map((p) => p.offerExternalId))
    expect(inpostBuyKomendyZRef(r.externalRef!)).toHaveLength(INPOST_BUY_MAKS_KOMEND_W_REF)
    expect(r.externalRef!.length).toBeLessThan(2000)
  })

  it('odrzucone komendy: treść czytana najwyżej dla 5 na paczkę, reszta z komunikatem bez szczegółu', async () => {
    const a = atrapaZamowien()
    a.ustawienia.wynikKomendy = () => 'FAILURE'
    const r = await zJednostkami(a, 7).pushStock(pozycje(7), 'ref-f')
    if (r.kind === 'OK') throw new Error('oczekiwany błąd')
    expect(r.failedItems!.map((f) => f.message)).toEqual([...Array(5).fill('InPost odrzucił stan oferty: oferta zamknięta'), 'InPost odrzucił stan oferty', 'InPost odrzucił stan oferty'])
    expect(odczytyKomend(a)).toHaveLength(5)
  })

  it('getStockImportStatus: w toku (1 żądanie), gotowe z odrzuconymi, 401/403, nieznana komenda, zły identyfikator', async () => {
    const a = atrapaZamowien()
    a.ustawienia.wynikKomendy = () => 'PENDING'
    const ad = zJednostkami(a, 3)
    const r = await ad.pushStock(pozycje(3), 'ref-s')
    const ref = (r as { externalRef: string }).externalRef
    const ids = inpostBuyKomendyZRef(ref)
    expect(await ad.getStockImportStatus(ref)).toEqual({ state: 'W_TOKU' })
    expect(odczytyKomend(a)).toHaveLength(1)
    a.komendy.get(ids[0]!)!.status = 'SUCCESS'
    a.komendy.get(ids[1]!)!.status = 'SUCCESS'
    Object.assign(a.komendy.get(ids[2]!)!, { status: 'FAILURE', errors: [{ elementId: idOferty(3), message: 'oferta zamknięta' }, { elementId: ids[2], message: 'x' }] })
    expect(await ad.getStockImportStatus(ref)).toEqual({ state: 'GOTOWE', przyjete: 2, odrzucone: 1, kodyOdrzuconych: [idOferty(3)] })
    // wynik czyta też konto z wyłączonym zapisem (sam odczyt)
    expect(await zapisZ(a, {}).getStockImportStatus(ref)).toMatchObject({ state: 'GOTOWE', odrzucone: 1 })
    // zakończone komendy w pamięci konta: ponowne sprawdzenie bez żądań
    const przed = odczytyKomend(a).length
    expect(await ad.getStockImportStatus(ref)).toMatchObject({ state: 'GOTOWE', przyjete: 2, odrzucone: 1 })
    expect(odczytyKomend(a)).toHaveLength(przed)
    // 401/403/404 (nowa instancja bez pamięci komend)
    a.komendy.get(ids[0]!)!.http = 401
    expect(await zapisZ(a).getStockImportStatus(ref)).toMatchObject({ state: 'NIEDOSTEPNY', powod: 'KLUCZ' })
    a.komendy.get(ids[0]!)!.http = 403
    expect(await zapisZ(a).getStockImportStatus(ref)).toMatchObject({ state: 'NIEDOSTEPNY', powod: 'BRAK_DOSTEPU' })
    a.komendy.delete(ids[0]!)
    expect(await zapisZ(a).getStockImportStatus(ref)).toMatchObject({ state: 'NIEDOSTEPNY', powod: 'WYGASL', message: expect.stringContaining('24 h') })
    const n = a.zapytania.length
    for (const zly of ['', 'IPB:', 'IPB:abc', `X:${'0'.repeat(32)}`, `IPB:${Array(56).fill('a'.repeat(32)).join('.')}`, `IPB:a:b:${'0'.repeat(32)}`, `IPB:a/b:${'0'.repeat(32)}`, `IPB:${'0'.repeat(32)}:abc`]) {
      expect(() => inpostBuyKomendyZRef(zly)).toThrow(AdapterError)
      await expect(ad.getStockImportStatus(zly)).rejects.toMatchObject({ kind: 'TRWALY' })
    }
    expect(a.zapytania).toHaveLength(n)
  })

  it('getStockImportStatus: najpierw ostatnia komenda, zakończone nie są czytane ponownie; kody odrzuconych = oferty z par', async () => {
    const a = atrapaZamowien()
    a.ustawienia.wynikKomendy = () => 'PENDING'
    const ad = zJednostkami(a, 3)
    const ref = (await ad.pushStock(pozycje(3), 'ref-o') as { externalRef: string }).externalRef
    const ids = inpostBuyKomendyZRef(ref)
    a.komendy.get(ids[0]!)!.status = 'SUCCESS'
    expect(await ad.getStockImportStatus(ref)).toEqual({ state: 'W_TOKU' })
    expect(odczytyKomend(a).map((u) => u.pathname.split('/').pop())).toEqual([ids[2]]) // ostatnia w toku = 1 żądanie
    a.komendy.get(ids[2]!)!.status = 'SUCCESS'
    expect(await ad.getStockImportStatus(ref)).toEqual({ state: 'W_TOKU' })
    expect(odczytyKomend(a).map((u) => u.pathname.split('/').pop())).toEqual([ids[2], ids[2], ids[0], ids[1]])
    // komenda odrzucona bez `errors`: kod = oferta z pary, nie element treści
    a.komendy.get(ids[1]!)!.status = 'FAILURE'
    expect(await ad.getStockImportStatus(ref)).toEqual({ state: 'GOTOWE', przyjete: 2, odrzucone: 1, kodyOdrzuconych: [idOferty(2)] })
    expect(odczytyKomend(a)).toHaveLength(5) // tylko komenda dotąd w toku
    // starszy zapis (same komendy): czytany, bez kodów ofert
    const stary = `IPB:${ids.map((x) => x.replace(/-/g, '')).join('.')}`
    expect(await zapisZ(a).getStockImportStatus(stary)).toEqual({ state: 'GOTOWE', przyjete: 2, odrzucone: 1, kodyOdrzuconych: [] })
  })

  it('zapis wyłączony (brak albo false): TRWALY z jasnym powodem, zero żądań', async () => {
    for (const config of [{}, { zapisWlaczony: false }]) {
      const a = atrapaZamowien()
      const ad = zapisZ(a, config)
      ad.jednostkiOfert.set(idOferty(1), 'UNIT')
      expect(await ad.pushStock([{ offerExternalId: idOferty(1), qty: 1 }], 'w')).toEqual({ kind: 'TRWALY', reference: 'w', message: ZAPIS_WYLACZONY })
      expect(a.zapytania).toHaveLength(0)
    }
  })

  it('złe pozycje (ilość ujemna, ułamkowa, ponad 999999, zły identyfikator) = TRWALY pozycji bez żądania; 0 i 999999 idą', async () => {
    const a = atrapaZamowien()
    const ad = zJednostkami(a, 2)
    const zle = [
      { offerExternalId: idOferty(1), qty: -1 },
      { offerExternalId: idOferty(1), qty: 1.5 },
      { offerExternalId: idOferty(1), qty: INPOST_BUY_MAKS_STAN + 1 },
      { offerExternalId: idOferty(1), qty: Number.NaN },
      { offerExternalId: '../x', qty: 1 },
      { offerExternalId: '', qty: 1 },
    ]
    const r = await ad.pushStock(zle, 'z')
    expect(r.kind).toBe('TRWALY')
    if (r.kind === 'OK') throw new Error('oczekiwany błąd')
    expect(r.failedItems).toHaveLength(6)
    expect(r.failedItems!.at(-1)!.offerExternalId).toBe('?')
    expect(a.zapytania).toHaveLength(0)
    expect(await ad.pushStock([{ offerExternalId: idOferty(1), qty: 0 }, { offerExternalId: idOferty(2), qty: INPOST_BUY_MAKS_STAN }], 'z2')).toEqual({ kind: 'OK', reference: 'z2' })
    expect(a.patche).toEqual([[{ offerId: idOferty(1), stock: { quantity: 0, unit: 'UNIT' } }, { offerId: idOferty(2), stock: { quantity: INPOST_BUY_MAKS_STAN, unit: 'UNIT' } }]])
  })

  it('klient zapisu: tylko PATCH /offers/stocks; inna ścieżka albo metoda = ReadOnlyViolation bez żądania', async () => {
    const a = atrapaZamowien()
    const zapis = new InpostBuyZapis(new InpostBuySesja({ srodowisko: 'prod', organizationId: ORG, clientId: CLIENT, clientSecret: SECRET }, a.fetch, 0, { attempts: 1, baseDelayMs: 0 }))
    const body = [{ offerId: idOferty(1), stock: { quantity: 1, unit: 'UNIT' } }]
    for (const path of ['/offers', '/offers/batch', `/offers/${idOferty(1)}`, '/offers/stocks/../batch', '/offers/stocks?x=1', '/orders']) {
      await expect(zapis.patch(path, body)).rejects.toBeInstanceOf(ReadOnlyViolation)
    }
    for (const method of ['POST', 'PUT', 'DELETE', 'GET']) await expect(zapis.patch('/offers/stocks', body, { method })).rejects.toBeInstanceOf(ReadOnlyViolation)
    expect(a.zapytania).toHaveLength(0)
    expect(await zapis.patch('/offers/stocks', body)).toMatchObject({ status: 200 })
    expect(a.metody).toEqual(['PATCH'])
  })
})

describe('inpost-buy: wspólny stan konta w procesie', () => {
  afterEach(() => inpostBuyWyczyscStanyKont())
  // bez `minIntervalMs` od hosta (jak produkcja) = stan wspólny; odstęp z limitu manifestu, tu bardzo krótki
  const SZYBKI = { ...INPOST_BUY_ZAPIS_MANIFEST, rateLimit: { requestsPerMinute: 6_000_000, maxConcurrent: 1, minPollIntervalMs: 60_000 } }
  const reset = Math.floor(NOW.getTime() / 1000) + 600
  function atrapaLimitu() {
    let tokeny = 0
    const zadania: string[] = []
    const fetch: FetchLike = async (url, init) => {
      if (url === INPOST_BUY_SRODOWISKA.prod.token) return Response.json({ access_token: `tok-${++tokeny}`, expires_in: 599 })
      zadania.push(init?.method ?? 'GET')
      const body = JSON.parse(String(init?.body)) as { offerId: string }[]
      // każda odpowiedź wyczerpuje okno limitu konta na 10 minut
      return Response.json(
        body.map((x, i) => ({ offerId: x.offerId, commandId: `c0ffee00-0000-4000-8000-${String(i + 1).padStart(12, '0')}`, status: 'SUCCESS' })),
        { headers: { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': String(reset) } },
      )
    }
    return { fetch, zadania, tokeny: () => tokeny }
  }
  const zapisFirmy = (fetch: FetchLike, firma: string) =>
    new InpostBuyZapisAdapter(SZYBKI, {
      integration: { ...ACC, organizationId: firma },
      config: { organizationId: ORG, clientId: CLIENT, zapisWlaczony: true },
      secrets: { [INPOST_BUY_SECRET]: SECRET },
      fetch,
      now: () => NOW,
      http: { retry: { attempts: 1, baseDelayMs: 0 } },
    })
  const it1 = [{ offerExternalId: idOferty(1), qty: 3 }]

  it('instancje jednej firmy dzielą token, okno limitu i pamięć ofert; druga firma z tym samym kontem InPost ma własny stan', async () => {
    const a = atrapaLimitu()
    const a1 = zapisFirmy(a.fetch, 'firma-a')
    a1.jednostkiOfert.set(idOferty(1), 'UNIT')
    expect((await a1.pushStock(it1, 'r1')).kind).toBe('OK')
    expect([a.tokeny(), a.zadania.length]).toEqual([1, 1])

    const a2 = zapisFirmy(a.fetch, 'firma-a')
    expect(a2.jednostkiOfert.get(idOferty(1))).toBe('UNIT')
    const r2 = await a2.pushStock(it1, 'r2')
    expect(r2).toMatchObject({ kind: 'PRZEJSCIOWY', retryAfterMs: 600_000 })
    expect(r2.kind !== 'OK' && r2.message).toContain('nic nie wysłano')
    expect([a.tokeny(), a.zadania.length]).toEqual([1, 1]) // bez nowego tokenu i bez wysyłania

    const b = zapisFirmy(a.fetch, 'firma-b')
    expect(b.jednostkiOfert.get(idOferty(1))).toBeUndefined()
    b.jednostkiOfert.set(idOferty(1), 'UNIT')
    expect((await b.pushStock(it1, 'r3')).kind).toBe('OK')
    expect([a.tokeny(), a.zadania.length]).toEqual([2, 2])
  })

  it('host strojący odstęp (testy) = własny stan instancji, bez wspólnej pamięci', async () => {
    const a = atrapaLimitu()
    const x = zapisZ(a)
    x.jednostkiOfert.set(idOferty(1), 'UNIT')
    expect(zapisZ(a).jednostkiOfert.get(idOferty(1))).toBeUndefined()
  })
})
