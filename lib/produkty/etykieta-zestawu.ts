// Skład zestawu na etykietę ze składników: zestaw (produkt ze składnikami w BundleComponent) bez własnego „Skład na
// etykietę” dostaje na etykiecie pozycje ze swoich składników: nazwa, skład, temperatura parzenia i kolor kropki.
//
// Zasady (lib/produkty/pliki-druku-szablon.ts korzysta z wyniku przy generowaniu i przy skrócie aktualności):
// - nazwa: krótka nazwa w zestawie, potem tytuł etykiety, potem nazwa produktu; ilość > 1 = „2 × nazwa”;
// - skład: „Skład na etykietę” składnika bez początkowego „Składniki:”, w jednej linii;
// - temperatura: dokładnie jeden zapis typu „80°C” albo „80-95°C” w „Sposób przygotowania” składnika (`analizaTemperatury`);
//   brak, kilka różnych albo zapis niejasny = pozycja bez temperatury i ostrzeżenie z SKU (nie zgadujemy);
// - składnik bez składu (także składnik, który sam jest zestawem bez własnego składu, i składnik nieprodukowy, np.
//   pudełko) = zestaw pominięty z powodem wymieniającym SKU; nigdy etykieta z niepełnym składem;
// - kolejność: jak na karcie produktu (`kolejnoscSkladnikow`: po SKU, potem po identyfikatorze), zawsze ta sama.
//
// Czyste funkcje bez rysowania (moduł ładuje też karta produktu); dane składników przychodzą z zapytania wołającego
// (`POLA_SKLADNIKOW` w select produktu), jednego na paczkę produktów.

/** Pola składnika potrzebne do pozycji etykiety (select Prisma). */
export const POLA_SKLADNIKA = {
  id: true,
  sku: true,
  title: true,
  labelTitle: true,
  labelShortName: true,
  labelText: true,
  labelBrewing: true,
  labelDotColor: true,
} as const

/** Select składników zestawu do dołączenia do zapytania o produkty (`bundleComponents: POLA_SKLADNIKOW`). */
export const POLA_SKLADNIKOW = { select: { qtyBase: true, componentId: true, component: { select: POLA_SKLADNIKA } } } as const

export interface ProduktSkladnika {
  id: string
  sku: string
  title: string
  labelTitle: string | null
  labelShortName: string | null
  labelText: string | null
  labelBrewing: string | null
  labelDotColor: string | null
}

export interface SkladnikZestawu {
  qtyBase: number
  componentId: string
  component: ProduktSkladnika
}

export interface PozycjaZestawu {
  /** SKU składnika (do komunikatów, np. o znaku bez glifu) */
  sku: string
  /** nazwa z ilością, np. „2 × Produkt A” */
  nazwa: string
  sklad: string
  /** np. „80°C”; null = bez pigułki */
  temperatura: string | null
  /** `#RRGGBB` albo null */
  kolor: string | null
}

export type SkladZestawu =
  | { ok: true; pozycje: PozycjaZestawu[]; ostrzezenia: string[] }
  | { ok: false; powod: string; skuBezSkladu: string[] }

/** Początek komunikatu o pominiętym zestawie (pełny powód: `powodBrakuSkladu`). */
export const MSG_SKLADNIKI_BEZ_SKLADU = 'Składniki zestawu bez składu na etykietę'

export const MSG_ZESTAW_BEZ_SKLADNIKOW = 'Zestaw nie ma składników ani własnego składu na etykietę.'

/** Powód pominięcia zestawu: lista SKU składników bez składu i co zrobić. */
export function powodBrakuSkladu(sku: readonly string[]): string {
  return `${MSG_SKLADNIKI_BEZ_SKLADU}: ${sku.join(', ')}. Uzupełnij „Skład / opis na etykietę” w tych produktach albo wpisz skład samego zestawu.`
}

/** Kolejność składników na etykiecie i na karcie produktu: po SKU (polskie sortowanie), potem po identyfikatorze. */
export function kolejnoscSkladnikow<T extends { componentId: string; component: { sku: string } }>(a: T, b: T): number {
  return a.component.sku.localeCompare(b.component.sku, 'pl') || (a.componentId < b.componentId ? -1 : a.componentId > b.componentId ? 1 : 0)
}

/** Tekst wielolinijkowy w jednej linii: linie przycięte, puste pominięte (jak `akapity` w etykieta-szablon.ts). */
const jednaLinia = (t: string | null | undefined) =>
  (t ?? '')
    .split(/\r\n?|\n/)
    .map((l) => l.replace(/\s+/g, ' ').trim())
    .filter(Boolean)
    .join(' ')

/** Skład bez początkowego „Składniki:” (i bez „Skład:”), w jednej linii. Pusty = ''. */
export function skladBezNaglowka(tekst: string | null | undefined): string {
  return jednaLinia(tekst).replace(/^(?:składniki|skład)\s*:\s*/iu, '').trim()
}

/**
 * Przed rozpoznaniem: zapisy stopnia Celsjusza do „°C” („ºC”, „˚C”, „℃”, „st. C”, „80 C”), wszystkie myślniki (także
 * twardy łącznik z edytora tekstu i znak minus, nie do odróżnienia na ekranie) do „-”.
 */
const normalizujStopnie = (t: string) =>
  t
    .replace(/℃/gu, '°C')
    .replace(/[º˚]/gu, '°')
    .replace(/(?<=\d\s*)st\.?\s*C(?!\p{L})/gu, '°C')
    .replace(/(?<=\d\s*)C(?!\p{L})/gu, '°C')
    .replace(/[\p{Pd}\u2212]/gu, '-')

/**
 * Zapis temperatury: jedna liczba „80°C” albo zakres „80-95°C”, „80 – 95 °C”, „80—95°C”, „80/95°C”, „80 do 95°C”,
 * „80°-95°C”, „80°C - 95°C”. Grupy: 1 = początek zakresu, 2 = łącznik, 3 = liczba przed „°C”.
 */
const ZAPIS = /(?<![\p{L}\d.,])(?:(\d+(?:[.,]\d+)?)\s*(?:°\s*(?:C(?!\p{L}))?\s*)?([-/]|\s?[dD][oO](?=\s))\s*)?(\d+(?:[.,]\d+)?)\s*°\s*C(?!\p{L})/gu

/**
 * Przed zapisem, w tej samej linii, stoi liczba i nie dzieli jej od zapisu żadne słowo opisowe ani jednostka („70-80-95°C”,
 * „80 lub 95°C”, „80…95°C”, „80 (do 95°C)”): to może być początek zakresu, więc nie zgadujemy.
 */
const LICZBA_PRZED = /\d\s*(?:°\s*)?(?:C(?!\p{L}))?(?:[^\p{L}\d\n]|(?:do|lub|albo|i|a|oraz|bądź|to|bis|aż|nawet|max|maks|od|potem)(?!\p{L}))*$/iu
/** Wyjątek: numer kroku na początku linii („1. 80°C”, „Krok 2: 80°C”). */
const NUMER_KROKU_PRZED = /^\s*(?:krok\s*)?(?:1?\d|20)[.):]+\s*$/iu
/** Po zapisie stoi łącznik i liczba bez jednostki („80°C-95”, „80°C do 95”); „80°C - 3 min” i drugi pełny zapis odpadają. */
const LICZBA_PO = /^[\s(]*(?:[-/…±+~]|\.{2,}|(?:do|lub|albo|i|a|oraz|bądź)(?!\p{L}))[\s\-/+(]*\d+(?!\d|\s*[\p{L}°]|\s*-\s*\d+\s*[\p{L}°])/iu
/** Najwyższy numer kroku przy zapisie „1 - 80°C: zalej”. */
const MAX_NUMER_KROKU = 9

/** Liczba ze stopniem, która nie weszła do żadnego rozpoznanego zapisu („80°F”, „80 stopni”, „80°”). */
const STOPIEN_NIEROZPOZNANY = /\d+(?:[.,]\d+)?\s*(?:°\s*\p{L}?|stopn\p{L}*(?:\s+C(?!\p{L}))?|st\.)/gu

const calkowita = (t: string) => (/^\d+$/.test(t) ? Number(t) : null)

export interface AnalizaTemperatury {
  /** rozpoznane zapisy bez powtórzeń, np. „80°C”, „80-95°C” */
  temperatury: string[]
  /** fragmenty z liczbą i stopniem, których nie da się jednoznacznie odczytać (wtedy bez pigułki) */
  niejasne: string[]
}

/**
 * Temperatury z tekstu „Sposób przygotowania”. Wynik zawsze w formacie pigułki „80°C” albo „80-95°C”. Wartości
 * całkowite 1–100, w zakresie początek < koniec. Każda niejednoznaczność trafia do `niejasne`, nigdy nie zgadujemy:
 * liczba spoza 1–100 („180°C”), ułamek, odwrócony zakres, liczba przed zapisem albo po nim bez słowa lub jednostki, stopień bez
 * „C”. Wyjątek: na początku linii „1 - 80°C: zalej” to numer kroku (liczba do 9, łącznik, temperatura od 50),
 * czyli 80°C; ten sam zapis w środku linii albo z temperaturą poniżej 50 jest niejasny.
 */
export function analizaTemperatury(tekst: string | null | undefined): AnalizaTemperatury {
  const t = normalizujStopnie(tekst ?? '')
  const temperatury: string[] = []
  const niejasne: string[] = []
  const dodaj = (lista: string[], x: string) => {
    if (!lista.includes(x)) lista.push(x)
  }
  let reszta = t
  for (const m of t.matchAll(ZAPIS)) {
    const fragment = m[0].trim()
    const start = m.index!
    reszta = reszta.slice(0, start) + ' '.repeat(m[0].length) + reszta.slice(start + m[0].length)
    const przed = t.slice(t.lastIndexOf('\n', start - 1) + 1, start)
    const po = t.slice(start + m[0].length).split('\n', 1)[0]!
    const obokLiczba = (LICZBA_PRZED.test(przed) && !NUMER_KROKU_PRZED.test(przed)) || LICZBA_PO.test(po)
    const b = calkowita(m[3]!)
    const a = m[1] === undefined ? undefined : calkowita(m[1])
    const lacznikMyslnik = m[2] !== undefined && m[2].trim() === '-'
    if (b === null || a === null || b < 1 || b > 100 || obokLiczba) {
      dodaj(niejasne, fragment)
      continue
    }
    if (a === undefined) {
      dodaj(temperatury, `${b}°C`)
      continue
    }
    const krokNaPoczatkuLinii = lacznikMyslnik && przed.trim() === '' && a <= MAX_NUMER_KROKU
    if (krokNaPoczatkuLinii) {
      if (b >= 50) dodaj(temperatury, `${b}°C`)
      else dodaj(niejasne, fragment)
      continue
    }
    if (a < 1 || a >= b || (a <= 20 && b >= 50)) {
      dodaj(niejasne, fragment)
      continue
    }
    dodaj(temperatury, `${a}-${b}°C`)
  }
  for (const m of reszta.matchAll(STOPIEN_NIEROZPOZNANY)) dodaj(niejasne, m[0].trim())
  return { temperatury, niejasne }
}

/**
 * Temperatura z tekstu „Sposób przygotowania”: lista różnych rozpoznanych zapisów („80°C”, „80-95°C”).
 * Dokładnie jeden (i nic niejasnego, patrz `analizaTemperatury`) = ten zapis do pigułki; zero albo kilka = bez pigułki.
 */
export function temperaturyZPrzygotowania(tekst: string | null | undefined): string[] {
  return analizaTemperatury(tekst).temperatury
}

/** Nazwa produktu na pozycji: krótka nazwa, potem tytuł etykiety, potem nazwa produktu (w jednej linii). */
export function nazwaPozycji(p: Pick<ProduktSkladnika, 'labelShortName' | 'labelTitle' | 'title'>): string {
  return jednaLinia(p.labelShortName) || jednaLinia(p.labelTitle) || jednaLinia(p.title)
}

/**
 * Temperatura do pigułki z ostrzeżeniem, gdy jej nie ma, jest kilka albo zapis jest niejasny (`analizaTemperatury`).
 * `wymagana` = brak też daje ostrzeżenie (składnik zestawu); przy produkcie pojedynczym brak temperatury jest zwykłym
 * przypadkiem, ale niejasny zapis z liczbą i stopniem daje ostrzeżenie zawsze.
 */
export function temperaturaPozycji(sku: string, przygotowanie: string | null | undefined, wymagana: boolean): { temperatura: string | null; ostrzezenie: string | null } {
  const { temperatury: t, niejasne } = analizaTemperatury(przygotowanie)
  if (niejasne.length)
    return {
      temperatura: null,
      ostrzezenie: `${sku}: niejasny zapis temperatury w „Sposób przygotowania” (${niejasne.map((x) => `„${x}”`).join(', ')}), pozycja bez temperatury. Wpisz np. „80°C” albo „80-95°C” (od 1 do 100).`,
    }
  if (t.length === 1) return { temperatura: t[0]!, ostrzezenie: null }
  if (t.length > 1) return { temperatura: null, ostrzezenie: `${sku}: kilka temperatur w „Sposób przygotowania” (${t.join(', ')}), pozycja bez temperatury.` }
  return { temperatura: null, ostrzezenie: wymagana ? `${sku}: brak temperatury (np. „80°C”) w „Sposób przygotowania”, pozycja bez temperatury.` : null }
}

const KOLOR = /^#[0-9A-F]{6}$/i

/**
 * Pozycje etykiety zestawu z jego składników (kolejność `kolejnoscSkladnikow`). Pusta lista składników albo składnik
 * bez składu = `ok: false` z powodem (wszystkie SKU bez składu).
 */
export function skladZestawu(skladniki: readonly SkladnikZestawu[]): SkladZestawu {
  const posortowane = [...skladniki].sort(kolejnoscSkladnikow)
  const bezSkladu = posortowane.filter((s) => !skladBezNaglowka(s.component.labelText)).map((s) => s.component.sku)
  if (bezSkladu.length) return { ok: false, powod: powodBrakuSkladu(bezSkladu), skuBezSkladu: bezSkladu }
  if (!posortowane.length) return { ok: false, powod: MSG_ZESTAW_BEZ_SKLADNIKOW, skuBezSkladu: [] }
  const ostrzezenia: string[] = []
  const pozycje = posortowane.map((s): PozycjaZestawu => {
    const c = s.component
    const t = temperaturaPozycji(c.sku, c.labelBrewing, true)
    if (t.ostrzezenie) ostrzezenia.push(t.ostrzezenie)
    const nazwa = nazwaPozycji(c)
    return {
      sku: c.sku,
      nazwa: s.qtyBase > 1 ? `${s.qtyBase} × ${nazwa}` : nazwa,
      sklad: skladBezNaglowka(c.labelText),
      temperatura: t.temperatura,
      kolor: c.labelDotColor && KOLOR.test(c.labelDotColor) ? c.labelDotColor.toUpperCase() : null,
    }
  })
  return { ok: true, pozycje, ostrzezenia }
}

/** Pozycja jako akapit etykiety prostej: „Nazwa: skład (80°C)”. */
export function akapitPozycji(p: Pick<PozycjaZestawu, 'nazwa' | 'sklad' | 'temperatura'>): string {
  return `${p.nazwa}: ${p.sklad}${p.temperatura ? ` (${p.temperatura})` : ''}`
}
