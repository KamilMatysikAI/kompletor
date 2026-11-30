// Progi akcji masowych listy zamówień. Osobny plik bez importów bazy, bo czyta go też
// pasek akcji w przeglądarce (komunikat „pójdzie w tle” i limit przed wysłaniem).
// Przesyłki i etykiety to żądania do przewoźnika albo stanowiska druku (1–5 s każde), więc idą w tle już od 10
// zamówień (interfejs z limitem czasu żądania kolejkuje dłuższą pracę) i mają twardszy limit: 200 przesyłek × 5 s
// mieści się w godzinie, po której kolejka uznaje zadanie za porzucone.
export const RODZAJE = ['STATUS', 'PRZESYLKI', 'ETYKIETY'] as const
export type RodzajAkcji = (typeof RODZAJE)[number]

export const NAZWA_AKCJI: Record<RodzajAkcji, string> = {
  STATUS: 'Zmiana statusu',
  PRZESYLKI: 'Utworzenie przesyłek',
  ETYKIETY: 'Druk etykiet',
}

/** Od tylu zamówień akcja idzie w tle (wiersz z postępem + zadanie kolejki), poniżej od razu w żądaniu. */
export const PROG_TLA: Record<RodzajAkcji, number> = { STATUS: 50, PRZESYLKI: 10, ETYKIETY: 10 }

/** Najwięcej zamówień w jednej akcji danego rodzaju. */
export const MAKS_AKCJI: Record<RodzajAkcji, number> = { STATUS: 1000, PRZESYLKI: 200, ETYKIETY: 200 }

/** Najwięcej identyfikatorów przyjmowanych z formularza (największy z limitów). */
export const MAKS_ZAMOWIEN = Math.max(...Object.values(MAKS_AKCJI))

/** Przedrostek wartości statusu „z całą ścieżką” (`S:<cel>`, `S:F:<klucz>`; ten sam co na karcie). */
export const PREFIKS_STATUSU_SCIEZKI = 'S:'
export const jestStatusSciezki = (status: unknown): boolean => typeof status === 'string' && status.startsWith(PREFIKS_STATUSU_SCIEZKI)

/**
 * Zmiana statusu z całą ścieżką to na zamówienie spakowanie (faktura, rozchód, blokady) i 1–3 przejścia, nie jedno
 * UPDATE, więc progi jak przesyłki: w tle od 10 zamówień, najwyżej 200 w jednym zleceniu (jedno kliknięcie nie zleci
 * tysiąca faktur).
 */
export const PROG_TLA_SCIEZKI = 10
export const MAKS_SCIEZKI = 200

export function progTla(rodzaj: RodzajAkcji, status?: unknown): number {
  return rodzaj === 'STATUS' && jestStatusSciezki(status) ? PROG_TLA_SCIEZKI : PROG_TLA[rodzaj]
}

export function maksAkcji(rodzaj: RodzajAkcji, status?: unknown): number {
  return rodzaj === 'STATUS' && jestStatusSciezki(status) ? MAKS_SCIEZKI : MAKS_AKCJI[rodzaj]
}
