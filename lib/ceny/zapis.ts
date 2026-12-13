// Wysyłka cen regularnych do kanałów (docs/ceny.md, „Wysyłka cen do kanałów”). Plan liczy się z raportu „Ceny
// w kanałach” (lib/ceny/raport.ts), więc ekran, podgląd i wysyłka widzą te same liczby. Do kanału idzie wyłącznie cena
// regularna przez `PriceWriter.pushPrices` (osłona konta: limity tempa, wyłączenie po błędach); promocji nie dotykamy.
//
// Bezpieczniki (każdy osobno wystarcza, żeby nic nie wyszło):
//   - konto: aktywne, adapter z zapisem cen, prowadzi zamówienia (nie „Tylko podgląd”), instancja pozwala firmie na tryb
//     pracy, „Zapis do sklepu” i „Wysyłaj ceny z Kompletora” włączone, źródło ceny inne niż „nie ruszaj”;
//   - firma: otwarty alert o niezapisanych cenach z wFirmy albo przerwany zapis cen ostatniej strony odczytu wFirmy =
//     cała wysyłka wstrzymana (ceny z cenników mogą być stare, a wyglądać na aktualne);
//   - wiersz: tylko status „różnica”; waluta oferty znana; odczyt ofert kanału nie starszy niż limit firmy (domyślnie
//     24 h); nowa cena wyższa od trwającej ceny promocyjnej w kanale (Woo dodatkowo sprawdza świeżo przed zapisem);
//   - zmiana o więcej niż próg firmy (1–100%, domyślnie 30% ceny w kanale), obniżka poniżej dolnej granicy (domyślnie
//     50% ceny w kanale) i oferta bez ceny w kanale czekają na „Potwierdź”, ważne 7 dni i tylko dla tej kwoty;
//   - rejestr: wysłana cena nie idzie drugi raz, zanim odczyt ofert po wysyłce pokaże, że kanał jej nie ma; cena, której
//     kanał nie pokazał po kolejnych wysyłkach (domyślnie 3), przestaje wracać i daje jeden alert; cena odrzucona trwale
//     wraca najwcześniej po siatce konta albo po zmianie ceny.
// Ślad próby (cena, czas, referencja) idzie do rejestru PRZED żądaniem: przerwany przebieg kończy następny tą samą
// referencją, więc ten sam zapis w kanale (Allegro: ta sama komenda), bez duplikatu. Nowa próba = nowa referencja.
// Wynik importu cen Empiku (przyjęcie pliku to nie przyjęcie cen) czyta kolejny przebieg, bez czekania w pętli.
// Wykonanie per konto w osobnym try: błąd jednego konta nie zatrzymuje pozostałych; jeden alert na konto i przebieg.
// Bez danych klientów: numery ofert, SKU, kwoty.
import type { Channel, ChannelMode, Prisma, PrismaClient } from '@prisma/client'
import { appModeOf, organizationIdOf } from '../db'
import { createAccountAdapter, loadChannelAccounts, type ChannelAccountSettings } from '../adaptery/konta'
import { MAKS_KOMEND_CEN } from '../adaptery/allegro-zapis'
import { CENY_WYLACZONE, cenyWlaczone, hasPriceImportStatusReader, hasPriceWriter, type PriceImportStatusReader, type PriceWriteItem, type WriteOutcome } from '../adaptery/kontrakt'
import { deriveReference } from '../adaptery/rejestr'
import { executeWrite } from '../adaptery/zapis'
import { accountKey } from '../panel/dane'
import { alert } from '../rdzen/stan'
import { powodBlokady, type HostCtx } from '../kanaly/zapis-host'
import { blokadaInstancji } from '../kanaly/tryb'
import { firmaPrzechodziZBl } from '../kanaly/firma'
import { pelnyZapisCoGodz } from '../kanaly/rejestr-synchronizacji'
import { zmienUstawieniaFirmy } from '../firma/zmiana-ustawien'
import { obiekt } from '../pomocniki/json'
import { enqueue } from '../worker/kolejka'
import { raportCen, type WierszRaportu } from './raport'

export const CENY_ZAPIS_JOB = 'ceny-zapis'
export const CENY_ZAPIS_ALERT = 'CENY_ZAPIS_BLAD'

type Env = Record<string, string | undefined>

/** Klucze ustawień firmy (Organization.settings) i ich zakresy. */
export const KLUCZ_PROGU = 'progZmianyCenProc'
export const PROG_DOMYSLNY = 30
export const PROG_MIN = 1
export const PROG_MAX = 100
/** Obniżka poniżej tego procentu ceny w kanale zawsze czeka na „Potwierdź”, niezależnie od progu. */
export const KLUCZ_DOLNEJ_GRANICY = 'dolnaGranicaCenyProc'
export const DOLNA_GRANICA_DOMYSLNA = 50
export const DOLNA_GRANICA_MIN = 1
export const DOLNA_GRANICA_MAX = 99
/** Odczyt ofert kanału starszy niż tyle godzin = brak wysyłki („odczyt nieaktualny”). */
export const KLUCZ_ODCZYTU = 'odczytCenMaksGodz'
export const ODCZYT_MAKS_DOMYSLNY = 24
/** Ile razy z rzędu kanał może nie pokazać wysłanej ceny, zanim przestaje ona wracać. */
export const KLUCZ_PROB = 'maksNieprzyjetychCen'
export const PROB_DOMYSLNIE = 3
/** Potwierdzenie dużej zmiany jest ważne tyle dni. */
export const POTWIERDZENIE_DNI = 7
/** Najwięcej cen jednego konta w jednym przebiegu (reszta w następnym). */
export const MAKS_NA_KONTO = 2_000

export class ZapisCenError extends Error {}

const calkowita = (v: unknown, min: number, max: number, dom: number) => (typeof v === 'number' && Number.isInteger(v) && v >= min && v <= max ? v : dom)

export interface UstawieniaCen {
  prog: number
  dolnaGranica: number
  odczytMaksGodz: number
  maksNieprzyjetych: number
}

/** Bezpieczniki wysyłki z ustawień firmy (brak albo zła wartość = domyślna). */
export function ustawieniaCen(settings: Prisma.JsonValue | null | undefined): UstawieniaCen {
  const s = obiekt(settings)
  return {
    prog: calkowita(s[KLUCZ_PROGU], PROG_MIN, PROG_MAX, PROG_DOMYSLNY),
    dolnaGranica: calkowita(s[KLUCZ_DOLNEJ_GRANICY], DOLNA_GRANICA_MIN, DOLNA_GRANICA_MAX, DOLNA_GRANICA_DOMYSLNA),
    odczytMaksGodz: calkowita(s[KLUCZ_ODCZYTU], 1, 168, ODCZYT_MAKS_DOMYSLNY),
    maksNieprzyjetych: calkowita(s[KLUCZ_PROB], 1, 10, PROB_DOMYSLNIE),
  }
}

/** Próg z ustawień firmy (liczba całkowita 1–100; brak albo zła wartość = 30). */
export function progZmianyCen(settings: Prisma.JsonValue | null | undefined): number {
  return ustawieniaCen(settings).prog
}

/** Zmiana ceny w procentach ceny w kanale (jedno miejsce po przecinku, do ekranu); kanał bez ceny = zmiana 100%. */
export function zmianaProc(staraGr: number | null, nowaGr: number): number {
  if (staraGr === null || staraGr <= 0) return 100
  return Math.round((Math.abs(nowaGr - staraGr) / staraGr) * 1000) / 10
}

/** Czy zmiana wymaga potwierdzenia: ponad próg (porównanie na liczbach całkowitych), obniżka poniżej dolnej granicy albo kanał bez ceny. */
export function wymagaPotwierdzenia(staraGr: number | null, nowaGr: number, u: Pick<UstawieniaCen, 'prog' | 'dolnaGranica'>): string | null {
  if (staraGr === null || staraGr <= 0) return 'kanał nie podał ceny: kliknij „Potwierdź”'
  if (nowaGr * 100 < u.dolnaGranica * staraGr) return `obniżka poniżej ${u.dolnaGranica}% ceny w kanale: kliknij „Potwierdź”`
  if (Math.abs(nowaGr - staraGr) * 100 > u.prog * staraGr) return `zmiana ponad ${u.prog}%: kliknij „Potwierdź”`
  return null
}

export type Decyzja = 'WYSLIJ' | 'DO_POTWIERDZENIA' | 'POMIN'

export interface PozycjaPlanu {
  konto: string
  channel: Channel
  channelAccountId: string
  externalId: string
  sku: string
  produkt: string
  cenaKanaluGr: number | null
  nowaGr: number
  waluta: string | null
  zmianaProc: number
  decyzja: Decyzja
  /** powód pominięcia albo czekania (dla człowieka) */
  powod: string | null
  /** ponowne wysłanie tej samej ceny po odczycie, w którym kanał jej nie pokazał */
  ponowienie?: boolean
  /** cena przestała wracać (kanał kolejny raz jej nie pokazał): do alertu */
  nieprzyjeta?: boolean
  /** referencja przerwanej próby tej samej ceny (dokończenie tym samym zapisem w kanale) */
  wznowienieRef?: string
  /** licznik z rejestru (ponowienie zwiększa go o 1) */
  nieprzyjeteDotad?: number
}

export interface KontoPlanu {
  key: string
  channel: Channel
  channelAccountId: string
  nazwa: string
  /** null = konto wysyła ceny; inaczej powód, dla którego nic nie wyjdzie */
  powod: string | null
  doWyslania: number
  doPotwierdzenia: number
  pominiete: number
}

export interface PlanCen {
  /** powód wstrzymania całej wysyłki (null = można wysyłać) */
  wstrzymane: string | null
  prog: number
  konta: KontoPlanu[]
  /** pozycje kont, które wysyłają ceny (różnice); inne konta tylko z powodem */
  pozycje: PozycjaPlanu[]
  doWyslania: number
  doPotwierdzenia: number
  /** suma zmian cen do wysłania (nowa − w kanale) per waluta, w groszach */
  sumaZmianGr: Record<string, number>
  obcieto: boolean
}

export interface WpisRejestru {
  offerExternalId: string
  sentGr: number | null
  sentAt: Date | null
  failures: number
  lastError: string | null
  failedGr: number | null
  failedAt: Date | null
  confirmedGr: number | null
  confirmedAt?: Date | null
  reference?: string | null
  pendingGr?: number | null
  pendingAt?: Date | null
  unconfirmed?: number
}

export const WSTRZYMANE_ALERT = 'ceny z wFirmy nie zapisały się do cenników (otwarty alert): wysyłka cen wstrzymana do udanego odczytu'
export const WSTRZYMANE_ODCZYT = 'odczyt cen z wFirmy nie skończył się zapisem cenników: wysyłka cen wstrzymana do następnego pełnego odczytu'

/** Powód wstrzymania całej wysyłki cen firmy (null = brak). */
export async function wstrzymanieCen(db: PrismaClient): Promise<string | null> {
  const [alerty, stan] = await Promise.all([
    db.alert.count({ where: { kind: 'WFIRMA_CENY_BLAD', closedAt: null } }),
    db.wfirmaQueueState.findFirst({ select: { fullReadPricesPendingAt: true } }),
  ])
  if (alerty) return WSTRZYMANE_ALERT
  if (stan?.fullReadPricesPendingAt) return WSTRZYMANE_ODCZYT
  return null
}

/** Tryb kont (pole `statusMode`, ta sama reguła co „prowadzi zamówienia”) i bramka instancji dla firmy. */
export interface StanKontCen {
  tryby: ReadonlyMap<string, ChannelMode>
  /** tekst blokady instancji (null = instancja pozwala firmie na tryb pracy) */
  blokadaInstancji: string | null
}

export async function stanKontCen(db: PrismaClient, env: Env = process.env): Promise<StanKontCen> {
  const [rows, firmaZBl] = await Promise.all([
    db.channelConfig.findMany({ select: { channel: true, channelAccountId: true, statusMode: true } }),
    // bez pamięci podręcznej żądania (worker): ta sama reguła co `firmaPrzechodziZBlWPanelu`; nieznane = ostrożnie, jak firma z BL
    firmaPrzechodziZBl(db, { env, envFallback: appModeOf(env) === 'self-host' }).catch(() => true),
  ])
  return { tryby: new Map(rows.map((r) => [accountKey(r.channel, r.channelAccountId), r.statusMode])), blokadaInstancji: blokadaInstancji(env, firmaZBl) }
}

export const POWOD_PODGLAD = 'konto w trybie podglądu: liczymy, co byśmy wysłali, ale nic nie wychodzi'

/** Powód, dla którego konto nie wyśle cen (null = wyśle). */
export function powodKonta(acc: ChannelAccountSettings, ctx: Pick<HostCtx, 'registry'>, stan: StanKontCen): string | null {
  const why = powodBlokady(acc, 'PRACA', ctx.registry.get(acc.adapterKey)?.manifest, 'price.write')
  if (why) return why === 'ten rodzaj konta tylko czyta ze sklepu (wybierz wersję z zapisem)' ? 'ten rodzaj konta nie zapisuje cen (wybierz wersję z zapisem)' : why
  // konto w podglądzie nie wysyła niczego, także cen (ten sam tekst co na ekranie konta); instancja jak przy trybie pracy
  if (stan.tryby.get(accountKey(acc.channel, acc.channelAccountId)) !== 'PRACA') return POWOD_PODGLAD
  if (stan.blokadaInstancji) return stan.blokadaInstancji
  if (!cenyWlaczone(acc.config)) return CENY_WYLACZONE
  return null
}

const fmt = (d: Date) => d.toLocaleString('pl-PL', { timeZone: 'Europe/Warsaw', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })

export interface OpcjeDecyzji extends Pick<UstawieniaCen, 'prog' | 'dolnaGranica' | 'maksNieprzyjetych'> {
  now: Date
  siatkaMs: number
  odczytMaksMs: number
}

type WynikDecyzji = Pick<PozycjaPlanu, 'decyzja' | 'powod' | 'ponowienie' | 'nieprzyjeta' | 'wznowienieRef' | 'nieprzyjeteDotad'>

/** Decyzja dla jednego wiersza raportu (status ROZNICA) konta, które wysyła ceny. Czysta funkcja. */
export function decyzjaWiersza(
  w: Pick<WierszRaportu, 'status' | 'oczekiwanaGr' | 'cenaKanaluGr' | 'walutaKanalu' | 'promocjaGr' | 'kanalOdczytAt'>,
  wpis: WpisRejestru | null,
  o: OpcjeDecyzji,
): WynikDecyzji {
  const pomin = (powod: string, extra: Partial<WynikDecyzji> = {}): WynikDecyzji => ({ decyzja: 'POMIN', powod, ...extra })
  if (w.status !== 'ROZNICA' || w.oczekiwanaGr === null || w.oczekiwanaGr <= 0) return pomin('brak różnicy do wysłania')
  if (!w.walutaKanalu) return pomin('kanał nie podał waluty oferty: kliknij „Pobierz oferty”')
  const now = o.now.getTime()
  if (!w.kanalOdczytAt || now - w.kanalOdczytAt.getTime() > o.odczytMaksMs)
    return pomin(`odczyt nieaktualny: ostatni odczyt ofert kanału ${w.kanalOdczytAt ? fmt(w.kanalOdczytAt) : 'nigdy'} (starszy niż ${Math.round(o.odczytMaksMs / 3_600_000)} h): kliknij „Pobierz oferty”`)
  if (w.promocjaGr !== null && w.oczekiwanaGr <= w.promocjaGr) return pomin('w kanale trwa promocja z ceną równą albo wyższą od nowej ceny regularnej: nie wysłano')
  const nowa = w.oczekiwanaGr
  if (wpis && wpis.failures > 0 && wpis.failedGr === nowa && wpis.failedAt) {
    // Odrzucona cena wraca tylko po siatce konta albo po zmianie ceny; zapis konfiguracji konta jej nie wznawia.
    if (now - wpis.failedAt.getTime() < o.siatkaMs) return pomin(`kanał odrzucił tę cenę ${fmt(wpis.failedAt)}: ${wpis.lastError ?? 'błąd'}`)
  }
  const dotad = wpis?.unconfirmed ?? 0
  let ponowienie = false
  if (wpis && wpis.sentGr === nowa && wpis.sentAt) {
    // wysłana: drugi raz dopiero, gdy odczyt PO wysyłce dalej pokazuje inną cenę, i najwcześniej po siatce konta
    if (w.kanalOdczytAt.getTime() <= wpis.sentAt.getTime()) return pomin(`wysłana ${fmt(wpis.sentAt)}: kanał pokaże ją po „Pobierz oferty”`)
    if (dotad + 1 >= o.maksNieprzyjetych)
      return pomin(`kanał ${dotad + 1} razy nie pokazał wysłanej ceny (ostatnio ${fmt(wpis.sentAt)}): sprawdź ofertę w kanale; cena wróci po zmianie ceny`, { nieprzyjeta: true, nieprzyjeteDotad: dotad })
    if (now - wpis.sentAt.getTime() < o.siatkaMs) return pomin(`wysłana ${fmt(wpis.sentAt)}, kanał jej nie pokazał: ponowienie po ${fmt(new Date(wpis.sentAt.getTime() + o.siatkaMs))}`)
    ponowienie = true
  }
  const potw = wymagaPotwierdzenia(w.cenaKanaluGr, nowa, o)
  const potwierdzona = wpis?.confirmedGr === nowa && !!wpis.confirmedAt && now - wpis.confirmedAt.getTime() < POTWIERDZENIE_DNI * 86_400_000
  if (potw && !potwierdzona) return { decyzja: 'DO_POTWIERDZENIA', powod: potw }
  // przerwana próba tej samej ceny (ślad przed żądaniem, bez wyniku) w siatce konta: dokończenie tą samą referencją
  const wznowienieRef = wpis?.pendingAt && wpis.pendingGr === nowa && wpis.reference && now - wpis.pendingAt.getTime() < o.siatkaMs ? wpis.reference : undefined
  return { decyzja: 'WYSLIJ', powod: null, ...(ponowienie ? { ponowienie: true } : {}), ...(wznowienieRef ? { wznowienieRef } : {}), nieprzyjeteDotad: dotad }
}

/** Plan wysyłki cen („Podgląd wysyłki cen”): sam odczyt bazy firmy, zero żądań do kanałów. */
export async function planCen(db: PrismaClient, ctx: Pick<HostCtx, 'registry' | 'now'> & { env?: Env }): Promise<PlanCen> {
  const now = ctx.now ?? new Date()
  const [accs, org, wstrzymane, stan] = await Promise.all([
    loadChannelAccounts(db, { activeOnly: false }),
    db.organization.findFirst({ select: { settings: true } }),
    wstrzymanieCen(db),
    stanKontCen(db, ctx.env ?? process.env),
  ])
  const u = ustawieniaCen(org?.settings ?? null)
  const raport = await raportCen(db, { tylkoRoznice: true })
  const regulaOf = new Map(raport.konta.map((k) => [k.key, k]))
  const konta: KontoPlanu[] = []
  const pozycje: PozycjaPlanu[] = []
  const sumaZmianGr: Record<string, number> = {}
  for (const acc of accs.filter((a) => a.channel !== 'RECZNE' && a.channel !== 'BL_INNE')) {
    const key = accountKey(acc.channel, acc.channelAccountId)
    const r = regulaOf.get(key)
    const kp: KontoPlanu = { key, channel: acc.channel, channelAccountId: acc.channelAccountId, nazwa: acc.name, powod: powodKonta(acc, ctx, stan), doWyslania: 0, doPotwierdzenia: 0, pominiete: 0 }
    if (!kp.powod && (!r || r.regula.tryb === 'NIE_RUSZAJ')) kp.powod = 'źródło ceny konta: „nie ruszaj” (kanał ma własne ceny)'
    konta.push(kp)
    if (kp.powod) continue
    const wiersze = raport.wiersze.filter((w) => w.konto === key)
    if (!wiersze.length) continue
    const rejestr = await db.channelPriceSync.findMany({
      where: { channel: acc.channel, channelAccountId: acc.channelAccountId, offerExternalId: { in: wiersze.map((w) => w.externalId) } },
      select: { offerExternalId: true, sentGr: true, sentAt: true, failures: true, lastError: true, failedGr: true, failedAt: true, confirmedGr: true, confirmedAt: true, reference: true, pendingGr: true, pendingAt: true, unconfirmed: true },
    })
    const wpisOf = new Map(rejestr.map((x) => [x.offerExternalId, x]))
    const siatkaMs = pelnyZapisCoGodz(acc.config) * 3_600_000
    // Allegro: każda różna cena to osobna komenda i osobne żądania; najwyżej MAKS_KOMEND_CEN różnych cen na przebieg
    const komendyAllegro = new Set<string>()
    for (const w of wiersze) {
      const d = decyzjaWiersza(w, wpisOf.get(w.externalId) ?? null, { ...u, now, siatkaMs, odczytMaksMs: u.odczytMaksGodz * 3_600_000 })
      const nowaGr = w.oczekiwanaGr ?? 0
      const baza = { konto: key, channel: acc.channel, channelAccountId: acc.channelAccountId, externalId: w.externalId, sku: w.sku, produkt: w.produkt, cenaKanaluGr: w.cenaKanaluGr, nowaGr, waluta: w.walutaKanalu, zmianaProc: zmianaProc(w.cenaKanaluGr, nowaGr) }
      if (d.decyzja === 'WYSLIJ') {
        const grupa = `${w.walutaKanalu}|${nowaGr}`
        const ponadAllegro = acc.channel === 'ALLEGRO' && !komendyAllegro.has(grupa) && komendyAllegro.size >= MAKS_KOMEND_CEN
        if (kp.doWyslania >= MAKS_NA_KONTO || ponadAllegro) {
          kp.pominiete++
          pozycje.push({ ...baza, decyzja: 'POMIN', powod: ponadAllegro ? `ponad ${MAKS_KOMEND_CEN} różnych cen w jednym przebiegu: pójdzie w następnym` : `ponad ${MAKS_NA_KONTO} cen na konto w jednym przebiegu: pójdzie w następnym` })
          continue
        }
        if (acc.channel === 'ALLEGRO') komendyAllegro.add(grupa)
        kp.doWyslania++
        const waluta = w.walutaKanalu!
        sumaZmianGr[waluta] = (sumaZmianGr[waluta] ?? 0) + (nowaGr - (w.cenaKanaluGr ?? 0))
      } else if (d.decyzja === 'DO_POTWIERDZENIA') kp.doPotwierdzenia++
      else kp.pominiete++
      pozycje.push({ ...baza, ...d })
    }
  }
  return {
    wstrzymane,
    prog: u.prog,
    konta,
    pozycje,
    doWyslania: konta.reduce((a, k) => a + k.doWyslania, 0),
    doPotwierdzenia: konta.reduce((a, k) => a + k.doPotwierdzenia, 0),
    sumaZmianGr,
    obcieto: raport.obcieto,
  }
}

export interface WynikKonta {
  key: string
  wyslane: number
  przyjete: number
  odrzucone: number
  /** błąd całego konta (konfiguracja, wyjątek) albo odłożenie przez osłonę */
  blad?: string
}

export interface WynikWysylki {
  wstrzymane: string | null
  konta: WynikKonta[]
}

const opcjeAdaptera = (ctx: HostCtx) => ({ ...(ctx.fetch ? { fetch: ctx.fetch } : {}), ...(ctx.http ? { http: ctx.http } : {}), ...(ctx.now ? { now: () => ctx.now!, oslona: { now: () => ctx.now! } } : {}) })

/**
 * Jeden przebieg wysyłki cen (zadanie workera albo „Wyślij ceny teraz”). Bez kont z wyłącznikiem albo przy
 * wstrzymaniu: zero żądań do kanałów. Wynik per konto; błąd konta zapisany w rejestrze i jednym alercie.
 */
export async function wyslijCeny(db: PrismaClient, ctx: HostCtx): Promise<WynikWysylki> {
  const now = ctx.now ?? new Date()
  const env = ctx.secrets.env ?? process.env
  const accs = await loadChannelAccounts(db, { activeOnly: false })
  const stan = await stanKontCen(db, env)
  // tanie wyjście: żadne konto nie wysyła cen = nic nie liczymy i nic nie wysyłamy
  const wysylajace = accs.filter((a) => powodKonta(a, ctx, stan) === null)
  if (!wysylajace.length) return { wstrzymane: null, konta: [] }
  // wynik importów cen z poprzednich przebiegów (Empik): sam odczyt, przed planem, żeby plan widział odrzucone ceny
  for (const acc of wysylajace) await sprawdzImportyCen(db, ctx, acc, now)
  const plan = await planCen(db, { ...ctx, now, env })
  if (plan.wstrzymane) return { wstrzymane: plan.wstrzymane, konta: [] }
  const organizationId = organizationIdOf(db)
  const wyniki: WynikKonta[] = []
  for (const kp of plan.konta) {
    if (kp.powod) continue
    const mojePozycje = plan.pozycje.filter((p) => p.konto === kp.key)
    await alertNieprzyjetych(db, kp, mojePozycje.filter((p) => p.nieprzyjeta), now)
    if (!kp.doWyslania) continue
    const wysylane = mojePozycje.filter((p) => p.decyzja === 'WYSLIJ')
    // grupy: dokończenie każdej przerwanej próby jej referencją (ten sam zapis w kanale), potem reszta nową referencją;
    // nadmiar referencji ponad limit grup czeka na następny przebieg (ślad zostaje, nic nie jest porzucone)
    const poRef = new Map<string, PozycjaPlanu[]>()
    for (const p of wysylane) if (p.wznowienieRef) poRef.set(p.wznowienieRef, [...(poRef.get(p.wznowienieRef) ?? []), p])
    const grupy: { pozycje: PozycjaPlanu[]; reference: string | null }[] = [...poRef].sort(([a], [b]) => a.localeCompare(b)).slice(0, MAKS_GRUP_NA_KONTO - 1).map(([reference, pozycje]) => ({ pozycje, reference }))
    const reszta = wysylane.filter((p) => !p.wznowienieRef)
    if (reszta.length) grupy.push({ pozycje: reszta, reference: null })
    const wynik: WynikKonta = { key: kp.key, wyslane: 0, przyjete: 0, odrzucone: 0 }
    for (const g of grupy) {
      const items: PriceWriteItem[] = g.pozycje.map((p) => ({ offerExternalId: p.externalId, priceGrossGr: p.nowaGr, currency: p.waluta! }))
      // nowa próba = nowa referencja (czas próby w kluczu): ta sama cena wysłana po siatce to nowa komenda w kanale
      const reference = g.reference ?? deriveReference([organizationId, kp.channel, kp.channelAccountId, 'ceny', now.toISOString(), ...items.map((i) => `${i.offerExternalId}=${i.priceGrossGr}${i.currency}`).sort()])
      if (!(await wyslijGrupe(db, ctx, env, kp, g.pozycje, items, reference, now, wynik))) break
    }
    wyniki.push(wynik)
  }
  return { wstrzymane: null, konta: wyniki }
}

/** Najwyżej tyle żądań zapisu cen na konto w jednym przebiegu (dokończenia przerwanych prób + reszta). */
export const MAKS_GRUP_NA_KONTO = 5

/** Jedna grupa pozycji jedną referencją; false = konto zatrzymane (wyłącznik zgaszony w trakcie), dalszych grup nie ma. */
async function wyslijGrupe(db: PrismaClient, ctx: HostCtx, env: Env, kp: KontoPlanu, pozycje: PozycjaPlanu[], items: PriceWriteItem[], reference: string, now: Date, wynik: WynikKonta): Promise<boolean> {
  try {
    // konto czytane jeszcze raz tuż przed wysyłką: wyłącznik zgaszony w trakcie przebiegu zatrzymuje to konto
    const acc = (await loadChannelAccounts(db, { activeOnly: false })).find((a) => a.channel === kp.channel && a.channelAccountId === kp.channelAccountId)
    const teraz = acc ? powodKonta(acc, ctx, await stanKontCen(db, env)) : 'brak konta'
    if (!acc || teraz) {
      wynik.blad = teraz ?? 'brak konta'
      return false
    }
    wynik.wyslane += items.length
    const a = await createAccountAdapter(db, ctx.registry, acc, ctx.secrets, opcjeAdaptera(ctx))
    if (!hasPriceWriter(a)) throw new ZapisCenError('adapter konta nie zapisuje cen')
    await zapiszSlad(db, kp, pozycje, reference, now)
    const out = await executeWrite(a, reference, () => a.pushPrices(items, reference))
    const r = await zapiszWynik(db, kp, pozycje, out, reference, now)
    wynik.przyjete += r.przyjete
    wynik.odrzucone += r.odrzucone
    if (out.kind !== 'OK' && (out.odlozone || !out.failedItems)) wynik.blad = out.message
    if (r.odrzucone || (out.kind !== 'OK' && !out.odlozone)) await alertKonta(db, kp, reference, out.kind === 'OK' ? null : out.message, r)
  } catch (e) {
    const message = (e instanceof Error ? e.message : String(e)).slice(0, 300)
    wynik.blad = message
    try {
      await zapiszBladKonta(db, kp, items, message)
      await alertKonta(db, kp, reference, message, { przyjete: 0, odrzucone: items.length })
    } catch (e2) {
      console.error(`[${CENY_ZAPIS_JOB}] ${kp.key}: zapis błędu: ${(e2 instanceof Error ? e2.message : String(e2)).slice(0, 300)}`)
    }
  }
  return true
}

const kluczWpisu = (organizationId: string, kp: Pick<KontoPlanu, 'channel' | 'channelAccountId'>, offerExternalId: string) => ({
  organizationId_channel_channelAccountId_offerExternalId: { organizationId, channel: kp.channel, channelAccountId: kp.channelAccountId, offerExternalId },
})

/**
 * Ślad próby PRZED żądaniem: cena, czas i referencja próby przy każdej pozycji, w jednej transakcji. Bez śladu nie ma
 * żądania (błąd zapisu = wyjątek konta). Dokończenie przerwanej próby zostawia pierwotny czas śladu.
 */
async function zapiszSlad(db: PrismaClient, kp: KontoPlanu, pozycje: PozycjaPlanu[], reference: string, now: Date): Promise<void> {
  const organizationId = organizationIdOf(db)
  await db.$transaction(
    pozycje.map((p) => {
      const base = { channel: kp.channel, channelAccountId: kp.channelAccountId, offerExternalId: p.externalId }
      const data = p.wznowienieRef ? { reference } : { pendingGr: p.nowaGr, pendingAt: now, reference }
      return db.channelPriceSync.upsert({ where: kluczWpisu(organizationId, kp, p.externalId), create: { ...base, pendingGr: p.nowaGr, pendingAt: now, reference }, update: data })
    }),
  )
}

/**
 * Wynik per pozycja do rejestru: OK = cena wysłana (ślad zdjęty, identyfikator zapisu w kanale zapisany); trwały błąd =
 * licznik i cena błędu (ślad zdjęty); błąd przejściowy albo niejasny = ślad zostaje, następny przebieg dokończy tę
 * samą próbę tą samą referencją.
 */
async function zapiszWynik(db: PrismaClient, kp: KontoPlanu, pozycje: PozycjaPlanu[], out: WriteOutcome, reference: string, now: Date): Promise<{ przyjete: number; odrzucone: number; przyklady: string[] }> {
  // odłożone przez osłonę (limit tempa, konto wyłączone po błędach): nic nie wyszło, ślad zostaje do dokończenia
  if (out.kind !== 'OK' && out.odlozone) return { przyjete: 0, odrzucone: 0, przyklady: [] }
  const failed = out.kind === 'OK' ? new Map() : out.failedItems ? new Map(out.failedItems.map((f) => [f.offerExternalId, f])) : null
  const organizationId = organizationIdOf(db)
  const rej = db.channelPriceSync
  let przyjete = 0
  let odrzucone = 0
  const przyklady: string[] = []
  for (const p of pozycje) {
    const f = failed === null ? { kind: out.kind, message: out.kind === 'OK' ? '' : out.message } : failed.get(p.externalId)
    const where = kluczWpisu(organizationId, kp, p.externalId)
    const base = { channel: kp.channel, channelAccountId: kp.channelAccountId, offerExternalId: p.externalId }
    const externalRef = out.refPozycji?.[p.externalId] ?? out.externalRef ?? null
    try {
      if (!f) {
        przyjete++
        const data = {
          sentGr: p.nowaGr,
          currency: p.waluta,
          sentAt: now,
          reference,
          externalRef,
          importCheckedAt: null,
          failures: 0,
          lastError: null,
          failedGr: null,
          failedAt: null,
          pendingGr: null,
          pendingAt: null,
          // ponowienie po odczycie bez tej ceny = kolejna nieprzyjęta wysyłka; nowa cena zaczyna licznik od zera
          unconfirmed: p.ponowienie ? (p.nieprzyjeteDotad ?? 0) + 1 : 0,
        }
        await rej.upsert({ where, create: { ...base, ...data }, update: data })
        continue
      }
      odrzucone++
      if (przyklady.length < 10) przyklady.push(`${p.externalId}: ${f.message}`.slice(0, 200))
      const lastError = String(f.message).slice(0, 500)
      if (f.kind === 'TRWALY') {
        const data = { lastError, failedGr: p.nowaGr, failedAt: now, reference, externalRef, pendingGr: null, pendingAt: null }
        await rej.upsert({ where, create: { ...base, failures: 1, ...data }, update: { failures: { increment: 1 }, ...data } })
      } else {
        await rej.upsert({ where, create: { ...base, lastError, reference }, update: { lastError, ...(externalRef ? { externalRef } : {}) } })
      }
    } catch (e) {
      console.error(`[${CENY_ZAPIS_JOB}] ${kp.key}/${p.externalId}: rejestr: ${(e instanceof Error ? e.message : String(e)).slice(0, 200)}`)
    }
  }
  return { przyjete, odrzucone, przyklady }
}

/** Wyjątek konta (konfiguracja, sieć): błąd przy pozycjach bez licznika trwałych błędów, następny przebieg ponowi. */
async function zapiszBladKonta(db: PrismaClient, kp: KontoPlanu, items: PriceWriteItem[], message: string): Promise<void> {
  const organizationId = organizationIdOf(db)
  const rej = db.channelPriceSync
  for (const it of items) {
    const base = { channel: kp.channel, channelAccountId: kp.channelAccountId, offerExternalId: it.offerExternalId }
    await rej.upsert({ where: kluczWpisu(organizationId, kp, it.offerExternalId), create: { ...base, lastError: message }, update: { lastError: message } })
  }
}

/** Jeden alert na konto i przebieg (klucz z referencji: ta sama paczka w kolejnym przebiegu nie dubluje alertu). */
async function alertKonta(db: PrismaClient, kp: KontoPlanu, reference: string, message: string | null, r: { przyjete: number; odrzucone: number; przyklady?: string[] }): Promise<void> {
  const tresc = [`Konto ${kp.nazwa}: kanał nie przyjął ${r.odrzucone} z ${r.przyjete + r.odrzucone} cen wysłanych z Kompletora.`, message ? `Błąd: ${message}.` : '', r.przyklady?.length ? `Oferty: ${r.przyklady.join('; ')}.` : '', 'Szczegóły: Produkty → Ceny w kanałach → „Podgląd wysyłki cen”.']
  await alert(db, CENY_ZAPIS_ALERT, kp.key, tresc.filter(Boolean).join(' ').slice(0, 2000), `ceny-zapis:${kp.key}:${reference}`)
}

/**
 * Jeden alert na konto i przebieg z listą ofert, których cena przestała wracać (kanał kolejny raz jej nie pokazał). Klucz
 * ze skrótem posortowanej listy: ten sam zestaw = cisza, zmieniony zestaw = nowy alert, a poprzedni otwarty alert konta
 * (stara lista) zamknięty; konto bez takich ofert zamyka swój alert (wzorzec jak przy fakturach bez pary).
 */
async function alertNieprzyjetych(db: PrismaClient, kp: KontoPlanu, pozycje: PozycjaPlanu[], now: Date): Promise<void> {
  try {
    const prefiks = `ceny-nieprzyjete:${kp.key}:`
    const ids = pozycje.map((p) => `${p.externalId}=${p.nowaGr}`).sort()
    const klucz = ids.length ? `${prefiks}${deriveReference(ids)}`.slice(0, 190) : null
    await db.alert.updateMany({ where: { kind: CENY_ZAPIS_ALERT, closedAt: null, dedupeKey: { startsWith: prefiks, ...(klucz ? { not: klucz } : {}) } }, data: { closedAt: now, dedupeKey: null } })
    if (!klucz) return
    const posortowane = [...pozycje].sort((a, b) => a.externalId.localeCompare(b.externalId))
    const lista = posortowane.slice(0, 20).map((p) => p.externalId).join(', ')
    const tresc = `Konto ${kp.nazwa}: kanał kilka razy nie pokazał cen wysłanych z Kompletora (${pozycje.length} ofert: ${lista}${pozycje.length > 20 ? ', …' : ''}). Kompletor przestał je wysyłać; sprawdź oferty w kanale. Cena wróci po zmianie ceny. Szczegóły: Produkty → Ceny w kanałach → „Podgląd wysyłki cen”.`
    await alert(db, CENY_ZAPIS_ALERT, kp.key, tresc.slice(0, 2000), klucz)
  } catch (e) {
    console.error(`[${CENY_ZAPIS_JOB}] ${kp.key}: alert cen nieprzyjętych: ${(e instanceof Error ? e.message : String(e)).slice(0, 200)}`)
  }
}

/** `PRI01:<import>#<linia pliku>#<offer-sku>` z rejestru → części (null = to nie identyfikator importu cen). */
export function czesciRefImportu(externalRef: string | null): { importRef: string; linia: number | null; sku: string | null } | null {
  const m = externalRef ? /^(PRI01:[A-Za-z0-9_-]{1,64})(?:#(\d+)(?:#(.*))?)?$/.exec(externalRef) : null
  return m ? { importRef: m[1]!, linia: m[2] ? Number(m[2]) : null, sku: m[3] ?? null } : null
}

/** Import cen w toku dłużej niż tyle od wysłania przestaje czekać: jego oferty są niepotwierdzone. */
export const IMPORT_CEN_MAKS_MS = 6 * 3_600_000
/** Najwyżej tyle importów cen konta odczytywanych w jednym przebiegu (od najstarszego). */
export const IMPORTY_CEN_NA_PRZEBIEG = 5

/**
 * Wynik importów cen z poprzednich przebiegów (Empik PRI02/PRI03): nieodczytane importy konta od najstarszego, najwyżej
 * `IMPORTY_CEN_NA_PRZEBIEG`. Import w toku czeka, ale nie blokuje późniejszych; w toku dłużej niż `IMPORT_CEN_MAKS_MS`
 * = oferty niepotwierdzone (zwykły licznik prób po odczycie ofert). Odrzucone wiersze = trwały błąd przy ofercie i jeden
 * alert na import; import odrzucony w całości = wszystkie jego oferty. Błąd odczytu = ten import w następnym przebiegu.
 */
export async function sprawdzImportyCen(db: PrismaClient, ctx: HostCtx, acc: ChannelAccountSettings, now: Date): Promise<void> {
  const key = accountKey(acc.channel, acc.channelAccountId)
  try {
    const czekajace = await db.channelPriceSync.findMany({
      where: { channel: acc.channel, channelAccountId: acc.channelAccountId, externalRef: { startsWith: 'PRI01:' }, importCheckedAt: null, sentAt: { not: null } },
      select: { offerExternalId: true, externalRef: true, sentGr: true, sentAt: true },
      orderBy: { sentAt: 'asc' },
      take: 5_000,
    })
    const importy = [...new Set(czekajace.map((w) => czesciRefImportu(w.externalRef)?.importRef).filter((r): r is string => !!r))].slice(0, IMPORTY_CEN_NA_PRZEBIEG)
    if (!importy.length) return
    const a = await createAccountAdapter(db, ctx.registry, acc, ctx.secrets, opcjeAdaptera(ctx))
    if (!hasPriceImportStatusReader(a)) return
    for (const importRef of importy) {
      try {
        await odczytajImportCen(db, a, acc, key, importRef, czekajace.filter((w) => czesciRefImportu(w.externalRef)?.importRef === importRef), now)
      } catch (e) {
        console.error(`[${CENY_ZAPIS_JOB}] ${key}: wynik importu cen ${importRef}: ${(e instanceof Error ? e.message : String(e)).slice(0, 300)}`)
      }
    }
  } catch (e) {
    console.error(`[${CENY_ZAPIS_JOB}] ${key}: wynik importu cen: ${(e instanceof Error ? e.message : String(e)).slice(0, 300)}`)
  }
}

async function odczytajImportCen(
  db: PrismaClient,
  a: PriceImportStatusReader,
  acc: ChannelAccountSettings,
  key: string,
  importRef: string,
  wpisy: { offerExternalId: string; externalRef: string | null; sentGr: number | null; sentAt: Date | null }[],
  now: Date,
): Promise<void> {
  let st = await a.getPriceImportStatus(importRef)
  if (st.state === 'W_TOKU') {
    const wyslany = Math.min(...wpisy.map((w) => w.sentAt?.getTime() ?? now.getTime()))
    if (now.getTime() - wyslany <= IMPORT_CEN_MAKS_MS) return
    st = { state: 'NIEDOSTEPNY', message: `Empik nie zakończył importu cen w ${Math.round(IMPORT_CEN_MAKS_MS / 3_600_000)} h` }
  }
  const organizationId = organizationIdOf(db)
  const odrzuc = async (w: (typeof wpisy)[number], powod: string) =>
    db.channelPriceSync.update({
      where: kluczWpisu(organizationId, acc, w.offerExternalId),
      data: { failures: { increment: 1 }, lastError: powod.slice(0, 500), failedGr: w.sentGr, failedAt: now, sentGr: null, sentAt: null, importCheckedAt: now },
    })
  const odrzucone: string[] = []
  for (const w of wpisy) {
    const c = czesciRefImportu(w.externalRef)
    let powod: string | null = null
    if (st.state === 'NIEUDANE') powod = `Empik odrzucił import cen: ${st.message}`
    else if (st.state === 'GOTOWE') {
      const p = (c?.linia != null ? st.linie.get(c.linia) : undefined) ?? (c?.sku ? st.kody.get(c.sku) : undefined)
      if (p !== undefined) powod = `Empik odrzucił cenę w imporcie: ${p}`
    }
    if (powod) {
      odrzucone.push(w.offerExternalId)
      await odrzuc(w, powod)
    } else {
      const uwaga = st.state === 'NIEDOSTEPNY' ? `wynik importu cen niedostępny (${st.message}): kanał pokaże cenę po „Pobierz oferty”` : st.state === 'GOTOWE' && st.raportNiedostepny && st.odrzucone ? 'Empik odrzucił część wierszy importu, raport błędów niedostępny: kanał pokaże cenę po „Pobierz oferty”' : null
      await db.channelPriceSync.update({ where: kluczWpisu(organizationId, acc, w.offerExternalId), data: { importCheckedAt: now, ...(uwaga ? { lastError: uwaga } : {}) } })
    }
  }
  if (odrzucone.length) {
    const tresc = `Konto ${acc.name}: Empik odrzucił ${odrzucone.length} cen z importu wysłanego z Kompletora (oferty: ${odrzucone.slice(0, 20).join(', ')}${odrzucone.length > 20 ? ', …' : ''}). Szczegóły: Produkty → Ceny w kanałach → „Podgląd wysyłki cen”.`
    await alert(db, CENY_ZAPIS_ALERT, key, tresc.slice(0, 2000), `ceny-import:${key}:${importRef}`)
  }
}

/**
 * „Potwierdź” przy zmianie ponad próg: zgoda na wysłanie dokładnie tej kwoty tej oferty (ważna 7 dni). Kwota
 * z formularza musi być równa nowej cenie z bieżącego planu (cena zmieniła się od podglądu = odmowa).
 */
export async function potwierdzZmiane(db: PrismaClient, ctx: Pick<HostCtx, 'registry' | 'now'> & { env?: Env }, p: { konto: string; externalId: string; nowaGr: number }, actorId: string): Promise<void> {
  if (!Number.isSafeInteger(p.nowaGr) || p.nowaGr <= 0) throw new ZapisCenError('Zła kwota do potwierdzenia.')
  const plan = await planCen(db, ctx)
  const poz = plan.pozycje.find((x) => x.konto === p.konto && x.externalId === p.externalId)
  if (!poz || poz.decyzja !== 'DO_POTWIERDZENIA') throw new ZapisCenError('Ta oferta nie czeka już na potwierdzenie. Odśwież podgląd.')
  if (poz.nowaGr !== p.nowaGr) throw new ZapisCenError('Nowa cena zmieniła się od podglądu. Sprawdź ją jeszcze raz.')
  const now = ctx.now ?? new Date()
  const data = { confirmedGr: p.nowaGr, confirmedBy: actorId, confirmedAt: now }
  await db.channelPriceSync.upsert({ where: kluczWpisu(organizationIdOf(db), poz, p.externalId), create: { channel: poz.channel, channelAccountId: poz.channelAccountId, offerExternalId: p.externalId, ...data }, update: data })
  await db.auditLog.create({ data: { entity: 'ChannelPriceSync', entityId: `${p.konto}:${p.externalId}`, actorId, before: { cenaKanaluGr: poz.cenaKanaluGr }, after: { confirmedGr: p.nowaGr } } })
}

/** Próg zmiany ceny i dolna granica obniżki (Produkty → Ceny w kanałach). Pusta dolna granica = bez zmiany. */
export async function ustawProgZmianyCen(db: PrismaClient, wartosc: unknown, actorId: string, dolna?: unknown): Promise<void> {
  const liczba = (v: unknown) => Number(String(v ?? '').trim().replace(',', '.'))
  const n = liczba(wartosc)
  if (!Number.isInteger(n) || n < PROG_MIN || n > PROG_MAX) throw new ZapisCenError(`Próg podaj jako liczbę całkowitą od ${PROG_MIN} do ${PROG_MAX} (procent).`)
  const dolnaTekst = String(dolna ?? '').trim()
  const g = dolnaTekst === '' ? null : liczba(dolnaTekst)
  if (g !== null && (!Number.isInteger(g) || g < DOLNA_GRANICA_MIN || g > DOLNA_GRANICA_MAX)) throw new ZapisCenError(`Dolną granicę podaj jako liczbę całkowitą od ${DOLNA_GRANICA_MIN} do ${DOLNA_GRANICA_MAX} (procent ceny w kanale).`)
  const organizationId = organizationIdOf(db)
  let przed: UstawieniaCen | null = null
  await db.$transaction(async (tx) =>
    zmienUstawieniaFirmy(tx, organizationId, (s) => {
      przed = ustawieniaCen(s as Prisma.JsonValue)
      return { ...s, [KLUCZ_PROGU]: n, ...(g !== null ? { [KLUCZ_DOLNEJ_GRANICY]: g } : {}) }
    }),
  )
  const p = przed as UstawieniaCen | null
  await db.auditLog.create({ data: { entity: 'Organization', entityId: `${organizationId}:${KLUCZ_PROGU}`, actorId, before: { prog: p?.prog ?? null, dolnaGranica: p?.dolnaGranica ?? null }, after: { prog: n, dolnaGranica: g ?? p?.dolnaGranica ?? null } } })
}

/** Zlecenie przebiegu wysyłki cen (worker; to samo zlecenie czekające = nic nie dokładamy). */
export async function zlecWysylkeCen(db: PrismaClient): Promise<void> {
  await enqueue(db, CENY_ZAPIS_JOB, null, { dedupeKey: CENY_ZAPIS_JOB, maxAttempts: 1 })
}

/** Czy firma ma choć jedno konto z wyłącznikiem cen (tanie sprawdzenie przed zleceniem z automatu). */
export async function firmaWysylaCeny(db: PrismaClient): Promise<boolean> {
  return (await db.channelConfig.count({ where: { active: true, config: { path: ['cenyWlaczone'], equals: true } } })) > 0
}
