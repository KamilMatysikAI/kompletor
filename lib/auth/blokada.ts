// Blokada konta a adres klienta (pamięć procesu, bez bazy).
//
// Blokada konta (lib/auth/sesje.ts: MAX_FAILED złych haseł = LOCK_MS blokady na wierszu User) chroni przed zgadywaniem
// hasła z jednego adresu albo małej puli. Sama w sobie dawała jednak obcemu, który zna tylko e-mail, sposób na trzymanie
// konta zablokowanego bez końca (5 złych haseł co 15 minut odcinało też właściciela z dobrym hasłem).
//
// Dlatego w czasie blokady adres klienta, który w ostatnim oknie (LOCK_MS) nie miał złej próby na TO konto, dostaje
// sprawdzenie hasła:
// - dobre hasło = logowanie przechodzi, blokada zostaje dla pozostałych adresów (nie jest zdejmowana ani przedłużana);
// - złe hasło = adres jest zapamiętany jako błędny na LOCK_MS i do końca okna nie dostaje kolejnego sprawdzenia;
//   licznik konta w bazie nie rośnie, więc blokada się nie przedłuża.
// Adres „nieznany” (brak nagłówków proxy, wspólny kubełek) nigdy nie dostaje przepustki.
//
// Ile prób zyskuje napastnik: bez tej przepustki MAX_FAILED (5) haseł na 15 minut na konto, z dowolnej liczby adresów.
// Z przepustką: 5 + min(N, LOCKED_FRESH_IP_MAX) na okno blokady, gdzie N to liczba adresów, które w ostatnich 15 minutach
// nie miały złej próby na to konto. Czyli najwyżej 5 + 10 = 15 haseł na 15 minut (1 440 na dobę zamiast 480), niezależnie
// od wielkości puli adresów. Limit per adres (20 prób na minutę, lib/auth/logowanie.ts) obowiązuje dalej.
// Cena limitu: kto ma więcej niż LOCKED_FRESH_IP_MAX adresów i zużyje je wszystkie w czasie blokady, odcina właściciela do
// końca tej blokady (próg znacznie wyższy niż „zna e-mail”). Istniejące sesje i „Zakończ pozostałe sesje” działają bez zmian.
//
// Liczniki żyją w pamięci jednego procesu (jak limit per adres): przy kilku instancjach liczą się per instancja, a restart je
// zeruje (wtedy zostaje zwykła blokada z bazy). Liczba kluczy jest ograniczona; przy zalaniu kluczami wypadają najstarsze,
// a próg LOCKED_FRESH_IP_MAX trzyma osobny, mały licznik per konto.
import { SlidingLimiter } from './limiter'

/** Czas blokady konta po MAX_FAILED złych hasłach (lib/auth/sesje.ts) i okno pamięci złych prób per adres. */
export const LOCK_MS = 15 * 60_000

/** Najwięcej złych prób z „nowych” adresów na jedno konto w czasie jednej blokady. */
export const LOCKED_FRESH_IP_MAX = 10
export const UNKNOWN_IP = 'nieznany'

// zła próba per (konto, adres), pamiętana przez LOCK_MS
const pairFailures = new SlidingLimiter(Number.MAX_SAFE_INTEGER, LOCK_MS, 50_000)
// złe próby z „nowych” adresów w czasie blokady, per konto
const freshFailures = new SlidingLimiter(Number.MAX_SAFE_INTEGER, LOCK_MS, 20_000)

const pairKey = (userId: string, ip: string) => `${userId}|${ip}`

function knownIp(ip: string | null | undefined): ip is string {
  return !!ip && ip !== UNKNOWN_IP
}

/** Zła próba hasła na konto z adresu (zawsze, także poza blokadą). */
export function recordFailure(userId: string, ip: string | null | undefined, now: Date): void {
  if (knownIp(ip)) pairFailures.record(pairKey(userId, ip), now.getTime())
}

/**
 * Rezerwacja sprawdzenia hasła w czasie blokady konta: sprawdzenie przepustki i zapis złej próby w jednym kroku
 * synchronicznym, PRZED porównaniem hasła. Równoległe żądania z jednego adresu nie przejdą razem (drugie widzi już zapis),
 * a seria z wielu adresów nie przekroczy LOCKED_FRESH_IP_MAX. false = brak przepustki.
 * Dobre hasło albo przeciążenie argon2 oddaje rezerwację przez `releaseLockedAttempt` (z tym samym `now`).
 */
export function reserveLockedAttempt(userId: string, ip: string | null | undefined, now: Date): boolean {
  if (!knownIp(ip)) return false
  const t = now.getTime()
  if (pairFailures.count(pairKey(userId, ip), t) > 0) return false
  if (freshFailures.count(userId, t) >= LOCKED_FRESH_IP_MAX) return false
  pairFailures.record(pairKey(userId, ip), t)
  freshFailures.record(userId, t)
  return true
}

/** Zwrot rezerwacji z `reserveLockedAttempt` (dobre hasło albo hasło nie zostało sprawdzone). */
export function releaseLockedAttempt(userId: string, ip: string, now: Date): void {
  const t = now.getTime()
  pairFailures.undo(pairKey(userId, ip), t)
  freshFailures.undo(userId, t)
}

// porównania hasła w toku na konto bez blokady (złe próby trafiają do bazy dopiero po porównaniu)
const openInFlight = new Map<string, number>()

/**
 * Rezerwacja porównania hasła na konto bez blokady: złe próby zapisane w bazie plus porównania w toku najwyżej `max`
 * (MAX_FAILED). Bez tego seria równoległych żądań, które przeczytały konto jako otwarte, porównywała prawdziwy skrót
 * tyle razy, ile mieściła kolejka argon2, zanim piąta zła próba założyła blokadę. false = porównanie odmówione.
 * Każde `true` wymaga `releaseOpenCheck` (po zapisie złej próby w bazie albo po dobrym haśle).
 */
export function reserveOpenCheck(userId: string, failedInDb: number, max: number): boolean {
  const n = openInFlight.get(userId) ?? 0
  if (failedInDb + n >= max) return false
  openInFlight.set(userId, n + 1)
  return true
}

export function releaseOpenCheck(userId: string): void {
  const n = (openInFlight.get(userId) ?? 0) - 1
  if (n > 0) openInFlight.set(userId, n)
  else openInFlight.delete(userId)
}

/** Czy adres nie miał złej próby na to konto w ostatnim oknie (dobre hasło może przejść mimo blokady). */
export function cleanIp(userId: string, ip: string | null | undefined, now: Date): boolean {
  return knownIp(ip) && pairFailures.count(pairKey(userId, ip), now.getTime()) === 0
}

/** Testy: czysty stan liczników. */
export function resetLoginFailureMemory(): void {
  pairFailures.clear()
  freshFailures.clear()
  openInFlight.clear()
}
