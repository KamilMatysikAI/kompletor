// kafle sprzedaży na Pulpicie, funkcje czyste (bez bazy): ustawienie firmy, zakres i okres odniesienia,
// odnośnik do Raportów i stany porównania (zmiana, wtedy 0, dane niepełne, brak danych sprzed początku danych).
import { describe, expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { PrismaClient } from '@prisma/client'
import type { Miary, RaportSprzedazy } from '@/lib/api/raporty-sprzedaz'
import { zakresPorownania } from '@/lib/api/raporty-porownanie'
import { adresRaportuKafli, czytajUstawieniaKafli, DOMYSLNE_KAFLE, kafleDlaPulpitu, type KafleSprzedazy, modelKafli, PODPIS_POCZATKU_MIESIACA, trybKafli, ustawieniaKafliZFormularza, zakresKafli } from './kafle-sprzedazy'

const NOW = new Date('2026-11-25T09:00:00Z')

function miary(v: Partial<Miary> = {}): Miary {
  return { zamowien: 0, wartoscBrutto: 0, inneWaluty: [], sredniaWartosc: null, produktyBrutto: 0, produktyNetto: 0, sztuk: 0, kg: 0, zwrotyBrutto: 0, koszt: 0, marza: null, marzaProcent: null, bezCenyZakupuNetto: 0, nieznanaStawkaPozycji: 0, anulowanych: 0, anulowaneBrutto: 0, anulowaneInneWaluty: [], ...v }
}

function raport(p: { razem: Partial<Miary>; poprzedni: Partial<Miary>; poczatekDanych?: string | null; kontaBezDanych?: { konto: string; nazwa: string; daneOd: string }[]; baza?: { teraz: Partial<Miary>; wczesniej: Partial<Miary> }; bezDanych?: boolean; od?: string; do?: string; pOd?: string; pDo?: string }): RaportSprzedazy {
  return {
    od: p.od ?? '2026-10-27',
    do: p.do ?? '2026-11-25',
    grupuj: 'miesiac',
    konto: null,
    stanNa: NOW.toISOString(),
    razem: miary(p.razem),
    poprzedni: {
      od: p.pOd ?? '2025-10-27',
      do: p.pDo ?? '2025-11-25',
      tryb: 'rok',
      dni: 30,
      razem: miary(p.poprzedni),
      poczatekDanych: p.poczatekDanych === undefined ? '2025-01-01' : p.poczatekDanych,
      kontaBezDanych: p.kontaBezDanych ?? [],
      bezDanych: p.bezDanych ?? false,
      baza: p.baza ? { teraz: miary(p.baza.teraz), wczesniej: miary(p.baza.wczesniej) } : null,
    },
    okresy: [],
    konta: [],
    produkty: [],
    produktowRazem: 0,
    wiecejProduktow: false,
    pozaKompletorem: { zamowien: 0, brutto: 0, inneWaluty: [] },
    zArchiwum: { zamowien: 0, brutto: 0, inneWaluty: [] },
    zKanalemOdtworzonym: { zamowien: 0, brutto: 0, inneWaluty: [] },
  }
}

const U = { zakres: '30', odniesienie: 'rok' } as const

describe('ustawienie kafli', () => {
  it('brak, zły albo częściowy wpis = wartości domyślne pola (30 dni, poprzedni okres)', () => {
    expect(DOMYSLNE_KAFLE).toEqual({ zakres: '30', odniesienie: 'poprzedni' })
    expect(czytajUstawieniaKafli(null)).toEqual(DOMYSLNE_KAFLE)
    expect(czytajUstawieniaKafli({})).toEqual(DOMYSLNE_KAFLE)
    expect(czytajUstawieniaKafli({ kafleSprzedazy: 'rok' })).toEqual(DOMYSLNE_KAFLE)
    expect(czytajUstawieniaKafli({ kafleSprzedazy: { zakres: '365', odniesienie: 'rok' } })).toEqual({ zakres: '30', odniesienie: 'rok' })
    expect(czytajUstawieniaKafli({ kafleSprzedazy: { zakres: 'miesiac', odniesienie: 'tydzien' } })).toEqual({ zakres: 'miesiac', odniesienie: 'poprzedni' })
    expect(czytajUstawieniaKafli({ kafleSprzedazy: { zakres: 30, odniesienie: 'rok' } })).toEqual({ zakres: '30', odniesienie: 'rok' })
  })

  it('formularz: tylko wartości z białej listy', () => {
    expect(ustawieniaKafliZFormularza({ zakres: '7', odniesienie: 'rok' })).toEqual({ zakres: '7', odniesienie: 'rok' })
    expect(ustawieniaKafliZFormularza({ zakres: '8', odniesienie: 'rok' })).toBeNull()
    expect(ustawieniaKafliZFormularza({ zakres: '30', odniesienie: 'wlasny' })).toBeNull()
    expect(ustawieniaKafliZFormularza({ zakres: null, odniesienie: null })).toBeNull()
  })

  it('zakres w czasie polskim, same pełne dni: ostatnie N dni do wczoraj albo od 1. dnia miesiąca do wczoraj (rano o 9:00)', () => {
    // 25.11 o 10:00 w Polsce: dzisiejszy niepełny dzień poza zakresem, więc rano nie ma fałszywego spadku
    expect(zakresKafli('7', NOW)).toEqual({ od: '2026-11-18', do: '2026-11-24', poczatekMiesiaca: false })
    expect(zakresKafli('30', NOW)).toEqual({ od: '2026-10-26', do: '2026-11-24', poczatekMiesiaca: false })
    expect(zakresKafli('90', NOW)).toEqual({ od: '2026-08-27', do: '2026-11-24', poczatekMiesiaca: false })
    expect(zakresKafli('miesiac', NOW)).toEqual({ od: '2026-11-01', do: '2026-11-24', poczatekMiesiaca: false })
    // okres odniesienia ma tyle samo pełnych dni
    expect(zakresPorownania({ od: '2026-11-18', do: '2026-11-24', tryb: 'poprzedni' })).toEqual({ od: '2026-11-11', do: '2026-11-17' })
    expect(zakresPorownania({ od: '2026-11-01', do: '2026-11-24', tryb: 'miesiac' })).toEqual({ od: '2026-10-01', do: '2026-10-24' })
    // 2. dnia miesiąca: jeden pełny dzień (1.12)
    expect(zakresKafli('miesiac', new Date('2026-12-02T08:00:00Z'))).toEqual({ od: '2026-12-01', do: '2026-12-01', poczatekMiesiaca: false })
  })

  it('1. dnia miesiąca (także tuż po północy czasu polskiego): „bieżący miesiąc” = dziś bez porównania; 7 dni do wczoraj', () => {
    // 23:30 UTC 30.11 to już 1.12 w Polsce
    expect(zakresKafli('miesiac', new Date('2026-11-30T23:30:00Z'))).toEqual({ od: '2026-12-01', do: '2026-12-01', poczatekMiesiaca: true })
    expect(zakresKafli('miesiac', new Date('2026-12-01T08:00:00Z'))).toEqual({ od: '2026-12-01', do: '2026-12-01', poczatekMiesiaca: true })
    expect(zakresKafli('7', new Date('2026-12-01T08:00:00Z'))).toEqual({ od: '2026-11-24', do: '2026-11-30', poczatekMiesiaca: false })
  })

  it('okres odniesienia: rok wcześniej, poprzednie N dni, bieżący miesiąc z tymi samymi dniami miesiąc wcześniej', () => {
    expect(trybKafli({ zakres: '30', odniesienie: 'rok' })).toBe('rok')
    expect(trybKafli({ zakres: '30', odniesienie: 'poprzedni' })).toBe('poprzedni')
    expect(trybKafli({ zakres: 'miesiac', odniesienie: 'poprzedni' })).toBe('miesiac')
    expect(trybKafli({ zakres: 'miesiac', odniesienie: 'rok' })).toBe('rok')
    // te same zakresy co w Raportach (jedna logika)
    expect(zakresPorownania({ od: '2026-10-27', do: '2026-11-25', tryb: 'rok' })).toEqual({ od: '2025-10-27', do: '2025-11-25' })
    expect(zakresPorownania({ od: '2026-11-01', do: '2026-11-25', tryb: 'miesiac' })).toEqual({ od: '2026-10-01', do: '2026-10-25' })
  })

  it('odnośnik do Raportów: ten sam zakres i porównanie (domyślne „poprzedni” bez parametru)', () => {
    expect(adresRaportuKafli('2026-10-27', '2026-11-25', 'rok')).toBe('/raporty?od=2026-10-27&do=2026-11-25&porownaj=rok')
    expect(adresRaportuKafli('2026-10-27', '2026-11-25', 'poprzedni')).toBe('/raporty?od=2026-10-27&do=2026-11-25')
    expect(adresRaportuKafli('2026-11-01', '2026-11-25', 'miesiac')).toBe('/raporty?od=2026-11-01&do=2026-11-25&porownaj=miesiac')
  })
})

describe('model kafli', () => {
  it('pełne dane: wartości z sumy raportu, procent zmiany i podpis z datami okresu odniesienia', () => {
    const m = modelKafli(raport({ razem: { zamowien: 120, wartoscBrutto: 15000, sztuk: 300, kg: 1.5 }, poprzedni: { zamowien: 100, wartoscBrutto: 20000, sztuk: 300 } }), 42, U, 'rok')
    expect(m.adresRaportu).toBe('/raporty?od=2026-10-27&do=2026-11-25&porownaj=rok')
    expect(m.kafle.map((k) => k.klucz)).toEqual(['zamowienia', 'przychod', 'sztuki', 'oferty'])
    const [zam, przych, szt, of] = m.kafle
    expect(zam).toMatchObject({ wartosc: 120, wczesniej: 100, zmiana: 20, stan: 'zmiana', podpis: 'vs. 27.10–25.11.2025' })
    expect(przych).toMatchObject({ wartosc: 15000, wczesniej: 20000, zmiana: -25, stan: 'zmiana' })
    expect(szt).toMatchObject({ wartosc: 300, kg: 1.5, zmiana: 0, stan: 'zmiana' })
    expect(of).toMatchObject({ wartosc: 42, stan: 'bez-porownania', zmiana: null, wczesniej: null })
  })

  it('okres odniesienia z zerem przy pełnych danych: bez procentu, podpis „wtedy 0”', () => {
    const m = modelKafli(raport({ razem: { zamowien: 5, wartoscBrutto: 500 }, poprzedni: {} }), 0, U, 'rok')
    expect(m.kafle[0]).toMatchObject({ stan: 'bez-bazy', zmiana: null, wczesniej: 0, podpis: 'vs. 27.10–25.11.2025: wtedy 0' })
  })

  it('cały okres odniesienia przed początkiem danych: „brak danych sprzed …”, bez procentu i bez liczby z okresu odniesienia', () => {
    const r = raport({ razem: { zamowien: 120, wartoscBrutto: 15000 }, poprzedni: { zamowien: 0 }, bezDanych: true, poczatekDanych: '2026-01-01' })
    const m = modelKafli(r, 3, U, 'rok')
    for (const k of m.kafle.slice(0, 3)) {
      expect(k).toMatchObject({ stan: 'brak-danych', zmiana: null, wczesniej: null, podpis: 'brak danych sprzed 1.01.2026' })
      expect(k.objasnienie).toContain('Brak danych za okres porównania')
    }
    expect(modelKafli(raport({ razem: {}, poprzedni: {}, bezDanych: true, poczatekDanych: null }), 0, U, 'rok').kafle[0]!.podpis).toBe('brak danych do porównania')
  })

  it('nowe źródło zamówień bez danych za okres odniesienia: procent z kont porównywalnych, liczby z sum, dopisek „bez …”', () => {
    const r = raport({
      razem: { zamowien: 130, wartoscBrutto: 16000, sztuk: 10 },
      poprzedni: { zamowien: 100, wartoscBrutto: 20000, sztuk: 0 },
      kontaBezDanych: [{ konto: 'EASYTOOLS:et', nazwa: 'Kursy', daneOd: '2026-11-20' }],
      baza: { teraz: { zamowien: 120, wartoscBrutto: 15000, sztuk: 10 }, wczesniej: { zamowien: 100, wartoscBrutto: 20000, sztuk: 0 } },
    })
    const m = modelKafli(r, 3, U, 'rok')
    // 120 wobec 100 (bez nowego konta), nie 130 wobec 100
    expect(m.kafle[0]).toMatchObject({ wartosc: 130, wczesniej: 100, zmiana: 20, stan: 'zmiana', podpis: 'vs. 27.10–25.11.2025, bez Kursy' })
    expect(m.kafle[1]).toMatchObject({ wartosc: 16000, wczesniej: 20000, zmiana: -25, stan: 'zmiana' })
    expect(m.kafle[2]).toMatchObject({ stan: 'bez-bazy', zmiana: null })
    expect(m.objasnienie).toContain('Zmiany w procentach liczymy bez konta Kursy (dane od 20.11.2026)')
    expect(m.objasnienie).not.toContain('Porównanie niepełne')
  })

  it('żadne konto z danymi od początku okresu odniesienia: „dane niepełne” z datą, bez procentu (zaniżona baza nie daje fałszywego wzrostu)', () => {
    const r = raport({
      razem: { zamowien: 120, wartoscBrutto: 15000 },
      poprzedni: { zamowien: 10, wartoscBrutto: 900 },
      kontaBezDanych: [
        { konto: 'EMPIK:empik', nazwa: 'Empik', daneOd: '2025-11-07' },
        { konto: 'ALLEGRO:a', nazwa: 'Allegro', daneOd: '2025-11-02' },
      ],
    })
    const m = modelKafli(r, 3, U, 'rok')
    expect(m.kafle[0]).toMatchObject({ stan: 'niepelne', zmiana: null, wczesniej: 10, podpis: 'vs. 27.10–25.11.2025: dane części kont dopiero od 7.11.2025' })
    expect(m.kafle[1]!.objasnienie).toContain('Porównanie niepełne')
    // to samo wyjaśnienie raz pod kaflami (widoczne na telefonie, nie tylko w podpowiedzi)
    expect(m.objasnienie).toContain('Porównanie niepełne')
    expect(m.objasnienie).toContain('Empik od 7.11.2025')
  })

  it('podpis sekcji mówi wprost, jaki zakres dat widać i z czym porównujemy (jedno „vs.” jak w kaflach)', () => {
    const r = raport({ razem: { zamowien: 2 }, poprzedni: { zamowien: 1 }, od: '2026-10-26', do: '2026-11-24', pOd: '2025-10-26', pDo: '2025-11-24' })
    const m = modelKafli(r, 0, U, 'rok')
    expect(m.naglowek).toBe('Ostatnie 30 dni do wczoraj (26.10–24.11) vs. ten sam okres rok wcześniej (26.10–24.11.2025)')
    expect(m.objasnienie).toBeNull()
    expect(m.poczatekMiesiaca).toBe(false)
    const p = modelKafli(raport({ razem: {}, poprzedni: {}, od: '2026-11-01', do: '2026-11-24', pOd: '2026-10-01', pDo: '2026-10-24' }), 0, { zakres: 'miesiac', odniesienie: 'poprzedni' }, 'miesiac')
    expect(p.naglowek).toBe('Bieżący miesiąc do wczoraj (1–24.11) vs. poprzedni okres (1–24.10)')
  })

  it('1. dnia miesiąca: dzisiejsze liczby bez procentu i bez koloru, podpis „miesiąc dopiero się zaczął”', () => {
    const r = raport({
      razem: { zamowien: 4, wartoscBrutto: 300 },
      poprzedni: { zamowien: 40, wartoscBrutto: 3000 },
      od: '2026-12-01',
      do: '2026-12-01',
      pOd: '2026-11-01',
      pDo: '2026-11-01',
      kontaBezDanych: [{ konto: 'EMPIK:empik', nazwa: 'Empik', daneOd: '2026-11-19' }],
    })
    const m = modelKafli(r, 5, { zakres: 'miesiac', odniesienie: 'poprzedni' }, 'miesiac', true)
    expect(m.poczatekMiesiaca).toBe(true)
    expect(m.naglowek).toBe('Dziś (1.12): ' + PODPIS_POCZATKU_MIESIACA)
    expect(m.objasnienie).toBeNull()
    for (const k of m.kafle.slice(0, 3)) expect(k).toMatchObject({ stan: 'bez-porownania', zmiana: null, wczesniej: null, podpis: PODPIS_POCZATKU_MIESIACA })
    expect(m.kafle[0]!.wartosc).toBe(4)
    expect(m.adresRaportu).toBe('/raporty?od=2026-12-01&do=2026-12-01&porownaj=miesiac')
  })

  it('poprzedni okres w tym samym roku: podpis bez roku', () => {
    const r = raport({ razem: { zamowien: 2 }, poprzedni: { zamowien: 1 }, pOd: '2026-09-27', pDo: '2026-10-26' })
    expect(modelKafli(r, 0, { zakres: '30', odniesienie: 'poprzedni' }, 'poprzedni').kafle[0]!.podpis).toBe('vs. 27.09–26.10')
  })

  it('raport bez porównania to błąd programisty (kafle zawsze z porównaniem)', () => {
    expect(() => modelKafli({ ...raport({ razem: {}, poprzedni: {} }), poprzedni: null }, 0, U, 'rok')).toThrow()
  })
})

describe('kafle na Pulpicie: uprawnienie i błąd liczenia', () => {
  const db = {} as PrismaClient
  const wynik = { kafle: [] } as unknown as KafleSprzedazy

  it('bez uprawnienia „raporty.sprzedaz” kafle się nie liczą (zero zapytań) i Pulpit ich nie pokazuje', async () => {
    const licz = vi.fn(async () => wynik)
    expect(await kafleDlaPulpitu({ db, permissions: new Set(['ustawienia', 'zamowienia']) }, NOW, licz)).toBeNull()
    expect(licz).not.toHaveBeenCalled()
  })

  it('Pulpit liczy kafle wyłącznie przez kafleDlaPulpitu (bramka uprawnienia), założone przed resztą danych', () => {
    const src = readFileSync(join(process.cwd(), 'app', '(panel)', 'pulpit', 'page.tsx'), 'utf8')
    expect(src).toContain('kafleDlaPulpitu(ctx, now)')
    expect(src).not.toMatch(/\bkafleSprzedazy(Firmy)?\(/)
    expect(src.indexOf('kafleDlaPulpitu(ctx, now)')).toBeLessThan(src.indexOf('dashboard(ctx.db, now)'))
  })

  it('z uprawnieniem: wynik liczenia', async () => {
    const licz = vi.fn(async () => wynik)
    expect(await kafleDlaPulpitu({ db, permissions: new Set(['raporty.sprzedaz']) }, NOW, licz)).toBe(wynik)
    expect(licz).toHaveBeenCalledWith(db, NOW)
  })

  it('błąd liczenia nie wywraca Pulpitu: null i wpis w logu serwera', async () => {
    const blad = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    try {
      const licz = vi.fn(async (): Promise<KafleSprzedazy> => {
        throw new Error('baza niedostępna')
      })
      await expect(kafleDlaPulpitu({ db, permissions: new Set(['raporty.sprzedaz']) }, NOW, licz)).resolves.toBeNull()
      expect(blad).toHaveBeenCalledWith('[pulpit] kafle sprzedaży: baza niedostępna')
    } finally {
      blad.mockRestore()
    }
  })
})
