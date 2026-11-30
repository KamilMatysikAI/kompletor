// Zdarzenie „numer nadania gotowy” (↔). Host przesyłek zgłasza je w tej samej transakcji, w której
// przesyłka dostaje numer nadania; host zapisu na kanały przekazuje numer do kanału (status + numer w Woo,
// Allegro, Empik) i do maila „Wysłane”.
//
// Do czasu hosta zapisu zdarzenie leży jako wiersz AuditLog (entity NUMER_NADANIA_GOTOWY, entityId = id przesyłki):
// podmienia ciało `zglosNumerNadania` na wpis do swojego outboxa (jedna funkcja) albo czyta te wiersze.
// Treść bez danych klienta: numer nadania nie jest daną osobową. Jedna przesyłka = jeden numer = jedno zdarzenie
// (klucz idempotencji odbiorcy: `shipmentId`).
import type { Carrier, Prisma } from '@prisma/client'

export const NUMER_NADANIA_GOTOWY = 'NUMER_NADANIA_GOTOWY'

export interface NumerNadaniaGotowy {
  shipmentId: string
  orderId: string
  packageNo: number
  carrier: Carrier
  adapterKey: string
  trackingNumber: string
}

export async function zglosNumerNadania(tx: Prisma.TransactionClient, z: NumerNadaniaGotowy, actorId: string): Promise<void> {
  await tx.auditLog.create({ data: { entity: NUMER_NADANIA_GOTOWY, entityId: z.shipmentId, actorId, after: { ...z } } })
}

/**
 * Przewoźnik, który idzie do kanału razem z numerem nadania. „BRAK” z przesyłki nadanej poza Kompletorem znaczy
 * „nie wybrano albo inny”: wtedy przewoźnik zamówienia, jak dla numeru wpisanego przy „Wysłane” (kanał dostaje kod
 * przewoźnika do śledzenia u kupującego). Wyjątek: zamówienie „Wysyłam z Allegro” (ALLEGRO), bo przy nim formularz
 * wymaga wyboru, więc „BRAK” to świadomie „inny przewoźnik”, a ALLEGRO w kanale czekałoby w nieskończoność na numer,
 * który dopisuje Allegro samo.
 */
export function przewoznikDoKanalu(przewoznik: string | null | undefined, przewoznikZamowienia: string | null | undefined): string {
  if (przewoznik && przewoznik !== 'BRAK') return przewoznik
  if (przewoznik === 'BRAK' && przewoznikZamowienia === 'ALLEGRO') return 'BRAK'
  return przewoznikZamowienia || 'BRAK'
}
