// Zmienne wiadomości do klienta z karty zamówienia: lista dozwolonych nazw, sprawdzenie tekstu szablonu i wypełnienie
// szablonu danymi zamówienia. Czyste funkcje (bez bazy): dane zbiera lib/wiadomosci/dane.ts.
//
// Składnia jak w szablonach maili (lib/maile/silnik.ts): {{zmienna}}, {{#zmienna}}…{{/zmienna}} (gdy jest),
// {{^zmienna}}…{{/zmienna}} (gdy jej brak). Nieznana zmienna = błąd przy zapisie szablonu. Pusta wartość przy
// wypełnianiu nie daje cichego pustego tekstu: w treści zostaje widoczny znacznik „[uzupełnij: …]”, podgląd pokazuje
// ostrzeżenie, a wysyłka odmawia, dopóki znacznik jest w treści.
import { BladSzablonu } from '../maile/formaty'
import { renderujTekst, zmienneTekstu } from '../maile/silnik'

export interface OpisZmiennejWiadomosci {
  opis: string
  /** dane osobowe klienta: niedozwolone w temacie (temat widać w historii zamówienia). */
  osobowa: boolean
  /** wartość wielowierszowa (lista): tylko w treści. */
  lista?: boolean
  /**
   * Tekst znacznika luki, gdy zmienna użyta wprost nie ma wartości (zamiast pierwszej części opisu): powód, który
   * mówi osobie, co zrobić, np. „Najpierw utwórz link do płatności na karcie zamówienia”.
   */
  brak?: string
}

/** Powód wstrzymania wiadomości z `{{linkPlatnosci}}`, gdy zamówienie nie ma aktywnego linku do płatności. */
export const BRAK_LINKU_PLATNOSCI = 'Najpierw utwórz link do płatności na karcie zamówienia'

export const ZMIENNE_WIADOMOSCI = {
  numerZamowienia: { opis: 'numer zamówienia, jaki zna klient (ze sklepu)', osobowa: false },
  nazwaSklepu: { opis: 'nazwa sklepu (Ustawienia → Komunikacja i poczta → Poczta, nadawca konta)', osobowa: false },
  nazwaFirmy: { opis: 'nazwa firmy (Ustawienia → Dokumenty i faktury → Dane firmy)', osobowa: false },
  imieKlienta: { opis: 'imię klienta (pierwszy wyraz imienia i nazwiska)', osobowa: true },
  telefon: {
    opis: 'numer telefonu z zamówienia tak, jak go podał klient (tylko dla osoby z dostępem do pełnych danych klienta; dla pozostałych zmienna jest pusta, więc dodaj tekst zastępczy na wypadek braku numeru)',
    osobowa: true,
  },
  telefonZamaskowany: { opis: 'telefon z zamówienia z ukrytymi cyframi, np. +48 ••• ••• 789', osobowa: true },
  pozycje: { opis: 'lista pozycji zamówienia z ilościami', osobowa: false, lista: true },
  brakujacePozycje: { opis: 'lista brakujących pozycji, które nie dojadą do klienta (braki z decyzją o zwrocie pieniędzy)', osobowa: false, lista: true },
  pozycjeBezKtorychWysylamy: {
    opis: 'lista brakujących pozycji, które nie jadą w tej paczce (braki z decyzją o zwrocie pieniędzy i braki jeszcze bez decyzji, bez pozycji „dośle później”)',
    osobowa: false,
    lista: true,
  },
  brakiBezDecyzji: { opis: 'lista brakujących pozycji jeszcze bez decyzji (zwrot pieniędzy czy dosłanie); pusta, gdy każdy brak ma decyzję', osobowa: false, lista: true },
  kwotaDoZwrotu: { opis: 'kwota do zwrotu za brakujące pozycje (tylko braki z decyzją o zwrocie, gdy da się ją wyliczyć)', osobowa: false },
  pozycjeDoslane: { opis: 'lista brakujących pozycji, które doślemy później (braki z decyzją „dośle”)', osobowa: false, lista: true },
  zwrotPrzezKanal: {
    opis: 'nazwa kanału sprzedaży, przez który idzie zwrot pieniędzy (np. Allegro, gdy zamówienie z Allegro nie jest za pobraniem, czyli płatność idzie przez Allegro); pusta przy pobraniu i w pozostałych kanałach, wtedy zwrot na numer konta od klienta',
    osobowa: false,
  },
  // link do płatności online (PayU) z karty zamówienia: adres z tokenem płatności traktujemy jak daną osobową (nie
  // w temacie, bo temat widać w historii zamówienia); bez aktywnego linku wysyłka stoi z czytelnym powodem
  linkPlatnosci: {
    opis: 'adres linku do płatności online (aktywny link z karty zamówienia, sekcja „Płatność” → „Link do płatności”); pusty, gdy zamówienie nie ma aktywnego linku',
    osobowa: true,
    brak: BRAK_LINKU_PLATNOSCI,
  },
  kwotaLinku: { opis: 'kwota aktywnego linku do płatności, np. 15,90 zł (pusta, gdy linku nie ma)', osobowa: false },
  tytulLinku: { opis: 'tytuł płatności z aktywnego linku, czyli powód dopłaty, np. „Dopłata za ponowną wysyłkę” (pusty, gdy linku nie ma)', osobowa: false },
  rachunekFirmy: { opis: 'numer rachunku firmy do przelewu (Ustawienia → Dokumenty i faktury → Dane firmy); pusty, gdy go nie wpisano', osobowa: false },
} as const satisfies Record<string, OpisZmiennejWiadomosci>

export type ZmiennaWiadomosci = keyof typeof ZMIENNE_WIADOMOSCI
/**
 * Wartość zmiennej: tekst, brak (null) albo luka wymuszona przez dane (`{ luka }`): w treści zostaje „[uzupełnij: …]”
 * z tym opisem także wewnątrz sekcji {{#x}}, a {{^x}} jest pomijana (np. kwota zwrotu, gdy nie każdy brak ma decyzję).
 */
export type WartoscWiadomosci = string | null | { luka: string }
export type WartosciWiadomosci = Partial<Record<ZmiennaWiadomosci, WartoscWiadomosci>>

const ZNANE: ReadonlySet<string> = new Set(Object.keys(ZMIENNE_WIADOMOSCI))

export const MAKS_NAZWY = 80
export const MAKS_TEMATU = 200
export const MAKS_TRESCI = 5000

/** Znacznik pustej wartości w wypełnionej treści; wysyłka odmawia, dopóki jest w tekście. */
export const ZNACZNIK_LUKI = '[uzupełnij:'
/** Opis luki zmiennej bez wartości: własny powód (`brak`) albo pierwsza część opisu. */
const opisLuki = (n: ZmiennaWiadomosci): string => {
  const o: OpisZmiennejWiadomosci = ZMIENNE_WIADOMOSCI[n]
  return o.brak ?? o.opis.split(' (')[0]!
}
const luka = (n: ZmiennaWiadomosci) => `${ZNACZNIK_LUKI} ${opisLuki(n)}]`

/** Sprawdza temat i treść szablonu: składnia, znane zmienne, w temacie bez danych osobowych i list. Pusta lista = OK. */
export function sprawdzSzablonWiadomosci(s: { nazwa: string; temat: string; tresc: string }): string[] {
  const bledy: string[] = []
  const nazwa = s.nazwa.trim()
  if (!nazwa || nazwa.length > MAKS_NAZWY) bledy.push(`Nazwa: od 1 do ${MAKS_NAZWY} znaków`)
  if (!s.temat.trim() || s.temat.length > MAKS_TEMATU) bledy.push(`Temat: od 1 do ${MAKS_TEMATU} znaków`)
  if (/[\r\n]/.test(s.temat)) bledy.push('Temat: jedna linia')
  if (!s.tresc.trim() || s.tresc.length > MAKS_TRESCI) bledy.push(`Treść: od 1 do ${MAKS_TRESCI} znaków`)
  const zbadaj = (tekst: string, gdzie: 'temat' | 'treść') => {
    let uzyte: Set<string>
    try {
      uzyte = zmienneTekstu(tekst, gdzie)
    } catch (e) {
      bledy.push(...(e instanceof BladSzablonu ? e.bledy.map((b) => `${b[0]!.toUpperCase()}${b.slice(1)}`) : [String(e)]))
      return
    }
    for (const n of uzyte) {
      if (!ZNANE.has(n)) {
        bledy.push(`${gdzie === 'temat' ? 'Temat' : 'Treść'}: nieznana zmienna {{${n}}}`)
        continue
      }
      const o: OpisZmiennejWiadomosci = ZMIENNE_WIADOMOSCI[n as ZmiennaWiadomosci]
      if (gdzie === 'temat' && (o.osobowa || o.lista)) bledy.push(`Temat: zmienna {{${n}}} tylko w treści (temat widać w historii zamówienia)`)
    }
  }
  zbadaj(s.temat, 'temat')
  zbadaj(s.tresc, 'treść')
  return bledy
}

export interface Wypelnienie {
  temat: string
  tresc: string
  /** zmienne użyte w szablonie bez wartości (opis po ludzku); w treści zostaje „[uzupełnij: …]”. */
  braki: string[]
}

/**
 * Szablon wypełniony danymi zamówienia. Zmienna użyta jako {{x}} bez wartości = znacznik luki i pozycja w `braki`;
 * sekcje {{#x}} i {{^x}} działają jak w mailach (pusta wartość = sekcja pominięta, bez ostrzeżenia). Błąd składni
 * (szablon zapisany przed zmianą reguł) = BladSzablonu.
 */
export function wypelnijSzablon(s: { temat: string; tresc: string }, w: WartosciWiadomosci): Wypelnienie {
  const braki = new Set<string>()
  const wymuszone = new Map<string, string>()
  const wartosci = (tekst: string, gdzie: string): Record<string, string> => {
    const out: Record<string, string> = {}
    for (const n of zmienneTekstu(tekst, gdzie)) {
      if (!ZNANE.has(n)) continue
      const v = w[n as ZmiennaWiadomosci]
      // bez znaków sterujących znacznika luki (wartość z danych zamówienia nie może udawać luki)
      if (typeof v === 'string' && v.trim()) out[n] = v.replace(/[\u0001\u0002]/g, '')
      else if (v && typeof v === 'object' && v.luka.trim()) {
        // luka z danych: wartość „jest” (sekcja {{#x}} się pokazuje), a w miejscu zmiennej zostaje znacznik
        wymuszone.set(n, v.luka.replace(/[\u0001\u0002\]]/g, '').trim())
        out[n] = `\u0001${n}\u0002`
      }
    }
    return out
  }
  const render = (tekst: string, gdzie: string) => {
    const zm = wartosci(tekst, gdzie)
    // zmienna wstawiana wprost ({{x}}) bez wartości: znacznik (znaki sterujące wokół nazwy) wpisany w tekst przed
    // renderem, więc sekcje {{#x}} dalej widzą brak wartości i są pomijane razem ze znacznikiem w środku; znaczniki,
    // które przeżyły render, to prawdziwe luki: zamiana na widoczne „[uzupełnij: …]” i ostrzeżenie
    const zZnacznikami = tekst.replace(/\{\{\s*([A-Za-z][\w.]*)\s*\}\}/g, (m, n: string) => (zm[n] !== undefined ? m : `\u0001${n}\u0002`))
    return renderujTekst(zZnacznikami, zm, gdzie).replace(/\u0001([A-Za-z][\w.]*)\u0002/g, (_m, n: string) => {
      if (!ZNANE.has(n)) return `${ZNACZNIK_LUKI} ${n}]`
      const opis = wymuszone.get(n)
      if (opis) {
        braki.add(opis)
        return `${ZNACZNIK_LUKI} ${opis}]`
      }
      braki.add(opisLuki(n as ZmiennaWiadomosci))
      return luka(n as ZmiennaWiadomosci)
    })
  }
  return { temat: jednaLinia(render(s.temat, 'temat')), tresc: normalizujTresc(render(s.tresc, 'treść')), braki: [...braki] }
}

/** Temat do nagłówka maila: jedna linia, bez znaków sterujących. */
export function jednaLinia(s: string): string {
  return s
    .replace(/[\u0000-\u001f\u007f-\u009f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

/** Treść: końce linii \n, bez znaków sterujących poza \n i tabulatorem, najwyżej dwie puste linie z rzędu. */
export function normalizujTresc(s: string): string {
  return s
    .replace(/\r\n?/g, '\n')
    .replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]+/g, '')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

/** Akapity treści do układu maila (pusta linia rozdziela akapity, pojedyncza = nowa linia w akapicie). */
export function akapity(tresc: string): string[] {
  return normalizujTresc(tresc)
    .split(/\n\s*\n/)
    .map((a) => a.trim())
    .filter(Boolean)
}

/** Telefon z ukrytymi cyframi: widać 3 ostatnie (i prefiks kraju, jeśli jest). Krótki numer = sama maska. */
export function maskujTelefon(tel: string | null | undefined): string | null {
  const t = (tel ?? '').trim()
  if (!t) return null
  const cyfry = t.replace(/\D/g, '')
  if (cyfry.length < 6) return '•••'
  const kraj = t.startsWith('+') && cyfry.length > 9 ? `+${cyfry.slice(0, cyfry.length - 9)} ` : ''
  return `${kraj}••• ••• ${cyfry.slice(-3)}`
}
