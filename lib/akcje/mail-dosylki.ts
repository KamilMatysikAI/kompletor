// Wyłącznik maila do klienta o drugiej paczce (dosyłce): „Druga paczka w drodze” po wysłaniu dosyłki.
// Moduł bez zależności wartościowych (tylko typy), żeby silnik planu, wysyłka poczty i ekrany mogły go importować bez
// ryzyka cyklu importów (wzór: lib/akcje/maile-zwrotow.ts).
//
// Ustawienie firmy: `Organization.settings.akcje.mailDosylki` = true oraz `akcje.mailDosylkiOd` = chwila włączenia
// (ISO). Chwila włączenia zapisuje się przy każdym przejściu wyłączony → włączony; mail dotyczy tylko dosyłek wysłanych
// od tej chwili, więc włączenie nie rozsyła maili o paczkach wysłanych wcześniej. Flaga bez poprawnej daty (np. ręczny
// wpis w bazie) liczy się jak wyłączona. Domyślnie (firma bez ustawienia) wyłączone.
import type { Prisma, PrismaClient } from '@prisma/client'

/** Reguła maila o drugiej paczce (działa tylko z włączonym wyłącznikiem firmy). */
export const REGULA_DOSYLKI = 'mail.dosylka-wyslana' as const

function akcjeZUstawien(settings: Prisma.JsonValue | null | undefined): Record<string, unknown> {
  const s = settings && typeof settings === 'object' && !Array.isArray(settings) ? (settings as Record<string, unknown>) : {}
  const a = s['akcje']
  return a && typeof a === 'object' && !Array.isArray(a) ? (a as Record<string, unknown>) : {}
}

/**
 * Chwila włączenia maila o drugiej paczce albo null, gdy wyłączone: wymaga jawnego `mailDosylki` = true i poprawnej
 * daty `mailDosylkiOd`.
 */
export function mailDosylkiOd(settings: Prisma.JsonValue | null | undefined): Date | null {
  const a = akcjeZUstawien(settings)
  if (a['mailDosylki'] !== true) return null
  const od = a['mailDosylkiOd']
  if (typeof od !== 'string') return null
  const d = new Date(od)
  return Number.isNaN(d.getTime()) ? null : d
}

/** Czy mail o drugiej paczce działa dla firmy (flaga i data włączenia). */
export function mailDosylkiWlaczony(settings: Prisma.JsonValue | null | undefined): boolean {
  return mailDosylkiOd(settings) !== null
}

/** Chwila włączenia maila o drugiej paczce dla firmy klienta `db` (jedno zapytanie); null = wyłączone. */
export async function mailDosylkiFirmy(db: PrismaClient): Promise<Date | null> {
  const org = await db.organization.findFirst({ select: { settings: true } })
  return mailDosylkiOd(org?.settings)
}
