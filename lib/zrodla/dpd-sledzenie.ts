// DPD Polska: zdarzenia przesyłki z usługi DPDInfoServices (SOAP), TYLKO DO ODCZYTU. Jedyna metoda:
// `getEventsForWaybillV1(waybill, eventsSelectType, language, authDataV1)` → `CustomerEventsResponseV3` z listą
// `eventsList` (pola `businessCode`, `waybill`, `description`, `eventTime`, …). Źródło: „DPDInfoServices. Specyfikacja
// biznesowa”, wersja 1.0.7 z 06.02.2015, rozdz. 9.1.6 i 10 (przestrzeń nazw `http://events.dpdinfoservices.dpd.com.pl/`,
// przykładowe koperty w rozdz. 11). Klient przeniesiony (gałąź main) na gałąź produkcji.
// odczyt 20.11.2026 potwierdził adres usługi
// (`DPD_INFO_URL`) i logowanie danymi konta DPDServices (login, hasło, kanał = masterFid), także dla paczek nadanych
// przez Base Courier (inny płatnik). [NIEPEWNE] Zachowanie przy nieznanym numerze listu (pusta lista czy Fault).
// Adres przyjmujemy tylko https w domenie dpd.com.pl (login i hasło nie mogą pójść gdzie indziej).
import { elementy, escXml, liscie, maFault, type ElementXml, type ZrodloXml } from '../xml/xml'
import { fetchWithTimeout, type FetchLike, type RetryOptions, SourceError, withRetry } from './http'

/** Adres produkcyjny DPDInfoServices (zdarzenia przesyłek), sprawdzony odczytem 20.11.2026. Wersji demo usługa nie ma. */
export const DPD_INFO_URL = 'https://dpdinfoservices.dpd.com.pl/DPDInfoServicesObjEventsService/DPDInfoServicesObjEvents'
/** Tylko https w domenie DPD Polska, bez zapytania i fragmentu. */
export const DPD_INFO_URL_RE = /^https:\/\/([a-z0-9-]+\.)*dpd\.com\.pl(\/[A-Za-z0-9._/-]*)?$/
export const DPD_INFO_NS = 'http://events.dpdinfoservices.dpd.com.pl/'
const METODA = 'getEventsForWaybillV1'
const NUMER_LISTU_RE = /^[A-Za-z0-9]{6,40}$/
/** Większej odpowiedzi nie czytamy (lista zdarzeń jednej paczki to kilka KB). */
export const MAKS_ODPOWIEDZI = 2 * 1024 * 1024

export interface DpdInfoLogowanie {
  login: string
  haslo: string
  /** Kanał kliencki z danych od DPD; getEventsForWaybill go nie wymaga, więc może być pusty. */
  kanal: string | null
}

export interface ZdarzenieDpd {
  kod: string
  opis: string | null
  czas: string | null
  /** Tylko przy przeadresowaniu (230402): numer listu, pod którym paczka jedzie dalej. */
  nowyNumer?: string | null
}

/** „Przeadresowanie przesyłki zgodnie z dyspozycją”: paczka dostaje nowy numer listu, stary już się nie zmienia. */
const KOD_PRZEADRESOWANIA = '230402'
/** `eventDataList.code` nowego numeru listu („Numer nowej paczki”). */
const DANA_NOWY_NUMER = '01'
/** „Zarejestrowano dane przesyłki, nie nadano” (`DPD_PRZED_NADANIEM` w lib/adaptery/dpd.ts). */
const KOD_REJESTRACJI = '030103'
/** Najwięcej nowych numerów po kolei, które dociągamy po przeadresowaniach jednej paczki. */
export const MAKS_PRZEADRESOWAN = 3

/**
 * Czego dotyczy błąd usługi: KONTO = odrzucone dane logowania (401/403, Fault o logowaniu albo uprawnieniach; minie po
 * poprawie ustawień, przesyłki zostają w śledzeniu); PRZESYLKA = zły numer listu (koniec śledzenia tej przesyłki);
 * null = przejściowy (sieć, 429, 5xx, inny Fault, pusta albo nieczytelna treść; następny przebieg pyta znowu).
 */
export type ZakresBleduDpd = 'KONTO' | 'PRZESYLKA' | null

export class DpdInfoError extends SourceError {
  constructor(
    message: string,
    retryable: boolean,
    readonly zakres: ZakresBleduDpd = null,
  ) {
    super(message, retryable)
    this.name = 'DpdInfoError'
  }
}


/** Koperta jak w przykładach specyfikacji (rozdz. 11): elementy parametrów bez przedrostka przestrzeni nazw. */
export function kopertaZdarzen(numer: string, auth: DpdInfoLogowanie): string {
  const kanal = auth.kanal ? `<channel>${escXml(auth.kanal)}</channel>` : ''
  return (
    `<soapenv:Envelope xmlns:soapenv="http://schemas.xmlsoap.org/soap/envelope/" xmlns:even="${DPD_INFO_NS}"><soapenv:Header/><soapenv:Body>` +
    `<even:${METODA}><waybill>${escXml(numer)}</waybill><eventsSelectType>ALL</eventsSelectType><language>PL</language>` +
    `<authDataV1>${kanal}<login>${escXml(auth.login)}</login><password>${escXml(auth.haslo)}</password></authDataV1>` +
    `</even:${METODA}></soapenv:Body></soapenv:Envelope>`
  )
}

/** Tekst pierwszego liścia o tej nazwie; pusty = null. */
const pole = (xml: ZrodloXml, nazwa: string): string | null => liscie(xml, nazwa)[0]?.tekst.trim() || null

/** Tekst pola bezpośrednio w elemencie (bez schodzenia w głąb); brak albo pusty = null. */
const poleWprost = (el: ElementXml, nazwa: string): string | null => el.dzieci.find((d) => d.nazwa === nazwa)?.tekst.trim() || null

/**
 * Nowy numer listu z danych zdarzenia przeadresowania. `eventDataList` czytamy WYŁĄCZNIE tu: przy innych zdarzeniach
 * niesie dane adresata (170309 „Powiadomienie SMS”: numer telefonu), które nie mogą trafić do wyniku, logu ani bazy.
 */
function nowyNumerListu(zdarzenie: ElementXml): string | null {
  const v = elementy(zdarzenie, 'eventDataList').find((d) => poleWprost(d, 'code') === DANA_NOWY_NUMER)
  const numer = v ? poleWprost(v, 'value') : null
  return numer && NUMER_LISTU_RE.test(numer) ? numer : null
}

/**
 * Fault o odrzuconym logowaniu albo braku uprawnień (treść `faultstring`). Specyfikacja nie podaje treści Faultów, więc
 * rozpoznanie jest wąskie; każdy inny Fault (awaria serwera, nieznany numer) jest przejściowy.
 */
const FAULT_LOGOWANIA_RE = /login|has[łl]o|password|uprawnie|autoryz|uwierzyteln|authenticat|authori[sz]|credential|access denied|odmowa dost/i

/**
 * Zdarzenia z odpowiedzi. Fault o logowaniu = błąd konta; każdy inny Fault i odpowiedź bez wyniku metody = przejściowy
 * (nie wiadomo, co z przesyłką). Brak `eventsList` w wyniku metody = pusta lista. Z treści Faultu w komunikacie tylko
 * 120 znaków `faultstring` (dane logowania czyści wołający).
 */
export function zdarzeniaZOdpowiedzi(xml: string): ZdarzenieDpd[] {
  if (maFault(xml)) {
    const opis = pole(xml, 'faultstring')
    const logowanie = !!opis && FAULT_LOGOWANIA_RE.test(opis)
    throw new DpdInfoError(`DPD InfoServices odrzucił zapytanie${opis ? `: ${opis.slice(0, 120)}` : ''}`, !logowanie, logowanie ? 'KONTO' : null)
  }
  if (!elementy(xml, `${METODA}Response`).length) throw new DpdInfoError('DPD InfoServices: nieczytelna odpowiedź', true)
  const wynik: ZdarzenieDpd[] = []
  for (const z of elementy(xml, 'eventsList')) {
    // pola wprost ze zdarzenia: `eventDataList` ma własne `description`
    const kod = poleWprost(z, 'businessCode')
    if (!kod || !/^\d{6}$/.test(kod)) continue
    const nowyNumer = kod === KOD_PRZEADRESOWANIA ? nowyNumerListu(z) : null
    wynik.push({ kod, opis: poleWprost(z, 'description'), czas: poleWprost(z, 'eventTime'), ...(nowyNumer ? { nowyNumer } : {}) })
  }
  return wynik
}

/**
 * Treść odpowiedzi strumieniem: najwyżej `maks` bajtów i `timeoutMs` na całe czytanie (zegar `fetchWithTimeout` kończy
 * się na nagłówkach). Przekroczony czas, zerwane połączenie = przejściowy błąd; za duża treść = błąd bez ponawiania w
 * tym wywołaniu (następny przebieg pyta znowu). Czytanie przerwane w każdym z tych przypadków.
 */
export async function czytajTresc(res: Response, maks: number, timeoutMs: number): Promise<string> {
  if (!res.body) return ''
  const reader = res.body.getReader()
  const czesci: Uint8Array[] = []
  let razem = 0
  let zegar: ReturnType<typeof setTimeout> | undefined
  const czas = new Promise<never>((_, odrzuc) => {
    zegar = setTimeout(() => odrzuc(new DpdInfoError('DPD InfoServices: przekroczony czas czytania odpowiedzi', true)), timeoutMs)
  })
  czas.catch(() => undefined)
  try {
    for (;;) {
      let r: ReadableStreamReadResult<Uint8Array>
      try {
        r = await Promise.race([reader.read(), czas])
      } catch (e) {
        if (e instanceof DpdInfoError) throw e
        throw new DpdInfoError('DPD InfoServices: przerwane czytanie odpowiedzi', true)
      }
      if (r.done) break
      razem += r.value.byteLength
      if (razem > maks) throw new DpdInfoError('DPD InfoServices: za duża odpowiedź', false)
      czesci.push(r.value)
    }
  } catch (e) {
    await reader.cancel().catch(() => undefined)
    throw e
  } finally {
    clearTimeout(zegar)
  }
  const bufor = new Uint8Array(razem)
  let off = 0
  for (const c of czesci) {
    bufor.set(c, off)
    off += c.byteLength
  }
  return new TextDecoder('utf-8').decode(bufor)
}

/** Nowy numer z najnowszego (wg czasu; przy równym wcześniejsze w odpowiedzi) przeadresowania z czytelnym numerem; null = brak. */
function numerPoPrzeadresowaniu(zdarzenia: readonly ZdarzenieDpd[]): string | null {
  let ost: ZdarzenieDpd | null = null
  for (const z of zdarzenia) if (z.kod === KOD_PRZEADRESOWANIA && z.nowyNumer && (!ost || (z.czas ?? '') > (ost.czas ?? ''))) ost = z
  return ost?.nowyNumer ?? null
}

export class DpdSledzenie {
  constructor(
    private readonly url: string,
    private readonly auth: DpdInfoLogowanie,
    private readonly fetchImpl: FetchLike = fetch,
    private readonly timeoutMs = 30_000,
    private readonly retry: RetryOptions = { attempts: 2, baseDelayMs: 1_000 },
  ) {
    if (!DPD_INFO_URL_RE.test(url)) throw new Error('Zły adres usługi śledzenia DPD (tylko https w domenie dpd.com.pl)')
    if (!auth.login || !auth.haslo) throw new Error('Brak loginu albo hasła usługi śledzenia DPD')
  }

  /** Bez loginu i hasła, nawet gdy trafią do komunikatu biblioteki sieciowej. */
  private clean(m: string): string {
    return [this.auth.haslo, this.auth.login].reduce((s, x) => (x ? s.split(x).join('***') : s), m)
  }

  /**
   * Zdarzenia paczki razem ze zdarzeniami numerów, na które DPD ją przeadresował (230402 z nowym numerem listu), do
   * `MAKS_PRZEADRESOWAN` kolejnych numerów; numer już pytany kończy łańcuch (pętla). Nowsze numery są na początku
   * listy, jak u DPD (najnowsze pierwsze; rozstrzyga przy równym czasie). Rejestracja danych nowego numeru jest
   * pomijana: paczka jest już u DPD, a „jeszcze nie nadana” cofałoby jej stan. Błąd każdego numeru jak w
   * `zdarzenia` (wynik ze starego numeru cofałby paczkę do stanu sprzed przeadresowania); brak zdarzeń nowego numeru
   * (DPD jeszcze go nie pokazuje) = to, co już mamy.
   */
  async zdarzeniaZPrzeadresowaniem(numer: string): Promise<ZdarzenieDpd[]> {
    let ostatnie = await this.zdarzenia(numer)
    let wynik = ostatnie
    const pytane = new Set([numer])
    for (let i = 0; i < MAKS_PRZEADRESOWAN; i++) {
      const nowy = numerPoPrzeadresowaniu(ostatnie)
      if (!nowy || pytane.has(nowy)) break
      pytane.add(nowy)
      ostatnie = await this.zdarzenia(nowy)
      wynik = [...ostatnie.filter((z) => z.kod !== KOD_REJESTRACJI), ...wynik]
    }
    return wynik
  }

  async zdarzenia(numer: string): Promise<ZdarzenieDpd[]> {
    if (!NUMER_LISTU_RE.test(numer)) throw new DpdInfoError('DPD: zły numer listu przewozowego', false, 'PRZESYLKA')
    return withRetry(async () => {
      let res: Response
      try {
        res = await fetchWithTimeout(
          this.fetchImpl,
          this.url,
          { method: 'POST', redirect: 'error', headers: { 'Content-Type': 'text/xml; charset=utf-8', Accept: 'text/xml', SOAPAction: '""' }, body: kopertaZdarzen(numer, this.auth) },
          this.timeoutMs,
        )
      } catch (e) {
        if (e instanceof SourceError) throw new DpdInfoError(`DPD InfoServices: ${this.clean(e.message)}`, e.retryable)
        throw e
      }
      // odmowa dostępu: bez czytania treści; komunikat bez „HTTP 401”, żeby nikt nie wziął go za odmowę konta nadawania
      if (res.status === 401 || res.status === 403) {
        await res.body?.cancel().catch(() => undefined)
        throw new DpdInfoError(`DPD InfoServices: odmowa dostępu (kod ${res.status}), sprawdź dane usługi śledzenia`, false, 'KONTO')
      }
      const dl = Number(res.headers.get('content-length'))
      if (Number.isFinite(dl) && dl > MAKS_ODPOWIEDZI) {
        await res.body?.cancel().catch(() => undefined)
        throw new DpdInfoError('DPD InfoServices: za duża odpowiedź', false)
      }
      const text = await czytajTresc(res, MAKS_ODPOWIEDZI, this.timeoutMs)
      if (res.status === 429) throw new DpdInfoError('DPD InfoServices: HTTP 429', true)
      // SOAP zgłasza błędy jako HTTP 500 z Fault: Fault rozstrzyga parser (logowanie = konto, reszta przejściowa)
      if (res.status >= 500 && !maFault(text)) throw new DpdInfoError(`DPD InfoServices: HTTP ${res.status}`, true)
      // inny kod 4xx bez Faultu (zły adres usługi, zła metoda) = ustawienia konta, nie ta przesyłka
      if (!res.ok && res.status < 500) throw new DpdInfoError(`DPD InfoServices: kod ${res.status}, sprawdź adres usługi śledzenia`, false, 'KONTO')
      try {
        return zdarzeniaZOdpowiedzi(text)
      } catch (e) {
        if (e instanceof DpdInfoError) throw new DpdInfoError(this.clean(e.message), e.retryable, e.zakres)
        throw e
      }
    }, this.retry)
  }
}
