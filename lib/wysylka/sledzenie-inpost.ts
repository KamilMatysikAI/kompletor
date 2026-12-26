// śledzenie paczek InPost nadanych przez Base Courier prosto z publicznego śledzenia InPost (`GET /v1/tracking/<numer>`,
// bez klucza), sam odczyt. Base Courier potrafi zamrozić status paczki InPost (odczyt 22.12.2026: paczki dawno odebrane
// albo zwrócone stały tam na `adopted_at_source_branch` i `ready_to_pickup`) i nie podaje stanu na osi, więc paczka
// „wisiała” w drodze bez końca.
//
// Zasada: przesyłka modułu `basecourier.zapis.v1` z przewoźnikiem InPost (Paczkomaty albo kurier) i numerem nadania
// InPost (24 cyfry) jest pytana w InPost. Decyzja po module, przewoźniku i kształcie numeru, bez heurystyk po nazwach.
// Paczki nadane własnym kontem InPost mają swój moduł (ShipX) i tędy nie idą. Numer nieznany w InPost, nieczytelna
// odpowiedź = dotychczasowa droga (moduł przesyłki, czyli Base Courier). Błąd InPost: paczka jeszcze nieprzekazana idzie
// drogą modułu, a paczka już przekazana czeka do następnego przebiegu (`nieudany`), bo zamrożony status z Base Courier
// dopisałby do historii stan sprzed kilku dni.
//
// Zwrot z historii: InPost po `returned_to_sender` potrafi pokazać `delivered` (paczka oddana nadawcy), więc gdy w
// `tracking_details` jest zdarzenie zwrotne, paczka jest zwrotem bez względu na bieżący status.
//
// Odporność w przebiegu: 3 błędy (sieć, limit czasu, 429, 5xx, inna odmowa) wyłączają InPost do końca przebiegu, żeby
// przebieg nie wydłużał się o kolejne limity czasu. Błędy trafiają do logu serwera
// i jedną linią do wyniku przebiegu (Job.lastError). Z odpowiedzi czytamy tylko kody statusów i czasy: nic więcej nie
// trafia do wyniku ani do logu (odpowiedź może nieść dane punktu i odbiorcy).
import type { Carrier, Shipment } from '@prisma/client'
import { BASE_COURIER_ZAPIS_KEY } from '../adaptery/basecourier-zapis'
import { SHIPX_PRZEKAZANA, stanDrogiShipX, stanShipX } from '../adaptery/inpost-zapis'
import type { OdczytPrzesylki, StanPrzesylki } from '../adaptery/kontrakt'
import { obiekt } from '../pomocniki/json'
import { fetchWithTimeout, type FetchLike, type RetryOptions, SourceError, withRetry } from '../zrodla/http'

/** Publiczne śledzenie InPost: numer nadania dopisywany na końcu ścieżki. */
export const INPOST_SLEDZENIE_URL = 'https://api-shipx-pl.easypack24.net/v1/tracking'
/** Tylko https w domenach InPost, bez portu, zapytania i fragmentu. */
export const INPOST_SLEDZENIE_URL_RE = /^https:\/\/([a-z0-9-]+\.)*(easypack24\.net|inpost\.pl)(\/[A-Za-z0-9._/-]*)?$/
/** Przewoźnicy, których paczki z Base Courier pytamy w InPost. */
export const PRZEWOZNICY_INPOST: readonly Carrier[] = ['PACZKOMATY', 'INPOST_KURIER']
/** Numer nadania InPost. */
export const NUMER_INPOST_RE = /^\d{24}$/
/** Po tylu błędach InPost w jednym przebiegu reszta przesyłek idzie drogą modułu. */
export const INPOST_BLEDY_DO_WYLACZENIA = 3
/** Limit czasu jednego żądania w przebiegu śledzenia (przebieg pyta do 100 przesyłek). */
export const INPOST_SLEDZENIE_TIMEOUT_MS = 15_000
/** Większej odpowiedzi nie czytamy (historia jednej paczki to kilka KB). */
export const INPOST_MAKS_ODPOWIEDZI = 1024 * 1024

const STATUS_RE = /^[a-z][a-z0-9_]{0,59}$/
const CZAS_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}[0-9:.]*(Z|[+-]\d{2}:?\d{2})?$/
const krotko = (s: string) => s.replace(/\s+/g, ' ').trim().slice(0, 200)

/** Status po przekazaniu paczki do InPost (`delivered` jest na liście). */
const poPrzekazaniu = (status: string) => SHIPX_PRZEKAZANA.has(status) || status.startsWith('undelivered')

/**
 * Odczyt z treści odpowiedzi InPost (czysta funkcja): stan z bieżącego `status`, czas najnowszego i pierwszego zdarzenia
 * po przekazaniu z `tracking_details`. Kolejność zdarzeń liczona z ich czasów, nie z pozycji na liście; wpis bez kodu albo
 * czytelnego czasu pominięty. Zdarzenie zwrotne w historii = zwrot (kod i czas tego zdarzenia), także gdy bieżący status
 * to `delivered`. Brak statusu, status spoza kształtu kodu albo status nieznany osi i kontraktowi = null.
 */
function odczytZTresci(tresc: unknown): OdczytPrzesylki | null {
  const o = obiekt(tresc)
  const status = o['status']
  if (typeof status !== 'string' || !STATUS_RE.test(status)) return null
  const zdarzenia = (Array.isArray(o['tracking_details']) ? o['tracking_details'] : [])
    .flatMap((x) => {
      const z = obiekt(x)
      const kod = z['status']
      const czas = z['datetime']
      if (typeof kod !== 'string' || !STATUS_RE.test(kod) || typeof czas !== 'string' || !CZAS_RE.test(czas)) return []
      const ms = Date.parse(czas)
      return Number.isFinite(ms) ? [{ kod, czas, ms }] : []
    })
    .sort((a, b) => a.ms - b.ms)
  const przekazanaO = zdarzenia.find((z) => poPrzekazaniu(z.kod))?.czas ?? null
  const stanDrogi = stanDrogiShipX(status)
  // najnowsze zdarzenie zwrotne; bieżący status zwrotny idzie zwykłą drogą niżej
  const zwrot = stanDrogi === 'ZWROT' ? undefined : zdarzenia.findLast((z) => stanDrogiShipX(z.kod) === 'ZWROT')
  if (zwrot) return { stan: 'PRZEKAZANA', status, stanDrogi: 'ZWROT', kod: zwrot.kod, czas: zwrot.czas, przekazanaO }
  let stan: StanPrzesylki = stanShipX(status)
  if (stan === 'NIEZNANY') {
    // kod znany osi, a nie kontraktowi: stan kontraktu z osi; nieznany obu = droga modułu
    if (stanDrogi === 'NIEZNANY' || stanDrogi === 'UTWORZONA' || stanDrogi === 'ANULOWANA') return null
    stan = stanDrogi === 'DORECZONA' ? 'DORECZONA' : 'PRZEKAZANA'
  }
  return { stan, status, stanDrogi, kod: status, czas: zdarzenia.at(-1)?.czas ?? null, przekazanaO }
}

/** Kod statusu z odpowiedzi, której nie dało się odczytać (nowy kod InPost), do logu serwera; null = kodu nie ma albo nie wygląda jak kod. */
function nieznanyStatus(tresc: unknown): string | null {
  const status = obiekt(tresc)['status']
  return typeof status === 'string' && STATUS_RE.test(status) ? status : null
}

/**
 * Śledzenie InPost na jeden przebieg: licznik błędów i wyłączenie do końca przebiegu. `odczyt` zwraca null, gdy
 * przesyłki nie pytamy w InPost albo InPost nie dał wyniku; `nieudany` mówi, czy powodem był błąd albo wyłączenie
 * (host wtedy nie cofa przekazanej paczki do drogi modułu).
 */
export class SledzenieInpostPrzebiegu {
  private readonly url: string
  private wylaczone = false
  private bledy = 0
  private pierwszyBlad: string | null = null
  private bladOstatniego = false

  constructor(private readonly opts: { fetch?: FetchLike; url?: string; timeoutMs?: number; retry?: RetryOptions } = {}) {
    const url = opts.url ?? INPOST_SLEDZENIE_URL
    if (!INPOST_SLEDZENIE_URL_RE.test(url)) throw new Error('Zły adres śledzenia InPost (tylko https w domenie easypack24.net albo inpost.pl)')
    this.url = url.replace(/\/+$/, '')
  }

  /** Czy przesyłkę pytamy w InPost (Base Courier, przewoźnik InPost, numer InPost, InPost nie wyłączony w tym przebiegu). */
  dotyczy(s: Pick<Shipment, 'adapterKey' | 'carrier' | 'trackingNumber'>): boolean {
    return !this.wylaczone && this.pasuje(s)
  }

  /** Przesyłka z tych pytanych w InPost (bez względu na wyłączenie w przebiegu). */
  private pasuje(s: Pick<Shipment, 'adapterKey' | 'carrier' | 'trackingNumber'>): boolean {
    return s.adapterKey === BASE_COURIER_ZAPIS_KEY && PRZEWOZNICY_INPOST.includes(s.carrier) && !!s.trackingNumber && NUMER_INPOST_RE.test(s.trackingNumber)
  }

  /**
   * Czy przesyłka z tych pytanych w InPost została bez wyniku przez błąd ostatniego `odczyt` albo wyłączenie InPost w
   * przebiegu (a nie dlatego, że InPost jej nie zna). Pytać zaraz po `odczyt` tej samej przesyłki.
   */
  nieudany(s: Pick<Shipment, 'adapterKey' | 'carrier' | 'trackingNumber'>): boolean {
    return this.pasuje(s) && (this.wylaczone || this.bladOstatniego)
  }

  async odczyt(s: Pick<Shipment, 'adapterKey' | 'carrier' | 'trackingNumber' | 'reference'>): Promise<OdczytPrzesylki | null> {
    this.bladOstatniego = false
    if (!this.dotyczy(s)) return null
    try {
      const tresc = await withRetry(() => this.pobierz(s.trackingNumber!), this.opts.retry ?? { attempts: 2, baseDelayMs: 1_000 })
      const wynik = odczytZTresci(tresc)
      const nieznany = wynik ? null : nieznanyStatus(tresc)
      if (nieznany) console.warn(`[sledzenie-inpost] ${s.reference}: nieznany kod statusu: ${nieznany}`)
      return wynik
    } catch (e) {
      const m = e instanceof Error ? krotko(e.message) : 'błąd'
      this.bledy++
      this.bladOstatniego = true
      this.pierwszyBlad ??= m
      console.error(`[sledzenie-inpost] ${s.reference}: ${m}`)
      if (this.bledy >= INPOST_BLEDY_DO_WYLACZENIA) this.wylaczone = true
      return null
    }
  }

  /** Jedno żądanie, treść odpowiedzi. 404 (InPost nie zna numeru) i nieczytelna treść = null; reszta odmów i sieć = SourceError. */
  private async pobierz(numer: string): Promise<unknown> {
    const res = await fetchWithTimeout(
      this.opts.fetch ?? fetch,
      `${this.url}/${numer}`,
      { method: 'GET', redirect: 'error', headers: { Accept: 'application/json' } },
      this.opts.timeoutMs ?? INPOST_SLEDZENIE_TIMEOUT_MS,
      { maxBajtow: INPOST_MAKS_ODPOWIEDZI },
    )
    if (!res.ok) {
      await res.body?.cancel().catch(() => undefined)
      if (res.status === 404) return null
      throw new SourceError(`HTTP ${res.status}`, res.status === 429 || res.status >= 500, res.status)
    }
    const tekst = await res.text()
    try {
      return JSON.parse(tekst)
    } catch {
      return null
    }
  }

  /** Jedna linia do wyniku przebiegu, gdy InPost zawiódł (null = bez błędów). */
  podsumowanieBledow(): string | null {
    if (!this.bledy) return null
    // najwyżej INPOST_BLEDY_DO_WYLACZENIA (3) na przebieg, więc bez formy „odczytów”
    return `Śledzenie InPost: ${this.bledy} ${this.bledy === 1 ? 'odczyt nieudany' : 'odczyty nieudane'}${this.wylaczone ? ', InPost pominięty do końca przebiegu' : ''}; paczki przekazane czekają do następnego przebiegu, pozostałe poszły drogą modułu (pierwszy błąd: ${this.pierwszyBlad})`
  }
}
