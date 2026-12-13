// Zasady rezerwacji → „Zastosuj także do nieopłaconych już złożonych”. Zmiana zasad liczy terminy tylko
// zamówieniom przyjmowanym od zapisu (`termsFor` przy przyjęciu), więc towar starszych nieopłaconych zostałby
// zablokowany do starego terminu. Tu: podgląd, które zamówienia skrócą terminy, i wykonanie dla wybranych.
//
// Kandydat: „Nowe”, nieopłacone (UNPAID, bez częściowej wpłaty), bez wpłaty zapisanej na karcie i z kanału, bez faktury
// w drodze, z terminem anulowania jeszcze przed nami, bez zdarzenia w historii, po którym termin liczy się od innej chwili niż
// złożenie (`ZDARZENIA_INNEJ_PODSTAWY`). Przeliczenie: `przeliczTerminy` (tylko skrócenie, zapas jednego
// dnia roboczego). Wykonanie: każde zamówienie w osobnej transakcji pod blokadą zamówienia, warunki sprawdzone jeszcze
// raz na świeżym odczycie; błąd jednego nie zatrzymuje reszty; zmiana zasad w trakcie przerywa pętlę (reszta zostaje
// bez zmian, wynik mówi, ile skrócono przed zmianą); ponowne wykonanie nic nie zmienia (idempotentne).
// Zapis: zamówienie, wpis w historii zamówienia (`TERMINY_SKROCONE`) i w AuditLog z id osoby.
// Klient bazy z RLS firmy: widzi i zmienia wyłącznie zamówienia własnej firmy.
import type { Order } from '@prisma/client'
import { lockOrderById } from './brakuje'
import { flagsOf } from './rezerwacja'
import { getPolicyVersioned, type Policy } from './polityka'
import { przeliczTerminy, type PowodBezZmian } from './skrocenie-terminow'
import { runTx, type Db, type Tx } from './stan'
import { wplataKlienta } from './wplata-klienta'
import { ZDARZENIE_POBRANIE_COFNIETE } from './zamowienia'

export const ZDARZENIE_TERMINY_SKROCONE = 'TERMINY_SKROCONE'
export const AUDIT_TERMINY_SKROCONE = 'OrderTerms'

/** Komunikat dla człowieka, panel pokazuje go bez zmian. */
export const ZASADY_ZMIENIONE = 'Zasady rezerwacji zmieniły się od podglądu. Odśwież ekran i sprawdź listę jeszcze raz.'

/**
 * Zdarzenia w historii zamówienia, po których termin płatności liczy się od innej chwili niż złożenie: przywrócenie
 * w kanale po anulowaniu (`reactivateInTx`, termin od chwili przywrócenia), pobranie zmienione na nieopłacone (termin
 * od chwili zmiany) i wyjaśnienie z nowym terminem płatności (`WYJASNIONE` z `terminPlatnosci`). Otwarcie po nieudanej
 * płatności online (`NIEUDANA_PLATNOSC_OTWARTE`) liczy od złożenia, więc takie zamówienie zostaje kandydatem.
 */
export const ZDARZENIA_INNEJ_PODSTAWY = ['PRZYWROCONE_W_KANALE', ZDARZENIE_POBRANIE_COFNIETE] as const
const WYJASNIONE = 'WYJASNIONE'

/** Zamówienia (z `ids`), które mają w historii zdarzenie innej podstawy terminu. Jedno zapytanie. */
async function zInnaPodstawa(db: Db | Tx, ids: readonly string[]): Promise<Set<string>> {
  if (!ids.length) return new Set()
  const ev = await db.orderEvent.findMany({ where: { orderId: { in: [...ids] }, kind: { in: [...ZDARZENIA_INNEJ_PODSTAWY, WYJASNIONE] } }, select: { orderId: true, kind: true, data: true } })
  const wynik = new Set<string>()
  for (const e of ev) {
    if (e.kind !== WYJASNIONE) wynik.add(e.orderId)
    else if (e.data && typeof e.data === 'object' && !Array.isArray(e.data) && typeof (e.data as Record<string, unknown>)['terminPlatnosci'] === 'string') wynik.add(e.orderId)
  }
  return wynik
}

export interface PozycjaSkrocenia {
  id: string
  externalId: string
  channelNumber: string | null
  createdAtChannel: Date
  staryTermin: Date
  nowyTermin: Date
  /** sztuki (jednostki magazynowe) trzymane teraz przez aktywne rezerwacje zamówienia */
  sztuk: number
  /** termin z bieżących zasad już minął: zamówienie anuluje się po zapasie (także w sklepie) */
  poTerminie: boolean
  zapas: boolean
  /** klient dostał już przypomnienie z dotychczasowym terminem anulowania na piśmie (`reminderSentAt`) */
  przypomnienieWyslane: boolean
}

export interface PodgladSkrocenia {
  pozycje: PozycjaSkrocenia[]
  /** nieopłacone „Nowe” pominięte, z powodem (do jednej linii pod listą) */
  pominiete: { wplata: number; innaPodstawa: number; fakturaWDrodze: number }
  /** wersja zasad, z których policzono podgląd; wykonanie odmawia, gdy zasady zmieniły się w międzyczasie */
  wersja: string
}

export type PowodPominiecia = PowodBezZmian | 'nie-nowe-nieoplacone' | 'wplata' | 'faktura-w-drodze' | 'po-terminie'

export interface WynikSkrocenia {
  skrocone: string[]
  pominiete: { id: string; powod: PowodPominiecia }[]
  bledy: { id: string; komunikat: string }[]
  /** zasady zmieniły się w trakcie: pętla przerwana, zamówienia po zmianie zostały bez zmian */
  przerwaneZmianaZasad?: true
}

type Kandydat = Pick<Order, 'id' | 'status' | 'paymentState' | 'flags' | 'createdAtChannel' | 'termsSeasonMode' | 'remindAt' | 'reminderSentAt' | 'reservationDeadline' | 'cancelReason'>

/** Wejście czystej funkcji przeliczenia z wiersza zamówienia. */
const doPrzeliczenia = (o: Kandydat) => ({ ...o, nieudanaPlatnoscOnline: flagsOf(o).nieudanaPlatnoscOnline === true })

/** Warunki z bazy wspólne dla podglądu i wykonania (wykonanie sprawdza je jeszcze raz pod blokadą). */
const warunekKandydata = (now: Date) => ({ status: 'NOWE' as const, paymentState: 'UNPAID' as const, reservationDeadline: { gt: now } })

/** Dlaczego kandydat nie dostaje skrócenia przed samym przeliczeniem (null = do przeliczenia). */
async function powodPrzed(tx: Tx, o: Kandydat, now: Date): Promise<PowodPominiecia | null> {
  if (o.status !== 'NOWE' || o.paymentState !== 'UNPAID' || o.cancelReason) return 'nie-nowe-nieoplacone'
  if (!o.reservationDeadline || o.reservationDeadline <= now) return 'po-terminie'
  if ((await tx.reservation.count({ where: { orderId: o.id, state: 'CONSUMING' } })) > 0) return 'faktura-w-drodze'
  if (await wplataKlienta(tx, o)) return 'wplata'
  if ((await zInnaPodstawa(tx, [o.id])).size) return 'inna-podstawa'
  return null
}

export async function podgladSkrocenia(db: Db, now: Date = new Date()): Promise<PodgladSkrocenia> {
  const { policy, version } = await getPolicyVersioned(db)
  const kandydaci = await db.order.findMany({
    where: warunekKandydata(now),
    select: { id: true, externalId: true, channelNumber: true, status: true, paymentState: true, flags: true, createdAtChannel: true, termsSeasonMode: true, remindAt: true, reminderSentAt: true, reservationDeadline: true, cancelReason: true },
    orderBy: [{ reservationDeadline: 'asc' }, { createdAtChannel: 'asc' }],
  })
  const pominiete = { wplata: 0, innaPodstawa: 0, fakturaWDrodze: 0 }
  // zbiorczo zamiast dwóch zapytań na zamówienie: faktura w drodze i wpisy wpłat; wpłatę liczy wplataKlienta
  // (zwroty odejmują), tylko dla zamówień z jakimkolwiek wpisem
  const ids = kandydaci.map((o) => o.id)
  const [wDrodze, zWpisem, innaPodstawa] = ids.length
    ? await Promise.all([
        db.reservation.findMany({ where: { orderId: { in: ids }, state: 'CONSUMING' }, select: { orderId: true }, distinct: ['orderId'] }),
        db.orderPayment.findMany({ where: { orderId: { in: ids } }, select: { orderId: true }, distinct: ['orderId'] }),
        zInnaPodstawa(db, ids),
      ])
    : [[], [], new Set<string>()]
  const fakturaWDrodze = new Set(wDrodze.map((r) => r.orderId))
  const maWpis = new Set(zWpisem.map((r) => r.orderId))
  const doZmiany: { o: (typeof kandydaci)[number]; r: Extract<ReturnType<typeof przeliczTerminy>, { zmiana: true }> }[] = []
  for (const o of kandydaci) {
    if (o.cancelReason) continue
    if (fakturaWDrodze.has(o.id)) {
      pominiete.fakturaWDrodze++
      continue
    }
    if (maWpis.has(o.id) && (await wplataKlienta(db as unknown as Tx, o))) {
      pominiete.wplata++
      continue
    }
    if (innaPodstawa.has(o.id)) {
      pominiete.innaPodstawa++
      continue
    }
    const r = przeliczTerminy(doPrzeliczenia(o), policy, now)
    if (!r.zmiana) {
      if (r.powod === 'inna-podstawa') pominiete.innaPodstawa++
      continue
    }
    doZmiany.push({ o, r })
  }
  const sztuki = doZmiany.length
    ? await db.reservation.groupBy({ by: ['orderId'], where: { orderId: { in: doZmiany.map((z) => z.o.id) }, state: 'ACTIVE' }, _sum: { qtyBase: true } })
    : []
  const sztukZam = new Map(sztuki.map((s) => [s.orderId, s._sum.qtyBase ?? 0]))
  const pozycje = doZmiany
    .map(({ o, r }) => ({
      id: o.id,
      externalId: o.externalId,
      channelNumber: o.channelNumber,
      createdAtChannel: o.createdAtChannel,
      staryTermin: o.reservationDeadline!,
      nowyTermin: r.reservationDeadline,
      sztuk: sztukZam.get(o.id) ?? 0,
      poTerminie: r.poTerminie,
      zapas: r.zapas,
      przypomnienieWyslane: o.reminderSentAt !== null,
    }))
    .sort((x, y) => x.nowyTermin.getTime() - y.nowyTermin.getTime() || x.createdAtChannel.getTime() - y.createdAtChannel.getTime())
  return { pozycje, pominiete, wersja: version }
}

/**
 * Skrócenie terminów wybranych zamówień. `oczekiwanaWersja` z podglądu: inna wersja zasad przed pętlą = odmowa całości
 * (`ZASADY_ZMIENIONE`), bo osoba zatwierdzała listę policzoną z innych liczb; zmiana w trakcie pętli przerywa ją
 * (`przerwaneZmianaZasad`), a już skrócone zostają skrócone.
 */
export async function zastosujSkrocenie(db: Db, ids: readonly string[], actorId: string, oczekiwanaWersja: string, now: Date = new Date()): Promise<WynikSkrocenia> {
  const { version } = await getPolicyVersioned(db)
  if (version !== oczekiwanaWersja) throw new Error(ZASADY_ZMIENIONE)
  const wynik: WynikSkrocenia = { skrocone: [], pominiete: [], bledy: [] }
  for (const id of [...new Set(ids)]) {
    try {
      const r = await runTx(db, (tx) => skrocJedno(tx, id, actorId, oczekiwanaWersja, now))
      if (r === 'skrocone') wynik.skrocone.push(id)
      else wynik.pominiete.push({ id, powod: r })
    } catch (e) {
      const komunikat = e instanceof Error ? e.message : String(e)
      // zasady zmieniły się w trakcie: dalsze zamówienia liczyłyby się z innych liczb niż zatwierdzona lista
      if (komunikat === ZASADY_ZMIENIONE) {
        wynik.przerwaneZmianaZasad = true
        break
      }
      wynik.bledy.push({ id, komunikat })
    }
  }
  return wynik
}

async function skrocJedno(tx: Tx, id: string, actorId: string, wersja: string, now: Date): Promise<'skrocone' | PowodPominiecia> {
  // RLS: zamówienie innej firmy jest niewidoczne, findUniqueOrThrow rzuca, a wynik trafia do błędów tego jednego
  const o = await lockOrderById(tx, id)
  const { policy, version } = await getPolicyVersioned(tx)
  if (version !== wersja) throw new Error(ZASADY_ZMIENIONE)
  const przed = await powodPrzed(tx, o, now)
  if (przed) return przed
  const r = przeliczTerminy(doPrzeliczenia(o), policy as Policy, now)
  if (!r.zmiana) return r.powod
  const before = { reservationDeadline: o.reservationDeadline!.toISOString(), remindAt: o.remindAt?.toISOString() ?? null, termsSeasonMode: o.termsSeasonMode }
  const after = { reservationDeadline: r.reservationDeadline.toISOString(), remindAt: r.remindAt?.toISOString() ?? null, termsSeasonMode: r.seasonMode }
  // tryb, którym policzono nowy termin: dalsze przeliczenia (zmiana płatności, mail z przypomnieniem) liczą tym samym
  await tx.order.update({ where: { id }, data: { reservationDeadline: r.reservationDeadline, remindAt: r.remindAt, termsSeasonMode: r.seasonMode } })
  await tx.orderEvent.create({
    data: {
      orderId: id,
      kind: ZDARZENIE_TERMINY_SKROCONE,
      actorId,
      data: { zTerminu: before.reservationDeadline, naTermin: after.reservationDeadline, zPrzypomnienia: before.remindAt, naPrzypomnienie: after.remindAt, ...(r.zapas ? { zapas: true } : {}), ...(r.poTerminie ? { poTerminie: true } : {}) },
    },
  })
  await tx.auditLog.create({ data: { entity: AUDIT_TERMINY_SKROCONE, entityId: id, actorId, before, after } })
  return 'skrocone'
}
