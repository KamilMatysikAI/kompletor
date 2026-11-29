// Wpłata klienta przy zamówieniu, które nie jest opłacone w pełni: częściowa z kanału (`flags.wplataKanalu`) albo
// zapisana na karcie (`OrderPayment`). Wspólne dla rdzenia zamówień i toru faktur (odłożone anulowanie), bez importu
// `zamowienia.ts`, żeby nie było cyklu. Pieniądze klienta przy anulowanym zamówieniu zawsze zostawiają alert o zwrocie.
import type { Order, PaymentState } from '@prisma/client'
import { money } from '../panel/format'
import { flagsOf } from './rezerwacja'
import { alert, type Tx } from './stan'
import { normalizujWalute, WALUTA_DOMYSLNA, walutaZamowieniaPoId } from './waluta'

/** Alert „zwrot wpłaty” przy anulowanym zamówieniu, za które klient coś wpłacił (zamyka go zwrot zapisany na karcie). */
export const ALERT_ZWROT_WPLATY = 'ZWROT_WPLATY'
/** Alert płatności do anulowanego zamówienia (pełnej albo częściowej). */
export const ALERT_PLATNOSC_PO_ANULOWANIU = 'PLATNOSC_PO_ANULOWANIU'
/** Powód na zamówieniu anulowanym, do którego przyszła płatność. */
export const POWOD_PLATNOSC_PO_ANULOWANIU = 'płatność po anulowaniu'
/**
 * Początek powodu „Do wyjaśnienia” po terminie płatności przy częściowej wpłacie. Pełna wpłata zdejmuje każdy powód
 * z tym początkiem (kwoty w treści się zmieniają).
 */
export const PREFIKS_NIEDOPLATY = 'niedopłata po terminie'

const OPLACONE: readonly PaymentState[] = ['PAID', 'COD']

export const grosze = (v: { toString(): string } | number | string): number => Math.round(Number(v.toString()) * 100)

/** Kwota z walutą zamówienia („8,00 zł”, „957,00 CZK”), bo zamówienie nie ma pola waluty. Zwykłe spacje. */
export async function kwotaZWaluta(tx: Tx, orderId: string, gr: number): Promise<string> {
  return money(gr / 100, await walutaZamowieniaPoId(tx, orderId)).replace(/ /g, ' ')
}

/** Kwota częściowej wpłaty z kanału jako „12.34”; brak = kanał nie podał kwoty albo to nie wpłata częściowa. */
export function wplataZKanalu(input: { paymentState: PaymentState; paidAmount?: number | null }): string | undefined {
  const k = input.paidAmount
  return input.paymentState === 'PARTIAL' && typeof k === 'number' && Number.isFinite(k) && k > 0 ? k.toFixed(2) : undefined
}

/**
 * Wpłata klienta przy zamówieniu, które nie jest opłacone: częściowa z kanału (PARTIAL) plus wpłaty i dopłaty z karty
 * minus zwroty. null = brak wpłaty (zwykłe nieopłacone albo wpłata zwrócona w całości). `gr` null = kanał zgłosił
 * częściową wpłatę bez kwoty, a na karcie nic nie ma. Opłacone i pobranie: null (to nie jest „wpłata do zwrotu”).
 */
export async function wplataKlienta(tx: Tx, o: Pick<Order, 'id' | 'paymentState' | 'flags'>): Promise<{ gr: number | null } | null> {
  if (OPLACONE.includes(o.paymentState)) return null
  const wpisy = await tx.orderPayment.findMany({ where: { orderId: o.id }, select: { kind: true, amount: true } })
  const reczne = wpisy.reduce((s, w) => s + (w.kind === 'ZWROT' ? -grosze(w.amount) : grosze(w.amount)), 0)
  const kanal = flagsOf(o).wplataKanalu
  if (o.paymentState === 'PARTIAL') {
    if (kanal === undefined) return reczne < 0 ? null : { gr: reczne > 0 ? reczne : null }
    const gr = grosze(kanal) + reczne
    return gr > 0 ? { gr } : null
  }
  return reczne > 0 ? { gr: reczne } : null
}

/**
 * Alert z kwotą, która zastępuje poprzedni otwarty alert tego rodzaju przy zamówieniu: stary zamknięty (z kluczem
 * zwolnionym), nowy z aktualną treścią. Dzięki temu druga wpłata albo nowa kwota daje nowy alert także po zamknięciu
 * poprzedniego. Wołający pilnuje, żeby nie wołać przy niezmienionej kwocie.
 */
export async function alertZastepujacy(tx: Tx, kind: string, orderId: string, message: string, now: Date): Promise<void> {
  await tx.alert.updateMany({ where: { kind, ref: orderId, closedAt: null }, data: { closedAt: now, dedupeKey: null } })
  await alert(tx, kind, orderId, message)
}

/** Zamknięcie alertów o pieniądzach do zwrotu przy zamówieniu (zapłacone w pełni i wraca do realizacji albo zwrot zapisany). */
export async function zamknijAlertyZwrotu(tx: Tx, orderId: string, now: Date, rodzaje: readonly string[] = [ALERT_ZWROT_WPLATY, ALERT_PLATNOSC_PO_ANULOWANIU]): Promise<number> {
  const r = await tx.alert.updateMany({ where: { kind: { in: [...rodzaje] }, ref: orderId, closedAt: null }, data: { closedAt: now, dedupeKey: null } })
  return r.count
}

/** Waluta do danych zdarzenia (historia karty pokazuje kwoty w walucie zamówienia); PLN = bez pola. */
export async function walutaZdarzenia(tx: Tx, orderId: string): Promise<{ waluta?: string }> {
  const w = normalizujWalute(await walutaZamowieniaPoId(tx, orderId))
  return w === WALUTA_DOMYSLNA ? {} : { waluta: w }
}

/**
 * Anulowane zamówienie z wpłatą klienta (nieopłacone w pełni): alert „zwrot wpłaty” z kwotą, widoczny na Pulpicie
 * i w powiadomieniach. Zwraca dane do zdarzenia anulowania (`wplataDoZwrotu`, null = kanał nie podał kwoty) albo
 * pusty obiekt, gdy wpłaty nie ma.
 */
export async function alertZwrotuWplaty(tx: Tx, o: Pick<Order, 'id' | 'paymentState' | 'flags'>, now: Date): Promise<Record<string, string | null>> {
  const w = await wplataKlienta(tx, o)
  if (!w) return {}
  const ile = w.gr === null ? 'część kwoty (kwota w sklepie)' : await kwotaZWaluta(tx, o.id, w.gr)
  await alertZastepujacy(tx, ALERT_ZWROT_WPLATY, o.id, `Anulowane zamówienie z wpłatą klienta ${ile}: zwróć wpłatę i zapisz zwrot na karcie zamówienia (Płatność → „Zwrot wpłaty”)`, now)
  return { wplataDoZwrotu: w.gr === null ? null : (w.gr / 100).toFixed(2), ...(await walutaZdarzenia(tx, o.id)) }
}
