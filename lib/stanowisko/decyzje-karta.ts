// Które decyzje o braku karta zamówienia może zaproponować (czysta funkcja, bez bazy). Karta i serwis decyzji
// (lib/stanowisko/decyzje.ts) liczą etap tak samo jak rdzeń edycji (lib/rdzen/edycja.ts, `powodBlokadyEdycji`):
// zamówienie cofnięte ręcznie do „Do wyjaśnienia” jest na etapie sprzed cofnięcia (`statusBeforeClarify`). Bez tego
// spakowane zamówienie w „Do wyjaśnienia” wyglądało jak przed spakowaniem i karta oferowała „Zamień produkt”, którego
// rdzeń i tak nie wykona.
import type { OrderStatus, ShortageAction } from '@prisma/client'

/** Etapy, w których paczka jeszcze nie jest spakowana: wtedy wolno każdą decyzję o braku, potem tylko „Dośle później”. */
export const ETAPY_PRZED_SPAKOWANIEM: readonly OrderStatus[] = ['NOWE', 'DO_REALIZACJI', 'ZBIERANIE', 'ZEBRANE']

/** Etap zamówienia: dla „Do wyjaśnienia” status sprzed cofnięcia (brak zapisu = NOWE, jak w rdzeniu edycji). */
export function etapZamowienia(o: { status: OrderStatus; statusBeforeClarify?: OrderStatus | null }): OrderStatus {
  return o.status === 'DO_WYJASNIENIA' ? (o.statusBeforeClarify ?? 'NOWE') : o.status
}

export function przedSpakowaniem(o: { status: OrderStatus; statusBeforeClarify?: OrderStatus | null }): boolean {
  return ETAPY_PRZED_SPAKOWANIEM.includes(etapZamowienia(o))
}

export const POWOD_SPAKOWANE_DO_WYJASNIENIA = 'Zamówienie było już spakowane, zanim trafiło do „Do wyjaśnienia”: zamiany ani czekania na towar już nie zrobimy, zostaje „Dośle później”.'
export const POWOD_PACZKA_WYSZLA = 'Paczka już spakowana albo wysłana: zostaje tylko „Dośle później”.'
export const POWOD_BRAK_ROZLICZONY = 'Brak na tej pozycji jest już rozliczony (czeka na zwrot pieniędzy): zamiany nie zrobimy, zostaje „Dośle później”.'

export interface DecyzjeNaKarcie {
  /** Decyzje do pokazania w kolejności listy; zapisana zostaje na liście, żeby karta pokazała, co wybrano. */
  akcje: ShortageAction[]
  /** Czy pokazać okno „Zamień produkt” z wyszukiwarką zamiennika. */
  zamiana: boolean
  /** Dlaczego część decyzji jest niedostępna (po ludzku); null = wszystkie dostępne. */
  powod: string | null
}

const WSZYSTKIE: ShortageAction[] = ['WYSLIJ_RESZTE', 'DOSLIJ', 'POCZEKAJ', 'ZAMIEN']

/**
 * Decyzje dla jednej pozycji z brakiem. Konto w podglądzie zapisuje samą decyzję, więc dostaje wszystkie. W PRACY
 * po spakowaniu (wg etapu) albo bez otwartego braku (np. „wyślij resztę” wykonana, brak czeka na zwrot) zostaje
 * „Dośle później” — to samo, co przepuści serwis decyzji. Reguł rdzenia nie zmienia, tylko ich nie obiecuje.
 */
export function decyzjeNaKarcie(
  o: { mode: string; status: OrderStatus; statusBeforeClarify?: OrderStatus | null },
  p: { otwartyBrak: boolean; zapisana: ShortageAction | null },
): DecyzjeNaKarcie {
  if (o.mode !== 'PRACA') return { akcje: WSZYSTKIE, zamiana: true, powod: null }
  const powod = !przedSpakowaniem(o) ? (o.status === 'DO_WYJASNIENIA' ? POWOD_SPAKOWANE_DO_WYJASNIENIA : POWOD_PACZKA_WYSZLA) : !p.otwartyBrak ? POWOD_BRAK_ROZLICZONY : null
  if (!powod) return { akcje: WSZYSTKIE, zamiana: true, powod: null }
  return { akcje: WSZYSTKIE.filter((a) => a === 'DOSLIJ' || a === p.zapisana), zamiana: false, powod }
}
