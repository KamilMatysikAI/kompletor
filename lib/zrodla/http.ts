// Wspólne: limit tempa, ponawianie z backoffem, timeout. Bez logowania nagłówków i treści żądań (sekrety).

export type FetchLike = (url: string, init?: RequestInit) => Promise<Response>

export class ReadOnlyViolation extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'ReadOnlyViolation'
  }
}

export class SourceError extends Error {
  constructor(
    message: string,
    readonly retryable: boolean,
    /** kod HTTP odpowiedzi, gdy błąd pochodzi z odpowiedzi serwera (brak = sieć, timeout, zła treść). */
    readonly httpStatus?: number,
  ) {
    super(message)
    this.name = 'SourceError'
  }
}

export const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))

/** Pilnuje minimalnego odstępu między żądaniami jednego klienta (limity BL, wFirmy, Mirakl). */
export class Throttle {
  private last = 0 // zarezerwowany termin ostatniego wywołania
  private lastStart = 0 // faktyczny start ostatniego wywołania
  constructor(private readonly minIntervalMs: number) {}
  async wait(): Promise<void> {
    // rezerwacja terminu przed czekaniem: równoległe wywołania (dwa zadania na wspólnym odstępie konta) nie strzelają razem
    const at = Math.max(Date.now(), this.last + this.minIntervalMs)
    this.last = at
    // odstęp liczony też od FAKTYCZNEGO startu poprzedniego wywołania: spóźniony start poprzednika (zegar, obciążenie)
    // nie skraca przerwy, a timer budzący kilka ms przed terminem nie wypuszcza za wcześnie
    for (;;) {
      const now = Date.now()
      const target = Math.max(at, this.lastStart + this.minIntervalMs)
      if (now >= target) break
      await sleep(target - now)
    }
    this.lastStart = Date.now()
    if (this.lastStart > this.last) this.last = this.lastStart
  }
}

export interface RetryOptions {
  attempts: number
  baseDelayMs: number
}

/**
 * Ponawia tylko błędy oznaczone jako przejściowe: SourceError.retryable (w tym błąd sieci i timeout z
 * fetchWithTimeout) i AbortError. Błąd w kodzie (SyntaxError z res.json(), TypeError) leci od razu.
 */
export async function withRetry<T>(fn: () => Promise<T>, opts: RetryOptions): Promise<T> {
  let lastErr: unknown
  for (let i = 0; i < opts.attempts; i++) {
    try {
      return await fn()
    } catch (e) {
      lastErr = e
      const retryable = e instanceof SourceError ? e.retryable : (e as { name?: string } | null)?.name === 'AbortError'
      if (!retryable || i === opts.attempts - 1) throw e
      await sleep(opts.baseDelayMs * 2 ** i)
    }
  }
  throw lastErr
}

/**
 * Sufit treści jednej odpowiedzi kanału albo przewoźnika. Etykiety wielopaczkowe w base64 i strony list mieszczą się z
 * zapasem; znane duże odpowiedzi (eksport katalogu) podnoszą go przez `maxBajtow`.
 */
export const DOMYSLNY_LIMIT_ODPOWIEDZI_B = 32 * 1024 * 1024

const mb = (b: number) => `${Math.round((b / (1024 * 1024)) * 10) / 10} MB`

/** Statusy, przy których Response nie może mieć treści (konstruktor rzuca). */
const BEZ_TRESCI = new Set([101, 204, 205, 304])

/**
 * `fetch` z limitem czasu i rozmiaru. Limit czasu obejmuje całe czytanie treści, nie tylko nagłówki: zwracana
 * odpowiedź ma treść przepuszczaną przez strumień, który pilnuje tego samego zegara i sufitu bajtów, więc wywołujący
 * czytają ją jak zwykle (`json()`, `text()`, `arrayBuffer()`, `body.getReader()`). Przekroczony czas albo zerwane
 * połączenie w trakcie treści = przejściowy SourceError; za duża treść = SourceError bez ponawiania, reszta nie jest
 * pobierana. Zegar staje, gdy treść jest przeczytana do końca albo anulowana.
 */
export async function fetchWithTimeout(
  fetchImpl: FetchLike,
  url: string,
  init: RequestInit,
  timeoutMs: number,
  opcje: { maxBajtow?: number } = {},
): Promise<Response> {
  const limit = opcje.maxBajtow ?? DOMYSLNY_LIMIT_ODPOWIEDZI_B
  const ctrl = new AbortController()
  let poCzasie = false
  const t = setTimeout(() => {
    poCzasie = true
    ctrl.abort()
  }, timeoutMs)
  let res: Response
  try {
    res = await fetchImpl(url, { ...init, signal: ctrl.signal })
  } catch (e) {
    clearTimeout(t)
    throw new SourceError(`błąd sieci: ${e instanceof Error ? e.message : String(e)}`, true)
  }
  // atrapa w testach albo odpowiedź bez treści: nic do pilnowania
  const zrodlo = res?.body
  if (!zrodlo || typeof (zrodlo as ReadableStream<Uint8Array>).getReader !== 'function' || BEZ_TRESCI.has(res.status)) {
    clearTimeout(t)
    return res
  }
  const reader = zrodlo.getReader()
  const poLimicieCzasu = () => new SourceError(`przekroczony czas odpowiedzi (${timeoutMs} ms)`, true)
  const przerwanie = new Promise<never>((_, odrzuc) => {
    const koniec = () => odrzuc(poLimicieCzasu())
    if (ctrl.signal.aborted) koniec()
    else ctrl.signal.addEventListener('abort', koniec, { once: true })
  })
  przerwanie.catch(() => undefined)
  const zaDuza = () => new SourceError(`odpowiedź większa niż ${mb(limit)}`, false)
  const deklarowana = Number(res.headers.get('content-length') ?? '')
  let bajty = 0
  const tresc = new ReadableStream<Uint8Array>({
    async pull(c) {
      try {
        if (Number.isFinite(deklarowana) && deklarowana > limit) throw zaDuza()
        // wyścig z zegarem: atrapa strumienia albo serwer, który nie reaguje na przerwanie, też kończy się w czasie
        const r = await Promise.race([reader.read(), przerwanie])
        if (r.done) {
          clearTimeout(t)
          c.close()
          return
        }
        bajty += r.value.byteLength
        if (bajty > limit) throw zaDuza()
        c.enqueue(r.value)
      } catch (e) {
        clearTimeout(t)
        ctrl.abort()
        reader.cancel().catch(() => undefined)
        c.error(e instanceof SourceError ? e : poCzasie ? poLimicieCzasu() : new SourceError(`przerwana odpowiedź: ${e instanceof Error ? e.message : String(e)}`, true))
      }
    },
    cancel(powod) {
      clearTimeout(t)
      return reader.cancel(powod).catch(() => undefined)
    },
  })
  return new Response(tresc, { status: res.status, statusText: res.statusText, headers: res.headers })
}
