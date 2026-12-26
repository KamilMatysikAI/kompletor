// Allegro z zapisem ZA WYŁĄCZNIKIEM: stany ofert, status realizacji zamówienia i numer nadania.
// Klucz `allegro.zapis.v1` (host bierze go przez `kluczZZapisem` z `allegro.v1`); odczyt dziedziczony 1:1 z `allegro.v1`,
// ta sama para tokenów i ta sama rotacja. Zapis wymaga trzech niezależnych warunków: konto ma ten klucz, ma
// `zapisWlaczony: true` i host wywoła zapis (tryb PRACA danego rodzaju, lib/kanaly/zapis-host.ts). Bez wyłącznika każda
// metoda zapisu zwraca TRWALY i nie wysyła żadnego żądania.
//
// Allegro nie przyjmuje ilości 0 na aktywnej ofercie (INVALID_OFFER_QUANTITY). Przy ustawieniu konta
// `stanZerowy` = ZAKONCZ (domyślne) stan 0 kończy ofertę (`PUT /sale/offer-publication-commands/{commandId}`, END), a stan
// dodatni wznawia ofertę zakończoną przez Kompletor (ilość, potem ACTIVATE). Ten sam zakres co stany (`sale:offers:write`).
// Automatyczne wznawianie (pozycja z `wznawiajPoBrakuStanu`): ofertę zakończoną przez samo Allegro po sprzedaży ostatniej
// sztuki (`publication.endedBy` = EMPTY_STOCK) też wznawia przy stanie dodatnim. Lista ofert (`GET /sale/offers`, schemat
// OfferListingDtoV1Publication) nie podaje `endedBy`, więc dla zakończonych ofert z flagą adapter czyta szczegół oferty
// (`GET /sale/product-offers/{id}`, schemat Publication). Inny powód (USER, ADMIN, EXPIRATION…) albo brak `endedBy` = bez wznowienia.
// Źródło: developer.allegro.pl/swagger.yaml (changePublicationStatusUsingPUT) i poradnik „Jak zarządzać ofertami”.
//
// Stany: `PUT /sale/offer-quantity-change-commands/{commandId}` (stan bezwzględny FIXED). Jedna komenda = jedna wartość,
// więc paczka dzieli się na komendy po ilości (do 1000 ofert w komendzie). `commandId` jest deterministyczny z referencji
// hosta, ilości i numeru części: powtórka tej samej paczki nie zakłada drugiej komendy (Allegro odpowiada, że komenda
// istnieje, a adapter czyta jej wynik). Wynik komendy z `GET .../{commandId}` i `.../tasks`: oferty z błędem idą do
// `failedItems` (kontrakt), pozostałe są zapisane. Komenda jeszcze w toku po odpytywaniu = te oferty PRZEJSCIOWY.
//
// Status realizacji: świeży odczyt, potem `PUT /order/checkout-forms/{id}/fulfillment`; „już ustawione” = OK bez zapisu.
// Numer nadania: `POST /order/checkout-forms/{id}/shipments` dopiero po odczycie `GET .../shipments`: numer już w zamówieniu
// (także dopisany przez Wysyłam z Allegro) = OK bez drugiego wpisu. Brak odpowiedzi przy zapisie = świeży odczyt, nigdy
// ślepe ponowienie.
//
// Ceny (osobny wyłącznik `cenyWlaczone` obok `zapisWlaczony`): `PUT /sale/offer-price-change-commands/{commandId}`
// z `FIXED_PRICE` (cena „Kup teraz” w walucie oferty, rynek bazowy oferty), komendy po cenie, do 1000 ofert, commandId
// z referencji; wynik z `GET …/{commandId}` i `…/tasks` jak przy stanach. Źródło: developer.allegro.pl/swagger.yaml
// (priceModificationCommandUsingPUT, OfferPriceChangeCommand, PriceModificationFixedPrice), zakres sale:offers:write.
//
// Faktura w zamówieniu (osobny wyłącznik `fakturyDoKanaluWlaczone` obok `zapisWlaczony`): odczyt
// `GET /order/checkout-forms/{id}/invoices`, potem jedno żądanie `POST /order/{id}/billing-documents/files` (multipart:
// `file` = PDF do 3 MB, `invoiceNumber`). Faktura o tym numerze albo plik o tej nazwie już w zamówieniu = OK bez drugiego
// pliku. Brak odpowiedzi, 5xx i 409 = świeży odczyt rozstrzyga. Źródło: developer.allegro.pl/swagger.yaml
// (uploadOrderInvoiceFileWithMetadata, getOrderInvoicesDetails; dwuetapowe addOrderInvoicesMetadata i
// uploadOrderInvoiceFile są oznaczone jako wycofywane), zakresy `orders:write` i `orders:read`.
//
// Zakresy aplikacji (jedno źródło: lib/zrodla/allegro-zakresy.ts): „Stany ofert” (`sale:offers:write`),
// „Status i numer nadania” (`orders:write`). HTTP 403 = komunikat z nazwą funkcji do dodania w autoryzacji konta.
// Bez danych klientów: w wynikach, alertach i logach tylko numery formularzy, ofert, statusy i numery nadania.
import { deriveReference } from './rejestr'
import { ALLEGRO_API_URL, type AllegroResponse } from '../zrodla/allegro'
import { etykietaFunkcji } from '../zrodla/allegro-zakresy'
import { AllegroWriter, type AllegroWriteResult, kodyBledowAllegro, sciezkaBezId } from '../zrodla/allegro-zapis'
import { type FetchLike, ReadOnlyViolation, SourceError, Throttle } from '../zrodla/http'
import { ALLEGRO_MANIFEST, AllegroAccountError, AllegroAdapter, AllegroTokens } from './allegro'
import {
  AdapterError,
  type AdapterContext,
  type AdapterDefinition,
  type AdapterManifest,
  type ChannelBehavior,
  type FailedWriteItem,
  type FailureKind,
  type OpcjePaczkiStanow,
  type OrderMessageRequest,
  type OrderMessageResult,
  type OrderMessageSender,
  type OrderInvoiceFile,
  type OrderInvoiceWriter,
  type OrderStatusWriter,
  type PriceWriteItem,
  type PriceWriter,
  type ReferenceFinder,
  type ReferenceLookup,
  type RodzajZmianyPublikacji,
  type StatusWriteGuard,
  type StockWriteItem,
  type StockWriter,
  type TrackingInfo,
  type TrackingWriter,
  type WriteOutcome,
  type ZmianaPublikacji,
  POLE_WYSTAWIANIA_OFERT,
  WYSTAWIANIE_WYLACZONE,
  wystawianieOfertWlaczone,
  CENY_WYLACZONE,
  cenyWlaczone,
  FAKTURY_DO_KANALU_KLUCZ,
  FAKTURY_DO_KANALU_WYLACZONE,
  fakturyDoKanaluWlaczone,
  kwotaZGroszy,
  POLE_CEN,
  wynikPozycji,
  zlePozycjeCen,
} from './kontrakt'
import { konczyPrzyZerze, LIMIT_ZAKONCZEN_WYCZERPANY, POLE_LIMITU_WZNOWIEN, POLE_LIMITU_ZAKONCZEN, POLE_STANU_ZEROWEGO, POLE_WZNAWIANIA } from './stan-zerowy'
import { obiekt, obiektZJson, tekst } from '../pomocniki/json'

export const ALLEGRO_ZAPIS_KEY = 'allegro.zapis.v1'
export const ZAPIS_WYLACZONY = 'zapis wyłączony na tym koncie Allegro'
/** Nazwy funkcji z autoryzacji konta (FUNKCJE_ALLEGRO) do komunikatów o brakującym zakresie. */
export const FUNKCJA_STANY = etykietaFunkcji('zapisStanow')
export const FUNKCJA_ZAMOWIENIA = etykietaFunkcji('zapisZamowien')
export const FUNKCJA_WIADOMOSCI = etykietaFunkcji('wiadomosci')
/** Najdłuższa treść wiadomości w Centrum wiadomości Allegro (SPEC, NewMessage.text). */
export const MAKS_WIADOMOSCI_ALLEGRO = 2000
export const WIADOMOSCI_KLUCZ = 'wiadomosciWlaczone'
export const WIADOMOSCI_WYLACZONE = 'wiadomości do kupujących wyłączone na tym koncie Allegro (ustawienie konta „Wiadomości do kupujących z Kompletora”)'
export const wiadomosciWlaczone = (config: Readonly<Record<string, unknown>>) => config[WIADOMOSCI_KLUCZ] === true
const PONOW_AUTORYZACJE = 'połącz konto z Allegro ponownie z zaznaczoną funkcją'

/** Statusy realizacji Allegro, które Kompletor ustawia (RETURNED ustawia Allegro po zwrocie). */
export const ALLEGRO_FULFILLMENT_STATUSES = [
  { id: 'NEW', label: 'Nowe' },
  { id: 'PROCESSING', label: 'W realizacji' },
  { id: 'READY_FOR_SHIPMENT', label: 'Do wysłania' },
  { id: 'READY_FOR_PICKUP', label: 'Do odbioru' },
  { id: 'SENT', label: 'Wysłane' },
  { id: 'PICKED_UP', label: 'Odebrane' },
  { id: 'SUSPENDED', label: 'Wstrzymane' },
  { id: 'CANCELLED', label: 'Anulowane' },
] as const
const FULFILLMENT_IDS = new Set<string>(ALLEGRO_FULFILLMENT_STATUSES.map((s) => s.id))

export const ALLEGRO_BEHAVIOR: ChannelBehavior = {
  // Allegro zdejmuje stan oferty przy zakupie
  stockModel: 'self-decrementing',
  unpaidGuard: true,
  channelStatuses: ALLEGRO_FULFILLMENT_STATUSES,
  defaultStatusMap: {
    ZBIERANIE: 'PROCESSING',
    DO_WYSLANIA: 'READY_FOR_SHIPMENT',
    DO_ODBIORU: 'READY_FOR_PICKUP',
    WYSLANE: 'SENT',
    ODEBRANE: 'PICKED_UP',
    ANULOWANE: 'CANCELLED',
    ANULOWANE_NIEOPLACONE: 'CANCELLED',
  },
}

/**
 * Przewoźnik Kompletora → `carrierId` z listy Allegro (`GET /order/carriers`). ALLEGRO (Wysyłam z Allegro) nie ma
 * wpisu: numer takiej przesyłki dopisuje do zamówienia samo Allegro, adapter tylko to sprawdza.
 */
export const ALLEGRO_CARRIER_IDS: Readonly<Record<string, string>> = { PACZKOMATY: 'INPOST', INPOST_KURIER: 'INPOST', DPD: 'DPD', DPD_EMPIK: 'DPD' }

/** Id cennika dostaw, zwrotów i reklamacji w Allegro (UUID albo liczba). */
export const ID_WARUNKOW_RE = /^[0-9A-Za-z-]{1,64}$/

export const ALLEGRO_ZAPIS_MANIFEST: AdapterManifest = {
  ...ALLEGRO_MANIFEST,
  adapterKey: ALLEGRO_ZAPIS_KEY,
  version: '1.0.0',
  displayName: 'Allegro (REST, z zapisem stanów, statusów i numerów nadania za wyłącznikiem)',
  capabilities: ['orders.feed', 'orders.recipient', 'offers.read', 'returns.read', 'offers.prepare', 'stock.write', 'order.status.write', 'order.tracking.write', 'reference.find', 'offers.publish', 'order.message', 'price.write', 'order.invoice.write'],
  // ceny: komenda do 1000 ofert, najwyżej jedna naraz (limit Allegro 9000 zmian ofert na minutę)
  // wystawianie ofert z osobnym limitem (jedna oferta naraz), żeby masowe wystawienie nie zjadło limitu stanów;
  // wiadomości: Allegro przyjmuje 1 wiadomość na sekundę na użytkownika, więc kubełek bez zapasu na szczyt (pojemność 1)
  rateLimit: { ...ALLEGRO_MANIFEST.rateLimit, perCapability: { 'offers.publish': { requestsPerMinute: 60, maxConcurrent: 1 }, 'order.message': { requestsPerMinute: 60, maxConcurrent: 1, pojemnosc: 1 }, 'price.write': { requestsPerMinute: 6, maxConcurrent: 1 } } },
  config: [
    ...ALLEGRO_MANIFEST.config,
    { key: 'zapisWlaczony', type: 'boolean', required: false, description: 'wyłącznik: tak = Kompletor wysyła do Allegro stany ofert, status realizacji i numery nadania; brak = nic nie wysyła' },
    {
      key: 'kodyPrzewoznikow',
      type: 'json',
      required: false,
      description: 'własne kody przewoźników z listy Allegro jako JSON, np. {"DPD":"DPD","INPOST_KURIER":"INPOST"}; przewoźnik bez kodu idzie jako „inny” z nazwą',
      pattern: /^\{[\s\S]{0,1000}\}$/,
    },
    // wystawianie ofert (osobny wyłącznik) i warunki konta wymagane przez Allegro przy nowej ofercie
    POLE_WYSTAWIANIA_OFERT,
    POLE_CEN,
    // stan 0 = zakończenie oferty (Allegro nie przyjmuje ilości 0 na aktywnej ofercie), dobowy bezpiecznik
    POLE_STANU_ZEROWEGO,
    POLE_LIMITU_ZAKONCZEN,
    // oferta zakończona przez Allegro po sprzedaży ostatniej sztuki (endedBy EMPTY_STOCK) wraca przy stanie dodatnim
    POLE_WZNAWIANIA,
    POLE_LIMITU_WZNOWIEN,
    {
      key: WIADOMOSCI_KLUCZ,
      type: 'boolean',
      required: false,
      description: 'wyłącznik „Wiadomości do kupujących z Kompletora”: tak = z karty zamówienia można napisać do kupującego w Centrum wiadomości Allegro (wymaga włączonego zapisu i funkcji „Wiadomości do kupujących” w połączeniu z Allegro); brak = nic nie wysyła',
    },
    {
      key: FAKTURY_DO_KANALU_KLUCZ,
      type: 'boolean',
      required: false,
      description:
        'wyłącznik „Wgrywaj faktury do zamówień”: tak = PDF faktury wystawionej w Kompletorze trafia do zamówienia w Allegro, kupujący widzi go w szczegółach zakupu (tylko zamówienia, w których kupujący zaznaczył fakturę; wymaga włączonego zapisu i funkcji „Status i numer nadania” w połączeniu z Allegro). Konto w podglądzie nic nie wysyła: na karcie zamówienia widać tylko, która faktura poszłaby do Allegro. Brak albo nie = nic nie wysyła',
    },
    { key: 'cennikDostawId', type: 'string', required: false, description: 'cennik dostaw z konta Allegro (Moje Allegro → Sprzedaż → Cenniki dostawy), wymagany przy wystawianiu ofert', pattern: ID_WARUNKOW_RE },
    { key: 'zwrotyId', type: 'string', required: false, description: 'warunki zwrotów z konta Allegro (Warunki oferty → Zwroty)', pattern: ID_WARUNKOW_RE },
    { key: 'reklamacjeId', type: 'string', required: false, description: 'warunki reklamacji z konta Allegro (Warunki oferty → Reklamacje)', pattern: ID_WARUNKOW_RE },
  ],
  readOnly: false,
  channelBehavior: ALLEGRO_BEHAVIOR,
}

/** Id formularza: w Allegro UUID; bezpieczny znakowo identyfikator dopuszczony (atrapy, sandbox). */
const FORM_RE = /^[A-Za-z0-9-]{1,64}$/
const OFFER_RE = /^\d{1,20}$/
const TRACKING_RE = /^[A-Za-z0-9-]{4,64}$/
/** Największy PDF faktury, który Allegro przyjmuje (SPEC: „Max file size is 3MB”; liczone w dół, 3 000 000 B). */
export const MAKS_PDF_FAKTURY_ALLEGRO = 3_000_000
/** Nazwa pliku faktury w zamówieniu: tylko znaki bezpieczne w nagłówku części formularza. */
const NAZWA_PLIKU_FAKTURY_RE = /^[A-Za-z0-9._-]{1,100}\.pdf$/
/** Numer faktury: 1–100 znaków bez znaków sterujących (Allegro odrzuca „za długi” numer 422 bez podanego limitu). */
const NUMER_FAKTURY_RE = /^[^\u0000-\u001f\u007f]{1,100}$/
const normNumeru = (n: string) => n.replace(/\s+/g, ' ').trim().toUpperCase()
/** Faktura zamówienia w Allegro (odczyt `GET /order/checkout-forms/{id}/invoices`), bez danych nabywcy. */
interface FakturaWAllegro {
  id: string
  numer: string | null
  plik: string | null
  /** wpis ma plik (obiekt `file` w odpowiedzi); false = sam wpis faktury, kupujący nie ma PDF-a */
  maPlik: boolean
  /** wynik skanu antywirusowego pliku: WAITING, ACCEPTED, REJECTED; null = brak pliku albo pola */
  skan: string | null
}
/** Ofert w jednej komendzie stanów (limit Allegro). */
export const OFFERS_PER_COMMAND = 1000
/** Odpytań wyniku komendy stanów po jej wysłaniu (domyślnie co 2 s, `ctx.http.pollDelayMs`). */
export const STOCK_POLLS = 4
const QUANTITY_PATH = '/sale/offer-quantity-change-commands'
/** komendy cen ofert (FIXED_PRICE), ten sam zakres co stany. */
const PRICE_PATH = '/sale/offer-price-change-commands'
/** Najwięcej komend cen w jednym wywołaniu `pushPrices` (każda różna cena to osobna komenda i osobne żądania). */
export const MAKS_KOMEND_CEN = 100
/** komendy publikacji ofert (END / ACTIVATE), ten sam zakres co stany (`allegro:api:sale:offers:write`). */
const PUBLICATION_PATH = '/sale/offer-publication-commands'
/** Numerów ofert w jednym odczycie statusu publikacji (`GET /sale/offers?offer.id=…`): adres zapytania musi zmieścić się w limicie 500 znaków klienta HTTP. */
export const STATUS_IDS_PER_QUERY = 15
/** Odstęp między naszym zakończeniem a `endedAt` z Allegro, po którym uznajemy, że ofertę zakończył później ktoś inny. */
export const ZAKONCZENIE_TOLERANCJA_MS = 10 * 60_000
export { LIMIT_ZAKONCZEN_WYCZERPANY }
/** Kod błędu zadania komendy stanów, gdy numeru oferty nie ma na koncie (np. `… (OFFER_NOT_FOUND)`). */
export const OFFER_NOT_FOUND_RE = /\bOFFER_NOT_FOUND\b/
export const OFERTY_NIE_MA =
  'Allegro: tej oferty nie ma na koncie (OFFER_NOT_FOUND). Jeśli produkt ma inną ofertę, powiąż ją na karcie produktu; jeśli nie, odłącz to powiązanie (karta produktu, „Odłącz”), a stan przestanie tu wracać'

/** `publication.endedBy`: Allegro zakończyło ofertę, bo sprzedało ostatnią sztukę (jedyny powód automatycznego wznowienia). */
export const ENDED_BY_BRAK_STANU = 'EMPTY_STOCK'
/**
 * Najwięcej odczytów szczegółu oferty (kto zakończył) w jednej paczce. Żądania idą po kolei w jednym zapisie, którego
 * limit tempa konta nie rozbija, więc reszta ofert wraca w następnym przebiegu (wynik przejściowy).
 */
export const ODCZYTY_SZCZEGOLU_LIMIT = 100
export const WZNOWIENIE_PO_ODCZYCIE_ZAMOWIEN =
  'liczba sztuk zapisana; ofertę zakończoną przez Allegro z braku stanu wznowię dopiero po odczycie zamówień, który zaczął się po jej zakończeniu (ponowienie)'

/**
 * Odczyt zamówień konta zaczął się po zakończeniu oferty: zamówienie, które ją zakończyło, jest już policzone w stanie.
 * Brak którejś daty = nie wiadomo = false (bez wznowienia).
 */
export function odczytPoZakonczeniu(endedAt: string | null, odczytAt: string | undefined): boolean {
  if (!endedAt || !odczytAt) return false
  const e = Date.parse(endedAt)
  const o = Date.parse(odczytAt)
  return Number.isFinite(e) && Number.isFinite(o) && o > e
}

/** Ta sama chwila zakończenia (zapamiętany werdykt dotyczy tego samego zakończenia oferty). */
function toSamoZakonczenie(endedAt: string | null, zapamietane: string | undefined): boolean {
  if (!endedAt || !zapamietane) return false
  const a = Date.parse(endedAt)
  return Number.isFinite(a) && a === Date.parse(zapamietane)
}

/** Rodzaj błędu odczytu (status, szczegół oferty) i czas ponowienia z 429. */
function bladOdczytu(e: unknown): { kind: FailureKind; message: string; retryAfterMs?: number } {
  const kind: FailureKind = (e instanceof AdapterError && e.kind === 'TRWALY') || e instanceof AllegroAccountError ? 'TRWALY' : 'PRZEJSCIOWY'
  const ra = e instanceof AdapterError && e.retryAfterMs ? { retryAfterMs: e.retryAfterMs } : {}
  return { kind, message: e instanceof Error ? e.message : String(e), ...ra }
}

interface StanPublikacji {
  status: string
  endedAt: string | null
  /** kto zakończył ofertę (`publication.endedBy`); null = źródło nie podało */
  endedBy: string | null
}

/** Oferta zakończona wyraźnie później niż nasze zakończenie (ktoś ją wznowił i zakończył sam) = nie wznawiamy. */
export function zakonczonaPozniej(endedAt: string | null, naszeAt: string | undefined): boolean {
  if (!endedAt || !naszeAt) return false
  const a = Date.parse(endedAt)
  const b = Date.parse(naszeAt)
  return Number.isFinite(a) && Number.isFinite(b) && a > b + ZAKONCZENIE_TOLERANCJA_MS
}
const CARRIER_NAME: Record<string, string> = { PACZKOMATY: 'InPost', INPOST_KURIER: 'InPost', DPD: 'DPD', DPD_EMPIK: 'DPD', ALLEGRO: 'Allegro', OSOBISTY: 'Odbiór osobisty' }

const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : typeof v === 'string' && v.trim() && Number.isFinite(Number(v)) ? Number(v) : null)
export const sleep = (ms: number) => (ms > 0 ? new Promise<void>((r) => setTimeout(r, ms)) : Promise.resolve())
const codes = (r: AllegroWriteResult) => {
  const c = kodyBledowAllegro(r.body)
  return c.length ? ` (${c.join(', ')})` : ''
}

/** Kody przewoźników z konfiguracji (obiekt albo dawny tekst JSON); zły JSON = brak własnych kodów. */
export function kodyPrzewoznikowAllegro(raw: unknown): Record<string, string> {
  const out: Record<string, string> = {}
  for (const [k, c] of Object.entries(obiektZJson(raw) ?? {})) if (typeof c === 'string' && /^[A-Z0-9_]{1,40}$/.test(c)) out[k] = c
  return out
}

/** Wynik zapisu z HTTP: 429 i 5xx PRZEJSCIOWY (adapter wcześniej sprawdził, czy powtórka jest bezpieczna), reszta TRWALY. */
export function allegroWriteFailure(r: AllegroWriteResult, reference: string, what: string, funkcja: string): WriteOutcome {
  if (r.status === 429) return { kind: 'PRZEJSCIOWY', reference, message: `${what}: HTTP 429 (limit zapytań)`, ...(r.retryAfterMs ? { retryAfterMs: r.retryAfterMs } : {}) }
  if (r.status >= 500) return { kind: 'PRZEJSCIOWY', reference, message: `${what}: HTTP ${r.status}${codes(r)}` }
  if (r.status === 401) return { kind: 'TRWALY', reference, message: `${what}: HTTP 401 także po odświeżeniu tokena — ${PONOW_AUTORYZACJE}` }
  if (r.status === 403) return { kind: 'TRWALY', reference, message: `${what}: HTTP 403 — konto nie ma zgody na funkcję „${funkcja}”: ${PONOW_AUTORYZACJE}` }
  return { kind: 'TRWALY', reference, message: `${what}: HTTP ${r.status}${codes(r)}` }
}

/**
 * Zapis z tokenem konta: 401 → jedno odświeżenie i jedna powtórka (401 = Allegro nie przyjęło żądania, powtórka
 * bezpieczna). Brak odpowiedzi = SourceError do wołającego.
 */
export async function writeWithToken(
  writer: AllegroWriter,
  tokens: AllegroTokens,
  method: 'GET' | 'PUT' | 'POST',
  path: string,
  body: unknown,
  o: { binary?: boolean; query?: Record<string, string>; timeoutMs?: number } = {},
): Promise<AllegroWriteResult> {
  const { token, refreshed } = await tokens.current()
  const r = await writer.send(method, path, body, token, o)
  if (r.status === 401 && !refreshed) return writer.send(method, path, body, await tokens.afterUnauthorized(token), o)
  return r
}

/** Błąd konta (token, ponowna autoryzacja) albo odczytu jako wynik zapisu; inne wyjątki dalej do `executeWrite`. */
export function asOutcome(e: unknown, reference: string, what: string): WriteOutcome {
  if (e instanceof AllegroAccountError) return { kind: 'TRWALY', reference, message: `${what}: ${e.message}` }
  if (e instanceof AdapterError) return { kind: e.kind, reference, message: `${what}: ${e.message}`, ...(e.retryAfterMs ? { retryAfterMs: e.retryAfterMs } : {}) }
  if (e instanceof SourceError) return { kind: 'PRZEJSCIOWY', reference, message: `${what}: ${e.message}` }
  throw e
}

const worse = (a: FailureKind, b: FailureKind): FailureKind => (a === 'TRWALY' || b === 'TRWALY' ? 'TRWALY' : a === 'NIEJEDNOZNACZNY' || b === 'NIEJEDNOZNACZNY' ? 'NIEJEDNOZNACZNY' : 'PRZEJSCIOWY')

interface StockCommand {
  commandId: string
  qty: number
  offers: string[]
}

/**
 * tożsamość próby pozycji w identyfikatorze komendy: numer oferty, chwila wyliczenia joba (`probaAt`, stała w ponowieniach
 * tej samej próby, nowa przy każdej nowej zmianie stanu) i chwila zlecenia „Wznów teraz”. Ta sama treść wysłana drugi raz
 * po czasie (np. stan 0, uzupełnienie, znowu 0) dostaje więc NOWĄ komendę, a nie wynik starej.
 */
export function solPozycji(it: Pick<StockWriteItem, 'offerExternalId' | 'probaAt' | 'wznowRecznieAt'>): string {
  return `${it.offerExternalId}@${it.probaAt ?? ''}@${it.wznowRecznieAt ?? ''}`
}

/**
 * Paczka stanów → komendy: po ilości, oferty posortowane, do 1000 w komendzie; `commandId` z referencji, ilości, numeru
 * części i tożsamości prób ofert tej części (deterministyczny w ponowieniach tej samej próby, nowy dla nowej próby).
 */
export function stockCommands(items: readonly StockWriteItem[], reference: string): StockCommand[] {
  const byQty = new Map<number, Set<string>>()
  const sol = new Map<string, string>()
  for (const it of items) {
    if (!sol.has(it.offerExternalId)) sol.set(it.offerExternalId, solPozycji(it))
    const s = byQty.get(it.qty) ?? new Set<string>()
    s.add(it.offerExternalId)
    byQty.set(it.qty, s)
  }
  const out: StockCommand[] = []
  for (const qty of [...byQty.keys()].sort((a, b) => a - b)) {
    const offers = [...byQty.get(qty)!].sort()
    for (let i = 0; i * OFFERS_PER_COMMAND < offers.length; i++) {
      const czesc = offers.slice(i * OFFERS_PER_COMMAND, (i + 1) * OFFERS_PER_COMMAND)
      out.push({ commandId: deriveReference([reference, 'allegro-stany', qty, i, ...czesc.map((id) => sol.get(id)!)]), qty, offers: czesc })
    }
  }
  return out
}

interface PriceCommand {
  commandId: string
  gr: number
  currency: string
  offers: string[]
}

/** Ceny → komendy: po cenie i walucie, oferty posortowane, do 1000 w komendzie; `commandId` z referencji (deterministyczny). */
export function priceCommands(items: readonly PriceWriteItem[], reference: string): PriceCommand[] {
  const by = new Map<string, Set<string>>()
  for (const it of items) {
    const k = `${it.currency}|${it.priceGrossGr}`
    const s = by.get(k) ?? new Set<string>()
    s.add(it.offerExternalId)
    by.set(k, s)
  }
  const out: PriceCommand[] = []
  for (const k of [...by.keys()].sort()) {
    const [currency, gr] = k.split('|') as [string, string]
    const offers = [...by.get(k)!].sort()
    for (let i = 0; i * OFFERS_PER_COMMAND < offers.length; i++)
      out.push({ commandId: deriveReference([reference, 'allegro-ceny', currency, Number(gr), i]), gr: Number(gr), currency, offers: offers.slice(i * OFFERS_PER_COMMAND, (i + 1) * OFFERS_PER_COMMAND) })
  }
  return out
}

/** `seen` = oferty z zadań komendy (tylko przy odczycie z `zadania: true`). */
type CommandState = { kind: 'DONE'; failed: Map<string, string>; seen?: Set<string> } | { kind: 'PENDING' } | { kind: 'MISSING' }

export class AllegroZapisAdapter extends AllegroAdapter implements StockWriter, PriceWriter, OrderStatusWriter, TrackingWriter, ReferenceFinder, OrderMessageSender, OrderInvoiceWriter {
  private writerInstance: AllegroWriter | null = null
  /** Komendy stanów wysłane pod referencją (odszukanie po referencji tego samego przebiegu). */
  // pamięć jednego przebiegu (instancji adaptera). Wyjątek poza adapterem (`executeWrite` →
  // NIEJEDNOZNACZNY) w kolejnym przebiegu trafia na nową instancję, która tej referencji nie zna: odszukanie rzuca
  // NIEJEDNOZNACZNY i sprawa idzie do człowieka („Wypchnij teraz”). Świadomie bez odtwarzania commandId z treści paczki.
  private readonly sent = new Map<string, { commandId: string; offers: number }[]>()

  constructor(ctx: AdapterContext, manifest: AdapterManifest = ALLEGRO_ZAPIS_MANIFEST) {
    super(ctx, manifest)
  }

  private get enabled(): boolean {
    return this.ctx.config['zapisWlaczony'] === true
  }

  private get pollDelayMs(): number {
    return this.ctx.http?.pollDelayMs ?? 2_000
  }

  /** Tworzony dopiero przy pierwszym zapisie i tylko przy włączonym wyłączniku. */
  private get writer(): AllegroWriter {
    this.writerInstance ??= new AllegroWriter(String(this.ctx.config['apiUrl'] ?? ALLEGRO_API_URL), String(this.ctx.config['userAgent']), this.ctx.fetch as FetchLike, new Throttle(this.ctx.http?.minIntervalMs ?? 100))
    return this.writerInstance
  }

  private off(reference: string): WriteOutcome {
    return { kind: 'TRWALY', reference, message: ZAPIS_WYLACZONY }
  }

  private write(method: 'GET' | 'PUT' | 'POST', path: string, body: unknown, query?: Record<string, string>): Promise<AllegroWriteResult> {
    return writeWithToken(this.writer, this.tokens, method, path, body, query ? { query } : {})
  }

  // ─── Wystawianie ofert ─────────────────────────────────────────

  /**
   * Jedno żądanie `POST /sale/product-offers` (transport `wyslij` dla lib/oferty/wystawianie.ts). Tylko przy włączonym
   * `wystawianieOfertWlaczone` (niezależnie od `zapisWlaczony`); bez niego wyjątek przed jakimkolwiek żądaniem.
   * Brak odpowiedzi = wyjątek (wołający traktuje to jak NIEJEDNOZNACZNY).
   */
  async zapisOfert(metoda: 'POST', sciezka: string, cialo: unknown, query?: Record<string, string>): Promise<{ status: number; body: Record<string, unknown> | null }> {
    if (!wystawianieOfertWlaczone(this.ctx.config)) throw new ReadOnlyViolation(WYSTAWIANIE_WYLACZONE)
    if (metoda !== 'POST' || sciezka !== '/sale/product-offers' || (query && Object.keys(query).length)) throw new ReadOnlyViolation('Allegro: wystawianie tylko przez POST /sale/product-offers')
    const r = await this.write('POST', sciezka, cialo)
    return { status: r.status, body: r.body }
  }

  // ─── Stany ───────────────────────────────────────────────────────────────

  /**
   * Paczka stanów. Przy ustawieniu konta „przy stanie 0: zakończ ofertę” (domyślne) oferty ze stanem 0 i oferty
   * zakończone wcześniej przez Kompletor najpierw dostają odczyt statusu publikacji (`GET /sale/offers?offer.id=…`):
   *   - stan 0 na aktywnej ofercie → komenda publikacji END (Allegro nie przyjmuje ilości 0 na aktywnej ofercie);
   *   - stan 0 na ofercie nieaktywnej → bez zapisu, OK;
   *   - stan dodatni na ofercie zakończonej przez Kompletor → komenda ilości, potem ACTIVATE (Allegro: zakończoną ofertę
   *     z zerowym stanem najpierw trzeba uzupełnić, dopiero potem aktywować);
   *   - stan dodatni na ofercie zakończonej później przez kogoś innego → bez zapisu i bez wznowienia, OK z wpisem.
   * Automatyczne wznawianie (`wznawiajPoBrakuStanu`, niezależnie od ustawienia stanu 0): oferta ze stanem dodatnim też
   * dostaje odczyt statusu; zakończona (ENDED) przez Allegro z braku stanu (`endedBy` = EMPTY_STOCK) → ilość, potem
   * ACTIVATE (WZNOWIONA_AUTO); zakończona z innego powodu → ilość bez wznowienia (ZAKONCZONA_POZA); kanał nie podał, kto
   * zakończył → ilość bez wznowienia (ZAKONCZONA_NIEZNANE). Szkic (INACTIVE) i oferta aktywna: sama ilość.
   * Osłony wznawiania (każda daje samą ilość, bez wznowienia):
   *   - wznowienie tylko po odczycie zamówień, który zaczął się po zakończeniu oferty (`odczytZamowienAt` > `endedAt`):
   *     inaczej zamówienie, które ofertę zakończyło, nie jest jeszcze w stanie; wynik przejściowy, wznowienie przy ponowieniu;
   *   - nieodczytana lista ofert: pozycja sprawdzana tylko z powodu flagi idzie komendą ilości, wynik przejściowy;
   *   - odczyt szczegółu: najwyżej ODCZYTY_SZCZEGOLU_LIMIT na paczkę, seria przerwana po pierwszym błędzie przejściowym
   *     (429, 5xx) albo błędzie konta; pominięte i nieudane = wynik przejściowy; werdykt „nie wznawiać” zapamiętany przy
   *     tym samym `endedAt` (`bezWznowieniaEndedAt`) = bez odczytu;
   *   - dobowy limit wznowień konta (`opcje.wznowienZostalo`): ponad limit WZNOWIENIE_LIMIT.
   * „Wznów teraz” (`wznowRecznie`, zlecenie z ekranu konta): zakończona oferta ze stanem dodatnim → ilość, potem ACTIVATE
   * (WZNOWIONA_RECZNIE), bez względu na to, kto ją zakończył, bez odczytu szczegółu i poza dobowym limitem automatycznych
   * wznowień (ręczne mają własny limit przy zleceniu); oferta aktywna, szkic, brak na liście albo stan 0 →
   * WZNOWIENIE_RECZNE_ZBEDNE i zwykła droga pozycji.
   * Reszta ofert idzie komendą ilości jak dawniej. Odmowa Allegro przy END/ACTIVATE = TRWALY z treścią i `odstaw`.
   */
  async pushStock(items: StockWriteItem[], reference: string, opcje: OpcjePaczkiStanow = {}): Promise<WriteOutcome> {
    if (!this.enabled) return this.off(reference)
    if (!items.length) return { kind: 'OK', reference }
    const bad = items.filter((it) => !OFFER_RE.test(it.offerExternalId) || !Number.isInteger(it.qty) || it.qty < 0)
    const good = items.filter((it) => !bad.includes(it))
    const failed: FailedWriteItem[] = bad.map((b) => ({ offerExternalId: b.offerExternalId, kind: 'TRWALY', message: 'zła pozycja stanu (numer oferty Allegro albo ilość)' }))
    const publikacja: ZmianaPublikacji[] = []
    let doIlosci: StockWriteItem[] = good
    const doZakonczenia: StockWriteItem[] = []
    const doWznowienia: StockWriteItem[] = []
    const doAutoWznowienia: StockWriteItem[] = []
    // „Wznów teraz”: zakończona oferta ze stanem dodatnim, niezależnie od tego, kto ją zakończył
    const doRecznego: StockWriteItem[] = []
    // chwila zakończenia oferty z odczytu statusu: część identyfikatora komendy ACTIVATE (nowe zakończenie = nowa komenda)
    const endedAtOf = new Map<string, string>()
    // „Wznów teraz” przy stanie 0: bez wznowienia (Allegro nie aktywuje oferty bez przedmiotów), zlecenie do skasowania
    for (const it of good) if (it.wznowRecznie && it.qty === 0) publikacja.push({ offerExternalId: it.offerExternalId, zmiana: 'WZNOWIENIE_RECZNE_ZBEDNE' })
    // sama ilość teraz, wznowienie przy ponowieniu: błąd pozycji (zwykle przejściowy) dopisany po komendzie ilości, tylko
    // gdy ilość przeszła (nieudana ilość ma już własny błąd)
    const poIlosci = new Map<string, FailedWriteItem>()
    const odloz = (it: StockWriteItem, b: { kind: FailureKind; message: string; retryAfterMs?: number }) =>
      poIlosci.set(it.offerExternalId, { offerExternalId: it.offerExternalId, kind: b.kind, message: b.message.slice(0, 300), ...(b.retryAfterMs ? { retryAfterMs: b.retryAfterMs } : {}), ...(b.kind === 'PRZEJSCIOWY' ? { odlozone: true } : {}) })
    const konczy = konczyPrzyZerze(this.ctx.config)
    // znacznik „zakończona przez nas” liczy się tylko na koncie, które przy stanie 0 kończy oferty (jak dawniej)
    const nasza = (it: StockWriteItem) => konczy && !!it.zakonczonaPrzezNasAt
    // pozycja, której bez statusu nie da się zapisać (stan 0 albo znacznik); pozostałe sprawdzane są tylko z powodu flagi
    const wymagaStatusu = (it: StockWriteItem) => konczy && (it.qty === 0 || nasza(it))
    const reczne = (it: StockWriteItem) => it.qty > 0 && !!it.wznowRecznie
    const sprawdz = good.filter((it) => wymagaStatusu(it) || (it.qty > 0 && !!it.wznawiajPoBrakuStanu) || reczne(it))
    if (sprawdz.length) {
      doIlosci = good.filter((it) => !sprawdz.includes(it))
      let stany: Map<string, StanPublikacji> | null = null
      try {
        stany = await this.stanyPublikacji(sprawdz.map((it) => it.offerExternalId))
      } catch (e) {
        const b = bladOdczytu(e)
        for (const it of sprawdz) {
          if (wymagaStatusu(it)) failed.push({ offerExternalId: it.offerExternalId, kind: b.kind, message: `status oferty Allegro nieodczytany: ${b.message}`.slice(0, 300), ...(b.retryAfterMs ? { retryAfterMs: b.retryAfterMs } : {}) })
          else {
            // sama flaga wznawiania: ilość jak przed wznawianiem (błąd odczytu nie wstrzymuje stanów), wznowienie przy ponowieniu
            doIlosci.push(it)
            odloz(it, { ...b, message: `liczba sztuk zapisana, status oferty Allegro nieodczytany (wznowienie przy ponowieniu): ${b.message}` })
          }
        }
      }
      // kto zakończył: tylko oferty ENDED z flagą wznawiania, których nie wznawiamy jako własnych, i bez endedBy z listy
      const zapamietane = new Set<string>()
      if (stany) for (const [id, s] of stany) if (s.endedAt) endedAtOf.set(id, s.endedAt)
      if (stany) {
        const doSzczegolu: StockWriteItem[] = []
        for (const it of sprawdz) {
          const s = stany.get(it.offerExternalId)
          // „Wznów teraz” nie pyta, kto zakończył (wznawia każdą zakończoną)
          if (reczne(it) || !(it.qty > 0 && !!it.wznawiajPoBrakuStanu && s?.status === 'ENDED' && s.endedBy === null && !(nasza(it) && !zakonczonaPozniej(s.endedAt, it.zakonczonaPrzezNasAt)))) continue
          // werdykt „nie wznawiać” dla tego samego zakończenia już jest (i jest w dzienniku): bez pytania Allegro
          if (toSamoZakonczenie(s.endedAt, it.bezWznowieniaEndedAt)) zapamietane.add(it.offerExternalId)
          else doSzczegolu.push(it)
        }
        let przerwane: { kind: FailureKind; message: string; retryAfterMs?: number } | null = null
        let odczyty = 0
        for (const it of doSzczegolu) {
          if (przerwane) {
            odloz(it, { ...przerwane, message: `nie wiadomo, kto zakończył ofertę Allegro (odczyty przerwane po błędzie, ponowienie): ${przerwane.message}` })
            continue
          }
          if (odczyty >= ODCZYTY_SZCZEGOLU_LIMIT) {
            odloz(it, { kind: 'PRZEJSCIOWY', message: `nie wiadomo, kto zakończył ofertę Allegro (najwyżej ${ODCZYTY_SZCZEGOLU_LIMIT} odczytów w jednym przebiegu, reszta w następnym)` })
            continue
          }
          odczyty++
          try {
            stany.get(it.offerExternalId)!.endedBy = await this.ktoZakonczyl(it.offerExternalId)
          } catch (e) {
            // bez wiedzy, kto zakończył, nie wznawiamy; ilość jak dawniej (oferta zakończona, ilość nie sprzedaje), ponowienie
            const b = bladOdczytu(e)
            odloz(it, { ...b, message: `nie wiadomo, kto zakończył ofertę Allegro (odczyt nieudany): ${b.message}` })
            // 429, 5xx albo błąd konta: kolejne odczyty skończyłyby się tak samo, więc reszta paczki bez pytania
            if (b.kind === 'PRZEJSCIOWY' || e instanceof AllegroAccountError) przerwane = b
          }
        }
      }
      if (stany)
        for (const it of sprawdz) {
          if (poIlosci.has(it.offerExternalId)) {
            // oferta bez znacznika dostaje ilość jak dawniej; ze znacznikiem i zakończona później bez zapisu (jak ZAKONCZONA_POZA)
            if (!nasza(it)) doIlosci.push(it)
            continue
          }
          const s = stany.get(it.offerExternalId)
          // oferty nie ma na liście konta: zapis ilości jak dawniej (Allegro odpowie w wyniku komendy)
          if (!s) {
            if (reczne(it)) publikacja.push({ offerExternalId: it.offerExternalId, zmiana: 'WZNOWIENIE_RECZNE_ZBEDNE' })
            doIlosci.push(it)
            continue
          }
          if (reczne(it)) {
            // „Wznów teraz”: zakończona = ilość, potem ACTIVATE, niezależnie od powodu zakończenia i znacznika; inna (aktywna,
            // szkic) = zlecenie zbędne, a pozycja idzie dalej zwykłą drogą (szkicu nie publikujemy nigdy)
            if (s.status === 'ENDED') {
              // ta sama osłona co przy automatycznym: zamówienie, które ofertę zakończyło, musi być już w stanie; bez chwili
              // zakończenia z listy wystarczy dowolny udany odczyt zamówień (bez żadnego = czekamy, jak automat)
              if (s.endedAt ? odczytPoZakonczeniu(s.endedAt, it.odczytZamowienAt) : !!it.odczytZamowienAt) doRecznego.push(it)
              else {
                if (!nasza(it)) doIlosci.push(it)
                odloz(it, { kind: 'PRZEJSCIOWY', message: WZNOWIENIE_PO_ODCZYCIE_ZAMOWIEN })
              }
              continue
            }
            publikacja.push({ offerExternalId: it.offerExternalId, zmiana: 'WZNOWIENIE_RECZNE_ZBEDNE' })
          }
          const aktywna = s.status === 'ACTIVE' || s.status === 'ACTIVATING'
          if (it.qty === 0) {
            if (!aktywna) publikacja.push({ offerExternalId: it.offerExternalId, zmiana: 'JUZ_ZAKONCZONA' })
            else if (it.bezKonczenia) failed.push({ offerExternalId: it.offerExternalId, kind: 'TRWALY', message: LIMIT_ZAKONCZEN_WYCZERPANY, odstaw: true })
            else doZakonczenia.push(it)
            continue
          }
          if (s.status !== 'ENDED') {
            // znacznik „zakończona przez nas”, a oferta znowu aktywna (albo szkic): wznowił ją ktoś inny, zwykły zapis ilości;
            // bez znacznika (sama flaga wznawiania): oferta aktywna albo szkic, sama ilość, szkicu nie publikujemy nigdy
            if (nasza(it)) publikacja.push({ offerExternalId: it.offerExternalId, zmiana: 'AKTYWNA' })
            doIlosci.push(it)
          } else if (nasza(it) && !zakonczonaPozniej(s.endedAt, it.zakonczonaPrzezNasAt)) doWznowienia.push(it)
          else if (it.wznawiajPoBrakuStanu) {
            // oferta bez znacznika dostaje ilość jak dawniej (Allegro przyjmuje ilość na zakończonej ofercie)
            if (zapamietane.has(it.offerExternalId)) {
              // werdykt „nie wznawiać” dla tego zakończenia zapamiętany i wpisany do dziennika wcześniej: sama ilość
              if (!nasza(it)) doIlosci.push(it)
            } else if (s.endedBy === ENDED_BY_BRAK_STANU && s.endedAt) {
              // automatyczne wznawianie: tylko oferta, którą Allegro zakończyło samo po sprzedaży ostatniej sztuki, i dopiero
              // gdy zamówienie, które ją zakończyło, jest już w stanie (odczyt zamówień po zakończeniu); inaczej wznowienie
              // mogłoby wystawić sztuki, które Allegro właśnie sprzedało
              if (odczytPoZakonczeniu(s.endedAt, it.odczytZamowienAt)) doAutoWznowienia.push(it)
              else {
                if (!nasza(it)) doIlosci.push(it)
                odloz(it, { kind: 'PRZEJSCIOWY', message: WZNOWIENIE_PO_ODCZYCIE_ZAMOWIEN })
              }
            } else {
              publikacja.push({ offerExternalId: it.offerExternalId, zmiana: s.endedBy && s.endedBy !== ENDED_BY_BRAK_STANU ? 'ZAKONCZONA_POZA' : 'ZAKONCZONA_NIEZNANE', ...(s.endedAt ? { endedAt: s.endedAt } : {}) })
              if (!nasza(it)) doIlosci.push(it)
            }
          } else {
            // bez flagi wznawiania trafia tu tylko nasza oferta zakończona później przez kogoś innego: werdykt z `endedAt`
            // (host zapisuje go tylko z datą), żeby panel nie obiecywał wznowienia; zapisu ilości nie ma, jak dotąd
            publikacja.push({ offerExternalId: it.offerExternalId, zmiana: 'ZAKONCZONA_POZA', ...(s.endedAt ? { endedAt: s.endedAt } : {}) })
          }
        }
    }
    // dobowy limit automatycznych wznowień konta: ponad limit sama ilość, bez wznowienia (kolejność po numerze oferty)
    if (opcje.wznowienZostalo !== undefined && doAutoWznowienia.length > Math.max(0, opcje.wznowienZostalo)) {
      const ponad = [...doAutoWznowienia].sort((a, b) => a.offerExternalId.localeCompare(b.offerExternalId)).slice(Math.max(0, opcje.wznowienZostalo))
      for (const it of ponad) {
        doAutoWznowienia.splice(doAutoWznowienia.indexOf(it), 1)
        if (!nasza(it)) doIlosci.push(it)
        publikacja.push({ offerExternalId: it.offerExternalId, zmiana: 'WZNOWIENIE_LIMIT' })
      }
    }
    const qtyFailed = await this.pushQuantities([...doIlosci, ...doWznowienia, ...doAutoWznowienia, ...doRecznego], reference)
    failed.push(...qtyFailed)
    const bezIlosci = new Set(qtyFailed.map((f) => f.offerExternalId))
    for (const [id, f] of poIlosci) if (!bezIlosci.has(id)) failed.push(f)
    const auto = new Set(doAutoWznowienia.map((it) => it.offerExternalId))
    const recznie = new Set(doRecznego.map((it) => it.offerExternalId))
    const publikuj = async (action: 'END' | 'ACTIVATE', lista: StockWriteItem[]) => {
      if (!lista.length) return
      const r = await this.publicationCommand(action, lista, reference, endedAtOf)
      const zmiana = (id: string): RodzajZmianyPublikacji => (action === 'END' ? 'ZAKONCZONA' : recznie.has(id) ? 'WZNOWIONA_RECZNIE' : auto.has(id) ? 'WZNOWIONA_AUTO' : 'WZNOWIONA')
      for (const id of r.ok) publikacja.push({ offerExternalId: id, zmiana: zmiana(id) })
      // komenda w toku: wpis od razu (oferta, która za chwilę będzie zakończona albo wznowiona, ma ślad w dzienniku i znacznik);
      // wynik i tak przy ponowieniu. Allegro zwykle kończy komendę po oknie odpytywania, więc bez tego wpisu wznowienie
      // oferty zakończonej przez Kompletor nie zostawiało śladu: przy ponowieniu oferta jest już aktywna (AKTYWNA, bez wpisu).
      // Przy wznowieniu `wToku` mówi hostowi: wpis „polecenie przyjęte, wynik za chwilę”, znacznik i zlecenie do potwierdzenia
      for (const f of r.failed) if (f.wToku) publikacja.push({ offerExternalId: f.offerExternalId, zmiana: zmiana(f.offerExternalId), ...(action === 'ACTIVATE' ? { wToku: true } : {}) })
      // odmowa wznowienia (zwykłego i automatycznego) na stałe: wpis w dzienniku z powodem (alert stanu wysyła rdzeń przez
      // `odstaw`); odmowę „Wznów teraz” host rozpoznaje sam po zleceniu
      if (action === 'ACTIVATE')
        for (const f of r.failed) if (f.kind === 'TRWALY' && !recznie.has(f.offerExternalId)) publikacja.push({ offerExternalId: f.offerExternalId, zmiana: 'WZNOWIENIE_ODMOWA', powod: f.message.slice(0, 200) })
      failed.push(...r.failed.map(({ wToku: _w, ...f }) => f))
    }
    await publikuj('END', doZakonczenia)
    // ilość przed ACTIVATE (Allegro nie aktywuje oferty bez przedmiotów); nieudana ilość = bez wznowienia w tym przebiegu
    await publikuj(
      'ACTIVATE',
      [...doWznowienia, ...doAutoWznowienia, ...doRecznego].filter((it) => !bezIlosci.has(it.offerExternalId)),
    )
    const sentCmds = this.sent.get(reference) ?? []
    const ref = sentCmds.length ? `QTY:${sentCmds.length}` : undefined
    const pub = publikacja.length ? { publikacja } : {}
    if (!failed.length) return { kind: 'OK', reference, ...(ref ? { externalRef: ref } : {}), ...pub }
    const kind = failed.reduce<FailureKind>((k, f) => worse(k, f.kind), 'PRZEJSCIOWY')
    return {
      kind,
      reference,
      message: `${failed.length} z ${items.length} pozycji nieudanych: ${[...new Set(failed.map((f) => f.message))].slice(0, 3).join('; ')}`,
      failedItems: failed,
      ...pub,
    }
  }

  /** Komendy ilości (FIXED) dla pozycji; zwraca nieudane. Zapamiętuje komendy referencji do odszukania. */
  private async pushQuantities(good: StockWriteItem[], reference: string): Promise<FailedWriteItem[]> {
    const failed: FailedWriteItem[] = []
    const cmds = stockCommands(good, reference)
    this.sent.set(
      reference,
      cmds.map((c) => ({ commandId: c.commandId, offers: c.offers.length })),
    )
    const pending: StockCommand[] = []
    for (const c of cmds) {
      const what = `stany Allegro (komenda ${c.commandId.slice(0, 8)}, ${c.offers.length} ofert)`
      let r: AllegroWriteResult
      try {
        r = await this.write('PUT', `/sale/offer-quantity-change-commands/${c.commandId}`, {
          modification: { changeType: 'FIXED', value: c.qty },
          offerCriteria: [{ type: 'CONTAINS_OFFERS', offers: c.offers.map((id) => ({ id })) }],
        })
      } catch (e) {
        // brak odpowiedzi: ten sam commandId przy powtórce nie założy drugiej komendy (stan bezwzględny)
        const o = asOutcome(e, reference, what)
        if (o.kind === 'OK') continue
        for (const id of c.offers) failed.push({ offerExternalId: id, kind: o.kind, message: o.message })
        continue
      }
      // 409 = komenda o tym commandId już istnieje (powtórka): jej wynik czytamy jak nowej
      // NIEPEWNE: kod odpowiedzi Allegro przy powtórnym PUT tego samego commandId (409 albo 201) do potwierdzenia na sandboxie
      if ((r.status >= 200 && r.status < 300) || r.status === 409) {
        pending.push(c)
        continue
      }
      // powtórny PUT istniejącej komendy może wrócić 400/422 zamiast 409; komenda, którą Allegro zna,
      // już się wykonuje (ten sam commandId = ta sama treść), więc czytamy jej wynik zamiast oznaczać oferty jako TRWALY
      if (r.status >= 400 && r.status < 500 && r.status !== 401 && r.status !== 403 && r.status !== 429) {
        let znana = false
        try {
          znana = (await this.commandState(c.commandId, c.offers.length)).kind !== 'MISSING'
        } catch {
          znana = false
        }
        if (znana) {
          pending.push(c)
          continue
        }
      }
      const o = allegroWriteFailure(r, reference, what, FUNKCJA_STANY)
      if (o.kind !== 'OK') for (const id of c.offers) failed.push({ offerExternalId: id, kind: o.kind, message: o.message })
    }
    // odpytywanie wyniku komend (przetwarzanie asynchroniczne)
    let left = pending
    for (let i = 0; i < STOCK_POLLS && left.length; i++) {
      await sleep(this.pollDelayMs)
      const next: StockCommand[] = []
      for (const c of left) {
        let st: CommandState
        try {
          st = await this.commandState(c.commandId, c.offers.length)
        } catch {
          next.push(c) // błąd odczytu wyniku: spróbujemy przy kolejnym odpytaniu
          continue
        }
        if (st.kind === 'PENDING') next.push(c)
        else if (st.kind === 'MISSING') for (const id of c.offers) failed.push({ offerExternalId: id, kind: 'PRZEJSCIOWY', message: 'Allegro nie zna komendy stanów: do ponowienia' })
        else
          for (const [id, m] of st.failed)
            if (!c.offers.includes(id)) continue
            // oferty nie ma na koncie (usunięta, numer z innego konta): powtórka nic nie zmieni, więc od razu odstawiona
            // z alertem i z tym, co zrobić (inaczej job wracał co 30 dni z samym kodem błędu)
            else if (m && OFFER_NOT_FOUND_RE.test(m)) failed.push({ offerExternalId: id, kind: 'TRWALY', message: OFERTY_NIE_MA, odstaw: true })
            else failed.push({ offerExternalId: id, kind: 'TRWALY', message: `Allegro odrzuciło stan oferty${m ? `: ${m}` : ''}` })
      }
      left = next
    }
    for (const c of left) for (const id of c.offers) failed.push({ offerExternalId: id, kind: 'PRZEJSCIOWY', message: 'Allegro jeszcze przetwarza komendę stanów: wynik przy ponowieniu' })
    return failed
  }

  // ─── Ceny ────────────────────────────────────────────────────────────────

  /**
   * Cena regularna ofert (`FIXED_PRICE`). Wymaga `zapisWlaczony` i `cenyWlaczone`; pozycja z ceną ≤ 0, złą walutą albo
   * złym numerem oferty odpada przed żądaniem. Ta sama treść pod tą samą referencją = ten sam commandId (powtórka nie
   * zakłada drugiej komendy, a cena jest bezwzględna). Oferty odrzucone przez Allegro wracają w `failedItems`.
   */
  async pushPrices(items: PriceWriteItem[], reference: string): Promise<WriteOutcome> {
    if (!this.enabled) return this.off(reference)
    if (!cenyWlaczone(this.ctx.config)) return { kind: 'TRWALY', reference, message: CENY_WYLACZONE }
    if (!items.length) return { kind: 'OK', reference }
    const failed = zlePozycjeCen(items, OFFER_RE)
    const zle = new Set(failed.map((f) => f.offerExternalId))
    const wszystkie = priceCommands(items.filter((it) => !zle.has(it.offerExternalId)), reference)
    // limit żądań na wywołanie: najwyżej MAKS_KOMEND_CEN komend (każda to PUT i odczyty wyniku); reszta bez żądania
    // wraca jako przejściowa i idzie w następnym przebiegu (plan wysyłki tnie paczkę wcześniej, to druga bramka)
    const cmds = wszystkie.slice(0, MAKS_KOMEND_CEN)
    for (const c of wszystkie.slice(MAKS_KOMEND_CEN)) for (const id of c.offers) failed.push({ offerExternalId: id, kind: 'PRZEJSCIOWY', message: `ponad ${MAKS_KOMEND_CEN} komend cen w jednym przebiegu: nie wysłano, pójdzie w następnym` })
    const refPozycji: Record<string, string> = {}
    for (const c of cmds) for (const id of c.offers) refPozycji[id] = `ALLEGRO-CENY:${c.commandId}`
    const pending: PriceCommand[] = []
    for (const c of cmds) {
      const what = `ceny Allegro (komenda ${c.commandId.slice(0, 8)}, ${c.offers.length} ofert)`
      let r: AllegroWriteResult
      try {
        r = await this.write('PUT', `${PRICE_PATH}/${c.commandId}`, {
          modification: { type: 'FIXED_PRICE', price: { amount: kwotaZGroszy(c.gr), currency: c.currency } },
          offerCriteria: [{ type: 'CONTAINS_OFFERS', offers: c.offers.map((id) => ({ id })) }],
        })
      } catch (e) {
        const o = asOutcome(e, reference, what)
        if (o.kind !== 'OK') for (const id of c.offers) failed.push({ offerExternalId: id, kind: o.kind, message: o.message })
        continue
      }
      // 409 = komenda o tym commandId już istnieje: ponowienie TEJ SAMEJ próby (commandId z referencji próby, nowa
      // próba ma nową referencję), więc jej wynik jest wynikiem tej próby
      if ((r.status >= 200 && r.status < 300) || r.status === 409) {
        pending.push(c)
        continue
      }
      // powtórny PUT istniejącej komendy może wrócić 400/422 zamiast 409 (jak przy stanach): komenda, którą Allegro zna,
      // to ta sama próba, więc czytamy jej wynik zamiast oznaczać oferty jako odrzucone
      if (r.status >= 400 && r.status < 500 && r.status !== 401 && r.status !== 403 && r.status !== 429) {
        let znana = false
        try {
          znana = (await this.commandState(c.commandId, c.offers.length, PRICE_PATH)).kind !== 'MISSING'
        } catch {
          znana = false
        }
        if (znana) {
          pending.push(c)
          continue
        }
      }
      const o = allegroWriteFailure(r, reference, what, FUNKCJA_STANY)
      if (o.kind !== 'OK') for (const id of c.offers) failed.push({ offerExternalId: id, kind: o.kind, message: o.message, ...(o.kind === 'TRWALY' ? { odstaw: true } : {}) })
    }
    let left = pending
    for (let i = 0; i < STOCK_POLLS && left.length; i++) {
      await sleep(this.pollDelayMs)
      const next: PriceCommand[] = []
      for (const c of left) {
        let st: CommandState
        try {
          st = await this.commandState(c.commandId, c.offers.length, PRICE_PATH)
        } catch {
          next.push(c)
          continue
        }
        if (st.kind === 'PENDING') next.push(c)
        else if (st.kind === 'MISSING') for (const id of c.offers) failed.push({ offerExternalId: id, kind: 'PRZEJSCIOWY', message: 'Allegro nie zna komendy cen: do ponowienia' })
        else for (const [id, m] of st.failed) if (c.offers.includes(id)) failed.push({ offerExternalId: id, kind: 'TRWALY', message: `Allegro odrzuciło cenę oferty${m ? `: ${m}` : ''}`, odstaw: true })
      }
      left = next
    }
    for (const c of left) for (const id of c.offers) failed.push({ offerExternalId: id, kind: 'PRZEJSCIOWY', message: 'Allegro jeszcze przetwarza komendę cen: wynik przy kolejnym przebiegu' })
    return wynikPozycji(reference, items.length, failed, { refPozycji })
  }

  /**
   * status publikacji ofert z listy ofert konta (`GET /sale/offers?offer.id=…`, zakres odczytu ofert, który ma
   * funkcja „Stany ofert”). Po 100 numerów w zapytaniu. Oferta spoza wyniku = brak w mapie. Błąd = wyjątek.
   */
  private async stanyPublikacji(ids: string[]): Promise<Map<string, StanPublikacji>> {
    const out = new Map<string, StanPublikacji>()
    const uniq = [...new Set(ids)].sort()
    for (let i = 0; i < uniq.length; i += STATUS_IDS_PER_QUERY) {
      const part = uniq.slice(i, i + STATUS_IDS_PER_QUERY)
      const query: [string, string][] = [...part.map((id): [string, string] => ['offer.id', id]), ['limit', String(STATUS_IDS_PER_QUERY)]]
      const body = this.expectBody(await this.call<{ offers?: unknown }>('/sale/offers', query), '/sale/offers')
      if (!Array.isArray(body.offers)) throw new AdapterError('Allegro /sale/offers: brak listy offers', 'PRZEJSCIOWY')
      for (const raw of body.offers as unknown[]) {
        const o = obiekt(raw)
        const id = tekst(o['id'])
        const pub = obiekt(o['publication'])
        const status = tekst(pub['status'])
        // `endedBy` lista dziś nie podaje (swagger, OfferListingDtoV1Publication); czytamy go, gdyby Allegro go dodało
        if (id && status && part.includes(id)) out.set(id, { status, endedAt: tekst(pub['endedAt']), endedBy: tekst(pub['endedBy']) })
      }
    }
    return out
  }

  /**
   * kto zakończył ofertę: `publication.endedBy` ze szczegółu oferty (`GET /sale/product-offers/{id}`, ten sam zakres
   * odczytu ofert co lista). Oferty nie ma (404) albo pole puste = null (adapter wtedy nie wznawia). Błąd = wyjątek.
   */
  private async ktoZakonczyl(offerExternalId: string): Promise<string | null> {
    const path = `/sale/product-offers/${offerExternalId}`
    const r = await this.call<Record<string, unknown>>(path, [])
    if (r.status === 404) return null
    return tekst(obiekt(this.expectBody(r, '/sale/product-offers/{id}')['publication'])['endedBy'])
  }

  /**
   * komenda publikacji (`PUT /sale/offer-publication-commands/{commandId}`, END albo ACTIVATE) z wynikiem
   * z `GET …/{commandId}` i `…/tasks`. `commandId` z referencji, akcji, numeru części i tożsamości prób ofert tej części
   * (`solPozycji`, a przy ACTIVATE także `endedAt` oferty): ponowienie tej samej próby nie zakłada drugiej komendy, nowa
   * próba (nowy job, nowe zlecenie „Wznów teraz”, nowe zakończenie) dostaje nową. Oferta, której nie ma w zadaniach
   * skończonej komendy, to wynik przejściowy (ponowienie), nigdy sukces.
   * Odmowa Allegro (zadanie FAIL, 4xx) = TRWALY z treścią i `odstaw` (bez pętli ponowień); 429/5xx, brak odpowiedzi,
   * komenda w toku = PRZEJSCIOWY (`wToku` = Allegro przyjęło, wynik jeszcze nieznany).
   */
  private async publicationCommand(
    action: 'END' | 'ACTIVATE',
    lista: readonly StockWriteItem[],
    reference: string,
    endedAtOf: ReadonlyMap<string, string> = new Map(),
  ): Promise<{ ok: string[]; failed: (FailedWriteItem & { wToku?: boolean })[] }> {
    const co = action === 'END' ? 'zakończyło' : 'wznowiło'
    const ok: string[] = []
    const failed: (FailedWriteItem & { wToku?: boolean })[] = []
    const sol = new Map<string, string>()
    for (const it of lista) if (!sol.has(it.offerExternalId)) sol.set(it.offerExternalId, `${solPozycji(it)}@${action === 'ACTIVATE' ? (endedAtOf.get(it.offerExternalId) ?? '') : ''}`)
    const sorted = [...sol.keys()].sort()
    const cmds: StockCommand[] = []
    for (let i = 0; i * OFFERS_PER_COMMAND < sorted.length; i++) {
      const czesc = sorted.slice(i * OFFERS_PER_COMMAND, (i + 1) * OFFERS_PER_COMMAND)
      cmds.push({ commandId: deriveReference([reference, 'allegro-publikacja', action, i, ...czesc.map((id) => sol.get(id)!)]), qty: 0, offers: czesc })
    }
    const pending: StockCommand[] = []
    for (const c of cmds) {
      const what = `Allegro nie ${co} oferty (komenda ${c.commandId.slice(0, 8)}, ${c.offers.length} ofert)`
      let r: AllegroWriteResult
      try {
        r = await this.write('PUT', `${PUBLICATION_PATH}/${c.commandId}`, {
          publication: { action },
          offerCriteria: [{ type: 'CONTAINS_OFFERS', offers: c.offers.map((id) => ({ id })) }],
        })
      } catch (e) {
        const o = asOutcome(e, reference, what)
        if (o.kind !== 'OK') for (const id of c.offers) failed.push({ offerExternalId: id, kind: o.kind, message: o.message })
        continue
      }
      if ((r.status >= 200 && r.status < 300) || r.status === 409) {
        pending.push(c)
        continue
      }
      // powtórny PUT tego samego commandId (ponowienie tej samej paczki) może wrócić 400/422 zamiast 409, jak w komendzie
      // ilości: komenda, którą Allegro zna, już się wykonuje, więc czytamy jej wynik zamiast odstawiać oferty
      if (r.status >= 400 && r.status < 500 && r.status !== 401 && r.status !== 403 && r.status !== 429) {
        let znana = false
        try {
          znana = (await this.commandState(c.commandId, c.offers.length, PUBLICATION_PATH, { zadania: true })).kind !== 'MISSING'
        } catch {
          znana = false
        }
        if (znana) {
          pending.push(c)
          continue
        }
      }
      const o = allegroWriteFailure(r, reference, what, FUNKCJA_STANY)
      if (o.kind !== 'OK') for (const id of c.offers) failed.push({ offerExternalId: id, kind: o.kind, message: o.message, ...(o.kind === 'TRWALY' ? { odstaw: true } : {}) })
    }
    let left = pending
    for (let i = 0; i < STOCK_POLLS && left.length; i++) {
      await sleep(this.pollDelayMs)
      const next: StockCommand[] = []
      for (const c of left) {
        let st: CommandState
        try {
          st = await this.commandState(c.commandId, c.offers.length, PUBLICATION_PATH, { zadania: true })
        } catch {
          next.push(c)
          continue
        }
        if (st.kind === 'PENDING') next.push(c)
        else if (st.kind === 'MISSING') for (const id of c.offers) failed.push({ offerExternalId: id, kind: 'PRZEJSCIOWY', message: `Allegro nie zna komendy publikacji (${action}): do ponowienia` })
        else
          for (const id of c.offers) {
            const m = st.failed.get(id)
            // oferty nie ma w zadaniach skończonej komendy: to nie jest wynik dla niej (np. inna lista ofert pod tym
            // identyfikatorem), więc ponowienie, nigdy sukces
            if (m === undefined && !st.seen?.has(id)) failed.push({ offerExternalId: id, kind: 'PRZEJSCIOWY', message: `Allegro nie podało wyniku oferty w komendzie publikacji (${action}): do ponowienia` })
            else if (m === undefined) ok.push(id)
            else failed.push({ offerExternalId: id, kind: 'TRWALY', message: `Allegro nie ${co} oferty${m ? `: ${m}` : ''}`, odstaw: true })
          }
      }
      left = next
    }
    for (const c of left) for (const id of c.offers) failed.push({ offerExternalId: id, kind: 'PRZEJSCIOWY', message: `Allegro jeszcze przetwarza komendę publikacji (${action}): wynik przy ponowieniu`, wToku: true })
    return { ok, failed }
  }

  /**
   * Wynik komendy (stanów albo publikacji): skończona (z ofertami z błędem), w toku albo nieznana Allegro (404). `expected` = liczba ofert
   * w komendzie: `taskCount.total` mniejsze (także 0 tuż po PUT, zanim Allegro policzy zadania) = w toku.
   */
  private async commandState(commandId: string, expected: number, base: string = QUANTITY_PATH, o: { zadania?: boolean } = {}): Promise<CommandState> {
    const r = await this.write('GET', `${base}/${commandId}`, undefined)
    if (r.status === 404) return { kind: 'MISSING' }
    if (r.status < 200 || r.status >= 300 || !r.body) throw new AdapterError(`wynik komendy Allegro: HTTP ${r.status}`, r.status === 429 || r.status >= 500 ? 'PRZEJSCIOWY' : 'TRWALY')
    const tc = obiekt(r.body['taskCount'])
    const total = num(tc['total'])
    const success = num(tc['success']) ?? 0
    const failedN = num(tc['failed']) ?? 0
    if (total === null || total < expected || total === 0 || success + failedN < total) return { kind: 'PENDING' }
    const failed = new Map<string, string>()
    // `zadania`: lista zadań czytana zawsze (także bez błędów), żeby wiedzieć, których ofert komenda dotyczyła
    const seen = o.zadania ? new Set<string>() : undefined
    if (failedN > 0 || seen) {
      for (let offset = 0; offset < total; offset += 1000) {
        const t = await this.write('GET', `${base}/${commandId}/tasks`, undefined, { limit: '1000', offset: String(offset) })
        if (t.status < 200 || t.status >= 300 || !t.body) throw new AdapterError(`zadania komendy Allegro: HTTP ${t.status}`, 'PRZEJSCIOWY')
        const tasks = Array.isArray(t.body['tasks']) ? (t.body['tasks'] as unknown[]) : []
        for (const x of tasks) {
          const task = obiekt(x)
          const status = tekst(task['status'])
          const id = tekst(obiekt(task['offer'])['id'])
          if (id) seen?.add(id)
          // komunikat Allegro o ofercie (bez danych klientów), skrócony; kod błędu z `errors[]`, gdy jest
          const kodBledu = tekst(obiekt(Array.isArray(task['errors']) ? task['errors'][0] : null)['code'])
          if (id && status && status !== 'SUCCESS' && status !== 'NEW') failed.set(id, [tekst(task['message']) ?? kodBledu ?? status, kodBledu && tekst(task['message']) ? `(${kodBledu})` : ''].filter(Boolean).join(' ').slice(0, 200))
        }
        if (tasks.length < 1000) break
      }
    }
    return { kind: 'DONE', failed, ...(seen ? { seen } : {}) }
  }

  /** Odszukanie po referencji: komendy stanów tej referencji istnieją w Allegro (wysłane w tym przebiegu). */
  async findByReference(reference: string): Promise<ReferenceLookup> {
    const ids = this.sent.get(reference)
    if (!ids) throw new AdapterError('Allegro: nieznana referencja zapisu (odszukanie działa dla komend stanów tego przebiegu)', 'NIEJEDNOZNACZNY')
    for (const c of ids) {
      const st = await this.commandState(c.commandId, c.offers)
      if (st.kind === 'MISSING') return { found: false }
    }
    return { found: true, externalRef: `QTY:${ids.length}` }
  }

  // ─── Status realizacji ───────────────────────────────────────────────────

  /** Świeży odczyt zamówienia: status realizacji i płatność; null = formularza nie ma w Allegro. */
  private async fresh(orderExternalId: string): Promise<{ fulfillment: string | null; paid: boolean; status: string } | null> {
    const o = await this.getOrder(orderExternalId)
    if (!o) return null
    const [status, fulfillment] = o.channelStatus.split('/')
    return { fulfillment: fulfillment ?? null, paid: o.paymentState === 'PAID', status: status ?? '' }
  }

  async setOrderStatus(orderExternalId: string, channelStatus: string, reference: string, guard?: StatusWriteGuard): Promise<WriteOutcome> {
    if (!this.enabled) return this.off(reference)
    if (!FORM_RE.test(orderExternalId)) return { kind: 'TRWALY', reference, message: 'zły numer formularza Allegro' }
    if (!FULFILLMENT_IDS.has(channelStatus)) return { kind: 'TRWALY', reference, message: `Allegro: status realizacji spoza listy („${channelStatus.slice(0, 40)}”)` }
    const what = `status realizacji ${channelStatus} zamówienia ${orderExternalId}`
    try {
      // świeży odczyt przed zapisem: „już ustawione” bez drugiego PUT, warunek płatności, formularz istnieje
      const f0 = await this.fresh(orderExternalId)
      if (!f0) return { kind: 'TRWALY', reference, message: `${what}: formularza nie ma w Allegro` }
      if (guard?.onlyIfUnpaid && f0.paid) return { kind: 'TRWALY', reference, message: `${what}: Allegro widzi płatność, status bez zmian` }
      if (f0.fulfillment === channelStatus) return { kind: 'OK', reference, externalRef: 'JUZ_USTAWIONE' }
      let r: AllegroWriteResult
      try {
        r = await this.write('PUT', `/order/checkout-forms/${orderExternalId}/fulfillment`, { status: channelStatus })
      } catch (e) {
        if (!(e instanceof SourceError)) throw e
        // brak odpowiedzi: świeży odczyt rozstrzyga; PUT tego samego statusu jest bezpieczny do powtórki
        const f = await this.fresh(orderExternalId)
        if (f?.fulfillment === channelStatus) return { kind: 'OK', reference }
        return { kind: 'PRZEJSCIOWY', reference, message: `${what}: brak odpowiedzi Allegro` }
      }
      if (r.status >= 200 && r.status < 300) return { kind: 'OK', reference }
      if (r.status === 404) return { kind: 'TRWALY', reference, message: `${what}: formularza nie ma w Allegro` }
      if (r.status === 409 || r.status === 422 || r.status === 400) {
        // już ustawione albo przejście, którego Allegro nie przyjmuje: rozstrzyga świeży odczyt
        const f = await this.fresh(orderExternalId)
        if (f?.fulfillment === channelStatus) return { kind: 'OK', reference, externalRef: 'JUZ_USTAWIONE' }
        return { kind: 'TRWALY', reference, message: `${what}: Allegro odmówiło (HTTP ${r.status}${codes(r)}), status w Allegro: ${f?.fulfillment ?? 'nieznany'}` }
      }
      return allegroWriteFailure(r, reference, what, FUNKCJA_ZAMOWIENIA)
    } catch (e) {
      return asOutcome(e, reference, what)
    }
  }

  // ─── Numer nadania ───────────────────────────────────────────────────────

  /** Numery nadania już w zamówieniu (wielkie litery, bez spacji). */
  private async waybills(orderExternalId: string): Promise<Set<string> | null> {
    const path = `/order/checkout-forms/${orderExternalId}/shipments`
    const r: AllegroResponse<{ shipments?: unknown }> = await this.call(path, [])
    if (r.status === 404) return null
    const b = this.expectBody(r, sciezkaBezId(path))
    const list = Array.isArray(b.shipments) ? (b.shipments as unknown[]) : []
    return new Set(list.map((s) => tekst(obiekt(s)['waybill'])?.replace(/\s+/g, '').toUpperCase()).filter((x): x is string => !!x))
  }

  async setTracking(orderExternalId: string, tracking: TrackingInfo, reference: string): Promise<WriteOutcome> {
    if (!this.enabled) return this.off(reference)
    if (!FORM_RE.test(orderExternalId)) return { kind: 'TRWALY', reference, message: 'zły numer formularza Allegro' }
    const number = tracking.number?.trim() ?? ''
    if (!TRACKING_RE.test(number)) return { kind: 'TRWALY', reference, message: `zamówienie ${orderExternalId}: zły numer nadania` }
    const what = `numer nadania zamówienia ${orderExternalId}`
    const key = number.toUpperCase()
    try {
      const before = await this.waybills(orderExternalId)
      if (!before) return { kind: 'TRWALY', reference, message: `${what}: formularza nie ma w Allegro` }
      if (before.has(key)) return { kind: 'OK', reference, externalRef: 'JUZ_USTAWIONE' }
      if (tracking.carrier === 'ALLEGRO')
        // Wysyłam z Allegro: numer dopisuje Allegro samo po utworzeniu przesyłki; czekamy, zamiast dublować wpis
        return { kind: 'PRZEJSCIOWY', reference, message: `${what}: Allegro jeszcze nie dopisało numeru przesyłki Wysyłam z Allegro`, retryAfterMs: 120_000 }
      const own = kodyPrzewoznikowAllegro(this.ctx.config['kodyPrzewoznikow'])
      const carrierId = own[tracking.carrier] ?? ALLEGRO_CARRIER_IDS[tracking.carrier] ?? 'OTHER'
      const form = this.expectBody(await this.call<{ lineItems?: unknown }>(`/order/checkout-forms/${orderExternalId}`, []), '/order/checkout-forms/{id}')
      const lineItems = (Array.isArray(form.lineItems) ? (form.lineItems as unknown[]) : []).map((l) => tekst(obiekt(l)['id'])).filter((x): x is string => !!x)
      if (!lineItems.length) return { kind: 'TRWALY', reference, message: `${what}: formularz bez pozycji` }
      const body: Record<string, unknown> = {
        carrierId,
        waybill: number,
        lineItems: lineItems.map((id) => ({ id })),
        ...(carrierId === 'OTHER' ? { carrierName: CARRIER_NAME[tracking.carrier] ?? (tracking.carrier && tracking.carrier !== 'BRAK' ? tracking.carrier.slice(0, 30) : 'Przewoźnik') } : {}),
      }
      let r: AllegroWriteResult
      try {
        r = await this.write('POST', `/order/checkout-forms/${orderExternalId}/shipments`, body)
      } catch (e) {
        if (!(e instanceof SourceError)) throw e
        // brak odpowiedzi: numer w zamówieniu = zapisane; brak = bezpiecznie ponowić (przed POST znowu sprawdzimy)
        const after = await this.waybills(orderExternalId)
        if (after?.has(key)) return { kind: 'OK', reference }
        return { kind: 'PRZEJSCIOWY', reference, message: `${what}: brak odpowiedzi Allegro` }
      }
      if (r.status >= 200 && r.status < 300) {
        const id = tekst(r.body?.['id'])
        return { kind: 'OK', reference, ...(id ? { externalRef: id } : {}) }
      }
      if (r.status >= 500) {
        const after = await this.waybills(orderExternalId)
        if (after?.has(key)) return { kind: 'OK', reference }
      }
      return allegroWriteFailure(r, reference, what, FUNKCJA_ZAMOWIENIA)
    } catch (e) {
      return asOutcome(e, reference, what)
    }
  }

  // ─── Faktura w zamówieniu ───────────────────────────────────────────────

  /** Faktury już dodane do zamówienia; null = formularza nie ma w Allegro. */
  private async fakturyZamowienia(orderExternalId: string): Promise<FakturaWAllegro[] | null> {
    const path = `/order/checkout-forms/${orderExternalId}/invoices`
    const r: AllegroResponse<{ invoices?: unknown }> = await this.call(path, [])
    if (r.status === 404) return null
    const b = this.expectBody(r, sciezkaBezId(path))
    const lista = Array.isArray(b.invoices) ? (b.invoices as unknown[]) : []
    return lista
      .map((x) => {
        const f = obiekt(obiekt(x)['file'])
        return {
          id: tekst(obiekt(x)['id']) ?? '',
          numer: tekst(obiekt(x)['invoiceNumber']) ?? null,
          plik: tekst(f['name']) ?? null,
          maPlik: Object.keys(f).length > 0,
          skan: tekst(obiekt(f['securityVerification'])['status']) ?? null,
        }
      })
      .filter((f) => !!f.id)
  }

  /**
   * Faktura o tym numerze albo plik o tej nazwie już w zamówieniu, inaczej null. Patrzy na wszystkie pasujące wpisy:
   * jest plik nieodrzucony w skanie = OK (także plik wgrany ręcznie po odrzuceniu pierwszego); same pliki odrzucone =
   * błąd trwały; sam wpis bez pliku = błąd trwały (nie OK i nie nowy zapis, bo kupujący nie ma PDF-a, a drugi wpis
   * o tym numerze Allegro może odrzucić).
   */
  private juzWgrana(lista: FakturaWAllegro[], file: OrderInvoiceFile, reference: string, what: string): WriteOutcome | null {
    const nr = normNumeru(file.invoiceNumber)
    const pasujace = lista.filter((x) => (x.numer && normNumeru(x.numer) === nr) || (x.plik !== null && x.plik === file.fileName))
    if (!pasujace.length) return null
    const dobry = pasujace.find((x) => x.maPlik && x.skan !== 'REJECTED')
    if (dobry) return { kind: 'OK', reference, externalRef: dobry.id }
    if (pasujace.some((x) => x.maPlik))
      return { kind: 'TRWALY', reference, message: `${what}: Allegro odrzuciło wgrany plik w skanowaniu antywirusowym (REJECTED); sprawdź fakturę w Allegro i wgraj ją ręcznie` }
    return { kind: 'TRWALY', reference, message: `${what}: w Allegro jest wpis faktury bez pliku, dograj plik ręcznie w Allegro` }
  }

  async uploadOrderInvoice(orderExternalId: string, file: OrderInvoiceFile, reference: string): Promise<WriteOutcome> {
    if (!this.enabled) return this.off(reference)
    if (!fakturyDoKanaluWlaczone(this.ctx.config)) return { kind: 'TRWALY', reference, message: FAKTURY_DO_KANALU_WYLACZONE }
    if (!FORM_RE.test(orderExternalId)) return { kind: 'TRWALY', reference, message: 'zły numer formularza Allegro' }
    const what = `faktura zamówienia ${orderExternalId}`
    if (!NUMER_FAKTURY_RE.test(file.invoiceNumber.trim())) return { kind: 'TRWALY', reference, message: `${what}: brak albo zły numer faktury` }
    if (!NAZWA_PLIKU_FAKTURY_RE.test(file.fileName)) return { kind: 'TRWALY', reference, message: `${what}: zła nazwa pliku` }
    const bytes = file.bytes
    // walidacja przed jakimkolwiek żądaniem: pusty, za duży albo nie-PDF Allegro i tak odrzuci (413/422)
    if (!bytes.length) return { kind: 'TRWALY', reference, message: `${what}: pusty plik PDF` }
    if (bytes.length > MAKS_PDF_FAKTURY_ALLEGRO) return { kind: 'TRWALY', reference, message: `${what}: PDF ma ${bytes.length} B, Allegro przyjmuje do ${MAKS_PDF_FAKTURY_ALLEGRO} B; wgraj fakturę ręcznie` }
    if (Buffer.from(bytes.subarray(0, 5)).toString('latin1') !== '%PDF-') return { kind: 'TRWALY', reference, message: `${what}: plik nie jest PDF-em` }
    try {
      const przed = await this.fakturyZamowienia(orderExternalId)
      if (!przed) return { kind: 'TRWALY', reference, message: `${what}: formularza nie ma w Allegro` }
      const jest = this.juzWgrana(przed, file, reference, what)
      if (jest) return jest.kind === 'OK' ? { ...jest, externalRef: `JUZ_WGRANA:${jest.externalRef ?? ''}` } : jest
      const form = new FormData()
      form.append('file', new Blob([Buffer.from(bytes)], { type: 'application/pdf' }), file.fileName)
      form.append('invoiceNumber', file.invoiceNumber.trim())
      let r: AllegroWriteResult
      try {
        r = await this.write('POST', `/order/${orderExternalId}/billing-documents/files`, form)
      } catch (e) {
        if (!(e instanceof SourceError)) throw e
        // brak odpowiedzi: faktura w zamówieniu = wgrana; brak = bezpiecznie ponowić (przed zapisem znowu sprawdzimy)
        const po = await this.fakturyZamowienia(orderExternalId)
        const t = po ? this.juzWgrana(po, file, reference, what) : null
        return t ?? { kind: 'PRZEJSCIOWY', reference, message: `${what}: brak odpowiedzi Allegro` }
      }
      if (r.status >= 200 && r.status < 300) {
        const id = tekst(r.body?.['id'])
        return { kind: 'OK', reference, ...(id ? { externalRef: id } : {}) }
      }
      if (r.status >= 500 || r.status === 409) {
        // 5xx: mogła powstać; 409: ta sama nazwa pliku albo plik już wgrany. Rozstrzyga odczyt
        const po = await this.fakturyZamowienia(orderExternalId)
        const t = po ? this.juzWgrana(po, file, reference, what) : null
        if (t) return t
        if (r.status === 409) return { kind: 'TRWALY', reference, message: `${what}: Allegro ma już w zamówieniu inną fakturę albo plik (HTTP 409${codes(r)}); sprawdź w Allegro i wgraj ręcznie, jeśli trzeba` }
      }
      if (r.status === 413) return { kind: 'TRWALY', reference, message: `${what}: PDF za duży dla Allegro (HTTP 413); wgraj fakturę ręcznie` }
      if (r.status === 400 || r.status === 422)
        return { kind: 'TRWALY', reference, message: `${what}: Allegro odmówiło (HTTP ${r.status}${codes(r)}): zamówienie nie przyjmuje faktury, płatność odrzucona, limit faktur albo zły plik lub numer` }
      return allegroWriteFailure(r, reference, what, FUNKCJA_ZAMOWIENIA)
    } catch (e) {
      return asOutcome(e, reference, what)
    }
  }

  // ─── Wiadomość do kupującego ────────────────────────────────────

  /**
   * `POST /messaging/messages` z `recipient.login`, `order.id` (formularz zakupu) i `text` (SPEC, schemat NewMessage).
   * Tylko przy `zapisWlaczony` i `wiadomosciWlaczone`; bez nich odmowa bez żądania. Login wyłącznie od hosta (dane
   * kupującego czyta host przez bramkę odbiorcy); bez loginu odmowa bez żądania. Jedno żądanie, bez ponowień: brak odpowiedzi i 5xx = mogła wyjść
   * (NIEJEDNOZNACZNY), 429 = nic nie wyszło (PRZEJSCIOWY). Komunikaty bez treści i bez loginu.
   */
  async sendOrderMessage(req: OrderMessageRequest): Promise<OrderMessageResult> {
    const what = 'Allegro, wiadomość do kupującego'
    if (!this.enabled) return { kind: 'TRWALY', message: ZAPIS_WYLACZONY }
    if (!wiadomosciWlaczone(this.ctx.config)) return { kind: 'TRWALY', message: WIADOMOSCI_WYLACZONE }
    if (!FORM_RE.test(req.externalId)) return { kind: 'TRWALY', message: `${what}: zły numer formularza Allegro` }
    const text = req.text.trim()
    if (!text || text.length > MAKS_WIADOMOSCI_ALLEGRO) return { kind: 'TRWALY', message: `${what}: treść od 1 do ${MAKS_WIADOMOSCI_ALLEGRO} znaków` }
    const login = req.login?.trim() || null
    if (!login) return { kind: 'TRWALY', message: `${what}: brak loginu kupującego (host go nie podał)` }
    let r: AllegroWriteResult
    try {
      r = await this.write('POST', '/messaging/messages', { recipient: { login }, order: { id: req.externalId }, text })
    } catch (e) {
      if (e instanceof AllegroAccountError) return { kind: 'TRWALY', message: `${what}: ${e.message}` }
      if (e instanceof ReadOnlyViolation) return { kind: 'TRWALY', message: `${what}: ${e.message}` }
      return { kind: 'NIEJEDNOZNACZNY', message: `${what}: brak odpowiedzi Allegro, wiadomość mogła wyjść` }
    }
    if (r.status >= 200 && r.status < 300) {
      const thread = r.body?.['thread']
      return { kind: 'OK', messageId: tekst(r.body?.['id']) ?? null, threadId: (thread && typeof thread === 'object' ? tekst((thread as Record<string, unknown>)['id']) : null) ?? null }
    }
    if (r.status >= 500) return { kind: 'NIEJEDNOZNACZNY', message: `${what}: HTTP ${r.status}, wiadomość mogła wyjść` }
    const f = allegroWriteFailure(r, req.externalId, what, FUNKCJA_WIADOMOSCI)
    const kind = f.kind === 'OK' ? 'TRWALY' : f.kind
    const message = 'message' in f ? f.message : `${what}: HTTP ${r.status}`
    // zdrowia konta wynik wiadomości nie zmienia (osłona, `bezZdrowia`): 403 bez zakresu wiadomości nie wyłącza konta
    return { kind, message, ...(r.retryAfterMs && r.status === 429 ? { retryAfterMs: r.retryAfterMs } : {}) }
  }
}

export const ALLEGRO_ZAPIS_DEFINITION: AdapterDefinition = { manifest: ALLEGRO_ZAPIS_MANIFEST, create: (ctx) => new AllegroZapisAdapter(ctx) }
