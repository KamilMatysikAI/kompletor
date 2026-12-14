// Przyjęcie zamówienia z dowolnego kanału, płatność, anulowanie, edycja, wygasanie nieopłaconych
// (spec 3.1–3.3, 3.5, 3.7, 5.2, 5.3, 7.3). Bez wywołań zewnętrznych w transakcjach: maile, kanały i faktury
// idą przez outbox / osobne zadania. Dane osobowe nie wchodzą do rdzenia (OrderContact to adaptery, F2).
import { Prisma, type Carrier, type Channel, type Order, type OrderStatus, type PaymentState, type ShippingModule } from '@prisma/client'
import { organizationIdOf } from '../db'
import { zapisKlientaWlaczony, zaplanujZapisKlienta } from '../klienci/kolejka'
import { daneKlientaUsuniete } from '../klienci/usuniete'
import { isLocalLine } from './brakuje'
import { POWOD_ZMIANY_W_KANALE, zmianyWKanale } from './edycja'
import { addBusinessDays } from './kalendarz'
import { failedOnlineRemindAt, getPolicy, onlineConfirmingExpiresAt, stockReleaseAtFor, termsFor, type Policy, type Terms } from './polityka'
import { zwolnijKoszykPoStatusie } from '../koszyki/zwolnienie'
import { ALERT_LINK_NIEPRZYWROCONY, przywrocLinki, uniewaznij } from '../cyfrowe/dostarczenia'
import { anulujLinkiZamowieniaTx, POWOD_ANULOWANIA_ZAMOWIENIA, POWOD_POBRANIA } from '../platnosci-online/anulowanie'
import { fakturaZBl } from './faktura-bl'
import { BEZ_CELU_SCIEZKI, zamknijSciezkeTx } from './sciezka-cel'
import { wydajZMagazynuWlasnegoInTx } from './rozchod'
import { forcePushForOrder, forcePushPresaleUnlimited } from './propagacja'
import { loadCarrierRules } from './przewoznicy'
import { alertyPrzedsprzedazyPoTerminie } from './przydzial'
import { normalizujWalute } from './waluta'
import { zmienWaluteZamowienia } from './zmiana-waluty'
import { decyzjaAnulowaniaPrzywroconego, POWOD_ANULOWANE_W_SKLEPIE_PO_PRZYWROCENIU, ZDARZENIE_ANULOWANIE_POMINIETE } from './otwarcie-przywroconego'
import {
  ALERT_PLATNOSC_PO_ANULOWANIU,
  ALERT_ZWROT_WPLATY,
  alertZastepujacy,
  alertZwrotuWplaty,
  grosze,
  kwotaZWaluta,
  POWOD_PLATNOSC_PO_ANULOWANIU,
  PREFIKS_NIEDOPLATY,
  wplataKlienta,
  walutaZdarzenia,
  wplataZKanalu,
  zamknijAlertyZwrotu,
} from './wplata-klienta'
import {
  addReservation,
  clarifyReasons,
  type Flags,
  flagsOf,
  hasOpenPresaleShortage,
  hasOpenShortage,
  hintAllocate,
  mergeFlags,
  productsOfOrder,
  reduceUnits,
  releaseOrder,
  reserveUnits,
  withReasons,
} from './rezerwacja'
import {
  alert,
  advisoryLock,
  type CatalogEntry,
  type Db,
  DEFAULT_WAREHOUSE,
  loadCatalog,
  orderLockKey,
  partsOf,
  runTx,
  StockBook,
  type Tx,
} from './stan'
import { BEFORE_PICKING, carrierFor, czekaWZk, initialStatus, ON_CARD, TransitionError } from './statusy'

export interface Ctx {
  now?: Date
  /** Zegar „teraz” po operacji zewnętrznej (np. chwila odpowiedzi wFirmy); domyślnie new Date(), w testach wirtualny. */
  clock?: () => Date
  warehouseId?: string
  actorId?: string
  /**
   * Tylko ingestOrder: zamówienie o tym numerze już istnieje, a treść jest inna (nie DUPLIKAT) = OrderExistsError zamiast
   * nowej wersji; transakcja się wycofuje (bez InboundEvent). Publiczne API: system zewnętrzny nie
   * edytuje zamówienia po cichu.
   */
  onlyNew?: boolean
}

export interface IncomingLine {
  externalLineId: string
  /** Bezpośrednio produkt (zamówienie ręczne); wtedy `qty` w jednostce bazowej produktu (zestaw: sztuki zestawu). */
  productId?: string | null
  /** Oferta kanału; `qty` w sztukach oferty, przeliczane przez `qtyBasePerOffer`. */
  offerExternalId?: string | null
  qty: number
  unitPriceGross: number
  vatRate?: string | null
  /** opis pozycji z kanału (nazwa, SKU, EAN); opisowy, nie wpływa na rezerwacje ani na wykrywanie zmian. */
  name?: string | null
  sku?: string | null
  ean?: string | null
  /**
   * wybory klienta przy pozycji (np. „Mielenie kawy” = „Pełne ziarna”); opisowe jak `name`. Brak pola = kanał nie
   * czyta opcji (zapisanych nie ruszamy), null/pusta lista = brak opcji w kanale (zapisane czyścimy).
   */
  options?: readonly { name: string; value: string }[] | null
}

export interface IncomingOrder {
  source: string // np. woo-poll, woo-webhook, allegro-events, panel
  eventKey?: string
  channel: Channel
  channelAccountId: string
  externalId: string
  externalRevision?: string | null
  channelStatusRank?: number | null
  cancelled?: boolean
  createdAtChannel: Date
  paymentState: PaymentState
  paymentMethod: string
  /** Kanał: płatność bramką online nieudana albo nieukończona (ChannelOrder.paymentFailedOnline). Krótka rezerwacja z zasad firmy. */
  paymentFailedOnline?: boolean
  /** Kanał: klient wciąż płaci w bramce (ChannelOrder.paymentOnlineInProgress); dolna granica krótkiej rezerwacji. */
  paymentOnlineInProgress?: boolean
  /** Kanał: bramka online potwierdza wpłatę (ChannelOrder.paymentOnlineConfirming); zdejmuje krótką rezerwację. */
  paymentOnlineConfirming?: boolean
  /** Kanał: metoda offline (przelew tradycyjny, czek, pobranie); zdejmuje krótką rezerwację po nieudanej płatności. */
  paymentOffline?: boolean
  paymentBankTransfer?: boolean
  paidAmount?: number | null
  paidAt?: Date
  paidCurrency?: string
  totalGross: number
  /**
   * Waluta kwot (kod z kanału albo z API; normalizacja jak przy odczycie: wielkie litery, pusty = PLN). Brak pola przy
   * nowym zamówieniu = waluta kopii zamówienia kanału o tym samym kluczu, bez kopii PLN. Kolejna rewizja z kanału z
   * inną walutą zmienia ją zamówieniu i jego paczkom dodatkowym.
   */
  currency?: string | null
  deliveryMethod?: string | null
  wantInvoiceNip?: boolean
  /** numer zamówienia w kanale (gdy inny niż externalId) i koszt wysyłki brutto; opisowe. */
  channelNumber?: string | null
  shippingCostGross?: number | null
  dispatchDue?: string | null
  /**
   * przewoźnik wybrany przez człowieka albo integratora (zamówienie ręczne, API ogólne) zamiast dopasowania
   * `deliveryMethod` do reguł. Moduł wysyłki z pierwszej reguły firmy z tym przewoźnikiem; brak reguły = ValidationError.
   * Tylko przy pierwszym przyjęciu (nowe zamówienie); zamówienie bez wysyłki (same e-booki) i tak dostaje BEZ_WYSYLKI.
   */
  carrier?: Carrier | null
  /** źródło zamówienia (np. „Telefon”), opisowe; tylko przy pierwszym przyjęciu. */
  sourceLabel?: string | null
  lines: IncomingLine[]
}

export type IngestOutcome = 'NOWE' | 'ZMIANA' | 'DUPLIKAT' | 'PRZESTARZALE'

export interface IngestResult {
  orderId: string | null
  outcome: IngestOutcome
  reservedUnits: number
  shortUnits: number
  status?: OrderStatus
}

export class ValidationError extends Error {}

/** Zamówienie o tym numerze już jest, a wywołujący zażądał wyłącznie nowego (Ctx.onlyNew). */
export class OrderExistsError extends Error {
  constructor(
    readonly orderId: string,
    readonly status: string,
  ) {
    super('zamówienie o tym numerze już istnieje z inną treścią')
  }
}

const PAID_STATES: PaymentState[] = ['PAID', 'COD']
export const isPaid = (p: PaymentState) => PAID_STATES.includes(p)

type PlatnoscPrzyjecia = Pick<IncomingOrder, 'paymentState' | 'paymentMethod' | 'paymentBankTransfer'>

export function statusPrzyjeciaZk(o: PlatnoscPrzyjecia) {
  const przelew = o.paymentBankTransfer ?? /^(?:bacs|wire_transfer(?: \([^)]+\))?|przelew(?: tradycyjny| bankowy| na konto)?)$/i.test(o.paymentMethod.trim())
  return isPaid(o.paymentState) || przelew
    ? { status: 'DO_REALIZACJI', companyStatus: 'ZK' } as const
    : { status: 'NOWE', companyStatus: null } as const
}

async function przyjecieZk(tx: Tx, o: PlatnoscPrzyjecia & { channel: Channel }) {
  if (o.channel !== 'WOO' && o.channel !== 'ALLEGRO') return null
  const def = await tx.orderStatusDef.findFirst({ where: { key: 'ZK', active: true, baseStatus: 'DO_REALIZACJI' }, select: { key: true } })
  return def ? statusPrzyjeciaZk(o) : null
}

function platnoscKanalu(o: IncomingOrder): Flags['platnoscKanalu'] {
  if ((o.channel !== 'WOO' && o.channel !== 'ALLEGRO') || (o.paymentState !== 'PAID' && o.paymentState !== 'PARTIAL')) return
  if (!o.paidAt && o.paidAmount == null) return
  const kwota = o.paidAmount ?? (o.channel === 'WOO' && o.paymentState === 'PAID' ? o.totalGross : undefined)
  return { data: o.paidAt?.toISOString(), kwota: kwota?.toFixed(2), waluta: o.paidCurrency ?? o.currency ?? undefined }
}

/** Walidacja na wejściu: śmieci nie wchodzą do transakcji (zasada 5 roli soft). */
export function validateIncoming(o: IncomingOrder): void {
  if (!o.externalId?.trim()) throw new ValidationError('brak externalId')
  if (!o.channelAccountId?.trim()) throw new ValidationError('brak channelAccountId')
  if (!o.eventKey && !o.externalRevision) throw new ValidationError('brak externalRevision i eventKey (zdarzenie nie dałoby się odróżnić od poprzedniego)')
  if (!(o.createdAtChannel instanceof Date) || Number.isNaN(o.createdAtChannel.getTime())) throw new ValidationError('zła data zamówienia')
  if (!Number.isFinite(o.totalGross) || o.totalGross < 0) throw new ValidationError('zła kwota zamówienia')
  const seen = new Set<string>()
  for (const l of o.lines) {
    if (!l.externalLineId) throw new ValidationError('pozycja bez externalLineId')
    if (seen.has(l.externalLineId)) throw new ValidationError(`zdublowana pozycja ${l.externalLineId}`)
    seen.add(l.externalLineId)
    if (!Number.isInteger(l.qty) || l.qty <= 0 || l.qty > 1_000_000) throw new ValidationError(`zła ilość w pozycji ${l.externalLineId}`)
    if (!Number.isFinite(l.unitPriceGross) || l.unitPriceGross < 0) throw new ValidationError(`zła cena w pozycji ${l.externalLineId}`)
    // Zamówienie ręczne (panel): pozycja zawsze z katalogu, bez wolnego tekstu ani oferty. Pozycja bez
    // produktu nie zdjęłaby stanu (dziś tak gubią się sprzedaże hurtowe dodane w BL z ręki).
    if ((o.channel === 'RECZNE' || o.channel === 'EASYTOOLS') && (!l.productId || l.offerExternalId)) // EASYTOOLS przez API też tylko z katalogu
      throw new ValidationError(`zamówienie ręczne: pozycja ${l.externalLineId} musi wskazywać produkt z katalogu`)
  }
}

/** RECZNE: każdy wskazany produkt musi istnieć w katalogu firmy (bez cichego „niezmapowana oferta”). */
function assertManualFromCatalog(o: IncomingOrder, cat: Map<string, CatalogEntry>): void {
  if (o.channel !== 'RECZNE' && o.channel !== 'EASYTOOLS') return // EASYTOOLS jak RECZNE
  for (const l of o.lines)
    if (!cat.has(l.productId!)) throw new ValidationError(`zamówienie ręczne: produkt ${l.productId} pozycji ${l.externalLineId} spoza katalogu`)
}

/** Porównanie rewizji: liczbowo, gdy obie są liczbami; inaczej leksykalnie (daty ISO). */
export function compareRevision(a: string | null | undefined, b: string | null | undefined): number {
  if (a == null || b == null) return 0
  const na = Number(a)
  const nb = Number(b)
  if (Number.isFinite(na) && Number.isFinite(nb) && a.trim() !== '' && b.trim() !== '') return na === nb ? 0 : na < nb ? -1 : 1
  return a === b ? 0 : a < b ? -1 : 1
}

interface ResolvedLine {
  externalLineId: string
  offerId: string | null
  productId: string | null
  qtyBase: number // sztuki zestawu dla BUNDLE, jednostka bazowa dla STOCKED; dla niezmapowanej: qty z kanału
  /** ilość z kanału (sztuki oferty) przy pozycji z ofertą, null przy pozycji wprost z produktem. */
  qtyChannel: number | null
  unitPriceGross: number
  vatRate: string | null
}

async function resolveLines(tx: Tx, o: IncomingOrder): Promise<ResolvedLine[]> {
  const offerIds = o.lines.map((l) => l.offerExternalId).filter((x): x is string => !!x)
  const offers = offerIds.length
    ? await tx.channelOffer.findMany({
        where: { channel: o.channel, channelAccountId: o.channelAccountId, externalId: { in: offerIds }, active: true },
        select: { id: true, externalId: true, productId: true, qtyBasePerOffer: true },
      })
    : []
  const byExt = new Map(offers.map((x) => [x.externalId, x]))
  return o.lines.map((l) => {
    if (l.productId) {
      return { externalLineId: l.externalLineId, offerId: null, productId: l.productId, qtyBase: l.qty, qtyChannel: null, unitPriceGross: l.unitPriceGross, vatRate: l.vatRate ?? null }
    }
    const off = l.offerExternalId ? byExt.get(l.offerExternalId) : undefined
    return {
      externalLineId: l.externalLineId,
      offerId: l.offerExternalId ?? null,
      productId: off?.productId ?? null,
      qtyBase: off ? l.qty * off.qtyBasePerOffer : l.qty,
      qtyChannel: l.offerExternalId ? l.qty : null,
      unitPriceGross: l.unitPriceGross,
      vatRate: l.vatRate ?? null,
    }
  })
}

// ─── Opis z kanału ────────────────────────────────────

/** Tekst opisowy z kanału: przycięty, pusty = null. */
export function tekstOpisu(v: string | null | undefined, max = 500): string | null {
  const t = typeof v === 'string' ? v.trim() : ''
  return t ? t.slice(0, max) : null
}

/** Kwota opisowa (koszt wysyłki): liczba ≥ 0 jako tekst z 2 miejscami, inaczej null. */
export function kwotaOpisu(v: number | null | undefined): string | null {
  return typeof v === 'number' && Number.isFinite(v) && v >= 0 && v < 1e9 ? v.toFixed(2) : null
}

export function opisPozycji(l: Pick<IncomingLine, 'name' | 'sku' | 'ean'> | undefined): { channelName: string | null; channelSku: string | null; channelEan: string | null } {
  return { channelName: tekstOpisu(l?.name), channelSku: tekstOpisu(l?.sku, 200), channelEan: tekstOpisu(l?.ean, 20) }
}

/** Opcja pozycji zapisana w `OrderLine.channelOptions` (JSON: lista `{ name, value }` w kolejności z kanału). */
export type OpcjaPozycji = { name: string; value: string }

/**
 * opcje pozycji do zapisu: tylko pary tekstów niepustych, przycięte (nazwa 100, wartość 300 znaków, najwyżej 20).
 * undefined = kanał nie podał pola (nie ruszamy zapisanych); null = brak opcji.
 */
export function opcjePozycji(l: Pick<IncomingLine, 'options'> | undefined): OpcjaPozycji[] | null | undefined {
  const o = l?.options
  if (o === undefined) return undefined
  if (!Array.isArray(o)) return null
  const wynik: OpcjaPozycji[] = []
  for (const x of o as unknown[]) {
    if (wynik.length >= 20) break
    if (!x || typeof x !== 'object') continue
    const name = tekstOpisu((x as Record<string, unknown>)['name'] as string, 100)
    const value = tekstOpisu((x as Record<string, unknown>)['value'] as string, 300)
    if (name && value) wynik.push({ name, value })
  }
  return wynik.length ? wynik : null
}

/** zapisane `channelOptions` jako lista opcji (śmieci w JSON = null); do porównań i widoków. */
export function opcjeZapisane(v: unknown): OpcjaPozycji[] | null {
  return Array.isArray(v) ? opcjePozycji({ options: v as OpcjaPozycji[] }) ?? null : null
}

/** pole `channelOptions` przy tworzeniu pozycji: tylko gdy są opcje (Json? bez wartości = NULL w bazie). */
export function opcjeDoUtworzenia(l: Pick<IncomingLine, 'options'> | undefined): { channelOptions?: OpcjaPozycji[] } {
  const o = opcjePozycji(l)
  return o ? { channelOptions: o } : {}
}

export interface OpisZKanalu {
  channelNumber?: string | null
  shippingCostGross?: number | null
  /**
   * wartość zamówienia brutto z kanału. Zapisywana tylko, dopóki kwoty zamówienia są otwarte
   * (`kwotyZKanaluOtwarte`): sklep potrafi pokazać zamówienie, zanim policzy sumę (zamówienie z REST: najpierw 0).
   */
  totalGross?: number | null
  /** `unitPriceGross` = cena brutto za sztukę oferty w kanale (jak przy przyjęciu); brak = cena nieznana, bez porównania. */
  lines: { externalLineId: string; name?: string | null; sku?: string | null; ean?: string | null; options?: readonly { name: string; value: string }[] | null; unitPriceGross?: number | null }[]
}

/** Zdarzenie w historii: cena pozycji poprawiona odczytem z kanału przy otwartych kwotach. */
export const ZDARZENIE_CENY_Z_KANALU = 'CENA_Z_KANALU'
/** Zdarzenie w historii: cena pozycji w kanale inna niż w Kompletorze przy zamkniętych kwotach, bez zmiany ceny. */
export const ZDARZENIE_CENY_W_KANALE_INNEJ = 'CENA_W_KANALE_INNA'

/** Pozycja z kanału, której cena w kanale różni się od ceny odniesienia (grosze jako tekst „12.34”). */
export type RoznicaCeny = {
  pozycja: string
  z: string
  na: string
}

/**
 * różnice cen pozycji z kanału (czysta funkcja). Porównanie tylko pozycji obecnych w Kompletorze i w kanale:
 * bez usuniętych, bez pozycji z karty i zamienników (`isLocalLine`), bez pozycji, której kanał nie podał ceny. Cena
 * odniesienia = `odniesienie[externalLineId]` (zapamiętana cena kanału), a bez wpisu cena pozycji. Porównanie co do grosza
 * (adaptery zaokrąglają cenę za sztukę do grosza, ten sam odczyt daje tę samą cenę).
 */
export function rozniceCen(
  linie: { externalLineId: string; unitPriceGross: { toString(): string } | number; removed: boolean }[],
  zKanalu: readonly { externalLineId: string; unitPriceGross?: number | null }[],
  odniesienie: Record<string, string> = {},
): RoznicaCeny[] {
  const gr = (v: { toString(): string } | number) => Math.round(Number(v.toString()) * 100)
  const kanal = new Map(zKanalu.map((l) => [l.externalLineId, l.unitPriceGross]))
  const out: RoznicaCeny[] = []
  for (const l of linie) {
    if (l.removed || isLocalLine(l)) continue
    const c = kanal.get(l.externalLineId)
    if (typeof c !== 'number' || !Number.isFinite(c) || c < 0 || c >= 1e9) continue
    const ref = odniesienie[l.externalLineId]
    const zGr = ref !== undefined && Number.isFinite(Number(ref)) ? gr(ref) : gr(l.unitPriceGross)
    const naGr = Math.round(c * 100)
    if (zGr !== naGr) out.push({ pozycja: l.externalLineId, z: (zGr / 100).toFixed(2), na: (naGr / 100).toFixed(2) })
  }
  return out
}

/** Powód „Do wyjaśnienia” przy cenie zmienionej w kanale po zamknięciu kwot (tekst dla obsługi, bez żargonu). */
export function powodZmianyCeny(r: readonly RoznicaCeny[]): string {
  const zl = (v: string) => `${v.replace('.', ',')} zł`
  return `cena pozycji zmieniona w sklepie po przyjęciu, Kompletor zostawił poprzednią: ${r.map((x) => `${x.pozycja} ${zl(x.z)} → ${zl(x.na)}`).join(', ')}`.slice(0, 400)
}

export function opisZWejscia(i: IncomingOrder): OpisZKanalu {
  return { channelNumber: i.channelNumber, shippingCostGross: i.shippingCostGross, totalGross: i.totalGross, lines: i.lines }
}

/** Zdarzenie w historii: wartość zamówienia (i koszt wysyłki) poprawione odczytem z kanału. */
export const ZDARZENIE_KWOTY_Z_KANALU = 'KWOTA_Z_KANALU'

type ZamowienieDoKwot = Pick<Order, 'id' | 'status' | 'statusBeforeClarify' | 'paymentState' | 'totalGross' | 'parentOrderId' | 'blOrderId' | 'externalId' | 'flags'>

/**
 * czy wartość zamówienia i koszt wysyłki mogą jeszcze iść za kanałem. Tak tylko, gdy nic jeszcze na nich nie
 * stoi: zamówienie główne (paczka dodatkowa liczy kwotę ze swoich pozycji, podzielone ma paczki dodatkowe), nieedytowane
 * w Kompletorze (tam kwota jest nasza), przed spakowaniem i nie anulowane, bez faktury i próby faktury
 * (wFirma, KSeF, BaseLinker, rozchód towaru), bez zapisanej dopłaty/zwrotu i bez przesyłki (pobranie liczone z kwoty).
 * Opłacone (`platnoscPrzed`: stan sprzed bieżącego odczytu) zamyka kwotę, chyba że zapisana kwota to 0: zero przy
 * pozycjach z ceną to odczyt sprzed policzenia sumy w sklepie, nie podstawa rozliczenia wpłaty.
 */
export async function kwotyZKanaluOtwarte(tx: Tx, o: ZamowienieDoKwot, platnoscPrzed: PaymentState = o.paymentState): Promise<boolean> {
  if (o.parentOrderId || o.externalId.includes('#')) return false
  if (flagsOf(o).edytowaneLokalnie) return false
  const etap = o.status === 'DO_WYJASNIENIA' ? (o.statusBeforeClarify ?? 'NOWE') : o.status
  if (!BEFORE_PICKING.includes(etap) && !ON_CARD.includes(etap)) return false
  if (platnoscPrzed === 'PAID' && Number(o.totalGross) !== 0) return false
  const [faktury, ksef, rozchod, wplaty, paczki, przygotowane, przesylki] = await Promise.all([
    tx.invoiceAttempt.count({ where: { orderId: o.id } }),
    tx.ksefInvoiceDraft.count({ where: { orderId: o.id } }),
    tx.reservation.count({ where: { orderId: o.id, state: { in: ['CONSUMING', 'CONSUMED'] } } }),
    tx.orderPayment.count({ where: { orderId: o.id } }),
    tx.order.count({ where: { parentOrderId: o.id } }),
    tx.preparedShipment.count({ where: { orderId: o.id } }),
    tx.shipment.count({ where: { orderId: o.id } }),
  ])
  if (faktury + ksef + rozchod + wplaty + paczki + przygotowane + przesylki > 0) return false
  return (await fakturaZBl(tx, o)) === null
}

/**
 * Uzupełnia opis zamówienia i pozycji z kanału (numer, koszt wysyłki, nazwa/SKU/EAN pozycji). Idempotentne: zapis tylko
 * pola, które kanał podał i które różni się od zapisanego; pusta wartość nie kasuje zapisanej (kanał mógł jej nie wysłać
 * w tej odpowiedzi). Bez wpływu na status, rezerwacje i rewizję. Zwraca liczbę zmienionych wierszy.
 * wartość zamówienia i zmiana zapisanego kosztu wysyłki tylko przy otwartych kwotach (`kwotyZKanaluOtwarte`,
 * pod blokadą zamówienia); brakujący koszt wysyłki uzupełnia się jak dotąd. `platnoscPrzed`: stan płatności sprzed
 * odczytu, gdy wołający właśnie go zmienił (przyjęcie rewizji z wpłatą).
 * (`opcje.ceny`, pozycje z ceną): cena istniejącej pozycji z kanału przy otwartych kwotach idzie za kanałem
 * (to samo jedno sprawdzenie kwot co wartość zamówienia), z wpisem w historii. Przy zamkniętych kwotach Kompletor ceny
 * nie zmienia: `'wyjasnienie'` (odczyt kanału) przenosi zamówienie do „Do wyjaśnienia” z opisem, `'otwarte'` („Odśwież
 * z kanału” na karcie, bez zmiany statusu) zostawia wszystko bez zmian. Bez `opcje.ceny` ceny pozycji się nie ruszają.
 */
export async function zapiszOpisZKanalu(tx: Tx, orderId: string, opis: OpisZKanalu, opcje: OpcjeOpisu = {}): Promise<number> {
  return (await zapiszOpisICeny(tx, orderId, opis, opcje)).zmian
}

export interface OpcjeOpisu {
  platnoscPrzed?: PaymentState
  actorId?: string
  /** ceny pozycji z kanału; brak = bez porównania cen (opis i kwoty). */
  ceny?: 'wyjasnienie' | 'otwarte'
}

type LiniaDoCen = { id: string; externalLineId: string; unitPriceGross: { toString(): string; toFixed(n: number): string }; removed: boolean; qtyRejected: number }

/**
 * ceny kanału, z którymi porównuje się odczyt przy zamkniętych kwotach. Zapamiętane (`cenyKanalu`) mają
 * pierwszeństwo. Zamówienie edytowane z karty przed zapamiętywaniem cen: cena sprzed pierwszej zmiany ceny z karty
 * (zdarzenie ZMIANA_CENY, `cenaZ`), dla pozostałych pozycji cena pozycji (z karty zmieniała się tylko przez ZMIANA_CENY).
 */
async function cenyOdniesienia(tx: Tx, orderId: string, flags: Flags, linie: LiniaDoCen[]): Promise<Record<string, string>> {
  if (flags.cenyKanalu) return flags.cenyKanalu
  if (!flags.edytowaneLokalnie) return {}
  const zmiany = await tx.orderEvent.findMany({ where: { orderId, kind: 'ZMIANA_CENY' }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }], select: { data: true } })
  const extPo = new Map(linie.map((l) => [l.id, l.externalLineId]))
  const out: Record<string, string> = {}
  for (const z of zmiany) {
    const d = (z.data ?? {}) as Record<string, unknown>
    const ext = typeof d['lineId'] === 'string' ? extPo.get(d['lineId']) : undefined
    if (ext && out[ext] === undefined && typeof d['cenaZ'] === 'string') out[ext] = d['cenaZ']
  }
  return out
}

async function zapiszOpisICeny(tx: Tx, orderId: string, opis: OpisZKanalu, opcje: OpcjeOpisu): Promise<{ zmian: number; doWyjasnienia: boolean }> {
  let zmian = 0
  const o = await tx.order.findUnique({
    where: { id: orderId },
    select: {
      organizationId: true,
      channel: true,
      channelAccountId: true,
      externalId: true,
      totalGross: true,
      channelNumber: true,
      shippingCostGross: true,
      flags: true,
      lines: { select: { id: true, externalLineId: true, channelName: true, channelSku: true, channelEan: true, channelOptions: true, unitPriceGross: true, removed: true, qtyRejected: true } },
    },
  })
  if (!o) return { zmian: 0, doWyjasnienia: false }
  // czy jest co sprawdzać (różnica z ceną pozycji albo z zapamiętaną ceną kanału); decyzja dopiero pod blokadą
  const cenyDoSprawdzenia = !!opcje.ceny && (rozniceCen(o.lines, opis.lines).length > 0 || (!!flagsOf(o).cenyKanalu && rozniceCen(o.lines, opis.lines, flagsOf(o).cenyKanalu).length > 0))
  let doWyjasnienia = false
  const nr = tekstOpisu(opis.channelNumber, 100)
  const koszt = kwotaOpisu(opis.shippingCostGross)
  const suma = kwotaOpisu(opis.totalGross)
  const patch: { channelNumber?: string; shippingCostGross?: string; totalGross?: string } = {}
  if (nr && nr !== o.channelNumber) patch.channelNumber = nr
  if (koszt !== null && o.shippingCostGross === null) patch.shippingCostGross = koszt
  const zmianaKosztu = koszt !== null && o.shippingCostGross !== null && o.shippingCostGross.toFixed(2) !== koszt
  const zmianaSumy = suma !== null && o.totalGross.toFixed(2) !== suma
  let kwoty: { z: string; na: string; kosztZ?: string; kosztNa?: string } | null = null
  const aktor = opcje.actorId ?? 'system:kanal'
  if (zmianaKosztu || zmianaSumy || cenyDoSprawdzenia) {
    // blokada zamówienia (przy przyjęciu z kanału już wzięta w tej transakcji: ponowne wzięcie przechodzi od razu),
    // potem świeży odczyt: stan sprzed blokady mógł się zmienić (faktura, wpłata, pakowanie)
    await advisoryLock(tx, orderLockKey(o))
    const f = await tx.order.findUniqueOrThrow({
      where: { id: orderId },
      select: {
        id: true,
        status: true,
        statusBeforeClarify: true,
        paymentState: true,
        totalGross: true,
        parentOrderId: true,
        blOrderId: true,
        externalId: true,
        flags: true,
        shippingCostGross: true,
        lines: { select: { id: true, externalLineId: true, unitPriceGross: true, removed: true, qtyRejected: true } },
      },
    })
    const kosztNa = koszt !== null && f.shippingCostGross !== null && f.shippingCostGross.toFixed(2) !== koszt ? koszt : null
    const sumaNa = suma !== null && f.totalGross.toFixed(2) !== suma ? suma : null
    const cenyNa = opcje.ceny ? rozniceCen(f.lines, opis.lines) : []
    // jedno sprawdzenie kwot dla wartości, kosztu wysyłki i cen pozycji (inaczej zmiana wartości w tym samym odczycie
    // mogłaby zamknąć kwoty dla cen i suma pozycji rozjechałaby się z wartością)
    const otwarte = await kwotyZKanaluOtwarte(tx, f, opcje.platnoscPrzed ?? f.paymentState)
    if ((kosztNa || sumaNa) && otwarte) {
      if (kosztNa) patch.shippingCostGross = kosztNa
      if (sumaNa) patch.totalGross = sumaNa
      kwoty = { z: f.totalGross.toFixed(2), na: sumaNa ?? f.totalGross.toFixed(2), ...(kosztNa ? { kosztZ: f.shippingCostGross!.toFixed(2), kosztNa } : {}) }
    }
    // pozycja z zamiennikiem albo sztukami dosłanymi/zamienionymi niesie cenę dalej (zamiennik, paczka dodatkowa): bez automatu
    const zRodzina = (ext: string) => f.lines.some((l) => !l.removed && (l.externalLineId.startsWith(`${ext}#`) || (l.externalLineId === ext && l.qtyRejected > 0)))
    if (cenyNa.length && otwarte && !cenyNa.some((r) => zRodzina(r.pozycja))) {
      const poExt = new Map(f.lines.map((l) => [l.externalLineId, l]))
      for (const r of cenyNa) await tx.orderLine.update({ where: { id: poExt.get(r.pozycja)!.id }, data: { unitPriceGross: r.na } })
      // zapamiętane ceny kanału (z wcześniejszego sygnału) idą razem z ceną pozycji, inaczej następny odczyt przy
      // zamkniętych kwotach porównałby się ze starą ceną i dał fałszywy sygnał
      const zapamietane = flagsOf(f).cenyKanalu
      if (zapamietane) await tx.order.update({ where: { id: orderId }, data: { flags: mergeFlags(f, { cenyKanalu: { ...zapamietane, ...Object.fromEntries(cenyNa.map((r) => [r.pozycja, r.na])) } }) } })
      await tx.orderEvent.create({ data: { orderId, kind: ZDARZENIE_CENY_Z_KANALU, actorId: aktor, data: { pozycje: cenyNa } } })
      zmian += cenyNa.length
    } else if (opcje.ceny === 'wyjasnienie' && f.status !== 'ANULOWANE') {
      // zamknięte kwoty (albo pozycja z zamiennikiem): ceny bez zmian, różnica z ceną kanału zapamiętaną albo z ceną pozycji
      const flagi = flagsOf(f)
      const odniesienie = await cenyOdniesienia(tx, orderId, flagi, f.lines)
      const inne = rozniceCen(f.lines, opis.lines, odniesienie)
      if (inne.length) {
        const cenyKanalu = { ...odniesienie, ...Object.fromEntries(inne.map((r) => [r.pozycja, r.na])) }
        // zamówienie już wysłane nie wraca do „Do wyjaśnienia” (stare zamówienia z ceną zapisaną inaczej
        // niż dziś liczy ją adapter szłyby tam hurtem przy każdej nowej rewizji); zostaje wpis w historii i zapamiętana
        // cena kanału, żeby sygnał nie wracał
        const etap = f.status === 'DO_WYJASNIENIA' ? (f.statusBeforeClarify ?? 'NOWE') : f.status
        const poWysylce = etap === 'WYSLANE' || etap === 'ODEBRANE' || etap === 'REKLAMACJA'
        if (poWysylce) {
          await tx.order.update({ where: { id: orderId }, data: { flags: mergeFlags(f, { cenyKanalu }) } })
        } else {
          const clarified = setClarify(f as unknown as Order, powodZmianyCeny(inne))
          await tx.order.update({ where: { id: orderId }, data: { ...clarified, flags: mergeFlags({ flags: clarified.flags! }, { cenyKanalu }) } as never })
          doWyjasnienia = true
        }
        await tx.orderEvent.create({ data: { orderId, kind: ZDARZENIE_CENY_W_KANALE_INNEJ, actorId: aktor, data: { pozycje: inne, otwarte, ...(poWysylce ? { poWysylce: true } : {}) } } })
        zmian++
      }
    }
  }
  if (Object.keys(patch).length) {
    await tx.order.update({ where: { id: orderId }, data: patch })
    zmian++
  }
  if (kwoty) await tx.orderEvent.create({ data: { orderId, kind: ZDARZENIE_KWOTY_Z_KANALU, actorId: aktor, data: kwoty } })
  const byExt = new Map(opis.lines.map((l) => [l.externalLineId, { ...opisPozycji(l), opcje: opcjePozycji(l) }]))
  // opcje mogą nieść tekst klienta (pole wtyczki): po usunięciu danych klienta nie wracają z kanału (jak dane odbiorcy)
  const opcjeZablokowane = opis.lines.some((l) => l.options !== undefined) && (await daneKlientaUsuniete(tx, orderId))
  for (const l of o.lines) {
    const n = byExt.get(l.externalLineId)
    if (!n) continue
    const data: Partial<Record<'channelName' | 'channelSku' | 'channelEan', string>> & { channelOptions?: OpcjaPozycji[] | typeof Prisma.DbNull } = {}
    if (n.channelName && n.channelName !== l.channelName) data.channelName = n.channelName
    if (n.channelSku && n.channelSku !== l.channelSku) data.channelSku = n.channelSku
    if (n.channelEan && n.channelEan !== l.channelEan) data.channelEan = n.channelEan
    // opcje: kanał bez pola (undefined) nie kasuje zapisanych; null przy zapisanych = czyszczenie (zmiana w kanale)
    if (n.opcje !== undefined && !opcjeZablokowane) {
      const zapisane = opcjeZapisane(l.channelOptions)
      if (JSON.stringify(n.opcje) !== JSON.stringify(zapisane)) data.channelOptions = n.opcje ?? Prisma.DbNull
    }
    if (Object.keys(data).length) {
      await tx.orderLine.update({ where: { id: l.id }, data })
      zmian++
    }
  }
  return { zmian, doWyjasnienia }
}

// ─── Sposób dostawy z późniejszego odczytu kanału ────────────────

/** Zdarzenie w historii: pusty sposób dostawy uzupełniony odczytem z kanału, przewoźnik dobrany z reguł firmy. */
export const ZDARZENIE_DOSTAWY_Z_KANALU = 'DOSTAWA_Z_KANALU'

const PREFIKS_NIEZNANEJ_DOSTAWY = 'nieznana metoda dostawy: '
/** Powód „Do wyjaśnienia”, gdy reguły firmy nie znają sposobu dostawy (albo kanał go nie podał). */
export const powodNieznanejDostawy = (m: string | null | undefined): string => `${PREFIKS_NIEZNANEJ_DOSTAWY}${m?.trim() || '(brak)'}`

export interface WynikDostawyZKanalu {
  sposob: string
  carrier: Carrier
  /** Status po zmianie (wyjście z „Do wyjaśnienia”, gdy brak dostawy był jedynym powodem). */
  status: OrderStatus
}

/**
 * zamówienie przyjęte z pustym sposobem dostawy (kanał pokazał je w trakcie zapisu, zanim dopisał wysyłkę)
 * dostaje sposób dostawy z późniejszego odczytu kanału i przewoźnika z reguł firmy, tą samą drogą co przy przyjęciu
 * (`carrierFor`). Tylko gdy w zamówieniu sposób dostawy jest pusty i przewoźnika nie ma (`BRAK`): przewoźnik wybrany
 * ręcznie (karta, wyjaśnienie z wyborem, zamówienie ręczne) albo dobrany przy przyjęciu zostaje. Sposób dostawy
 * zmieniony w kanale z jednej niepustej wartości na inną: bez zmian (jak). Tylko zamówienie główne
 * przed zbieraniem, nie anulowane, bez przygotowanej ani nadanej przesyłki.
 * Powód „nieznana metoda dostawy” schodzi; gdy był jedynym powodem, zamówienie wychodzi z „Do wyjaśnienia” do statusu
 * z płatności (jak `resolveClarification`). Inny powód (wstrzymanie ręczne, automat, niezmapowana oferta) trzyma je dalej.
 * Sposób nieznany regułom: zapisany, powód z nową nazwą, przewoźnik dalej `BRAK`. Idempotentne (drugi raz: null).
 * Pod blokadą zamówienia (w transakcji przyjęcia już wziętą: ponowne wzięcie przechodzi od razu).
 */
export async function dostawaZKanalu(tx: Tx, orderId: string, sposob: string | null | undefined, actorId: string): Promise<WynikDostawyZKanalu | null> {
  const nowy = tekstOpisu(sposob, 500)
  if (!nowy) return null
  const wstepnie = await tx.order.findUnique({ where: { id: orderId }, select: { organizationId: true, channel: true, channelAccountId: true, externalId: true, deliveryMethod: true, carrier: true } })
  if (!wstepnie || tekstOpisu(wstepnie.deliveryMethod) || (wstepnie.carrier !== null && wstepnie.carrier !== 'BRAK')) return null
  await advisoryLock(tx, orderLockKey(wstepnie))
  const o = await tx.order.findUniqueOrThrow({ where: { id: orderId } })
  if (tekstOpisu(o.deliveryMethod) || (o.carrier !== null && o.carrier !== 'BRAK')) return null
  if (o.parentOrderId || o.externalId.includes('#') || flagsOf(o).przewoznikRecznie) return null
  const etap = o.status === 'DO_WYJASNIENIA' ? (o.statusBeforeClarify ?? 'NOWE') : o.status
  if (o.status === 'ANULOWANE' || !BEFORE_PICKING.includes(etap)) return null
  const [przygotowane, przesylki] = await Promise.all([tx.preparedShipment.count({ where: { orderId } }), tx.shipment.count({ where: { orderId } })])
  if (przygotowane + przesylki > 0) return null
  const wybor = carrierFor(o.channel, nowy, await loadCarrierRules(tx))
  const reszta = clarifyReasons(flagsOf(o)).filter((r) => !r.startsWith(PREFIKS_NIEZNANEJ_DOSTAWY))
  const powody = wybor.carrier === 'BRAK' ? [...reszta, powodNieznanejDostawy(nowy)] : reszta
  const wyjscie = o.status === 'DO_WYJASNIENIA' && powody.length === 0
  const status: OrderStatus = wyjscie ? recomputeStatus(o) : o.status
  await tx.order.update({
    where: { id: orderId },
    data: {
      deliveryMethod: nowy,
      carrier: wybor.carrier,
      shippingModule: wybor.shippingModule,
      // powody tylko w „Do wyjaśnienia” (zamówienie wyjaśnione wcześniej bez przewoźnika nie dostaje powodu na ekranie)
      ...(o.status === 'DO_WYJASNIENIA' ? { flags: mergeFlags(o, withReasons(powody)) } : {}),
      ...(wyjscie ? { status, statusBeforeClarify: null } : {}),
    },
  })
  await tx.orderEvent.create({ data: { orderId, kind: ZDARZENIE_DOSTAWY_Z_KANALU, actorId, data: { sposob: nowy, przewoznik: wybor.carrier, modul: wybor.shippingModule, ...(wyjscie ? { zStatusu: o.status, status } : {}) } } })
  return { sposob: nowy, carrier: wybor.carrier, status }
}

function partIds(cat: Map<string, CatalogEntry>, productIds: Iterable<string | null>): string[] {
  const out = new Set<string>()
  for (const id of productIds) {
    const e = id ? cat.get(id) : undefined
    if (e) for (const p of partsOf(e)) out.add(p.productId)
  }
  return [...out]
}

/**
 * Przyjęcie zamówienia (nowego albo kolejnej rewizji). Jedna krótka transakcja na zamówienie: blokada
 * doradcza → InboundEvent (idempotencja) → blokady Stock w kolejności productId → zapis.
 */
export async function ingestOrder(db: Db, input: IncomingOrder, ctx: Ctx = {}): Promise<IngestResult> {
  validateIncoming(input)
  const now = ctx.now ?? new Date()
  const wh = ctx.warehouseId ?? DEFAULT_WAREHOUSE
  const eventKey = input.eventKey ?? `${input.externalId}:${input.externalRevision ?? '-'}`
  const organizationId = organizationIdOf(db)
  return runTx(db, async (tx) => {
    await advisoryLock(tx, orderLockKey({ ...input, organizationId }))
    const ins = await tx.$queryRaw<{ id: string }[]>`
      INSERT INTO "InboundEvent" (id, source, "eventKey", "receivedAt")
      VALUES (${'ie_' + globalThis.crypto.randomUUID().replace(/-/g, '')}, ${input.source}, ${eventKey}, ${now})
      ON CONFLICT ("organizationId", source, "eventKey") DO NOTHING RETURNING id`
    if (!ins.length) return { orderId: null, outcome: 'DUPLIKAT', reservedUnits: 0, shortUnits: 0 }
    const inboundId = ins[0]!.id
    const existing = await tx.order.findUnique({
      where: {
        organizationId_channel_channelAccountId_externalId: { organizationId, channel: input.channel, channelAccountId: input.channelAccountId, externalId: input.externalId },
      },
      include: { lines: true },
    })
    if (existing && ctx.onlyNew) throw new OrderExistsError(existing.id, existing.status)
    let res = existing ? await updateOrder(tx, existing, input, now, wh) : await createOrder(tx, input, now, wh)
    // płatność sprzed tej rewizji — wpłata przychodząca razem z poprawioną kwotą nie zamyka kwoty.
    // ceny pozycji tą samą drogą; przy zamkniętych kwotach zmiana ceny w kanale = „Do wyjaśnienia”.
    if (existing && res.orderId && res.outcome !== 'PRZESTARZALE') {
      const id = res.orderId
      const platnosc = platnoscKanalu(input)
      if (platnosc) {
        const obecne = await tx.order.findUniqueOrThrow({ where: { id }, select: { flags: true, paymentState: true } })
        if (obecne.paymentState === input.paymentState) await tx.order.update({ where: { id }, data: { flags: mergeFlags(obecne, { platnoscKanalu: platnosc }) } })
      }
      const op = await zapiszOpisICeny(tx, id, opisZWejscia(input), { platnoscPrzed: existing.paymentState, actorId: `system:${input.source}`, ceny: 'wyjasnienie' })
      if (op.doWyjasnienia) res = { ...res, status: 'DO_WYJASNIENIA' }
      // waluta z kanału jak każda kopia opisowa: najnowsza rewizja wygrywa, paczki dodatkowe idą za zamówieniem głównym;
      // zmiana zawsze z wpisem w historii, po dokumencie sprzedaży albo wpłacie także z alertem dla biura
      if (input.currency != null && normalizujWalute(input.currency) !== existing.currency)
        await zmienWaluteZamowienia(tx, id, input.currency, { actorId: `system:${input.source}`, zrodlo: 'kanal', zPaczkami: true })
      // pierwszy odczyt bez sposobu dostawy (zamówienie w trakcie zapisu w kanale) — uzupełnia go ta rewizja
      const d = await dostawaZKanalu(tx, id, input.deliveryMethod, `system:${input.source}`)
      if (d) res = { ...res, status: d.status }
    }
    await tx.inboundEvent.update({ where: { id: inboundId }, data: { processedAt: now, outcome: res.outcome } })
    if (res.orderId) await hintAllocate(tx, res.orderId, now)
    // dane klienta zapisuje osobne zadanie (sam Order.id, kanał czytany poza tą transakcją). Nowe zamówienie
    // albo nowa rewizja z kanału (adres mógł się zmienić; rewizji brak = nie wiadomo, więc też).
    const nowaRewizja = res.outcome === 'ZMIANA' && (!input.externalRevision || input.externalRevision !== existing?.externalRevision)
    if (res.orderId && (res.outcome === 'NOWE' || nowaRewizja) && zapisKlientaWlaczony(process.env)) await zaplanujZapisKlienta(tx, res.orderId, now)
    return res
  })
}

/**
 * Samonaprawa waluty przy odczycie kanału „bez zmian” (ta sama rewizja już przyjęta, `ingestOrder` się nie wywołuje):
 * gdy kolumna `Order.currency` różni się od waluty kopii zamówienia kanału, kolumna dostaje walutę kopii (z paczkami,
 * wpisem w historii i alertem po dokumencie, jak rewizja). Łapie zamówienie przyjęte w oknie wydania przez stary kod
 * (bez kolumny = PLN) i drogi, które aktualizują kopię bez przyjęcia (cofnięte i zastąpione po wysyłce, nieudane
 * przyjęcie). Wywołujący odpytuje tylko kopie w walucie obcej, więc zamówienia w PLN nie kosztują ani jednego zapytania.
 * Zwraca true, gdy waluta się zmieniła.
 */
export async function uzgodnijWaluteZKopia(db: Db, klucz: { channel: Channel; channelAccountId: string; externalId: string }, waluta: string | null | undefined, actorId: string): Promise<boolean> {
  const na = normalizujWalute(waluta)
  const organizationId = organizationIdOf(db)
  const where = { organizationId_channel_channelAccountId_externalId: { organizationId, ...klucz } }
  const o = await db.order.findUnique({ where, select: { id: true, currency: true } })
  if (!o || o.currency === na) return false
  return runTx(db, async (tx) => {
    await advisoryLock(tx, orderLockKey({ ...klucz, organizationId }))
    return (await zmienWaluteZamowienia(tx, o.id, na, { actorId, zrodlo: 'samonaprawa', zPaczkami: true })).zmienione
  })
}

/** przewoźnik wybrany wprost; moduł z pierwszej reguły firmy z tym przewoźnikiem (kanał albo każdy). */
async function carrierZWyboru(tx: Tx, channel: Channel, carrier: Carrier): Promise<{ carrier: Carrier; shippingModule: ShippingModule }> {
  if (carrier === 'BRAK' || carrier === 'BEZ_WYSYLKI') throw new ValidationError('przewoźnik: wybierz przewoźnika paczki albo odbiór osobisty')
  const rule = (await loadCarrierRules(tx)).find((r) => r.carrier === carrier && (!r.channel || r.channel === channel))
  if (!rule) throw new ValidationError('przewoźnik: tego przewoźnika nie ma w regułach przewoźników firmy')
  return { carrier: rule.carrier, shippingModule: rule.shippingModule }
}

/**
 * Waluta nowego zamówienia bez pola waluty (przeniesienie z BaseLinkera, instalacja demo): kopia zamówienia kanału o
 * tym samym kluczu, jeśli już jest; bez kopii PLN. Jedno zapytanie po kluczu unikalnym kopii.
 */
async function walutaZKopii(tx: Tx, input: IncomingOrder): Promise<string> {
  const k = await tx.channelOrderSnapshot.findFirst({ where: { channel: input.channel, channelAccountId: input.channelAccountId, externalId: input.externalId }, select: { currency: true } })
  return normalizujWalute(k?.currency)
}

async function createOrder(tx: Tx, input: IncomingOrder, now: Date, wh: string): Promise<IngestResult> {
  const lines = await resolveLines(tx, input)
  const cat = await loadCatalog(tx, lines.map((l) => l.productId).filter((x): x is string => !!x))
  assertManualFromCatalog(input, cat)
  // zamówienie widziane pierwszy raz już anulowane (np. Woo cancelled/refunded): bez rezerwacji (3.1). Woo failed
  // nie jest już anulowaniem (otwarte, nieopłacone jak pending)
  const book = await StockBook.lock(tx, wh, input.cancelled ? [] : partIds(cat, lines.map((l) => l.productId)))
  const policy = await getPolicy(tx)
  const paid = isPaid(input.paymentState)
  // Zamówienie bez wysyłki: same pozycje bez stanu (e-book) na koncie w PRACA — rozpoznanie wyłącznie po
  // rodzaju pozycji, nigdy po nazwie metody dostawy. W cieniu bez zmian (fakturę i status prowadzi BL).
  const { carrier, shippingModule } = (await noShipping(tx, input, lines, cat))
    ? { carrier: 'BEZ_WYSYLKI' as const, shippingModule: 'BRAK' as const }
    : input.carrier
      ? await carrierZWyboru(tx, input.channel, input.carrier)
      : carrierFor(input.channel, input.deliveryMethod, await loadCarrierRules(tx))
  const zk = input.cancelled ? null : await przyjecieZk(tx, input)
  const reasons: string[] = []
  if (!zk && lines.some((l) => !l.productId || !cat.has(l.productId))) reasons.push('niezmapowana oferta')
  if (!zk && carrier === 'BRAK') reasons.push(powodNieznanejDostawy(input.deliveryMethod))
  const natural: OrderStatus = paid ? 'DO_REALIZACJI' : 'NOWE'
  const status: OrderStatus = input.cancelled ? 'ANULOWANE' : reasons.length ? 'DO_WYJASNIENIA' : zk?.status ?? initialStatus(paid, carrier)
  const terms = paid || input.cancelled ? null : termsFor(input.createdAtChannel, policy)
  // bramka potwierdza płatność od złożenia; odczytane pierwszy raz już po progu = nieudana płatność online od razu
  const potwierdzanieOd = terms && input.paymentOnlineConfirming ? input.createdAtChannel : null
  const eff = poPotwierdzaniu(input, potwierdzanieOd, policy, now)
  const failedOnline = failedOnlineAfter(false, eff)
  // nieudana płatność online: towar trzymany tylko do krótkiego terminu, zamówienie czeka dalej do `reservationDeadline`
  const stockReleaseAt = terms && failedOnline ? stockReleaseAtFor(input.createdAtChannel, policy, { wTrakcie: !!eff.paymentOnlineInProgress }) : null
  const currency = input.currency != null ? normalizujWalute(input.currency) : await walutaZKopii(tx, input)
  const order = await tx.order.create({
    data: {
      channel: input.channel,
      channelAccountId: input.channelAccountId,
      externalId: input.externalId,
      externalRevision: input.externalRevision ?? null,
      currency,
      channelStatusRank: input.channelStatusRank ?? null,
      status,
      companyStatus: zk?.companyStatus,
      statusBeforeClarify: reasons.length ? natural : null,
      carrier,
      shippingModule,
      deliveryMethod: input.deliveryMethod ?? null,
      channelNumber: tekstOpisu(input.channelNumber, 100),
      shippingCostGross: kwotaOpisu(input.shippingCostGross),
      channelDispatchDue: input.dispatchDue,
      sourceLabel: tekstOpisu(input.sourceLabel, 80),
      paymentState: input.paymentState,
      paymentMethod: input.paymentMethod,
      totalGross: input.totalGross.toFixed(2),
      wantInvoiceNip: input.wantInvoiceNip ?? false,
      termsSeasonMode: terms ? terms.seasonMode : null,
      remindAt: terms ? remindAtOf(terms, failedOnline && input.paymentState === 'UNPAID', input.createdAtChannel, policy, now) : null,
      reservationDeadline: terms?.reservationDeadline ?? null,
      stockReleaseAt,
      createdAtChannel: input.createdAtChannel,
      flags: {
        ...withReasons(reasons),
        niedoplata: input.paymentState === 'PARTIAL' || undefined,
        wplataKanalu: wplataZKanalu(input),
        platnoscKanalu: platnoscKanalu(input),
        nieudanaPlatnoscOnline: failedOnline || undefined,
        potwierdzanieOnlineOd: potwierdzanieOd?.toISOString(),
      },
    },
  })
  let reserved = 0
  let short = 0
  for (const l of lines) {
    const line = await tx.orderLine.create({
      data: {
        orderId: order.id,
        externalLineId: l.externalLineId,
        offerId: l.offerId,
        productId: l.productId && cat.has(l.productId) ? l.productId : null,
        qty: l.qtyBase,
        qtyChannel: l.qtyChannel,
        unitPriceGross: l.unitPriceGross.toFixed(2),
        vatRate: l.vatRate,
        ...opisPozycji(input.lines.find((x) => x.externalLineId === l.externalLineId)),
        ...opcjeDoUtworzenia(input.lines.find((x) => x.externalLineId === l.externalLineId)),
      },
    })
    const entry = l.productId ? cat.get(l.productId) : undefined
    if (!entry || input.cancelled) continue
    const r = await reserveUnits(tx, book, order.id, line.id, entry, l.qtyBase)
    reserved += r.reservedUnits
    short += r.shortUnits
  }
  if (short > 0) await tx.order.update({ where: { id: order.id }, data: { flags: mergeFlags(order, { brakuje: true }) } })
  // kanał sam zdjął sprzedane sztuki; cel przedsprzedaży bez limitu stoi, więc wysyłka wymuszona
  if (!input.cancelled) await forcePushPresaleUnlimited(tx, order, now)
  // termin zwolnienia minął już przy przyjęciu (0 godzin albo zamówienie odczytane późno): zwolnienie od razu, a wynik
  // i zdarzenie przyjęcia pokazują stan po zwolnieniu (0 zarezerwowanych, 0 braków)
  const odRazu = !!stockReleaseAt && stockReleaseAt <= now && status === 'NOWE' && input.paymentState === 'UNPAID'
  if (odRazu) {
    reserved = 0
    short = 0
  }
  await tx.orderEvent.create({ data: { orderId: order.id, kind: 'PRZYJETE', actorId: `system:${input.source}`, data: { reserved, short, status, ...(odRazu ? { towarZwolniony: true } : {}) } } })
  if (odRazu) await releaseStockInTx(tx, book, order.id, `system:${input.source}`, now)
  await refreshShortageWait(tx, order.id, now)
  await book.flush(tx, now)
  return { orderId: order.id, outcome: 'NOWE', reservedUnits: reserved, shortUnits: short, status }
}

/** Wszystkie pozycje to produkty bez stanu (DIGITAL) i konto kanału jest w PRACA (statusy prowadzi Kompletor). */
async function noShipping(tx: Tx, input: IncomingOrder, lines: ResolvedLine[], cat: Map<string, CatalogEntry>): Promise<boolean> {
  if (!lines.length || !lines.every((l) => !!l.productId && cat.get(l.productId)?.kind === 'DIGITAL')) return false
  const acc = await tx.channelConfig.findFirst({ where: { channel: input.channel, channelAccountId: input.channelAccountId }, select: { statusMode: true } })
  return acc?.statusMode === 'PRACA'
}

function setClarify(order: Order, reason: string): Partial<Order> {
  return {
    status: 'DO_WYJASNIENIA',
    statusBeforeClarify: order.status === 'DO_WYJASNIENIA' ? order.statusBeforeClarify : order.status,
    // „Do wyjaśnienia” zatrzymuje automatyczne dokończenie ścieżki (cel zdjęty w tym samym zapisie)
    flags: mergeFlags(order, { ...withReasons([...clarifyReasons(flagsOf(order)), reason]), ...BEZ_CELU_SCIEZKI }) as Order['flags'],
  }
}

/// ── Wpłata klienta przy zamówieniu nieopłaconym (częściowa z kanału albo zapisana na karcie) ──────────────────────

/** Powód „Do wyjaśnienia” po terminie płatności przy wpłacie klienta. Bez „; ” w treści (to separator powodów). */
async function powodNiedoplaty(tx: Tx, o: Pick<Order, 'id' | 'totalGross' | 'flags'>, wplata: { gr: number | null }): Promise<string> {
  const wplacono = wplata.gr === null ? 'część kwoty (kwota w sklepie)' : await kwotaZWaluta(tx, o.id, wplata.gr)
  const brak = flagsOf(o).brakuje ? ', brak części towaru' : ''
  return `${PREFIKS_NIEDOPLATY}: klient wpłacił ${wplacono} z ${await kwotaZWaluta(tx, o.id, grosze(o.totalGross))}${brak} (dopłata albo anulowanie i zwrot wpłaty)`
}

const bezNiedoplaty = (powody: readonly string[]): string[] => powody.filter((p) => !p.startsWith(PREFIKS_NIEDOPLATY))

/**
 * Termin płatności minął przy wpłacie klienta: zamiast anulowania „Do wyjaśnienia” z kwotą i tym, co zrobić (dopłata
 * albo anulowanie ze zwrotem wpłaty). Rezerwacje bez zmian (decyzja obsługi). Termin płatności i przypomnienie schodzą
 * (spełniły rolę, automat już tego zamówienia nie wybiera). Znacznik `niedoplataPoTerminie` mówi „Wyjaśnione”, że bez
 * dopłaty zamówienie dostaje nowy termin płatności, po którym znów trafi do obsługi.
 */
async function niedoplataPoTerminieInTx(tx: Tx, o: Order, wplata: { gr: number | null }, actorId: string, now: Date): Promise<void> {
  const powod = await powodNiedoplaty(tx, o, wplata)
  const c = setClarify({ ...o, flags: mergeFlags(o, withReasons(bezNiedoplaty(clarifyReasons(flagsOf(o))))) } as Order, powod)
  await tx.order.update({
    where: { id: o.id },
    data: { ...c, pendingAction: null, reservationDeadline: null, remindAt: null, flags: mergeFlags({ flags: c.flags! }, { niedoplataPoTerminie: now.toISOString() }) } as never,
  })
  await tx.orderEvent.create({
    data: { orderId: o.id, kind: 'NIEDOPLATA_PO_TERMINIE', actorId, data: { kwota: wplata.gr === null ? null : (wplata.gr / 100).toFixed(2), zamowienie: (grosze(o.totalGross) / 100).toFixed(2), ...(await walutaZdarzenia(tx, o.id)) } },
  })
}

/**
 * Częściowa wpłata zgłoszona przez kanał po przyjęciu (UNPAID → PARTIAL albo nowa kwota przy PARTIAL): stan PARTIAL,
 * flaga niedopłaty, kwota z kanału i zdarzenie w historii. Częściowo opłacone trzyma towar do zwykłego terminu, więc
 * towar zwolniony po nieudanej płatności online wraca do zamówienia jak przy pełnej wpłacie (czego nie ma, idzie na
 * braki), a zaplanowane zwolnienie schodzi. Opłaconego nie cofa, wpisów płatności z karty nie rusza. Powód niedopłaty
 * w „Do wyjaśnienia” dostaje nową kwotę. Anulowane: pieniądze do zwrotu, alert z kwotą (zamówienie zostaje anulowane);
 * nowa kwota zastępuje poprzedni alert.
 */
async function zapiszWplateCzesciowaInTx(
  tx: Tx,
  book: StockBook,
  cat: Map<string, CatalogEntry>,
  orderId: string,
  input: Pick<IncomingOrder, 'paymentState' | 'paidAmount'>,
  actorId: string,
  now: Date,
): Promise<OrderStatus> {
  const o = await tx.order.findUniqueOrThrow({ where: { id: orderId } })
  if (isPaid(o.paymentState)) return o.status
  const f = flagsOf(o)
  const kwota = wplataZKanalu(input)
  if (o.paymentState === 'PARTIAL' && (kwota === undefined || kwota === f.wplataKanalu)) return o.status
  const zamowienie = Number(o.totalGross.toString()).toFixed(2)
  if (o.status === 'ANULOWANE') {
    const po = await tx.order.update({
      where: { id: o.id },
      data: { paymentState: 'PARTIAL', flags: mergeFlags(o, { niedoplata: true, wplataKanalu: kwota ?? f.wplataKanalu, ...withReasons([...clarifyReasons(f), POWOD_PLATNOSC_PO_ANULOWANIU]) }) },
    })
    const razem = await wplataKlienta(tx, po)
    const ile = razem?.gr == null ? 'kwota w sklepie' : await kwotaZWaluta(tx, o.id, razem.gr)
    await zamknijAlertyZwrotu(tx, o.id, now, [ALERT_ZWROT_WPLATY])
    await alertZastepujacy(tx, ALERT_PLATNOSC_PO_ANULOWANIU, o.id, `Częściowa wpłata do anulowanego zamówienia, razem ${ile}: zwrot pieniędzy albo przywrócenie przez obsługę`, now)
    await tx.orderEvent.create({ data: { orderId: o.id, kind: 'PLATNOSC_PO_ANULOWANIU', actorId, data: { payment: 'PARTIAL', kwota: kwota ?? null, zamowienie, ...(await walutaZdarzenia(tx, o.id)) } } })
    return 'ANULOWANE'
  }
  const po = await tx.order.update({ where: { id: o.id }, data: { paymentState: 'PARTIAL', stockReleaseAt: null, flags: mergeFlags(o, { niedoplata: true, wplataKanalu: kwota ?? f.wplataKanalu }) } })
  await tx.orderEvent.create({ data: { orderId: o.id, kind: 'WPLATA_CZESCIOWA', actorId, data: { kwota: kwota ?? null, zamowienie, ...(await walutaZdarzenia(tx, o.id)) } } })
  if (po.stockReleasedAt) await reserveReleasedInTx(tx, book, cat, o.id, actorId, now)
  const teraz = await tx.order.findUniqueOrThrow({ where: { id: o.id } })
  const powody = clarifyReasons(flagsOf(teraz))
  if (teraz.status === 'DO_WYJASNIENIA' && powody.some((p) => p.startsWith(PREFIKS_NIEDOPLATY))) {
    const w = await wplataKlienta(tx, teraz)
    if (w) await tx.order.update({ where: { id: o.id }, data: { flags: mergeFlags(teraz, withReasons([...bezNiedoplaty(powody), await powodNiedoplaty(tx, teraz, w)])) } })
  }
  return teraz.status
}

async function updateOrder(
  tx: Tx,
  order: Order & { lines: { id: string; externalLineId: string; productId: string | null; qty: number; qtyRejected: number; removed: boolean }[] },
  input: IncomingOrder,
  now: Date,
  wh: string,
): Promise<IngestResult> {
  if (compareRevision(input.externalRevision, order.externalRevision) < 0)
    return { orderId: order.id, outcome: 'PRZESTARZALE', reservedUnits: 0, shortUnits: 0 }
  const incoming = await resolveLines(tx, input)
  // opcje pozycji mogą nieść tekst klienta: po usunięciu danych klienta (retencja, RODO) nie wracają z kanału
  const opcjeOk = !(await daneKlientaUsuniete(tx, order.id))
  const cat = await loadCatalog(tx, [...order.lines.map((l) => l.productId), ...incoming.map((l) => l.productId)].filter((x): x is string => !!x))
  assertManualFromCatalog(input, cat)
  // anulowanie w kanale rusza też dosyłki: ich blokady przed blokadą stanów (główne → dosyłki → Stock)
  const dosylki = input.cancelled && order.status !== 'ANULOWANE' ? await zablokujDosylki(tx, order) : []
  const book = await StockBook.lock(tx, wh, [...partIds(cat, order.lines.map((l) => l.productId)), ...partIds(cat, incoming.map((l) => l.productId)), ...(await productsOfOrder(tx, order.id)), ...dosylki])
  const base = { externalRevision: input.externalRevision ?? order.externalRevision, ...(input.dispatchDue !== undefined ? { channelDispatchDue: input.dispatchDue } : {}) }
  let reserved = 0
  let short = 0

  // Reaktywacja w kanale (krok 5): zamówienie anulowane przez ten sam kanał wraca
  // w nowszej rewizji jako otwarte (Woo cancelled → processing; failed → processing tylko dla zamówień zapisanych
  // wtedy, gdy failed było anulowaniem) — jak
  // „opłacone po anulowaniu”: ponowna rezerwacja, czego nie ma → DO_WYJASNIENIA; dalej zwykła ścieżka (edycja
  // pozycji, cofnięcie statusu). Anulowane przez obsługę albo przez inny tor i płatność z innego źródła zostają bez
  // zmian (alert „płatność po anulowaniu”). Po fakturze bez automatu — tylko alert.
  if (input.cancelled === false && order.status === 'ANULOWANE' && order.cancelReason === 'CANCELLED' && (await cancelledBy(tx, order.id)) === `system:${input.source}`) {
    // płatność zmieniona na karcie przed anulowaniem w kanale: przywrócenie w kanale jej nie cofa
    const fresh = await reactivateInTx(tx, book, order, { ...input, paymentState: platnoscWgKarty(order, input.paymentState) }, cat, `system:${input.source}`, now)
    if (!fresh) {
      await tx.order.update({ where: { id: order.id }, data: base })
      return { orderId: order.id, outcome: 'ZMIANA', reservedUnits: 0, shortUnits: 0, status: 'ANULOWANE' }
    }
    reserved += fresh.reserved
    short += fresh.short
    order = { ...fresh.order, lines: order.lines }
  }

  // Cofnięcie statusu w kanale → DO_WYJASNIENIA, stan bez zmian (5.3, T14). Anulowane zostaje anulowane (bez
  // rezerwacji „Do wyjaśnienia” łamałoby bilans pozycji).
  if (order.status !== 'ANULOWANE' && input.channelStatusRank != null && order.channelStatusRank != null && input.channelStatusRank < order.channelStatusRank) {
    await tx.order.update({ where: { id: order.id }, data: { ...base, ...setClarify(order, 'cofnięty status w kanale') } as never })
    await tx.orderEvent.create({ data: { orderId: order.id, kind: 'COFNIETY_STATUS', actorId: `system:${input.source}`, data: { z: order.channelStatusRank, na: input.channelStatusRank } } })
    await forcePushPresaleUnlimited(tx, order, now) // kanał mógł oddać sobie sztuki (np. Woo przy powrocie do pending)
    return { orderId: order.id, outcome: 'ZMIANA', reservedUnits: 0, shortUnits: 0, status: 'DO_WYJASNIENIA' }
  }
  if (input.channelStatusRank != null) (base as Record<string, unknown>).channelStatusRank = input.channelStatusRank

  // przywrócone z karty z alertem „zmień status w sklepie”: sklep pokazuje zamówienie jako otwarte i opłacone, więc
  // alert jest załatwiony. Otwarte, ale nieopłacone (np. oczekujące) nic nie zamyka: późniejsze automatyczne anulowanie
  // takiego zamówienia w sklepie nie może cicho anulować opłaconego u nas. Znacznik w flagach (ustawiany razem z
  // alertem) = bez zapytania o alerty przy każdym odczycie.
  if (input.cancelled === false && isPaid(input.paymentState) && order.status !== 'ANULOWANE' && flagsOf(order).otworzRecznie) {
    await tx.alert.updateMany({ where: { kind: 'KANAL_OTWORZ_RECZNIE', ref: order.id, closedAt: null }, data: { closedAt: now, dedupeKey: null } })
    const { otworzRecznie: _z, ...reszta } = flagsOf(order)
    const flags = { ...reszta, ...(input.externalRevision ? { sklepOtwartyRewizja: input.externalRevision } : {}) }
    await tx.order.update({ where: { id: order.id }, data: { flags: flags as Prisma.InputJsonValue } })
    order = { ...order, flags: flags as Prisma.JsonObject }
  }

  if (input.cancelled) {
    // zamówienie przywrócone przez obsługę po wpłacie: sklep może jeszcze zwracać anulowanie sprzed naszego otwarcia
    // (reguła w lib/rdzen/otwarcie-przywroconego.ts: stan zlecenia otwarcia i rewizja kanału po zapisie)
    if (order.status !== 'ANULOWANE') {
      const d = await decyzjaAnulowaniaPrzywroconego(tx, order.id, input.externalRevision, flagsOf(order).sklepOtwartyRewizja)
      if (d.kind === 'POMIN') {
        await tx.order.update({ where: { id: order.id }, data: base })
        const juz = await tx.orderEvent.findFirst({ where: { orderId: order.id, kind: ZDARZENIE_ANULOWANIE_POMINIETE }, select: { id: true } })
        if (!juz) await tx.orderEvent.create({ data: { orderId: order.id, kind: ZDARZENIE_ANULOWANIE_POMINIETE, actorId: `system:${input.source}`, data: { powod: d.powod, rewizja: input.externalRevision ?? null } } })
        return { orderId: order.id, outcome: 'ZMIANA', reservedUnits: 0, shortUnits: 0, status: order.status }
      }
      if (d.kind === 'WYJASNIJ') {
        const nowy = !clarifyReasons(flagsOf(order)).includes(POWOD_ANULOWANE_W_SKLEPIE_PO_PRZYWROCENIU)
        const data = nowy ? { ...base, ...setClarify(order, POWOD_ANULOWANE_W_SKLEPIE_PO_PRZYWROCENIU) } : base
        await tx.order.update({ where: { id: order.id }, data: data as never })
        if (nowy) await tx.orderEvent.create({ data: { orderId: order.id, kind: 'ANULOWANE_W_KANALE_PO_PRZYWROCENIU', actorId: `system:${input.source}`, data: { rewizja: input.externalRevision ?? null } } })
        return { orderId: order.id, outcome: 'ZMIANA', reservedUnits: 0, shortUnits: 0, status: nowy ? 'DO_WYJASNIENIA' : order.status }
      }
    }
    await tx.order.update({ where: { id: order.id }, data: base })
    const st = await cancelInTx(tx, book, { ...order, ...base }, 'CANCELLED', `system:${input.source}`, now)
    await book.flush(tx, now)
    return { orderId: order.id, outcome: 'ZMIANA', reservedUnits: 0, shortUnits: 0, status: st }
  }

  // Edycja pozycji (3.7).
  const invoiced = await tx.reservation.count({ where: { orderId: order.id, state: { in: ['CONSUMING', 'CONSUMED'] } } })
  const byExt = new Map(order.lines.map((l) => [l.externalLineId, l]))
  const incomingByExt = new Map(incoming.map((l) => [l.externalLineId, l]))
  const changes: string[] = []
  for (const l of order.lines) {
    if (l.removed || isLocalLine(l)) continue
    const inc = incomingByExt.get(l.externalLineId)
    if (!inc) changes.push(`usunięta ${l.externalLineId}`)
    else if ((inc.productId ?? null) !== (l.productId ?? null) && l.productId) changes.push(`zmiana produktu ${l.externalLineId}`)
    else if (inc.qtyBase !== l.qty && l.productId) changes.push(`ilość ${l.externalLineId}`)
  }
  for (const inc of incoming) if (!byExt.has(inc.externalLineId)) changes.push(`nowa ${inc.externalLineId}`)

  let patch: Partial<Order> = { ...base }
  const stage = order.status === 'DO_WYJASNIENIA' ? (order.statusBeforeClarify ?? 'NOWE') : order.status
  const zk = order.status === 'NOWE' || czekaWZk(order) ? await przyjecieZk(tx, input) : null
  // pozycje zmienione z karty zamówienia. Kanał o tym nie wie, więc porównanie idzie ze zdjęciem kanału sprzed
  // edycji, nie z pozycjami w Kompletorze: bez zmiany w kanale edycja zostaje, ze zmianą — decyzja obsługi, bez nadpisania.
  // Zdjęcie i `zmianyWKanale` porównują tylko produkt i ilość. Sama zmiana ceny w kanale po edycji
  // z karty nie nadpisuje ceny w Kompletorze; sygnał daje porównanie cen po `updateOrder` (`zapiszOpisICeny`
  // z cenami kanału sprzed edycji, `cenyKanalu`): zamówienie idzie do „Do wyjaśnienia”.
  const zdjecie = flagsOf(order).edytowaneLokalnie ? flagsOf(order).pozycjeKanalu : undefined
  if (zdjecie && order.status !== 'ANULOWANE') {
    const wKanale = zmianyWKanale(zdjecie, incoming)
    if (wKanale.length) {
      const clarified = setClarify(order, POWOD_ZMIANY_W_KANALE)
      const noweZdjecie = Object.fromEntries(incoming.map((l) => [l.externalLineId, [l.productId, l.qtyBase] as [string | null, number]]))
      patch = { ...patch, ...clarified, flags: mergeFlags({ flags: clarified.flags! }, { pozycjeKanalu: noweZdjecie }) as Order['flags'] }
      await tx.orderEvent.create({ data: { orderId: order.id, kind: 'ZMIANA_W_KANALE_PO_EDYCJI', actorId: `system:${input.source}`, data: { changes: wKanale } } })
    }
  } else if (changes.length && order.status === 'ANULOWANE') {
    // anulowane zostaje anulowane (bez rezerwacji); zmiana tylko w historii do wglądu obsługi
    await tx.orderEvent.create({ data: { orderId: order.id, kind: 'EDYCJA_PO_ANULOWANIU', actorId: `system:${input.source}`, data: { changes } } })
  } else if (changes.length && order.stockReleasedAt && stage === 'NOWE' && invoiced === 0) {
    // towar zwolniony po nieudanej płatności online: pozycje jak w kanale, bez rezerwacji i bez braków; rezerwacja od
    // nowa dopiero po wpłacie albo po zmianie na przelew tradycyjny (z bieżących pozycji)
    for (const l of order.lines) {
      if (l.removed || isLocalLine(l)) continue
      const inc = incomingByExt.get(l.externalLineId)
      const entry = l.productId ? cat.get(l.productId) : undefined
      if (!inc) await tx.orderLine.update({ where: { id: l.id }, data: { removed: true } })
      else if (entry && (inc.productId ?? null) !== l.productId) patch = { ...patch, ...setClarify({ ...order, ...patch } as Order, `zmiana produktu w pozycji ${l.externalLineId}`) }
      else if (entry && inc.qtyBase !== l.qty && inc.qtyBase < l.qtyRejected)
        patch = { ...patch, ...setClarify({ ...order, ...patch } as Order, `zmiana ilości poniżej dosłanej lub zamienionej: ${l.externalLineId}`) }
      else if (entry && inc.qtyBase !== l.qty) await tx.orderLine.update({ where: { id: l.id }, data: { qty: inc.qtyBase, qtyChannel: inc.qtyChannel } })
    }
    for (const inc of incoming) {
      if (byExt.has(inc.externalLineId)) continue
      const entry = inc.productId ? cat.get(inc.productId) : undefined
      await tx.orderLine.create({
        data: {
          orderId: order.id,
          externalLineId: inc.externalLineId,
          offerId: inc.offerId,
          productId: entry ? inc.productId : null,
          qty: inc.qtyBase,
          qtyChannel: inc.qtyChannel,
          unitPriceGross: inc.unitPriceGross.toFixed(2),
          vatRate: inc.vatRate,
          ...opisPozycji(input.lines.find((x) => x.externalLineId === inc.externalLineId)),
          ...(opcjeOk ? opcjeDoUtworzenia(input.lines.find((x) => x.externalLineId === inc.externalLineId)) : {}),
        },
      })
      if (!entry) {
        if (!zk) patch = { ...patch, ...setClarify({ ...order, ...patch } as Order, 'niezmapowana oferta') }
      } else if (order.carrier === 'BEZ_WYSYLKI' && entry.kind !== 'DIGITAL')
        patch = { ...patch, ...setClarify({ ...order, ...patch } as Order, `towar w zamówieniu bez wysyłki: ${inc.externalLineId}`) }
    }
    await tx.orderEvent.create({ data: { orderId: order.id, kind: 'EDYCJA', actorId: `system:${input.source}`, data: { changes, bezRezerwacji: true } } })
  } else if (changes.length && (invoiced > 0 || !(BEFORE_PICKING.includes(stage) || ON_CARD.includes(stage)))) {
    // po spakowaniu albo po fakturze: bez automatu (3.7; między wydrukiem karty a SPAKOWANE niżej)
    patch = { ...patch, ...setClarify(order, `edycja w kanale po spakowaniu: ${changes.join(', ')}`) }
  } else if (changes.length) {
    for (const l of order.lines) {
      if (l.removed || isLocalLine(l)) continue
      const inc = incomingByExt.get(l.externalLineId)
      const entry = l.productId ? cat.get(l.productId) : undefined
      if (!inc && entry && l.qtyRejected > 0) {
        // usunięta w kanale pozycja ma sztuki już w dosyłce albo zamienione (`qtyRejected`): bez cichego usunięcia,
        // dosyłka z tym towarem czeka, decyzja obsługi (jak cięcie ilości poniżej dosłanej niżej)
        patch = { ...patch, ...setClarify({ ...order, ...patch } as Order, `pozycja usunięta w sklepie jest już w dosyłce lub zamianie: ${l.externalLineId}`) }
      } else if (!inc) {
        if (entry) await reduceUnits(tx, book, l.id, entry, l.qty - l.qtyRejected, 'LINE_CHANGED', now)
        await tx.orderLine.update({ where: { id: l.id }, data: { removed: true } })
      } else if (entry && (inc.productId ?? null) !== l.productId) {
        patch = { ...patch, ...setClarify({ ...order, ...patch } as Order, `zmiana produktu w pozycji ${l.externalLineId}`) }
      } else if (entry && inc.qtyBase > l.qty) {
        const r = await reserveUnits(tx, book, order.id, l.id, entry, inc.qtyBase - l.qty)
        reserved += r.reservedUnits
        short += r.shortUnits
        await tx.orderLine.update({ where: { id: l.id }, data: { qty: inc.qtyBase, qtyChannel: inc.qtyChannel } })
      } else if (entry && inc.qtyBase < l.qtyRejected) {
        // cięcie wchodzi w sztuki już dosłane albo zamienione (`qtyRejected`), których pozycja nie ma: decyzja obsługi
        patch = { ...patch, ...setClarify({ ...order, ...patch } as Order, `zmiana ilości poniżej dosłanej lub zamienionej: ${l.externalLineId}`) }
      } else if (entry && inc.qtyBase < l.qty) {
        await reduceUnits(tx, book, l.id, entry, l.qty - inc.qtyBase, 'LINE_CHANGED', now)
        await tx.orderLine.update({ where: { id: l.id }, data: { qty: inc.qtyBase, qtyChannel: inc.qtyChannel } })
      }
    }
    for (const inc of incoming) {
      if (byExt.has(inc.externalLineId)) continue
      const entry = inc.productId ? cat.get(inc.productId) : undefined
      const line = await tx.orderLine.create({
        data: {
          orderId: order.id,
          externalLineId: inc.externalLineId,
          offerId: inc.offerId,
          productId: entry ? inc.productId : null,
          qty: inc.qtyBase,
          qtyChannel: inc.qtyChannel,
          unitPriceGross: inc.unitPriceGross.toFixed(2),
          vatRate: inc.vatRate,
          ...opisPozycji(input.lines.find((x) => x.externalLineId === inc.externalLineId)),
          ...(opcjeOk ? opcjeDoUtworzenia(input.lines.find((x) => x.externalLineId === inc.externalLineId)) : {}),
        },
      })
      if (!entry) {
        if (!zk) patch = { ...patch, ...setClarify({ ...order, ...patch } as Order, 'niezmapowana oferta') }
        continue
      }
      // zamówienie bez wysyłki dostało towar: paczka potrzebuje przewoźnika, decyzja obsługi
      if (order.carrier === 'BEZ_WYSYLKI' && entry.kind !== 'DIGITAL')
        patch = { ...patch, ...setClarify({ ...order, ...patch } as Order, `towar w zamówieniu bez wysyłki: ${inc.externalLineId}`) }
      const r = await reserveUnits(tx, book, order.id, line.id, entry, inc.qtyBase)
      reserved += r.reservedUnits
      short += r.shortUnits
    }
    // karta w ręku zbieracza: pozycje już nowe, zbierać i pakować dopiero z nowego wydruku (3.7). Bez
    // rezerwacji nie ma czego zbierać: nowej karty się nie wydrukuje albo nie da się z niej spakować, a ZEBRANE nie ma
    // drogi wstecz, więc zamiast flagi decyzja obsługi; flaga z wcześniejszej edycji też schodzi
    const staleCard = ON_CARD.includes(stage) && (await tx.reservation.count({ where: { orderId: order.id, state: 'ACTIVE' } })) > 0
    if (ON_CARD.includes(stage) && !staleCard) {
      const clarified = setClarify({ ...order, ...patch } as Order, 'edycja w kanale po wydruku: nic do zbierania')
      patch = { ...patch, ...clarified, flags: mergeFlags({ flags: clarified.flags! }, { kartaNieaktualna: undefined }) as Order['flags'] }
    }
    if (staleCard) patch = { ...patch, flags: mergeFlags({ ...order, ...patch } as Order, { kartaNieaktualna: true }) as Order['flags'] }
    await tx.orderEvent.create({ data: { orderId: order.id, kind: 'EDYCJA', actorId: `system:${input.source}`, data: { changes, ...(staleCard ? { kartaNieaktualna: true } : {}) } } })
  }
  if (zk && !patch.status && !isPaid(order.paymentState) && !isPaid(input.paymentState) && input.paymentMethod !== '(brak)') {
    if (zk.status !== order.status) Object.assign(patch, zk)
    patch.paymentMethod = input.paymentMethod
  }
  await tx.order.update({ where: { id: order.id }, data: patch as never })
  await updateFailedOnlinePayment(tx, book, cat, order.id, input, `system:${input.source}`, now)

  // Płatność (T2, 3.3 „płatność po zwolnieniu”).
  let status = (patch.status ?? order.status) as OrderStatus
  // pobranie cofnięte na karcie: kanał dalej mówi „pobranie”, a zmiana z karty zostaje (wpłata z kanału przechodzi)
  const pobranieCofnieteNaKarcie = input.paymentState === 'COD' && flagsOf(order).platnoscZKarty === 'UNPAID'
  if (isPaid(input.paymentState) && !isPaid(order.paymentState) && !pobranieCofnieteNaKarcie) {
    // zamówienie zmienione z karty przed wpłatą. Klient zapłacił w kanale kwotę kanału, nie
    // kwotę po edycji, więc podstawą rozliczenia (dopłata / zwrot różnicy) jest kwota z kanału.
    if (input.paymentState !== 'COD') {
      const fresh = await tx.order.findUniqueOrThrow({ where: { id: order.id } })
      const f = flagsOf(fresh)
      if (f.edytowaneLokalnie && f.kwotaZaplacona === undefined)
        await tx.order.update({ where: { id: order.id }, data: { flags: mergeFlags(fresh, { kwotaZaplacona: input.totalGross.toFixed(2) }) } })
    }
    status = await applyPaymentInTx(tx, book, order.id, input.paymentState, cat, `system:${input.source}`, now)
  } else if (input.paymentState === 'PARTIAL' && !isPaid(order.paymentState)) {
    // częściowa wpłata po przyjęciu (wcześniej ginęła: zamówienie zostawało UNPAID i automat je anulował)
    status = await zapiszWplateCzesciowaInTx(tx, book, cat, order.id, input, `system:${input.source}`, now)
  }
  if (!(await hasOpenShortage(tx, order.id))) {
    const fresh = await tx.order.findUniqueOrThrow({ where: { id: order.id } })
    if (flagsOf(fresh).brakuje) await tx.order.update({ where: { id: order.id }, data: { flags: mergeFlags(fresh, { brakuje: false }) } })
  } else if (short > 0) {
    const fresh = await tx.order.findUniqueOrThrow({ where: { id: order.id } })
    await tx.order.update({ where: { id: order.id }, data: { flags: mergeFlags(fresh, { brakuje: true }) } })
  }
  await refreshShortageWait(tx, order.id, now) // edycja może zabrać ostatnią rezerwację albo zamknąć braki
  // przedsprzedaż bez limitu: kanał odlicza stan w różnych chwilach (Woo dopiero przy on-hold, processing albo wpłacie,
  // nie przy pending), więc każda przyjęta rewizja otwartego zamówienia wymusza ponowną wysyłkę celu
  if (status !== 'ANULOWANE') await forcePushPresaleUnlimited(tx, order, now)
  await book.flush(tx, now)
  return { orderId: order.id, outcome: 'ZMIANA', reservedUnits: reserved, shortUnits: short, status }
}

type WejsciePlatnosci = Pick<IncomingOrder, 'paymentFailedOnline' | 'paymentOffline' | 'paymentOnlineConfirming' | 'paymentOnlineInProgress' | 'paymentState'>

/**
 * Bramka online potwierdza płatność (`paymentOnlineConfirming`), a od `od` minął próg z zasad rezerwacji
 * (`onlineConfirmingExpiresAt`) bez wpłaty: dalej to samo co nieudana płatność online (porzucona płatność, nie
 * potwierdzanie). Przed progiem, bez `od` i przy wpłacie wejście bez zmian.
 */
function poPotwierdzaniu<T extends WejsciePlatnosci>(input: T, od: Date | null, policy: Policy, now: Date): T {
  if (!input.paymentOnlineConfirming || !od || isPaid(input.paymentState) || input.paymentOffline) return input
  if (onlineConfirmingExpiresAt(od, policy) > now) return input
  return { ...input, paymentOnlineConfirming: false, paymentFailedOnline: true, paymentOnlineInProgress: false }
}

/** Zapisany początek potwierdzania płatności (`flags.potwierdzanieOnlineOd`); nieczytelny = brak. */
function potwierdzanieOdZFlag(o: Pick<Order, 'flags'>): Date | null {
  const v = flagsOf(o).potwierdzanieOnlineOd
  if (typeof v !== 'string') return null
  const d = new Date(v)
  return Number.isNaN(d.getTime()) ? null : d
}

/**
 * Znacznik nieudanej albo nieukończonej płatności online po odczycie z kanału: raz ustawiony zostaje (np. Woo `failed`
 * → `pending` przy ponownej próbie tej samej bramki), schodzi przy metodzie offline (klient wybrał przelew
 * tradycyjny), przy wpłacie i gdy bramka potwierdza wpłatę (pieniądze mogły już wyjść od klienta: wariant ostrożny,
 * towaru takiego zamówienia nie zwalniamy wcześniej).
 */
function failedOnlineAfter(prev: boolean, input: Pick<IncomingOrder, 'paymentFailedOnline' | 'paymentOffline' | 'paymentOnlineConfirming' | 'paymentState'>): boolean {
  if (input.paymentOffline || input.paymentOnlineConfirming || isPaid(input.paymentState)) return false
  return prev || !!input.paymentFailedOnline
}

/**
 * Termin przypomnienia nieopłaconego: zwykły z zasad firmy, a przy nieudanej płatności online bez żadnej wpłaty pytanie
 * o płatność rano po N dniach kalendarzowych od `from` (`failedOnlineRemindAt`: nie w przeszłości, przed terminem
 * anulowania). Częściowo opłacone dostaje zwykły mail, więc i zwykły termin.
 */
function remindAtOf(terms: Terms, failedOnlineUnpaid: boolean, from: Date, policy: Policy, now: Date): Date {
  return failedOnlineUnpaid ? failedOnlineRemindAt(from, policy, terms.remindAt, terms.reservationDeadline, now) : terms.remindAt
}

/**
 * Zmiana znacznika nieudanej płatności online na zamówieniu już przyjętym (pod blokadą, w transakcji odczytu kanału).
 * Działa tylko dla zamówienia otwartego, nieopłaconego i z terminem płatności; zwykłe terminy (przypomnienie,
 * anulowanie) się nie zmieniają. Włączenie = termin zwolnienia towaru od złożenia z zasad firmy (minął → zwolnienie od
 * razu, gdy zamówienie jest w Nowych; w „Do wyjaśnienia” zwolni je worker po wyjaśnieniu). Zdjęcie (klient wybrał
 * przelew tradycyjny albo pobranie, albo bramka potwierdza wpłatę) = bez terminu zwolnienia, a towar już zwolniony
 * wraca na to, co jest na stanie. Płatność w toku (klient wciąż płaci w bramce) trzyma towar co najmniej
 * `MIN_ONLINE_PAYMENT_IN_PROGRESS_HOLD_HOURS` od złożenia. Znacznik bez zmian (np. płatność w toku, potem odrzucona) =
 * termin zwolnienia bez zmian. Bramka potwierdza płatność dłużej niż próg (`onlineConfirmingExpiresAt` od zapisanego
 * początku potwierdzania) bez wpłaty = jak nieudana płatność online; ten sam odczyt przed progiem zdejmuje skrócenie.
 * Anulowane i opłacone: sam znacznik.
 */
async function updateFailedOnlinePayment(tx: Tx, book: StockBook, cat: Map<string, CatalogEntry>, orderId: string, wejscie: WejsciePlatnosci, actorId: string, now: Date): Promise<void> {
  const o = await tx.order.findUniqueOrThrow({ where: { id: orderId } })
  // potwierdzanie płatności (otwarte z terminem płatności): początek z pierwszego odczytu tego stanu (zostaje przy
  // kolejnych odczytach), schodzi przy każdym innym stanie płatności z kanału
  const zapisaneOd = potwierdzanieOdZFlag(o)
  const otwarteNieoplacone = o.status !== 'ANULOWANE' && !!o.reservationDeadline && !isPaid(o.paymentState)
  const potwierdzanieOd = otwarteNieoplacone && wejscie.paymentOnlineConfirming && !isPaid(wejscie.paymentState) && !wejscie.paymentOffline ? (zapisaneOd ?? now) : null
  const polityka = potwierdzanieOd ? await getPolicy(tx) : null
  const input = polityka ? poPotwierdzaniu(wejscie, potwierdzanieOd, polityka, now) : wejscie
  const poProgu = !!wejscie.paymentOnlineConfirming && !input.paymentOnlineConfirming
  const prev = flagsOf(o).nieudanaPlatnoscOnline === true
  const next = failedOnlineAfter(prev, input)
  const odZmiana = (potwierdzanieOd?.getTime() ?? null) !== (zapisaneOd?.getTime() ?? null) || (!potwierdzanieOd && flagsOf(o).potwierdzanieOnlineOd !== undefined)
  if (prev === next) {
    if (odZmiana) await tx.order.update({ where: { id: orderId }, data: { flags: mergeFlags(o, { potwierdzanieOnlineOd: potwierdzanieOd?.toISOString() }) } })
    return
  }
  await tx.order.update({ where: { id: orderId }, data: { flags: mergeFlags(o, { nieudanaPlatnoscOnline: next || undefined, potwierdzanieOnlineOd: potwierdzanieOd?.toISOString() }) } })
  if (o.status === 'ANULOWANE' || isPaid(o.paymentState) || isPaid(input.paymentState) || !o.reservationDeadline) return
  // po zbieraniu albo po zamknięciu (np. punkt cięcia): towar nie wraca do zamówienia, same terminy zwolnienia schodzą
  if (!przedZbieraniem(o)) {
    if (o.stockReleaseAt || o.stockReleasedAt) await tx.order.update({ where: { id: orderId }, data: { stockReleaseAt: null, stockReleasedAt: null } })
    return
  }
  const policy = polityka ?? (await getPolicy(tx))
  // przypomnienie jeszcze nie poszło: przy nieudanej płatności online bez wpłaty pytanie o płatność rano (nie w
  // przeszłości), w pozostałych przypadkach (znacznik zdjęty: przelew tradycyjny; częściowa wpłata) zwykły termin z zasad
  // przyjęcia, nie wcześniej niż dotychczasowy i nie po terminie anulowania (zasady mogły się zmienić po przyjęciu)
  if (!o.reminderSentAt && o.remindAt) {
    const regular = termsFor(o.createdAtChannel, { ...policy, seasonMode: o.termsSeasonMode ?? policy.seasonMode }).remindAt
    const zwykly = regular < o.reservationDeadline ? new Date(Math.max(regular.getTime(), o.remindAt.getTime())) : o.remindAt
    const remindAt = next && input.paymentState === 'UNPAID' ? failedOnlineRemindAt(o.createdAtChannel, policy, o.remindAt, o.reservationDeadline, now) : zwykly
    if (remindAt.getTime() !== o.remindAt.getTime()) await tx.order.update({ where: { id: orderId }, data: { remindAt } })
  }
  if (next) {
    if (o.stockReleasedAt) return
    const at = stockReleaseAtFor(o.createdAtChannel, policy, { wTrakcie: !!input.paymentOnlineInProgress })
    await tx.order.update({ where: { id: orderId }, data: { stockReleaseAt: at } })
    // po progu potwierdzania: w historii chwila, od której bramka „potwierdzała” płatność
    await tx.orderEvent.create({ data: { orderId, kind: 'NIEUDANA_PLATNOSC_ONLINE', actorId, data: { zwolnienieTowaru: at.toISOString(), ...(poProgu && potwierdzanieOd ? { potwierdzanieOd: potwierdzanieOd.toISOString() } : {}) } } })
    if (at <= now && o.status === 'NOWE' && o.paymentState === 'UNPAID') await releaseStockInTx(tx, book, orderId, actorId, now)
    return
  }
  await tx.order.update({ where: { id: orderId }, data: { stockReleaseAt: null } })
  const kind = input.paymentOffline ? 'PLATNOSC_OFFLINE' : 'PLATNOSC_ONLINE_W_POTWIERDZENIU'
  await tx.orderEvent.create({ data: { orderId, kind, actorId, data: { towarZwolniony: !!o.stockReleasedAt } } })
  if (o.stockReleasedAt) await reserveReleasedInTx(tx, book, cat, orderId, actorId, now)
}

/**
 * Zwolnienie towaru zamówienia z nieudaną płatnością online po krótkim terminie (blokady zamówienia i stanów już
 * wzięte). Zamówienie zostaje otwarte i nieopłacone (status, płatność, zwykłe terminy bez zmian, do sklepu nic nie
 * idzie); rezerwacje zwolnione, braki zamknięte, znacznik `stockReleasedAt`. Stan wraca do kanałów jak przy anulowaniu.
 */
async function releaseStockInTx(tx: Tx, book: StockBook, orderId: string, actorId: string, now: Date): Promise<number> {
  const released = await releaseOrder(tx, book, orderId, 'FAILED_ONLINE_PAYMENT', now)
  const fresh = await tx.order.findUniqueOrThrow({ where: { id: orderId } })
  const godzin = (await getPolicy(tx)).failedOnlinePaymentHoldHours
  await tx.order.update({ where: { id: orderId }, data: { stockReleaseAt: null, stockReleasedAt: now, shortageWaitUntil: null, flags: mergeFlags(fresh, { brakuje: false }) } })
  await tx.orderEvent.create({ data: { orderId, kind: 'TOWAR_ZWOLNIONY', actorId, data: { released, godzin } } })
  await forcePushForOrder(tx, fresh, now)
  return released
}

/**
 * Towar zwolniony po nieudanej płatności online wraca do zamówienia (wpłata albo przelew tradycyjny; blokady wzięte):
 * rezerwacja od nowa na to, co jest dostępne, reszta na braki zwykłą drogą (flaga `brakuje`, termin „brak wszystkiego”).
 * Status zostawia wywołujący. Bez znacznika zwolnienia nic nie robi (idempotentne).
 */
async function reserveReleasedInTx(tx: Tx, book: StockBook, cat: Map<string, CatalogEntry>, orderId: string, actorId: string, now: Date): Promise<{ reserved: number; short: number }> {
  const order = await tx.order.findUniqueOrThrow({ where: { id: orderId }, include: { lines: true } })
  if (!order.stockReleasedAt) return { reserved: 0, short: 0 }
  if (!przedZbieraniem(order)) {
    // zamówienie już poza Nowymi (np. zamknięte punktem cięcia, bo obsłużył je inny system): rezerwacja nie miałaby kto
    // zużyć, więc tylko znaczniki zwolnienia schodzą
    await tx.order.update({ where: { id: orderId }, data: { stockReleasedAt: null, stockReleaseAt: null } })
    return { reserved: 0, short: 0 }
  }
  let reserved = 0
  let short = 0
  for (const l of order.lines) {
    if (l.removed || !l.productId) continue
    const entry = cat.get(l.productId)
    if (!entry) continue
    const r = await reserveUnits(tx, book, order.id, l.id, entry, l.qty - l.qtyRejected)
    reserved += r.reservedUnits
    short += r.shortUnits
  }
  // zamówienie bez wysyłki (same e-booki przy przyjęciu), a po zwolnieniu doszedł towar fizyczny: bez przewoźnika
  // nikt go nie wyśle, więc decyzja obsługi
  const clarify = order.carrier === 'BEZ_WYSYLKI' && reserved + short > 0 ? setClarify(order, POWOD_TOWAR_BEZ_WYSYLKI) : {}
  await tx.order.update({ where: { id: orderId }, data: { ...clarify, stockReleasedAt: null, stockReleaseAt: null, flags: mergeFlags({ flags: (clarify as Partial<Order>).flags ?? order.flags }, { brakuje: short > 0 }) } as never })
  await tx.orderEvent.create({ data: { orderId, kind: 'TOWAR_ZAREZERWOWANY_PONOWNIE', actorId, data: { reserved, short } } })
  await refreshShortageWait(tx, orderId, now)
  return { reserved, short }
}

/** Powód „Do wyjaśnienia”: towar fizyczny w zamówieniu bez wysyłki po powrocie rezerwacji. */
export const POWOD_TOWAR_BEZ_WYSYLKI = 'towar w zamówieniu bez wysyłki'

/**
 * Etap przed zbieraniem, w którym towar zwolniony po nieudanej płatności online może wrócić do zamówienia: Nowe, ZK albo
 * Do wyjaśnienia z Nowych / Do realizacji (albo bez zapisanego etapu).
 */
export function przedZbieraniem(o: Pick<Order, 'status' | 'statusBeforeClarify'> & { companyStatus?: string | null }): boolean {
  if (o.status === 'NOWE' || (o.status === 'DO_REALIZACJI' && o.companyStatus === 'ZK')) return true
  return o.status === 'DO_WYJASNIENIA' && (o.statusBeforeClarify === null || o.statusBeforeClarify === 'NOWE' || o.statusBeforeClarify === 'DO_REALIZACJI')
}

/** Kto anulował zamówienie (ostatnie zdarzenie ANULOWANE): `system:<źródło>` dla kanału, inaczej obsługa albo rdzeń. */
async function cancelledBy(tx: Tx, orderId: string): Promise<string | null> {
  const e = await tx.orderEvent.findFirst({ where: { orderId, kind: 'ANULOWANE' }, orderBy: { createdAt: 'desc' }, select: { actorId: true } })
  return e?.actorId ?? null
}

/**
 * Reaktywacja anulowanego w kanale (blokady już wzięte): pozycje dostają rezerwację od nowa (braki → Shortage),
 * status naturalny wg płatności, przy brakach, niezmapowanej ofercie albo nieznanej metodzie dostawy → DO_WYJASNIENIA.
 * Po fakturze (CONSUMED) zwraca null: towar już wyszedł w BL/wFirmie, decyzja obsługi (alert).
 * Termin płatności nieopłaconego liczy się od `termsFrom` (domyślnie chwila przywrócenia).
 */
async function reactivateInTx(
  tx: Tx,
  book: StockBook,
  order: Order & { lines: { id: string; productId: string | null; qty: number; qtyRejected: number; removed: boolean }[] },
  input: Pick<IncomingOrder, 'paymentState' | 'paymentFailedOnline' | 'paymentOffline' | 'paymentOnlineConfirming' | 'paymentOnlineInProgress'>,
  cat: Map<string, CatalogEntry>,
  actorId: string,
  now: Date,
  termsFrom: Date = now,
  eventKind = 'PRZYWROCONE_W_KANALE',
): Promise<{ order: Order; reserved: number; short: number } | null> {
  const invoiced = (await tx.reservation.count({ where: { orderId: order.id, state: 'CONSUMED' } })) + (await tx.invoiceAttempt.count({ where: { orderId: order.id, state: 'ISSUED' } }))
  if (invoiced > 0) {
    await alert(tx, 'REAKTYWACJA_PO_FAKTURZE', order.id, 'Zamówienie anulowane po fakturze wróciło w kanale jako otwarte — sprawdź i przywróć ręcznie albo anuluj w kanale', `reaktywacja-po-fakturze:${order.id}`)
    return null
  }
  let reserved = 0
  let short = 0
  for (const l of order.lines) {
    if (l.removed || !l.productId) continue
    const entry = cat.get(l.productId)
    if (!entry) continue
    const r = await reserveUnits(tx, book, order.id, l.id, entry, l.qty - l.qtyRejected)
    reserved += r.reservedUnits
    short += r.shortUnits
  }
  // przywrócone w kanale: kanał znowu zdjął sztuki, a cel przedsprzedaży bez limitu stoi
  await forcePushPresaleUnlimited(tx, order, now)
  const paid = isPaid(input.paymentState)
  const natural: OrderStatus = paid ? 'DO_REALIZACJI' : 'NOWE'
  const policy = await getPolicy(tx)
  const terms = paid ? null : termsFor(termsFrom, policy) // nowy termin płatności (domyślnie od chwili przywrócenia)
  // bramka potwierdza płatność: początek liczony od nowego terminu płatności
  const potwierdzanieOd = terms && input.paymentOnlineConfirming && !input.paymentOffline ? termsFrom : null
  const eff = poPotwierdzaniu(input, potwierdzanieOd, policy, now)
  // nieudana płatność online (znacznik z kanału albo zapisany wcześniej): termin zwolnienia towaru od `termsFrom`
  const failedOnline = failedOnlineAfter(flagsOf(order).nieudanaPlatnoscOnline === true, eff)
  const stockReleaseAt = terms && failedOnline ? stockReleaseAtFor(termsFrom, policy, { wTrakcie: !!eff.paymentOnlineInProgress }) : null
  const reasons: string[] = []
  if (short > 0) reasons.push('przywrócone w kanale po anulowaniu: brak towaru')
  if (order.lines.some((l) => !l.removed && !l.productId)) reasons.push('niezmapowana oferta')
  if (order.carrier === 'BRAK') reasons.push(powodNieznanejDostawy(order.deliveryMethod))
  // dosyłka anulowana razem z zamówieniem nie wraca sama: jej pozycje nie są już w zamówieniu głównym
  const anulowaneDzieci = await tx.order.findMany({ where: { parentOrderId: order.id, status: 'ANULOWANE' }, select: { externalId: true } })
  if (anulowaneDzieci.some((d) => DOSYLKA.test(d.externalId))) reasons.push('przywrócone w kanale po anulowaniu: anulowana dosyłka wymaga decyzji')
  const upd: Partial<Order> = {
    status: reasons.length ? 'DO_WYJASNIENIA' : natural,
    statusBeforeClarify: reasons.length ? natural : null,
    cancelReason: null,
    pendingAction: null,
    paymentState: input.paymentState,
    termsSeasonMode: terms ? terms.seasonMode : order.termsSeasonMode,
    remindAt: terms ? remindAtOf(terms, failedOnline && input.paymentState === 'UNPAID', termsFrom, policy, now) : null,
    reminderSentAt: null,
    reservationDeadline: terms?.reservationDeadline ?? null,
    stockReleaseAt,
    stockReleasedAt: null,
    shortageWaitUntil: short > 0 && reserved === 0 && !(await hasOpenPresaleShortage(tx, order.id)) ? addBusinessDays(now, policy.allOutOfStockWaitBusinessDays) : null,
    // nowy termin płatności: znacznik niedopłaty po terminie schodzi (po nowym terminie znów decyduje obsługa)
    flags: mergeFlags(order, {
      brakuje: short > 0 || undefined,
      ...withReasons(reasons),
      niedoplata: input.paymentState === 'PARTIAL' || undefined,
      nieudanaPlatnoscOnline: failedOnline || undefined,
      potwierdzanieOnlineOd: potwierdzanieOd?.toISOString(),
      niedoplataPoTerminie: undefined,
    }) as Order['flags'],
  }
  const fresh = await tx.order.update({ where: { id: order.id }, data: upd as never })
  // zamówienie znów otwarte: wpłata klienta należy do niego, nie jest już do zwrotu
  await zamknijAlertyZwrotu(tx, order.id, now)
  await tx.orderEvent.create({ data: { orderId: order.id, kind: eventKind, actorId, data: { reserved, short, status: upd.status } } })
  // linki do pobrania zgaszone przy anulowaniu: opłacone zamówienie dostaje nowe (plan akcji wyśle je mailem);
  // nieopłacone czeka, biuro ma „Wyślij ponownie” na karcie. Błąd linku nie cofa przywrócenia, tylko alert
  if (input.paymentState === 'PAID') {
    const l = await przywrocLinki(tx, order, { actorId, now })
    if (l.bledy) await alert(tx, ALERT_LINK_NIEPRZYWROCONY, order.id, `Zamówienie wróciło po anulowaniu, ale ${l.bledy} link(i) do pobrania nie dało się odnowić. Użyj „Wyślij ponownie” na karcie zamówienia.`, `cyfrowe-przywrocenie:${order.id}:${now.getTime()}`)
  }
  if (stockReleaseAt && stockReleaseAt <= now && upd.status === 'NOWE' && input.paymentState === 'UNPAID') {
    await releaseStockInTx(tx, book, order.id, actorId, now)
    return { order: await tx.order.findUniqueOrThrow({ where: { id: order.id } }), reserved: 0, short: 0 }
  }
  return { order: fresh, reserved, short }
}

/** Wynik przeliczenia zamówienia anulowanego przez kanał z powodu nieudanej płatności. */
export type WynikNieudanejPlatnosci = 'otwarte' | 'otwarte-zwolnione' | 'po-terminie' | 'pominiete'

/**
 * Zamówienie przyjęte jako anulowane przez kanał, choć w kanale jest tylko nieudana płatność (Woo `failed`, dawna mapa
 * adaptera): dziś takie zamówienie jest otwarte i nieopłacone jak `pending`. Termin płatności z polityki firmy liczony
 * od złożenia zamówienia (jak przy przyjęciu):
 * - termin nie minął → rezerwacja od nowa (braki → Do wyjaśnienia), status Nowe, przypomnienie i mail „Brak płatności”
 *   wg zwykłych terminów; zamówienie liczy się jako nieudana płatność online (polecenie bierze tylko kopie w statusie
 *   nieudanej płatności; przelew tradycyjny poprawi się sam przy kolejnej zmianie w sklepie), więc gdy krótki termin od
 *   złożenia już minął, towar zwalnia się od razu ('otwarte-zwolnione': otwarte, bez rezerwacji, czeka na płatność);
 * - termin minął → tylko powód anulowania „nieopłacone po terminie” (EXPIRED_UNPAID), bez ruchu rezerwacji i stanów
 *   (rezerwacja zwolniona przy anulowaniu), czyli stan, w którym zamówienie byłoby, gdyby od początku było otwarte.
 * Warunki sprawdzane pod blokadą zamówienia: Anulowane i nieopłacone, bez faktury, a do tego albo powód CANCELLED
 * z ostatnim anulowaniem z odczytu tego konta (`system:poll:<kanał>:<konto>`), albo zamówienie przyjęte od razu jako
 * anulowane przez ten odczyt (bez powodu i bez anulowania w dzienniku). Do tego ostatni status kopii zamówienia z kanału
 * musi być `statusKanalu` (nieudana płatność): sprawdzane tu, pod blokadą, a nie u wywołującego, żeby zamówienie
 * anulowane w sklepie (np. `failed` → `cancelled` między wyborem kandydatów a blokadą) nie wróciło do „Nowe” z
 * rezerwacją. Inne = 'pominiete' (nic nie zmienia). Idempotentne.
 */
export async function przywrocNieudanaPlatnosc(db: Db, orderId: string, ctx: Ctx & { naSucho?: boolean; statusKanalu: string }): Promise<WynikNieudanejPlatnosci> {
  const now = ctx.now ?? new Date()
  const wh = ctx.warehouseId ?? DEFAULT_WAREHOUSE
  const actorId = ctx.actorId ?? 'system:nieudana-platnosc'
  return runTx(db, async (tx) => {
    const order = await lockOrderById(tx, orderId)
    if (order.status !== 'ANULOWANE' || order.paymentState !== 'UNPAID') return 'pominiete'
    // kopia z kanału czytana pod blokadą zamówienia. Odczyt kanału zapisuje kopię przed przyjęciem do rdzenia: nowszy
    // status (np. cancelled) widoczny tu = pomijamy; zapisany po naszym odczycie = przyjęcie tej rewizji idzie pod tą samą
    // blokadą już po przywróceniu i anuluje zamówienie zwykłą ścieżką (towar wraca).
    const kopia = await tx.channelOrderSnapshot.findFirst({ where: { channel: order.channel, channelAccountId: order.channelAccountId, externalId: order.externalId }, select: { channelStatus: true } })
    if (!ctx.statusKanalu || kopia?.channelStatus !== ctx.statusKanalu) return 'pominiete'
    const odczyt = `system:poll:${order.channel}:${order.channelAccountId}`
    if (order.cancelReason === 'CANCELLED') {
      // anulowane po przyjęciu: ostatnie anulowanie z odczytu tego konta
      if ((await cancelledBy(tx, order.id)) !== odczyt) return 'pominiete'
    } else if (order.cancelReason === null) {
      // przyjęte od razu jako anulowane (pierwszy odczyt już w statusie nieudanej płatności): bez anulowania w dzienniku
      if (await tx.orderEvent.count({ where: { orderId, kind: 'ANULOWANE' } })) return 'pominiete'
      const przyjete = await tx.orderEvent.findFirst({ where: { orderId, kind: 'PRZYJETE' }, select: { actorId: true } })
      if (przyjete?.actorId !== odczyt) return 'pominiete'
    } else return 'pominiete'
    const invoiced = (await tx.reservation.count({ where: { orderId, state: { in: ['CONSUMING', 'CONSUMED'] } } })) + (await tx.invoiceAttempt.count({ where: { orderId } }))
    if (invoiced > 0) return 'pominiete'
    const terms = termsFor(order.createdAtChannel, await getPolicy(tx))
    if (terms.reservationDeadline <= now) {
      if (ctx.naSucho) return 'po-terminie'
      await tx.order.update({ where: { id: orderId }, data: { cancelReason: 'EXPIRED_UNPAID' } })
      await tx.orderEvent.create({ data: { orderId, kind: 'NIEUDANA_PLATNOSC_PO_TERMINIE', actorId, data: { terminAnulowania: terms.reservationDeadline.toISOString() } } })
      return 'po-terminie'
    }
    // na sucho bez rezerwacji: zwolnienie od razu zakłada Nowe (przy braku towaru zamówienie poszłoby do wyjaśnienia)
    if (ctx.naSucho) return stockReleaseAtFor(order.createdAtChannel, await getPolicy(tx)) <= now ? 'otwarte-zwolnione' : 'otwarte'
    const { book, cat } = await bookForOrder(tx, orderId, wh)
    const full = await tx.order.findUniqueOrThrow({ where: { id: orderId }, include: { lines: true } })
    const fresh = await reactivateInTx(tx, book, full, { paymentState: order.paymentState, paymentFailedOnline: true }, cat, actorId, now, order.createdAtChannel, 'NIEUDANA_PLATNOSC_OTWARTE')
    if (!fresh) return 'pominiete'
    await refreshShortageWait(tx, orderId, now)
    await book.flush(tx, now)
    return fresh.order.stockReleasedAt ? 'otwarte-zwolnione' : 'otwarte'
  })
}

/** Wynik oznaczenia otwartego zamówienia jako nieudanej płatności online. */
export type WynikOznaczeniaNieudanej = 'oznaczone' | 'oznaczone-zwolnione' | 'pominiete'

/**
 * Zamówienie otwarte i nieopłacone, przyjęte przed rozpoznawaniem nieudanej płatności online (bez znacznika), choć
 * ostatni status kopii z kanału to nieudana płatność (`statusKanalu`, Woo `failed`): dostaje to, co dostałoby przy
 * przyjęciu dziś, tą samą drogą co odczyt kanału (`updateFailedOnlinePayment`): znacznik, termin zwolnienia towaru od
 * złożenia z zasad firmy (minął = towar zwolniony od razu, gdy zamówienie jest w Nowych i bez wpłaty) i przypomnienie
 * z pytaniem o płatność rano następnego dnia (gdy przypomnienie jeszcze nie poszło). Termin anulowania bez zmian.
 * Warunki pod blokadą: przed zbieraniem, nieopłacone, z terminem płatności, bez znacznika, kopia w `statusKanalu`.
 * `wTrakcie`: kopia to płatność w toku (np. Woo `pending`), dolna granica trzymania towaru jak przy odczycie kanału.
 * Inne = 'pominiete'. Idempotentne (drugie przejście widzi znacznik).
 */
export async function oznaczNieudanaPlatnoscOtwartego(db: Db, orderId: string, ctx: Ctx & { naSucho?: boolean; statusKanalu: string; wTrakcie?: boolean }): Promise<WynikOznaczeniaNieudanej> {
  const now = ctx.now ?? new Date()
  const wh = ctx.warehouseId ?? DEFAULT_WAREHOUSE
  const actorId = ctx.actorId ?? 'system:nieudana-platnosc'
  return runTx(db, async (tx) => {
    const order = await lockOrderById(tx, orderId)
    if (!przedZbieraniem(order) || isPaid(order.paymentState) || !order.reservationDeadline || flagsOf(order).nieudanaPlatnoscOnline === true) return 'pominiete'
    const kopia = await tx.channelOrderSnapshot.findFirst({ where: { channel: order.channel, channelAccountId: order.channelAccountId, externalId: order.externalId }, select: { channelStatus: true } })
    if (!ctx.statusKanalu || kopia?.channelStatus !== ctx.statusKanalu) return 'pominiete'
    if ((await tx.reservation.count({ where: { orderId, state: { in: ['CONSUMING', 'CONSUMED'] } } })) > 0) return 'pominiete'
    const policy = await getPolicy(tx)
    const zwolni = order.status === 'NOWE' && order.paymentState === 'UNPAID' && stockReleaseAtFor(order.createdAtChannel, policy, { wTrakcie: !!ctx.wTrakcie }) <= now
    if (ctx.naSucho) return zwolni ? 'oznaczone-zwolnione' : 'oznaczone'
    const { book, cat } = await bookForOrder(tx, orderId, wh)
    await updateFailedOnlinePayment(tx, book, cat, orderId, { paymentState: order.paymentState, paymentFailedOnline: true, paymentOffline: false, paymentOnlineInProgress: !!ctx.wTrakcie }, actorId, now)
    await book.flush(tx, now)
    const fresh = await tx.order.findUniqueOrThrow({ where: { id: orderId }, select: { stockReleasedAt: true } })
    return fresh.stockReleasedAt ? 'oznaczone-zwolnione' : 'oznaczone'
  })
}

/** Stan płatności z kanału przy potwierdzaniu bez wpłaty (jak odczyt Woo `on-hold` z metodą online). */
const POTWIERDZANIE_BEZ_WPLATY: WejsciePlatnosci = { paymentState: 'UNPAID', paymentOnlineConfirming: true, paymentFailedOnline: false, paymentOffline: false, paymentOnlineInProgress: false }

/** Wynik przeliczenia zamówienia z płatnością bramką online w potwierdzaniu. */
export type WynikPotwierdzania = 'oznaczone' | 'oznaczone-zwolnione' | 'czeka' | 'pominiete'

/**
 * Zamówienie otwarte i nieopłacone, w kanale z płatnością bramką online w potwierdzaniu (np. Woo `on-hold` z metodą
 * online), przyjęte, zanim rdzeń zapisywał początek potwierdzania: dostaje początek `od` (zwykle złożenie, nie
 * wcześniej). Po progu od `od` od razu to samo co nieudana płatność online ('oznaczone', a gdy krótki termin od złożenia
 * minął i zamówienie jest w Nowych 'oznaczone-zwolnione'), przed progiem 'czeka' (po progu oznaczy je worker terminów).
 * Pod blokadą zamówienia z warunkami sprawdzanymi drugi raz; zapisany już początek, znacznik nieudanej płatności, wpłata,
 * pobierany towar albo etap po zbieraniu = 'pominiete', więc powtórka nic nie zmienia. Że kanał wciąż potwierdza płatność
 * (świeży odczyt zamówienia), sprawdza wywołujący.
 */
export async function oznaczPotwierdzanieOnline(db: Db, orderId: string, ctx: Ctx & { naSucho?: boolean; od: Date }): Promise<WynikPotwierdzania> {
  const now = ctx.now ?? new Date()
  const wh = ctx.warehouseId ?? DEFAULT_WAREHOUSE
  const actorId = ctx.actorId ?? 'system:potwierdzanie-online'
  return runTx(db, async (tx) => {
    const order = await lockOrderById(tx, orderId)
    const f = flagsOf(order)
    if (!przedZbieraniem(order) || order.paymentState !== 'UNPAID' || !order.reservationDeadline || f.nieudanaPlatnoscOnline === true || f.potwierdzanieOnlineOd !== undefined) return 'pominiete'
    if ((await tx.reservation.count({ where: { orderId, state: { in: ['CONSUMING', 'CONSUMED'] } } })) > 0) return 'pominiete'
    const policy = await getPolicy(tx)
    const od = ctx.od < order.createdAtChannel ? order.createdAtChannel : ctx.od
    const poProgu = onlineConfirmingExpiresAt(od, policy) <= now
    if (ctx.naSucho) return !poProgu ? 'czeka' : order.status === 'NOWE' && !order.stockReleasedAt && stockReleaseAtFor(order.createdAtChannel, policy) <= now ? 'oznaczone-zwolnione' : 'oznaczone'
    await tx.order.update({ where: { id: orderId }, data: { flags: mergeFlags(order, { potwierdzanieOnlineOd: od.toISOString() }) } })
    if (!poProgu) return 'czeka'
    const { book, cat } = await bookForOrder(tx, orderId, wh)
    await updateFailedOnlinePayment(tx, book, cat, orderId, POTWIERDZANIE_BEZ_WPLATY, actorId, now)
    await book.flush(tx, now)
    const fresh = await tx.order.findUniqueOrThrow({ where: { id: orderId }, select: { stockReleasedAt: true } })
    return fresh.stockReleasedAt ? 'oznaczone-zwolnione' : 'oznaczone'
  })
}

/**
 * Bramka online potwierdza płatność dłużej niż próg (`flags.potwierdzanieOnlineOd` + `onlineConfirmingExpiresAt`) bez
 * wpłaty: zamówienie dostaje to samo co nieudana płatność online (znacznik, towar wraca do sprzedaży, pytanie o płatność
 * rano). Odczyt kanału sam tego nie zrobi, bo rewizja zamówienia w sklepie się nie zmienia. Tylko gdy ostatni udany
 * odczyt zamówień konta (`ChannelCursor.lastOkAt`) był już po progu: wpłata sprzed progu zmieniłaby zamówienie w sklepie
 * i ten odczyt by ją przyniósł; przy przerwie w odczycie sklepu zamówienie czeka (bez maila do klienta, który zapłacił).
 * Każde zamówienie osobno pod blokadą, z warunkami drugi raz; błąd jednego do `flags.lastError` i dalej. Zwraca liczbę
 * oznaczonych.
 */
async function runPotwierdzaniaOnline(db: Db, now: Date, wh: string, onError: (orderId: string, e: unknown) => Promise<void>): Promise<number> {
  const open = await db.order.findMany({
    where: { status: { in: ['NOWE', 'DO_WYJASNIENIA'] }, paymentState: 'UNPAID', reservationDeadline: { not: null } },
    select: { id: true, flags: true, channel: true, channelAccountId: true },
    orderBy: { createdAtChannel: 'asc' },
  })
  const zPoczatkiem = open.filter((o) => flagsOf(o).nieudanaPlatnoscOnline !== true && potwierdzanieOdZFlag(o) !== null)
  if (!zPoczatkiem.length) return 0
  const policy = await getPolicy(db)
  const kursory = await db.channelCursor.findMany({
    where: { OR: [...new Map(zPoczatkiem.map((o) => [`${o.channel}:${o.channelAccountId}`, { channel: o.channel, channelAccountId: o.channelAccountId }])).values()] },
    select: { channel: true, channelAccountId: true, lastOkAt: true },
  })
  const odczytKonta = (o: { channel: Channel; channelAccountId: string }) => kursory.find((k) => k.channel === o.channel && k.channelAccountId === o.channelAccountId)?.lastOkAt ?? null
  const doOznaczenia = zPoczatkiem.filter((o) => {
    const prog = onlineConfirmingExpiresAt(potwierdzanieOdZFlag(o)!, policy)
    const odczyt = odczytKonta(o)
    return prog <= now && !!odczyt && odczyt >= prog
  })
  let n = 0
  for (const { id } of doOznaczenia) {
    try {
      const ok = await runTx(db, async (tx) => {
        const o = await lockOrderById(tx, id)
        const od = potwierdzanieOdZFlag(o)
        if (!od || flagsOf(o).nieudanaPlatnoscOnline === true || !przedZbieraniem(o) || o.paymentState !== 'UNPAID' || !o.reservationDeadline) return false
        if (onlineConfirmingExpiresAt(od, await getPolicy(tx)) > now) return false
        if ((await tx.reservation.count({ where: { orderId: id, state: { in: ['CONSUMING', 'CONSUMED'] } } })) > 0) return false
        const { book, cat } = await bookForOrder(tx, id, wh)
        await updateFailedOnlinePayment(tx, book, cat, id, POTWIERDZANIE_BEZ_WPLATY, 'system:reservation-expiry', now)
        await book.flush(tx, now)
        return true
      })
      if (ok) n++
    } catch (e) {
      await onError(id, e)
    }
  }
  return n
}

/**
 * Płatność w transakcji (blokady już wzięte): T2 albo „płatność po anulowaniu” — rezerwacja próbuje się
 * ponownie, czego nie ma → Shortage + DO_WYJASNIENIA (3.3).
 */
async function applyPaymentInTx(
  tx: Tx,
  book: StockBook,
  orderId: string,
  payment: PaymentState,
  cat: Map<string, CatalogEntry>,
  actorId: string,
  now: Date,
  eventKind = 'OPLACONE',
): Promise<OrderStatus> {
  const order = await tx.order.findUniqueOrThrow({ where: { id: orderId }, include: { lines: true } })
  if (order.status === 'ANULOWANE' && order.cancelReason === 'EXPIRED_UNPAID') {
    let short = 0
    for (const l of order.lines) {
      if (l.removed || !l.productId) continue
      const entry = cat.get(l.productId)
      if (!entry) continue
      const r = await reserveUnits(tx, book, order.id, l.id, entry, l.qty - l.qtyRejected)
      short += r.shortUnits
    }
    // pełna zapłata wraca do realizacji: wcześniejsza częściowa wpłata nie jest już do zwrotu (alert i powód schodzą)
    const zostaje = bezNiedoplaty(clarifyReasons(flagsOf(order))).filter((p) => p !== POWOD_PLATNOSC_PO_ANULOWANIU)
    const flagi = { niedoplata: false, niedoplataPoTerminie: undefined, potwierdzanieOnlineOd: undefined, ...withReasons(zostaje) }
    const upd: Partial<Order> = {
      paymentState: payment,
      reservationDeadline: null,
      remindAt: null,
      stockReleaseAt: null,
      stockReleasedAt: null,
      cancelReason: null,
      status: 'DO_REALIZACJI',
      flags: mergeFlags(order, flagi) as Order['flags'],
    }
    if (short > 0)
      Object.assign(upd, setClarify({ ...order, status: 'DO_REALIZACJI' } as Order, 'opłacone po anulowaniu'), {
        flags: mergeFlags(order, { ...flagi, brakuje: true, ...withReasons([...zostaje, 'opłacone po anulowaniu']) }),
      })
    await tx.order.update({ where: { id: order.id }, data: upd as never })
    await zamknijAlertyZwrotu(tx, order.id, now)
    await refreshShortageWait(tx, order.id, now) // pełny brak → termin 3 dni jak przy przyjęciu
    await tx.orderEvent.create({ data: { orderId, kind: 'OPLACONE_PO_ANULOWANIU', actorId, data: { short } } })
    return upd.status as OrderStatus
  }
  if (order.status === 'ANULOWANE') {
    // płatność do zamówienia anulowanego w kanale albo przez obsługę: bez rezerwacji, pieniądze do zwrotu
    await tx.order.update({ where: { id: order.id }, data: { paymentState: payment, flags: mergeFlags(order, withReasons([...clarifyReasons(flagsOf(order)), POWOD_PLATNOSC_PO_ANULOWANIU])) } })
    // nowy alert zastępuje alert o wcześniejszej wpłacie częściowej albo o zwrocie wpłaty (aktualna kwota w treści)
    await zamknijAlertyZwrotu(tx, order.id, now, [ALERT_ZWROT_WPLATY])
    await alertZastepujacy(tx, ALERT_PLATNOSC_PO_ANULOWANIU, order.id, `Płatność do anulowanego zamówienia (${await kwotaZWaluta(tx, order.id, grosze(order.totalGross))}): zwrot pieniędzy albo przywrócenie przez obsługę`, now)
    await tx.orderEvent.create({ data: { orderId, kind: 'PLATNOSC_PO_ANULOWANIU', actorId, data: { payment } } })
    return 'ANULOWANE'
  }
  // towar zwolniony po nieudanej płatności online: rezerwacja od nowa na to, co jest, reszta na braki
  if (order.stockReleasedAt) await reserveReleasedInTx(tx, book, cat, orderId, actorId, now)
  // po powrocie rezerwacji świeży wiersz (powrót mógł przenieść zamówienie do „Do wyjaśnienia”)
  const current = order.stockReleasedAt ? await tx.order.findUniqueOrThrow({ where: { id: orderId } }) : order
  const upd: Partial<Order> = { paymentState: payment, reservationDeadline: null, remindAt: null, stockReleaseAt: null }
  // anulowanie za brak wpłaty odłożone na czas faktury: wpłata usuwa jego powód, więc faktura go już nie wykona
  // (anulowanie ręczne, `CANCEL:CANCELLED`, zostaje)
  const anulowanieBezWplaty = current.pendingAction === 'CANCEL:EXPIRED_UNPAID'
  if (anulowanieBezWplaty) upd.pendingAction = null
  if (current.status === 'NOWE') Object.assign(upd, (await przyjecieZk(tx, { ...current, paymentState: payment })) ?? { status: 'DO_REALIZACJI' })
  if (current.status === 'DO_WYJASNIENIA' && current.statusBeforeClarify === 'NOWE') upd.statusBeforeClarify = 'DO_REALIZACJI'
  // pełna wpłata po „niedopłacie po terminie”: ten powód schodzi; gdy był jedyny, zamówienie wychodzi z „Do wyjaśnienia”
  // i idzie do realizacji jak każde opłacone (inne powody zostają do decyzji obsługi)
  const powody = clarifyReasons(flagsOf(current))
  const zostaje = bezNiedoplaty(powody)
  const bezPowodu = zostaje.length !== powody.length
  const wyjasnione = bezPowodu && current.status === 'DO_WYJASNIENIA' && zostaje.length === 0
  if (wyjasnione) Object.assign(upd, { status: recomputeStatus({ statusBeforeClarify: upd.statusBeforeClarify ?? current.statusBeforeClarify, paymentState: payment }), statusBeforeClarify: null })
  // wpłata (z kanału albo z karty, także pobranie): potwierdzanie płatności bramką skończone
  const flagi = { niedoplata: false, niedoplataPoTerminie: undefined, potwierdzanieOnlineOd: undefined, ...(bezPowodu ? withReasons(zostaje) : {}) }
  await tx.order.update({ where: { id: order.id }, data: { ...upd, flags: mergeFlags(current, flagi) } as never })
  // przełączenie na pobranie: klient płaci kurierowi, aktywny link do płatności online przestaje działać (jak /zaplac)
  if (payment === 'COD') await anulujLinkiZamowieniaTx(tx, order.id, actorId, POWOD_POBRANIA, now)
  if (anulowanieBezWplaty) await tx.orderEvent.create({ data: { orderId, kind: 'ANULOWANIE_ODLOZONE_ZDJETE', actorId, data: { powod: 'wpłata klienta' } } })
  await tx.orderEvent.create({ data: { orderId, kind: eventKind, actorId, data: { payment } } })
  if (wyjasnione) await tx.orderEvent.create({ data: { orderId, kind: 'WYJASNIONE', actorId, data: { status: upd.status, powod: 'pełna wpłata po niedopłacie' } } })
  return (upd.status ?? current.status) as OrderStatus
}

async function lockOrderById(tx: Tx, orderId: string): Promise<Order> {
  const o = await tx.order.findUniqueOrThrow({ where: { id: orderId } })
  await advisoryLock(tx, orderLockKey(o))
  return tx.order.findUniqueOrThrow({ where: { id: orderId } })
}

async function bookForOrder(tx: Tx, orderId: string, wh: string, extra: readonly string[] = []): Promise<{ book: StockBook; cat: Map<string, CatalogEntry> }> {
  const lines = await tx.orderLine.findMany({ where: { orderId }, select: { productId: true } })
  const cat = await loadCatalog(tx, lines.map((l) => l.productId).filter((x): x is string => !!x))
  const book = await StockBook.lock(tx, wh, [...partIds(cat, lines.map((l) => l.productId)), ...(await productsOfOrder(tx, orderId)), ...extra])
  return { book, cat }
}

/** Wynik powrotu rezerwacji jednego zamówienia (przygotowanie do powrotu na wersję bez zwalniania samego towaru). */
export type WynikPowrotuRezerwacji = 'przywrocone' | 'znaczniki-zdjete' | 'termin-zdjety' | 'bez-zmian'

/**
 * Powrót rezerwacji zamówienia ze zwolnionym towarem po nieudanej płatności online (pod blokadą zamówienia i stanów):
 * - towar zwolniony, zamówienie w Nowych albo „Do wyjaśnienia” → rezerwacja od nowa drogą wpłaty (czego nie ma,
 *   idzie na listę braków), znaczniki zwolnienia schodzą ('przywrocone');
 * - towar zwolniony, zamówienie już dalej (np. zamknięte punktem cięcia) → same znaczniki schodzą ('znaczniki-zdjete');
 * - tylko termin zwolnienia (towar jeszcze trzymany) → termin schodzi, rezerwacja zostaje ('termin-zdjety').
 * Po tym zamówienie wygląda jak każde nieopłacone ze zwykłymi terminami. Na sucho nic nie zapisuje. Powtórka nic nie zmienia.
 */
export async function przywrocRezerwacjeZwolnionego(db: Db, orderId: string, ctx: Ctx & { naSucho?: boolean } = {}): Promise<{ wynik: WynikPowrotuRezerwacji; reserved: number; short: number }> {
  const now = ctx.now ?? new Date()
  const wh = ctx.warehouseId ?? DEFAULT_WAREHOUSE
  const actorId = ctx.actorId ?? 'system:powrot-rezerwacji'
  return runTx(db, async (tx) => {
    const order = await lockOrderById(tx, orderId)
    if (order.stockReleasedAt && order.status !== 'ANULOWANE') {
      const wynik: WynikPowrotuRezerwacji = przedZbieraniem(order) ? 'przywrocone' : 'znaczniki-zdjete'
      if (ctx.naSucho) return { wynik, reserved: 0, short: 0 }
      const { book, cat } = await bookForOrder(tx, orderId, wh)
      const r = await reserveReleasedInTx(tx, book, cat, orderId, actorId, now)
      await book.flush(tx, now)
      return { wynik, ...r }
    }
    if (!order.stockReleaseAt && !order.stockReleasedAt) return { wynik: 'bez-zmian', reserved: 0, short: 0 }
    if (!ctx.naSucho) await tx.order.update({ where: { id: orderId }, data: { stockReleaseAt: null, stockReleasedAt: null } })
    return { wynik: 'termin-zdjety', reserved: 0, short: 0 }
  })
}

/**
 * Płatność z bramki / panelu (T2). „Płatność i anulowanie wygrywają z przeterminowaniem” (5.3).
 * `poPrzywroceniu`: wołane w tej samej transakcji, pod blokadą zamówienia, tylko gdy płatność faktycznie przywróciła
 * zamówienie anulowane za brak wpłaty (gałąź `EXPIRED_UNPAID` w `applyPaymentInTx`). Wołający dokłada tam swoje skutki
 * przywrócenia (np. zlecenie otwarcia w sklepie), żeby odczyt z kanału po zdjęciu blokady widział je od razu.
 * `przedPrzywroceniem`: wołane pod tą samą blokadą przed przyjęciem płatności, tylko gdy zamówienie pod blokadą jest
 * anulowane za brak wpłaty; wyjątek z niego cofa całą transakcję (np. osłona karty: faktura już wystawiona).
 * `przedPlatnoscia`: wołane pod blokadą przy każdym nieopłaconym zamówieniu, przed podstawą pełnej wpłaty i przed
 * zmianą płatności, ze świeżym wierszem zamówienia; wyjątek cofa transakcję. Wołający sprawdza tu warunki zależne od
 * stanu pod blokadą i dopisuje wpis wpłaty (bramka online). Zwraca `'wplata-wpisana'`, gdy dopisał prawdziwą wpłatę:
 * wtedy podstawa wpłat spoza wpisów to część ze sklepu (`wplataKanalu` przy PARTIAL) albo 0, jak przy wpłacie PayU
 * z linku, a nie „pełna wpłata minus wpisy”, więc nadwyżka zostaje „Do zwrotu”.
 */
export async function markPaid(
  db: Db,
  orderId: string,
  payment: 'PAID' | 'COD' = 'PAID',
  ctx: Ctx & { poPrzywroceniu?: (tx: Tx) => Promise<unknown>; przedPrzywroceniem?: (tx: Tx) => Promise<unknown>; przedPlatnoscia?: (tx: Tx, order: Order) => Promise<'wplata-wpisana' | void> } = {},
): Promise<OrderStatus> {
  const { poPrzywroceniu, przedPrzywroceniem, przedPlatnoscia, ...rest } = ctx
  const now = rest.now ?? new Date()
  const wh = rest.warehouseId ?? DEFAULT_WAREHOUSE
  return runTx(db, async (tx) => {
    const order = await lockOrderById(tx, orderId)
    if (isPaid(order.paymentState)) return order.status
    const wpisana = przedPlatnoscia ? await przedPlatnoscia(tx, order) : undefined
    if (payment === 'PAID') {
      if (wpisana === 'wplata-wpisana') await podstawaZKanalu(tx, order)
      else await podstawaPelnejWplaty(tx, order)
    }
    const przywracane = order.status === 'ANULOWANE' && order.cancelReason === 'EXPIRED_UNPAID'
    if (przywracane && przedPrzywroceniem) await przedPrzywroceniem(tx)
    const st = await platnoscPodBlokada(tx, orderId, payment, { ...rest, now, warehouseId: wh })
    if (przywracane && st !== 'ANULOWANE' && poPrzywroceniu) await poPrzywroceniu(tx)
    return st
  })
}

/**
 * Kwota zapłacona poza wpisami z karty (`kwotaZaplacona`), gdy ktoś ręcznie oznacza zamówienie jako opłacone w całości.
 * Rozliczenie karty i faktury liczy „zapłacono” jako tę kwotę plus dopłaty minus zwroty różnicy, a bez niej bierze całą
 * kwotę zamówienia: dopłata zapisana przed oznaczeniem liczyłaby się wtedy drugi raz i dawała fałszywe „Do zwrotu”.
 * Pełna wpłata = kwota zamówienia, więc podstawa = kwota zamówienia minus saldo wpisów, najmniej 0 (dopłata większa niż
 * brak zostaje prawdziwą nadpłatą). Bez wpisów i bez zapisanej podstawy nic nie zapisuje (faktura w całości jak dotąd).
 */
export function kwotaZaplaconaPrzyPelnejWplacie(
  totalGross: { toString(): string } | number,
  wpisy: { kind: string; amount: { toString(): string } | number }[],
): string {
  const ruch = wpisy.reduce((s, w) => s + (w.kind === 'ZWROT' ? -1 : 1) * grosze(w.amount), 0)
  return (Math.max(0, grosze(totalGross) - ruch) / 100).toFixed(2)
}

/** Podstawa wpłat spoza wpisów przy opłaceniu prawdziwą wpłatą z wpisu: część ze sklepu (PARTIAL) albo 0. */
async function podstawaZKanalu(tx: Tx, order: Order): Promise<void> {
  const f = flagsOf(order)
  const podstawaGr = order.paymentState === 'PARTIAL' && f.wplataKanalu !== undefined ? grosze(f.wplataKanalu) : 0
  await tx.order.update({ where: { id: order.id }, data: { flags: mergeFlags(order, { kwotaZaplacona: (podstawaGr / 100).toFixed(2) }) } })
}

async function podstawaPelnejWplaty(tx: Tx, order: Order): Promise<void> {
  const wpisy = await tx.orderPayment.findMany({ where: { orderId: order.id }, select: { kind: true, amount: true } })
  if (!wpisy.length && flagsOf(order).kwotaZaplacona === undefined) return
  const kwotaZaplacona = kwotaZaplaconaPrzyPelnejWplacie(order.totalGross, wpisy)
  await tx.order.update({ where: { id: order.id }, data: { flags: mergeFlags(order, { kwotaZaplacona }) } })
}

/**
 * Płatność z kanału po uwzględnieniu zmiany z karty zamówienia (znacznik `platnoscZKarty`): sklep dalej podaje płatność
 * sprzed zmiany, więc pobranie ustawione na karcie zostaje przy „nieopłacone” z kanału, a cofnięte na karcie zostaje
 * przy „pobranie” z kanału. Wpłata z kanału (opłacone, częściowo) zawsze przechodzi.
 */
export function platnoscWgKarty(order: Pick<Order, 'flags'>, zKanalu: PaymentState): PaymentState {
  const k = flagsOf(order).platnoscZKarty
  if (k === 'COD' && zKanalu === 'UNPAID') return 'COD'
  if (k === 'UNPAID' && zKanalu === 'COD') return 'UNPAID'
  return zKanalu
}

/** Rodzaje zdarzeń zmiany płatności z karty: pobranie nie jest wpłatą, więc bez zdarzenia „opłacono” dla automatów. */
export const ZDARZENIE_NA_POBRANIE = 'PLATNOSC_NA_POBRANIE'
export const ZDARZENIE_POBRANIE_COFNIETE = 'PLATNOSC_POBRANIE_COFNIETE'

/**
 * Płatność w transakcji wołającego, gdy zamówienie jest już pod blokadą (`lockOrder`): rezerwacja stanów i przejście
 * jak przy wpłacie (`applyPaymentInTx`). Wołający sprawdza wcześniej, że zamówienie nie jest opłacone.
 */
export async function platnoscPodBlokada(tx: Tx, orderId: string, payment: 'PAID' | 'COD', ctx: Ctx & { zdarzenie?: string } = {}): Promise<OrderStatus> {
  const now = ctx.now ?? new Date()
  const { book, cat } = await bookForOrder(tx, orderId, ctx.warehouseId ?? DEFAULT_WAREHOUSE)
  const st = await applyPaymentInTx(tx, book, orderId, payment, cat, ctx.actorId ?? 'system:platnosc', now, ctx.zdarzenie)
  await book.flush(tx, now)
  await hintAllocate(tx, orderId, now)
  return st
}

/**
 * Pobranie z powrotem na nieopłacone (zamówienie pod blokadą, za pobraniem, przed zbieraniem): status wraca do „Nowe”,
 * terminy płatności (przypomnienie, anulowanie bez wpłaty) liczą się od chwili zmiany, rezerwacje zostają.
 * Znacznik `platnoscZKarty: 'UNPAID'` trzyma zmianę przy kolejnym odczycie kanału, który dalej mówi „pobranie”.
 */
export async function cofnijPobraniePodBlokada(tx: Tx, order: Order, ctx: Ctx = {}): Promise<OrderStatus> {
  const now = ctx.now ?? new Date()
  if (order.paymentState !== 'COD') throw new Error('cofnięcie pobrania: zamówienie nie jest za pobraniem')
  const terms = termsFor(now, await getPolicy(tx))
  const upd: Partial<Order> = {
    paymentState: 'UNPAID',
    termsSeasonMode: terms.seasonMode,
    remindAt: terms.remindAt,
    reminderSentAt: null,
    reservationDeadline: terms.reservationDeadline,
    stockReleaseAt: null,
  }
  if (order.status === 'DO_REALIZACJI') {
    upd.status = 'NOWE'
    if (order.companyStatus === 'ZK') upd.companyStatus = null
  }
  if (order.status === 'DO_WYJASNIENIA' && order.statusBeforeClarify === 'DO_REALIZACJI') upd.statusBeforeClarify = 'NOWE'
  await tx.order.update({ where: { id: order.id }, data: { ...upd, flags: mergeFlags(order, { platnoscZKarty: 'UNPAID', nieudanaPlatnoscOnline: undefined, potwierdzanieOnlineOd: undefined, niedoplataPoTerminie: undefined }) } as never })
  await tx.orderEvent.create({ data: { orderId: order.id, kind: ZDARZENIE_POBRANIE_COFNIETE, actorId: ctx.actorId ?? 'system:platnosc', data: { payment: 'UNPAID' } } })
  return (upd.status ?? order.status) as OrderStatus
}

/**
 * Anulowanie w transakcji (T5/T6). Faktura w drodze (CONSUMING) → odłożone do rozstrzygnięcia ruchu (3.5).
 * Po fakturze: stan nie wraca sam, zamówienie na liście „do korekty i zwrotu na półkę”.
 */
export async function cancelInTx(
  tx: Tx,
  book: StockBook,
  order: Pick<Order, 'id' | 'flags' | 'status' | 'parentOrderId'>,
  reason: 'CANCELLED' | 'EXPIRED_UNPAID',
  actorId: string,
  now: Date,
  opts: { zGlownym?: string } = {},
): Promise<OrderStatus> {
  if (order.status === 'ANULOWANE') return 'ANULOWANE'
  const sprzedazZk = await tx.fakturowniaDokument.findFirst({
    where: { orderId: order.id, saleStartedAt: { not: null }, completedAt: null },
    select: { id: true, packageNo: true },
  })
  if (sprzedazZk) {
    const powod = 'Anulowano zamówienie po rozpoczęciu sprzedaży. Sprawdź PA lub FS, WZ i KSeF w Fakturowni przed zwrotem towaru na stan.'
    await wydajZMagazynuWlasnegoInTx(tx, { id: order.id, packageNo: sprzedazZk.packageNo }, now, actorId)
    await tx.fakturowniaDokument.update({ where: { id: sprzedazZk.id }, data: { state: 'DO_WYJASNIENIA', reviewReason: powod, deliveryError: powod } })
    await alert(tx, 'FAKTUROWNIA_REZERWACJA', order.id, powod, `fakturownia-anulowanie:${order.id}`)
  }
  // faktura samej usługi (zamówienie bez wysyłki) nie ma rezerwacji: w drodze i po fakturze liczy próba faktury
  const consuming =
    (await tx.reservation.count({ where: { orderId: order.id, state: 'CONSUMING' } })) +
    // dokument bez rozchodu nie blokuje anulowania: stan prowadzi rdzeń, a dokument,
    // który wejdzie już po anulowaniu, dostaje „do korekty” w `completeInvoice`
    (await tx.invoiceAttempt.count({ where: { orderId: order.id, documentOnly: false, state: { in: ['SENDING', 'UNKNOWN'] } } }))
  if (consuming > 0) {
    await tx.order.update({ where: { id: order.id }, data: { pendingAction: `CANCEL:${reason}` } })
    await tx.orderEvent.create({ data: { orderId: order.id, kind: 'ANULOWANIE_ODLOZONE', actorId, data: { reason } } })
    await zamknijSciezkeTx(tx, order.id, now) // anulowanie zlecone: automat dokończenia ścieżki już nie rusza
    return order.status
  }
  const consumed =
    (await tx.reservation.count({ where: { orderId: order.id, state: 'CONSUMED' } })) + (await tx.invoiceAttempt.count({ where: { orderId: order.id, state: 'ISSUED' } }))
  const released = await releaseOrder(tx, book, order.id, reason, now)
  const fresh = await tx.order.findUniqueOrThrow({ where: { id: order.id } })
  await tx.order.update({
    where: { id: order.id },
    data: {
      status: 'ANULOWANE',
      cancelReason: reason,
      pendingAction: null,
      reservationDeadline: null,
      stockReleaseAt: null,
      stockReleasedAt: null,
      shortageWaitUntil: null,
      flags: mergeFlags(fresh, { doKorekty: consumed > 0 || undefined, brakuje: false }),
    },
  })
  await zwolnijKoszykPoStatusie(tx, order.id, 'ANULOWANE') // anulowane wychodzi z koszyka
  // linki do pobrania treści cyfrowej gasną razem z anulowaniem (także wysłane); anulowanie odłożone ich nie gasi,
  // robi to dopiero faktyczne anulowanie po rozstrzygnięciu faktury (lib/rdzen/rozchod.ts)
  await uniewaznij(tx, order.id, now)
  // linki do płatności online (PayU) też: strona /zaplac odrzuca link anulowanego zamówienia, karta ma mówić to samo
  await anulujLinkiZamowieniaTx(tx, order.id, actorId, POWOD_ANULOWANIA_ZAMOWIENIA, now)
  // klient coś wpłacił (częściowo w kanale albo wpłata na karcie): pieniądze do zwrotu, alert z kwotą
  const doZwrotu = await alertZwrotuWplaty(tx, fresh, now)
  const zGlownym = opts.zGlownym ? { zGlownym: opts.zGlownym, powod: 'anulowano razem z zamówieniem głównym' } : {}
  await tx.orderEvent.create({ data: { orderId: order.id, kind: 'ANULOWANE', actorId, data: { reason, released, poFakturze: consumed > 0, ...doZwrotu, ...zGlownym } } })
  await zamknijSciezkeTx(tx, order.id, now) // cel ścieżki zdjęty i alerty ścieżki zamknięte razem z anulowaniem
  await forcePushForOrder(tx, fresh, now) // kanał oddał sobie sztuki anulowanego zamówienia (6.1 pkt 4)
  if (!order.parentOrderId) await dosylkiPoAnulowaniuGlownego(tx, book, order.id, actorId, now)
  return 'ANULOWANE'
}

/** Dosyłka (podzamówienie na brakujący towar), w odróżnieniu od paczki z ręcznego podziału (`#paczka-n`). */
const DOSYLKA = /#dosle-\d+$/
/** Dosyłka jeszcze przed zbieraniem: anulowana razem z głównym. */
const DOSYLKA_DO_ANULOWANIA: readonly OrderStatus[] = ['NOWE', 'DO_REALIZACJI']
/** Dosyłka już w obróbce (albo w „Do wyjaśnienia”): bez automatu, decyzja obsługi. */
const DOSYLKA_W_TOKU: readonly OrderStatus[] = ['ZBIERANIE', 'ZEBRANE', 'SPAKOWANE', 'DO_WYSLANIA', 'DO_ODBIORU', 'DO_WYJASNIENIA']
export const POWOD_DOSYLKA_PO_ANULOWANIU = 'Zamówienie główne anulowane: zdecyduj, co z dosyłką.'

async function dosylkiGlownego(tx: Tx, glowneId: string, opts: { wszystkieNieanulowane?: boolean } = {}): Promise<{ id: string }[]> {
  const dzieci = await tx.order.findMany({
    where: { parentOrderId: glowneId, status: opts.wszystkieNieanulowane ? { not: 'ANULOWANE' } : { in: [...DOSYLKA_DO_ANULOWANIA, ...DOSYLKA_W_TOKU] } },
    select: { id: true, externalId: true },
    orderBy: { id: 'asc' },
  })
  return dzieci.filter((d) => DOSYLKA.test(d.externalId))
}

/** Produkty (z częściami zestawów) do blokady Stock przed zmianą zamówienia. */
async function produktyDoBlokady(tx: Tx, orderId: string): Promise<string[]> {
  const lines = await tx.orderLine.findMany({ where: { orderId }, select: { productId: true } })
  const cat = await loadCatalog(tx, lines.map((l) => l.productId).filter((x): x is string => !!x))
  return [...partIds(cat, lines.map((l) => l.productId)), ...(await productsOfOrder(tx, orderId))]
}

/**
 * Przed anulowaniem zamówienia głównego: blokady jego dosyłek, które anulowanie może zmienić. Wołane po blokadzie
 * głównego i PRZED blokadą stanów (kolejność jak przy wydzielaniu dosyłki: główne → dosyłka → Stock). Zwraca
 * produkty dosyłek do dołożenia do blokady Stock. Nowa dosyłka nie powstanie w międzyczasie (wydzielenie blokuje główne).
 */
export async function zablokujDosylki(tx: Tx, order: Pick<Order, 'id' | 'parentOrderId'>): Promise<string[]> {
  if (order.parentOrderId) return []
  const produkty: string[] = []
  // także wysłane i odebrane: cofnięcie ich statusu w równoległej transakcji nie może wprowadzić dosyłki do obróbki
  // już po blokadzie stanów (blokada zamówienia po blokadzie stanów = odwrócona kolejność)
  for (const d of await dosylkiGlownego(tx, order.id, { wszystkieNieanulowane: true })) {
    await lockOrderById(tx, d.id)
    produkty.push(...(await produktyDoBlokady(tx, d.id)))
  }
  return produkty
}

/**
 * Po anulowaniu zamówienia głównego: dosyłka przed zbieraniem anulowana tą samą drogą (rezerwacje i braki zwolnione,
 * pula przedsprzedaży przeliczona przez `releaseOrder`), dosyłka już w obróbce do „Do wyjaśnienia” z powodem.
 * Wysłane, odebrane, anulowane i reklamacje bez zmian; paczki z ręcznego podziału bez zmian.
 */
export async function dosylkiPoAnulowaniuGlownego(tx: Tx, book: StockBook, glowneId: string, actorId: string, now: Date): Promise<void> {
  for (const { id } of await dosylkiGlownego(tx, glowneId)) {
    // blokada dosyłki zwykle już trzymana (`zablokujDosylki` przed blokadą stanów); tu tylko siatka bezpieczeństwa
    const d = await lockOrderById(tx, id)
    if (DOSYLKA_DO_ANULOWANIA.includes(d.status)) {
      await book.lockMore(tx, await produktyDoBlokady(tx, d.id))
      await cancelInTx(tx, book, d, 'CANCELLED', actorId, now, { zGlownym: glowneId })
    } else if (DOSYLKA_W_TOKU.includes(d.status)) {
      if (d.status === 'DO_WYJASNIENIA' && (flagsOf(d).doWyjasnienia ?? '').includes(POWOD_DOSYLKA_PO_ANULOWANIU)) continue
      await tx.order.update({ where: { id: d.id }, data: setClarify(d, POWOD_DOSYLKA_PO_ANULOWANIU) as never })
      await tx.orderEvent.create({ data: { orderId: d.id, kind: 'DO_WYJASNIENIA', actorId, data: { reason: POWOD_DOSYLKA_PO_ANULOWANIU, zGlownym: glowneId } } })
    }
  }
}

export async function cancelOrder(db: Db, orderId: string, ctx: Ctx = {}): Promise<OrderStatus> {
  const now = ctx.now ?? new Date()
  const wh = ctx.warehouseId ?? DEFAULT_WAREHOUSE
  return runTx(db, async (tx) => {
    const order = await lockOrderById(tx, orderId)
    const dosylki = order.status !== 'ANULOWANE' ? await zablokujDosylki(tx, order) : []
    const { book } = await bookForOrder(tx, orderId, wh, dosylki)
    const st = await cancelInTx(tx, book, order, 'CANCELLED', ctx.actorId ?? 'system:anulowanie', now)
    await book.flush(tx, now)
    return st
  })
}

/** Po zmapowaniu oferty: pozycje niezmapowane dostają produkt i rezerwację (przypadek 6). */
export async function remapOrder(db: Db, orderId: string, ctx: Ctx = {}): Promise<{ mapped: number; stillUnmapped: number }> {
  const now = ctx.now ?? new Date()
  const wh = ctx.warehouseId ?? DEFAULT_WAREHOUSE
  return runTx(db, async (tx) => {
    const order = await lockOrderById(tx, orderId)
    const lines = await tx.orderLine.findMany({ where: { orderId, productId: null, removed: false } })
    const offers = await tx.channelOffer.findMany({
      where: { channel: order.channel, channelAccountId: order.channelAccountId, externalId: { in: lines.map((l) => l.offerId).filter((x): x is string => !!x) }, active: true },
    })
    const byExt = new Map(offers.map((o) => [o.externalId, o]))
    const mappedLines = await tx.orderLine.findMany({ where: { orderId, productId: { not: null } }, select: { productId: true } })
    const cat = await loadCatalog(tx, [...offers.map((o) => o.productId), ...mappedLines.map((l) => l.productId!)])
    // jedna blokada na wszystkie produkty zamówienia i nowo zmapowane (kolejność productId)
    const book = await StockBook.lock(tx, wh, [
      ...partIds(cat, [...offers.map((o) => o.productId), ...mappedLines.map((l) => l.productId)]),
      ...(await productsOfOrder(tx, orderId)),
    ])
    let mapped = 0
    let short = 0
    for (const l of lines) {
      const off = l.offerId ? byExt.get(l.offerId) : undefined
      const entry = off ? cat.get(off.productId) : undefined
      if (!off || !entry) continue
      // pozycja bez produktu ma w `qty` ilość z kanału (sztuki oferty)
      const kanal = l.qtyChannel ?? l.qty
      const qty = kanal * off.qtyBasePerOffer
      await tx.orderLine.update({ where: { id: l.id }, data: { productId: off.productId, qty, qtyChannel: kanal } })
      // towar zwolniony po nieudanej płatności online: sam produkt w pozycji, rezerwacja dopiero po wpłacie
      // albo po zmianie na przelew tradycyjny (`reserveReleasedInTx` bierze bieżące pozycje)
      if (!order.stockReleasedAt) short += (await reserveUnits(tx, book, orderId, l.id, entry, qty)).shortUnits
      mapped++
    }
    const still = await tx.orderLine.count({ where: { orderId, productId: null, removed: false } })
    const fresh = await tx.order.findUniqueOrThrow({ where: { id: orderId } })
    const f = flagsOf(fresh)
    const reasons = clarifyReasons(f)
    if (still === 0 && fresh.status === 'DO_WYJASNIENIA' && reasons.includes('niezmapowana oferta')) {
      // zdejmujemy tylko powód „niezmapowana oferta”; inne powody zostają, a bez nich zamówienie wraca samo
      const rest = reasons.filter((r) => r !== 'niezmapowana oferta')
      await tx.order.update({
        where: { id: orderId },
        data: rest.length
          ? { flags: mergeFlags(fresh, { ...withReasons(rest), brakuje: short > 0 || f.brakuje }) }
          : { status: recomputeStatus(fresh), statusBeforeClarify: null, flags: mergeFlags(fresh, { ...withReasons([]), brakuje: short > 0 || f.brakuje }) },
      })
    } else if (short > 0) await tx.order.update({ where: { id: orderId }, data: { flags: mergeFlags(fresh, { brakuje: true }) } })
    await refreshShortageWait(tx, orderId, now)
    await book.flush(tx, now)
    await hintAllocate(tx, orderId, now)
    return { mapped, stillUnmapped: still }
  })
}

/** Statusy, w których „Powiąż z produktem” dopina produkt bez rezerwacji (`dopnijPoZbieraniu`). */
export const DOPIECIE_PO_ZBIERANIU: OrderStatus[] = ['ZBIERANIE', 'ZEBRANE']

/** Kind zdarzenia w historii zamówienia przy dopięciu produktu po zbieraniu. */
export const ZDARZENIE_DOPIETO_PO_ZBIERANIU = 'DOPIETO_PO_ZBIERANIU'

export type WynikDopiecia = { dopieto: true; brakJednostek: number } | { dopieto: false; powod: 'STATUS' | 'POZYCJA' | 'OFERTA' }

/**
 * Pozycja bez produktu w zamówieniu już zbieranym (oferta powiązana dopiero po przyjęciu): produkt oferty dopięty bez
 * rezerwacji, a cała ilość pozycji staje się brakiem OPEN. Karta zbierania nie miała tego towaru do zebrania (pozycja bez
 * produktu nie ma rezerwacji), więc paczka wychodzi bez niego: przy spakowaniu brak przechodzi jak każdy inny na
 * „Do zwrotu” (opłacone) albo mniejsze pobranie, a dokument sprzedaży go pomija (`BRAKI_POZA_DOKUMENTEM`). Gdy towar
 * jednak jest w paczce, biuro zamyka brak tak jak inne braki (decyzja o braku przed pakowaniem, „Wyszedł komplet” po).
 * Stan magazynu bez zmian (nic nie wydano i nic nie zarezerwowano), bilans pozycji = rezerwacje + braki (niezmiennik 4).
 * Produkt bez stanu (DIGITAL): sam produkt, bez braku. Idempotentne: pozycja z produktem = `POZYCJA`.
 */
export async function dopnijPoZbieraniu(db: Db, orderId: string, lineId: string, ctx: Ctx = {}): Promise<WynikDopiecia> {
  const now = ctx.now ?? new Date()
  return runTx(db, async (tx) => {
    const order = await lockOrderById(tx, orderId)
    if (!DOPIECIE_PO_ZBIERANIU.includes(order.status)) return { dopieto: false, powod: 'STATUS' } as const
    const l = await tx.orderLine.findFirst({ where: { id: lineId, orderId, productId: null, removed: false } })
    if (!l?.offerId) return { dopieto: false, powod: 'POZYCJA' } as const
    const off = await tx.channelOffer.findFirst({ where: { channel: order.channel, channelAccountId: order.channelAccountId, externalId: l.offerId, active: true } })
    const entry = off ? (await loadCatalog(tx, [off.productId])).get(off.productId) : undefined
    if (!off || !entry) return { dopieto: false, powod: 'OFERTA' } as const
    // pozycja bez produktu ma w `qty` ilość z kanału (sztuki oferty), jak w `remapOrder`
    const kanal = l.qtyChannel ?? l.qty
    const qty = kanal * off.qtyBasePerOffer
    await tx.orderLine.update({ where: { id: l.id }, data: { productId: off.productId, qty, qtyChannel: kanal } })
    const units = Math.max(0, qty - l.qtyRejected)
    const parts = units > 0 ? partsOf(entry) : []
    for (const p of parts) {
      await tx.shortage.create({ data: { orderId, orderLineId: l.id, productId: p.productId, qtyBase: units * p.perUnit, state: 'OPEN', note: 'pozycja bez produktu po zbieraniu' } })
    }
    if (parts.length) await tx.order.update({ where: { id: orderId }, data: { flags: mergeFlags(order, { brakuje: true }) } })
    await tx.orderEvent.create({ data: { orderId, kind: ZDARZENIE_DOPIETO_PO_ZBIERANIU, actorId: ctx.actorId ?? 'panel', data: { pozycja: l.id, productId: off.productId, oferta: l.offerId, qty, brak: parts.length ? units : 0 } } })
    await refreshShortageWait(tx, orderId, now)
    return { dopieto: true, brakJednostek: parts.length ? units : 0 } as const
  })
}

/** powód, dla którego pozycji oferty nie przepinamy automatem (zostaje z poprzednim produktem i ilością). */
export type PowodPominiecia = 'ETAP' | 'EDYTOWANE' | 'BEZ_WYSYLKI' | 'FAKTURA' | 'DOSLANE' | 'PRZELICZNIK' | 'PRODUKT'

/**
 * przepięcie oferty na inny produkt albo zmiana jej przelicznika (karta produktu → Powiązania). Oferta jest
 * już zapisana z nowym produktem i przelicznikiem; tu pozycje tej oferty, które w zamówieniu przed zbieraniem dalej
 * wskazują `fromProductId`, dostają produkt i ilość oferty: nowa ilość = ilość z kanału (`qtyChannel`) × przelicznik
 * oferty (pozycje sprzed migracji bez `qtyChannel`: stara ilość ÷ `fromQtyBasePerOffer`). Inny produkt: rezerwacja
 * i braki starego zwolnione (`LINE_CHANGED`), nowa rezerwacja jak przy przyjęciu. Ten sam produkt (zmiana przelicznika):
 * różnica dorezerwowana albo zwolniona, jak przy edycji ilości w kanale. Jedna transakcja na zamówienie, więc pozycja
 * nigdy nie zostaje bez produktu. Nie ruszamy: zamówień po wydruku karty i dalej, edytowanych z karty (porównanie
 * z kanałem idzie po zdjęciu pozycji), bez wysyłki, pozycji z fakturą, dosłanych albo zamienionych i takich, których
 * ilości nie da się przeliczyć. Nic nie idzie do kanału.
 */
export async function przepnijPozycjeOferty(
  db: Db,
  orderId: string,
  p: { offerId: string; fromProductId: string; fromQtyBasePerOffer: number; actorId: string },
  ctx: Ctx = {},
): Promise<{ przepiete: number; pominiete: PowodPominiecia[] }> {
  const now = ctx.now ?? new Date()
  const wh = ctx.warehouseId ?? DEFAULT_WAREHOUSE
  return runTx(db, async (tx) => {
    const order = await lockOrderById(tx, orderId)
    const lines = await tx.orderLine.findMany({ where: { orderId, offerId: p.offerId, productId: p.fromProductId, removed: false } })
    if (!lines.length) return { przepiete: 0, pominiete: [] }
    const off = await tx.channelOffer.findFirst({ where: { channel: order.channel, channelAccountId: order.channelAccountId, externalId: p.offerId, active: true } })
    if (!off) return { przepiete: 0, pominiete: [] }
    const samProdukt = off.productId === p.fromProductId
    const docelowa = (l: { qty: number; qtyChannel: number | null }): number | null =>
      l.qtyChannel !== null ? l.qtyChannel * off.qtyBasePerOffer : p.fromQtyBasePerOffer >= 1 && l.qty % p.fromQtyBasePerOffer === 0 ? (l.qty / p.fromQtyBasePerOffer) * off.qtyBasePerOffer : null
    // ten sam produkt i ilości już zgodne z przelicznikiem: nic do zrobienia (powtórka, drugi przebieg)
    const doZmiany = samProdukt ? lines.filter((l) => docelowa(l) !== l.qty) : lines
    if (!doZmiany.length) return { przepiete: 0, pominiete: [] }
    const stage = order.status === 'DO_WYJASNIENIA' ? (order.statusBeforeClarify ?? 'NOWE') : order.status
    const whole = (powod: PowodPominiecia) => ({ przepiete: 0, pominiete: doZmiany.map(() => powod) })
    if (!REMAP_ORDER_STATUSES.includes(order.status) || !BEFORE_PICKING.includes(stage)) return whole('ETAP')
    if (flagsOf(order).edytowaneLokalnie) return whole('EDYTOWANE')
    if (order.carrier === 'BEZ_WYSYLKI') return whole('BEZ_WYSYLKI')
    const cat = await loadCatalog(tx, [p.fromProductId, off.productId])
    const from = cat.get(p.fromProductId)
    const to = cat.get(off.productId)
    if (!from || !to) return whole('PRODUKT')
    const book = await StockBook.lock(tx, wh, [...partIds(cat, [p.fromProductId, off.productId]), ...(await productsOfOrder(tx, orderId))])
    const invoiced = new Set(
      (await tx.reservation.findMany({ where: { orderLineId: { in: doZmiany.map((l) => l.id) }, state: { in: ['CONSUMING', 'CONSUMED'] } }, select: { orderLineId: true } })).map((r) => r.orderLineId),
    )
    // faktura bez rezerwacji (produkt bez stanu) albo w toku wystawiania: całe zamówienie bez zmian (jak anulowanie)
    if ((await tx.invoiceAttempt.count({ where: { orderId, state: { in: ['SENDING', 'UNKNOWN', 'ISSUED'] } } })) > 0) return whole('FAKTURA')
    const pominiete: PowodPominiecia[] = []
    const zmiany: { pozycja: string; z: number; na: number }[] = []
    let short = 0
    for (const l of doZmiany) {
      if (invoiced.has(l.id)) {
        pominiete.push('FAKTURA')
        continue
      }
      if (l.qtyRejected > 0) {
        pominiete.push('DOSLANE')
        continue
      }
      const qty = docelowa(l)
      if (qty === null || qty < 1) {
        pominiete.push('PRZELICZNIK')
        continue
      }
      const kanal = l.qtyChannel ?? qty / off.qtyBasePerOffer
      if (order.stockReleasedAt) {
        // towar zwolniony po nieudanej płatności online: pozycja bez rezerwacji i bez braków, zmieniamy sam produkt
        // i ilość; rezerwacja od nowa dopiero po wpłacie albo po zmianie na przelew tradycyjny
        await tx.orderLine.update({ where: { id: l.id }, data: { productId: off.productId, qty, qtyChannel: kanal } })
      } else if (samProdukt) {
        if (qty > l.qty) short += (await reserveUnits(tx, book, orderId, l.id, to, qty - l.qty)).shortUnits
        else await reduceUnits(tx, book, l.id, from, l.qty - qty, 'LINE_CHANGED', now)
        await tx.orderLine.update({ where: { id: l.id }, data: { qty, qtyChannel: kanal } })
      } else {
        await reduceUnits(tx, book, l.id, from, l.qty, 'LINE_CHANGED', now)
        await tx.orderLine.update({ where: { id: l.id }, data: { productId: off.productId, qty, qtyChannel: kanal } })
        short += (await reserveUnits(tx, book, orderId, l.id, to, qty)).shortUnits
      }
      zmiany.push({ pozycja: l.externalLineId, z: l.qty, na: qty })
    }
    if (zmiany.length) {
      const fresh = await tx.order.findUniqueOrThrow({ where: { id: orderId } })
      const open = await hasOpenShortage(tx, orderId)
      if (open !== !!flagsOf(fresh).brakuje || short > 0) await tx.order.update({ where: { id: orderId }, data: { flags: mergeFlags(fresh, { brakuje: open }) } })
      await tx.orderEvent.create({
        data: {
          orderId,
          kind: samProdukt ? 'ZMIANA_PRZELICZNIKA_OFERTY' : 'PRZEPIECIE_OFERTY',
          actorId: p.actorId,
          data: { oferta: p.offerId, zProduktu: p.fromProductId, naProdukt: off.productId, przelicznik: off.qtyBasePerOffer, pozycje: zmiany, ...(order.stockReleasedAt ? { bezRezerwacji: true } : {}) },
        },
      })
      await refreshShortageWait(tx, orderId, now)
      await book.flush(tx, now)
      await hintAllocate(tx, orderId, now)
    }
    return { przepiete: zmiany.length, pominiete }
  })
}

/** Statusy, w których przepięcie i remap przeliczają zamówienie (= REMAP_STATUSES z lib/kanaly/przeliczenie.ts). */
const REMAP_ORDER_STATUSES: OrderStatus[] = ['NOWE', 'DO_REALIZACJI', 'DO_WYJASNIENIA']

/**
 * „brakuje wszystkiego” (otwarty brak, żadnej rezerwacji ACTIVE/CONSUMING/CONSUMED) →
 * termin oczekiwania `allOutOfStockWaitBusinessDays` (4.2), jeśli go jeszcze nie ma; coś zarezerwowane albo braki
 * zamknięte → termin zdjęty. Jedna funkcja dla przyjęcia, edycji, „opłacone po anulowaniu” i remapu.
 */
export async function refreshShortageWait(tx: Tx, orderId: string, now: Date): Promise<void> {
  const o = await tx.order.findUniqueOrThrow({ where: { id: orderId }, select: { shortageWaitUntil: true, status: true } })
  const open = o.status !== 'ANULOWANE' && (await hasOpenShortage(tx, orderId))
  const held = open ? await tx.reservation.count({ where: { orderId, state: { in: ['ACTIVE', 'CONSUMING', 'CONSUMED'] } } }) : 0
  // brak z przedsprzedaży: zamówienie czeka na dostawę bez terminu (nie idzie do wyjaśnienia)
  if (open && held === 0 && !(await hasOpenPresaleShortage(tx, orderId))) {
    if (!o.shortageWaitUntil) {
      const policy = await getPolicy(tx)
      await tx.order.update({ where: { id: orderId }, data: { shortageWaitUntil: addBusinessDays(now, policy.allOutOfStockWaitBusinessDays) } })
    }
  } else if (o.shortageWaitUntil) await tx.order.update({ where: { id: orderId }, data: { shortageWaitUntil: null } })
}

function recomputeStatus(o: Pick<Order, 'statusBeforeClarify' | 'paymentState'>): OrderStatus {
  const before = o.statusBeforeClarify ?? 'NOWE'
  if (before === 'NOWE' && isPaid(o.paymentState)) return 'DO_REALIZACJI'
  return before
}

/**
 * Zamówienie do wyjaśnienia z zewnątrz (np. kanał nie zna już zamówienia — krok 6): status DO_WYJASNIENIA
 * z powodem, rezerwacje bez zmian (kasowanie stwierdza tylko kanał, decyzja obsługi). Idempotentne dla tego samego
 * powodu; tylko ze statusów `allowed`.
 */
export async function clarifyOrder(db: Db, orderId: string, reason: string, opts: { allowed: OrderStatus[]; actorId: string; now?: Date }): Promise<boolean> {
  return runTx(db, async (tx) => {
    const order = await lockOrderById(tx, orderId)
    if (!opts.allowed.includes(order.status)) return false
    if (order.status === 'DO_WYJASNIENIA' && (flagsOf(order).doWyjasnienia ?? '').includes(reason)) return false
    await tx.order.update({ where: { id: orderId }, data: setClarify(order, reason) as never })
    await tx.orderEvent.create({ data: { orderId, kind: 'DO_WYJASNIENIA', actorId: opts.actorId, data: { reason } } })
    return true
  })
}

/**
 * T15: obsługa rozwiązuje „Do wyjaśnienia” — status przeliczony z uwzględnieniem płatności. Zamówienie bez wysyłki
 * (BEZ_WYSYLKI), które dostało towar edycją w kanale (rezerwacja ACTIVE), wychodzi jak paczka, więc wymaga przewoźnika
 * w `ctx.carrier`: zapisany razem z modułem wysyłki z reguły firmy; bez niego `TransitionError`.
 */
export async function resolveClarification(db: Db, orderId: string, ctx: Ctx & { carrier?: Carrier | null } = {}): Promise<OrderStatus> {
  return runTx(db, async (tx) => {
    const order = await lockOrderById(tx, orderId)
    if (order.status !== 'DO_WYJASNIENIA') return order.status
    const status = recomputeStatus(order)
    let carrier: { carrier: Carrier; shippingModule: ShippingModule } | null = null
    // przewoźnik BRAK (nieznana metoda dostawy) też może dostać przewoźnika z wyboru biura;
    // wymagany jest tylko przy BEZ_WYSYLKI z towarem, karta trybu PRACA wymaga wyboru także przy BRAK z towarem.
    const bezPrzewoznika = order.carrier === 'BRAK' || order.carrier === null
    if ((order.carrier === 'BEZ_WYSYLKI' || (bezPrzewoznika && ctx.carrier)) && (await tx.reservation.count({ where: { orderId, state: 'ACTIVE' } }))) {
      if (!ctx.carrier) throw new TransitionError('W zamówieniu jest towar do wysłania: wybierz przewoźnika')
      if (ctx.carrier === 'BRAK' || ctx.carrier === 'BEZ_WYSYLKI') throw new TransitionError('Towar wymaga przewoźnika paczki albo odbioru osobistego')
      const rule = (await loadCarrierRules(tx)).find((r) => r.carrier === ctx.carrier && (!r.channel || r.channel === order.channel))
      if (!rule) throw new TransitionError('Tego przewoźnika nie ma w regułach firmy (Ustawienia → Wysyłka i druk → Przewoźnicy)')
      carrier = { carrier: rule.carrier, shippingModule: rule.shippingModule }
    }
    // wyjaśnione bez dopłaty po terminie płatności przy wpłacie klienta: nowy termin płatności od teraz, po którym
    // zamówienie znów trafi do obsługi (bez tego stałoby w „Nowe” z rezerwacją bez końca); bez drugiego przypomnienia
    const nowyTermin =
      flagsOf(order).niedoplataPoTerminie && status === 'NOWE' && !isPaid(order.paymentState) && !order.reservationDeadline ? termsFor(ctx.now ?? new Date(), await getPolicy(tx)) : null
    const termin = nowyTermin ? { reservationDeadline: nowyTermin.reservationDeadline, termsSeasonMode: nowyTermin.seasonMode } : {}
    await tx.order.update({ where: { id: orderId }, data: { status, statusBeforeClarify: null, ...termin, flags: mergeFlags(order, { ...withReasons([]), niedoplataPoTerminie: undefined }), ...(carrier ?? {}) } })
    await tx.orderEvent.create({
      data: { orderId, kind: 'WYJASNIONE', actorId: ctx.actorId ?? 'panel', data: { status, ...(carrier ? { przewoznik: carrier.carrier } : {}), ...(nowyTermin ? { terminPlatnosci: nowyTermin.reservationDeadline.toISOString() } : {}) } },
    })
    await hintAllocate(tx, orderId, ctx.now ?? new Date()) // braki mogą dostać towar już leżący na stanie
    return status
  })
}

// ─── Worker reservation-expiry (co 5 min) ────────────────────────────────────

export interface ExpiryStats {
  reminders: number
  released: number
  /** towar zwolniony po nieudanej płatności online (zamówienie zostaje otwarte) */
  stockReleased: number
  /** bramka online potwierdzała płatność dłużej niż próg bez wpłaty: teraz nieudana płatność online */
  confirmingExpired: number
  toClarify: number
  errors: number
}

/**
 * Przypomnienia, zwolnienia nieopłaconych, potwierdzanie płatności online po progu, „brakuje wszystkiego” po terminie. Każde zamówienie osobno
 * (try/catch, błąd do flags.lastError i alertu), idempotentnie; decyzja pod blokadą zamówienia.
 */
export async function runReservationExpiry(db: Db, ctx: Ctx = {}): Promise<ExpiryStats> {
  const now = ctx.now ?? new Date()
  const wh = ctx.warehouseId ?? DEFAULT_WAREHOUSE
  const stats: ExpiryStats = { reminders: 0, released: 0, stockReleased: 0, confirmingExpired: 0, toClarify: 0, errors: 0 }
  // najpierw potwierdzanie płatności po progu: zwolnienie towaru i przypomnienie idą dalej tym samym przebiegiem
  stats.confirmingExpired = await runPotwierdzaniaOnline(db, now, wh, async (id, e) => {
    stats.errors++
    await recordOrderError(db, id, e)
  })
  const due = await db.order.findMany({
    where: {
      status: 'NOWE',
      paymentState: { in: ['UNPAID', 'PARTIAL'] },
      OR: [{ reservationDeadline: { lte: now } }, { stockReleaseAt: { lte: now } }, { remindAt: { lte: now }, reminderSentAt: null }],
    },
    select: { id: true },
    orderBy: { createdAtChannel: 'asc' },
  })
  for (const { id } of due) {
    try {
      const r = await runTx(db, async (tx) => {
        const o = await lockOrderById(tx, id)
        if (o.status !== 'NOWE' || isPaid(o.paymentState)) return []
        if (o.reservationDeadline && o.reservationDeadline <= now) {
          if ((await tx.reservation.count({ where: { orderId: id, state: 'CONSUMING' } })) > 0) return []
          // klient coś wpłacił (częściowo w kanale albo wpłata zapisana na karcie): bez anulowania, decyzja obsługi
          // w „Do wyjaśnienia” (dopłata albo anulowanie i zwrot); termin schodzi, więc kolejne przebiegi go nie biorą
          const wplata = await wplataKlienta(tx, o)
          if (wplata) {
            await niedoplataPoTerminieInTx(tx, o, wplata, 'system:reservation-expiry', now)
            return ['wyjasnienie']
          }
          const { book } = await bookForOrder(tx, id, wh, await zablokujDosylki(tx, o))
          await cancelInTx(tx, book, o, 'EXPIRED_UNPAID', 'system:reservation-expiry', now)
          await book.flush(tx, now)
          return ['zwolnione']
        }
        const done: string[] = []
        // nieudana płatność online: sam towar wraca do sprzedaży, zamówienie czeka na płatność do zwykłego terminu
        // tylko bez żadnej wpłaty: częściowo opłacone trzyma towar do zwykłego terminu
        if (o.paymentState === 'UNPAID' && o.stockReleaseAt && o.stockReleaseAt <= now && !o.stockReleasedAt && (await tx.reservation.count({ where: { orderId: id, state: 'CONSUMING' } })) === 0) {
          const { book } = await bookForOrder(tx, id, wh)
          await releaseStockInTx(tx, book, id, 'system:reservation-expiry', now)
          await book.flush(tx, now)
          done.push('towar')
        }
        if (o.remindAt && o.remindAt <= now && !o.reminderSentAt) {
          await tx.order.update({ where: { id }, data: { reminderSentAt: now } })
          // Mail „Brak płatności” wysyła adapter maili (F2); w cieniu tylko zapis „wysłałbym”.
          await tx.orderEvent.create({ data: { orderId: id, kind: 'PRZYPOMNIENIE_WYSLALBYM', actorId: 'system:reservation-expiry', data: { szablon: 'Brak płatności' } } })
          done.push('przypomnienie')
        }
        return done
      })
      if (r.includes('zwolnione')) stats.released++
      if (r.includes('wyjasnienie')) stats.toClarify++
      if (r.includes('towar')) stats.stockReleased++
      if (r.includes('przypomnienie')) stats.reminders++
    } catch (e) {
      stats.errors++
      await recordOrderError(db, id, e)
    }
  }
  // Brak wszystkiego po terminie → DO_WYJASNIENIA (4.2).
  const waiting = await db.order.findMany({
    where: { shortageWaitUntil: { lte: now }, status: { in: ['NOWE', 'DO_REALIZACJI'] } },
    select: { id: true },
  })
  for (const { id } of waiting) {
    try {
      const moved = await runTx(db, async (tx) => {
        const o = await lockOrderById(tx, id)
        if (!o.shortageWaitUntil || o.shortageWaitUntil > now || !['NOWE', 'DO_REALIZACJI'].includes(o.status)) return false
        const active = await tx.reservation.count({ where: { orderId: id, state: { in: ['ACTIVE', 'CONSUMING', 'CONSUMED'] } } })
        // bezpiecznik: brak z przedsprzedaży nie idzie do wyjaśnienia po terminie
        if (czekaWZk(o) || active > 0 || !(await hasOpenShortage(tx, id)) || (await hasOpenPresaleShortage(tx, id))) {
          await tx.order.update({ where: { id }, data: { shortageWaitUntil: null } })
          return false
        }
        await tx.order.update({ where: { id }, data: { ...setClarify(o, 'brak wszystkich pozycji po terminie oczekiwania'), shortageWaitUntil: null } as never })
        return true
      })
      if (moved) stats.toClarify++
    } catch (e) {
      stats.errors++
      await recordOrderError(db, id, e)
    }
  }
  // alerty o przedsprzedaży po terminie wysyłki; porażka nie przerywa przebiegu
  try {
    await alertyPrzedsprzedazyPoTerminie(db, now)
  } catch (e) {
    stats.errors++
    console.error('[przedsprzedaz-po-terminie]', e)
  }
  return stats
}

export async function recordOrderError(db: Db, orderId: string, e: unknown): Promise<void> {
  const msg = (e instanceof Error ? e.message : String(e)).slice(0, 1000)
  try {
    // pod blokadą zamówienia: odczyt i zapis flag bez niej nadpisywał zmianę równoległej transakcji rdzenia
    await runTx(db, async (tx) => {
      if (!(await tx.order.findUnique({ where: { id: orderId }, select: { id: true } }))) return
      const o = await lockOrderById(tx, orderId)
      await tx.order.update({ where: { id: orderId }, data: { flags: mergeFlags(o, { lastError: msg }) } })
    })
    await alert(db, 'BLAD_ZAMOWIENIA', orderId, msg, `blad-zamowienia:${orderId}:${msg.slice(0, 80)}`)
  } catch {
    // ostatnia linia obrony: błąd zapisu błędu nie może zatrzymać pętli
  }
}

export { addReservation }
