'use server'
// Ustawienia → Poczta → Wiadomości do klienta: zapis szablonu, włączenie i wyłączenie, kolejność.
import { revalidatePath } from 'next/cache'
import { redirect } from 'next/navigation'
import { requirePermission } from '@/lib/panel/kontekst'
import { BladSzablonuWiadomosci, przesunSzablon, ustawWlaczenie, wejscieZFormularza, zapiszSzablonWiadomosci } from '@/lib/wiadomosci/szablony'

const PATH = '/ustawienia/poczta/wiadomosci'
const ID_RE = /^[a-z0-9]{1,40}$/i

export async function zapiszSzablonWiadomosciAkcja(form: FormData): Promise<void> {
  const ctx = await requirePermission('ustawienia')
  const w = wejscieZFormularza(form)
  if (w.id && !ID_RE.test(w.id)) redirect(PATH)
  let id: string | null = w.id ?? null
  let blad: string | null = null
  try {
    id = await zapiszSzablonWiadomosci(ctx.db, w, ctx.user.id)
  } catch (e) {
    blad = e instanceof BladSzablonuWiadomosci ? e.message : 'Nie udało się zapisać: spróbuj ponownie'
  }
  revalidatePath(PATH)
  redirect(`${PATH}?${new URLSearchParams({ ...(id ? { id } : { nowy: '1' }), ...(blad ? { blad: blad.slice(0, 500) } : { zapisano: '1' }) })}`)
}

export async function wlaczSzablonWiadomosci(form: FormData): Promise<void> {
  const ctx = await requirePermission('ustawienia')
  const id = String(form.get('id') ?? '')
  if (!ID_RE.test(id)) redirect(PATH)
  await ustawWlaczenie(ctx.db, id, form.get('wlaczony') === 'tak', ctx.user.id)
  revalidatePath(PATH)
  redirect(`${PATH}?${new URLSearchParams({ id, zapisano: '1' })}`)
}

export async function przesunSzablonWiadomosci(form: FormData): Promise<void> {
  const ctx = await requirePermission('ustawienia')
  const id = String(form.get('id') ?? '')
  const k = form.get('kierunek') === 'gora' ? 'gora' : 'dol'
  if (!ID_RE.test(id)) redirect(PATH)
  await przesunSzablon(ctx.db, id, k, ctx.user.id)
  revalidatePath(PATH)
  redirect(PATH)
}
