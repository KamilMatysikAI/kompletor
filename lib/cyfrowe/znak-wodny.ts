// Znak wodny na PDF-ach przy pobraniu z linku (ustawienie firmy `cyfrowe.znakWodny`, lib/cyfrowe/ustawienia.ts): na dole
// każdej strony drobna szara stopka z adresem e-mail kupującego i numerem zamówienia. Cel: zniechęcić do puszczania
// pliku dalej i pozwolić sklepowi wskazać, czyj egzemplarz wyciekł. Stemplujemy kopię w pamięci przy każdym pobraniu,
// oryginał w magazynie zostaje bez zmian (jeden plik na produkt, a nie kopia na klienta).
//
// Czysty moduł bez bazy: pobranie (lib/cyfrowe/pobranie.ts) decyduje, czy stemplować, i obsługuje błędy (klient dostaje
// wtedy oryginał, biuro alert). Funkcja rzuca BladZnaku dla pliku, którego nie da się bezpiecznie oznaczyć: lepiej oddać
// oryginał niż plik, z którego parser po cichu wyrzucił część treści.
//
// Czcionka: Noto Sans z wydruków (lib/wydruki/fonty, polskie znaki, w obrazie produkcyjnym przez outputFileTracingIncludes).
// pdf-lib do czcionek TTF potrzebuje fontkit: używamy pakietu `fontkit`, który już jest w node_modules jako zależność
// pdfkit (bez nowej zależności). Osadzamy cały plik czcionki (`subset: false`, ok. 73 KB): podzbiór w pdf-lib woła API
// starszej wersji fontkit, którego wersja 2 nie ma.
import * as fontkit from 'fontkit'
import { degrees, drawText, EncryptedPDFError, PDFArray, PDFDocument, PDFName, PDFRef, rgb, type PDFContext, type PDFHexString } from 'pdf-lib'
import { bezBrakujacychGlifow, wczytajFonty } from '../wydruki/wspolne'

/**
 * Największy plik, który stemplujemy (bajty). Większy idzie do klienta bez znaku (plus alert dla biura). pdf-lib trzyma
 * cały dokument jako obiekty w pamięci, więc szczyt pamięci rośnie z rozmiarem pliku i z liczbą obiektów (stron).
 * Pomiar (log zadania, osobny proces): 30 MB z obrazami i ok. 9 600 obiektami = ok. 300 MB ponad stan sprzed stemplowania,
 * 4,6 s. Razem z ZNAK_MAX_OBIEKTOW trzyma jedno stemplowanie poniżej ok. 400 MB, a pobranie (lib/cyfrowe/pobranie.ts,
 * ROWNOLEGLE_STEMPLOWANIE) stempluje w procesie najwyżej jeden plik naraz, więc to jest też szczyt dla całego procesu.
 * Znane ograniczenie: spreparowany plik ze skompresowanymi strumieniami obiektów (/ObjStm) może zająć dużo pamięci już
 * przy wczytaniu, zanim zadziała kontrola liczby obiektów po wczytaniu; pliki wgrywa tylko zalogowany pracownik firmy.
 */
export const ZNAK_MAX_BAJTOW = 30 * 1024 * 1024
/**
 * Najwięcej obiektów PDF (wg `/Size` w trailerze, czyli przed parsowaniem). Sam limit bajtów nie wystarcza: tekst bez
 * obrazów to tysiące stron na kilka MB, a koszt pamięci idzie za obiektami (8 MB, ok. 16 300 obiektów = ok. 330 MB;
 * 2 MB, ok. 4 000 obiektów = ok. 170 MB). Zwykły e-book (kilkaset stron) ma ich kilka tysięcy.
 */
export const ZNAK_MAX_OBIEKTOW = 10_000

/** Wielkość tekstu stopki (pt): czytelna przy powiększeniu, nie przeszkadza w czytaniu strony. */
const ROZMIAR = 7
/** Odległość linii bazowej od dolnej krawędzi widocznego obszaru (pt), także od boków przy skracaniu. */
const MARGINES = 10
const SZARY = rgb(0.45, 0.45, 0.45)
const WIELOKROPEK = '…'
/** Separator przed numerem zamówienia w tekstZnaku: ogon za nim zostaje przy skracaniu. */
const SEPARATOR = ' · '
/** Nazwa czcionki stopki w zasobach stron; nietypowa, żeby nie przykryć czcionki samego dokumentu. */
const NAZWA_FONTU = 'ZnakWodnyStopka'

/** Powód, dla którego pliku nie da się oznaczyć (trafia do alertu biura, bez danych klienta). */
export type PowodZnaku = 'zaszyfrowany' | 'uszkodzony' | 'bez-stron' | 'za-duzy'

export const OPIS_POWODU: Record<PowodZnaku, string> = {
  zaszyfrowany: 'plik jest zaszyfrowany albo chroniony hasłem',
  uszkodzony: 'plik jest uszkodzony albo ma budowę, której nie umiemy bezpiecznie zmienić',
  'bez-stron': 'plik nie ma stron',
  'za-duzy': `plik jest za duży do oznaczenia (ponad ${Math.round(ZNAK_MAX_BAJTOW / (1024 * 1024))} MB albo bardzo złożony: wiele stron lub grafik)`,
}

const SIZE = Buffer.from('/Size', 'latin1')

/**
 * Liczba obiektów zapowiedziana w trailerze (największe `/Size` w pliku: przy dopisanych zmianach każdy trailer ma
 * swoje, a obiekty z poprzednich zostają). Tani odczyt bez parsowania, żeby nie wczytać do pamięci pliku, którego i tak
 * nie oznaczymy. null = brak `/Size`: parser i tak wczytałby taki plik (odzyskuje katalog bez trailera), więc
 * stemplowanie go odrzuca, bo limitu nie da się sprawdzić przed wczytaniem. `/Size [..]` w funkcjach to tablica: pomijana.
 * Liczba ponad bezpieczny zakres (także dowolnie długi ciąg cyfr) = nieskończoność, czyli ponad każdy limit.
 */
export function liczbaObiektow(bytes: Buffer): number | null {
  let max: number | null = null
  for (let i = bytes.indexOf(SIZE); i !== -1; i = bytes.indexOf(SIZE, i + SIZE.length)) {
    const m = /^\/Size\s+(\d+)/.exec(bytes.toString('latin1', i, i + 64))
    if (!m) continue
    const n = Number(m[1])
    max = Math.max(max ?? 0, Number.isSafeInteger(n) ? n : Infinity)
  }
  return max
}

export class BladZnaku extends Error {
  constructor(public readonly powod: PowodZnaku) {
    super(OPIS_POWODU[powod])
    this.name = 'BladZnaku'
  }
}

const NAGLOWEK_PDF = Buffer.from('%PDF-', 'latin1')

/**
 * Czy bajty to PDF: nagłówek `%PDF-` w pierwszym kilobajcie (tak szukają go czytniki; typ z bazy nie wystarcza, bo
 * podaje go sklep przy wgraniu). Tylko dla takich plików znak ma sens; reszta idzie bez zmian.
 */
export function czyPdf(bytes: Uint8Array): boolean {
  const poczatek = Buffer.from(bytes.buffer, bytes.byteOffset, Math.min(bytes.length, 1024))
  return poczatek.indexOf(NAGLOWEK_PDF) !== -1
}

/** Treść stopki. Bez adresu (klient bez e-maila, dane usunięte) sam numer zamówienia: nadal wskazuje egzemplarz. */
export function tekstZnaku(d: { email: string | null | undefined; numerZamowienia: string }): string {
  const email = d.email?.trim()
  const numer = d.numerZamowienia.trim()
  return email ? `Egzemplarz dla: ${email}${SEPARATOR}zamówienie ${numer}` : `Zamówienie ${numer}`
}

/**
 * Błąd szyfrowania z pdf-lib. Poza `instanceof` także po nazwie klasy i treści: pakiet ma osobne wydania CJS i ESM,
 * a gdy w procesie załadują się oba (np. testy), klasa błędu z jednego nie pasuje do importu z drugiego.
 */
function zaszyfrowany(e: unknown): boolean {
  if (e instanceof EncryptedPDFError) return true
  return e instanceof Error && (e.constructor?.name === 'EncryptedPDFError' || /\bis encrypted\b/.test(e.message))
}

type FontFk = { hasGlyphForCodePoint(kod: number): boolean }
let fontFk: FontFk | null = null

/** Font fontkit do sprawdzania glifów (raz na proces; te same bajty co osadzane). */
function glify(bajty: Buffer): FontFk {
  fontFk ??= fontkit.create(bajty) as FontFk
  return fontFk
}

/** Obrót strony sprowadzony do 0/90/180/270 (PDF dopuszcza wielokrotności 90, także ujemne). */
const obrot = (kat: number): 0 | 90 | 180 | 270 => ((((Math.round(kat / 90) * 90) % 360) + 360) % 360) as 0 | 90 | 180 | 270

type Pole = { x: number; y: number; width: number; height: number }

/** Prostokąt z rogami w dowolnej kolejności (PDF dopuszcza np. prawy górny róg jako pierwszy) sprowadzony do lewego dolnego rogu i dodatnich wymiarów. */
const normalizuj = (p: Pole): Pole => ({ x: Math.min(p.x, p.x + p.width), y: Math.min(p.y, p.y + p.height), width: Math.abs(p.width), height: Math.abs(p.height) })

/**
 * Obszar, który czytnik pokazuje: część wspólna pola przycięcia i pola nośnika (CropBox wystający poza MediaBox jest
 * przycinany do MediaBox). null, gdy pola się nie przecinają.
 */
function widocznePole(crop: Pole, media: Pole): Pole | null {
  const a = normalizuj(crop)
  const b = normalizuj(media)
  const x = Math.max(a.x, b.x)
  const y = Math.max(a.y, b.y)
  const width = Math.min(a.x + a.width, b.x + b.width) - x
  const height = Math.min(a.y + a.height, b.y + b.height) - y
  return width > 0 && height > 0 ? { x, y, width, height } : null
}

/**
 * Kopia PDF-a ze stopką na każdej stronie. Stopka przy dolnej krawędzi strony tak, jak ją widzi czytelnik: liczymy od
 * pola przycięcia (CropBox, bez niego MediaBox) i z obrotem strony (/Rotate), więc tekst jest poziomy, wyśrodkowany
 * i w widocznym obszarze. Za długi tekst skracamy z wielokropkiem, najpierw sam adres (numer zamówienia zostaje). Znaki spoza czcionki zamieniamy jak w wydrukach.
 * Rzuca BladZnaku: plik zaszyfrowany (bez obchodzenia: zmiana pliku chronionego hasłem to nie nasza decyzja),
 * uszkodzony (także obiekty, których parser nie rozumie: bez tego zapis po cichu by je zgubił, plik bez `/Size` i plik,
 * na którego żadnej stronie nie mieści się stopka) albo bez stron.
 */
export async function ostemplujPdf(bytes: Buffer, tekst: string): Promise<Buffer> {
  if (bytes.length > ZNAK_MAX_BAJTOW) throw new BladZnaku('za-duzy')
  const zapowiedziane = liczbaObiektow(bytes)
  if (zapowiedziane === null) throw new BladZnaku('uszkodzony')
  if (zapowiedziane > ZNAK_MAX_OBIEKTOW) throw new BladZnaku('za-duzy')
  let doc: PDFDocument
  try {
    doc = await PDFDocument.load(bytes, { throwOnInvalidObject: true, updateMetadata: false })
  } catch (e) {
    throw new BladZnaku(zaszyfrowany(e) ? 'zaszyfrowany' : 'uszkodzony')
  }
  // parser czyta wszystkie obiekty z pliku, nie tylko te z `/Size`: zaniżony trailer nie może przepuścić pliku, którego
  // zapis i rysowanie kosztowałyby wielokrotność pamięci ze zmierzonego limitu
  if (doc.context.enumerateIndirectObjects().length > ZNAK_MAX_OBIEKTOW) throw new BladZnaku('za-duzy')
  try {
    const strony = doc.getPages()
    if (!strony.length) throw new BladZnaku('bez-stron')
    const bajtyFontu = wczytajFonty().zwykly
    doc.registerFontkit(fontkit)
    const font = await doc.embedFont(bajtyFontu, { subset: false })
    const czysty = bezBrakujacychGlifow(glify(bajtyFontu), tekst.replace(/\s+/g, ' ').trim())
    const szerokosc = (t: string) => font.widthOfTextAtSize(t, ROZMIAR)
    // Jeden strumień treści ze stopką na każdy układ strony (pole + obrót), wspólny dla stron o tym samym układzie,
    // i jedna nazwa czcionki we wszystkich zasobach. `page.drawText` budowałby osobny strumień i układ tekstu na każdej
    // stronie: przy e-booku z tysiącami stron to setki MB pamięci (pomiar w logu zadania), a tak zostaje kilka obiektów.
    const ctx = doc.context
    const nazwaFontu = PDFName.of(NAZWA_FONTU)
    const strumienie = new Map<string, PDFRef | null>()
    let oznaczone = 0
    for (const s of strony) {
      const box = widocznePole(s.getCropBox(), s.getMediaBox())
      const r = obrot(s.getRotation().angle)
      const klucz = box ? `${r}|${box.x}|${box.y}|${box.width}|${box.height}` : 'brak'
      let ref = strumienie.get(klucz)
      if (ref === undefined) {
        ref = box ? strumienStopki(ctx, czysty, box, r, szerokosc, font.encodeText.bind(font), nazwaFontu) : null
        strumienie.set(klucz, ref)
      }
      if (!ref) continue
      // Tablica treści wspólna dla kilku stron (odwołanie pośrednie): bez własnej kopii każda strona dopisałaby stopkę
      // do tej samej tablicy i dostała stopki pozostałych, a otoczenie q…Q nałożyłoby się wielokrotnie
      const tresc = s.node.get(PDFName.Contents)
      const tablica = tresc instanceof PDFRef ? ctx.lookup(tresc) : undefined
      if (tablica instanceof PDFArray) s.node.set(PDFName.Contents, tablica.clone(ctx))
      // normalizedEntries otacza dotychczasową treść parą q…Q (stan grafiki strony nie przesuwa stopki) i zakłada
      // brakujące zasoby; strona bez treści dostaje samą stopkę
      s.node.normalizedEntries().Font.set(nazwaFontu, font.ref)
      s.node.addContentStream(ref)
      oznaczone += 1
    }
    // żadna strona nie zmieściła stopki: przepisany plik bez znaku byłby gorszy od oryginału z alertem dla biura
    if (!oznaczone) throw new BladZnaku('uszkodzony')
    return Buffer.from(await doc.save())
  } catch (e) {
    if (e instanceof BladZnaku) throw e
    throw new BladZnaku('uszkodzony')
  }
}

/**
 * Strumień treści ze stopką dla układu strony (pole przycięcia, obrót); null, gdy na krawędzi nie mieści się ani
 * jeden znak treści. Stopka przy dolnej krawędzi tak, jak stronę widzi czytelnik: czytnik obraca stronę o r w prawo, więc
 * tekst obracamy o r w lewo (dodatni kąt w PDF), a „dół” widoku to kolejno: dolna, prawa, górna, lewa krawędź pola.
 */
function strumienStopki(
  ctx: PDFContext,
  tekst: string,
  box: Pole,
  r: 0 | 90 | 180 | 270,
  szerokosc: (t: string) => number,
  koduj: (t: string) => PDFHexString,
  font: PDFName,
): PDFRef | null {
  // szerokość dolnej krawędzi w widoku czytelnika: przy obrocie o 90/270 to wysokość pola w układzie strony
  const dolna = r === 90 || r === 270 ? box.height : box.width
  const t = skrocZOgonem(tekst, dolna - 2 * MARGINES, szerokosc)
  if (!t) return null
  const w = szerokosc(t)
  const poz =
    r === 0
      ? { x: box.x + (box.width - w) / 2, y: box.y + MARGINES }
      : r === 90
        ? { x: box.x + box.width - MARGINES, y: box.y + (box.height - w) / 2 }
        : r === 180
          ? { x: box.x + (box.width + w) / 2, y: box.y + box.height - MARGINES }
          : { x: box.x + MARGINES, y: box.y + (box.height + w) / 2 }
  const ops = drawText(koduj(t), { ...poz, size: ROZMIAR, font, color: SZARY, rotate: degrees(r), xSkew: degrees(0), ySkew: degrees(0) })
  return ctx.register(ctx.contentStream(ops))
}

/**
 * Skracanie, które oszczędza ogon (`· zamówienie numer`): to on najpewniej wskazuje egzemplarz, a adres bywa długi.
 * Najpierw skracamy część przed ogonem; całość dopiero, gdy sam ogon się nie mieści.
 */
function skrocZOgonem(t: string, max: number, szerokosc: (t: string) => number): string {
  if (szerokosc(t) <= max) return t
  const i = t.lastIndexOf(SEPARATOR)
  if (i > 0) {
    const ogon = t.slice(i)
    const glowa = skroc(t.slice(0, i), max - szerokosc(ogon), szerokosc)
    if (glowa) return glowa + ogon
  }
  return skroc(t, max, szerokosc)
}

/** Tekst skrócony do szerokości (z wielokropkiem); pusty, gdy nie mieści się ani jeden znak treści (sam wielokropek). */
function skroc(t: string, max: number, szerokosc: (t: string) => number): string {
  if (szerokosc(t) <= max) return t
  const znaki = [...t]
  let lo = 0
  let hi = znaki.length
  // najdłuższy prefiks, który z wielokropkiem się mieści (szerokość rośnie z długością, więc wyszukiwanie binarne)
  while (lo < hi) {
    const m = Math.ceil((lo + hi) / 2)
    if (szerokosc(znaki.slice(0, m).join('').trimEnd() + WIELOKROPEK) <= max) lo = m
    else hi = m - 1
  }
  const tresc = znaki.slice(0, lo).join('').trimEnd()
  return tresc ? tresc + WIELOKROPEK : ''
}
