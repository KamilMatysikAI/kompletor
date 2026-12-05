// wybór okresu porównania raportu sprzedaży (czyste funkcje, bez bazy).
import { describe, expect, it } from 'vitest'
import { ApiInputError } from './odpowiedzi'
import { addDays } from '@/lib/rdzen/kalendarz'
import { dniPary, dniSlownie, liczbyZmiany, opisBezKont, opisZakresu, paryOkresow, porownanieCzesciowe, porownanieNiepelne, przesunMiesiace, type TrybPorownania, trybPasuje, uwagaPorownania, zakresPorownania, zapytaniePorownania } from './raporty-porownanie'

describe('przesunMiesiace', () => {
  it('ten sam dzień miesiąca, koniec miesiąca przycięty, ostatni dzień zostaje ostatnim', () => {
    expect(przesunMiesiace('2026-11-25', -12)).toBe('2025-11-25')
    expect(przesunMiesiace('2026-01-15', -1)).toBe('2025-12-15') // przełom roku
    expect(przesunMiesiace('2026-03-31', -1)).toBe('2026-02-28') // luty krótszy: przycięcie
    expect(przesunMiesiace('2028-02-29', -12)).toBe('2027-02-28') // 29.02 w roku przestępnym
    expect(przesunMiesiace('2027-02-28', -12, true)).toBe('2026-02-28')
    expect(przesunMiesiace('2025-02-28', -12, true)).toBe('2024-02-29') // ostatni dzień lutego → ostatni dzień lutego
    expect(przesunMiesiace('2026-04-30', -1, true)).toBe('2026-03-31')
    expect(przesunMiesiace('2026-04-29', -1, true)).toBe('2026-03-29') // nie ostatni dzień: zwykłe przesunięcie
  })
})

describe('zakresPorownania', () => {
  it('poprzedni okres tej samej długości (domyślnie, jak dotąd)', () => {
    expect(zakresPorownania({ od: '2026-10-01', do: '2026-10-31', tryb: 'poprzedni' })).toEqual({ od: '2026-08-31', do: '2026-09-30' })
    expect(zakresPorownania({ od: '2026-01-01', do: '2026-01-07', tryb: 'poprzedni' })).toEqual({ od: '2025-12-25', do: '2025-12-31' })
  })

  it('rok wcześniej: te same daty, luty i 29.02', () => {
    expect(zakresPorownania({ od: '2026-11-01', do: '2026-11-25', tryb: 'rok' })).toEqual({ od: '2025-11-01', do: '2025-11-25' })
    expect(zakresPorownania({ od: '2026-01-01', do: '2026-11-25', tryb: 'rok' })).toEqual({ od: '2025-01-01', do: '2025-11-25' })
    expect(zakresPorownania({ od: '2025-02-01', do: '2025-02-28', tryb: 'rok' })).toEqual({ od: '2024-02-01', do: '2024-02-29' })
    expect(zakresPorownania({ od: '2028-02-01', do: '2028-02-29', tryb: 'rok' })).toEqual({ od: '2027-02-01', do: '2027-02-28' })
    // zakres od środka miesiąca: dzień w dzień (1 dzień nie porównuje się z 2, przegląd r1)
    expect(zakresPorownania({ od: '2025-02-28', do: '2025-02-28', tryb: 'rok' })).toEqual({ od: '2024-02-28', do: '2024-02-28' })
    expect(zakresPorownania({ od: '2025-02-15', do: '2025-02-28', tryb: 'rok' })).toEqual({ od: '2024-02-15', do: '2024-02-28' })
    expect(zakresPorownania({ od: '2028-03-15', do: '2028-03-31', tryb: 'miesiac' })).toEqual({ od: '2028-02-15', do: '2028-02-29' })
    expect(zakresPorownania({ od: '2025-12-15', do: '2026-01-14', tryb: 'rok' })).toEqual({ od: '2024-12-15', do: '2025-01-14' })
  })

  it('poprzedni miesiąc: te same dni, cały miesiąc do całego miesiąca, przełom roku', () => {
    expect(zakresPorownania({ od: '2026-10-01', do: '2026-10-31', tryb: 'miesiac' })).toEqual({ od: '2026-09-01', do: '2026-09-30' })
    expect(zakresPorownania({ od: '2026-11-01', do: '2026-11-25', tryb: 'miesiac' })).toEqual({ od: '2026-10-01', do: '2026-10-25' })
    expect(zakresPorownania({ od: '2026-01-01', do: '2026-01-31', tryb: 'miesiac' })).toEqual({ od: '2025-12-01', do: '2025-12-31' })
    expect(zakresPorownania({ od: '2026-03-01', do: '2026-03-31', tryb: 'miesiac' })).toEqual({ od: '2026-02-01', do: '2026-02-28' })
    expect(zakresPorownania({ od: '2028-03-01', do: '2028-03-31', tryb: 'miesiac' })).toEqual({ od: '2028-02-01', do: '2028-02-29' })
    expect(zakresPorownania({ od: '2026-03-30', do: '2026-03-30', tryb: 'miesiac' })).toEqual({ od: '2026-02-28', do: '2026-02-28' })
    expect(() => zakresPorownania({ od: '2026-10-15', do: '2026-11-14', tryb: 'miesiac' })).toThrow(ApiInputError)
  })

  it('poprzedni tydzień: zakres w jednym tygodniu (pon.–niedz.), też przez Nowy Rok', () => {
    expect(zakresPorownania({ od: '2026-11-23', do: '2026-11-29', tryb: 'tydzien' })).toEqual({ od: '2026-11-16', do: '2026-11-22' })
    expect(zakresPorownania({ od: '2026-11-23', do: '2026-11-25', tryb: 'tydzien' })).toEqual({ od: '2026-11-16', do: '2026-11-18' })
    expect(zakresPorownania({ od: '2026-01-05', do: '2026-01-11', tryb: 'tydzien' })).toEqual({ od: '2025-12-29', do: '2026-01-04' })
    expect(() => zakresPorownania({ od: '2026-11-22', do: '2026-11-23', tryb: 'tydzien' })).toThrow(ApiInputError) // niedziela + poniedziałek
  })

  it('własny zakres: walidacja dat, kolejności i długości; bez porównania = null', () => {
    expect(zakresPorownania({ od: '2026-11-01', do: '2026-11-25', tryb: 'wlasny', wlasnyOd: '2025-11-03', wlasnyDo: '2025-11-30' })).toEqual({ od: '2025-11-03', do: '2025-11-30' })
    expect(() => zakresPorownania({ od: '2026-11-01', do: '2026-11-25', tryb: 'wlasny', wlasnyOd: '2025-11-30', wlasnyDo: '2025-11-01' })).toThrow(/przed/)
    expect(() => zakresPorownania({ od: '2026-11-01', do: '2026-11-25', tryb: 'wlasny', wlasnyOd: '2025-02-30', wlasnyDo: '2025-03-01' })).toThrow(ApiInputError)
    expect(() => zakresPorownania({ od: '2026-11-01', do: '2026-11-25', tryb: 'wlasny', wlasnyOd: null, wlasnyDo: '2025-03-01' })).toThrow(ApiInputError)
    expect(() => zakresPorownania({ od: '2026-11-01', do: '2026-11-25', tryb: 'wlasny', wlasnyOd: '2023-01-01', wlasnyDo: '2025-01-01' })).toThrow(/366/)
    expect(zakresPorownania({ od: '2026-11-01', do: '2026-11-25', tryb: 'brak' })).toBeNull()
  })

  it('trybPasuje: miesiąc i tydzień tylko dla zakresu w jednym miesiącu albo tygodniu', () => {
    expect(trybPasuje('2026-11-01', '2026-11-25', 'miesiac')).toBe(true)
    expect(trybPasuje('2026-01-01', '2026-11-25', 'miesiac')).toBe(false)
    expect(trybPasuje('2026-11-23', '2026-11-29', 'tydzien')).toBe(true)
    expect(trybPasuje('2026-11-01', '2026-11-25', 'tydzien')).toBe(false)
    expect(trybPasuje('2026-01-01', '2026-11-25', 'rok')).toBe(true)
  })
})

describe('zapytaniePorownania (biała lista)', () => {
  it('puste = poprzedni okres; nieznany tryb = błąd z polem', () => {
    expect(zapytaniePorownania({})).toEqual({ porownaj: 'poprzedni', porownajOd: null, porownajDo: null })
    expect(zapytaniePorownania({ porownaj: 'rok', porownajOd: '2025-01-01' })).toEqual({ porownaj: 'rok', porownajOd: null, porownajDo: null })
    expect(zapytaniePorownania({ porownaj: 'wlasny', porownajOd: '2025-01-01', porownajDo: '2025-01-31' })).toEqual({ porownaj: 'wlasny', porownajOd: '2025-01-01', porownajDo: '2025-01-31' })
    try {
      zapytaniePorownania({ porownaj: "rok'; DROP" })
      expect.unreachable()
    } catch (e) {
      expect(e).toBeInstanceOf(ApiInputError)
      expect((e as ApiInputError).field).toBe('porownaj')
    }
  })
})

type G = 'dzien' | 'tydzien' | 'miesiac'
const pocz = (d: string, g: G) => (g === 'dzien' ? d : g === 'miesiac' ? `${d.slice(0, 8)}01` : addDays(d, -((new Date(`${d}T00:00:00Z`).getUTCDay() + 6) % 7)))
const kon = (k: string, g: G) => (g === 'dzien' ? k : g === 'tydzien' ? addDays(k, 6) : addDays(pocz(addDays(k, 31), 'miesiac'), -1))
/** wiersze raportu z parą, liczbą dni okresu i pary; sprawdza, że nic z porównania nie wypada */
function pary(od: string, doDnia: string, tryb: TrybPorownania, g: G, wlasny?: { od: string; do: string }) {
  const prev = wlasny ?? zakresPorownania({ od, do: doDnia, tryb })!
  const { pary: p, mapa } = paryOkresow({ od, do: doDnia, porownanie: prev, tryb, grupuj: g })
  const wiersze: { okres: string; okresDo: string; para: { od: string; do: string } | null; dni: [number, number] | null; porownywalna: boolean | null }[] = []
  for (let k = pocz(od, g); k <= doDnia; k = addDays(kon(k, g), 1)) {
    const para = p.get(k) ?? null
    const d = para ? dniPary({ okres: k, okresDo: kon(k, g) }, { od, do: doDnia }, para, g) : null
    wiersze.push({ okres: k, okresDo: kon(k, g), para, dni: d ? [d.teraz, d.wczesniej] : null, porownywalna: d?.porownywalna ?? null })
  }
  // każdy dzień porównania trafia do okresu raportu (nic nie wypada), suma dni par = dni porównania
  const kluczeOkresow = new Set(wiersze.map((w) => w.okres))
  expect(Object.values(mapa).every((k) => kluczeOkresow.has(k))).toBe(true)
  expect(Object.keys(mapa)).toHaveLength(Math.round((Date.parse(prev.do) - Date.parse(prev.od)) / 86_400_000) + 1)
  expect(wiersze.reduce((s, w) => s + (w.dni?.[1] ?? 0), 0)).toBe(Object.keys(mapa).length)
  return wiersze
}

describe('paryOkresow: te same dni przesunięte o różnicę zakresów', () => {
  it('1–25.11.2026, rok wcześniej, tygodnie: ucięte tygodnie z tymi samymi datami rok wcześniej', () => {
    const w = pary('2026-11-01', '2026-11-25', 'rok', 'tydzien')
    expect(w.map((x) => [x.para!.od, x.para!.do, ...x.dni!])).toEqual([
      ['2025-11-01', '2025-11-01', 1, 1],
      ['2025-11-02', '2025-11-08', 7, 7],
      ['2025-11-09', '2025-11-15', 7, 7],
      ['2025-11-16', '2025-11-22', 7, 7],
      ['2025-11-23', '2025-11-25', 3, 3],
    ])
  })
  it('2–29.11.2026 (pełne tygodnie), rok wcześniej, tygodnie: 2–8.11.2026 z 2–8.11.2025, nic nie wypada', () => {
    const w = pary('2026-11-02', '2026-11-29', 'rok', 'tydzien')
    expect(w.map((x) => [x.okres, x.para!.od, x.para!.do, ...x.dni!])).toEqual([
      ['2026-11-02', '2025-11-02', '2025-11-08', 7, 7],
      ['2026-11-09', '2025-11-09', '2025-11-15', 7, 7],
      ['2026-11-16', '2025-11-16', '2025-11-22', 7, 7],
      ['2026-11-23', '2025-11-23', '2025-11-29', 7, 7],
    ])
  })
  it('1–25.11.2026, poprzedni okres, tygodnie: ten sam numer dnia od początku, ostatni tydzień też ma parę', () => {
    const w = pary('2026-11-01', '2026-11-25', 'poprzedni', 'tydzien')
    expect(w.map((x) => [x.para!.od, x.para!.do, ...x.dni!])).toEqual([
      ['2026-10-07', '2026-10-07', 1, 1],
      ['2026-10-08', '2026-10-14', 7, 7],
      ['2026-10-15', '2026-10-21', 7, 7],
      ['2026-10-22', '2026-10-28', 7, 7],
      ['2026-10-29', '2026-10-31', 3, 3],
    ])
    expect(w.every((x) => x.porownywalna)).toBe(true)
  })
  it('1.08–25.11.2026, poprzedni okres, miesiące: każdy miesiąc z tyloma samymi dniami', () => {
    const w = pary('2026-08-01', '2026-11-25', 'poprzedni', 'miesiac')
    expect(w.map((x) => [x.okres, x.para!.od, x.para!.do, ...x.dni!])).toEqual([
      ['2026-08-01', '2026-04-06', '2026-05-06', 31, 31],
      ['2026-09-01', '2026-05-07', '2026-06-05', 30, 30],
      ['2026-10-01', '2026-06-06', '2026-07-06', 31, 31],
      ['2026-11-01', '2026-07-07', '2026-07-31', 25, 25],
    ])
  })
  it('rok wcześniej po dniach: ta sama data; 29.02 bez pary; 29.02 roku porównania doliczony do 28.02 (inna liczba dni)', () => {
    const a = pary('2028-02-27', '2028-03-01', 'rok', 'dzien')
    expect(a.map((x) => x.para && x.para.od)).toEqual(['2027-02-27', '2027-02-28', null, '2027-03-01'])
    const b = pary('2025-02-01', '2025-02-28', 'rok', 'dzien')
    const ost = b.at(-1)!
    expect([ost.para, ost.dni, ost.porownywalna]).toEqual([{ od: '2024-02-28', do: '2024-02-29' }, [1, 2], false])
    expect(b.slice(0, -1).every((x) => x.porownywalna)).toBe(true)
  })
  it('rok wcześniej po miesiącach: cały luty z całym lutym (28 wobec 29 porównywalne)', () => {
    const w = pary('2025-01-01', '2025-03-31', 'rok', 'miesiac')
    expect(w.map((x) => [x.para!.od, x.para!.do, x.porownywalna])).toEqual([
      ['2024-01-01', '2024-01-31', true],
      ['2024-02-01', '2024-02-29', true],
      ['2024-03-01', '2024-03-31', true],
    ])
  })
  it('miesiąc wcześniej: 1–31.10 po dniach (31.10 bez pary), 1–30.11 po miesiącach (cały październik)', () => {
    const d = pary('2026-10-01', '2026-10-31', 'miesiac', 'dzien')
    expect(d.at(-1)!.para).toBeNull()
    expect(d.at(-2)!.para).toEqual({ od: '2026-09-30', do: '2026-09-30' })
    const m = pary('2026-11-01', '2026-11-30', 'miesiac', 'miesiac')
    expect(m.map((x) => [x.para, x.porownywalna])).toEqual([[{ od: '2026-10-01', do: '2026-10-31' }, true]])
  })
  it('własny zakres dłuższy: nadmiar dni do ostatniego okresu (inna liczba dni), krótszy: późniejsze okresy bez pary', () => {
    const dl = pary('2026-11-01', '2026-11-03', 'wlasny', 'dzien', { od: '2025-11-01', do: '2025-11-05' })
    expect(dl.map((x) => x.dni)).toEqual([[1, 1], [1, 1], [1, 3]])
    expect(dl.at(-1)!.porownywalna).toBe(false)
    const kr = pary('2026-11-01', '2026-11-03', 'wlasny', 'dzien', { od: '2025-11-01', do: '2025-11-02' })
    expect(kr.map((x) => x.para && x.para.od)).toEqual(['2025-11-01', '2025-11-02', null])
  })
  it('tydzień wcześniej i rok od 29.02: nic z porównania nie wypada', () => {
    expect(pary('2026-11-23', '2026-11-25', 'tydzien', 'dzien').map((x) => x.para!.od)).toEqual(['2026-11-16', '2026-11-17', '2026-11-18'])
    expect(pary('2028-02-29', '2028-03-02', 'rok', 'dzien').map((x) => x.para!.od)).toEqual(['2027-02-28', '2027-03-01', '2027-03-02'])
  })
  it('dniSlownie', () => {
    expect([dniSlownie(1), dniSlownie(2), dniSlownie(31)]).toEqual(['1 dzień', '2 dni', '31 dni'])
  })
})

describe('konta bez danych za okres porównania', () => {
  const konto = { nazwa: 'Kursy', daneOd: '2026-12-03' }
  const baza = { teraz: { v: 90 }, wczesniej: { v: 60 } }
  it('jest baza kont porównywalnych: porównanie częściowe, nie niepełne; zdanie nazywa pominięte konto', () => {
    const p = { od: '2025-12-01', poczatekDanych: '2025-01-01', kontaBezDanych: [konto], bezDanych: false, baza }
    expect(porownanieNiepelne(p)).toBe(false)
    expect(porownanieCzesciowe(p)).toBe(true)
    expect(uwagaPorownania(p)).toBe('Zmiany w procentach liczymy bez konta Kursy (dane od 3.12.2026): Kompletor nie ma jego danych od początku porównania (1.12.2025). Sumy obejmują wszystkie konta.')
    expect(uwagaPorownania({ ...p, kontaBezDanych: [konto, { nazwa: 'Drugi sklep', daneOd: '2026-06-01' }] })).toContain('bez kont Kursy (dane od 3.12.2026), Drugi sklep (dane od 1.06.2026): Kompletor nie ma ich danych')
  })
  it('bez bazy (żadne konto porównywalne): niepełne, zdanie jak dotąd; bez kont bez danych: pełne', () => {
    const p = { od: '2025-12-01', poczatekDanych: '2026-12-03', kontaBezDanych: [konto], bezDanych: false, baza: null }
    expect(porownanieNiepelne(p)).toBe(true)
    expect(porownanieCzesciowe(p)).toBe(false)
    expect(uwagaPorownania(p)).toMatch(/^Porównanie niepełne: Kompletor ma dane konta Kursy od 3\.12\.2026/)
    expect(porownanieNiepelne({ kontaBezDanych: [], bezDanych: false })).toBe(false)
    expect(uwagaPorownania({ od: '2025-12-01', poczatekDanych: '2025-01-01', kontaBezDanych: [], bezDanych: false })).toBeNull()
    // brak danych wygrywa z bazą
    expect(porownanieCzesciowe({ bezDanych: true, baza })).toBe(false)
  })
  it('liczby do zmiany z bazy, gdy jest; dopisek „bez …”', () => {
    expect(liczbyZmiany({ v: 100 }, { v: 60 }, baza, (m) => m.v)).toEqual({ teraz: 90, wczesniej: 60 })
    expect(liczbyZmiany({ v: 100 }, { v: 60 }, null, (m) => m.v)).toEqual({ teraz: 100, wczesniej: 60 })
    expect(opisBezKont([konto])).toBe('bez Kursy')
    expect(opisBezKont([konto, konto])).toBe('bez 2 kont')
  })
})

describe('opisZakresu', () => {
  it('krótko: ten sam miesiąc, różne miesiące, inny rok niż raport', () => {
    expect(opisZakresu('2026-10-01', '2026-10-13', '2026')).toBe('1–13.10')
    expect(opisZakresu('2026-09-28', '2026-10-04', '2026')).toBe('28.09–4.10')
    expect(opisZakresu('2025-11-01', '2025-11-25', '2026')).toBe('1–25.11.2025')
    expect(opisZakresu('2025-12-25', '2026-01-07', '2026')).toBe('25.12.2025–7.01.2026')
    expect(opisZakresu('2026-10-05', '2026-10-05', '2026')).toBe('5.10')
  })
})
