'use server'
// Filtr „Nabywca” listy faktur: fraza (imię, nazwisko, firma, NIP, e-mail, telefon) nie trafia do adresu strony jawnie.
// Pasek filtrów wysyła ją tutaj w treści żądania, a do adresu wstawia token (lib/klienci/fraza-token.ts, ten sam co
// na liście zamówień: AES-GCM kluczem danych klientów, powiązany z firmą i osobą, ważny 2 h). Bez dostępu do danych
// klientów albo bez klucza na instalacji = null (filtr pominięty; pole i tak widzi tylko osoba z dostępem).
import { zapieczetujFraze } from '@/lib/klienci/fraza-token'
import { requirePermission } from '@/lib/panel/kontekst'

export async function zapieczetujNabywce(fraza: string): Promise<string | null> {
  const ctx = await requirePermission('zamowienia.faktury')
  if (!ctx.permissions.has('klienci.dane')) return null
  const f = String(fraza ?? '').trim().slice(0, 120)
  if (!f) return null
  try {
    return zapieczetujFraze(process.env, ctx.organization.organizationId, ctx.user.id, f)
  } catch {
    return null // brak klucza danych klientów: lista bez filtra
  }
}
