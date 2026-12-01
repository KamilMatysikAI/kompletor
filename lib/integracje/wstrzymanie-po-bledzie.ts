// Wstrzymanie zadania okresowego po błędzie trwałym integracji (brak uprawnienia, wygasłe konto, odrzucony typ treści).
// Zamiast powtarzać to samo wywołanie co kilka minut bez końca: jeden alert na sprawę i rosnący odstęp między próbami
// (15 min, 30 min, 1 h… do doby). Stan żyje w wierszu tego alertu (`Alert.data`), więc bez nowej tabeli: otwarty alert =
// sprawa trwa. Zamknięcie (udany odczyt albo zdarzenie naprawcze: ponowne połączenie konta, zapis ustawień) zdejmuje
// klucz deduplikacji, więc następny przebieg próbuje od razu, a nowy błąd to nowy wiersz z własnym powiadomieniem
// (wysyłka i pulpit widzą go jak każdy świeży alert, a nie jak stary wiersz sprzed tygodni).
import type { Prisma, PrismaClient } from '@prisma/client'
import { alert } from '../rdzen/stan'
import { obiekt } from '../pomocniki/json'

export const PIERWSZA_PAUZA_MS = 15 * 60_000
export const NAJDLUZSZA_PAUZA_MS = 24 * 3600_000

type Db = Pick<PrismaClient, 'alert' | '$executeRaw'>

/** Odstęp po `proba`-tej nieudanej próbie: 15 min · 2^(proba−1), najwyżej doba. */
export function pauzaPoProbie(proba: number): number {
  return Math.min(NAJDLUZSZA_PAUZA_MS, PIERWSZA_PAUZA_MS * 2 ** Math.max(0, Math.min(proba - 1, 20)))
}

/** Do kiedy sprawa jest wstrzymana; null = można próbować (brak otwartego alertu albo odstęp minął). */
export async function wstrzymaneDo(db: Pick<PrismaClient, 'alert'>, klucz: string, now: Date): Promise<Date | null> {
  const a = await db.alert.findFirst({ where: { dedupeKey: klucz, closedAt: null }, select: { data: true } })
  if (!a) return null
  const nastepna = Date.parse(String(obiekt(a.data)['nastepnaProba'] ?? ''))
  return Number.isFinite(nastepna) && nastepna > now.getTime() ? new Date(nastepna) : null
}

/**
 * Zapis kolejnej nieudanej próby: pierwszy raz alert (jeden na sprawę), potem licznik, termin następnej próby i aktualna
 * treść (przyczyna mogła się zmienić, np. 406 → 403) w tym samym otwartym wierszu.
 */
export async function zapiszBladTrwaly(
  db: Db,
  o: { kind: string; ref: string; klucz: string; wiadomosc: string; now: Date },
): Promise<{ proba: number; nastepnaProba: Date; nowyAlert: boolean }> {
  const nowyAlert = await alert(db as PrismaClient, o.kind, o.ref, o.wiadomosc, o.klucz)
  const a = await db.alert.findFirst({ where: { dedupeKey: o.klucz, closedAt: null }, select: { id: true, data: true } })
  const poprzednie = a && !nowyAlert ? Number(obiekt(a.data)['proby'] ?? 0) : 0
  const proba = (Number.isInteger(poprzednie) && poprzednie > 0 ? poprzednie : 0) + 1
  const nastepnaProba = new Date(o.now.getTime() + pauzaPoProbie(proba))
  if (a) {
    await db.alert.update({
      where: { id: a.id },
      data: { message: o.wiadomosc.slice(0, 2000), data: { ...obiekt(a.data), proby: proba, nastepnaProba: nastepnaProba.toISOString() } as Prisma.InputJsonValue },
    })
  }
  return { proba, nastepnaProba, nowyAlert }
}

/**
 * Sukces po błędzie albo naprawa po stronie użytkownika: zamyka otwarty alert sprawy i zwalnia klucz (następny błąd =
 * nowy alert z powiadomieniem i pierwszą, krótką pauzą). Bez otwartego alertu nic nie robi; true = coś zamknięto.
 */
export async function zakonczBladTrwaly(db: Pick<PrismaClient, 'alert'>, klucz: string, now: Date): Promise<boolean> {
  return (await db.alert.updateMany({ where: { dedupeKey: klucz, closedAt: null }, data: { closedAt: now, dedupeKey: null } })).count > 0
}
