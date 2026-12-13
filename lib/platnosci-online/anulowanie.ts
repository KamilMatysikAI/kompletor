// Anulowanie aktywnych linków do płatności w transakcji wołającego (A-572). Osobny plik bez importów rdzenia, bo woła go
// i karta (lib/platnosci-online/link.ts), i rdzeń zamówień przy anulowaniu zamówienia i przełączeniu na pobranie
// (lib/rdzen/zamowienia.ts, lib/rdzen/rozchod.ts): strona /zaplac i tak odrzuca link zamówienia anulowanego albo za
// pobraniem, a dzięki temu stan w bazie, na karcie i w „Napisz do klienta” jest ten sam. Link anulowany nie wraca po
// przywróceniu zamówienia ani po zmianie pobrania na nieopłacone: obsługa tworzy nowy na karcie.
import type { Tx } from '../rdzen/stan'

export const ZDARZENIE_LINK_ANULOWANY = 'LINK_PLATNOSCI_ANULOWANY'
export const BEZ_SZYFROGRAMU = { sealedToken: null, sealedIv: null, sealedTag: null, keyVersion: null } as const

/** Powody zapisywane w zdarzeniu `LINK_PLATNOSCI_ANULOWANY` (historia karty). */
export const POWOD_ANULOWANIA_ZAMOWIENIA = 'zamówienie anulowane'
export const POWOD_POBRANIA = 'zmiana na pobranie'

/**
 * Aktywne linki zamówienia → ANULOWANY (szyfrogram tokenu skasowany) i po jednym zdarzeniu w historii. Wołający trzyma
 * blokadę zamówienia albo jest w transakcji, która je zmienia. Zwraca liczbę anulowanych linków.
 */
export async function anulujLinkiZamowieniaTx(tx: Tx, orderId: string, actorId: string, powod: string, now: Date): Promise<number> {
  const aktywne = await tx.paymentLink.findMany({ where: { orderId, status: 'AKTYWNY' }, select: { id: true } })
  if (!aktywne.length) return 0
  await tx.paymentLink.updateMany({ where: { id: { in: aktywne.map((a) => a.id) }, status: 'AKTYWNY' }, data: { status: 'ANULOWANY', closedAt: now, closedById: actorId, ...BEZ_SZYFROGRAMU } })
  for (const a of aktywne) await tx.orderEvent.create({ data: { orderId, kind: ZDARZENIE_LINK_ANULOWANY, actorId, createdAt: now, data: { linkId: a.id, powod } } })
  return aktywne.length
}
