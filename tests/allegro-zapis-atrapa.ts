// Atrapa ZAPISU Allegro w pamięci: komendy stanów ofert, status realizacji, numery nadania w zamówieniu,
// Wysyłam z Allegro (komendy utworzenia i anulowania przesyłki, etykieta). Nad atrapami
// (tokeny, OAuth, zamówienia, propozycje dostawy) bez zmian w tamtych. Zero połączeń z prawdziwym Allegro; dane fikcyjne.
// Komendy przetwarzają się asynchronicznie: `pendingPolls` = ile odczytów wyniku zwróci jeszcze „w toku”.
// Odbiór paczek przez kuriera (propozycje terminów i komenda zamówienia odbioru) jak w dokumentacji Wysyłam z Allegro.
import type { FakeWriteFailure } from '@/lib/adaptery/falszywy'
import type { FetchLike } from '@/lib/zrodla/http'
import { API, json } from './allegro-atrapa'
import { FakeAllegroWysylam, SHIPMENTS_WRITE } from './allegro-wysylam-atrapa'

export { API, AUTH, FAKE_CLIENT_ID, FAKE_CLIENT_SECRET, UA } from './allegro-atrapa'
export { deliveryProposal, SHIPMENTS_READ, SHIPMENTS_WRITE } from './allegro-wysylam-atrapa'

export const ORDERS_WRITE = 'allegro:api:orders:write'
export const OFFERS_WRITE = 'allegro:api:sale:offers:write'
export const MESSAGING = 'allegro:api:messaging'

/** Wiadomość przyjęta przez atrapę Centrum wiadomości (POST /messaging/messages). */
export interface WiadomoscAtrapy {
  id: string
  threadId: string
  login: string
  orderId: string
  text: string
}

interface QtyCommand {
  qty: number
  offers: string[]
  polls: number
}
interface ShipCommand {
  polls: number
  outcome: 'SUCCESS' | 'ERROR'
  shipmentId: string | null
  input: Record<string, unknown>
}

const lost = () => {
  throw new TypeError('fetch failed (atrapa: połączenie zerwane po wysłaniu)')
}

export class FakeAllegroZapis {
  readonly wys = new FakeAllegroWysylam()
  readonly qtyCommands = new Map<string, QtyCommand>()
  /** Stan ofert po wykonanych komendach. */
  readonly stock = new Map<string, number>()
  /** Oferty, które Allegro odrzuci w komendzie stanów (zadanie FAIL). */
  readonly rejectOffers = new Set<string>()
  /** Oferty, których nie ma na koncie: zadanie FAIL jak w Allegro (komunikat + `errors[0].code` OFFER_NOT_FOUND). */
  readonly missingOffers = new Set<string>()
  readonly orderShipments = new Map<string, { id: string; waybill: string; carrierId: string; carrierName?: string }[]>()
  readonly createCommands = new Map<string, ShipCommand>()
  readonly cancelCommands = new Map<string, { polls: number; outcome: 'SUCCESS' | 'ERROR'; shipmentId: string }>()
  /** Przesyłki faktycznie utworzone (płatne etykiety) i anulowane. */
  readonly created: string[] = []
  readonly cancelled: string[] = []
  /** Wiadomości do kupujących przyjęte przez atrapę (Centrum wiadomości). */
  readonly messages: WiadomoscAtrapy[] = []
  /** Ile odczytów wyniku nowej komendy zwróci „w toku”. */
  pendingPolls = 1
  /** Wynik następnej komendy utworzenia przesyłki (potem SUCCESS). */
  nextCreateOutcome: ('SUCCESS' | 'ERROR')[] = []
  /** Kod błędu, którym Allegro odrzuca komendę utworzenia przy wyniku ERROR. */
  createErrorCode = 'INVALID_DIMENSIONS'
  /** ścieżka pola w błędzie (`errors[].path`, np. `input.receiver.company`); null = błąd bez ścieżki. */
  createErrorPath: string | null = null
  /** Treść błędu bez ścieżki (`errors[].message`, `userMessage`); null = domyślne „atrapa” bez userMessage. */
  createErrorMessage: string | null = null
  createErrorUserMessage: string | null = null
  /** Następny zapis (nie-GET) do API: błąd HTTP albo zerwanie połączenia przed/po wykonaniu. */
  writeFailures: (FakeWriteFailure | { status: number; code?: string; path?: string; message?: string; userMessage?: string })[] = []
  /** Numer nadania, który Wysyłam z Allegro nada przesyłce (null = jeszcze bez numeru). */
  waybillForNew: string | null = 'AL000111222PL'
  /** Przewoźnik w Allegro (`carrier`) nowo utworzonej przesyłki (np. INPOST = paczka nadawana w automacie, bez odbioru). */
  carrierForNew = 'ALLEGRO'
  /** Allegro przyjmuje komendę utworzenia, ale jej odczyt zwraca 404 (opóźnienie po stronie Allegro). */
  hideCreateCommands = false
  /** ile pierwszych odczytów komendy stanów zwróci `taskCount.total = 0` (zadania jeszcze niepoliczone). */
  qtyZeroTotalReads = 0
  /** kod odpowiedzi na powtórny PUT istniejącej komendy stanów (domyślnie 409). */
  repeatPutStatus = 409
  /** komendy publikacji (END / ACTIVATE) i oferty, którym Allegro odmówi zmiany publikacji (zadanie FAIL). */
  readonly pubCommands = new Map<string, { action: string; offers: string[]; polls: number; failed: Map<string, string> }>()
  readonly rejectPublication = new Set<string>()
  /**
   * ACTIVATE jak w prawdziwym Allegro (przetwarzanie asynchroniczne): po przyjęciu komendy oferta ma ACTIVATING, a ACTIVE
   * dopiero, gdy odczyt wyniku komendy pokaże ją jako skończoną (po `pendingPolls` odczytach). Domyślnie od razu ACTIVE.
   */
  aktywacjaZOpoznieniem = false
  /** ile odczytów wyniku nowej komendy publikacji zwróci „w toku”; null = jak `pendingPolls`. */
  pendingPollsPublikacji: number | null = null
  /** ile pierwszych odczytów komendy publikacji zwróci `taskCount.total = 0` (tuż po PUT, zadania niepoliczone). */
  pubZeroTotalReads = 0
  /** kod odpowiedzi na powtórny PUT istniejącej komendy publikacji (domyślnie 409; Allegro bywa 400/422). */
  repeatPutStatusPublikacji = 409

  /** Allegro skończyło komendy publikacji „po czasie” (bez odczytu wyniku przez Kompletor): opóźniona aktywacja wchodzi. */
  dokonczPublikacje(): void {
    for (const c of this.pubCommands.values()) {
      c.polls = 0
      if (c.action === 'ACTIVATE') for (const o of c.offers) if (!c.failed.has(o) && this.publicationOf(o) === 'ACTIVATING') this.setPublication(o, { status: 'ACTIVE' })
    }
  }
  /** Odbiór przez kuriera: terminy proponowane dla przesyłki (brak wpisu = `domyslneTerminy`). */
  readonly pickupTimes = new Map<string, { date: string; minTime?: string; maxTime?: string }[]>()
  domyslneTerminy: { date: string; minTime?: string; maxTime?: string }[] = [
    { date: '2026-11-23', minTime: '09:00', maxTime: '12:00' },
    { date: '2026-11-23', minTime: '12:00', maxTime: '16:00' },
    { date: '2026-11-24', minTime: '09:00', maxTime: '16:00' },
  ]
  readonly pickupCommands = new Map<string, { polls: number; outcome: 'SUCCESS' | 'ERROR'; pickupId: string | null; carrierPickupId: string | null; input: Record<string, unknown>; kod?: string }>()
  /**
   * Grupa odbioru przesyłki (brak wpisu = jedna wspólna grupa). Propozycje terminów zwracają jeden element tablicy na
   * grupę, a komenda odbioru z przesyłkami z dwóch grup kończy się ERROR `REQUIRES_SEPARATE_PICKUPS`.
   */
  readonly pickupGroup = new Map<string, string>()
  /** Odczyty szczegółów odbioru (`GET /shipment-management/pickups/{id}`): identyfikatory odbiorów. */
  readonly pickupReads: string[] = []
  /** Odbiory faktycznie zamówione (wejście komendy). */
  readonly pickups: Record<string, unknown>[] = []
  /** Wynik następnej komendy odbioru (potem SUCCESS). */
  nextPickupOutcome: ('SUCCESS' | 'ERROR')[] = []
  /** Kod błędu komend odbioru z wynikiem ERROR (null = PICKUP_TIME_NOT_AVAILABLE). */
  pickupErrorCode: string | null = null
  private seq = 0
  private readonly zeroRejected = new Set<string>()

  /**
   * oferta konta w atrapie z publikacją (status, endedAt); `stock` = stan w atrapie zapisu. `endedBy` (kto zakończył) jak
   * w Allegro jest tylko w szczególe oferty (`GET /sale/product-offers/{id}`); lista `GET /sale/offers` go nie podaje
   * (swagger: OfferListingDtoV1Publication), chyba że `endedByWLiscie`.
   */
  putOffer(id: string, status: 'ACTIVE' | 'ENDED' | 'INACTIVE' | 'ACTIVATING', qty: number, endedAt?: string, o: { endedBy?: string; endedByWLiscie?: boolean } = {}): void {
    const publication = { status, ...(endedAt ? { endedAt } : {}) }
    this.base.offers.set(id, { id, name: `Oferta ${id}`, external: { id: `SKU-${id}` }, stock: { available: qty }, publication: { ...publication, ...(o.endedBy && o.endedByWLiscie ? { endedBy: o.endedBy } : {}) } })
    this.base.productOffers.set(id, { id, name: `Oferta ${id}`, publication: { ...publication, endedBy: o.endedBy ?? null } })
    this.stock.set(id, qty)
  }

  /** publikacja w szczególe oferty (`GET /sale/product-offers/{id}`) za listą: END i ACTIVATE zmieniają obie. */
  private setPublication(id: string, publication: Record<string, unknown>): void {
    const of = this.base.offers.get(id)
    if (of) of['publication'] = { ...publication }
    const po = this.base.productOffers.get(id)
    const d = typeof po === 'object' ? po : { id }
    this.base.productOffers.set(id, { ...d, publication: { ...publication, endedBy: publication['endedBy'] ?? null } })
    // lista nie podaje endedBy (jak Allegro)
    if (of) delete (of['publication'] as Record<string, unknown>)['endedBy']
  }

  publicationOf(id: string): string | null {
    const of = this.base.offers.get(id)
    return of ? String(((of['publication'] ?? {}) as { status?: unknown }).status ?? '') : null
  }

  /** Komendy publikacji danej akcji (zapisy w Allegro). */
  pubActions(action: 'END' | 'ACTIVATE'): string[] {
    return [...this.pubCommands.values()].filter((c) => c.action === action).flatMap((c) => c.offers)
  }

  constructor() {
    this.wys.scopes.add(ORDERS_WRITE).add(OFFERS_WRITE).add(SHIPMENTS_WRITE)
  }

  get base() {
    return this.wys.base
  }
  get requests(): string[] {
    return this.base.requests
  }
  get scopes(): Set<string> {
    return this.wys.scopes
  }

  /** Zapisy (nie-GET) do API Allegro poza OAuth. */
  writes(): string[] {
    return this.base.nonGet()
  }

  /**
   * Faktury w zamówieniach (`GET /order/checkout-forms/{id}/invoices`, `POST /order/{id}/billing-documents/files`).
   * `skan` = wynik skanu antywirusowego pliku (WAITING, ACCEPTED, REJECTED); `fileName: null` = wpis faktury bez pliku.
   */
  readonly invoices = new Map<string, { id: string; invoiceNumber: string; fileName: string | null; size: number; skan: string }[]>()
  /** Zamówienia, które nie przyjmują faktury (Allegro: 422). */
  readonly bezFaktury = new Set<string>()
  /**
   * Następne odpowiedzi na wgranie faktury: kod HTTP bez zapisu, `po-zapisie:<kod>` (plik zapisany, odpowiedź z błędem),
   * `zerwane-po` (plik zapisany, odpowiedź zgubiona), `zerwane-przed` (nic nie dotarło).
   */
  invoiceFailures: (number | `po-zapisie:${number}` | 'zerwane-po' | 'zerwane-przed')[] = []

  /** Faktury zamówienia jak w Allegro (bez danych nabywcy). */
  private obsluzFaktury(method: string, p: string, init: Parameters<FetchLike>[1]): Response | null {
    const odczyt = /^\/order\/checkout-forms\/([^/]+)\/invoices$/.exec(p)
    const zapis = /^\/order\/([^/]+)\/billing-documents\/files$/.exec(p)
    if (!odczyt && !zapis) return null
    this.base.requests.push(`${method} ${p}`)
    const headers = new Headers(init?.headers)
    if (!this.base.authorized(headers)) return json(401, { error: 'invalid_token' })
    if (odczyt && method === 'GET') {
      const id = decodeURIComponent(odczyt[1]!)
      if (!this.base.forms.has(id)) return json(404, { errors: [{ code: 'NOT_FOUND' }] })
      const lista = this.invoices.get(id) ?? []
      return json(200, { invoices: lista.map((f) => ({ id: f.id, invoiceNumber: f.invoiceNumber, file: f.fileName === null ? null : { name: f.fileName, securityVerification: { status: f.skan } } })), hasExternalInvoices: false })
    }
    if (!zapis || method !== 'POST') return json(405, { errors: [{ code: 'METHOD_NOT_ALLOWED' }] })
    if (!this.scopes.has(ORDERS_WRITE)) return json(403, { errors: [{ code: 'ACCESS_DENIED' }] })
    const body = init?.body
    if (!(body instanceof FormData)) return json(415, { errors: [{ code: 'UNSUPPORTED_MEDIA_TYPE' }] })
    const id = decodeURIComponent(zapis[1]!)
    const f = this.invoiceFailures.shift()
    if (f === 'zerwane-przed') lost()
    if (typeof f === 'number') return json(f, { errors: [{ code: 'ATRAPA' }] })
    if (!this.base.forms.has(id)) return json(404, { errors: [{ code: 'NOT_FOUND' }] })
    if (this.bezFaktury.has(id)) return json(422, { errors: [{ code: 'INVOICE_NOT_ALLOWED' }] })
    const plik = body.get('file')
    const numer = body.get('invoiceNumber')
    if (typeof numer !== 'string' || !numer) return json(400, { errors: [{ code: 'INVOICE_NUMBER_REQUIRED' }] })
    if (!(plik instanceof Blob) || !plik.size) return json(422, { errors: [{ code: 'EMPTY_FILE' }] })
    if (plik.size > 3 * 1024 * 1024) return json(413, { errors: [{ code: 'FILE_TOO_LARGE' }] })
    const nazwa = plik instanceof File ? plik.name : 'plik.pdf'
    const lista = this.invoices.get(id) ?? []
    if (lista.some((x) => x.fileName === nazwa)) return json(409, { errors: [{ code: 'DUPLICATE_FILE_NAME' }] })
    const nowa = { id: `inv-${++this.seq}`, invoiceNumber: numer, fileName: nazwa, size: plik.size, skan: 'WAITING' }
    this.invoices.set(id, [...lista, nowa])
    if (f === 'zerwane-po') lost()
    if (typeof f === 'string') return json(Number(f.slice('po-zapisie:'.length)), { errors: [{ code: 'ATRAPA' }] })
    return json(201, { id: nowa.id })
  }

  /** Wgrania faktur (żądania zapisu) przyjęte albo odrzucone przez atrapę. */
  wgraniaFaktur(): string[] {
    return this.requests.filter((r) => r.startsWith('POST /order/') && r.endsWith('/billing-documents/files'))
  }

  fetch: FetchLike = async (url, init) => {
    const u = new URL(url)
    const method = (init?.method ?? 'GET').toUpperCase()
    const p = u.pathname
    const faktura = u.origin === API ? this.obsluzFaktury(method, p, init) : null
    if (faktura) return faktura
    const mine =
      u.origin === API &&
      (p.startsWith('/sale/offer-quantity-change-commands') ||
        p.startsWith('/sale/offer-publication-commands') ||
        /^\/order\/checkout-forms\/[^/]+\/(fulfillment|shipments)$/.test(p) ||
        /^\/shipment-management\/shipments\/(create|cancel)-commands/.test(p) ||
        p.startsWith('/shipment-management/pickup') ||
        p === '/shipment-management/label' ||
        p === '/messaging/messages')
    if (!mine) return this.wys.fetch(url, init)
    this.base.requests.push(`${method} ${p}`)
    const headers = new Headers(init?.headers)
    if (!this.base.authorized(headers)) return json(401, { error: 'invalid_token' })
    if (method !== 'GET' && headers.get('content-type') !== 'application/vnd.allegro.public.v1+json') return json(415, { errors: [{ code: 'UNSUPPORTED_MEDIA_TYPE' }] })
    let body: Record<string, unknown> = {}
    if (init?.body) body = JSON.parse(String(init.body)) as Record<string, unknown>
    let after: 'lost' | null = null
    if (method !== 'GET') {
      const f = this.writeFailures.shift()
      if (f !== undefined) {
        // z `path` błąd niesie nazwę pola, a treść powtarza zawartość żądania (jak Allegro: dane osoby)
        if (typeof f === 'object') return json(f.status, { errors: [{ code: f.code ?? 'ATRAPA', ...(f.path ? { path: f.path, message: `atrapa ${JSON.stringify(body).slice(0, 2000)}`, userMessage: JSON.stringify(body).slice(0, 2000) } : { ...(f.message ? { message: f.message } : {}), ...(f.userMessage ? { userMessage: f.userMessage } : {}) }) }] })
        if (f === 'PRZEJSCIOWY') return json(503, { errors: [{ code: 'ATRAPA' }] })
        if (f === 'TRWALY') return json(400, { errors: [{ code: 'VALIDATION_ERROR' }] })
        if (f === 'NIEJEDNOZNACZNY_NIEWYKONANY') lost()
        after = 'lost'
      }
    }
    const r = this.handle(method, p, u.searchParams, body)
    if (after === 'lost') lost()
    return r
  }

  /** Adres odbioru wg `AddressDto`: wymagane ulica, miasto, kod, kraj, e-mail i telefon z prefiksem; null = poprawny. */
  private zlyAdres(a: unknown): string | null {
    const o = (a ?? {}) as Record<string, unknown>
    for (const k of ['street', 'city', 'postalCode', 'countryCode', 'email', 'phone']) if (!o[k]) return `address.${k}`
    if (!o['name'] && !o['company']) return 'address.name'
    if (!/^(\+|00)[1-9]\d{0,2}([ -]*\d){7,14}$/.test(String(o['phone']))) return 'address.phone'
    return null
  }

  private handle(method: string, p: string, q: URLSearchParams, body: Record<string, unknown>): Response {
    const scope = (s: string) => this.scopes.has(s)
    // ── stany
    let m = /^\/sale\/offer-quantity-change-commands\/([^/]+)(\/tasks)?$/.exec(p)
    if (m) {
      const id = m[1]!
      if (method === 'PUT') {
        if (!scope(OFFERS_WRITE)) return json(403, { errors: [{ code: 'ACCESS_DENIED' }] })
        if (this.qtyCommands.has(id)) return json(this.repeatPutStatus, { errors: [{ code: this.repeatPutStatus === 409 ? 'CONFLICT' : 'VALIDATION_ERROR' }] })
        const value = (body['modification'] as { value: number }).value
        const offers = ((body['offerCriteria'] as { offers: { id: string }[] }[])[0]?.offers ?? []).map((o) => o.id)
        if (offers.length > 1000) return json(422, { errors: [{ code: 'TOO_MANY_OFFERS' }] })
        this.qtyCommands.set(id, { qty: value, offers, polls: this.pendingPolls })
        for (const o of offers) {
          // jak Allegro: aktywna oferta nie przyjmuje ilości 0 (INVALID_OFFER_QUANTITY)
          if (value === 0 && this.publicationOf(o) === 'ACTIVE') this.zeroRejected.add(`${id}:${o}`)
          else if (!this.rejectOffers.has(o) && !this.missingOffers.has(o)) {
            this.stock.set(o, value)
            const of = this.base.offers.get(o)
            if (of) of['stock'] = { available: value }
          }
        }
        return json(201, { id, taskCount: { total: offers.length, success: 0, failed: 0 } })
      }
      const c = this.qtyCommands.get(id)
      if (!c) return json(404, { errors: [{ code: 'NOT_FOUND' }] })
      const failed = c.offers.filter((o) => this.rejectOffers.has(o) || this.missingOffers.has(o) || this.zeroRejected.has(`${id}:${o}`))
      if (m[2]) {
        const all = c.offers.map((o) =>
          this.zeroRejected.has(`${id}:${o}`)
            ? { offer: { id: o }, status: 'FAIL', message: 'INVALID_OFFER_QUANTITY' }
            : this.missingOffers.has(o)
              ? { offer: { id: o }, status: 'FAIL', message: 'EXCEPTION_DURING_OFFER_QUANTITY_UPDATE', errors: [{ code: 'OFFER_NOT_FOUND' }] }
              : { offer: { id: o }, status: failed.includes(o) ? 'FAIL' : 'SUCCESS', message: failed.includes(o) ? 'Oferta zakończona' : '' },
        )
        const off = Number(q.get('offset') ?? 0)
        const lim = Number(q.get('limit') ?? 100)
        return json(200, { tasks: all.slice(off, off + lim) })
      }
      if (this.qtyZeroTotalReads > 0) {
        this.qtyZeroTotalReads--
        return json(200, { id, taskCount: { total: 0, success: 0, failed: 0 } })
      }
      if (c.polls > 0) {
        c.polls--
        return json(200, { id, taskCount: { total: c.offers.length, success: 0, failed: 0 } })
      }
      return json(200, { id, taskCount: { total: c.offers.length, success: c.offers.length - failed.length, failed: failed.length } })
    }
    // ── publikacja ofert: END / ACTIVATE
    m = /^\/sale\/offer-publication-commands\/([^/]+)(\/tasks)?$/.exec(p)
    if (m) {
      const id = m[1]!
      if (method === 'PUT') {
        if (!scope(OFFERS_WRITE)) return json(403, { errors: [{ code: 'ACCESS_DENIED' }] })
        if (this.pubCommands.has(id)) return json(this.repeatPutStatusPublikacji, { errors: [{ code: this.repeatPutStatusPublikacji === 409 ? 'CONFLICT' : 'VALIDATION_ERROR' }] })
        const action = String((body['publication'] as { action?: unknown } | undefined)?.action ?? '')
        if (action !== 'END' && action !== 'ACTIVATE') return json(422, { errors: [{ code: 'VALIDATION_ERROR' }] })
        const offers = ((body['offerCriteria'] as { offers: { id: string }[] }[])[0]?.offers ?? []).map((o) => o.id)
        const failed = new Map<string, string>()
        for (const o of offers) {
          const of = this.base.offers.get(o)
          if (!of || this.rejectPublication.has(o)) failed.set(o, 'Odmowa zmiany publikacji (atrapa)')
          else if (action === 'ACTIVATE' && (this.stock.get(o) ?? Number(((of['stock'] ?? {}) as { available?: unknown }).available ?? 0)) <= 0) failed.set(o, 'Oferta bez liczby przedmiotów')
          // zakończenie przez sprzedającego (komenda END) = endedBy USER, jak w Allegro
          else this.setPublication(o, action === 'END' ? { status: 'ENDED', endedAt: new Date(this.base.clock()).toISOString(), endedBy: 'USER' } : { status: this.aktywacjaZOpoznieniem ? 'ACTIVATING' : 'ACTIVE' })
        }
        this.pubCommands.set(id, { action, offers, polls: this.pendingPollsPublikacji ?? this.pendingPolls, failed })
        return json(201, { id, taskCount: { total: offers.length, success: 0, failed: 0 } })
      }
      const c = this.pubCommands.get(id)
      if (!c) return json(404, { errors: [{ code: 'NOT_FOUND' }] })
      if (m[2]) return json(200, { tasks: c.offers.map((o) => ({ offer: { id: o }, status: c.failed.has(o) ? 'FAIL' : 'SUCCESS', message: c.failed.get(o) ?? '' })) })
      if (this.pubZeroTotalReads > 0) {
        this.pubZeroTotalReads--
        return json(200, { id, taskCount: { total: 0, success: 0, failed: 0 } })
      }
      if (c.polls > 0) {
        c.polls--
        return json(200, { id, taskCount: { total: c.offers.length, success: 0, failed: 0 } })
      }
      // opóźniona aktywacja kończy się razem z komendą
      if (c.action === 'ACTIVATE') for (const o of c.offers) if (!c.failed.has(o) && this.publicationOf(o) === 'ACTIVATING') this.setPublication(o, { status: 'ACTIVE' })
      return json(200, { id, taskCount: { total: c.offers.length, success: c.offers.length - c.failed.size, failed: c.failed.size } })
    }
    // ── status realizacji
    m = /^\/order\/checkout-forms\/([^/]+)\/fulfillment$/.exec(p)
    if (m && method === 'PUT') {
      if (!scope(ORDERS_WRITE)) return json(403, { errors: [{ code: 'ACCESS_DENIED' }] })
      const f = this.base.forms.get(m[1]!)
      if (!f) return json(404, { errors: [{ code: 'NOT_FOUND' }] })
      f['fulfillment'] = { status: String(body['status']) }
      f['updatedAt'] = new Date(this.base.clock()).toISOString()
      return new Response(null, { status: 204 })
    }
    // ── numery nadania w zamówieniu
    m = /^\/order\/checkout-forms\/([^/]+)\/shipments$/.exec(p)
    if (m) {
      const id = m[1]!
      if (!this.base.forms.has(id)) return json(404, { errors: [{ code: 'NOT_FOUND' }] })
      const list = this.orderShipments.get(id) ?? []
      if (method === 'GET') return json(200, { shipments: list })
      if (!scope(ORDERS_WRITE)) return json(403, { errors: [{ code: 'ACCESS_DENIED' }] })
      if (!body['waybill'] || !body['carrierId'] || !Array.isArray(body['lineItems'])) return json(422, { errors: [{ code: 'VALIDATION_ERROR' }] })
      const s = { id: `sh-${++this.seq}`, waybill: String(body['waybill']), carrierId: String(body['carrierId']), ...(body['carrierName'] ? { carrierName: String(body['carrierName']) } : {}) }
      this.orderShipments.set(id, [...list, s])
      return json(201, s)
    }
    // ── Wysyłam z Allegro
    if (p === '/shipment-management/shipments/create-commands' && method === 'POST') {
      if (!scope(SHIPMENTS_WRITE)) return json(403, { errors: [{ code: 'ACCESS_DENIED' }] })
      const id = String(body['commandId'] ?? '')
      if (this.createCommands.has(id)) return json(409, { errors: [{ code: 'COMMAND_ALREADY_EXISTS' }] })
      const input = (body['input'] ?? {}) as Record<string, unknown>
      if (!input['receiver'] || !Array.isArray(input['packages'])) return json(422, { errors: [{ code: 'VALIDATION_ERROR' }] })
      // Allegro od 01.10.2026 odrzuca obecny telefon nadawcy albo odbiorcy bez prefiksu
      // kraju; brak pola przepuszczamy (to rozstrzyga prawdziwe Allegro)
      for (const k of ['sender', 'receiver']) {
        const tel = ((input[k] ?? {}) as Record<string, unknown>)['phone']
        if (tel !== undefined && tel !== null && tel !== '' && !/^\+\d{8,15}$/.test(String(tel))) return json(422, { errors: [{ code: 'VALIDATION_ERROR', path: `input.${k}.phone` }] })
      }
      const outcome = this.nextCreateOutcome.shift() ?? 'SUCCESS'
      let shipmentId: string | null = null
      if (outcome === 'SUCCESS') {
        shipmentId = `00000000-0000-4000-9000-${String(++this.seq).padStart(12, '0')}`
        this.created.push(shipmentId)
        // pola jak `ShipmentDto` Allegro: `carrier` = {carrierId} do historii statusów, `canceledDate` null
        this.wys.shipments.set(shipmentId, { id: shipmentId, carrier: this.carrierForNew, canceledDate: null, packages: [{ waybill: this.waybillForNew }] })
      }
      this.createCommands.set(id, { polls: this.pendingPolls, outcome, shipmentId, input })
      return json(201, { commandId: id })
    }
    m = /^\/shipment-management\/shipments\/(create|cancel)-commands\/([^/]+)$/.exec(p)
    if (m && method === 'GET') {
      const c = m[1] === 'create' ? (this.hideCreateCommands ? undefined : this.createCommands.get(m[2]!)) : this.cancelCommands.get(m[2]!)
      if (!c) return json(404, { errors: [{ code: 'NOT_FOUND' }] })
      if (c.polls > 0) {
        c.polls--
        return json(200, { commandId: m[2], status: 'IN_PROGRESS' })
      }
      if (c.outcome === 'ERROR') {
        // z `createErrorPath` błąd niesie nazwę pola, a treści (message, userMessage, details) powtarzają
        // wartość pola z komendy jak prawdziwe Allegro, żeby testy pilnowały, że wartość nie wychodzi w komunikacie
        if (!this.createErrorPath || !('input' in c)) return json(200, { commandId: m[2], status: 'ERROR', errors: [{ code: this.createErrorCode, message: this.createErrorMessage ?? 'atrapa', ...(this.createErrorUserMessage ? { userMessage: this.createErrorUserMessage } : {}) }] })
        const wartosc = this.createErrorPath.replace(/^input\./, '').split('.').reduce<unknown>((o, k) => (o && typeof o === 'object' ? (o as Record<string, unknown>)[k] : undefined), c.input)
        const echo = `Wartość „${String(wartosc)}” jest za długa`
        return json(200, { commandId: m[2], status: 'ERROR', errors: [{ code: this.createErrorCode, message: echo, userMessage: echo, details: String(wartosc), path: this.createErrorPath }] })
      }
      return json(200, { commandId: m[2], status: 'SUCCESS', shipmentId: c.shipmentId })
    }
    if (p === '/shipment-management/shipments/cancel-commands' && method === 'POST') {
      if (!scope(SHIPMENTS_WRITE)) return json(403, { errors: [{ code: 'ACCESS_DENIED' }] })
      const id = String(body['commandId'] ?? '')
      if (this.cancelCommands.has(id)) return json(409, { errors: [{ code: 'COMMAND_ALREADY_EXISTS' }] })
      const shipmentId = String((body['input'] as Record<string, unknown> | undefined)?.['shipmentId'] ?? '')
      const ok = this.created.includes(shipmentId) && !this.cancelled.includes(shipmentId)
      if (ok) {
        this.cancelled.push(shipmentId)
        const s = this.wys.shipments.get(shipmentId)
        if (s) s['canceledDate'] = new Date(this.base.clock()).toISOString()
      }
      this.cancelCommands.set(id, { polls: this.pendingPolls, outcome: ok ? 'SUCCESS' : 'ERROR', shipmentId })
      return json(201, { commandId: id })
    }
    // ── odbiór przez kuriera
    if (p === '/shipment-management/pickup-proposals' && method === 'POST') {
      if (!scope(SHIPMENTS_WRITE)) return json(403, { errors: [{ code: 'ACCESS_DENIED' }] })
      const ids = Array.isArray(body['shipmentIds']) ? (body['shipmentIds'] as string[]) : []
      const blad = this.zlyAdres(body['address'])
      if (!ids.length || ids.length > 100 || blad) return json(400, { errors: [{ code: 'VALIDATION_ERROR', path: blad ?? 'shipmentIds' }] })
      const grupy = new Map<string, string[]>()
      for (const id of ids) grupy.set(this.pickupGroup.get(id) ?? '', [...(grupy.get(this.pickupGroup.get(id) ?? '') ?? []), id])
      return json(200, [...grupy.values()].map((g) => ({ proposals: g.map((id) => ({ shipmentId: id, pickupTimes: this.pickupTimes.get(id) ?? this.domyslneTerminy })), address: body['address'] })))
    }
    if (p === '/shipment-management/pickups/create-commands' && method === 'POST') {
      if (!scope(SHIPMENTS_WRITE)) return json(403, { errors: [{ code: 'ACCESS_DENIED' }] })
      const id = String(body['commandId'] ?? '')
      if (this.pickupCommands.has(id)) return json(409, { errors: [{ code: 'COMMAND_ALREADY_EXISTS' }] })
      const input = (body['input'] ?? {}) as Record<string, unknown>
      const pt = (input['pickupTime'] ?? {}) as Record<string, unknown>
      const blad = this.zlyAdres(input['address'])
      if (!Array.isArray(input['shipmentIds']) || !(input['shipmentIds'] as unknown[]).length || !pt['date'] || blad) return json(400, { errors: [{ code: 'VALIDATION_ERROR', path: blad ?? 'input' }] })
      const wGrupach = new Set((input['shipmentIds'] as string[]).map((x) => this.pickupGroup.get(x) ?? ''))
      const osobne = wGrupach.size > 1
      const outcome = osobne ? 'ERROR' : (this.nextPickupOutcome.shift() ?? 'SUCCESS')
      const n = ++this.seq
      if (outcome === 'SUCCESS') this.pickups.push(input)
      this.pickupCommands.set(id, { polls: this.pendingPolls, outcome, pickupId: outcome === 'SUCCESS' ? `00000000-0000-4000-8000-${String(n).padStart(12, '0')}` : null, carrierPickupId: outcome === 'SUCCESS' ? `CP${n}` : null, input, ...(osobne ? { kod: 'REQUIRES_SEPARATE_PICKUPS' } : outcome === 'ERROR' && this.pickupErrorCode ? { kod: this.pickupErrorCode } : {}) })
      return json(200, { commandId: id, input })
    }
    m = /^\/shipment-management\/pickups\/create-commands\/([^/]+)$/.exec(p)
    if (m && method === 'GET') {
      if (!scope(SHIPMENTS_WRITE)) return json(403, { errors: [{ code: 'ACCESS_DENIED' }] })
      const c = this.pickupCommands.get(m[1]!)
      if (!c) return new Response(null, { status: 404 })
      if (c.polls > 0) {
        c.polls--
        return json(200, { commandId: m[1], status: 'IN_PROGRESS' })
      }
      if (c.outcome === 'ERROR') return json(200, { commandId: m[1], status: 'ERROR', errors: [{ code: c.kod ?? 'PICKUP_TIME_NOT_AVAILABLE', message: 'atrapa' }] })
      return json(200, { commandId: m[1], status: 'SUCCESS', pickupId: c.pickupId, carrierPickupId: c.carrierPickupId, errors: [] })
    }
    m = /^\/shipment-management\/pickups\/([^/]+)$/.exec(p)
    if (m && method === 'GET' && m[1] !== 'create-commands') {
      if (!scope(SHIPMENTS_WRITE)) return json(403, { errors: [{ code: 'ACCESS_DENIED' }] })
      this.pickupReads.push(m[1]!)
      const c = [...this.pickupCommands.values()].find((x) => x.pickupId === m![1] && x.outcome === 'SUCCESS')
      if (!c) return json(404, { errors: [{ code: 'NOT_FOUND' }] })
      return json(200, { id: c.pickupId, carrierPickupId: c.carrierPickupId, carrier: 'ALLEGRO', shipmentIds: c.input['shipmentIds'] })
    }
    // ── Centrum wiadomości: nowa wiadomość do kupującego przypięta do zamówienia (NewMessage: recipient, order, text)
    if (p === '/messaging/messages' && method === 'POST') {
      if (!scope(MESSAGING)) return json(403, { errors: [{ code: 'ACCESS_DENIED' }] })
      const login = String((body['recipient'] as Record<string, unknown> | undefined)?.['login'] ?? '')
      const orderId = String((body['order'] as Record<string, unknown> | undefined)?.['id'] ?? '')
      const text = typeof body['text'] === 'string' ? body['text'] : ''
      if (!login || !orderId || !text || text.length > 2000) return json(422, { errors: [{ code: 'VALIDATION_ERROR' }] })
      if (!this.base.forms.has(orderId)) return json(404, { errors: [{ code: 'NOT_FOUND' }] })
      // id wątku nieprzezroczyste jak w Allegro (bez loginu kupującego)
      const n = this.messages.length + 1
      const w = { id: `msg-${n}`, threadId: `watek-${(n * 7919).toString(36).padStart(6, '0')}`, login, orderId, text }
      this.messages.push(w)
      return json(201, { id: w.id, status: 'VERIFYING', thread: { id: w.threadId }, text: w.text, relatesTo: { order: { id: orderId }, offer: null } })
    }
    if (p === '/shipment-management/label' && method === 'POST') {
      if (!scope(SHIPMENTS_WRITE)) return json(403, { errors: [{ code: 'ACCESS_DENIED' }] })
      const ids = Array.isArray(body['shipmentIds']) ? (body['shipmentIds'] as string[]) : []
      if (!ids.length || ids.some((i) => !this.created.includes(i))) return json(404, { errors: [{ code: 'NOT_FOUND' }] })
      return new Response(Buffer.from('%PDF-1.4 atrapa etykiety'), { status: 200, headers: { 'Content-Type': 'application/pdf' } })
    }
    return json(404, {})
  }
}
