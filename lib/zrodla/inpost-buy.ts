// InPost Buy (API sprzedawcy marketplace, specyfikacja OpenAPI 1.7.x) — sesja z tokenem i klient odczytu.
//   InpostBuySesja  — token OAuth2 `client_credentials` trzymany tylko w pamięci, odnawiany przed wygaśnięciem i raz
//                     po 401; wspólny odstęp między żądaniami konta;
//   InpostBuyStanKonta — token, okno limitu, odstęp i pamięć ofert jednego konta, wspólne dla wszystkich instancji
//                     tego konta w procesie (odczyt zamówień, zapis stanów, wynik zapisu), po kluczu firma + konto +
//                     środowisko + organizacja + Client ID + skrót sekretu;
//   InpostBuyOdczyt — wyłącznie GET ścieżek organizacji (`/v1/organizations/{organizationId}/…`).
// Zakres (`scope`) w żądaniu tokenu jest OBOWIĄZKOWY: bez niego serwer wydaje token, ale każde wywołanie API kończy się
// 403. Bez logowania nagłówków, adresów z parametrami, sekretów i treści odpowiedzi.
//   InpostBuyZapis  — wyłącznie `PATCH /offers/stocks` (stany ofert) na tej samej sesji, jak `ShoperWriter`
//                     w lib/zrodla/shoper.ts: jedno żądanie bez ponawiania, wynik wraca do adaptera.
import { createHash } from 'node:crypto'
import { fetchWithTimeout, ReadOnlyViolation, type RetryOptions, sleep, SourceError, Throttle, withRetry, type FetchLike } from './http'
import { retryAfterMsOf } from './shoper'

/** Zakresy tokenu (Portal Sprzedawcy → Integracje → API). Ten sam zestaw dla odczytu i zapisu: aplikacja ma jeden. */
export const INPOST_BUY_SCOPE = 'openid api:categories:read api:offers:read api:offers:write api:orders:read api:orders:write'

export const INPOST_BUY_SRODOWISKA = {
  prod: { api: 'https://api.inpost-group.com/inpsa', token: 'https://api.inpost-group.com/oauth2/token' },
  stage: { api: 'https://stage-api.inpost-group.com/inpsa', token: 'https://stage-account.inpost-group.com/oauth2/token' },
} as const
export type InpostBuySrodowisko = keyof typeof INPOST_BUY_SRODOWISKA
export const czySrodowiskoInpostBuy = (v: unknown): v is InpostBuySrodowisko => v === 'prod' || v === 'stage'

/** Najwięcej pozycji na stronę listy (`limit` > 30 = HTTP 400). */
export const INPOST_BUY_LIMIT_STRONY = 30

/** Identyfikator organizacji (sklepu) w InPost Buy: UUID. */
export const ORGANIZATION_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** Token odnawiany z takim zapasem przed końcem ważności (zegar serwera i czas żądania). */
const ZAPAS_TOKENU_MS = 30_000
/** Ważność tokenu, gdy odpowiedź nie podaje `expires_in` (serwer wydaje dziś 599 s). */
const DOMYSLNA_WAZNOSC_S = 300
/** Odłożenie po 429 bez Retry-After i bez X-RateLimit-Reset. */
export const INPOST_BUY_ODLOZENIE_429_MS = 60_000
/** Do takiej pauzy (wyczerpany limit okna) sesja po prostu czeka; dłuższa = odłożenie bez wysyłania żądania. */
const KROTKA_PAUZA_MS = 5_000
/**
 * Najdłuższa pauza z nagłówka `X-RateLimit-Reset`: wartość w innej jednostce (ms zamiast s) albo zegar serwera daleko
 * w przód nie może zablokować konta do restartu procesu.
 */
export const INPOST_BUY_MAKS_PAUZA_LIMITU_MS = 15 * 60_000

/**
 * Błąd HTTP InPost Buy z kodem odpowiedzi i czasem z nagłówka Retry-After (429), gdy był. `odmowaTokenu`: adres
 * tokenu odrzucił Client ID albo Client Secret (4xx poza 429, w tym 400 `invalid_client`), czyli sprawa kluczy konta.
 */
export class InpostBuyHttpError extends SourceError {
  constructor(
    message: string,
    retryable: boolean,
    readonly status: number | null,
    readonly retryAfterMs?: number,
    readonly odmowaTokenu = false,
  ) {
    super(message, retryable, status ?? undefined)
    this.name = 'InpostBuyHttpError'
  }
}

export interface InpostBuyDostep {
  srodowisko: InpostBuySrodowisko
  organizationId: string
  clientId: string
  clientSecret: string
}

export interface InpostBuyResponse<T> {
  status: number
  body: T | null // null przy 404
}

/** Parametry zapytania; tablica = parametr powtórzony (`orderStatus=A&orderStatus=B`). */
export type InpostBuyQuery = Record<string, string | number | readonly string[]>

const okPath = (p: string) => p.startsWith('/') && !p.includes('..') && !p.includes('?') && !p.includes('#')

export function inpostBuyQueryString(query: InpostBuyQuery): string {
  const q = new URLSearchParams()
  for (const [k, v] of Object.entries(query)) {
    if (Array.isArray(v)) for (const x of v) q.append(k, String(x))
    else q.append(k, String(v))
  }
  const s = q.toString()
  return s ? `?${s}` : ''
}

/** Oferta w pamięci konta: jednostka stanu i status z listy ofert albo z odczytu oferty. */
export interface InpostBuyOfertaWPamieci {
  unit: string | null
  status: string | null
  /** Kiedy (ms) wpis odczytano z kanału; brak = nieznane (status zamknięcia do ponownego sprawdzenia). */
  at?: number
}

/** Najwięcej zakończonych komend w pamięci konta (komendy żyją w kanale 24 h). */
const KOMENDY_W_PAMIECI = 5_000

/**
 * Stan konta wspólny dla instancji tego samego konta w procesie: token, okno limitu (`X-RateLimit-*`), odstęp między
 * żądaniami, oferty (jednostka i status) i wyniki zakończonych komend zapisu. Każda instancja adaptera (zadanie
 * odczytu zamówień, zapis stanów, odczyt wyniku) dostaje ten sam obiekt, więc limit konta liczy się razem.
 * Bez sekretu w kluczu i w polach (sam token w pamięci, jak dotąd).
 */
export class InpostBuyStanKonta {
  readonly throttle: Throttle
  token: { value: string; expiresAt: number } | null = null
  authorizing: Promise<string> | null = null
  /** Do kiedy (ms) okno limitu jest wyczerpane (`X-RateLimit-Remaining: 0` + `X-RateLimit-Reset`); 0 = brak pauzy. */
  pauzaDo = 0
  /** `offer.id` → jednostka i status (z listy ofert albo `GET /offers/{id}`). */
  readonly oferty = new Map<string, InpostBuyOfertaWPamieci>()
  /** Kiedy (ms) lista ofert została przeczytana do końca; 0 = nigdy. */
  listaOfertPelnaAt = 0
  /**
   * Rozpoczęte, niedokończone przejście listy ofert przed zapisem: następny offset i chwila startu (ms). Kolejna paczka
   * zapisu czyta dalej od tego miejsca zamiast od początku (lista sortowana po niezmiennym `createdAt`).
   */
  listaOfert: { offset: number; startAt: number } | null = null
  /** Zakończone komendy zapisu (`SUCCESS`/`FAILURE`): ponowny odczyt wyniku nie pyta kanału drugi raz. */
  readonly komendy = new Map<string, 'SUCCESS' | 'FAILURE'>()

  constructor(minIntervalMs: number) {
    this.throttle = new Throttle(minIntervalMs)
  }

  zapamietajKomende(id: string, status: 'SUCCESS' | 'FAILURE'): void {
    if (this.komendy.size >= KOMENDY_W_PAMIECI) this.komendy.delete(this.komendy.keys().next().value!)
    this.komendy.set(id, status)
  }
}

const stanyKont = new Map<string, InpostBuyStanKonta>()

/**
 * Klucz konta w pamięci procesu: firma Kompletora, konto, środowisko, organizacja InPost, Client ID i skrót sekretu
 * (zmiana sekretu = nowy stan, bez starego tokenu). Sam sekret nie trafia do klucza.
 */
export function inpostBuyKluczKonta(k: { firma: string; konto: string; dostep: InpostBuyDostep }): string {
  const skrot = createHash('sha256').update(k.dostep.clientSecret).digest('hex').slice(0, 32)
  return [k.firma, k.konto, k.dostep.srodowisko, k.dostep.organizationId.toLowerCase(), k.dostep.clientId, skrot].join('|')
}

/** Wspólny stan konta (tworzony przy pierwszym użyciu; odstęp z pierwszego wywołania). */
export function inpostBuyStanKonta(klucz: string, minIntervalMs: number): InpostBuyStanKonta {
  let s = stanyKont.get(klucz)
  if (!s) stanyKont.set(klucz, (s = new InpostBuyStanKonta(minIntervalMs)))
  return s
}

/** Testy: czyści wspólne stany kont procesu. */
export function inpostBuyWyczyscStanyKont(): void {
  stanyKont.clear()
}

/**
 * Sesja konta: jeden token i jeden odstęp między żądaniami dla wszystkich klientów konta (limit liczy InPost).
 * `stan` podany = stan wspólny konta w procesie (`inpostBuyStanKonta`); brak = własny stan tej sesji.
 */
export class InpostBuySesja {
  /** Baza ścieżek organizacji: `<api>/v1/organizations/<organizationId>`. */
  readonly base: string
  readonly tokenUrl: string
  readonly stan: InpostBuyStanKonta

  constructor(
    private readonly dostep: InpostBuyDostep,
    readonly fetchImpl: FetchLike = fetch,
    minIntervalMs = 1_000,
    readonly retry: RetryOptions = { attempts: 3, baseDelayMs: 2_000 },
    private readonly now: () => number = Date.now,
    stan?: InpostBuyStanKonta,
  ) {
    if (!czySrodowiskoInpostBuy(dostep.srodowisko)) throw new Error('Nieznane środowisko InPost Buy (prod albo stage)')
    if (!ORGANIZATION_ID_RE.test(dostep.organizationId)) throw new Error('Identyfikator organizacji InPost Buy ma postać UUID')
    if (!dostep.clientId.trim() || !dostep.clientSecret) throw new Error('Brak Client ID albo Client Secret InPost Buy')
    const env = INPOST_BUY_SRODOWISKA[dostep.srodowisko]
    this.base = `${env.api}/v1/organizations/${encodeURIComponent(dostep.organizationId)}`
    this.tokenUrl = env.token
    this.stan = stan ?? new InpostBuyStanKonta(minIntervalMs)
  }

  private async authorize(): Promise<string> {
    const { clientId, clientSecret } = this.dostep
    const body = new URLSearchParams({ grant_type: 'client_credentials', client_id: clientId, client_secret: clientSecret, scope: INPOST_BUY_SCOPE })
    const t = await withRetry(async () => {
      await this.stan.throttle.wait()
      // POST na adres tokenu to wymiana Client ID i Client Secret na token; niczego nie zapisuje w kanale
      const res = await fetchWithTimeout(
        this.fetchImpl,
        this.tokenUrl,
        { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' }, body: body.toString() },
        60_000,
      )
      if (res.status === 429 || res.status >= 500) throw new InpostBuyHttpError(`InPost Buy token: HTTP ${res.status}`, true, res.status, retryAfterMsOf(res.headers.get('retry-after')))
      if (!res.ok) throw new InpostBuyHttpError(`InPost Buy token: HTTP ${res.status} (Client ID albo Client Secret odrzucone)`, false, res.status, undefined, true)
      let json: unknown
      try {
        json = await res.json()
      } catch {
        throw new InpostBuyHttpError('InPost Buy token: odpowiedź nie jest JSON', true, res.status)
      }
      const o = (json ?? {}) as { access_token?: unknown; expires_in?: unknown }
      if (typeof o.access_token !== 'string' || !o.access_token) throw new InpostBuyHttpError('InPost Buy token: brak access_token w odpowiedzi', false, res.status)
      const s = Number(o.expires_in)
      return { value: o.access_token, expiresAt: this.now() + (Number.isFinite(s) && s > 0 ? s : DOMYSLNA_WAZNOSC_S) * 1000 }
    }, this.retry)
    this.stan.token = t
    return t.value
  }

  /** Ważny token: z pamięci albo nowy (najwyżej jedno pobranie naraz). */
  async currentToken(): Promise<string> {
    const s = this.stan
    if (s.token && this.now() < s.token.expiresAt - ZAPAS_TOKENU_MS) return s.token.value
    s.authorizing ??= this.authorize().finally(() => (s.authorizing = null))
    return s.authorizing
  }

  /** Token odrzucony (401): zapominamy go, następne żądanie pobiera nowy. */
  forget(value: string): void {
    if (this.stan.token?.value === value) this.stan.token = null
  }

  async wait(): Promise<void> {
    await this.stan.throttle.wait()
  }

  /**
   * Nagłówki limitu z odpowiedzi: `X-RateLimit-Remaining: 0` i `X-RateLimit-Reset` (sekundy epoki UTC) wstrzymują
   * kolejne żądania konta do końca okna, najwyżej INPOST_BUY_MAKS_PAUZA_LIMITU_MS. Brak albo nieczytelne nagłówki
   * i koniec okna w przeszłości = bez zmian.
   */
  zapamietajLimit(headers: Headers): void {
    const zostalo = headers.get('x-ratelimit-remaining')
    const reset = Number(headers.get('x-ratelimit-reset'))
    if (zostalo === null || Number(zostalo) !== 0 || !Number.isFinite(reset) || reset <= 0) return
    const teraz = this.now()
    if (reset * 1000 <= teraz) return
    this.stan.pauzaDo = Math.max(this.stan.pauzaDo, Math.min(reset * 1000, teraz + INPOST_BUY_MAKS_PAUZA_LIMITU_MS))
  }

  /** Ile ms do końca bieżącego okna limitu (po 429 bez Retry-After); brak pauzy = undefined. */
  doKoncaOkna(): number | undefined {
    const d = this.stan.pauzaDo - this.now()
    return d > 0 ? Math.ceil(d) : undefined
  }

  /**
   * Przed żądaniem: wyczerpane okno limitu. Krótka pauza = czekamy; dłuższa = zwraca czas odłożenia (ms) i żądanie
   * nie wychodzi. null = można wysyłać.
   */
  async przedZadaniem(): Promise<number | null> {
    const d = this.doKoncaOkna()
    if (d === undefined) return null
    if (d > KROTKA_PAUZA_MS) return d
    await sleep(d)
    return null
  }
}

export class InpostBuyOdczyt {
  constructor(readonly session: InpostBuySesja) {}

  /**
   * GET ścieżki organizacji (np. `/orders`). 404 → body null; 401 → jeden nowy token i ponowienie, drugi 401 = błąd
   * trwały; 403 → trwały (zakres tokenu albo obca organizacja); 429, 5xx, sieć, nieczytelna treść → przejściowy, 429
   * z Retry-After.
   * 429 (i wyczerpane okno z nagłówków `X-RateLimit-*`) to odłożenie: błąd przejściowy z czasem ponowienia (Retry-After,
   * zapasowo koniec okna, zapasowo 60 s), bez ponawiania w tej samej próbie, żeby nie dokładać żądań do limitu.
   */
  async get<T>(path: string, query: InpostBuyQuery = {}, init: { method?: string } = {}): Promise<InpostBuyResponse<T>> {
    if ((init.method ?? 'GET') !== 'GET') throw new ReadOnlyViolation('InPost Buy: klient tylko do odczytu (GET)')
    if (!okPath(path)) throw new Error('zła ścieżka InPost Buy')
    const s = this.session
    const url = `${s.base}${path}${inpostBuyQueryString(query)}`
    let reauth = true
    const wynik = await withRetry(async (): Promise<InpostBuyResponse<T> | { limit: InpostBuyHttpError }> => {
      for (;;) {
        const pauza = await s.przedZadaniem()
        if (pauza !== null) return { limit: new InpostBuyHttpError(`InPost Buy GET ${path}: limit zapytań wyczerpany, nic nie wysłano`, true, 429, pauza) }
        const token = await s.currentToken()
        await s.wait()
        const res = await fetchWithTimeout(s.fetchImpl, url, { method: 'GET', headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' } }, 60_000)
        s.zapamietajLimit(res.headers)
        if (res.status === 429) {
          const ms = retryAfterMsOf(res.headers.get('retry-after')) ?? s.doKoncaOkna() ?? INPOST_BUY_ODLOZENIE_429_MS
          return { limit: new InpostBuyHttpError(`InPost Buy GET ${path}: HTTP 429 (limit zapytań)`, true, 429, ms) }
        }
        if (res.status === 401 && reauth) {
          reauth = false
          s.forget(token)
          continue
        }
        if (res.status === 404) return { status: 404, body: null }
        if (res.status === 401) throw new InpostBuyHttpError(`InPost Buy GET ${path}: HTTP 401 (token odrzucony)`, false, 401)
        if (res.status === 403) throw new InpostBuyHttpError(`InPost Buy GET ${path}: HTTP 403 (brak uprawnienia: zakresy aplikacji API albo identyfikator organizacji)`, false, 403)
        if (res.status >= 500) throw new InpostBuyHttpError(`InPost Buy GET ${path}: HTTP ${res.status}`, true, res.status)
        if (!res.ok) throw new InpostBuyHttpError(`InPost Buy GET ${path}: HTTP ${res.status}`, false, res.status)
        try {
          return { status: res.status, body: (await res.json()) as T }
        } catch {
          throw new InpostBuyHttpError(`InPost Buy GET ${path}: odpowiedź nie jest JSON`, true, res.status)
        }
      }
    }, s.retry)
    if ('limit' in wynik) throw wynik.limit
    return wynik
  }
}

/** Ścieżki zapisu dozwolone dla klienta zapisu (dziś tylko stany ofert). */
const ZAPIS_SCIEZKI = new Set(['/offers/stocks'])

/** Wynik jednego żądania zapisu: kod HTTP, treść JSON (null, gdy nieczytelna albo pusta) i czas ponowienia przy 429. */
export interface InpostBuyZapisWynik {
  status: number
  body: unknown
  /** 429 albo wyczerpane okno limitu: po tylu ms wolno spróbować ponownie */
  retryAfterMs?: number
  /** true = żądanie w ogóle nie wyszło (okno limitu wyczerpane, sesja odłożyła je przed wysłaniem) */
  nieWyslano?: boolean
  /** `errorCode` i `errorMessage` z treści błędu (application/problem+json), skrócone; bez reszty treści */
  blad?: string
}

export class InpostBuyZapis {
  constructor(readonly session: InpostBuySesja) {}

  /**
   * Jedno `PATCH` bez ponawiania: wynik (także 4xx/5xx) wraca do adaptera, który decyduje o rodzaju błędu. Wyjątek tylko
   * przy błędzie sieci albo timeoucie (SourceError z fetchWithTimeout). 401: jeden nowy token i ponowienie (żądanie
   * z odrzuconym tokenem nie zostało wykonane). Wyczerpane okno limitu dłuższe niż krótka pauza = wynik 429 z
   * `nieWyslano`, bez wysyłania.
   */
  async patch(path: string, body: unknown, init: { method?: string } = {}): Promise<InpostBuyZapisWynik> {
    if ((init.method ?? 'PATCH') !== 'PATCH') throw new ReadOnlyViolation('InPost Buy: zapis tylko przez PATCH')
    if (!okPath(path) || !ZAPIS_SCIEZKI.has(path)) throw new ReadOnlyViolation(`InPost Buy: zapis poza dozwolonymi ścieżkami (${path.slice(0, 60)})`)
    const s = this.session
    let reauth = true
    for (;;) {
      const pauza = await s.przedZadaniem()
      if (pauza !== null) return { status: 429, body: null, retryAfterMs: pauza, nieWyslano: true }
      const token = await s.currentToken()
      await s.wait()
      const res = await fetchWithTimeout(
        s.fetchImpl,
        `${s.base}${path}`,
        { method: 'PATCH', headers: { Authorization: `Bearer ${token}`, Accept: 'application/json', 'Content-Type': 'application/json' }, body: JSON.stringify(body) },
        60_000,
      )
      s.zapamietajLimit(res.headers)
      if (res.status === 401 && reauth) {
        reauth = false
        s.forget(token)
        continue
      }
      let json: unknown = null
      try {
        const text = await res.text()
        json = text ? JSON.parse(text) : null
      } catch {
        json = null
      }
      const out: InpostBuyZapisWynik = { status: res.status, body: res.ok ? json : null }
      if (res.status === 429) out.retryAfterMs = retryAfterMsOf(res.headers.get('retry-after')) ?? s.doKoncaOkna() ?? INPOST_BUY_ODLOZENIE_429_MS
      if (!res.ok && json && typeof json === 'object') {
        const o = json as { errorCode?: unknown; errorMessage?: unknown }
        const b = [typeof o.errorCode === 'string' ? o.errorCode : '', typeof o.errorMessage === 'string' ? o.errorMessage : ''].filter(Boolean).join(': ')
        if (b) out.blad = b.slice(0, 200)
      }
      return out
    }
  }
}
