'use server'
// Akceptacja dokumentów hostingu przez właściciela firmy (lib/hosting/dokumenty.ts). Wersje z pól ukrytych formularza:
// jeśli w międzyczasie zmieniła się wersja dokumentu, zapis jest odrzucony i osoba czyta dokument jeszcze raz.
import { revalidatePath } from 'next/cache'
import { headers } from 'next/headers'
import { clientIp } from '@/lib/auth/limiter'
import { akceptacjaDotyczy, DOKUMENTY, dokumentyInstancji, dokumentyZFormularza, MSG_ZMIENIONE, zaakceptujDokumenty, type RodzajDokumentu } from '@/lib/hosting/dokumenty'
import { requireSession } from '@/lib/panel/kontekst'

export interface AkceptacjaState {
  error: string | null
}

export async function zaakceptujDokumentyHostingu(_prev: AkceptacjaState, form: FormData): Promise<AkceptacjaState> {
  const ctx = await requireSession()
  const k = dokumentyInstancji()
  if (!akceptacjaDotyczy(k, { rola: ctx.organization.role, hosting: ctx.organization.hosting })) return { error: 'Dokumenty akceptuje właściciel firmy.' }
  const wersje: Partial<Record<RodzajDokumentu, string>> = {}
  for (const d of DOKUMENTY) wersje[d] = String(form.get(`wersja-${d}`) ?? '').slice(0, 40)
  // tylko dokumenty z formularza (nowa wersja jednego dokumentu nie wymaga ponownej akceptacji drugiego)
  const widziane = dokumentyZFormularza(k.dokumenty, form)
  if (!widziane.length) return { error: MSG_ZMIENIONE }
  try {
    const r = await zaakceptujDokumenty(ctx.db, widziane, { userId: ctx.user.id, email: ctx.user.email, imie: ctx.user.name, wersje, zgoda: form.get('zgoda') === 'tak', now: new Date(), ip: clientIp(await headers()) })
    if (!r.ok) return { error: r.message }
  } catch (e) {
    console.error(`[dokumenty] zapis akceptacji: ${(e as Error)?.name ?? 'błąd'}`)
    return { error: 'Nie udało się zapisać akceptacji. Spróbuj ponownie za chwilę.' }
  }
  revalidatePath('/', 'layout')
  return { error: null }
}
