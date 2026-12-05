// Dostarczenia treści cyfrowej: po jednym wierszu DigitalDelivery na pozycję zamówienia z produktem DIGITAL, który ma
// aktywny plik albo link (lib/cyfrowe/zasoby.ts). Wiersz to link do pobrania z terminem i limitem pobrań.
//
// Kolejność życia (część z pocztą woła te funkcje):
//   1. `przygotujDostarczenia` po opłaceniu (tylko PAID, nie pobranie: przy pobraniu klient płaci przy paczce, więc
//      plik przed zapłatą byłby darmowy) — tworzy wiersze z zapieczętowanym tokenem; idempotentnie, bo pozycja ma
//      najwyżej jeden wiersz (unikalne `orderLineId`).
//   2. Worker poczty: `tokenDoWysylki` (odszyfrowany token do linku w mailu), wysyłka, `oznaczWyslane` (czas wysłania,
//      czyszczenie szyfrogramu). Nieudana wysyłka zostawia szyfrogram, więc ponowienie ma z czego zbudować link.
//   3. Panel: `wyslijPonownie` (nowy token, stary link przestaje działać), `przedluz`; anulowanie zamówienia:
//      `uniewaznij`, przywrócenie opłaconego zamówienia po anulowaniu: `przywrocLinki` (nowe linki do wysyłki).
//      Pozycja DIGITAL bez pliku nie dostaje wiersza (zachowanie sprzed modułu).
//
// Wszystko na kliencie firmy (RLS). Moduł wyłączony w ustawieniach firmy (`cyfrowe.wlaczone`) = nic nie powstaje;
// wiersze utworzone wcześniej działają do swojego terminu (wyłączenie nie gasi wysłanych linków, robi to anulowanie).
import { randomUUID } from 'node:crypto'
import type { Prisma, PrismaClient } from '@prisma/client'
import { organizationIdOf } from '../db'
import type { Env } from '../sekrety'
import { BEZ_SZYFROGRAMU, nowyToken, odpieczetujToken, type TokenZapieczetowany, wersjaLinku } from './token'
import { parseUstawieniaCyfrowe, type UstawieniaCyfrowe } from './ustawienia'

type Db = PrismaClient | Prisma.TransactionClient

const DZIEN_MS = 24 * 3600_000

/** Rodzaje wpisów w historii zamówienia (OrderEvent.kind), opisy w lib/panel/format.ts. */
export const ZDARZENIE_WYSLANE = 'CYFROWE_WYSLANE'
export const ZDARZENIE_POBRANE = 'CYFROWE_POBRANE'
export const ZDARZENIE_NOWY_LINK = 'CYFROWE_NOWY_LINK'
export const ZDARZENIE_PRZEDLUZONE = 'CYFROWE_PRZEDLUZONE'
export const ZDARZENIE_UNIEWAZNIONE = 'CYFROWE_UNIEWAZNIONE'

/** Alert dla biura: link nie odnowił się przy przywróceniu zamówienia (etykieta w lib/powiadomienia/grupy.ts). */
export const ALERT_LINK_NIEPRZYWROCONY = 'CYFROWE_LINK_NIEPRZYWROCONY'

/**
 * Alert dla biura: PDF-a nie da się oznaczyć znakiem wodnym (zaszyfrowany, uszkodzony, za duży), więc klienci dostają
 * go bez znaku. Jeden na plik (klucz deduplikacji z id pozycji), nie na pobranie; zamyka go archiwizacja pozycji.
 */
export const ALERT_ZNAK_WODNY = 'CYFROWE_ZNAK_WODNY'
export const kluczAlertuZnaku = (assetId: string) => `cyfrowe-znak:${assetId}`

/** Aktor wpisów robionych przez system (przygotowanie, unieważnienie przy anulowaniu). */
export const AKTOR_CYFROWE = 'system:cyfrowe'

export interface NoweDostarczenie {
  id: string
  orderLineId: string
  productId: string
  /** jawny token: tylko w wyniku tej funkcji i w szyfrogramie wiersza, nigdy w logu */
  token: string
  expiresAt: Date
  maxDownloads: number
}

export type PowodPominiecia = 'modul-wylaczony' | 'brak-zamowienia' | 'nieoplacone' | 'anulowane' | 'sprzed-wlaczenia'

export interface WynikPrzygotowania {
  /** nowo utworzone (z jawnym tokenem) */
  nowe: NoweDostarczenie[]
  /** pozycje, które już miały dostarczenie (ponowne wywołanie) */
  istniejace: number
  /** całe zamówienie pominięte i dlaczego (null = sprawdzone pozycja po pozycji) */
  pominiete: PowodPominiecia | null
  /** pozycje, których nie udało się zapisać (błąd jednej nie zatrzymuje pozostałych) */
  bledy: { orderLineId: string; blad: string }[]
}

const czyKonfliktUnikalnosci = (e: unknown) => typeof e === 'object' && e !== null && (e as { code?: string }).code === 'P2002'

/** Ustawienia modułu firmy klienta bazy. */
export async function ustawieniaFirmy(db: Db): Promise<UstawieniaCyfrowe> {
  return parseUstawieniaCyfrowe((await db.organization.findFirst({ select: { settings: true } }))?.settings)
}

const terminOd = (now: Date, dni: number) => new Date(now.getTime() + dni * DZIEN_MS)

/** Okres, w którym pozycja (plik albo link) była przypięta do produktu: od dodania do archiwizacji (null = do dziś). */
export interface OkresPliku {
  od: Date
  do: Date | null
}

/**
 * Produkty bez stanu, które mają dziś aktywny plik albo link, z okresami wszystkich ich pozycji (także
 * zarchiwizowanych). Zamówienie dostaje link, gdy produkt miał plik w chwili utworzenia zamówienia: plik dopięty po
 * sprzedaży nie wysyła maili wstecz (sklep dostarczył te zamówienia inną drogą), a podmiana pliku (nowy dodany, stary
 * zarchiwizowany) nie odcina zamówień złożonych przed nią. Klient dostaje aktualne pliki. `ids` zawęża do podanych
 * produktów.
 */
export async function plikiProduktowOd(db: Db, ids?: string[]): Promise<Map<string, OkresPliku[]>> {
  const rows = await db.product.findMany({
    where: { ...(ids ? { id: { in: ids } } : {}), kind: 'DIGITAL', digitalAssets: { some: { active: true } } },
    select: { id: true, digitalAssets: { select: { createdAt: true, active: true, archivedAt: true } } },
  })
  return new Map(
    rows.map((p) => [
      p.id,
      // nieaktywna pozycja bez daty archiwizacji (nie powinna istnieć) nie otwiera żadnego okresu
      p.digitalAssets.map((a) => ({ od: a.createdAt, do: a.active ? null : (a.archivedAt ?? a.createdAt) })),
    ]),
  )
}

/**
 * Czy pozycja zamówienia utworzonego `orderCreatedAt` może dostać link: produkt ma dziś aktywny plik (jest w mapie)
 * i w chwili utworzenia zamówienia miał przypiętą pozycję (dodaną najpóźniej wtedy, zarchiwizowaną później albo wcale).
 */
export const liniaPoPliku = (pliki: Map<string, OkresPliku[]>, productId: string | null, orderCreatedAt: Date): boolean => {
  const okresy = productId ? pliki.get(productId) : undefined
  return !!okresy && okresy.some((o) => o.od <= orderCreatedAt && (o.do === null || o.do > orderCreatedAt))
}

/** Pozycja zamówienia, która dalej jest sprzedana: nieusunięta i nie w całości odrzucona (np. przy akceptacji). */
export const pozycjaSprzedana = (l: { removed: boolean; qty: number; qtyRejected: number }): boolean => !l.removed && l.qty - l.qtyRejected > 0

/** Pola pozycji potrzebne do `pozycjaSprzedana` (select w zapytaniach o dostarczenie). */
export const POZYCJA_SPRZEDANA_SEL = { removed: true, qty: true, qtyRejected: true } as const

export interface PozycjaDoMaila {
  /** pozycja cyfrowa jak w mailu: nazwa ze sklepu z ilością ze sklepu, w braku nazwa księgowa */
  produkt: { nazwa: string; ilosc: number }
  /** zamówienie ma też sprzedaną pozycję z produktem innym niż bez stanu (zdanie o paczce) */
  zPaczka: boolean
}

/**
 * Dane pozycji cyfrowej do maila „Pliki do pobrania” (wysyłka i podgląd w panelu liczą to samo). null = pozycji nie ma,
 * jest usunięta albo w całości odrzucona: mail dla niej nie wychodzi i nie dostaje nazwy zastępczej.
 */
export async function pozycjaDoMaila(db: Db, orderId: string, orderLineId: string): Promise<PozycjaDoMaila | null> {
  const linie = (await db.orderLine.findMany({ where: { orderId }, select: { id: true, ...POZYCJA_SPRZEDANA_SEL, qtyChannel: true, channelName: true, productId: true } })).filter(pozycjaSprzedana)
  const linia = linie.find((l) => l.id === orderLineId)
  if (!linia) return null
  const ids = [...new Set(linie.map((l) => l.productId).filter((x): x is string => !!x))]
  const produkty = new Map((ids.length ? await db.product.findMany({ where: { id: { in: ids } }, select: { id: true, kind: true, nameAccounting: true } }) : []).map((p) => [p.id, p]))
  // nazwa jak w pozostałych mailach (zamowienieDoMaila): ze sklepu z ilością ze sklepu, w braku nazwa księgowa
  const zeSklepu = linia.channelName?.trim()
  const nazwa = zeSklepu || (linia.productId ? produkty.get(linia.productId)?.nameAccounting?.trim() : null) || 'Produkt do pobrania'
  const ilosc = zeSklepu ? (linia.qtyChannel ?? linia.qty) : linia.qty
  return { produkt: { nazwa, ilosc: ilosc > 0 ? ilosc : 1 }, zPaczka: linie.some((l) => !!l.productId && produkty.get(l.productId)?.kind !== 'DIGITAL') }
}

/**
 * Tworzy dostarczenia dla opłaconego, nieanulowanego zamówienia: pozycja nieusunięta, z produktem DIGITAL, który ma
 * aktywny plik albo link, i bez wiersza dostarczenia. Termin i limit z ustawień firmy w chwili utworzenia (późniejsza
 * zmiana ustawień nie przestawia wysłanych linków). `db` musi być klientem firmy (createOrgClient / prismaForOrg).
 * Granica „od kiedy”: zamówienie utworzone przed włączeniem modułu nie dostaje nic, a pozycja produktu, który
 * w chwili utworzenia zamówienia nie miał żadnego pliku, nie dostaje linku (`plikiProduktowOd`).
 */
export async function przygotujDostarczenia(db: PrismaClient, orderId: string, now = new Date(), opts: { env?: Env } = {}): Promise<WynikPrzygotowania> {
  const wynik: WynikPrzygotowania = { nowe: [], istniejace: 0, pominiete: null, bledy: [] }
  const organizationId = organizationIdOf(db)
  const ust = await ustawieniaFirmy(db)
  if (!ust.wlaczone || !ust.wlaczoneOd) return { ...wynik, pominiete: 'modul-wylaczony' }
  const order = await db.order.findUnique({
    where: { id: orderId },
    select: { id: true, status: true, paymentState: true, createdAt: true, lines: { where: { removed: false, productId: { not: null } }, select: { id: true, productId: true, qty: true, qtyRejected: true } } },
  })
  if (!order) return { ...wynik, pominiete: 'brak-zamowienia' }
  if (order.status === 'ANULOWANE') return { ...wynik, pominiete: 'anulowane' }
  if (order.paymentState !== 'PAID') return { ...wynik, pominiete: 'nieoplacone' }
  if (order.createdAt < ust.wlaczoneOd) return { ...wynik, pominiete: 'sprzed-wlaczenia' }
  // pozycja w całości odrzucona przy akceptacji (Empik) nie jest sprzedana
  const linie = order.lines.filter((l) => l.qty - l.qtyRejected > 0)
  if (!linie.length) return wynik
  const pliki = await plikiProduktowOd(db, [...new Set(linie.map((l) => l.productId!))])
  const kandydaci = linie.filter((l) => liniaPoPliku(pliki, l.productId, order.createdAt))
  if (!kandydaci.length) return wynik
  const juz = new Set((await db.digitalDelivery.findMany({ where: { orderLineId: { in: kandydaci.map((l) => l.id) } }, select: { orderLineId: true } })).map((d) => d.orderLineId))
  for (const l of kandydaci) {
    if (juz.has(l.id)) {
      wynik.istniejace++
      continue
    }
    try {
      const id = randomUUID()
      const t = nowyToken(organizationId, id, opts.env)
      const expiresAt = terminOd(now, ust.waznoscDni)
      await db.digitalDelivery.create({
        data: {
          id,
          orderId: order.id,
          orderLineId: l.id,
          productId: l.productId!,
          tokenHash: t.tokenHash,
          sealedToken: t.sealedToken,
          sealedIv: t.sealedIv,
          sealedTag: t.sealedTag,
          keyVersion: t.keyVersion,
          expiresAt,
          maxDownloads: ust.limitPobran,
          createdAt: now,
        },
      })
      wynik.nowe.push({ id, orderLineId: l.id, productId: l.productId!, token: t.token, expiresAt, maxDownloads: ust.limitPobran })
    } catch (e) {
      // równoległe przygotowanie tej samej pozycji (drugi przebieg workera): wiersz już jest, to nie błąd
      if (czyKonfliktUnikalnosci(e)) wynik.istniejace++
      else wynik.bledy.push({ orderLineId: l.id, blad: e instanceof Error ? e.message.slice(0, 300) : 'błąd zapisu' })
    }
  }
  return wynik
}

/** Dostarczenia zamówienia do karty zamówienia (bez tokenu i szyfrogramu). */
export async function dostarczeniaZamowienia(db: Db, orderId: string) {
  return db.digitalDelivery.findMany({
    where: { orderId },
    select: { id: true, orderLineId: true, productId: true, expiresAt: true, maxDownloads: true, downloads: true, lastDownloadAt: true, sentAt: true, revokedAt: true, createdAt: true, updatedAt: true },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
  })
}

export interface TokenDoWysylki {
  id: string
  orderId: string
  orderLineId: string
  productId: string
  token: string
  /** skrót wysyłanego tokenu: `oznaczWyslane` oznacza wiersz tylko, gdy w bazie jest dalej ten sam link */
  tokenHash: string
  expiresAt: Date
  maxDownloads: number
  downloads: number
}

/**
 * Dlaczego linku nie da się teraz wysłać. Trwałe z woli sklepu (bez alertu): anulowane, unieważniony, pozycja usunięta
 * albo w całości odrzucona,
 * już wysłany, brak wiersza. Trwałe bez woli sklepu (alert): wygasły przed wysyłką. Chwilowe: produkt nie ma w tej
 * chwili aktywnego pliku (sklep go podmienia), więc mail z martwym linkiem nie wychodzi.
 */
export type PowodBezTokenu = 'brak' | 'anulowane' | 'uniewazniony' | 'pozycja-usunieta' | 'wygasly' | 'wyslany' | 'bez-pliku'

export type WynikTokenu = ({ ok: true } & TokenDoWysylki) | { ok: false; powod: PowodBezTokenu }

/**
 * Token do linku w mailu (worker poczty): odszyfrowany szyfrogram dostarczenia albo powód, dla którego link nie nadaje
 * się do wysłania (`PowodBezTokenu`).
 */
export async function tokenDoWysylki(db: PrismaClient, deliveryId: string, now = new Date(), opts: { env?: Env } = {}): Promise<WynikTokenu> {
  const d = await db.digitalDelivery.findUnique({ where: { id: deliveryId }, include: { order: { select: { status: true } }, orderLine: { select: POZYCJA_SPRZEDANA_SEL } } })
  if (!d) return { ok: false, powod: 'brak' }
  if (d.order.status === 'ANULOWANE') return { ok: false, powod: 'anulowane' }
  if (d.revokedAt) return { ok: false, powod: 'uniewazniony' }
  // pozycja usunięta albo w całości odrzucona: towaru nie sprzedajemy, link nie wychodzi
  if (!pozycjaSprzedana(d.orderLine)) return { ok: false, powod: 'pozycja-usunieta' }
  if (d.expiresAt <= now) return { ok: false, powod: 'wygasly' }
  if (d.sentAt) return { ok: false, powod: 'wyslany' }
  const token = odpieczetujToken(organizationIdOf(db), d, opts.env)
  if (!token) return { ok: false, powod: 'wyslany' }
  if (!(await db.digitalAsset.findFirst({ where: { productId: d.productId, active: true }, select: { id: true } }))) return { ok: false, powod: 'bez-pliku' }
  return { ok: true, id: d.id, orderId: d.orderId, orderLineId: d.orderLineId, productId: d.productId, token, tokenHash: d.tokenHash, expiresAt: d.expiresAt, maxDownloads: d.maxDownloads, downloads: d.downloads }
}

/**
 * Po udanej wysyłce: czas wysłania, szyfrogram tokenu znika (w bazie zostaje tylko skrót), wpis w historii zamówienia.
 * Idempotentne: drugie wywołanie dla wysłanego już wiersza nic nie robi. `tokenHash` = skrót tokenu, który wyszedł
 * w mailu: gdy w międzyczasie „Wyślij ponownie” podmieniło link, wiersz zostaje niewysłany (nowy link dostanie własny
 * mail), zamiast oznaczyć jako wysłany link, którego klient nie dostał. Zwraca, czy oznaczono.
 */
export async function oznaczWyslane(db: Db, deliveryId: string, now = new Date(), actorId = AKTOR_CYFROWE, tokenHash?: string, opts: { bezZdarzenia?: boolean } = {}): Promise<boolean> {
  const d = await db.digitalDelivery.findUnique({ where: { id: deliveryId }, select: { id: true, orderId: true, orderLineId: true, sentAt: true } })
  if (!d) return false
  const r = await db.digitalDelivery.updateMany({ where: { id: d.id, sentAt: null, ...(tokenHash ? { tokenHash } : {}) }, data: { sentAt: now, ...BEZ_SZYFROGRAMU } })
  if (!r.count) return false
  if (!opts.bezZdarzenia) await db.orderEvent.create({ data: { orderId: d.orderId, kind: ZDARZENIE_WYSLANE, actorId, createdAt: now, data: { pozycja: d.orderLineId } } })
  await zamknijAlertyLinku(db, d.id, d.orderId, now)
  return true
}

/** Link czekający na mail (wiersz bez `sentAt`) do uzgodnienia z wysyłką. */
export interface LinkDoUzgodnienia {
  id: string
  orderId: string
  orderLineId: string
  tokenHash: string
}

/**
 * Uzgodnienie po awarii między zapisem „mail wysłany” a `oznaczWyslane` (proces przerwany albo błąd zapisu): wpis
 * wysyłki jest SENT, plan zakończony, a link dalej bez `sentAt` i z szyfrogramem. Link, którego plan dla BIEŻĄCEJ
 * wersji (okazja `link:<id>:<wersja>`) skończył się wysłaniem, dostaje `sentAt` z chwili wysłania z wpisu i traci
 * szyfrogram przez `oznaczWyslane` (z warunkiem na ten sam skrót). Wynik niepewny (UNCERTAIN) nie domyka: nie wiadomo,
 * czy mail doszedł, decyduje biuro. Wpis w historii zamówienia tylko wtedy, gdy go jeszcze nie ma (wysyłka zapisuje
 * go z chwilą równą chwili wysłania z wpisu). Zwraca id domkniętych linków.
 */
export async function domknijWyslaneLinki(db: Db, linki: LinkDoUzgodnienia[]): Promise<Set<string>> {
  const domkniete = new Set<string>()
  if (!linki.length) return domkniete
  const okazje = new Map(linki.map((d) => [`link:${d.id}:${wersjaLinku(d.tokenHash)}`, d]))
  const plany = await db.plannedAction.findMany({ where: { rule: 'mail.tresc-cyfrowa', state: 'DONE', occasion: { in: [...okazje.keys()] } }, select: { id: true, occasion: true, targetId: true } })
  if (!plany.length) return domkniete
  const wpisy = await db.mailDelivery.findMany({ where: { plannedActionId: { in: plany.map((p) => p.id) }, state: 'SENT' }, select: { plannedActionId: true, sentAt: true, lastAttemptAt: true } })
  const wyslane = new Map(wpisy.map((w) => [w.plannedActionId, w]))
  for (const p of plany) {
    const d = okazje.get(p.occasion)
    const w = wyslane.get(p.id)
    if (!d || !w || d.orderId !== p.targetId) continue
    const kiedy = w.sentAt ?? w.lastAttemptAt
    if (!kiedy) continue
    const jest = await db.orderEvent.findFirst({ where: { orderId: d.orderId, kind: ZDARZENIE_WYSLANE, createdAt: kiedy, data: { path: ['pozycja'], equals: d.orderLineId } }, select: { id: true } })
    if (await oznaczWyslane(db, d.id, kiedy, AKTOR_CYFROWE, d.tokenHash, { bezZdarzenia: !!jest })) domkniete.add(d.id)
  }
  return domkniete
}

/** Rodzaj alertu błędu poczty (ALERT_BLAD w lib/poczta/wysylka.ts; import stamtąd dałby cykl modułów). */
const ALERT_BLAD_POCZTY = 'POCZTA_BLAD'

/**
 * Mail z linkiem wyszedł: otwarte alerty błędu poczty z wcześniejszych prób tego linku (np. „Plik niedostarczony”
 * przed „Wyślij ponownie”) są nieaktualne. Alert poczty ma klucz z wpisu wysyłki (`poczta:<wpis>:<rodzaj>`), a wpis
 * należy do planu z okazją `link:<id dostarczenia>:<wersja>`, więc zamykamy tylko alerty tego linku, każdej wersji.
 */
async function zamknijAlertyLinku(db: Db, deliveryId: string, orderId: string, now: Date): Promise<void> {
  const plany = await db.plannedAction.findMany({ where: { rule: 'mail.tresc-cyfrowa', targetId: orderId, occasion: { startsWith: `link:${deliveryId}:` } }, select: { id: true } })
  if (!plany.length) return
  const wpisy = await db.mailDelivery.findMany({ where: { plannedActionId: { in: plany.map((p) => p.id) } }, select: { id: true } })
  if (!wpisy.length) return
  await db.alert.updateMany({
    where: { kind: ALERT_BLAD_POCZTY, ref: orderId, closedAt: null, dedupeKey: { in: wpisy.map((w) => `poczta:${w.id}:${ALERT_BLAD_POCZTY}`) } },
    data: { closedAt: now, dedupeKey: null },
  })
}

/** Wynik akcji z karty. Jawnego tokenu tu nie ma: nowy link idzie tylko mailem (poczta bierze go z szyfrogramu). */
export type WynikZmiany = { ok: true; expiresAt: Date; maxDownloads: number } | { ok: false; powod: 'brak' | 'uniewaznione' | 'anulowane' | 'pozycja-usunieta' | 'niewyslany' }

type WierszDoNowegoLinku = { id: string; orderId: string; orderLineId: string; expiresAt: Date; maxDownloads: number; downloads: number }

/**
 * Nowy link w miejscu starego (wspólne dla „Wyślij ponownie” i przywrócenia zamówienia): nowy token, licznik od zera,
 * `sentAt` i `revokedAt` na null, termin co najmniej pełna ważność z ustawień od teraz, limit co najmniej limit
 * z ustawień. Warunek w UPDATE: zamówienie nieanulowane i pozycja nieusunięta (anulowanie równoległe wygrywa).
 * Wpis w historii zamówienia. Zwraca termin i limit albo null, gdy warunek nie przeszedł.
 */
async function nowyLinkWTx(
  tx: Db,
  d: WierszDoNowegoLinku,
  t: TokenZapieczetowany,
  ust: UstawieniaCyfrowe,
  p: { actorId: string; now: Date; przywrocone?: boolean },
): Promise<{ expiresAt: Date; maxDownloads: number } | null> {
  const pelny = terminOd(p.now, ust.waznoscDni)
  const expiresAt = d.expiresAt > pelny ? d.expiresAt : pelny
  const maxDownloads = Math.max(d.maxDownloads, ust.limitPobran)
  const r = await tx.digitalDelivery.updateMany({
    where: { id: d.id, order: { status: { not: 'ANULOWANE' } }, orderLine: { removed: false } },
    data: { tokenHash: t.tokenHash, sealedToken: t.sealedToken, sealedIv: t.sealedIv, sealedTag: t.sealedTag, keyVersion: t.keyVersion, expiresAt, maxDownloads, downloads: 0, sentAt: null, revokedAt: null },
  })
  if (!r.count) return null
  await tx.orderEvent.create({
    data: { orderId: d.orderId, kind: ZDARZENIE_NOWY_LINK, actorId: p.actorId, createdAt: p.now, data: { pozycja: d.orderLineId, pobranoWczesniej: d.downloads, wazneDo: expiresAt.toISOString(), ...(p.przywrocone ? { przywrocone: true } : {}) } },
  })
  return { expiresAt, maxDownloads }
}

/**
 * „Wyślij ponownie” z karty zamówienia: nowy token (stary link od razu przestaje działać, bo zmienia się skrót),
 * licznik pobrań od zera, termin co najmniej pełna ważność z ustawień od teraz, limit co najmniej limit z ustawień.
 * `sentAt` wraca do null, więc poczta wyśle nowy link. Link unieważniony przy zamówieniu, które dziś nie jest
 * anulowane (przywrócone po anulowaniu), też dostaje nowy link. Anulowane zamówienie albo pozycja usunięta albo
 * w całości odrzucona = odmowa.
 */
export async function wyslijPonownie(db: PrismaClient, deliveryId: string, p: { actorId: string; now?: Date; env?: Env }): Promise<WynikZmiany> {
  const now = p.now ?? new Date()
  const organizationId = organizationIdOf(db)
  const d = await db.digitalDelivery.findUnique({ where: { id: deliveryId }, include: { order: { select: { status: true } }, orderLine: { select: POZYCJA_SPRZEDANA_SEL } } })
  if (!d) return { ok: false, powod: 'brak' }
  if (d.order.status === 'ANULOWANE') return { ok: false, powod: 'anulowane' }
  if (!pozycjaSprzedana(d.orderLine)) return { ok: false, powod: 'pozycja-usunieta' }
  const ust = await ustawieniaFirmy(db)
  const t = nowyToken(organizationId, d.id, p.env)
  return db.$transaction(async (tx): Promise<WynikZmiany> => {
    const w = await nowyLinkWTx(tx, d, t, ust, { actorId: p.actorId, now })
    return w ? { ok: true, ...w } : { ok: false, powod: 'anulowane' }
  })
}

/**
 * Przywrócenie zamówienia po anulowaniu (rdzeń, w transakcji przywrócenia): opłacone zamówienie dostaje nowe linki
 * w miejsce unieważnionych tą samą drogą co „Wyślij ponownie”, więc plan akcji wyśle je mailem. Jawny token nie
 * wychodzi poza szyfrogram wiersza. Błąd jednego linku (np. brak klucza sekretów) nie zatrzymuje przywrócenia
 * zamówienia: wraca w `bledy`, link zostaje unieważniony, a biuro ma „Wyślij ponownie” na karcie.
 */
export async function przywrocLinki(tx: Db, order: { id: string; organizationId: string }, p: { actorId: string; now: Date; env?: Env }): Promise<{ przywrocone: number; bledy: number }> {
  // pozycja w całości odrzucona nie dostaje nowego linku (nie jest sprzedana)
  const wiersze = (
    await tx.digitalDelivery.findMany({
      where: { orderId: order.id, revokedAt: { not: null }, orderLine: { removed: false } },
      select: { id: true, orderId: true, orderLineId: true, expiresAt: true, maxDownloads: true, downloads: true, orderLine: { select: POZYCJA_SPRZEDANA_SEL } },
    })
  ).filter((d) => pozycjaSprzedana(d.orderLine))
  if (!wiersze.length) return { przywrocone: 0, bledy: 0 }
  const ust = await ustawieniaFirmy(tx)
  let przywrocone = 0
  let bledy = 0
  for (const d of wiersze) {
    let t: TokenZapieczetowany
    try {
      // sam token (bez zapisu w bazie): błąd klucza nie może przerwać transakcji przywrócenia
      t = nowyToken(order.organizationId, d.id, p.env)
    } catch {
      bledy++
      continue
    }
    if (await nowyLinkWTx(tx, d, t, ust, { actorId: p.actorId, now: p.now, przywrocone: true })) przywrocone++
  }
  return { przywrocone, bledy }
}

/**
 * „Przedłuż” z karty zamówienia: termin od późniejszej z dat (obecny termin albo teraz) o `dni` (domyślnie ważność
 * z ustawień) i opcjonalnie dodatkowe pobrania. Token bez zmian (klient używa tego samego linku). Link, którego mail
 * nie wyszedł, a który wygasł albo nie ma już zapisanego tokenu, dostaje odmowę `niewyslany`: przedłużenie nie wyśle
 * maila (ta sama wersja linku, a bez tokenu poczta nie ma z czego zbudować linku), pomaga tylko „Wyślij ponownie”.
 */
export async function przedluz(db: PrismaClient, deliveryId: string, p: { actorId: string; now?: Date; dni?: number; dodatkowePobrania?: number }): Promise<WynikZmiany> {
  const now = p.now ?? new Date()
  const d = await db.digitalDelivery.findUnique({ where: { id: deliveryId }, include: { order: { select: { status: true } }, orderLine: { select: POZYCJA_SPRZEDANA_SEL } } })
  if (!d) return { ok: false, powod: 'brak' }
  if (d.revokedAt) return { ok: false, powod: 'uniewaznione' }
  if (d.order.status === 'ANULOWANE') return { ok: false, powod: 'anulowane' }
  if (!pozycjaSprzedana(d.orderLine)) return { ok: false, powod: 'pozycja-usunieta' }
  if (!d.sentAt && (d.expiresAt <= now || d.keyVersion === null)) return { ok: false, powod: 'niewyslany' }
  const dni = p.dni !== undefined && Number.isInteger(p.dni) && p.dni >= 1 && p.dni <= 365 ? p.dni : (await ustawieniaFirmy(db)).waznoscDni
  const dodatkowe = p.dodatkowePobrania !== undefined && Number.isInteger(p.dodatkowePobrania) && p.dodatkowePobrania > 0 ? Math.min(p.dodatkowePobrania, 100) : 0
  const od = d.expiresAt > now ? d.expiresAt : now
  const expiresAt = terminOd(od, dni)
  const maxDownloads = d.maxDownloads + dodatkowe
  return db.$transaction(async (tx): Promise<WynikZmiany> => {
    const r = await tx.digitalDelivery.updateMany({ where: { id: d.id, revokedAt: null }, data: { expiresAt, ...(dodatkowe ? { maxDownloads: { increment: dodatkowe } } : {}) } })
    if (!r.count) return { ok: false, powod: 'uniewaznione' }
    await tx.orderEvent.create({ data: { orderId: d.orderId, kind: ZDARZENIE_PRZEDLUZONE, actorId: p.actorId, createdAt: now, data: { pozycja: d.orderLineId, wazneDo: expiresAt.toISOString(), dodatkowePobrania: dodatkowe } } })
    return { ok: true, expiresAt, maxDownloads }
  })
}

/**
 * Unieważnia wszystkie linki zamówienia (anulowanie): `revokedAt`, szyfrogram znika. Działa w transakcji
 * wywołującego (np. anulowanie w rdzeniu). Idempotentne; zwraca liczbę unieważnionych.
 */
export async function uniewaznij(db: Db, orderId: string, now = new Date(), actorId = AKTOR_CYFROWE): Promise<number> {
  const r = await db.digitalDelivery.updateMany({ where: { orderId, revokedAt: null }, data: { revokedAt: now, ...BEZ_SZYFROGRAMU } })
  if (r.count) await db.orderEvent.create({ data: { orderId, kind: ZDARZENIE_UNIEWAZNIONE, actorId, createdAt: now, data: { linki: r.count } } })
  return r.count
}

/**
 * Sprzątanie (worker, raz na dobę per firma): szyfrogram tokenu znika z linków wygasłych i unieważnionych, których
 * już nikt nie wyśle. Wiersze zostają (historia dostarczenia). Zwraca liczbę wyczyszczonych.
 */
export async function sprzatajTokeny(db: Db, now = new Date()): Promise<number> {
  const r = await db.digitalDelivery.updateMany({ where: { sealedToken: { not: null }, OR: [{ expiresAt: { lte: now } }, { revokedAt: { not: null } }] }, data: BEZ_SZYFROGRAMU })
  return r.count
}
