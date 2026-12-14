// Klient operatora płatności PayU (REST API v2_1) dla linków do płatności z karty zamówienia. Bez stanu poza pamięcią
// tokenu OAuth: konfigurację (punkt płatności, klucze) podaje wołający, z ustawień firmy (lib/platnosci-online/konfiguracja.ts).
// Port na TypeScript naszego, dwa razy przejrzanego klienta PayU z innego projektu (kod własny), z tymi samymi
// ustaleniami z dokumentacji.
//
// POTWIERDZONE w dokumentacji PayU (odczyt 04.12.2026):
// - OAuth: POST {host}/pl/standard/user/oauth/authorize, body application/x-www-form-urlencoded
//   (bez tego nagłówka 401), pola grant_type=client_credentials, client_id, client_secret; odpowiedź JSON
//   { access_token, token_type: "bearer", expires_in: 43199, grant_type }. Token idzie w `Authorization: Bearer`.
//   https://developers.payu.com/europe/docs/payment-flows/auth-and-order/ ; https://developers.payu.com/europe/api/ (Authorize)
// - Hosty: produkcja https://secure.payu.com, sandbox https://secure.snd.payu.com (ten sam path dla OAuth i zamówień).
//   https://developers.payu.com/europe/api/ ; https://developers.payu.com/europe/docs/testing/sandbox/
// - POST {host}/api/v2_1/orders, JSON. Wymagane: customerIp, merchantPosId, description, currencyCode, totalAmount,
//   products[] (name, unitPrice, quantity). Kwoty w najmniejszej jednostce waluty (grosze) jako tekst, np. "21000".
//   Opcjonalne: notifyUrl, continueUrl (<= 1024 znaki), extOrderId (unikalny w obrębie POS, <= 1024), buyer
//   (email, phone, firstName, lastName, language), validityTime (s, domyślnie 86400).
//   Odpowiedź: HTTP 302 z nagłówkiem Location = redirectUri i JSON { status: { statusCode: "SUCCESS" }, redirectUri,
//   orderId, extOrderId }. Klient HTTP musi mieć wyłączone automatyczne przekierowanie (stąd `redirect: 'manual'`),
//   inaczej dostaje 200 z HTML. https://developers.payu.com/europe/docs/payment-flows/auth-and-order/
// - Powiadomienia: POST JSON na notifyUrl przy statusach PENDING, WAITING_FOR_CONFIRMATION, COMPLETED, CANCELED;
//   PayU oczekuje HTTP 200, inny kod = ponowienie (20 prób w ciągu 72 h); po COMPLETED kolejne powiadomienia
//   należy ignorować, to samo powiadomienie może przyjść wiele razy, a kolejność statusów nie jest gwarantowana.
//   Treść: { order: { orderId, extOrderId, merchantPosId, currencyCode, totalAmount (tekst, grosze), status, ... },
//   localReceiptDateTime, properties }. Nagłówek `OpenPayu-Signature: sender=checkout;signature=<hex>;algorithm=MD5;
//   content=DOCUMENT` (w przykładzie także X-OpenPayU-Signature). Podpis = hash(algorithm) z (surowe ciało JSON +
//   second key). https://developers.payu.com/europe/docs/payment-flows/lifecycle/
// - Przy wyłączonym auto-odbiorze status WAITING_FOR_CONFIRMATION wymaga ręcznego odbioru; domyślnie auto-odbiór
//   jest włączony i opłacone zamówienie przechodzi w COMPLETED (ta sama strona lifecycle).
// - Odczyt zamówienia: GET {host}/api/v2_1/orders/{orderId}, odpowiedź { orders: [{ orderId, extOrderId, status,
//   totalAmount, currencyCode, ... }] }.
//
// NIEPOTWIERDZONE (nie znalazłem w dokumentacji, zakładam ostrożnie):
// - algorytmy podpisu inne niż MD5: dopuszczamy też SHA-256 (hex), przykład w dokumentacji pokazuje tylko MD5,
// - czy PayU dopisuje parametry (np. `error=501`) do continueUrl: strona powrotu i tak czyta stan z bazy,
// - format odpowiedzi błędu 4xx przy tworzeniu zamówienia poza `status.statusCode`: logujemy tylko kod.
//
// Wartości kluczy nigdy nie trafiają do logów ani błędów: w logu tylko kod HTTP i status operatora.
import { createHash, timingSafeEqual } from 'node:crypto'

export const PAYU_PROD = 'https://secure.payu.com'
export const PAYU_SANDBOX = 'https://secure.snd.payu.com'
const PAYU_TIMEOUT_MS = 15_000
const PAYU_ODCZYT_TIMEOUT_MS = 8_000

/** Konfiguracja PayU firmy (ustawienia + sekrety). `waznoscDni` = ważność linku do płatności. */
export interface KonfiguracjaPayu {
  posId: string
  secondKey: string
  clientId: string
  clientSecret: string
  sandbox: boolean
  waznoscDni: number
}

export interface ZaleznosciPayu {
  fetch?: typeof fetch
  /** Klucz pamięci tokenu: firma (token jednej firmy nigdy nie trafi do drugiej, nawet przy tym samym kliencie OAuth). */
  firma: string
  now?: () => number
  log?: (m: string) => void
}

export const hostPayu = (k: Pick<KonfiguracjaPayu, 'sandbox'>): string => (k.sandbox ? PAYU_SANDBOX : PAYU_PROD)

/** Czy konfiguracja ma komplet pól (bez sprawdzania u operatora). */
export function konfiguracjaKompletna(k: Partial<KonfiguracjaPayu> | null | undefined): k is KonfiguracjaPayu {
  return !!k && !!k.posId?.trim() && !!k.secondKey?.trim() && !!k.clientId?.trim() && !!k.clientSecret?.trim()
}

// Token OAuth żyje 43199 s; trzymamy go w pamięci procesu per firma, z zapasem 5 min. Klucz pamięci zawiera skrót
// sekretu klienta, więc zmiana sekretu w ustawieniach od razu wymusza nowy token.
const pamiecTokenow = new Map<string, { token: string; wygasa: number }>()

export function wyczyscPamiecTokenu(): void {
  pamiecTokenow.clear()
}

function kluczPamieci(k: KonfiguracjaPayu, firma: string): string {
  const sk = createHash('sha256').update(k.clientSecret).digest('hex').slice(0, 16)
  return `${firma}|${hostPayu(k)}|${k.clientId}|${sk}`
}

const log = (d: Pick<ZaleznosciPayu, 'log'>) => d.log ?? ((m: string) => console.error(m))

/** Zwraca access_token albo `null` przy błędzie (bez rzucania). */
export async function tokenPayu(k: KonfiguracjaPayu, d: ZaleznosciPayu): Promise<string | null> {
  const teraz = (d.now ?? Date.now)()
  const klucz = kluczPamieci(k, d.firma)
  const zPamieci = pamiecTokenow.get(klucz)
  if (zPamieci && zPamieci.wygasa > teraz) return zPamieci.token

  const body = new URLSearchParams({ grant_type: 'client_credentials', client_id: k.clientId.trim(), client_secret: k.clientSecret.trim() })
  try {
    const res = await (d.fetch ?? fetch)(`${hostPayu(k)}/pl/standard/user/oauth/authorize`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
      body: body.toString(),
      signal: AbortSignal.timeout(PAYU_TIMEOUT_MS),
    })
    const dane = (await res.json().catch(() => ({}))) as { access_token?: unknown; expires_in?: unknown }
    if (!res.ok || typeof dane.access_token !== 'string' || !dane.access_token) {
      log(d)(`[payu] OAuth odrzucony, HTTP ${res.status}`)
      return null
    }
    const zyje = Number(dane.expires_in) > 0 ? Number(dane.expires_in) : 3600
    // Krótko żyjącego tokenu (<= 5 min) nie buforujemy: zapas 5 min zjadłby całą ważność.
    if (zyje > 300) pamiecTokenow.set(klucz, { token: dane.access_token, wygasa: teraz + (zyje - 300) * 1000 })
    else pamiecTokenow.delete(klucz)
    return dane.access_token
  } catch (e) {
    log(d)(`[payu] OAuth: błąd połączenia ${e instanceof Error ? e.name : ''}`)
    return null
  }
}

/** „Sprawdź połączenie” w ustawieniach: czy PayU wydaje token dla tych danych (bez pamięci, zawsze nowe pytanie). */
export async function sprawdzPolaczeniePayu(k: KonfiguracjaPayu, d: ZaleznosciPayu): Promise<boolean> {
  pamiecTokenow.delete(kluczPamieci(k, d.firma))
  return (await tokenPayu(k, d)) !== null
}

/** IP klienta dla wymaganego pola `customerIp`; adres spoza wzoru (np. „nieznany” za proxy) = 127.0.0.1. */
export function ipDlaPayu(ip: string | null | undefined): string {
  const s = String(ip ?? '').trim()
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(s) || /^[0-9a-fA-F:]{2,45}$/.test(s)) return s
  return '127.0.0.1'
}

/** Tekst do pola PayU: bez znaków sterujących, przycięty do `max` znaków. */
export function tekstPayu(v: string, max: number): string {
  // eslint-disable-next-line no-control-regex
  return v.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, max)
}

export interface ZamowienieDoPayu {
  extOrderId: string
  kwotaGr: number
  waluta: string
  /** Opis dla panelu PayU (bez danych osobowych klienta). */
  opis: string
  /** Opis widoczny dla płacącego (do 80 znaków). */
  opisWidoczny: string
  /** Nazwa jedynej pozycji (tytuł linku). */
  pozycja: string
  notifyUrl: string
  continueUrl: string
  customerIp: string
  /** Ważność zamówienia u operatora w sekundach (domyślnie doba). */
  waznoscS?: number
}

export type WynikUtworzenia = { ok: true; redirectUri: string; orderId: string } | { ok: false; powod: 'polaczenie' | 'odrzucone'; status?: number }

/**
 * Nowe zamówienie w PayU na jedną pozycję (kwota liczona wyłącznie po naszej stronie, z linku). Token unieważniony
 * po stronie PayU (401) = nowy token i jedna ponowna próba. Błąd sieci po wysłaniu = `polaczenie` (zamówienie mogło
 * powstać; powiadomienie i tak trafi do próby po `extOrderId`).
 */
export async function utworzZamowieniePayu(k: KonfiguracjaPayu, z: ZamowienieDoPayu, d: ZaleznosciPayu): Promise<WynikUtworzenia> {
  if (!Number.isInteger(z.kwotaGr) || z.kwotaGr <= 0) return { ok: false, powod: 'odrzucone' }
  let token = await tokenPayu(k, d)
  if (!token) return { ok: false, powod: 'polaczenie' }
  const zamowienie = {
    notifyUrl: z.notifyUrl,
    continueUrl: z.continueUrl,
    customerIp: ipDlaPayu(z.customerIp),
    merchantPosId: k.posId.trim(),
    description: tekstPayu(z.opis, 4000),
    visibleDescription: tekstPayu(z.opisWidoczny, 80),
    currencyCode: z.waluta,
    totalAmount: String(z.kwotaGr),
    extOrderId: z.extOrderId,
    ...(z.waznoscS ? { validityTime: String(Math.max(60, Math.floor(z.waznoscS))) } : {}),
    buyer: { language: 'pl' },
    products: [{ name: tekstPayu(z.pozycja, 200) || 'Płatność', unitPrice: String(z.kwotaGr), quantity: '1' }],
  }
  const wyslij = async (t: string) => {
    const r = await (d.fetch ?? fetch)(`${hostPayu(k)}/api/v2_1/orders`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json', Authorization: `Bearer ${t}` },
      body: JSON.stringify(zamowienie),
      redirect: 'manual',
      signal: AbortSignal.timeout(PAYU_TIMEOUT_MS),
    })
    return { res: r, dane: (await r.json().catch(() => ({}))) as { status?: { statusCode?: unknown }; redirectUri?: unknown; orderId?: unknown } }
  }
  let res: Response
  let dane: Awaited<ReturnType<typeof wyslij>>['dane']
  try {
    ;({ res, dane } = await wyslij(token))
    if (res.status === 401) {
      // Token unieważniony po stronie PayU (np. rotacja sekretu): nowy token i jedna ponowna próba.
      pamiecTokenow.delete(kluczPamieci(k, d.firma))
      token = await tokenPayu(k, d)
      if (!token) return { ok: false, powod: 'polaczenie' }
      ;({ res, dane } = await wyslij(token))
    }
  } catch {
    return { ok: false, powod: 'polaczenie' }
  }
  const kod = dane?.status?.statusCode
  const redirectUri = typeof dane?.redirectUri === 'string' ? dane.redirectUri : res.headers.get('location') || ''
  const orderId = typeof dane?.orderId === 'string' ? dane.orderId : ''
  if (![200, 201, 302].includes(res.status) || kod !== 'SUCCESS' || !adresBramki(redirectUri) || !/^[A-Za-z0-9]{6,64}$/.test(orderId)) {
    log(d)(`[payu] utworzenie zamówienia odrzucone, HTTP ${res.status} ${tekstPayu(String(kod ?? 'brak'), 60)}`)
    if (res.status === 401) pamiecTokenow.delete(kluczPamieci(k, d.firma))
    return { ok: false, powod: 'odrzucone', status: res.status }
  }
  return { ok: true, redirectUri, orderId }
}

/** Adres przekierowania do bramki: https z niepustym hostem, bez znaków sterujących (trafia do nagłówka Location). */
export function adresBramki(v: string): boolean {
  // eslint-disable-next-line no-control-regex
  if (!v || /[\u0000-\u001f\u007f\s]/.test(v)) return false
  try {
    const u = new URL(v)
    return u.protocol === 'https:' && !!u.hostname
  } catch {
    return false
  }
}

export interface ZamowieniePayu {
  orderId: string
  extOrderId: string
  status: string
  totalAmount: string
  currencyCode: string
}

/**
 * Zamówienie odczytane wprost z PayU (potwierdzenie statusu i kwoty przed zapisem wpłaty). `null` przy błędzie,
 * złym kształcie identyfikatora albo braku zamówienia w odpowiedzi.
 */
export async function zamowieniePayu(k: KonfiguracjaPayu, orderId: string, d: ZaleznosciPayu): Promise<ZamowieniePayu | null> {
  if (!/^[A-Za-z0-9]{6,64}$/.test(orderId)) return null
  let token = await tokenPayu(k, d)
  if (!token) return null
  try {
    const czytaj = (t: string) =>
      (d.fetch ?? fetch)(`${hostPayu(k)}/api/v2_1/orders/${encodeURIComponent(orderId)}`, {
        headers: { Accept: 'application/json', Authorization: `Bearer ${t}` },
        signal: AbortSignal.timeout(PAYU_ODCZYT_TIMEOUT_MS),
      })
    let res = await czytaj(token)
    if (res.status === 401) {
      // token unieważniony po stronie PayU: nowy token i jedna ponowna próba (jak przy utworzeniu zamówienia)
      pamiecTokenow.delete(kluczPamieci(k, d.firma))
      token = await tokenPayu(k, d)
      if (!token) return null
      res = await czytaj(token)
    }
    if (!res.ok) {
      if (res.status === 401) pamiecTokenow.delete(kluczPamieci(k, d.firma))
      log(d)(`[payu] odczyt zamówienia odrzucony, HTTP ${res.status}`)
      return null
    }
    const dane = (await res.json().catch(() => ({}))) as { orders?: unknown }
    const lista = Array.isArray(dane.orders) ? (dane.orders as Record<string, unknown>[]) : []
    const z = lista.find((o) => o && typeof o === 'object' && o['orderId'] === orderId)
    if (!z) return null
    return {
      orderId,
      extOrderId: String(z['extOrderId'] ?? ''),
      status: String(z['status'] ?? ''),
      totalAmount: String(z['totalAmount'] ?? ''),
      currencyCode: String(z['currencyCode'] ?? ''),
    }
  } catch (e) {
    log(d)(`[payu] odczyt zamówienia: błąd połączenia ${e instanceof Error ? e.name : ''}`)
    return null
  }
}

/** Parsuje nagłówek `OpenPayu-Signature` (pary klucz=wartość rozdzielone średnikami). */
export function parsujNaglowekPodpisu(naglowek: string | null | undefined): Record<string, string> {
  const wynik: Record<string, string> = {}
  for (const czesc of String(naglowek ?? '').split(';')) {
    const idx = czesc.indexOf('=')
    if (idx <= 0) continue
    wynik[czesc.slice(0, idx).trim().toLowerCase()] = czesc.slice(idx + 1).trim()
  }
  return wynik
}

/**
 * Weryfikuje podpis powiadomienia PayU: hash(surowe ciało + second key), porównanie stałoczasowe.
 * Algorytm MD5 (potwierdzony) albo SHA-256 (niepotwierdzony, dopuszczony ostrożnie). Inne = odrzucenie.
 */
export function weryfikujPodpisPayu(naglowek: string | null | undefined, cialo: string, drugiKlucz: string): boolean {
  if (!naglowek || typeof cialo !== 'string' || !cialo || !drugiKlucz) return false
  const p = parsujNaglowekPodpisu(naglowek)
  const podpis = String(p['signature'] ?? '').toLowerCase()
  if (!/^[0-9a-f]{32,128}$/.test(podpis)) return false
  const algorytm = String(p['algorithm'] ?? 'MD5').toUpperCase().replace('-', '')
  let oczekiwany: string
  if (algorytm === 'MD5') oczekiwany = createHash('md5').update(cialo + drugiKlucz, 'utf8').digest('hex')
  else if (algorytm === 'SHA256') oczekiwany = createHash('sha256').update(cialo + drugiKlucz, 'utf8').digest('hex')
  else return false
  return porownajCzasStaly(podpis, oczekiwany)
}

/** Porównanie w czasie niezależnym od miejsca pierwszej różnicy (różna długość = od razu false). */
export function porownajCzasStaly(a: string, b: string): boolean {
  if (typeof a !== 'string' || typeof b !== 'string') return false
  const x = Buffer.from(a, 'utf8')
  const y = Buffer.from(b, 'utf8')
  return x.length === y.length && timingSafeEqual(x, y)
}

/** Kwota w groszach z tekstu PayU („10200”); zły kształt = NaN. */
export const kwotaZPayu = (v: unknown): number => (/^\d{1,12}$/.test(String(v ?? '')) ? Number(v) : NaN)
