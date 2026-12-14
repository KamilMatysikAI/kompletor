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
// nieopłacone, którym termin anulowania wypada w ciągu progu z zasad rezerwacji
// (`unpaidWarningBusinessDays`, dni robocze, 0 wyłącza), to też sprawa dla biura: wpłata przelewem tradycyjnym nie
// przychodzi sama ze sklepu, więc bez sygnału zamówienie opłacone anulowałoby się po cichu. Funkcje niżej przyjmują
// wtedy `granica` (= `granicaOstrzezenia`); bez niej zachowują się jak przed zmianą.
import type { Channel, PaymentState, Prisma } from '@prisma/client'
import { addBusinessDays } from '../rdzen/kalendarz'
import { getPolicy } from '../rdzen/polityka'
import type { Db, Tx } from '../rdzen/stan'
import { bramkaOnline, type StanBramkiOnline } from '../karta/bramka-online'

/** Zapas po terminie płatności: automat anuluje co 5 min, więc po godzinie zamówienie „Nowe” to sprawa dla człowieka. */
export const ZAPAS_PO_TERMINIE_MS = 60 * 60_000

/**
 * Do kiedy sięga ostrzeżenie „anuluje się wkrótce”: `now` + `dni` dni roboczych (ta sama godzina, `addBusinessDays`);
 * 0 (albo wartość niepoprawna) = ostrzeżenie wyłączone (null).
 */
export function granicaOstrzezenia(now: Date, dni: number): Date | null {
  if (!Number.isInteger(dni) || dni <= 0) return null
  return addBusinessDays(now, dni)
}

/** `granicaOstrzezenia` z progu w zasadach rezerwacji firmy (RLS); null = ostrzeżenie wyłączone (próg 0). */
export async function granicaZPolityki(db: Db | Tx, now: Date): Promise<Date | null> {
  return granicaOstrzezenia(now, (await getPolicy(db)).unpaidWarningBusinessDays)
}

/**
 * Nieopłacone „Nowe” (bez żadnej wpłaty), które automat anuluje w ciągu progu: termin anulowania w (now − zapas,
 * granica]. Bez zamówień z nieudaną płatnością online, którym towar już zwolniono (`stockReleasedAt`): klient dostał
 * pytanie o płatność, to inny tor (pkt 4 zadania). Zamówienie po terminie, ale jeszcze w zapasie automatu, zostaje na
 * liście (dopiero po zapasie przechodzi do „termin płatności minął”), więc między listami nie ma luki.
 */
export function warunekAnulujaSieWkrotce(now: Date, granica: Date): Prisma.OrderWhereInput {
  return {
    status: 'NOWE',
    paymentState: 'UNPAID',
    stockReleasedAt: null,
    reservationDeadline: { gt: new Date(now.getTime() - ZAPAS_PO_TERMINIE_MS), lte: granica },
  }
}

/**
 * Nieopłacone „Nowe”, przy których ktoś z zespołu ma coś zrobić (część warunku „Wymaga działania”). Z `granica`
 * dochodzą te, które anulują się w ciągu progu (`warunekAnulujaSieWkrotce`).
 */
export function warunekNieoplaconychDoDecyzji(now: Date, granica?: Date | null): Prisma.OrderWhereInput {
  const or: Prisma.OrderWhereInput[] = [
    { paymentState: 'PARTIAL' },
    { paymentState: 'UNPAID', OR: [{ reservationDeadline: null }, { reservationDeadline: { lte: new Date(now.getTime() - ZAPAS_PO_TERMINIE_MS) } }] },
  ]
  if (granica) {
    const { status: _s, ...wkrotce } = warunekAnulujaSieWkrotce(now, granica)
    or.push(wkrotce)
  }
  return { status: 'NOWE', OR: or }
}

/**
 * Nieopłacone „Nowe” w terminie płatności, które prowadzi automat (dopełnienie powyższego wśród nieopłaconych „Nowych”).
 * Z `granica` bez tych, które anulują się w ciągu progu (te są „do decyzji”).
 */
export function warunekNieoplaconychCzekajacych(now: Date, granica?: Date | null): Prisma.OrderWhereInput {
  const w: Prisma.OrderWhereInput = { status: 'NOWE', paymentState: 'UNPAID', reservationDeadline: { gt: new Date(now.getTime() - ZAPAS_PO_TERMINIE_MS) } }
  if (!granica) return w
  // dopełnienie `warunekAnulujaSieWkrotce`: termin za progiem albo towar już zwolniony po nieudanej płatności online
  return { ...w, OR: [{ reservationDeadline: { gt: granica } }, { stockReleasedAt: { not: null } }] }
}

export interface NieoplaconeWiersz {
  status: string
  paymentState: PaymentState
  reservationDeadline: Date | null
  /** Nieudana płatność online: kiedy zwolniono towar (null = nie zwolniono). Potrzebne tylko z `granica`. */
  stockReleasedAt?: Date | null
}

/** Ten sam warunek co `warunekAnulujaSieWkrotce`, dla jednego wiersza (testy i lista bez drugiego zapytania). */
export function anulujeSieWkrotce(o: NieoplaconeWiersz, now: Date, granica: Date | null | undefined): boolean {
  if (!granica || o.status !== 'NOWE' || o.paymentState !== 'UNPAID' || !o.reservationDeadline || o.stockReleasedAt) return false
  const t = o.reservationDeadline.getTime()
  return t > now.getTime() - ZAPAS_PO_TERMINIE_MS && t <= granica.getTime()
}

/**
 * Powód w wierszu listy „co zrobić” dla nieopłaconego z „Wymaga działania”; null = nieopłacone czeka na wpłatę
 * (prowadzi je automat) albo zamówienie nie jest nieopłaconym „Nowym”. Ten sam warunek co `warunekNieoplaconychDoDecyzji`.
 */
export function powodNieoplaconego(o: NieoplaconeWiersz, now: Date, granica?: Date | null): string | null {
  if (o.status !== 'NOWE') return null
  if (o.paymentState === 'PARTIAL') return 'niedopłata: poproś klienta o dopłatę albo oznacz jako opłacone'
  if (o.paymentState !== 'UNPAID') return null
  if (!o.reservationDeadline) return 'nieopłacone bez terminu płatności: sprawdź wpłatę albo anuluj zamówienie w sklepie'
  if (o.reservationDeadline.getTime() <= now.getTime() - ZAPAS_PO_TERMINIE_MS) return 'termin płatności minął, a zamówienie nie anulowało się samo: sprawdź wpłatę i historię zamówienia'
  if (anulujeSieWkrotce(o, now, granica)) return 'anuluje się samo po terminie płatności: jeśli klient zapłacił przelewem, oznacz jako opłacone'
  return null
}

export interface NieoplacononePrzedAnulowaniem {
  id: string
  kanal: Channel
  channelAccountId: string
  /** Numer z kanału (numer opisowy, gdy kanał go podał), inaczej id zamówienia w kanale. */
  numer: string
  kwota: string
  waluta: string
  sposobPlatnosci: string
  termin: Date
  /** Bramka online nieudana albo niepotwierdzona: zamiast przycisku odnośnik do formularza na karcie. */
  bramkaOnline: StanBramkiOnline | null
}

/** Najwięcej wierszy listy (pulpit, powiadomienie); więcej = „i N innych” po stronie widoku. */
export const LIMIT_LISTY_PRZED_ANULOWANIEM = 50

/**
 * Lista „Nieopłacone, anulują się w ciągu progu” (pulpit, powiadomienie dla biura): numer, kwota, sposób płatności,
 * termin, od najbliższego terminu. Pusta, gdy próg = 0. `dni` = `unpaidWarningBusinessDays` z zasad firmy.
 */
export async function nieoplaconePrzedAnulowaniem(db: Db | Tx, now: Date, dni: number, limit = LIMIT_LISTY_PRZED_ANULOWANIEM): Promise<NieoplacononePrzedAnulowaniem[]> {
  const granica = granicaOstrzezenia(now, dni)
  if (!granica) return []
  const rows = await db.order.findMany({
    where: warunekAnulujaSieWkrotce(now, granica),
    orderBy: [{ reservationDeadline: 'asc' }, { id: 'asc' }],
    take: limit,
    select: { id: true, channel: true, channelAccountId: true, externalId: true, channelNumber: true, totalGross: true, currency: true, paymentMethod: true, reservationDeadline: true, paymentState: true, flags: true },
  })
  return rows.map((r) => ({
    id: r.id,
    kanal: r.channel,
    channelAccountId: r.channelAccountId,
    numer: r.channelNumber ?? r.externalId,
    kwota: r.totalGross.toFixed(2),
    waluta: r.currency,
    sposobPlatnosci: r.paymentMethod,
    termin: r.reservationDeadline!, // warunek wyklucza brak terminu
    bramkaOnline: bramkaOnline(r),
  }))
}
