'use server'
// Akcje „Napisz do klienta” na karcie zamówienia: wysyłka wiadomości i podgląd przed wysyłką. Zaczynają od
// requirePermission; bramkę konta (tryb pracy), poczty firmy i adresu klienta sprawdza lib/wiadomosci/wysylka.ts.
// Treść wiadomości nie trafia do adresu, komunikatów ani logów.
import { revalidatePath } from 'next/cache'
import { redirect } from 'next/navigation'
import { ID_RE } from '@/lib/karta/bramka'
import { naKarte } from '@/lib/karta/komunikaty-serwer'
import { requirePermission } from '@/lib/panel/kontekst'
import { podgladWiadomosci, wyslijWiadomosc } from '@/lib/wiadomosci/wysylka'

export async function wyslijWiadomoscKarta(form: FormData): Promise<void> {
  const ctx = await requirePermission('zamowienia.wiadomosci')
  const id = String(form.get('zamowienie') ?? '')
  if (!ID_RE.test(id)) redirect('/zamowienia')
  let w: Awaited<ReturnType<typeof wyslijWiadomosc>>
  try {
    w = await wyslijWiadomosc(ctx.db, { orderId: id, klucz: form.get('klucz'), szablonId: form.get('szablon'), temat: form.get('temat'), tresc: form.get('tresc'), kanal: form.get('kanal'), userId: ctx.user.id, uprawnienia: ctx.permissions })
  } catch (e) {
    // zawieszone konto hostingu (klient tylko do odczytu): komunikat na karcie zamiast błędu 500; mail nie wychodzi,
    // bo wiadomość zapisuje się przed wysyłką
    // po nazwie błędu, nie po imporcie: akcja nie importuje modułu bazy (strażnik tests/panel-dostep)
    if (!(e instanceof Error && e.name === 'ZapisWstrzymanyError')) throw e
    w = { ok: false, stan: 'ODMOWA', blad: e.message }
  }
  revalidatePath(`/zamowienia/${id}`)
  redirect(await naKarte(id, w.ok ? { ok: w.stan === 'JUZ' ? 'wiadomosc.juz' : 'wiadomosc.wyslana' } : { blad: w.blad }, '#wiadomosci'))
}

export type StanPodgladu = { ok: true; temat: string; html: string; tekst: string; ostrzezenie: string | null } | { ok: false; blad: string } | null

export async function podgladWiadomosciKarta(_prev: StanPodgladu, form: FormData): Promise<StanPodgladu> {
  const ctx = await requirePermission('zamowienia.wiadomosci')
  const id = String(form.get('zamowienie') ?? '')
  if (!ID_RE.test(id)) return { ok: false, blad: 'Nie ma takiego zamówienia.' }
  const p = await podgladWiadomosci(ctx.db, id, form.get('temat'), form.get('tresc'), form.get('kanal'))
  return p.ok ? { ok: true, temat: p.temat, html: p.html, tekst: p.html ? '' : p.tekst, ostrzezenie: p.ostrzezenie } : p
}
