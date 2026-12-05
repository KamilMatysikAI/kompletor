// „przeprowadź zamówienie przez wszystkie kroki pośrednie do stanu docelowego”. Jedna funkcja rdzenia dla
// procedury „etykieta domyka pakowanie” (lib/wysylka/po-etykiecie.ts) i ręcznej zmiany statusu do przodu.
//
// Zasady:
//  - każdy krok idzie istniejącą funkcją rdzenia, we własnej transakcji i pod blokadą zamówienia: spakowanie wyłącznie
//    `packOrder` (zamyka braki, faktura i rozchód wg ustawień firmy), przejścia wyłącznie `moveOrder` (warunki
//    `powodOdmowy`: faktura, dokument przed wysyłką, wydanie z magazynu Kompletora). Żadnej drugiej drogi zapisu;
//  - faktury funkcja nie wystawia: robi to kolejka faktur po spakowaniu. Wydanie, które na nią czeka, kończy się
//    zatrzymaniem CZEKA (przy przesyłce dalej prowadzi `doWyslaniaPoFakturze`, lib/worker/zadania.ts);
//  - idempotentna: status na celu albo dalej = nic; ponowienie po błędzie w połowie zaczyna od bieżącego statusu;
//  - wyścig (dwie osoby, automat i człowiek): przegrany krok czyta status jeszcze raz, a gdy ktoś zrobił ten krok,
//    zapisuje go jako pominięty i idzie dalej;
//  - spakowanie w jednej transakcji pod blokadą pakowania i blokadą zamówienia (ta sama kolejność co stanowisko,
//    lib/rdzen/okno-pakowania.ts): okno stanowiska i otwarte braki sprawdzane pod nimi, więc brak zgłoszony w trakcie
//    nigdy nie zamyka się po cichu jako zwrot albo mniejsze pobranie;
//  - zatrzymanie z kodem maszynowym (`KodZatrzymania`). CZEKA (przejdzie samo) zapisuje trwały cel
//    `flags.celSciezki`, który dokańcza przebieg workera `kontynuujSciezki` (lib/wysylka/po-etykiecie.ts); ODMOWA
//    (potrzebny człowiek) zdejmuje cel, zapisuje zdarzenie SCIEZKA_ZATRZYMANA w historii i alert dla firmy. CZEKA nie
//    pisze do historii (zwykły tok, np. faktura w drodze).
//  - przebieg automatu (`tylkoGdyCel`) każdy krok robi w jednej transakcji: blokady (pakowanie → zamówienie), potem
//    sprawdzenie, że `flags.celSciezki` to nadal ten sam cel z tą samą chwilą zapisu, dopiero potem krok. Cel zdjęty
//    (anulowanie, „Do wyjaśnienia”, cofnięcie, „Nie spakowano”, ręczna zmiana statusu; lib/rdzen/sciezka-cel.ts)
//    albo zastąpiony = koniec bez kroku, bez alertu i bez ponownego zapisu celu;
//  - nadpisywanie celu: cel dalszy zastępuje bliższy; bliższy nie skraca dalszego, chyba że zleca go człowiek
//    (ręczna zmiana statusu, „Domknij”), także gdy bliższy cel osiąga się od razu. Cel osiągnięty dowolną drogą schodzi
//    w `moveOrderInTx`. Cel żyje najwyżej `WAZNOSC_CELU_MS` od zapisu (potem zdejmuje go przebieg
//    workera z alertem).
// Bramki trybu pracy konta sprawdza wołający (jak przy `packOrder`/`moveOrder`).
import type { Carrier, Order, OrderStatus, Prisma } from '@prisma/client'
import { STATUS_LABEL } from '../panel/format'
import { kluczBlokadyPakowania, OKNO_PAKOWANIA_MS } from './okno-pakowania'
import { fakturaZBl } from './faktura-bl'
import { bezPaczki, faktyPrzejscia, lockOrder, moveOrderInTx, type FaktyPrzejscia } from './przejscia'
import { czekaNaPrzedsprzedaz, flagsOf, mergeFlags } from './rezerwacja'
import { PackError, packOrderInTx } from './rozchod'
import { alertSciezki, RANGA_STATUSU as RANGA, SCIEZKA_ZATRZYMANA, zamknijAlertySciezki } from './sciezka-alerty'
import { SCIEZKA_WSTRZYMANA, wstrzymanyTx } from './sciezka-cel'
import { advisoryLock, runTx, type Db, type Tx } from './stan'
import { TransitionError } from './statusy'
import { blokadaFakturyWaluta } from './waluta'

export { SCIEZKA_WSTRZYMANA, SCIEZKA_ZATRZYMANA }

export const CELE_SCIEZKI = ['ZBIERANIE', 'ZEBRANE', 'SPAKOWANE', 'DO_WYSLANIA', 'DO_ODBIORU', 'WYSLANE', 'ODEBRANE'] as const
export type CelSciezki = (typeof CELE_SCIEZKI)[number]
export const isCelSciezki = (v: unknown): v is CelSciezki => typeof v === 'string' && (CELE_SCIEZKI as readonly string[]).includes(v)

/** Bezpiecznik pętli: najdłuższa droga NOWE…ODEBRANE ma mniej kroków. */
const MAX_KROKOW = 8

export type RodzajKroku = 'ZBIERANIE' | 'ZEBRANE' | 'SPAKOWANIE' | 'WYDANIE' | 'WYSLANE' | 'ODEBRANE'

export interface KrokSciezki {
  krok: RodzajKroku
  z: OrderStatus
  na: OrderStatus
  wynik: 'WYKONANY' | 'POMINIETY'
  powod?: string
}

/**
 * Kod maszynowy zatrzymania (ekran może zaproponować następny krok bez czytania tekstu). CZEKA: OKNO_STANOWISKA,
 * FAKTURA_W_DRODZE. ODMOWA: reszta.
 */
export const KODY_ZATRZYMANIA = [
  'NIEOPLACONE', // NOWE: najpierw płatność
  'DO_WYJASNIENIA',
  'ANULOWANE',
  'REKLAMACJA',
  'ANULOWANIE_W_TOKU', // pendingAction CANCEL*
  'SPRZECZNY_CEL', // np. „Do wysłania” przy odbiorze osobistym, sama usługa bez paczki
  'OKNO_STANOWISKA', // CZEKA: zamówienie otwarte na stanowisku pakowania (< 30 min)
  'BRAKI', // otwarte braki, bez `zBrakami`
  'PRZEDSPRZEDAZ', // otwarty brak z przedsprzedaży w trybie „WAIT_ALL”: czeka na dostawę, także przy `zBrakami`
  'ODMOWA_PAKOWANIA', // `packOrder` odmówił (faktura z BaseLinkera, nic do spakowania)
  'FAKTURA_W_DRODZE', // CZEKA: wydanie czeka na fakturę z kolejki faktur
  'BLAD_FAKTURY', // flaga błędu faktury: „Ponów fakturę” na karcie
  'ODMOWA_PRZEJSCIA', // `moveOrder` odmówił z innego powodu (tekst w `powod`)
  'FAKTURA_NIE_POWSTANIE', // wydanie czeka na fakturę, której Kompletor sam nie wystawi (faktura z BaseLinkera, obca waluta)
  'CEL_WYGASL', // automat czekał dłużej niż `WAZNOSC_CELU_MS` i przestał
] as const
export type KodZatrzymania = (typeof KODY_ZATRZYMANIA)[number]

export interface ZatrzymanieSciezki {
  krok: RodzajKroku | 'START'
  /** CZEKA = przejdzie samo albo po cudzej czynności (faktura, stanowisko); ODMOWA = potrzebny człowiek. */
  rodzaj: 'CZEKA' | 'ODMOWA'
  kod: KodZatrzymania
  powod: string
}

export interface ZlecenieSciezki {
  orderId: string
  cel: CelSciezki
  actorId: string
  /** Kto woła: 'ETYKIETA', 'RECZNIE', 'DOMKNIJ'… (do zdarzenia i alertu). */
  zrodlo: string
  powod?: string
  now?: Date
  /** Świadoma decyzja człowieka: pakuj mimo otwartych braków (paczka wychodzi bez nich, zwrot albo mniejsze pobranie). */
  zBrakami?: boolean
  /** Numer nadania do historii przejścia „Do wysłania”. */
  trackingNo?: string | null
  /** Domyślnie true: przy CZEKA zapisz trwały cel (`flags.celSciezki`), który dokończy przebieg workera. */
  zapamietajCel?: boolean
  /**
   * Tylko przebieg workera dokończenia: każdy krok wykona się wyłącznie wtedy, gdy pod blokadą zamówienia
   * `flags.celSciezki` ma ten sam cel i tę samą chwilę zapisu (`od`). Inaczej koniec bez kroku i bez zapisu.
   */
  tylkoGdyCel?: { cel: CelSciezki; od: string }
  /**
   * Tylko przebieg automatu po etykiecie (lista zamówień z etykietą przed „Spakowane”): pierwszy krok i zapis końcowy
   * wyłącznie wtedy, gdy pod blokadą zamówienia status jest nadal przed „Spakowane” i osoba nie wstrzymała automatu dla
   * tej etykiety. Inaczej koniec bez kroku, bez alertu i bez zapisu celu.
   */
  tylkoBezWstrzymania?: boolean
}

/** Ile żyje trwały cel od zapisu; potem przebieg workera zdejmuje go z alertem (bez ponawiania bez końca). */
export const WAZNOSC_CELU_MS = 24 * 60 * 60_000

/** Źródła, w których cel zleca człowiek: taki cel może zastąpić dalszy (świadoma decyzja). */
const ZRODLA_CZLOWIEKA: ReadonlySet<string> = new Set(['RECZNIE', 'DOMKNIJ'])

/** Źródła celu z procedury „Po utworzeniu etykiety” (wygasają po powrocie firmy do „Nic nie zmieniaj”). */
export const ZRODLA_PROCEDURY_ETYKIETY: ReadonlySet<string> = new Set(['ETYKIETA', 'ETYKIETA_AUTOMAT'])

/**
 * Trwały cel ścieżki w `Order.flags.celSciezki`. Zapisywany przy zatrzymaniu CZEKA,
 * zdejmowany (null) po dojściu do celu albo przy ODMOWIE. Przebieg workera `kontynuujSciezki` co 2 minuty woła dla
 * takich zamówień `przeprowadzZamowienie` z tym celem (także bez przesyłki), z autorem `system:kontynuacja`.
 */
export interface CelSciezkiZapisany {
  aktywny: true
  cel: CelSciezki
  /** Kto zlecił (actorId pierwszego zlecenia) i skąd. */
  zlecil: string
  zrodlo: string
  /** ISO: kiedy zapisano cel (pierwsze CZEKA); znacznik przebiegu (`tylkoGdyCel`) i początek terminu ważności. */
  od: string
  /** Status przy zapisie celu: zamówienie cofnięte poniżej niego = cel nieaktualny (każda droga cofnięcia). */
  statusOd?: OrderStatus
  /** Kod ostatniego czekania (OKNO_STANOWISKA, FAKTURA_W_DRODZE) do komunikatu po wygaśnięciu. */
  kod?: KodZatrzymania
  zBrakami?: boolean
  trackingNo?: string
}

export function celSciezkiZFlag(flags: Prisma.JsonValue | null | undefined): CelSciezkiZapisany | null {
  const f = flags && typeof flags === 'object' && !Array.isArray(flags) ? (flags as Record<string, unknown>)['celSciezki'] : null
  if (!f || typeof f !== 'object' || Array.isArray(f)) return null
  const c = f as Record<string, unknown>
  const cel = c['cel']
  if (c['aktywny'] !== true || !isCelSciezki(cel)) return null
  return {
    aktywny: true,
    cel,
    zlecil: typeof c['zlecil'] === 'string' ? c['zlecil'] : 'system',
    zrodlo: typeof c['zrodlo'] === 'string' ? c['zrodlo'] : 'KONTYNUACJA',
    od: typeof c['od'] === 'string' ? c['od'] : '',
    ...(typeof c['statusOd'] === 'string' && c['statusOd'] in RANGA ? { statusOd: c['statusOd'] as OrderStatus } : {}),
    ...(typeof c['kod'] === 'string' && (KODY_ZATRZYMANIA as readonly string[]).includes(c['kod']) ? { kod: c['kod'] as KodZatrzymania } : {}),
    ...(c['zBrakami'] === true ? { zBrakami: true } : {}),
    ...(typeof c['trackingNo'] === 'string' ? { trackingNo: c['trackingNo'] } : {}),
  }
}

/**
 * Zamówienie zamknięte albo cofnięte od zapisu celu (status poza drogą do przodu albo niżej niż przy zapisie): cel
 * nieaktualny także wtedy, gdy droga cofnięcia go nie zdjęła.
 */
export function celCofniety(c: Pick<CelSciezkiZapisany, 'statusOd'>, status: OrderStatus): boolean {
  const r = RANGA[status]
  if (r === undefined) return true
  const rOd = c.statusOd ? RANGA[c.statusOd] : undefined
  return rOd !== undefined && r < rOd
}

/** Cel z flag to nadal cel zlecony przebiegowi (ten sam cel i chwila zapisu) i zamówienie nie zostało cofnięte. */
export function celNadalWazny(flags: Prisma.JsonValue | null | undefined, status: OrderStatus, t: { cel: CelSciezki; od: string }): boolean {
  const c = celSciezkiZFlag(flags)
  return !!c && c.cel === t.cel && c.od === t.od && !celCofniety(c, status)
}

const PRZED_SPAKOWANIEM: readonly OrderStatus[] = ['DO_REALIZACJI', 'ZBIERANIE', 'ZEBRANE']

/**
 * Warunki przebiegu sprawdzane pod blokadą zamówienia przed każdym krokiem i przed zapisem końcowym. `wykonal` = ten
 * przebieg zrobił już krok (dalej idzie zamówienie, które sam spakował). Cel przebiegu workera (`tylkoGdyCel`) nadal ten
 * sam; lista po etykiecie (`tylkoBezWstrzymania`) tylko przed „Spakowane”; procedura po etykiecie nie pakuje zamówienia,
 * które osoba wstrzymała po utworzeniu bieżącej etykiety („Nie spakowano”, przerwane zbieranie).
 */
async function wolnoDalej(db: Db | Tx, cur: Pick<Stan, 'id' | 'status' | 'flags' | 'pendingAction' | 'carrier'>, z: ZlecenieSciezki, wykonal: boolean): Promise<boolean> {
  // cel osiągnięty krokiem tego przebiegu schodzi już w `moveOrderInTx`: to nadal ten przebieg, kończy zapisem końcowym
  if (z.tylkoGdyCel && !celNadalWazny(cur.flags, cur.status, z.tylkoGdyCel) && !(wykonal && nastepnyKrok(cur.status, z.tylkoGdyCel.cel, cur.carrier).typ === 'GOTOWE')) return false
  if (wykonal) return true
  const przed = PRZED_SPAKOWANIEM.includes(cur.status)
  // anulowanie (także odłożone do rozstrzygnięcia faktury) kończy listę po etykiecie po cichu, bez alertu
  if (z.tylkoBezWstrzymania && (!przed || cur.pendingAction?.startsWith('CANCEL'))) return false
  if (przed && (z.tylkoBezWstrzymania || ZRODLA_PROCEDURY_ETYKIETY.has(z.zrodlo)) && (await wstrzymanyTx(db, cur.id))) return false
  return true
}

/** Cel wygasł: zapisany dawniej niż `WAZNOSC_CELU_MS` przed `now` (brak albo zła data = wygasł). */
export function celWygasl(c: Pick<CelSciezkiZapisany, 'od'>, now: Date): boolean {
  const t = Date.parse(c.od)
  return !Number.isFinite(t) || now.getTime() - t > WAZNOSC_CELU_MS
}

/** Czy nowy cel (zlecenie) zastępuje zapisany: dalszy zastępuje bliższy, bliższy tylko z decyzji człowieka. */
export function celZastepuje(byl: Pick<CelSciezkiZapisany, 'cel'>, z: Pick<ZlecenieSciezki, 'cel' | 'zrodlo'>): boolean {
  if (byl.cel === z.cel) return ZRODLA_CZLOWIEKA.has(z.zrodlo)
  return ZRODLA_CZLOWIEKA.has(z.zrodlo) || RANGA[z.cel]! > RANGA[byl.cel]!
}


export interface WynikSciezki {
  status: OrderStatus
  osiagniety: boolean
  kroki: KrokSciezki[]
  zatrzymanie: ZatrzymanieSciezki | null
  /** Przebieg automatu zastał cel zdjęty albo zmieniony i nic nie zrobił. */
  celZdjety?: boolean
}

export type NastepnyKrok =
  | { typ: 'GOTOWE'; juzDalej: boolean }
  | { typ: 'KROK'; krok: RodzajKroku; na: OrderStatus }
  | { typ: 'ODMOWA'; kod: KodZatrzymania; powod: string }

/**
 * Następny krok z obecnego statusu w stronę celu (czysta funkcja). `bezPaczkiZam` = zamówienie bez towaru do wysłania
 * (sama usługa): po spakowaniu kończy się „Odebrane”, nie wysyłką.
 */
export function nastepnyKrok(status: OrderStatus, cel: CelSciezki, carrier: Carrier | null, bezPaczkiZam = false): NastepnyKrok {
  if (status === cel) return { typ: 'GOTOWE', juzDalej: false }
  if (status === 'DO_WYJASNIENIA') return { typ: 'ODMOWA', kod: 'DO_WYJASNIENIA', powod: 'Zamówienie jest „Do wyjaśnienia”: najpierw je wyjaśnij (przycisk „Wyjaśnione”).' }
  if (status === 'ANULOWANE') return { typ: 'ODMOWA', kod: 'ANULOWANE', powod: 'Zamówienie jest anulowane.' }
  if (status === 'REKLAMACJA') return { typ: 'ODMOWA', kod: 'REKLAMACJA', powod: 'Zamówienie jest w reklamacji.' }
  if (status === 'NOWE') return { typ: 'ODMOWA', kod: 'NIEOPLACONE', powod: 'Zamówienie nieopłacone: najpierw płatność („Oznacz jako opłacone” albo wpłata z kanału).' }
  const osobisty = carrier === 'OSOBISTY'
  const r = RANGA[status]!
  const rc = RANGA[cel]!
  // ta sama ranga, inna droga (Do wysłania ↔ Do odbioru)
  if (r === rc) return { typ: 'ODMOWA', kod: 'SPRZECZNY_CEL', powod: osobisty ? 'Odbiór osobisty idzie przez „Do odbioru”, nie „Do wysłania”.' : '„Do odbioru” tylko dla odbioru osobistego.' }
  if (r > rc) {
    // WYSLANE nie leży na drodze do DO_ODBIORU; dalej na tej samej drodze = już zrobione
    if (status === 'WYSLANE' && cel === 'DO_ODBIORU') return { typ: 'ODMOWA', kod: 'SPRZECZNY_CEL', powod: 'Zamówienie jest już wysłane, „Do odbioru” tylko dla odbioru osobistego.' }
    return { typ: 'GOTOWE', juzDalej: true }
  }
  switch (status) {
    case 'DO_REALIZACJI':
      if (cel === 'ZBIERANIE' || cel === 'ZEBRANE') return { typ: 'KROK', krok: 'ZBIERANIE', na: 'ZBIERANIE' }
      return { typ: 'KROK', krok: 'SPAKOWANIE', na: 'SPAKOWANE' }
    case 'ZBIERANIE':
      if (cel === 'ZEBRANE') return { typ: 'KROK', krok: 'ZEBRANE', na: 'ZEBRANE' }
      return { typ: 'KROK', krok: 'SPAKOWANIE', na: 'SPAKOWANE' }
    case 'ZEBRANE':
      return { typ: 'KROK', krok: 'SPAKOWANIE', na: 'SPAKOWANE' }
    case 'SPAKOWANE':
      if (bezPaczkiZam) return cel === 'ODEBRANE' ? { typ: 'KROK', krok: 'ODEBRANE', na: 'ODEBRANE' } : { typ: 'ODMOWA', kod: 'SPRZECZNY_CEL', powod: 'Zamówienie bez wysyłki (sama usługa): kończy się „Odebrane”, bez paczki.' }
      if (osobisty) {
        if (cel === 'DO_WYSLANIA' || cel === 'WYSLANE') return { typ: 'ODMOWA', kod: 'SPRZECZNY_CEL', powod: 'Odbiór osobisty idzie przez „Do odbioru”, nie wysyłkę.' }
        return { typ: 'KROK', krok: 'WYDANIE', na: 'DO_ODBIORU' }
      }
      if (cel === 'DO_ODBIORU') return { typ: 'ODMOWA', kod: 'SPRZECZNY_CEL', powod: '„Do odbioru” tylko dla odbioru osobistego.' }
      return { typ: 'KROK', krok: 'WYDANIE', na: 'DO_WYSLANIA' }
    case 'DO_WYSLANIA':
      return { typ: 'KROK', krok: 'WYSLANE', na: 'WYSLANE' }
    case 'DO_ODBIORU':
      if (cel === 'WYSLANE') return { typ: 'ODMOWA', kod: 'SPRZECZNY_CEL', powod: 'Odbiór osobisty nie przechodzi przez „Wysłane”.' }
      return { typ: 'KROK', krok: 'ODEBRANE', na: 'ODEBRANE' }
    case 'WYSLANE':
      return { typ: 'KROK', krok: 'ODEBRANE', na: 'ODEBRANE' }
    default:
      return { typ: 'ODMOWA', kod: 'SPRZECZNY_CEL', powod: 'Z tego statusu nie ma drogi do wybranego.' }
  }
}

/**
 * Plan wszystkich kroków bez zapisu (podgląd skutku). Zakłada, że każdy krok się uda; warunki faktury
 * i towaru sprawdza dopiero wykonanie (`przeprowadzZamowienie`).
 */
export function planSciezki(status: OrderStatus, cel: CelSciezki, carrier: Carrier | null, bezPaczkiZam = false): { kroki: { krok: RodzajKroku; na: OrderStatus }[]; odmowa: string | null } {
  const kroki: { krok: RodzajKroku; na: OrderStatus }[] = []
  let s = status
  for (let i = 0; i < MAX_KROKOW; i++) {
    const n = nastepnyKrok(s, cel, carrier, bezPaczkiZam)
    if (n.typ === 'GOTOWE') return { kroki, odmowa: null }
    if (n.typ === 'ODMOWA') return { kroki, odmowa: n.powod }
    kroki.push({ krok: n.krok, na: n.na })
    s = n.na
  }
  return { kroki, odmowa: 'Za długa droga statusów.' }
}

/** Wydanie czeka na fakturę, która jest w drodze albo powstanie po spakowaniu (ten sam warunek co `powodOdmowy`). */
function czekaNaFakture(f: FaktyPrzejscia): boolean {
  if (f.wFakturze) return true
  if (f.aktywne && !f.wydanieWlasne) return true
  return !!(f.wydanieWlasne && f.aktywne && f.dokumentWymagany && !f.fakturaWystawiona)
}

const godzina = (d: Date) => d.toLocaleTimeString('pl-PL', { timeZone: 'Europe/Warsaw', hour: '2-digit', minute: '2-digit' })

type Stan = Pick<Order, 'id' | 'organizationId' | 'status' | 'carrier' | 'pendingAction' | 'flags' | 'packageNo'>
const wczytaj = (db: Db, id: string): Promise<Stan | null> =>
  db.order.findUnique({ where: { id }, select: { id: true, organizationId: true, status: true, carrier: true, pendingAction: true, flags: true, packageNo: true } })

type Przeszkoda = Omit<ZatrzymanieSciezki, 'krok'>

/**
 * Przeprowadza zamówienie przez wszystkie kroki pośrednie do `cel`. Zwraca listę wykonanych i pominiętych kroków
 * i ewentualne zatrzymanie z powodem i kodem. Błąd inny niż odmowa przejścia (baza, nieoczekiwany wyjątek) leci wyżej;
 * kroki wykonane przed nim zostają (każdy we własnej transakcji), ponowienie zacznie od bieżącego statusu.
 * `celZdjety` = przebieg automatu (`tylkoGdyCel`) zastał cel zdjęty albo zmieniony i nic nie zrobił.
 */
export async function przeprowadzZamowienie(db: Db, z: ZlecenieSciezki): Promise<WynikSciezki> {
  const now = z.now ?? new Date()
  const ctx = { actorId: z.actorId, now }
  const kroki: KrokSciezki[] = []
  let zatrzymanie: ZatrzymanieSciezki | null = null
  let celZdjety = false
  let o = await wczytaj(db, z.orderId)
  if (!o) throw new Error(`Nie ma zamówienia ${z.orderId}`)
  const wykonal = () => kroki.some((k) => k.wynik === 'WYKONANY')

  for (let i = 0; i < MAX_KROKOW && !zatrzymanie; i++) {
    // wstępne sprawdzenie bez blokady (rozstrzyga sprawdzenie pod blokadą w kroku i przy zapisie końcowym)
    if (!(await wolnoDalej(db, o, z, wykonal()))) {
      celZdjety = true
      break
    }
    const f = await faktyPrzejscia(db, o)
    const n = nastepnyKrok(o.status, z.cel, o.carrier, bezPaczki(f))
    if (n.typ === 'GOTOWE') {
      if (i === 0) kroki.push({ krok: krokDlaStatusu(z.cel), z: o.status, na: o.status, wynik: 'POMINIETY', powod: n.juzDalej ? 'Zamówienie jest już dalej.' : 'Zamówienie już ma ten status.' })
      break
    }
    if (n.typ === 'ODMOWA') {
      zatrzymanie = { krok: i === 0 ? 'START' : krokDlaStatusu(z.cel), rodzaj: 'ODMOWA', kod: n.kod, powod: n.powod }
      break
    }
    if (o.pendingAction?.startsWith('CANCEL')) {
      zatrzymanie = { krok: n.krok, rodzaj: 'ODMOWA', kod: 'ANULOWANIE_W_TOKU', powod: 'Anulowanie w toku (faktura w drodze): poczekaj na rozstrzygnięcie.' }
      break
    }
    const przed = o.status
    try {
      if (n.krok === 'SPAKOWANIE') {
        const stop = await spakujPodBlokadami(db, o, z, ctx, wykonal())
        if (stop === CEL_ZDJETY) {
          celZdjety = true
          break
        }
        if (stop) {
          zatrzymanie = { krok: 'SPAKOWANIE', ...stop }
          break
        }
      } else {
        const zrobiony = await runTx(db, async (tx) => {
          const cur = await lockOrder(tx, o!.id)
          if (!(await wolnoDalej(tx, cur, z, wykonal()))) return false
          await moveOrderInTx(tx, o!.id, n.na, { ...ctx, ...(n.krok === 'WYDANIE' && z.trackingNo ? { trackingNo: z.trackingNo } : {}) })
          return true
        })
        if (!zrobiony) {
          celZdjety = true
          break
        }
      }
      kroki.push({ krok: n.krok, z: przed, na: n.na, wynik: 'WYKONANY' })
    } catch (e) {
      if (!(e instanceof PackError || e instanceof TransitionError)) throw e
      const teraz = await wczytaj(db, o.id)
      // wyścig: ktoś (stanowisko, automat, druga osoba) zrobił ten krok w międzyczasie
      if (teraz && teraz.status !== przed && (RANGA[teraz.status] ?? -1) >= (RANGA[n.na] ?? 99)) {
        kroki.push({ krok: n.krok, z: przed, na: teraz.status, wynik: 'POMINIETY', powod: 'Zrobione w międzyczasie (inna osoba albo automat).' })
        o = teraz
        continue
      }
      if (n.krok === 'WYDANIE' && teraz) {
        if (flagsOf(teraz).fakturaBlad) {
          zatrzymanie = { krok: 'WYDANIE', rodzaj: 'ODMOWA', kod: 'BLAD_FAKTURY', powod: 'Faktura nie powstała (błąd faktury): popraw ją na karcie („Ponów fakturę”), potem status przejdzie dalej.' }
          break
        }
        const ft = await faktyPrzejscia(db, teraz)
        if (czekaNaFakture(ft)) {
          const nie = await fakturaNiePowstanieSama(db, teraz.id, ft)
          zatrzymanie = nie
            ? { krok: 'WYDANIE', rodzaj: 'ODMOWA', kod: 'FAKTURA_NIE_POWSTANIE', powod: `${nie} Wystaw fakturę ręcznie albo zmień status na karcie zamówienia.` }
            : { krok: 'WYDANIE', rodzaj: 'CZEKA', kod: 'FAKTURA_W_DRODZE', powod: `Czeka na fakturę: status przejdzie dalej po jej wystawieniu. Jeśli faktura nie powstanie w ciągu doby, automat przestanie czekać i zobaczysz alert.` }
          break
        }
      }
      zatrzymanie = { krok: n.krok, rodzaj: 'ODMOWA', kod: n.krok === 'SPAKOWANIE' ? 'ODMOWA_PAKOWANIA' : 'ODMOWA_PRZEJSCIA', powod: e.message }
      break
    }
    o = (await wczytaj(db, o.id))!
  }

  const fin = (await wczytaj(db, z.orderId))!
  const g = nastepnyKrok(fin.status, z.cel, fin.carrier)
  const osiagniety = g.typ === 'GOTOWE'
  if (celZdjety) {
    await sprzatnijNieaktualnyCel(db, fin.id, z)
    kroki.push({ krok: krokDlaStatusu(z.cel), z: fin.status, na: fin.status, wynik: 'POMINIETY', powod: 'Cel zdjęty w międzyczasie (decyzja osoby albo zmiana statusu): automat nic nie zrobił.' })
    return { status: fin.status, osiagniety, kroki, zatrzymanie: null, celZdjety: true }
  }
  // zapis końcowy (zdarzenie, alert, cel) w jednej transakcji pod blokadą zamówienia, przebieg automatu dopiero po
  // sprawdzeniu, że cel jest nadal jego
  const zapisane = await runTx(db, async (tx) => {
    const cur = await lockOrder(tx, fin.id)
    if (!(await wolnoDalej(tx, cur, z, wykonal()))) return false
    if (zatrzymanie?.rodzaj === 'ODMOWA') await zapiszOdmowe(tx, cur, z, zatrzymanie, kroki)
    // u celu żadna przeszkoda ścieżki nie ma znaczenia; po drodze alerty zamyka rdzeń wg statusu (`zamknijAlertySciezki`)
    if (osiagniety) await tx.alert.updateMany({ where: { kind: SCIEZKA_ZATRZYMANA, ref: fin.id, closedAt: null }, data: { closedAt: now } })
    // trwały cel: CZEKA = dokończy worker; dojście albo odmowa = cel zdjęty (odmowy worker nie ponawia)
    if (zatrzymanie?.rodzaj === 'CZEKA' && z.zapamietajCel !== false) await zapiszCelTx(tx, cur, z, zatrzymanie.kod, now)
    else if (osiagniety || zatrzymanie?.rodzaj === 'ODMOWA') await zdejmijCelPoPrzebieguTx(tx, cur, z, osiagniety)
    return true
  })
  if (!zapisane) {
    await sprzatnijNieaktualnyCel(db, fin.id, z)
    return { status: fin.status, osiagniety, kroki, zatrzymanie: null, celZdjety: true }
  }
  return { status: fin.status, osiagniety, kroki, zatrzymanie }
}

const CEL_ZDJETY = 'CEL_ZDJETY' as const

/**
 * Krok SPAKOWANIE w jednej transakcji: blokada pakowania (ta sama co stanowisko) → blokada zamówienia →
 * warunki przebiegu automatu (`wolnoDalej`: cel, status przed „Spakowane”, brak wstrzymania) → okno stanowiska i otwarte braki → `packOrderInTx`. Przeszkoda = wynik bez
 * zapisu; odmowa `packOrderInTx` = `PackError`.
 */
async function spakujPodBlokadami(db: Db, o: Stan, z: ZlecenieSciezki, ctx: { actorId: string; now: Date }, wykonal: boolean): Promise<Przeszkoda | typeof CEL_ZDJETY | null> {
  return runTx(db, async (tx) => {
    await advisoryLock(tx, kluczBlokadyPakowania(o.organizationId, o.id))
    const cur = await lockOrder(tx, o.id)
    if (!(await wolnoDalej(tx, cur, z, wykonal))) return CEL_ZDJETY
    const stop = await przeszkodyPakowania(tx, o.id, z, ctx.now)
    if (stop) return stop
    await packOrderInTx(tx, o.id, ctx)
    return null
  })
}

/**
 * Wydanie czeka na fakturę, której Kompletor sam nie wystawi (nic nie jest w drodze, a zamówienie ma fakturę
 * z BaseLinkera albo obcą walutę bez faktury w walucie zamówienia). Powód dla człowieka albo null (faktura może przyjść).
 */
async function fakturaNiePowstanieSama(db: Db, orderId: string, f: FaktyPrzejscia): Promise<string | null> {
  if (f.wFakturze || f.fakturaWystawiona) return null
  const o = await db.order.findUnique({ where: { id: orderId }, select: { id: true, packageNo: true, blOrderId: true, parentOrderId: true, channel: true, channelAccountId: true, externalId: true } })
  if (!o) return null
  const wToku = await db.invoiceAttempt.count({ where: { orderId, packageNo: o.packageNo, state: { in: ['SENDING', 'UNKNOWN'] } } })
  if (wToku) return null
  const bl = await fakturaZBl(db, o)
  if (bl !== null) return `Zamówienie ma fakturę z BaseLinkera (${bl}): Kompletor nie wystawi drugiej, więc status sam nie przejdzie dalej.`
  const waluta = await blokadaFakturyWaluta(db, o, { wfirma: true })
  if (waluta) return `${waluta.powod} Status sam nie przejdzie dalej.`
  return null
}


/** Warunki spakowania, których `packOrder` nie sprawdza, bo człowiek na stanowisku decyduje o nich sam (pod blokadami). */
export async function przeszkodyPakowania(tx: Tx, orderId: string, z: ZlecenieSciezki, now: Date): Promise<Przeszkoda | null> {
  const okno = await tx.packDrill.findFirst({ where: { orderId, outcome: null, startedAt: { gt: new Date(now.getTime() - OKNO_PAKOWANIA_MS) } }, orderBy: { startedAt: 'desc' }, select: { startedAt: true } })
  if (okno) return { rodzaj: 'CZEKA', kod: 'OKNO_STANOWISKA', powod: `Zamówienie jest otwarte na stanowisku pakowania (od ${godzina(okno.startedAt)}): spakowanie zapisze stanowisko.` }
  const zam = await tx.order.findUnique({ where: { id: orderId }, select: { id: true, flags: true } })
  if (zam && (await czekaNaPrzedsprzedaz(tx, zam))) return { rodzaj: 'ODMOWA', kod: 'PRZEDSPRZEDAZ', powod: 'Zamówienie czeka na towar z przedsprzedaży.' }
  const braki = await tx.shortage.count({ where: { orderId, state: { in: ['OPEN', 'SHIP_LATER'] } } })
  if (braki && !z.zBrakami)
    return {
      rodzaj: 'ODMOWA',
      kod: 'BRAKI',
      powod: `Brakuje towaru (${braki} poz.): spakuj ręcznie przyciskiem „Spakuj” na karcie zamówienia albo na stanowisku i zdecyduj o brakach (paczka bez nich = zwrot pieniędzy albo mniejsze pobranie).`,
    }
  return null
}

function krokDlaStatusu(s: OrderStatus): RodzajKroku {
  if (s === 'ZBIERANIE' || s === 'ZEBRANE' || s === 'WYSLANE' || s === 'ODEBRANE') return s
  if (s === 'SPAKOWANE') return 'SPAKOWANIE'
  return 'WYDANIE'
}

/** Ranga statusu, od której przeszkoda kroku przestaje mieć znaczenie (alert zamyka się sam, `zamknijAlertySciezki`). */
function progKroku(krok: RodzajKroku | 'START', status: OrderStatus, cel: CelSciezki): number {
  const NA: Record<RodzajKroku, OrderStatus> = { ZBIERANIE: 'ZBIERANIE', ZEBRANE: 'ZEBRANE', SPAKOWANIE: 'SPAKOWANE', WYDANIE: 'DO_WYSLANIA', WYSLANE: 'WYSLANE', ODEBRANE: 'ODEBRANE' }
  if (krok !== 'START') return RANGA[NA[krok]]!
  // odmowa na starcie (np. „Do wyjaśnienia”): znika, gdy zamówienie zostanie spakowane albo dojdzie do celu
  return Math.min(RANGA[cel]!, Math.max((RANGA[status] ?? 0) + 1, RANGA.SPAKOWANE!))
}

async function zapiszOdmowe(tx: Tx, o: Stan, z: ZlecenieSciezki, s: ZatrzymanieSciezki, kroki: KrokSciezki[]): Promise<void> {
  const data = { zrodlo: z.zrodlo, cel: z.cel, krok: s.krok, rodzaj: s.rodzaj, kod: s.kod, powod: s.powod.slice(0, 500), status: o.status, wykonane: kroki.filter((k) => k.wynik === 'WYKONANY').map((k) => k.na), ...(z.powod ? { powodZlecenia: z.powod.slice(0, 300) } : {}) }
  await tx.orderEvent.create({ data: { orderId: o.id, kind: SCIEZKA_ZATRZYMANA, actorId: z.actorId, data } })
  await alertSciezki(tx, {
    orderId: o.id,
    message: `${opisZatrzymaniaSciezki(data)}. Zamówienie stoi w statusie „${STATUS_LABEL[o.status]}”. Otwórz kartę zamówienia.`,
    dedupeKey: `sciezka:${o.id}:${o.packageNo}:${s.krok}`,
    prog: progKroku(s.krok, o.status, z.cel),
    dane: { krok: s.krok, kod: s.kod },
  })
}

/**
 * Zapis trwałego celu przy CZEKA (pod blokadą zamówienia wołającego). Przebieg automatu nigdy nie tworzy celu od nowa,
 * najwyżej odświeża kod czekania. Zlecenie z ekranu albo etykiety zapisuje cel według `celZastepuje`.
 */
async function zapiszCelTx(tx: Tx, cur: Stan, z: ZlecenieSciezki, kod: KodZatrzymania, now: Date): Promise<void> {
  const byl = celSciezkiZFlag(cur.flags)
  const tylkoKod = async () => {
    if (byl && byl.kod !== kod) await tx.order.update({ where: { id: cur.id }, data: { flags: mergeFlags(cur, { celSciezki: { ...byl, kod } }) } })
  }
  if (z.tylkoGdyCel) return tylkoKod()
  if (byl && !celZastepuje(byl, z)) return byl.cel === z.cel ? tylkoKod() : undefined
  const cel: CelSciezkiZapisany = {
    aktywny: true,
    cel: z.cel,
    zlecil: z.actorId,
    zrodlo: z.zrodlo,
    od: now.toISOString(),
    statusOd: cur.status,
    kod,
    ...(z.zBrakami ? { zBrakami: true } : {}),
    ...(z.trackingNo ? { trackingNo: z.trackingNo } : {}),
  }
  await tx.order.update({ where: { id: cur.id }, data: { flags: mergeFlags(cur, { celSciezki: cel }) } })
}

/**
 * Po dojściu do celu albo odmowie: odmowa zdejmuje zapisany cel (potrzebny człowiek, alert to mówi); dojście zdejmuje
 * go, gdy zapisany cel też jest osiągnięty albo gdy bliższy cel zlecił człowiek (dalszy cel z automatu lub etykiety zostaje
 * i prowadzi go worker, gdy bliższy osiągnął automat).
 */
async function zdejmijCelPoPrzebieguTx(tx: Tx, cur: Stan, z: ZlecenieSciezki, osiagniety: boolean): Promise<void> {
  const byl = celSciezkiZFlag(cur.flags)
  if (!byl) {
    if (flagsOf(cur).celSciezki) await tx.order.update({ where: { id: cur.id }, data: { flags: mergeFlags(cur, { celSciezki: null }) } })
    return
  }
  // dalszy cel zostaje, gdy bliższy osiągnął automat albo etykieta; człowiek, który zlecił bliższy cel, zastępuje nim
  // dalszy także przy dojściu od razu (ostatnia decyzja człowieka wygrywa, jak przy CZEKA w `celZastepuje`)
  if (osiagniety && byl.cel !== z.cel && !ZRODLA_CZLOWIEKA.has(z.zrodlo) && nastepnyKrok(cur.status, byl.cel, cur.carrier).typ !== 'GOTOWE') return
  await tx.order.update({ where: { id: cur.id }, data: { flags: mergeFlags(cur, { celSciezki: null }) } })
}

/**
 * Przebieg automatu zastał cel nieaktualny: cel z tej samej chwili zapisu, ale zamówienie cofnięte albo zamknięte
 * drogą, która celu nie zdjęła, zdejmuje po cichu (bez alertu). Cel zmieniony przez kogoś innego zostaje.
 */
async function sprzatnijNieaktualnyCel(db: Db, orderId: string, z: ZlecenieSciezki): Promise<void> {
  if (!z.tylkoGdyCel) return
  const t = z.tylkoGdyCel
  await runTx(db, async (tx) => {
    const cur = await lockOrder(tx, orderId)
    const c = celSciezkiZFlag(cur.flags)
    if (c && c.cel === t.cel && c.od === t.od && celCofniety(c, cur.status)) await tx.order.update({ where: { id: orderId }, data: { flags: mergeFlags(cur, { celSciezki: null }) } })
  })
}

/**
 * Wygaszenie celu przez przebieg workera (pod blokadą, tylko gdy cel to nadal ten sam zapis). `alert`: cel żył dłużej
 * niż `WAZNOSC_CELU_MS` (zdarzenie i alert z prawdziwym powodem); bez `alert`: procedura po etykiecie wyłączona
 * (wpis w historii, bez alertu). Zwraca, czy cel zdjęto.
 */
export async function wygasCelSciezki(db: Db, orderId: string, t: { cel: CelSciezki; od: string }, o: { now: Date; alert: boolean }): Promise<boolean> {
  return runTx(db, async (tx) => {
    const cur = await lockOrder(tx, orderId)
    const c = celSciezkiZFlag(cur.flags)
    if (!c || c.cel !== t.cel || c.od !== t.od) return false
    await tx.order.update({ where: { id: orderId }, data: { flags: mergeFlags(cur, { celSciezki: null }) } })
    if (!o.alert) {
      await tx.orderEvent.create({ data: { orderId, kind: SCIEZKA_WSTRZYMANA, actorId: 'system:kontynuacja', data: { powod: 'Procedura „Po utworzeniu etykiety” wyłączona: automat nie dokończy zapisanej ścieżki.', cel: c.cel } } })
      return true
    }
    const od = new Date(Date.parse(c.od))
    const naCo = c.kod === 'OKNO_STANOWISKA' ? 'na stanowisko pakowania' : 'na fakturę'
    const powod = `Automat czekał ${naCo} od ${dataGodzina(od)} ponad dobę i przestał. ${c.kod === 'OKNO_STANOWISKA' ? 'Spakuj zamówienie ręcznie („Spakuj” na karcie) albo na stanowisku.' : 'Faktura nie powstała sama (np. faktury tylko na żądanie, obca waluta, faktura z innego programu): wystaw ją albo zmień status ręcznie na karcie.'}`
    const s: ZatrzymanieSciezki = { krok: (RANGA[cur.status] ?? 99) < RANGA.SPAKOWANE! ? 'SPAKOWANIE' : krokDlaStatusu(c.cel), rodzaj: 'ODMOWA', kod: 'CEL_WYGASL', powod }
    await zapiszOdmowe(tx, cur, { orderId, cel: c.cel, actorId: 'system:kontynuacja', zrodlo: 'KONTYNUACJA' }, s, [])
    return true
  })
}

const dataGodzina = (d: Date) => d.toLocaleString('pl-PL', { timeZone: 'Europe/Warsaw', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })


/**
 * Opis zatrzymania do historii karty i alertu: „pakowanie niedomknięte” tylko wtedy, gdy zatrzymanie
 * jest przed „Spakowane”; dalej neutralnie „status nie przeszedł dalej”.
 */
export function opisZatrzymaniaSciezki(d: Record<string, unknown>): string {
  const zrodlo = typeof d['zrodlo'] === 'string' ? d['zrodlo'] : ''
  const krok = typeof d['krok'] === 'string' ? d['krok'] : ''
  // zatrzymanie na starcie przy zamówieniu już spakowanym (status zapisany w zdarzeniu) nie jest „pakowaniem niedomkniętym”
  const status = typeof d['status'] === 'string' ? RANGA[d['status'] as OrderStatus] : undefined
  const spakowane = status !== undefined && status >= RANGA.SPAKOWANE!
  const przedPakowaniem = !spakowane && (krok === 'START' || krok === 'ZBIERANIE' || krok === 'ZEBRANE' || krok === 'SPAKOWANIE')
  const co = przedPakowaniem ? 'pakowanie niedomknięte' : 'status nie przeszedł dalej'
  const powod = typeof d['powod'] === 'string' ? `: ${d['powod'].slice(0, 300)}` : ''
  return `${opisZrodla(zrodlo)}, ${co}${powod}`
}

export function opisZrodla(zrodlo: string): string {
  if (zrodlo === 'ETYKIETA') return 'Etykieta utworzona'
  if (zrodlo === 'ETYKIETA_AUTOMAT') return 'Automat po etykiecie'
  if (zrodlo === 'DOMKNIJ') return 'Domknięcie po etykiecie'
  if (zrodlo === 'RECZNIE') return 'Zmiana statusu z całą ścieżką'
  if (zrodlo === 'KONTYNUACJA') return 'Automat dokończenia ścieżki'
  return 'Ścieżka zamówienia'
}
