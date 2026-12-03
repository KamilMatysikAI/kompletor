// Znacznik usunięcia danych klienta zamówienia (retencja, RODO) dla kodu spoza lib/klienci: sam `purgedAt`,
// bez odszyfrowania i bez żadnego pola klienta. Rdzeń pyta o niego, zanim zapisze z kanału tekst, który może
// pochodzić od klienta (opcje pozycji): usunięte dane nie wracają z kanału.
import type { Prisma } from '@prisma/client'

/** Dane klienta zamówienia usunięte; w transakcji wywołującego. Zamówienie bez zapisanych danych klienta = false. */
export async function daneKlientaUsuniete(tx: Pick<Prisma.TransactionClient, 'orderCustomer'>, orderId: string): Promise<boolean> {
  const k = await tx.orderCustomer.findUnique({ where: { orderId }, select: { purgedAt: true } })
  return !!k?.purgedAt
}
