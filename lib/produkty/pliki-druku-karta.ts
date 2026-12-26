// Karta produktu → „Pliki do druku”: czyste funkcje widoku (bez bazy), wspólne dla serwera i przeglądarki.
// Rodzaj pliku może mieć oczekiwany wymiar strony (Ustawienia → Pliki do druku); plik, którego strona różni się
// o więcej niż TOLERANCJA_MM, dostaje na karcie ostrzeżenie, bo program druku drukuje bez skalowania.

export const TOLERANCJA_MM = 1

const MM = new Intl.NumberFormat('pl-PL', { maximumFractionDigits: 1 })

/** „85 × 65 mm”; brak którejś liczby = null. */
export function wymiarMm(szer: number | null | undefined, wys: number | null | undefined): string | null {
  if (szer == null || wys == null || !Number.isFinite(szer) || !Number.isFinite(wys)) return null
  return `${MM.format(szer)} × ${MM.format(wys)} mm`
}

/**
 * Ostrzeżenie o wymiarze strony pliku względem rodzaju. Null, gdy rodzaj nie ma wymiaru, plik nie ma odczytanego
 * wymiaru albo różnica obu boków mieści się w tolerancji.
 */
export function ostrzezenieWymiaru(
  rodzaj: { nazwa: string; szerMm: number | null; wysMm: number | null },
  plik: { szerMm: number | null; wysMm: number | null },
): string | null {
  const oczekiwany = wymiarMm(rodzaj.szerMm, rodzaj.wysMm)
  const pliku = wymiarMm(plik.szerMm, plik.wysMm)
  if (!oczekiwany || !pliku) return null
  const rozjazd = Math.abs(plik.szerMm! - rodzaj.szerMm!) > TOLERANCJA_MM || Math.abs(plik.wysMm! - rodzaj.wysMm!) > TOLERANCJA_MM
  if (!rozjazd) return null
  return `Strona pliku ma ${pliku}, a rodzaj „${rodzaj.nazwa}” przewiduje ${oczekiwany}. Wydruk jest bez skalowania.`
}

/** Liczba sztuk z pola formularza: całkowita 1–500, inaczej null. */
export function sztukZPola(v: string, max = 500): number | null {
  if (!/^\d{1,4}$/.test(v.trim())) return null
  const n = Number(v.trim())
  return n >= 1 && n <= max ? n : null
}

/** Data bliżej niż tyle dni od dziś = spokojne ostrzeżenie przy pliku z szablonu (jak przy generowaniu). */
export const DNI_BLISKIEJ_DATY = 30

const DZIS = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Warsaw', year: 'numeric', month: '2-digit', day: '2-digit' })

/**
 * Stan daty wydrukowanej na etykiecie z szablonu (dd.mm.rrrr albo mm.rrrr) względem dzisiejszej daty w strefie
 * magazynu: `minela` (data przed dziś), `blisko` (dziś albo mniej niż 30 dni), null (dalej, brak albo nieczytelna
 * data). Data miesięczna mija z końcem miesiąca (liczona jako jego ostatni dzień).
 */
export function stanDatyNaEtykiecie(labelDate: string | null | undefined, now: Date = new Date()): 'minela' | 'blisko' | null {
  const m = /^(?:(\d{2})\.)?(\d{2})\.(\d{4})$/.exec(labelDate ?? '')
  if (!m) return null
  const [rokE, miesE] = [Number(m[3]), Number(m[2])]
  if (miesE < 1 || miesE > 12) return null
  // dzień 0 następnego miesiąca = ostatni dzień miesiąca z etykiety
  const data = m[1] === undefined ? Date.UTC(rokE, miesE, 0) : Date.UTC(rokE, miesE - 1, Number(m[1]))
  const [r, mies, d] = DZIS.format(now).split('-').map(Number)
  const dni = Math.round((data - Date.UTC(r!, mies! - 1, d!)) / 86_400_000)
  if (dni < 0) return 'minela'
  return dni < DNI_BLISKIEJ_DATY ? 'blisko' : null
}
