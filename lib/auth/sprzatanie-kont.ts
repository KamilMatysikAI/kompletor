// Sprzątanie kont całej instalacji: wygasłe i porzucone sesje, wygasłe i cofnięte zaproszenia, stare linki
// resetu hasła, niepotwierdzone rejestracje firm starsze niż 30 dni (lib/hosting/rejestracja.ts; poza hostingiem tabela
// rejestracji jest pusta, krok nic nie usuwa). Worker woła raz na dobę (worker/index.ts), CLI `npm run uzytkownik --
// sprzataj` na żądanie. Polityka prywatności hostingu obiecuje usunięcie wygasłych sesji, zaproszeń, linków
// i niepotwierdzonych rejestracji najpóźniej po 30 dniach. Klient systemowy z parametru (tabele Session, Invitation,
// PasswordReset, Registration mają politykę „nikt” dla roli aplikacji).
// Każdy krok osobno: błąd jednego nie zatrzymuje pozostałych, trafia do `bledy` (worker wypisuje je w logu).
import type { PrismaClient } from '@prisma/client'
import { sprzatajRejestracje } from '../hosting/rejestracja'
import { sprzatajResety } from './reset-hasla'
import { purgeExpiredSessions } from './sesje'
import { purgeInvitations } from './zaproszenia'

/** Co ile worker sprząta konta (doba). */
export const SPRZATANIE_KONT_CO_MS = 24 * 3600_000

export interface WynikSprzataniaKont {
  sesje: number | null
  zaproszenia: number | null
  resety: number | null
  rejestracje: number | null
  bledy: string[]
}

export async function sprzatajKonta(sys: PrismaClient, now = new Date()): Promise<WynikSprzataniaKont> {
  const wynik: WynikSprzataniaKont = { sesje: null, zaproszenia: null, resety: null, rejestracje: null, bledy: [] }
  const kroki: [keyof Omit<WynikSprzataniaKont, 'bledy'>, () => Promise<number>][] = [
    ['sesje', () => purgeExpiredSessions(sys, now)],
    ['zaproszenia', () => purgeInvitations(sys, now)],
    ['resety', () => sprzatajResety(sys, now)],
    ['rejestracje', () => sprzatajRejestracje(sys, now)],
  ]
  for (const [pole, krok] of kroki) {
    try {
      wynik[pole] = await krok()
    } catch (e) {
      wynik.bledy.push(`${pole}: ${e instanceof Error ? e.message : String(e)}`)
    }
  }
  return wynik
}

/** Czy pora na kolejne sprzątanie (pierwsze od razu po starcie workera). */
export const poraSprzatania = (nowMs: number, ostatnieMs: number): boolean => nowMs - ostatnieMs >= SPRZATANIE_KONT_CO_MS
