// Progi i nazwy akcji masowych listy przesyłek. Osobny plik bez importów bazy, bo czyta go też pasek
// akcji i pasek postępu w przeglądarce (jak lib/zamowienia/masowo-progi.ts).
export const RODZAJE_PRZESYLEK = ['PRZESYLKI_DRUK', 'PRZESYLKI_ANULUJ'] as const
export type RodzajPrzesylek = (typeof RODZAJE_PRZESYLEK)[number]

export const NAZWA_AKCJI_PRZESYLEK: Record<RodzajPrzesylek, string> = { PRZESYLKI_DRUK: 'Druk etykiet', PRZESYLKI_ANULUJ: 'Anulowanie przesyłek' }
/** Od tylu przesyłek akcja idzie w tle (druk i anulowanie to 1–5 s na przesyłkę). */
export const PROG_TLA_PRZESYLEK = 10
/** Najwięcej przesyłek w jednej akcji (grudzień: do 1 630 zamówień w miesiącu, jeden dzień to kilkaset). */
export const MAKS_PRZESYLEK = 500
/** Najwięcej etykiet w jednym pliku PDF i przesyłek w jednym protokole (pobranie w żądaniu, bez kolejki; lista wysyłkowa ma limit 200 zamówień). */
export const MAKS_PLIKU = 200

export const POWOD_BEZ_UPRAWNIENIA_ETYKIETY = 'Etykiety drukuje osoba z dostępem do stanowiska pakowania.'
export const POWOD_BEZ_ETYKIETY = 'Etykieta nie została pobrana: „Pobierz etykietę” na karcie zamówienia.'
/** dodatkowa przesyłka: „Pobierz etykietę od przewoźnika” stoi przy niej w bloku „Przesyłki” karty */
export const POWOD_BEZ_ETYKIETY_DODATKOWEJ = 'Etykieta tej dodatkowej przesyłki nie została pobrana: „Pobierz etykietę od przewoźnika” przy tej przesyłce na karcie zamówienia (blok „Przesyłki”).'

/**
 * Powód nieaktywnego „Etykieta”/„Drukuj” przy jednej przesyłce (lista przesyłek i blok „Przesyłki” karty
 * zamówienia, te same bramki co serwer); null = wolno. `wylaczone` = powód konta z wyłączonym nadawaniem.
 * Status zamówienia (np. Wysłane, Odebrane) nie blokuje: liczy się tylko stan przesyłki i zapisany plik.
 */
/** Paczka nadana poza Kompletorem (numer wpisany ręcznie): etykietę wydrukował przewoźnik, tu jej nie ma. */
export const POWOD_RECZNA_ETYKIETA = 'Paczka nadana poza Kompletorem: etykieta jest u przewoźnika, Kompletor jej nie drukuje.'

export function powodEtykietyPrzesylki(p: { mozeMagazyn: boolean; wylaczone: string | null; stan: string; etykieta: boolean; dodatkowa?: boolean; reczna?: boolean }): string | null {
  if (!p.mozeMagazyn) return POWOD_BEZ_UPRAWNIENIA_ETYKIETY
  // przed wyłącznikiem konta: przesyłka ręczna nie ma konta przewoźnika w regułach, więc „nadawanie wyłączone” by myliło
  if (p.reczna) return POWOD_RECZNA_ETYKIETA
  if (p.wylaczone) return p.wylaczone
  if (p.stan === 'ANULOWANA') return 'Przesyłka anulowana: etykieta nie nadaje się do nadania.'
  if (p.stan !== 'UTWORZONA') return 'Przesyłka nie jest utworzona u przewoźnika.'
  if (!p.etykieta) return p.dodatkowa ? POWOD_BEZ_ETYKIETY_DODATKOWEJ : POWOD_BEZ_ETYKIETY
  return null
}
