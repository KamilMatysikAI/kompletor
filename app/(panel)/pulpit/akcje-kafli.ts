'use server'
// zapis ustawienia kafli sprzedaży na Pulpicie (zakres i okres odniesienia). Ustawienie firmy, więc tylko
// z uprawnieniem `ustawienia`; zapis przez `zapiszUstawieniaKafli` (biała lista, blokada wiersza firmy, AuditLog).
import { revalidatePath } from 'next/cache'
import { redirect } from 'next/navigation'
import { ustawieniaKafliZFormularza, zapiszUstawieniaKafli } from '@/lib/panel/kafle-sprzedazy'
import { requirePermission } from '@/lib/panel/kontekst'

const PATH = '/pulpit'

export async function zapiszKafleSprzedazy(form: FormData): Promise<void> {
  const ctx = await requirePermission('ustawienia')
  const u = ustawieniaKafliZFormularza({ zakres: form.get('zakres'), odniesienie: form.get('odniesienie') })
  let blad: string | null = null
  if (!u) blad = 'Wybierz zakres i okres odniesienia z listy'
  else {
    try {
      await zapiszUstawieniaKafli(ctx.db, u, ctx.user.id)
    } catch (e) {
      console.error(`[kafle-sprzedazy] ${(e as Error).message}`)
      blad = 'Nie udało się zapisać ustawienia kafli. Spróbuj ponownie.'
    }
  }
  revalidatePath(PATH)
  redirect(`${PATH}?${new URLSearchParams(blad ? { trybBlad: blad } : { tryb: 'Zapisano ustawienie kafli sprzedaży' })}`)
}
