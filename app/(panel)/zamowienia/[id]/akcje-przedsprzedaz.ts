'use server'
// Tryb przedsprzedaży jednego zamówienia z ramki „Przedsprzedaż” na karcie: „czeka całe” albo „wyślij dostępne od razu,
// przedsprzedaż osobną paczką”. Uprawnienie jak decyzje o brakach; konto sklepu musi być w trybie PRACA (bramka karty).
// Rdzeń: lib/rdzen/przedsprzedaz-split.ts `ustawTrybPrzedsprzedazy`. Komunikat wraca parametrem adresu na tę samą kartę.
import { revalidatePath } from 'next/cache'
import { redirect } from 'next/navigation'
import { bramkaKarty, ID_RE } from '@/lib/karta/bramka'
import { naKarte } from '@/lib/karta/komunikaty-serwer'
import type { KomunikatAkcji } from '@/lib/karta/komunikaty'
import { requirePermission } from '@/lib/panel/kontekst'
import { ShortageActionError } from '@/lib/rdzen/brakuje'
import { ustawTrybPrzedsprzedazy, type WynikZmianyTrybu } from '@/lib/rdzen/przedsprzedaz-split'

const NIEZNANY_TRYB = 'Nieznany tryb przedsprzedaży: odśwież kartę i wybierz jeszcze raz.'

async function wroc(id: string, w: KomunikatAkcji): Promise<never> {
  if (!ID_RE.test(id)) redirect('/zamowienia')
  revalidatePath(`/zamowienia/${id}`)
  revalidatePath('/zamowienia')
  revalidatePath('/pakowanie')
  revalidatePath('/braki')
  redirect(await naKarte(id, w))
}

/** Komunikat dla osoby po zmianie trybu (czysta funkcja). */
function komunikat(r: WynikZmianyTrybu): KomunikatAkcji {
  if (!r.zmiana) return { info: 'przedsprzedaz.bez-zmian' }
  if (r.wynik === 'PODZIELONE') return { ok: 'przedsprzedaz.podzielone' }
  if (r.wynik === 'CZEKA') return { info: 'przedsprzedaz.czeka' }
  return { ok: r.tryb === 'SPLIT' ? 'przedsprzedaz.split' : 'przedsprzedaz.czeka-calosc' }
}

export async function zmienTrybPrzedsprzedazy(form: FormData): Promise<void> {
  const ctx = await requirePermission('braki.decyzje')
  const id = String(form.get('zamowienie') ?? '')
  // „przedsprzedazTryb” zajmuje formularz produktu: tu pole „trybZamowienia”
  const tryb = String(form.get('trybZamowienia') ?? '')
  if (tryb !== 'WAIT_ALL' && tryb !== 'SPLIT') await wroc(id, { blad: NIEZNANY_TRYB })
  const b = await bramkaKarty(ctx.db, id, (oid) => ctx.db.order.findUnique({ where: { id: oid }, select: { id: true, channel: true, channelAccountId: true } }))
  if (!b.ok) await wroc(id, { blad: b.blad })
  let w: KomunikatAkcji
  try {
    w = komunikat(await ustawTrybPrzedsprzedazy(ctx.db, id, tryb as 'WAIT_ALL' | 'SPLIT', { actorId: `user:${ctx.user.id}` }))
  } catch (e) {
    if (!(e instanceof ShortageActionError)) throw e
    w = { blad: e.message }
  }
  await wroc(id, w)
}
