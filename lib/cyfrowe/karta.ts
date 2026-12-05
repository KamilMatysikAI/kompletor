// Treść cyfrowa na karcie zamówienia: linki do pobrania pozycji (bez tokenu) i powód, dla którego link czeka na mail.
//
// Powód czekania liczymy z tych samych bramek, które zatrzymują wysyłkę (lib/akcje/silnik.ts, lib/poczta/wysylka.ts),
// od najogólniejszej: moduł wyłączony w firmie, wysyłka maili wyłączona na instalacji, poczta firmy wyłączona, konto
// sklepu poza trybem aktywnym, zamówienie nieopłacone albo w trakcie anulowania. Gdy bramki są otwarte, a poczta już
// próbowała, powód z ostatniej próby wysyłki tego linku (np. „Plik niedostarczony: brak adresu e-mail w danych
// klienta”); gdy poczta się poddała, karta daje „Wyślij ponownie” (lib/cyfrowe/stan.ts). Danych klienta
// karta tu nie odszyfrowuje: adres sprawdza tylko poczta przy wysyłce, a ekran czyta jej zapis.
import type { Channel, ChannelMode, Prisma, PrismaClient } from '@prisma/client'
import { wysylkaPocztyZEnv } from '../poczta/ustawienia'
import type { Env } from '../sekrety'
import { dostarczeniaZamowienia, ustawieniaFirmy } from './dostarczenia'
import { stanDostarczenia, type StanDostarczenia } from './stan'
import { wersjaLinku } from './token'
import type { UstawieniaCyfrowe } from './ustawienia'

type Db = PrismaClient | Prisma.TransactionClient

export const REGULA_MAILA = 'mail.tresc-cyfrowa'
export const DROGA_USTAWIEN = 'Ustawienia → Komunikacja i poczta → Produkty cyfrowe'
export const DROGA_POCZTY = 'Ustawienia → Komunikacja i poczta → Poczta'

export interface LinkNaKarcie {
  id: string
  orderLineId: string
  productId: string
  stan: StanDostarczenia
}

export interface CyfroweKarty {
  ustawienia: UstawieniaCyfrowe
  linki: LinkNaKarcie[]
  /** zamknięta bramka maila (moduł, poczta, konto sklepu) słowami; null = nowy link wyjdzie mailem w ciągu kilku minut */
  mailZamkniety: string | null
}

export interface ZamowienieDoStanu {
  id: string
  status: string
  paymentState: string
  pendingAction: string | null
  channel: Channel
  channelAccountId: string
}

/**
 * Bramki maila z linkiem wspólne dla całej firmy i konta sklepu (moduł, wysyłka na instalacji, poczta firmy, tryb konta);
 * null = otwarte. Ta sama funkcja liczy powód czekania na karcie i bramkę akcji „Wyślij ponownie”.
 */
export async function bramkaMaila(db: Db, ust: UstawieniaCyfrowe, trybKonta: ChannelMode | null, env: Env): Promise<string | null> {
  if (!ust.wlaczone) return `moduł produktów cyfrowych jest wyłączony (${DROGA_USTAWIEN})`
  let instancja: boolean
  try {
    instancja = wysylkaPocztyZEnv(env)
  } catch {
    instancja = false
  }
  if (!instancja) return 'wysyłka maili jest wyłączona na tej instalacji (sprawa administratora)'
  const poczta = await db.mailSettings.findFirst({ select: { enabled: true } })
  if (!poczta?.enabled) return `poczta firmy jest wyłączona (${DROGA_POCZTY})`
  if (trybKonta !== 'PRACA') return 'konto sklepu nie jest w trybie aktywnym (tylko podgląd: Kompletor nie wysyła maili)'
  return null
}

/**
 * Bramki samego zamówienia (plan maila wymaga opłaconego zamówienia bez odłożonego anulowania, lib/akcje/silnik.ts);
 * null = otwarte. Ta sama funkcja liczy powód na karcie i bramkę akcji „Wyślij ponownie”.
 */
export function powodZamowienia(o: { paymentState: string; pendingAction: string | null }): string | null {
  if (o.pendingAction) return 'zamówienie jest w trakcie anulowania'
  if (o.paymentState !== 'PAID') return 'zamówienie nie jest opłacone'
  return null
}

/** Bramki ogólne (wspólne dla wszystkich linków zamówienia); null = otwarte. */
function powodOgolny(o: ZamowienieDoStanu, mail: string | null): string | null {
  return mail ?? powodZamowienia(o)
}

/** Link bez zapisanego tokenu (wygasł i sprzątanie go wyczyściło, potem przedłużony): poczta nie ma z czego zbudować maila. */
export const POWOD_BEZ_TOKENU = 'link nie ma już zapisanego tokenu do maila (wygasł przed wysyłką): wyślij nowy link'

/** Przeszkoda z zapisu poczty: tekst i czy poczta już się poddała (mail sam nie wyjdzie). */
interface PowodZPoczty {
  tekst: string
  koniec: boolean
}

/**
 * Powód z ostatniej próby poczty dla bieżącej wersji linku; brak w mapie = brak zapisanej przeszkody. Plan dopasowujemy
 * po wersji linku z okazji planu (`wersjaLinku` ze skrótu tokenu), nie po czasie: plan pierwszego linku powstaje w tym
 * samym przebiegu co link, z chwilą startu przebiegu, więc porównanie dat gubiło go. Plan sprzed „Wyślij ponownie” ma
 * inną wersję, więc jego przeszkoda już nie obowiązuje. Skrót tokenu nie wychodzi poza tę funkcję. `koniec`: wpis bez dalszych prób (błąd bez ponowienia, w tym „Plik niedostarczony: brak adresu e-mail”,
 * pominięty, niepewny) albo plan pominięty; wpis czekający i błąd z zaplanowanym ponowieniem to nie koniec.
 */
async function powodyZPoczty(db: Db, orderId: string, czekajace: { id: string }[]): Promise<Map<string, PowodZPoczty>> {
  const wynik = new Map<string, PowodZPoczty>()
  if (!czekajace.length) return wynik
  // `keyVersion` znika razem z szyfrogramem (BEZ_SZYFROGRAMU): sam szyfrogram nie wychodzi z bazy
  const wersje = await db.digitalDelivery.findMany({ where: { id: { in: czekajace.map((d) => d.id) } }, select: { id: true, tokenHash: true, keyVersion: true } })
  for (const d of wersje) if (d.keyVersion === null) wynik.set(d.id, { tekst: POWOD_BEZ_TOKENU, koniec: true })
  const okazje = new Map(wersje.filter((d) => d.keyVersion !== null).map((d) => [d.id, `link:${d.id}:${wersjaLinku(d.tokenHash)}`]))
  const plany = await db.plannedAction.findMany({
    where: { rule: REGULA_MAILA, targetId: orderId, occasion: { in: [...okazje.values()] } },
    select: { id: true, occasion: true, state: true, reason: true },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
  })
  const wysylki = plany.length
    ? await db.mailDelivery.findMany({ where: { plannedActionId: { in: plany.map((p) => p.id) } }, select: { plannedActionId: true, state: true, lastError: true, nextAttemptAt: true }, orderBy: [{ updatedAt: 'desc' }, { id: 'desc' }] })
    : []
  for (const d of czekajace) {
    if (wynik.has(d.id)) continue
    const plan = plany.find((p) => p.occasion === okazje.get(d.id))
    if (!plan) continue
    const w = wysylki.find((x) => x.plannedActionId === plan.id)
    const zWpisu = w && ['CZEKA', 'FAILED', 'POMINIETY', 'UNCERTAIN'].includes(w.state)
    const powod = zWpisu ? w.lastError : plan.state === 'SKIPPED' ? plan.reason : null
    const koniec = zWpisu ? w.state === 'POMINIETY' || w.state === 'UNCERTAIN' || (w.state === 'FAILED' && !w.nextAttemptAt) : plan.state === 'SKIPPED'
    if (powod) wynik.set(d.id, { tekst: powod.slice(0, 200), koniec })
  }
  return wynik
}

/**
 * Linki zamówienia ze stanem słowami. `trybKonta` = tryb konta kanału zamówienia (karta ma go już z `kontoKarty`).
 * Zamówienie bez linków = pusta lista (pozycje DIGITAL bez pliku zostają przy samej odznace).
 */
export async function cyfroweKarty(db: Db, o: ZamowienieDoStanu, trybKonta: ChannelMode | null, opts: { env?: Env; now?: Date } = {}): Promise<CyfroweKarty> {
  const now = opts.now ?? new Date()
  const env = opts.env ?? process.env
  const [ustawienia, wiersze] = await Promise.all([ustawieniaFirmy(db), dostarczeniaZamowienia(db, o.id)])
  if (!wiersze.length) return { ustawienia, linki: [], mailZamkniety: null }
  const mailZamkniety = await bramkaMaila(db, ustawienia, trybKonta, env)
  const czekajace = wiersze.filter((d) => !d.sentAt && !d.revokedAt && d.expiresAt > now && o.status !== 'ANULOWANE')
  const ogolny = czekajace.length ? powodOgolny(o, mailZamkniety) : null
  const zPoczty = czekajace.length && !ogolny ? await powodyZPoczty(db, o.id, czekajace) : new Map<string, PowodZPoczty>()
  return {
    ustawienia,
    mailZamkniety,
    linki: wiersze.map((d) => {
      const p = zPoczty.get(d.id)
      return { id: d.id, orderLineId: d.orderLineId, productId: d.productId, stan: stanDostarczenia(d, now, o.status, ogolny ?? p?.tekst ?? null, !ogolny && !!p?.koniec) }
    }),
  }
}
