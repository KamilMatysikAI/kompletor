// Ustawienia → Pliki do druku: dane ekranu słownika rodzajów plików (lib/produkty/pliki-druku.ts) i odczyt formularza.
// Lista drukarek do wyboru = role zgłaszane dziś przez włączone stanowiska firmy (ostatni raport programu druku).
// Rola zapisana w rodzaju, której dziś nikt nie zgłasza, zostaje na liście z oznaczeniem „niedostępna”, żeby zapis
// formularza nie zmienił jej po cichu. Wszystko na kliencie firmy (RLS).
import type { PrintFileSource, PrintLabelDateFormat, PrintTemplateLook, PrismaClient } from '@prisma/client'
import { organizationIdOf } from '../db'
import { drukarkiZBazy, opisRoli, porownajRole } from '../druk/role'
import { listaRodzajow, type RodzajWejscie } from './pliki-druku'

type Db = PrismaClient

/** Rodzaj pliku w formularzu (bez Decimal, do przekazania komponentowi klienckiemu). */
export interface RodzajUstawienia {
  id: string
  name: string
  defaultCopies: number
  role: string | null
  widthMm: number | null
  heightMm: number | null
  /** PLIK = gotowy PDF wgrywany ręcznie, SZABLON = etykieta generowana z danych produktu z datą */
  source: PrintFileSource
  /** stały tekst na dole etykiety z szablonu (null = brak) */
  templateFooter: string | null
  /** podpis daty na etykiecie z szablonu (null = domyślny) */
  templateDateLabel: string | null
  templateShowBatch: boolean
  /** data na etykiecie z szablonu: DZIEN = dd.mm.rrrr, MIESIAC = mm.rrrr */
  templateDateFormat: PrintLabelDateFormat
  /** wygląd etykiety z szablonu: PROSTY albo KOLOROWY */
  templateLook: PrintTemplateLook
  /** mały napis nad tytułem (null = brak) */
  templateOverline: string | null
  /** kolory `#RRGGBB` (null = domyślny akcent / białe tło) */
  templateAccentColor: string | null
  templateBackgroundColor: string | null
  /** pas od prawej krawędzi wolny od nagłówka (mm, null = brak) */
  templateRightFreeMm: number | null
  /** tła numerów kroków `#RRGGBB` (pusta lista = odcienie akcentu) */
  templateStepColors: string[]
  /** czy rodzaj ma przypięte logo / tło (pliki zapisuje lib/produkty/pliki-druku-obrazy.ts) */
  maLogo: boolean
  maTlo: boolean
  /** aktywne pliki tego rodzaju przy produktach */
  pliki: number
}

export interface DrukarkaRodzaju {
  rola: string
  /** „Etykiety kolorowe 1 (Komputer w biurze)” */
  etykieta: string
  /** rola zapisana w rodzaju, której dziś nie zgłasza żadne włączone stanowisko */
  niedostepna: boolean
}

export interface UstawieniaRodzajow {
  rodzaje: RodzajUstawienia[]
  drukarki: DrukarkaRodzaju[]
}

const liczba = (v: unknown): number | null => (v === null || v === undefined ? null : Number(v))

/**
 * Drukarki do wyboru: role z ostatnich raportów włączonych stanowisk (z nazwami komputerów), potem role zapisane
 * w rodzajach, których nikt dziś nie zgłasza. Kolejność ról jak u programu druku.
 */
export function drukarkiDoWyboru(stanowiska: { name: string; printers: unknown }[], zapisane: (string | null)[]): DrukarkaRodzaju[] {
  const gdzie = new Map<string, string[]>()
  for (const s of stanowiska) for (const d of drukarkiZBazy(s.printers)) gdzie.set(d.rola, [...(gdzie.get(d.rola) ?? []), s.name])
  const out: DrukarkaRodzaju[] = [...gdzie.entries()].map(([rola, nazwy]) => ({ rola, etykieta: `${opisRoli(rola)} (${nazwy.join(', ')})`, niedostepna: false }))
  for (const r of new Set(zapisane.filter((x): x is string => !!x))) if (!gdzie.has(r)) out.push({ rola: r, etykieta: `${opisRoli(r)} (niedostępna)`, niedostepna: true })
  return out.sort((a, b) => porownajRole(a.rola, b.rola))
}

export async function ustawieniaRodzajow(db: Db): Promise<UstawieniaRodzajow> {
  organizationIdOf(db)
  const [rodzaje, uzycie, stanowiska] = await Promise.all([
    listaRodzajow(db),
    db.productPrintFile.groupBy({ by: ['kindId'], where: { active: true }, _count: { _all: true } }),
    db.printStation.findMany({ where: { disabledAt: null }, select: { name: true, printers: true }, orderBy: { name: 'asc' } }),
  ])
  const ile = new Map(uzycie.map((u) => [u.kindId, u._count._all]))
  return {
    rodzaje: rodzaje.map((k) => ({
      id: k.id,
      name: k.name,
      defaultCopies: k.defaultCopies,
      role: k.role,
      widthMm: liczba(k.widthMm),
      heightMm: liczba(k.heightMm),
      source: k.source,
      templateFooter: k.templateFooter,
      templateDateLabel: k.templateDateLabel,
      templateShowBatch: k.templateShowBatch,
      templateDateFormat: k.templateDateFormat,
      templateLook: k.templateLook,
      templateOverline: k.templateOverline,
      templateAccentColor: k.templateAccentColor,
      templateBackgroundColor: k.templateBackgroundColor,
      templateRightFreeMm: liczba(k.templateRightFreeMm),
      templateStepColors: k.templateStepColors ?? [],
      maLogo: k.templateLogoKey !== null,
      maTlo: k.templateBackgroundKey !== null,
      pliki: ile.get(k.id) ?? 0,
    })),
    drukarki: drukarkiDoWyboru(stanowiska, rodzaje.map((k) => k.role)),
  }
}

/** Pole liczby z formularza: puste = null, przecinek dziesiętny dozwolony, śmieci = NaN (walidacja w zapisie). */
function wymiarZPola(v: string | undefined): number | null {
  const t = (v ?? '').trim().replace(',', '.')
  return t === '' ? null : Number(t)
}

/**
 * Pole `rodzaj-kolory-krokow`: kolory po przecinku, średniku albo spacji, z zachowaniem pozycji. Pusty element między
 * przecinkami (np. „,,#AABBCC” = kolor tylko dla kroku 3) zostaje pustym elementem; puste na końcu obcięte.
 */
export function koloryKrokowZPola(v: string): string[] {
  const kolory = v.split(/[,;]/).flatMap((czesc) => {
    const slowa = czesc.trim().split(/\s+/).filter(Boolean)
    return slowa.length ? slowa : ['']
  })
  while (kolory.length && !kolory[kolory.length - 1]) kolory.pop()
  return kolory
}

/**
 * Wiersze formularza (pola `rodzaj-id`, `-nazwa`, `-kopie`, `-rola`, `-szerokosc`, `-wysokosc` po kolei) → wejście zapisu.
 * Pola szablonu (`rodzaj-zrodlo`, `-stopka`, `-podpis-daty`, `-partia` = „tak”/„nie”, `-format-daty` = DZIEN/MIESIAC, `-wyglad` =
 * PROSTY/KOLOROWY, `-napis`, `-kolor-akcentu`, `-kolor-tla`, `-wolne-z-prawej` (mm), `-kolory-krokow` = kolory po przecinku,
 * średniku albo spacji z zachowaniem pozycji, `koloryKrokowZPola`) formularz wysyła w każdym wierszu
 * (przy gotowym pliku jako ukryte, żeby przełączenie tam i z powrotem ich nie gubiło); brak pola = bez zmiany.
 */
export function rodzajeZFormularza(form: FormData): RodzajWejscie[] {
  const all = (k: string) => form.getAll(k).map(String)
  const [idy, nazwy, kopie, role, szer, wys] = [all('rodzaj-id'), all('rodzaj-nazwa'), all('rodzaj-kopie'), all('rodzaj-rola'), all('rodzaj-szerokosc'), all('rodzaj-wysokosc')]
  const [zrodla, stopki, podpisy, partie, formaty] = [all('rodzaj-zrodlo'), all('rodzaj-stopka'), all('rodzaj-podpis-daty'), all('rodzaj-partia'), all('rodzaj-format-daty')]
  const [wyglady, napisy, akcenty, tla, wolne, kroki] = [all('rodzaj-wyglad'), all('rodzaj-napis'), all('rodzaj-kolor-akcentu'), all('rodzaj-kolor-tla'), all('rodzaj-wolne-z-prawej'), all('rodzaj-kolory-krokow')]
  return nazwy.map((name, i) => {
    const k = (kopie[i] ?? '').trim()
    const [zrodlo, stopka, podpis, partia, format] = [zrodla[i], stopki[i], podpisy[i], partie[i], formaty[i]]
    const [wyglad, napis, akcent, tlo, wolneMm, kolKrokow] = [wyglady[i], napisy[i], akcenty[i], tla[i], wolne[i], kroki[i]]
    return {
      id: idy[i] || null,
      name,
      defaultCopies: k === '' ? NaN : Number(k),
      role: role[i] || null,
      widthMm: wymiarZPola(szer[i]),
      heightMm: wymiarZPola(wys[i]),
      // nieznana wartość źródła idzie dalej: zapis odrzuci ją błędem przy polu `rodzaj-<i>-zrodlo`
      ...(zrodlo !== undefined ? { source: zrodlo as PrintFileSource } : {}),
      ...(stopka !== undefined ? { templateFooter: stopka } : {}),
      ...(podpis !== undefined ? { templateDateLabel: podpis } : {}),
      ...(partia !== undefined ? { templateShowBatch: partia === 'tak' } : {}),
      // nieznana wartość idzie dalej: zapis odrzuci ją błędem przy polu `rodzaj-<i>-format-daty`
      ...(format !== undefined ? { templateDateFormat: format as PrintLabelDateFormat } : {}),
      // nieznany wygląd i złe kolory idą dalej: zapis odrzuci je błędem przy polu rodzaju
      ...(wyglad !== undefined ? { templateLook: wyglad as PrintTemplateLook } : {}),
      ...(napis !== undefined ? { templateOverline: napis } : {}),
      ...(akcent !== undefined ? { templateAccentColor: akcent } : {}),
      ...(tlo !== undefined ? { templateBackgroundColor: tlo } : {}),
      ...(wolneMm !== undefined ? { templateRightFreeMm: wymiarZPola(wolneMm) } : {}),
      ...(kolKrokow !== undefined ? { templateStepColors: koloryKrokowZPola(kolKrokow) } : {}),
    }
  })
}
