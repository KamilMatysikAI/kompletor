// Token linku do pobrania treści cyfrowej. Wzór: reset hasła (lib/auth/reset-hasla.ts).
// 32 losowe bajty (base64url, 43 znaki): w bazie tylko SHA-256 (`tokenHash`), a sam token — wyłącznie do chwili
// wysyłki maila — zaszyfrowany kluczem głównym sekretów z AAD = firma + id dostarczenia. Worker poczty odszyfrowuje
// go do linku i zaraz czyści szyfrogram, więc kopia bazy nie daje działających linków.
import { createHash, randomBytes } from 'node:crypto'
import { tokenHash } from '../auth/sesje'
import { encryptionKeysFromEnv, openSecret, sealSecret, type Env } from '../sekrety'

const TOKEN_RE = /^[A-Za-z0-9_-]{43}$/

/** Czy tekst ma kształt tokenu (przed jakimkolwiek zapytaniem do bazy). */
export const czyKsztaltTokenu = (t: unknown): t is string => typeof t === 'string' && TOKEN_RE.test(t)

/** Skrót tokenu do wyszukania dostarczenia (ten sam SHA-256 co sesje i klucze API). */
export const skrotTokenu = (token: string): string => tokenHash(token)

const ref = (deliveryId: string) => `cyfrowe:${deliveryId}`

export interface TokenZapieczetowany {
  token: string
  tokenHash: string
  sealedToken: Uint8Array<ArrayBuffer>
  sealedIv: Uint8Array<ArrayBuffer>
  sealedTag: Uint8Array<ArrayBuffer>
  keyVersion: number
}

/** Nowy token dostarczenia: jawny (zwracany wywołującemu), skrót i szyfrogram do zapisania w wierszu. */
export function nowyToken(organizationId: string, deliveryId: string, env: Env = process.env): TokenZapieczetowany {
  const token = randomBytes(32).toString('base64url')
  const s = sealSecret(encryptionKeysFromEnv(env), organizationId, ref(deliveryId), token)
  return {
    token,
    tokenHash: skrotTokenu(token),
    sealedToken: new Uint8Array(s.ciphertext),
    sealedIv: new Uint8Array(s.iv),
    sealedTag: new Uint8Array(s.authTag),
    keyVersion: s.keyVersion,
  }
}

/** Odszyfrowanie tokenu z wiersza (worker poczty). Brak szyfrogramu = null. */
export function odpieczetujToken(
  organizationId: string,
  w: { id: string; sealedToken: Uint8Array | null; sealedIv: Uint8Array | null; sealedTag: Uint8Array | null; keyVersion: number | null },
  env: Env = process.env,
): string | null {
  if (!w.sealedToken || !w.sealedIv || !w.sealedTag || w.keyVersion == null) return null
  return openSecret(encryptionKeysFromEnv(env), organizationId, ref(w.id), { ciphertext: w.sealedToken, iv: w.sealedIv, authTag: w.sealedTag, keyVersion: w.keyVersion })
}

/** Pola, które czyszczą szyfrogram tokenu (po wysyłce, unieważnieniu albo wygaśnięciu). */
export const BEZ_SZYFROGRAMU = { sealedToken: null, sealedIv: null, sealedTag: null, keyVersion: null } as const

/**
 * Wersja linku do okazji planu maila (`link:<id dostarczenia>:<wersja>`): krótki skrót ze skrótu tokenu. „Wyślij
 * ponownie” zmienia token, więc zmienia wersję i daje nowy plan; ten sam link w kolejnym przebiegu ma tę samą wersję,
 * więc drugiego planu nie ma. W planie nie ma ani tokenu, ani skrótu, po którym strona pobierania szuka linku (sam
 * skrót ze skrótu nic nie otwiera). Karta zamówienia dopasowuje nią plan do bieżącego linku.
 */
export const wersjaLinku = (tokenHash: string): string => createHash('sha256').update(`wersja:${tokenHash}`).digest('hex').slice(0, 12)
