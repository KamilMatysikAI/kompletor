// Etykieta z szablonu rodzaju „pliki do druku” (lib/produkty/pliki-druku-szablon.ts), układ jak na etykietach
// spożywczych drukowanych dotąd ręcznie: tytuł pogrubiony i wyśrodkowany u góry (może mieć kilka linii), pod nim skład
// i sposób przygotowania wyrównane do lewej, masa netto i partia (gdy podane), linia „<podpis daty>: <data>” z
// pogrubionym podpisem, na końcu stały tekst rodzaju (stopka) zwykłą, nieco mniejszą czcionką. Bez poziomych linii.
//
// Skład i przygotowanie dzielą się na akapity znakiem nowej linii; początek akapitu do pierwszego dwukropka włącznie
// (gdy dwukropek jest w pierwszych 40 znakach i stoi po nim spacja albo koniec akapitu) jest pogrubiony
// („Składniki: …”, „Sposób przygotowania:”); „1:50”, „12:30” i adresy z „://” zostają bez zmian.
//
// Tekst: przed rysowaniem NFC i bez znaków zerowej szerokości (`normalizujTekstEtykiety`). Znak, którego nie ma w żadnym
// z dwóch krojów (i nie ma jawnego zamiennika), trafia do `bezGlifu`: generowanie traktuje to jako błąd produktu,
// bo etykieta spożywcza z „?” zamiast „β” nie może przejść po cichu.
//
// Dopasowanie (S5 przeglądu r1): trzy poziomy po kolei, w każdym wielkość treści od MAX_ROZMIAR_PT w dół co 0,25 pt
// do MIN_ROZMIAR_PT: (1) bez łamania słów (tytuł może zmaleć niezależnie od treści, gdy inaczej słowo tytułu by się
// nie zmieściło), (2) łamanie słowa tylko po łączniku, (3) podział po literach, z ostrzeżeniem. Gdy przy minimum tekst
// dalej się nie mieści, ucinany jest koniec składu / przygotowania (z „…”), a wynik ma `przycieto: true`.
// Ostrzeżenie (nie blokada) także, gdy wysokość „x” najmniejszej czcionki na etykiecie spada poniżej 0,9 mm.
// Dotychczasowy układ `etykietaProduktu` (etykieta-produktu.ts) zostaje bez zmian.
import { normalizujTekstEtykiety, podpisBezDwukropka } from './tekst-etykiety'
import { FONT, FONT_B, MM, doBufora, fontDokumentu, nowyDokument, znakiBezGlifu, type Dokument } from './wspolne'

export { normalizujTekstEtykiety, podpisBezDwukropka }

export const MAX_ROZMIAR_PT = 8
export const MIN_ROZMIAR_PT = 4.5
/**
 * Wersja układu: zmienia się, gdy ten sam tekst rysuje się inaczej. Wchodzi do skrótu danych etykiety
 * (lib/produkty/pliki-druku-szablon.ts), więc zmiana oznacza wcześniej wygenerowane pliki jako nieaktualne.
 */
export const WERSJA_UKLADU = 2
/** Najmniejsza wysokość „x” bez ostrzeżenia (mm), rozporządzenie 1169/2011 art. 13 ust. 3 (opakowanie < 80 cm²). */
export const MIN_WYSOKOSC_X_MM = 0.9
const KROK_PT = 0.25
const MARGINES_MM = 2
/** Wysokość linii jako krotność wielkości czcionki. */
const INTERLINIA = 1.12
/** Pogrubiony początek akapitu tylko, gdy dwukropek jest wcześniej niż na tej pozycji. */
const MAX_POZYCJA_DWUKROPKA = 40

export interface EtykietaSzablonuDane {
  /** Tytuł etykiety; znak nowej linii = nowa linia tytułu. */
  tytul: string
  sklad?: string | null
  /** Sposób przygotowania (akapity), rysowany pod składem. */
  przygotowanie?: string | null
  masa?: string | null
  numerPartii?: string | null
  /** Data już w formacie do druku (dd.mm.rrrr albo mm.rrrr). */
  data: string
  podpisDaty: string
  /** Stały tekst rodzaju na dole (akapity), bez pogrubień. */
  stopka?: string | null
}

export type PoleEtykiety = keyof EtykietaSzablonuDane

export interface EtykietaSzablonuOpcje {
  szerokoscMm: number
  wysokoscMm: number
  utworzono?: Date
}

export interface EtykietaSzablonuWynik {
  pdf: Buffer
  /** true = tekst nie zmieścił się nawet przy najmniejszej czcionce i koniec składu / przygotowania jest ucięty */
  przycieto: boolean
  /** wielkość czcionki treści w pt */
  rozmiarPt: number
  /** znaki bez glifu w obu krojach (po normalizacji), z polem; niepusta lista = etykiety nie wolno przypiąć */
  bezGlifu: { pole: PoleEtykiety; znak: string }[]
  /** wysokość „x” najmniejszej czcionki na etykiecie (mm, z metryki fontu) */
  wysokoscXMm: number
  /** ostrzeżenia, które nie blokują: mała czcionka, słowo podzielone po literach */
  ostrzezenia: string[]
}

/**
 * Podział akapitu na pogrubiony początek (do pierwszego dwukropka włącznie, gdy jest w pierwszych 40 znakach, a po nim
 * stoi spacja albo koniec akapitu) i resztę. Dwukropek w liczbie albo adresie („1:50”, „12:30”, „https://”) nie dzieli.
 */
export function podzielAkapit(akapit: string): { pogrubione: string; zwykle: string } {
  const m = /:(?=\s|$)/.exec(akapit)
  const i = m ? m.index : -1
  if (i < 0 || i >= MAX_POZYCJA_DWUKROPKA) return { pogrubione: '', zwykle: akapit }
  return { pogrubione: akapit.slice(0, i + 1), zwykle: akapit.slice(i + 1) }
}

/** Akapity z tekstu wielolinijkowego: CRLF → LF, linie przycięte, puste pominięte. */
export function akapity(tekst: string | null | undefined): string[] {
  return (tekst ?? '')
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((l) => l.replace(/\s+/g, ' ').trim())
    .filter(Boolean)
}

// ─── układ ──────────────────────────────────────────────────────────────────────────────────────────────────────

interface Slowo {
  t: string
  b: boolean
}
type Wyrownanie = 'lewo' | 'srodek'
interface Linia {
  slowa: Slowo[]
  rozmiar: number
  wyrownanie: Wyrownanie
  /** linia składu / przygotowania (to ucinamy, gdy brakuje miejsca) */
  tresc: boolean
  /** odstęp nad linią (pt) */
  odstep: number
}

/** Jak wolno łamać słowo dłuższe niż linia: wcale, tylko po łączniku, po literach (ostateczność). */
type Lamanie = 'wcale' | 'lacznik' | 'litery'

interface Uklad {
  linie: Linia[]
  /** słowo tytułu nie mieści się w linii przy tym trybie łamania */
  niemozliweTytul: boolean
  /** słowo treści / stopki nie mieści się w linii przy tym trybie łamania */
  niemozliweTresc: boolean
  /** słowa podzielone po literach (tylko tryb „litery”) */
  podzielone: string[]
}

class Miarka {
  private cache = new Map<string, number>()
  constructor(private doc: Dokument) {}
  /** szerokość tekstu w danym foncie przy 1 pt (pdfkit liczy liniowo względem rozmiaru) */
  szer(t: string, b: boolean, rozmiar: number): number {
    const k = `${b ? 1 : 0}${t}`
    let w = this.cache.get(k)
    if (w === undefined) {
      w = this.doc.font(b ? FONT_B : FONT).fontSize(100).widthOfString(t) / 100
      this.cache.set(k, w)
    }
    return w * rozmiar
  }
}

function slowaAkapitu(akapit: string, pogrubienie: boolean): Slowo[] {
  const { pogrubione, zwykle } = pogrubienie ? podzielAkapit(akapit) : { pogrubione: '', zwykle: akapit }
  return [
    ...pogrubione.split(' ').filter(Boolean).map((t) => ({ t, b: true })),
    ...zwykle.split(' ').filter(Boolean).map((t) => ({ t, b: false })),
  ]
}

/** Słowo pocięte w kawałki nie szersze niż linia, łącząc części po kolei (części = po łączniku albo pojedyncze znaki). */
function pakuj(m: Miarka, czesci: string[], b: boolean, rozmiar: number, szer: number): string[] {
  const out: string[] = []
  let kawalek = ''
  for (const c of czesci) {
    if (kawalek && m.szer(kawalek + c, b, rozmiar) > szer) {
      out.push(kawalek)
      kawalek = ''
    }
    kawalek += c
  }
  if (kawalek) out.push(kawalek)
  return out
}

/** Zawijanie słów do szerokości; słowo dłuższe niż linia łamane wg trybu (zgłasza, gdy się nie da albo podzielono po literach). */
function zawin(m: Miarka, slowa: Slowo[], rozmiar: number, szer: number, lamanie: Lamanie): { linie: Slowo[][]; niemozliwe: boolean; podzielone: string[] } {
  const linie: Slowo[][] = []
  const podzielone: string[] = []
  let niemozliwe = false
  let biezaca: Slowo[] = []
  let w = 0
  const spacja = m.szer(' ', false, rozmiar)
  const dodaj = (s: Slowo) => {
    const ws = m.szer(s.t, s.b, rozmiar)
    if (biezaca.length && w + spacja + ws > szer) {
      linie.push(biezaca)
      biezaca = []
      w = 0
    }
    if (!biezaca.length && ws > szer) {
      // słowo dłuższe niż cała linia
      const poLaczniku = s.t.split(/(?<=-)/).filter(Boolean)
      let kawalki: string[] | null = null
      if (lamanie !== 'wcale' && poLaczniku.length > 1 && poLaczniku.every((c) => m.szer(c, s.b, rozmiar) <= szer)) kawalki = pakuj(m, poLaczniku, s.b, rozmiar, szer)
      else if (lamanie === 'litery') {
        kawalki = pakuj(m, Array.from(s.t), s.b, rozmiar, szer)
        podzielone.push(s.t)
      }
      if (!kawalki) {
        niemozliwe = true
        kawalki = [s.t]
      }
      kawalki.slice(0, -1).forEach((k) => linie.push([{ t: k, b: s.b }]))
      const ostatni = kawalki[kawalki.length - 1]!
      biezaca = [{ t: ostatni, b: s.b }]
      w = m.szer(ostatni, s.b, rozmiar)
      return
    }
    w += (biezaca.length ? spacja : 0) + ws
    biezaca.push(s)
  }
  slowa.forEach(dodaj)
  if (biezaca.length) linie.push(biezaca)
  return { linie, niemozliwe, podzielone }
}

function szerLinii(m: Miarka, slowa: Slowo[], rozmiar: number): number {
  return slowa.reduce((s, x, i) => s + m.szer(x.t, x.b, rozmiar) + (i ? m.szer(' ', false, rozmiar) : 0), 0)
}

const rozmiarTytulu = (r: number) => Math.min(r * 1.45, 13)
const rozmiarStopki = (r: number) => Math.max(MIN_ROZMIAR_PT, r * 0.9)

function uklad(m: Miarka, d: EtykietaSzablonuDane, r: number, rTytulu: number, szer: number, lamanie: Lamanie): Uklad {
  const rStopki = rozmiarStopki(r)
  const linie: Linia[] = []
  const wynik: Uklad = { linie, niemozliweTytul: false, niemozliweTresc: false, podzielone: [] }
  let odstepBloku = 0
  const blok = (akapity: Slowo[][], rozmiar: number, wyrownanie: Wyrownanie, tresc: boolean, odstepAkapitu: number, tytul = false) => {
    akapity.forEach((slowa, i) => {
      const z = zawin(m, slowa, rozmiar, szer, lamanie)
      if (z.niemozliwe) wynik[tytul ? 'niemozliweTytul' : 'niemozliweTresc'] = true
      wynik.podzielone.push(...z.podzielone)
      z.linie.forEach((s, j) => {
        const odstep = linie.length === 0 ? 0 : j > 0 ? 0 : i === 0 ? odstepBloku : odstepAkapitu
        linie.push({ slowa: s, rozmiar, wyrownanie, tresc, odstep })
      })
    })
    if (akapity.length) odstepBloku = r * 0.35
  }
  blok(akapity(d.tytul).map((l) => l.split(' ').map((t) => ({ t, b: true }))), rTytulu, 'srodek', false, 0, true)
  if (linie.length) odstepBloku = r * 0.45
  blok(akapity(d.sklad).map((a) => slowaAkapitu(a, true)), r, 'lewo', true, r * 0.15)
  blok(akapity(d.przygotowanie).map((a) => slowaAkapitu(a, true)), r, 'lewo', true, r * 0.1)
  const info: Slowo[][] = []
  const etykietowane = (podpis: string, wartosc: string) => slowaAkapitu(`${podpis}: ${wartosc.replace(/\s+/g, ' ').trim()}`, true)
  if (d.masa?.trim()) info.push(etykietowane('Masa netto', d.masa))
  if (d.numerPartii?.trim()) info.push(etykietowane('Partia', d.numerPartii))
  if (d.data.trim()) info.push([...podpisBezDwukropka(d.podpisDaty).concat(':').split(' ').map((t) => ({ t, b: true })), { t: d.data.trim(), b: false }])
  blok(info, r, 'lewo', false, r * 0.1)
  blok(akapity(d.stopka).map((a) => slowaAkapitu(a, false)), rStopki, 'lewo', false, 0)
  return wynik
}

const wysokoscLinii = (l: Linia) => l.odstep + l.rozmiar * INTERLINIA
/** wysokość całości + zapas na dolne wydłużenia ostatniej linii */
const wysokosc = (linie: Linia[]) => linie.reduce((s, l) => s + wysokoscLinii(l), 0) + (linie.length ? linie[linie.length - 1]!.rozmiar * 0.2 : 0)

/**
 * Pierwszy układ, który się mieści, w kolejności: tryby łamania (wcale → po łączniku → po literach), w każdym treść od
 * największej czcionki. Tytuł maleje niezależnie tylko wtedy, gdy przy tej treści jego słowo nie mieści się w linii.
 * null = nic się nie mieści nawet przy minimum.
 */
function dopasuj(m: Miarka, d: EtykietaSzablonuDane, w: number, h: number): { uklad: Uklad; rozmiar: number } | null {
  for (const lamanie of ['wcale', 'lacznik', 'litery'] as const) {
    for (let r = MAX_ROZMIAR_PT; r >= MIN_ROZMIAR_PT - 1e-9; r -= KROK_PT) {
      for (let rT = rozmiarTytulu(r); rT >= r - 1e-9; rT -= KROK_PT) {
        const proba = uklad(m, d, r, rT, w, lamanie)
        if (proba.niemozliweTresc) break
        if (!proba.niemozliweTytul && wysokosc(proba.linie) <= h) return { uklad: proba, rozmiar: r }
        // za wysoko przy tytule, który się mieści: mniejsza treść (jak dotąd); słowo tytułu nie mieści się: mniejszy tytuł
        if (!proba.niemozliweTytul) break
      }
    }
  }
  return null
}

/** Ucina linie treści od końca, aż całość się zmieści; ostatnia zostawiona linia treści dostaje „…”. */
function przytnij(m: Miarka, linie: Linia[], wys: number, szer: number): Linia[] {
  const wynik = [...linie]
  let ucieto = false
  while (wysokosc(wynik) > wys) {
    let i = -1
    for (let k = wynik.length - 1; k >= 0; k--) if (wynik[k]!.tresc) { i = k; break }
    if (i < 0) i = wynik.length - 1 // sama treść nie wystarcza: od końca całości
    if (i < 0) break
    const [usunieta] = wynik.splice(i, 1)
    if (i < wynik.length && usunieta!.odstep > wynik[i]!.odstep) wynik[i] = { ...wynik[i]!, odstep: usunieta!.odstep }
    ucieto = true
  }
  if (ucieto) {
    let i = -1
    for (let k = wynik.length - 1; k >= 0; k--) if (wynik[k]!.tresc) { i = k; break }
    if (i < 0) i = wynik.length - 1
    if (i >= 0) {
      const l = wynik[i]!
      const slowa = [...l.slowa]
      const zWielokropkiem = () => [...slowa.slice(0, -1), { ...slowa[slowa.length - 1]!, t: `${slowa[slowa.length - 1]!.t}…` }]
      while (slowa.length > 1 && szerLinii(m, zWielokropkiem(), l.rozmiar) > szer) slowa.pop()
      wynik[i] = { ...l, slowa: slowa.length ? zWielokropkiem() : [{ t: '…', b: false }] }
    }
  }
  return wynik
}

function rysujLinie(doc: Dokument, m: Miarka, linie: Linia[], x0: number, y0: number, szer: number): void {
  let y = y0
  for (const l of linie) {
    y += l.odstep
    let x = l.wyrownanie === 'srodek' ? x0 + Math.max(0, (szer - szerLinii(m, l.slowa, l.rozmiar)) / 2) : x0
    // kolejne słowa tym samym fontem jednym wywołaniem (czytelna warstwa tekstu w PDF)
    let i = 0
    while (i < l.slowa.length) {
      const b = l.slowa[i]!.b
      let j = i
      while (j < l.slowa.length && l.slowa[j]!.b === b) j++
      const tekst = l.slowa.slice(i, j).map((s) => s.t).join(' ')
      doc.font(b ? FONT_B : FONT).fontSize(l.rozmiar).text(tekst, x, y, { lineBreak: false })
      x += m.szer(tekst, b, l.rozmiar) + m.szer(' ', false, l.rozmiar)
      i = j
    }
    y += l.rozmiar * INTERLINIA
  }
}

const POLA_TEKSTU: PoleEtykiety[] = ['tytul', 'sklad', 'przygotowanie', 'masa', 'numerPartii', 'data', 'podpisDaty', 'stopka']

/** Dane po normalizacji tekstu (NFC, bez znaków zerowej szerokości) we wszystkich polach. */
export function normalizujDaneEtykiety(d: EtykietaSzablonuDane): EtykietaSzablonuDane {
  return {
    tytul: normalizujTekstEtykiety(d.tytul),
    sklad: normalizujTekstEtykiety(d.sklad),
    przygotowanie: normalizujTekstEtykiety(d.przygotowanie),
    masa: normalizujTekstEtykiety(d.masa),
    numerPartii: normalizujTekstEtykiety(d.numerPartii),
    data: normalizujTekstEtykiety(d.data),
    podpisDaty: normalizujTekstEtykiety(d.podpisDaty),
    stopka: normalizujTekstEtykiety(d.stopka),
  }
}

const liczbaMm = (v: number) => v.toFixed(2).replace('.', ',')

/** Rysuje etykietę z szablonu na jednej stronie o podanym wymiarze (co najmniej 20 × 15 mm). */
export async function etykietaZSzablonu(wejscie: EtykietaSzablonuDane, opcje: EtykietaSzablonuOpcje): Promise<EtykietaSzablonuWynik> {
  const dane = normalizujDaneEtykiety(wejscie)
  const szer = opcje.szerokoscMm * MM
  const wys = opcje.wysokoscMm * MM
  if (!(opcje.szerokoscMm >= 20 && opcje.wysokoscMm >= 15)) throw new Error('Etykieta musi mieć co najmniej 20 × 15 mm')
  const doc = nowyDokument({ tytul: `Etykieta ${dane.tytul.replace(/\s+/g, ' ').trim()}`, rozmiar: [szer, wys], utworzono: opcje.utworzono })

  // znaki bez glifu w którymkolwiek kroju (tytuł i początki akapitów są pogrubione, reszta zwykła)
  const fonty = [fontDokumentu(doc, FONT), fontDokumentu(doc, FONT_B)]
  const bezGlifu: EtykietaSzablonuWynik['bezGlifu'] = []
  for (const pole of POLA_TEKSTU) {
    const t = dane[pole]
    if (typeof t !== 'string' || !t) continue
    const znaki = new Set(fonty.flatMap((f) => znakiBezGlifu(f, t)))
    for (const znak of znaki) bezGlifu.push({ pole, znak })
  }
  // stosunek wysokości „x” do wielkości czcionki: mniejszy z dwóch krojów (Noto Sans ok. 0,536)
  const xNaEm = Math.min(...fonty.map((f) => (f?.xHeight && f.unitsPerEm ? f.xHeight / f.unitsPerEm : 0.536)))

  const m = new Miarka(doc)
  const marg = MARGINES_MM * MM
  const w = szer - 2 * marg
  const h = wys - 2 * marg

  const ostrzezenia: string[] = []
  let rozmiar = MIN_ROZMIAR_PT
  let linie: Linia[]
  let przycieto = false
  const dopasowane = dopasuj(m, dane, w, h)
  if (dopasowane) {
    rozmiar = dopasowane.rozmiar
    linie = dopasowane.uklad.linie
    for (const s of [...new Set(dopasowane.uklad.podzielone)]) ostrzezenia.push(`Słowo „${s}” podzielone w środku: zwiększ wymiar albo skróć tekst.`)
  } else {
    linie = przytnij(m, uklad(m, dane, MIN_ROZMIAR_PT, rozmiarTytulu(MIN_ROZMIAR_PT), w, 'litery').linie, h, w)
    przycieto = true
  }
  const najmniejszy = linie.length ? Math.min(...linie.map((l) => l.rozmiar)) : rozmiar
  const wysokoscXMm = (najmniejszy * xNaEm) / MM
  if (wysokoscXMm < MIN_WYSOKOSC_X_MM - 1e-9) ostrzezenia.unshift(`Mała czcionka (${liczbaMm(wysokoscXMm)} mm): zwiększ wymiar albo skróć tekst.`)
  // całość wyśrodkowana w pionie
  const y0 = marg + Math.max(0, (h - wysokosc(linie)) / 2)
  rysujLinie(doc, m, linie, marg, y0, w)
  return { pdf: await doBufora(doc), przycieto, rozmiarPt: rozmiar, bezGlifu, wysokoscXMm, ostrzezenia }
}
