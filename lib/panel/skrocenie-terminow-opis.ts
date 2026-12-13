// Zasady rezerwacji → „Nieopłacone już złożone”: dane podglądu i komunikaty dla formularza.
// Daty sformatowane po stronie serwera (czas polski), żeby klient nie liczył stref.
import type { Policy } from '@/lib/rdzen/polityka'
import type { PodgladSkrocenia, WynikSkrocenia } from '@/lib/rdzen/skrocenie-terminow-zlozonych'
import { numerDoPokazania } from './format'

export interface PozycjaPodgladu {
  id: string
  numer: string
  zlozone: string
  staryTermin: string
  nowyTermin: string
  sztuk: number
  poTerminie: boolean
  /** „DD.MM”: termin anulowania, który klient dostał w mailu z przypomnieniem (null = przypomnienie nie wyszło) */
  klientDostalTermin: string | null
  /** domyślnie odznaczone: klient ma na piśmie starszą datę albo zamówienie nie trzyma towaru */
  domyslnieOdznaczone: boolean
}

export interface PodgladDoPokazania {
  pozycje: PozycjaPodgladu[]
  /** jedna linia o pominiętych (null = nic nie pominięto) */
  pominiete: string | null
  wersja: string
}

export type StanSkrocenia =
  | { etap: 'zamkniety' }
  | { etap: 'podglad'; podglad: PodgladDoPokazania }
  | { etap: 'wynik'; komunikat: string; ok: boolean }
  | { etap: 'blad'; komunikat: string }

const fmt = new Intl.DateTimeFormat('pl-PL', { timeZone: 'Europe/Warsaw', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
const kiedy = (t: Date) => fmt.format(t).replace(',', '')
const fmtDzien = new Intl.DateTimeFormat('pl-PL', { timeZone: 'Europe/Warsaw', day: '2-digit', month: '2-digit' })

/** „1 zamówienie”, „2 zamówienia”, „5 zamówień”. */
export function zamowien(n: number): string {
  const d = n % 10
  const s = n % 100
  if (n === 1) return '1 zamówienie'
  return `${n} ${d >= 2 && d <= 4 && (s < 12 || s > 14) ? 'zamówienia' : 'zamówień'}`
}

export function podgladDoPokazania(p: PodgladSkrocenia): PodgladDoPokazania {
  const czesci: string[] = []
  if (p.pominiete.wplata) czesci.push(`${zamowien(p.pominiete.wplata)} z zapisaną wpłatą`)
  if (p.pominiete.fakturaWDrodze) czesci.push(`${zamowien(p.pominiete.fakturaWDrodze)} z fakturą w drodze`)
  if (p.pominiete.innaPodstawa) czesci.push(`${zamowien(p.pominiete.innaPodstawa)} z terminem liczonym od przywrócenia albo zmiany płatności`)
  return {
    pozycje: p.pozycje.map((o) => ({
      id: o.id,
      numer: numerDoPokazania(o),
      zlozone: kiedy(o.createdAtChannel),
      staryTermin: kiedy(o.staryTermin),
      nowyTermin: kiedy(o.nowyTermin),
      sztuk: o.sztuk,
      poTerminie: o.poTerminie,
      klientDostalTermin: o.przypomnienieWyslane ? fmtDzien.format(o.staryTermin) : null,
      // klient z datą na piśmie: skrócenie anulowałoby zamówienie przed tą datą bez nowej wiadomości; 0 szt.: skrócenie
      // nie zwalnia towaru, a klient traci czas na dopłatę
      domyslnieOdznaczone: o.przypomnienieWyslane || o.sztuk === 0,
    })),
    pominiete: czesci.length ? `Bez zmian zostają: ${czesci.join(', ')}.` : null,
    wersja: p.wersja,
  }
}

export function opisWyniku(w: WynikSkrocenia): { komunikat: string; ok: boolean } {
  const czesci = [`Skrócono terminy: ${zamowien(w.skrocone.length)}.`]
  if (w.pominiete.length) czesci.push(`Bez zmian: ${zamowien(w.pominiete.length)} (w międzyczasie opłacone, zmienione albo już z krótszym terminem).`)
  if (w.przerwaneZmianaZasad) czesci.push('Potem zasady rezerwacji się zmieniły, więc pozostałych zamówień nie zmieniono. Sprawdź listę jeszcze raz.')
  if (w.bledy.length) czesci.push(`Nie udało się: ${zamowien(w.bledy.length)}. Spróbuj jeszcze raz za chwilę.`)
  return { komunikat: czesci.join(' '), ok: w.bledy.length === 0 && !w.przerwaneZmianaZasad }
}

/** Zwolnienie rezerwacji (dni robocze) w trybie, który obowiązuje według zasad. */
const zwolnienie = (p: Policy) => (p.seasonMode ? p.seasonReleaseBusinessDays : p.normalReleaseBusinessDays)

/**
 * Czy zapis zasad skrócił obowiązujące zwolnienie rezerwacji: krótsza liczba dni w bieżącym trybie albo przełączenie
 * na tryb z krótszym zwolnieniem. Wtedy formularz sam otwiera podgląd nieopłaconych już złożonych. Wydłużenie, samo
 * przypomnienie i zmiana dni trybu nieaktywnego nie otwierają, bo przeliczenie liczy bieżącym trybem i zmienia tylko
 * zamówienia z krótszym terminem anulowania.
 */
export function skraca(przed: Policy, po: Policy): boolean {
  return zwolnienie(po) < zwolnienie(przed)
}
