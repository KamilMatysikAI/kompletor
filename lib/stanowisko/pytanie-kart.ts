// Treść pytania przed ponownym wydrukiem kart (panel, przeglądarka). Czysta funkcja na odpowiedzi
// POST /api/wydruki/karty/sprawdz, żeby tekst dało się sprawdzić testem bez przeglądarki. Pytanie czyta osoba
// z magazynu, często na wspólnym koncie, więc: ile zamówień ma kartę, które (z kiedy i od kogo) i co się stanie.
import { when } from '@/lib/panel/format'

export interface KartaZOdpowiedzi {
  id: string
  numer: string
  wydruk: number
  /** ISO */
  kiedy: string
  kto: string | null
}

export interface OdpowiedzSprawdzenia {
  juz: KartaZOdpowiedzi[]
  nowe: number
  wszystkie: number
}

export interface PytanieKart {
  tytul: string
  wstep: string
  /** „SK 1001: karta wydrukowana wczoraj 08:59, Magazyn” — najwyżej LIMIT_LISTY pozycji. */
  lista: string[]
  /** „i 5 więcej” albo null. */
  reszta: string | null
  ostrzezenie: string
  /** null = bez przycisku „tylko nowe” (jedno zamówienie albo wszystkie zaznaczone mają kartę). */
  tylkoNowe: string | null
  wszystkie: string
}

export const LIMIT_LISTY = 10

/** Opis ostatniego wydruku po ludzku: „wczoraj 08:59, Magazyn”. */
export function opisWydruku(k: Pick<KartaZOdpowiedzi, 'kiedy' | 'kto'>, now = new Date()): string {
  return `${when(new Date(k.kiedy), now)}${k.kto ? `, ${k.kto}` : ''}`
}

/**
 * Pytanie albo null, gdy żadne zamówienie nie ma karty (wtedy drukujemy od razu, bez dodatkowego kliknięcia).
 * `jedno` = wydruk z karty zamówienia: samo potwierdzenie, bez wyboru „tylko nowe”.
 */
export function pytanieKart(o: OdpowiedzSprawdzenia, opcje: { jedno?: boolean; now?: Date } = {}): PytanieKart | null {
  if (!o.juz.length) return null
  const now = opcje.now ?? new Date()
  const ostrzezenie = 'Ponowny wydruk unieważnia poprzednią kartę: jej kod kreskowy przestanie działać na stanowisku pakowania. Używaj nowej karty.'
  if (opcje.jedno || o.wszystkie === 1) {
    const k = o.juz[0]!
    return {
      tytul: 'Ta karta była już drukowana',
      wstep: `Karta zamówienia ${k.numer} była drukowana ${opisWydruku(k, now)}. Wydrukować ją ponownie?`,
      lista: [],
      reszta: null,
      ostrzezenie,
      tylkoNowe: null,
      wszystkie: 'Drukuj ponownie',
    }
  }
  const ile = o.juz.length
  const wstep =
    ile === o.wszystkie
      ? `Wszystkie zaznaczone zamówienia (${ile}) mają już wydrukowaną kartę.`
      : `${ile} z ${o.wszystkie} zaznaczonych zamówień ${ile === 1 ? 'ma' : 'mają'} już wydrukowaną kartę.`
  return {
    tytul: ile === o.wszystkie ? 'Karty są już wydrukowane' : 'Część kart jest już wydrukowana',
    wstep: ile === o.wszystkie ? wstep : `${wstep} Pozostałe ${o.nowe} jeszcze nie mają karty.`,
    lista: o.juz.slice(0, LIMIT_LISTY).map((k) => `${k.numer}: ${opisWydruku(k, now)}`),
    reszta: ile > LIMIT_LISTY ? `i ${ile - LIMIT_LISTY} więcej` : null,
    ostrzezenie,
    tylkoNowe: o.nowe > 0 ? `Drukuj tylko nowe (${o.nowe})` : null,
    wszystkie: `Drukuj wszystkie (${o.wszystkie})`,
  }
}
