// Etykieta kolorowa: cały tekst wejścia trafia do PDF, gdy nie ma przycięcia (kilka wymiarów i długości),
// pigułka nigdy nie jest łamana, uszkodzony PNG i JPG = odmowa (`bladObrazu`) bez wyjątku, JPG jako logo i tło,
// znak bez glifu z numerem pozycji, przycięcie z „…”, etykieta 100 × 150 mm, siatka wielkości i kolory kroków.
import sharp from 'sharp'
import zlib from 'node:zlib'
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs'
import { describe, expect, it } from 'vitest'
import {
  etykietaKolorowa,
  krokiPrzygotowania,
  MAX_ROZMIAR_KOLOROWY_PT,
  MIN_ROZMIAR_KOLOROWY_PT,
  ROZMIAR_WZORU_PT,
  rozmiaryKolorowe,
  type EtykietaKolorowaDane,
  type WygladKolorowy,
} from './etykieta-kolorowa'
import { pngTestowy } from './przyklady/dane'

async function czytaj(pdf: Buffer): Promise<{ strony: number; elementy: string[]; tekst: string; wymiar: [number, number] }> {
  const zadanie = getDocument({ data: new Uint8Array(pdf), useSystemFonts: false })
  const dok = await zadanie.promise
  const strona = await dok.getPage(1)
  const [, , sz, wy] = strona.view
  const elementy: string[] = []
  for (let i = 1; i <= dok.numPages; i++) {
    const t = await (await dok.getPage(i)).getTextContent()
    for (const x of t.items) if ('str' in x && x.str.trim()) elementy.push(x.str)
  }
  const strony = dok.numPages
  await zadanie.destroy()
  return { strony, elementy, tekst: ujednolic(elementy.join(' ')), wymiar: [sz!, wy!] }
}

const ujednolic = (s: string) => s.replace(/\s+/g, ' ').trim()
const MM = 72 / 25.4

/**
 * Tekst z PDF porównany z wejściem. Napis nad tytułem ma odstęp liter, więc pdf.js wstawia spacje między literami:
 * jego litery porównujemy bez spacji, resztę po ujednoliceniu białych znaków.
 */
function zgodnyZWejsciem(tekstPdf: string, d: EtykietaKolorowaDane): { napis: string; reszta: string; oczekiwanaReszta: string } {
  const napis = ujednolic(d.napisNadTytulem ?? '').toLocaleUpperCase('pl')
  const litery = napis.replace(/\s+/g, '')
  let j = 0
  let zebrane = ''
  while (zebrane.length < litery.length && j < tekstPdf.length) {
    if (!/\s/.test(tekstPdf[j]!)) zebrane += tekstPdf[j]
    j++
  }
  const oczekiwane = oczekiwanyTekst(d)
  return { napis: zebrane, reszta: ujednolic(tekstPdf.slice(j)), oczekiwanaReszta: ujednolic(oczekiwane.slice(napis.length)) }
}

/**
 * Tekst wejścia w kolejności rysowania: napis (wersaliki), tytuł, pozycje („nazwa:” skład pigułka), stopka (data, „·”,
 * akapity stopki), na końcu ramka (nagłówek kroków, numer i tekst każdego kroku albo akapity przygotowania).
 */
function oczekiwanyTekst(d: EtykietaKolorowaDane): string {
  const cz: string[] = []
  if (d.napisNadTytulem) cz.push(d.napisNadTytulem.toLocaleUpperCase('pl'))
  cz.push(d.tytul)
  for (const p of d.pozycje) {
    cz.push(p.sklad ? `${p.nazwa}:` : p.nazwa)
    if (p.sklad) cz.push(p.sklad)
    if (p.temperatura) cz.push(p.temperatura)
  }
  const pierwsza: string[] = []
  if (d.data) pierwsza.push(`${d.podpisDaty}: ${d.data}`)
  if (d.masa) pierwsza.push(`Masa netto: ${d.masa}`)
  if (d.numerPartii) pierwsza.push(`Partia: ${d.numerPartii}`)
  const stopka = (d.stopka ?? '').split('\n').map(ujednolic).filter(Boolean)
  if (stopka.length) pierwsza.push(stopka[0]!)
  cz.push(pierwsza.join(' · '), ...stopka.slice(1))
  const kroki = krokiPrzygotowania(d.przygotowanie)
  if (kroki) {
    cz.push(...kroki.naglowek)
    for (const k of kroki.kroki) cz.push(k.numer, k.tekst)
  } else if (d.przygotowanie) cz.push(d.przygotowanie)
  return ujednolic(cz.join(' '))
}

const POZYCJE = [
  { nazwa: 'Produkt żółty', kolor: '#F3D95A', sklad: 'składnik 1, składnik 2, owoc kandyzowany, owoc suszony, kwiat, trawa cytrynowa, aromat, barwnik spożywczy', temperatura: '80°C' },
  { nazwa: 'Produkt niebieski', kolor: '#8FC3EC', sklad: 'składnik 1, składnik 3, składnik 4, owoc liofilizowany, kwiat słonecznika, aromat, barwnik spożywczy', temperatura: '80°C' },
  { nazwa: 'Produkt różowy', kolor: '#F0A3BE', sklad: 'składnik 1, składnik 5, płatki kwiatu, nagietek, aromat, barwnik spożywczy', temperatura: '95°C' },
  { nazwa: 'Produkt przezroczysty', kolor: '#FFFFFF', sklad: 'składnik 1, składnik 6, owoc kandyzowany, jabłko suszone, ślaz, płatki róży, nagietek, bławatek, aromat', temperatura: '95°C' },
]
const WZOR: EtykietaKolorowaDane = {
  tytul: 'Zestaw 4 produktów',
  napisNadTytulem: 'W tym pudełku',
  pozycje: POZYCJE,
  przygotowanie: '1. włóż do zamrażalnika na 10 min\n2. wrzuć do szklanego czajnika z 450 ml wody (temperatura przy produkcie)\n3. zaparzaj ok. 5 minut, zamieszaj i gotowe',
  data: '06.2027',
  podpisDaty: 'Data ważności',
  stopka: 'Data ważności jest numerem partii. · Wyprodukowano w Polsce. Przechowywać w suchym i chłodnym miejscu.\nFirma Testowa Sp. z o.o., ul. Przykładowa 1, 00-000 Miasto · przyklad.pl',
}
const AKCENT: WygladKolorowy = { kolorAkcentu: '#BFD15C', wolneMiejsceZPrawejMm: 13 }

async function pngPoprawny(w: number, h: number): Promise<Buffer> {
  return sharp({ create: { width: w, height: h, channels: 4, background: { r: 120, g: 180, b: 90, alpha: 1 } } }).png().toBuffer()
}
async function jpgPoprawny(w: number, h: number): Promise<Buffer> {
  return sharp({ create: { width: w, height: h, channels: 3, background: { r: 250, g: 245, b: 230 } } }).jpeg({ quality: 80 }).toBuffer()
}

describe('etykieta kolorowa: tekst z PDF = wejście (bez przycięcia)', () => {
  const przypadki: { nazwa: string; dane: EtykietaKolorowaDane; w: number; h: number; wyglad?: WygladKolorowy }[] = [
    { nazwa: 'wzór 76 × 51', dane: WZOR, w: 76, h: 51, wyglad: AKCENT },
    { nazwa: 'wzór 58 × 43', dane: WZOR, w: 58, h: 43, wyglad: AKCENT },
    { nazwa: 'wzór 100 × 150', dane: WZOR, w: 100, h: 150, wyglad: AKCENT },
    { nazwa: 'jedna pozycja 76 × 51', dane: { ...WZOR, tytul: 'Produkt żółty', napisNadTytulem: 'Produkt testowy', pozycje: [POZYCJE[0]!] }, w: 76, h: 51, wyglad: AKCENT },
    { nazwa: 'sześć pozycji 76 × 51', dane: { ...WZOR, pozycje: [...POZYCJE, { ...POZYCJE[0]!, nazwa: 'Produkt piąty' }, { ...POZYCJE[2]!, nazwa: 'Produkt szósty' }] }, w: 76, h: 51 },
    {
      nazwa: 'przygotowanie akapitami, masa i partia, bez kolorów 58 × 43',
      dane: {
        ...WZOR,
        pozycje: POZYCJE.slice(0, 2).map((p) => ({ ...p, kolor: null })),
        przygotowanie: 'Zalej wrzątkiem i odczekaj chwilę.\nPodawaj od razu.',
        masa: '50 g',
        numerPartii: 'P-12',
      },
      w: 58,
      h: 43,
    },
    { nazwa: 'krótka treść 40 × 40', dane: { ...WZOR, napisNadTytulem: null, pozycje: [{ nazwa: 'Produkt A', sklad: 'składnik 1, składnik 2', temperatura: '90°C' }], przygotowanie: '1. zalej\n2. odczekaj', stopka: 'Wyprodukowano w Polsce.' }, w: 40, h: 40 },
  ]
  for (const p of przypadki) {
    it(p.nazwa, async () => {
      const r = await etykietaKolorowa(p.dane, { szerokoscMm: p.w, wysokoscMm: p.h, wyglad: p.wyglad })
      expect(r.przycieto).toBe(false)
      expect(r.bladObrazu).toBeNull()
      const pdf = await czytaj(r.pdf)
      expect(pdf.strony).toBe(1)
      expect(pdf.wymiar[0]).toBeCloseTo(p.w * MM, 1)
      expect(pdf.wymiar[1]).toBeCloseTo(p.h * MM, 1)
      const z = zgodnyZWejsciem(pdf.tekst, p.dane)
      expect(z.napis).toBe((p.dane.napisNadTytulem ?? '').toLocaleUpperCase('pl').replace(/\s+/g, ''))
      expect(z.reszta).toBe(z.oczekiwanaReszta)
      expect(pdf.tekst).not.toContain('…')
    })
  }

  it('wzór 76 × 51 przy 4,95 pt; jedna pozycja rośnie ponad 4,95 pt; 100 × 150 większa niż 76 × 51', async () => {
    const wzor = await etykietaKolorowa(WZOR, { szerokoscMm: 76, wysokoscMm: 51, wyglad: AKCENT })
    expect(wzor.rozmiarPt).toBe(ROZMIAR_WZORU_PT)
    const jedna = await etykietaKolorowa({ ...WZOR, pozycje: [POZYCJE[0]!] }, { szerokoscMm: 76, wysokoscMm: 51, wyglad: AKCENT })
    expect(jedna.rozmiarPt).toBeGreaterThan(ROZMIAR_WZORU_PT)
    expect(jedna.rozmiarPt).toBeLessThanOrEqual(MAX_ROZMIAR_KOLOROWY_PT)
    const duza = await etykietaKolorowa(WZOR, { szerokoscMm: 100, wysokoscMm: 150, wyglad: AKCENT })
    expect(duza.rozmiarPt).toBeGreaterThan(ROZMIAR_WZORU_PT)
    expect(duza.wysokoscXMm).toBeGreaterThan(0.9)
    expect(duza.ostrzezenia).toEqual([])
  })
})

describe('etykieta kolorowa: pigułka', () => {
  it('tekst pigułki (ze spacjami) zawsze jednym elementem w jednej linii, na różnych szerokościach', async () => {
    const temp = '80 – 95 °C'
    for (const w of [40, 46, 52, 58, 64, 70, 76, 90]) {
      const dane: EtykietaKolorowaDane = { ...WZOR, pozycje: POZYCJE.map((p) => ({ ...p, temperatura: temp })) }
      const r = await etykietaKolorowa(dane, { szerokoscMm: w, wysokoscMm: 60, wyglad: AKCENT })
      const pdf = await czytaj(r.pdf)
      const pigulki = pdf.elementy.filter((e) => e.includes('°C'))
      expect(pigulki.length, `${w} mm`).toBe(r.przycieto ? pigulki.length : POZYCJE.length)
      for (const e of pigulki) expect(e, `${w} mm`).toBe(temp)
    }
  })
})

describe('etykieta kolorowa: obrazy', () => {
  it('uszkodzony PNG albo JPG jako logo albo tło = bladObrazu, PDF powstaje, bez wyjątku i bez błędu w tle', async () => {
    const zepsutyPng = pngTestowy({ szerokosc: 28, wysokosc: 28, typKoloru: 6, idat: Buffer.from('to nie jest deflate') })
    const zlyFiltr = pngTestowy({
      szerokosc: 4,
      wysokosc: 3,
      typKoloru: 6,
      idat: zlib.deflateSync(Buffer.concat(Array.from({ length: 3 }, () => Buffer.from([7, ...new Array<number>(16).fill(200)])))),
    })
    const jpg = await jpgPoprawny(40, 20)
    const ucietyJpg = jpg.subarray(0, 40)
    const smieciJpg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0])
    for (const [nazwa, zly] of [
      ['PNG z IDAT bez deflate', zepsutyPng],
      ['PNG ze złym filtrem', zlyFiltr],
      ['JPG ucięty', ucietyJpg],
      ['JPG same znaczniki', smieciJpg],
      ['pusty plik', Buffer.alloc(0)],
      ['WEBP', Buffer.from('RIFF....WEBPVP8 ')],
    ] as const) {
      for (const pole of ['logo', 'tlo'] as const) {
        const r = await etykietaKolorowa(WZOR, { szerokoscMm: 76, wysokoscMm: 51, wyglad: { ...AKCENT, [pole]: zly } })
        expect(r.bladObrazu, `${nazwa} jako ${pole}`).toMatch(pole === 'logo' ? /^Logo: / : /^Tło: /)
        expect(r.ostrzezenia.join(' ')).not.toMatch(/Logo:|Tło:/)
        expect((await czytaj(r.pdf)).strony).toBe(1)
      }
    }
    // Asynchroniczny inflate z png-js (gdyby ruszył) zdążyłby rzucić w tle.
    await new Promise((r) => setTimeout(r, 50))
  })

  it('oba obrazy uszkodzone: jeden komunikat z obydwoma', async () => {
    const r = await etykietaKolorowa(WZOR, { szerokoscMm: 76, wysokoscMm: 51, wyglad: { ...AKCENT, logo: Buffer.from('x'), tlo: Buffer.from('y') } })
    expect(r.bladObrazu).toMatch(/^Logo: .*Tło: /)
  })

  it('JPG jako tło i logo, PNG jako logo: bez błędu, obrazy w PDF', async () => {
    const jpgTlo = await jpgPoprawny(300, 200)
    const jpgLogo = await jpgPoprawny(120, 60)
    const r = await etykietaKolorowa(WZOR, { szerokoscMm: 76, wysokoscMm: 51, wyglad: { ...AKCENT, logo: jpgLogo, tlo: jpgTlo } })
    expect(r.bladObrazu).toBeNull()
    expect(r.pdf.toString('latin1').match(/\/DCTDecode/g)?.length).toBe(2)
    const png = await etykietaKolorowa(WZOR, { szerokoscMm: 76, wysokoscMm: 51, wyglad: { ...AKCENT, logo: await pngPoprawny(120, 60) } })
    expect(png.bladObrazu).toBeNull()
    expect(png.pdf.toString('latin1')).toContain('/Subtype /Image')
    // z obrazami cały tekst dalej jest w PDF
    const z = zgodnyZWejsciem((await czytaj(r.pdf)).tekst, WZOR)
    expect(z.reszta).toBe(z.oczekiwanaReszta)
  })
})

describe('etykieta kolorowa: błędy treści i przycięcie', () => {
  it('β w składzie trzeciej pozycji: bezGlifu z polem i numerem pozycji (od 0)', async () => {
    const dane = { ...WZOR, pozycje: POZYCJE.map((p, i) => (i === 2 ? { ...p, sklad: `${p.sklad}, β-karoten` } : p)) }
    const r = await etykietaKolorowa(dane, { szerokoscMm: 76, wysokoscMm: 51, wyglad: AKCENT })
    expect(r.bezGlifu).toEqual([{ pole: 'sklad', znak: 'β', pozycja: 2 }])
    const tytul = await etykietaKolorowa({ ...WZOR, tytul: 'Zestaw β' }, { szerokoscMm: 76, wysokoscMm: 51 })
    expect(tytul.bezGlifu).toEqual([{ pole: 'tytul', znak: 'β' }])
  })

  it('za długi skład: przycięcie, najmniejsza czcionka, „…”, jedna strona, data i stopka na etykiecie', async () => {
    const dane = { ...WZOR, pozycje: POZYCJE.map((p) => ({ ...p, sklad: `${p.sklad}, ${'składnik długi, '.repeat(30)}koniec` })) }
    for (const [w, h] of [
      [76, 51],
      [40, 40],
    ] as const) {
      const r = await etykietaKolorowa(dane, { szerokoscMm: w, wysokoscMm: h, wyglad: AKCENT })
      expect(r.przycieto).toBe(true)
      expect(r.rozmiarPt).toBe(MIN_ROZMIAR_KOLOROWY_PT)
      const pdf = await czytaj(r.pdf)
      expect(pdf.strony).toBe(1)
      expect(pdf.tekst).toContain('…')
      // ucięty koniec listy: nie wszystkie cztery składy dochodzą do „koniec”
      expect(pdf.tekst.split('koniec').length - 1).toBeLessThan(POZYCJE.length)
      expect(pdf.tekst).toContain('Data ważności: 06.2027')
      expect(pdf.tekst).toContain('Firma Testowa')
    }
  })

  it('tytuł nie mieści się obok wolnego pola (72 mm na 76 mm) = przycieto i ostrzeżenie, nawet przy krótkiej treści (przegląd r1, W3)', async () => {
    const dane = { ...WZOR, pozycje: POZYCJE.slice(0, 1), przygotowanie: null }
    for (const wolne of [72, 74]) {
      const r = await etykietaKolorowa(dane, { szerokoscMm: 76, wysokoscMm: 51, wyglad: { ...AKCENT, wolneMiejsceZPrawejMm: wolne } })
      expect(r.przycieto).toBe(true)
      expect(r.ostrzezenia.join(' ')).toContain('nie mieści się na szerokość')
    }
    const ok = await etykietaKolorowa(dane, { szerokoscMm: 76, wysokoscMm: 51, wyglad: AKCENT })
    expect(ok.przycieto).toBe(false)
  })

  it('pigułka szersza niż linia = przycieto i ostrzeżenie (przegląd r1, W3)', async () => {
    const dane = { ...WZOR, pozycje: [{ ...POZYCJE[0]!, temperatura: 'temperatura bardzo długa '.repeat(4).trim() }], przygotowanie: null }
    const r = await etykietaKolorowa(dane, { szerokoscMm: 30, wysokoscMm: 40, wyglad: { kolorAkcentu: '#BFD15C' } })
    expect(r.przycieto).toBe(true)
    expect(r.ostrzezenia.join(' ')).toContain('nie mieści się na szerokość')
  })

  it('za mały wymiar = wyjątek', async () => {
    await expect(etykietaKolorowa(WZOR, { szerokoscMm: 19, wysokoscMm: 40 })).rejects.toThrow()
  })
})

describe('etykieta kolorowa: wielkości i kolory', () => {
  it('siatka wielkości zakotwiczona w 4,95 pt, malejąca, z minimum na końcu', () => {
    const r = rozmiaryKolorowe(MAX_ROZMIAR_KOLOROWY_PT)
    expect(r[0]).toBe(6.95)
    expect(r).toContain(ROZMIAR_WZORU_PT)
    expect(r.at(-1)).toBe(MIN_ROZMIAR_KOLOROWY_PT)
    for (let i = 1; i < r.length; i++) expect(r[i]!).toBeLessThan(r[i - 1]!)
    expect(rozmiaryKolorowe(ROZMIAR_WZORU_PT)[0]).toBe(ROZMIAR_WZORU_PT)
  })

  it('kolory kroków: bez opcji z odcieni akcentu (inne niż stałe pastele), podane = w PDF, zły kolor = ostrzeżenie', async () => {
    const pastele = ['#FBD2A8', '#FCF3A4', '#CFE8FA', '#E1D9ED']
    const o = { szerokoscMm: 76, wysokoscMm: 51, utworzono: new Date('2026-12-15T12:00:00Z') }
    const bez = await etykietaKolorowa(WZOR, { ...o, wyglad: AKCENT })
    const z = await etykietaKolorowa(WZOR, { ...o, wyglad: { ...AKCENT, koloryKrokow: pastele } })
    expect(bez.pdf.equals(z.pdf)).toBe(false)
    expect(z.ostrzezenia.join(' ')).not.toContain('Kolor kroku')
    const zly = await etykietaKolorowa(WZOR, { ...o, wyglad: { ...AKCENT, koloryKrokow: ['#FBD2A8', 'czerwony'] } })
    expect(zly.ostrzezenia.join(' ')).toContain('Kolor kroku: „czerwony”')
    expect(zly.pdf.equals(bez.pdf)).toBe(true)
    const za = await etykietaKolorowa(WZOR, { ...o, wyglad: { ...AKCENT, koloryKrokow: [...pastele, '#000000'] } })
    expect(za.ostrzezenia.join(' ')).toContain('Kolory kroków: najwyżej 4')
    expect(za.pdf.equals(z.pdf)).toBe(true)
  })
})
