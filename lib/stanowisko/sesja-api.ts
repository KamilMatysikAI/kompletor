// Sesja i uprawnienie w trasach API stanowiska. Jak requirePermission z lib/panel/kontekst.ts, ale
// zamiast przekierowania i 404 strony zwraca odpowiedź JSON: 401 bez sesji, 404 bez uprawnienia (nie zdradzamy,
// że trasa istnieje). Klient bazy — wyłącznie firmy z sesji (RLS).
import 'server-only'
import { prismaForOrg } from '@/lib/db'
import type { Permission } from '@/lib/auth/uprawnienia'
import { currentSession, currentSessionBezDotyku, type PanelContext } from '@/lib/panel/kontekst'

/**
 * `odpytywanie: true`: trasa wołana automatem karty (liczniki menu) — sesja sprawdzana tak samo, ale
 * bez przedłużania (`currentSessionBezDotyku`), żeby karta zostawiona na noc nie trzymała sesji bez końca.
 */
export async function requirePermissionApi(p: Permission, o: { odpytywanie?: boolean } = {}): Promise<PanelContext | Response> {
  const s = await (o.odpytywanie ? currentSessionBezDotyku() : currentSession())
  if (!s) return Response.json({ error: 'Wymagane logowanie' }, { status: 401 })
  // hasło startowe najpierw do zmiany w panelu — API nie jest obejściem przekierowania
  if (s.mustChangePassword) return Response.json({ error: 'Najpierw zmień hasło startowe (Ustawienia → Zespół i dostęp → Zmiana hasła)' }, { status: 403 })
  if (!s.permissions.has('panel.podglad') || !s.permissions.has(p)) return Response.json({ error: 'Nie znaleziono' }, { status: 404 })
  return { ...s, db: prismaForOrg(s.organization.organizationId) }
}
