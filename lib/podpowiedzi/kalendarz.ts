// dopasowanie okna bieżącego do okna sprzed roku (podpowiedzi sprzedażowe, docs/podpowiedzi.md).
//
// Przesunięcie podstawowe to 364 dni (52 tygodnie): ten sam dzień tygodnia, więc okno rok temu ma tyle samo sobót
// i niedziel. Okno, w którym leżą kotwice handlowe (święta ruchome i stałe daty), przesuwa się tak, żeby kotwice
// trafiły na siebie (np. Wielkanoc 2026 ↔ 2025 = 350 dni). Kotwice o różnych przesunięciach w jednym oknie = 364.
// Po wyborze przesunięcia porównujemy zbiory kotwic w obu oknach: kalendarz jest
// „przybliżony”, gdy któraś kotwica jest tylko w jednym z okien (np. rok temu w oknie była Wielkanoc, w tym roku już
// minęła) albo wspólna kotwica leży w oknie rok temu przesunięta o więcej niż TOLERANCJA_DNI. Sama różnica przesunięć
// o dzień (Black Friday i Mikołajki) przy tych samych kotwicach w obu oknach nie jest przybliżeniem. Funkcje czyste.
import { addDays, easterSunday, type IsoDay } from '@/lib/rdzen/kalendarz'

export const PRZESUNIECIE_TYGODNIOWE = 364
/** wspólna kotwica przesunięta w oknie rok temu o więcej dni niż tyle = kalendarz przybliżony */
export const TOLERANCJA_DNI = 3

export interface Kotwica {
  nazwa: string
  dzien: IsoDay
}

/** Stałe daty handlowe (MM-DD): ogólne, niezależne od asortymentu firmy. */
const STALE: readonly [string, string][] = [
  ['01-21', 'Dzień Babci'],
  ['01-22', 'Dzień Dziadka'],
  ['02-14', 'Walentynki'],
  ['03-08', 'Dzień Kobiet'],
  ['05-26', 'Dzień Matki'],
  ['06-01', 'Dzień Dziecka'],
  ['06-23', 'Dzień Ojca'],
  ['10-14', 'Dzień Nauczyciela'],
  ['11-01', 'Wszystkich Świętych'],
  ['12-06', 'Mikołajki'],
  ['12-24', 'Wigilia'],
  ['12-31', 'Sylwester'],
]

/** Piątek po czwartym czwartku listopada. */
export function blackFriday(rok: number): IsoDay {
  const pierwszy = new Date(Date.UTC(rok, 10, 1)).getUTCDay() // 0 = niedziela
  const pierwszyCzwartek = 1 + ((4 - pierwszy + 7) % 7)
  return addDays(`${rok}-11-${String(pierwszyCzwartek).padStart(2, '0')}`, 22)
}

/** Kotwice handlowe roku w kolejności dat. */
export function kotwiceRoku(rok: number): Kotwica[] {
  const e = easterSunday(rok)
  const bf = blackFriday(rok)
  const out: Kotwica[] = [
    { nazwa: 'Tłusty Czwartek', dzien: addDays(e, -52) },
    { nazwa: 'Wielkanoc', dzien: e },
    { nazwa: 'Boże Ciało', dzien: addDays(e, 60) },
    { nazwa: 'Black Friday', dzien: bf },
    { nazwa: 'Cyber Monday', dzien: addDays(bf, 3) },
    ...STALE.map(([md, nazwa]) => ({ nazwa, dzien: `${rok}-${md}` })),
  ]
  return out.sort((a, b) => a.dzien.localeCompare(b.dzien))
}

const dni = (od: IsoDay, doDnia: IsoDay) => Math.round((Date.parse(`${doDnia}T00:00:00Z`) - Date.parse(`${od}T00:00:00Z`)) / 86_400_000)

export interface DopasowanieOkna {
  /** o ile dni wcześniej leży okno rok temu */
  przesuniecie: number
  od: IsoDay
  do: IsoDay
  /** kotwice w oknie bieżącym (z przesunięciem każdej) */
  kotwice: (Kotwica & { przesuniecie: number })[]
  /** nazwy kotwic w oknie rok temu (przy wybranym przesunięciu) */
  kotwiceRokTemu: string[]
  /** okna nie pasują do siebie kalendarzowo (opis w nagłówku pliku) */
  przyblizony: boolean
  /** różnice kalendarza po polsku (do zdania podpowiedzi); null = bez różnic */
  uwaga: string | null
}

const rokOkna = (od: IsoDay, doDnia: IsoDay) => [...new Set([Number(od.slice(0, 4)), Number(doDnia.slice(0, 4))])]
const wOknie = (od: IsoDay, doDnia: IsoDay) => (k: { dzien: IsoDay }) => k.dzien >= od && k.dzien <= doDnia
const lista = (n: string[]) => (n.length === 1 ? n[0]! : `${n.slice(0, -1).join(', ')} i ${n[n.length - 1]}`)

/** Okno rok temu dla okna bieżącego [od, do] wg kotwic (opis w nagłówku pliku). */
export function dopasujOkno(od: IsoDay, doDnia: IsoDay): DopasowanieOkna {
  const kotwice = rokOkna(od, doDnia)
    .flatMap((r) => {
      const poprzednie = new Map(kotwiceRoku(r - 1).map((k) => [k.nazwa, k.dzien]))
      return kotwiceRoku(r).map((k) => ({ ...k, przesuniecie: dni(poprzednie.get(k.nazwa)!, k.dzien) }))
    })
    .filter(wOknie(od, doDnia))
  const rozne = [...new Set(kotwice.map((k) => k.przesuniecie))]
  const przesuniecie = rozne.length === 1 ? rozne[0]! : PRZESUNIECIE_TYGODNIOWE
  const rtOd = addDays(od, -przesuniecie)
  const rtDo = addDays(doDnia, -przesuniecie)
  const kotwiceRokTemu = rokOkna(rtOd, rtDo).flatMap((r) => kotwiceRoku(r)).filter(wOknie(rtOd, rtDo))
  const nazwyTeraz = new Set(kotwice.map((k) => k.nazwa))
  const nazwyRokTemu = new Set(kotwiceRokTemu.map((k) => k.nazwa))
  const tylkoTeraz = [...nazwyTeraz].filter((n) => !nazwyRokTemu.has(n))
  const tylkoRokTemu = [...nazwyRokTemu].filter((n) => !nazwyTeraz.has(n))
  const przesuniete = kotwice.filter((k) => nazwyRokTemu.has(k.nazwa) && Math.abs(k.przesuniecie - przesuniecie) > TOLERANCJA_DNI).map((k) => k.nazwa)
  const uwagi: string[] = []
  if (tylkoRokTemu.length) uwagi.push(`rok temu porównywane okno obejmowało: ${lista(tylkoRokTemu)}, a tegoroczne nie`)
  if (tylkoTeraz.length) uwagi.push(`tegoroczne okno obejmuje: ${lista(tylkoTeraz)}, a porównywane okno rok temu nie`)
  if (przesuniete.length) uwagi.push(`w oknie rok temu w innym miejscu wypada: ${lista(przesuniete)}`)
  return {
    przesuniecie,
    od: rtOd,
    do: rtDo,
    kotwice,
    kotwiceRokTemu: kotwiceRokTemu.map((k) => k.nazwa),
    przyblizony: uwagi.length > 0,
    uwaga: uwagi.length ? uwagi.join('; ') : null,
  }
}

/** To samo przesunięcie dla innego okna (np. 14 dni przed szczytem rok temu, spójnie z oknem szczytu). */
export function przesun(od: IsoDay, doDnia: IsoDay, przesuniecie: number): { od: IsoDay; do: IsoDay } {
  return { od: addDays(od, -przesuniecie), do: addDays(doDnia, -przesuniecie) }
}
