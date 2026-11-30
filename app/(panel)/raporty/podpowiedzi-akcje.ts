'use server'
// „Nie pokazuj” i „Przywróć” w sekcji Podpowiedzi na ekranie Raporty. Firma z sesji (RLS), uprawnienie to
// samo co ekran (`raporty.sprzedaz`); id podpowiedzi sprawdza zapiszUkrycie (biała lista rodzajów). Bez przekierowania:
// ekran odświeża się pod tym samym adresem (zakres raportu zostaje).
import { revalidatePath } from 'next/cache'
import { requirePermission } from '@/lib/panel/kontekst'
import { ID_PODPOWIEDZI_RE, zapiszUkrycie } from '@/lib/podpowiedzi/ukryte'

export async function ukryjPodpowiedz(form: FormData): Promise<void> {
  const ctx = await requirePermission('raporty.sprzedaz')
  const id = String(form.get('podpowiedz') ?? '')
  if (!ID_PODPOWIEDZI_RE.test(id)) return
  await zapiszUkrycie(ctx.db, id, true, ctx.user.id)
  revalidatePath('/raporty')
}

export async function przywrocPodpowiedz(form: FormData): Promise<void> {
  const ctx = await requirePermission('raporty.sprzedaz')
  const id = String(form.get('podpowiedz') ?? '')
  if (!ID_PODPOWIEDZI_RE.test(id)) return
  await zapiszUkrycie(ctx.db, id, false, ctx.user.id)
  revalidatePath('/raporty')
}
