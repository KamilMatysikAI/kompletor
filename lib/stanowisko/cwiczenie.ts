// Stanowisko pakowania. Tryb wg konta kanału zamówienia (`ChannelConfig.statusMode`):
//
// CIEN = ćwiczenie „na sucho”: zapis WYŁĄCZNIE do PackDrill (kto, kiedy, wynik, gabaryt, pozycje) i PackDrillFix (lista
// „Do poprawy w wFirmie — z ćwiczenia”). Nie zmienia Order.status ani flags, rezerwacji, stanu, braków, ruchów, faktur
// ani przesyłek — pilnuje tego test porównujący bazę przed i po (tests/stanowisko-na-sucho.integration.test.ts).
//
// PRACA = naprawdę: „na półce nie było” to `markMissingInTx` rdzenia (rezerwacja → brak, ruch STOCK_MISSING), a „Spakowano”
// to `packOrderInTx` (T9: reszta wychodzi, braki idą do zwrotu albo mniejszego pobrania). PackDrill i PackDrillFix
// zostają rejestrem stanowiska; wpis PRACA od razu CLOSED, bo listę biura niesie ruch MANUAL rdzenia, nie to ćwiczenie.
import type { PrismaClient } from '@prisma/client'
import { organizationIdOf } from '@/lib/db'
import { warsawRanges } from '@/lib/panel/dane'
import { brakJednakWPaczceInTx, cofnijBrakNaPolceInTx, markMissingInTx, ShortageActionError } from '@/lib/rdzen/brakuje'
import { moveOrderInTx } from '@/lib/rdzen/przejscia'
import { blokadaPakowaniaFakturaBl } from '@/lib/rdzen/faktura-bl'
import { PackError, packOrderInTx } from '@/lib/rdzen/rozchod'
import { kluczBlokadyPakowania, OKNO_PAKOWANIA_MS } from '@/lib/rdzen/okno-pakowania'
import { zdejmijCelSciezkiTx } from '@/lib/rdzen/sciezka-cel'
import { advisoryLock, orderLockKey, runTx, type Tx } from '@/lib/rdzen/stan'
import { TransitionError } from '@/lib/rdzen/statusy'
import { zwolnijKoszykZamowienia } from '@/lib/koszyki/koszyki'
import { nazwyOsobFirmy } from '@/lib/panel/ustawienia-rezerwacji'
import { odczytajSkan } from './kod'
import { kartaZKodu } from './rozpoznaj-kod'
import { ustawieniaStanowiska } from './ustawienia'
import { gabarytyDla, isGabaryt, type Gabaryt } from './gabaryty'
import { czyDoZebraniaZmienione, limityPakowania, odczytajPostep, zmienioneIlosci, type PostepPakowania } from './postep'
import type { PozycjaSesji } from './sesja'
import { MAX_ZAMOWIEN, takaSamaMigawka, tylkoSkutkiBraku, wczytajZamowienia, zKomentarzemKlienta, zmianaWTrakcie, type MigawkaPozycji, type ZamowienieStanowiska } from './zamowienia'

type Db = PrismaClient

/** Gdzie biuro zmienia „Poczekaj na towar” (dopisek do odmowy pakowania; karta zamówienia, sekcja „Pozycje”). */
export const GDZIE_DECYZJA_O_BRAKU =
  'Decyzję zmienia biuro: Zamówienia → to zamówienie → sekcja „Pozycje” → kolumna „Decyzja o braku” (np. „Wyślij resztę”) i „Zapisz decyzje”.'

/** Kto „zamknął” wpis stanowiska w PRACY: `cofnijBrak` odmawia, bo rezerwacja i stan już się zmieniły. */
export const ZAPIS_PRACA = 'system:praca'
/** Statusy, z których `packOrder` przyjmuje spakowanie (T9). */
const DO_PAKOWANIA_PRACA = new Set(['DO_REALIZACJI', 'ZBIERANIE', 'ZEBRANE'])
/** Po tylu minutach cudze niezakończone okno w PRACY uznajemy za porzucone i można je przejąć. */
export const PRZEJECIE_OKNA_MS = OKNO_PAKOWANIA_MS

/** Błąd akcji stanowiska z komunikatem dla pakującego. */
export class BladStanowiska extends Error {}

/** zdarzenie zamówienia „Pakowanie przejęte” (kto przejął = autor zdarzenia, od kogo i od kiedy w danych). */
export const ZDARZENIE_PRZEJECIA = 'PAKOWANIE_PRZEJETE'

/**
 * Okno pakowania jest już zamknięte (zapisane albo przejęte przez inną osobę). Przy przejęciu akcja stanowiska
 * zamienia ten błąd na komunikat „przejęte przez …” (`zKomunikatemPrzejecia`), inaczej zostaje ten tekst.
 */
class OknoZamkniete extends BladStanowiska {
  constructor(readonly drillId: string) {
    super('To zamówienie jest już zapisane w ćwiczeniu')
  }
}

export type RodzajBlokady =
  | 'nieznany' // nie karta albo karta innej firmy (nie zdradzamy, że istnieje)
  // zmiana po wydruku i starsza karta nie są blokadą (decyzja właściciela 02.12.2026): `OstrzezenieKarty` w otwartym oknie
  | 'anulowane'
  | 'status' // PRACA: status zamówienia nie pozwala pakować (nieopłacone, już spakowane, wysłane)
  | 'spakowane' // już spakowane w tym ćwiczeniu
  | 'nie_pakuj' // „Do wyjaśnienia”, „czeka na towar” albo brakuje wszystkiego
  | 'zajete' // PRACA: to zamówienie pakuje teraz ktoś inny

export interface Blokada {
  rodzaj: RodzajBlokady
  komunikat: string
  /** Czerwona karta „nie pakuj” (odłóż koszyk). */
  czerwona: boolean
  /**
   * rodzaj „zajete”: osoba z uprawnieniem `pakowanie.przejecie` może przejąć to okno. `drillId` = okno, które
   * zobaczyła w pytaniu; przejęcie przechodzi tylko, gdy pod blokadą to nadal to samo okno (wyścig dwóch przejmujących).
   */
  przejecie?: { kto: string; od: string; drillId: string }
}

/** Kto otwiera okno: `mozePrzejac` = uprawnienie `pakowanie.przejecie` (sprawdza akcja serwera z sesji osoby). */
export interface KtoPakuje {
  userId: string
  mozePrzejac?: boolean
}

export interface OtwarteCwiczenie {
  drillId: string
  startedAt: Date
  printNo: number | null
  /** „Na półce nie było” zapisane już w tym ćwiczeniu (ponowne otwarcie okna): klucz pozycji → brak. */
  braki: { fixId: string; klucz: string; ilosc: number }[]
  postep?: PostepPakowania
  /** Zamówienie różni się od wydruku karty albo zeskanowano starszą kartę: okno ostrzega, pakuje się według ekranu. */
  ostrzezenie?: OstrzezenieKarty | null
}

/**
 * Ostrzeżenie (nie blokada) w oknie pakowania: zamówienie zmieniło się po wydruku karty (w kanale albo edycją w panelu)
 * albo zeskanowano starszą kartę. `pozycje` = id pozycji zamówienia (`orderLineId`) innych niż na tej karcie (doszły,
 * inna ilość albo inny produkt): okno nie zalicza ich przyciskiem „Wszystko w koszyku”, trzeba je odhaczyć osobno.
 * `usuniete` = ile pozycji z karty nie ma już w zamówieniu (nie pakować ich).
 */
export interface OstrzezenieKarty {
  rodzaj: 'zmienione' | 'starsza_karta'
  komunikat: string
  pozycje: string[]
  usuniete: number
}

/** Różnica pozycji między wydrukiem karty a zamówieniem teraz (produkt i ilość; braki ze stanowiska pomija). */
export function roznicaZWydrukiem(wydruk: unknown, teraz: MigawkaPozycji[]): { pozycje: string[]; usuniete: number } {
  const karta = Array.isArray(wydruk) ? (wydruk as MigawkaPozycji[]).filter((m) => m && typeof m.l === 'string') : []
  const naKarcie = new Map(karta.map((m) => [m.l, m]))
  const pozycje = teraz.filter((t) => {
    const k = naKarcie.get(t.l)
    return !k || (k.p ?? null) !== t.p || k.q !== t.q
  }).map((t) => t.l)
  const obecne = new Set(teraz.map((t) => t.l))
  return { pozycje, usuniete: karta.filter((k) => !obecne.has(k.l)).length }
}

function opisRoznicy(r: { pozycje: string[]; usuniete: number }): string {
  const czesci = [
    r.pozycje.length ? `inne niż na kartce: ${r.pozycje.length} ${r.pozycje.length === 1 ? 'pozycja' : 'poz.'} (zaznaczone na ekranie)` : '',
    r.usuniete ? `usunięte z zamówienia: ${r.usuniete} ${r.usuniete === 1 ? 'pozycja' : 'poz.'} (nie pakuj ich)` : '',
  ].filter(Boolean)
  return czesci.length ? ` Zmiany: ${czesci.join('; ')}.` : ''
}

/**
 * Ostrzeżenie o wydruku dla otwieranego okna. `karta` = zeskanowany wydruk (null przy otwarciu z listy: porównanie
 * z ostatnim wydrukiem). Starsza karta: porównanie z pozycjami tej karty, bo ją ma w ręku pakujący. Różnica, która jest
 * wyłącznie skutkiem braku zgłoszonego na stanowisku (`kartaPoBraku`), nie ostrzega, chyba że rdzeń ustawił flagę.
 */
export async function ostrzezenieKarty(db: Db, z: ZamowienieStanowiska, karta: { printNo: number } | null): Promise<OstrzezenieKarty | null> {
  const ostatni = await db.orderCardPrint.findFirst({ where: { orderId: z.id }, orderBy: { printNo: 'desc' }, select: { printNo: true, lines: true } })
  if (karta && ostatni && karta.printNo < ostatni.printNo) {
    const ta = await db.orderCardPrint.findFirst({ where: { orderId: z.id, printNo: karta.printNo }, select: { lines: true } })
    const r = roznicaZWydrukiem(ta?.lines, z.migawka)
    return { rodzaj: 'starsza_karta', komunikat: `Skan ze starszej karty (jest nowszy wydruk nr ${ostatni.printNo}): pakuj według ekranu.${opisRoznicy(r)}`, ...r }
  }
  const rozne = !!ostatni && !takaSamaMigawka(ostatni.lines, z.migawka) && !(await kartaPoBraku(db, z, ostatni.lines))
  if (!z.kartaNieaktualna && !rozne) return null
  const r = rozne && ostatni ? roznicaZWydrukiem(ostatni.lines, z.migawka) : { pozycje: [], usuniete: 0 }
  return { rodzaj: 'zmienione', komunikat: `Zamówienie zmieniło się po wydruku karty: pakuj według ekranu, nie według kartki.${opisRoznicy(r)}`, ...r }
}

export type WynikSkanu =
  | { typ: 'blokada'; blokada: Blokada; zamowienie: { id: string; numer: string; tryb: 'CIEN' | 'PRACA' } | null }
  | { typ: 'ok'; zamowienie: ZamowienieStanowiska; cwiczenie: OtwarteCwiczenie }

/** Odmowa otwarcia wykryta pod blokadą pakowania: wycofuje transakcję, pakujący dostaje zwykłą blokadę. */
class OdmowaOtwarcia extends Error {
  constructor(
    readonly rodzaj: RodzajBlokady,
    komunikat: string,
    /** „zajete”: cudze świeże okno (komunikat z imieniem składa `otworzZamowienie` po wycofaniu transakcji). */
    readonly okno?: { id: string; actorId: string; startedAt: Date },
  ) {
    super(komunikat)
  }
}

const godzina = (d: Date) => d.toLocaleTimeString('pl-PL', { timeZone: 'Europe/Warsaw', hour: '2-digit', minute: '2-digit' })

const NIEZNANY: Blokada = {
  rodzaj: 'nieznany',
  komunikat: 'Nieznany kod — to nie jest aktualna karta zamówienia. Zeskanuj jeszcze raz albo wpisz kod spod kreskowego.',
  czerwona: false,
}

/**
 * Ocena zamówienia przed otwarciem w oknie pakowania. `karta` = zeskanowany wydruk (null przy otwarciu z listy
 * sesji bez skanu; ocena go nie używa, zostaje w podpisie dla wywołań). Kolejność: anulowane (najważniejsze: odłóż koszyk)
 * → już spakowane → „Do wyjaśnienia” → status w PRACY → faktura z BaseLinkera (PRACA) → „czeka na towar” → nie ma czego
 * pakować. Brak części pozycji NIE blokuje (spec 4.2): okno pokazuje go na czerwono, reszta się pakuje.
 * Zmiana po wydruku karty i skan starszej karty NIE blokują (decyzja właściciela 02.12.2026: wydruk to pomoc dla
 * zbierającego, nie warunek realizacji): okno otwiera się z `ostrzezenieKarty` i pakuje według ekranu.
 */
export async function ocenZamowienie(db: Db, z: ZamowienieStanowiska, _karta: { printNo: number } | null): Promise<Blokada | null> {
  if (z.status === 'ANULOWANE') return { rodzaj: 'anulowane', komunikat: `${z.numer}: zamówienie anulowane po wydruku — nie pakuj, odłóż koszyk.`, czerwona: true }
  const spakowane = await db.packDrill.findFirst({ where: { orderId: z.id, outcome: 'SPAKOWANE' }, select: { finishedAt: true } })
  if (spakowane) return { rodzaj: 'spakowane', komunikat: z.tryb === 'PRACA' ? `${z.numer}: już spakowane — odłóż kartę.` : `${z.numer}: już spakowane w tym ćwiczeniu — odłóż kartę.`, czerwona: false }
  if (z.status === 'DO_WYJASNIENIA') {
    return { rodzaj: 'nie_pakuj', komunikat: `NIE PAKUJ — ${z.numer} jest w „Do wyjaśnienia”${z.doWyjasnienia ? `: ${z.doWyjasnienia}` : ''}. Odłóż koszyk.`, czerwona: true }
  }
  if (z.tryb === 'PRACA' && !DO_PAKOWANIA_PRACA.has(z.status)) return { rodzaj: 'status', komunikat: `${z.numer}: tego statusu nie pakujemy (${z.status === 'NOWE' ? 'czeka na płatność' : 'już po pakowaniu'}) — odłóż kartę.`, czerwona: false }
  if (z.tryb === 'PRACA') {
    // faktura z BaseLinkera: pakowanie i tak odmówi przy „Spakowano”; czerwona karta już przy skanie, zanim ktoś zbierze towar
    const o = await db.order.findUnique({ where: { id: z.id }, select: { id: true, blOrderId: true, parentOrderId: true, channel: true, channelAccountId: true, flags: true } })
    const numer = o ? await blokadaPakowaniaFakturaBl(db, o) : null
    if (numer) return { rodzaj: 'nie_pakuj', komunikat: `NIE PAKUJ — ${z.numer}: faktura ${numer} z BaseLinkera, zamówienie kończy BaseLinker. Odłóż koszyk i przekaż kartę biuru.`, czerwona: true }
  }
  if (z.przedsprzedaz) return { rodzaj: 'nie_pakuj', komunikat: `NIE PAKUJ — ${z.numer}: czeka na towar z przedsprzedaży. Odłóż koszyk.`, czerwona: true }
  if (z.czekaNaTowar) return { rodzaj: 'nie_pakuj', komunikat: `NIE PAKUJ — ${z.numer}: biuro czeka na towar. Odłóż koszyk. ${GDZIE_DECYZJA_O_BRAKU}`, czerwona: true }
  if (!z.pozycje.length && z.brakujace.length) return { rodzaj: 'nie_pakuj', komunikat: `NIE PAKUJ — ${z.numer}: brakuje wszystkich pozycji, nie ma czego wysłać. Odłóż koszyk.`, czerwona: true }
  if (z.tylkoBezStanu) return { rodzaj: 'nie_pakuj', komunikat: `${z.numer}: same produkty bez stanu (np. e-book) — nie ma czego pakować.`, czerwona: false }
  return null
}

/** PRACA: czy karta rozjechała się z zamówieniem tylko przez brak zgłoszony na stanowisku. Edycję z kanału łapie flaga rdzenia. */
async function kartaPoBraku(db: Db, z: ZamowienieStanowiska, wydruk: unknown): Promise<boolean> {
  if (z.tryb !== 'PRACA') return false
  const fixes = await db.packDrillFix.findMany({ where: { orderId: z.id, closedBy: ZAPIS_PRACA, state: { not: 'WITHDRAWN' } }, select: { orderLineId: true } })
  // pozycje, których brak zamknął pakujący albo biuro („Jednak jest w paczce”): reszta wróciła do ilości z karty
  const dolozone = await db.orderEvent.findMany({ where: { orderId: z.id, kind: 'JEDNAK_W_PACZCE' }, select: { data: true } })
  const linie = new Set(dolozone.flatMap((e) => (e.data && typeof e.data === 'object' && 'pozycja' in e.data && typeof e.data.pozycja === 'string' ? [e.data.pozycja] : [])))
  return tylkoSkutkiBraku(wydruk, z.migawka, new Set(fixes.map((f) => f.orderLineId)), linie)
}

/**
 * Lista sesji ekranu: zamówienia o podanych id z oceną „co z nimi” (`?z=…` na stanowisku, nakładka na kolejce).
 * Wynik ostatniego zakończonego ćwiczenia przeżywa odświeżenie: „Nie spakowano” nie wraca jako „czeka” (ponowne
 * otwarcie tylko ręcznie z listy), a „na półce nie było” zostaje w podsumowaniu.
 */
export async function sesjaZamowien(db: Db, ids: string[]): Promise<PozycjaSesji[]> {
  const zam = await wczytajZamowienia(db, ids.slice(0, MAX_ZAMOWIEN))
  const zakonczone = await db.packDrill.findMany({
    where: { orderId: { in: zam.map((z) => z.id) }, outcome: { not: null } },
    orderBy: { finishedAt: 'desc' },
    select: { orderId: true, outcome: true, fixes: { where: { state: { not: 'WITHDRAWN' } }, select: { id: true } } },
  })
  const sesja: PozycjaSesji[] = []
  for (const z of zam) {
    const b = await ocenZamowienie(db, z, null)
    const wynik = b?.rodzaj === 'spakowane' ? zakonczone.find((d) => d.orderId === z.id && d.outcome === 'SPAKOWANE') : b ? undefined : zakonczone.find((d) => d.orderId === z.id)
    const stan = b ? (b.rodzaj === 'spakowane' ? 'spakowane' : 'blokada') : wynik?.outcome === 'NIE_SPAKOWANO' ? 'nie_spakowano' : 'czeka'
    sesja.push({ id: z.id, numer: z.numer, tryb: z.tryb, printId: null, stan, komunikat: b?.komunikat ?? null, czerwona: b?.czerwona ?? false, ...(wynik?.fixes.length ? { zBrakiem: true } : {}) })
  }
  return sesja
}

/**
 * Skan karty bez otwierania ćwiczenia (skan w trakcie pakowania innego zamówienia dokłada je do sesji): to samo
 * sprawdzenie co przy otwarciu, wynik z kartą do późniejszego `otworzZSesji`.
 */
export async function sprawdzSkan(
  db: Db,
  tekst: string,
): Promise<
  | Extract<WynikSkanu, { typ: 'blokada' }>
  | { typ: 'do_sesji'; zamowienie: ZamowienieStanowiska; karta: { printId: string; printNo: number } }
> {
  organizationIdOf(db)
  // RLS: wydruk innej firmy jest niewidoczny, więc wychodzi „nieznany kod” — bez zdradzania, że istnieje.
  // ten sam odczyt karty co Pakowanie i lista zamówień (lib/stanowisko/rozpoznaj-kod.ts)
  const wydruk = await kartaZKodu(db, { karta: odczytajSkan(tekst) })
  if (!wydruk) return { typ: 'blokada', blokada: NIEZNANY, zamowienie: null }
  const [z] = await wczytajZamowienia(db, [wydruk.orderId])
  if (!z) return { typ: 'blokada', blokada: NIEZNANY, zamowienie: null }
  const karta = { printId: wydruk.id, printNo: wydruk.printNo }
  const blokada = await ocenZamowienie(db, z, karta)
  if (blokada) return { typ: 'blokada', blokada, zamowienie: { id: z.id, numer: z.numer, tryb: z.tryb } }
  return { typ: 'do_sesji', zamowienie: z, karta }
}

/** Skan karty → zamówienie otwarte w ćwiczeniu albo komunikat dla paska pod polem skanu. */
export async function rozpoznajSkan(db: Db, tekst: string, kto: KtoPakuje, now = new Date()): Promise<WynikSkanu> {
  const s = await sprawdzSkan(db, tekst)
  if (s.typ === 'blokada') return s
  return otworzZamowienie(db, s.zamowienie.id, kto, s.karta, now)
}

/**
 * Otwarcie zamówienia z listy sesji; `printId` = karta zeskanowana wcześniej (sprawdzana ponownie). `opcje.przejmij` =
 * id cudzego okna potwierdzonego w pytaniu „Przejąć?”.
 */
export async function otworzZSesji(db: Db, orderId: string, printId: string | null, kto: KtoPakuje, now = new Date(), opcje: { przejmij?: string | null; sys?: () => PrismaClient } = {}): Promise<WynikSkanu> {
  organizationIdOf(db)
  if (typeof orderId !== 'string' || !/^[a-z0-9]{1,40}$/i.test(orderId)) return { typ: 'blokada', blokada: NIEZNANY, zamowienie: null }
  let karta: { printId: string; printNo: number } | null = null
  if (printId && /^[a-z0-9]{1,40}$/i.test(printId)) {
    const w = await db.orderCardPrint.findFirst({ where: { id: printId, orderId }, select: { id: true, printNo: true } })
    if (w) karta = { printId: w.id, printNo: w.printNo }
  }
  return otworzZamowienie(db, orderId, kto, karta, now, opcje)
}

/**
 * Otwarcie zamówienia w oknie pakowania (po skanie albo z listy sesji). Gdy nic nie blokuje: ćwiczenie tej osoby
 * dla zamówienia — niezakończone wraca (z brakami), inaczej nowe.
 *
 * PRACA: jedno otwarte okno na zamówienie, cudze świeże blokuje, porzucone (`PRZEJECIE_OKNA_MS`)
 * zamyka się jako „Nie spakowano”. T7 daje zwykle wydruk; gdy zamówienie jest jeszcze albo znów w DO_REALIZACJI
 * (T7 odmówione przy wydruku, „Nie spakowano” i powrót z tą samą kartą), robi je otwarcie okna, żeby przydział nie zmieniał
 * paczki pod ręką. Sam skan statusu nie zmienia. Status czytany pod blokadą, bo ocena `z` jest sprzed niej.
 *
 * cudze świeże okno można przejąć bez czekania 30 minut: osoba z `pakowanie.przejecie` potwierdza pytanie
 * „Pakuje je X od 15:28. Przejąć?”, a `opcje.przejmij` niesie id okna z tego pytania. Ta sama osoba w innej karcie nie
 * jest blokowana wcale (wraca do swojego okna).
 */
export async function otworzZamowienie(
  db: Db,
  orderId: string,
  kto: KtoPakuje,
  karta: { printId: string; printNo: number } | null = null,
  now = new Date(),
  opcje: { przejmij?: string | null; sys?: () => PrismaClient } = {},
): Promise<WynikSkanu> {
  const [z] = await wczytajZamowienia(db, [orderId])
  if (!z) return { typ: 'blokada', blokada: NIEZNANY, zamowienie: null }
  const blokada = await ocenZamowienie(db, z, karta)
  if (blokada) return { typ: 'blokada', blokada, zamowienie: { id: z.id, numer: z.numer, tryb: z.tryb } }
  const cwiczenie = await runTx(db, async (tx) => {
    await advisoryLock(tx, `pakowanie:${organizationIdOf(db)}:${z.id}`)
    if (z.tryb === 'PRACA') await zajmijOkno(tx, z, kto, now, opcje.przejmij ?? null)
    const otwarte = await tx.packDrill.findFirst({
      where: { orderId: z.id, actorId: kto.userId, outcome: null },
      orderBy: { startedAt: 'desc' },
      // braki tego ćwiczenia: otwarte i już zamknięte przez biuro („Poprawione w wFirmie”) — oba nadal są brakiem
      include: { fixes: { where: { state: { not: 'WITHDRAWN' } } } },
    })
    // PRACA: braki poprzedniego okna są już w rdzeniu. Nowe okno pokaże zapisy dla pozycji z zachowaną ilością.
    if (otwarte && z.tryb === 'PRACA' && otwarte.fixes.length) {
      await tx.packDrill.update({ where: { id: otwarte.id }, data: { outcome: 'NIE_SPAKOWANO', finishedAt: now } })
      const postep = odczytajPostep(otwarte.progress)
      const d = await tx.packDrill.create({ data: { orderId: z.id, printId: karta?.printId ?? otwarte.printId, actorId: kto.userId, startedAt: now, progress: { ...postep } } })
      return { drillId: d.id, startedAt: d.startedAt, printNo: karta?.printNo ?? null, braki: [], postep }
    }
    if (otwarte) {
      if (karta && otwarte.printId !== karta.printId) await tx.packDrill.update({ where: { id: otwarte.id }, data: { printId: karta.printId } })
      return {
        drillId: otwarte.id,
        startedAt: otwarte.startedAt,
        printNo: karta?.printNo ?? null,
        braki: otwarte.fixes.map((f) => ({ fixId: f.id, klucz: `${f.orderLineId}:${f.productId}`, ilosc: f.qtyBase })),
        postep: odczytajPostep(otwarte.progress),
      }
    }
    const d = await tx.packDrill.create({ data: { orderId: z.id, printId: karta?.printId ?? null, actorId: kto.userId, startedAt: now } })
    return { drillId: d.id, startedAt: d.startedAt, printNo: karta?.printNo ?? null, braki: [] }
  }).catch((e) => {
    if (e instanceof OdmowaOtwarcia) return e
    throw e
  })
  if (cwiczenie instanceof OdmowaOtwarcia) {
    const blokada: Blokada = cwiczenie.okno
      ? await blokadaZajete(db, z.numer, cwiczenie.okno, kto, opcje)
      : { rodzaj: cwiczenie.rodzaj, komunikat: cwiczenie.message, czerwona: false }
    return { typ: 'blokada', blokada, zamowienie: { id: z.id, numer: z.numer, tryb: z.tryb } }
  }
  // komentarz klienta dopiero do otwartego okna (zamówienie zablokowane nie czyta danych klienta)
  const [zk] = await zKomentarzemKlienta(db, [z], { actorId: kto.userId, miejsce: 'OKNO' })
  // zmiana po wydruku albo starsza karta: ostrzeżenie w oknie, nie blokada
  const ostrzezenie = await ostrzezenieKarty(db, z, karta)
  return { typ: 'ok', zamowienie: zk ?? z, cwiczenie: ostrzezenie ? { ...cwiczenie, ostrzezenie } : cwiczenie }
}

/**
 * Imię osoby tej firmy (członkostwo w `db`, nazwa z klienta systemowego). Komunikat pakującego nie może paść przez
 * odczyt nazwy: przy błędzie zostaje „inna osoba”.
 */
async function imieOsoby(db: Db, userId: string, sys?: () => PrismaClient): Promise<string> {
  try {
    return (await nazwyOsobFirmy(db, [userId], sys ? { sys } : {})).get(userId) ?? 'inna osoba'
  } catch (e) {
    console.error('[stanowisko] nazwa osoby do komunikatu przejęcia', e instanceof Error ? e.message : e)
    return 'inna osoba'
  }
}

/** Komunikat i propozycja przejęcia przy cudzym świeżym oknie (poza transakcją: imię osoby z członkostwa w firmie). */
async function blokadaZajete(
  db: Db,
  numer: string,
  okno: { id: string; actorId: string; startedAt: Date },
  kto: KtoPakuje,
  opcje: { przejmij?: string | null; sys?: () => PrismaClient },
): Promise<Blokada> {
  const kim = await imieOsoby(db, okno.actorId, opcje.sys)
  const od = godzina(okno.startedAt)
  if (!kto.mozePrzejac) {
    return { rodzaj: 'zajete', czerwona: false, komunikat: `${numer}: pakuje je ${kim} od ${od}. Odłóż kartę. Przejąć je może osoba z uprawnieniem do przejmowania zamówień, a samo zwolni się po 30 minutach od otwarcia.` }
  }
  // pytanie „Przejąć?” dotyczyło innego okna: ktoś przejął w międzyczasie, więc pytamy jeszcze raz o to, które jest teraz
  const przejmij = opcje.przejmij ?? null
  const wMiedzyczasie = przejmij && przejmij !== okno.id ? 'W międzyczasie zamówienie przejęła inna osoba. ' : ''
  return {
    rodzaj: 'zajete',
    czerwona: false,
    komunikat: `${wMiedzyczasie}${numer}: pakuje je ${kim} od ${od}. Jeśli nikt go już nie pakuje, przejmij zamówienie.`,
    przejecie: { kto: kim, od, drillId: okno.id },
  }
}

/**
 * PRACA, pod blokadą pakowania: czy wolno otworzyć okno, przejęcie (porzuconego albo potwierdzone) i
 * rozpoczęcie zbierania. Przejęte okno kończy się jako „Nie spakowano”, więc stara karta przeglądarki nic już nie zapisze
 * (każdy zapis sprawdza wynik okna pod tą samą blokadą); ślad: zdarzenie `PAKOWANIE_PRZEJETE` w historii zamówienia.
 * Zgłoszone braki są już w rdzeniu. Nowa osoba potwierdza towar we własnym oknie.
 */
async function zajmijOkno(tx: Tx, z: ZamowienieStanowiska, kto: KtoPakuje, now: Date, przejmij: string | null): Promise<void> {
  const { status } = await tx.order.findUniqueOrThrow({ where: { id: z.id }, select: { status: true } })
  if (!DO_PAKOWANIA_PRACA.has(status)) throw new OdmowaOtwarcia('status', `${z.numer}: tego statusu nie pakujemy — odłóż kartę.`)
  const cudze = await tx.packDrill.findMany({ where: { orderId: z.id, outcome: null, actorId: { not: kto.userId } }, orderBy: { startedAt: 'desc' } })
  const zywe = cudze.filter((c) => now.getTime() - c.startedAt.getTime() < PRZEJECIE_OKNA_MS)
  // przejęcie tylko świadome (id okna z pytania), z uprawnieniem i gdy żywe okno jest dokładnie tym z pytania
  const zgoda = zywe.length === 1 && kto.mozePrzejac === true && przejmij === zywe[0]!.id
  if (zywe.length && !zgoda) {
    const w = zywe[0]!
    throw new OdmowaOtwarcia('zajete', `${z.numer}: pakuje je inna osoba.`, { id: w.id, actorId: w.actorId, startedAt: w.startedAt })
  }
  if (cudze.length) {
    await tx.packDrill.updateMany({ where: { id: { in: cudze.map((c) => c.id) } }, data: { outcome: 'NIE_SPAKOWANO', finishedAt: now } })
    const glowne = zywe[0] ?? cudze[0]!
    await tx.orderEvent.create({
      data: {
        orderId: z.id,
        kind: ZDARZENIE_PRZEJECIA,
        actorId: `user:${kto.userId}`,
        createdAt: now,
        data: { od: glowne.actorId, odGodz: glowne.startedAt.toISOString(), porzucone: zywe.length === 0, okna: cudze.map((c) => c.id) },
      },
    })
  }
  if (status !== 'DO_REALIZACJI') return
  try {
    await moveOrderInTx(tx, z.id, 'ZBIERANIE', { now, actorId: `user:${kto.userId}` })
  } catch (e) {
    if (e instanceof TransitionError) throw new OdmowaOtwarcia('status', `${z.numer}: ${e.message}`)
    throw e
  }
}

/**
 * komunikat błędu akcji stanowiska dla pakującego. Okno zamknięte przez przejęcie (zdarzenie
 * `PAKOWANIE_PRZEJETE` z tym oknem) mówi, kto i kiedy przejął, i że z tej karty nic się już nie zapisze; reszta bez zmian.
 */
export async function komunikatStanowiska(db: Db, e: BladStanowiska, opcje: { sys?: () => PrismaClient } = {}): Promise<string> {
  if (!(e instanceof OknoZamkniete)) return e.message
  const okno = await db.packDrill.findUnique({ where: { id: e.drillId }, select: { orderId: true } })
  if (!okno) return e.message
  const zdarzenia = await db.orderEvent.findMany({ where: { orderId: okno.orderId, kind: ZDARZENIE_PRZEJECIA }, orderBy: { createdAt: 'desc' }, take: 20, select: { actorId: true, createdAt: true, data: true } })
  const p = zdarzenia.find((x) => {
    const d = x.data && typeof x.data === 'object' && !Array.isArray(x.data) ? (x.data as Record<string, unknown>) : {}
    return Array.isArray(d['okna']) && d['okna'].includes(e.drillId)
  })
  if (!p) return e.message
  const userId = p.actorId.startsWith('user:') ? p.actorId.slice(5) : p.actorId
  const kim = await imieOsoby(db, userId, opcje.sys)
  const [z] = await wczytajZamowienia(db, [okno.orderId])
  return `${z?.numer ?? 'Zamówienie'}: przejęte przez ${kim} o ${godzina(p.createdAt)}. Pakuje je teraz ta osoba, z tego okna nic się już nie zapisze. Zamknij okno.`
}

/** Otwarte okno pakowania i jego zamówienie (zamknięte, nieznane = BladStanowiska). */
export async function otwarteCwiczenie(db: Db, drillId: string) {
  if (typeof drillId !== 'string' || !/^[a-z0-9]{1,40}$/i.test(drillId)) throw new BladStanowiska('Nieznane ćwiczenie — otwórz zamówienie jeszcze raz')
  const d = await db.packDrill.findUnique({ where: { id: drillId } })
  if (!d) throw new BladStanowiska('Nieznane ćwiczenie — otwórz zamówienie jeszcze raz')
  if (d.outcome) throw new OknoZamkniete(d.id)
  const [z] = await wczytajZamowienia(db, [d.orderId])
  if (!z) throw new BladStanowiska('Nieznane zamówienie')
  return { d, z }
}

export type OperacjaPostepu =
  | { typ: 'zapisz'; id: string; wersja: string | null; zebrane: Record<string, number>; limity: Record<string, number> }
  | { typ: 'odczytaj'; po?: { id: string; wersja: string | null } }

export async function postepCwiczenia(db: Db, drillId: string, userId: string, operacja: OperacjaPostepu) {
  const d = await db.packDrill.findFirst({ where: { id: drillId, actorId: userId }, select: { orderId: true } })
  if (!d) return { typ: 'blokada' as const, tekst: 'Sesja pakowania jest już niedostępna.' }
  const wynik = await runTx(db, async (tx) => {
    await advisoryLock(tx, kluczBlokadyPakowania(organizationIdOf(db), d.orderId))
    const teraz = await tx.packDrill.findUnique({ where: { id: drillId }, include: { fixes: { where: { state: { not: 'WITHDRAWN' } } } } })
    if (!teraz) return { typ: 'zamkniete' as const }
    if (teraz.outcome === 'NIE_SPAKOWANO') return { typ: 'zamkniete' as const, wynik: teraz.outcome }
    const [z] = await wczytajZamowienia(db, [d.orderId], { tx })
    if (!z) return { typ: 'zamkniete' as const }
    if (teraz.outcome === 'SPAKOWANE') return { typ: 'spakowane' as const, gabaryt: teraz.parcelSize, z }
    if (z.tryb === 'PRACA' && !DO_PAKOWANIA_PRACA.has(z.status)) return { typ: 'zamkniete' as const }
    const braki = Object.fromEntries(teraz.fixes.map((f) => [`${f.orderLineId}:${f.productId}`, { fixId: f.id, ilosc: f.qtyBase }]))
    const limity = limityPakowania(z.pozycje, z.tryb === 'PRACA' ? {} : braki)
    let postep = odczytajPostep(teraz.progress)
    if (operacja.typ === 'zapisz' && postep.wersja === operacja.wersja && !czyDoZebraniaZmienione(limity, operacja.limity)) {
      const zebrane = Object.fromEntries(Object.entries(limity).flatMap(([klucz, limit]) => {
        const n = operacja.zebrane[klucz] ?? 0
        return n > 0 && n <= limit ? [[klucz, n]] : []
      }))
      const ostatniKlucz = zmienioneIlosci(postep.zebrane, zebrane).at(-1) ?? postep.ostatniKlucz ?? null
      postep = { wersja: operacja.id, ostatnia: operacja.id, ostatniKlucz, zebrane, limity }
      await tx.packDrill.update({ where: { id: drillId }, data: { progress: { ...postep } } })
    }
    if (operacja.typ === 'odczytaj' && operacja.po && postep.wersja === operacja.po.wersja && postep.ostatnia !== operacja.po.id) {
      // Po utracie odpowiedzi unieważnia wysłany wcześniej zapis, jeżeli jeszcze nie dotarł do bazy.
      postep = { ...postep, wersja: operacja.po.id }
      await tx.packDrill.update({ where: { id: drillId }, data: { progress: { ...postep } } })
    }
    return { typ: 'otwarte' as const, postep, braki, z }
  })
  if (wynik.typ === 'zamkniete') {
    const blad = new OknoZamkniete(drillId)
    const komunikat = await komunikatStanowiska(db, blad)
    const tekst = wynik.wynik && komunikat === blad.message ? 'Serwer potwierdził zapis „Nie spakowano”.' : komunikat
    return { typ: 'blokada' as const, tekst, wynik: wynik.wynik }
  }
  const [zKomentarzem] = operacja.typ === 'odczytaj' ? await zKomentarzemKlienta(db, [wynik.z], { actorId: userId, miejsce: 'OKNO' }) : []
  const { migawka: _migawka, ...z } = zKomentarzem ?? wynik.z
  const { z: _z, ...reszta } = wynik
  return { ...reszta, z }
}

/** Ilość w komunikacie jak na ekranie stanowiska: towar na wagę w gramach z „ g”, sztuki samą liczbą. */
export const iloscPozycji = (n: number, jednostka: 'szt' | 'g') => (jednostka === 'g' ? `${n} g` : String(n))

export interface WynikBraku {
  fixId: string
  ilosc: number
  /** PRACA: co zostało do zebrania po zgłoszeniu (brak składnika wyjmuje cały zestaw, ekran musi to pokazać). */
  doZebrania?: { klucz: string; ilosc: number }[]
  /** PRACA: zgłoszenie wyjęło z paczki zestaw; pozostałe jego składniki wracają na półkę. */
  zestawPoza?: boolean
}

/**
 * „Na półce nie było”: od razu pozycja na liście „Do poprawy w wFirmie — z ćwiczenia” (decyzja właściciela,
 * odpowiedź 20). Jedna pozycja listy na pozycję zamówienia w ćwiczeniu — ponowny zapis zmienia ilość.
 * Rezerwacji, stanu i braków NIE rusza. Konto w PRACY: `brakNaprawde`, brak trafia do rdzenia.
 */
export async function naPolceNieBylo(
  db: Db,
  a: { drillId: string; klucz: string; ilosc: number; userId: string },
  now = new Date(),
): Promise<WynikBraku> {
  const { d, z } = await otwarteCwiczenie(db, a.drillId)
  if (z.tryb === 'PRACA') return brakNaprawde(db, d, z, a, now)
  const p = z.pozycje.find((x) => x.klucz === a.klucz)
  if (!p) throw new BladStanowiska('Tej pozycji nie ma w zamówieniu — zamówienie mogło się zmienić; zeskanuj kartę jeszcze raz')
  if (!p.productId) throw new BladStanowiska('Pozycja bez produktu — zamówienie do wyjaśnienia przez biuro')
  if (!Number.isInteger(a.ilosc) || a.ilosc < 1 || a.ilosc > p.ilosc) throw new BladStanowiska(`Ilość od 1 do ${iloscPozycji(p.ilosc, p.jednostka)}`)
  return runTx(db, async (tx) => {
    await advisoryLock(tx, kluczBlokadyPakowania(organizationIdOf(db), d.orderId))
    const jest = await tx.packDrillFix.findFirst({ where: { drillId: d.id, orderLineId: p.orderLineId, productId: p.productId!, state: { not: 'WITHDRAWN' } } })
    if (jest) {
      // CLOSED = biuro już poprawiło wFirmę o tę ilość; stanowisko tego faktu nie edytuje
      if (jest.state === 'CLOSED') {
        if (jest.qtyBase === a.ilosc) return { fixId: jest.id, ilosc: jest.qtyBase }
        throw new BladStanowiska(`Biuro już poprawiło tę pozycję w wFirmie (${iloscPozycji(jest.qtyBase, p.jednostka)}) — inną ilość zgłoś biuru`)
      }
      await tx.packDrillFix.update({ where: { id: jest.id }, data: { qtyBase: a.ilosc } })
      return { fixId: jest.id, ilosc: a.ilosc }
    }
    const f = await tx.packDrillFix.create({
      data: { drillId: d.id, orderId: d.orderId, orderLineId: p.orderLineId, productId: p.productId!, qtyBase: a.ilosc, actorId: a.userId, createdAt: now },
    })
    return { fixId: f.id, ilosc: a.ilosc }
  })
}

/**
 * „Na półce nie było” na koncie w PRACY. Ilość to stan docelowy dla tego okna, jak w ćwiczeniu: ponowiony zapis tej samej
 * ilości nic nie zmienia, większa dokłada różnicę do rdzenia, mniejszej stanowisko nie cofa (rezerwacja już zwolniona).
 * Górną granicę pilnuje blokada pakowania i rezerwacja pozycji: więcej, niż jest zarezerwowane, nie przejdzie.
 * Pod blokadą jeszcze raz wynik okna i cudze „Spakowano”; status sprawdza `markMissingInTx`.
 */
async function brakNaprawde(db: Db, d: { id: string; orderId: string }, z: ZamowienieStanowiska, a: { klucz: string; ilosc: number; userId: string }, now: Date): Promise<WynikBraku> {
  const [orderLineId, productId] = String(a.klucz).split(':')
  if (!orderLineId || !productId) throw new BladStanowiska('Pozycja bez produktu — zamówienie do wyjaśnienia przez biuro')
  if (!Number.isInteger(a.ilosc) || a.ilosc < 1) throw new BladStanowiska('Ilość od 1')
  const wynik = await runTx(db, async (tx): Promise<WynikBraku> => {
    await advisoryLock(tx, kluczBlokadyPakowania(organizationIdOf(db), d.orderId))
    const okno = await tx.packDrill.findUniqueOrThrow({ where: { id: d.id }, select: { outcome: true } })
    if (okno.outcome) throw new OknoZamkniete(d.id)
    if (await tx.packDrill.findFirst({ where: { orderId: d.orderId, outcome: 'SPAKOWANE' }, select: { id: true } })) throw new BladStanowiska(`${z.numer}: już spakowane — brak zgłoś biuru`)
    const jest = await tx.packDrillFix.findFirst({ where: { drillId: d.id, orderLineId, productId, state: { not: 'WITHDRAWN' } } })
    const dotad = jest?.qtyBase ?? 0
    if (a.ilosc === dotad) return { fixId: jest!.id, ilosc: dotad }
    if (a.ilosc < dotad) throw new BladStanowiska(`Zgłoszone już ${dotad} — mniejszą ilość poprawia biuro`)
    const roznica = a.ilosc - dotad
    // składnik jedynego, już wyjętego zestawu nie ma pozycji do zebrania, a jego kolejną sztukę wciąż trzeba zgłosić
    // górną granicę ilości pilnuje `markMissingInTx` (rezerwacja + niezgłoszone sztuki wyjętych zestawów)
    if (!dotad && !z.pozycje.some((p) => p.klucz === a.klucz)) throw new BladStanowiska('Do zebrania zostało 0 — zamówienie mogło się zmienić')
    let rdzen: Awaited<ReturnType<typeof markMissingInTx>>
    try {
      rdzen = await markMissingInTx(tx, orderLineId, productId, roznica, { now, actorId: `user:${a.userId}`, juzZgloszone: dotad })
    } catch (e) {
      if (e instanceof ShortageActionError) throw new BladStanowiska(e.message)
      throw e
    }
    const zestawPoza = rdzen.zestaw && rdzen.units > 0
    if (jest) {
      await tx.packDrillFix.update({ where: { id: jest.id }, data: { qtyBase: a.ilosc } })
      return { fixId: jest.id, ilosc: a.ilosc, zestawPoza }
    }
    const f = await tx.packDrillFix.create({
      data: { drillId: d.id, orderId: d.orderId, orderLineId, productId, qtyBase: a.ilosc, actorId: a.userId, createdAt: now, state: 'CLOSED', closedAt: now, closedBy: ZAPIS_PRACA },
    })
    return { fixId: f.id, ilosc: a.ilosc, zestawPoza }
  })
  const [po] = await wczytajZamowienia(db, [d.orderId]) // po commicie: ekran dostaje stan z rdzenia
  return { ...wynik, doZebrania: (po?.pozycje ?? []).map((p) => ({ klucz: p.klucz, ilosc: p.ilosc })) }
}

/**
 * „Jednak jest” po zapisie, „Cofnij” albo „Wyczyść”: zdejmuje pozycję z listy „Do poprawy” tego ćwiczenia.
 * Wiersz zostaje jako WITHDRAWN (`withdrawnAt`/`withdrawnBy`) — także gdy biuro zdążyło go zamknąć; wtedy
 * `closedAt`/`closedBy` biura zostają nietknięte (ślad, że wFirma już poprawiona). Nie liczy się już jako brak
 * ani w ćwiczeniu, ani w raporcie dnia.
 */
export async function cofnijBrak(db: Db, a: { drillId: string; fixId: string; userId: string }, now = new Date()): Promise<WynikCofniecia> {
  const { d } = await otwarteCwiczenie(db, a.drillId)
  if (typeof a.fixId !== 'string') return {}
  const naprawde = await db.packDrillFix.findFirst({ where: { id: a.fixId, drillId: d.id, closedBy: ZAPIS_PRACA }, select: { id: true } })
  if (naprawde) return cofnijBrakNaprawde(db, d, a, now)
  await db.packDrillFix.updateMany({
    where: { id: a.fixId, drillId: d.id, state: { in: ['OPEN', 'CLOSED'] } },
    data: { state: 'WITHDRAWN', withdrawnAt: now, withdrawnBy: a.userId },
  })
  return {}
}

export interface WynikCofniecia {
  /** PRACA: pozycje zamówienia z rdzenia po cofnięciu (zestaw wraca do paczki cały, więc ekran bierze listę z serwera). */
  pozycje?: ZamowienieStanowiska['pozycje']
  /** PRACA: ile zestawów albo sztuk wróciło do paczki (0 = towar wrócił na stan, ale paczka czeka na przydział). */
  wrocilo?: number
}

/**
 * „Jednak jest” w PRACY: cofa brak pozycji w rdzeniu (`cofnijBrakNaPolceInTx`), póki okno
 * jest otwarte, zamówienie nie jest spakowane, a biuro nie poprawiło jeszcze stanu w wFirmie. Cofa cały brak tej pozycji i
 * produktu w zamówieniu (także z wcześniejszych okien), bo rdzeń trzyma go per pozycja; wpisy stanowiska → WITHDRAWN.
 */
async function cofnijBrakNaprawde(db: Db, d: { id: string; orderId: string }, a: { fixId: string; userId: string }, now: Date): Promise<WynikCofniecia> {
  const wrocilo = await runTx(db, async (tx) => {
    await advisoryLock(tx, kluczBlokadyPakowania(organizationIdOf(db), d.orderId))
    const okno = await tx.packDrill.findUniqueOrThrow({ where: { id: d.id }, select: { outcome: true } })
    if (okno.outcome) throw new OknoZamkniete(d.id)
    const fix = await tx.packDrillFix.findFirst({ where: { id: a.fixId, drillId: d.id, closedBy: ZAPIS_PRACA, state: { not: 'WITHDRAWN' } } })
    if (!fix) return 0 // drugi klik: już cofnięte
    let r: { units: number }
    try {
      r = await cofnijBrakNaPolceInTx(tx, fix.orderLineId, fix.productId, { now, actorId: `user:${a.userId}` })
    } catch (e) {
      if (e instanceof ShortageActionError) throw new BladStanowiska(e.message)
      throw e
    }
    await tx.packDrillFix.updateMany({
      where: { orderId: d.orderId, orderLineId: fix.orderLineId, productId: fix.productId, closedBy: ZAPIS_PRACA, state: { not: 'WITHDRAWN' } },
      data: { state: 'WITHDRAWN', withdrawnAt: now, withdrawnBy: a.userId },
    })
    return r.units
  })
  const [po] = await wczytajZamowienia(db, [d.orderId])
  return { pozycje: po?.pozycje ?? [], wrocilo }
}

export interface WynikDolozenia {
  /** Sztuki (zestawy) dołożone do paczki; 0 = brak był już zamknięty (drugie kliknięcie albo przydział dostawy). */
  units: number
  /** Pozycje i ramka „Brakuje” po zmianie, z rdzenia (zestaw wraca cały). */
  pozycje: ZamowienieStanowiska['pozycje']
  brakujace: ZamowienieStanowiska['brakujace']
}

/**
 * „Jednak jest w paczce” przy ramce „Brakuje, nie pakuj” (pkt 2 i 3): pakujący ma towar w ręku, a system go nie
 * przydzielił (brak z przydziału, także zamówienie w zbieraniu, którego dostawa już nie dostaje). Zanim padnie „Spakowano”,
 * rdzeń (`brakJednakWPaczceInTx`) zamyka brak pozycji i dopisuje rezerwację, tylko gdy stan pozwala; inaczej odmowa
 * „najpierw przyjmij towar na stan”. Tylko konto w PRACY i otwarte okno; pod blokadą pakowania jak „Jednak jest”.
 */
export async function dolozBrakDoPaczki(db: Db, a: { drillId: string; orderLineId: string; userId: string }, now = new Date()): Promise<WynikDolozenia> {
  const { d, z } = await otwarteCwiczenie(db, a.drillId)
  if (z.tryb !== 'PRACA') throw new BladStanowiska('Konto sklepu jest w podglądzie: braki prowadzi BaseLinker')
  if (typeof a.orderLineId !== 'string' || !z.brakujace.some((b) => b.orderLineId === a.orderLineId)) throw new BladStanowiska('Tej pozycji nie ma w ramce „Brakuje” — odśwież okno')
  const units = await runTx(db, async (tx) => {
    await advisoryLock(tx, kluczBlokadyPakowania(organizationIdOf(db), d.orderId))
    const okno = await tx.packDrill.findUniqueOrThrow({ where: { id: d.id }, select: { outcome: true } })
    if (okno.outcome) throw new OknoZamkniete(d.id)
    try {
      return (await brakJednakWPaczceInTx(tx, a.orderLineId, { now, actorId: `user:${a.userId}` })).units
    } catch (e) {
      if (e instanceof ShortageActionError) throw new BladStanowiska(e.message)
      throw e
    }
  })
  const [po] = await wczytajZamowienia(db, [d.orderId])
  return { units, pozycje: po?.pozycje ?? [], brakujace: po?.brakujace ?? [] }
}

export interface ZakonczenieCwiczenia {
  drillId: string
  wynik: 'SPAKOWANE' | 'NIE_SPAKOWANO'
  gabaryt?: string | null
  /** Zebrane sztuki (gramy) per klucz pozycji; braki bierze z listy „Do poprawy” tego ćwiczenia. */
  zebrane: Record<string, number>
  /** Komentarz klienta / uwagi biura odhaczone na ekranie (obowiązkowe przed „Spakowano”, jeśli są). */
  uwagiOdhaczone?: boolean
  wersjaPostepu?: string | null
  userId: string
}

/** Komunikat odmowy zapisu, gdy pozycje zamówienia zmieniły się w chwili „Spakowano”. */
export const ZMIANA_W_TRAKCIE = 'Zamówienie zmieniło się w trakcie pakowania: sprawdź pozycje i potwierdź jeszcze raz'

/**
 * „Spakowano” odmówione, bo pozycje pod blokadą pakowania różnią się od tych, które pakujący potwierdził. Nic nie jest
 * zapisane; akcja serwera oddaje oknu świeże pozycje (`orderId`), żeby pakujący sprawdził paczkę i potwierdził jeszcze raz.
 */
export class ZamowienieZmienione extends BladStanowiska {
  constructor(readonly orderId: string) {
    super(ZMIANA_W_TRAKCIE)
  }
}

export class NieaktualnyPostep extends BladStanowiska {}
/**
 * Zapis wyniku ćwiczenia. „Spakowano” wymaga każdej pozycji zebranej albo z „na półce nie było” i gabarytu.
 *
 * Pozycje i braki do bilansu czyta pod blokadą pakowania i blokadą zamówienia: pierwszą biorą akcje stanowiska i biura
 * („Jednak jest w paczce”, także z „Towar uzupełniony” w tle, cofnięcie braku z biura), drugą rdzeń (braki, przydział,
 * zmiany z kanału), więc między odczytem a spakowaniem nic już nie dołoży ani nie odejmie pozycji. Gdy stan pod blokadą różni się od odczytu sprzed niej albo od tego, co wysłało okno (`zmianaWTrakcie`),
 * „Spakowano” odmawia bez zapisu (`ZamowienieZmienione`). „Nie spakowano” nie odmawia: nie wydaje towaru ani nie wystawia
 * faktury, a decyzja o odłożeniu koszyka jest ważna przy każdym stanie pozycji; rejestr okna dostaje pozycje spod blokady.
 * `opcje.przedBlokada` = punkt zatrzymania między odczytem a blokadą (tylko testy wyścigu).
 */
export async function zakonczCwiczenie(
  db: Db,
  a: ZakonczenieCwiczenia,
  now = new Date(),
  opcje: { przedBlokada?: () => Promise<void> } = {},
): Promise<{ wynik: 'SPAKOWANE' | 'NIE_SPAKOWANO' }> {
  const otwarte = await otwarteCwiczenie(db, a.drillId)
  const d = otwarte.d
  if (a.wynik !== 'SPAKOWANE' && a.wynik !== 'NIE_SPAKOWANO') throw new BladStanowiska('Nieznany wynik')
  // „Spakowano” sprawdza odhaczenie wg tych samych uwag, które okno pokazało (ten sam odczyt, miejsce ZAPIS). Odszyfrowanie
  // uwag klienta zostaje tu, przed blokadami; odczyt pod blokadą (niżej) nie niesie komentarza klienta, więc wymóg
  // odhaczenia bierze komentarz z tego odczytu, a uwagi biura ze świeżego
  const przed = a.wynik === 'SPAKOWANE' ? ((await zKomentarzemKlienta(db, [otwarte.z], { actorId: a.userId, miejsce: 'ZAPIS' }))[0] ?? otwarte.z) : otwarte.z
  // zmiana po wydruku karty nie wstrzymuje zapisu (decyzja właściciela 02.12.2026): bilans liczy pozycje z systemu, a zmianę
  // przy otwartym oknie łapie bilans („Nie wszystko zebrane”) albo `zmianaWTrakcie` (zebrane ponad stan)
  await opcje.przedBlokada?.()
  return runTx(db, async (tx) => {
    await advisoryLock(tx, kluczBlokadyPakowania(organizationIdOf(db), d.orderId))
    // brak zamknięty przez biuro w trakcie ćwiczenia nadal jest brakiem tej paczki; cofnięty — nie
    const teraz = await tx.packDrill.findUniqueOrThrow({ where: { id: d.id }, include: { fixes: { where: { state: { not: 'WITHDRAWN' } } } } })
    if (teraz.outcome) throw new OknoZamkniete(d.id)
    if (a.wersjaPostepu !== undefined && (teraz.actorId !== a.userId || odczytajPostep(teraz.progress).wersja !== a.wersjaPostepu)) {
      throw new NieaktualnyPostep(ZMIANA_W_TRAKCIE)
    }
    // rdzeń (braki, przydział, zmiany z kanału) bierze blokadę zamówienia, nie pakowania: bierzemy obie
    // (kolejność jak automat ścieżki: pakowanie → zamówienie) i dopiero wtedy czytamy pozycje; `packOrderInTx` bierze
    // blokadę zamówienia ponownie w tej samej transakcji, więc rezerwacje, które spakuje, to te z porównania
    const klucz = await tx.order.findUniqueOrThrow({ where: { id: d.orderId }, select: { organizationId: true, channel: true, channelAccountId: true, externalId: true } })
    await advisoryLock(tx, orderLockKey(klucz))
    const [z] = await wczytajZamowienia(db, [d.orderId], { tx })
    if (!z) throw new BladStanowiska('Nieznane zamówienie')
    const zmiana = zmianaWTrakcie(przed, z, a.zebrane)
    if (a.wynik === 'SPAKOWANE' && zmiana) throw new ZamowienieZmienione(d.orderId)
    // PRACA: `z.pozycje` są już po odjęciu zgłoszonych braków (trafiły do rdzenia), więc do bilansu pozycji nie wchodzą
    const brak = new Map(z.tryb === 'PRACA' ? [] : teraz.fixes.map((f) => [`${f.orderLineId}:${f.productId}`, f.qtyBase]))
    const linie = z.pozycje.map((p) => {
      const b = brak.get(p.klucz) ?? 0
      let zeb = Number(a.zebrane?.[p.klucz] ?? 0)
      if (!Number.isInteger(zeb) || zeb < 0) throw new BladStanowiska(`${p.nazwa}: zebrane od 0 do ${p.ilosc}`)
      // „Nie spakowano” po zmianie: rejestr okna z pozycji spod blokady, zebrane najwyżej tyle, ile jest teraz do zebrania
      // nadmiar ponad `p.ilosc` bez zmiany jest niemożliwy: `zmianaWTrakcie` uznaje go za zmianę (wyżej odmowa albo przycięcie)
      if (zmiana) zeb = Math.min(zeb, Math.max(0, p.ilosc - b))
      if (zeb + b > p.ilosc) throw new BladStanowiska(`${p.nazwa}: zebrane i „na półce nie było” razem więcej niż ${p.ilosc}`)
      return { l: p.orderLineId, p: p.productId, q: p.ilosc, zebrane: zeb, brak: b }
    })
    let gabaryt: Gabaryt | null = null
    if (a.wynik === 'SPAKOWANE') {
      if (await tx.packDrill.findFirst({ where: { orderId: d.orderId, outcome: 'SPAKOWANE' }, select: { id: true } })) {
        throw new BladStanowiska(`${z.numer}: już spakowane w tym ćwiczeniu`)
      }
      if (z.przedsprzedaz) throw new BladStanowiska(`${z.numer}: czeka na towar z przedsprzedaży — odłóż koszyk („Nie spakowano”).`)
      if (z.czekaNaTowar) throw new BladStanowiska(`${z.numer}: biuro czeka na towar — odłóż koszyk („Nie spakowano”). ${GDZIE_DECYZJA_O_BRAKU}`)
      const niezebrane = linie.filter((l) => l.zebrane + l.brak < l.q)
      if (niezebrane.length) throw new BladStanowiska(`Nie wszystko zebrane (${niezebrane.length} poz.) — dozbieraj albo „Nie ma w koszyku”`)
      // ponowna wysyłka zwróconej paczki: zamówienie bez pozycji, nic się nie zbiera (paczka już jest)
      if (!z.ponownaWysylka && !linie.some((l) => l.zebrane > 0)) throw new BladStanowiska('Nic nie zebrane — to „Nie spakowano”')
      if ((przed.komentarzKlienta || z.uwagiBiura || przed.uwagiBiura) && !a.uwagiOdhaczone) throw new BladStanowiska('Najpierw odhacz komentarz klienta i uwagi biura (jeśli ich nie widzisz, zamknij okno i otwórz zamówienie jeszcze raz: uwagi doszły po otwarciu)')
      if (!isGabaryt(a.gabaryt) || !gabarytyDla(z.carrier).includes(a.gabaryt)) throw new BladStanowiska('Wybierz gabaryt paczki')
      // firma z koszykami może wymagać skanu koszyka (zamówienie zebrane do koszyka, nie z ręki)
      if (!z.koszyk && !z.ponownaWysylka && (await ustawieniaStanowiska(tx, organizationIdOf(db))).koszykWymagany) throw new BladStanowiska(`${z.numer}: zeskanuj koszyk, w którym jest to zamówienie`)
      gabaryt = a.gabaryt
    }
    await tx.packDrill.update({
      where: { id: d.id },
      data: { outcome: a.wynik, finishedAt: now, parcelSize: gabaryt, lines: linie as unknown as object },
    })
    // spakowane wychodzi z koszyka, koszyk wraca do puli (także przy pakowaniu próbnym: fizycznie jest pusty);
    // „Nie spakowano” zostawia zamówienie w koszyku, żeby skan koszyka je znowu otworzył
    if (a.wynik === 'SPAKOWANE') await zwolnijKoszykZamowienia(tx, d.orderId)
    if (a.wynik === 'SPAKOWANE' && z.tryb === 'PRACA') {
      try {
        await packOrderInTx(tx, d.orderId, { now, actorId: `user:${a.userId}` })
      } catch (e) {
        if (e instanceof PackError) throw new BladStanowiska(e.message)
        throw e
      }
    }
    // koszyk wraca: zamówienie znowu czeka na dostawę i można je zebrać od nowa; gdy nie jest w zbieraniu, zostaje
    if (a.wynik === 'NIE_SPAKOWANO' && z.tryb === 'PRACA') {
      // decyzja osoby ma pierwszeństwo: automat dokończenia ścieżki tego zamówienia sam już nie spakuje (zdjęcie celu
      // bierze blokadę zamówienia po blokadzie pakowania; status czytany już pod nią)
      await zdejmijCelSciezkiTx(tx, d.orderId, { wstrzymaj: { actorId: `user:${a.userId}`, powod: 'Nie spakowano na stanowisku', now } })
      const { status } = await tx.order.findUniqueOrThrow({ where: { id: d.orderId }, select: { status: true } })
      if (status === 'ZBIERANIE') await moveOrderInTx(tx, d.orderId, 'DO_REALIZACJI', { now, actorId: `user:${a.userId}` })
    }
    return { wynik: a.wynik }
  })
}

// ─── Raport dnia ćwiczenia i lista „Do poprawy w wFirmie” ────────────────────────────────────────────────────

export interface RaportCwiczenia {
  /** Zamówienia spakowane na sucho (różne zamówienia). */
  spakowane: number
  /** Zapisy „Nie spakowano”. */
  nieSpakowano: number
  /** Pozycje „na półce nie było” (wpisy listy „Do poprawy”) i łączna ilość. */
  brakiPozycji: number
  /** Średni czas od otwarcia okna do zapisu wyniku, ms; null = brak zakończonych. */
  sredniCzasMs: number | null
  /** Okna otwarte i niezakończone (porzucone albo w toku). */
  niezakonczone: number
}

export async function raportDnia(db: Db, now = new Date()): Promise<RaportCwiczenia> {
  organizationIdOf(db)
  const { dayStart, dayEnd } = warsawRanges(now)
  const [koncowe, fixes, otwarte] = await Promise.all([
    db.packDrill.findMany({ where: { finishedAt: { gte: dayStart, lt: dayEnd }, outcome: { not: null } }, select: { orderId: true, outcome: true, startedAt: true, finishedAt: true } }),
    db.packDrillFix.count({ where: { createdAt: { gte: dayStart, lt: dayEnd }, state: { not: 'WITHDRAWN' } } }),
    db.packDrill.count({ where: { startedAt: { gte: dayStart, lt: dayEnd }, outcome: null } }),
  ])
  const czasy = koncowe.map((d) => d.finishedAt!.getTime() - d.startedAt.getTime()).filter((ms) => ms >= 0)
  return {
    spakowane: new Set(koncowe.filter((d) => d.outcome === 'SPAKOWANE').map((d) => d.orderId)).size,
    nieSpakowano: koncowe.filter((d) => d.outcome === 'NIE_SPAKOWANO').length,
    brakiPozycji: fixes,
    sredniCzasMs: czasy.length ? Math.round(czasy.reduce((s, x) => s + x, 0) / czasy.length) : null,
    niezakonczone: otwarte,
  }
}

export interface PozycjaDoPoprawy {
  id: string
  productId: string
  tytul: string
  sku: string
  unit: 'SZT' | 'KG'
  ilosc: number
  orderId: string
  createdAt: Date
}

/** Otwarte pozycje listy „Do poprawy w wFirmie — z ćwiczenia”, najstarsze pierwsze (limit 200). */
export async function doPoprawy(db: Db): Promise<PozycjaDoPoprawy[]> {
  organizationIdOf(db)
  const rows = await db.packDrillFix.findMany({
    where: { state: 'OPEN' },
    orderBy: { createdAt: 'asc' },
    take: 200,
    include: { product: { select: { title: true, sku: true, unit: true } } },
  })
  return rows.map((r) => ({ id: r.id, productId: r.productId, tytul: r.product.title, sku: r.product.sku, unit: r.product.unit, ilosc: r.qtyBase, orderId: r.orderId, createdAt: r.createdAt }))
}

/** Biuro poprawiło stan w wFirmie: pozycja zamknięta (zostaje w historii). */
export async function zamknijDoPoprawy(db: Db, id: string, userId: string, now = new Date()): Promise<boolean> {
  organizationIdOf(db)
  if (typeof id !== 'string' || !/^[a-z0-9]{1,40}$/i.test(id)) return false
  const r = await db.packDrillFix.updateMany({ where: { id, state: 'OPEN' }, data: { state: 'CLOSED', closedAt: now, closedBy: userId } })
  return r.count === 1
}

export interface CofnietePoPoprawie {
  id: string
  productId: string
  tytul: string
  sku: string
  unit: 'SZT' | 'KG'
  ilosc: number
  orderId: string
  closedAt: Date
  withdrawnAt: Date
}

/**
 * „Cofnięte na stanowisku po poprawie”: biuro zamknęło pozycję („Poprawione w wFirmie”), a potem
 * stanowisko ją cofnęło („Jednak jest”, „Cofnij”, „Wyczyść”) — wFirma mogła zostać poprawiona niepotrzebnie.
 * Cofnięte w ostatnich 7 dniach, najnowsze pierwsze (limit 200).
 */
export async function cofnietePoPoprawie(db: Db, now = new Date()): Promise<CofnietePoPoprawie[]> {
  organizationIdOf(db)
  const od = new Date(now.getTime() - 7 * 24 * 3600 * 1000)
  const rows = await db.packDrillFix.findMany({
    // PRACA: wpis zamknięty przez system (nie przez biuro) i cofnięty „Jednak jest” to nie poprawka wFirmy;
    // `not` w SQL odcina też NULL, więc wiersze bez `closedBy` wprost
    where: { state: 'WITHDRAWN', closedAt: { not: null }, OR: [{ closedBy: null }, { closedBy: { not: ZAPIS_PRACA } }], withdrawnAt: { gte: od } },
    orderBy: { withdrawnAt: 'desc' },
    take: 200,
    include: { product: { select: { title: true, sku: true, unit: true } } },
  })
  return rows.map((r) => ({
    id: r.id,
    productId: r.productId,
    tytul: r.product.title,
    sku: r.product.sku,
    unit: r.product.unit,
    ilosc: r.qtyBase,
    orderId: r.orderId,
    closedAt: r.closedAt!,
    withdrawnAt: r.withdrawnAt!,
  }))
}
