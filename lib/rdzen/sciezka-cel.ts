// Zdejmowanie trwałego celu ścieżki zamówienia (`flags.celSciezki`, lib/rdzen/sciezka.ts) i czekającego statusu firmy
// (`flags.statusFirmySciezki`) w transakcjach rdzenia, które zamówienie zatrzymują albo cofają: anulowanie
// (`cancelInTx`), „Do wyjaśnienia” (`setClarify`), cofnięcie zbierania (`moveOrderInTx` na „Do realizacji”), „Nie
// spakowano” na stanowisku, reklamacja i cofnięcie statusu z karty albo automatu. Zdjęcie idzie w tej samej transakcji
// co zmiana statusu: gdy rdzeń zmianę odrzuci, cel zostaje. Zawsze pod blokadą zamówienia (bierze ją sama funkcja),
// a zapis to łatka JSON na tych kluczach, więc równoległa zmiana innej flagi nie ginie.
//
// Decyzja osoby, która cofa zamówienie przed „Spakowane” (przerwane zbieranie, „Nie spakowano”, cofnięcie statusu),
// dostaje dodatkowo wpis SCIEZKA_WSTRZYMANA w historii, gdy zamówienie ma etykietę: automat po etykiecie
// (`kontynuujSciezki`, lista zamówień z etykietą przed „Spakowane”) takiego zamówienia już sam nie spakuje. Spakować
// można ręcznie („Spakuj” na karcie, stanowisko) albo przyciskiem „Domknij” na liście kontrolnej.
// Lekki moduł: tylko flagi i zapisy w transakcji wołającego, bez importów rdzenia zamówień (bez cykli).
import type { Order, OrderStatus } from '@prisma/client'
import { flagsOf } from './rezerwacja'
import { RANGA_STATUSU, SCIEZKA_ZATRZYMANA } from './sciezka-alerty'
import { advisoryLock, orderLockKey, type Db, type Tx } from './stan'

/** Zdarzenie: osoba wstrzymała automatyczne dokończenie (automat po etykiecie pomija to zamówienie). */
export const SCIEZKA_WSTRZYMANA = 'SCIEZKA_WSTRZYMANA'

/** Statusy, w których zamówienie z etykietą bierze automat po etykiecie (przed „Spakowane”). */
const PRZED_SPAKOWANIEM: readonly OrderStatus[] = ['DO_REALIZACJI', 'ZBIERANIE', 'ZEBRANE']

export interface Wstrzymanie {
  actorId: string
  /** Krótko, dla historii karty: co zrobiła osoba („Przerwane zbieranie”, „Nie spakowano na stanowisku”). */
  powod: string
  now: Date
}

/** Blokada zamówienia w transakcji wołającego (ponowne wzięcie w tej samej transakcji nic nie kosztuje). */
async function zablokujZamowienie(tx: Tx, orderId: string): Promise<boolean> {
  const k = await tx.order.findUnique({ where: { id: orderId }, select: { organizationId: true, channel: true, channelAccountId: true, externalId: true } })
  if (!k) return false
  await advisoryLock(tx, orderLockKey(k))
  return true
}

/** Łatka flag: tylko podane klucze, reszta `flags` bez zmian (bez zapisu całości odczytanej wcześniej). */
async function latkaFlag(tx: Tx, orderId: string, latka: Record<string, null>): Promise<void> {
  await tx.$executeRaw`UPDATE "Order" SET flags = (CASE WHEN jsonb_typeof(flags) = 'object' THEN flags ELSE '{}'::jsonb END) || ${JSON.stringify(latka)}::jsonb, "updatedAt" = now() WHERE id = ${orderId}`
}

/**
 * Czy osoba wstrzymała automat po etykiecie dla bieżącej etykiety: wpis SCIEZKA_WSTRZYMANA nie starszy niż najnowsza
 * przesyłka UTWORZONA (bez przesyłki: dowolny wpis). Nowa etykieta utworzona po wstrzymaniu je znosi.
 */
export async function wstrzymanyTx(tx: Tx | Db, orderId: string): Promise<boolean> {
  const p = await tx.shipment.findFirst({ where: { orderId, state: 'UTWORZONA' }, orderBy: { createdAt: 'desc' }, select: { createdAt: true } })
  const e = await tx.orderEvent.findFirst({ where: { orderId, kind: SCIEZKA_WSTRZYMANA, ...(p ? { createdAt: { gte: p.createdAt } } : {}) }, select: { id: true } })
  return !!e
}

/**
 * Zdejmuje cel ścieżki i czekający status firmy w transakcji wołającego (po jego zapisie statusu), pod blokadą
 * zamówienia (kolejność blokad wołającego: pakowanie → zamówienie). Z `wstrzymaj` i statusem przed „Spakowane”
 * zapisuje SCIEZKA_WSTRZYMANA, gdy był cel albo zamówienie ma utworzoną przesyłkę. Zwraca, czy cel był aktywny.
 */
export async function zdejmijCelSciezkiTx(tx: Tx, orderId: string, o: { wstrzymaj?: Wstrzymanie } = {}): Promise<boolean> {
  if (!(await zablokujZamowienie(tx, orderId))) return false
  const cur = await tx.order.findUnique({ where: { id: orderId }, select: { flags: true, status: true } })
  if (!cur) return false
  const f = flagsOf(cur)
  const byl = !!f.celSciezki?.aktywny
  if (f.celSciezki || f.statusFirmySciezki) await latkaFlag(tx, orderId, { celSciezki: null, statusFirmySciezki: null })
  const w = o.wstrzymaj
  if (w && PRZED_SPAKOWANIEM.includes(cur.status)) {
    const przesylka = await tx.shipment.findFirst({ where: { orderId, state: 'UTWORZONA' }, orderBy: { createdAt: 'desc' }, select: { createdAt: true } })
    // ta sama etykieta już wstrzymana (np. „Nie spakowano” i cofnięcie zbierania w jednej transakcji): bez drugiego wpisu
    const juz = !byl && przesylka ? await tx.orderEvent.findFirst({ where: { orderId, kind: SCIEZKA_WSTRZYMANA, createdAt: { gte: przesylka.createdAt } }, select: { id: true } }) : null
    if ((byl || przesylka) && !juz) {
      await tx.orderEvent.create({ data: { orderId, kind: SCIEZKA_WSTRZYMANA, actorId: w.actorId, data: { powod: w.powod.slice(0, 200), ...(byl ? { cel: f.celSciezki!.cel } : {}) } } })
      // alert „pakowanie niedomknięte” tego zamówienia nie dotyczy już automatu: o pakowaniu zdecyduje osoba
      await tx.alert.updateMany({ where: { kind: SCIEZKA_ZATRZYMANA, ref: orderId, closedAt: null }, data: { closedAt: w.now } })
    }
  }
  return byl
}

/**
 * Cel osiągnięty dowolną drogą (ręczny przycisk, stanowisko, automat dokończenia, akcja automatyczna): po zmianie
 * statusu na `na` zdejmuje zapisany cel, którego ranga jest już osiągnięta (albo przekroczona inną drogą, np. „Do
 * odbioru” zamiast „Do wysłania”). Czekający status firmy (`statusFirmySciezki`) zostaje: przypisuje go warstwa statusów
 * firmy, gdy cel zszedł. Woła `moveOrderInTx` pod blokadą zamówienia, z flagami wczytanymi pod nią (bez zapytań).
 */
export async function zdejmijOsiagnietyCelTx(tx: Tx, o: Pick<Order, 'id' | 'flags'>, na: OrderStatus): Promise<boolean> {
  const c = flagsOf(o).celSciezki
  if (!c?.aktywny) return false
  const r = RANGA_STATUSU[na]
  const rc = RANGA_STATUSU[c.cel as OrderStatus]
  if (r === undefined || rc === undefined || r < rc) return false
  await latkaFlag(tx, o.id, { celSciezki: null })
  return true
}

/** Zamknięcie zamówienia (anulowanie): cel zdjęty, otwarte alerty ścieżki zamknięte (nikt już nic nie musi). */
export async function zamknijSciezkeTx(tx: Tx, orderId: string, now: Date): Promise<void> {
  await zdejmijCelSciezkiTx(tx, orderId)
  await tx.alert.updateMany({ where: { kind: SCIEZKA_ZATRZYMANA, ref: orderId, closedAt: null }, data: { closedAt: now } })
}

/** Łatka flag dla zapisu, który sam składa `flags` (np. `setClarify`): cel i czekający status firmy zdjęte. */
export const BEZ_CELU_SCIEZKI = { celSciezki: null, statusFirmySciezki: null } as const
