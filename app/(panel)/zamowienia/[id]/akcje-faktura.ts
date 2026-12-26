'use server'
// Akcja bloku „Faktura” karty zamówienia: „Ponów fakturę” po błędzie. Zaczyna od requirePermission (sesja +
// uprawnienie, klient bazy firmy z sesji, RLS). Nic tu nie woła programu do faktur: zdejmuje błąd i nową próbę
// wystawia kolejka w najbliższym przebiegu (co 2 minuty), z tym samym rozstrzyganiem timeoutów, więc bez drugiej faktury.
import { revalidatePath } from 'next/cache'
import { ponowFaktureWKanale } from '@/lib/kanaly/faktury-do-kanalu'
import { requirePermission } from '@/lib/panel/kontekst'
import { PackError, ponowFaktureRecznie, potwierdzDokumentWystawiony } from '@/lib/rdzen/rozchod'

type WynikAkcji = { blad: string | null }

export async function ponowFakture(orderId: string): Promise<WynikAkcji> {
  const ctx = await requirePermission('zamowienia.faktury')
  const id = String(orderId ?? '')
  if (!/^[a-z0-9]{1,40}$/i.test(id)) return { blad: 'Nie ma takiego zamówienia.' }
  try {
    await ponowFaktureRecznie(ctx.db, id, { actorId: ctx.user.id })
  } catch (e) {
    if (e instanceof PackError) return { blad: e.message }
    throw e
  }
  revalidatePath(`/zamowienia/${id}`)
  return { blad: null }
}

/**
 * „Ponów wgranie” faktury do zamówienia w Allegro po błędzie. Uprawnienie sprawdza serwer (requirePermission), klient
 * bazy z sesji widzi tylko wiersze swojej firmy (RLS). Nic tu nie woła Allegro: wiersz w błędzie wraca do kolejki,
 * a wgrywa worker przy najbliższym przebiegu (przed zapisem czyta faktury zamówienia w Allegro, więc bez drugiego pliku).
 * Faktura wgrana albo czekająca zostaje bez zmian.
 */
export async function ponowWgranieFaktury(orderId: string): Promise<WynikAkcji> {
  const ctx = await requirePermission('zamowienia.faktury')
  const id = String(orderId ?? '')
  if (!/^[a-z0-9]{1,40}$/i.test(id)) return { blad: 'Nie ma takiego zamówienia.' }
  const n = await ponowFaktureWKanale(ctx.db, id, { actorId: ctx.user.id })
  if (!n) return { blad: 'Ta faktura nie ma błędu wgrania: nie ma czego ponawiać.' }
  revalidatePath(`/zamowienia/${id}`)
  return { blad: null }
}

/**
 * „Dokument wystawiony” — biuro wystawiło dokument w wFirmie ręcznie (albo sprawdziło,
 * że WZ z Kompletora jednak powstało). Zamyka pozycje „wydane bez dokumentu” zamówienia i alerty o nich; nic nie idzie
 * do programu. Wpis w historii zamówienia i w dzienniku zmian z osobą z sesji.
 */
export async function potwierdzDokument(orderId: string): Promise<WynikAkcji> {
  const ctx = await requirePermission('zamowienia.faktury')
  const id = String(orderId ?? '')
  if (!/^[a-z0-9]{1,40}$/i.test(id)) return { blad: 'Nie ma takiego zamówienia.' }
  try {
    await potwierdzDokumentWystawiony(ctx.db, id, { actorId: ctx.user.id })
  } catch (e) {
    if (e instanceof PackError) return { blad: e.message }
    throw e
  }
  revalidatePath(`/zamowienia/${id}`)
  return { blad: null }
}
