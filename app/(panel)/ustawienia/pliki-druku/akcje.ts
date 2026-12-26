'use server'
// Ustawienia → Pliki do druku: zapis całej listy rodzajów plików jednym zapisem (lib/produkty/pliki-druku.ts).
// Tylko z uprawnieniem `ustawienia`. Błąd walidacji wraca z id pola.
import { revalidatePath } from 'next/cache'
import { requirePermission } from '@/lib/panel/kontekst'
import { RodzajePlikowError, zapiszRodzaje } from '@/lib/produkty/pliki-druku'
import { rodzajeZFormularza, ustawieniaRodzajow, type DrukarkaRodzaju, type RodzajUstawienia } from '@/lib/produkty/pliki-druku-ustawienia'

export interface StanRodzajow {
  ok?: boolean
  komunikat?: string
  pole?: string
  rodzaje?: RodzajUstawienia[]
  drukarki?: DrukarkaRodzaju[]
}

export async function zapiszRodzajeAkcja(_prev: StanRodzajow, form: FormData): Promise<StanRodzajow> {
  const ctx = await requirePermission('ustawienia')
  try {
    const r = await zapiszRodzaje(ctx.db, rodzajeZFormularza(form), ctx.user.id)
    revalidatePath('/ustawienia/pliki-druku')
    revalidatePath('/ustawienia/druk')
    const u = await ustawieniaRodzajow(ctx.db)
    const usuniete = r.zarchiwizowane ? `, usunięte z listy: ${r.zarchiwizowane}` : ''
    return { ok: true, komunikat: `Zapisano rodzaje plików: ${r.rodzaje}${usuniete}.`, ...u }
  } catch (e) {
    if (e instanceof RodzajePlikowError) return { ok: false, komunikat: e.message, ...(e.pole ? { pole: e.pole } : {}) }
    return { ok: false, komunikat: 'Nie udało się zapisać, spróbuj ponownie' }
  }
}
