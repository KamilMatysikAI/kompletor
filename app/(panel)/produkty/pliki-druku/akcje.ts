'use server'
// Produkty → „Wgraj wiele plików do druku”: import jednej paczki PDF-ów (nazwa pliku = SKU albo EAN). Trasa
// /api/wgraj/produkty-pliki-druku woła tę akcję raz na paczkę; formularz dzieli wybrane pliki na paczki i wysyła je
// po kolei. Uprawnienie `produkty.dodawanie`, klient bazy firmy z sesji (RLS). Każdy plik przez osłonę uploadu
// (lib/produkty/pliki-druku-import-paczka.ts).
import { revalidatePath } from 'next/cache'
import { requirePermission } from '@/lib/panel/kontekst'
import { MSG_BRAK_RODZAJU } from '@/lib/produkty/pliki-druku'
import type { WynikPlikuImportu } from '@/lib/produkty/pliki-druku-import'
import { importujPaczke } from '@/lib/produkty/pliki-druku-import-paczka'

export type StanImportuPlikowDruku = { blad: string | null; wyniki: WynikPlikuImportu[] | null }

const ID_RODZAJU = /^[a-z0-9]{1,40}$/i

export async function importujPlikiDruku(_prev: StanImportuPlikowDruku, form: FormData): Promise<StanImportuPlikowDruku> {
  const ctx = await requirePermission('produkty.dodawanie')
  const kindId = String(form.get('rodzaj') ?? '')
  if (!ID_RODZAJU.test(kindId)) return { blad: MSG_BRAK_RODZAJU, wyniki: null }
  const r = await importujPaczke(ctx.db, { kindId, wpisy: form.getAll('pliki'), actorId: ctx.user.id })
  if (!r.ok) return { blad: r.message, wyniki: null }
  for (const w of r.wyniki) if (w.stan === 'przypiety') revalidatePath(`/produkty/${w.productId}`)
  return { blad: null, wyniki: r.wyniki }
}
