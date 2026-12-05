// geometria wykresu słupkowego „sprzedaż w okresach” (ekran Raporty). Zasady dataviz jak wykres miesiąca
// (lib/panel/wykres.ts): jeden szereg, jeden kolor, jedna oś Y od zera, zaokrąglone końce słupków przy wartości, wartości
// w podpowiedzi i w tabeli pod wykresem (bez liczb nad słupkami), podpisy osi X rzadsze przy wielu okresach.
// okres porównania jako druga seria: poziomy znacznik (kreska w szerokości słupka) na wysokości wartości
// porównania, ta sama oś Y. Znacznik zamiast drugiego słupka: przy 31–92 dniach dwa słupki obok siebie byłyby po 2–3 px,
// a linia łącząca punkty sugerowałaby ciągłość tam, gdzie okres nie ma pary (29.02, nadmiar dni).
// Czysta funkcja — test w wykres-okresow.test.ts.
import { dniPary, dniSlownie, opisBezKont, opisZakresu, zmianaProcent } from '@/lib/api/raporty-porownanie'
import { niceStep } from './wykres'

export const WO = { W: 720, H: 220, L: 84, R: 8, T: 16, B: 26 }

export interface ZnacznikPorownania {
  x1: number
  x2: number
  y: number
}

export interface SlupekOkresu {
  i: number
  x: number
  w: number
  path: string
  wartosc: number
  podpis: string
  /** podpis osi pod tym słupkiem (co k-ty okres, zawsze pierwszy i ostatni nie nachodzą na siebie) */
  os: boolean
  /** znacznik wartości porównania; null = okres bez wartości porównania na wykresie */
  znacznik: ZnacznikPorownania | null
}

/**
 * dlaczego okres ma (albo nie ma) wartość porównania na wykresie.
 * `brak-trybu` = „Bez porównania”; `brak-danych` = cały okres porównania przed początkiem danych; `bez-pary` = okres
 * bez pary w dopasowaniu (np. 29.02 rok do roku, nadmiar dni); `niepelne` = para zaczyna się przed danymi kont raportu
 * (liczba w podpowiedzi i tabeli z dopiskiem, bez znacznika); `rozna-dlugosc` = para ma inną liczbę dni niż okres i
 * nie są to dwa pełne miesiące (29.02 doliczony do 28.02, dłuższy własny zakres): liczba z dopiskiem
 * „(2 dni wobec 1)”, bez znacznika i procentu; `jest` = znacznik na wykresie.
 */
export type StanPorownania = 'brak-trybu' | 'brak-danych' | 'bez-pary' | 'niepelne' | 'rozna-dlugosc' | 'jest'

export interface PunktPorownania {
  wartosc: number | null
  stan: StanPorownania
  /** tylko przy `rozna-dlugosc`: dni okresu (w zakresie) i dni pary */
  dni?: { teraz: number; wczesniej: number }
}

interface ParaOkresu {
  wartoscBrutto: number
  zamowien: number
  daneNiepelne: boolean
  od: string
  do: string
  /** miary kont porównywalnych (okres i para), gdy część kont nie ma danych za okres porównania: procent z nich */
  baza?: { teraz: { wartoscBrutto: number; zamowien: number }; wczesniej: { wartoscBrutto: number; zamowien: number }; bez?: string[] } | null
}

/**
 * wartości serii porównania z par okresów raportu (te same pary co tabela okresów). `zakres` (od, do,
 * podział raportu) włącza sprawdzenie liczby dni pary; bez niego (stare wywołania) para zawsze jest porównywalna.
 */
export function punktyPorownania(
  okresy: readonly { okres?: string; okresDo?: string; porownanie: ParaOkresu | null }[],
  poprzedni: { bezDanych: boolean } | null,
  miara: 'kwota' | 'liczba',
  zakres?: { od: string; do: string; grupuj: 'dzien' | 'tydzien' | 'miesiac' },
): PunktPorownania[] {
  return okresy.map((o) => {
    if (!poprzedni) return { wartosc: null, stan: 'brak-trybu' }
    if (poprzedni.bezDanych) return { wartosc: null, stan: 'brak-danych' }
    if (!o.porownanie) return { wartosc: null, stan: 'bez-pary' }
    if (o.porownanie.daneNiepelne) return { wartosc: null, stan: 'niepelne' }
    // para z `baza` (część kont bez danych za okres porównania) zostaje na wykresie: znacznik to suma okresu porównania,
    // legenda mówi, którego konta nie obejmuje, a procent w podpowiedzi liczy się z kont porównywalnych
    if (zakres && o.okres && o.okresDo) {
      const d = dniPary({ okres: o.okres, okresDo: o.okresDo }, zakres, o.porownanie, zakres.grupuj)
      if (!d.porownywalna) return { wartosc: null, stan: 'rozna-dlugosc', dni: { teraz: d.teraz, wczesniej: d.wczesniej } }
    }
    return { wartosc: miara === 'kwota' ? o.porownanie.wartoscBrutto : o.porownanie.zamowien, stan: 'jest' }
  })
}

/** Dopisek pary o innej liczbie dni: „(2 dni wobec 1)”. */
export function dopisekDni(d: { teraz: number; wczesniej: number }): string {
  return `(${dniSlownie(d.teraz)} wobec ${d.wczesniej})`
}

/**
 * dopisek porównania w podpowiedzi słupka: wartość porównania i zmiana w procentach albo
 * powód, dla którego jej nie ma (brak danych, brak pary, dane niepełne, inna liczba dni, zero w okresie porównania).
 */
export function podpowiedzPorownania(
  o: { wartoscBrutto: number; zamowien: number; porownanie: ParaOkresu | null },
  p: PunktPorownania,
  v: { miara: 'kwota' | 'liczba'; poprzedni: { od: string; do: string } | null; rok: string; fmt: (v: number) => string; procent: (v: number) => string; bezKont?: string },
): string {
  if (p.stan === 'brak-trybu' || !v.poprzedni) return ''
  if (p.stan === 'brak-danych') return `\nPorównanie (${opisZakresu(v.poprzedni.od, v.poprzedni.do, v.rok)}): brak danych`
  if (p.stan === 'bez-pary' || !o.porownanie) return '\nPorównanie: brak okresu do porównania'
  const b = o.porownanie
  const opis = opisZakresu(b.od, b.do, v.rok)
  const kwota = v.miara === 'kwota'
  const wczesniej = kwota ? b.wartoscBrutto : b.zamowien
  if (p.stan === 'niepelne') return `\nPorównanie (${opis}): ${v.fmt(wczesniej)} (dane niepełne)`
  if (p.stan === 'rozna-dlugosc' && p.dni) return `\nPorównanie (${opis}): ${v.fmt(wczesniej)} ${dopisekDni(p.dni)}`
  // część kont bez danych za okres porównania: procent z kont porównywalnych, liczba porównania zostaje sumą
  const f = (m: { wartoscBrutto: number; zamowien: number }) => (kwota ? m.wartoscBrutto : m.zamowien)
  const z = b.baza ? zmianaProcent(f(b.baza.teraz), f(b.baza.wczesniej)) : zmianaProcent(f(o), wczesniej)
  return `\nPorównanie (${opis}): ${v.fmt(wczesniej)}${z === null ? '' : ` · ${z > 0 ? '+' : z < 0 ? '−' : ''}${v.procent(Math.abs(z))}${b.baza ? ` ${b.baza.bez?.length ? opisBezKont(b.baza.bez) : (v.bezKont ?? '')}`.trimEnd() : ''}`}`
}

export function wykresOkresow(
  wartosci: { podpis: string; wartosc: number; porownanie?: number | null }[],
  maksPodpisow = 8,
): { siatka: { y: number; wartosc: number; baza: boolean }[]; slupki: SlupekOkresu[]; bazaY: number } {
  const n = Math.max(1, wartosci.length)
  const cw = (WO.W - WO.L - WO.R) / n
  const vmax = Math.max(0, ...wartosci.map((v) => Math.max(v.wartosc, v.porownanie ?? 0)))
  const step = niceStep(vmax)
  const top = step * (Math.floor(vmax / step) + 1)
  const y = (v: number) => WO.T + (WO.H - WO.T - WO.B) * (1 - Math.max(0, v) / top)
  const siatka = Array.from({ length: Math.round(top / step) + 1 }, (_, k) => ({ y: y(k * step), wartosc: k * step, baza: k === 0 }))
  const co = Math.max(1, Math.ceil(n / maksPodpisow))
  const f = (v: number) => v.toFixed(1)
  const bazaY = WO.H - WO.B
  const slupki = wartosci.map((v, i) => {
    const gap = cw > 8 ? 2 : 1 // odstęp 2 px między słupkami (powierzchnia), przy bardzo wąskich 1 px
    const x = WO.L + i * cw + gap
    const w = Math.max(1, cw - 2 * gap)
    const yy = y(v.wartosc)
    const r = Math.min(4, w / 2, Math.max(0, bazaY - yy))
    const path = v.wartosc > 0 ? `M${f(x)},${bazaY} V${f(yy + r)} Q${f(x)},${f(yy)} ${f(x + r)},${f(yy)} H${f(x + w - r)} Q${f(x + w)},${f(yy)} ${f(x + w)},${f(yy + r)} V${bazaY} Z` : ''
    const znacznik = v.porownanie === null || v.porownanie === undefined ? null : { x1: x, x2: x + w, y: y(v.porownanie) }
    return { i, x, w, path, wartosc: v.wartosc, podpis: v.podpis, os: i % co === 0, znacznik }
  })
  return { siatka, slupki, bazaY }
}
