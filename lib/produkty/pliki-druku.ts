// Pliki do druku przy produkcie: słownik rodzajów firmy (np. „Etykieta przednia”, „Instrukcja”) i pliki PDF przypięte
// do produktu dowolnego rodzaju (z magazynem, bez stanu, zestaw). Druk z karty produktu i masowo z listy produktów
// idzie przez zlecenie druku typu `plik` (lib/druk/).
//
// Plik leży w magazynie plików firmy (lib/files/magazyn.ts, baza albo S3) pod ścieżką `druk/<productId>/<id>`, a wiersz
// ProductPrintFile trzyma nazwę, rozmiar, liczbę stron i wymiar pierwszej strony. Jeden aktywny plik na (produkt,
// rodzaj): wgranie nowego archiwizuje poprzedni w tej samej transakcji. Nic nie kasujemy: „usuń” = `active: false`
// + `archivedAt`, plik zostaje w magazynie i liczy się do miejsca firmy (jak treść cyfrowa, lib/cyfrowe/zasoby.ts).
// Rodzaju z pliku nie kasujemy, tylko archiwizujemy (`archivedAt`); pliki przy produktach zostają.
//
// Wszystko na kliencie firmy (RLS). Limit rozmiaru pojedynczego pliku i typ po zawartości sprawdza trasa wgrywania
// przez `PLIK_DRUKU_POLICY` (lib/files/upload-guard.ts); tu dodatkowo nagłówek PDF i miejsce firmy.
import { randomUUID } from 'node:crypto'
import type { PrintFileKind, PrintFileSource, PrintLabelDateFormat, PrintTemplateLook, PrismaClient, ProductPrintFile } from '@prisma/client'
import { PDFDocument } from 'pdf-lib'
import { organizationIdOf } from '../db'
import { WZOR_ROLI } from '../druk/role'
import { budzetMiejsca } from '../files/miejsce'
import { czytajPlik, przygotujZapis, sprawdzKlucz, type KluczPliku } from '../files/magazyn'
import { sniffFileKind } from '../files/upload-guard'
import { bezpiecznaNazwaPliku, TRANSAKCJA_ZAPISU_PLIKU } from '../cyfrowe/zasoby'
import { normalizujKolorEtykiety, normalizujTekstEtykiety, podpisBezDwukropka } from '../wydruki/tekst-etykiety'

type Env = Record<string, string | undefined>
type Db = PrismaClient

export const KATALOG_DRUKU = 'druk'
export const MAX_NAZWA_RODZAJU = 100
export const MAX_RODZAJOW = 100
export const MIN_KOPII = 1
export const MAX_KOPII = 500
/** Najdłuższy bok wymiaru rodzaju (mm), wpisywanego informacyjnie. */
export const MAX_WYMIAR_MM = 2000
/** Szablon etykiety: najmniejszy wymiar (jak w rysowaniu etykiety), limity stopki i podpisu daty. */
export const MIN_SZER_SZABLONU_MM = 20
export const MIN_WYS_SZABLONU_MM = 15
export const MAX_STOPKA_SZABLONU = 500
export const MAX_PODPIS_DATY = 60
export const DOMYSLNY_PODPIS_DATY = 'Najlepiej spożyć przed'
/** Wygląd kolorowy: limit napisu nad tytułem, zakres „wolnego miejsca z prawej” (mm) i liczba kolorów kroków. */
export const MAX_NAPIS_NAD_TYTULEM = 60
export const MAX_WOLNE_Z_PRAWEJ_MM = 200
export const MAX_KOLOROW_KROKOW = 4
/** Domyślny podpis daty samego miesiąca (rozporządzenie 1169/2011, zał. X pkt 1 lit. a: data bez dnia). */
export const DOMYSLNY_PODPIS_DATY_MIESIAC = 'Najlepiej spożyć przed końcem'
/** Domyślny podpis daty wg formatu rodzaju (własny podpis firmy ma pierwszeństwo). */
export const domyslnyPodpisDaty = (format: PrintLabelDateFormat | null | undefined) => (format === 'MIESIAC' ? DOMYSLNY_PODPIS_DATY_MIESIAC : DOMYSLNY_PODPIS_DATY)
/**
 * Podpis daty do rysowania: własny podpis rodzaju (bez końcowego dwukropka) albo domyślny wg formatu. Podpis równy
 * któremuś z domyślnych traktujemy jak domyślny: formularz ustawień wpisywał „Najlepiej spożyć przed” także rodzajom
 * z samym miesiącem, a tam wymagane jest „…przed końcem”.
 */
export function podpisDatyRodzaju(podpis: string | null | undefined, format: PrintLabelDateFormat | null | undefined): string {
  const p = podpisBezDwukropka(normalizujTekstEtykiety(podpis ?? ''))
  return !p || p === DOMYSLNY_PODPIS_DATY || p === DOMYSLNY_PODPIS_DATY_MIESIAC ? domyslnyPodpisDaty(format) : p
}
/** Skrót danych wejściowych etykiety (sha256 hex), patrz `skrotDanychEtykiety` w pliki-druku-szablon.ts. */
export const WZOR_SKROTU_ETYKIETY = /^[0-9a-f]{64}$/

/**
 * Wzór roli drukarki stanowiska, którą rodzaj może wskazać jawnie (A4, A4_2, TERMICZNA_1, ETYKIETY_1…): wspólny wzór
 * ról druku z lib/druk/role.ts. Ten sam wzór stoi w CHECK migracji tabeli rodzajów.
 */
export const WZOR_ROLI_RODZAJU = WZOR_ROLI

/** Ścieżka pliku w magazynie firmy. */
export const sciezkaPlikuDruku = (productId: string, fileId: string) => `${KATALOG_DRUKU}/${productId}/${fileId}`

// ─── słownik rodzajów ───────────────────────────────────────────────────────────────────────────────────────────

export class RodzajePlikowError extends Error {
  constructor(
    message: string,
    /** pole z błędem, np. `rodzaj-2-nazwa`, `rodzaj-0-kopie` */
    readonly pole?: string,
  ) {
    super(message)
  }
}

/** Rodzaje firmy w kolejności z ustawień; zarchiwizowane tylko na życzenie (na końcu). */
export async function listaRodzajow(db: Db, opts: { zArchiwum?: boolean } = {}): Promise<PrintFileKind[]> {
  organizationIdOf(db)
  return db.printFileKind.findMany({
    where: opts.zArchiwum ? {} : { archivedAt: null },
    orderBy: [{ archivedAt: { sort: 'asc', nulls: 'first' } }, { sortOrder: 'asc' }, { name: 'asc' }, { id: 'asc' }],
  })
}

export interface RodzajWejscie {
  /** identyfikator istniejącego rodzaju; null = nowy rodzaj */
  id: string | null
  name: string
  defaultCopies: number
  /** jawna rola drukarki (np. `TERMICZNA_2`); null albo pusty = rola z ustawień stanowiska dla plików produktów */
  role: string | null
  widthMm: number | null
  heightMm: number | null
  /**
   * PLIK = gotowy PDF wgrywany ręcznie, SZABLON = PDF generowany z danych produktu z datą. Pominięte = bez zmiany
   * (nowy rodzaj: PLIK). Zmiana w obie strony dozwolona; pliki przy produktach zostają.
   */
  source?: PrintFileSource
  /** stały tekst na dole etykiety z szablonu (wiele linii, do 500 znaków); pusty = brak; pominięte = bez zmiany */
  templateFooter?: string | null
  /** podpis daty (do 60 znaków); pusty = „Najlepiej spożyć przed”; pominięte = bez zmiany */
  templateDateLabel?: string | null
  /** czy etykieta z szablonu pokazuje numer partii; pominięte = bez zmiany (nowy rodzaj: nie) */
  templateShowBatch?: boolean
  /** data na etykiecie: DZIEN = dd.mm.rrrr, MIESIAC = mm.rrrr; pominięte = bez zmiany (nowy rodzaj: DZIEN) */
  templateDateFormat?: PrintLabelDateFormat
  /** wygląd etykiety z szablonu: PROSTY albo KOLOROWY; pominięte = bez zmiany (nowy rodzaj: PROSTY) */
  templateLook?: PrintTemplateLook
  /** mały napis nad tytułem (jedna linia, do 60 znaków); pusty = brak; pominięte = bez zmiany */
  templateOverline?: string | null
  /** kolor akcentu `#RRGGBB` („#” opcjonalny, wielkość liter dowolna); pusty = domyślny; pominięte = bez zmiany */
  templateAccentColor?: string | null
  /** jednolity kolor tła `#RRGGBB` (gdy nie ma pliku tła); pusty = białe; pominięte = bez zmiany */
  templateBackgroundColor?: string | null
  /** pas od prawej krawędzi wolny od nagłówka (0–200 mm); null = brak; pominięte = bez zmiany */
  templateRightFreeMm?: number | null
  /** tła numerów kroków `#RRGGBB` (do 4, po kolei); pusta lista = odcienie akcentu; pominięte = bez zmiany */
  templateStepColors?: string[]
  // logo i tło rodzaju zapisuje wyłącznie lib/produkty/pliki-druku-obrazy.ts (zapiszRodzaje ich nie rusza)
}

/**
 * Tekst wielolinijkowy z formularza: NFC, bez znaków zerowej szerokości, CRLF → LF, spacje na końcach linii i puste
 * linie na brzegach usunięte.
 */
function tekstSzablonu(v: string | null | undefined): string | null | undefined {
  if (v === undefined) return undefined
  if (v === null) return null
  const t = normalizujTekstEtykiety(v).replace(/\r\n?/g, '\n').split('\n').map((l) => l.replace(/\s+$/u, '')).join('\n').trim()
  return t || null
}

/** Kolor rodzaju: `#RRGGBB` wielkimi literami, pusty = null, pominięty = undefined; zły = odmowa z nazwą rodzaju i pola. */
function kolorRodzaju(v: string | null | undefined, rodzaj: string, opis: string, pole: string): string | null | undefined {
  if (v === undefined) return undefined
  const k = normalizujKolorEtykiety(v)
  if (k === false) throw new RodzajePlikowError(`Rodzaj „${rodzaj}”: ${opis} wpisz jako #RRGGBB, np. #9CA3AF`, pole)
  return k
}

function wymiar(v: number | null, pole: string): number | null {
  if (v === null) return null
  if (!Number.isFinite(v) || v <= 0 || v > MAX_WYMIAR_MM) throw new RodzajePlikowError(`Wymiar od 0,1 do ${MAX_WYMIAR_MM} mm albo puste pole`, pole)
  return Math.round(v * 10) / 10
}

/**
 * Zapis całego ekranu rodzajów: lista w kolejności z formularza (kolejność = sortOrder 10, 20, …). Aktywny rodzaj,
 * którego nie ma na liście, zostaje zarchiwizowany (nie skasowany: pliki przy produktach zostają). Jedna transakcja
 * i wpis w AuditLog. Zwraca liczbę rodzajów na liście i liczbę zarchiwizowanych.
 */
export async function zapiszRodzaje(db: Db, wejscie: RodzajWejscie[], actorId: string, now = new Date()): Promise<{ rodzaje: number; zarchiwizowane: number }> {
  const organizationId = organizationIdOf(db)
  if (wejscie.length > MAX_RODZAJOW) throw new RodzajePlikowError(`Najwyżej ${MAX_RODZAJOW} rodzajów plików`)
  const nazwy = new Set<string>()
  const czyste = wejscie.map((r, i) => {
    const name = r.name.replace(/\s+/g, ' ').trim()
    if (!name) throw new RodzajePlikowError('Wpisz nazwę rodzaju pliku', `rodzaj-${i}-nazwa`)
    if (name.length > MAX_NAZWA_RODZAJU) throw new RodzajePlikowError(`Nazwa do ${MAX_NAZWA_RODZAJU} znaków`, `rodzaj-${i}-nazwa`)
    const n = name.toLocaleLowerCase('pl')
    if (nazwy.has(n)) throw new RodzajePlikowError(`Rodzaj „${name}” jest dwa razy`, `rodzaj-${i}-nazwa`)
    nazwy.add(n)
    if (!Number.isInteger(r.defaultCopies) || r.defaultCopies < MIN_KOPII || r.defaultCopies > MAX_KOPII)
      throw new RodzajePlikowError(`Liczba sztuk od ${MIN_KOPII} do ${MAX_KOPII}`, `rodzaj-${i}-kopie`)
    const role = r.role?.trim() || null
    if (role !== null && !WZOR_ROLI_RODZAJU.test(role)) throw new RodzajePlikowError('Wybierz drukarkę z listy', `rodzaj-${i}-rola`)
    if (r.source !== undefined && r.source !== 'PLIK' && r.source !== 'SZABLON') throw new RodzajePlikowError('Wybierz, skąd bierze się plik', `rodzaj-${i}-zrodlo`)
    const templateFooter = tekstSzablonu(r.templateFooter)
    if (templateFooter && templateFooter.length > MAX_STOPKA_SZABLONU)
      throw new RodzajePlikowError(`Stopka etykiety do ${MAX_STOPKA_SZABLONU} znaków`, `rodzaj-${i}-stopka`)
    const templateDateLabel = r.templateDateLabel === undefined ? undefined : podpisBezDwukropka(normalizujTekstEtykiety(r.templateDateLabel ?? '')) || null
    if (templateDateLabel && templateDateLabel.length > MAX_PODPIS_DATY)
      throw new RodzajePlikowError(`Podpis daty do ${MAX_PODPIS_DATY} znaków`, `rodzaj-${i}-podpis-daty`)
    if (r.templateShowBatch !== undefined && typeof r.templateShowBatch !== 'boolean') throw new RodzajePlikowError('Zaznacz albo odznacz numer partii', `rodzaj-${i}-partia`)
    if (r.templateDateFormat !== undefined && r.templateDateFormat !== 'DZIEN' && r.templateDateFormat !== 'MIESIAC')
      throw new RodzajePlikowError('Wybierz, jak zapisać datę na etykiecie', `rodzaj-${i}-format-daty`)
    if (r.templateLook !== undefined && r.templateLook !== 'PROSTY' && r.templateLook !== 'KOLOROWY')
      throw new RodzajePlikowError('Wybierz wygląd etykiety', `rodzaj-${i}-wyglad`)
    const templateOverline = r.templateOverline === undefined ? undefined : normalizujTekstEtykiety(r.templateOverline ?? '').replace(/\s+/g, ' ').trim() || null
    if (templateOverline && templateOverline.length > MAX_NAPIS_NAD_TYTULEM)
      throw new RodzajePlikowError(`Napis nad tytułem do ${MAX_NAPIS_NAD_TYTULEM} znaków`, `rodzaj-${i}-napis`)
    const templateAccentColor = kolorRodzaju(r.templateAccentColor, name, 'kolor akcentu', `rodzaj-${i}-kolor-akcentu`)
    const templateBackgroundColor = kolorRodzaju(r.templateBackgroundColor, name, 'kolor tła', `rodzaj-${i}-kolor-tla`)
    let templateRightFreeMm: number | null | undefined
    if (r.templateRightFreeMm !== undefined && r.templateRightFreeMm !== null) {
      const v = r.templateRightFreeMm
      if (!Number.isFinite(v) || v < 0 || v > MAX_WOLNE_Z_PRAWEJ_MM)
        throw new RodzajePlikowError(`Wolne miejsce z prawej od 0 do ${MAX_WOLNE_Z_PRAWEJ_MM} mm albo puste pole`, `rodzaj-${i}-wolne-z-prawej`)
      templateRightFreeMm = Math.round(v * 10) / 10
    } else templateRightFreeMm = r.templateRightFreeMm
    let templateStepColors: string[] | undefined
    if (r.templateStepColors !== undefined) {
      if (!Array.isArray(r.templateStepColors)) throw new RodzajePlikowError(`Rodzaj „${name}”: kolory kroków wpisz jako #RRGGBB`, `rodzaj-${i}-kolory-krokow`)
      // pozycja zachowana: pusty element = odcień akcentu dla tego kroku; puste na końcu obcięte
      const kolory = r.templateStepColors.map((k) => kolorRodzaju(k, name, 'kolory kroków', `rodzaj-${i}-kolory-krokow`) ?? '')
      while (kolory.length && !kolory[kolory.length - 1]) kolory.pop()
      if (kolory.length > MAX_KOLOROW_KROKOW)
        throw new RodzajePlikowError(`Rodzaj „${name}”: najwyżej ${MAX_KOLOROW_KROKOW} kolory kroków`, `rodzaj-${i}-kolory-krokow`)
      templateStepColors = kolory
    }
    return {
      id: r.id,
      name,
      defaultCopies: r.defaultCopies,
      role,
      widthMm: wymiar(r.widthMm, `rodzaj-${i}-szerokosc`),
      heightMm: wymiar(r.heightMm, `rodzaj-${i}-wysokosc`),
      sortOrder: (i + 1) * 10,
      // pola szablonu: undefined = bez zmiany (Prisma pomija), nowy rodzaj dostaje wartości domyślne z bazy
      source: r.source,
      templateFooter,
      templateDateLabel,
      templateShowBatch: r.templateShowBatch,
      templateDateFormat: r.templateDateFormat,
      templateLook: r.templateLook,
      templateOverline,
      templateAccentColor,
      templateBackgroundColor,
      templateRightFreeMm,
      templateStepColors,
    }
  })
  return db.$transaction(async (tx) => {
    const przed = await tx.printFileKind.findMany({ where: { archivedAt: null } })
    const aktywne = new Map(przed.map((k) => [k.id, k]))
    czyste.forEach((r, i) => {
      if (r.id !== null && !aktywne.has(r.id)) throw new RodzajePlikowError('Ten rodzaj został w międzyczasie usunięty, odśwież stronę', `rodzaj-${i}-nazwa`)
      // szablon rysuje etykietę w wymiarze rodzaju: wymiar obowiązkowy, co najmniej 20 × 15 mm
      const zrodlo = r.source ?? (r.id ? aktywne.get(r.id)!.source : 'PLIK')
      if (zrodlo === 'SZABLON' && (r.widthMm === null || r.heightMm === null || r.widthMm < MIN_SZER_SZABLONU_MM || r.heightMm < MIN_WYS_SZABLONU_MM))
        throw new RodzajePlikowError(`Etykieta z szablonu potrzebuje wymiaru co najmniej ${MIN_SZER_SZABLONU_MM} × ${MIN_WYS_SZABLONU_MM} mm`, `rodzaj-${i}-szerokosc`)
      // wolne miejsce z prawej zabiera szerokość nagłówka: więcej niż połowa etykiety nie zostawia miejsca na tytuł.
      // Tylko w wyglądzie kolorowym: przy innych pole jest ukryte, więc odmowa nie miałaby gdzie się pokazać.
      const wyglad = r.templateLook ?? (r.id ? aktywne.get(r.id)!.templateLook : 'PROSTY')
      const wolne = r.templateRightFreeMm !== undefined ? r.templateRightFreeMm : r.id ? Number(aktywne.get(r.id)!.templateRightFreeMm ?? 0) : null
      if (zrodlo === 'SZABLON' && wyglad === 'KOLOROWY' && wolne && r.widthMm !== null && wolne > r.widthMm / 2)
        throw new RodzajePlikowError(
          `Rodzaj „${r.name}”: wolne miejsce z prawej najwyżej połowa szerokości etykiety (do ${Math.floor((r.widthMm / 2) * 10) / 10} mm przy ${r.widthMm} mm)`,
          `rodzaj-${i}-wolne-z-prawej`,
        )
    })
    const zostaja = new Set(czyste.flatMap((r) => (r.id ? [r.id] : [])))
    const usuwane = przed.filter((k) => !zostaja.has(k.id))
    // najpierw archiwizacja (zwalnia nazwy), potem zmiany istniejących, na końcu nowe; organizationId w where obok RLS
    if (usuwane.length) await tx.printFileKind.updateMany({ where: { organizationId, id: { in: usuwane.map((k) => k.id) }, archivedAt: null }, data: { archivedAt: now } })
    // zamiana nazw między dwoma rodzajami: najpierw nazwy tymczasowe, żeby indeks unikalny nie zderzył się w połowie
    const istniejace = czyste.filter((r) => r.id)
    for (const r of istniejace) await tx.printFileKind.updateMany({ where: { organizationId, id: r.id! }, data: { name: `~${r.id}` } })
    for (const r of istniejace) {
      const { id, ...dane } = r
      await tx.printFileKind.updateMany({ where: { organizationId, id: id! }, data: dane })
    }
    for (const r of czyste.filter((x) => !x.id)) {
      const { id: _id, ...dane } = r
      await tx.printFileKind.create({ data: { organizationId, ...dane } })
    }
    await tx.auditLog.create({
      data: {
        entity: 'PrintFileKind',
        entityId: organizationId,
        actorId,
        before: { rodzaje: przed.map(opisRodzaju) },
        after: {
          rodzaje: czyste.map((r) => ({
            id: r.id,
            name: r.name,
            defaultCopies: r.defaultCopies,
            role: r.role,
            widthMm: r.widthMm,
            heightMm: r.heightMm,
            ...(r.source !== undefined ? { source: r.source } : {}),
            ...(r.templateFooter !== undefined ? { templateFooter: r.templateFooter } : {}),
            ...(r.templateDateLabel !== undefined ? { templateDateLabel: r.templateDateLabel } : {}),
            ...(r.templateShowBatch !== undefined ? { templateShowBatch: r.templateShowBatch } : {}),
            ...(r.templateDateFormat !== undefined ? { templateDateFormat: r.templateDateFormat } : {}),
            ...(r.templateLook !== undefined ? { templateLook: r.templateLook } : {}),
            ...(r.templateOverline !== undefined ? { templateOverline: r.templateOverline } : {}),
            ...(r.templateAccentColor !== undefined ? { templateAccentColor: r.templateAccentColor } : {}),
            ...(r.templateBackgroundColor !== undefined ? { templateBackgroundColor: r.templateBackgroundColor } : {}),
            ...(r.templateRightFreeMm !== undefined ? { templateRightFreeMm: r.templateRightFreeMm } : {}),
            ...(r.templateStepColors !== undefined ? { templateStepColors: r.templateStepColors } : {}),
          })),
          zarchiwizowane: usuwane.map((k) => k.id),
        },
      },
    })
    return { rodzaje: czyste.length, zarchiwizowane: usuwane.length }
  })
}

const opisRodzaju = (k: PrintFileKind) => ({
  id: k.id,
  name: k.name,
  defaultCopies: k.defaultCopies,
  role: k.role,
  widthMm: k.widthMm === null ? null : Number(k.widthMm),
  heightMm: k.heightMm === null ? null : Number(k.heightMm),
  source: k.source,
  templateFooter: k.templateFooter,
  templateDateLabel: k.templateDateLabel,
  templateShowBatch: k.templateShowBatch,
  templateDateFormat: k.templateDateFormat,
  templateLook: k.templateLook,
  templateOverline: k.templateOverline,
  templateAccentColor: k.templateAccentColor,
  templateBackgroundColor: k.templateBackgroundColor,
  templateRightFreeMm: k.templateRightFreeMm === null ? null : Number(k.templateRightFreeMm),
  templateStepColors: k.templateStepColors,
  templateLogoHash: k.templateLogoHash,
  templateBackgroundHash: k.templateBackgroundHash,
})

// ─── pliki przy produkcie ───────────────────────────────────────────────────────────────────────────────────────

export const MSG_BRAK_PRODUKTU = 'Nie ma takiego produktu.'
export const MSG_BRAK_RODZAJU = 'Wybierz rodzaj pliku z listy (ustawienia plików do druku).'
export const MSG_ZLA_NAZWA = 'Podaj nazwę pliku (do 200 znaków).'
export const MSG_PUSTY_PLIK = 'Plik jest pusty.'
export const MSG_NIE_PDF = 'Plik do druku musi być w formacie PDF.'
export const MSG_ROWNOCZESNIE = 'W tej chwili ktoś inny wgrywa plik tego rodzaju do tego produktu. Spróbuj ponownie.'
export const MSG_ZLE_METADANE = 'Niepoprawna data albo partia na etykiecie.'
export const MAX_PARTIA = 40
/** data na etykiecie z szablonu: dd.mm.rrrr albo mm.rrrr (format daty rodzaju) */
export const WZOR_DATY_ETYKIETY = /^(\d{2}\.)?\d{2}\.\d{4}$/

/** Rodzaj widoczny przy pliku (nazwa do listy, rola i liczba sztuk do zlecenia druku, źródło: plik czy szablon). */
export type RodzajPliku = Pick<PrintFileKind, 'id' | 'name' | 'role' | 'defaultCopies' | 'archivedAt' | 'source'>
/** Plik przy produkcie; przy wygenerowanym z szablonu `generated`, `labelDate` (dd.mm.rrrr) i `labelBatch`. */
export type PlikDruku = ProductPrintFile & { kind: RodzajPliku }

const Z_RODZAJEM = { kind: { select: { id: true, name: true, role: true, defaultCopies: true, archivedAt: true, source: true } } } as const

export type WynikPlikuDruku =
  | { ok: true; plik: PlikDruku; /** id pliku tego rodzaju, który poszedł do archiwum (podmiana) */ zarchiwizowany: string | null }
  | { ok: false; message: string }

export interface InfoPdf {
  pages: number | null
  pageWidthMm: number | null
  pageHeightMm: number | null
}

const PT_NA_MM = 25.4 / 72
const mm = (pt: number) => Math.round(pt * PT_NA_MM * 10) / 10

/**
 * Liczba stron i wymiar pierwszej strony (mm, z obrotem strony). Plik, którego nie da się odczytać (uszkodzony,
 * nietypowa struktura), daje same null: wgranie nie jest blokowane, bo drukarka może go mimo to wydrukować.
 */
export async function infoPdf(bytes: Uint8Array): Promise<InfoPdf> {
  try {
    const doc = await PDFDocument.load(bytes, { ignoreEncryption: true, updateMetadata: false })
    const pages = doc.getPageCount()
    if (pages < 1) return { pages: null, pageWidthMm: null, pageHeightMm: null }
    const p = doc.getPage(0)
    const { width, height } = p.getSize()
    const obrot = (((p.getRotation().angle % 360) + 360) % 360) / 90
    const [w, h] = obrot % 2 === 1 ? [height, width] : [width, height]
    return { pages, pageWidthMm: mm(w), pageHeightMm: mm(h) }
  } catch {
    return { pages: null, pageWidthMm: null, pageHeightMm: null }
  }
}

const czyKonfliktUnikalnosci = (e: unknown) => typeof e === 'object' && e !== null && (e as { code?: string }).code === 'P2002'

/**
 * Przypina plik PDF do produktu w danym rodzaju. Poprzedni aktywny plik tego rodzaju idzie do archiwum w tej samej
 * transakcji (bajty zostają w magazynie). Przy magazynie S3 obiekt idzie do zasobnika PRZED transakcją, a nieudana
 * transakcja go usuwa; przy magazynie „baza” bajty, wiersz i wpis historii w jednej transakcji z jawnym limitem czasu.
 * Brak miejsca w pakiecie, brak produktu albo rodzaju = komunikat, nie błąd.
 */
export async function dodajPlik(
  db: Db,
  p: {
    productId: string
    kindId: string
    fileName: string
    bytes: Buffer
    actorId: string
    /** plik wygenerowany z szablonu (lib/produkty/pliki-druku-szablon.ts); wgranie ręczne = false, bez daty i partii */
    generated?: boolean
    /** data wydrukowana na etykiecie, dd.mm.rrrr (tylko przy `generated`) */
    labelDate?: string | null
    /** numer partii wydrukowany na etykiecie (tylko przy `generated`) */
    labelBatch?: string | null
    /** skrót danych wejściowych etykiety bez daty i partii (tylko przy `generated`), do ostrzeżenia o nieaktualnym pliku */
    labelInputHash?: string | null
  },
  opts: { env?: Env; now?: Date } = {},
): Promise<WynikPlikuDruku> {
  const env = opts.env ?? process.env
  const now = opts.now ?? new Date()
  const organizationId = organizationIdOf(db)
  if (!(await db.product.findFirst({ where: { id: p.productId }, select: { id: true } }))) return { ok: false, message: MSG_BRAK_PRODUKTU }
  if (!(await db.printFileKind.findFirst({ where: { id: p.kindId, archivedAt: null }, select: { id: true } }))) return { ok: false, message: MSG_BRAK_RODZAJU }
  const nazwa = bezpiecznaNazwaPliku(p.fileName)
  if (!nazwa) return { ok: false, message: MSG_ZLA_NAZWA }
  if (p.bytes.length === 0) return { ok: false, message: MSG_PUSTY_PLIK }
  if (sniffFileKind(p.bytes) !== 'pdf') return { ok: false, message: MSG_NIE_PDF }
  const generated = p.generated === true
  const labelDate = generated ? p.labelDate?.trim() || null : null
  const labelBatch = generated ? p.labelBatch?.trim() || null : null
  if (labelDate !== null && !WZOR_DATY_ETYKIETY.test(labelDate)) return { ok: false, message: MSG_ZLE_METADANE }
  if (labelBatch !== null && labelBatch.length > MAX_PARTIA) return { ok: false, message: MSG_ZLE_METADANE }
  const labelInputHash = generated ? p.labelInputHash?.trim() || null : null
  if (labelInputHash !== null && !WZOR_SKROTU_ETYKIETY.test(labelInputHash)) return { ok: false, message: MSG_ZLE_METADANE }
  const budzet = await budzetMiejsca(db, env)
  if (!budzet.zmiesci(p.bytes.length)) return { ok: false, message: budzet.komunikat() }
  const info = await infoPdf(p.bytes)
  const id = randomUUID()
  const klucz: KluczPliku = { organizationId, sciezka: sciezkaPlikuDruku(p.productId, id) }
  // identyfikator produktu w ścieżce: zły kształt (np. wielkie litery z importu) = błąd programisty, nie zapis obok
  sprawdzKlucz(klucz)
  const zapis = await przygotujZapis(klucz, p.bytes, 'application/pdf', env)
  try {
    const wynik = await db.$transaction(async (tx) => {
      const poprzedni = await tx.productPrintFile.findFirst({ where: { productId: p.productId, kindId: p.kindId, active: true }, select: { id: true, fileKey: true, fileName: true } })
      if (poprzedni) {
        await tx.productPrintFile.updateMany({ where: { id: poprzedni.id, active: true }, data: { active: false, archivedAt: now } })
        await tx.storedFile.updateMany({ where: { key: poprzedni.fileKey, archivedAt: null }, data: { archivedAt: now } })
      }
      await zapis.zapiszWiersz(tx)
      const plik = await tx.productPrintFile.create({
        data: { id, productId: p.productId, kindId: p.kindId, fileKey: klucz.sciezka, fileName: nazwa, size: p.bytes.length, ...info, generated, labelDate, labelBatch, labelInputHash, actorId: p.actorId, createdAt: now },
        include: Z_RODZAJEM,
      })
      await tx.auditLog.create({
        data: {
          entity: 'Product',
          entityId: p.productId,
          actorId: p.actorId,
          after: { plikDruku: WPIS_DODANY, plik: id, rodzaj: plik.kind.name, nazwa, rozmiar: p.bytes.length, stron: info.pages, ...(generated ? { zSzablonu: true, dataNaEtykiecie: labelDate, partia: labelBatch } : {}), ...(poprzedni ? { zastapil: poprzedni.id } : {}) },
        },
      })
      return { plik, zarchiwizowany: poprzedni?.id ?? null }
    }, TRANSAKCJA_ZAPISU_PLIKU)
    return { ok: true, ...wynik }
  } catch (e) {
    await zapis.wycofaj()
    // równoległe wgranie tego samego rodzaju: indeks „jeden aktywny plik” zatrzymał drugi zapis
    if (czyKonfliktUnikalnosci(e)) return { ok: false, message: MSG_ROWNOCZESNIE }
    throw e
  }
}

/** Wartości pola `plikDruku` we wpisach historii produktu (AuditLog). */
export const WPIS_DODANY = 'plik do druku dodany'
export const WPIS_USUNIETY = 'plik do druku usunięty (archiwum)'

/**
 * „Usuń” z karty produktu: plik przestaje być drukowany, bajty zostają w archiwum magazynu. Idempotentne: druga
 * archiwizacja niczego nie zmienia. Zwraca, czy coś zarchiwizowano.
 */
export async function archiwizuj(db: Db, fileId: string, actorId: string, now = new Date()): Promise<boolean> {
  organizationIdOf(db)
  return db.$transaction(async (tx) => {
    const f = await tx.productPrintFile.findFirst({ where: { id: fileId, active: true }, select: { id: true, productId: true, fileKey: true, fileName: true, kind: { select: { name: true } } } })
    if (!f) return false
    const r = await tx.productPrintFile.updateMany({ where: { id: f.id, active: true }, data: { active: false, archivedAt: now } })
    if (!r.count) return false
    await tx.storedFile.updateMany({ where: { key: f.fileKey, archivedAt: null }, data: { archivedAt: now } })
    await tx.auditLog.create({ data: { entity: 'Product', entityId: f.productId, actorId, after: { plikDruku: WPIS_USUNIETY, plik: f.id, rodzaj: f.kind.name, nazwa: f.fileName } } })
    return true
  })
}

/** Pliki produktu do karty: w kolejności rodzajów z ustawień; z archiwum tylko na życzenie (najnowsze pierwsze). */
export async function listaProduktu(db: Db, productId: string, opts: { zArchiwum?: boolean } = {}): Promise<PlikDruku[]> {
  organizationIdOf(db)
  return db.productPrintFile.findMany({
    where: { productId, ...(opts.zArchiwum ? {} : { active: true }) },
    include: Z_RODZAJEM,
    orderBy: [{ active: 'desc' }, { kind: { sortOrder: 'asc' } }, { kind: { name: 'asc' } }, { createdAt: 'desc' }, { id: 'asc' }],
  })
}

/**
 * Bajty pliku (podgląd z karty, zlecenie druku). Także plik z archiwum (podgląd historii); aktywność sprawdza
 * wywołujący. Plik innej firmy albo brak bajtów w magazynie = null.
 */
export async function czytajBajty(db: Db, fileId: string, opts: { env?: Env } = {}): Promise<{ plik: PlikDruku; bytes: Buffer } | null> {
  const organizationId = organizationIdOf(db)
  const plik = await db.productPrintFile.findFirst({ where: { id: fileId }, include: Z_RODZAJEM })
  if (!plik) return null
  const r = await czytajPlik(db, { organizationId, sciezka: plik.fileKey }, opts.env ?? process.env)
  if (!r) return null
  return { plik, bytes: r.bytes }
}

/**
 * Aktywne pliki wielu produktów w wybranych rodzajach (druk masowy z listy produktów). Pusta lista produktów albo
 * rodzajów = brak plików. Produkty i rodzaje innej firmy nic nie zwracają (RLS). Kolejność: produkty jak na wejściu,
 * w produkcie rodzaje w kolejności z ustawień.
 */
export async function plikiProduktow(db: Db, productIds: readonly string[], kindIds: readonly string[]): Promise<PlikDruku[]> {
  organizationIdOf(db)
  const produkty = [...new Set(productIds)]
  const rodzaje = [...new Set(kindIds)]
  if (!produkty.length || !rodzaje.length) return []
  const pliki = await db.productPrintFile.findMany({
    where: { productId: { in: produkty }, kindId: { in: rodzaje }, active: true },
    include: Z_RODZAJEM,
    orderBy: [{ kind: { sortOrder: 'asc' } }, { kind: { name: 'asc' } }, { id: 'asc' }],
  })
  const kolejnosc = new Map(produkty.map((id, i) => [id, i]))
  return pliki.sort((a, b) => kolejnosc.get(a.productId)! - kolejnosc.get(b.productId)!)
}
