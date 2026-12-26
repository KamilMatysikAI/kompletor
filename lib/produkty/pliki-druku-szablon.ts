// Etykiety z szablonu z datą: rodzaj pliku do druku ze źródłem SZABLON generuje hurtem PDF-y z danych produktu
// w wyglądzie rodzaju (PROSTY: lib/wydruki/etykieta-szablon.ts, KOLOROWY: lib/wydruki/etykieta-kolorowa.ts z logo
// i tłem rodzaju; zestaw bez własnego składu: pozycje ze składników, lib/produkty/etykieta-zestawu.ts)
// (tytuł etykiety albo nazwa produktu, skład, sposób przygotowania, masa netto) z podaną datą przydatności (dzień albo
// sam miesiąc, wg ustawienia rodzaju; i partią) i przypina je do
// produktów jak zwykłe wgranie (`dodajPlik`: poprzedni plik tego rodzaju do archiwum, nic nie jest kasowane).
// Druk dalej wyłącznie z przypiętych PDF-ów; szablon nie rysuje niczego w chwili druku.
//
// Etykieta, której tekst nie zmieścił się nawet przy najmniejszej czcionce, nie jest przypinana (status `blad`):
// przycięta etykieta spożywcza nie może przejść po cichu.
//
// Wszystko na kliencie firmy (RLS): produkt innej firmy jest dla tej funkcji niewidoczny („Nie ma takiego produktu.”).
// Błąd jednego produktu nie przerywa pozostałych; wynik ma stan każdego produktu (do raportu na ekranie).
import { createHash } from 'node:crypto'
import type { PrintFileKind, PrintLabelDateFormat, PrismaClient } from '@prisma/client'
import { organizationIdOf } from '../db'
import {
  WERSJA_UKLADU,
  akapity,
  etykietaZSzablonu,
  normalizujDaneEtykiety,
  type EtykietaSzablonuDane,
  type EtykietaSzablonuWynik,
} from '../wydruki/etykieta-szablon'
import {
  WERSJA_UKLADU_KOLOROWEGO,
  etykietaKolorowa,
  normalizujDaneKolorowe,
  sprawdzObrazEtykiety,
  type EtykietaKolorowaDane,
  type PoleEtykietyKolorowej,
  type WygladKolorowy,
} from '../wydruki/etykieta-kolorowa'
import {
  POLA_SKLADNIKOW,
  akapitPozycji,
  nazwaPozycji,
  skladBezNaglowka,
  skladZestawu,
  temperaturaPozycji,
  type PozycjaZestawu,
  type SkladnikZestawu,
} from './etykieta-zestawu'
import { MAX_PARTIA, MSG_BRAK_PRODUKTU, MSG_BRAK_RODZAJU, dodajPlik, podpisDatyRodzaju } from './pliki-druku'
import { czytajObrazyRodzaju, type KluczeObrazowRodzaju, type KtoryObraz } from './pliki-druku-obrazy'

type Db = PrismaClient
type Env = Record<string, string | undefined>

/** Najwięcej produktów w jednym wywołaniu; większą listę klient dzieli na paczki (`produktyZPlikiem` daje całą listę). */
export const MAX_PRODUKTOW_SZABLONU = 500
/** Data bliżej niż tyle dni od dziś = ostrzeżenie w interfejsie (nie blokada). */
export const DNI_OSTRZEZENIA_DATY = 30
/** Strefa czasowa „dziś” przy sprawdzaniu daty (magazyn w Polsce). */
const STREFA = 'Europe/Warsaw'

export const MSG_NIE_SZABLON = 'Ten rodzaj nie jest etykietą z szablonu (ustawienia plików do druku).'
export const MSG_BRAK_WYMIARU = 'Ustaw wymiar etykiety w ustawieniach rodzaju (co najmniej 20 × 15 mm).'
export const MSG_ZLA_DATA = 'Podaj prawdziwą datę w formacie rrrr-mm-dd.'
export const MSG_ZLY_MIESIAC = 'Podaj prawdziwy miesiąc w formacie rrrr-mm.'
export const MSG_PRZYCIETO = 'Tekst nie mieści się na etykiecie: skróć skład albo zwiększ wymiar.'
export const MSG_DATA_MINELA = 'Data na etykiecie nie może być w przeszłości.'
export const MSG_ZA_DUZO = `Najwyżej ${MAX_PRODUKTOW_SZABLONU} produktów naraz. Podziel listę na mniejsze części.`
export const MSG_PUSTA_LISTA = 'Wybierz co najmniej jeden produkt.'
export const MSG_ZLA_PARTIA = `Numer partii do ${MAX_PARTIA} znaków.`
export const MSG_BRAK_TEKSTU = 'Uzupełnij skład / opis na etykietę'
export const MSG_BLAD_GENEROWANIA = 'Nie udało się wygenerować etykiety. Spróbuj ponownie albo zgłoś problem.'

/** Miejsce ustawień rodzaju w komunikatach o logo i tle. */
const GDZIE_USTAWIENIA = 'Ustawienia → Wysyłka i druk → Pliki do druku'
// dopełniacz: „Pliku tła rodzaju … nie da się odczytać”
const NAZWA_OBRAZU: Record<KtoryObraz, string> = { logo: 'logo', tlo: 'tła' }

/** Odmowa całości: logo albo tło rodzaju zniknęło z magazynu plików albo jego bajty się zmieniły. */
export function msgBrakObrazu(rodzaj: string, brak: readonly KtoryObraz[]): string {
  const co = `${brak.length > 1 ? 'Plików' : 'Pliku'} ${brak.map((k) => NAZWA_OBRAZU[k]).join(' i ')}`
  return `${co} rodzaju „${rodzaj}” nie da się odczytać (plik zniknął albo się zmienił). Wgraj ${brak.length > 1 ? 'je' : 'plik'} ponownie: ${GDZIE_USTAWIENIA}, rodzaj „${rodzaj}”. Nic nie zostało wygenerowane.`
}

/** Odmowa całości: logo albo tło rodzaju jest uszkodzone albo nieobsługiwane (opis z rysowania etykiety). */
export function msgBladObrazu(rodzaj: string, opis: string): string {
  return `${opis} (${GDZIE_USTAWIENIA}, rodzaj „${rodzaj}”). Nic nie zostało wygenerowane.`
}

/** Nazwy pól etykiety w komunikatach (tytuł z nazwy produktu, gdy produkt nie ma własnego tytułu na etykiecie). */
const NAZWY_POL: Record<PoleEtykietyKolorowej, string> = {
  tytul: 'Tytuł na etykiecie',
  sklad: 'Skład',
  przygotowanie: 'Sposób przygotowania',
  masa: 'Masa netto',
  numerPartii: 'Partia',
  data: 'Data',
  podpisDaty: 'Podpis daty (ustawienia rodzaju)',
  stopka: 'Stopka (ustawienia rodzaju)',
  napisNadTytulem: 'Napis nad tytułem (ustawienia rodzaju)',
  nazwa: 'Nazwa w zestawie',
  temperatura: 'Sposób przygotowania',
}

/** Znak bez glifu: pole, znak; przy pozycji etykiety (składnik zestawu) jej numer od 0 i SKU składnika. */
export interface ZnakBezGlifu {
  pole: PoleEtykietyKolorowej
  znak: string
  pozycja?: number
  sku?: string
}

/** Znak do komunikatu: widoczny w cudzysłowie, niewidoczny albo łączący jako U+XXXX. */
function pokazZnak(z: string): string {
  const kod = `U+${z.codePointAt(0)!.toString(16).toUpperCase().padStart(4, '0')}`
  return /[\p{M}\p{C}\p{Z}]/u.test(z) ? kod : `„${z}”`
}

/**
 * Komunikat o znakach bez glifu, np. „Znak „β” w polu Skład nie da się wydrukować.” (po jednym zdaniu na pole, do 5 znaków
 * w zdaniu). `tytulZNazwy` = tytuł pochodzi z nazwy produktu.
 */
export function komunikatBezGlifu(bezGlifu: readonly ZnakBezGlifu[], tytulZNazwy = false): string {
  // po polu i składniku (SKU); kolejność pierwszego wystąpienia
  const poPolu = new Map<string, { pole: PoleEtykietyKolorowej; sku?: string; znaki: string[] }>()
  for (const { pole, znak, sku } of bezGlifu) {
    const klucz = `${pole}\u0000${sku ?? ''}`
    const g = poPolu.get(klucz) ?? { pole, sku, znaki: [] }
    if (!g.znaki.includes(znak)) g.znaki.push(znak)
    poPolu.set(klucz, g)
  }
  return [...poPolu.values()]
    .map(({ pole, sku, znaki }) => {
      const nazwa = (pole === 'tytul' && tytulZNazwy ? 'Nazwa produktu' : NAZWY_POL[pole]) + (sku ? ` składnika ${sku}` : '')
      const lista = znaki.slice(0, 5).map(pokazZnak)
      const reszta = znaki.length > 5 ? ` i ${znaki.length - 5} innych` : ''
      return lista.length === 1 && !reszta
        ? `Znak ${lista[0]} w polu ${nazwa} nie da się wydrukować.`
        : `Znaków ${lista.join(', ')}${reszta} w polu ${nazwa} nie da się wydrukować.`
    })
    .join(' ')
}

// ─── data ───────────────────────────────────────────────────────────────────────────────────────────────────────

export type WynikDaty =
  | {
      ok: true
      /** data do wydruku: dd.mm.rrrr (DZIEN) albo mm.rrrr (MIESIAC) */
      tekst: string
      /** data wejściowa po sprawdzeniu: rrrr-mm-dd albo rrrr-mm */
      iso: string
      /** dni od dziś do daty (przy miesiącu: do jego ostatniego dnia; 0 = dziś) */
      dniDoDaty: number
      /**
       * DZIEN: data bliżej niż 30 dni; MIESIAC: bieżący albo następny miesiąc. Interfejs ostrzega, generowanie nie jest
       * blokowane.
       */
      ostrzezenie: boolean
    }
  | { ok: false; message: string }

/** Dzisiejsza data w strefie magazynu jako rrrr-mm-dd. */
function dzisIso(now: Date): string {
  const czesci = new Intl.DateTimeFormat('en-CA', { timeZone: STREFA, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(now)
  const v = (t: string) => czesci.find((c) => c.type === t)?.value ?? ''
  return `${v('year')}-${v('month')}-${v('day')}`
}

const dzienUtc = (iso: string) => Date.UTC(Number(iso.slice(0, 4)), Number(iso.slice(5, 7)) - 1, Number(iso.slice(8, 10)))

/**
 * Sprawdza miesiąc z formularza (rrrr-mm, pole type=month): prawdziwy miesiąc, nie wcześniejszy niż bieżący w strefie
 * Europe/Warsaw (data na etykiecie mija z końcem miesiąca). Tekst do etykiety: mm.rrrr; ostrzeżenie dla bieżącego
 * i następnego miesiąca.
 */
function sprawdzMiesiacEtykiety(v: string, now: Date): WynikDaty {
  const m = /^(\d{4})-(\d{2})$/.exec(v)
  if (!m) return { ok: false, message: MSG_ZLY_MIESIAC }
  const [r, mies] = [Number(m[1]), Number(m[2])]
  if (r < 1000 || mies < 1 || mies > 12) return { ok: false, message: MSG_ZLY_MIESIAC }
  const dzis = dzisIso(now)
  const roznica = (r - Number(dzis.slice(0, 4))) * 12 + (mies - Number(dzis.slice(5, 7)))
  if (roznica < 0) return { ok: false, message: MSG_DATA_MINELA }
  const ostatniDzien = Date.UTC(r, mies, 0)
  const dniDoDaty = Math.round((ostatniDzien - dzienUtc(dzis)) / 86_400_000)
  return { ok: true, tekst: `${m[2]}.${m[1]}`, iso: v, dniDoDaty, ostrzezenie: roznica <= 1 }
}

/**
 * Sprawdza datę z formularza w formacie rodzaju: DZIEN (domyślnie) = rrrr-mm-dd, MIESIAC = rrrr-mm (`sprawdzMiesiacEtykiety`).
 *
 * DZIEN: rrrr-mm-dd: prawdziwa data kalendarzowa (bez 31.02), nie w przeszłości (dziś wolno),
 * „dziś” w strefie Europe/Warsaw z parametru `now`. Zwraca tekst do etykiety (dd.mm.rrrr) i flagę ostrzeżenia.
 */
export function sprawdzDateEtykiety(data: string, now: Date = new Date(), format: PrintLabelDateFormat = 'DZIEN'): WynikDaty {
  const v = (data ?? '').trim()
  if (format === 'MIESIAC') return sprawdzMiesiacEtykiety(v, now)
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(v)
  if (!m) return { ok: false, message: MSG_ZLA_DATA }
  const [r, mies, d] = [Number(m[1]), Number(m[2]), Number(m[3])]
  const t = new Date(Date.UTC(r, mies - 1, d))
  if (r < 1000 || t.getUTCFullYear() !== r || t.getUTCMonth() !== mies - 1 || t.getUTCDate() !== d) return { ok: false, message: MSG_ZLA_DATA }
  const dniDoDaty = Math.round((t.getTime() - dzienUtc(dzisIso(now))) / 86_400_000)
  if (dniDoDaty < 0) return { ok: false, message: MSG_DATA_MINELA }
  return { ok: true, tekst: `${m[3]}.${m[2]}.${m[1]}`, iso: v, dniDoDaty, ostrzezenie: dniDoDaty < DNI_OSTRZEZENIA_DATY }
}

/** Czytelna i bezpieczna nazwa pliku: `<rodzaj> <SKU> <data w formacie rodzaju>.pdf` (bez ukośników i znaków sterujących, do 200 znaków). */
export function nazwaPlikuZSzablonu(rodzaj: string, sku: string, dataTekst: string): string {
  // eslint-disable-next-line no-control-regex
  const czysc = (s: string) => s.replace(/[\u0000-\u001f\u007f"]/g, ' ').replace(/[\\/:*?<>|]/g, '-').replace(/\s+/g, ' ').trim()
  const baza = czysc(`${rodzaj} ${sku} ${dataTekst}`).replace(/^\.+/, '').slice(0, 190).trim()
  return `${baza || 'etykieta'}.pdf`
}

// ─── generowanie ────────────────────────────────────────────────────────────────────────────────────────────────

type RodzajSzablonu = Pick<
  PrintFileKind,
  | 'id'
  | 'name'
  | 'source'
  | 'widthMm'
  | 'heightMm'
  | 'templateFooter'
  | 'templateDateLabel'
  | 'templateShowBatch'
  | 'templateDateFormat'
  | 'templateLook'
  | 'templateOverline'
  | 'templateAccentColor'
  | 'templateBackgroundColor'
  | 'templateRightFreeMm'
  | 'templateStepColors'
  | 'templateLogoKey'
  | 'templateLogoHash'
  | 'templateBackgroundKey'
  | 'templateBackgroundHash'
>

interface ProduktEtykiety {
  id: string
  sku: string
  title: string
  labelTitle: string | null
  labelText: string | null
  labelBrewing: string | null
  labelNetWeight: string | null
  labelShortName: string | null
  labelDotColor: string | null
  /** składniki zestawu (pusta lista = produkt nie jest zestawem) */
  bundleComponents: SkladnikZestawu[]
}

// składniki zestawu w tym samym zapytaniu co produkty (Prisma dociąga relacje zbiorczo: stała liczba zapytań na paczkę)
const POLA_PRODUKTU = {
  id: true,
  sku: true,
  title: true,
  labelTitle: true,
  labelText: true,
  labelBrewing: true,
  labelNetWeight: true,
  labelShortName: true,
  labelDotColor: true,
  bundleComponents: POLA_SKLADNIKOW,
} as const
const POLA_RODZAJU = {
  id: true,
  name: true,
  source: true,
  widthMm: true,
  heightMm: true,
  templateFooter: true,
  templateDateLabel: true,
  templateShowBatch: true,
  templateDateFormat: true,
  templateLook: true,
  templateOverline: true,
  templateAccentColor: true,
  templateBackgroundColor: true,
  templateRightFreeMm: true,
  templateStepColors: true,
  templateLogoKey: true,
  templateLogoHash: true,
  templateBackgroundKey: true,
  templateBackgroundHash: true,
} as const

async function rodzajSzablonu(db: Db, kindId: string): Promise<{ ok: true; rodzaj: RodzajSzablonu } | { ok: false; message: string }> {
  const rodzaj = await db.printFileKind.findFirst({
    where: { id: kindId, archivedAt: null },
    select: POLA_RODZAJU,
  })
  if (!rodzaj) return { ok: false, message: MSG_BRAK_RODZAJU }
  if (rodzaj.source !== 'SZABLON') return { ok: false, message: MSG_NIE_SZABLON }
  if (rodzaj.widthMm === null || rodzaj.heightMm === null || Number(rodzaj.widthMm) < 20 || Number(rodzaj.heightMm) < 15) return { ok: false, message: MSG_BRAK_WYMIARU }
  return { ok: true, rodzaj }
}

function partiaRodzaju(rodzaj: RodzajSzablonu, partia: string | null | undefined): { ok: true; partia: string | null } | { ok: false; message: string } {
  if (!rodzaj.templateShowBatch) return { ok: true, partia: null }
  const p = partia?.replace(/\s+/g, ' ').trim() || null
  if (p !== null && p.length > MAX_PARTIA) return { ok: false, message: MSG_ZLA_PARTIA }
  return { ok: true, partia: p }
}

const kolorowy = (rodzaj: Pick<RodzajSzablonu, 'templateLook'>) => rodzaj.templateLook === 'KOLOROWY'

/**
 * Skąd skład etykiety: własny „Skład na etykietę” produktu (`zestaw: null`), pozycje ze składników zestawu bez
 * własnego składu (`zestaw`, z ostrzeżeniami o temperaturze), albo pominięcie z powodem (brak składu, składnik bez
 * składu).
 */
type TrescEtykiety = { ok: true; zestaw: PozycjaZestawu[] | null; ostrzezenia: string[] } | { ok: false; powod: string }

function trescEtykiety(produkt: ProduktEtykiety): TrescEtykiety {
  if (produkt.labelText?.trim()) return { ok: true, zestaw: null, ostrzezenia: [] }
  if (!produkt.bundleComponents.length) return { ok: false, powod: MSG_BRAK_TEKSTU }
  const s = skladZestawu(produkt.bundleComponents)
  return s.ok ? { ok: true, zestaw: s.pozycje, ostrzezenia: s.ostrzezenia } : { ok: false, powod: s.powod }
}

/**
 * Dane do rysowania wyglądu prostego (po normalizacji: NFC, bez znaków zerowej szerokości); podpis daty domyślny wg
 * formatu rodzaju. Zestaw: skład = pozycje jako akapity „Nazwa: skład (80°C)”.
 */
function daneEtykiety(rodzaj: RodzajSzablonu, produkt: ProduktEtykiety, zestaw: PozycjaZestawu[] | null, dataTekst: string, partia: string | null): EtykietaSzablonuDane {
  return normalizujDaneEtykiety({
    tytul: produkt.labelTitle?.trim() || produkt.title,
    sklad: zestaw ? zestaw.map(akapitPozycji).join('\n') : produkt.labelText,
    przygotowanie: produkt.labelBrewing,
    masa: produkt.labelNetWeight,
    numerPartii: partia,
    data: dataTekst,
    podpisDaty: podpisDatyRodzaju(rodzaj.templateDateLabel, rodzaj.templateDateFormat),
    stopka: rodzaj.templateFooter,
  })
}

/**
 * Pozycje wyglądu kolorowego: zestaw = pozycje składników; produkt z własnym składem = jedna pozycja (krótka nazwa,
 * tytuł etykiety albo nazwa; skład bez „Składniki:”; temperatura z jego „Sposób przygotowania”, kilka różnych =
 * ostrzeżenie, brak = bez pigułki i bez ostrzeżenia).
 */
function pozycjeKolorowe(produkt: ProduktEtykiety, zestaw: PozycjaZestawu[] | null): { pozycje: PozycjaZestawu[]; ostrzezenia: string[] } {
  if (zestaw) return { pozycje: zestaw, ostrzezenia: [] }
  const t = temperaturaPozycji(produkt.sku, produkt.labelBrewing, false)
  const kolor = produkt.labelDotColor && /^#[0-9A-F]{6}$/i.test(produkt.labelDotColor) ? produkt.labelDotColor.toUpperCase() : null
  return {
    pozycje: [{ sku: produkt.sku, nazwa: nazwaPozycji(produkt), sklad: skladBezNaglowka(produkt.labelText), temperatura: t.temperatura, kolor }],
    ostrzezenia: t.ostrzezenie ? [t.ostrzezenie] : [],
  }
}

/** Dane do rysowania wyglądu kolorowego (po normalizacji). */
function daneKolorowe(rodzaj: RodzajSzablonu, produkt: ProduktEtykiety, pozycje: PozycjaZestawu[], dataTekst: string, partia: string | null): EtykietaKolorowaDane {
  return normalizujDaneKolorowe({
    tytul: produkt.labelTitle?.trim() || produkt.title,
    napisNadTytulem: rodzaj.templateOverline,
    pozycje: pozycje.map((p) => ({ nazwa: p.nazwa, sklad: p.sklad, temperatura: p.temperatura, kolor: p.kolor })),
    przygotowanie: produkt.labelBrewing,
    masa: produkt.labelNetWeight,
    numerPartii: partia,
    data: dataTekst,
    podpisDaty: podpisDatyRodzaju(rodzaj.templateDateLabel, rodzaj.templateDateFormat),
    stopka: rodzaj.templateFooter,
  })
}

/** Ustawienia wyglądu kolorowego z rodzaju (bez obrazów). */
function wygladRodzaju(rodzaj: RodzajSzablonu): Omit<WygladKolorowy, 'logo' | 'tlo'> {
  return {
    kolorAkcentu: rodzaj.templateAccentColor,
    kolorTla: rodzaj.templateBackgroundColor,
    wolneMiejsceZPrawejMm: rodzaj.templateRightFreeMm === null ? null : Number(rodzaj.templateRightFreeMm),
    koloryKrokow: rodzaj.templateStepColors.length ? [...rodzaj.templateStepColors] : null,
  }
}

const tytulZNazwy = (produkt: ProduktEtykiety) => !produkt.labelTitle?.trim()

/**
 * Skrót (sha256, hex) danych wejściowych etykiety BEZ daty i partii: teksty produktu po normalizacji (akapity), tytuł
 * użyty na etykiecie, stopka, podpis daty, format daty, pokazywanie partii, wymiar i wersja układu. Zestaw bez
 * własnego składu: dochodzą pozycje składników (nazwa, skład, temperatura), a gdy zestawu nie da się złożyć, powód.
 * Wygląd kolorowy: dodatkowo wersja układu kolorowego, napis nad tytułem, kolory (akcent, tło, kroki, kropki pozycji),
 * wolne miejsce z prawej i skróty plików logo i tła. Wygląd prosty produktu z własnym składem: skrót dokładnie taki jak
 * przed wprowadzeniem zestawów i wyglądu kolorowego (pliki wygenerowane wcześniej zostają aktualne).
 * Zapisywany przy wygenerowanym pliku (`labelInputHash`); inny skrót dziś = plik nieaktualny (`stanEtykiet`).
 */
export function skrotDanychEtykiety(rodzaj: RodzajSzablonu, produkt: ProduktEtykiety): string {
  const tekst = (t: string | null | undefined) => akapity(t).join('\n')
  const tresc = trescEtykiety(produkt)
  const zestaw = tresc.ok ? tresc.zestaw : null
  // powód pominięcia tylko u zestawu (u zwykłego produktu bez składu skrót jak dawniej)
  const brak = !tresc.ok && produkt.bundleComponents.length ? tresc.powod : null
  if (!kolorowy(rodzaj)) {
    const d = daneEtykiety(rodzaj, produkt, zestaw, '', null)
    const wejscie: Record<string, unknown> = {
      v: WERSJA_UKLADU,
      tytul: tekst(d.tytul),
      sklad: tekst(d.sklad),
      przygotowanie: tekst(d.przygotowanie),
      masa: tekst(d.masa),
      stopka: tekst(d.stopka),
      podpis: tekst(d.podpisDaty),
      format: rodzaj.templateDateFormat,
      partia: rodzaj.templateShowBatch,
      szer: Number(rodzaj.widthMm),
      wys: Number(rodzaj.heightMm),
    }
    if (zestaw) wejscie.pozycje = zestaw.map((p) => [p.sku, p.nazwa, p.sklad, p.temperatura])
    if (brak) wejscie.brak = brak
    return createHash('sha256').update(JSON.stringify(wejscie)).digest('hex')
  }
  const pozycje = tresc.ok ? pozycjeKolorowe(produkt, zestaw).pozycje : []
  const d = daneKolorowe(rodzaj, produkt, pozycje, '', null)
  const w = wygladRodzaju(rodzaj)
  const wejscie = {
    v: WERSJA_UKLADU_KOLOROWEGO,
    wyglad: 'KOLOROWY',
    tytul: tekst(d.tytul),
    napis: tekst(d.napisNadTytulem),
    pozycje: d.pozycje.map((p, i) => [pozycje[i]!.sku, tekst(p.nazwa), tekst(p.sklad), tekst(p.temperatura), p.kolor ?? null]),
    przygotowanie: tekst(d.przygotowanie),
    masa: tekst(d.masa),
    stopka: tekst(d.stopka),
    podpis: tekst(d.podpisDaty),
    format: rodzaj.templateDateFormat,
    partia: rodzaj.templateShowBatch,
    szer: Number(rodzaj.widthMm),
    wys: Number(rodzaj.heightMm),
    akcent: w.kolorAkcentu ?? null,
    kolorTla: w.kolorTla ?? null,
    wolne: w.wolneMiejsceZPrawejMm ?? null,
    kroki: w.koloryKrokow ?? [],
    logo: rodzaj.templateLogoHash,
    tlo: rodzaj.templateBackgroundHash,
    brak,
  }
  return createHash('sha256').update(JSON.stringify(wejscie)).digest('hex')
}

/** Obrazy rodzaju kolorowego przeczytane raz na wywołanie. */
type ObrazyEtykiety = { logo: Buffer | null; tlo: Buffer | null }

interface Rysunek {
  pdf: Buffer
  przycieto: boolean
  bezGlifu: ZnakBezGlifu[]
  wysokoscXMm: number
  /** ostrzeżenia rysowania i składu zestawu (temperatura) */
  ostrzezenia: string[]
  /** uszkodzone logo albo tło (tylko wygląd kolorowy); ≠ null = etykiety nie wolno przypiąć */
  bladObrazu: string | null
}

/**
 * Rysuje etykietę produktu w wyglądzie rodzaju. Znaki bez glifu w pozycjach zestawu mają SKU składnika (w wyglądzie
 * prostym: każdy składnik, w którego akapicie jest dany znak).
 */
async function rysuj(rodzaj: RodzajSzablonu, produkt: ProduktEtykiety, tresc: Extract<TrescEtykiety, { ok: true }>, dataTekst: string, partia: string | null, now: Date, obrazy: ObrazyEtykiety | null): Promise<Rysunek> {
  const wymiar = { szerokoscMm: Number(rodzaj.widthMm), wysokoscMm: Number(rodzaj.heightMm), utworzono: now }
  if (!kolorowy(rodzaj)) {
    const r: EtykietaSzablonuWynik = await etykietaZSzablonu(daneEtykiety(rodzaj, produkt, tresc.zestaw, dataTekst, partia), wymiar)
    const zestaw = tresc.zestaw
    const bezGlifu: ZnakBezGlifu[] = zestaw
      ? r.bezGlifu.flatMap((g) => {
          if (g.pole !== 'sklad') return [g]
          const gdzie = zestaw.flatMap((p, i) => (akapitPozycji(p).normalize('NFC').includes(g.znak) ? [{ ...g, pozycja: i, sku: p.sku }] : []))
          return gdzie.length ? gdzie : [g]
        })
      : r.bezGlifu
    return { pdf: r.pdf, przycieto: r.przycieto, bezGlifu, wysokoscXMm: r.wysokoscXMm, ostrzezenia: [...r.ostrzezenia, ...tresc.ostrzezenia], bladObrazu: null }
  }
  const k = pozycjeKolorowe(produkt, tresc.zestaw)
  const r = await etykietaKolorowa(daneKolorowe(rodzaj, produkt, k.pozycje, dataTekst, partia), {
    ...wymiar,
    wyglad: { ...wygladRodzaju(rodzaj), logo: obrazy?.logo ?? null, tlo: obrazy?.tlo ?? null },
  })
  const bezGlifu: ZnakBezGlifu[] = r.bezGlifu.map((g) => (g.pozycja !== undefined && tresc.zestaw ? { ...g, sku: k.pozycje[g.pozycja]?.sku } : g))
  return {
    pdf: r.pdf,
    przycieto: r.przycieto,
    bezGlifu,
    wysokoscXMm: r.wysokoscXMm,
    ostrzezenia: [...r.ostrzezenia, ...tresc.ostrzezenia, ...k.ostrzezenia],
    bladObrazu: r.bladObrazu,
  }
}

/**
 * Logo i tło rodzaju kolorowego, raz na wywołanie: brakujący albo zmieniony plik i plik, który nie jest poprawnym
 * obrazem, to odmowa całości (nic nie zostaje przypięte). Wygląd prosty = bez obrazów.
 */
async function obrazyRodzaju(db: Db, rodzaj: Pick<RodzajSzablonu, 'name' | 'templateLook'> & KluczeObrazowRodzaju, env: Env | undefined): Promise<{ ok: true; obrazy: ObrazyEtykiety | null } | { ok: false; message: string }> {
  if (!kolorowy(rodzaj)) return { ok: true, obrazy: null }
  const o = await czytajObrazyRodzaju(db, rodzaj, { env })
  if (o.brakPliku.length) return { ok: false, message: msgBrakObrazu(rodzaj.name, o.brakPliku) }
  const bledy = (['logo', 'tlo'] as const).flatMap((k) => {
    const b = o[k]
    if (!b) return []
    const s = sprawdzObrazEtykiety(b)
    return s.ok ? [] : [`${k === 'logo' ? 'Logo' : 'Tło'}: ${s.powod}`]
  })
  if (bledy.length) return { ok: false, message: msgBladObrazu(rodzaj.name, `${bledy.join(' ')} Wgraj poprawny plik PNG albo JPG w ustawieniach rodzaju.`) }
  return { ok: true, obrazy: { logo: o.logo, tlo: o.tlo } }
}

/**
 * Sprawdzenie logo i tła rodzaju PRZED generowaniem wielu etykiet (ekran „Etykiety z szablonu”): brakujący, zmieniony
 * albo uszkodzony plik to jedna odmowa całości z tym samym komunikatem co przy generowaniu, zanim ruszy pierwsza paczka.
 */
export async function sprawdzObrazyRodzaju(
  db: Db,
  rodzaj: Pick<RodzajSzablonu, 'name' | 'templateLook'> & KluczeObrazowRodzaju,
  opts: { env?: Env } = {},
): Promise<{ ok: true } | { ok: false; message: string }> {
  const o = await obrazyRodzaju(db, rodzaj, opts.env)
  return o.ok ? { ok: true } : o
}

/** Identyfikatory produktów firmy, które mają aktywny plik danego rodzaju (posortowane po SKU), do dzielenia na paczki. */
export async function produktyZPlikiem(db: Db, kindId: string): Promise<string[]> {
  organizationIdOf(db)
  const pliki = await db.productPrintFile.findMany({
    where: { kindId, active: true },
    select: { productId: true, product: { select: { sku: true } } },
  })
  return pliki.sort((a, b) => a.product.sku.localeCompare(b.product.sku, 'pl') || a.productId.localeCompare(b.productId)).map((p) => p.productId)
}

export type ZakresSzablonu = { wszystkieZPlikiem: true } | { productIds: readonly string[] }

/**
 * Aktywny plik tego rodzaju, który został na produkcie, gdy nowy nie powstał (każdy wynik inny niż „wygenerowano”):
 * dalej się drukuje. `data` = data na etykiecie (null przy pliku bez daty), `wgranyRecznie` = plik nie z szablonu.
 * null = produkt nie ma pliku tego rodzaju.
 */
export type PoprzedniPlik = { plikId: string; data: string | null; wgranyRecznie: boolean } | null

export type WynikProduktuSzablonu =
  | {
      productId: string
      sku: string
      title: string
      status: 'wygenerowano'
      plikId: string
      zarchiwizowany: string | null
      /**
       * ostrzeżenia, które nie blokują (mała czcionka, słowo podzielone po literach, składnik zestawu bez jednej
       * temperatury w „Sposób przygotowania”: „<SKU>: …”)
       */
      ostrzezenia: string[]
      /** wysokość „x” najmniejszej czcionki na etykiecie (mm) */
      wysokoscXMm: number
    }
  | { productId: string; sku: string | null; title: string | null; status: 'pominieto'; powod: string; poprzedniPlik: PoprzedniPlik }
  | {
      productId: string
      sku: string | null
      title: string | null
      status: 'blad'
      message: string
      /** rodzaj błędu: tekst się nie mieści, znak bez glifu, odmowa zapisu (miejsce, równoczesny zapis), wyjątek */
      rodzaj: 'przycieto' | 'znak' | 'zapis' | 'wyjatek'
      /** przy rodzaju „znak”: pola i znaki, których nie da się wydrukować (w pozycjach zestawu z SKU składnika) */
      bezGlifu?: ZnakBezGlifu[]
      poprzedniPlik: PoprzedniPlik
    }

export type WynikGenerowania =
  | {
      ok: true
      /** data wydrukowana na etykietach (dd.mm.rrrr albo mm.rrrr, wg rodzaju) */
      data: string
      /** data bliska (patrz `WynikDaty.ostrzezenie`) */
      ostrzezenie: boolean
      partia: string | null
      wyniki: WynikProduktuSzablonu[]
      wygenerowano: number
      pominieto: number
      bledy: number
    }
  | { ok: false; message: string }

type WynikBezPoprzedniego =
  | Extract<WynikProduktuSzablonu, { status: 'wygenerowano' }>
  | Omit<Extract<WynikProduktuSzablonu, { status: 'pominieto' }>, 'poprzedniPlik'>
  | Omit<Extract<WynikProduktuSzablonu, { status: 'blad' }>, 'poprzedniPlik'>

/** Aktywne pliki rodzaju dla produktów (jedno zapytanie), do `poprzedniPlik`. */
async function aktywnePliki(db: Db, kindId: string, productIds: string[]): Promise<Map<string, NonNullable<PoprzedniPlik>>> {
  if (!productIds.length) return new Map()
  const pliki = await db.productPrintFile.findMany({
    where: { kindId, active: true, productId: { in: productIds } },
    select: { id: true, productId: true, labelDate: true, generated: true },
  })
  return new Map(pliki.map((f) => [f.productId, { plikId: f.id, data: f.labelDate, wgranyRecznie: !f.generated }]))
}

/**
 * Generuje etykiety z szablonu rodzaju i przypina je do produktów (poprzedni plik tego rodzaju do archiwum).
 * Zakres: lista produktów albo wszystkie produkty z aktywnym plikiem tego rodzaju; najwyżej 500 naraz. Skład: własny
 * produktu, a u zestawu bez własnego składu pozycje ze składników (`etykieta-zestawu.ts`). Produkt bez składu / opisu
 * na etykietę i zestaw ze składnikiem bez składu są pomijane z powodem; tekst, który się nie mieści, i znak, którego nie ma w czcionce,
 * dają status `blad` bez przypięcia pliku. Błąd jednego produktu (rysowanie, zapis) trafia do jego wyniku
 * i do logu serwera, pozostałe produkty idą dalej. Każdy wynik inny niż „wygenerowano” ma `poprzedniPlik`: plik, który
 * dalej się drukuje. Odmowa całości: rodzaj nie-szablon, brak wymiaru, zła albo miniona data, za długa partia, pusta
 * albo za duża lista, a w wyglądzie kolorowym logo albo tło niedostępne w magazynie albo uszkodzone (obrazy czytane raz
 * na wywołanie; nic nie zostaje przypięte).
 */
export async function generujZSzablonu(
  db: Db,
  p: { kindId: string; zakres: ZakresSzablonu; data: string; partia?: string | null; actorId: string },
  opts: { env?: Env; now?: Date } = {},
): Promise<WynikGenerowania> {
  const now = opts.now ?? new Date()
  organizationIdOf(db)
  const r = await rodzajSzablonu(db, p.kindId)
  if (!r.ok) return r
  const { rodzaj } = r
  const data = sprawdzDateEtykiety(p.data, now, rodzaj.templateDateFormat)
  if (!data.ok) return data
  const partia = partiaRodzaju(rodzaj, p.partia)
  if (!partia.ok) return partia

  const ids = 'wszystkieZPlikiem' in p.zakres ? await produktyZPlikiem(db, rodzaj.id) : [...new Set(p.zakres.productIds.filter((x) => typeof x === 'string' && x))]
  if (ids.length === 0) return { ok: false, message: MSG_PUSTA_LISTA }
  if (ids.length > MAX_PRODUKTOW_SZABLONU) return { ok: false, message: MSG_ZA_DUZO }

  const o = await obrazyRodzaju(db, rodzaj, opts.env)
  if (!o.ok) return o

  const produkty = new Map((await db.product.findMany({ where: { id: { in: ids } }, select: POLA_PRODUKTU })).map((x) => [x.id, x]))
  const surowe: WynikBezPoprzedniego[] = []
  let zapisano = 0
  for (const productId of ids) {
    const produkt = produkty.get(productId)
    if (!produkt) {
      surowe.push({ productId, sku: null, title: null, status: 'pominieto', powod: MSG_BRAK_PRODUKTU })
      continue
    }
    const { sku, title } = produkt
    const tresc = trescEtykiety(produkt)
    if (!tresc.ok) {
      surowe.push({ productId, sku, title, status: 'pominieto', powod: tresc.powod })
      continue
    }
    try {
      const rys = await rysuj(rodzaj, produkt, tresc, data.tekst, partia.partia, now, o.obrazy)
      if (rys.bladObrazu) {
        // obraz zależy tylko od rodzaju: wychodzi przy pierwszym rysunku, zanim cokolwiek zostało zapisane
        if (zapisano === 0) return { ok: false, message: msgBladObrazu(rodzaj.name, rys.bladObrazu) }
        surowe.push({ productId, sku, title, status: 'blad', rodzaj: 'wyjatek', message: msgBladObrazu(rodzaj.name, rys.bladObrazu) })
        continue
      }
      if (rys.bezGlifu.length) {
        surowe.push({ productId, sku, title, status: 'blad', rodzaj: 'znak', message: komunikatBezGlifu(rys.bezGlifu, tytulZNazwy(produkt)), bezGlifu: rys.bezGlifu })
        continue
      }
      if (rys.przycieto) {
        surowe.push({ productId, sku, title, status: 'blad', rodzaj: 'przycieto', message: MSG_PRZYCIETO })
        continue
      }
      const zapis = await dodajPlik(
        db,
        {
          productId,
          kindId: rodzaj.id,
          fileName: nazwaPlikuZSzablonu(rodzaj.name, sku, data.tekst),
          bytes: rys.pdf,
          actorId: p.actorId,
          generated: true,
          labelDate: data.tekst,
          labelBatch: partia.partia,
          labelInputHash: skrotDanychEtykiety(rodzaj, produkt),
        },
        { env: opts.env, now },
      )
      if (zapis.ok) zapisano++
      if (zapis.ok)
        surowe.push({ productId, sku, title, status: 'wygenerowano', plikId: zapis.plik.id, zarchiwizowany: zapis.zarchiwizowany, ostrzezenia: rys.ostrzezenia, wysokoscXMm: rys.wysokoscXMm })
      else surowe.push({ productId, sku, title, status: 'blad', rodzaj: 'zapis', message: zapis.message })
    } catch (e) {
      console.error('[pliki-druku-szablon] produkt', productId, e)
      surowe.push({ productId, sku, title, status: 'blad', rodzaj: 'wyjatek', message: MSG_BLAD_GENEROWANIA })
    }
  }
  // S1: co dalej się drukuje u produktów bez nowego pliku (jedno zapytanie dla całej paczki)
  const zostale = await aktywnePliki(
    db,
    rodzaj.id,
    surowe.filter((w) => w.status !== 'wygenerowano' && w.sku !== null).map((w) => w.productId),
  )
  const wyniki: WynikProduktuSzablonu[] = surowe.map((w) => (w.status === 'wygenerowano' ? w : { ...w, poprzedniPlik: zostale.get(w.productId) ?? null }))
  const ile = (s: WynikProduktuSzablonu['status']) => wyniki.filter((w) => w.status === s).length
  return {
    ok: true,
    data: data.tekst,
    ostrzezenie: data.ostrzezenie,
    partia: partia.partia,
    wyniki,
    wygenerowano: ile('wygenerowano'),
    pominieto: ile('pominieto'),
    bledy: ile('blad'),
  }
}

export type WynikPodgladu =
  | {
      ok: true
      pdf: Buffer
      data: string
      ostrzezenie: boolean
      /** tekst się nie zmieścił (PDF z ucięciem „…” do obejrzenia; generowanie takiej etykiety odmówi) */
      przycieto: boolean
      /** ostrzeżenia rysowania (mała czcionka, podzielone słowo), jak przy generowaniu */
      ostrzezenia: string[]
    }
  | { ok: false; message: string }

/**
 * Próbny PDF dla jednego produktu, bez zapisu (przycisk „Podgląd”). Te same odmowy co przy generowaniu (także
 * pominięcie zestawu i logo albo tło niedostępne lub uszkodzone); znak bez glifu = odmowa z tym samym komunikatem co
 * w raporcie generowania (PDF pokazywałby „?” zamiast znaku).
 */
export async function podgladSzablonu(
  db: Db,
  p: { kindId: string; productId: string; data: string; partia?: string | null },
  opts: { env?: Env; now?: Date } = {},
): Promise<WynikPodgladu> {
  const now = opts.now ?? new Date()
  organizationIdOf(db)
  const r = await rodzajSzablonu(db, p.kindId)
  if (!r.ok) return r
  const data = sprawdzDateEtykiety(p.data, now, r.rodzaj.templateDateFormat)
  if (!data.ok) return data
  const partia = partiaRodzaju(r.rodzaj, p.partia)
  if (!partia.ok) return partia
  const produkt = await db.product.findFirst({ where: { id: p.productId }, select: POLA_PRODUKTU })
  if (!produkt) return { ok: false, message: MSG_BRAK_PRODUKTU }
  const tresc = trescEtykiety(produkt)
  if (!tresc.ok) return { ok: false, message: tresc.powod === MSG_BRAK_TEKSTU ? `${MSG_BRAK_TEKSTU}.` : tresc.powod }
  const o = await obrazyRodzaju(db, r.rodzaj, opts.env)
  if (!o.ok) return o
  const rys = await rysuj(r.rodzaj, produkt, tresc, data.tekst, partia.partia, now, o.obrazy)
  if (rys.bladObrazu) return { ok: false, message: msgBladObrazu(r.rodzaj.name, rys.bladObrazu) }
  if (rys.bezGlifu.length) return { ok: false, message: komunikatBezGlifu(rys.bezGlifu, tytulZNazwy(produkt)) }
  return { ok: true, pdf: rys.pdf, data: data.tekst, ostrzezenie: data.ostrzezenie, przycieto: rys.przycieto, ostrzezenia: rys.ostrzezenia }
}

// ─── aktualność wygenerowanych etykiet (S2) ─────────────────────────────────────────────────────────────────────

/**
 * Stan aktywnego pliku rodzaju z szablonu względem dzisiejszych danych: `aktualna` (skrót danych taki sam jak przy
 * generowaniu), `nieaktualna` (zmienił się skład, tytuł, stopka, podpis, format, wymiar albo układ; u zestawu także
 * skład, nazwa, temperatura albo kolor składnika i lista składników; w wyglądzie kolorowym ustawienia wyglądu, logo
 * i tło), `nie_wiadomo`
 * (plik bez skrótu: wgrany ręcznie albo wygenerowany przed zapisem skrótu; bez ostrzeżenia).
 */
export type StanEtykiety = 'aktualna' | 'nieaktualna' | 'nie_wiadomo'

export interface StanPlikuEtykiety {
  productId: string
  sku: string
  kindId: string
  plikId: string
  /** data na etykiecie pliku (null przy pliku bez daty) */
  labelDate: string | null
  stan: StanEtykiety
}

/**
 * Stan aktywnych plików rodzajów z szablonu (archiwalne rodzaje pominięte) jednym zapytaniem, bez N+1. Filtr: lista
 * produktów i/lub rodzajów (pusta lista = brak wyników; pominięte pole = bez ograniczenia). Kolejność: po SKU, potem
 * po rodzaju. Na kliencie firmy (RLS).
 */
export async function stanEtykiet(db: Db, filtr: { productIds?: readonly string[]; kindIds?: readonly string[] } = {}): Promise<StanPlikuEtykiety[]> {
  organizationIdOf(db)
  if (filtr.productIds && !filtr.productIds.length) return []
  if (filtr.kindIds && !filtr.kindIds.length) return []
  const pliki = await db.productPrintFile.findMany({
    where: {
      active: true,
      kind: { source: 'SZABLON', archivedAt: null },
      ...(filtr.productIds ? { productId: { in: [...new Set(filtr.productIds)] } } : {}),
      ...(filtr.kindIds ? { kindId: { in: [...new Set(filtr.kindIds)] } } : {}),
    },
    select: {
      id: true,
      productId: true,
      kindId: true,
      labelDate: true,
      labelInputHash: true,
      kind: { select: POLA_RODZAJU },
      product: { select: POLA_PRODUKTU },
    },
  })
  return pliki
    .map((f) => ({
      productId: f.productId,
      sku: f.product.sku,
      kindId: f.kindId,
      plikId: f.id,
      labelDate: f.labelDate,
      stan: (f.labelInputHash === null ? 'nie_wiadomo' : f.labelInputHash === skrotDanychEtykiety(f.kind, f.product) ? 'aktualna' : 'nieaktualna') as StanEtykiety,
    }))
    .sort((a, b) => a.sku.localeCompare(b.sku, 'pl') || a.productId.localeCompare(b.productId) || a.kindId.localeCompare(b.kindId))
}

/** Stan etykiet z szablonu jednego produktu (karta produktu), wszystkie rodzaje. */
export const stanEtykietProduktu = (db: Db, productId: string) => stanEtykiet(db, { productIds: [productId] })

/** Identyfikatory produktów z nieaktualną etykietą danego rodzaju (po SKU), np. do zakresu „Tylko nieaktualne”. */
export async function nieaktualneWRodzaju(db: Db, kindId: string): Promise<string[]> {
  return (await stanEtykiet(db, { kindIds: [kindId] })).filter((s) => s.stan === 'nieaktualna').map((s) => s.productId)
}
