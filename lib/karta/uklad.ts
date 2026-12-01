// tryb sekcji karty zamówienia (odczyt albo edycja) i podsumowanie pozycji netto / VAT / brutto.
// Edycja sekcji jest w adresie (`?edytuj=pozycje`, `?edytuj=klient`), więc działa bez JavaScriptu; akcje zapisu kończą
// się przekierowaniem na kartę bez tego parametru, czyli zapis wraca do odczytu. Czyste funkcje, bez bazy.
import { grosze, normalizujStawke } from '@/lib/rdzen/edycja'
import { nettoGr } from '@/lib/dokumenty/pozycje'
import { wartoscCzesciGr } from '@/lib/rdzen/zamiana'

// kupujacy i faktura: dane zamówienia z kanału w kartach „Wysyłka” i „Dane do faktury” (lib/klienci/edycja-danych.ts)
export const SEKCJE_EDYCJI = ['pozycje', 'klient', 'kupujacy', 'faktura'] as const
export type SekcjaEdycji = (typeof SEKCJE_EDYCJI)[number]

/** Sekcja w trybie edycji z parametru adresu; nieznana wartość = odczyt. */
export function sekcjaEdycji(v: string | string[] | undefined): SekcjaEdycji | null {
  return typeof v === 'string' && (SEKCJE_EDYCJI as readonly string[]).includes(v) ? (v as SekcjaEdycji) : null
}

/** Kotwica sekcji karty, w której stoi formularz edycji. */
const KOTWICA_EDYCJI: Record<SekcjaEdycji, string> = { pozycje: 'pozycje', klient: 'klient', kupujacy: 'wysylka', faktura: 'dane-faktury' }

/** Adres karty z sekcją w trybie edycji (kotwica = sekcja, żeby przeglądarka została przy niej). */
export function adresEdycji(orderId: string, sekcja: SekcjaEdycji): string {
  return `/zamowienia/${orderId}?edytuj=${sekcja}#${KOTWICA_EDYCJI[sekcja]}`
}

/** Adres karty w trybie odczytu, przewinięty do sekcji. */
export function adresOdczytu(orderId: string, kotwica: string): string {
  return `/zamowienia/${orderId}#${kotwica}`
}

export interface LiniaPodsumowania {
  unitPriceGross: { toString(): string } | number
  qty: number
  qtyRejected: number
  /** Ile jednostek bazowych to sztuka oferty (cena jest za sztukę oferty); 1 bez oferty. */
  naOferte: number
  /** część rodziny zamian — jednostki bazowe części wcześniejszych (brak = 0). */
  przesuniecie?: number
  /** Stawka z pozycji, a gdy jej nie ma, z katalogu; null = nieznana (np. zestaw ze składnikami o różnych stawkach). */
  stawka: string | null
}

export interface Podsumowanie {
  bruttoGr: number
  /** null, gdy choć jedna pozycja nie ma znanej stawki VAT (nie zgadujemy). */
  nettoGr: number | null
  vatGr: number | null
  bezStawki: number
}

/**
 * Netto, VAT i brutto pozycji (bez wysyłki), w groszach. Brutto liczone tak samo jak `sumaPozycjiGr` karty
 * (`(qty − qtyRejected) / naOferte × cena`). Netto jak na dokumencie sprzedaży: suma brutto per
 * stawka, jedno zaokrąglenie na stawkę (`nettoGr` z lib/dokumenty/pozycje.ts), zw/np = brutto, VAT 0.
 */
export function podsumowaniePozycji(linie: LiniaPodsumowania[]): Podsumowanie {
  let brutto = 0
  let bezStawki = 0
  const doNetto: { bruttoGr: number; stawkaVat: string }[] = []
  for (const l of linie) {
    const b = wartoscCzesciGr(l.qty - l.qtyRejected, l.przesuniecie ?? 0, l.naOferte || 1, grosze(l.unitPriceGross))
    brutto += b
    const s = normalizujStawke(l.stawka)
    if (s === 'zw' || s === 'np' || (s !== null && /^\d{1,2}$/.test(s))) doNetto.push({ bruttoGr: b, stawkaVat: s })
    else bezStawki++
  }
  if (bezStawki > 0) return { bruttoGr: brutto, nettoGr: null, vatGr: null, bezStawki }
  const netto = nettoGr(doNetto)
  return { bruttoGr: brutto, nettoGr: netto, vatGr: brutto - netto, bezStawki: 0 }
}

export interface KwotyZamowienia {
  towaryGr: number
  /** Koszt dostawy; null = nieznany (kanał nie podał) albo paczka dodatkowa (wysyłka na pierwszej paczce). */
  dostawa: { gr: number } | null
  /**
   * Kwota zamówienia minus towary i znana dostawa: ujemna = rabat na całe zamówienie, dodatnia = opłata z kanału
   * (albo, przy nieznanym koszcie, wysyłka bez rozbicia). Składników nie zgadujemy.
   */
  roznicaGr: number
  /** Do zapłaty: kwota zamówienia (ta sama co w nagłówku i w „Płatność”); paczka dodatkowa: wartość jej towarów. */
  razemGr: number
  paczkaDodatkowa: boolean
}

/**
 * Podsumowanie pod pozycjami karty: towary, dostawa, różnica i razem do zapłaty równe kwocie zamówienia, żeby
 * obsługa odczytała z jednego miejsca kwotę, którą klient ma zapłacić. Paczka dodatkowa (podział, dosyłka) nie ma
 * własnej wysyłki ani płatności: same towary.
 */
export function kwotyZamowienia(w: { towaryGr: number; kosztWysylkiGr: number | null; zamowienieGr: number; paczkaDodatkowa: boolean }): KwotyZamowienia {
  if (w.paczkaDodatkowa) return { towaryGr: w.towaryGr, dostawa: null, roznicaGr: 0, razemGr: w.towaryGr, paczkaDodatkowa: true }
  const dostawa = w.kosztWysylkiGr === null ? null : { gr: w.kosztWysylkiGr }
  return { towaryGr: w.towaryGr, dostawa, roznicaGr: w.zamowienieGr - w.towaryGr - (dostawa?.gr ?? 0), razemGr: w.zamowienieGr, paczkaDodatkowa: false }
}

/** Nazwa do porównania: małe litery, bez znaków przestankowych i podwójnych spacji. */
const doPorownania = (s: string) =>
  s
    .toLocaleLowerCase('pl')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()

/**
 * czy pokazać „w kanale: …” pod nazwą produktu. Tylko gdy nazwa z kanału naprawdę mówi coś innego: ta sama
 * nazwa z inną wielkością liter, interpunkcją albo bez dopisku na końcu (np. gramatury „50g” w nazwie produktu) nie.
 */
export function nazwaWKanaleInna(produkt: string, kanal: string | null | undefined): boolean {
  if (!kanal?.trim()) return false
  const p = doPorownania(produkt)
  const k = doPorownania(kanal)
  if (!k || p === k) return false
  return !(p.startsWith(`${k} `) || k.startsWith(`${p} `))
}
