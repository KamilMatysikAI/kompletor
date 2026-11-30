// które nieopłacone zamówienia należą do „Wymaga działania”.
// Nieopłacone w terminie płatności prowadzi automat (`runReservationExpiry` w lib/rdzen/zamowienia.ts, co 5 min):
// przypomnienie o płatności, zwolnienie towaru po nieudanej płatności online, anulowanie po `reservationDeadline`
// (bez wpłaty klienta; z wpłatą „Do wyjaśnienia”).
// Człowiek ma ruch tylko wtedy, gdy:
//  - klient zapłacił część (PARTIAL): trzeba poprosić o dopłatę albo uznać wpłatę za pełną; po terminie automat nie
//    anuluje zamówienia z wpłatą, tylko przenosi je do „Do wyjaśnienia” (termin płatności zdjęty);
//  - termin płatności minął ponad `ZAPAS_PO_TERMINIE_MS` temu, a zamówienie dalej jest „Nowe” (automat go nie zamknął:
//    faktura w drodze, błąd anulowania);
//  - nieopłacone nie ma terminu płatności (automat go nigdy nie zamknie).
// Reszta nieopłaconych jest w widoku `nieoplacone` (kafel pulpitu „Nieopłacone z rezerwacją”).
import type { PaymentState, Prisma } from '@prisma/client'

/** Zapas po terminie płatności: automat anuluje co 5 min, więc po godzinie zamówienie „Nowe” to sprawa dla człowieka. */
export const ZAPAS_PO_TERMINIE_MS = 60 * 60_000

/** Nieopłacone „Nowe”, przy których ktoś z zespołu ma coś zrobić (część warunku „Wymaga działania”). */
export function warunekNieoplaconychDoDecyzji(now: Date): Prisma.OrderWhereInput {
  return {
    status: 'NOWE',
    OR: [{ paymentState: 'PARTIAL' }, { paymentState: 'UNPAID', OR: [{ reservationDeadline: null }, { reservationDeadline: { lte: new Date(now.getTime() - ZAPAS_PO_TERMINIE_MS) } }] }],
  }
}

/** Nieopłacone „Nowe” w terminie płatności, które prowadzi automat (dopełnienie powyższego wśród nieopłaconych „Nowych”). */
export function warunekNieoplaconychCzekajacych(now: Date): Prisma.OrderWhereInput {
  return { status: 'NOWE', paymentState: 'UNPAID', reservationDeadline: { gt: new Date(now.getTime() - ZAPAS_PO_TERMINIE_MS) } }
}

export interface NieoplaconeWiersz {
  status: string
  paymentState: PaymentState
  reservationDeadline: Date | null
}

/**
 * Powód w wierszu listy „co zrobić” dla nieopłaconego z „Wymaga działania”; null = nieopłacone czeka na wpłatę
 * (prowadzi je automat) albo zamówienie nie jest nieopłaconym „Nowym”. Ten sam warunek co `warunekNieoplaconychDoDecyzji`.
 */
export function powodNieoplaconego(o: NieoplaconeWiersz, now: Date): string | null {
  if (o.status !== 'NOWE') return null
  if (o.paymentState === 'PARTIAL') return 'niedopłata: poproś klienta o dopłatę albo oznacz jako opłacone'
  if (o.paymentState !== 'UNPAID') return null
  if (!o.reservationDeadline) return 'nieopłacone bez terminu płatności: sprawdź wpłatę albo anuluj zamówienie w sklepie'
  if (o.reservationDeadline.getTime() <= now.getTime() - ZAPAS_PO_TERMINIE_MS) return 'termin płatności minął, a zamówienie nie anulowało się samo: sprawdź wpłatę i historię zamówienia'
  return null
}
