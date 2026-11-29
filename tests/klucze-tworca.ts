// Twórca klucza API w testach: klucz nie daje więcej niż uprawnienia osoby, która go zakłada (lib/api/zakresy.ts,
// UPRAWNIENIA_ZAKRESU), więc testy tras zakładają klucz jako właściciel firmy klienta `db`. Dane fikcyjne.
import type { MemberRole, PrismaClient } from '@prisma/client'
import { createUserWithHash, grantMembership } from '@/lib/auth/sesje'
import { organizationIdOf } from '@/lib/db'
import { testSystemDb } from './db'

let n = 0

/** Nowa osoba firmy klienta `db` (domyślnie Właściciel) do założenia klucza; zwraca User.id. */
export async function tworcaKlucza(db: PrismaClient, role: MemberRole = 'WLASCICIEL', p: { permissions?: string[]; deniedPermissions?: string[] } = {}): Promise<string> {
  const org = organizationIdOf(db)
  n++
  const email = `tworca-klucza-${n}-${org}@example.invalid`
  const u = await createUserWithHash(testSystemDb(), { email, name: `Twórca kluczy ${n}`, passwordHash: 'x' })
  await grantMembership(testSystemDb(), { email, organizationId: org, role, ...p })
  return u.id
}
