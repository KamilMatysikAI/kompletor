// Stan linku do pobrania słowami (karta zamówienia). Czysta funkcja: wiersz dostarczenia + teraz + status zamówienia
// (+ ustalony wcześniej powód czekania na mail) → jedno zdanie dla biura, ton odznaki i przyciski, które mają sens.
// Ekran nie liczy tego w JSX, a test jednostkowy sprawdza każdy stan.
//
// Kolejność ważności: zamówienie anulowane → unieważniony przy nieanulowanym (przywrócone) → wygasły → limit pobrań
// wykorzystany → czeka na wysyłkę → wysłany.
// Jawnego linku ani tokenu tu nie ma: wiersz z karty niesie tylko daty i liczniki.

export type RodzajStanu = 'uniewazniony' | 'wygasl' | 'limit' | 'czeka' | 'wyslany'
export type TonStanu = 'neutralny' | 'info' | 'sukces' | 'ostrzezenie' | 'blad'

export interface WierszDostarczenia {
  expiresAt: Date
  maxDownloads: number
  downloads: number
  sentAt: Date | null
  revokedAt: Date | null
}

export interface StanDostarczenia {
  rodzaj: RodzajStanu
  /** zdanie dla biura, np. „Link wysłany 04.12, pobrano 1 z 5, ważny do 03.01” */
  tekst: string
  ton: TonStanu
  /** „Wyślij ponownie”: nowy link (stary przestaje działać), licznik pobrań od zera */
  wyslijPonownie: boolean
  /** „Przedłuż”: dłuższy termin tego samego linku */
  przedluz: boolean
}

const STREFA = 'Europe/Warsaw'
const DZIEN_MIESIAC = new Intl.DateTimeFormat('pl-PL', { timeZone: STREFA, day: '2-digit', month: '2-digit' })
const PELNA = new Intl.DateTimeFormat('pl-PL', { timeZone: STREFA, day: '2-digit', month: '2-digit', year: 'numeric' })
const ROK = new Intl.DateTimeFormat('pl-PL', { timeZone: STREFA, year: 'numeric' })

/** „04.12”, a z rokiem („03.01.2027”), gdy data jest w innym roku niż teraz. */
export function dataKrotka(d: Date, now: Date): string {
  return ROK.format(d) === ROK.format(now) ? DZIEN_MIESIAC.format(d) : PELNA.format(d)
}

/**
 * Stan linku słowami. `powodCzekania` (np. „brak adresu e-mail klienta”) dopisuje się tylko do stanu „czeka”;
 * null = mail powinien wyjść w ciągu kilku minut. `koniec` = poczta już się poddała (błąd bez ponowienia, pominięcie):
 * mail sam nie wyjdzie (także: link bez zapisanego tokenu), więc biuro dostaje „Wyślij ponownie” (np. po uzupełnieniu
 * adresu klienta). Zasada: każdy stan, z którego wychodzi się tylko nowym linkiem, ma ten przycisk i nie ma „Przedłuż”;
 * stan, który puści sam (poczta wyłączona, konto w podglądzie, ponowienie w toku), ma tylko „Przedłuż”. Link wygasły,
 * którego mail nigdy nie wyszedł, dostaje tylko „Wyślij ponownie”.
 */
export function stanDostarczenia(d: WierszDostarczenia, now: Date, statusZamowienia: string, powodCzekania: string | null = null, koniec = false): StanDostarczenia {
  const pobrano = `pobrano ${d.downloads} z ${d.maxDownloads}`
  if (statusZamowienia === 'ANULOWANE') return { rodzaj: 'uniewazniony', tekst: 'Link unieważniony (zamówienie anulowane)', ton: 'neutralny', wyslijPonownie: false, przedluz: false }
  // unieważniony przy zamówieniu, które dziś nie jest anulowane (przywrócone): tylko nowy link pomaga
  if (d.revokedAt) return { rodzaj: 'uniewazniony', tekst: `Link unieważniony ${dataKrotka(d.revokedAt, now)}, zamówienie nie jest anulowane: wyślij nowy link`, ton: 'ostrzezenie', wyslijPonownie: true, przedluz: false }
  if (d.expiresAt <= now) {
    // nigdy niewysłany: przedłużenie nie wyśle maila (wysyłka tej wersji linku już się zamknęła, a nocne sprzątanie
    // usuwa zapisany token wygasłego linku), więc pomaga tylko nowy link
    if (!d.sentAt) return { rodzaj: 'wygasl', tekst: `Link wygasł ${dataKrotka(d.expiresAt, now)} przed wysyłką maila: wyślij nowy link`, ton: 'blad', wyslijPonownie: true, przedluz: false }
    return { rodzaj: 'wygasl', tekst: `Link wygasł ${dataKrotka(d.expiresAt, now)}, ${pobrano}`, ton: 'ostrzezenie', wyslijPonownie: true, przedluz: true }
  }
  // „Przedłuż” nie dodaje pobrań: przy wykorzystanym limicie pomaga tylko nowy link (licznik od zera)
  if (d.downloads >= d.maxDownloads) return { rodzaj: 'limit', tekst: `Limit pobrań wykorzystany (${d.downloads} z ${d.maxDownloads}), ważny do ${dataKrotka(d.expiresAt, now)}`, ton: 'ostrzezenie', wyslijPonownie: true, przedluz: false }
  if (!d.sentAt) {
    return {
      rodzaj: 'czeka',
      tekst: powodCzekania ? `Link czeka na wysyłkę: ${powodCzekania}` : 'Link czeka na wysyłkę: mail wyjdzie w ciągu kilku minut',
      ton: koniec ? 'blad' : powodCzekania ? 'ostrzezenie' : 'info',
      wyslijPonownie: koniec,
      // poczta się poddała: przedłużenie zostawia ten sam link i tę samą, zamkniętą wysyłkę, więc nic by nie dało
      przedluz: !koniec,
    }
  }
  return { rodzaj: 'wyslany', tekst: `Link wysłany ${dataKrotka(d.sentAt, now)}, ${pobrano}, ważny do ${dataKrotka(d.expiresAt, now)}`, ton: 'sukces', wyslijPonownie: true, przedluz: true }
}
