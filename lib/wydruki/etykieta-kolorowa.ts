// Etykieta z szablonu w wyglądzie „kolorowym”, obok wyglądu „prostego” z etykieta-szablon.ts (bez zmian).
// Układ odwzorowuje zaakceptowaną próbkę 76 × 51 mm (HTML/CSS przeliczony na pt, wymiary niżej w stałych WZOR_*):
//   - tło: obraz firmy na całą etykietę („cover”, zakotwiczony w prawym górnym rogu) albo jednolity kolor; bez tła białe,
//   - nagłówek: logo po lewej, pionowa kreska w kolorze akcentu, mały napis wersalikami nad tytułem, tytuł; bez logo
//     nagłówek od lewej krawędzi i bez kreski; prawe pole nagłówka wolne na element tła (`wolneMiejsceZPrawejMm`),
//   - pozycje: kropka w kolorze pozycji z obwódką, pogrubiona nazwa z dwukropkiem, skład, na końcu „pigułka” z
//     temperaturą (nigdy nie łamana w środku: przechodzi do następnej linii w całości),
//   - przygotowanie w zaokrąglonej ramce: same kroki „1. …” (do 4) w kolumnach z numerem w kółku (kolumny o szerokości
//     zależnej od długości tekstu; gdy słowo nie mieści się w kolumnie, kroki jeden pod drugim), inny tekst = akapity,
//   - na dole pogrubiona data (i masa, partia), po „ · ” stopka rodzaju; każdy akapit stopki od nowej linii.
// Ramka przygotowania i stopka stoją przy dolnej krawędzi (w próbce lista ma `flex: 1`).
//
// Repo jest publiczne: w tym pliku nie ma niczego z marki firmy. Logo, bańki i stempel to pliki firmy (`wyglad.logo`,
// `wyglad.tlo`), kolor akcentu i kolory pozycji przychodzą z danych.
//
// Dopasowanie jak w etykieta-szablon.ts: tryby łamania (bez łamania słów → po łączniku → po literach z ostrzeżeniem),
// w każdym wielkość od największej do najmniejszej; wszystkie wymiary (czcionki, kropki, odstępy) skalują się razem
// z wielkością treści. Gdy nic się nie mieści, koniec listy pozycji jest ucinany z „…” i wynik ma `przycieto: true`.
// Ostrzeżenie poniżej 0,9 mm wysokości „x” najmniejszej czcionki. Znak bez glifu = `bezGlifu` (błąd produktu).
// Uszkodzony albo nieobsługiwany obraz (logo, tło) = odmowa: `bladObrazu` w wyniku (bez wyjątku; PDF bez tego obrazu
// służy najwyżej do podglądu). Wołający nie przypina ani nie drukuje etykiety z `bladObrazu` ≠ null.
import { akapity, MIN_WYSOKOSC_X_MM, podzielAkapit, type EtykietaSzablonuWynik } from './etykieta-szablon'
import { obrazDoWydruku, type LimityObrazu } from './obraz'
import { normalizujTekstEtykiety, podpisBezDwukropka } from './tekst-etykiety'
import {
  doBufora,
  fontDokumentu,
  KROJE_KOLOROWE,
  MM,
  nowyDokument,
  zarejestrujKrojeKolorowe,
  znakiBezGlifu,
  type Dokument,
  type KrojKolorowy,
} from './wspolne'

/** Wersja układu kolorowego (wchodzi do skrótu danych etykiety, jak WERSJA_UKLADU wyglądu prostego). */
export const WERSJA_UKLADU_KOLOROWEGO = 1
/** Wielkość treści (pozycji) w próbce 76 × 51 mm; pozostałe czcionki są do niej proporcjonalne. */
export const ROZMIAR_WZORU_PT = 4.95
export const MIN_ROZMIAR_KOLOROWY_PT = 3.5
/**
 * Największa wielkość treści na etykiecie wielkości próbki (krótka treść, np. jedna pozycja, rośnie do niej); na większych
 * etykietach proporcjonalnie więcej. Siatka wielkości jest zakotwiczona w ROZMIAR_WZORU_PT, więc treść próbki dalej
 * wychodzi dokładnie przy 4,95 pt, a wszystkie proporcje (czcionki, wymiary) liczą się od 4,95 pt.
 */
export const MAX_ROZMIAR_KOLOROWY_PT = 7
const KROK_PT = 0.25
/** Wymiar próbki (mm): od niego liczona największa wielkość treści na większych etykietach. */
const WZOR_SZER_MM = 76
const WZOR_WYS_MM = 51
/** Limit pliku logo i tła (jak w ustawieniach rodzaju) i wymiaru w pikselach (600 dpi na 150 mm = 3543 px). */
export const LIMITY_OBRAZU_ETYKIETY: LimityObrazu = { maksBajtow: 2 * 1024 * 1024, maksBokPx: 4000, maksPikseli: 12_000_000 }
const DOMYSLNY_AKCENT = '#9CA3AF'

/** Czcionki jako krotność wielkości treści (próbka: 10 / 4,6 / 4,5 / 4,6 / 5 / 4,05 / 4,6 pt przy treści 4,95 pt). */
const SKALA = {
  tytul: 10 / 4.95,
  napis: 4.6 / 4.95,
  pigulka: 4.5 / 4.95,
  krok: 4.6 / 4.95,
  numer: 5 / 4.95,
  stopka: 4.05 / 4.95,
  data: 4.6 / 4.95,
}
/** Wymiary (mm) przy treści ROZMIAR_WZORU_PT; skalują się z wielkością treści. */
const WYMIAR = {
  logoWys: 7.6,
  odstepLogo: 3,
  kreska: 0.3,
  wciecieTytulu: 2.6,
  podNaglowkiem: 1.2,
  kropka: 3,
  kropkaGora: 0.1,
  obwodka: 0.2,
  odstepKropki: 1.5,
  podPozycja: 0.55,
  pigulkaPoziom: 0.9,
  pigulkaPromien: 1,
  ramkaPromien: 2,
  ramkaPion: 1,
  ramkaPoziom: 2,
  odstepKolumn: 1.6,
  numer: 3.3,
  odstepNumeru: 1,
  odstepKrokow: 0.6,
  nadStopka: 0.9,
}
/** Marginesy próbki (mm); na mniejszych etykietach maleją proporcjonalnie (najwyżej o połowę). */
const MARGINESY = { gora: 2.6, prawo: 4, dol: 2.2, lewo: 4 }
/** Wysokość linii jako krotność czcionki (próbka: pozycje 1,18, kroki 1,15, stopka 1,25, tytuł 1,05). */
const INTERLINIA = { pozycja: 1.18, krok: 1.15, stopka: 1.25, tytul: 1.05 }
/** Odstęp liter: napis nad tytułem 0,2 em, tytuł −0,01 em. */
const ODSTEP_LITER = { napis: 0.2, tytul: -0.01 }
const KOLOR = {
  tekst: '#5B5754',
  nazwa: '#3F3B38',
  tytul: '#4A4643',
  krok: '#4A4643',
  stopka: '#6F6965',
  obwodka: '#5B5754',
}
const KRYCIE_OBWODKI = 0.45
/**
 * Tła numerów kroków bez `wyglad.koloryKrokow`: jasne odcienie koloru akcentu (udział akcentu zmieszanego z białym,
 * po kolei), wszystkie wyraźnie ciemniejsze od tła ramki (udział 0,15), z ciemnym numerem czytelnym na każdym.
 */
const UDZIAL_AKCENTU_KROKOW = [0.5, 0.4, 0.32, 0.25]
const MAKS_KROKOW_W_KOLUMNACH = 4
/** Szerokość kolumny kroku ~ (długość tekstu)^0,85 (próbka: 1 : 1,7 : 1,15, wynik 1 : 1,63 : 1,09). */
const WYKLADNIK_KOLUMN = 0.8

const K = KROJE_KOLOROWE

// ─── dane ────────────────────────────────────────────────────────────────────────────────────────────────────────

export interface PozycjaEtykiety {
  /** Nazwa pozycji (np. krótka nazwa składnika zestawu), drukowana pogrubiona z dwukropkiem. */
  nazwa: string
  sklad?: string | null
  /** Tekst pigułki, np. „80°C”; pusty = bez pigułki. */
  temperatura?: string | null
  /** Kolor kropki `#RRGGBB`; brak = bez kropki. */
  kolor?: string | null
}

export interface EtykietaKolorowaDane {
  tytul: string
  /** Mały napis nad tytułem (drukowany wersalikami). */
  napisNadTytulem?: string | null
  pozycje: PozycjaEtykiety[]
  /** Sposób przygotowania: linie „1. …” (do 4) = kroki w kolumnach, inny tekst = akapity w ramce. */
  przygotowanie?: string | null
  masa?: string | null
  numerPartii?: string | null
  /** Data już w formacie do druku. */
  data: string
  podpisDaty: string
  stopka?: string | null
}

export interface WygladKolorowy {
  /** Kolor kreski w nagłówku; z niego jaśniejsze tła pigułki i ramki oraz ciemniejszy napis nad tytułem. */
  kolorAkcentu?: string | null
  /** Pas od prawej krawędzi etykiety (mm), w który nie wchodzi nagłówek (miejsce na element z tła). */
  wolneMiejsceZPrawejMm?: number | null
  /** Logo PNG/JPG. */
  logo?: Buffer | null
  /** Tło PNG/JPG na całą etykietę; ma pierwszeństwo przed `kolorTla`. */
  tlo?: Buffer | null
  kolorTla?: string | null
  /**
   * Tła kółek z numerami kroków `#RRGGBB` (do 4, po kolei; mniej kolorów niż kroków = od początku). Brak = jasne odcienie
   * koloru akcentu. Kolor spoza formatu = ostrzeżenie i odcienie akcentu.
   */
  /** kolory kroków po kolei, do 4; pusty element ('') = odcień akcentu dla tego kroku */
  koloryKrokow?: string[] | null
}

export interface EtykietaKolorowaOpcje {
  szerokoscMm: number
  wysokoscMm: number
  utworzono?: Date
  wyglad?: WygladKolorowy
}

export type PoleEtykietyKolorowej =
  | 'tytul'
  | 'napisNadTytulem'
  | 'nazwa'
  | 'sklad'
  | 'temperatura'
  | 'przygotowanie'
  | 'masa'
  | 'numerPartii'
  | 'data'
  | 'podpisDaty'
  | 'stopka'

/** Pola jak `EtykietaSzablonuWynik`; `bezGlifu` ma dodatkowo numer pozycji (od 0) dla pól pozycji. */
export interface EtykietaKolorowaWynik extends Omit<EtykietaSzablonuWynik, 'bezGlifu'> {
  bezGlifu: { pole: PoleEtykietyKolorowej; znak: string; pozycja?: number }[]
  /**
   * Podane logo albo tło jest uszkodzone albo nieobsługiwane (opis dla człowieka); `null` = obrazy w porządku albo brak.
   * Gdy nie `null`, etykiety nie wolno przypiąć do produktu ani wydrukować: PDF powstał bez tego obrazu.
   */
  bladObrazu: string | null
}

const KOLOR_HEX = /^#[0-9a-f]{6}$/i

/** Dane po normalizacji tekstu (NFC, bez znaków zerowej szerokości). */
export function normalizujDaneKolorowe(d: EtykietaKolorowaDane): EtykietaKolorowaDane {
  const n = normalizujTekstEtykiety
  return {
    tytul: n(d.tytul),
    napisNadTytulem: n(d.napisNadTytulem),
    pozycje: d.pozycje.map((p) => ({ nazwa: n(p.nazwa), sklad: n(p.sklad), temperatura: n(p.temperatura), kolor: p.kolor })),
    przygotowanie: n(d.przygotowanie),
    masa: n(d.masa),
    numerPartii: n(d.numerPartii),
    data: n(d.data),
    podpisDaty: n(d.podpisDaty),
    stopka: n(d.stopka),
  }
}

/**
 * Czy plik nada się na logo albo tło etykiety kolorowej (PNG bez przeplotu albo JPG, do 2 MB i 4000 px na bok).
 * Do sprawdzenia przy wgraniu pliku w ustawieniach rodzaju; przy rysowaniu plik, który nie przejdzie, daje `bladObrazu`.
 */
export function sprawdzObrazEtykiety(obraz: Buffer | null | undefined): { ok: true } | { ok: false; powod: string } {
  if (!obraz || obraz.length === 0) return { ok: false, powod: 'Plik jest pusty.' }
  if (obraz.length > LIMITY_OBRAZU_ETYKIETY.maksBajtow) return { ok: false, powod: 'Plik jest większy niż 2 MB.' }
  if (!obrazDoWydruku(obraz, LIMITY_OBRAZU_ETYKIETY)) {
    return { ok: false, powod: 'Plik nie jest poprawnym obrazem PNG albo JPG (PNG bez przeplotu, najwyżej 4000 px na bok).' }
  }
  return { ok: true }
}

// ─── kolory ──────────────────────────────────────────────────────────────────────────────────────────────────────

function rgb(hex: string): [number, number, number] {
  const v = parseInt(hex.slice(1), 16)
  return [(v >> 16) & 255, (v >> 8) & 255, v & 255]
}
const hex = (c: number[]) => `#${c.map((x) => Math.round(Math.min(255, Math.max(0, x))).toString(16).padStart(2, '0')).join('')}`.toUpperCase()
/** Kolor zmieszany z białym: udział koloru `a` (0–1). */
const rozjasnij = (kolor: string, a: number) => hex(rgb(kolor).map((x) => 255 - (255 - x) * a))

/** Ciemniejsza wersja akcentu na napis nad tytułem (HSL: nasycenie × 0,9, jasność − 0,135; próbka #BFD15C → #9AAE3A). */
function przyciemnij(kolor: string): string {
  const [r, g, b] = rgb(kolor).map((x) => x / 255) as [number, number, number]
  const max = Math.max(r, g, b)
  const min = Math.min(r, g, b)
  const l = (max + min) / 2
  const d = max - min
  let h = 0
  let s = 0
  if (d > 0) {
    s = d / (1 - Math.abs(2 * l - 1))
    h = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4
    h *= 60
  }
  const s2 = s * 0.9
  const l2 = Math.max(0, l - 0.135)
  const c = (1 - Math.abs(2 * l2 - 1)) * s2
  const x = c * (1 - Math.abs(((h / 60) % 2) - 1))
  const m = l2 - c / 2
  const [r1, g1, b1] = h < 60 ? [c, x, 0] : h < 120 ? [x, c, 0] : h < 180 ? [0, c, x] : h < 240 ? [0, x, c] : h < 300 ? [x, 0, c] : [c, 0, x]
  return hex([(r1 + m) * 255, (g1 + m) * 255, (b1 + m) * 255])
}

// ─── tekst i zawijanie ───────────────────────────────────────────────────────────────────────────────────────────

/** Kawałek tekstu jednym krojem i wielkością (słowo albo pigułka). */
interface Kawalek {
  t: string
  kroj: KrojKolorowy
  r: number
  kolor: string
  /** spacja przed kawałkiem (false = sklejony z poprzednim) */
  spacja: boolean
  /** odstęp liter (pt) */
  odstep?: number
  /** pigułka: tło, nigdy nie łamana */
  pigulka?: { tlo: string; poziom: number; promien: number }
}
interface Ulozony {
  k: Kawalek
  x: number
}
type Lamanie = 'wcale' | 'lacznik' | 'litery'

class Miarka {
  private cache = new Map<string, number>()
  constructor(private doc: Dokument) {}
  /**
   * Szerokość tekstu (pt) w kroju i wielkości. Odstęp liter dochodzi po KAŻDYM znaku, także ostatnim i spacji, jak
   * `letter-spacing` w przeglądarce i operator Tc w PDF (pdfkit rysuje grupę słów jednym wywołaniem z tym samym Tc).
   */
  tekst(t: string, kroj: KrojKolorowy, r: number, odstep = 0): number {
    const klucz = `${kroj}${t}`
    let w = this.cache.get(klucz)
    if (w === undefined) {
      w = this.doc.font(kroj).fontSize(100).widthOfString(t) / 100
      this.cache.set(klucz, w)
    }
    return w * r + odstep * Array.from(t).length
  }
  kawalek(k: Kawalek): number {
    return this.tekst(k.t, k.kroj, k.r, k.odstep) + (k.pigulka ? 2 * k.pigulka.poziom : 0)
  }
  /** spacja między kawałkami: krojem obu, gdy ten sam (z odstępem liter), inaczej krojem podstawowym bloku */
  spacja(a: Kawalek, b: Kawalek, podstawa: { kroj: KrojKolorowy; r: number }): number {
    if (a.kroj === b.kroj && a.r === b.r && !a.pigulka && !b.pigulka) return this.tekst(' ', a.kroj, a.r, a.odstep)
    return this.tekst(' ', podstawa.kroj, podstawa.r)
  }
}

/** Słowo pocięte w kawałki nie szersze niż linia (części = po łączniku albo pojedyncze znaki). */
function pakuj(m: Miarka, czesci: string[], k: Kawalek, szer: number): string[] {
  const out: string[] = []
  let kawalek = ''
  for (const c of czesci) {
    if (kawalek && m.tekst(kawalek + c, k.kroj, k.r, k.odstep) > szer) {
      out.push(kawalek)
      kawalek = ''
    }
    kawalek += c
  }
  if (kawalek) out.push(kawalek)
  return out
}

interface Zawiniete {
  linie: Ulozony[][]
  niemozliwe: boolean
  podzielone: string[]
}

/** Zawijanie zachłanne (jak przeglądarka); pigułka przechodzi do nowej linii w całości i nigdy nie jest dzielona. */
/** `szerokosc`: stała albo zależna od numeru linii (linie obok wolnego pola z prawej są węższe). */
function zawin(m: Miarka, kawalki: Kawalek[], szerokosc: number | ((nrLinii: number) => number), lamanie: Lamanie, podstawa: { kroj: KrojKolorowy; r: number }): Zawiniete {
  const szerLinii = typeof szerokosc === 'number' ? () => szerokosc : szerokosc
  const linie: Ulozony[][] = []
  const podzielone: string[] = []
  let niemozliwe = false
  let biezaca: Ulozony[] = []
  let x = 0
  const nowaLinia = () => {
    linie.push(biezaca)
    biezaca = []
    x = 0
  }
  for (const k of kawalki) {
    const w = m.kawalek(k)
    const poprzedni = biezaca[biezaca.length - 1]?.k
    const sp = poprzedni && k.spacja ? m.spacja(poprzedni, k, podstawa) : 0
    if (biezaca.length && x + sp + w > szerLinii(linie.length) + 1e-6) nowaLinia()
    const szer = szerLinii(linie.length)
    if (!biezaca.length && w > szer + 1e-6) {
      let czesci: string[] | null = null
      if (!k.pigulka) {
        const poLaczniku = k.t.split(/(?<=-)/).filter(Boolean)
        if (lamanie !== 'wcale' && poLaczniku.length > 1 && poLaczniku.every((c) => m.tekst(c, k.kroj, k.r, k.odstep) <= szer)) czesci = pakuj(m, poLaczniku, k, szer)
        else if (lamanie === 'litery') {
          czesci = pakuj(m, Array.from(k.t), k, szer)
          podzielone.push(k.t)
        }
      }
      if (!czesci) {
        niemozliwe = true
        czesci = [k.t]
      }
      czesci.slice(0, -1).forEach((t) => linie.push([{ k: { ...k, t }, x: 0 }]))
      const ost = { ...k, t: czesci[czesci.length - 1]! }
      biezaca = [{ k: ost, x: 0 }]
      x = m.kawalek(ost)
      continue
    }
    const start = biezaca.length ? x + sp : 0
    biezaca.push({ k, x: start })
    x = start + w
  }
  if (biezaca.length) linie.push(biezaca)
  return { linie, niemozliwe, podzielone }
}

const slowa = (tekst: string, kroj: KrojKolorowy, r: number, kolor: string, extra: Partial<Kawalek> = {}): Kawalek[] =>
  tekst
    .split(' ')
    .filter(Boolean)
    .map((t) => ({ t, kroj, r, kolor, spacja: true, ...extra }))

/** Akapit z pogrubionym początkiem do dwukropka (jak w wyglądzie prostym). */
function akapitZPoczatkiem(tekst: string, r: number, zwykly: KrojKolorowy, kolor: string): Kawalek[] {
  const { pogrubione, zwykle } = podzielAkapit(tekst)
  return [...slowa(pogrubione, K.gruby, r, KOLOR.nazwa), ...slowa(zwykle, zwykly, r, kolor)]
}

// ─── układ ───────────────────────────────────────────────────────────────────────────────────────────────────────

interface Metryka {
  /** wznoszenie i zejście (em) z tabel fontu, jak „line-height: normal” w przeglądarce */
  asc: number
  desc: number
  xNaEm: number
}

/** Linia w bloku: wysokość i pozycja linii bazowej względem góry linii. */
interface LiniaBloku {
  el: Ulozony[]
  wys: number
  baza: number
}

function linieBloku(linie: Ulozony[][], interlinia: number, met: Metryka): LiniaBloku[] {
  return linie.map((el) => {
    const f = Math.max(...el.map((u) => u.k.r))
    const wys = interlinia * f
    return { el, wys, baza: (wys - (met.asc + met.desc) * f) / 2 + met.asc * f }
  })
}
const wysokoscLinii = (l: LiniaBloku[]) => l.reduce((s, x) => s + x.wys, 0)

interface Wiersz {
  linie: LiniaBloku[]
  kolor: string | null
  wys: number
}

type WariantKrokow = 'kolumny' | 'lista' | 'akapity'

interface Ramka {
  wariant: WariantKrokow
  /** akapity nad krokami (np. nagłówek „Sposób przygotowania:”) i akapity w wariancie „akapity” */
  naglowek: LiniaBloku[]
  kroki: { numer: string; x: number; szer: number; linie: LiniaBloku[]; y: number }[]
  wys: number
}

interface Uklad {
  r: number
  k: number
  /** nagłówek */
  logo: { szer: number; wys: number } | null
  napis: LiniaBloku[]
  tytul: LiniaBloku[]
  xTytulu: number
  wysNaglowka: number
  wiersze: Wiersz[]
  ramka: Ramka | null
  stopka: LiniaBloku[]
  niemozliwe: boolean
  /** słowo tytułu nie mieści się w linii (wtedy tytuł może zmaleć niezależnie od treści) */
  niemozliweTytul: boolean
  podzielone: string[]
}

interface Kontekst {
  m: Miarka
  met: Metryka
  dane: EtykietaKolorowaDane
  kroki: { naglowek: string[]; kroki: { numer: string; tekst: string }[] } | null
  akcent: { pigulka: string; ramka: string; napis: string; kroki: string[] }
  logoProporcja: number | null
  /** wnętrze etykiety (pt) */
  x0: number
  y0: number
  szer: number
  wys: number
  /** prawa granica nagłówka (pt od lewej krawędzi) */
  prawaNaglowka: number
  /** dolna granica wolnego pola z prawej (pt od górnej krawędzi wnętrza): wysokość nagłówka próbki, stała w mm */
  strefaWolnaDo: number
  kropki: boolean
}

/** Kroki z przygotowania: same linie „N. …” (1–4), opcjonalnie poprzedzone nagłówkiem zakończonym dwukropkiem. */
export function krokiPrzygotowania(tekst: string | null | undefined): { naglowek: string[]; kroki: { numer: string; tekst: string }[] } | null {
  const a = akapity(tekst)
  if (!a.length) return null
  const naglowek: string[] = []
  let i = 0
  if (!/^\d+[.)]\s/.test(a[0]!) && /:$/.test(a[0]!)) naglowek.push(a[i++]!)
  const reszta = a.slice(i)
  if (!reszta.length || reszta.length > MAKS_KROKOW_W_KOLUMNACH) return null
  const kroki: { numer: string; tekst: string }[] = []
  for (const l of reszta) {
    const m = /^(\d+)[.)]\s+(.+)$/.exec(l)
    if (!m) return null
    kroki.push({ numer: m[1]!, tekst: m[2]! })
  }
  return { naglowek, kroki }
}

function uklad(c: Kontekst, r: number, lamanie: Lamanie, wariant: WariantKrokow, skalaTytulu: number): Uklad {
  const { m, met, dane } = c
  const k = r / ROZMIAR_WZORU_PT
  const mm = (v: number) => v * k * MM
  const u: Uklad = { r, k, logo: null, napis: [], tytul: [], xTytulu: c.x0, wysNaglowka: 0, wiersze: [], ramka: null, stopka: [], niemozliwe: false, niemozliweTytul: false, podzielone: [] }
  const zbierz = (z: Zawiniete, tytul = false) => {
    if (z.niemozliwe) u[tytul ? 'niemozliweTytul' : 'niemozliwe'] = true
    u.podzielone.push(...z.podzielone)
    return z.linie
  }

  // nagłówek
  if (c.logoProporcja) {
    let wys = mm(WYMIAR.logoWys)
    let szer = wys * c.logoProporcja
    const maks = c.szer * 0.45
    if (szer > maks) {
      wys *= maks / szer
      szer = maks
    }
    u.logo = { szer, wys }
    u.xTytulu = c.x0 + szer + mm(WYMIAR.odstepLogo) + mm(WYMIAR.kreska) + mm(WYMIAR.wciecieTytulu)
  }
  const szerTytulu = c.prawaNaglowka - u.xTytulu
  if (szerTytulu <= 0) u.niemozliweTytul = true
  const rN = r * SKALA.napis
  const napis = (dane.napisNadTytulem ?? '').replace(/\s+/g, ' ').trim().toLocaleUpperCase('pl')
  if (napis) {
    const kaw = slowa(napis, K.pogrubiony, rN, c.akcent.napis, { odstep: ODSTEP_LITER.napis * rN })
    u.napis = linieBloku(zbierz(zawin(m, kaw, Math.max(1, szerTytulu), lamanie, { kroj: K.pogrubiony, r: rN }), true), met.asc + met.desc, met)
  }
  const rT = r * SKALA.tytul * skalaTytulu
  for (const linia of akapity(dane.tytul)) {
    const kaw = slowa(linia, K.gruby, rT, KOLOR.tytul, { odstep: ODSTEP_LITER.tytul * rT })
    u.tytul.push(...linieBloku(zbierz(zawin(m, kaw, Math.max(1, szerTytulu), lamanie, { kroj: K.gruby, r: rT }), true), INTERLINIA.tytul, met))
  }
  u.wysNaglowka = Math.max(u.logo?.wys ?? 0, wysokoscLinii(u.napis) + wysokoscLinii(u.tytul))

  // pozycje
  const szerWiersza = c.szer - (c.kropki ? mm(WYMIAR.kropka) + mm(WYMIAR.odstepKropki) : 0)
  const rP = r * SKALA.pigulka
  // linie, których góra wypada w wolnym polu z prawej (strefa elementu tła), kończą się przed tym polem
  let yWiersza = u.wysNaglowka + mm(WYMIAR.podNaglowkiem)
  const lhP = INTERLINIA.pozycja * r
  const szerWStrefie = Math.min(szerWiersza, c.prawaNaglowka - c.x0 - (szerWiersza === c.szer ? 0 : c.szer - szerWiersza))
  const szerPozycji = (nr: number) => (yWiersza + nr * lhP < c.strefaWolnaDo - 1e-6 ? szerWStrefie : szerWiersza)
  for (const p of dane.pozycje) {
    const kaw: Kawalek[] = []
    const nazwa = p.nazwa.replace(/\s+/g, ' ').trim()
    const sklad = akapity(p.sklad).join(' ')
    if (nazwa) kaw.push(...slowa(sklad && !nazwa.endsWith(':') ? `${nazwa}:` : nazwa, K.gruby, r, KOLOR.nazwa))
    kaw.push(...slowa(sklad, K.zwykly, r, KOLOR.tekst))
    const temp = (p.temperatura ?? '').replace(/\s+/g, ' ').trim()
    if (temp) {
      kaw.push({ t: temp, kroj: K.pogrubiony, r: rP, kolor: KOLOR.tytul, spacja: true, pigulka: { tlo: c.akcent.pigulka, poziom: mm(WYMIAR.pigulkaPoziom), promien: mm(WYMIAR.pigulkaPromien) } })
    }
    if (!kaw.length) continue
    const linie = linieBloku(zbierz(zawin(m, kaw, szerPozycji, lamanie, { kroj: K.zwykly, r })), INTERLINIA.pozycja, met)
    const kolor = p.kolor && KOLOR_HEX.test(p.kolor) ? p.kolor : null
    const wys = Math.max(wysokoscLinii(linie), kolor ? mm(WYMIAR.kropka + WYMIAR.kropkaGora) : 0) + mm(WYMIAR.podPozycja)
    u.wiersze.push({ linie, kolor, wys })
    yWiersza += wys
  }

  // ramka przygotowania
  const rK = r * SKALA.krok
  const przyg = akapity(dane.przygotowanie)
  if (przyg.length) {
    const wewn = c.szer - 2 * mm(WYMIAR.ramkaPoziom)
    const akapit = (t: string, szer: number) => linieBloku(zbierz(zawin(m, akapitZPoczatkiem(t, rK, K.sredni, KOLOR.krok), szer, lamanie, { kroj: K.sredni, r: rK })), INTERLINIA.krok, met)
    const ramka: Ramka = { wariant, naglowek: [], kroki: [], wys: 0 }
    const numer = mm(WYMIAR.numer)
    const obokNumeru = numer + mm(WYMIAR.odstepNumeru)
    if (wariant === 'akapity' || !c.kroki) {
      ramka.wariant = 'akapity'
      for (const a of przyg) ramka.naglowek.push(...akapit(a, wewn))
      ramka.wys = wysokoscLinii(ramka.naglowek)
    } else {
      for (const a of c.kroki.naglowek) ramka.naglowek.push(...akapit(a, wewn))
      const yKrokow = wysokoscLinii(ramka.naglowek) + (ramka.naglowek.length ? mm(WYMIAR.odstepKrokow) : 0)
      if (wariant === 'kolumny') {
        const n = c.kroki.kroki.length
        const wagi = c.kroki.kroki.map((s) => Math.pow(Math.max(1, Array.from(s.tekst).length), WYKLADNIK_KOLUMN))
        const suma = wagi.reduce((a, b) => a + b, 0)
        const doPodzialu = wewn - (n - 1) * mm(WYMIAR.odstepKolumn)
        let x = 0
        let maks = 0
        c.kroki.kroki.forEach((s, i) => {
          const szer = (doPodzialu * wagi[i]!) / suma
          const z = zawin(m, slowa(s.tekst, K.sredni, rK, KOLOR.krok), szer - obokNumeru, 'wcale', { kroj: K.sredni, r: rK })
          if (z.niemozliwe) u.niemozliwe = true // słowo nie mieści się w kolumnie: wariant „lista”
          const linie = linieBloku(z.linie, INTERLINIA.krok, met)
          ramka.kroki.push({ numer: s.numer, x, szer, linie, y: yKrokow })
          maks = Math.max(maks, wysokoscLinii(linie), numer)
          x += szer + mm(WYMIAR.odstepKolumn)
        })
        ramka.wys = yKrokow + maks
      } else {
        let y = yKrokow
        c.kroki.kroki.forEach((s, i) => {
          const linie = linieBloku(zbierz(zawin(m, slowa(s.tekst, K.sredni, rK, KOLOR.krok), wewn - obokNumeru, lamanie, { kroj: K.sredni, r: rK })), INTERLINIA.krok, met)
          if (i) y += mm(WYMIAR.odstepKrokow)
          ramka.kroki.push({ numer: s.numer, x: 0, szer: wewn, linie, y })
          y += Math.max(wysokoscLinii(linie), numer)
        })
        ramka.wys = y
      }
    }
    ramka.wys += 2 * mm(WYMIAR.ramkaPion)
    u.ramka = ramka
  }

  // stopka: data (i masa, partia) pogrubione, po „·” pierwszy akapit stopki; kolejne akapity od nowej linii
  const rS = r * SKALA.stopka
  const rD = r * SKALA.data
  const pierwsza: Kawalek[] = []
  const kropka = (): Kawalek => ({ t: '·', kroj: K.zwykly, r: rS, kolor: KOLOR.stopka, spacja: true })
  const etykietowane = (podpis: string, wartosc: string) => {
    if (pierwsza.length) pierwsza.push(kropka())
    pierwsza.push(...slowa(`${podpis}: ${wartosc.replace(/\s+/g, ' ').trim()}`, K.gruby, rD, KOLOR.nazwa))
  }
  if (dane.data.trim()) etykietowane(podpisBezDwukropka(dane.podpisDaty), dane.data)
  if (dane.masa?.trim()) etykietowane('Masa netto', dane.masa)
  if (dane.numerPartii?.trim()) etykietowane('Partia', dane.numerPartii)
  const st = akapity(dane.stopka)
  if (st.length) {
    if (pierwsza.length) pierwsza.push(kropka())
    pierwsza.push(...slowa(st[0]!, K.zwykly, rS, KOLOR.stopka))
  }
  const podstawaStopki = { kroj: K.zwykly, r: rS }
  if (pierwsza.length) u.stopka.push(...linieBloku(zbierz(zawin(m, pierwsza, c.szer, lamanie, podstawaStopki)), INTERLINIA.stopka, met))
  for (const a of st.slice(1)) u.stopka.push(...linieBloku(zbierz(zawin(m, slowa(a, K.zwykly, rS, KOLOR.stopka), c.szer, lamanie, podstawaStopki)), INTERLINIA.stopka, met))
  return u
}

const wysokoscListy = (u: Uklad) => u.wiersze.reduce((s, w) => s + w.wys, 0)
function wysokoscUkladu(u: Uklad): number {
  const mm = (v: number) => v * u.k * MM
  return (
    u.wysNaglowka +
    (u.wiersze.length ? mm(WYMIAR.podNaglowkiem) + wysokoscListy(u) : 0) +
    (u.ramka?.wys ?? 0) +
    (u.stopka.length ? mm(WYMIAR.nadStopka) + wysokoscLinii(u.stopka) : 0)
  )
}

/**
 * Wielkości treści od największej (nie większej niż `rMax`) do minimum, na siatce ROZMIAR_WZORU_PT + n · KROK_PT
 * (bez błędu zaokrąglenia: liczone z n, nie odejmowaniem), zawsze z minimum na końcu.
 */
export function rozmiaryKolorowe(rMax: number): number[] {
  const out: number[] = []
  const zaokr = (v: number) => Math.round(v * 1000) / 1000
  for (let n = Math.floor((rMax - ROZMIAR_WZORU_PT) / KROK_PT + 1e-9); ; n--) {
    const r = zaokr(ROZMIAR_WZORU_PT + n * KROK_PT)
    if (r <= MIN_ROZMIAR_KOLOROWY_PT + 1e-9) break
    out.push(r)
  }
  out.push(MIN_ROZMIAR_KOLOROWY_PT)
  return out
}

function dopasuj(c: Kontekst, rMax: number): Uklad | null {
  const warianty: WariantKrokow[] = c.kroki ? ['kolumny', 'lista'] : ['akapity']
  for (const lamanie of ['wcale', 'lacznik', 'litery'] as const) {
    for (const r of rozmiaryKolorowe(rMax)) {
      // tytuł może zmaleć niezależnie (do wielkości treści), gdy jego słowo nie mieści się w linii
      for (let skala = 1; r * SKALA.tytul * skala >= r - 1e-9; skala -= 0.05) {
        let tytulZaSzeroki = false
        for (const wariant of warianty) {
          const u = uklad(c, r, lamanie, wariant, skala)
          if (!u.niemozliwe && !u.niemozliweTytul && wysokoscUkladu(u) <= c.wys + 1e-6) return u
          if (u.niemozliweTytul) tytulZaSzeroki = true
        }
        if (!tytulZaSzeroki) break
      }
    }
  }
  return null
}
/**
 * Układ przy najmniejszej czcionce, gdy nic się nie mieści: ten sam porządek co w `dopasuj` (tryb łamania, skala tytułu,
 * kolumny kroków przed listą), ale bez warunku wysokości; nadmiar utnie `przytnij`.
 */
function ukladDoPrzyciecia(c: Kontekst): Uklad {
  const warianty: WariantKrokow[] = c.kroki ? ['kolumny', 'lista'] : ['akapity']
  const r = MIN_ROZMIAR_KOLOROWY_PT
  for (const lamanie of ['wcale', 'lacznik', 'litery'] as const) {
    for (let skala = 1; r * SKALA.tytul * skala >= r - 1e-9; skala -= 0.05) {
      for (const wariant of warianty) {
        const u = uklad(c, r, lamanie, wariant, skala)
        if (!u.niemozliwe && !u.niemozliweTytul) return u
      }
    }
  }
  return uklad(c, r, 'litery', warianty[warianty.length - 1]!, 1)
}

const koniecKawalka = (c: Kontekst, e: Ulozony) => e.x + c.m.kawalek(e.k)

/** Ucina koniec listy pozycji (potem ramkę i stopkę od końca), aż całość się zmieści; ostatnia linia listy dostaje „…”. */
function przytnij(c: Kontekst, u: Uklad): boolean {
  let ucieto = false
  while (wysokoscUkladu(u) > c.wys + 1e-6) {
    const w = u.wiersze[u.wiersze.length - 1]
    if (w) {
      const usunieta = w.linie.pop()!
      w.wys -= usunieta.wys
      if (!w.linie.length) u.wiersze.pop()
      ucieto = true
    } else if (u.ramka) {
      u.ramka = null
      ucieto = true
    } else if (u.stopka.length) {
      u.stopka.pop()
      ucieto = true
    } else break
  }
  const w = u.wiersze[u.wiersze.length - 1]
  if (!ucieto || !w) return ucieto
  const l = w.linie[w.linie.length - 1]!
  const el = l.el.filter((e) => !e.k.pigulka)
  const szerWiersza = c.szer - (c.kropki ? WYMIAR.kropka * u.k * MM + WYMIAR.odstepKropki * u.k * MM : 0)
  const zWielokropkiem = (): Ulozony[] => {
    const ost = el[el.length - 1]!
    return [...el.slice(0, -1), { ...ost, k: { ...ost.k, t: `${ost.k.t}…` } }]
  }
  while (el.length > 1 && koniecKawalka(c, zWielokropkiem()[el.length - 1]!) > szerWiersza) el.pop()
  l.el = el.length ? zWielokropkiem() : [{ k: { t: '…', kroj: K.zwykly, r: u.r, kolor: KOLOR.tekst, spacja: false }, x: 0 }]
  return true
}

// ─── rysowanie ───────────────────────────────────────────────────────────────────────────────────────────────────

function rysujLinie(doc: Dokument, m: Miarka, met: Metryka, linie: LiniaBloku[], x0: number, y0: number): number {
  let y = y0
  for (const l of linie) {
    const baza = y + l.baza
    // kolejne kawałki tym samym krojem jednym wywołaniem (czytelna warstwa tekstu w PDF)
    let i = 0
    while (i < l.el.length) {
      const e = l.el[i]!
      if (e.k.pigulka) {
        const p = e.k.pigulka
        const w = m.kawalek(e.k)
        // tło jak tło elementu inline w przeglądarce: pole wznoszenia i zejścia kroju pigułki
        doc.save().roundedRect(x0 + e.x, baza - met.asc * e.k.r, w, (met.asc + met.desc) * e.k.r, p.promien).fill(p.tlo).restore()
        doc.font(e.k.kroj).fontSize(e.k.r).fillColor(e.k.kolor).text(e.k.t, x0 + e.x + p.poziom, baza, { lineBreak: false, baseline: 'alphabetic' })
        i++
        continue
      }
      let j = i + 1
      while (j < l.el.length && !l.el[j]!.k.pigulka && l.el[j]!.k.kroj === e.k.kroj && l.el[j]!.k.r === e.k.r && l.el[j]!.k.kolor === e.k.kolor) j++
      const tekst = l.el
        .slice(i, j)
        .map((x) => x.k.t)
        .join(' ')
      // spacje pdfkit rysuje swoją szerokością; pozycje słów liczy zawijanie, więc grupujemy tylko, gdy się zgadzają
      const zgodne = l.el.slice(i + 1, j).every((x, n) => Math.abs(x.x - (l.el[i + n]!.x + m.kawalek(l.el[i + n]!.k) + m.tekst(' ', e.k.kroj, e.k.r, e.k.odstep))) < 0.01)
      if (zgodne) {
        doc.font(e.k.kroj).fontSize(e.k.r).fillColor(e.k.kolor).text(tekst, x0 + e.x, baza, { lineBreak: false, baseline: 'alphabetic', characterSpacing: e.k.odstep ?? 0 })
        i = j
      } else {
        doc.font(e.k.kroj).fontSize(e.k.r).fillColor(e.k.kolor).text(e.k.t, x0 + e.x, baza, { lineBreak: false, baseline: 'alphabetic', characterSpacing: e.k.odstep ?? 0 })
        i++
      }
    }
    y += l.wys
  }
  return y
}

/** Obraz otwarty przez pdfkit (parsowanie nagłówka synchronicznie; typy pdfkit nie opisują openImage). */
function otworzObraz(doc: Dokument, b: Buffer): { width: number; height: number } {
  return (doc as unknown as { openImage(b: Buffer): { width: number; height: number } }).openImage(b)
}

/** Obraz cover w prostokącie etykiety, zakotwiczony w prawym górnym rogu (element tła przy prawej krawędzi zostaje). */
function rysujTlo(doc: Dokument, obraz: Buffer, szer: number, wys: number): void {
  const img = otworzObraz(doc, obraz)
  const s = Math.max(szer / img.width, wys / img.height)
  const w = img.width * s
  const h = img.height * s
  doc.save().rect(0, 0, szer, wys).clip()
  doc.image(obraz, szer - w, 0, { width: w, height: h })
  doc.restore()
}

const POLA_TEKSTU: ('tytul' | 'napisNadTytulem' | 'przygotowanie' | 'masa' | 'numerPartii' | 'data' | 'podpisDaty' | 'stopka')[] = [
  'tytul',
  'napisNadTytulem',
  'przygotowanie',
  'masa',
  'numerPartii',
  'data',
  'podpisDaty',
  'stopka',
]
const liczbaMm = (v: number) => v.toFixed(2).replace('.', ',')

/** Rysuje etykietę w wyglądzie kolorowym na jednej stronie o podanym wymiarze (co najmniej 20 × 15 mm). */
export async function etykietaKolorowa(wejscie: EtykietaKolorowaDane, opcje: EtykietaKolorowaOpcje): Promise<EtykietaKolorowaWynik> {
  if (!(opcje.szerokoscMm >= 20 && opcje.wysokoscMm >= 15)) throw new Error('Etykieta musi mieć co najmniej 20 × 15 mm')
  const dane = normalizujDaneKolorowe(wejscie)
  const wyglad = opcje.wyglad ?? {}
  const szer = opcje.szerokoscMm * MM
  const wys = opcje.wysokoscMm * MM
  const doc = nowyDokument({ tytul: `Etykieta ${dane.tytul.replace(/\s+/g, ' ').trim()}`, rozmiar: [szer, wys], utworzono: opcje.utworzono })
  zarejestrujKrojeKolorowe(doc)
  const ostrzezenia: string[] = []

  // znaki bez glifu w którymkolwiek z krojów
  const fonty = Object.values(K).map((k) => fontDokumentu(doc, k))
  const bezGlifu: EtykietaKolorowaWynik['bezGlifu'] = []
  const sprawdz = (pole: PoleEtykietyKolorowej, t: string | null | undefined, pozycja?: number) => {
    if (typeof t !== 'string' || !t) return
    for (const znak of new Set(fonty.flatMap((f) => znakiBezGlifu(f, t)))) bezGlifu.push(pozycja === undefined ? { pole, znak } : { pole, znak, pozycja })
  }
  for (const pole of POLA_TEKSTU) sprawdz(pole, pole === 'napisNadTytulem' ? dane.napisNadTytulem?.toLocaleUpperCase('pl') : dane[pole])
  dane.pozycje.forEach((p, i) => {
    sprawdz('nazwa', p.nazwa, i)
    sprawdz('sklad', p.sklad, i)
    sprawdz('temperatura', p.temperatura, i)
  })
  const f0 = fonty[0] as unknown as { ascent?: number; descent?: number; unitsPerEm?: number } | null
  const upm = f0?.unitsPerEm || 1000
  const met: Metryka = {
    asc: (f0?.ascent ?? 1038) / upm,
    desc: Math.abs(f0?.descent ?? -222) / upm,
    xNaEm: Math.min(...fonty.map((f) => (f?.xHeight && f.unitsPerEm ? f.xHeight / f.unitsPerEm : 0.536))),
  }

  // kolory
  const zlyKolor = (co: string, v: string) => ostrzezenia.push(`${co}: „${v}” to nie jest kolor #RRGGBB, pominięty.`)
  let akcent = DOMYSLNY_AKCENT
  if (wyglad.kolorAkcentu) {
    if (KOLOR_HEX.test(wyglad.kolorAkcentu)) akcent = wyglad.kolorAkcentu
    else zlyKolor('Kolor akcentu', wyglad.kolorAkcentu)
  }
  dane.pozycje.forEach((p) => {
    if (p.kolor && !KOLOR_HEX.test(p.kolor)) zlyKolor(`Kolor pozycji ${p.nazwa}`, p.kolor)
  })
  const odcienieAkcentu = UDZIAL_AKCENTU_KROKOW.map((a) => rozjasnij(akcent, a))
  let koloryKrokow = odcienieAkcentu
  const podaneKroki = wyglad.koloryKrokow ?? []
  if (podaneKroki.length) {
    // pusty element = odcień akcentu dla TEGO kroku (pozycja zachowana: kolor „Krok 3” zostaje przy kroku 3)
    const pusty = (k: unknown) => k === '' || k === null
    const zle = podaneKroki.filter((k) => !pusty(k) && (typeof k !== 'string' || !KOLOR_HEX.test(k)))
    if (podaneKroki.length > MAKS_KROKOW_W_KOLUMNACH) ostrzezenia.push(`Kolory kroków: najwyżej ${MAKS_KROKOW_W_KOLUMNACH}, użyte pierwsze ${MAKS_KROKOW_W_KOLUMNACH}.`)
    if (zle.length) for (const k of zle) zlyKolor('Kolor kroku', String(k))
    else koloryKrokow = odcienieAkcentu.map((odcien, i) => (pusty(podaneKroki[i]) || podaneKroki[i] === undefined ? odcien : podaneKroki[i]!))
  }

  // obrazy: podany, ale uszkodzony albo nieobsługiwany = odmowa (`bladObrazu`), PDF bez niego tylko do podglądu
  const bledyObrazu: string[] = []
  const obraz = (co: string, b: Buffer | null | undefined): { bufor: Buffer; szer: number; wys: number } | null => {
    if (!b) return null
    const spr = sprawdzObrazEtykiety(b)
    if (!spr.ok) {
      bledyObrazu.push(`${co}: ${spr.powod}`)
      return null
    }
    try {
      const img = otworzObraz(doc, b)
      if (!(img.width > 0 && img.height > 0)) throw new Error('wymiar 0')
      return { bufor: b, szer: img.width, wys: img.height }
    } catch {
      bledyObrazu.push(`${co}: plik nie daje się odczytać jako obraz.`)
      return null
    }
  }
  const logo = obraz('Logo', wyglad.logo)
  const tlo = obraz('Tło', wyglad.tlo)
  if (wyglad.kolorTla && !KOLOR_HEX.test(wyglad.kolorTla)) zlyKolor('Kolor tła', wyglad.kolorTla)

  const sm = Math.min(1, Math.max(0.5, Math.min(opcje.szerokoscMm / WZOR_SZER_MM, opcje.wysokoscMm / WZOR_WYS_MM)))
  const x0 = MARGINESY.lewo * sm * MM
  const y0 = MARGINESY.gora * sm * MM
  const szerW = szer - (MARGINESY.lewo + MARGINESY.prawo) * sm * MM
  const wysW = wys - (MARGINESY.gora + MARGINESY.dol) * sm * MM
  const wolne = Math.max(0, wyglad.wolneMiejsceZPrawejMm ?? 0) * MM
  const c: Kontekst = {
    m: new Miarka(doc),
    met,
    dane,
    kroki: krokiPrzygotowania(dane.przygotowanie),
    akcent: { pigulka: rozjasnij(akcent, 0.275), ramka: rozjasnij(akcent, 0.15), napis: przyciemnij(akcent), kroki: koloryKrokow },
    logoProporcja: logo ? logo.szer / logo.wys : null,
    x0,
    y0,
    szer: szerW,
    wys: wysW,
    prawaNaglowka: Math.min(x0 + szerW, szer - wolne),
    strefaWolnaDo: wolne > 0 ? (WYMIAR.logoWys + WYMIAR.podNaglowkiem) * sm * MM : 0,
    kropki: dane.pozycje.some((p) => p.kolor && KOLOR_HEX.test(p.kolor)),
  }

  // największa treść: MAX_ROZMIAR_KOLOROWY_PT na etykiecie wielkości próbki, na większych proporcjonalnie więcej
  const rMax = MAX_ROZMIAR_KOLOROWY_PT * Math.max(1, Math.min(opcje.szerokoscMm / WZOR_SZER_MM, opcje.wysokoscMm / WZOR_WYS_MM))
  let u = dopasuj(c, rMax)
  let przycieto = false
  if (u) {
    for (const s of [...new Set(u.podzielone)]) ostrzezenia.push(`Słowo „${s}” podzielone w środku: zwiększ wymiar albo skróć tekst.`)
  } else {
    u = ukladDoPrzyciecia(c)
    for (const s of [...new Set(u.podzielone)]) ostrzezenia.push(`Słowo „${s}” podzielone w środku: zwiększ wymiar albo skróć tekst.`)
    // tekst, który nie mieści się na szerokość (tytuł obok wolnego pola, pigułka szersza niż linia), nie daje się
    // naprawić ucięciem końca listy: też `przycieto`, żeby takiej etykiety nie przypiąć jako poprawnej
    const zaSzeroki = u.niemozliwe || u.niemozliweTytul
    przycieto = przytnij(c, u) || zaSzeroki
    if (zaSzeroki)
      ostrzezenia.push(
        u.niemozliweTytul
          ? 'Tytuł albo napis nad tytułem nie mieści się na szerokość: zmniejsz „Wolne miejsce z prawej”, logo albo skróć tekst.'
          : 'Tekst pozycji albo temperatura nie mieści się na szerokość etykiety: zwiększ wymiar albo skróć tekst.',
      )
  }

  // rysowanie
  if (tlo) {
    try {
      rysujTlo(doc, tlo.bufor, szer, wys)
    } catch {
      bledyObrazu.push('Tło: plik nie daje się narysować.')
    }
  } else if (wyglad.kolorTla && KOLOR_HEX.test(wyglad.kolorTla)) doc.save().rect(0, 0, szer, wys).fill(wyglad.kolorTla).restore()

  const mm = (v: number) => v * u.k * MM
  // nagłówek: logo i blok tytułu wyśrodkowane w pionie względem siebie
  const wysBloku = wysokoscLinii(u.napis) + wysokoscLinii(u.tytul)
  const yBloku = y0 + (u.wysNaglowka - wysBloku) / 2
  if (logo && u.logo) {
    try {
      doc.image(logo.bufor, x0, y0 + (u.wysNaglowka - u.logo.wys) / 2, { width: u.logo.szer, height: u.logo.wys })
    } catch {
      bledyObrazu.push('Logo: plik nie daje się narysować.')
    }
    const xk = x0 + u.logo.szer + mm(WYMIAR.odstepLogo)
    doc.save().rect(xk, yBloku, mm(WYMIAR.kreska), wysBloku).fill(akcent).restore()
  }
  rysujLinie(doc, c.m, met, u.tytul, u.xTytulu, rysujLinie(doc, c.m, met, u.napis, u.xTytulu, yBloku))

  // pozycje
  let y = y0 + u.wysNaglowka + (u.wiersze.length ? mm(WYMIAR.podNaglowkiem) : 0)
  const xTekstu = x0 + (c.kropki ? mm(WYMIAR.kropka) + mm(WYMIAR.odstepKropki) : 0)
  for (const w of u.wiersze) {
    if (w.kolor) {
      const rk = mm(WYMIAR.kropka) / 2
      const ob = mm(WYMIAR.obwodka)
      doc.save().circle(x0 + rk, y + mm(WYMIAR.kropkaGora) + rk, rk).fill(w.kolor).restore()
      doc
        .save()
        .lineWidth(ob)
        .strokeOpacity(KRYCIE_OBWODKI)
        .circle(x0 + rk, y + mm(WYMIAR.kropkaGora) + rk, rk - ob / 2)
        .stroke(KOLOR.obwodka)
        .restore()
    }
    rysujLinie(doc, c.m, met, w.linie, xTekstu, y)
    y += w.wys
  }

  // ramka i stopka od dołu
  const dol = y0 + wysW
  const yStopki = dol - wysokoscLinii(u.stopka)
  rysujLinie(doc, c.m, met, u.stopka, x0, yStopki)
  if (u.ramka) {
    const r = u.ramka
    const yR = yStopki - (u.stopka.length ? mm(WYMIAR.nadStopka) : 0) - r.wys
    doc.save().roundedRect(x0, yR, szerW, r.wys, mm(WYMIAR.ramkaPromien)).fill(c.akcent.ramka).restore()
    const xw = x0 + mm(WYMIAR.ramkaPoziom)
    const yw = yR + mm(WYMIAR.ramkaPion)
    rysujLinie(doc, c.m, met, r.naglowek, xw, yw)
    const numer = mm(WYMIAR.numer)
    const rNum = u.r * SKALA.numer
    r.kroki.forEach((k, i) => {
      const cx = xw + k.x + numer / 2
      const cy = yw + k.y + numer / 2
      doc.save().circle(cx, cy, numer / 2).fill(c.akcent.kroki[i % c.akcent.kroki.length]!).restore()
      const wn = c.m.tekst(k.numer, K.gruby, rNum)
      // tekst wyśrodkowany jak w przeglądarce: pole wznoszenia i zejścia w środku kółka
      const baza = cy - ((met.asc + met.desc) * rNum) / 2 + met.asc * rNum
      doc.font(K.gruby).fontSize(rNum).fillColor(KOLOR.krok).text(k.numer, cx - wn / 2, baza, { lineBreak: false, baseline: 'alphabetic' })
      rysujLinie(doc, c.m, met, k.linie, xw + k.x + numer + mm(WYMIAR.odstepNumeru), yw + k.y)
    })
  }

  const rozmiary = [
    ...u.napis,
    ...u.tytul,
    ...u.wiersze.flatMap((w) => w.linie),
    ...(u.ramka ? [...u.ramka.naglowek, ...u.ramka.kroki.flatMap((k) => k.linie)] : []),
    ...u.stopka,
  ].flatMap((l) => l.el.map((e) => e.k.r))
  const najmniejszy = rozmiary.length ? Math.min(...rozmiary) : u.r
  const wysokoscXMm = (najmniejszy * met.xNaEm) / MM
  if (wysokoscXMm < MIN_WYSOKOSC_X_MM - 1e-9) ostrzezenia.unshift(`Mała czcionka (${liczbaMm(wysokoscXMm)} mm): zwiększ wymiar albo skróć tekst.`)
  const bladObrazu = bledyObrazu.length ? `${bledyObrazu.join(' ')} Wgraj poprawny plik PNG albo JPG w ustawieniach rodzaju.` : null
  return { pdf: await doBufora(doc), przycieto, rozmiarPt: u.r, bezGlifu, wysokoscXMm, ostrzezenia, bladObrazu }
}
