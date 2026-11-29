// Hasła użytkowników: argon2id (parametry OWASP 2024: 19 MiB, 2 iteracje). Hasło nigdy nie trafia do logów.
import { randomBytes } from 'node:crypto'
import { hash, verify } from '@node-rs/argon2'
import { Semaphore, SemaphoreFullError } from './limiter'

const OPTS = { memoryCost: 19456, timeCost: 2, parallelism: 1 } as const
export const MIN_PASSWORD_LENGTH = 12
/** Najdłuższe hasło (znaki). Dłuższe nie trafia do argon2 nigdy: porównanie idzie na stałym krótkim tekście. */
export const MAX_PASSWORD_LENGTH = 1024
/** Najwyżej 4 obliczenia argon2 naraz w procesie (≈ 76 MiB) i najwyżej 32 czekające; ponad to odmowa od razu. */
export const ARGON_MAX_QUEUE = 32
export const argonGate = new Semaphore(4, ARGON_MAX_QUEUE)
/** Kolejka argon2 pełna: wywołujący odmawia tym samym komunikatem co przy złym haśle i niczego nie liczy do blokady. */
export { SemaphoreFullError as ArgonBusyError }

// stały tekst do porównania zamiast hasła spoza limitu długości (czas jak przy zwykłej próbie, bez treści klienta)
const OVERSIZE_STAND_IN = 'haslo-poza-limitem'

export async function hashPassword(password: string): Promise<string> {
  if (password.length < MIN_PASSWORD_LENGTH) throw new Error(`Hasło musi mieć co najmniej ${MIN_PASSWORD_LENGTH} znaków`)
  if (password.length > MAX_PASSWORD_LENGTH) throw new Error(`Hasło może mieć najwyżej ${MAX_PASSWORD_LENGTH} znaków`)
  return argonGate.run(() => hash(password, OPTS)) // domyślnie Argon2id
}

/**
 * Porównanie hasła ze skrótem. Hasło dłuższe niż MAX_PASSWORD_LENGTH: porównanie na stałym krótkim tekście i zawsze
 * `false`. Pełna kolejka argon2: `ArgonBusyError` (nie `false`, żeby przeciążenie nie liczyło się jako złe hasło).
 */
export async function verifyPassword(stored: string, password: string): Promise<boolean> {
  const oversize = password.length > MAX_PASSWORD_LENGTH
  const input = oversize ? OVERSIZE_STAND_IN : password
  try {
    const ok = await argonGate.run(() => verify(stored, input))
    return ok && !oversize
  } catch (e) {
    if (e instanceof SemaphoreFullError) throw e
    return false
  }
}

// Hash do porównania, gdy konta nie ma — czas odpowiedzi nie zdradza, czy e-mail istnieje.
let dummy: Promise<string> | null = null
// Odmowa (pełna kolejka argon2) nie zostaje zapamiętana: następne wywołanie liczy skrót od nowa.
export function dummyHash(): Promise<string> {
  if (!dummy) {
    const p = hashPassword(randomBytes(24).toString('base64url'))
    dummy = p
    p.catch(() => {
      if (dummy === p) dummy = null
    })
  }
  return dummy
}

/** Hasło startowe: 20 znaków bez mylących (0/O, 1/l/I), wypisywane tylko w terminalu przez CLI. */
export function generatePassword(length = 20): string {
  const alphabet = 'abcdefghijkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789'
  const bytes = randomBytes(length * 2)
  let out = ''
  for (let i = 0; i < bytes.length && out.length < length; i++) {
    const b = bytes[i]!
    if (b < 256 - (256 % alphabet.length)) out += alphabet[b % alphabet.length]
  }
  if (out.length < length) return generatePassword(length)
  return out
}
