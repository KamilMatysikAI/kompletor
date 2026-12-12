'use server'
import { revalidatePath } from 'next/cache'
import { requirePermission } from '@/lib/panel/kontekst'
import { PackError, potwierdzDokumentWystawiony } from '@/lib/rdzen/rozchod'

type WynikAkcji = { blad: string | null }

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
