// Link do płatności online (PayU) z karty zamówienia: klient dopłaca brakującą kwotę pod stałym adresem /zaplac/<token>,
// a wpłata sama zapisuje się na zamówieniu.
//
// Cykl: `utworzLink` (karta; nowy link anuluje poprzedni, najwyżej jeden aktywny na zamówienie) → klient otwiera
// stronę (`stronaLinku`) i klika „Zapłać przez PayU” (`rozpocznijPlatnosc`: nowa próba = nowe zamówienie w PayU,
// przekierowanie) → PayU wysyła powiadomienie (`obsluzPowiadomieniePayu`): podpis drugim kluczem firmy wskazanej przez
// `extOrderId` próby, potwierdzenie statusu i kwoty odczytem z PayU → `rozliczWplate` w jednej transakcji z blokadą
// zamówienia: wpis OrderPayment (WPLATA przy nieopłaconym, DOPLATA przy opłaconym, metoda „PayU”, `system:payu`),
// zdarzenie w historii, link OPŁACONY, a gdy wpłaty pokrywają kwotę zamówienia, opłacenie jak „Oznacz jako opłacone”
// (rezerwacja, automaty). Idempotencja: próba rozlicza się raz (`settledAt` pod blokadą zamówienia), więc powtórzone
// i równoległe powiadomienia dają jeden wpis.
//
// Pieniądze, które przyszły, zawsze się zapisują: wpłata z linku anulowanego, po terminie albo już opłaconego (druga
// karta przeglądarki) to wpis i alert do sprawdzenia, nie odrzucenie. Wpłata do anulowanego zamówienia: wpis i alert
// „płatność po anulowaniu” (zwrot albo przywrócenie przez obsługę), bez zmiany statusu. Niezgodna kwota albo waluta
// (powiadomienie, odczyt z PayU i link muszą się zgadzać) = bez wpisu, alert do wyjaśnienia.
//
// Token linku: 32 losowe bajty (base64url). Do wyszukania tylko skrót SHA-256, a do ponownego pokazania na karcie
// i w mailu szyfrogram kluczem głównym sekretów (AAD = firma + skrót), czyszczony, gdy link przestaje być aktywny.
// Strona publiczna nie pokazuje danych osobowych klienta: sprzedawca, numer zamówienia, tytuł, kwota.
//
// Limity prób (pamięć procesu, SlidingLimiter jak logowanie i pobieranie plików): nieudane wejścia z adresu IP
// (token, którego nie ma w bazie) oraz rozpoczęcia płatności na token i na adres.
import { randomBytes } from 'node:crypto'
import { Prisma, type Order, type PaymentLinkReason, type PaymentLinkStatus, type PrismaClient } from '@prisma/client'
import { tokenHash } from '../auth/sesje'
import { SlidingLimiter } from '../auth/limiter'
import { organizationIdOf, prismaForOrg, systemPrisma } from '../db'
import { parseProfilFirmy } from '../firma/profil'
import { stanZWiersza } from '../hosting/konto'
import { bramkaKarty } from '../karta/bramka'
import { AUDIT_PLATNOSC, rozliczenie } from '../karta/platnosci'
import { money } from '../panel/format'
import { numerZamowieniaKlienta } from '../poczta/wysylka'
import { grosze } from '../rdzen/edycja'
import { lockOrder } from '../rdzen/przejscia'
import { flagsOf, mergeFlags } from '../rdzen/rezerwacja'
import { alert, runTx, type Tx } from '../rdzen/stan'
import { kodWalutyIso, normalizujWalute, walutaZamowienia, WALUTA_DOMYSLNA } from '../rdzen/waluta'
import { ALERT_PLATNOSC_PO_ANULOWANIU, ALERT_ZWROT_WPLATY, alertZastepujacy, kwotaZWaluta, walutaZdarzenia, wplataKlienta, zamknijAlertyZwrotu } from '../rdzen/wplata-klienta'
import { isPaid, platnoscPodBlokada } from '../rdzen/zamowienia'
import { encryptionKeysStatus, openSecret, sealSecret, type Env } from '../sekrety'
import { anulujLinkiZamowieniaTx, BEZ_SZYFROGRAMU, POWODY_CALEJ_KWOTY, ZDARZENIE_LINK_ANULOWANY } from './anulowanie'
import { czytajUstawieniaPayu, konfiguracjaPayu, modulPayuGotowy } from './konfiguracja'
import { kwotaZPayu, utworzZamowieniePayu, weryfikujPodpisPayu, zamowieniePayu, type KonfiguracjaPayu, type ZaleznosciPayu } from './payu'

type Db = PrismaClient

export const METODA_PAYU = 'PayU'
export const AKTOR_PAYU = 'system:payu'
/** Wpis dziennika zmian przy utworzeniu i anulowaniu linku; `entityId` = id zamówienia. */
export const AUDIT_LINK = 'ZAMOWIENIE_LINK_PLATNOSCI'
export const ZDARZENIE_LINK_UTWORZONY = 'LINK_PLATNOSCI_UTWORZONY'
export { ZDARZENIE_LINK_ANULOWANY }
export const ZDARZENIE_LINK_WYGASL = 'LINK_PLATNOSCI_WYGASL'
export const ZDARZENIE_WPLATA_PAYU = 'WPLATA_PAYU'
/** Alert płatności online do wyjaśnienia (niezgodna kwota, wpłata z nieaktualnego linku, wstrzymany odbiór). */
export const ALERT_PLATNOSC_ONLINE = 'PLATNOSC_ONLINE'

export const POWODY_LINKU: readonly PaymentLinkReason[] = ['DOPLATA', 'CALOSC', 'WYSYLKA']
export const TYTUL_MAX = 200
/** Najwyższa kwota linku (999 999,99). */
export const KWOTA_MAX_GR = 99_999_999

const DZIEN_MS = 86_400_000
const TOKEN_RE = /^[A-Za-z0-9_-]{43}$/
const EXT_RE = /^KP[0-9A-F]{24}$/
const ID_ZAMOWIENIA_PAYU_RE = /^[A-Za-z0-9]{6,64}$/

export const MSG_LINK_NIEAKTUALNY = 'Link nieaktualny. Napisz do sklepu, przygotujemy nowy.'
export const MSG_BRAMKA_NIEDOSTEPNA = 'Bramka płatności chwilowo nie odpowiada. Spróbuj za chwilę.'
export const MSG_ZA_DUZO_PROB = 'Za dużo prób w krótkim czasie. Spróbuj za kilka minut.'

// ─── Token ───────────────────────────────────────────────────────────────────

export const czyKsztaltTokenu = (t: unknown): t is string => typeof t === 'string' && TOKEN_RE.test(t)
export const skrotTokenu = (token: string): string => tokenHash(token)
const refTokenu = (hash: string) => `platnosc:${hash}`

/** Nowy token: jawny (tylko dla wołającego), skrót i szyfrogram (bez klucza głównego w env: bez szyfrogramu). */
export function nowyTokenLinku(organizationId: string, env: Env = process.env) {
  const token = randomBytes(32).toString('base64url')
  const hash = skrotTokenu(token)
  const k = encryptionKeysStatus(env)
  if (k.status !== 'ok' || !k.ring) return { token, tokenHash: hash, ...BEZ_SZYFROGRAMU }
  const s = sealSecret(k.ring, organizationId, refTokenu(hash), token)
  return { token, tokenHash: hash, sealedToken: new Uint8Array(s.ciphertext), sealedIv: new Uint8Array(s.iv), sealedTag: new Uint8Array(s.authTag), keyVersion: s.keyVersion }
}

function odpieczetujToken(
  organizationId: string,
  w: { tokenHash: string; sealedToken: Uint8Array | null; sealedIv: Uint8Array | null; sealedTag: Uint8Array | null; keyVersion: number | null },
  env: Env,
): string | null {
  if (!w.sealedToken || !w.sealedIv || !w.sealedTag || w.keyVersion == null) return null
  const k = encryptionKeysStatus(env)
  if (k.status !== 'ok' || !k.ring) return null
  try {
    const t = openSecret(k.ring, organizationId, refTokenu(w.tokenHash), { ciphertext: w.sealedToken, iv: w.sealedIv, authTag: w.sealedTag, keyVersion: w.keyVersion })
    return skrotTokenu(t) === w.tokenHash ? t : null
  } catch {
    return null
  }
}

// ─── Adresy ──────────────────────────────────────────────────────────────────

/** Publiczny adres aplikacji (APP_PUBLIC_URL, bez niego PANEL_URL), bez końcowego ukośnika; null = brak albo zły. */
export function adresPubliczny(env: Env = process.env): string | null {
  const raw = (env['APP_PUBLIC_URL'] || env['PANEL_URL'] || '').trim()
  if (!raw) return null
  try {
    const u = new URL(raw)
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return null
    if (u.search || u.hash || u.username || u.password) return null
    return `${u.origin}${u.pathname.replace(/\/+$/, '')}`
  } catch {
    return null
  }
}

/** Adres dla klienta: `<adres publiczny>/zaplac/<token>`; null bez adresu publicznego. */
export function adresLinku(token: string, env: Env = process.env): string | null {
  const baza = adresPubliczny(env)
  return baza ? `${baza}/zaplac/${token}` : null
}

export const SCIEZKA_POWIADOMIEN = '/api/platnosci/payu/notify'

// ─── Utworzenie, anulowanie, wygasanie ───────────────────────────────────────

export interface ZlecenieLinku {
  orderId: unknown
  /** Kwota w groszach (karta liczy ją z rozliczenia albo z kosztu ponownej wysyłki). */
  kwotaGr: unknown
  tytul: unknown
  powod: unknown
  /** user:<id> albo system:<moduł> */
  actorId: string
}

export interface LinkNaKarcie {
  id: string
  kwotaGr: number
  waluta: string
  tytul: string
  powod: PaymentLinkReason
  status: PaymentLinkStatus
  createdAt: Date
  expiresAt: Date
  openedAt: Date | null
  lastOpenedAt: Date | null
  paidAt: Date | null
  /** Adres dla klienta; null = bez klucza głównego (adres był do skopiowania tylko przy utworzeniu) albo bez adresu publicznego. */
  adres: string | null
}

export type WynikLinku = { ok: true; link: LinkNaKarcie; token: string } | { ok: false; blad: string }

const grZKwoty = (v: { toString(): string }) => Math.round(Number(v.toString()) * 100)

/** Tytuł linku: bez znaków sterujących, pojedyncze spacje, 1–200 znaków; null = zły. */
export function tytulLinku(v: unknown): string | null {
  // eslint-disable-next-line no-control-regex
  const s = typeof v === 'string' ? v.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim() : ''
  return s && s.length <= TYTUL_MAX ? s : null
}

const LINK_SEL = {
  id: true,
  organizationId: true,
  orderId: true,
  amount: true,
  currency: true,
  title: true,
  reason: true,
  status: true,
  createdAt: true,
  expiresAt: true,
  openedAt: true,
  lastOpenedAt: true,
  paidAt: true,
  tokenHash: true,
  sealedToken: true,
  sealedIv: true,
  sealedTag: true,
  keyVersion: true,
} as const

type WierszLinku = {
  id: string
  organizationId: string
  amount: { toString(): string }
  currency: string
  title: string
  reason: PaymentLinkReason
  status: PaymentLinkStatus
  createdAt: Date
  expiresAt: Date
  openedAt: Date | null
  lastOpenedAt: Date | null
  paidAt: Date | null
  tokenHash: string
  sealedToken: Uint8Array | null
  sealedIv: Uint8Array | null
  sealedTag: Uint8Array | null
  keyVersion: number | null
}

/**
 * Link aktywny w bazie, ale po terminie (wygaszanie jeszcze go nie przestawiło) liczy się jak WYGASL, bez adresu.
 * `zamowienieBezLinku`: zamówienie anulowane albo za pobraniem (strona /zaplac mówi „Link nieaktualny”) = ANULOWANY, bez
 * adresu; dotyczy linków sprzed anulowania z rdzenia, który dziś anuluje je razem z zamówieniem.
 */
function naKarte(w: WierszLinku, env: Env, token?: string, now = new Date(), zamowienieBezLinku = false): LinkNaKarcie {
  const status: PaymentLinkStatus = w.status === 'AKTYWNY' && w.expiresAt <= now ? 'WYGASL' : w.status === 'AKTYWNY' && zamowienieBezLinku ? 'ANULOWANY' : w.status
  const t = token ?? (status === 'AKTYWNY' ? odpieczetujToken(w.organizationId, w, env) : null)
  return {
    id: w.id,
    kwotaGr: grZKwoty(w.amount),
    waluta: w.currency,
    tytul: w.title,
    powod: w.reason,
    status,
    createdAt: w.createdAt,
    expiresAt: w.expiresAt,
    openedAt: w.openedAt,
    lastOpenedAt: w.lastOpenedAt,
    paidAt: w.paidAt,
    adres: t ? adresLinku(t, env) : null,
  }
}

/** Anulowanie aktywnych linków zamówienia w transakcji (pod blokadą zamówienia wołającego). */
const anulujAktywneTx = anulujLinkiZamowieniaTx

/** Link nadal działa dla klienta: zamówienie nieanulowane i nie za pobraniem (ten sam warunek co strona /zaplac). */
const ZAMOWIENIE_Z_LINKIEM = { status: { not: 'ANULOWANE' as const }, paymentState: { not: 'COD' as const } }
/** Link na całą kwotę przy zamówieniu już opłaconym (A-596 W1): nieaktualny jak na stronie /zaplac. */
const CALA_KWOTA_PRZY_OPLACONYM = { reason: { in: [...POWODY_CALEJ_KWOTY] }, order: { paymentState: 'PAID' as const } }
const calaKwotaPrzyOplaconym = (powod: PaymentLinkReason, platnosc: string): boolean => platnosc === 'PAID' && POWODY_CALEJ_KWOTY.includes(powod)

/**
 * Nowy link do płatności (karta zamówienia). Moduł firmy włączony i kompletny, zamówienie w trybie PRACA (bramka karty),
 * nieanulowane i nie za pobraniem, kwota 0,01–999 999,99, tytuł 1–200 znaków. Poprzedni aktywny link zamówienia
 * zostaje anulowany w tej samej transakcji. Uprawnienie sprawdza wołający (akcja karty: `zamowienia.oznacz_oplacone`).
 */
export async function utworzLink(db: Db, z: ZlecenieLinku, env: Env = process.env, now = new Date()): Promise<WynikLinku> {
  const w = await utworzLinkWew(db, z, env, now, false)
  return w.ok ? { ok: true, link: w.link, token: w.token! } : w
}

/**
 * Link „Cała kwota” na zamówieniu ponownej wysyłki (karta, A-572 cz. 2c): jak `utworzLink`, ale aktywny link na tę samą
 * kwotę i ten sam powód zostaje i wraca (`nowy: false`) zamiast być anulowany. Sprawdzenie i utworzenie w jednej
 * transakcji pod blokadą zamówienia, więc dwa równoległe żądania z tym samym kluczem okna dają jeden aktywny link.
 */
export async function linkPonownejWysylki(db: Db, z: ZlecenieLinku, env: Env = process.env, now = new Date()): Promise<{ ok: true; link: LinkNaKarcie; nowy: boolean } | { ok: false; blad: string }> {
  const w = await utworzLinkWew(db, z, env, now, true)
  return w.ok ? { ok: true, link: w.link, nowy: w.token !== null } : w
}

async function utworzLinkWew(db: Db, z: ZlecenieLinku, env: Env, now: Date, zostawTakiSam: boolean): Promise<{ ok: true; link: LinkNaKarcie; token: string | null } | { ok: false; blad: string }> {
  const powod = POWODY_LINKU.find((p) => p === z.powod)
  if (!powod) return { ok: false, blad: 'Nieznany rodzaj linku.' }
  const gr = typeof z.kwotaGr === 'number' ? z.kwotaGr : Number.NaN
  if (!Number.isInteger(gr) || gr <= 0 || gr > KWOTA_MAX_GR) return { ok: false, blad: 'Kwota linku: od 0,01 do 999 999,99.' }
  const tytul = tytulLinku(z.tytul)
  if (!tytul) return { ok: false, blad: `Tytuł płatności: od 1 do ${TYTUL_MAX} znaków.` }
  const u = await czytajUstawieniaPayu(db)
  if (!u.wlaczone || !u.kompletne) return { ok: false, blad: 'Płatności online są wyłączone albo nie mają kompletu kluczy PayU. Włączysz je w Ustawienia → Integracje i agenci AI → Integracje → Płatności online (PayU).' }
  const b = await bramkaKarty(db, z.orderId, (id) => db.order.findUnique({ where: { id }, select: { id: true, channel: true, channelAccountId: true } }), env)
  if (!b.ok) return { ok: false, blad: b.blad }
  const { token, ...pola } = nowyTokenLinku(organizationIdOf(db), env)
  return runTx(db, async (tx) => {
    const o = await lockOrder(tx, b.o.id)
    if (o.status === 'ANULOWANE') return { ok: false as const, blad: 'Zamówienie anulowane: link do płatności nie ma sensu.' }
    if (o.paymentState === 'COD') return { ok: false as const, blad: 'Zamówienie za pobraniem: klient płaci kurierowi.' }
    if (calaKwotaPrzyOplaconym(powod, o.paymentState)) return { ok: false as const, blad: 'Zamówienie jest już opłacone: na brakującą kwotę utwórz link „Dopłata”.' }
    const waluta = kodWalutyIso(normalizujWalute(await walutaZamowienia(tx, o)))
    if (!waluta) return { ok: false as const, blad: 'Zamówienie ma nieprawidłowy kod waluty: link do płatności nie powstanie.' }
    if (zostawTakiSam) {
      const jest = await tx.paymentLink.findFirst({ where: { orderId: o.id, status: 'AKTYWNY', expiresAt: { gt: now } }, select: LINK_SEL, orderBy: { createdAt: 'desc' } })
      if (jest && grZKwoty(jest.amount) === gr && jest.reason === powod && jest.currency === waluta) return { ok: true as const, link: naKarte(jest, env, undefined, now), token: null }
    }
    await anulujAktywneTx(tx, o.id, z.actorId, 'nowy link', now)
    const kwota = (gr / 100).toFixed(2)
    const w = await tx.paymentLink.create({
      data: { orderId: o.id, amount: kwota, currency: waluta, title: tytul, reason: powod, expiresAt: new Date(now.getTime() + u.waznoscDni * DZIEN_MS), actorId: z.actorId, createdAt: now, ...pola },
      select: LINK_SEL,
    })
    await tx.orderEvent.create({ data: { orderId: o.id, kind: ZDARZENIE_LINK_UTWORZONY, actorId: z.actorId, createdAt: now, data: { linkId: w.id, kwota, powod, ...(waluta === WALUTA_DOMYSLNA ? {} : { waluta }) } } })
    await tx.auditLog.create({ data: { entity: AUDIT_LINK, entityId: o.id, actorId: z.actorId, after: { akcja: 'utworzenie', linkId: w.id, kwota, waluta, powod } } })
    return { ok: true as const, link: naKarte(w, env, token, now), token }
  })
}

/**
 * „Anuluj link” na karcie: aktywny link zamówienia przestaje działać. `zmiana: false` = nie było czego anulować.
 * Zamówienie w trybie PRACA (bramka karty, jak utworzenie): konto w podglądzie prowadzi zamówienie gdzie indziej.
 */
export async function anulujLink(db: Db, z: { orderId: unknown; actorId: string }, now = new Date(), env: Env = process.env): Promise<{ ok: true; zmiana: boolean } | { ok: false; blad: string }> {
  if (typeof z.orderId !== 'string' || !/^[a-z0-9]{1,40}$/i.test(z.orderId)) return { ok: false, blad: 'Nie ma takiego zamówienia.' }
  const b = await bramkaKarty(db, z.orderId, (id) => db.order.findUnique({ where: { id }, select: { id: true, channel: true, channelAccountId: true } }), env)
  if (!b.ok) return { ok: false, blad: b.blad }
  const o = b.o
  return runTx(db, async (tx) => {
    await lockOrder(tx, o.id)
    const n = await anulujAktywneTx(tx, o.id, z.actorId, 'anulowany ręcznie', now)
    if (n) await tx.auditLog.create({ data: { entity: AUDIT_LINK, entityId: o.id, actorId: z.actorId, after: { akcja: 'anulowanie' } } })
    return { ok: true as const, zmiana: n > 0 }
  })
}

/**
 * Aktywny link zamówienia do karty i do zmiennej maila `linkPlatnosci`; link po terminie = null, tak samo link
 * zamówienia anulowanego albo za pobraniem (strona /zaplac pokazuje wtedy „Link nieaktualny”).
 */
export async function aktywnyLink(db: Db, orderId: string, env: Env = process.env, now = new Date()): Promise<LinkNaKarcie | null> {
  const w = await db.paymentLink.findFirst({ where: { orderId, status: 'AKTYWNY', expiresAt: { gt: now }, order: ZAMOWIENIE_Z_LINKIEM, NOT: CALA_KWOTA_PRZY_OPLACONYM }, select: LINK_SEL, orderBy: { createdAt: 'desc' } })
  return w ? naKarte(w, env, undefined, now) : null
}

/**
 * Ostatnie linki zamówienia (historia na karcie), najnowsze pierwsze. Aktywny po terminie = WYGASL bez adresu, aktywny
 * przy zamówieniu anulowanym albo za pobraniem = ANULOWANY bez adresu (jak strona /zaplac).
 */
export async function linkiZamowienia(db: Db, orderId: string, env: Env = process.env, limit = 10, now = new Date()): Promise<LinkNaKarcie[]> {
  const rows = await db.paymentLink.findMany({ where: { orderId }, select: { ...LINK_SEL, order: { select: { status: true, paymentState: true } } }, orderBy: { createdAt: 'desc' }, take: limit })
  return rows.map((w) => naKarte(w, env, undefined, now, w.order.status === 'ANULOWANE' || w.order.paymentState === 'COD' || calaKwotaPrzyOplaconym(w.reason, w.order.paymentState)))
}

/** Wygaszenie linków po terminie (worker albo cron firmy): status WYGASL, szyfrogram skasowany, zdarzenie w historii. */
export async function wygasLinki(db: Db, now = new Date()): Promise<number> {
  const po = await db.paymentLink.findMany({ where: { status: 'AKTYWNY', expiresAt: { lte: now } }, select: { id: true, orderId: true }, take: 500 })
  let n = 0
  for (const l of po) {
    try {
      n += await runTx(db, async (tx) => {
        const r = await tx.paymentLink.updateMany({ where: { id: l.id, status: 'AKTYWNY', expiresAt: { lte: now } }, data: { status: 'WYGASL', closedAt: now, closedById: 'system:termin', ...BEZ_SZYFROGRAMU } })
        if (r.count) await tx.orderEvent.create({ data: { orderId: l.orderId, kind: ZDARZENIE_LINK_WYGASL, actorId: 'system:termin', createdAt: now, data: { linkId: l.id } } })
        return r.count
      })
    } catch (e) {
      console.error(`[platnosci-online] wygaszenie linku nieudane: ${e instanceof Error ? e.name : 'błąd'}`)
    }
  }
  return n
}

// ─── Strona publiczna /zaplac/<token> ────────────────────────────────────────

export const NIEUDANE_NA_IP = 30
export const OKNO_NIEUDANYCH_MS = 10 * 60_000
export const STARTY_NA_TOKEN = 10
export const STARTY_NA_IP = 30
export const OKNO_STARTOW_MS = 60 * 60_000
/** Kubełek „nieznany” (brak nagłówków proxy) łączy wszystkich klientów, więc nie jest blokowany (jak pobieranie plików). */
export const NIEZNANY_IP = 'nieznany'

let nieudane = new SlidingLimiter(NIEUDANE_NA_IP, OKNO_NIEUDANYCH_MS)
let startyToken = new SlidingLimiter(STARTY_NA_TOKEN, OKNO_STARTOW_MS)
let startyIp = new SlidingLimiter(STARTY_NA_IP, OKNO_STARTOW_MS)

/** Tylko testy: liczniki od zera. */
export function resetujLimityLinkow(): void {
  nieudane = new SlidingLimiter(NIEUDANE_NA_IP, OKNO_NIEUDANYCH_MS)
  startyToken = new SlidingLimiter(STARTY_NA_TOKEN, OKNO_STARTOW_MS)
  startyIp = new SlidingLimiter(STARTY_NA_IP, OKNO_STARTOW_MS)
}

/** Czy adres przekroczył limit nieudanych prób (token, którego nie ma w bazie). */
export function ipZablokowane(ip: string, now = Date.now()): boolean {
  return ip !== NIEZNANY_IP && nieudane.count(ip, now) >= NIEUDANE_NA_IP
}

export function zapiszNieudane(ip: string, now = Date.now()): void {
  if (ip !== NIEZNANY_IP) nieudane.record(ip, now)
}

export interface ZaleznosciLinku {
  sys?: () => PrismaClient
  orgDb?: (organizationId: string) => PrismaClient
  now?: Date
  env?: Env
  fetch?: typeof fetch
  log?: (m: string) => void
}

export type StanLinku = 'AKTYWNY' | 'OPLACONY' | 'NIEAKTUALNY'

export type WynikStrony =
  | { ok: true; stan: StanLinku; sprzedawca: string; kontakt: string | null; numer: string | null; tytul: string; kwotaGr: number; waluta: string; expiresAt: Date; doDoplatyGr: number }
  | { ok: false; zgadywanie?: boolean }

interface KontekstLinku {
  db: PrismaClient
  organizationId: string
  link: WierszLinku & { orderId: string; order: { id: string; status: string; paymentState: string } }
}

/**
 * Odnalezienie linku po skrócie: klient systemowy tylko do znalezienia firmy, dalej klient firmy (RLS). Firma
 * nieaktywna albo z zamkniętym kontem hostingu (brak logowania do panelu) = link nie działa; powiadomienie o wpłacie
 * już wykonanej idzie osobną drogą i zapisuje się dalej.
 */
async function kontekst(token: string, d: ZaleznosciLinku): Promise<{ ok: true; c: KontekstLinku } | { ok: false; zgadywanie?: boolean }> {
  if (!czyKsztaltTokenu(token)) return { ok: false, zgadywanie: true }
  const hash = skrotTokenu(token)
  const found = await (d.sys ?? systemPrisma)().paymentLink.findUnique({
    where: { tokenHash: hash },
    select: { id: true, organizationId: true, organization: { select: { active: true, hostingAccount: { select: { stan: true } } } } },
  })
  if (!found) return { ok: false, zgadywanie: true }
  if (!found.organization.active || stanZWiersza(found.organization.hostingAccount) === 'closed') return { ok: false }
  const db = (d.orgDb ?? prismaForOrg)(found.organizationId)
  const link = await db.paymentLink.findFirst({ where: { id: found.id, tokenHash: hash }, select: { ...LINK_SEL, order: { select: { id: true, status: true, paymentState: true } } } })
  if (!link) return { ok: false }
  return { ok: true, c: { db, organizationId: found.organizationId, link } }
}

/**
 * Zamówienie przełączone na pobranie po utworzeniu linku: klient płaci kurierowi, więc link jest nieaktualny. Link na
 * całą kwotę („Cała kwota”, ponowna wysyłka) przy zamówieniu opłaconym inną drogą też (A-596 W1; obrona dla linków
 * sprzed anulowania przy opłaceniu); „Dopłata” przy opłaconym działa.
 */
function stanLinku(l: KontekstLinku['link'], now: Date, modul: boolean): StanLinku {
  if (l.status === 'OPLACONY') return 'OPLACONY'
  if (l.status !== 'AKTYWNY' || l.expiresAt <= now || l.order.status === 'ANULOWANE' || l.order.paymentState === 'COD' || !modul) return 'NIEAKTUALNY'
  if (calaKwotaPrzyOplaconym(l.reason, l.order.paymentState)) return 'NIEAKTUALNY'
  return 'AKTYWNY'
}

async function daneSprzedawcy(db: PrismaClient): Promise<{ sprzedawca: string; kontakt: string | null }> {
  const org = await db.organization.findFirst({ select: { name: true, settings: true } })
  const profil = parseProfilFirmy(org?.settings)
  return { sprzedawca: profil.nazwa || org?.name || '', kontakt: profil.email }
}

/**
 * Strona linku: stan, sprzedawca, numer zamówienia, tytuł i kwota (bez danych osobowych klienta). Wejście zapisuje
 * pierwsze i ostatnie otwarcie (karta: „czy klient otwierał”). `ok: false` = token nieznany, firma nieaktywna
 * albo z zamkniętym kontem hostingu.
 */
export async function stronaLinku(token: string, d: ZaleznosciLinku = {}): Promise<WynikStrony> {
  const now = d.now ?? new Date()
  const k = await kontekst(token, d)
  if (!k.ok) return k
  const { db, link } = k.c
  // ten sam warunek co przycisk na karcie: włączony i z kompletem kluczy (inaczej „Zapłać” i tak odmówi)
  const modul = await modulPayuGotowy(db)
  const stan = stanLinku(link, now, modul)
  if (stan === 'AKTYWNY') {
    try {
      await db.paymentLink.updateMany({ where: { id: link.id, openedAt: null }, data: { openedAt: now } })
      await db.paymentLink.updateMany({ where: { id: link.id }, data: { lastOpenedAt: now } })
    } catch (e) {
      ;(d.log ?? console.error)(`[platnosci-online] zapis otwarcia linku nieudany: ${e instanceof Error ? e.name : 'błąd'}`)
    }
  }
  return {
    ok: true,
    stan,
    ...(await daneSprzedawcy(db)),
    numer: await numerZamowieniaKlienta(db, link.orderId),
    tytul: link.title,
    kwotaGr: grZKwoty(link.amount),
    waluta: link.currency,
    expiresAt: link.expiresAt,
    doDoplatyGr: stan === 'OPLACONY' ? await doDoplatyPoWplacie(db, link.orderId) : 0,
  }
}

/**
 * Ile klient ma jeszcze dopłacić po wpłacie z linku (A-596 W3): kwota zamówienia minus wpłaty, gdy zamówienie jest
 * nadal nieopłacone (wpłata niższa niż kwota do zapłaty). Zamówienie opłacone, anulowane albo za pobraniem = 0:
 * wtedy dopłatę albo zwrot ustala sklep, a strona nie podaje kwoty.
 */
async function doDoplatyPoWplacie(db: PrismaClient, orderId: string): Promise<number> {
  const o = await db.order.findUnique({ where: { id: orderId }, select: { totalGross: true, paymentState: true, flags: true, status: true } })
  if (!o || o.status === 'ANULOWANE' || isPaid(o.paymentState)) return 0
  const r = rozliczenie(o, await db.orderPayment.findMany({ where: { orderId }, select: { kind: true, amount: true } }))
  return Math.max(0, r.roznicaGr)
}

/**
 * Tekst dla klienta na stronie /zaplac po wpłacie z linku. Wpłata pokryła zamówienie: nic więcej nie trzeba. Wpłata
 * niższa niż kwota do zapłaty: uczciwie, ile zostało i że sklep się odezwie (A-596 W3).
 */
export function tekstPoWplacie(w: { doDoplatyGr: number; waluta: string }): string {
  if (w.doDoplatyGr <= 0) return 'Sklep widzi już Twoją wpłatę. Nic więcej nie musisz robić.'
  return `Sklep widzi już Twoją wpłatę, ale kwota zamówienia jest wyższa: do dopłaty zostało ${money(w.doDoplatyGr / 100, w.waluta)}. Sklep odezwie się do Ciebie w sprawie dopłaty.`
}

export type WynikStartu = { ok: true; url: string } | { ok: false; blad: string; zgadywanie?: boolean; limit?: boolean }

/** Nasz identyfikator próby u operatora: „KP” + 24 znaki hex (96 bitów losowości), unikalny w całej instalacji. */
export const nowyExtOrderId = (): string => `KP${randomBytes(12).toString('hex').toUpperCase()}`

/**
 * „Zapłać przez PayU”: nowa próba (PaymentLinkAttempt) i nowe zamówienie w PayU na kwotę linku, adres przekierowania
 * do bramki. Link musi być aktywny, przed terminem, zamówienie nieanulowane i nie za pobraniem, moduł firmy włączony,
 * konto firmy niezamknięte. Limit startów na token i na adres IP (odrzucenie jednym limitem nie zużywa drugiego).
 * Szybkie powiadomienie PayU może przyjść przed odpowiedzią na utworzenie zamówienia: zapis po odpowiedzi jest
 * warunkowy i nie cofa statusu ustawionego przez powiadomienie.
 */
export async function rozpocznijPlatnosc(token: string, o: { ip: string }, d: ZaleznosciLinku = {}): Promise<WynikStartu> {
  const now = d.now ?? new Date()
  const env = d.env ?? process.env
  const ms = now.getTime()
  if (ipZablokowane(o.ip, ms)) return { ok: false, blad: MSG_LINK_NIEAKTUALNY }
  const k = await kontekst(token, d)
  if (!k.ok) return { ok: false, blad: MSG_LINK_NIEAKTUALNY, zgadywanie: k.zgadywanie }
  const { db, organizationId, link } = k.c
  const konf = await konfiguracjaPayu(db, env)
  if (stanLinku(link, now, !!konf) !== 'AKTYWNY' || !konf) return { ok: false, blad: MSG_LINK_NIEAKTUALNY }
  const liczIp = o.ip !== NIEZNANY_IP
  if (startyToken.count(link.tokenHash, ms) >= STARTY_NA_TOKEN || (liczIp && startyIp.count(o.ip, ms) >= STARTY_NA_IP)) return { ok: false, blad: MSG_ZA_DUZO_PROB, limit: true }
  startyToken.record(link.tokenHash, ms)
  if (liczIp) startyIp.record(o.ip, ms)
  const baza = adresPubliczny(env)
  if (!baza) {
    ;(d.log ?? console.error)('[platnosci-online] brak APP_PUBLIC_URL/PANEL_URL: PayU nie ma dokąd wysłać powiadomienia')
    return { ok: false, blad: MSG_BRAMKA_NIEDOSTEPNA }
  }
  const extOrderId = nowyExtOrderId()
  const proba = await db.paymentLinkAttempt.create({ data: { linkId: link.id, extOrderId, createdAt: now }, select: { id: true } })
  const { sprzedawca } = await daneSprzedawcy(db)
  const numer = (await numerZamowieniaKlienta(db, link.orderId)) ?? ''
  const zDo = Math.floor((link.expiresAt.getTime() - ms) / 1000)
  const w = await utworzZamowieniePayu(
    konf,
    {
      extOrderId,
      kwotaGr: grZKwoty(link.amount),
      waluta: link.currency,
      opis: [numer && `Zamówienie ${numer}`, link.title, sprzedawca].filter(Boolean).join(', '),
      opisWidoczny: numer ? `Zamówienie ${numer}` : link.title,
      pozycja: link.title,
      notifyUrl: `${baza}${SCIEZKA_POWIADOMIEN}`,
      continueUrl: `${baza}/zaplac/${token}?powrot=1`,
      customerIp: o.ip,
      waznoscS: Math.max(60, Math.min(86_400, zDo)),
    },
    zalPayu(d, organizationId),
  )
  // warunkowo: powiadomienie, które przyszło przed odpowiedzią (albo po przekroczeniu czasu), już ustawiło status
  if (!w.ok) {
    await db.paymentLinkAttempt.updateMany({ where: { id: proba.id, status: 'NOWA', settledAt: null }, data: { status: 'BLAD' } }).catch(() => undefined)
    return { ok: false, blad: MSG_BRAMKA_NIEDOSTEPNA }
  }
  try {
    await db.paymentLinkAttempt.updateMany({ where: { id: proba.id, status: 'NOWA', settledAt: null }, data: { status: 'NEW', payuOrderId: w.orderId } })
    await db.paymentLinkAttempt.updateMany({ where: { id: proba.id, payuOrderId: null }, data: { payuOrderId: w.orderId } })
  } catch (e) {
    // identyfikator PayU zajęty w firmie przez inną próbę: przekierowanie i tak działa, rozliczenie sprawdzi zgodność
    ;(d.log ?? console.error)(`[platnosci-online] zapis identyfikatora PayU próby ${extOrderId} nieudany: ${e instanceof Error ? e.name : 'błąd'}`)
  }
  return { ok: true, url: w.redirectUri }
}

const zalPayu = (d: ZaleznosciLinku, firma: string): ZaleznosciPayu => ({ firma, ...(d.fetch ? { fetch: d.fetch } : {}), ...(d.log ? { log: d.log } : {}) })

// ─── Powiadomienie PayU i rozliczenie wpłaty ─────────────────────────────────

export const MAX_POWIADOMIENIA_B = 64 * 1024

export interface OdpowiedzPowiadomienia {
  status: number
  body: Record<string, unknown>
}

const odp = (status: number, body: Record<string, unknown>): OdpowiedzPowiadomienia => ({ status, body })

/** Statusy próby, po których spóźnione powiadomienie (inna kolejność) nie cofa stanu. */
const STATUSY_KONCOWE = new Set(['COMPLETED'])

/**
 * Powiadomienie PayU (trasa POST /api/platnosci/payu/notify). Firma z próby wskazanej przez `extOrderId`; podpis
 * drugim kluczem tej firmy (zły = 400); dopiero COMPLETED rozlicza, po potwierdzeniu odczytem z PayU (status, kwota,
 * waluta i `extOrderId` zgodne z powiadomieniem i linkiem). Nieznana próba, inny punkt płatności = 200 bez skutku
 * (wpis w logu). Błąd po naszej stronie albo brak odczytu z PayU = 503 (PayU ponawia do 72 h).
 */
export async function obsluzPowiadomieniePayu(w: { cialo: string; naglowek: string | null }, d: ZaleznosciLinku = {}): Promise<OdpowiedzPowiadomienia> {
  const log = d.log ?? ((m: string) => console.error(m))
  const env = d.env ?? process.env
  const now = d.now ?? new Date()
  if (Buffer.byteLength(w.cialo, 'utf8') > MAX_POWIADOMIENIA_B) return odp(413, { error: 'Za duże powiadomienie.' })
  let dane: unknown
  try {
    dane = JSON.parse(w.cialo)
  } catch {
    return odp(400, { error: 'Nieprawidłowy JSON powiadomienia.' })
  }
  const order = dane && typeof dane === 'object' && !Array.isArray(dane) ? (dane as Record<string, unknown>)['order'] : null
  if (!order || typeof order !== 'object' || Array.isArray(order)) {
    log('[payu-notify] powiadomienie bez zamówienia (np. zwrot): pominięte')
    return odp(200, { ok: true, pominieto: 'brak-order' })
  }
  const zam = order as Record<string, unknown>
  const extOrderId = String(zam['extOrderId'] ?? '')
  if (!EXT_RE.test(extOrderId)) {
    log('[payu-notify] nieznany identyfikator próby: pominięte')
    return odp(200, { ok: true, pominieto: 'nieznane' })
  }
  const found = await (d.sys ?? systemPrisma)().paymentLinkAttempt.findUnique({ where: { extOrderId }, select: { id: true, organizationId: true } })
  if (!found) {
    log(`[payu-notify] próba ${extOrderId} nie istnieje: pominięte`)
    return odp(200, { ok: true, pominieto: 'nieznane' })
  }
  const db = (d.orgDb ?? prismaForOrg)(found.organizationId)
  const konf = await konfiguracjaPayu(db, env, { nawetWylaczona: true })
  if (!konf) {
    log(`[payu-notify] firma próby ${extOrderId} nie ma kompletu kluczy PayU: powiadomienie wraca do ponowienia`)
    return odp(503, { error: 'Brak konfiguracji PayU.' })
  }
  if (!weryfikujPodpisPayu(w.naglowek, w.cialo, konf.secondKey)) return odp(400, { error: 'Nieprawidłowy podpis PayU.' })
  if (String(zam['merchantPosId'] ?? '') !== konf.posId) {
    log(`[payu-notify] próba ${extOrderId}: inny punkt płatności, pominięte`)
    return odp(200, { ok: true, pominieto: 'inny-pos' })
  }
  const status = String(zam['status'] ?? '')
  const payuOrderId = String(zam['orderId'] ?? '')
  const proba = await db.paymentLinkAttempt.findUnique({ where: { id: found.id }, select: { id: true, status: true, payuOrderId: true, settledAt: true, link: { select: { id: true, orderId: true, amount: true, currency: true } } } })
  if (!proba) return odp(200, { ok: true, pominieto: 'nieznane' })
  if (proba.settledAt) return odp(200, { ok: true, duplikat: true })
  if (!ID_ZAMOWIENIA_PAYU_RE.test(payuOrderId)) return odp(200, { ok: true, pominieto: 'brak-orderId' })
  if (proba.payuOrderId && proba.payuOrderId !== payuOrderId) {
    await alert(db, ALERT_PLATNOSC_ONLINE, proba.link.orderId, `PayU zgłasza płatność z innym identyfikatorem niż zapisany przy próbie ${extOrderId}. Sprawdź płatność w panelu PayU.`, `payu-id:${extOrderId}:${payuOrderId}`)
    return odp(200, { ok: false, wstrzymano: 'orderId' })
  }

  if (status !== 'COMPLETED') {
    // tylko status: identyfikator PayU z niepotwierdzonego powiadomienia (bez odczytu z PayU) nie trafia na próbę
    if (!STATUSY_KONCOWE.has(proba.status) && /^[A-Z_]{1,40}$/.test(status))
      await db.paymentLinkAttempt.updateMany({ where: { id: proba.id, settledAt: null, status: { notIn: [...STATUSY_KONCOWE] } }, data: { status } })
    if (status === 'WAITING_FOR_CONFIRMATION')
      // auto-odbiór wyłączony na punkcie płatności: bez ręcznego odbioru COMPLETED nie przyjdzie
      await alert(db, ALERT_PLATNOSC_ONLINE, proba.link.orderId, `PayU wstrzymał opłaconą płatność ${extOrderId} do ręcznego odbioru. Odbierz ją w panelu PayU i włącz auto-odbiór na punkcie płatności.`, `payu-odbior:${extOrderId}`)
    return odp(200, { ok: true, status })
  }

  const linkGr = grZKwoty(proba.link.amount)
  if (kwotaZPayu(zam['totalAmount']) !== linkGr || String(zam['currencyCode'] ?? '') !== proba.link.currency)
    return niezgodnaKwota(db, proba.link.orderId, extOrderId, zam['totalAmount'], zam['currencyCode'], linkGr, proba.link.currency)
  const doRozliczenia: ProbaDoRozliczenia = { id: proba.id, extOrderId, link: proba.link }
  const zPayu = await zamowieniePayu(konf, payuOrderId, zalPayu(d, found.organizationId))
  if (!zPayu) {
    // podpis poprawny i PayU zgłasza COMPLETED, ale potwierdzenia nie ma: PayU ponawia, biuro wie od pierwszej porażki
    await alertBleduZapisu(db, doRozliczenia, 'odczyt potwierdzenia z PayU się nie udał', log)
    return odp(503, { error: 'Brak potwierdzenia z PayU.' })
  }
  if (zPayu.extOrderId === extOrderId && zPayu.status !== 'COMPLETED') {
    log(`[payu-notify] próba ${extOrderId}: PayU nie potwierdza jeszcze statusu COMPLETED (${zPayu.status.slice(0, 40)}), ponowienie`)
    return odp(503, { error: 'Status niepotwierdzony.' })
  }
  return rozliczPotwierdzone(db, doRozliczenia, zPayu, payuOrderId, now, log)
}

/** Próba do rozliczenia po potwierdzeniu z PayU (powiadomienie albo dopytanie workera). */
interface ProbaDoRozliczenia {
  id: string
  extOrderId: string
  link: { orderId: string; amount: { toString(): string }; currency: string }
}

/**
 * Wspólna końcówka powiadomienia i dopytania workera (A-596 W2): odczyt z PayU ma status COMPLETED (sprawdza
 * wołający). Zgodność `extOrderId`, kwoty i waluty z linkiem, potem zapis wpłaty (`rozliczWplate`, idempotentny).
 * Wyjątek przy zapisie: alert `payu-blad:<extOrderId>` dla biura i dalej w górę (powiadomienie = 500, PayU ponawia;
 * worker liczy błąd i próbuje w kolejnym przebiegu). Udane rozliczenie zamyka ten alert.
 */
async function rozliczPotwierdzone(db: Db, proba: ProbaDoRozliczenia, zPayu: { extOrderId: string; status: string; totalAmount: unknown; currencyCode: unknown }, payuOrderId: string, now: Date, log: (m: string) => void): Promise<OdpowiedzPowiadomienia> {
  const { extOrderId } = proba
  const linkGr = grZKwoty(proba.link.amount)
  if (zPayu.extOrderId !== extOrderId) {
    await alert(db, ALERT_PLATNOSC_ONLINE, proba.link.orderId, `PayU potwierdza płatność ${payuOrderId} dla innej próby niż w powiadomieniu. Sprawdź płatność w panelu PayU.`, `payu-ext:${payuOrderId}`)
    return odp(200, { ok: false, wstrzymano: 'extOrderId' })
  }
  if (kwotaZPayu(zPayu.totalAmount) !== linkGr || String(zPayu.currencyCode ?? '') !== proba.link.currency)
    return niezgodnaKwota(db, proba.link.orderId, extOrderId, zPayu.totalAmount, zPayu.currencyCode, linkGr, proba.link.currency)
  try {
    const wynik = await rozliczWplate(db, proba.id, payuOrderId, now)
    return odp(200, { ok: true, wynik })
  } catch (e) {
    if (!(e instanceof IdentyfikatorPayuZajety)) {
      await alertBleduZapisu(db, proba, 'zapis się nie udał', log)
      throw e
    }
    // identyfikator PayU zapisany już przy innej próbie tej firmy: bez wpisu, alert, 200 (ponowienia nic nie zmienią).
    // Każde inne naruszenie unikalności w transakcji rozliczenia wraca jako błąd (500), żeby PayU ponowił powiadomienie.
    log(`[payu-notify] próba ${extOrderId}: identyfikator PayU zajęty przez inną próbę, wpłata wstrzymana`)
    await alert(db, ALERT_PLATNOSC_ONLINE, proba.link.orderId, `PayU potwierdza płatność ${payuOrderId} dla próby ${extOrderId}, ale ten identyfikator jest już zapisany przy innej próbie. Wpłata nie została zapisana: sprawdź płatność w panelu PayU i zapisz ją ręcznie.`, `payu-zajety:${extOrderId}`)
    return odp(200, { ok: false, wstrzymano: 'orderId' })
  }
}

/** Klucz alertu o wpłacie potwierdzonej przez PayU, której nie udało się zapisać (A-596 W2b). */
export const kluczBleduZapisu = (extOrderId: string): string => `payu-blad:${extOrderId}`

/**
 * Alert dla biura: PayU potwierdza wpłatę, a zapis na zamówieniu się nie udał (bez niego wiadomo by było dopiero po
 * 72 h ponowień, gdy zamówienie anuluje się za brak wpłaty). Jeden na próbę (klucz), poza transakcją rozliczenia (ta
 * się wycofała). Błąd samego alertu tylko w logu: nie może przykryć pierwotnego błędu.
 */
async function alertBleduZapisu(db: Db, proba: ProbaDoRozliczenia, co: string, log: (m: string) => void): Promise<void> {
  try {
    // wyścig (A-596 D1 przeglądu): druga droga (worker albo ponowione powiadomienie) mogła już zapisać wpłatę i zamknąć
    // alert, którego jeszcze nie było; alert otwarty po rozliczeniu nikt by nie zamknął, a biuro dopisałoby drugą wpłatę
    const rozliczona = async () => !!(await db.paymentLinkAttempt.findUnique({ where: { id: proba.id }, select: { settledAt: true } }))?.settledAt
    if (await rozliczona()) return
    const kwota = await kwotaZWaluta(db as unknown as Tx, proba.link.orderId, grZKwoty(proba.link.amount))
    await alert(
      db,
      ALERT_PLATNOSC_ONLINE,
      proba.link.orderId,
      `PayU potwierdza wpłatę ${kwota} (próba ${proba.extOrderId}), ale ${co}. Kompletor ponawia zapis sam (powiadomienia PayU i sprawdzanie co kilka minut przez 3 dni); gdy ten alert się nie zamknie, sprawdź płatność w panelu PayU i zapisz wpłatę ręcznie.`,
      kluczBleduZapisu(proba.extOrderId),
    )
    // rozliczenie w trakcie wstawiania alertu: zamknięcie tak jak w `rozliczWplate`
    if (await rozliczona()) await db.alert.updateMany({ where: { kind: ALERT_PLATNOSC_ONLINE, dedupeKey: kluczBleduZapisu(proba.extOrderId), closedAt: null }, data: { closedAt: new Date() } })
  } catch (e) {
    log(`[payu] alert o nieudanym zapisie wpłaty próby ${proba.extOrderId} nieudany: ${e instanceof Error ? e.name : 'błąd'}`)
  }
}

// ─── Dopytanie PayU o próby bez rozliczenia (worker, A-596 W2a) ─────────────────

/** Próba starsza niż to (od założenia i od ostatniego sprawdzenia) bez rozliczenia: worker pyta PayU o status. */
export const DOPYTANIE_PO_MS = 10 * 60_000
/** Najstarsza dopytywana próba: PayU ponawia powiadomienia do 72 h, później płatność wyjaśnia biuro. */
export const DOPYTANIE_DO_MS = 3 * DZIEN_MS
/** Najwyżej tyle prób firmy na przebieg (od najdawniej sprawdzanej), żeby przebieg co 5 min był krótki. */
export const DOPYTANIE_NA_PRZEBIEG = 50
/** Statusy próby z identyfikatorem PayU, które mogą jeszcze skończyć się wpłatą. */
const STATUSY_DO_DOPYTANIA = ['NEW', 'PENDING', 'WAITING_FOR_CONFIRMATION']

export interface WynikDopytania {
  sprawdzone: number
  rozliczone: number
  bledy: number
}

/**
 * Droga zapasowa, gdy powiadomienie PayU nie dochodzi albo jego obsługa pada: próby firmy bez rozliczenia, z
 * identyfikatorem PayU, w statusie NEW/PENDING/WAITING_FOR_CONFIRMATION, założone 10 min – 3 dni temu i niesprawdzane od
 * 10 min → odczyt z PayU. COMPLETED = ta sama końcówka co powiadomienie (`rozliczPotwierdzone`: kontrola `extOrderId`,
 * kwoty i waluty, `rozliczWplate` idempotentny pod blokadą zamówienia, więc wyścig z powiadomieniem daje jeden wpis).
 * Inny status zapisuje się na próbie jak z powiadomienia (CANCELED kończy dopytywanie), a sprawdzenie przesuwa
 * `updatedAt` (następne za 10 min). `db` = klient firmy (worker działa per firma, klucze PayU firmy). Błąd jednej próby
 * nie zatrzymuje pozostałych: licznik `bledy`, log i alert `payu-blad:` przy nieudanym zapisie.
 */
export async function dopytajNierozliczone(db: Db, now = new Date(), d: ZaleznosciLinku = {}): Promise<WynikDopytania> {
  const log = d.log ?? ((m: string) => console.error(m))
  const env = d.env ?? process.env
  const wynik: WynikDopytania = { sprawdzone: 0, rozliczone: 0, bledy: 0 }
  const granica = new Date(now.getTime() - DOPYTANIE_PO_MS)
  const proby = await db.paymentLinkAttempt.findMany({
    where: { settledAt: null, payuOrderId: { not: null }, status: { in: STATUSY_DO_DOPYTANIA }, createdAt: { gt: new Date(now.getTime() - DOPYTANIE_DO_MS), lte: granica }, updatedAt: { lte: granica } },
    select: { id: true, extOrderId: true, payuOrderId: true, organizationId: true, link: { select: { orderId: true, amount: true, currency: true } } },
    orderBy: { updatedAt: 'asc' },
    take: DOPYTANIE_NA_PRZEBIEG,
  })
  if (!proby.length) return wynik
  const konf = await konfiguracjaPayu(db, env, { nawetWylaczona: true })
  if (!konf) {
    log(`[payu-dopytanie] ${proby.length} prób bez rozliczenia, a firma nie ma kompletu kluczy PayU: bez sprawdzenia`)
    return wynik
  }
  for (const p of proby) {
    wynik.sprawdzone++
    try {
      if (await dopytajJedna(db, konf, { ...p, payuOrderId: p.payuOrderId! }, now, d, log)) wynik.rozliczone++
    } catch (e) {
      wynik.bledy++
      log(`[payu-dopytanie] próba ${p.extOrderId}: ${e instanceof Error ? `${e.name}: ${e.message}`.slice(0, 300) : 'błąd'}`)
    }
  }
  return wynik
}

/** Jedna próba: true = wpłata zapisana w tym przebiegu. */
async function dopytajJedna(db: Db, konf: KonfiguracjaPayu, p: ProbaDoRozliczenia & { payuOrderId: string; organizationId: string }, now: Date, d: ZaleznosciLinku, log: (m: string) => void): Promise<boolean> {
  const zPayu = await zamowieniePayu(konf, p.payuOrderId, zalPayu(d, p.organizationId))
  if (zPayu?.status === 'COMPLETED') {
    const r = await rozliczPotwierdzone(db, p, zPayu, p.payuOrderId, now, log)
    const wynik = r.body['wynik']
    return r.body['ok'] === true && wynik !== 'duplikat'
  }
  // brak odczytu (tylko log, następna próba za 10 min) albo status inny niż COMPLETED: jak z powiadomienia, bez cofania
  // COMPLETED; znacznik sprawdzenia w `updatedAt`
  const status = zPayu && zPayu.extOrderId === p.extOrderId && /^[A-Z_]{1,40}$/.test(zPayu.status) ? zPayu.status : null
  if (!zPayu) log(`[payu-dopytanie] próba ${p.extOrderId}: brak odczytu z PayU, ponowienie w kolejnym przebiegu`)
  await db.paymentLinkAttempt.updateMany({ where: { id: p.id, settledAt: null, status: { notIn: [...STATUSY_KONCOWE] } }, data: { ...(status ? { status } : {}), updatedAt: now } })
  if (status === 'WAITING_FOR_CONFIRMATION')
    await alert(db, ALERT_PLATNOSC_ONLINE, p.link.orderId, `PayU wstrzymał opłaconą płatność ${p.extOrderId} do ręcznego odbioru. Odbierz ją w panelu PayU i włącz auto-odbiór na punkcie płatności.`, `payu-odbior:${p.extOrderId}`)
  return false
}

const naruszenieUnikalnosci = (e: unknown): boolean => e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002'

/** Zapis identyfikatora PayU na próbie naruszył unikalność [firma, identyfikator PayU]; tylko ten przypadek daje 200 z alertem. */
class IdentyfikatorPayuZajety extends Error {
  constructor() {
    super('Identyfikator PayU zapisany już przy innej próbie tej firmy.')
    this.name = 'IdentyfikatorPayuZajety'
  }
}

async function niezgodnaKwota(db: Db, orderId: string, extOrderId: string, kwota: unknown, waluta: unknown, linkGr: number, linkWaluta: string): Promise<OdpowiedzPowiadomienia> {
  const k = kwotaZPayu(kwota)
  const ile = Number.isFinite(k) ? `${(k / 100).toFixed(2)} ${String(waluta ?? '').slice(0, 3)}` : 'nieczytelną kwotę'
  await alert(db, ALERT_PLATNOSC_ONLINE, orderId, `PayU zgłasza wpłatę ${ile}, a link do płatności był na ${(linkGr / 100).toFixed(2)} ${linkWaluta}. Wpłata nie została zapisana: sprawdź płatność w panelu PayU i zapisz ją ręcznie.`, `payu-kwota:${extOrderId}`)
  return odp(200, { ok: false, wstrzymano: 'kwota' })
}

export type WynikRozliczenia = 'duplikat' | 'oplacone' | 'czesciowa' | 'doplata' | 'po-anulowaniu'

/**
 * Zapis wpłaty z próby w jednej transakcji z blokadą zamówienia. Próba rozlicza się raz (`settledAt`); powtórzone
 * albo równoległe wywołanie po blokadzie widzi rozliczoną próbę = `duplikat` bez wpisu.
 */
export async function rozliczWplate(db: Db, attemptId: string, payuOrderId: string, now = new Date()): Promise<WynikRozliczenia> {
  return runTx(db, async (tx): Promise<WynikRozliczenia> => {
    const p0 = await tx.paymentLinkAttempt.findUniqueOrThrow({ where: { id: attemptId }, select: { link: { select: { orderId: true } } } })
    const o: Order = await lockOrder(tx, p0.link.orderId)
    // odczyt po blokadzie: równoległe powiadomienie, które było pierwsze, już rozliczyło próbę
    const p = await tx.paymentLinkAttempt.findUniqueOrThrow({ where: { id: attemptId }, select: { id: true, extOrderId: true, settledAt: true, link: { select: { id: true, amount: true, currency: true, status: true, title: true, expiresAt: true } } } })
    if (p.settledAt) return 'duplikat'
    let r: { count: number }
    try {
      r = await tx.paymentLinkAttempt.updateMany({ where: { id: p.id, settledAt: null }, data: { settledAt: now, status: 'COMPLETED', payuOrderId } })
    } catch (e) {
      // tylko tu P2002 znaczy „identyfikator PayU zajęty przez inną próbę”; transakcja i tak się wycofuje
      if (naruszenieUnikalnosci(e)) throw new IdentyfikatorPayuZajety()
      throw e
    }
    if (!r.count) return 'duplikat'
    // wcześniejsza porażka zapisu tej próby (powiadomienie albo worker) zgłoszona biuru: wpłata już jest, alert zamknięty
    await tx.alert.updateMany({ where: { kind: ALERT_PLATNOSC_ONLINE, dedupeKey: kluczBleduZapisu(p.extOrderId), closedAt: null }, data: { closedAt: now } })
    const link = p.link
    const kwota = grZKwoty(link.amount)
    const kwotaTxt = (kwota / 100).toFixed(2)
    const oplacone = isPaid(o.paymentState)
    const rodzaj = oplacone ? 'DOPLATA' : 'WPLATA'
    let nieaktualny: { tresc: string; klucz: string } | null = null
    /**
     * Alert dla biura po wpłacie (A-596 W1, W3): wpłata z nieaktualnego linku, nadpłata albo wpłata niższa niż kwota do
     * zapłaty. Jedna wiadomość na wpłatę: dopisek trafia do alertu o nieaktualnym linku, a bez niego idzie osobno pod
     * własnym kluczem. Klucze z identyfikatorem próby: ponowione powiadomienie i tak kończy się wcześniej (`settledAt`),
     * a gdyby doszło tu drugi raz, alert się nie powtórzy.
     */
    const zglos = async (dopisek?: { tresc: string; klucz: string }): Promise<void> => {
      if (nieaktualny) await alert(tx, ALERT_PLATNOSC_ONLINE, o.id, dopisek ? `${nieaktualny.tresc} ${dopisek.tresc}` : nieaktualny.tresc, nieaktualny.klucz)
      else if (dopisek) await alert(tx, ALERT_PLATNOSC_ONLINE, o.id, dopisek.tresc, dopisek.klucz)
    }
    await tx.orderPayment.create({ data: { orderId: o.id, kind: rodzaj, amount: kwotaTxt, method: METODA_PAYU, paidAt: now, actorId: AKTOR_PAYU } })
    // link aktywny w bazie, ale po terminie (wygaszanie go jeszcze nie przestawiło): ten sam skutek, co po wygaszeniu
    const poTerminie = link.status === 'AKTYWNY' && link.expiresAt <= now
    if (link.status === 'AKTYWNY' && !poTerminie) await tx.paymentLink.update({ where: { id: link.id }, data: { status: 'OPLACONY', paidAt: now, ...BEZ_SZYFROGRAMU } })
    else {
      if (poTerminie) {
        // wygaszanie (bez blokady zamówienia) mogło przestawić link chwilę wcześniej i zapisać własne zdarzenie
        const wyg = await tx.paymentLink.updateMany({ where: { id: link.id, status: 'AKTYWNY' }, data: { status: 'WYGASL', closedAt: now, closedById: 'system:termin', ...BEZ_SZYFROGRAMU } })
        if (wyg.count) await tx.orderEvent.create({ data: { orderId: o.id, kind: ZDARZENIE_LINK_WYGASL, actorId: 'system:termin', createdAt: now, data: { linkId: link.id } } })
      }
      await tx.paymentLink.updateMany({ where: { id: link.id, paidAt: null }, data: { paidAt: now } })
      const jaki = link.status === 'OPLACONY' ? 'już opłaconego (druga wpłata)' : link.status === 'ANULOWANY' ? 'anulowanego' : 'po terminie'
      // treść i klucz zapamiętane: alert wychodzi na końcu, razem z kwotą do zwrotu albo do dopłaty (jeden alert na wpłatę)
      nieaktualny = { tresc: `Wpłata PayU ${await kwotaZWaluta(tx, o.id, kwota)} z linku ${jaki}. Wpłata jest zapisana na zamówieniu: sprawdź, czy klient nie zapłacił dwa razy.`, klucz: `payu-nieaktualny:${p.extOrderId}` }
    }
    if (o.paymentState === 'COD')
      // zamówienie przełączone na pobranie po utworzeniu linku: bez cofnięcia pobrania klient zapłaci drugi raz kurierowi
      await alert(tx, ALERT_PLATNOSC_ONLINE, o.id, `Wpłata PayU ${await kwotaZWaluta(tx, o.id, kwota)} do zamówienia za pobraniem. Wpłata jest zapisana na zamówieniu: cofnij pobranie przed nadaniem albo zwróć wpłatę.`, `payu-cod:${p.extOrderId}`)
    await tx.orderEvent.create({ data: { orderId: o.id, kind: ZDARZENIE_WPLATA_PAYU, actorId: AKTOR_PAYU, createdAt: now, data: { kwota: kwotaTxt, rodzaj, linkId: link.id, ...(await walutaZdarzenia(tx, o.id)) } } })
    await tx.auditLog.create({ data: { entity: AUDIT_PLATNOSC, entityId: o.id, actorId: AKTOR_PAYU, after: { rodzaj, kwota: kwotaTxt, metoda: METODA_PAYU, dzien: now.toISOString().slice(0, 10) } } })

    if (o.status === 'ANULOWANE') {
      // pieniądze do anulowanego zamówienia: zostaje anulowane, obsługa zwraca albo przywraca (alert z kwotą)
      const razemGr = oplacone ? rozliczenie(o, await tx.orderPayment.findMany({ where: { orderId: o.id }, select: { kind: true, amount: true } })).zaplaconoGr : (await wplataKlienta(tx, o))?.gr
      const ile = await kwotaZWaluta(tx, o.id, kwota)
      const razem = razemGr != null && razemGr !== kwota ? `, razem wpłacone ${await kwotaZWaluta(tx, o.id, razemGr)}` : ''
      await zamknijAlertyZwrotu(tx, o.id, now, [ALERT_ZWROT_WPLATY])
      await alertZastepujacy(tx, ALERT_PLATNOSC_PO_ANULOWANIU, o.id, `Wpłata PayU ${ile} do anulowanego zamówienia${razem}: zwrot pieniędzy albo przywrócenie przez obsługę`, now)
      await tx.orderEvent.create({ data: { orderId: o.id, kind: 'PLATNOSC_PO_ANULOWANIU', actorId: AKTOR_PAYU, createdAt: now, data: { payment: METODA_PAYU, kwota: kwotaTxt, ...(await walutaZdarzenia(tx, o.id)) } } })
      await zglos()
      return 'po-anulowaniu'
    }
    if (oplacone) {
      await zglos(await nadplata(tx, o.id, kwota, p.extOrderId))
      return 'doplata'
    }
    const wpisy = await tx.orderPayment.findMany({ where: { orderId: o.id }, select: { kind: true, amount: true } })
    const brakGr = rozliczenie(o, wpisy).roznicaGr
    if (brakGr > 0) {
      // wpłata niższa niż kwota do zapłaty (np. pozycja dodana po utworzeniu linku): zamówienie dalej czeka na wpłatę,
      // a bez sygnału anulowałoby się za brak wpłaty (A-596 W3)
      await zglos({
        tresc: `Wpłata PayU ${await kwotaZWaluta(tx, o.id, kwota)} jest niższa niż kwota do zapłaty: do dopłaty zostaje ${await kwotaZWaluta(tx, o.id, brakGr)}. Zamówienie dalej czeka na wpłatę: wyślij klientowi link na brakującą kwotę albo skontaktuj się z nim.`,
        klucz: `payu-czesciowa:${p.extOrderId}`,
      })
      return 'czesciowa'
    }
    // wpłaty pokrywają kwotę zamówienia: opłacenie jak „Oznacz jako opłacone” (rezerwacja, automaty). Podstawa wpłat
    // spoza wpisów to dokładnie to, co rozliczenie liczyło przed opłaceniem (wpłata częściowa ze sklepu albo 0), a nie
    // „pełna wpłata minus wpisy” jak przy ręcznym oznaczeniu: wpłaty są tu prawdziwe, więc nadwyżka zostaje „Do zwrotu”.
    const f = flagsOf(o)
    const podstawaGr = o.paymentState === 'PARTIAL' && f.wplataKanalu !== undefined ? grosze(f.wplataKanalu) : 0
    await tx.order.update({ where: { id: o.id }, data: { flags: mergeFlags(o, { kwotaZaplacona: (podstawaGr / 100).toFixed(2) }) } })
    await platnoscPodBlokada(tx, o.id, 'PAID', { actorId: AKTOR_PAYU, now })
    await zglos(await nadplata(tx, o.id, kwota, p.extOrderId))
    return 'oplacone'
  })
}

/**
 * Nadpłata po wpłacie z linku (A-596 W1): zamówienie opłacone, a wpłaty przekraczają jego kwotę (np. klient zapłacił
 * ze starego linku po opłaceniu w sklepie albo zamówienie zmniejszono po utworzeniu linku). Wpłata zostaje zapisana,
 * biuro dostaje kwotę do zwrotu. `undefined` = bez nadpłaty (albo pobranie: tam rozliczenie nie liczy różnicy).
 */
async function nadplata(tx: Tx, orderId: string, kwotaGr: number, extOrderId: string): Promise<{ tresc: string; klucz: string } | undefined> {
  const o = await tx.order.findUniqueOrThrow({ where: { id: orderId }, select: { totalGross: true, paymentState: true, flags: true } })
  const r = rozliczenie(o, await tx.orderPayment.findMany({ where: { orderId }, select: { kind: true, amount: true } }))
  if (r.pobranie || r.roznicaGr >= 0) return undefined
  return {
    tresc: `Wpłata PayU ${await kwotaZWaluta(tx, orderId, kwotaGr)} ponad kwotę zamówienia, do zwrotu ${await kwotaZWaluta(tx, orderId, -r.roznicaGr)}. Wpłata jest zapisana na zamówieniu: zwróć nadpłatę klientowi („Zwrot różnicy” na karcie).`,
    klucz: `payu-nadplata:${extOrderId}`,
  }
}

/** @internal do testów i diagnostyki: konfiguracja i zależności klienta PayU firmy. */
export type { KonfiguracjaPayu }

// ─── Automat maili o płatności (A-572 cz. 2b) ────────────────────────────────

/** Aktor linków zakładanych przez automat maili o płatności (wpis w historii i dzienniku). */
export const AKTOR_POCZTY = 'system:poczta'

/**
 * Wynik linku dla maila: link (aktywny wcześniej albo nowy) albo powód, dla którego mail idzie bez przycisku.
 * `POMIN` = zwykła sytuacja (pobranie, Allegro, inna waluta, nic do zapłaty, inny aktywny link), `BLAD` = do logu.
 */
export type WynikLinkuMaila = { ok: true; link: LinkNaKarcie; nowy: boolean } | { ok: false; rodzaj: 'POMIN' | 'BLAD'; powod: string }

/**
 * Link „Cała kwota” do automatycznego maila o płatności (`brak-platnosci`, `nieudana-platnosc`): aktywny link
 * zamówienia albo nowy na kwotę do zapłaty po odjęciu wpłat (`rozliczenie(...).roznicaGr`), w JEDNEJ transakcji
 * z blokadą zamówienia. Idempotentnie: ponowienie wysyłki i równoległy przebieg poczty widzą link założony wcześniej
 * i nie zakładają kolejnego (`utworzLink` z karty zawsze anuluje poprzedni, więc tu go nie używamy). Aktywny link na
 * inną kwotę (np. dopłata z karty) zostaje nietknięty, a mail idzie bez przycisku. Warunki: moduł firmy włączony
 * i kompletny, zamówienie nieanulowane, nie za pobraniem, nie z Allegro (do sprawdzenia regulamin kanału), w PLN,
 * kwota do zapłaty > 0. Bez bramki karty: tryb pracy konta sprawdza wysyłka maila przed wywołaniem.
 */
export async function linkDoMailaOPlatnosci(db: Db, z: { orderId: string; tytul: string; actorId: string }, env: Env = process.env, now = new Date()): Promise<WynikLinkuMaila> {
  const tytul = tytulLinku(z.tytul)
  if (!tytul) return { ok: false, rodzaj: 'BLAD', powod: 'zły tytuł linku' }
  const u = await czytajUstawieniaPayu(db)
  if (!u.wlaczone || !u.kompletne) return { ok: false, rodzaj: 'POMIN', powod: 'płatności online wyłączone' }
  // bez adresu publicznego klient i tak nie dostałby przycisku: nie zakładamy linku, którego nie da się pokazać
  if (!adresPubliczny(env)) return { ok: false, rodzaj: 'BLAD', powod: 'brak adresu publicznego (APP_PUBLIC_URL albo PANEL_URL)' }
  const jest = await db.order.findUnique({ where: { id: z.orderId }, select: { id: true } })
  if (!jest) return { ok: false, rodzaj: 'POMIN', powod: 'nie ma zamówienia' }
  const { token, ...pola } = nowyTokenLinku(organizationIdOf(db), env)
  return runTx(db, async (tx): Promise<WynikLinkuMaila> => {
    const o = await lockOrder(tx, jest.id)
    if (o.status === 'ANULOWANE') return { ok: false, rodzaj: 'POMIN', powod: 'zamówienie anulowane' }
    if (o.paymentState === 'COD') return { ok: false, rodzaj: 'POMIN', powod: 'zamówienie za pobraniem' }
    if (o.channel === 'ALLEGRO') return { ok: false, rodzaj: 'POMIN', powod: 'zamówienie z Allegro' }
    const waluta = normalizujWalute(await walutaZamowienia(tx, o))
    if (waluta !== WALUTA_DOMYSLNA) return { ok: false, rodzaj: 'POMIN', powod: `waluta ${waluta}` }
    const wpisy = await tx.orderPayment.findMany({ where: { orderId: o.id }, select: { kind: true, amount: true } })
    const gr = rozliczenie(o, wpisy).roznicaGr
    if (gr <= 0) return { ok: false, rodzaj: 'POMIN', powod: 'nic do zapłaty' }
    // opłacone z brakującą kwotą (zamówienie zwiększone po opłaceniu): to „Dopłata” z karty, nie link na całą kwotę (A-596 W1)
    if (isPaid(o.paymentState)) return { ok: false, rodzaj: 'POMIN', powod: 'zamówienie opłacone' }
    if (gr > KWOTA_MAX_GR) return { ok: false, rodzaj: 'BLAD', powod: 'kwota ponad limit linku' }
    const aktywny = await tx.paymentLink.findFirst({ where: { orderId: o.id, status: 'AKTYWNY', expiresAt: { gt: now } }, select: LINK_SEL, orderBy: { createdAt: 'desc' } })
    if (aktywny) {
      if (grZKwoty(aktywny.amount) === gr && aktywny.currency === waluta) return { ok: true, link: naKarte(aktywny, env, undefined, now), nowy: false }
      return { ok: false, rodzaj: 'POMIN', powod: 'aktywny link na inną kwotę' }
    }
    // tylko linki po terminie, które jeszcze nie przeszły w WYGASL (jeden AKTYWNY na zamówienie w bazie)
    await anulujAktywneTx(tx, o.id, z.actorId, 'nowy link', now)
    const kwota = (gr / 100).toFixed(2)
    const w = await tx.paymentLink.create({
      data: { orderId: o.id, amount: kwota, currency: waluta, title: tytul, reason: 'CALOSC', expiresAt: new Date(now.getTime() + u.waznoscDni * DZIEN_MS), actorId: z.actorId, createdAt: now, ...pola },
      select: LINK_SEL,
    })
    await tx.orderEvent.create({ data: { orderId: o.id, kind: ZDARZENIE_LINK_UTWORZONY, actorId: z.actorId, createdAt: now, data: { linkId: w.id, kwota, powod: 'CALOSC', automat: 'mail' } } })
    await tx.auditLog.create({ data: { entity: AUDIT_LINK, entityId: o.id, actorId: z.actorId, after: { akcja: 'utworzenie', linkId: w.id, kwota, waluta, powod: 'CALOSC', automat: 'mail' } } })
    return { ok: true, link: naKarte(w, env, token, now), nowy: true }
  })
}
