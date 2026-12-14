// Bramka API operatora (kontrakt docs/api-operatora.md). Operator to program, który prowadzi wiele firm na
// jednej instalacji (hosting, agencja): czyta listę firm i liczniki, zapisuje konto hostingu i przełączniki modułów.
//  - API istnieje tylko z ustawionym OPERATOR_API_TOKEN (min. 32 znaki); bez niego każda trasa odpowiada 404 i nie
//    zdradza, że API jest w kodzie.
//  - Token w `Authorization: Bearer`, porównanie skrótów SHA-256 w stałym czasie (`timingSafeEqual`).
//  - Limity w pamięci procesu, jak w API v1 (lib/api/klucze.ts): 120 żądań/min na instalację, 30 nieudanych prób
//    z jednego IP w 10 min = blokada złych prób z tego IP do końca okna; poprawny token przechodzi zawsze (r2),
//    a żądania bez adresu klienta (sieć wewnętrzna, brak X-Forwarded-For) nie są liczone.
//  - `Kompletor-Operator-Osoba` (opcjonalnie): kto w panelu operatora kliknął; trafia do historii firmy.
import { createHash, timingSafeEqual } from 'node:crypto'
import { apiError } from '@/lib/api/odpowiedzi'
import { clientIp } from '@/lib/auth/limiter'
import { RetryLimiter } from '@/lib/mcp/limity'

// clientIp() bez nagłówków proxy (jak UNKNOWN_IP w lib/api/klucze.ts; tamten moduł jest tylko serwerowy)
const UNKNOWN_IP = 'nieznany'

export const OPERATOR_TOKEN_MIN = 32
export const OPERATOR_PER_MINUTE = 120
export const OPERATOR_FAILED_PER_IP = 30
export const OPERATOR_FAILED_WINDOW_MS = 10 * 60_000
export const MAX_TRESC = 16 * 1024
export const OSOBA_HEADER = 'kompletor-operator-osoba'

class OperatorLimiters {
  readonly calls = new RetryLimiter(OPERATOR_PER_MINUTE, 60_000)
  readonly failed = new RetryLimiter(OPERATOR_FAILED_PER_IP, OPERATOR_FAILED_WINDOW_MS)
  readonly blockedUntil = new Map<string, number>()
}

let limiters = new OperatorLimiters()

/** Tylko testy: liczniki od zera. */
export function resetOperatorLimiters(): void {
  limiters = new OperatorLimiters()
}

const sha = (s: string) => createHash('sha256').update(s, 'utf8').digest()

/** Token operatora z env albo null (brak albo za krótki = API wyłączone). */
export function operatorToken(env: Record<string, string | undefined>): string | null {
  const t = (env['OPERATOR_API_TOKEN'] ?? '').trim()
  return t.length >= OPERATOR_TOKEN_MIN ? t : null
}

/** Porównanie w stałym czasie (skróty mają stałą długość, więc długość tokenu też nie przecieka). */
export function tokenPasuje(oczekiwany: string, podany: string | null): boolean {
  if (!podany) return false
  return timingSafeEqual(sha(oczekiwany), sha(podany))
}

export const nieZnaleziono = () => apiError(404, 'Nie znaleziono')
const brakTokenu = () => apiError(401, 'Brak albo zły token operatora', {}, { 'WWW-Authenticate': 'Bearer realm="Kompletor operator"' })
const tooMany = (sek: number) => apiError(429, 'Za dużo żądań, spróbuj później', { ponowZaSekund: sek }, { 'Retry-After': String(sek) })

/** Osoba z nagłówka: tylko bezpieczne znaki, max 64; pusta = sam „operator”. */
export function aktorOperatora(h: { get(name: string): string | null }): string {
  const osoba = (h.get(OSOBA_HEADER) ?? '').replace(/[^A-Za-z0-9@._+-]/g, '').slice(0, 64)
  return osoba ? `operator:${osoba}` : 'operator'
}

export interface OperatorContext {
  aktor: string
}

/**
 * Bramka każdej trasy /api/operator (strażnik w tests/operator-api.integration.test.ts): kontekst albo gotowa odpowiedź
 * błędu (404 / 401 / 429).
 */
export function requireOperator(req: Request, deps: { env?: Record<string, string | undefined>; now?: () => number } = {}): OperatorContext | Response {
  const token = operatorToken(deps.env ?? process.env)
  if (!token) return nieZnaleziono()
  const now = (deps.now ?? Date.now)()
  const auth = req.headers.get('authorization')
  const m = auth ? /^Bearer\s+(\S+)\s*$/i.exec(auth) : null
  // r2: poprawny token przechodzi zawsze, blokada IP dotyczy tylko złych prób. Token ma min. 32 znaki,
  // więc zgadywanie nie jest realne, a blokada poprawnego tokenu odcinałaby operatora (wspólny adres pośrednika).
  if (!tokenPasuje(token, m?.[1] ?? null)) {
    const ip = clientIp(req.headers)
    const blocked = limiters.blockedUntil.get(ip)
    if (blocked !== undefined) {
      if (blocked > now) return tooMany(Math.ceil((blocked - now) / 1000))
      limiters.blockedUntil.delete(ip)
    }
    // bez adresu klienta (sieć wewnętrzna) wszyscy dzieliliby jeden kubełek: bez liczenia, jak w lib/api/klucze.ts
    if (ip === UNKNOWN_IP) return brakTokenu()
    const sek = limiters.failed.hit(ip, now)
    if (sek !== null) {
      limiters.blockedUntil.set(ip, now + OPERATOR_FAILED_WINDOW_MS)
      if (limiters.blockedUntil.size > 10_000) limiters.blockedUntil.delete(limiters.blockedUntil.keys().next().value as string)
      return tooMany(Math.ceil(OPERATOR_FAILED_WINDOW_MS / 1000))
    }
    return brakTokenu()
  }
  const sek = limiters.calls.hit('instalacja', now)
  if (sek !== null) return tooMany(sek)
  return { aktor: aktorOperatora(req.headers) }
}

export class TrescError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message)
  }
}

/** Treść JSON żądania z limitem 16 KB (413) i błędem składni (400). */
export async function trescJson(req: Request): Promise<unknown> {
  const len = Number(req.headers.get('content-length') ?? '0')
  if (len > MAX_TRESC) throw new TrescError('Za duża treść żądania', 413)
  // treść czytana strumieniem z licznikiem: żądanie bez Content-Length (albo z zaniżonym) nie wczyta do pamięci więcej
  // niż limit + jeden kawałek
  const czesci: Uint8Array[] = []
  let bajty = 0
  if (req.body) {
    const reader = req.body.getReader()
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      bajty += value.byteLength
      if (bajty > MAX_TRESC) {
        await reader.cancel().catch(() => {})
        throw new TrescError('Za duża treść żądania', 413)
      }
      czesci.push(value)
    }
  }
  const raw = Buffer.concat(czesci).toString('utf8')
  try {
    return JSON.parse(raw) as unknown
  } catch {
    throw new TrescError('Treść żądania nie jest poprawnym JSON', 400)
  }
}
