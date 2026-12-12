// odmowa Wysyłam z Allegro z powodu danych (np. FIELD_TOO_LONG) mówi, które pole poprawić i gdzie, a podgląd
// przesyłki ostrzega przed nadaniem, gdy pole odbiorcy jest dłuższe niż limit wpisany przez firmę.
//
// Limity długości nie są w specyfikacji Allegro (swagger `AddressDto` bez maxLength); zależą od przewoźnika metody
// dostawy. Dlatego nie ma ich w kodzie: firma wpisuje je w karcie „Wysyłam z Allegro” (Ustawienia → Wysyłka i druk →
// Przewoźnicy → Konta przewoźników, pole `limityPolOdbiorcy`) i dopisuje kolejne po odmowach.
// Zasada danych osobowych: komunikaty i problemy niosą nazwę pola, kod błędu, długość i limit, nigdy wartość pola.
import type { RecipientAddress, ShipmentProblem } from '../adaptery/kontrakt'

/** Nazwa formularza poprawki odbiorcy na karcie zamówienia (blok „Przesyłka”). */
export const POPRAW_ADRES = 'Popraw adres albo punkt odbioru przed nadaniem'

/** Gdzie ustawić limity długości pól (droga z menu, sprawdzona w kodzie panelu). */
export const GDZIE_LIMITY = 'Ustawienia → Wysyłka i druk → Przewoźnicy → Konta przewoźników → Wysyłam z Allegro'

interface PoleAllegro {
  etykieta: string
  /** Nazwa pola w formularzu „Popraw adres…” (`POLA` w app/(panel)/zamowienia/[id]/popraw-adres.tsx); null = poza nim. */
  formularz: string | null
  /** Gdzie to poprawić, gdy nie w formularzu poprawki odbiorcy. */
  gdzie?: string
}

const GDZIE_PACZKA = 'gabaryt i wagę zmienisz w bloku „Przesyłka” („Policz przesyłkę”)'
const GDZIE_PROPOZYCJA = 'to pole przychodzi z propozycji dostawy Allegro, Kompletor go nie wypełnia: sprawdź zamówienie w Allegro (Wysyłam z Allegro)'

/** Pola komendy przesyłki Allegro (ścieżka bez indeksów tablic) → pole karty. */
const POLA_ALLEGRO: Readonly<Record<string, PoleAllegro>> = {
  'receiver.name': { etykieta: 'Imię i nazwisko', formularz: 'imie' },
  'receiver.company': { etykieta: 'Firma', formularz: 'firma' },
  'receiver.street': { etykieta: 'Ulica', formularz: 'ulica' },
  'receiver.streetNumber': { etykieta: 'Numer domu', formularz: 'dom' },
  'receiver.postalCode': { etykieta: 'Kod pocztowy', formularz: 'kod' },
  'receiver.city': { etykieta: 'Miasto', formularz: 'miasto' },
  'receiver.phone': { etykieta: 'Telefon', formularz: 'telefon' },
  'receiver.point': { etykieta: 'Punkt odbioru', formularz: 'punkt' },
  'receiver.pointId': { etykieta: 'Punkt odbioru', formularz: 'punkt' },
  'receiver.email': { etykieta: 'E-mail odbiorcy', formularz: null, gdzie: 'e-mail zmienisz w „Edytuj kupującego” na karcie zamówienia' },
  'receiver.countryCode': { etykieta: 'Kraj odbiorcy', formularz: null, gdzie: GDZIE_PROPOZYCJA },
  'packages.weight': { etykieta: 'Waga paczki', formularz: null, gdzie: GDZIE_PACZKA },
  'packages.length': { etykieta: 'Długość paczki', formularz: null, gdzie: GDZIE_PACZKA },
  'packages.width': { etykieta: 'Szerokość paczki', formularz: null, gdzie: GDZIE_PACZKA },
  'packages.height': { etykieta: 'Wysokość paczki', formularz: null, gdzie: GDZIE_PACZKA },
  'packages.textOnLabel': { etykieta: 'Tekst na etykiecie', formularz: null, gdzie: GDZIE_PROPOZYCJA },
  description: { etykieta: 'Opis przesyłki', formularz: null, gdzie: GDZIE_PROPOZYCJA },
  additionalProperties: { etykieta: 'Dodatkowe dane przesyłki', formularz: null, gdzie: GDZIE_PROPOZYCJA },
  'cashOnDelivery.amount': { etykieta: 'Kwota pobrania', formularz: null, gdzie: 'kwotę pobrania liczy blok „Przesyłka” z płatności zamówienia' },
  'cashOnDelivery.iban': { etykieta: 'Konto do wypłaty pobrania', formularz: null, gdzie: 'sprawdź rachunek w Ustawienia → Wysyłka i druk → Przewoźnicy → Konta przewoźników → Wysyłam z Allegro' },
  'cashOnDelivery.ownerName': { etykieta: 'Właściciel konta pobrania', formularz: null, gdzie: 'numer konta do pobrań ustawiasz w Allegro (Wysyłam z Allegro)' },
}

/** Ścieżka Allegro bez indeksów tablic (`packages[0].weight.value` → `packages.weight.value`). */
const bezIndeksow = (s: string) => s.replace(/\[\d+\]/g, '')

/** Pola adresu (`AddressDto` nadawcy, odbiorcy, punktu i adresu odbioru paczek), które wolno pokazać dosłownie. */
const POLA_ADRESU = new Set(['name', 'company', 'street', 'streetNumber', 'postalCode', 'city', 'state', 'countryCode', 'phone', 'email', 'point', 'pointId'])
const POLA_PACZKI = new Set(['type', 'weight', 'length', 'width', 'height', 'textOnLabel'])
const POLA_KWOTY = new Set(['amount', 'currency', 'iban', 'ownerName'])
/** Znane korzenie komend przesyłki i odbioru Allegro (`input.*`) → dozwolone drugie człony (null = sam korzeń). */
const KORZENIE: Readonly<Record<string, ReadonlySet<string> | null>> = {
  receiver: POLA_ADRESU,
  sender: POLA_ADRESU,
  pickup: POLA_ADRESU,
  address: POLA_ADRESU,
  packages: POLA_PACZKI,
  cashOnDelivery: POLA_KWOTY,
  insurance: POLA_KWOTY,
  description: null,
  additionalProperties: null,
  additionalServices: null,
  referenceNumber: null,
  labelFormat: null,
  deliveryMethodId: null,
  credentialsId: null,
  shipmentIds: null,
  pickupTime: null,
}

/**
 * ścieżka z `errors[].path` przechodzi do komunikatu (a z nim do `lastError`) tylko w znanym kształcie:
 * znany korzeń komendy, drugi człon z listy pól tego korzenia (inny = sam korzeń), przy paczce trzeci tylko `value`
 * albo `unit`. Klucze map (`additionalProperties.<klucz>`) i nieznane człony odpadają; nieznany korzeń = null
 * (komunikat z samym kodem). Indeksy tablic znikają. Tak żaden identyfikator z wartości pola nie wyjdzie dosłownie.
 */
export function sciezkaDoPokazania(sciezka: string | null | undefined): string | null {
  if (!sciezka) return null
  const [korzen, drugi, trzeci] = bezIndeksow(sciezka).split('.')
  if (!korzen || !Object.hasOwn(KORZENIE, korzen)) return null
  const dozwolone = KORZENIE[korzen]
  if (!dozwolone || !drugi || !dozwolone.has(drugi)) return korzen
  if (korzen === 'packages' && (trzeci === 'value' || trzeci === 'unit')) return `${korzen}.${drugi}.${trzeci}`
  return `${korzen}.${drugi}`
}

/** Pole z mapy dla oczyszczonej ścieżki: dokładne albo najdłuższy znany przedrostek (`packages.weight.value` → waga). */
function poleAllegro(s: string, kontekst: 'PRZESYLKA' | 'ODBIOR'): PoleAllegro | null {
  const czlony = s.split('.')
  // nadawca: przy przesyłce z propozycji Allegro (adres konta Allegro), przy zamówieniu odbioru z danych firmy (komenda
  // odbioru wysyła go pod kluczem `address`)
  if (czlony[0] === 'sender' || czlony[0] === 'pickup' || (czlony[0] === 'address' && kontekst === 'ODBIOR')) {
    const nazwa = czlony[1]
    const etykieta = `Nadawca${nazwa ? ` (${nazwa})` : ''}`
    return kontekst === 'ODBIOR'
      ? { etykieta, formularz: null, gdzie: 'adres odbioru paczek zmienisz w Ustawienia → Dokumenty i faktury → Dane firmy' }
      : { etykieta, formularz: null, gdzie: 'adres nadawcy przychodzi z konta Allegro: sprawdź go w Allegro (Wysyłam z Allegro, dane nadawcy)' }
  }
  for (let n = czlony.length; n > 0; n--) {
    const p = POLA_ALLEGRO[czlony.slice(0, n).join('.')]
    if (p) return p
  }
  return null
}

/** Co jest nie tak z polem, z kodu błędu Allegro (kod zostaje też w nawiasie komunikatu). */
function coNieTak(kod: string): { tekst: string; czasownik: string } {
  const k = kod.toUpperCase()
  if (k.includes('TOO_LONG') || k.includes('MAX_LENGTH') || k.includes('TOO_MANY_CHAR')) return { tekst: 'jest za długie', czasownik: 'Skróć je' }
  if (k.includes('TOO_SHORT') || k.includes('MIN_LENGTH')) return { tekst: 'jest za krótkie', czasownik: 'Uzupełnij je' }
  if (k.includes('REQUIRED') || k.includes('MISSING') || k.includes('EMPTY') || k.includes('NOT_NULL') || k.includes('BLANK')) return { tekst: 'jest puste, a Allegro go wymaga', czasownik: 'Uzupełnij je' }
  return { tekst: 'ma wartość, której Allegro nie przyjmuje', czasownik: 'Popraw je' }
}

/**
 * Komunikat odmowy z nazwami pól (najwyżej 3) dla pakującego; null = Allegro nie podało ścieżki żadnego pola (wtedy
 * zostaje stary komunikat z samymi kodami). Kody i ścieżki w nawiasie na końcu, dla obsługi.
 */
export function opisOdmowyPolAllegro(bledy: readonly { kod: string; sciezka: string | null }[], kontekst: 'PRZESYLKA' | 'ODBIOR' = 'PRZESYLKA'): string | null {
  // dalej idą tylko ścieżki w znanym kształcie (`sciezkaDoPokazania`), także w nawiasie z kodami
  const zPolem = bledy.flatMap((b) => {
    const sciezka = sciezkaDoPokazania(b.sciezka)
    return sciezka ? [{ kod: b.kod, sciezka }] : []
  })
  if (!zPolem.length) return null
  const zdania: string[] = []
  const widziane = new Set<string>()
  let doFormularza = false
  for (const b of zPolem) {
    const p = poleAllegro(b.sciezka, kontekst)
    const nazwa = p?.etykieta ?? b.sciezka
    const klucz = `${nazwa}|${b.kod}`
    if (widziane.has(klucz)) continue
    widziane.add(klucz)
    if (zdania.length >= 3) break
    const c = coNieTak(b.kod)
    if (p?.formularz) {
      doFormularza = true
      zdania.push(`pole ${nazwa} ${c.tekst}. ${c.czasownik} w „${POPRAW_ADRES}”`)
    } else if (p?.gdzie) zdania.push(`pole ${nazwa} ${c.tekst}: ${p.gdzie}`)
    else zdania.push(`pole ${nazwa} ${c.tekst}: sprawdź dane przesyłki`)
  }
  const kody = [...new Set(zPolem.map((b) => `${b.kod} ${b.sciezka}`))].slice(0, 5).join(', ')
  const co = kontekst === 'ODBIOR' ? 'zamówienia odbioru' : 'przesyłki'
  const ponow = kontekst === 'ODBIOR' ? 'zamów odbiór ponownie' : 'utwórz przesyłkę ponownie'
  const limit = zPolem.some((b) => coNieTak(b.kod).czasownik === 'Skróć je') && doFormularza ? ` Limit długości możesz wpisać w ${GDZIE_LIMITY}, wtedy podgląd ostrzeże przed nadaniem.` : ''
  return `Allegro nie przyjęło ${co}: ${zdania.join('; ')}. Potem ${ponow}.${limit} (${kody})`
}

/**
 * Pole formularza „Popraw adres…” wskazane w komunikacie odmowy albo ostrzeżeniu podglądu (do przycisku, który otwiera
 * formularz na tym polu); null = tekst nie wskazuje pola odbiorcy. Czyta tylko teksty z tego modułu.
 */
export function poleFormularzaZKomunikatu(tekst: string | null | undefined): string | null {
  if (!tekst || !tekst.includes(`„${POPRAW_ADRES}”`)) return null
  // pierwsze pole w kolejności tekstu; w tym samym miejscu dłuższa etykieta („Ulica (z numerem…)” przed „Ulica”)
  let najlepsze: { gdzie: number; dl: number; pole: string } | null = null
  for (const p of [...Object.values(POLA_ALLEGRO), ...Object.values(POLA_LIMITU)]) {
    if (!p.formularz) continue
    const gdzie = tekst.indexOf(`ole ${p.etykieta} `)
    if (gdzie < 0) continue
    if (!najlepsze || gdzie < najlepsze.gdzie || (gdzie === najlepsze.gdzie && p.etykieta.length > najlepsze.dl)) najlepsze = { gdzie, dl: p.etykieta.length, pole: p.formularz }
  }
  return najlepsze?.pole ?? null
}

// ─── Limity długości pól odbiorcy (ustawienie firmy) ─────────────────────────

/** Klucze ustawienia → pole odbiorcy w komendzie Allegro (`odbiorcaAllegro`). */
export const POLA_LIMITU = {
  firma: { allegro: 'company', etykieta: 'Firma', formularz: 'firma' },
  odbiorca: { allegro: 'name', etykieta: 'Imię i nazwisko', formularz: 'imie' },
  ulica: { allegro: 'street', etykieta: 'Ulica (z numerem domu i lokalu)', formularz: 'ulica' },
  miasto: { allegro: 'city', etykieta: 'Miasto', formularz: 'miasto' },
} as const
export type PoleLimitu = keyof typeof POLA_LIMITU

const KLUCZ = `(?:${Object.keys(POLA_LIMITU).join('|')})`
// limit od 1 (zero parser i tak pomija, a zapis wyglądałby na udany)
const PARA = `${KLUCZ}\\s*=\\s*[1-9]\\d{0,2}`
const WPIS = `(?:[^;:=]{1,60}:\\s*)?${PARA}(?:\\s*,\\s*${PARA})*`
/** Najwyższa długość ustawienia `limityPolOdbiorcy`, sprawdzana przed wzorcem. */
export const LIMITY_POL_MAX = 500
/**
 * Format pola `limityPolOdbiorcy`: wpisy po średniku, `[fragment nazwy metody dostawy:] pole=liczba, pole=liczba`.
 * koniec `(?:\s*;)?\s*$` zamiast `\s*;?\s*$` (dwa sąsiednie `\s*` dawały czas kwadratowy na długim ciągu
 * spacji); długość i tak ogranicza `LIMITY_POL_MAX` przed wzorcem (karta konta, rejestr, `parsujLimityPol`).
 */
export const LIMITY_POL_RE = new RegExp(`^\\s*${WPIS}(?:\\s*;\\s*${WPIS})*(?:\\s*;)?\\s*$`, 'i')

export interface WpisLimitu {
  /** Fragment nazwy metody dostawy (bez rozróżniania wielkości liter); null = każda metoda. */
  metoda: string | null
  pola: Partial<Record<PoleLimitu, number>>
}

/** Limity z ustawienia; zły format albo puste = [] (zapis w panelu sprawdza format, tu bez wyjątków). */
export function parsujLimityPol(v: unknown): WpisLimitu[] {
  if (typeof v !== 'string' || !v.trim() || v.length > LIMITY_POL_MAX || !LIMITY_POL_RE.test(v)) return []
  const out: WpisLimitu[] = []
  for (const czesc of v.split(';')) {
    const t = czesc.trim()
    if (!t) continue
    const dw = t.lastIndexOf(':')
    const metoda = dw >= 0 ? t.slice(0, dw).trim() : null
    const pola: Partial<Record<PoleLimitu, number>> = {}
    for (const para of (dw >= 0 ? t.slice(dw + 1) : t).split(',')) {
      const [k, n] = para.split('=').map((x) => x.trim())
      const klucz = k!.toLowerCase() as PoleLimitu
      const liczba = Number(n)
      if (klucz in POLA_LIMITU && Number.isInteger(liczba) && liczba > 0) pola[klucz] = Math.min(pola[klucz] ?? Infinity, liczba)
    }
    out.push({ metoda: metoda || null, pola })
  }
  return out
}

/** Limity dla metody dostawy zamówienia: wpisy ogólne i pasujące fragmentem nazwy; przy kilku limitach jednego pola najmniejszy. */
export function limityDlaMetody(wpisy: readonly WpisLimitu[], metodaDostawy: string | null): Partial<Record<PoleLimitu, number>> {
  const m = (metodaDostawy ?? '').toLowerCase()
  const out: Partial<Record<PoleLimitu, number>> = {}
  for (const w of wpisy) {
    if (w.metoda && !(m && m.includes(w.metoda.toLowerCase()))) continue
    for (const [k, n] of Object.entries(w.pola) as [PoleLimitu, number][]) out[k] = Math.min(out[k] ?? Infinity, n)
  }
  return out
}

/**
 * Długość tekstu w znakach (punkty kodowe, nie jednostki UTF-16), liczona z wartości dokładnie takiej, jaka idzie do
 * Allegro (`odbiorcaAllegro` nie przycina spacji).
 */
const dlugosc = (s: string | null | undefined) => (s ? [...s].length : 0)

/**
 * Długości pól odbiorcy tak, jak pójdą do Allegro (ulica złożona z numerem domu i lokalu jak w `odbiorcaAllegro`).
 * Wynik niesie same liczby: może wyjść poza moduł odczytu danych klienta.
 */
export function dlugosciOdbiorcy(r: Pick<RecipientAddress, 'imieNazwisko' | 'firma' | 'ulica' | 'numerDomu' | 'numerLokalu' | 'miasto'>): Record<PoleLimitu, number> {
  const ulica = [r.ulica, r.numerDomu ? `${r.numerDomu}${r.numerLokalu ? `/${r.numerLokalu}` : ''}` : null].filter(Boolean).join(' ')
  return { firma: dlugosc(r.firma), odbiorca: dlugosc(r.imieNazwisko), ulica: dlugosc(ulica), miasto: dlugosc(r.miasto) }
}

const znaki = (n: number) => (n === 1 ? 'znak' : n % 10 >= 2 && n % 10 <= 4 && (n % 100 < 12 || n % 100 > 14) ? 'znaki' : 'znaków')

/**
 * Ostrzeżenia podglądu (krok „Sprawdź przed nadaniem”): pole dłuższe niż limit z ustawień. Poziom OSTRZEZENIE, nie
 * BLAD: limit wpisuje firma i może być nieścisły, więc pakujący może świadomie spróbować nadać. Bez ucinania pola.
 */
export function ostrzezeniaLimitowPol(dlugosci: Partial<Record<PoleLimitu, number>>, limity: Partial<Record<PoleLimitu, number>>): ShipmentProblem[] {
  const out: ShipmentProblem[] = []
  for (const [k, limit] of Object.entries(limity) as [PoleLimitu, number][]) {
    const n = dlugosci[k] ?? 0
    if (n <= limit) continue
    out.push({
      kod: `pole_za_dlugie_${k}`,
      poziom: 'OSTRZEZENIE',
      tekst: `Pole ${POLA_LIMITU[k].etykieta} odbiorcy ma ${n} ${znaki(n)}, a limit tej metody dostawy w ustawieniach to ${limit}: Allegro może odrzucić przesyłkę. Skróć je w „${POPRAW_ADRES}”.`,
    })
  }
  return out
}
