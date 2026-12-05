import { describe, expect, it } from 'vitest'
import { getDocument, Util } from 'pdfjs-dist/legacy/build/pdf.mjs'
import { concatTransformationMatrix, degrees, PDFArray, PDFDocument, PDFHexString, PDFName, pushGraphicsState, StandardFonts } from 'pdf-lib'
import { BladZnaku, czyPdf, liczbaObiektow, ostemplujPdf, tekstZnaku, ZNAK_MAX_BAJTOW, ZNAK_MAX_OBIEKTOW } from './znak-wodny'

/** Strona testowa: rozmiar, obrót, opcjonalne pole przycięcia (x, y, szer., wys.). */
interface Strona {
  rozmiar: [number, number]
  obrot?: number
  crop?: [number, number, number, number]
}

/** PDF testowy generowany w teście (bez plików binarnych w repo); na każdej stronie krótki tekst treści. */
async function pdfTestowy(strony: Strona[]): Promise<Buffer> {
  const d = await PDFDocument.create()
  const f = await d.embedFont(StandardFonts.Helvetica)
  strony.forEach((s, i) => {
    const p = d.addPage(s.rozmiar)
    // treść w polu przycięcia: to, co poza nim, czytnik obcina (także w warstwie tekstu)
    const [x0, y0, , h] = s.crop ?? [0, 0, s.rozmiar[0], s.rozmiar[1]]
    p.drawText(`Tresc strony ${i + 1}`, { x: x0 + 20, y: y0 + h / 2, size: 12, font: f })
    if (s.obrot) p.setRotation(degrees(s.obrot))
    if (s.crop) p.setCropBox(...s.crop)
  })
  return Buffer.from(await d.save())
}

interface TekstStrony {
  tekst: string
  /** stopka w układzie widoku czytelnika (y w dół): początek linii bazowej, kierunek tekstu, szerokość */
  stopka: { x: number; y: number; kierunek: [number, number]; szerokosc: number } | null
  widok: { szerokosc: number; wysokosc: number }
}

/** Tekst i położenie stopki na każdej stronie (pdf.js czyta ToUnicode osadzonego fontu: sprawdza też polskie znaki). */
async function strony(pdf: Buffer, fraza: string): Promise<TekstStrony[]> {
  const zadanie = getDocument({ data: new Uint8Array(pdf), useSystemFonts: false, verbosity: 0 })
  const dok = await zadanie.promise
  const wynik: TekstStrony[] = []
  for (let i = 1; i <= dok.numPages; i++) {
    const strona = await dok.getPage(i)
    const widok = strona.getViewport({ scale: 1 })
    const tresc = await strona.getTextContent()
    const elementy = tresc.items.filter((x) => 'str' in x) as { str: string; transform: number[]; width: number }[]
    const el = elementy.find((x) => x.str.includes(fraza))
    let stopka: TekstStrony['stopka'] = null
    if (el) {
      const m = Util.transform(widok.transform, el.transform) as number[]
      const dl = Math.hypot(m[0]!, m[1]!)
      stopka = { x: m[4]!, y: m[5]!, kierunek: [m[0]! / dl, m[1]! / dl], szerokosc: el.width }
    }
    wynik.push({ tekst: elementy.map((x) => x.str).join(' '), stopka, widok: { szerokosc: widok.width, wysokosc: widok.height } })
  }
  await zadanie.destroy()
  return wynik
}

/** Stopka pozioma, przy dolnej krawędzi widoku, w całości na stronie. */
function sprawdzPolozenie(s: TekstStrony) {
  expect(s.stopka).not.toBeNull()
  const p = s.stopka!
  expect(p.kierunek[0]).toBeCloseTo(1, 3)
  expect(p.kierunek[1]).toBeCloseTo(0, 3)
  expect(p.y).toBeGreaterThan(s.widok.wysokosc - 20)
  expect(p.y).toBeLessThan(s.widok.wysokosc)
  expect(p.x).toBeGreaterThanOrEqual(0)
  expect(p.x + p.szerokosc).toBeLessThanOrEqual(s.widok.szerokosc + 0.5)
  // wyśrodkowana
  expect(Math.abs(p.x + p.szerokosc / 2 - s.widok.szerokosc / 2)).toBeLessThan(1)
}

describe('czyPdf', () => {
  it('nagłówek %PDF- na początku albo w pierwszym kilobajcie (śmieci przed nagłówkiem tolerują czytniki)', async () => {
    expect(czyPdf(await pdfTestowy([{ rozmiar: [200, 200] }]))).toBe(true)
    expect(czyPdf(Buffer.concat([Buffer.alloc(100, 0x20), Buffer.from('%PDF-1.7\n')]))).toBe(true)
  })

  it('inne pliki: archiwum EPUB/ZIP, tekst, pusty, nagłówek dalej niż kilobajt', () => {
    expect(czyPdf(Buffer.from('PK\x03\x04mimetypeapplication/epub+zip'))).toBe(false)
    expect(czyPdf(Buffer.from('to nie jest PDF'))).toBe(false)
    expect(czyPdf(Buffer.alloc(0))).toBe(false)
    expect(czyPdf(Buffer.concat([Buffer.alloc(2000, 0x20), Buffer.from('%PDF-1.7')]))).toBe(false)
  })
})

describe('tekstZnaku', () => {
  it('adres i numer; bez adresu sam numer', () => {
    expect(tekstZnaku({ email: ' jan@example.com ', numerZamowienia: 'SK 1024' })).toBe('Egzemplarz dla: jan@example.com · zamówienie SK 1024')
    expect(tekstZnaku({ email: null, numerZamowienia: 'SK 1024' })).toBe('Zamówienie SK 1024')
    expect(tekstZnaku({ email: '  ', numerZamowienia: '77' })).toBe('Zamówienie 77')
  })
})

describe('ostemplujPdf', () => {
  it('stopka na każdej stronie: różne rozmiary, obroty 0/90/180/270 i pole przycięcia; treść zostaje', async () => {
    const wejscie = await pdfTestowy([
      { rozmiar: [595, 842] },
      { rozmiar: [842, 595], obrot: 90 },
      { rozmiar: [300, 500], obrot: 180 },
      { rozmiar: [400, 300], obrot: 270 },
      { rozmiar: [600, 800], crop: [100, 150, 300, 400] },
      { rozmiar: [600, 800], obrot: -90, crop: [50, 60, 400, 500] },
    ])
    const kopia = Buffer.from(wejscie)
    const tekst = tekstZnaku({ email: 'kupujaca@example.com', numerZamowienia: 'SK 1024' })
    const wynik = await ostemplujPdf(wejscie, tekst)
    expect(wejscie.equals(kopia)).toBe(true) // wejście nietknięte
    const s = await strony(wynik, 'Egzemplarz dla')
    expect(s).toHaveLength(6)
    s.forEach((x, i) => {
      expect(x.tekst).toContain(`Tresc strony ${i + 1}`)
      expect(x.tekst).toContain('kupujaca@example.com · zamówienie SK 1024')
      sprawdzPolozenie(x)
    })
  })

  it('polskie znaki w tekście przechodzą do warstwy tekstu', async () => {
    const wynik = await ostemplujPdf(await pdfTestowy([{ rozmiar: [595, 842] }, { rozmiar: [300, 300] }]), tekstZnaku({ email: 'zażółć.gęślą@jaźń.pl', numerZamowienia: 'ŁĘ 5' }))
    for (const x of await strony(wynik, 'Egzemplarz')) expect(x.tekst).toContain('Egzemplarz dla: zażółć.gęślą@jaźń.pl · zamówienie ŁĘ 5')
  })

  it('znaki spoza czcionki nie psują stopki (zamiana jak w wydrukach)', async () => {
    const wynik = await ostemplujPdf(await pdfTestowy([{ rozmiar: [595, 842] }]), 'Egzemplarz dla: 用户@example.com · zamówienie 9')
    const [x] = await strony(wynik, 'Egzemplarz')
    expect(x!.tekst).toContain('Egzemplarz dla: ?@example.com · zamówienie 9')
  })

  it('długi adres: skrócony z wielokropkiem i w całości na stronie (także na wąskiej obróconej)', async () => {
    const dlugi = `${'bardzo.dlugi.adres.'.repeat(12)}koniec@example.com`
    const wynik = await ostemplujPdf(await pdfTestowy([{ rozmiar: [200, 300] }, { rozmiar: [400, 150], obrot: 90 }]), tekstZnaku({ email: dlugi, numerZamowienia: '1' }))
    const s = await strony(wynik, 'Egzemplarz')
    for (const x of s) {
      expect(x.tekst).toContain('…')
      expect(x.tekst).not.toContain('koniec@example.com')
      // skracany jest sam adres: numer zamówienia zostaje w stopce
      expect(x.tekst).toMatch(/… · zamówienie 1/)
      expect(x.tekst).toContain('Egzemplarz dla: bard')
      sprawdzPolozenie(x)
    }
  })

  it('strona tak wąska, że nie mieści się ani jeden znak treści = błąd „uszkodzony” (nie sam wielokropek, nie plik bez znaku)', async () => {
    // 27 pt: po marginesach zostaje 7 pt, czyli sam wielokropek; 15 pt: nic
    for (const szer of [27, 15]) {
      await expect(ostemplujPdf(await pdfTestowy([{ rozmiar: [szer, 300] }]), tekstZnaku({ email: 'a@example.com', numerZamowienia: '1' }))).rejects.toMatchObject({ powod: 'uszkodzony' })
    }
  })

  it('jedna strona za wąska, reszta normalna: stopka na normalnych, plik oznaczony', async () => {
    const wynik = await ostemplujPdf(await pdfTestowy([{ rozmiar: [15, 300] }, { rozmiar: [300, 300] }]), 'Zamówienie 5')
    const s = await strony(wynik, 'Zamówienie 5')
    expect(s[0]!.stopka).toBeNull()
    sprawdzPolozenie(s[1]!)
  })

  it('tablica /Contents z kilkoma strumieniami: treść zostaje, jedna stopka', async () => {
    const d = await PDFDocument.create()
    const f = await d.embedFont(StandardFonts.Helvetica)
    const p = d.addPage([300, 400])
    p.drawText('Tresc pierwsza', { x: 20, y: 300, size: 12, font: f })
    p.drawText('Tresc druga', { x: 20, y: 200, size: 12, font: f })
    p.node.set(PDFName.Contents, d.context.obj([...(p.node.Contents() as PDFArray).asArray(), d.context.register(d.context.contentStream([]))]))
    const [x] = await strony(await ostemplujPdf(Buffer.from(await d.save()), 'Zamówienie 7'), 'Zamówienie 7')
    expect(x!.tekst).toContain('Tresc pierwsza')
    expect(x!.tekst).toContain('Tresc druga')
    expect(x!.tekst.split('Zamówienie 7')).toHaveLength(2)
    sprawdzPolozenie(x!)
  })

  it('dwie strony ze wspólną pośrednią tablicą /Contents: każda ma dokładnie jedną stopkę', async () => {
    const d = await PDFDocument.load(await pdfTestowy([{ rozmiar: [300, 400] }, { rozmiar: [300, 400] }, { rozmiar: [500, 400] }]))
    const [a, b, c] = d.getPages()
    const wspolna = d.context.register(a!.node.Contents() as PDFArray)
    for (const s of [a!, b!, c!]) s.node.set(PDFName.Contents, wspolna)
    const s = await strony(await ostemplujPdf(Buffer.from(await d.save()), 'Zamówienie 8'), 'Zamówienie 8')
    for (const x of s) {
      expect(x.tekst).toContain('Tresc strony 1')
      expect(x.tekst.split('Zamówienie 8')).toHaveLength(2)
      sprawdzPolozenie(x)
    }
  })

  it('strona bez /Resources i pusta strona bez /Contents dostają stopkę', async () => {
    const d = await PDFDocument.create()
    const bezZasobow = d.addPage([300, 300])
    bezZasobow.node.delete(PDFName.of('Resources'))
    const pusta = d.addPage([300, 300])
    const wejscie = Buffer.from(await d.save())
    expect(pusta.node.Contents()).toBeUndefined()
    for (const x of await strony(await ostemplujPdf(wejscie, 'Zamówienie 9'), 'Zamówienie 9')) sprawdzPolozenie(x)
  })

  it('odwrócony CropBox (rogi w odwrotnej kolejności) i CropBox wystający poza MediaBox: stopka w widocznym obszarze', async () => {
    const d = await PDFDocument.create()
    const odwrocony = d.addPage([600, 800])
    odwrocony.node.set(PDFName.of('CropBox'), d.context.obj([400, 550, 100, 150]))
    const wystajacy = d.addPage([300, 300])
    wystajacy.node.set(PDFName.of('CropBox'), d.context.obj([-100, -100, 400, 400]))
    const s = await strony(await ostemplujPdf(Buffer.from(await d.save()), 'Zamówienie 10'), 'Zamówienie 10')
    expect(s[0]!.widok).toEqual({ szerokosc: 300, wysokosc: 400 })
    expect(s[1]!.widok).toEqual({ szerokosc: 300, wysokosc: 300 })
    for (const x of s) sprawdzPolozenie(x)
  })

  it('zaszyfrowany PDF = błąd „zaszyfrowany” (bez obchodzenia szyfrowania)', async () => {
    const d = await PDFDocument.create()
    d.addPage([200, 200])
    d.context.trailerInfo.Encrypt = d.context.obj({ Filter: 'Standard', V: 1, R: 2, P: -4, O: PDFHexString.of('00'.repeat(32)), U: PDFHexString.of('00'.repeat(32)) })
    const zaszyfrowany = Buffer.from(await d.save())
    await expect(ostemplujPdf(zaszyfrowany, 'x')).rejects.toMatchObject({ name: 'BladZnaku', powod: 'zaszyfrowany' })
  })

  it('uszkodzony albo obcięty PDF = błąd „uszkodzony”', async () => {
    await expect(ostemplujPdf(Buffer.from('%PDF-1.7\nto nie jest dokument\n%%EOF'), 'x')).rejects.toMatchObject({ powod: 'uszkodzony' })
    const caly = await pdfTestowy([{ rozmiar: [200, 200] }, { rozmiar: [200, 200] }])
    await expect(ostemplujPdf(caly.subarray(0, Math.floor(caly.length / 3)), 'x')).rejects.toBeInstanceOf(BladZnaku)
  })

  it('PDF bez stron = błąd „bez-stron”', async () => {
    // pdf-lib przy zapisie dokłada pustą stronę dokumentowi bez stron, chyba że mu tego zabronić
    const pusty = Buffer.from(await (await PDFDocument.create()).save({ addDefaultPage: false }))
    await expect(ostemplujPdf(pusty, 'x')).rejects.toMatchObject({ powod: 'bez-stron' })
  })

  it('strona zostawia zmieniony stan grafiki (q i macierz bez Q): stopka i tak na dole w skali 1', async () => {
    const d = await PDFDocument.create()
    const p = d.addPage([400, 600])
    p.pushOperators(pushGraphicsState(), concatTransformationMatrix(2, 0, 0, 2, 50, 300))
    const wynik = await ostemplujPdf(Buffer.from(await d.save()), 'Zamówienie 42')
    const [x] = await strony(wynik, 'Zamówienie 42')
    sprawdzPolozenie(x!)
  })

  it('liczbaObiektow: największe /Size z trailerów; tablica /Size w funkcji się nie liczy; brak trailera = null', async () => {
    const pdf = await pdfTestowy([{ rozmiar: [200, 200] }, { rozmiar: [200, 200] }])
    const n = liczbaObiektow(pdf)
    expect(n).toBeGreaterThan(3)
    expect(liczbaObiektow(Buffer.concat([pdf, Buffer.from('\n<< /Size [ 4 4 ] >>\ntrailer\n<< /Size 70000 /Root 1 0 R >>\n')]))).toBe(70000)
    expect(liczbaObiektow(Buffer.from('%PDF-1.7\n<< /Size [ 2 ] >>'))).toBeNull()
  })

  it('liczbaObiektow: /Size ponad 10 cyfr i ponad bezpieczny zakres liczby = ponad każdy limit', () => {
    expect(liczbaObiektow(Buffer.from('trailer\n<< /Size 12345678901 >>'))).toBe(12345678901)
    expect(liczbaObiektow(Buffer.from(`trailer\n<< /Size ${'9'.repeat(80)} >>`))).toBe(Infinity)
  })

  it('/Size ponad 10 cyfr = „za-duzy”; brak /Size = „uszkodzony” przed parsowaniem', async () => {
    const pdf = await pdfTestowy([{ rozmiar: [200, 200] }])
    await expect(ostemplujPdf(Buffer.concat([pdf, Buffer.from('\ntrailer\n<< /Size 10000000000 >>\n')]), 'x')).rejects.toMatchObject({ powod: 'za-duzy' })
    // ta sama długość nazwy: tablica xref zostaje poprawna, a parser i tak wczytałby plik bez /Size
    const bezSize = Buffer.from(pdf.toString('latin1').replaceAll('/Size', '/Sxze'), 'latin1')
    expect(liczbaObiektow(bezSize)).toBeNull()
    await expect(ostemplujPdf(bezSize, 'x')).rejects.toMatchObject({ powod: 'uszkodzony' })
  })

  it('zaniżone /Size przy liczbie obiektów ponad limit = „za-duzy” po wczytaniu', async () => {
    const d = await PDFDocument.create()
    d.addPage([200, 200])
    for (let i = 0; i <= ZNAK_MAX_OBIEKTOW; i++) d.context.register(d.context.obj([i]))
    const tekst = Buffer.from(await d.save({ useObjectStreams: false })).toString('latin1')
    // /Size 5 z dopełnieniem spacjami: przesunięcia w tablicy xref się nie zmieniają
    const zanizony = Buffer.from(tekst.replace(/\/Size (\d+)/g, (_, n: string) => `/Size ${'5'.padEnd(n.length)}`), 'latin1')
    expect(liczbaObiektow(zanizony)).toBe(5)
    await expect(ostemplujPdf(zanizony, 'x')).rejects.toMatchObject({ powod: 'za-duzy' })
    // ponad 10 tys. obiektów: zapis i wczytanie trwają kilka sekund
  }, 60_000)

  it('PDF z liczbą obiektów ponad limit = „za-duzy” bez parsowania', async () => {
    const pdf = await pdfTestowy([{ rozmiar: [200, 200] }])
    const naduzy = Buffer.concat([pdf, Buffer.from(`\ntrailer\n<< /Size ${ZNAK_MAX_OBIEKTOW + 1} >>\n`)])
    await expect(ostemplujPdf(naduzy, 'x')).rejects.toMatchObject({ powod: 'za-duzy' })
  })

  it('plik ponad limit = błąd „za-duzy” bez parsowania', async () => {
    const duzy = Buffer.alloc(ZNAK_MAX_BAJTOW + 1)
    Buffer.from('%PDF-1.7').copy(duzy)
    await expect(ostemplujPdf(duzy, 'x')).rejects.toMatchObject({ powod: 'za-duzy' })
  })
})
