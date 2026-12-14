// powiadomienie dla biura raz dziennie rano o nieopłaconych, które automat wkrótce anuluje (próg
// `unpaidWarningBusinessDays` z zasad rezerwacji, 0 wyłącza). Idzie istniejącym kanałem alertów: wiersz `Alert`
// (panel) i wysyłka na Zulip (`lib/powiadomienia/wysylka.ts`, grupa „Inne”). Jeden alert na dzień: `dedupeKey` z datą
// dnia, więc przebieg co 5 min (`rdzen-wygasanie`) nie powtarza wiadomości o tym samym zamówieniu tego samego dnia.
// Treść na Zulipie to etykieta rodzaju i `ref` (numery zamówień z kanału), bez danych klienta (lib/powiadomienia/tresc.ts).
import { getPolicy } from '../rdzen/polityka'
import { isBusinessDay, toWarsaw } from '../rdzen/kalendarz'
import { alert, type Db } from '../rdzen/stan'
import { nieoplaconePrzedAnulowaniem } from './nieoplacone-wymaga'

export const KIND_NIEOPLACONE_PRZED_ANULOWANIEM = 'NIEOPLACONE_PRZED_ANULOWANIEM'

/** Od tej godziny (czas polski) w dzień roboczy idzie powiadomienie dnia. */
export const GODZINA_OSTRZEZENIA = 8

/** Najwięcej numerów w `ref` alertu (reszta jako „+N”); `ref` na Zulipie i tak jest przycinany do 120 znaków. */
const NUMERY_W_REF = 8

export type WynikOstrzezenia =
  | { wynik: 'poza_oknem' | 'wylaczone' }
  | { wynik: 'pusto'; zamkniete: number }
  | { wynik: 'nowy' | 'juz_byl'; zamowien: number; zamkniete: number }

const kluczDnia = (dzien: string) => `${KIND_NIEOPLACONE_PRZED_ANULOWANIEM}:${dzien}`

/** `ref` alertu: numery zamówień z kanału po przecinku, nadmiar jako „(+N)”. */
export function refOstrzezenia(numery: string[], wszystkich: number): string {
  const widoczne = numery.slice(0, NUMERY_W_REF)
  const reszta = wszystkich - widoczne.length
  return widoczne.join(', ') + (reszta > 0 ? ` (+${reszta})` : '')
}

/**
 * Jedno powiadomienie dnia (dzień roboczy, od `GODZINA_OSTRZEZENIA`), tylko gdy lista jest niepusta. Zamyka alerty
 * z poprzednich dni (lista się zmienia, nieaktualny alert nie wisi na pulpicie); pusta lista zamyka też dzisiejszy.
 * Idempotentne: powtórzony przebieg tego dnia niczego nie wysyła drugi raz. `db` = klient firmy (RLS).
 */
export async function ostrzezNieoplaconePrzedAnulowaniem(db: Db, now: Date): Promise<WynikOstrzezenia> {
  const { day, msOfDay } = toWarsaw(now)
  if (!isBusinessDay(day) || msOfDay < GODZINA_OSTRZEZENIA * 3_600_000) return { wynik: 'poza_oknem' }
  const { unpaidWarningBusinessDays: dni } = await getPolicy(db)
  const klucz = kluczDnia(day)
  if (dni <= 0) {
    // wyłączone w zasadach: otwarte ostrzeżenia nie mają już sensu
    await db.alert.updateMany({ where: { kind: KIND_NIEOPLACONE_PRZED_ANULOWANIEM, closedAt: null }, data: { closedAt: now } })
    return { wynik: 'wylaczone' }
  }
  const lista = await nieoplaconePrzedAnulowaniem(db, now, dni, 1000)
  if (!lista.length) {
    const { count } = await db.alert.updateMany({ where: { kind: KIND_NIEOPLACONE_PRZED_ANULOWANIEM, closedAt: null }, data: { closedAt: now } })
    return { wynik: 'pusto', zamkniete: count }
  }
  const { count: zamkniete } = await db.alert.updateMany({
    where: { kind: KIND_NIEOPLACONE_PRZED_ANULOWANIEM, closedAt: null, NOT: { dedupeKey: klucz } },
    data: { closedAt: now },
  })
  const numery = lista.map((z) => z.numer)
  const wiadomosc = `Nieopłacone zamówienia (${lista.length}) anulują się automatycznie w ciągu ${dni === 1 ? '1 dnia roboczego' : `${dni} dni roboczych`}. Jeśli klient zapłacił przelewem, oznacz zamówienie jako opłacone. Numery: ${numery.join(', ')}`
  const nowy = await alert(db, KIND_NIEOPLACONE_PRZED_ANULOWANIEM, refOstrzezenia(numery, lista.length), wiadomosc, klucz)
  if (nowy) {
    // lista zamówień do porównań i widoku (nie trafia do wiadomości na Zulipie)
    await db.alert.updateMany({ where: { kind: KIND_NIEOPLACONE_PRZED_ANULOWANIEM, dedupeKey: klucz }, data: { data: { orderIds: lista.map((z) => z.id), numery } } })
  }
  return { wynik: nowy ? 'nowy' : 'juz_byl', zamowien: lista.length, zamkniete }
}
