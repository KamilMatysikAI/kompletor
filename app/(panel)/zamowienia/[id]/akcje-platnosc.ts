'use server'
// Akcje sekcji „Płatność” karty zamówienia: „Oznacz jako opłacone” (istniejące markPaid), „Zapisz dopłatę”
// i „Zwrot różnicy”. Zaczynają od requirePermission; bramkę trybu PRACA i warunki kwot sprawdza lib/karta/platnosci.ts.
// „Link do płatności” (PayU, A-572): utworzenie zwraca wynik do okna (adres do skopiowania), anulowanie wraca na kartę;
// warunki w lib/karta/link-platnosci.ts i lib/platnosci-online/link.ts.
import { revalidatePath } from 'next/cache'
import { redirect } from 'next/navigation'
import { ID_RE } from '@/lib/karta/bramka'
import { utworzLinkKarta, type WynikLinkuKarty } from '@/lib/karta/link-platnosci'
import { naKarte } from '@/lib/karta/komunikaty-serwer'
import { zmienPlatnosc } from '@/lib/karta/pobranie'
import { oznaczOplacone, zapiszPlatnosc } from '@/lib/karta/platnosci'
import type { WynikKarty } from '@/lib/karta/pozycje'
import { requirePermission } from '@/lib/panel/kontekst'
import { anulujLink } from '@/lib/platnosci-online/link'

async function wroc(id: string, w: WynikKarty): Promise<never> {
  if (!ID_RE.test(id)) redirect('/zamowienia')
  revalidatePath(`/zamowienia/${id}`)
  redirect(await naKarte(id, w.blad ? { blad: w.blad } : w.zmiana ? { ok: 'zapisano' } : {}))
}

export async function oznaczOplaconeKarta(form: FormData): Promise<void> {
  const ctx = await requirePermission('zamowienia.oznacz_oplacone')
  const id = String(form.get('zamowienie') ?? '')
  // przy bramce online formularz niesie wpłatę (kwota, data, metoda, potwierdzenie); zwykły przycisk wysyła samo id
  await wroc(id, await oznaczOplacone(ctx.db, { orderId: id, kwota: form.get('kwota'), data: form.get('data'), metoda: form.get('metoda'), potwierdzenie: form.get('potwierdzenie'), userId: ctx.user.id, uprawnienia: ctx.permissions }))
}

export async function zapiszDoplateKarta(form: FormData): Promise<void> {
  const ctx = await requirePermission('zamowienia.oznacz_oplacone')
  const id = String(form.get('zamowienie') ?? '')
  await wroc(id, await zapiszPlatnosc(ctx.db, { orderId: id, rodzaj: 'DOPLATA', kwota: form.get('kwota'), data: form.get('data'), metoda: form.get('metoda'), userId: ctx.user.id, uprawnienia: ctx.permissions }))
}

export async function zwrotRoznicyKarta(form: FormData): Promise<void> {
  const ctx = await requirePermission('zwroty.pieniadze')
  const id = String(form.get('zamowienie') ?? '')
  await wroc(id, await zapiszPlatnosc(ctx.db, { orderId: id, rodzaj: 'ZWROT', kwota: form.get('kwota'), data: form.get('data'), metoda: form.get('metoda'), potwierdzenie: form.get('potwierdzenie'), userId: ctx.user.id, uprawnienia: ctx.permissions }))
}

/** „Zmień na pobranie” (nieopłacone) albo „Zmień na nieopłacone” (pobranie): kierunek z formularza, warunki w rdzeniu karty. */
export async function zmienPlatnoscKarta(form: FormData): Promise<void> {
  const ctx = await requirePermission('zamowienia.oznacz_oplacone')
  const id = String(form.get('zamowienie') ?? '')
  const kierunek = form.get('kierunek') === 'NA_NIEOPLACONE' ? 'NA_NIEOPLACONE' : 'NA_POBRANIE'
  await wroc(id, await zmienPlatnosc(ctx.db, { orderId: id, kierunek, userId: ctx.user.id, uprawnienia: ctx.permissions }))
}

/** „Utwórz link” w oknie „Link do płatności”: wynik wraca do okna (adres z „Kopiuj” albo komunikat), karta się odświeża. */
export async function utworzLinkPlatnosciKarta(form: FormData): Promise<WynikLinkuKarty> {
  const ctx = await requirePermission('zamowienia.oznacz_oplacone')
  const id = String(form.get('zamowienie') ?? '')
  let w: WynikLinkuKarty
  try {
    w = await utworzLinkKarta(ctx.db, { orderId: id, wybor: form.get('wybor'), kwota: form.get('kwota'), klucz: form.get('klucz'), kwotaBylo: form.get('kwota_bylo'), tytul: form.get('tytul'), userId: ctx.user.id, uprawnienia: ctx.permissions })
  } catch (e) {
    // bez e.message: nieoczekiwany błąd bazy albo szyfrowania mógłby nieść dane klienta (jak lib/platnosci-online/link.ts)
    if (e instanceof Error && e.name === 'ZapisWstrzymanyError') w = { ok: false, blad: e.message }
    else {
      console.error('[karta] link do płatności', e instanceof Error ? e.name : 'nieznany błąd')
      w = { ok: false, blad: 'Nie udało się utworzyć linku. Odśwież kartę i spróbuj jeszcze raz.' }
    }
  }
  if (ID_RE.test(id)) revalidatePath(`/zamowienia/${id}`)
  return w
}

/** „Anuluj link”: aktywny link zamówienia przestaje działać (klient zobaczy „Link nieaktualny”). */
export async function anulujLinkPlatnosciKarta(form: FormData): Promise<void> {
  const ctx = await requirePermission('zamowienia.oznacz_oplacone')
  const id = String(form.get('zamowienie') ?? '')
  let w: Awaited<ReturnType<typeof anulujLink>>
  try {
    w = await anulujLink(ctx.db, { orderId: id, actorId: `user:${ctx.user.id}` })
  } catch (e) {
    // zawieszone konto hostingu (klient tylko do odczytu): komunikat na karcie zamiast strony błędu
    if (e instanceof Error && e.name === 'ZapisWstrzymanyError') w = { ok: false, blad: e.message }
    else {
      console.error('[karta] anulowanie linku do płatności', e instanceof Error ? e.name : 'nieznany błąd')
      w = { ok: false, blad: 'Nie udało się anulować linku. Odśwież kartę i spróbuj jeszcze raz.' }
    }
  }
  await wroc(id, w.ok ? { blad: null, zmiana: w.zmiana } : { blad: w.blad, zmiana: false })
}
