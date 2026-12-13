// Klient PayU: wyłącznie atrapy HTTP (podmieniony fetch), żadnych prawdziwych kluczy. Kształty odpowiedzi z dokumentacji
// PayU (opis w nagłówku payu.ts).
import { createHash } from 'node:crypto'
import { beforeEach, describe, expect, it } from 'vitest'
import {
  adresBramki,
  ipDlaPayu,
  konfiguracjaKompletna,
  kwotaZPayu,
  PAYU_PROD,
  PAYU_SANDBOX,
  parsujNaglowekPodpisu,
  porownajCzasStaly,
  sprawdzPolaczeniePayu,
  tokenPayu,
  utworzZamowieniePayu,
  weryfikujPodpisPayu,
  wyczyscPamiecTokenu,
  zamowieniePayu,
  type KonfiguracjaPayu,
  type ZamowienieDoPayu,
} from './payu'

const K: KonfiguracjaPayu = { posId: '300746', secondKey: 'drugi_klucz_testowy', clientId: '300746', clientSecret: 'sekret_testowy', sandbox: true, waznoscDni: 14 }
const ORDER_ID = 'WZHF5FFDRJ140731GUEST000P01'
const EXT = 'KP0123456789ABCDEF01234567'

type Wywolanie = { url: string; init: RequestInit | undefined }

function atrapa(odp: (url: string, init: RequestInit | undefined, n: number) => Response | Promise<Response>) {
  const wywolania: Wywolanie[] = []
  const f = (async (url: string | URL | Request, init?: RequestInit) => {
    wywolania.push({ url: String(url), init })
    return odp(String(url), init, wywolania.length)
  }) as typeof fetch
  return { f, wywolania }
}

const tokenOk = () => Response.json({ access_token: 'tok-testowy', token_type: 'bearer', expires_in: 43199, grant_type: 'client_credentials' })
const zamowienieOk = () =>
  new Response(JSON.stringify({ status: { statusCode: 'SUCCESS' }, redirectUri: 'https://merch-prod.snd.payu.com/pay/?orderId=X', orderId: ORDER_ID, extOrderId: EXT }), {
    status: 302,
    headers: { 'content-type': 'application/json', location: 'https://merch-prod.snd.payu.com/pay/?orderId=X' },
  })

const zam = (extra: Partial<ZamowienieDoPayu> = {}): ZamowienieDoPayu => ({
  extOrderId: EXT,
  kwotaGr: 1350,
  waluta: 'PLN',
  opis: 'Zamówienie 123, Dopłata do wysyłki, Sklep testowy',
  opisWidoczny: 'Zamówienie 123',
  pozycja: 'Dopłata do wysyłki',
  notifyUrl: 'https://panel.example.com/api/platnosci/payu/notify',
  continueUrl: 'https://panel.example.com/zaplac/abc?powrot=1',
  customerIp: '203.0.113.5',
  ...extra,
})

const cicho = { log: () => undefined }

beforeEach(() => wyczyscPamiecTokenu())

describe('tokenPayu', () => {
  it('client_credentials form-urlencoded na sandbox, drugi token z pamięci', async () => {
    const { f, wywolania } = atrapa(() => tokenOk())
    expect(await tokenPayu(K, { fetch: f, firma: 'org_a', ...cicho })).toBe('tok-testowy')
    expect(await tokenPayu(K, { fetch: f, firma: 'org_a', ...cicho })).toBe('tok-testowy')
    expect(wywolania).toHaveLength(1)
    const w = wywolania[0]!
    expect(w.url).toBe(`${PAYU_SANDBOX}/pl/standard/user/oauth/authorize`)
    expect((w.init!.headers as Record<string, string>)['Content-Type']).toBe('application/x-www-form-urlencoded')
    const p = new URLSearchParams(String(w.init!.body))
    expect([p.get('grant_type'), p.get('client_id'), p.get('client_secret')]).toEqual(['client_credentials', '300746', 'sekret_testowy'])
    expect(w.init!.signal).toBeTruthy()
  })

  it('pamięć per firma i per sekret: druga firma i zmieniony sekret pytają PayU od nowa', async () => {
    const { f, wywolania } = atrapa(() => tokenOk())
    await tokenPayu(K, { fetch: f, firma: 'org_a', ...cicho })
    await tokenPayu(K, { fetch: f, firma: 'org_b', ...cicho })
    await tokenPayu({ ...K, clientSecret: 'inny' }, { fetch: f, firma: 'org_a', ...cicho })
    expect(wywolania).toHaveLength(3)
  })

  it('token wygasa z zapasem 5 min; krótki token nie trafia do pamięci', async () => {
    let t = 1_000_000
    const { f, wywolania } = atrapa(() => tokenOk())
    await tokenPayu(K, { fetch: f, firma: 'org_a', now: () => t, ...cicho })
    t += (43199 - 300) * 1000 + 1
    await tokenPayu(K, { fetch: f, firma: 'org_a', now: () => t, ...cicho })
    expect(wywolania).toHaveLength(2)
    const krotki = atrapa(() => Response.json({ access_token: 'k', expires_in: 200 }))
    await tokenPayu(K, { fetch: krotki.f, firma: 'org_c', ...cicho })
    await tokenPayu(K, { fetch: krotki.f, firma: 'org_c', ...cicho })
    expect(krotki.wywolania).toHaveLength(2)
  })

  it('401 i błąd sieci = null; produkcja na secure.payu.com; log bez wartości kluczy', async () => {
    const logi: string[] = []
    const odrzucony = atrapa(() => new Response('{}', { status: 401 }))
    expect(await tokenPayu({ ...K, sandbox: false }, { fetch: odrzucony.f, firma: 'org_a', log: (m) => logi.push(m) })).toBeNull()
    expect(odrzucony.wywolania[0]!.url.startsWith(PAYU_PROD)).toBe(true)
    const siec = atrapa(() => {
      throw new TypeError('sieć')
    })
    expect(await tokenPayu(K, { fetch: siec.f, firma: 'org_a', log: (m) => logi.push(m) })).toBeNull()
    expect(logi.join('\n')).not.toMatch(/sekret_testowy|drugi_klucz/)
  })

  it('sprawdzPolaczeniePayu zawsze pyta PayU (bez pamięci)', async () => {
    const { f, wywolania } = atrapa(() => tokenOk())
    expect(await sprawdzPolaczeniePayu(K, { fetch: f, firma: 'org_a', ...cicho })).toBe(true)
    expect(await sprawdzPolaczeniePayu(K, { fetch: f, firma: 'org_a', ...cicho })).toBe(true)
    expect(wywolania).toHaveLength(2)
  })
})

describe('utworzZamowieniePayu', () => {
  it('jedna pozycja, grosze jako tekst, redirect manual, Bearer, punkt płatności z konfiguracji', async () => {
    const { f, wywolania } = atrapa((url) => (url.endsWith('/oauth/authorize') ? tokenOk() : zamowienieOk()))
    const r = await utworzZamowieniePayu(K, zam({ waznoscS: 3600 }), { fetch: f, firma: 'org_a', ...cicho })
    expect(r).toEqual({ ok: true, redirectUri: 'https://merch-prod.snd.payu.com/pay/?orderId=X', orderId: ORDER_ID })
    const w = wywolania.find((x) => x.url.endsWith('/api/v2_1/orders'))!
    expect(w.url).toBe(`${PAYU_SANDBOX}/api/v2_1/orders`)
    expect(w.init!.redirect).toBe('manual')
    expect((w.init!.headers as Record<string, string>)['Authorization']).toBe('Bearer tok-testowy')
    const b = JSON.parse(String(w.init!.body))
    expect(b).toMatchObject({ totalAmount: '1350', currencyCode: 'PLN', merchantPosId: '300746', customerIp: '203.0.113.5', extOrderId: EXT, validityTime: '3600' })
    expect(b.notifyUrl).toBe('https://panel.example.com/api/platnosci/payu/notify')
    expect(b.products).toEqual([{ name: 'Dopłata do wysyłki', unitPrice: '1350', quantity: '1' }])
    expect(b.buyer).toEqual({ language: 'pl' })
  })

  it('401 przy zamówieniu = nowy token i jedna ponowna próba', async () => {
    let zamowienia = 0
    const { f, wywolania } = atrapa((url) => {
      if (url.endsWith('/oauth/authorize')) return tokenOk()
      zamowienia += 1
      return zamowienia === 1 ? new Response('{}', { status: 401 }) : zamowienieOk()
    })
    const r = await utworzZamowieniePayu(K, zam(), { fetch: f, firma: 'org_a', ...cicho })
    expect(r.ok).toBe(true)
    expect(wywolania.filter((w) => w.url.endsWith('/oauth/authorize'))).toHaveLength(2)
    expect(zamowienia).toBe(2)
  })

  it('odrzucenie (400, 200 z HTML, brak orderId) = odrzucone; błąd sieci = połączenie; zła kwota bez pytania PayU', async () => {
    for (const odp of [
      () => Response.json({ status: { statusCode: 'ERROR_VALUE_INVALID' } }, { status: 400 }),
      () => new Response('<html>strona</html>', { status: 200, headers: { 'content-type': 'text/html' } }),
      () => Response.json({ status: { statusCode: 'SUCCESS' }, redirectUri: 'https://x.example/pay' }, { status: 302 }),
    ]) {
      const { f } = atrapa((url) => (url.endsWith('/oauth/authorize') ? tokenOk() : odp()))
      expect(await utworzZamowieniePayu(K, zam(), { fetch: f, firma: 'org_a', ...cicho })).toMatchObject({ ok: false, powod: 'odrzucone' })
    }
    const siec = atrapa((url) => {
      if (url.endsWith('/oauth/authorize')) return tokenOk()
      throw new TypeError('sieć')
    })
    expect(await utworzZamowieniePayu(K, zam(), { fetch: siec.f, firma: 'org_a', ...cicho })).toEqual({ ok: false, powod: 'polaczenie' })
    const nic = atrapa(() => tokenOk())
    expect(await utworzZamowieniePayu(K, zam({ kwotaGr: 0 }), { fetch: nic.f, firma: 'org_a', ...cicho })).toMatchObject({ ok: false })
    expect(nic.wywolania).toHaveLength(0)
  })

  it('bez tokenu = połączenie, bez wywołania zamówienia', async () => {
    const { f, wywolania } = atrapa(() => new Response('{}', { status: 500 }))
    expect(await utworzZamowieniePayu(K, zam(), { fetch: f, firma: 'org_a', ...cicho })).toEqual({ ok: false, powod: 'polaczenie' })
    expect(wywolania).toHaveLength(1)
  })
})

describe('zamowieniePayu', () => {
  it('odczyt statusu i kwoty; zły identyfikator, błąd HTTP i brak zamówienia = null', async () => {
    const { f, wywolania } = atrapa((url) =>
      url.endsWith('/oauth/authorize') ? tokenOk() : Response.json({ orders: [{ orderId: ORDER_ID, extOrderId: EXT, status: 'COMPLETED', totalAmount: '1350', currencyCode: 'PLN' }] }),
    )
    expect(await zamowieniePayu(K, ORDER_ID, { fetch: f, firma: 'org_a', ...cicho })).toEqual({ orderId: ORDER_ID, extOrderId: EXT, status: 'COMPLETED', totalAmount: '1350', currencyCode: 'PLN' })
    expect(wywolania.at(-1)!.url).toBe(`${PAYU_SANDBOX}/api/v2_1/orders/${ORDER_ID}`)
    expect(await zamowieniePayu(K, '../x', { fetch: f, firma: 'org_a', ...cicho })).toBeNull()
    const brak = atrapa((url) => (url.endsWith('/oauth/authorize') ? tokenOk() : Response.json({ orders: [{ orderId: 'INNE123456', status: 'COMPLETED' }] })))
    expect(await zamowieniePayu(K, ORDER_ID, { fetch: brak.f, firma: 'org_a', ...cicho })).toBeNull()
    const blad = atrapa((url) => (url.endsWith('/oauth/authorize') ? tokenOk() : new Response('{}', { status: 404 })))
    expect(await zamowieniePayu(K, ORDER_ID, { fetch: blad.f, firma: 'org_a', ...cicho })).toBeNull()
  })

  it('401 przy odczycie = nowy token i jedna ponowna próba; drugi 401 = null', async () => {
    let tokeny = 0
    const { f, wywolania } = atrapa((url, init) => {
      if (url.endsWith('/oauth/authorize')) return Response.json({ access_token: `tok-${++tokeny}`, expires_in: 43199 })
      const auth = String((init?.headers as Record<string, string>)['Authorization'])
      return auth === 'Bearer tok-1' ? new Response('{}', { status: 401 }) : Response.json({ orders: [{ orderId: ORDER_ID, extOrderId: EXT, status: 'COMPLETED', totalAmount: '1350', currencyCode: 'PLN' }] })
    })
    expect(await zamowieniePayu(K, ORDER_ID, { fetch: f, firma: 'org_a', ...cicho })).toMatchObject({ status: 'COMPLETED' })
    expect(wywolania.filter((w) => w.url.includes('/api/v2_1/orders/'))).toHaveLength(2)
    expect(tokeny).toBe(2)
    wyczyscPamiecTokenu()
    const zawsze401 = atrapa((url) => (url.endsWith('/oauth/authorize') ? tokenOk() : new Response('{}', { status: 401 })))
    expect(await zamowieniePayu(K, ORDER_ID, { fetch: zawsze401.f, firma: 'org_a', ...cicho })).toBeNull()
    expect(zawsze401.wywolania.filter((w) => w.url.includes('/api/v2_1/orders/'))).toHaveLength(2)
  })
})

describe('podpis powiadomienia', () => {
  const cialo = JSON.stringify({ order: { orderId: ORDER_ID, extOrderId: EXT, totalAmount: '1350', currencyCode: 'PLN', status: 'COMPLETED' } })
  const podpis = (alg: 'md5' | 'sha256', klucz = K.secondKey, tresc = cialo) => createHash(alg).update(tresc + klucz).digest('hex')

  it('MD5 i SHA-256 z drugim kluczem; zły klucz, zmienione ciało, nieznany algorytm i śmieci = odrzucenie', () => {
    expect(weryfikujPodpisPayu(`sender=checkout;signature=${podpis('md5')};algorithm=MD5;content=DOCUMENT`, cialo, K.secondKey)).toBe(true)
    expect(weryfikujPodpisPayu(`sender=checkout;signature=${podpis('sha256')};algorithm=SHA-256;content=DOCUMENT`, cialo, K.secondKey)).toBe(true)
    // bez pola algorithm = MD5
    expect(weryfikujPodpisPayu(`signature=${podpis('md5')}`, cialo, K.secondKey)).toBe(true)
    expect(weryfikujPodpisPayu(`signature=${podpis('md5', 'zly')};algorithm=MD5`, cialo, K.secondKey)).toBe(false)
    expect(weryfikujPodpisPayu(`signature=${podpis('md5')};algorithm=MD5`, cialo.replace('1350', '1351'), K.secondKey)).toBe(false)
    expect(weryfikujPodpisPayu(`signature=${podpis('md5')};algorithm=SHA1`, cialo, K.secondKey)).toBe(false)
    expect(weryfikujPodpisPayu('signature=xyz;algorithm=MD5', cialo, K.secondKey)).toBe(false)
    expect(weryfikujPodpisPayu(null, cialo, K.secondKey)).toBe(false)
    expect(weryfikujPodpisPayu(`signature=${podpis('md5')}`, cialo, '')).toBe(false)
    expect(weryfikujPodpisPayu(`signature=${podpis('md5')}`, '', K.secondKey)).toBe(false)
  })

  it('polskie znaki w ciele liczą się w UTF-8', () => {
    const c = JSON.stringify({ order: { description: 'Zażółć gęślą jaźń' } })
    expect(weryfikujPodpisPayu(`signature=${createHash('md5').update(c + K.secondKey, 'utf8').digest('hex')}`, c, K.secondKey)).toBe(true)
  })

  it('parsowanie nagłówka i porównanie stałoczasowe', () => {
    expect(parsujNaglowekPodpisu(' sender=checkout ; Signature=ABC ;algorithm=MD5;;=x')).toEqual({ sender: 'checkout', signature: 'ABC', algorithm: 'MD5' })
    expect(porownajCzasStaly('abc', 'abc')).toBe(true)
    expect(porownajCzasStaly('abc', 'abd')).toBe(false)
    expect(porownajCzasStaly('abc', 'abcd')).toBe(false)
    expect(porownajCzasStaly('ą', 'aa')).toBe(false)
  })

  it('adres bramki: https z hostem, bez znaków sterujących', () => {
    expect(adresBramki('https://merch-prod.snd.payu.com/pay/?orderId=X')).toBe(true)
    expect(adresBramki('https://')).toBe(false)
    expect(adresBramki('http://merch-prod.snd.payu.com/pay/')).toBe(false)
    expect(adresBramki('https://merch-prod.snd.payu.com/pay/\r\nSet-Cookie: x=1')).toBe(false)
    expect(adresBramki('https://merch prod.payu.com/')).toBe(false)
    expect(adresBramki('javascript:alert(1)')).toBe(false)
    expect(adresBramki('')).toBe(false)
  })
})

describe('pomocnicze', () => {
  it('ipDlaPayu, kwotaZPayu, konfiguracjaKompletna', () => {
    expect(ipDlaPayu('203.0.113.5')).toBe('203.0.113.5')
    expect(ipDlaPayu('2001:db8::1')).toBe('2001:db8::1')
    expect(ipDlaPayu('nieznany')).toBe('127.0.0.1')
    expect(ipDlaPayu(null)).toBe('127.0.0.1')
    expect(kwotaZPayu('1350')).toBe(1350)
    expect(kwotaZPayu('13.50')).toBeNaN()
    expect(kwotaZPayu(undefined)).toBeNaN()
    expect(konfiguracjaKompletna(K)).toBe(true)
    expect(konfiguracjaKompletna({ ...K, secondKey: ' ' })).toBe(false)
    expect(konfiguracjaKompletna(null)).toBe(false)
  })
})
