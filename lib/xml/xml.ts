// Jedno miejsce czytania i ucieczki XML dla integracji (odpowiedzi SOAP przewoźników, feed produktowy, dokumenty
// PrestaShop). Parser: fast-xml-parser z jedną konfiguracją. Zasady:
//   - DTD nie przetwarzamy wcale: dokument z `<!DOCTYPE` albo `<!ENTITY` jest odrzucany przed parsowaniem (bez encji
//     zewnętrznych, XXE i rozwijania encji),
//   - rozpoznajemy encje XML i liczbowe (oraz nazwane HTML, które bywają w odpowiedziach serwerów PHP); sekcje CDATA
//     dosłownie,
//   - wartości zawsze jako tekst: numery przesyłek i kody pocztowe z zerami na początku nie mogą stać się liczbami,
//   - limit rozmiaru wejścia i głębokości zagnieżdżeń.
// Przedrostki przestrzeni nazw domyślnie zdejmowane (SOAP: `ns1:pole` = `pole`); feed Google potrzebuje ich (`g:id`
// to co innego niż Atom `id`), więc ma opcję `przedrostki`.
import { XMLParser } from 'fast-xml-parser'

/** Domyślny sufit rozmiaru wejścia w znakach (wołający zwykle mają niższy sufit bajtów odpowiedzi). */
export const XML_MAKS_ZNAKOW = 32 * 1024 * 1024
/** Najgłębsze zagnieżdżenie elementów (odpowiedzi przewoźników mają kilkanaście poziomów). */
export const XML_MAKS_GLEBOKOSC = 100

export class BladXml extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'BladXml'
  }
}

/** Element dokumentu: nazwa (bez przedrostka, chyba że `przedrostki`), atrybuty, zawartość w kolejności dokumentu. */
export interface ElementXml {
  readonly nazwa: string
  readonly atrybuty: Readonly<Record<string, string>>
  /** Teksty (także CDATA) i elementy podrzędne w kolejności dokumentu. */
  readonly zawartosc: ReadonlyArray<string | ElementXml>
  readonly dzieci: readonly ElementXml[]
  /** Sam tekst bezpośrednio w elemencie (bez tekstu elementów podrzędnych), niezmieniony. */
  readonly tekst: string
}

export interface OpcjeXml {
  maksZnakow?: number
  /** Zachowaj przedrostki przestrzeni nazw w nazwach elementów i atrybutów. */
  przedrostki?: boolean
}

const DTD_RE = /<!DOCTYPE|<!ENTITY/i

function parser(przedrostki: boolean): XMLParser {
  return new XMLParser({
    preserveOrder: true,
    ignoreAttributes: false,
    attributeNamePrefix: '',
    removeNSPrefix: !przedrostki,
    parseTagValue: false,
    parseAttributeValue: false,
    trimValues: false,
    processEntities: true,
    htmlEntities: true,
    ignoreDeclaration: true,
    ignorePiTags: true,
    maxNestedTags: XML_MAKS_GLEBOKOSC,
  })
}
const PARSER = parser(false)
const PARSER_PRZEDROSTKI = parser(true)

type Wezel = Record<string, unknown>

function zbuduj(nazwa: string, atrybuty: Record<string, string>, wezly: unknown): ElementXml {
  const zawartosc: (string | ElementXml)[] = []
  const dzieci: ElementXml[] = []
  let tekst = ''
  for (const w of Array.isArray(wezly) ? (wezly as Wezel[]) : []) {
    for (const k of Object.keys(w)) {
      if (k === ':@') continue
      if (k === '#text') {
        const t = String(w[k] ?? '')
        tekst += t
        zawartosc.push(t)
        continue
      }
      if (k.startsWith('?') || k.startsWith('!')) continue
      const a: Record<string, string> = {}
      for (const [n, v] of Object.entries((w[':@'] as Record<string, unknown> | undefined) ?? {})) a[n] = String(v ?? '')
      const el = zbuduj(k, a, w[k])
      dzieci.push(el)
      zawartosc.push(el)
    }
  }
  return { nazwa, atrybuty, zawartosc, dzieci, tekst }
}

/**
 * Dokument → korzeń (element bez nazwy, którego dziećmi są elementy najwyższego poziomu). DTD, za duże wejście,
 * zbyt głębokie zagnieżdżenie albo błąd składni = {@link BladXml}.
 */
export function parsujXml(xml: string, opcje: OpcjeXml = {}): ElementXml {
  const maks = opcje.maksZnakow ?? XML_MAKS_ZNAKOW
  if (xml.length > maks) throw new BladXml(`dokument XML większy niż ${maks} znaków`)
  if (DTD_RE.test(xml)) throw new BladXml('dokument XML z deklaracją DOCTYPE albo ENTITY')
  let wezly: unknown
  try {
    wezly = (opcje.przedrostki ? PARSER_PRZEDROSTKI : PARSER).parse(xml)
  } catch (e) {
    throw new BladXml(`nieczytelny XML: ${e instanceof Error ? e.message.slice(0, 120) : 'błąd parsera'}`)
  }
  return zbuduj('', {}, wezly)
}

/** Tekst albo gotowy element; tekst czytany jak odpowiedź (patrz {@link drzewoOdpowiedzi}). */
export type ZrodloXml = string | ElementXml

const PUSTY: ElementXml = { nazwa: '', atrybuty: {}, zawartosc: [], dzieci: [], tekst: '' }
const PAMIEC = new Map<string, ElementXml>()
const PAMIEC_MAKS = 8

/**
 * Odpowiedź usługi → drzewo. Nieczytelna albo niebezpieczna odpowiedź = pusty dokument (żadnego pola), czyli
 * wołający widzi „brak danych” tak samo jak przy odpowiedzi bez oczekiwanych pól. Ostatnie dokumenty pamiętane, bo
 * adaptery czytają z jednej odpowiedzi wiele pól po kolei.
 */
export function drzewoOdpowiedzi(z: ZrodloXml): ElementXml {
  if (typeof z !== 'string') return z
  const p = PAMIEC.get(z)
  if (p) return p
  let d: ElementXml
  try {
    d = parsujXml(z)
  } catch (e) {
    if (!(e instanceof BladXml)) throw e
    d = PUSTY
  }
  if (PAMIEC.size >= PAMIEC_MAKS) PAMIEC.delete(PAMIEC.keys().next().value!)
  PAMIEC.set(z, d)
  return d
}

/** Elementy, od których zaczyna się przeszukiwanie: dla tekstu elementy dokumentu, dla elementu on sam. */
const poczatek = (z: ZrodloXml): readonly ElementXml[] => (typeof z === 'string' ? drzewoOdpowiedzi(z).dzieci : [z])

/**
 * Elementy o nazwie `nazwa` w kolejności dokumentu (przeszukanie od `z` w głąb, z nim samym). Wnętrza znalezionych
 * elementów i elementów o nazwie `pomin` nie są przeszukiwane.
 */
export function elementy(z: ZrodloXml, nazwa: string, pomin?: string): ElementXml[] {
  const out: ElementXml[] = []
  const stos = [...poczatek(z)].reverse()
  while (stos.length) {
    const el = stos.pop()!
    if (el.nazwa === nazwa) out.push(el)
    else if (el.nazwa !== pomin) for (let i = el.dzieci.length - 1; i >= 0; i--) stos.push(el.dzieci[i]!)
  }
  return out
}

/** Wszystkie elementy w kolejności dokumentu (z `z`), poza wnętrzami elementów o nazwie `pomin`. */
export function wszystkie(z: ZrodloXml, pomin?: string): ElementXml[] {
  const out: ElementXml[] = []
  const stos = [...poczatek(z)].reverse()
  while (stos.length) {
    const el = stos.pop()!
    if (el.nazwa === pomin) continue
    out.push(el)
    for (let i = el.dzieci.length - 1; i >= 0; i--) stos.push(el.dzieci[i]!)
  }
  return out
}

/** Odpowiedź SOAP zawiera element `Fault` (z dowolnym przedrostkiem). */
export const maFault = (z: ZrodloXml): boolean => elementy(z, 'Fault').length > 0

/** Element bez elementów podrzędnych (tekst, CDATA albo pusty). */
export const jestLisciem = (el: ElementXml): boolean => el.dzieci.length === 0

/** Liście o tej nazwie w kolejności dokumentu, także zagnieżdżone w elementach o tej samej nazwie. */
export function liscie(z: ZrodloXml, nazwa: string, pomin?: string): ElementXml[] {
  return wszystkie(z, pomin).filter((el) => el.nazwa === nazwa && jestLisciem(el))
}

/** Cały tekst elementu z elementami podrzędnymi, w kolejności dokumentu. */
export function tekstCaly(el: ElementXml): string {
  return el.zawartosc.map((x) => (typeof x === 'string' ? x : tekstCaly(x))).join('')
}

/** Kopia drzewa bez elementów o nazwie `nazwa` (z całym ich wnętrzem). */
export function bezElementow(z: ZrodloXml, nazwa: string): ElementXml {
  const kopia = (el: ElementXml): ElementXml => {
    const zawartosc = el.zawartosc.filter((x) => typeof x === 'string' || x.nazwa !== nazwa).map((x) => (typeof x === 'string' ? x : kopia(x)))
    return { ...el, zawartosc, dzieci: zawartosc.filter((x): x is ElementXml => typeof x !== 'string') }
  }
  return kopia(typeof z === 'string' ? drzewoOdpowiedzi(z) : z)
}

/** Znaki dozwolone w XML 1.0: tab, LF, CR, U+0020–U+D7FF, U+E000–U+FFFD, U+10000–U+10FFFF (reszta usuwana). */
const ZNAKI_SPOZA_XML = /[^\x09\x0A\x0D\x20-퟿-�\u{10000}-\u{10FFFF}]/gu
const XML_ESC: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' }

/** Tekst do treści albo atrybutu XML: bez znaków spoza XML 1.0, z ucieczką &, <, >, ", '. */
export function escXml(v: string | number | boolean): string {
  return String(v)
    .replace(ZNAKI_SPOZA_XML, '')
    .replace(/[&<>"']/g, (c) => XML_ESC[c]!)
}
