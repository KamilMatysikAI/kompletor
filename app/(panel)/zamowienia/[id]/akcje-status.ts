'use server'
// „Zmień status” z menu „Więcej” na karcie zamówienia. Zaczyna od requirePermission (sesja + uprawnienie,
// klient bazy firmy z sesji, RLS); bramki trybu PRACA, lista dozwolonych statusów, powód i wykonanie sprawdza
// `zmienStatus` (lib/praca/status-dowolny.ts) — także przy ręcznym wywołaniu akcji. Nic nie idzie do kanału.
// opcja „z całą ścieżką” (`S:…`) najpierw wraca na kartę z oknem potwierdzenia (lista kroków), a wykonuje
// się dopiero z polem `potwierdz=tak` z tego okna (serwer odrzuca zlecenie bez potwierdzenia).
import { revalidatePath } from 'next/cache'
import { redirect } from 'next/navigation'
import { naKarte, zapamietajPowodSciezki, zapomnijPowodSciezki } from '@/lib/karta/komunikaty-serwer'
import { requirePermission } from '@/lib/panel/kontekst'
import { zmienStatus } from '@/lib/praca/status-dowolny'
import { PREFIKS_SCIEZKI } from '@/lib/praca/status-sciezka'

export async function zmienStatusKarta(form: FormData): Promise<void> {
  const ctx = await requirePermission('zamowienia.status_dowolny')
  const id = String(form.get('zamowienie') ?? '')
  if (!/^[a-z0-9]{1,40}$/i.test(id)) redirect('/zamowienia')
  const status = String(form.get('status') ?? '')
  // okno potwierdzenia wysyła oba pola: ukryte `potwierdz` i zaznaczone „Rozumiem”
  const potwierdz = form.get('potwierdz') === 'tak' && form.get('rozumiem') === 'tak'
  if (status.startsWith(PREFIKS_SCIEZKI) && !potwierdz) {
    // podgląd skutku przed zapisem: okno potwierdzenia na karcie; powód wraca do pola okna ciasteczkiem, nie adresem
    await zapamietajPowodSciezki(id, String(form.get('powod') ?? ''))
    const q = new URLSearchParams({ sciezka: status.slice(0, 80) })
    redirect(`/zamowienia/${id}?${q.toString()}#sciezka`)
  }
  const w = await zmienStatus(ctx.db, { orderId: id, status, powod: form.get('powod'), userId: ctx.user.id, uprawnienia: ctx.permissions, potwierdzonaSciezka: potwierdz })
  // powód z okna potwierdzenia już użyty: ciasteczko znika także przy odmowie
  if (status.startsWith(PREFIKS_SCIEZKI)) await zapomnijPowodSciezki(id)
  revalidatePath(`/zamowienia/${id}`)
  revalidatePath('/zamowienia')
  if (w.blad) redirect(await naKarte(id, { blad: w.blad }))
  if (status.startsWith(PREFIKS_SCIEZKI)) redirect(await naKarte(id, w.info ? { info: w.kod === 'OKNO_STANOWISKA' ? 'status.sciezka-stanowisko' : w.kod === 'FAKTURA_W_DRODZE' ? 'status.sciezka-czeka' : 'status.sciezka-przerwana' } : { ok: 'status.sciezka' }, '#historia'))
  redirect(await naKarte(id, { ok: 'status.zmieniony' }, '#historia'))
}
