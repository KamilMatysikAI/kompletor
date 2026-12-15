// Wysyłka faktur i korekt FA(3) do KSeF dla firm bez wFirmy (G7). Program „KSeF bezpośrednio”: Kompletor
// sam nadaje numer z serii, składa XML z nabywcą z bazy i wysyła go sesją interaktywną KSeF; zapisuje numer KSeF
// i UPO. Klient bazy firmy (RLS).
//
// Bramka (lib/ksef/api/bramka.ts): program KSeF, „Wystawiaj faktury z Kompletora”, konto sklepu w trybie „Aktywny”,
// środowisko jawnie wybrane (domyślnie TEST), produkcja tylko z kluczami operatora serwera. W testach produkcja
// zamknięta zawsze, a sieć to atrapa (tests/ksef-atrapa.ts).
//
// Idempotencja (kryterium „ponowienie po zgubionej odpowiedzi nie tworzy drugiej faktury”):
//   - jeden wiersz `KsefInvoiceDraft` na fakturę (zamówienie + paczka) i na korektę (zwrot): klucz unikalny w bazie,
//   - numer z serii przydziela się raz, w transakcji pod blokadą wiersza; każda kolejna próba wysyła TEN SAM numer,
//   - po odpowiedzi 202 referencje sesji i faktury zapisują się od razu: ponowienie najpierw pyta KSeF o status,
//   - gdy odpowiedź zginęła przed zapisem referencji, ponowienie wysyła tę samą fakturę jeszcze raz, a KSeF odrzuca
//     dubel kodem 440 i podaje numer KSeF oryginału: zapisujemy go jako przyjęcie, bez drugiej faktury.
// XML z nabywcą żyje tylko w pamięci próby; w bazie zostają numery, kody i komunikaty KSeF (bez danych nabywcy).
//
// (utwardzenie przed pierwszą produkcyjną fakturą):
//   - data wytworzenia XML zamrożona z numerem (XML ponowienia = ten sam hash), hash każdego wysłanego XML-a
//     zapisany PRZED wysłaniem (`hasheWyslane`), hash przyjętego dokumentu w `invoiceHash` (PDF ostrzega o rozjeździe),
//   - (+): każdy zapis stanu próby tylko z `WYSYLANA` I znacznikiem TEJ próby (`wysylkaOd`
//     + `proby`), więc spóźniona próba nie nadpisze nowszej (także takiej, która znów ustawiła `WYSYLANA`) i nie wyśle
//     niczego po przejęciu wiersza przez inną,
//   - dopasowanie faktury w sesji oryginału po numerze I hashu,
//   - przebieg workera loguje się raz (wspólne połączenie) i nie zaczyna dokumentu tuż przed limitem czasu,
//   - przyczyna błędu jako kod, automat ponawia przyczyny „nasze” z odstępem; osobny licznik odczytów stanu,
//   - po `UZUPELNIANIE_PROB_MAX` nieudanych dociągnięciach numeru KSeF/UPO komunikat dla człowieka i koniec prób,
//   - data wystawienia przy ponowieniu wg ustawienia `ksef.dataPrzyPonowieniu` (domyślnie).
import { createHash } from 'node:crypto'
import { Prisma, type PrismaClient } from '@prisma/client'
import { organizationIdOf } from '../db'
import { zaszyfrujTrescFaktury } from '../klienci/tresc-faktury'
import { parseUstawieniaDokumentow, programFaktur, statusyMomentu, zdarzeniaMomentu } from '../dokumenty/ustawienia'
import { STATUS_WYSTAWIONA_POZA_KSEF } from '../rdzen/dokument-sprzedazy'
import { toWarsaw } from '../rdzen/kalendarz'
import { advisoryLock, runTx } from '../rdzen/stan'
import { blokadaFakturyWaluta, obcaWaluta, walutyZamowien, zamowieniaZatrzymaneWaluta } from '../rdzen/waluta'
import { zrodloStanu } from '../rdzen/zrodlo-stanu'
import { resolveSecrets, type SecretSource } from '../sekrety'
import type { FetchLike } from '../zrodla/http'
import { szkicKorektyKsef } from '../zwroty/korekta-ksef'
import { bramkaWysylki, type Env, type WynikBramki } from './api/bramka'
import { automatPonawia, komunikatWysylki, odstepPonowienia, PONOWIENIA_AUTO_MAX, PRZYCZYNY_AUTO, przyczynaWysylki, type Przyczyna } from './przyczyny'
import { BladKsefApi, KsefPolaczenie } from './api/polaczenie'
import {
  downloadInvoiceUpo,
  downloadInvoiceUpoByKsefNumber,
  getSessionInvoiceStatus,
  interpretInvoiceStatus,
  KsefHttpError,
  KsefOnlineSession,
  znajdzFaktureWSesji,
  type KsefInvoiceOutcome,
  type KsefTransport,
  type SentInvoice,
} from './api/sesja'
import { alertyFakturDoKorekty } from './do-korekty'
import { zbudujFa3 } from './fa3/builder'
import type { ProblemFa3, WejscieFa3 } from './fa3/typy'
import { katalogXsd, wczytajSchematy, walidujFa3 } from './fa3/xsd'
import { parseKonfiguracjaKsef } from './konfiguracja'
import { przydzielNumer } from './numeracja'
import { prepareKsefForOrder, zlozFaktureDoWysylki } from './szkice'

type Db = PrismaClient

export const KSEF_TOKEN = 'KSEF_TOKEN'
/** Próba WYSYLANA starsza niż tyle = porzucona (worker padł w trakcie): sprzątacz oznacza ją jako BLAD_WYSYLKI. */
export const PROBA_PORZUCONA_MS = 5 * 60_000
/**
 * Faktura wysłana (KSeF dał 202), a odczyt jej stanu się nie udał (sieć, 429, 401, przerwanie): zostaje WYSLANA, a
 * przebieg workera co 2 min pyta KSeF o stan (bez drugiej wysyłki). Po tylu próbach w sumie przechodzi do
 * BLAD_WYSYLKI z zachowanymi referencjami: „Ponów” dalej najpierw pyta o stan.
 */
export const PROBY_ODCZYTU_STANU = 30
/** Ile dni po przyjęciu worker próbuje dociągnąć brakujący numer KSeF albo UPO. */
export const UZUPELNIANIE_DNI = 7
/** po tylu nieudanych dociągnięciach numeru KSeF/UPO wiersz dostaje komunikat dla człowieka i worker przestaje. */
export const UZUPELNIANIE_PROB_MAX = 10
export const KOMUNIKAT_UZUPELNIANIA = 'Numer KSeF albo UPO do sprawdzenia ręcznie w Aplikacji Podatnika KSeF: system nie zdołał ich pobrać.'
/** w przebiegu workera czekamy na wynik krócej (stan i tak dociąga następny przebieg co 2 min). */
export const CZEKAJ_W_PRZEBIEGU_MS = 20_000
/** nie zaczynamy kolejnego dokumentu, gdy do limitu zadania zostało mniej niż tyle. */
export const ZAPAS_PRZEBIEGU_MS = 90_000

/** SHA-256 (base64) bajtów UTF-8 XML-a: to samo, co KSeF liczy jako `invoiceHash` (lib/ksef/api/szyfrowanie.ts). */
export function hashFaktury(xml: string): string {
  return createHash('sha256').update(Buffer.from(xml, 'utf8')).digest('base64')
}

export type WynikWysylki =
  | { wynik: 'przyjeta'; numer: string; ksefNumer: string | null }
  /** faktura albo korekta dla osoby prywatnej wystawiona w Kompletorze poza KSeF (`wystawPozaKsef`). */
  | { wynik: 'wystawiona'; numer: string }
  | { wynik: 'w_toku'; numer: string | null; powod: string }
  | { wynik: 'odrzucona'; numer: string; powod: string }
  | { wynik: 'blad'; numer: string | null; powod: string }
  | { wynik: 'odmowa'; powod: string }

export interface ZaleznosciWysylki {
  secrets: SecretSource
  /** Sieć (testy: atrapa KSeF). */
  fetch?: FetchLike
  env?: Env
  now?: Date
  sleep?: (ms: number) => Promise<void>
  /** Zegar limitów czasu w ms (domyślnie `Date.now`). `now` wyżej to chwila wystawienia i wyboru certyfikatu. */
  zegar?: () => number
  /** Przerwanie z zewnątrz (twardy limit zadania `ksef-wysylka`): próba kończy się jak przy braku odpowiedzi KSeF. */
  sygnal?: AbortSignal
  /** Ile najwyżej czekać na wynik przetwarzania po wysyłce; potem status WYSLANA i stan dociąga przebieg workera. */
  czekajNaWynikMs?: number
  xsdDir?: string
  /** Kto zlecił (osoba z panelu albo `system:worker`), do historii zamówienia. */
  actorId?: string
  /** Transport podany wprost (testy jednostkowe); w aplikacji połączenie tokenem przez bramkę. */
  transport?: KsefTransport
  /** wspólne połączenie przebiegu workera (jedno logowanie na przebieg); bez niego każda próba loguje się sama. */
  polaczenie?: WspolnePolaczenie
  /** wywołanie z automatu ponowień (licznik `ponowieniaAuto` rośnie); każde inne wywołanie go zeruje. */
  ponowienieAuto?: boolean
  /** chwila końca budżetu przebiegu w ms zegara `zegar` (ustawia `przebiegKsefZLimitem`). */
  koniecMs?: number
}

/** Brak tokenu KSeF firmy (konfiguracja, nie błąd sieci). */
export class BrakTokenuKsef extends Error {
  constructor() {
    super('Brak tokenu KSeF firmy: wpisz go w Ustawienia → Dokumenty i faktury → Dokumenty sprzedaży → Numeracja i KSeF.')
  }
}

type Dozwolona = Extract<WynikBramki, { dozwolona: true }>

/**
 * jedno połączenie (uwierzytelnienie tokenem) na przebieg workera, otwierane leniwie przy pierwszym dokumencie,
 * który potrzebuje sieci. Nieudane logowanie zapamiętuje się do końca przebiegu (`nieudane`): przebieg nie zaczyna
 * kolejnych dokumentów, następny spróbuje od nowa. Połączenie jest związane ze środowiskiem z bramki pierwszego
 * dokumentu; dokument z bramką innego środowiska dostaje błąd (nie powinien się zdarzyć: środowisko jest per firma).
 */
export interface WspolnePolaczenie {
  daj(bramka: Dozwolona): Promise<KsefTransport>
  readonly nieudane: boolean
}

export function wspolnePolaczenie(db: Db, deps: ZaleznosciWysylki): WspolnePolaczenie {
  let p: Promise<KsefPolaczenie> | null = null
  let srodowisko: string | null = null
  let nieudane = false
  return {
    get nieudane() {
      return nieudane
    },
    async daj(bramka) {
      if (!p) {
        srodowisko = bramka.srodowisko
        const now = deps.now ?? new Date()
        p = (async () => {
          const cfg = parseKonfiguracjaKsef((await db.organization.findFirst({ select: { settings: true } }))?.settings ?? null)
          const tok = (await resolveSecrets(db, [KSEF_TOKEN], deps.secrets))[KSEF_TOKEN]
          if (!tok) throw new BrakTokenuKsef()
          return KsefPolaczenie.otworz(bramka, { nip: cfg.sprzedawca!.nip, token: tok }, { fetch: deps.fetch, sleep: deps.sleep, now: () => now, zegar: deps.zegar, sygnal: deps.sygnal })
        })()
        p.catch(() => {
          nieudane = true
        })
      }
      if (bramka.srodowisko !== srodowisko) throw new BladKsefApi(`KSeF: połączenie przebiegu jest dla środowiska ${srodowisko}, dokument dla ${bramka.srodowisko}`)
      return p
    },
  }
}

/** Id wiersza korekty: stałe dla zwrotu (ponowienie trafia w ten sam wiersz). */
export function idKorekty(organizationId: string, returnId: string): string {
  return createHash('sha256').update(`ksef-kor|${organizationId}|${returnId}`).digest('hex').slice(0, 24)
}

const DOZWOLONE_DO_WYSYLKI = new Set(['ZLOZONA', 'ODLOZONA', 'BLAD_WYSYLKI', 'ODRZUCONA', 'WYSLANA', 'WYSYLANA'])

const tekstBledu = (e: unknown) => (e instanceof Error ? e.message : String(e)).slice(0, 500)

/**
 * `pozaKsef` = bramka faktury wystawianej poza KSeF (osoba prywatna): program KSeF, wyłącznik „Wystawiaj faktury
 * z Kompletora” i konto w trybie „Aktywny”, ale bez warunków środowiska KSeF (produkcja, klucze operatora): do KSeF nic
 * nie idzie, więc dokument nie zależy od tego, czy KSeF jest otwarty dla firmy.
 */
async function bramkaDla(db: Db, orderId: string, env: Env, opcje: { pozaKsef?: boolean } = {}): Promise<WynikBramki> {
  const org = await db.organization.findFirst({ select: { settings: true } })
  const settings = org?.settings ?? null
  const program = programFaktur(settings, { maWfirme: (await zrodloStanu(db)) === 'WFIRMA' })
  const u = parseUstawieniaDokumentow(settings)
  const cfg = parseKonfiguracjaKsef(settings)
  const o = await db.order.findUnique({ where: { id: orderId }, select: { channel: true, channelAccountId: true } })
  if (!o) return { dozwolona: false, powod: 'Nie ma takiego zamówienia.' }
  const konto = await db.channelConfig.findFirst({ where: { channel: o.channel, channelAccountId: o.channelAccountId }, select: { statusMode: true } })
  return bramkaWysylki({ program, fakturyWlaczone: u.fakturyWlaczone, trybKonta: konto?.statusMode ?? null, kanal: o.channel, srodowisko: opcje.pozaKsef ? 'TEST' : cfg.srodowisko, nipSprzedawcy: cfg.sprzedawca?.nip ?? null }, env)
}

/** Powód, dla którego przycisk „Wyślij do KSeF” / „Ponów” jest nieaktywny; null = można wysłać. */
export async function powodBrakuWysylki(db: Db, orderId: string, env: Env = process.env, opcje: { pozaKsef?: boolean } = {}): Promise<string | null> {
  const b = await bramkaDla(db, orderId, env, opcje)
  return b.dozwolona ? null : b.powod
}

/**
 * Wysyłka (albo ponowienie) jednego dokumentu KSeF: faktury (`rodzaj` VAT) albo korekty (KOR). Bezpieczne do
 * ponawiania i do równoległych wywołań: blokada wiersza, numer raz, status w KSeF przed ponowną wysyłką.
 */
export async function wyslijDoKsef(db: Db, draftId: string, deps: ZaleznosciWysylki): Promise<WynikWysylki> {
  const env = deps.env ?? process.env
  const now = deps.now ?? new Date()
  const d0 = await db.ksefInvoiceDraft.findUnique({ where: { id: draftId } })
  if (!d0) return { wynik: 'odmowa', powod: 'Nie ma takiej faktury.' }
  if (d0.status === 'PRZYJETA') return { wynik: 'przyjeta', numer: d0.numer!, ksefNumer: d0.ksefNumer }
  // osoba prywatna w firmie, która nie wysyła faktur konsumenckich do KSeF: wystawienie w Kompletorze, bez KSeF.
  // Szkic faktury „poza KSeF” przygotowujemy najpierw ponownie: od przygotowania mogły dojść dane z NIP-em albo firma
  // mogła włączyć „osoby prywatne też do KSeF”; wtedy szkic idzie zwykłą wysyłką do KSeF niżej
  if (d0.status === STATUS_WYSTAWIONA_POZA_KSEF) return wystawPozaKsef(db, draftId, deps)
  if (d0.status === 'POZA_KSEF') {
    if (d0.rodzaj === 'KOR') return wystawPozaKsef(db, draftId, deps)
    const odsw = await odswiezSzkicPozaKsef(db, d0, deps)
    if ('wynik' in odsw) return odsw
    if (odsw.status === 'POZA_KSEF') return wystawPozaKsef(db, odsw.id, deps, { przygotowany: true })
    return wyslijDoKsef(db, odsw.id, deps)
  }
  // faktura (nie korekta) zamówienia w obcej walucie nie wychodzi, zanim przydzielimy numer z serii (szkic
  // sprzed bezpiecznika waluty nie spala numeru). Korekta zostaje: dotyczy faktury już przyjętej w KSeF.
  if (d0.rodzaj !== 'KOR') {
    const o = await db.order.findUnique({ where: { id: d0.orderId }, select: { id: true, channel: true, channelAccountId: true, externalId: true, parentOrderId: true } })
    const waluta = o ? await blokadaFakturyWaluta(db, o) : null
    if (waluta) return { wynik: 'odmowa', powod: waluta.powod }
  }
  const bramka = await bramkaDla(db, d0.orderId, env)
  if (!bramka.dozwolona) return { wynik: 'odmowa', powod: bramka.powod }
  const cfg = parseKonfiguracjaKsef((await db.organization.findFirst({ select: { settings: true } }))?.settings ?? null)
  const kor = d0.rodzaj === 'KOR'
  // bez schematów FA(3) nic nie wychodzi (żadne środowisko) i numer z serii nie zostaje zużyty
  const xsdDir = deps.xsdDir ?? katalogXsd()
  const xsd = await wczytajSchematy(xsdDir)
  if (!xsd.schematy) return { wynik: 'odmowa', powod: `Brak schematów FA(3) na serwerze (${xsd.powod}): faktury nie wychodzą do KSeF bez sprawdzenia schematem. Zgłoś to administratorowi.` }

  // 1. Transakcja: blokada, numer raz, próba WYSYLANA
  const start = await runTx(db, async (tx) => {
    await advisoryLock(tx, `ksef:${draftId}`)
    const d = await tx.ksefInvoiceDraft.findUniqueOrThrow({ where: { id: draftId } })
    if (d.status === 'PRZYJETA') return { kind: 'gotowa' as const, numer: d.numer!, ksefNumer: d.ksefNumer }
    if (d.status === 'WYSYLANA' && d.wysylkaOd && now.getTime() - d.wysylkaOd.getTime() < PROBA_PORZUCONA_MS) return { kind: 'w_toku' as const, numer: d.numer }
    if (!DOZWOLONE_DO_WYSYLKI.has(d.status)) return { kind: 'odmowa' as const, powod: d.status === 'POZA_KSEF' ? 'Faktura dla osoby prywatnej nie idzie do KSeF (Ustawienia → Dokumenty i faktury → Dokumenty sprzedaży).' : 'Faktura ma problemy danych: popraw je i przygotuj ją ponownie na karcie zamówienia.' }
    let numer = d.numer
    let data = d.dataWystawienia
    // data wytworzenia XML zamrożona razem z numerem (wiersze dostają ją przy tej próbie)
    let wytworzona = d.wytworzonaAt ?? now
    // kod serii, która dała numer (szkic przygotowany przed zmianą serii niesie jeszcze stary kod)
    let seriaKod = d.seriaKod
    if (!numer) {
      const seria = kor ? cfg.seriaKorekt : cfg.seria
      if (!seria) return { kind: 'odmowa' as const, powod: kor ? 'Brak serii numeracji korekt: ustaw ją w Ustawienia → Dokumenty i faktury → Dokumenty sprzedaży.' : 'Brak serii numeracji faktur: ustaw ją w Ustawienia → Dokumenty i faktury → Dokumenty sprzedaży.' }
      data = toWarsaw(now).day
      wytworzona = now
      numer = (await przydzielNumer(tx, seria, data)).numer
      seriaKod = seria.code
      if (await tx.ksefInvoiceDraft.findFirst({ where: { numer, id: { not: draftId } }, select: { id: true } })) throw new BladNumeru(`Numer ${numer} jest już zajęty (inna seria ma ten sam wzór): zmień wzór serii.`)
    } else if (cfg.dataPrzyPonowieniu === 'DZIEN_WYSYLKI' && d.hasheWyslane.length === 0 && !d.sesjaRef) {
      // wariant „dzień faktycznego przesłania”: tylko gdy żadna wcześniejsza wersja nie może być w KSeF (nic nie
      // wysłano albo KSeF ją odrzucił); numer z serii zostaje ten sam. Sama referencja sesji też blokuje zmianę
      // (wiersze bez hashy: odpowiedź na wysyłkę mogła zginąć po otwarciu sesji)
      data = toWarsaw(now).day
      wytworzona = now
    }
    const ponowieniaAuto = deps.ponowienieAuto ? d.ponowieniaAuto + 1 : 0
    await tx.ksefInvoiceDraft.update({
      where: { id: draftId },
      data: { numer, dataWystawienia: data, wytworzonaAt: wytworzona, seriaKod: seriaKod ?? (kor ? cfg.seriaKorekt?.code : cfg.seria?.code) ?? null, status: 'WYSYLANA', proby: d.proby + 1, ponowieniaAuto, nastepnaProbaOd: null, przyczyna: null, wysylkaOd: now, srodowisko: bramka.srodowisko, lastError: null },
    })
    return { kind: 'start' as const, numer: numer!, data: data!, wytworzona, sesjaRef: d.sesjaRef, fakturaRef: d.fakturaRef, korygowanaId: d.korygowanaId, proby: d.proby + 1, probyOdczytu: d.probyOdczytu, ponowieniaAuto, hashe: d.hasheWyslane }
  }).catch((e) => {
    if (e instanceof BladNumeru) return { kind: 'odmowa' as const, powod: e.message }
    throw e
  })
  if (start.kind === 'gotowa') return { wynik: 'przyjeta', numer: start.numer, ksefNumer: start.ksefNumer }
  if (start.kind === 'w_toku') return { wynik: 'w_toku', numer: start.numer, powod: 'Wysyłka tej faktury jest w toku.' }
  if (start.kind === 'odmowa') return { wynik: 'odmowa', powod: start.powod }

  // każdy zapis tej próby (także `blad`) tylko, dopóki wiersz jest w WYSYLANA ze znacznikiem TEJ próby:
  // `wysylkaOd` (chwila startu; TIMESTAMP(3) trzyma ms) i `proby` (rośnie o 1 pod blokadą przy każdej próbie, więc jest
  // unikalny nawet przy tej samej chwili). Sprzątacz zeruje `wysylkaOd`, nowa próba ustawia własne wartości, więc
  // spóźniona próba nie nadpisze stanu nowszej, także gdy ta znów ma status WYSYLANA. false = wiersz przejęty, próba
  // kończy się po cichu i NIC już nie wysyła
  const zapisz: Zapis = async (data) => (await db.ksefInvoiceDraft.updateMany({ where: { id: draftId, status: 'WYSYLANA', wysylkaOd: now, proby: start.proby }, data })).count > 0
  const przejeta: WynikWysylki = { wynik: 'w_toku', numer: start.numer, powod: 'Stan tej faktury zmieniła już inna próba (ta przerwała się po limicie czasu).' }
  // `czysc` zdejmuje referencje TEJ próby, ale referencję sesji sprzed niej przywraca (wiersz bez
  // hashy, z samym `sesjaRef`: wersja z tamtej sesji mogła dojść do KSeF, więc nie może zmienić daty; krok 4 i tak
  // wymaga obu referencji, więc następna próba wyśle ten sam numer, a dubel KSeF odrzuci kodem 440)
  const blad = async (powod: string, przyczyna: Przyczyna, o: { czysc?: boolean; hashe?: string[] } = {}): Promise<WynikWysylki> => {
    const auto = automatPonawia(przyczyna)
    const zostalo = auto && start.ponowieniaAuto < PONOWIENIA_AUTO_MAX
    const kiedy = zostalo ? new Date(now.getTime() + odstepPonowienia(start.ponowieniaAuto)) : null
    const dopisek = !auto ? '' : kiedy ? ` System ponowi wysyłkę sam ok. ${godzina(kiedy)} (ponowienie ${start.ponowieniaAuto + 1} z ${PONOWIENIA_AUTO_MAX}); możesz też kliknąć „Ponów”.` : ` System ponawiał już ${PONOWIENIA_AUTO_MAX} razy: sprawdź połączenie z KSeF i kliknij „Ponów”.`
    const pelny = `${powod}${dopisek}`
    const ok = await zapisz({ status: 'BLAD_WYSYLKI', lastError: pelny.slice(0, 1000), przyczyna, nastepnaProbaOd: kiedy, wysylkaOd: null, ...(o.czysc ? { sesjaRef: start.sesjaRef ?? null, fakturaRef: null } : {}), ...(o.hashe ? { hasheWyslane: { set: o.hashe } } : {}) })
    return ok ? { wynik: 'blad', numer: start.numer, powod: pelny } : przejeta
  }
  // faktura już jest w KSeF albo w drodze (mamy referencje), nie wiemy tylko, z jakim wynikiem; referencji nie
  // czyścimy i nie piszemy „KSeF nie przyjął”: worker (a po limicie prób „Ponów”) pyta KSeF o stan. Limit liczy
  // tylko nieudane odczyty stanu (`probyOdczytu`), nie wcześniejsze próby wysyłki
  const doSprawdzenia = async (e: unknown): Promise<WynikWysylki> => {
    const przyczyna = tekstBledu(e)
    const n = start.probyOdczytu + 1
    if (n >= PROBY_ODCZYTU_STANU) {
      return blad(`Faktura poszła do KSeF, ale od ${n} prób nie udaje się odczytać jej stanu (${przyczyna}). „Ponów” najpierw zapyta KSeF o stan, bez drugiej wysyłki.`, 'ODCZYT_STANU')
    }
    const powod = `Faktura poszła do KSeF, stan do sprawdzenia: odczyt się nie udał (${przyczyna}). System zapyta KSeF ponownie za kilka minut, bez drugiej wysyłki.`
    return (await zapisz({ status: 'WYSLANA', lastError: powod.slice(0, 1000), wysylkaOd: null, probyOdczytu: n })) ? { wynik: 'w_toku', numer: start.numer, powod } : przejeta
  }

  // 2. Treść (w pamięci): faktura albo korekta z nabywcą z bazy; data wytworzenia zamrożona
  let xml: string
  if (kor) {
    const fa = d0.korygowanaId ? await db.ksefInvoiceDraft.findUnique({ where: { id: d0.korygowanaId }, select: { status: true, ksefNumer: true } }) : null
    if (!fa || fa.status !== 'PRZYJETA' || !fa.ksefNumer) return blad('Faktura korygowana nie jest jeszcze przyjęta w KSeF: najpierw wyślij fakturę.', 'DANE')
    const k = await szkicKorektyKsef(db, d0.returnId, { now: start.wytworzona, wysylka: { numer: start.numer, dataWystawienia: start.data } })
    if (!k.ok) return blad([k.powod, ...k.problemy.map((p) => p.tekst)].join(' '), 'DANE')
    xml = k.xml
  } else {
    const f = await zlozFaktureDoWysylki(db, d0.orderId, d0.packageNo, { numer: start.numer, dataWystawienia: start.data, now: start.wytworzona })
    if (!f.ok) return blad(`Faktura ma problemy danych: ${f.problemy.map((p) => p.tekst).join(' ')}`, 'DANE')
    xml = f.xml
  }
  const wal = await walidujFa3(xml, { dir: xsdDir })
  // bez treści błędów schematu: mogłyby zawierać wartości pól nabywcy
  if (wal.stan === 'BLEDY') return blad(`Faktura nie przechodzi schematu FA(3) (${wal.bledy.length} błędów). Sprawdź dane pozycji i nabywcy.`, 'DANE')
  // walidator padł (np. brak pliku .wasm w obrazie): nie wysyłamy niesprawdzonej faktury
  if (wal.stan !== 'POPRAWNY') return blad(`Nie udało się sprawdzić faktury schematem FA(3) (${wal.komunikat}). Faktura nie poszła do KSeF; zgłoś to administratorowi.`, 'SCHEMAT')
  const hash = hashFaktury(xml)

  // 3. Połączenie (token firmy z zaszyfrowanej konfiguracji; w przebiegu workera jedno na przebieg)
  let transport: KsefTransport
  try {
    if (deps.transport) transport = deps.transport
    else if (deps.polaczenie) transport = await deps.polaczenie.daj(bramka)
    else {
      const tok = (await resolveSecrets(db, [KSEF_TOKEN], deps.secrets))[KSEF_TOKEN]
      if (!tok) throw new BrakTokenuKsef()
      transport = await KsefPolaczenie.otworz(bramka, { nip: cfg.sprzedawca!.nip, token: tok }, { fetch: deps.fetch, sleep: deps.sleep, now: () => now, zegar: deps.zegar, sygnal: deps.sygnal })
    }
  } catch (e) {
    if (e instanceof BrakTokenuKsef) return blad(e.message, 'KONFIGURACJA')
    // faktura już wysłana wcześniej (referencje są): logowanie się nie udało, ale stan dalej do sprawdzenia
    if (start.sesjaRef && start.fakturaRef) return doSprawdzenia(new Error(`logowanie do KSeF: ${tekstBledu(e)}`))
    return blad(`Nie udało się zalogować do KSeF: ${tekstBledu(e)}.`, deps.sygnal?.aborted ? 'PRZERWANA' : 'LOGOWANIE')
  }

  // 4. Ponowienie po 202: najpierw status w KSeF (bez drugiej wysyłki)
  if (start.sesjaRef && start.fakturaRef) {
    try {
      const st = await getSessionInvoiceStatus(transport, start.sesjaRef, start.fakturaRef)
      return await rozstrzygnij(zapisz, przejeta, start.numer, interpretInvoiceStatus(st), transport, start.sesjaRef, start.fakturaRef, now, { hashe: start.hashe, hashKsef: st.invoiceHash ?? null })
    } catch (e) {
      if (!(e instanceof KsefHttpError && e.status === 404)) return doSprawdzenia(e)
      // sesja wygasła albo KSeF jej nie zna: wysyłamy ten sam numer jeszcze raz (dubel = 440 z numerem oryginału)
    }
  }

  // 5. Wysyłka sesją interaktywną. Hash dopisany PRZED wysłaniem (/: zgubiona odpowiedź nie gubi hashu), status
  // zostaje WYSYLANA do końca próby, więc po przejęciu wiersza przez inną próbę ta nic już nie wyśle.
  let sesja: KsefOnlineSession | null = null
  let wyslana: SentInvoice | null = null
  const hasheZTa = start.hashe.includes(hash) ? start.hashe : [...start.hashe, hash]
  try {
    sesja = await KsefOnlineSession.open(transport, { now })
    if (!(await zapisz({ sesjaRef: sesja.referenceNumber, fakturaRef: null, hasheWyslane: { set: hasheZTa } }))) return przejeta
    wyslana = await sesja.sendInvoice(xml)
    if (!(await zapisz({ fakturaRef: wyslana.referenceNumber, invoiceHash: hash, probyOdczytu: 0 }))) return przejeta
    const { outcome, status } = await sesja.waitForInvoice(wyslana.referenceNumber, { timeoutMs: deps.czekajNaWynikMs ?? 60_000, ...(deps.sleep ? { sleep: deps.sleep } : {}), ...(deps.zegar ? { now: deps.zegar } : {}) })
    return await rozstrzygnij(zapisz, przejeta, start.numer, outcome, transport, sesja.referenceNumber, wyslana.referenceNumber, now, { hashe: start.hashe, hashKsef: status.invoiceHash || hash, poOdrzuceniu: start.hashe })
  } catch (e) {
    // po 202: błąd odczytu stanu albo zapisu wyniku nie znaczy „KSeF nie przyjął” — stan do sprawdzenia
    if (wyslana) return doSprawdzenia(e)
    // przed 202: 4xx (także 429) = KSeF jej nie przyjął (referencje i hash tej wersji zdejmujemy); sieć, 5xx, przerwanie =
    // nie wiadomo (ponowienie wyśle ten sam numer, hash zostaje, bo ta wersja może być w KSeF)
    const przyczyna = przyczynaWysylki(e, !!deps.sygnal?.aborted)
    // LOGOWANIE z `przyczynaWysylki` = 401/403 na żądaniu (token odrzucony): żądanie odrzucone, nic w KSeF
    const pewnieNie = przyczyna === 'KSEF_ODMOWA' || przyczyna === 'LIMIT_ZADAN' || przyczyna === 'LOGOWANIE'
    // zdejmujemy tylko to, co zapisała TA próba (referencja jej sesji i hash jej wersji): odmowa przy otwarciu sesji
    // zostawia referencje wcześniejszej próby (wiersz z samym `sesjaRef` dalej blokuje zmianę daty)
    // odmowa przy otwarciu sesji (faktura nie wyszła) ma własny komunikat
    return blad(komunikatWysylki(przyczyna, tekstBledu(e), { otwarcieSesji: !sesja }), przyczyna, pewnieNie && sesja ? { czysc: true, hashe: start.hashe } : {})
  } finally {
    await sesja?.close().catch(() => {})
  }
}

class BladNumeru extends Error {}

type TrescPozaKsef = { ok: true; xml: string; bruttoGr: number; nettoGr: number; wejscie: WejscieFa3 } | { ok: false; problemy: ProblemFa3[]; powod: string }

/** Treść faktury albo korekty poza KSeF z bazy (nabywca z imieniem, nazwiskiem i adresem), tylko w pamięci. */
async function trescPozaKsef(db: Db, d: { rodzaj: string; orderId: string; packageNo: number; returnId: string }, n: { numer: string; dataWystawienia: string; now: Date }): Promise<TrescPozaKsef> {
  if (d.rodzaj === 'KOR') {
    const k = await szkicKorektyKsef(db, d.returnId, { now: n.now, wysylka: { numer: n.numer, dataWystawienia: n.dataWystawienia }, pozaKsef: true })
    if (!k.ok) return { ok: false, problemy: k.problemy, powod: `Korekta ma problemy danych: ${[k.powod, ...k.problemy.map((p) => p.tekst)].join(' ')}` }
    return { ok: true, xml: k.xml, bruttoGr: k.sumy.bruttoGr, nettoGr: k.sumy.nettoGr, wejscie: k.wejscie }
  }
  const f = await zlozFaktureDoWysylki(db, d.orderId, d.packageNo, { ...n, pozaKsef: true })
  if (!f.ok) return { ok: false, problemy: f.problemy, powod: `Faktura ma problemy danych: ${f.problemy.map((p) => p.tekst).join(' ')}` }
  return { ok: true, xml: f.xml, bruttoGr: f.bruttoGr, nettoGr: f.nettoGr, wejscie: f.wejscie }
}

/** Numer sprawdzeniowy treści przed przydziałem numeru z serii (nie trafia do bazy ani na wydruk). */
const NUMER_SPRAWDZENIA = 'SPRAWDZENIE'

/**
 * Faktura (albo korekta) dla osoby prywatnej wystawiona w Kompletorze POZA KSeF: firma z `konsumenciDoKsef` = false
 * (domyślnie), zamówienie bez prośby o fakturę na firmę i bez NIP-u nabywcy. Atomowo: numer z serii (korekta: z serii
 * korekt), data wystawienia, chwila wytworzenia i sumy zamrożone w jednej transakcji pod blokadą wiersza, status
 * `WYSTAWIONA_POZA_KSEF`. Bez połączenia z KSeF, bez tokenu KSeF i bez warunków środowiska KSeF.
 *
 * Idempotencja: wiersz z numerem nie dostaje drugiego (ponowienie zwraca ten sam numer), wyścig dwóch wywołań czeka na
 * blokadę wiersza, a wycofanie transakcji cofa licznik serii (bez dziury). Braki danych (nabywca bez imienia, nazwiska
 * albo adresu, pozycje, sprzedawca) odmawiają PRZED numerem: problemy zapisują się w szkicu (kody i stałe teksty, bez
 * danych klienta), więc automat nie bierze go ponownie, dopóki ktoś nie poprawi danych i nie przygotuje faktury od nowa.
 *
 * Treść składa się pod blokadą wiersza i w tej samej transakcji zapisuje się jej zaszyfrowana kopia (`tresc*`,
 * lib/klienci/tresc-faktury.ts) razem z hashem: PDF i CSV czytają kopię, więc późniejsza zmiana zamówienia, produktu
 * albo ustawień nie zmienia wystawionego dokumentu. Faktura (nie korekta) przed numerem jest przygotowana ponownie,
 * a twardy bezpiecznik w transakcji odmawia, gdy nabywca ma NIP, zamówienie prosi o fakturę na firmę albo firma wysyła
 * faktury osób prywatnych do KSeF. `przygotowany` = wywołujący właśnie przygotował szkic (automat).
 */
export async function wystawPozaKsef(db: Db, draftId: string, deps: Pick<ZaleznosciWysylki, 'now' | 'env' | 'xsdDir'> = {}, opcje: { przygotowany?: boolean } = {}): Promise<WynikWysylki> {
  const now = deps.now ?? new Date()
  let d0 = await db.ksefInvoiceDraft.findUnique({ where: { id: draftId } })
  if (!d0) return { wynik: 'odmowa', powod: 'Nie ma takiej faktury.' }
  if (d0.status === STATUS_WYSTAWIONA_POZA_KSEF && d0.numer) return { wynik: 'wystawiona', numer: d0.numer }
  if (d0.status !== 'POZA_KSEF') return { wynik: 'odmowa', powod: 'Ten dokument nie jest wystawiany poza KSeF.' }
  const kor = d0.rodzaj === 'KOR'
  if (!kor && !opcje.przygotowany) {
    // stary szkic: warunek „osoba prywatna, bez NIP-u, firma nie wysyła konsumentów do KSeF” sprawdzamy od nowa
    const odsw = await odswiezSzkicPozaKsef(db, d0, deps)
    if ('wynik' in odsw) return odsw
    if (odsw.status !== 'POZA_KSEF') return { wynik: 'odmowa', powod: POWOD_DO_KSEF }
    d0 = odsw
  }
  if (!kor) {
    const o = await db.order.findUnique({ where: { id: d0.orderId }, select: { id: true, channel: true, channelAccountId: true, externalId: true, parentOrderId: true } })
    const waluta = o ? await blokadaFakturyWaluta(db, o) : null
    if (waluta) return { wynik: 'odmowa', powod: waluta.powod }
  }
  const bramka = await bramkaDla(db, d0.orderId, deps.env ?? process.env, { pozaKsef: true })
  if (!bramka.dozwolona) return { wynik: 'odmowa', powod: bramka.powod }
  const cfg = parseKonfiguracjaKsef((await db.organization.findFirst({ select: { settings: true } }))?.settings ?? null)
  const seria = kor ? cfg.seriaKorekt : cfg.seria
  if (!seria) return { wynik: 'odmowa', powod: kor ? 'Brak serii numeracji korekt: ustaw ją w Ustawienia → Dokumenty i faktury → Dokumenty sprzedaży.' : 'Brak serii numeracji faktur: ustaw ją w Ustawienia → Dokumenty i faktury → Dokumenty sprzedaży.' }
  if (kor) {
    const fa = d0.korygowanaId ? await db.ksefInvoiceDraft.findUnique({ where: { id: d0.korygowanaId }, select: { status: true, numer: true } }) : null
    if (!fa || fa.status !== STATUS_WYSTAWIONA_POZA_KSEF || !fa.numer) return { wynik: 'odmowa', powod: 'Faktura korygowana nie jest wystawiona: najpierw wystaw fakturę.' }
  }
  const dzien = toWarsaw(now).day
  const szkic = d0
  const organizationId = organizationIdOf(db)
  // 1. Sprawdzenie treści przed transakcją: braki danych odmawiają bez zużycia numeru z serii i bez blokady
  const proba = await trescPozaKsef(db, szkic, { numer: NUMER_SPRAWDZENIA, dataWystawienia: dzien, now })
  if (!proba.ok) {
    await db.ksefInvoiceDraft.updateMany({ where: { id: draftId, status: 'POZA_KSEF', numer: null }, data: { problems: proba.problemy as unknown as Prisma.InputJsonValue, lastError: proba.powod.slice(0, 1000) } })
    return { wynik: 'odmowa', powod: proba.powod }
  }
  // 2. Pod blokadą wiersza (FOR UPDATE: zmiana pozycji i danych do faktury czeka na nią w `dokumentSprzedazy`) treść
  // składa się jeszcze raz, a numer, data, sumy, hash i zaszyfrowana kopia treści zapisują się w jednej transakcji.
  // Treść jest ta sama, z której liczymy sumy, więc wydruk, CSV i sumy nie mogą się rozjechać
  const start = await runTx(db, async (tx) => {
    await advisoryLock(tx, `ksef:${draftId}`)
    await tx.$queryRaw`SELECT id FROM "KsefInvoiceDraft" WHERE id = ${draftId} FOR UPDATE`
    const d = await tx.ksefInvoiceDraft.findUniqueOrThrow({ where: { id: draftId } })
    if (d.status === STATUS_WYSTAWIONA_POZA_KSEF && d.numer) return { kind: 'gotowa' as const, numer: d.numer }
    if (d.status !== 'POZA_KSEF' || d.numer) return { kind: 'odmowa' as const, powod: 'Stan tej faktury zmienił się w trakcie: odśwież kartę zamówienia.' }
    const t = await trescPozaKsef(db, szkic, { numer: NUMER_SPRAWDZENIA, dataWystawienia: dzien, now })
    if (!t.ok) return { kind: 'odmowa' as const, powod: t.powod }
    if (!kor) {
      // twardy bezpiecznik: faktura z NIP-em, z prośbą o fakturę na firmę albo w firmie wysyłającej konsumentów do KSeF
      // nigdy nie wychodzi poza KSeF (odmowa bez numeru)
      const o = await tx.order.findUnique({ where: { id: szkic.orderId }, select: { wantInvoiceNip: true } })
      const k = parseKonfiguracjaKsef((await tx.organization.findFirst({ select: { settings: true } }))?.settings ?? null)
      if (!o || o.wantInvoiceNip || k.konsumenciDoKsef || (t.wejscie.nabywca.nip ?? '').trim()) return { kind: 'odmowa' as const, powod: POWOD_DO_KSEF }
    }
    const numer = (await przydzielNumer(tx, seria, dzien)).numer
    if (await tx.ksefInvoiceDraft.findFirst({ where: { numer, id: { not: draftId } }, select: { id: true } })) throw new BladNumeru(`Numer ${numer} jest już zajęty (inna seria ma ten sam wzór): zmień wzór serii.`)
    const wejscie: WejscieFa3 = { ...t.wejscie, numer, dataWystawienia: dzien, wytworzono: now, ...(t.wejscie.korekta ? { korekta: t.wejscie.korekta } : {}) }
    const fa = zbudujFa3(wejscie)
    if (!fa.xml) return { kind: 'odmowa' as const, powod: `Dokument ma problemy danych: ${fa.problemy.map((p) => p.tekst).join(' ')}` }
    let kopia: ReturnType<typeof zaszyfrujTrescFaktury>
    try {
      kopia = zaszyfrujTrescFaktury(process.env, organizationId, draftId, wejscie)
    } catch {
      // bez klucza szyfrowania nie ma zamrożonej treści, więc nie ma wystawienia (numer wraca do serii)
      return { kind: 'odmowa' as const, powod: 'Brak klucza szyfrowania danych klientów: dokument nie może zostać wystawiony. Zgłoś to administratorowi.' }
    }
    await tx.ksefInvoiceDraft.update({
      where: { id: draftId },
      data: { numer, dataWystawienia: dzien, wytworzonaAt: now, seriaKod: seria.code, status: STATUS_WYSTAWIONA_POZA_KSEF, bruttoGr: t.bruttoGr, nettoGr: t.nettoGr, przyjetaAt: now, problems: [], lastError: null, przyczyna: null, srodowisko: null, invoiceHash: hashFaktury(fa.xml), ...kopia },
    })
    return { kind: 'wystawiona' as const, numer }
  }).catch((e) => {
    if (e instanceof BladNumeru) return { kind: 'odmowa' as const, powod: e.message }
    throw e
  })
  if (start.kind === 'odmowa') return { wynik: 'odmowa', powod: start.powod }
  return { wynik: 'wystawiona', numer: start.numer }
}

/** Powód odmowy wystawienia poza KSeF, gdy faktura musi iść do KSeF (NIP nabywcy, faktura na firmę, `konsumenciDoKsef`). */
const POWOD_DO_KSEF = 'Ta faktura idzie do KSeF (nabywca z NIP-em, prośba o fakturę na firmę albo firma wysyła faktury osób prywatnych do KSeF): wystaw ją przyciskiem „Wyślij do KSeF”.'

type Szkic = NonNullable<Awaited<ReturnType<Db['ksefInvoiceDraft']['findUnique']>>>

/**
 * Ponowne przygotowanie szkicu faktury (nie korekty) bez numeru przed wystawieniem: warunek „poza KSeF” zależy od danych
 * do faktury i ustawień, które mogły się zmienić od przygotowania. Wynik = świeży wiersz (status może być już „do KSeF”).
 */
async function odswiezSzkicPozaKsef(db: Db, d: Szkic, deps: Pick<ZaleznosciWysylki, 'now' | 'xsdDir'>): Promise<Szkic | Extract<WynikWysylki, { wynik: 'odmowa' }>> {
  if (d.numer || d.rodzaj === 'KOR') return d
  const p = await prepareKsefForOrder(db, d.orderId, { now: deps.now, xsdDir: deps.xsdDir })
  if (p.wynik === 'nie_dotyczy') return { wynik: 'odmowa', powod: p.powod }
  const w = await db.ksefInvoiceDraft.findFirst({ where: { orderId: d.orderId, packageNo: d.packageNo, returnId: '' } })
  if (!w) return { wynik: 'odmowa', powod: 'Nie udało się przygotować faktury.' }
  return w
}

const godzina = (d: Date) => new Intl.DateTimeFormat('pl-PL', { timeZone: 'Europe/Warsaw', hour: '2-digit', minute: '2-digit' }).format(d)

type Zapis = (data: Prisma.KsefInvoiceDraftUpdateManyMutationInput) => Promise<boolean>

/**
 * Zapis wyniku przetwarzania (tylko z WYSYLANA). `h.hashe` = hashe wersji wysłanych PRZED tą próbą (jedna z nich
 * jest oryginałem przy dublu), `h.hashKsef` = hash dokumentu, którego status czytamy, `h.poOdrzuceniu` = lista hashy po
 * pewnym odrzuceniu tej wersji (bez jej hashu); brak = status wcześniejszej próby (lista bez zmian).
 */
async function rozstrzygnij(
  zapisz: Zapis,
  przejeta: WynikWysylki,
  numer: string,
  o: KsefInvoiceOutcome,
  transport: KsefTransport,
  sesjaRef: string,
  fakturaRef: string,
  now: Date,
  h: { hashe: string[]; hashKsef: string | null; poOdrzuceniu?: string[] },
): Promise<WynikWysylki> {
  if (o.state === 'pending') {
    if (!(await zapisz({ status: 'WYSLANA', wysylkaOd: null, lastError: null, probyOdczytu: 0 }))) return przejeta
    return { wynik: 'w_toku', numer, powod: 'KSeF przetwarza fakturę: numer KSeF pojawi się za chwilę.' }
  }
  if (o.state === 'rejected') {
    // nie ma jej w KSeF: ponowienie po poprawce wyśle ten sam numer od nowa. Hash tej wersji zdejmujemy (nie jest
    // w KSeF); hashe wcześniejszych prób zostają: bez pewności co do kolejności sprawdzeń KSeF (dubel czy treść) nie
    // wiemy, czy któraś z nich nie została przyjęta
    const hashe = h.poOdrzuceniu ?? h.hashe.filter((x) => x !== h.hashKsef)
    if (!(await zapisz({ status: 'ODRZUCONA', lastError: o.message.slice(0, 1000), przyczyna: 'KSEF_ODMOWA', wysylkaOd: null, sesjaRef: null, fakturaRef: null, invoiceHash: null, probyOdczytu: 0, hasheWyslane: { set: hashe } }))) return przejeta
    return { wynik: 'odrzucona', numer, powod: o.message }
  }
  const ksefNumer = o.state === 'accepted' ? o.ksefNumber : o.ksefNumber
  let upo: string | null = null
  try {
    if (o.state === 'accepted') upo = await downloadInvoiceUpo(transport, sesjaRef, fakturaRef)
    else if (o.ksefNumber && o.originalSessionReferenceNumber) upo = await downloadInvoiceUpoByKsefNumber(transport, o.originalSessionReferenceNumber, o.ksefNumber)
  } catch {
    upo = null // brakujące UPO dociąga `uzupelnijPrzyjetaKsef` w przebiegu workera; faktura jest przyjęta
  }
  // dubel: referencje wskazują sesję ORYGINAŁU (z niej UPO i, gdy KSeF nie podał numeru, numer KSeF po numerze faktury);
  // referencje próby-dubla nic już nie dają. Hash oryginału znamy tylko, gdy wcześniejsze próby wysłały jedną wersję
  const refy = o.state === 'duplicate' ? { sesjaRef: o.originalSessionReferenceNumber, fakturaRef: null } : {}
  const wczesniejsze = [...new Set(h.hashe)]
  const invoiceHash = o.state === 'accepted' ? h.hashKsef : wczesniejsze.length === 1 ? wczesniejsze[0]! : null
  const ok = await zapisz({
    status: 'PRZYJETA',
    ksefNumer,
    upo,
    przyjetaAt: now,
    wysylkaOd: null,
    invoiceHash,
    probyOdczytu: 0,
    przyczyna: null,
    ...refy,
    lastError: o.state === 'duplicate' ? `KSeF miał już tę fakturę (dubel 440): zapisano numer oryginału${ksefNumer ? '' : ', ale KSeF go nie podał (system spróbuje go odczytać z sesji oryginału)'}.` : null,
  })
  return ok ? { wynik: 'przyjeta', numer, ksefNumer } : przejeta
}

/**
 * Przyjęta faktura bez numeru KSeF albo bez UPO (dubel 440 bez numeru oryginału, nieudane pobranie UPO): dociąga
 * brakujące z KSeF. Numer KSeF z listy faktur sesji oryginału po naszym numerze i hashu,
 * UPO po referencji faktury albo po numerze KSeF. Bez referencji sesji nie ma skąd: zostaje komunikat dla człowieka.
 * Woła go przebieg workera; idempotentne (zapisuje tylko brakujące pola). `niezgodna` = w sesji jest faktura o tym
 * numerze z inną treścią: numeru nie przypisujemy, sprawdza człowiek.
 */
export async function uzupelnijPrzyjetaKsef(db: Db, draftId: string, deps: ZaleznosciWysylki): Promise<'uzupelniona' | 'bez_zmian' | 'odmowa' | 'niezgodna'> {
  const d = await db.ksefInvoiceDraft.findUnique({ where: { id: draftId } })
  if (!d || d.status !== 'PRZYJETA' || !d.sesjaRef || !d.numer || (d.ksefNumer && d.upo)) return 'bez_zmian'
  const bramka = await bramkaDla(db, d.orderId, deps.env ?? process.env)
  if (!bramka.dozwolona) return 'odmowa'
  const now = deps.now ?? new Date()
  let transport: KsefTransport
  if (deps.transport) transport = deps.transport
  else if (deps.polaczenie) transport = await deps.polaczenie.daj(bramka)
  else {
    const cfg = parseKonfiguracjaKsef((await db.organization.findFirst({ select: { settings: true } }))?.settings ?? null)
    const tok = (await resolveSecrets(db, [KSEF_TOKEN], deps.secrets))[KSEF_TOKEN]
    if (!tok || !cfg.sprzedawca) return 'odmowa'
    transport = await KsefPolaczenie.otworz(bramka, { nip: cfg.sprzedawca.nip, token: tok }, { fetch: deps.fetch, sleep: deps.sleep, now: () => now, zegar: deps.zegar, sygnal: deps.sygnal })
  }
  let ksefNumer = d.ksefNumer
  let fakturaRef = d.fakturaRef
  let invoiceHash = d.invoiceHash
  if (!ksefNumer) {
    const hashe = [...new Set([...d.hasheWyslane, ...(d.invoiceHash ? [d.invoiceHash] : [])])]
    const f = await znajdzFaktureWSesji(transport, d.sesjaRef, d.numer, { hashe, dataWystawienia: d.dataWystawienia })
    if (f.stan === 'inna_tresc') {
      await db.ksefInvoiceDraft.update({
        where: { id: draftId },
        data: { probyUzupelnienia: UZUPELNIANIE_PROB_MAX, lastError: `W sesji oryginału jest faktura o numerze ${d.numer}, ale z inną treścią niż wysłana z Kompletora: numeru KSeF nie przypisano. ${KOMUNIKAT_UZUPELNIANIA}` },
      })
      return 'niezgodna'
    }
    if (f.stan === 'znaleziona' && f.faktura.ksefNumber) {
      ksefNumer = f.faktura.ksefNumber
      fakturaRef = f.faktura.referenceNumber
      invoiceHash = f.faktura.invoiceHash || invoiceHash
      // numer KSeF zapisany od razu, przed pobraniem UPO (błąd UPO nie gubi znalezionego numeru; kolejne próby
      // dociągają już tylko UPO)
      await db.ksefInvoiceDraft.update({ where: { id: draftId }, data: { ksefNumer, fakturaRef, invoiceHash } })
    }
  }
  let upo = d.upo
  if (ksefNumer && !upo) {
    upo = fakturaRef ? await downloadInvoiceUpo(transport, d.sesjaRef, fakturaRef) : await downloadInvoiceUpoByKsefNumber(transport, d.sesjaRef, ksefNumer)
  }
  if (ksefNumer === d.ksefNumer && upo === d.upo) return 'bez_zmian'
  await db.ksefInvoiceDraft.update({ where: { id: draftId }, data: { ksefNumer, upo, fakturaRef, invoiceHash, ...(ksefNumer && upo ? { lastError: null, probyUzupelnienia: 0, nastepnaProbaOd: null } : {}) } })
  return 'uzupelniona'
}

/**
 * Korekta przy zwrocie do KSeF (przycisk „Korekta” na liście faktur i „Wyślij korektę do KSeF” na karcie zwrotu):
 * zakłada wiersz korekty (raz na zwrot) i wysyła go. Faktura korygowana musi być przyjęta w KSeF.
 */
export async function wyslijKorekteKsef(db: Db, returnId: string, deps: ZaleznosciWysylki): Promise<WynikWysylki> {
  const organizationId = organizationIdOf(db)
  const r = await db.return.findUnique({ where: { id: returnId }, select: { id: true, orderId: true, status: true, order: { select: { packageNo: true } } } })
  if (!r) return { wynik: 'odmowa', powod: 'Nie ma takiego zwrotu.' }
  if (r.status === 'ODRZUCONY' || r.status === 'ZGLOSZONY') return { wynik: 'odmowa', powod: r.status === 'ODRZUCONY' ? 'Zwrot odrzucony: korekta nie jest potrzebna.' : 'Najpierw odbierz paczkę i oznacz pozycje zwrotu.' }
  const fa = await db.ksefInvoiceDraft.findFirst({ where: { orderId: r.orderId, packageNo: r.order.packageNo, returnId: '' }, select: { id: true, status: true, numer: true, ksefNumer: true, bruttoGr: true, nettoGr: true, wersjaSchemy: true } })
  // faktura wystawiona poza KSeF (osoba prywatna): korekta też poza KSeF, z serii korekt, bez numeru KSeF
  const pozaKsef = fa?.status === STATUS_WYSTAWIONA_POZA_KSEF && !!fa.numer
  if (!fa || (!pozaKsef && (fa.status !== 'PRZYJETA' || !fa.ksefNumer))) return { wynik: 'odmowa', powod: 'Faktura tego zamówienia nie jest przyjęta w KSeF ani wystawiona: korektę wystawisz po wystawieniu faktury.' }
  const id = idKorekty(organizationId, returnId)
  // szkic bez nabywcy do sum (ujemne kwoty) i walidacji danych; prawdziwa treść składa się przy wysyłce
  const szkic = await szkicKorektyKsef(db, returnId, { now: deps.now })
  if (!szkic.ok) return { wynik: 'odmowa', powod: [szkic.powod, ...szkic.problemy.map((p) => p.tekst)].join(' ') }
  const sumy = szkic.sumy
  try {
    await db.ksefInvoiceDraft.create({ data: { id, organizationId, orderId: r.orderId, packageNo: r.order.packageNo, returnId, rodzaj: 'KOR', korygowanaId: fa.id, status: pozaKsef ? 'POZA_KSEF' : 'ODLOZONA', wersjaSchemy: fa.wersjaSchemy, bruttoGr: sumy.bruttoGr, nettoGr: sumy.nettoGr } })
  } catch (e) {
    if (!(e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002')) throw e // ponowienie: wiersz już jest
  }
  return wyslijDoKsef(db, id, deps)
}

/**
 * Faktura zamówienia z karty albo z listy: przygotowanie szkicu (gdy go nie ma albo bez numeru), potem wysyłka do KSeF
 * albo, dla osoby prywatnej w firmie bez faktur konsumenckich w KSeF, wystawienie poza KSeF (`wystawPozaKsef`).
 * Bramka przed przygotowaniem bez warunków środowiska KSeF (faktura poza KSeF ich nie potrzebuje); wysyłka do KSeF
 * sprawdza pełną bramkę sama.
 */
export async function wyslijFaktureKsef(db: Db, orderId: string, deps: ZaleznosciWysylki): Promise<WynikWysylki> {
  const w = await przygotujDoWystawienia(db, orderId, deps)
  if ('wynik' in w) return w
  return wyslijDoKsef(db, w.id, deps)
}

/** Szkic faktury zamówienia gotowy do wystawienia (`id`, `status`) albo odmowa. */
async function przygotujDoWystawienia(db: Db, orderId: string, deps: ZaleznosciWysylki): Promise<{ id: string; status: string } | Extract<WynikWysylki, { wynik: 'odmowa' }>> {
  const o = await db.order.findUnique({ where: { id: orderId }, select: { id: true, packageNo: true } })
  if (!o) return { wynik: 'odmowa', powod: 'Nie ma takiego zamówienia.' }
  const b = await bramkaDla(db, orderId, deps.env ?? process.env, { pozaKsef: true })
  if (!b.dozwolona) return { wynik: 'odmowa', powod: b.powod }
  const d = await db.ksefInvoiceDraft.findFirst({ where: { orderId, packageNo: o.packageNo, returnId: '' }, select: { id: true, numer: true } })
  if (!d?.numer) {
    const p = await prepareKsefForOrder(db, orderId, { now: deps.now, xsdDir: deps.xsdDir })
    if (p.wynik === 'nie_dotyczy') return { wynik: 'odmowa', powod: p.powod }
  }
  const w = await db.ksefInvoiceDraft.findFirst({ where: { orderId, packageNo: o.packageNo, returnId: '' }, select: { id: true, status: true } })
  if (!w) return { wynik: 'odmowa', powod: 'Nie udało się przygotować faktury.' }
  return w
}

/**
 * Faktury automatu KSeF na ten przebieg: zamówienia, które doszły do momentu wystawienia po włączeniu (zdarzenie statusu
 * po chwili włączenia, jak tor dokumentów wFirmy; przy momencie „po opłaceniu” także przyjęcie albo wpłata, tylko
 * zamówienia PAID), bez faktury KSeF z numerem i bez szkicu, który sam nie przejdzie (problemy danych, także szkic poza
 * KSeF bez kompletu danych nabywcy), najstarsze zmiany najpierw, najwyżej `limit`.
 *
 * Zamówienie w obcej walucie nie dostaje faktury KSeF (lib/rdzen/waluta.ts), więc
 * nie może zajmować miejsca w partii. Zamówienie zatrzymane już bezpiecznikiem (najnowszy ślad `FAKTURA_OBCA_WALUTA`)
 * odpada w zapytaniu, jak w kolejce faktur wFirmy (`pendingInvoices`); nowe dostaje ślad i alert raz (waluty całej
 * listy kandydatów jednym zapytaniem) i też odpada, zanim policzymy limit. Błąd oznaczenia jednego zamówienia nie
 * zatrzymuje reszty: zamówienie i tak wypada z partii (faktura bez waluty nie wyjdzie), oznaczenie ponowi następny
 * przebieg.
 */
export async function kandydaciKsef(db: Db, u: ReturnType<typeof parseUstawieniaDokumentow>, limit: number, actorId: string): Promise<{ id: string; packageNo: number; wantInvoiceNip: boolean }[]> {
  const od = u.fakturyWlaczoneOd ? new Date(u.fakturyWlaczoneOd) : null
  if (!od) return []
  const statusy = statusyMomentu(u.wystawiajPrzy)
  // moment „po opłaceniu”: zamówienie opłacone (PAID; pobranie, nieopłacone i niedopłata nie), w dowolnym statusie od
  // przyjęcia do odbioru, z wpisem przyjęcia, opłacenia albo statusu po chwili włączenia. Faktura z numerem wyklucza
  // zamówienie niżej, więc późniejsze „Spakowane” czy „Wysłane” nie dają drugiej faktury
  const zdarzenia = zdarzeniaMomentu(u.wystawiajPrzy)
  const zatrzymane = await zamowieniaZatrzymaneWaluta(db)
  // wykluczenia w samym zapytaniu (NOT EXISTS), nie po pobraniu partii: inaczej 500 najstarszych zamówień z fakturą
  // zapełnia partię i nowe zamówienia nie dostają faktur. Poza kolejką: faktura z numerem, szkic z problemami danych
  // i szkic poza KSeF z problemami (brak adresu nabywcy osoby prywatnej itp.); szkic poza KSeF bez problemów automat
  // wystawia (`wystawPozaKsef`). Paczka dodatkowa odpada, gdy zamówienie główne ma fakturę wystawioną przed jej
  // powstaniem i przed spakowaniem (faktura „po opłaceniu” objęła już jej towar), więc nie ma drugiej faktury
  const ids = await db.$queryRaw<{ id: string }[]>`
    SELECT o.id FROM "Order" o
    WHERE o.status::text = ANY(${statusy as string[]}::text[])
      AND (${u.wystawiajPrzy !== 'OPLACONE'}::boolean OR o."paymentState"::text = 'PAID')
      AND (${!u.tylkoNaZadanie}::boolean OR o."wantInvoiceNip" = true)
      AND (${zatrzymane.length === 0}::boolean OR NOT (o.id = ANY(${zatrzymane}::text[])))
      AND EXISTS (SELECT 1 FROM "OrderEvent" e WHERE e."orderId" = o.id AND e.kind = ANY(${zdarzenia as string[]}::text[]) AND e."createdAt" >= (${od.toISOString()}::timestamptz AT TIME ZONE 'UTC'))
      AND NOT EXISTS (
        SELECT 1 FROM "KsefInvoiceDraft" d
        WHERE d."orderId" = o.id AND d."packageNo" = o."packageNo" AND d."returnId" = ''
          AND (d.numer IS NOT NULL OR d.status = 'BLAD_WALIDACJI' OR (d.status = 'POZA_KSEF' AND d.problems <> '[]'::jsonb))
      )
      AND NOT (o."parentOrderId" IS NOT NULL AND EXISTS (
        SELECT 1 FROM "KsefInvoiceDraft" p
        WHERE p."orderId" = o."parentOrderId" AND p."returnId" = '' AND p.rodzaj = 'VAT' AND p.numer IS NOT NULL
          AND COALESCE(p."wytworzonaAt", p."przyjetaAt", p."updatedAt") <= o."createdAt"
          AND NOT EXISTS (SELECT 1 FROM "OrderEvent" pe WHERE pe."orderId" = o."parentOrderId" AND pe.kind = 'SPAKOWANE' AND pe."createdAt" <= COALESCE(p."wytworzonaAt", p."przyjetaAt", p."updatedAt"))
      ))
    ORDER BY o."updatedAt" ASC, o.id ASC
    LIMIT 500`
  const rows = ids.length
    ? await db.order.findMany({ where: { id: { in: ids.map((x) => x.id) } }, select: { id: true, packageNo: true, wantInvoiceNip: true, channel: true, channelAccountId: true, externalId: true, parentOrderId: true } })
    : []
  const poId = new Map(rows.map((r) => [r.id, r]))
  const wolne = ids.flatMap((x) => (poId.has(x.id) ? [poId.get(x.id)!] : []))
  const waluty = await walutyZamowien(db, wolne)
  const out: { id: string; packageNo: number; wantInvoiceNip: boolean }[] = []
  for (const k of wolne) {
    if (obcaWaluta(waluty.get(k.id))) {
      try {
        await blokadaFakturyWaluta(db, k, { oznacz: { actorId } })
      } catch {
        // ślad i alert ponowi następny przebieg; zamówienie i tak nie idzie do KSeF
      }
      continue
    }
    if (out.length < limit) out.push({ id: k.id, packageNo: k.packageNo, wantInvoiceNip: k.wantInvoiceNip })
  }
  return out
}

export interface StatystykiKsef {
  wyslane: number
  przyjete: number
  bledy: number
  sprawdzone: number
  porzucone: number
  /** Przyjęte, którym dociągnięto numer KSeF albo UPO. */
  uzupelnione: number
  /** automatyczne ponowienia faktur z błędem wysyłki z przyczyny „naszej”. */
  ponowione: number
  /** przyjęte, którym po limicie prób zostawiono komunikat do sprawdzenia ręcznego. */
  doRecznego: number
  /** Przebieg przerwany limitem czasu zadania albo budżetem czasu (reszta poczeka na następny). */
  przerwany: boolean
  /** logowanie wspólnego połączenia się nie udało; przebieg nie zaczął kolejnych dokumentów. */
  logowanieNieudane: boolean
  /** faktury dla osób prywatnych wystawione poza KSeF w tym przebiegu (bez połączenia z KSeF). */
  pozaKsef: number
}

/**
 * Przebieg workera (co kilka minut): porzucone próby → BLAD_WYSYLKI, statusy wysłanych (WYSLANA), automatyczne
 * ponowienia błędów z przyczyny „naszej”, dociąganie numeru KSeF/UPO, potem faktury zamówień, które
 * doszły do momentu wystawienia z ustawień firmy. Dokument po dokumencie: błąd jednego nie zatrzymuje reszty. Bez
 * bramki (program, wyłącznik, środowisko) przebieg nic nie robi.
 *
 * jedno połączenie z KSeF na przebieg (otwierane leniwie przy pierwszym dokumencie, który potrzebuje sieci),
 * czekanie na wynik `CZEKAJ_W_PRZEBIEGU_MS` (stan dociąga następny przebieg), a przy `koniecMs` kolejny dokument nie
 * zaczyna się, gdy do końca budżetu zostało mniej niż `zapasMs`.
 */
export async function przebiegKsef(db: Db, deps: ZaleznosciWysylki & { limit?: number; zapasMs?: number }): Promise<StatystykiKsef> {
  const now = deps.now ?? new Date()
  const zegar = deps.zegar ?? Date.now
  const s: StatystykiKsef = { wyslane: 0, przyjete: 0, bledy: 0, sprawdzone: 0, porzucone: 0, uzupelnione: 0, ponowione: 0, doRecznego: 0, przerwany: false, logowanieNieudane: false, pozaKsef: 0 }
  const org = await db.organization.findFirst({ select: { settings: true } })
  const settings = org?.settings ?? null
  const u = parseUstawieniaDokumentow(settings)
  if (programFaktur(settings, { maWfirme: (await zrodloStanu(db)) === 'WFIRMA' }) !== 'ksef' || !u.fakturyWlaczone) return s
  const polaczenie = deps.transport || deps.polaczenie ? deps.polaczenie : wspolnePolaczenie(db, deps)
  const d: ZaleznosciWysylki = { ...deps, polaczenie, czekajNaWynikMs: deps.czekajNaWynikMs ?? CZEKAJ_W_PRZEBIEGU_MS, actorId: deps.actorId ?? 'system:worker' }
  const zapas = deps.zapasMs ?? ZAPAS_PRZEBIEGU_MS
  const koniec = () => {
    if (polaczenie?.nieudane) s.logowanieNieudane = true
    return s
  }
  const poLimicie = () => !!deps.sygnal?.aborted || (deps.koniecMs !== undefined && deps.koniecMs - zegar() < zapas)
  const przerwac = () => {
    if (poLimicie()) return (s.przerwany = true)
    if (polaczenie?.nieudane) return (s.logowanieNieudane = true)
    return false
  }
  // komunikat zależy od tego, czy automat tę fakturę jeszcze weźmie. Licznika ponowień nie zerujemy: próba, która
  // za każdym razem zatrzymuje serwer, nie może krążyć bez końca
  const porzucona = { status: 'WYSYLANA', wysylkaOd: { lt: new Date(now.getTime() - PROBA_PORZUCONA_MS) } } as const
  const porzuconeAuto = await db.ksefInvoiceDraft.updateMany({
    where: { ...porzucona, ponowieniaAuto: { lt: PONOWIENIA_AUTO_MAX } },
    data: { status: 'BLAD_WYSYLKI', przyczyna: 'PORZUCONA', nastepnaProbaOd: now, lastError: 'Próba przerwana (serwer zatrzymał się w trakcie). System ponowi ją sam z tym samym numerem; możesz też kliknąć „Ponów”.', wysylkaOd: null },
  })
  const porzuconeReczne = await db.ksefInvoiceDraft.updateMany({
    where: { ...porzucona, ponowieniaAuto: { gte: PONOWIENIA_AUTO_MAX } },
    data: { status: 'BLAD_WYSYLKI', przyczyna: 'PORZUCONA', nastepnaProbaOd: null, lastError: `Próba przerwana (serwer zatrzymał się w trakcie). System ponawiał już ${PONOWIENIA_AUTO_MAX} razy: kliknij „Ponów” (ten sam numer, bez drugiej faktury).`, wysylkaOd: null },
  })
  s.porzucone = porzuconeAuto.count + porzuconeReczne.count
  const licz = (w: WynikWysylki) => {
    if (w.wynik === 'przyjeta') s.przyjete++
    else if (w.wynik === 'wystawiona') s.pozaKsef++
    else if (w.wynik === 'blad' || w.wynik === 'odrzucona') s.bledy++
  }
  // automat, część 1 (na początku przebiegu): zamówienia osób prywatnych w firmie bez faktur konsumenckich w KSeF
  // dostają szkic i fakturę poza KSeF od razu, bez połączenia z KSeF, więc nie czekają na sieć, token ani błąd
  // logowania. Gdy szkic jednak idzie do KSeF (NIP w danych do faktury), zamówienie dołącza do części 2. Faktury na
  // firmę (i wszystkie przy `konsumenciDoKsef`) idą na koniec przebiegu jak dotąd: logowanie przed nadaniem numeru
  const konsumenciDoKsef = parseKonfiguracjaKsef(settings).konsumenciDoKsef
  const doKsef: { id: string }[] = []
  for (const o of await kandydaciKsef(db, u, deps.limit ?? 20, d.actorId ?? 'system:worker')) {
    if (konsumenciDoKsef || o.wantInvoiceNip) {
      doKsef.push(o)
      continue
    }
    if (poLimicie()) {
      s.przerwany = true
      return koniec()
    }
    try {
      const w = await przygotujDoWystawienia(db, o.id, d)
      if ('wynik' in w) continue
      if (w.status === 'POZA_KSEF') licz(await wystawPozaKsef(db, w.id, d, { przygotowany: true }))
      else doKsef.push(o)
    } catch {
      s.bledy++
    }
  }
  // faktury wystawione, po których doszedł brak z rozliczeniem albo anulowanie: alert dla biura raz na fakturę (korekta
  // ręcznie); błąd tu nie zatrzymuje wysyłki, następny przebieg ponowi
  try {
    await alertyFakturDoKorekty(db)
  } catch {
    // alert ponowi następny przebieg
  }
  for (const x of await db.ksefInvoiceDraft.findMany({ where: { status: 'WYSLANA' }, select: { id: true }, orderBy: { updatedAt: 'asc' }, take: deps.limit ?? 20 })) {
    if (przerwac()) return koniec()
    s.sprawdzone++
    try {
      licz(await wyslijDoKsef(db, x.id, d))
    } catch {
      s.bledy++
    }
  }
  // błąd wysyłki z przyczyny „naszej” (sieć, limit czasu, 429/5xx przed przyjęciem, logowanie, porzucona próba):
  // ponowienie tym samym numerem (dubel KSeF odrzuca kodem 440 z numerem oryginału), z odstępem i limitem prób
  const doPonowienia = await db.ksefInvoiceDraft.findMany({
    where: { status: 'BLAD_WYSYLKI', przyczyna: { in: [...PRZYCZYNY_AUTO] }, ponowieniaAuto: { lt: PONOWIENIA_AUTO_MAX }, numer: { not: null }, OR: [{ nastepnaProbaOd: null }, { nastepnaProbaOd: { lte: now } }] },
    select: { id: true },
    orderBy: { updatedAt: 'asc' },
    take: deps.limit ?? 20,
  })
  for (const x of doPonowienia) {
    if (przerwac()) return koniec()
    s.ponowione++
    try {
      licz(await wyslijDoKsef(db, x.id, { ...d, ponowienieAuto: true }))
    } catch {
      s.bledy++
    }
  }
  // przyjęte bez numeru KSeF albo bez UPO (z referencją sesji, z ostatnich dni), najstarsze zmiany najpierw;
  // kolejne próby z rosnącym odstępem (`nastepnaProbaOd`, te same odstępy co ponowienia wysyłki), a po
  // `UZUPELNIANIE_PROB_MAX` nieudanych komunikat dla człowieka i koniec prób. Nieudane logowanie przebiegu nie liczy się
  // jako próba (to awaria połączenia, nie tej faktury)
  const uzupelnij = await db.ksefInvoiceDraft.findMany({
    where: {
      status: 'PRZYJETA',
      sesjaRef: { not: null },
      probyUzupelnienia: { lt: UZUPELNIANIE_PROB_MAX },
      przyjetaAt: { gte: new Date(now.getTime() - UZUPELNIANIE_DNI * 86_400_000) },
      AND: [{ OR: [{ ksefNumer: null }, { upo: null }] }, { OR: [{ nastepnaProbaOd: null }, { nastepnaProbaOd: { lte: now } }] }],
    },
    select: { id: true, probyUzupelnienia: true },
    orderBy: { updatedAt: 'asc' },
    take: Math.min(deps.limit ?? 20, 5),
  })
  const nieudane = async (x: { id: string; probyUzupelnienia: number }) => {
    if (polaczenie?.nieudane) return
    const n = x.probyUzupelnienia + 1
    const koniec = n >= UZUPELNIANIE_PROB_MAX
    if (koniec) s.doRecznego++
    await db.ksefInvoiceDraft
      .update({ where: { id: x.id }, data: { updatedAt: now, probyUzupelnienia: n, nastepnaProbaOd: koniec ? null : new Date(now.getTime() + odstepPonowienia(n - 1)), ...(koniec ? { lastError: `${KOMUNIKAT_UZUPELNIANIA} (${n} prób)` } : {}) } })
      .catch(() => {})
  }
  for (const x of uzupelnij) {
    if (przerwac()) return koniec()
    try {
      const w = await uzupelnijPrzyjetaKsef(db, x.id, d)
      if (w === 'uzupelniona') s.uzupelnione++
      else if (w === 'niezgodna') s.doRecznego++
      else if (w === 'bez_zmian') await nieudane(x)
      else await db.ksefInvoiceDraft.update({ where: { id: x.id }, data: { updatedAt: now } }) // odmowa bramki: na koniec kolejki
    } catch {
      s.bledy++
      await nieudane(x)
    }
  }
  // automat, część 2: faktury do KSeF zamówień, które doszły do momentu wystawienia po włączeniu (`doKsef` z części 1),
  // bez faktury z numerem i bez szkicu, który sam nie przejdzie (problemy danych)
  const doWyslania = doKsef
  if (!doWyslania.length || przerwac()) return koniec()
  // logowanie PRZED nadaniem numeru pierwszemu nowemu dokumentowi. Przy nieudanym logowaniu nowe dokumenty nie
  // dostają numerów, o ile błąd logowania już widać na liście faktur (wiersz BLAD_WYSYLKI z LOGOWANIE/KONFIGURACJA);
  // bez takiego wiersza jeden dokument idzie jak dotąd (numer + błąd przy nim), żeby problem nie był cichy. Samo
  // logowanie nie dotyka wierszy ani serii numeracji, więc idempotencja bez zmian. Bez schematów FA(3) albo bez serii
  // dokument i tak odmówi przed siecią, więc wtedy nie logujemy się wcale
  let jedenMimoBledu = false
  const mozeWyjsc = !!parseKonfiguracjaKsef(settings).seria && !!(await wczytajSchematy(deps.xsdDir ?? katalogXsd())).schematy
  if (polaczenie && !polaczenie.nieudane && mozeWyjsc) {
    const b = await bramkaDla(db, doWyslania[0]!.id, deps.env ?? process.env)
    if (b.dozwolona) {
      try {
        await polaczenie.daj(b)
      } catch {
        s.logowanieNieudane = true
        // logowanie przerwane limitem zadania to nie błąd tokenu: żaden dokument nie startuje po limicie
        if (poLimicie()) {
          s.przerwany = true
          return koniec()
        }
        if (await db.ksefInvoiceDraft.count({ where: { status: 'BLAD_WYSYLKI', przyczyna: { in: ['LOGOWANIE', 'KONFIGURACJA'] } } })) return koniec()
        jedenMimoBledu = true
      }
    }
  }
  for (const [i, o] of doWyslania.entries()) {
    // dokument „mimo błędu logowania” omija tylko składnik `polaczenie.nieudane`, nie sygnał ani budżet czasu
    if (i === 0 && jedenMimoBledu ? poLimicie() && (s.przerwany = true) : przerwac()) return koniec()
    try {
      const w = await wyslijFaktureKsef(db, o.id, d)
      if (w.wynik !== 'odmowa') s.wyslane++
      licz(w)
    } catch {
      s.bledy++
    }
  }
  return koniec()
}

export const KOMUNIKAT_NOWEGO_TOKENU = 'Token KSeF zmieniony: system ponowi wysyłkę sam z tym samym numerem w najbliższym przebiegu (do kilku minut); możesz też kliknąć „Ponów”.'

/**
 * po zapisie nowego tokenu KSeF (Ustawienia → Dokumenty sprzedaży) faktury, które nie wyszły przez nieudane
 * logowanie (`LOGOWANIE`, także z wyczerpanymi ponowieniami) albo brak tokenu (`KONFIGURACJA`), wracają do automatu
 * z pełną pulą ponowień, bez klikania „Ponów” przy każdej. Przyczyna przechodzi na `LOGOWANIE` (logowanie nowym
 * tokenem jeszcze nie sprawdzone; przy złym tokenie znów wstrzyma nowe numery). Tylko wiersze `BLAD_WYSYLKI`
 * z numerem: żywej próby ani przyjętej faktury nie rusza. To samo, co „Ponów” człowieka (ten sam numer, dubel = 440),
 * więc idempotentne. Klient bazy firmy (RLS). Zwraca liczbę wierszy.
 */
export async function poZapisieTokenuKsef(db: Db, now: Date = new Date()): Promise<number> {
  const r = await db.ksefInvoiceDraft.updateMany({
    where: { status: 'BLAD_WYSYLKI', przyczyna: { in: ['LOGOWANIE', 'KONFIGURACJA'] }, numer: { not: null } },
    data: { przyczyna: 'LOGOWANIE', ponowieniaAuto: 0, nastepnaProbaOd: now, lastError: KOMUNIKAT_NOWEGO_TOKENU },
  })
  return r.count
}

/** limit próby ręcznej z panelu („Ponów”, korekta); krótszy niż `PROBA_PORZUCONA_MS` (sprzątacz jej nie trafi). */
export const PROBA_RECZNA_LIMIT_MS = 2 * 60_000
export const KOMUNIKAT_PROBY_RECZNEJ = 'Wysyłka trwa dłużej niż zwykle: system dokończy ją sam z tym samym numerem. Sprawdź listę faktur za kilka minut.'

/**
 * próba ręczna z panelu z limitem czasu jak w workerze. Po `limitMs` sygnał przerywa żądania KSeF (przed 202 =
 * `PRZERWANA`, automat dokończy tym samym numerem; po 202 = stan do sprawdzenia), a gdyby coś mimo to wisiało, ekran po
 * limicie + 15 s dostaje komunikat „w toku” (próba kończy się w tle, jej zapisy chroni znacznik próby).
 */
export async function zLimitemProbyRecznej(deps: ZaleznosciWysylki, f: (d: ZaleznosciWysylki) => Promise<WynikWysylki>, limitMs = PROBA_RECZNA_LIMIT_MS): Promise<WynikWysylki> {
  const ctrl = new AbortController()
  const t = setTimeout(() => ctrl.abort(), limitMs)
  let awaryjny: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      f({ ...deps, sygnal: ctrl.signal, czekajNaWynikMs: deps.czekajNaWynikMs ?? Math.min(60_000, Math.floor(limitMs / 2)) }),
      new Promise<WynikWysylki>((r) => {
        awaryjny = setTimeout(() => r({ wynik: 'w_toku', numer: null, powod: KOMUNIKAT_PROBY_RECZNEJ }), limitMs + 15_000)
      }),
    ])
  } finally {
    clearTimeout(t)
    clearTimeout(awaryjny)
  }
}

/** Twardy limit jednego zadania `ksef-wysylka` (krótszy niż `PROBA_PORZUCONA_MS`, żeby sprzątacz nie trafił w żywą próbę). */
export const KSEF_WYSYLKA_LIMIT_MS = 4 * 60_000

/**
 * Przebieg workera z twardym limitem czasu: po `limitMs` sygnał przerywa żądania i czekania KSeF
 * (próba w toku kończy się jak przy braku odpowiedzi: ten sam numer przy ponowieniu, referencje zostają), a gdyby coś
 * mimo to wisiało, zadanie i tak kończy się błędem po limicie + 15 s. Tylko dla tego rodzaju zadania. Budżet
 * czasu dla przebiegu (kolejny dokument nie zaczyna się, gdy zostało mniej niż `ZAPAS_PRZEBIEGU_MS`, przy krótkich
 * limitach testowych proporcjonalnie mniej).
 */
export async function przebiegKsefZLimitem(db: Db, deps: ZaleznosciWysylki & { limit?: number }, limitMs = KSEF_WYSYLKA_LIMIT_MS): Promise<StatystykiKsef> {
  const ctrl = new AbortController()
  const t = setTimeout(() => ctrl.abort(), limitMs)
  let awaryjny: ReturnType<typeof setTimeout> | undefined
  const zegar = deps.zegar ?? Date.now
  try {
    return await Promise.race([
      przebiegKsef(db, { ...deps, sygnal: ctrl.signal, koniecMs: zegar() + limitMs, zapasMs: Math.min(ZAPAS_PRZEBIEGU_MS, Math.floor(limitMs * 0.375)) }),
      new Promise<never>((_, reject) => {
        awaryjny = setTimeout(() => reject(new Error(`ksef-wysylka: przekroczony limit czasu zadania (${Math.round(limitMs / 1000)} s)`)), limitMs + 15_000)
      }),
    ])
  } finally {
    clearTimeout(t)
    clearTimeout(awaryjny)
  }
}
