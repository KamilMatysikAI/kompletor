import { describe, expect, it } from 'vitest'
import { komunikatBezGlifu, MSG_DATA_MINELA, MSG_ZLA_DATA, MSG_ZLY_MIESIAC, nazwaPlikuZSzablonu, skrotDanychEtykiety, sprawdzDateEtykiety } from './pliki-druku-szablon'

// 15.12.2026, 23:30 w Polsce (22:30 UTC): „dziś” liczone w strefie magazynu, nie UTC
const TERAZ = new Date('2026-12-15T22:30:00Z')

describe('data na etykiecie z szablonu', () => {
  it('poprawna data: tekst dd.mm.rrrr, liczba dni, bez ostrzeżenia przy dalekim terminie', () => {
    expect(sprawdzDateEtykiety('2027-06-30', TERAZ)).toEqual({ ok: true, tekst: '30.06.2027', iso: '2027-06-30', dniDoDaty: 197, ostrzezenie: false })
  })

  it('dziś wolno, z ostrzeżeniem; bliżej niż 30 dni = ostrzeżenie, 30 dni = bez', () => {
    expect(sprawdzDateEtykiety('2026-12-15', TERAZ)).toMatchObject({ ok: true, dniDoDaty: 0, ostrzezenie: true })
    expect(sprawdzDateEtykiety('2027-01-13', TERAZ)).toMatchObject({ ok: true, dniDoDaty: 29, ostrzezenie: true })
    expect(sprawdzDateEtykiety('2027-01-14', TERAZ)).toMatchObject({ ok: true, dniDoDaty: 30, ostrzezenie: false })
  })

  it('„dziś” w strefie Europe/Warsaw: po północy w Polsce wczorajsza data już minęła', () => {
    const poPolnocy = new Date('2026-12-15T23:30:00Z') // 16.12 00:30 w Polsce
    expect(sprawdzDateEtykiety('2026-12-15', poPolnocy)).toEqual({ ok: false, message: MSG_DATA_MINELA })
    expect(sprawdzDateEtykiety('2026-12-16', poPolnocy)).toMatchObject({ ok: true, dniDoDaty: 0 })
  })

  it('data w przeszłości = odmowa', () => {
    expect(sprawdzDateEtykiety('2026-12-14', TERAZ)).toEqual({ ok: false, message: MSG_DATA_MINELA })
    expect(sprawdzDateEtykiety('2020-01-01', TERAZ)).toEqual({ ok: false, message: MSG_DATA_MINELA })
  })

  it('nieistniejąca data albo zły format = odmowa', () => {
    for (const zla of ['2027-02-29', '2027-02-31', '2027-13-01', '2027-00-10', '2027-6-30', '30.06.2027', '', '  ', 'jutro', '0999-01-01']) {
      expect(sprawdzDateEtykiety(zla, TERAZ)).toEqual({ ok: false, message: MSG_ZLA_DATA })
    }
    expect(sprawdzDateEtykiety('2028-02-29', TERAZ)).toMatchObject({ ok: true, tekst: '29.02.2028' })
    expect(sprawdzDateEtykiety(' 2027-06-30 ', TERAZ)).toMatchObject({ ok: true, tekst: '30.06.2027' })
  })
})

describe('data miesięczna na etykiecie (format MIESIAC)', () => {
  it('bieżący miesiąc wolno, z ostrzeżeniem; następny też z ostrzeżeniem; dalszy bez; tekst mm.rrrr', () => {
    expect(sprawdzDateEtykiety('2026-12', TERAZ, 'MIESIAC')).toEqual({ ok: true, tekst: '12.2026', iso: '2026-12', dniDoDaty: 16, ostrzezenie: true })
    expect(sprawdzDateEtykiety('2027-01', TERAZ, 'MIESIAC')).toMatchObject({ ok: true, tekst: '01.2027', ostrzezenie: true })
    expect(sprawdzDateEtykiety('2027-02', TERAZ, 'MIESIAC')).toMatchObject({ ok: true, tekst: '02.2027', ostrzezenie: false })
    expect(sprawdzDateEtykiety(' 2027-04 ', TERAZ, 'MIESIAC')).toMatchObject({ ok: true, tekst: '04.2027' })
  })

  it('poprzedni miesiąc = odmowa; „bieżący” w strefie Europe/Warsaw', () => {
    expect(sprawdzDateEtykiety('2026-11', TERAZ, 'MIESIAC')).toEqual({ ok: false, message: MSG_DATA_MINELA })
    // 31.12.2026 23:30 UTC = 01.01.2027 w Polsce: grudzień już minął
    expect(sprawdzDateEtykiety('2026-12', new Date('2026-12-31T23:30:00Z'), 'MIESIAC')).toEqual({ ok: false, message: MSG_DATA_MINELA })
  })

  it('zły format albo miesiąc = odmowa; pełna data przy formacie MIESIAC też', () => {
    for (const zla of ['2027-13', '2027-00', '2027-4', '04.2027', '2027-04-30', '', 'kwiecień']) {
      expect(sprawdzDateEtykiety(zla, TERAZ, 'MIESIAC')).toEqual({ ok: false, message: MSG_ZLY_MIESIAC })
    }
    // format DZIEN nie przyjmuje samego miesiąca
    expect(sprawdzDateEtykiety('2027-04', TERAZ)).toEqual({ ok: false, message: MSG_ZLA_DATA })
  })
})

describe('nazwa pliku z szablonu', () => {
  it('rodzaj, SKU i data; ukośniki i znaki sterujące zamienione', () => {
    expect(nazwaPlikuZSzablonu('Etykieta tył', 'PRD-A', '30.06.2027')).toBe('Etykieta tył PRD-A 30.06.2027.pdf')
    expect(nazwaPlikuZSzablonu('Etykieta', '../a/b\\c', '30.06.2027')).toBe('Etykieta ..-a-b-c 30.06.2027.pdf')
    expect(nazwaPlikuZSzablonu('E\u0000t"y', 'X:Y', '01.01.2030')).toBe('E t y X-Y 01.01.2030.pdf')
  })

  it('długa nazwa przycięta, rozszerzenie zostaje, razem do 200 znaków', () => {
    const n = nazwaPlikuZSzablonu('R'.repeat(150), 'S'.repeat(100), '30.06.2027')
    expect(n.endsWith('.pdf')).toBe(true)
    expect(n.length).toBeLessThanOrEqual(200)
  })
})

describe('skrót danych etykiety: wygląd prosty bez zmian', () => {
  // Wartości policzone na kodzie sprzed składu zestawu i wyglądu kolorowego: plik wygenerowany wcześniej nie może
  // nagle stać się „nieaktualny” po wydaniu.
  const rodzaj = {
    id: 'r1',
    name: 'Etykieta tył',
    source: 'SZABLON',
    widthMm: 100,
    heightMm: 50,
    templateFooter: 'Producent: Firma Testowa\nPrzechowywać w suchym miejscu.',
    templateDateLabel: 'Najlepiej spożyć przed',
    templateShowBatch: true,
    templateDateFormat: 'DZIEN',
    templateLook: 'PROSTY',
  } as unknown as Parameters<typeof skrotDanychEtykiety>[0]
  const produkt = {
    id: 'p1',
    sku: 'SKU-1',
    title: 'Produkt A',
    labelTitle: null,
    labelText: 'Składniki: woda, cukier\nMoże zawierać orzechy.',
    labelBrewing: 'Zalać wodą 80°C.',
    labelNetWeight: '50 g',
    labelShortName: null,
    labelDotColor: null,
    bundleComponents: [],
  } as unknown as Parameters<typeof skrotDanychEtykiety>[1]
  it('produkt z własnym składem: skrót taki jak przed zmianą', () => {
    expect(skrotDanychEtykiety(rodzaj, produkt)).toBe('129a5f0f5d7f200d4539484b70b707f6dc765124d358ba14901f17d9f8d9cd6e')
  })
  it('produkt z tytułem na etykiecie, format miesięczny, bez partii: skrót taki jak przed zmianą', () => {
    const r2 = { ...rodzaj, templateDateFormat: 'MIESIAC', templateShowBatch: false, widthMm: 58, heightMm: 43 } as unknown as typeof rodzaj
    expect(skrotDanychEtykiety(r2, { ...produkt, labelTitle: 'Tytuł\ndrugi wiersz', labelBrewing: null } as typeof produkt)).toBe('f9aa8b9a9d613376f2fe0d96c0014f37841ddf66e4eb9f98406ea076b4d77ca8')
  })
})

describe('skrót danych etykiety: zestaw i wygląd kolorowy', () => {
  const rodzaj = {
    id: 'r1',
    name: 'Etykieta zestawu',
    source: 'SZABLON',
    widthMm: 76,
    heightMm: 51,
    templateFooter: null,
    templateDateLabel: null,
    templateShowBatch: false,
    templateDateFormat: 'DZIEN',
    templateLook: 'PROSTY',
    templateOverline: null,
    templateAccentColor: null,
    templateBackgroundColor: null,
    templateRightFreeMm: null,
    templateStepColors: [],
    templateLogoKey: null,
    templateLogoHash: null,
    templateBackgroundKey: null,
    templateBackgroundHash: null,
  } as unknown as Parameters<typeof skrotDanychEtykiety>[0]
  const skladnik = (sku: string, labelText: string | null) => ({
    qtyBase: 1,
    componentId: `id-${sku}`,
    component: { id: `id-${sku}`, sku, title: `Produkt ${sku}`, labelTitle: null, labelShortName: null, labelText, labelBrewing: 'woda 80°C', labelDotColor: '#AABBCC' },
  })
  const zestaw = (labelText: string | null) =>
    ({
      id: 'z1',
      sku: 'Z-1',
      title: 'Zestaw',
      labelTitle: null,
      labelText: null,
      labelBrewing: null,
      labelNetWeight: null,
      labelShortName: null,
      labelDotColor: null,
      bundleComponents: [skladnik('A', 'cukier'), skladnik('B', labelText)],
    }) as unknown as Parameters<typeof skrotDanychEtykiety>[1]
  const kolorowy = { ...rodzaj, templateLook: 'KOLOROWY' } as typeof rodzaj

  it('skład składnika zmienia skrót w obu wyglądach; zestaw nie do złożenia ma inny skrót niż złożony', () => {
    expect(skrotDanychEtykiety(rodzaj, zestaw('sól'))).not.toBe(skrotDanychEtykiety(rodzaj, zestaw('pieprz')))
    expect(skrotDanychEtykiety(kolorowy, zestaw('sól'))).not.toBe(skrotDanychEtykiety(kolorowy, zestaw('pieprz')))
    expect(skrotDanychEtykiety(rodzaj, zestaw(null))).not.toBe(skrotDanychEtykiety(rodzaj, zestaw('sól')))
    expect(skrotDanychEtykiety(kolorowy, zestaw(null))).not.toBe(skrotDanychEtykiety(kolorowy, zestaw('sól')))
  })
  it('wygląd prosty nie zależy od ustawień kolorowych; kolorowy zależy od każdego z nich', () => {
    const bazaP = skrotDanychEtykiety(rodzaj, zestaw('sól'))
    const bazaK = skrotDanychEtykiety(kolorowy, zestaw('sól'))
    expect(bazaK).not.toBe(bazaP)
    const zmiany: Record<string, unknown>[] = [
      { templateOverline: 'W tym pudełku' },
      { templateAccentColor: '#112233' },
      { templateBackgroundColor: '#FAFAF5' },
      { templateRightFreeMm: 10 },
      { templateStepColors: ['#112233'] },
      { templateLogoKey: 'druk-szablon/r1/logo-x', templateLogoHash: 'a'.repeat(64) },
      { templateBackgroundKey: 'druk-szablon/r1/tlo-x', templateBackgroundHash: 'b'.repeat(64) },
    ]
    for (const z of zmiany) {
      expect(skrotDanychEtykiety({ ...rodzaj, ...z } as typeof rodzaj, zestaw('sól'))).toBe(bazaP)
      expect(skrotDanychEtykiety({ ...kolorowy, ...z } as typeof rodzaj, zestaw('sól'))).not.toBe(bazaK)
    }
  })
})

describe('komunikat o znaku bez glifu', () => {
  it('pozycje zestawu z SKU składnika, pola bez SKU jak dawniej', () => {
    expect(
      komunikatBezGlifu([
        { pole: 'sklad', znak: 'β', pozycja: 1, sku: 'B-2' },
        { pole: 'sklad', znak: 'γ', pozycja: 1, sku: 'B-2' },
        { pole: 'tytul', znak: 'β' },
      ]),
    ).toBe('Znaków „β”, „γ” w polu Skład składnika B-2 nie da się wydrukować. Znak „β” w polu Tytuł na etykiecie nie da się wydrukować.')
    expect(komunikatBezGlifu([{ pole: 'tytul', znak: 'β' }], true)).toBe('Znak „β” w polu Nazwa produktu nie da się wydrukować.')
  })
})
