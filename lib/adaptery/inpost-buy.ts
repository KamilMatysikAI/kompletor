// Adapter InPost Buy `inpost.buy.v1` (marketplace, w Portalu Sprzedawcy kanał „InPost Von Halsky”).
// Manifest, konfiguracja konta, test połączenia, dziennik zamówień (`orders.feed`: `listOrderChanges` po
// `updatedAtGte`, `getOrder`), odbiorca na żądanie (`orders.recipient`) i lista ofert (`offers.read`).
// Zapis stanów ofert: osobny klucz `inpost.buy.zapis.v1` za wyłącznikiem `zapisWlaczony` (jak w innych kanałach),
// te same pola konta i sekret. Kanał nie ma zapisu numeru nadania ani statusu (InPost sam wiąże przesyłkę po e-mailu).
// Klient HTTP i token: lib/zrodla/inpost-buy.ts (obowiązkowy `scope`).
import type { PaymentState } from '@prisma/client'
import type { FetchLike } from '../zrodla/http'
import { SourceError } from '../zrodla/http'
import {
  INPOST_BUY_LIMIT_STRONY,
  InpostBuyHttpError,
  InpostBuyOdczyt,
  InpostBuySesja,
  type InpostBuySrodowisko,
  type InpostBuyStanKonta,
  inpostBuyKluczKonta,
  inpostBuyStanKonta,
  InpostBuyZapis,
  type InpostBuyZapisWynik,
  ORGANIZATION_ID_RE,
  czySrodowiskoInpostBuy,
} from '../zrodla/inpost-buy'
import {
  AdapterError,
  type AdapterContext,
  type AdapterDefinition,
  type AdapterManifest,
  type ChannelAdapter,
  type ChannelBehavior,
  type ChannelOrder,
  type ChannelOfferRow,
  type ChannelOrderLine,
  type ConfigField,
  type ConnectionTest,
  type FailedWriteItem,
  type FailureKind,
  type OrderFeed,
  type OrderFeedItem,
  type OrderFeedOptions,
  type OrderFeedPage,
  type OfferPageWithProblems,
  type OfferReader,
  type OfferReadProblem,
  type OrderLifecycle,
  type OrderRecipient,
  type RecipientAddress,
  type RecipientInvoice,
  type RecipientPickupPoint,
  type RecipientProblem,
  type RecipientReader,
  type StockImportStatus,
  type StockImportStatusReader,
  type StockWriteItem,
  type StockWriter,
  type WriteOutcome,
  joinName,
  missingAddressProblems,
  opisLinii,
  optAmount,
  optText,
  readDate,
  readNumber,
  readRecipientObject,
  readRecipientText,
  UnreadableDataError,
} from './kontrakt'
import { POLE_ZAMOWIENIA_OD } from './punkt-ciecia-konta'
import { AdapterConfigError } from './rejestr'

export const INPOST_BUY_SECRET = 'INPOST_BUY_CLIENT_SECRET'

const CONFIG: readonly ConfigField[] = [
  {
    key: 'organizationId',
    type: 'string',
    required: true,
    description: 'identyfikator organizacji (sklepu) w InPost Buy: Portal Sprzedawcy → Integracje → API',
    pattern: ORGANIZATION_ID_RE,
    maxLength: 36,
    przyklad: '123e4567-e89b-42d3-a456-426614174000',
    envSuffix: 'ORGANIZATION_ID',
  },
  {
    key: 'clientId',
    type: 'string',
    required: true,
    description: 'Client ID aplikacji API z Portalu Sprzedawcy (Integracje → API)',
    pattern: /^[A-Za-z0-9._-]{1,128}$/,
    maxLength: 128,
    przyklad: 'app-abc123',
    envSuffix: 'CLIENT_ID',
  },
  {
    key: 'srodowisko',
    type: 'string',
    required: false,
    description: 'środowisko API (domyślnie produkcja; testowe tylko dla kont testowych InPost)',
    pattern: /^(prod|stage)$/,
    options: [
      { value: 'prod', label: 'Produkcja' },
      { value: 'stage', label: 'Testowe (stage)' },
    ],
  },
  { key: 'envPrefix', type: 'string', required: false, description: 'self-host: przedrostek zmiennych env konta (np. INPOST_BUY)', pattern: /^[A-Z][A-Z0-9_]{0,40}$/ },
  { key: 'pollIntervalSec', type: 'number', required: false, description: 'co ile sekund czytać zamówienia (≥ 60, domyślnie 60)' },
  { key: 'overlapMinutes', type: 'number', required: false, description: 'zakładka czasowa odczytu (domyślnie 5)' },
  POLE_ZAMOWIENIA_OD,
]

/** InPost Buy zdejmuje stan oferty przy zamówieniu (stan 0 = oferta wyprzedana); lista SELF_DECREMENTING w rdzeniu. */
export const INPOST_BUY_BEHAVIOR: ChannelBehavior = { stockModel: 'self-decrementing' }

export const INPOST_BUY_MANIFEST: AdapterManifest = {
  adapterKey: 'inpost.buy.v1',
  version: '0.1.0',
  displayName: 'InPost Buy (odczyt)',
  kind: 'channel',
  channel: 'INPOST_BUY',
  capabilities: ['orders.feed', 'orders.recipient', 'offers.read'],
  // [NIEPEWNE] odpowiedzi niosą X-RateLimit-Limit: 10, specyfikacja nie podaje okna; 429 niesie Retry-After.
  // Jedno żądanie na sekundę na konto, odczyt zamówień najwyżej co minutę.
  rateLimit: { requestsPerMinute: 60, maxConcurrent: 1, minPollIntervalMs: 60_000 },
  config: CONFIG,
  secrets: [{ name: INPOST_BUY_SECRET, required: true, description: 'Client Secret aplikacji API z Portalu Sprzedawcy (Integracje → API)', envSuffix: 'CLIENT_SECRET' }],
  readOnly: true,
  channelBehavior: INPOST_BUY_BEHAVIOR,
}

/** Odstęp między żądaniami z limitu manifestu, gdy host nie stroi klienta. */
export function inpostBuyMinIntervalMs(manifest: Pick<AdapterManifest, 'rateLimit'>): number {
  const rpm = manifest.rateLimit?.requestsPerMinute
  return rpm && rpm > 0 ? Math.ceil(60_000 / rpm) : 1_000
}

/** Błąd klienta → błąd adaptera (429, 5xx, sieć = przejściowy; 401/403 = uwierzytelnienie; reszta trwały). */
export function toAdapterError(e: unknown): unknown {
  if (e instanceof InpostBuyHttpError) {
    // odmowa adresu tokenu (także 400 `invalid_client`) to klucze konta, jak 401/403 z API
    const auth = e.status === 401 || e.status === 403 || e.odmowaTokenu
    return new AdapterError(e.message, e.retryable ? 'PRZEJSCIOWY' : 'TRWALY', e.retryAfterMs, auth ? 'UWIERZYTELNIENIE' : undefined)
  }
  if (e instanceof SourceError) return new AdapterError(e.message, e.retryable ? 'PRZEJSCIOWY' : 'TRWALY')
  return e
}

/** Liczba z `page.total` odpowiedzi listy; brak = null (informacyjnie, nie do obliczeń). */
function totalOf(body: unknown): number | null {
  const page = body && typeof body === 'object' ? (body as { page?: unknown }).page : null
  const t = page && typeof page === 'object' ? Number((page as { total?: unknown }).total) : NaN
  return Number.isInteger(t) && t >= 0 ? t : null
}

// ─── Zamówienie → ChannelOrder ──────────────────────────────────────────────

/** Statusy zamówienia z enuma specyfikacji (`OrderStatus`); w filtrze dziennika jawnie wszystkie. */
export const INPOST_BUY_STATUSY_ZAMOWIENIA = ['CREATED', 'ACCEPTED', 'REFUSED', 'REJECTED', 'CANCELED', 'UNKNOWN'] as const
/** Oba statusy płatności: domyślny filtr API zwraca tylko opłacone, a pobranie i anulowanie też mają wejść do dziennika. */
const STATUSY_PLATNOSCI = ['PAID', 'NOT_PAID'] as const
const ANULOWANE = new Set(['REFUSED', 'REJECTED', 'CANCELED'])

/**
 * Sposób dostawy po ludzku (enum `deliveryType`). Paczkomat musi mieć słowo „paczkomat”, bo po nim domyślna reguła
 * przewoźnika wybiera Paczkomaty (lib/rdzen/przewoznicy.ts). Kurier InPost nie ma domyślnej reguły (trafia do
 * wyjaśnienia, dopóki firma jej nie ustawi), jak każdy ogólny „kurier”.
 */
export const INPOST_BUY_DOSTAWA: Readonly<Record<string, string>> = { APM: 'Paczkomat InPost', COURIER: 'Kurier InPost' }

/** Metody płatności (enum `PaymentType`) po ludzku; nieznana zostaje kodem kanału. */
const PLATNOSCI: Readonly<Record<string, string>> = {
  CARD: 'karta',
  CARD_TOKEN: 'karta',
  GOOGLE_PAY: 'Google Pay',
  APPLE_PAY: 'Apple Pay',
  BLIK_CODE: 'BLIK',
  BLIK_TOKEN: 'BLIK',
  PAY_BY_LINK: 'przelew online',
  SHOPPING_LIMIT: 'limit zakupowy',
  DEFERRED_PAYMENT: 'płatność odroczona',
  CASH_ON_DELIVERY: 'pobranie',
}

const round2 = (n: number) => Math.round(n * 100) / 100
const str = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim() : typeof v === 'number' && Number.isFinite(v) ? String(v) : null)
const obj = (v: unknown): Record<string, unknown> | null => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null)

/**
 * Zamówienie InPost Buy (`GET /orders`, `GET /orders/{id}`) → ChannelOrder, bez danych osobowych (klient, adres,
 * e-mail i faktura zostają w kanale; czyta je dopiero odbiorca na żądanie). Nieczytelne pole = UnreadableDataError,
 * nigdy 0 ani zgadywanie.
 * - Pozycje: jedna linia `orderLines[]` = jedna sztuka. Składamy je w pozycje po `offer.offerId` + cenie sztuki
 *   (`offer.finalPrice.amount`), ilość = liczba linii; `offerExternalId` = `offerId`; SKU, EAN, nazwa z `offer.product`
 *   (SKU zapasowo z `offer.externalId`).
 * - Opłacone = w `paymentDetails.payments` jest wpis inny niż pobranie. Wpis `CASH_ON_DELIVERY` nie jest wpłatą
 *   (pieniądze odbiera kurier przy doręczeniu): pobranie (wybrane albo z takim wpisem) bez innych wpłat = COD z całą
 *   kwotą zamówienia do pobrania; reszta UNPAID.
 * - Cykl życia: `CREATED` bez wpłaty (i bez pobrania) = DRAFT (koszyk przed płatnością, nie rezerwuje); `CREATED`
 *   opłacone albo za pobraniem i `ACCEPTED` = OPEN; `REFUSED`, `REJECTED`, `CANCELED` = CANCELLED; wszystkie paczki
 *   `SENT`/`RECEIVED` = FULFILLED (kanał nie ma statusu „wysłane”, przesyłkę wiąże sam). Nieznany status (także
 *   `UNKNOWN`) z ostrzeżeniem i bez kolejności: bez wpłaty i bez pobrania = DRAFT (nie rezerwuje towaru), inaczej OPEN.
 * - Rewizja = `updatedAt` (zapasowo `createdAt`) w ISO UTC; suma z `finalPrice.amount`; koszt dostawy z
 *   `delivery.price.amount`. Suma pozycji + dostawa różna od `finalPrice` (np. rabat na całe zamówienie) = ostrzeżenie.
 */
export function inpostBuyOrderFromApi(raw: Record<string, unknown>): ChannelOrder {
  const externalId = str(raw['id'])
  if (!externalId) throw new UnreadableDataError('zamówienie InPost Buy bez id')
  const status = str(raw['status'])
  if (!status) throw new UnreadableDataError(`zamówienie ${externalId} bez statusu`)
  const warnings: string[] = []
  const createdAt = readDate(raw['createdAt'], `data zamówienia ${externalId}`)
  const revision = readDate(raw['updatedAt'] ?? raw['createdAt'], `data zmiany ${externalId}`).toISOString()

  const final = obj(raw['finalPrice'])
  if (!final) throw new UnreadableDataError(`zamówienie ${externalId} bez finalPrice`)
  const totalGross = round2(readNumber(final['amount'], `kwota zamówienia ${externalId}`))
  const currency = str(final['currency']) ?? 'PLN'

  const pd = obj(raw['paymentDetails'])
  if (!pd || !Array.isArray(pd['payments'])) throw new UnreadableDataError(`zamówienie ${externalId} bez paymentDetails.payments`)
  const payments = pd['payments'] as unknown[]
  const wybrana = str(pd['selectedPaymentType'])
  const typyWpisow = payments.map((p) => str(obj(p)?.['paymentType']))
  // wpis pobrania nie jest wpłatą: pieniądze odbiera kurier przy doręczeniu
  const wplaty = typyWpisow.filter((t) => t !== 'CASH_ON_DELIVERY')
  const pobranie = wybrana === 'CASH_ON_DELIVERY' || typyWpisow.includes('CASH_ON_DELIVERY')
  const paymentState: PaymentState = wplaty.length > 0 ? 'PAID' : pobranie ? 'COD' : 'UNPAID'
  const typ = paymentState === 'PAID' ? (wplaty.find((t): t is string => !!t) ?? wybrana) : pobranie ? 'CASH_ON_DELIVERY' : wybrana
  const paymentMethod = typ ? (PLATNOSCI[typ] ?? typ) : 'InPost Buy'

  const delivery = obj(raw['delivery'])
  if (!delivery) throw new UnreadableDataError(`zamówienie ${externalId} bez delivery`)
  const deliveryType = str(delivery['deliveryType'])
  const deliveryMethod = deliveryType ? (INPOST_BUY_DOSTAWA[deliveryType] ?? null) : null
  if (!deliveryMethod) warnings.push(`nieznany sposób dostawy „${deliveryType ?? '(brak)'}”`)
  const parcels = Array.isArray(delivery['parcels']) ? (delivery['parcels'] as unknown[]).map((p) => str(obj(p)?.['status'])) : []
  const wyslane = parcels.length > 0 && parcels.every((s) => s === 'SENT' || s === 'RECEIVED')
  const odebrane = parcels.length > 0 && parcels.every((s) => s === 'RECEIVED')

  let lifecycle: OrderLifecycle
  let statusRank: number | null
  if (ANULOWANE.has(status)) {
    lifecycle = 'CANCELLED'
    statusRank = null
  } else if (status === 'CREATED' && paymentState === 'UNPAID') {
    lifecycle = 'DRAFT'
    statusRank = null
  } else if (status === 'CREATED' || status === 'ACCEPTED') {
    lifecycle = wyslane ? 'FULFILLED' : 'OPEN'
    statusRank = odebrane ? 40 : wyslane ? 30 : status === 'ACCEPTED' ? 20 : 10
  } else if (paymentState === 'UNPAID') {
    warnings.push(`nieznany status InPost Buy „${status}” bez wpłaty — traktowany jak nieopłacony koszyk (bez rezerwacji)`)
    lifecycle = 'DRAFT'
    statusRank = null
  } else {
    warnings.push(`nieznany status InPost Buy „${status}” — traktowany jak otwarte, bez kolejności`)
    lifecycle = 'OPEN'
    statusRank = null
  }

  const linesRaw = raw['orderLines']
  if (!Array.isArray(linesRaw)) throw new UnreadableDataError(`zamówienie ${externalId} bez orderLines`)
  const pozycje = new Map<string, ChannelOrderLine>()
  for (const [i, l] of (linesRaw as unknown[]).entries()) {
    const offer = obj(obj(l)?.['offer'])
    const offerId = str(offer?.['offerId'])
    if (!offer || !offerId) throw new UnreadableDataError(`linia ${i + 1} zamówienia ${externalId} bez offer.offerId`)
    const cena = obj(offer['finalPrice'])
    const unit = round2(readNumber(cena?.['amount'], `cena linii ${i + 1} zamówienia ${externalId}`))
    const klucz = `${offerId}:${unit.toFixed(2)}`
    const jest = pozycje.get(klucz)
    if (jest) {
      jest.qty += 1
      continue
    }
    const product = obj(offer['product'])
    pozycje.set(klucz, {
      externalLineId: klucz,
      offerExternalId: offerId,
      qty: 1,
      unitPriceGross: unit,
      vatRate: null,
      ...opisLinii(optText(product?.['name']), optText(product?.['sku'], 200) ?? optText(offer['externalId'], 200), optText(product?.['ean'], 20)),
    })
  }

  const shippingCostGross = optAmount(obj(delivery['price'])?.['amount'])
  const sumaPozycji = round2([...pozycje.values()].reduce((s, l) => s + l.unitPriceGross * l.qty, 0) + (shippingCostGross ?? 0))
  if (Math.abs(sumaPozycji - totalGross) > 0.01) {
    warnings.push(`suma pozycji i dostawy (${sumaPozycji.toFixed(2)}) różni się od kwoty zamówienia (${totalGross.toFixed(2)}): rabat na całe zamówienie albo brak kosztu dostawy`)
  }

  return {
    externalId,
    revision,
    createdAt,
    channelStatus: status,
    statusRank,
    lifecycle,
    paymentState,
    paymentMethod,
    ...(paymentState === 'COD' ? { paymentOffline: true } : {}),
    totalGross,
    currency,
    deliveryMethod,
    shippingCostGross,
    wantInvoiceNip: obj(raw['invoice'])?.['legalForm'] === 'COMPANY' && !!str(obj(raw['invoice'])?.['taxId']),
    lines: [...pozycje.values()],
    warnings,
  }
}

/**
 * Kursor dziennika: `a` = dolna granica `updatedAtGte` (ISO), `o` = offset w bieżącym przebiegu, `m` = najnowsza
 * rewizja, `s` = chwila startu bieżącego przebiegu (zegar Kompletora przy `o = 0`, ISO). Kursor bez `s` (zapis
 * sprzed tego pola) = start nieznany: granica po przebiegu nie przesuwa się (bezpiecznie: powtórka, nie pominięcie).
 */
interface InpostBuyCursor {
  a: string
  o: number
  m: string
  s?: string
}

export function parseInpostBuyCursor(c: string): InpostBuyCursor {
  try {
    const x = JSON.parse(c) as InpostBuyCursor
    const okS = x.s === undefined || (typeof x.s === 'string' && !Number.isNaN(Date.parse(x.s)))
    if (typeof x.a === 'string' && typeof x.m === 'string' && Number.isInteger(x.o) && x.o >= 0 && !Number.isNaN(Date.parse(x.a)) && !Number.isNaN(Date.parse(x.m)) && okS) return x
  } catch {
    // niżej
  }
  throw new AdapterError('zły kursor InPost Buy', 'TRWALY')
}

// ─── Odbiorca zamówienia (na żądanie, tylko w pamięci) ───────────────────────

/** Adres z kanału (`Address`: `street`, `building`, `flat`, `postCode`, `city`, `countryCode` ISO alpha-2). */
function adresInpostBuy(v: unknown, what: string) {
  const a = readRecipientObject(v, what)
  if (!a) return null
  const t = (f: string) => readRecipientText(a[f], `${what}.${f}`)
  const kraj = t('countryCode')
  return { ulica: t('street'), numerDomu: t('building'), numerLokalu: t('flat'), kodPocztowy: t('postCode'), miasto: t('city'), kraj: kraj ? kraj.toUpperCase() : null }
}

/** NIP z kanału: polski przedrostek (`PL`) albo jego brak = sam numer; inny przedrostek (VAT UE) = przedrostek + numer. */
function nipInpostBuy(prefix: string | null, taxId: string | null): string | null {
  if (!taxId) return null
  const p = prefix?.toUpperCase() ?? null
  if (!p || p === 'PL' || taxId.toUpperCase().startsWith(p)) return taxId
  return `${p}${taxId}`
}

/**
 * Zamówienie (`GET /orders/{id}`) → odbiorca. Każde pole czytane osobno, brak = null; zły typ = UnreadableDataError
 * z nazwą pola, bez wartości.
 * - E-mail dostawy = `delivery.email` bez żadnej podmiany: to adres zastępczy kanału, po którym operator paczkomatów
 *   wiąże przesyłkę z zamówieniem, więc musi dojść na etykietę taki, jak przyszedł (bez zapasowego `customer.email`;
 *   brak = problem `brak_email`).
 * - Punkt odbioru: `deliveryType: APM` + `delivery.deliveryPoint` (kod paczkomatu); APM bez kodu = `punkt_nieznany`.
 * - Adres dostawy z `delivery.address` (zapasowo `customer.address`); budynek i lokal są osobnymi polami.
 * - Imię i nazwisko z `customer.firstName/lastName`, zapasowo `delivery.name`; telefon z `delivery.phoneNumber`,
 *   zapasowo `customer.phoneNumber`.
 * - Faktura z `invoice`: `COMPANY` = nazwa firmy i NIP (`taxIdPrefix` + `taxId`; brak NIP = `brak_nip`);
 *   `PERSON`/`UNKNOWN` = faktura imienna bez NIP; brak `invoice` = bez danych do faktury.
 * - Uwagi: `comment` i notatka dla kuriera (`delivery.courierNote`).
 */
export function inpostBuyRecipientFromApi(raw: Record<string, unknown>): OrderRecipient {
  const problemy: RecipientProblem[] = []
  const customer = readRecipientObject(raw['customer'], 'customer') ?? {}
  const delivery = readRecipientObject(raw['delivery'], 'delivery') ?? {}
  const invoice = readRecipientObject(raw['invoice'], 'invoice')
  const imie = joinName(readRecipientText(customer['firstName'], 'customer.firstName'), readRecipientText(customer['lastName'], 'customer.lastName')) ?? readRecipientText(delivery['name'], 'delivery.name')
  const email = readRecipientText(delivery['email'], 'delivery.email')
  const telefon = readRecipientText(delivery['phoneNumber'], 'delivery.phoneNumber') ?? readRecipientText(customer['phoneNumber'], 'customer.phoneNumber')
  const adres = adresInpostBuy(delivery['address'], 'delivery.address') ?? adresInpostBuy(customer['address'], 'customer.address')

  let punktOdbioru: RecipientPickupPoint | null = null
  if (readRecipientText(delivery['deliveryType'], 'delivery.deliveryType') === 'APM') {
    const kod = readRecipientText(delivery['deliveryPoint'], 'delivery.deliveryPoint')
    if (kod) punktOdbioru = { kod, nazwa: null }
    else problemy.push('punkt_nieznany')
  }

  const dostawa: RecipientAddress = {
    imieNazwisko: imie,
    firma: null,
    ulica: adres?.ulica ?? null,
    numerDomu: adres?.numerDomu ?? null,
    numerLokalu: adres?.numerLokalu ?? null,
    kodPocztowy: adres?.kodPocztowy ?? null,
    miasto: adres?.miasto ?? null,
    kraj: adres?.kraj ?? null,
    telefon,
    email,
  }
  problemy.push(...missingAddressProblems(dostawa))

  let faktura: RecipientInvoice | null = null
  if (invoice) {
    const t = (f: string) => readRecipientText(invoice[f], `invoice.${f}`)
    const firma = t('legalForm') === 'COMPANY'
    const a = adresInpostBuy(invoice['address'], 'invoice.address')
    const nip = firma ? nipInpostBuy(t('taxIdPrefix'), t('taxId')) : null
    const nazwa = firma ? (t('companyName') ?? joinName(t('firstName'), t('lastName'))) : (joinName(t('firstName'), t('lastName')) ?? imie)
    const ulica = a?.ulica ? [a.ulica, a.numerDomu ? `${a.numerDomu}${a.numerLokalu ? `/${a.numerLokalu}` : ''}` : null].filter(Boolean).join(' ') : null
    faktura = { nazwa, nip, ulica, kodPocztowy: a?.kodPocztowy ?? null, miasto: a?.miasto ?? null, kraj: a?.kraj ?? null }
    if (firma && !nip) problemy.push('brak_nip')
  }

  const komentarz = readRecipientText(raw['comment'], 'comment')
  const dlaKuriera = readRecipientText(delivery['courierNote'], 'delivery.courierNote')
  const uwagi = [komentarz, dlaKuriera ? `Dla kuriera: ${dlaKuriera}` : null].filter(Boolean).join('\n') || null
  return { dostawa, punktOdbioru, faktura, problemy, ...(uwagi ? { uwagi } : {}) }
}

// ─── Oferty ──────────────────────────────────────────────────────────────────

/** Statusy oferty z enuma specyfikacji (`OfferStatus`). */
export const INPOST_BUY_STATUSY_OFERTY = ['PENDING', 'REJECTED', 'PUBLISHED', 'CLOSED', 'SOLDOUT'] as const
/**
 * Oferta aktywna = istnieje w kanale i Kompletor ma prowadzić jej stan: `PUBLISHED`, `SOLDOUT` (aktywna ze stanem 0;
 * uzupełnienie stanu ją przywraca) i `PENDING` (w weryfikacji kanału; zostanie opublikowana bez działania sprzedawcy,
 * więc stan ma być aktualny już teraz). `REJECTED` (odrzucona przez kanał) i `CLOSED` (zamknięta) są nieaktywne,
 * tak samo status spoza enuma. Surowy status idzie w `channelStatus`.
 */
const OFERTA_AKTYWNA: ReadonlySet<string> = new Set(['PUBLISHED', 'SOLDOUT', 'PENDING'])

/**
 * Element `GET /offers` (`{ metadata, offer }`) → wiersz oferty. `externalId` = `offer.id` (ten sam identyfikator co
 * `offerId` w liniach zamówienia i w zapisie stanów), SKU = `offer.externalId` (zapasowo `product.sku`), stan =
 * `stock.quantity` (brak `stock` = null, czyli kanał nie podał stanu; zła liczba = UnreadableDataError, nigdy 0).
 * Cena: `price.grossPrice` regularna; trwająca promocja (`promotion.status: ACTIVE`) z `price.finalPrice` niższą od
 * regularnej = cena promocyjna do `promotion.end`. Jednostka stanu (`stock.unit`) nie ma pola w kontrakcie wiersza
 * oferty; czyta ją `inpostBuyJednostkaOferty`.
 */
export function inpostBuyOfferFromApi(el: Record<string, unknown>): ChannelOfferRow {
  const offer = obj(el['offer'])
  const id = str(offer?.['id'])
  if (!offer || !id) throw new UnreadableDataError('oferta InPost Buy bez id')
  const status = str(offer['status'])
  const product = obj(offer['product'])
  const stock = offer['stock']
  let qty: number | null = null
  if (stock !== undefined && stock !== null) {
    const q = obj(stock)?.['quantity']
    if (typeof q !== 'number' || !Number.isInteger(q) || q < 0) throw new UnreadableDataError(`stan oferty ${id} nieczytelny`)
    qty = q
  }
  const price = obj(offer['price'])
  const gross = obj(price?.['grossPrice'])
  const priceGross = optAmount(gross?.['amount'])
  const final = optAmount(obj(price?.['finalPrice'])?.['amount'])
  const promo = obj(offer['promotion'])
  const wPromocji = promo?.['status'] === 'ACTIVE' && priceGross !== null && final !== null && final < priceGross
  const koniec = wPromocji && typeof promo?.['end'] === 'string' ? new Date(promo['end']) : null
  const images = Array.isArray(offer['images'])
    ? (offer['images'] as unknown[])
        .map((x) => obj(x))
        .filter((x): x is Record<string, unknown> => !!x && typeof x['fileUrl'] === 'string' && /^https:\/\//.test(x['fileUrl']))
        .sort((a, b) => Number(a['priority'] ?? 0) - Number(b['priority'] ?? 0))
        .map((x) => String(x['fileUrl']))
    : []
  return {
    externalId: id,
    sku: optText(offer['externalId'], 200) ?? optText(product?.['sku'], 200),
    ean: optText(product?.['ean'], 20),
    name: optText(product?.['name']),
    qty,
    active: !!status && OFERTA_AKTYWNA.has(status),
    channelStatus: status,
    ...(priceGross !== null ? { priceGross } : {}),
    ...(wPromocji ? { promoPriceGross: final, promoUntil: koniec && !Number.isNaN(koniec.getTime()) ? koniec : null } : {}),
    currency: str(gross?.['currency']) ?? null,
    ...(images.length ? { imageUrls: images } : {}),
  }
}

/** Jednostki stanu z enuma specyfikacji (`stock.unit`); zapis stanów musi odesłać tę, którą ma oferta. */
export const INPOST_BUY_JEDNOSTKI = ['UNIT', 'PAIR', 'SET', 'OTHER'] as const
export type InpostBuyJednostka = (typeof INPOST_BUY_JEDNOSTKI)[number]

/** Jednostka stanu oferty z elementu `GET /offers` albo `GET /offers/{id}`; brak albo spoza enuma = null. */
export function inpostBuyJednostkaOferty(el: Record<string, unknown>): InpostBuyJednostka | null {
  const offer = obj(el['offer']) ?? el
  const u = str(obj(offer['stock'])?.['unit'])
  return u && (INPOST_BUY_JEDNOSTKI as readonly string[]).includes(u) ? (u as InpostBuyJednostka) : null
}

/** Status oferty z elementu `GET /offers` albo `GET /offers/{id}` (surowy tekst, do 40 znaków); brak = null. */
export function inpostBuyStatusOferty(el: Record<string, unknown>): string | null {
  const offer = obj(el['offer']) ?? el
  return str(offer['status'])?.slice(0, 40) ?? null
}

/**
 * Widok jednostek stanu na pamięć ofert konta (`offer.id` → `stock.unit`): `get`/`has`/`set` i przejście po parach,
 * jak `Map`. `set` z zewnątrz zachowuje znany status oferty.
 */
export class InpostBuyJednostkiOfert implements Iterable<[string, InpostBuyJednostka]> {
  constructor(private readonly stan: InpostBuyStanKonta) {}
  get(id: string): InpostBuyJednostka | undefined {
    return (this.stan.oferty.get(id)?.unit as InpostBuyJednostka | null) ?? undefined
  }
  has(id: string): boolean {
    return this.get(id) !== undefined
  }
  set(id: string, unit: InpostBuyJednostka): this {
    const o = this.stan.oferty.get(id)
    this.stan.oferty.set(id, { unit, status: o?.status ?? null, ...(o?.at !== undefined ? { at: o.at } : {}) })
    return this
  }
  *[Symbol.iterator](): Iterator<[string, InpostBuyJednostka]> {
    for (const [id, o] of this.stan.oferty) if (o.unit) yield [id, o.unit as InpostBuyJednostka]
  }
}

/** Numer zamówienia do ścieżki `/orders/{id}` (specyfikacja: tekst do 255 znaków; dziś kilka znaków). */
const ID_ZAMOWIENIA_RE = /^[A-Za-z0-9_-]{1,255}$/

export class InpostBuyAdapter implements ChannelAdapter, OrderFeed, RecipientReader, OfferReader {
  /**
   * Jednostki stanu ofert z pamięci konta (`offer.id` → `stock.unit`), wypełnianej przez `listOffers` i odczyty przed
   * zapisem. Zapis stanów odsyła jednostkę oferty; oferty spoza pamięci adapter doczytuje przed zapisem.
   */
  readonly jednostkiOfert: InpostBuyJednostkiOfert
  protected readonly session: InpostBuySesja
  protected readonly api: InpostBuyOdczyt
  protected readonly srodowisko: InpostBuySrodowisko
  /** Rozmiar strony list (stały limit API). */
  protected readonly perPage = INPOST_BUY_LIMIT_STRONY
  protected readonly overlapMs: number

  constructor(
    readonly manifest: AdapterManifest,
    protected readonly ctx: AdapterContext,
  ) {
    const id = ctx.integration.id
    const sr = ctx.config['srodowisko'] || 'prod'
    if (!czySrodowiskoInpostBuy(sr)) throw new AdapterConfigError(`Konto ${id}: środowisko InPost Buy to prod albo stage`)
    this.srodowisko = sr
    const secret = ctx.secrets[INPOST_BUY_SECRET]
    if (!secret) throw new AdapterConfigError(`Konto ${id}: brak sekretu ${INPOST_BUY_SECRET}`)
    const dostep = { srodowisko: sr, organizationId: String(ctx.config['organizationId'] ?? ''), clientId: String(ctx.config['clientId'] ?? ''), clientSecret: secret }
    const odstep = ctx.http?.minIntervalMs ?? inpostBuyMinIntervalMs(manifest)
    // Bez strojenia odstępu przez host (produkcja, jak lib/zrodla/mirakl.ts): token, okno limitu, odstęp i pamięć ofert
    // wspólne dla wszystkich instancji tego konta w procesie (odczyt zamówień, zapis stanów, wynik zapisu). Klucz
    // zawiera firmę Kompletora, więc dwie firmy z tym samym kontem InPost nie dzielą stanu. Z `minIntervalMs` (testy)
    // każda instancja ma własny stan.
    const wspolny =
      ctx.http?.minIntervalMs === undefined
        ? inpostBuyStanKonta(inpostBuyKluczKonta({ firma: ctx.integration.organizationId, konto: ctx.integration.channelAccountId ?? ctx.integration.id, dostep }), odstep)
        : undefined
    try {
      this.session = new InpostBuySesja(dostep, ctx.fetch as FetchLike, odstep, ctx.http?.retry, () => ctx.now().getTime(), wspolny)
    } catch (e) {
      throw new AdapterConfigError(`Konto ${id}: ${e instanceof Error ? e.message : String(e)}`)
    }
    this.jednostkiOfert = new InpostBuyJednostkiOfert(this.session.stan)
    this.api = new InpostBuyOdczyt(this.session)
    const o = Number(ctx.config['overlapMinutes'] ?? 5)
    this.overlapMs = (Number.isFinite(o) && o >= 0 ? o : 5) * 60_000
  }

  /** GET z zamianą błędów klienta na błędy adaptera (dla zdolności odczytu). */
  protected async get<T>(path: string, query: Parameters<InpostBuyOdczyt['get']>[1] = {}) {
    try {
      return await this.api.get<T>(path, query)
    } catch (e) {
      throw toAdapterError(e)
    }
  }

  /**
   * Token (z zakresem) i po jednym rekordzie zamówień i ofert. Liczba zamówień to opłacone (domyślny filtr API).
   * Komunikaty bez sekretów i bez treści odpowiedzi.
   */
  async testConnection(): Promise<ConnectionTest> {
    try {
      await this.session.currentToken()
    } catch (e) {
      const status = e instanceof InpostBuyHttpError ? e.status : null
      if (status !== null && status >= 400 && status < 500 && status !== 429) return { ok: false, message: 'Client ID albo Client Secret odrzucone przez InPost' }
      return { ok: false, message: `token: ${e instanceof Error ? e.message : String(e)}` }
    }
    const check = async (path: string, what: string) => {
      try {
        const r = await this.api.get<unknown>(path, { limit: 1 })
        if (r.body === null) return { ok: false as const, message: `${what}: nie znaleziono organizacji (sprawdź identyfikator organizacji)` }
        return { ok: true as const, count: totalOf(r.body) }
      } catch (e) {
        const status = e instanceof InpostBuyHttpError ? e.status : null
        if (status === 401) return { ok: false as const, message: 'token odrzucony przez InPost' }
        if (status === 403) return { ok: false as const, message: `brak uprawnienia do odczytu: ${what} (zakresy aplikacji API albo identyfikator organizacji)` }
        return { ok: false as const, message: `${what}: ${e instanceof Error ? e.message : String(e)}` }
      }
    }
    const orders = await check('/orders', 'zamówienia')
    if (!orders.ok) return { ok: false, message: orders.message }
    const offers = await check('/offers', 'oferty')
    if (!offers.ok) return { ok: false, message: offers.message, details: { orders: orders.count } }
    return { ok: true, message: 'odczyt zamówień i ofert działa', details: { orders: orders.count, offers: offers.count, srodowisko: this.srodowisko } }
  }

  /**
   * Dziennik: `GET /orders` z `updatedAtGte` = kursor, stronami po 30 (`limit`/`offset`), wszystkie statusy zamówienia
   * i płatności. Sortowanie po `createdAt` (pole niezmienne, jak w Empiku): zamówienie zmienione w trakcie
   * stronicowania zostaje w wyniku (`updatedAt` tylko rośnie) albo wchodzi do niego przed bieżącym offsetem, co daje
   * powtórkę (bezpieczną), nie pominięcie; sortowanie po `updatedAt` przesuwałoby zmienione zamówienie na koniec i
   * mogło przeskoczyć inne. Drugi klucz `updatedAt` ustala kolejność zamówień z tą samą chwilą utworzenia (bez niego
   * kolejność remisów między stronami zależy od serwera); zostaje wąskie ryzyko: remis `createdAt` na granicy strony
   * i zmiana jednego z remisujących zamówień w trakcie przebiegu (API nie ma sortowania po identyfikatorze).
   * Po ostatniej stronie granica idzie do min(najnowsza rewizja, start przebiegu) minus zakładka (`overlapMinutes`):
   * zamówienie z już przeczytanej strony zmienione w trakcie przebiegu ma `updatedAt` ≥ start przebiegu, więc
   * następny przebieg je zobaczy, nawet gdy przebieg (limit zapytań, 429, zaległość) trwał dłużej niż zakładka.
   * Zakładka pokrywa też różnicę zegarów Kompletora i kanału.
   */
  async listOrderChanges(cursor: string | null, opts: OrderFeedOptions): Promise<OrderFeedPage> {
    const teraz = this.ctx.now().toISOString()
    const start = new Date(this.ctx.now().getTime() - opts.initialLookbackMs).toISOString()
    const cur: InpostBuyCursor = cursor ? parseInpostBuyCursor(cursor) : { a: start, o: 0, m: start }
    // start przebiegu: nowy przebieg (offset 0) bierze bieżącą chwilę, dalsze strony niosą ją w kursorze
    const startPrzebiegu = cur.o === 0 ? teraz : cur.s
    const r = await this.get<{ page?: unknown; data?: unknown }>('/orders', {
      updatedAtGte: cur.a,
      limit: this.perPage,
      offset: cur.o,
      sort: ['createdAt', 'updatedAt'],
      orderStatus: INPOST_BUY_STATUSY_ZAMOWIENIA,
      paymentStatus: STATUSY_PLATNOSCI,
    })
    const data = r.body?.data
    if (!Array.isArray(data)) throw new AdapterError('InPost Buy: lista zamówień bez pola data', 'PRZEJSCIOWY')
    const total = totalOf(r.body)
    const items: OrderFeedItem[] = []
    let maxSeen = cur.m
    for (const raw of data as unknown[]) {
      const rec = obj(raw)
      const id = str(rec?.['id'])
      if (!rec || !id) continue
      try {
        const order = inpostBuyOrderFromApi(rec)
        items.push({ externalId: id, revision: order.revision, order })
        if (order.revision > maxSeen) maxSeen = order.revision
      } catch {
        items.push({ externalId: id, revision: '' }) // host pobierze osobno i zapisze błąd elementu
      }
    }
    const nextOffset = cur.o + data.length
    const more = data.length > 0 && (total !== null ? nextOffset < total : data.length === this.perPage)
    if (more) return { items, nextCursor: JSON.stringify({ a: cur.a, o: nextOffset, m: maxSeen, ...(startPrzebiegu ? { s: startPrzebiegu } : {}) }), hasMore: true }
    // start nieznany (stary kursor w środku przebiegu) = granica bez zmian
    const gora = startPrzebiegu === undefined ? cur.a : Date.parse(startPrzebiegu) < Date.parse(maxSeen) ? startPrzebiegu : maxSeen
    const back = new Date(Date.parse(gora) - this.overlapMs).toISOString()
    return { items, nextCursor: JSON.stringify({ a: back > cur.a ? back : cur.a, o: 0, m: maxSeen }), hasMore: false }
  }

  /** `GET /orders/{id}`; 404 = null. */
  async getOrder(externalId: string): Promise<ChannelOrder | null> {
    if (!ID_ZAMOWIENIA_RE.test(externalId)) throw new AdapterError('zły numer zamówienia InPost Buy', 'TRWALY')
    const r = await this.get<Record<string, unknown>>(`/orders/${encodeURIComponent(externalId)}`)
    if (r.body === null) return null
    const rec = obj(r.body)
    if (!rec) throw new UnreadableDataError(`zamówienie InPost Buy ${externalId}: odpowiedź nie jest obiektem`)
    return inpostBuyOrderFromApi(rec)
  }

  /** Odbiorca z `GET /orders/{id}` (bez pamięci podręcznej); brak zamówienia = błąd trwały. */
  async getOrderRecipient(externalId: string): Promise<OrderRecipient> {
    if (!ID_ZAMOWIENIA_RE.test(externalId)) throw new AdapterError('zły numer zamówienia InPost Buy', 'TRWALY')
    const r = await this.get<Record<string, unknown>>(`/orders/${encodeURIComponent(externalId)}`)
    if (r.body === null) throw new AdapterError(`InPost Buy: zamówienia ${externalId} nie ma w kanale`, 'TRWALY')
    const rec = obj(r.body)
    if (!rec) throw new UnreadableDataError(`zamówienie InPost Buy ${externalId}: odpowiedź nie jest obiektem`)
    return inpostBuyRecipientFromApi(rec)
  }

  /**
   * Oferty: `GET /offers` stronami po 30 (`limit`/`offset`), wszystkie statusy, sortowanie po `createdAt` (pole
   * niezmienne: oferta dodana w trakcie stronicowania trafia na koniec, nie przesuwa reszty). Kursor = offset (tekst).
   * Oferta nieczytelna nie przerywa strony: trafia do `unreadable`, nigdy jako stan 0.
   */
  async listOffers(cursor: string | null): Promise<OfferPageWithProblems> {
    const offset = cursor === null ? 0 : /^\d{1,7}$/.test(cursor) ? Number(cursor) : NaN
    if (!Number.isInteger(offset)) throw new AdapterError('zły kursor ofert InPost Buy', 'TRWALY')
    const r = await this.get<{ page?: unknown; data?: unknown }>('/offers', { limit: this.perPage, offset, sort: ['createdAt', 'updatedAt'], offerStatus: INPOST_BUY_STATUSY_OFERTY })
    const data = r.body?.data
    if (!Array.isArray(data)) throw new AdapterError('InPost Buy: lista ofert bez pola data', 'PRZEJSCIOWY')
    const items: ChannelOfferRow[] = []
    const unreadable: OfferReadProblem[] = []
    for (const el of data as unknown[]) {
      const rec = obj(el)
      const id = str(obj(rec?.['offer'])?.['id'])
      if (!rec || !id) {
        unreadable.push({ externalId: '?', message: 'oferta InPost Buy bez id' })
        continue
      }
      // jednostka i status do pamięci konta także dla oferty nieczytelnej (zapis stanów potrzebuje tylko tych pól)
      this.session.stan.oferty.set(id, { unit: inpostBuyJednostkaOferty(rec), status: inpostBuyStatusOferty(rec), at: this.ctx.now().getTime() })
      try {
        items.push(inpostBuyOfferFromApi(rec))
      } catch (e) {
        if (!(e instanceof UnreadableDataError)) throw e
        unreadable.push({ externalId: id, message: e.message })
      }
    }
    const total = totalOf(r.body)
    const next = offset + data.length
    const more = data.length > 0 && (total !== null ? next < total : data.length === this.perPage)
    return { items, nextCursor: more ? String(next) : null, unreadable }
  }
}

export const INPOST_BUY_DEFINITION: AdapterDefinition = { manifest: INPOST_BUY_MANIFEST, create: (ctx) => new InpostBuyAdapter(INPOST_BUY_MANIFEST, ctx) }

// ─── Zapis stanów ofert (`inpost.buy.zapis.v1`) ─────────────────────────────

export const ZAPIS_WYLACZONY = 'zapis wyłączony na tym koncie'
/** Ofert w jednym `PATCH /offers/stocks` (specyfikacja nie podaje maksimum; paczka 30 przechodzi na produkcji). */
export const INPOST_BUY_PACZKA_STANOW = 30
/** Największy stan oferty przyjmowany przez API (`stock.quantity`: 0–999999). */
export const INPOST_BUY_MAKS_STAN = 999_999
/**
 * Przedrostek `externalRef` wyniku zapisu stanów: pary `oferta:komenda` w toku (UUID bez myślników), rozdzielone
 * kropką. Para niesie ofertę, bo komenda kanału jej nie podaje (`errors[].elementId` to element treści, nie oferta),
 * więc odrzucona komenda wskazuje ofertę. Starszy zapis (same komendy) jest nadal czytany, bez kodów ofert.
 */
export const INPOST_BUY_REF_KOMEND = 'IPB:'
/**
 * Najwięcej par w jednym `externalRef`: host trzyma do 2000 znaków, para UUID = 65 znaków, więc 4 + 30 × 65 + 29 =
 * 1983. Host i tak daje do 30 pozycji na wywołanie (paczka propagacji).
 */
export const INPOST_BUY_MAKS_KOMEND_W_REF = 30
/** Najdłuższy `externalRef` (limit kolumny hosta, bez zapasu na znaki wielobajtowe: zapis ma same znaki ASCII). */
const MAKS_DLUGOSC_REF = 1999
/** Najwięcej komend przy czytaniu starszego zapisu (same komendy, do 55). */
const MAKS_KOMEND_STARY_REF = 55
/** Najwięcej odczytów treści odrzuconej komendy na paczkę (sama treść błędu do komunikatu). */
const ODCZYTY_BLEDU_KOMENDY = 5

/** Identyfikator oferty do ścieżki i treści zapisu (w kanale UUID; znaki bezpieczne w adresie). */
const ID_OFERTY_RE = /^[A-Za-z0-9-]{1,64}$/
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const HEX32_RE = /^[0-9a-f]{32}$/

const uuidNaHex = (id: string | null): string | null => (id && UUID_RE.test(id) ? id.replace(/-/g, '').toLowerCase() : null)
const hexNaUuid = (h: string) => `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`

/** Oferta w parze `externalRef`: UUID bez myślników albo (oferta spoza UUID) identyfikator bez `:` i `.`. */
const ofertaNaRef = (id: string): string => uuidNaHex(id) ?? id
const ofertaZRef = (s: string): string => (HEX32_RE.test(s) ? hexNaUuid(s) : s)

/** Para zapisu w toku z `externalRef`: komenda (UUID) i oferta (null w starszym zapisie bez ofert). */
export interface InpostBuyParaKomendy {
  komenda: string
  oferta: string | null
}

/** `externalRef` → pary oferta:komenda (albo same komendy starszego zapisu); zły zapis = AdapterError TRWALY. */
export function inpostBuyParyZRef(externalRef: string): InpostBuyParaKomendy[] {
  const zly = () => new AdapterError(`zły identyfikator zapisu stanów InPost Buy „${externalRef.slice(0, 40)}”`, 'TRWALY')
  const reszta = externalRef.startsWith(INPOST_BUY_REF_KOMEND) ? externalRef.slice(INPOST_BUY_REF_KOMEND.length) : null
  const czesci = reszta ? reszta.split('.') : []
  if (!czesci.length || czesci.length > MAKS_KOMEND_STARY_REF) throw zly()
  return czesci.map((c) => {
    const p = c.split(':')
    if (p.length === 1 && HEX32_RE.test(p[0]!)) return { komenda: hexNaUuid(p[0]!), oferta: null }
    if (p.length === 2 && ID_OFERTY_RE.test(p[0]!) && HEX32_RE.test(p[1]!)) return { komenda: hexNaUuid(p[1]!), oferta: ofertaZRef(p[0]!) }
    throw zly()
  })
}

/** `externalRef` → identyfikatory komend (UUID); zły zapis = AdapterError TRWALY. */
export function inpostBuyKomendyZRef(externalRef: string): string[] {
  return inpostBuyParyZRef(externalRef).map((p) => p.komenda)
}

/**
 * Dodatkowe `PATCH` na jedno wywołanie zapisu przy dzieleniu paczek odrzuconych w całości (400/422): połowy aż do
 * pojedynczej oferty. Jedna zła oferta w paczce 30 = 10 dodatkowych; ponad limit część dostaje TRWALY w całości.
 */
export const INPOST_BUY_DODATKOWE_ZAPISY = 12
/** Brakujących ofert do tylu czytamy od razu pojedynczo (`GET /offers/{id}`), bez przejścia listy ofert. */
const POJEDYNCZE_ODCZYTY_DO = 5
/** Ważność pełnej listy ofert w pamięci konta i rozpoczętego przejścia listy przed zapisem (ms). */
const LISTA_OFERT_TTL_MS = 60 * 60_000
/** Oferty, do których stan nie idzie: zamknięta przez sprzedawcę albo odrzucona przez kanał. */
const OFERTA_ZAMKNIETA: ReadonlySet<string> = new Set(['CLOSED', 'REJECTED'])
/**
 * Tyle zapamiętany status zamknięcia oferty jest wiarygodny bez ponownego odczytu: sprzedawca może wznowić ofertę
 * w portalu, a odmowa zapisu odstawia zadanie na długo, więc starszy wpis sprawdzamy w kanale przed odmową.
 */
const OFERTA_ZAMKNIETA_TTL_MS = 10 * 60_000

/** Błąd odczytu oferty (albo listy ofert) przed zapisem → błąd pozycji. */
function bladOdczytuOferty(e: unknown): Omit<FailedWriteItem, 'offerExternalId'> {
  const ae = toAdapterError(e)
  return {
    kind: ae instanceof AdapterError ? ae.kind : 'PRZEJSCIOWY',
    message: `odczyt jednostki stanu oferty przed zapisem: ${ae instanceof Error ? ae.message : String(ae)}`,
    ...(ae instanceof AdapterError && ae.retryAfterMs ? { retryAfterMs: ae.retryAfterMs } : {}),
  }
}

const gorszy = (a: FailureKind, b: FailureKind): FailureKind => (a === 'TRWALY' || b === 'TRWALY' ? 'TRWALY' : a === 'NIEJEDNOZNACZNY' || b === 'NIEJEDNOZNACZNY' ? 'NIEJEDNOZNACZNY' : 'PRZEJSCIOWY')
type BladPozycji = Omit<FailedWriteItem, 'offerExternalId'>
/** Odczyt ofert przed zapisem przerwany: błąd dla brakujących pozycji i czy przyczyną są klucze konta. */
interface OdczytPrzerwany {
  blad: BladPozycji
  auth: boolean
}

/** Błąd odczytu ofert przed zapisem z klasą: uwierzytelnienie (klucze konta) przerywa cały zapis. */
function przerwanyOdczyt(e: unknown): OdczytPrzerwany {
  const ae = toAdapterError(e)
  return { blad: bladOdczytuOferty(e), auth: ae instanceof AdapterError && ae.errorClass === 'UWIERZYTELNIENIE' }
}

/**
 * InPost Buy z zapisem stanów ZA WYŁĄCZNIKIEM. Zapis wymaga trzech niezależnych warunków: konto ma ten klucz, ma
 * `zapisWlaczony: true` i host wywoła zapis (tylko konto ze stanami w trybie PRACA, lib/kanaly/zapis-host.ts). Bez
 * wyłącznika `pushStock` zwraca TRWALY i nie wysyła żadnego żądania.
 *
 * Zapis jest asynchroniczny: `PATCH /offers/stocks` zwraca dla każdej oferty komendę (`SUCCESS`, `FAILURE` albo
 * `PENDING`), a komendy w toku kanał kończy po kilku minutach. Jak import stanów Empiku: komendy w toku dają wynik OK
 * z `externalRef` (lista komend), host zapisuje go do odczytu wyniku (`stock.import.status`, lib/kanaly/importy-stanow.ts),
 * a `getStockImportStatus` czyta komendy (`GET /offers/commands/{id}`). Odrzucona komenda = alert hosta i unieważnienie
 * rejestru synchronizacji, więc stan pójdzie ponownie przy następnej zmianie albo pełnym zapisie.
 * Stan jest bezwzględny: ten sam stan wysłany drugi raz niczego nie psuje, więc brak odpowiedzi i 5xx są przejściowe.
 * Stan 0 przestawia ofertę na `SOLDOUT`, stan dodatni przywraca `PUBLISHED`; zamknięcia ani wznowienia ofert
 * (`/close`, `/reopen`) adapter nie robi.
 */
export class InpostBuyZapisAdapter extends InpostBuyAdapter implements StockWriter, StockImportStatusReader {
  private writerInstance: InpostBuyZapis | null = null

  private get enabled(): boolean {
    return this.ctx.config['zapisWlaczony'] === true
  }

  /** Jak odczyt, plus stan wyłącznika zapisu w szczegółach (ekran konta pokazuje, czy stany idą do kanału). */
  override async testConnection(): Promise<ConnectionTest> {
    const t = await super.testConnection()
    return { ...t, details: { ...(t.details ?? {}), zapisWlaczony: this.enabled } }
  }

  /** Tworzony dopiero przy pierwszym zapisie i tylko przy włączonym wyłączniku; ta sama sesja (token, limit) co odczyt. */
  private get writer(): InpostBuyZapis {
    this.writerInstance ??= new InpostBuyZapis(this.session)
    return this.writerInstance
  }

  /**
   * Brakujące oferty z listy `GET /offers` (stronami po 30, od miejsca, w którym skończyło poprzednie przejście tego
   * konta), aż znajdą się wszystkie albo lista się skończy (wtedy `listaOfertPelnaAt`). Przejście starsze niż
   * LISTA_OFERT_TTL_MS zaczyna od początku; pełna lista młodsza niż TTL nie jest czytana ponownie. Błąd odczytu kończy
   * przejście (następne zacznie od tej samej strony) i wraca jako błąd brakujących pozycji, bez pojedynczych odczytów.
   */
  private async uzupelnijZListy(brak: Set<string>): Promise<OdczytPrzerwany | null> {
    const stan = this.session.stan
    const now = this.ctx.now().getTime()
    if (!stan.listaOfert && stan.listaOfertPelnaAt && now - stan.listaOfertPelnaAt < LISTA_OFERT_TTL_MS) return null
    if (!stan.listaOfert || now - stan.listaOfert.startAt >= LISTA_OFERT_TTL_MS) stan.listaOfert = { offset: 0, startAt: now }
    while (brak.size) {
      const p: { offset: number; startAt: number } = stan.listaOfert
      let body: unknown
      try {
        body = (await this.api.get<unknown>('/offers', { limit: this.perPage, offset: p.offset, sort: ['createdAt', 'updatedAt'], offerStatus: INPOST_BUY_STATUSY_OFERTY })).body
      } catch (e) {
        return przerwanyOdczyt(e)
      }
      const data = obj(body)?.['data']
      if (!Array.isArray(data)) return { blad: { kind: 'PRZEJSCIOWY', message: 'odczyt jednostki stanu oferty przed zapisem: lista ofert bez pola data' }, auth: false }
      for (const el of data as unknown[]) {
        const rec = obj(el)
        const id = str(obj(rec?.['offer'])?.['id'])
        if (!rec || !id) continue
        stan.oferty.set(id, { unit: inpostBuyJednostkaOferty(rec), status: inpostBuyStatusOferty(rec), at: now })
        brak.delete(id)
      }
      const total = totalOf(body)
      const next: number = p.offset + data.length
      if (!(data.length > 0 && (total !== null ? next < total : data.length === this.perPage))) {
        stan.listaOfertPelnaAt = now
        stan.listaOfert = null
        break
      }
      stan.listaOfert = { offset: next, startAt: p.startAt }
    }
    return null
  }

  /**
   * Jednostka i status każdej pozycji z pamięci ofert konta (`listOffers` i wcześniejsze odczyty w tym procesie).
   * Brakujących więcej niż POJEDYNCZE_ODCZYTY_DO: najpierw strony listy ofert (`uzupelnijZListy`); brakujących mniej
   * albo nieznalezionych na liście: `GET /offers/{offerId}` (ostateczność). Oferta `CLOSED`/`REJECTED` = TRWALY
   * z `odstaw` bez wysyłania (stan nie wznawia oferty zamkniętej w portalu). Brak jednostki = TRWALY (bez zgadywania).
   * Błąd przejściowy albo konta przerywa dalsze odczyty: pozostałe pozycje bez jednostki dostają ten sam błąd.
   *
   * Rachunek żądań: pełny zapis ~1250 ofert bez pamięci = do ~42 GET listy raz na godzinę na konto (przejście
   * wznawiane między paczkami), zamiast GET oferty na każdą pozycję; zwykła zmiana stanu jednej oferty po pamięci = 0.
   */
  private async jednostki(items: StockWriteItem[]): Promise<{ gotowe: { it: StockWriteItem; unit: string }[]; bledy: FailedWriteItem[]; auth: OdczytPrzerwany | null }> {
    const stan = this.session.stan
    const gotowe: { it: StockWriteItem; unit: string }[] = []
    const bledy: FailedWriteItem[] = []
    const now = this.ctx.now().getTime()
    // zapamiętane zamknięcie starsze niż OFERTA_ZAMKNIETA_TTL_MS nie wystarcza do odmowy: wpis znika i oferta jest
    // czytana z kanału ponownie (pojedynczo, poza listą), bo mogła zostać wznowiona w portalu
    for (const it of items) {
      const o = stan.oferty.get(it.offerExternalId)
      if (o?.status && OFERTA_ZAMKNIETA.has(o.status) && now - (o.at ?? 0) >= OFERTA_ZAMKNIETA_TTL_MS) stan.oferty.delete(it.offerExternalId)
    }
    const brak = new Set(items.map((it) => it.offerExternalId).filter((id) => !stan.oferty.has(id)))
    let przerwane: OdczytPrzerwany | null = brak.size > POJEDYNCZE_ODCZYTY_DO ? await this.uzupelnijZListy(brak) : null
    for (const it of items) {
      const id = it.offerExternalId
      let o = stan.oferty.get(id)
      if (!o) {
        if (przerwane) {
          bledy.push({ ...przerwane.blad, offerExternalId: id })
          continue
        }
        try {
          const r = await this.api.get<unknown>(`/offers/${encodeURIComponent(id)}`)
          if (r.body === null) {
            bledy.push({ offerExternalId: id, kind: 'TRWALY', message: 'oferty nie ma w InPost Buy (usunięta albo z innego konta); sprawdź powiązanie oferty', odstaw: true })
            continue
          }
          const rec = obj(r.body)
          o = { unit: rec ? inpostBuyJednostkaOferty(rec) : null, status: rec ? inpostBuyStatusOferty(rec) : null, at: now }
          stan.oferty.set(id, o)
        } catch (e) {
          const p = przerwanyOdczyt(e)
          if (p.blad.kind !== 'TRWALY' || p.auth) przerwane = p
          bledy.push({ ...p.blad, offerExternalId: id })
          continue
        }
      }
      if (o.status && OFERTA_ZAMKNIETA.has(o.status)) {
        bledy.push({
          offerExternalId: id,
          kind: 'TRWALY',
          odstaw: true,
          message: `oferta ${o.status === 'CLOSED' ? 'zamknięta' : 'odrzucona'} w InPost Buy: stan nie idzie (Kompletor nie wznawia ofert); po wznowieniu oferty w Portalu Sprzedawcy kliknij „Wypchnij teraz” na ekranie konta`,
        })
        continue
      }
      if (!o.unit) {
        bledy.push({ offerExternalId: id, kind: 'TRWALY', message: 'oferta w InPost Buy bez jednostki stanu (stock.unit): Kompletor nie zgaduje jednostki; uzupełnij ofertę w Portalu Sprzedawcy' })
        continue
      }
      gotowe.push({ it, unit: o.unit })
    }
    return { gotowe, bledy, auth: przerwane?.auth ? przerwane : null }
  }

  /** Treść błędu odrzuconej komendy (`errors[].message`, skrócona); błąd odczytu = null (komunikat bez szczegółu). */
  private async bladKomendy(commandId: string): Promise<string | null> {
    try {
      const r = await this.api.get<unknown>(`/offers/commands/${encodeURIComponent(commandId)}`)
      const errors = obj(r.body)?.['errors']
      if (!Array.isArray(errors)) return null
      const m = errors.map((x) => str(obj(x)?.['message'])).filter((x): x is string => !!x)
      return m.length ? m.join('; ').slice(0, 200) : null
    } catch {
      return null
    }
  }

  /**
   * Paczka stanów: pozycje sprawdzone na wejściu (identyfikator oferty, ilość 0–999999), jednostka oferty, potem
   * `PATCH /offers/stocks` po INPOST_BUY_PACZKA_STANOW ofert. Wynik per oferta:
   *   - komenda `SUCCESS` = zapisane; `PENDING` = przyjęte, wynik w `externalRef` do odczytu przez host;
   *     `FAILURE` = TRWALY pozycji z treścią błędu komendy;
   *   - 429 (albo wyczerpane okno limitu) = PRZEJSCIOWY z czasem ponowienia dla tej i wszystkich dalszych paczek
   *     (niczego więcej nie wysyłamy); paczki wysłane wcześniej zachowują swój wynik;
   *   - 401/403 = TRWALY (uwierzytelnienie), dalsze paczki bez wysyłania; tak samo odmowa adresu tokenu (odrzucony
   *     Client Secret: nie jest „brakiem odpowiedzi”, ponowienie nic nie da) i odmowa przy odczycie ofert przed
   *     zapisem: wtedy żaden PATCH nie wychodzi, a wynik niesie klasę uwierzytelnienia (alert konta w hoście);
   *   - 5xx, brak odpowiedzi, nieczytelna odpowiedź, brak oferty w odpowiedzi = PRZEJSCIOWY (stan bezwzględny:
   *     ponowienie bezpieczne);
   *   - 400/422 paczki z więcej niż jedną ofertą = podział na połowy (do pojedynczej oferty, najwyżej
   *     INPOST_BUY_DODATKOWE_ZAPISY dodatkowych żądań), więc TRWALY dostaje tylko oferta odrzucona; inne 4xx = TRWALY
   *     pozycji tej paczki; pozostałe paczki idą dalej;
   *   - oferta `CLOSED`/`REJECTED` w pamięci konta = TRWALY z `odstaw`, bez wysyłania (`jednostki`).
   */
  async pushStock(items: StockWriteItem[], reference: string): Promise<WriteOutcome> {
    if (!this.enabled) return { kind: 'TRWALY', reference, message: ZAPIS_WYLACZONY }
    if (!items.length) return { kind: 'OK', reference }
    const failed: FailedWriteItem[] = []
    const poprawne: StockWriteItem[] = []
    for (const it of items) {
      if (typeof it.offerExternalId === 'string' && ID_OFERTY_RE.test(it.offerExternalId) && Number.isInteger(it.qty) && it.qty >= 0 && it.qty <= INPOST_BUY_MAKS_STAN) poprawne.push(it)
      else failed.push({ offerExternalId: it.offerExternalId || '?', kind: 'TRWALY', message: `zła pozycja stanu (identyfikator oferty InPost Buy albo ilość spoza 0–${INPOST_BUY_MAKS_STAN})` })
    }
    const { gotowe, bledy, auth: odmowaOdczytu } = await this.jednostki(poprawne)
    failed.push(...bledy)
    const wToku: { offerId: string; hex: string }[] = []
    const odrzucone: { offerId: string; commandId: string | null }[] = []
    // klucze konta odrzucone już przy odczycie ofert: nic nie wysyłamy (kolejny token zostałby odrzucony tak samo)
    let stop: BladPozycji | null = odmowaOdczytu ? { kind: 'TRWALY', message: `stany InPost Buy: nie wysłano, ${odmowaOdczytu.blad.message}` } : null
    let auth = !!odmowaOdczytu
    // paczki po INPOST_BUY_PACZKA_STANOW; paczka odrzucona w całości (400/422) wraca na początek kolejki połówkami
    const kolejka: (typeof gotowe)[] = []
    for (let i = 0; i < gotowe.length; i += INPOST_BUY_PACZKA_STANOW) kolejka.push(gotowe.slice(i, i + INPOST_BUY_PACZKA_STANOW))
    let budzetPodzialu = INPOST_BUY_DODATKOWE_ZAPISY
    while (kolejka.length) {
      const part = kolejka.shift()!
      const blad = (f: BladPozycji) => failed.push(...part.map(({ it }) => ({ ...f, offerExternalId: it.offerExternalId })))
      if (stop) {
        blad(stop)
        continue
      }
      const what = `stany InPost Buy (${part.length} ofert)`
      let r: InpostBuyZapisWynik
      try {
        r = await this.writer.patch(
          '/offers/stocks',
          part.map(({ it, unit }) => ({ offerId: it.offerExternalId, stock: { quantity: it.qty, unit } })),
        )
      } catch (e) {
        if (!(e instanceof SourceError)) throw e
        // odmowa tokenu (4xx z adresu tokenu): klucze konta, nie brak odpowiedzi; dalsze paczki bez wysyłania
        if (e instanceof InpostBuyHttpError && e.odmowaTokenu) {
          auth = true
          stop = { kind: 'TRWALY', message: `${what}: ${e.message}` }
          blad(stop)
          continue
        }
        blad({ kind: 'PRZEJSCIOWY', message: `${what}: brak odpowiedzi InPost (ponowienie bezpieczne, stan bezwzględny)` })
        continue
      }
      const bladInpost = r.blad ? `, InPost: „${r.blad}”` : ''
      if (r.status === 429) {
        stop = { kind: 'PRZEJSCIOWY', message: `${what}: limit zapytań InPost (HTTP 429)${r.nieWyslano ? ', nic nie wysłano' : ''}`, ...(r.retryAfterMs ? { retryAfterMs: r.retryAfterMs } : {}) }
        blad(stop)
        continue
      }
      if (r.status === 401 || r.status === 403) {
        auth = true
        stop = { kind: 'TRWALY', message: `${what}: HTTP ${r.status} (token odrzucony albo brak zakresu api:offers:write)${bladInpost}` }
        blad(stop)
        continue
      }
      if (r.status >= 500) {
        blad({ kind: 'PRZEJSCIOWY', message: `${what}: HTTP ${r.status}${bladInpost}` })
        continue
      }
      if ((r.status === 400 || r.status === 422) && part.length > 1) {
        // walidacja odrzuca całą paczkę przez jedną ofertę: dzielimy, żeby pozostałe weszły, a TRWALY dostała tylko zła
        if (budzetPodzialu >= 2) {
          budzetPodzialu -= 2
          const h = Math.ceil(part.length / 2)
          kolejka.unshift(part.slice(0, h), part.slice(h))
          continue
        }
        blad({ kind: 'TRWALY', message: `${what}: HTTP ${r.status}${bladInpost} (paczka niepodzielona: limit dodatkowych zapisów)` })
        continue
      }
      if (r.status < 200 || r.status >= 300) {
        blad({ kind: 'TRWALY', message: `${what}: HTTP ${r.status}${bladInpost}` })
        continue
      }
      if (!Array.isArray(r.body)) {
        blad({ kind: 'PRZEJSCIOWY', message: `${what}: odpowiedź bez listy wyników (ponowienie bezpieczne)` })
        continue
      }
      // identyfikator oferty to UUID: porównanie bez wielkości liter (powiązanie mogło zapisać go wielkimi literami)
      const wyniki = new Map<string, { commandId: string | null; status: string | null }>()
      for (const raw of r.body as unknown[]) {
        const o = obj(raw)
        const id = str(o?.['offerId'])
        if (o && id) wyniki.set(id.toLowerCase(), { commandId: str(o['commandId']), status: str(o['status']) })
      }
      for (const { it } of part) {
        const w = wyniki.get(it.offerExternalId.toLowerCase())
        const hex = uuidNaHex(w?.commandId ?? null)
        if (!w) failed.push({ offerExternalId: it.offerExternalId, kind: 'PRZEJSCIOWY', message: 'InPost nie podał wyniku dla tej oferty (ponowienie bezpieczne)' })
        else if (w.status === 'SUCCESS') continue
        else if (w.status === 'FAILURE') odrzucone.push({ offerId: it.offerExternalId, commandId: w.commandId })
        else if (w.status === 'PENDING' && hex) wToku.push({ offerId: it.offerExternalId, hex })
        else failed.push({ offerExternalId: it.offerExternalId, kind: 'PRZEJSCIOWY', message: `nieznany wynik komendy InPost (${(w.status ?? '?').slice(0, 20)}): wynik przy ponowieniu` })
      }
    }
    for (const [k, o] of odrzucone.entries()) {
      const m = k < ODCZYTY_BLEDU_KOMENDY && o.commandId ? await this.bladKomendy(o.commandId) : null
      failed.push({ offerExternalId: o.offerId, kind: 'TRWALY', message: `InPost odrzucił stan oferty${m ? `: ${m}` : ''}` })
    }
    // komendy ponad limit jednego `externalRef`: wynik niepotwierdzony, więc ponowienie (bezpieczne: stan bezwzględny)
    // (najwyżej INPOST_BUY_MAKS_KOMEND_W_REF par i MAKS_DLUGOSC_REF znaków)
    const pary: string[] = []
    let dlugosc = INPOST_BUY_REF_KOMEND.length - 1
    for (const x of wToku) {
      const para = `${ofertaNaRef(x.offerId)}:${x.hex}`
      if (pary.length < INPOST_BUY_MAKS_KOMEND_W_REF && dlugosc + 1 + para.length <= MAKS_DLUGOSC_REF) {
        pary.push(para)
        dlugosc += 1 + para.length
      } else failed.push({ offerExternalId: x.offerId, kind: 'PRZEJSCIOWY', message: 'wynik zapisu niepotwierdzony (za dużo komend w jednej paczce): ponowienie' })
    }
    const externalRef = pary.length ? { externalRef: `${INPOST_BUY_REF_KOMEND}${pary.join('.')}` } : {}
    if (!failed.length) return { kind: 'OK', reference, ...externalRef }
    const kind = failed.map((f) => f.kind).reduce(gorszy)
    const retry = Math.max(0, ...failed.map((f) => f.retryAfterMs ?? 0))
    return {
      kind,
      reference,
      message: `${failed.length} z ${items.length} pozycji nieudanych: ${[...new Set(failed.map((f) => f.message))].slice(0, 3).join('; ')}`.slice(0, 1000),
      failedItems: failed,
      ...(retry ? { retryAfterMs: retry } : {}),
      ...(auth && failed.length === items.length ? { errorClass: 'UWIERZYTELNIENIE' as const } : {}),
      ...externalRef,
    }
  }

  /**
   * Wynik komend z `externalRef` (`GET /offers/commands/{id}`), tylko odczyt, bez wyłącznika zapisu. Najpierw OSTATNIA
   * komenda (kanał kończy je w kolejności przyjęcia): w toku = `W_TOKU` po jednym żądaniu. Potem pozostałe; pierwsza
   * w toku kończy odczyt. Komendy zakończone trafiają do pamięci konta i nie są czytane ponownie przy kolejnym
   * sprawdzeniu. Wszystkie zakończone = `GOTOWE` z liczbą przyjętych i odrzuconych; kody odrzuconych to oferty z par
   * `externalRef` (starszy zapis bez ofert = bez kodów).
   * 401/403 = wynik niedostępny (nie „odrzucone”: stany mogły wejść); 404 = `WYGASL` (kanał nie zna już komendy, bez
   * wstrzymania konta).
   *
   * Rachunek żądań na wiersz importu (do 30 komend): w toku 1 GET na sprawdzenie; po zakończeniu raz po 1 GET na
   * komendę, której pamięć konta jeszcze nie zna (pełny zapis ~1250 ofert = ok. 42 wiersze × 30 ≈ 1 260 GET jednorazowo,
   * nie przy każdym sprawdzeniu). Pamięć jest w procesie: po restarcie zakończone komendy czytane raz od nowa.
   */
  async getStockImportStatus(externalRef: string): Promise<StockImportStatus> {
    const pary = inpostBuyParyZRef(externalRef)
    const pamiec = this.session.stan.komendy
    const kolejnosc = [pary.length - 1, ...pary.keys()].filter((i, k) => k === 0 || i !== pary.length - 1)
    // wyniki tego odczytu osobno od pamięci konta (pamięć ma limit i może wypchnąć starszy wpis w trakcie)
    const wyniki = new Map<string, 'SUCCESS' | 'FAILURE'>()
    for (const i of kolejnosc) {
      const id = pary[i]!.komenda
      const znany = pamiec.get(id)
      if (znany) {
        wyniki.set(id, znany)
        continue
      }
      let r: { body: unknown }
      try {
        r = await this.api.get<unknown>(`/offers/commands/${id}`)
      } catch (e) {
        if (e instanceof InpostBuyHttpError && !e.retryable && (e.status === 401 || e.status === 403)) {
          return { state: 'NIEDOSTEPNY', powod: e.status === 401 ? 'KLUCZ' : 'BRAK_DOSTEPU', message: `InPost Buy: HTTP ${e.status} przy odczycie wyniku zapisu stanów` }
        }
        throw toAdapterError(e)
      }
      // 404: kanał nie zna już tej komendy (widoczne 24 h); dostęp konta w porządku, więc bez wstrzymania konta
      if (r.body === null) return { state: 'NIEDOSTEPNY', powod: 'WYGASL', message: 'InPost Buy nie zna już komendy zapisu stanów (komendy są widoczne 24 h): wynik nieznany, stany pójdą ponownie' }
      const status = str(obj(r.body)?.['status'])
      if (status !== 'SUCCESS' && status !== 'FAILURE') return { state: 'W_TOKU' } // PENDING i stan nieznany: host czyta dalej, do limitu czasu
      this.session.stan.zapamietajKomende(id, status)
      wyniki.set(id, status)
    }
    let przyjete = 0
    let odrzucone = 0
    const kody: string[] = []
    for (const p of pary) {
      if (wyniki.get(p.komenda) === 'SUCCESS') przyjete++
      else {
        odrzucone++
        if (p.oferta) kody.push(p.oferta)
      }
    }
    return { state: 'GOTOWE', przyjete, odrzucone, kodyOdrzuconych: [...new Set(kody)].slice(0, 20) }
  }
}

export const INPOST_BUY_ZAPIS_MANIFEST: AdapterManifest = {
  ...INPOST_BUY_MANIFEST,
  adapterKey: 'inpost.buy.zapis.v1',
  version: '0.2.0',
  displayName: 'InPost Buy (stany ofert za wyłącznikiem)',
  // `stock.import.status` = wynik komend zapisu stanów, czytany przez host po przyjęciu paczki
  capabilities: [...INPOST_BUY_MANIFEST.capabilities, 'stock.write', 'stock.import.status'],
  config: [
    ...CONFIG,
    { key: 'zapisWlaczony', type: 'boolean', required: false, description: 'wyłącznik: tak = Kompletor wysyła stany ofert do InPost Buy (stan 0 = oferta wyprzedana, stan dodatni ją przywraca); brak = nic nie wysyła' },
  ],
  readOnly: false,
}

export const INPOST_BUY_ZAPIS_DEFINITION: AdapterDefinition = { manifest: INPOST_BUY_ZAPIS_MANIFEST, create: (ctx) => new InpostBuyZapisAdapter(INPOST_BUY_ZAPIS_MANIFEST, ctx) }
