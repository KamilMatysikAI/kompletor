// Etykieta z szablonu: treść objętości prawdziwych etykiet mieści się na 58 × 43 i 40 × 40 mm bez przycięcia
// (jedna strona, cały tekst w PDF), za długi skład = sygnał przycięcia, pogrubiony początek akapitu do dwukropka.
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs'
import { describe, expect, it } from 'vitest'
import { akapity, etykietaZSzablonu, MIN_ROZMIAR_PT, podzielAkapit, type EtykietaSzablonuDane } from './etykieta-szablon'

interface Element {
  str: string
  font: string
}

async function czytaj(pdf: Buffer): Promise<{ strony: number; elementy: Element[]; tekst: string; wymiar: [number, number] }> {
  const zadanie = getDocument({ data: new Uint8Array(pdf), useSystemFonts: false })
  const dok = await zadanie.promise
  const elementy: Element[] = []
  const strona = await dok.getPage(1)
  const [, , sz, wy] = strona.view
  for (let i = 1; i <= dok.numPages; i++) {
    const t = await (await dok.getPage(i)).getTextContent()
    for (const x of t.items) if ('str' in x && x.str.trim()) elementy.push({ str: x.str, font: x.fontName })
  }
  const strony = dok.numPages
  await zadanie.destroy()
  return { strony, elementy, tekst: elementy.map((e) => e.str).join(' ').replace(/\s+/g, ' '), wymiar: [sz!, wy!] }
}

const bezSpacji = (s: string) => s.replace(/\s+/g, '')

const SKLAD_1 =
  'Składniki: składnik 1, składnik 2, składnik 3 kandyzowany, składnik 4 kandyzowany, składnik 5, składnik 6, aromat, barwnik spożywczy, składnik 7 suszony, składnik 8 liofilizowany, składnik 9, składnik 10'
const PRZYGOTOWANIE_3 =
  'Sposób przygotowania:\n1. włóż do zamrażalnika na 10 min.\n2. wrzuć do szklanego czajnika z ok. 400 ml gorącej wody\n3. zaparzaj przez ok. 5 minut, zamieszaj i gotowe'
const STOPKA_4 = 'Data ważności jest numerem partii.\nProdukt przechowywać w suchym i chłodnym miejscu.\nWyprodukowano w Polsce.\nFirma Testowa, ul. Przykładowa 1, 00-000 Miasto'

const zestaw: EtykietaSzablonuDane = {
  tytul: 'Zestaw produktów A',
  sklad: [
    'Składniki części 1: składnik 1, składnik 2, składnik 3, składnik 4, składnik 5, aromat, barwnik',
    'Składniki części 2: składnik 1, składnik 2, składnik 6, składnik 7 liofilizowany, składnik 8, aromat, barwnik',
    'Składniki części 3: składnik 1, składnik 9, składnik 10, składnik 11, składnik 12, liść składnika, aromat, barwnik',
    'Składniki części 4: składnik 1, składnik 13, składnik 14, składnik 15, składnik 16, aromat, barwnik',
    'Temperatura zaparzania: 95°C (części 1 i 2), 80°C (części 3 i 4)',
  ].join('\n'),
  przygotowanie: PRZYGOTOWANIE_3,
  data: '04.2027',
  podpisDaty: 'Data ważności',
  stopka: 'Wyprodukowano w Polsce.',
}

describe('podział akapitu na pogrubiony początek', () => {
  it('do pierwszego dwukropka włącznie, gdy dwukropek w pierwszych 40 znakach', () => {
    expect(podzielAkapit('Składniki: składnik 1, składnik 2')).toEqual({ pogrubione: 'Składniki:', zwykle: ' składnik 1, składnik 2' })
    expect(podzielAkapit('Sposób przygotowania:')).toEqual({ pogrubione: 'Sposób przygotowania:', zwykle: '' })
    expect(podzielAkapit('Temperatura: 80°C: ok')).toEqual({ pogrubione: 'Temperatura:', zwykle: ' 80°C: ok' })
  })

  it('bez dwukropka albo dwukropek dalej niż 40 znaków = całość zwykła', () => {
    expect(podzielAkapit('1. włóż do kubka')).toEqual({ pogrubione: '', zwykle: '1. włóż do kubka' })
    const dlugi = `${'a'.repeat(40)}: reszta`
    expect(podzielAkapit(dlugi)).toEqual({ pogrubione: '', zwykle: dlugi })
    expect(podzielAkapit(`${'a'.repeat(39)}: reszta`).pogrubione).toBe(`${'a'.repeat(39)}:`)
  })

  it('akapity: CRLF, puste linie i spacje na brzegach', () => {
    expect(akapity('a\r\n\r\n  b  c \n')).toEqual(['a', 'b c'])
    expect(akapity(null)).toEqual([])
  })
})

describe('etykieta z szablonu: mieszczenie się', () => {
  it('58 × 43 mm, jeden produkt: tytuł w dwóch liniach, skład, przygotowanie, data miesięczna, stopka; bez przycięcia', async () => {
    const dane: EtykietaSzablonuDane = { tytul: 'Produkt A\nwariant żółty', sklad: SKLAD_1, przygotowanie: PRZYGOTOWANIE_3, masa: '50 g', data: '04.2027', podpisDaty: 'Data ważności', stopka: STOPKA_4 }
    const r = await etykietaZSzablonu(dane, { szerokoscMm: 58, wysokoscMm: 43 })
    expect(r.przycieto).toBe(false)
    expect(r.rozmiarPt).toBeGreaterThanOrEqual(MIN_ROZMIAR_PT)
    const pdf = await czytaj(r.pdf)
    expect(pdf.strony).toBe(1)
    expect(pdf.wymiar[0]).toBeCloseTo((58 * 72) / 25.4, 1)
    const t = bezSpacji(pdf.tekst)
    for (const fragment of [dane.tytul, SKLAD_1, PRZYGOTOWANIE_3, 'Masa netto: 50 g', 'Data ważności: 04.2027', STOPKA_4]) expect(t).toContain(bezSpacji(fragment))
    expect(pdf.tekst).not.toContain('…')
  })

  it('58 × 43 mm, zestaw: 4 akapity składu + temperatura + 3 kroki; bez przycięcia', async () => {
    const r = await etykietaZSzablonu(zestaw, { szerokoscMm: 58, wysokoscMm: 43 })
    expect(r.przycieto).toBe(false)
    const pdf = await czytaj(r.pdf)
    expect(pdf.strony).toBe(1)
    const t = bezSpacji(pdf.tekst)
    for (const fragment of [zestaw.sklad!, zestaw.przygotowanie!, zestaw.stopka!, 'Data ważności: 04.2027']) expect(t).toContain(bezSpacji(fragment))
  })

  it('40 × 40 mm, mały produkt: skład, temperatura, 2 kroki, stopka z adresem; bez przycięcia', async () => {
    const dane: EtykietaSzablonuDane = {
      tytul: 'Produkt B',
      sklad: 'Składniki: składnik 1 zielony, składnik 2 liofilizowany, składnik 3, składnik 4, składnik 5, aromat, składnik 6',
      przygotowanie: 'Temperatura zaparzania: 85°C\n1. Włóż do kubka z gorącą wodą (250-400 ml)\n2. Zaparzaj ok. 2-3 min., zamieszaj i gotowe',
      data: '04.2027',
      podpisDaty: 'Data ważności',
      stopka: 'Data ważności jest numerem partii. Produkt przechowywać w suchym i chłodnym miejscu. Wyprodukowano w Polsce.\nFirma Testowa\nul. Przykładowa 1\n00-000 Miasto',
    }
    const r = await etykietaZSzablonu(dane, { szerokoscMm: 40, wysokoscMm: 40 })
    expect(r.przycieto).toBe(false)
    const pdf = await czytaj(r.pdf)
    expect(pdf.strony).toBe(1)
    const t = bezSpacji(pdf.tekst)
    for (const fragment of [dane.sklad!, dane.przygotowanie!, dane.stopka!, 'Data ważności: 04.2027']) expect(t).toContain(bezSpacji(fragment))
  })

  it('bardzo długi skład: sygnał przycięcia, jedna strona, data i stopka dalej na etykiecie, „…” na końcu treści', async () => {
    const dane: EtykietaSzablonuDane = { tytul: 'Produkt C', sklad: `Składniki: ${'składnik długi, '.repeat(120)}koniec`, data: '30.06.2027', podpisDaty: 'Najlepiej spożyć przed', stopka: 'Wyprodukowano w Polsce.' }
    const r = await etykietaZSzablonu(dane, { szerokoscMm: 40, wysokoscMm: 40 })
    expect(r.przycieto).toBe(true)
    expect(r.rozmiarPt).toBe(MIN_ROZMIAR_PT)
    const pdf = await czytaj(r.pdf)
    expect(pdf.strony).toBe(1)
    expect(pdf.tekst).toContain('…')
    expect(pdf.tekst).not.toContain('koniec')
    expect(bezSpacji(pdf.tekst)).toContain(bezSpacji('Najlepiej spożyć przed: 30.06.2027'))
    expect(pdf.tekst).toContain('Wyprodukowano w Polsce.')
  })

  it('pogrubienie: „Składniki:” i podpis daty innym fontem niż reszta akapitu', async () => {
    const r = await etykietaZSzablonu({ tytul: 'Produkt A', sklad: 'Składniki: składnik 1, składnik 2', data: '04.2027', podpisDaty: 'Data ważności' }, { szerokoscMm: 58, wysokoscMm: 43 })
    const { elementy } = await czytaj(r.pdf)
    const font = (s: string) => elementy.find((e) => e.str.trim() === s)?.font
    expect(font('Składniki:')).toBeDefined()
    expect(font('składnik 1, składnik 2')).toBeDefined()
    expect(font('Składniki:')).not.toBe(font('składnik 1, składnik 2'))
    expect(font('Data ważności:')).toBe(font('Składniki:'))
    expect(font('04.2027')).toBe(font('składnik 1, składnik 2'))
    expect(font('Produkt A')).toBe(font('Składniki:'))
  })

  it('za mały wymiar = wyjątek', async () => {
    await expect(etykietaZSzablonu({ tytul: 'X', data: '04.2027', podpisDaty: 'D' }, { szerokoscMm: 19, wysokoscMm: 40 })).rejects.toThrow()
  })
})

describe('poprawki po przeglądzie r1: znaki, dwukropki, łamanie słów, mała czcionka', () => {
  it('D1: dwukropek w liczbie, godzinie albo adresie nie dzieli akapitu', () => {
    expect(podzielAkapit('Rozcieńczyć 1:50 wodą')).toEqual({ pogrubione: '', zwykle: 'Rozcieńczyć 1:50 wodą' })
    expect(podzielAkapit('Otwarte do 12:30')).toEqual({ pogrubione: '', zwykle: 'Otwarte do 12:30' })
    expect(podzielAkapit('Strona https://przyklad.pl')).toEqual({ pogrubione: '', zwykle: 'Strona https://przyklad.pl' })
    expect(podzielAkapit('Proporcja: 1:50')).toEqual({ pogrubione: 'Proporcja:', zwykle: ' 1:50' })
  })

  it('D1 w PDF: „1:50” zostaje bez spacji; D2: podpis z dwukropkiem nie daje „::”', async () => {
    const r = await etykietaZSzablonu({ tytul: 'Produkt A', sklad: 'Rozcieńczyć 1:50 wodą', data: '04.2027', podpisDaty: 'Najlepiej spożyć przed końcem:' }, { szerokoscMm: 58, wysokoscMm: 43 })
    const { tekst } = await czytaj(r.pdf)
    expect(tekst).toContain('1:50')
    expect(tekst).not.toContain('1: 50')
    expect(tekst).not.toContain('::')
    expect(bezSpacji(tekst)).toContain(bezSpacji('Najlepiej spożyć przed końcem: 04.2027'))
  })

  it('W1: NFD i znaki zerowej szerokości normalizowane przed rysowaniem (bez „?”), bez zgłoszenia braku glifu', async () => {
    const nfd = 'żółte, śliwka'.normalize('NFD')
    const r = await etykietaZSzablonu({ tytul: 'zie\u200Blona\u2060', sklad: `Składniki: ${nfd}, mię\u00ADta\uFEFF`, data: '04.2027', podpisDaty: 'Data' }, { szerokoscMm: 58, wysokoscMm: 43 })
    expect(r.bezGlifu).toEqual([])
    const { tekst } = await czytaj(r.pdf)
    expect(tekst).not.toContain('?')
    expect(tekst).toContain('zielona')
    expect(tekst).toContain('żółte, śliwka')
    expect(tekst).toContain('mięta')
  })

  it('W1: znak spoza czcionki zgłoszony z polem (grecka litera, cyrylica); jawny zamiennik (™) nie jest błędem', async () => {
    const r = await etykietaZSzablonu(
      { tytul: 'Napój™', sklad: 'Składniki: β-karoten, α-tokoferol, β', przygotowanie: 'чай', data: '04.2027', podpisDaty: 'Data' },
      { szerokoscMm: 58, wysokoscMm: 43 },
    )
    expect(r.bezGlifu).toEqual([
      { pole: 'sklad', znak: 'β' },
      { pole: 'sklad', znak: 'α' },
      { pole: 'przygotowanie', znak: 'ч' },
      { pole: 'przygotowanie', znak: 'а' },
      { pole: 'przygotowanie', znak: 'й' },
    ])
  })

  it('S5: długie słowo w tytule nie jest dzielone, gdy wystarczy mniejszy tytuł (40 × 40 mm)', async () => {
    for (const tytul of ['KARMELIZOWANA', 'POMARAŃCZOWO-IMBIROWA']) {
      const r = await etykietaZSzablonu({ tytul, sklad: 'Składniki: cukier, woda', data: '04.2027', podpisDaty: 'Data' }, { szerokoscMm: 40, wysokoscMm: 40 })
      expect(r.ostrzezenia).toEqual([])
      const { elementy } = await czytaj(r.pdf)
      expect(elementy.some((e) => e.str.trim() === tytul)).toBe(true)
    }
  })

  it('S5: słowo dłuższe niż linia przy minimum: najpierw łamanie po łączniku (bez ostrzeżenia), potem po literach z ostrzeżeniem', async () => {
    const zLacznikiem = await etykietaZSzablonu(
      { tytul: 'X', sklad: `Składniki: ${'pomarańczowo-imbirowo-cytrynowo-'.repeat(3)}miętowa`, data: '04.2027', podpisDaty: 'Data' },
      { szerokoscMm: 20, wysokoscMm: 40 },
    )
    expect(zLacznikiem.przycieto).toBe(false)
    expect(zLacznikiem.ostrzezenia.filter((o) => o.startsWith('Słowo'))).toEqual([])
    const bezLacznika = await etykietaZSzablonu({ tytul: 'X', sklad: 'Składniki: konstantynopolitańczykowianeczka', data: '04.2027', podpisDaty: 'Data' }, { szerokoscMm: 20, wysokoscMm: 40 })
    expect(bezLacznika.przycieto).toBe(false)
    expect(bezLacznika.ostrzezenia).toContain('Słowo „konstantynopolitańczykowianeczka” podzielone w środku: zwiększ wymiar albo skróć tekst.')
    const { tekst } = await czytaj(bezLacznika.pdf)
    expect(bezSpacji(tekst)).toContain('konstantynopolitańczykowianeczka')
  })

  it('S4: wysokość „x” z metryki czcionki; poniżej 0,9 mm ostrzeżenie (etykieta powstaje), powyżej bez', async () => {
    const duza = await etykietaZSzablonu({ tytul: 'Produkt A', sklad: 'Składniki: cukier', data: '04.2027', podpisDaty: 'Data' }, { szerokoscMm: 58, wysokoscMm: 43 })
    expect(duza.wysokoscXMm).toBeGreaterThan(0.9)
    expect(duza.ostrzezenia).toEqual([])
    const mala = await etykietaZSzablonu({ tytul: 'Produkt B', sklad: SKLAD_1, przygotowanie: PRZYGOTOWANIE_3, data: '04.2027', podpisDaty: 'Data ważności', stopka: STOPKA_4 }, { szerokoscMm: 40, wysokoscMm: 40 })
    expect(mala.przycieto).toBe(false)
    expect(mala.wysokoscXMm).toBeLessThan(0.9)
    expect(mala.ostrzezenia[0]).toMatch(/^Mała czcionka \(0,\d\d mm\): zwiększ wymiar albo skróć tekst\.$/)
  })
})
