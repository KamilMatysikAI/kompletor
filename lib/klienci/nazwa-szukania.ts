// Jawne pole wyszukiwania klienta zamówienia (`OrderCustomer.searchName`), jak w BaseLinkerze: biuro wpisuje kawałek
// imienia, nazwiska albo nazwy firmy i dostaje zamówienia tego klienta ze wszystkich lat, bez odszyfrowywania rekordów.
// Świadomy wyjątek od zasady „dane klienta tylko w szyfrogramie”: do pola trafiają WYŁĄCZNIE imię i nazwisko
// (nabywcy i odbiorcy) oraz nazwa firmy (nabywca, dostawa, dane do faktury), po normalizacji. Adres, e-mail, telefon,
// NIP, login i uwagi zostają tylko w szyfrogramie (e-mail, telefon i NIP szukamy po skrótach HMAC pełnej wartości).
// Pole liczy jedno miejsce zapisu (lib/klienci/zapis.ts), przeliczenie przy rotacji kluczy (lib/klienci/szyfr.ts)
// i uzupełnienie starszych rekordów (niżej); usunięcie danych (retencja, RODO art. 17) ustawia je na null.
// Indeks: GIN pg_trgm (migracja 20261127230000_klienci_nazwa_do_szukania), więc fragment ze środka słowa też trafia
// w indeks. Czyste funkcje bez logów: wartości nie wychodzą poza wynik.
import type { RekordKlienta } from './rekord'

/** Najdłuższa wartość pola (kilka nazw z separatorem); dłuższa jest ucinana na granicy znaku. */
export const NAZWA_MAX = 400
/** Najkrótsze słowo frazy, które idzie w indeks trygramów (krótsze słowa zawężają tylko wynik). */
export const SLOWO_MIN = 3
/** Najwięcej słów frazy branych do szukania. */
export const SLOWA_MAX = 6
/** Separator nazw w polu: po normalizacji fraza nie ma znaków spoza liter i cyfr, więc nie trafia w separator. */
const SEPARATOR = ' | '

/**
 * Tekst do porównania: małe litery, bez polskich (i innych) znaków diakrytycznych, „ł” → „l”; kropki i apostrofy
 * znikają („P.H.U.” → „phu”, „Sp. z o.o.” → „sp z oo”), każdy inny znak spoza liter i cyfr to odstęp. Wynik nie ma
 * `%`, `_` ani `\`, więc idzie do LIKE bez ucieczki znaków.
 */
export function normalizujDoSzukania(v: string | null | undefined): string {
  return (v ?? '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .replace(/ł/g, 'l')
    .replace(/[.'’`"]/g, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
}

/**
 * Wartość pola dla rekordu: znormalizowane, niepowtórzone imię i nazwisko nabywcy i odbiorcy oraz nazwy firmy
 * (nabywca, dostawa, faktura). Rekord bez żadnej nazwy = pusty tekst (nie null: null znaczy „jeszcze nie policzone”).
 */
export function nazwaDoSzukania(k: RekordKlienta): string {
  const nazwy: string[] = []
  for (const v of [k.nabywca?.imieNazwisko, k.nabywca?.firma, k.dostawa?.imieNazwisko, k.dostawa?.firma, k.faktura?.nazwa]) {
    const n = normalizujDoSzukania(v)
    if (n && !nazwy.includes(n)) nazwy.push(n)
  }
  return [...nazwy.join(SEPARATOR)].slice(0, NAZWA_MAX).join('').trim()
}

/**
 * Słowa frazy do szukania po nazwie (każde musi wystąpić w polu, w dowolnym miejscu). Fraza bez litery (numer,
 * telefon) albo bez słowa od SLOWO_MIN znaków = pusta lista: po nazwie nie szukamy.
 */
export function slowaFrazy(fraza: string): string[] {
  const s = String(fraza ?? '').slice(0, 120)
  if (!/\p{L}/u.test(s)) return []
  const slowa = [...new Set(normalizujDoSzukania(s).split(' ').filter(Boolean))].slice(0, SLOWA_MAX)
  return slowa.some((w) => w.length >= SLOWO_MIN) ? slowa : []
}
