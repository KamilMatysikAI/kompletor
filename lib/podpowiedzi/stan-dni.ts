// dni bez towaru w oknie bieżącym, odtworzone z dziennika ruchów stanu (StockMovement, tylko dopisywany;
// każda zmiana Stock.physical zapisuje ruch). Stan fizyczny na koniec dnia d = stan teraz − suma ruchów z dni po d.
// Dzień bez towaru: stan ≤ 0 (zestaw: któregoś składnika mniej niż w zestawie) na początku i na końcu dnia.
// Dni przed pierwszym ruchem firmy (start prowadzenia stanów w Kompletorze) są nieznane. To samo dni przed pierwszym
// ruchem składnika: stan produktu wchodzi do Kompletora ruchem importu (INITIAL_IMPORT), więc odtworzony wstecz
// stan sprzed importu wynosi 0, choć towar mógł być, tylko poza Kompletorem. Dzień nieznany nie jest ani dniem
// z towarem, ani bez towaru. Dzień, w którym produkt się sprzedał (zamówienie złożone tego dnia, w dowolnym kanale),
// nie jest dniem bez towaru, nawet przy zerowym stanie na początku i końcu dnia: towar wytwarzany na bieżąco bywa
// w lustrze programu księgowego przyjęty i wydany tego samego dnia. Funkcje czyste.
import { addDays, type IsoDay } from '@/lib/rdzen/kalendarz'

export interface RuchDnia {
  /** dzień ruchu w czasie polskim */
  dzien: IsoDay
  delta: number
}

export interface DniStanu {
  bezTowaru: number
  nieznane: number
}

/**
 * Stan na koniec każdego dnia `dni` (rosnąco) i stan na początku pierwszego dnia. `ruchy` = ruchy od pierwszego dnia
 * okna do teraz (późniejsze też, bo stan teraz je zawiera).
 */
export function stanyNaKoniecDnia(dni: readonly IsoDay[], stanTeraz: number, ruchy: readonly RuchDnia[]): { poczatek: number; koniec: number[] } {
  const poDniu = (d: IsoDay) => ruchy.reduce((s, r) => (r.dzien > d ? s + r.delta : s), 0)
  const koniec = dni.map((d) => stanTeraz - poDniu(d))
  const poczatek = dni.length ? stanTeraz - poDniu(addDays(dni[0]!, -1)) : stanTeraz
  return { poczatek, koniec }
}

export interface SkladnikStanu {
  ilosc: number
  stanTeraz: number
  ruchy: readonly RuchDnia[]
  /**
   * dzień pierwszego ruchu składnika (z całej historii, nie tylko okna). undefined = bez ograniczenia
   * (wiersz stanu jest, ruchów nie było: stan stały od początku historii firmy); null = ani ruchu, ani wiersza
   * stanu (produkt nigdy nie był prowadzony na stanie): wszystkie dni nieznane
   */
  historiaOd?: IsoDay | null
}

/**
 * Liczba dni bez towaru i dni nieznanych. `skladniki`: produkt prowadzony na stanie = jeden składnik z ilością 1;
 * zestaw = składniki z ilością w zestawie (dzień bez towaru, gdy brakuje któregokolwiek; dzień nieznany, gdy
 * nieznany jest stan któregokolwiek). `historiaOd` = pierwszy dzień z historią stanów firmy (null = brak historii,
 * wszystkie dni nieznane). `dniSprzedazy` = dni, w których produkt (zestaw: sam zestaw) się sprzedał: taki dzień
 * o znanym stanie jest dniem z towarem; dzień nieznany zostaje nieznany.
 */
export function dniStanu(dni: readonly IsoDay[], skladniki: readonly SkladnikStanu[], historiaOd: IsoDay | null, dniSprzedazy: ReadonlySet<IsoDay> = new Set()): DniStanu {
  if (!skladniki.length) return { bezTowaru: 0, nieznane: 0 }
  const stany = skladniki.map((s) => ({ ilosc: Math.max(1, s.ilosc), od: s.historiaOd, ...stanyNaKoniecDnia(dni, s.stanTeraz, s.ruchy) }))
  let bezTowaru = 0
  let nieznane = 0
  dni.forEach((d, i) => {
    if (historiaOd === null || d < historiaOd || stany.some((s) => s.od === null || (s.od !== undefined && d < s.od))) {
      nieznane++
      return
    }
    if (dniSprzedazy.has(d)) return
    const brak = stany.some((s) => {
      const start = i === 0 ? s.poczatek : s.koniec[i - 1]!
      return start < s.ilosc && s.koniec[i]! < s.ilosc
    })
    if (brak) bezTowaru++
  })
  return { bezTowaru, nieznane }
}
