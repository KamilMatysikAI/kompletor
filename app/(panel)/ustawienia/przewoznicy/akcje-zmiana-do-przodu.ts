'use server'
// Ustawienia → Przewoźnicy → karta „Zmiana statusu do przodu”: na które statusy wolno przejść ręcznie
// z całą ścieżką. Uprawnienie ustawień, ślad w AuditLog (lib/praca/status-sciezka.ts `zapiszZmianaDoPrzodu`).
import { revalidatePath } from 'next/cache'
import { requirePermission } from '@/lib/panel/kontekst'
import { zapiszZmianaDoPrzodu, type CelDoPrzodu } from '@/lib/praca/status-sciezka'

export interface StanZmianyDoPrzodu {
  ok?: boolean
  komunikat?: string
  cele?: CelDoPrzodu[]
}

export async function zapiszZmianeDoPrzodu(_prev: StanZmianyDoPrzodu, form: FormData): Promise<StanZmianyDoPrzodu> {
  const ctx = await requirePermission('ustawienia')
  try {
    const cele = await zapiszZmianaDoPrzodu(ctx.db, form.getAll('cel'), ctx.user.id)
    revalidatePath('/ustawienia/przewoznicy')
    return { ok: true, komunikat: cele.length ? 'Zapisano: statusy z całą ścieżką.' : 'Zapisano: zmiana statusu z całą ścieżką wyłączona.', cele }
  } catch {
    return { ok: false, komunikat: 'Nie udało się zapisać, spróbuj ponownie' }
  }
}
