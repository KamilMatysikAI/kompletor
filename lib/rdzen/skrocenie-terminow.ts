// Zasady rezerwacji → „Zastosuj także do nieopłaconych już złożonych”: przeliczenie terminów jednego
// zamówienia według bieżących zasad. Czysta funkcja, bez bazy; akcja serwerowa (skrocenie-terminow-zlozonych.ts) woła
// ją w podglądzie i drugi raz pod blokadą zamówienia przy wykonaniu.
//
// Reguły:
//  - tylko skrócenie: nowy termin anulowania nigdy nie jest późniejszy niż dotychczasowy (wydłużenie to osobna decyzja);
//  - podstawa to złożenie w kanale (`createdAtChannel`) i bieżące zasady razem z bieżącym trybem (zwykły albo dużego
//    ruchu): po przełączeniu na tryb z krótszym zwolnieniem starsze zamówienia też mogą dostać krótszy termin, a po
//    wyłączeniu trybu reguła „tylko skrócenie” nie pozwala niczego wydłużyć. Przy skróceniu zamówienie dostaje bieżący
//    tryb (`seasonMode` w wyniku, zapisywany do `termsSeasonMode`), żeby dalsze przeliczenia liczyły tym samym trybem;
//  - zamówienie, którego termin liczono od innej chwili (przywrócone po anulowaniu, pobranie cofnięte na nieopłacone,
//    nowy termin po wyjaśnieniu), zostaje bez zmian. Pierwsze rozpoznanie robi akcja serwerowa po zdarzeniach z historii
//    zamówienia; tu drugi bezpiecznik: termin nie jest „złożenie + N dni roboczych” dla żadnego N z dozwolonego zakresu;
//  - co najmniej jeden dzień roboczy zapasu od chwili zastosowania (`now`), żeby klient z przelewem w drodze nie został
//    anulowany w tej samej minucie; zapas nigdy nie wydłuża dotychczasowego terminu;
//  - przypomnienie już wysłane zostaje, niewysłane przesuwa się najwyżej na nowe przypomnienie z zasad (też tylko
//    wcześniej) i nigdy nie wypada po nowym terminie anulowania. Po nieudanej płatności online przypomnienie to poranne
//    pytanie o płatność (`failedOnlineRemindAt`): przy przyspieszeniu liczymy je tą samą funkcją, żeby mail nie wyszedł
//    o dowolnej porze.
import { addBusinessDays } from './kalendarz'
import { failedOnlineRemindAt, termsFor, type Policy } from './polityka'

/** Zakres dni roboczych w zasadach (savePolicy): do rozpoznania terminu liczonego od złożenia. */
const MAX_DNI = 30

export interface TerminyZamowienia {
  createdAtChannel: Date
  termsSeasonMode: boolean | null
  remindAt: Date | null
  reminderSentAt: Date | null
  reservationDeadline: Date | null
  /** znacznik nieudanej płatności online: przypomnienie to poranne pytanie o płatność */
  nieudanaPlatnoscOnline?: boolean
}

export type PowodBezZmian = 'brak-terminu' | 'inna-podstawa' | 'nie-krotszy'

export type Przeliczenie =
  | {
      zmiana: true
      remindAt: Date | null
      reservationDeadline: Date
      /** tryb, którym policzono nowy termin (bieżący tryb zasad), do zapisu w `termsSeasonMode` */
      seasonMode: boolean
      /** termin z zasad już minął: bez zapasu automat anulowałby zamówienie przy najbliższym przebiegu */
      poTerminie: boolean
      /** termin podniesiony do zapasu (jeden dzień roboczy od zastosowania) */
      zapas: boolean
    }
  | { zmiana: false; powod: PowodBezZmian }

/** Czy termin policzono od złożenia w kanale (złożenie + N dni roboczych, N z zakresu zasad). */
export function terminOdZlozenia(createdAtChannel: Date, termin: Date): boolean {
  const t = termin.getTime()
  for (let n = 0; n <= MAX_DNI; n++) {
    const kandydat = addBusinessDays(createdAtChannel, n).getTime()
    if (kandydat === t) return true
    if (kandydat > t) return false
  }
  return false
}

/** Najwcześniejszy dopuszczalny termin anulowania przy zastosowaniu zasad w chwili `now`. */
export function terminZapasu(now: Date): Date {
  return addBusinessDays(now, 1)
}

export function przeliczTerminy(o: TerminyZamowienia, policy: Policy, now: Date): Przeliczenie {
  const stary = o.reservationDeadline
  if (!stary) return { zmiana: false, powod: 'brak-terminu' }
  if (!terminOdZlozenia(o.createdAtChannel, stary)) return { zmiana: false, powod: 'inna-podstawa' }
  const zZasad = termsFor(o.createdAtChannel, policy)
  const zapasOd = terminZapasu(now)
  const zapas = zZasad.reservationDeadline < zapasOd
  const docelowy = zapas ? zapasOd : zZasad.reservationDeadline
  const nowy = docelowy < stary ? docelowy : stary
  if (nowy.getTime() >= stary.getTime()) return { zmiana: false, powod: 'nie-krotszy' }
  let remindAt = o.remindAt
  if (!o.reminderSentAt && remindAt) {
    if (o.nieudanaPlatnoscOnline) {
      // poranne pytanie o płatność: nie wcześniej niż rano po `now`; gdy nie mieści się przed nowym terminem, zwykłe
      // przypomnienie z zasad (jeśli jeszcze przed nami) albo sam termin anulowania
      if (remindAt > nowy) remindAt = failedOnlineRemindAt(o.createdAtChannel, policy, zZasad.remindAt, nowy, now)
    } else if (zZasad.remindAt < remindAt) remindAt = zZasad.remindAt
    if (remindAt > nowy) remindAt = nowy
  }
  return { zmiana: true, remindAt, reservationDeadline: nowy, seasonMode: zZasad.seasonMode, poTerminie: zZasad.reservationDeadline <= now, zapas }
}
