// Pobieranie treści cyfrowej z linku z maila (strona /pobierz/[token], trasa /api/pobierz/[token]/[assetId]).
//
// Osoba bez sesji, firma nieznana: jedyne zapytanie klientem systemowym to odnalezienie wiersza DigitalDelivery po
// skrócie tokenu (unikalny indeks, jak klucze API w lib/api/klucze.ts). Dalej wszystko idzie klientem firmy z RLS,
// a odczyt w firmie powtarza warunek na skrót tokenu: równoległe „Wyślij ponownie” (nowy skrót) gasi stary link także
// w trakcie pobierania. Zły kształt, nieznany token, firma nieaktywna, unieważniony, wygasły albo wyczerpany link
// i anulowane zamówienie oraz pozycja usunięta albo w całości odrzucona dają ten sam wynik `{ ok: false }` — strona nie zdradza,
// czy token kiedykolwiek istniał.
//
// Licznik: jedno pobranie = jeden pobrany plik (albo jedno przejście na link). Rezerwacja pobrania to warunkowe
// zwiększenie licznika w samym UPDATE (`downloads < maxDownloads`, porównanie kolumn w bazie), ZANIM plik trafi do
// pamięci: równoległe żądania ponad limit odpadają bez czytania pliku. Gdy odczyt z magazynu się nie uda, rezerwacja
// jest cofana (klient nie traci pobrania przez awarię magazynu). Pierwsze udane pobranie (rezerwacja z licznika 0)
// zapisuje wpis w historii zamówienia, a chwilę ostatniego pobrania zapisujemy dopiero po udanym odczycie.
//
// Duże pliki (ponad PROG_DUZEGO_PLIKU) zajmują miejsce w procesie: najwyżej ROWNOLEGLE_DUZE naraz, od zajęcia do końca
// wysyłki odpowiedzi (trasa zwalnia miejsce po ostatnim bajcie albo po zerwaniu połączenia). Ponad limit odpowiedź
// `zajete` (trasa: 503 z Retry-After) bez rezerwacji, więc bez zużycia pobrania. Plik 40 MB (limit przy magazynie
// plików w bazie; przy S3 do 100 MB) to co najmniej tyle pamięci procesu na pobranie, więc bez limitu kilkadziesiąt
// równoległych żądań jednym linkiem zajęłoby gigabajty.
//
// Znak wodny (ustawienie firmy `cyfrowe.znakWodny`, lib/cyfrowe/znak-wodny.ts): plik, który zaczyna się nagłówkiem PDF,
// dostaje przed wysłaniem stopkę z adresem e-mail kupującego i numerem zamówienia (kopia w pamięci, oryginał w magazynie
// bez zmian). Stemplowanie zajmuje miejsce w tym samym limicie co duże pliki, także dla małego pliku (pdf-lib trzyma
// w pamięci cały dokument jako obiekty: kilkadziesiąt do kilkuset MB), a mały plik zwalnia je zaraz po stemplowaniu.
// Dodatkowo stemplowanie ma własny limit ROWNOLEGLE_STEMPLOWANIE (jedno naraz w procesie): kolejne czeka krótko
// w kolejce, a po CZEKANIE_NA_STEMPLOWANIE_MS dostaje `zajete` z cofniętą rezerwacją (bez zużycia pobrania).
// Opłacony klient zawsze dostaje plik: gdy znaku nie da się dodać (zaszyfrowany, uszkodzony, za duży), dostaje oryginał,
// a biuro jeden alert na plik (nie na pobranie). Adres e-mail żyje tylko w pamięci i w wysłanym pliku: nie w logu,
// alercie ani bazie.
//
// Limit prób z jednego adresu IP: gotowy licznik w pamięci procesu (SlidingLimiter, jak logowanie i API v1). Liczą się
// tylko próby z tokenem, którego nie ma w bazie (zły kształt, nieznany skrót, także link zastąpiony przez „Wyślij
// ponownie”), czyli głównie zgadywanie: klient, który klika swój wygasły albo wyczerpany link, nie nabija licznika.
// Po przekroczeniu limitu adres jest odcięty na okno także z dobrym linkiem (dobrego tokenu nie da się odróżnić bez
// zapytania, a limit jest po to, żeby zapytań nie było), więc sąsiad za tym samym adresem trafi na blokadę tylko
// wtedy, gdy z adresu ktoś zgaduje tokeny.
// Odpowiedź jest zawsze ta sama, więc to, czy próba się liczy, nie wychodzi na zewnątrz. Awaria bazy się nie liczy.
import type { PrismaClient } from '@prisma/client'
import { SlidingLimiter } from '../auth/limiter'
import { prismaForOrg, systemPrisma } from '../db'
import { parseProfilFirmy } from '../firma/profil'
import { czytajPlik } from '../files/magazyn'
import { emailDoZnakuWodnego } from '../klienci/wejscia'
import { numerZamowieniaKlienta } from '../poczta/wysylka'
import { alert } from '../rdzen/stan'
import type { Env } from '../sekrety'
import { ALERT_ZNAK_WODNY, kluczAlertuZnaku, POZYCJA_SPRZEDANA_SEL, pozycjaSprzedana, ustawieniaFirmy, ZDARZENIE_POBRANE } from './dostarczenia'
import { czyKsztaltTokenu, skrotTokenu } from './token'
import { poprawnyLink } from './zasoby'
import { BladZnaku, czyPdf, OPIS_POWODU, ostemplujPdf, type PowodZnaku, tekstZnaku } from './znak-wodny'

export const MSG_LINK_NIE_DZIALA = 'Link nie działa albo wygasł. Napisz do sklepu, wyślemy nowy.'

/** Kubełek „nieznany” (brak nagłówków proxy) łączy wszystkich klientów, więc nie jest blokowany (jak API v1). */
export const NIEZNANY_IP = 'nieznany'
export const NIEUDANE_NA_IP = 30
export const OKNO_NIEUDANYCH_MS = 10 * 60_000

let nieudane = new SlidingLimiter(NIEUDANE_NA_IP, OKNO_NIEUDANYCH_MS)

/** Tylko testy: liczniki od zera (nieudane próby, miejsca dużych pobrań i stemplowania). */
export function resetujLimitPobran(): void {
  nieudane = new SlidingLimiter(NIEUDANE_NA_IP, OKNO_NIEUDANYCH_MS)
  duzeWTrakcie = 0
  stemplowanieWTrakcie = 0
  czekajacyNaStemplowanie = []
}

/** Czy adres przekroczył limit nieudanych prób (bez zapisu próby). */
export function ipZablokowane(ip: string, now = Date.now()): boolean {
  return ip !== NIEZNANY_IP && nieudane.count(ip, now) >= NIEUDANE_NA_IP
}

/** Zapis nieudanej próby z adresu (zły albo nieważny link). */
export function zapiszNieudane(ip: string, now = Date.now()): void {
  if (ip !== NIEZNANY_IP) nieudane.record(ip, now)
}

export interface DepsPobrania {
  /** klient systemowy (tylko do odnalezienia wiersza po skrócie); domyślnie systemPrisma */
  sys?: () => PrismaClient
  /** klient firmy; domyślnie prismaForOrg */
  orgDb?: (organizationId: string) => PrismaClient
  now?: Date
  env?: Env
  log?: (m: string) => void
  /** odczyt pliku z magazynu; domyślnie czytajPlik (testy: atrapa z opóźnieniem albo awarią) */
  czytaj?: typeof czytajPlik
  /** próg dużego pliku w bajtach; domyślnie PROG_DUZEGO_PLIKU */
  progDuzego?: number
  /** stemplowanie PDF-a; domyślnie ostemplujPdf (testy: atrapa z opóźnieniem albo awarią) */
  stempluj?: typeof ostemplujPdf
  /** najdłuższe czekanie na miejsce stemplowania (ms); domyślnie CZEKANIE_NA_STEMPLOWANIE_MS */
  czekanieNaStemplowanie?: number
}

/**
 * Plik większy niż próg zajmuje miejsce w procesie na czas odczytu i wysyłki (limit ROWNOLEGLE_DUZE). Przy włączonym
 * znaku wodnym miejsce zajmuje każdy plik, mały na czas odczytu i stemplowania.
 */
export const PROG_DUZEGO_PLIKU = 5 * 1024 * 1024
/** Równoległe pobrania dużych plików w jednym procesie (pamięć kontenera: 3 × 40 MB w bazie, 3 × 100 MB przy S3). */
export const ROWNOLEGLE_DUZE = 3
/**
 * Równoległe stemplowania w jednym procesie. Jeden graf dokumentu pdf-lib to do ok. 400 MB (lib/cyfrowe/znak-wodny.ts),
 * więc trzy naraz z limitu pobrań zajęłyby ponad 1 GB pamięci kontenera.
 */
export const ROWNOLEGLE_STEMPLOWANIE = 1
/** Ile pobranie czeka w kolejce na miejsce stemplowania, zanim odpowie „spróbuj za chwilę” (stemplowanie trwa do kilku s). */
export const CZEKANIE_NA_STEMPLOWANIE_MS = 10_000
/** Sugerowana przerwa przed ponowieniem pobrania przy zajętym limicie (nagłówek Retry-After). */
export const PONOW_PO_S = 30

let duzeWTrakcie = 0

/** Tylko testy: ile dużych pobrań zajmuje teraz miejsce. */
export const _duzeWTrakcie = () => duzeWTrakcie

let stemplowanieWTrakcie = 0
/** Czekający na miejsce stemplowania (kolejność zgłoszeń); zwolnione miejsce przechodzi wprost do pierwszego z nich. */
let czekajacyNaStemplowanie: Array<(zwolnij: () => void) => void> = []

/** Tylko testy: ile stemplowań zajmuje teraz miejsce. */
export const _stemplowanieWTrakcie = () => stemplowanieWTrakcie

/** Jednorazowe zwolnienie miejsca stemplowania: oddaje je pierwszemu czekającemu albo zmniejsza licznik. */
function zwolnienieStemplowania(): () => void {
  let wolne = false
  return () => {
    if (wolne) return
    wolne = true
    const nastepny = czekajacyNaStemplowanie.shift()
    if (nastepny) nastepny(zwolnienieStemplowania())
    else stemplowanieWTrakcie -= 1
  }
}

/** Miejsce stemplowania: od razu albo po czekaniu w kolejce; null = nie zwolniło się w `czekajMs`. */
function zajmijStemplowanie(czekajMs: number): Promise<(() => void) | null> {
  if (stemplowanieWTrakcie < ROWNOLEGLE_STEMPLOWANIE) {
    stemplowanieWTrakcie += 1
    return Promise.resolve(zwolnienieStemplowania())
  }
  return new Promise((resolve) => {
    const odbierz = (zwolnij: () => void) => {
      clearTimeout(limit)
      resolve(zwolnij)
    }
    const limit = setTimeout(() => {
      czekajacyNaStemplowanie = czekajacyNaStemplowanie.filter((f) => f !== odbierz)
      resolve(null)
    }, czekajMs)
    czekajacyNaStemplowanie.push(odbierz)
  })
}

/** Zajmuje miejsce dla dużego pliku; null = limit zajęty. Zwolnienie jest jednorazowe (drugie wywołanie nic nie robi). */
function zajmijMiejsce(): (() => void) | null {
  if (duzeWTrakcie >= ROWNOLEGLE_DUZE) return null
  duzeWTrakcie += 1
  let wolne = false
  return () => {
    if (wolne) return
    wolne = true
    duzeWTrakcie -= 1
  }
}

const NIC = () => {}

export interface PlikNaStronie {
  id: string
  nazwa: string
  rodzaj: 'PLIK' | 'LINK'
  /** rozmiar w bajtach (PLIK) */
  rozmiar: number | null
}

/**
 * Link nie działa. `zgadywanie` = tokenu nie ma w bazie (do limitu prób z adresu; nigdy nie trafia do odpowiedzi).
 * `zajete` = limit równoległych pobrań dużych plików albo kolejka stemplowania zajęte (trasa: 503 z Retry-After,
 * pobranie nie zużyte).
 */
export type NieDziala = { ok: false; zgadywanie?: boolean; zajete?: boolean }

export type WynikSprawdzenia = { ok: true; sklep: string; kontakt: string | null; expiresAt: Date; pozostalo: number; pliki: PlikNaStronie[] } | NieDziala

/** PLIK: `zwolnij` oddaje miejsce dużego pliku; woła je trasa po wysłaniu odpowiedzi (albo po zerwaniu połączenia). */
export type WynikPobrania = { ok: true; rodzaj: 'PLIK'; bytes: Buffer; mime: string; nazwa: string; zwolnij: () => void } | { ok: true; rodzaj: 'LINK'; url: string } | NieDziala

const ASSET_ID_RE = /^[A-Za-z0-9_-]{1,64}$/
const MIME_RE = /^[A-Za-z0-9][A-Za-z0-9!#$&^_.+-]{0,63}\/[A-Za-z0-9][A-Za-z0-9!#$&^_.+-]{0,63}$/

/** Typ do nagłówka Content-Type: tylko poprawny `typ/podtyp`, inaczej bajty bez typu (nagłówek nie przyjmie śmieci). */
export const bezpiecznyTyp = (m: string | null | undefined): string => (m && MIME_RE.test(m) ? m : 'application/octet-stream')

interface Ctx {
  db: PrismaClient
  organizationId: string
  hash: string
  delivery: { id: string; orderId: string; orderLineId: string; productId: string; expiresAt: Date; maxDownloads: number; downloads: number }
}

const ZGADYWANIE: NieDziala = { ok: false, zgadywanie: true }
const NIE_DZIALA: NieDziala = { ok: false }

/** Odnalezienie i sprawdzenie linku: `ok: false` = link nie działa (powód nie wychodzi poza limit prób). */
async function kontekst(token: string, deps: DepsPobrania): Promise<{ ok: true; c: Ctx } | NieDziala> {
  if (!czyKsztaltTokenu(token)) return ZGADYWANIE
  const now = deps.now ?? new Date()
  const hash = skrotTokenu(token)
  // klient systemowy: firma linku nie jest jeszcze znana; tylko id wiersza, firma i to, czy firma jest aktywna.
  // Nazwę i ustawienia firmy czyta dalej klient firmy (RLS)
  const found = await (deps.sys ?? systemPrisma)().digitalDelivery.findUnique({
    where: { tokenHash: hash },
    select: { id: true, organizationId: true, organization: { select: { active: true } } },
  })
  if (!found) return ZGADYWANIE
  if (!found.organization.active) return NIE_DZIALA
  const db = (deps.orgDb ?? prismaForOrg)(found.organizationId)
  const d = await db.digitalDelivery.findFirst({
    where: { id: found.id, tokenHash: hash },
    select: { id: true, orderId: true, orderLineId: true, productId: true, expiresAt: true, maxDownloads: true, downloads: true, revokedAt: true, order: { select: { status: true } }, orderLine: { select: POZYCJA_SPRZEDANA_SEL } },
  })
  // pozycja usunięta albo w całości odrzucona po wysłaniu linku: towaru już nie sprzedajemy, link gaśnie jak przy anulowaniu
  if (!d || d.revokedAt || d.expiresAt <= now || d.downloads >= d.maxDownloads || d.order.status === 'ANULOWANE' || !pozycjaSprzedana(d.orderLine)) return NIE_DZIALA
  return { ok: true, c: { db, organizationId: found.organizationId, hash, delivery: d } }
}

/** Strona pobierania: czy link działa, nazwa sklepu, termin, ile pobrań zostało i lista aktywnych pozycji produktu. */
export async function sprawdzToken(token: string, deps: DepsPobrania = {}): Promise<WynikSprawdzenia> {
  const k = await kontekst(token, deps)
  if (!k.ok) return k
  const c = k.c
  const zasoby = await c.db.digitalAsset.findMany({
    where: { productId: c.delivery.productId, active: true },
    select: { id: true, fileName: true, kind: true, size: true },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
  })
  // produkt bez aktywnych pozycji (sklep usunął plik po sprzedaży): dla klienta to też „link nie działa”
  if (!zasoby.length) return NIE_DZIALA
  const org = await c.db.organization.findFirst({ where: { id: c.organizationId }, select: { name: true, settings: true } })
  const profil = parseProfilFirmy(org?.settings)
  return {
    ok: true,
    sklep: profil.nazwa || org?.name || '',
    kontakt: profil.email,
    expiresAt: c.delivery.expiresAt,
    pozostalo: c.delivery.maxDownloads - c.delivery.downloads,
    pliki: zasoby.map((z) => ({ id: z.id, nazwa: z.fileName, rodzaj: z.kind, rozmiar: z.kind === 'PLIK' ? z.size : null })),
  }
}

type Rezerwacja = 'pierwsze' | 'kolejne' | null

/**
 * Rezerwacja pobrania (warunkowo w bazie). Najpierw próba „pierwsze pobranie” (licznik 0 → 1), inaczej zwykłe +1
 * z warunkiem `downloads < maxDownloads`. Oba UPDATE-y są atomowe, więc przy równoległych pobraniach dokładnie jedno
 * trafia w „pierwsze”, a suma nie przekroczy limitu. null = limit wykorzystany albo link w międzyczasie zgasł.
 */
async function zarezerwuj(c: Ctx, now: Date): Promise<Rezerwacja> {
  const warunek = { id: c.delivery.id, tokenHash: c.hash, revokedAt: null, expiresAt: { gt: now }, orderLine: { removed: false } }
  const pierwsze = await c.db.digitalDelivery.updateMany({ where: { ...warunek, downloads: 0 }, data: { downloads: 1 } })
  if (pierwsze.count) return 'pierwsze'
  const r = await c.db.digitalDelivery.updateMany({ where: { ...warunek, downloads: { lt: c.db.digitalDelivery.fields.maxDownloads } }, data: { downloads: { increment: 1 } } })
  return r.count ? 'kolejne' : null
}

/**
 * Cofnięcie rezerwacji po nieudanym odczycie. Warunek na skrót tokenu: gdy w międzyczasie „Wyślij ponownie” dało nowy
 * link (licznik od zera), cofnięcie nie zmniejsza licznika nowego linku.
 */
async function cofnijRezerwacje(c: Ctx, log: (m: string) => void): Promise<void> {
  try {
    await c.db.digitalDelivery.updateMany({ where: { id: c.delivery.id, tokenHash: c.hash, downloads: { gt: 0 } }, data: { downloads: { decrement: 1 } } })
  } catch (e) {
    log(`[cyfrowe] cofnięcie rezerwacji pobrania nieudane: ${e instanceof Error ? e.name : 'błąd'}`)
  }
}

/**
 * Po udanym pobraniu: chwila ostatniego pobrania i (dla pierwszego pobrania) wpis w historii zamówienia. Oba są
 * informacją, nie warunkiem pobrania: błąd trafia do logu.
 */
async function potwierdzPobranie(c: Ctx, r: Exclude<Rezerwacja, null>, now: Date, nazwa: string, log: (m: string) => void): Promise<void> {
  try {
    await c.db.digitalDelivery.updateMany({ where: { id: c.delivery.id, tokenHash: c.hash }, data: { lastDownloadAt: now } })
    if (r === 'pierwsze') await c.db.orderEvent.create({ data: { orderId: c.delivery.orderId, kind: ZDARZENIE_POBRANE, actorId: 'klient:link', createdAt: now, data: { pozycja: c.delivery.orderLineId, plik: nazwa } } })
  } catch (e) {
    log(`[cyfrowe] wpis pobrania nie zapisał się: ${e instanceof Error ? e.name : 'błąd'}`)
  }
}

/**
 * Pobranie pozycji `assetId` z linku. PLIK: bajty, typ, nazwa do nagłówków i `zwolnij` (miejsce dużego pliku). LINK:
 * adres do przekierowania. Pozycja musi należeć do produktu dostarczenia i być aktywna. Każde udane wywołanie zjada
 * jedno pobranie; `zajete` i nieudany odczyt pliku nie zjadają.
 */
export async function pobierzPlik(token: string, assetId: string, deps: DepsPobrania = {}): Promise<WynikPobrania> {
  if (!ASSET_ID_RE.test(assetId)) return NIE_DZIALA
  const now = deps.now ?? new Date()
  const log = deps.log ?? ((m: string) => console.warn(m))
  const k = await kontekst(token, deps)
  if (!k.ok) return k
  const c = k.c
  const a = await c.db.digitalAsset.findFirst({ where: { id: assetId, productId: c.delivery.productId, active: true }, select: { id: true, kind: true, fileKey: true, fileName: true, mime: true, url: true, size: true } })
  if (!a) return { ok: false }
  if (a.kind === 'LINK') {
    // ta sama walidacja co przy zapisie (`dodajLink`): adres z bazy, który jej nie przechodzi (np. dopisany poza panelem,
    // z danymi logowania), nie trafia do przekierowania; dla klienta wspólna odmowa, bez zużycia pobrania
    const url = a.url ? poprawnyLink(a.url) : null
    if (!url) return { ok: false }
    const r = await zarezerwuj(c, now)
    if (!r) return { ok: false }
    await potwierdzPobranie(c, r, now, a.fileName, log)
    return { ok: true, rodzaj: 'LINK', url }
  }
  if (!a.fileKey) return { ok: false }
  // czy to PDF, wiadomo dopiero z bajtów (typ w bazie podaje sklep), więc przy włączonym znaku miejsce bierze każdy plik
  const znak = (await ustawieniaFirmy(c.db)).znakWodny
  const duzy = (a.size ?? 0) > (deps.progDuzego ?? PROG_DUZEGO_PLIKU)
  // miejsce przed rezerwacją: ponad limit klient dostaje „spróbuj za chwilę” bez zużycia pobrania
  const zwolnij = duzy || znak ? zajmijMiejsce() : NIC
  if (!zwolnij) return { ok: false, zajete: true }
  let oddane = false
  try {
    const r = await zarezerwuj(c, now)
    if (!r) return { ok: false }
    let plik: Awaited<ReturnType<typeof czytajPlik>>
    try {
      plik = await (deps.czytaj ?? czytajPlik)(c.db, { organizationId: c.organizationId, sciezka: a.fileKey }, deps.env ?? process.env)
    } catch (e) {
      await cofnijRezerwacje(c, log)
      throw e
    }
    if (!plik) {
      // wiersz bez bajtów (np. obiekt S3 zniknął): problem sklepu, klient dostaje wspólny komunikat, pobranie wraca
      log(`[cyfrowe] brak bajtów pliku w magazynie firmy ${c.organizationId}`)
      await cofnijRezerwacje(c, log)
      return { ok: false }
    }
    let bytes = plik.bytes
    if (znak && czyPdf(plik.bytes)) {
      const zwolnijStemplowanie = await zajmijStemplowanie(deps.czekanieNaStemplowanie ?? CZEKANIE_NA_STEMPLOWANIE_MS)
      if (!zwolnijStemplowanie) {
        // kolejka stemplowania pełna dłużej niż chwilę: klient ponawia, a to pobranie nie liczy się do limitu
        await cofnijRezerwacje(c, log)
        return { ok: false, zajete: true }
      }
      try {
        bytes = await oznacz(c, a, plik.bytes, deps, log)
      } finally {
        zwolnijStemplowanie()
      }
    }
    await potwierdzPobranie(c, r, now, a.fileName, log)
    oddane = true
    // mały plik trzymał miejsce tylko na czas stemplowania: dalej jest zwykłym małym plikiem (wysyłka bez limitu)
    if (!duzy) zwolnij()
    return { ok: true, rodzaj: 'PLIK', bytes, mime: bezpiecznyTyp(a.mime || plik.mime), nazwa: a.fileName, zwolnij: duzy ? zwolnij : NIC }
  } finally {
    if (!oddane) zwolnij()
  }
}

/**
 * Kopia PDF-a ze stopką (adres e-mail kupującego i numer zamówienia). Każda awaria (dane zamówienia, stemplowanie)
 * oddaje oryginał: klient zapłacił, więc plik dostaje zawsze. W logu jedna linia bez danych osobowych; plik, którego nie
 * da się oznaczyć, dostaje alert dla biura (jeden na plik).
 */
async function oznacz(c: Ctx, a: { id: string; fileName: string }, bytes: Buffer, deps: DepsPobrania, log: (m: string) => void): Promise<Buffer> {
  let tekst: string
  try {
    const numer = await numerZamowieniaKlienta(c.db, c.delivery.orderId)
    if (!numer) {
      log(`[cyfrowe] znak wodny pominięty: brak zamówienia, pozycja ${a.id} firmy ${c.organizationId}`)
      return bytes
    }
    // bez adresu (brak w danych, dane usunięte, brak klucza) stopka z samym numerem: nadal wskazuje egzemplarz
    const k = await emailDoZnakuWodnego(c.db, c.delivery.orderId, { env: deps.env ?? process.env })
    tekst = tekstZnaku({ email: k.stan === 'OK' ? k.email : null, numerZamowienia: numer })
  } catch (e) {
    log(`[cyfrowe] znak wodny pominięty: dane zamówienia niedostępne (${e instanceof Error ? e.name : 'błąd'}), pozycja ${a.id} firmy ${c.organizationId}`)
    return bytes
  }
  try {
    return await (deps.stempluj ?? ostemplujPdf)(bytes, tekst)
  } catch (e) {
    // inny błąd niż BladZnaku też oznacza plik, którego nie umiemy oznaczyć (np. nietypowa budowa dokumentu)
    const powod: PowodZnaku = e instanceof BladZnaku ? e.powod : 'uszkodzony'
    log(`[cyfrowe] znak wodny pominięty (${powod}): pozycja ${a.id} firmy ${c.organizationId}`)
    await alertZnaku(c, a, powod, log)
    return bytes
  }
}

/** Alert dla biura o pliku bez znaku (bez danych klienta); deduplikacja po pozycji, więc jeden na plik. */
async function alertZnaku(c: Ctx, a: { id: string; fileName: string }, powod: PowodZnaku, log: (m: string) => void): Promise<void> {
  try {
    // pozycję usunięto w trakcie stemplowania: usunięcie zamyka alerty pozycji, więc nowy zostałby otwarty na zawsze
    const aktywna = await c.db.digitalAsset.findFirst({ where: { id: a.id, active: true }, select: { id: true } })
    if (!aktywna) return
    const p = await c.db.product.findFirst({ where: { id: c.delivery.productId }, select: { nameAccounting: true, sku: true } })
    const produkt = p?.nameAccounting?.trim() || p?.sku || c.delivery.productId
    await alert(
      c.db,
      ALERT_ZNAK_WODNY,
      c.delivery.productId,
      `Plik „${a.fileName}” produktu „${produkt}” idzie do klientów bez znaku wodnego: ${OPIS_POWODU[powod]}. Wgraj na karcie produktu poprawioną wersję pliku (bez hasła, nieuszkodzoną, mniejszą) i usuń obecną; do tego czasu klienci pobierają oryginał.`,
      kluczAlertuZnaku(a.id),
    )
  } catch (e) {
    log(`[cyfrowe] alert o pliku bez znaku nie zapisał się: ${e instanceof Error ? e.name : 'błąd'}`)
  }
}

/**
 * Nagłówek `Content-Disposition: attachment` z bezpieczną nazwą: wersja ASCII (polskie litery bez ogonków, reszta
 * spoza ASCII jako „_”) dla starych klientów i pełna nazwa UTF-8 w `filename*` (RFC 6266 / 5987).
 */
export function naglowekZalacznika(nazwa: string): string {
  const ascii =
    nazwa
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/ł/g, 'l')
      .replace(/Ł/g, 'L')
      .replace(/[^\x20-\x7e]/g, '_')
      .replace(/["\\;]/g, '_')
      .trim() || 'plik'
  const utf = encodeURIComponent(nazwa).replace(/['()*]/g, (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`)
  return `attachment; filename="${ascii}"; filename*=UTF-8''${utf}`
}

/**
 * Nagłówki odpowiedzi z plikiem (trasa /api/pobierz/[token]/[assetId], kod 200): zawsze załącznik bez wykonania treści
 * w domenie panelu (`attachment`, `nosniff`, `sandbox`) i `Accept-Ranges: none`, bo trasa nie obsługuje zakresów:
 * każde żądanie dostaje cały plik i zjada pobranie, więc klient nie powinien dzielić pobrania na zakresy.
 */
export function naglowkiPliku(p: { mime: string; nazwa: string; rozmiar: number }): Record<string, string> {
  return {
    'Content-Type': p.mime,
    'Content-Length': String(p.rozmiar),
    'Accept-Ranges': 'none',
    'Content-Disposition': naglowekZalacznika(p.nazwa),
    'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy': "sandbox; default-src 'none'",
  }
}

export const MSG_ZAJETE = 'Trwa kilka innych pobrań. Spróbuj ponownie za chwilę: link działa, a to pobranie nie zostało policzone.'

/** Kawałek strumienia odpowiedzi (widok na bufor pliku, bez kopii). */
const KAWALEK = 1024 * 1024
/** Zapas: miejsce w limicie wraca najpóźniej po tym czasie, gdyby serwer nie zamknął ani nie przerwał strumienia. */
export const ZAPAS_ZWOLNIENIA_MS = 30 * 60_000

/** Strumień kawałków-widoków na bufor; `zwolnij` po ostatnim kawałku, po przerwaniu albo po zapasie czasu. */
export function strumienPliku(bytes: Buffer, zwolnij: () => void): ReadableStream<Uint8Array> {
  let o = 0
  const zapas = setTimeout(zwolnij, ZAPAS_ZWOLNIENIA_MS)
  zapas.unref?.()
  const koniec = () => {
    clearTimeout(zapas)
    zwolnij()
  }
  return new ReadableStream<Uint8Array>(
    {
      pull(c) {
        if (o >= bytes.length) {
          c.close()
          koniec()
          return
        }
        const n = Math.min(KAWALEK, bytes.length - o)
        c.enqueue(new Uint8Array(bytes.buffer, bytes.byteOffset + o, n))
        o += n
      },
      cancel: koniec,
    },
    { highWaterMark: 1 },
  )
}
