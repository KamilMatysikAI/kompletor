// alert „ścieżka zatrzymana” zamyka się według stanu zamówienia, nie według tego, kto
// je dalej poprowadził. Każdy alert pamięta próg (`data.prog` = ranga statusu, od której przeszkoda nie ma znaczenia):
// zatrzymanie przy pakowaniu znika, gdy zamówienie jest „Spakowane” (ręczne „Spakuj”, stanowisko, automat), przy
// wydaniu, gdy jest „Do wysłania” albo „Do odbioru” (np. `doWyslaniaPoFakturze`). Woła to rdzeń w `packOrderInTx`
// i `moveOrderInTx`, więc żadna droga zmiany statusu go nie omija. Lekki moduł: bez importów rdzenia (bez cykli).
import type { OrderStatus, Prisma } from '@prisma/client'
import { alert, type Db, type Tx } from './stan'

/** Zdarzenie zamówienia i rodzaj alertu przy zatrzymaniu ścieżki. */
export const SCIEZKA_ZATRZYMANA = 'SCIEZKA_ZATRZYMANA'

/** Kolejność statusów na drodze do przodu (Do wysłania i Do odbioru na tym samym miejscu). */
export const RANGA_STATUSU: Partial<Record<OrderStatus, number>> = { NOWE: 0, DO_REALIZACJI: 1, ZBIERANIE: 2, ZEBRANE: 3, SPAKOWANE: 4, DO_WYSLANIA: 5, DO_ODBIORU: 5, WYSLANE: 6, ODEBRANE: 7 }
/** Próg alertu bez zapisanego progu (np. sprzed tej zmiany albo alert błędu): spakowanie. */
const PROG_DOMYSLNY = 4

function progAlertu(data: Prisma.JsonValue | null): number {
  const p = data && typeof data === 'object' && !Array.isArray(data) ? (data as Record<string, unknown>)['prog'] : undefined
  return typeof p === 'number' ? p : PROG_DOMYSLNY
}

/** Zamyka otwarte alerty ścieżki zamówienia, których przeszkoda minęła przy statusie `status`. Zwraca liczbę zamkniętych. */
export async function zamknijAlertySciezki(tx: Tx | Db, orderId: string, status: OrderStatus, now: Date): Promise<number> {
  const r = RANGA_STATUSU[status]
  if (r === undefined) return 0
  const otwarte = await tx.alert.findMany({ where: { kind: SCIEZKA_ZATRZYMANA, ref: orderId, closedAt: null }, select: { id: true, data: true } })
  const ids = otwarte.filter((a) => r >= progAlertu(a.data)).map((a) => a.id)
  if (!ids.length) return 0
  return (await tx.alert.updateMany({ where: { id: { in: ids }, closedAt: null }, data: { closedAt: now } })).count
}

/**
 * Alert ścieżki z kluczem deduplikacji: ta sama sprawa otwarta = bez dubla; zamknięta wcześniej = nowy alert
 * (stary dostaje klucz z dopiskiem czasu zamknięcia, więc zostaje w historii, a nowy idzie do powiadomień).
 */
export async function alertSciezki(db: Tx | Db, a: { orderId: string; message: string; dedupeKey: string; prog: number; dane?: Record<string, unknown> }): Promise<boolean> {
  const stare = await db.alert.findMany({ where: { dedupeKey: a.dedupeKey, closedAt: { not: null } }, select: { id: true, closedAt: true } })
  for (const s of stare) await db.alert.updateMany({ where: { id: s.id, closedAt: { not: null } }, data: { dedupeKey: `${a.dedupeKey}:zamkniety:${s.closedAt!.getTime()}` } })
  const nowy = await alert(db, SCIEZKA_ZATRZYMANA, a.orderId, a.message, a.dedupeKey)
  if (nowy) await db.alert.updateMany({ where: { dedupeKey: a.dedupeKey, closedAt: null }, data: { data: { prog: a.prog, ...(a.dane ?? {}) } as Prisma.InputJsonValue } })
  return nowy
}
