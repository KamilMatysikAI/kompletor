// Zmiana `Organization.settings` (jeden JSON z sekcjami wielu modułów: faktury, katalog, cień, przeprowadzka, profil…).
// Zapis zawsze podmienia cały JSON, więc „przeczytaj, zmień, zapisz” bez blokady gubi równoległą zmianę innej sekcji
// (np. zapis z panelu w trakcie długiego odczytu z BaseLinkera). Tu odczyt i zapis są w jednej transakcji, pod
// blokadą wiersza firmy (`FOR UPDATE`), a zmiana liczy się zawsze od świeżego odczytu.
import type { Prisma } from '@prisma/client'
import { obiekt } from '../pomocniki/json'

export type UstawieniaJson = Record<string, Prisma.JsonValue>


/**
 * Blokuje wiersz firmy, czyta jej ustawienia i zapisuje wynik `zmien`. `zmien` zwraca nowy komplet ustawień albo
 * null (= bez zapisu). Wynik: czy zapisano. Wywołanie w transakcji wywołującego (`db.$transaction`).
 */
export async function zmienUstawieniaFirmy(
  tx: Prisma.TransactionClient,
  organizationId: string,
  zmien: (ustawienia: UstawieniaJson) => UstawieniaJson | Prisma.InputJsonValue | null,
): Promise<boolean> {
  const rows = await tx.$queryRaw<{ settings: Prisma.JsonValue }[]>`SELECT settings FROM "Organization" WHERE id = ${organizationId} FOR UPDATE`
  if (!rows[0]) throw new Error('Brak firmy klienta')
  const nowe = zmien(obiekt(rows[0].settings) as UstawieniaJson)
  if (nowe === null) return false
  await tx.organization.update({ where: { id: organizationId }, data: { settings: nowe as Prisma.InputJsonValue } })
  return true
}
