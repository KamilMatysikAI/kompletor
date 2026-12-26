'use server'
// Ustawienia → Przewoźnicy → Konta przewoźników → „Gabaryty paczek”: zapis listy gabarytów firmy (nazwa przycisku,
// wymiary skrytki, limit wagi, włączony/wyłączony; ogólnie albo dla metody dostawy) i „Przywróć domyślne”.
// Uprawnienie `ustawienia` jak inne ustawienia przewoźników, ślad w AuditLog (`Organization.gabaryty`, przed i po).
// Komunikaty tylko nasze; do logu sam rodzaj błędu.
import type { Prisma } from '@prisma/client'
import { revalidatePath } from 'next/cache'
import { requirePermission } from '@/lib/panel/kontekst'
import { ponadLimitPrzewoznika, walidujGabarytyFirmy, wpisyZFormularza, zapiszGabarytyFirmy, type WpisGabarytu } from '@/lib/wysylka/gabaryty-firmy'

const PATH = '/ustawienia/przewoznicy/gabaryty'
/** JSON wierszy z formularza: 400 wierszy po kilkaset znaków mieści się z zapasem. */
const MAX_JSON = 200_000

export interface StanGabarytow {
  ok?: boolean
  komunikat?: string
  /** wpisy po zapisie (formularz montuje się od nich od nowa) */
  wpisy?: WpisGabarytu[]
}

type Kontekst = Awaited<ReturnType<typeof requirePermission>>

async function zapisz(ctx: Kontekst, wpisy: WpisGabarytu[], gotowe: string): Promise<StanGabarytow> {
  try {
    const organizationId = ctx.organization.organizationId
    const w = await ctx.db.$transaction(async (tx) => {
      const r = await zapiszGabarytyFirmy(tx, organizationId, wpisy)
      if (r.zmieniono)
        await tx.auditLog.create({
          data: { entity: 'Organization.gabaryty', entityId: organizationId, actorId: ctx.user.id, before: { wpisy: r.przed } as unknown as Prisma.InputJsonValue, after: { wpisy: r.po } as unknown as Prisma.InputJsonValue },
        })
      return r
    })
    revalidatePath(PATH)
    return { ok: true, komunikat: w.zmieniono ? gotowe : 'Nic się nie zmieniło.', wpisy: w.po }
  } catch (e) {
    console.error('[gabaryty] zapis ustawień:', e instanceof Error ? e.name : 'błąd')
    return { ok: false, komunikat: 'Nie udało się zapisać, spróbuj ponownie' }
  }
}

export async function zapiszGabaryty(_prev: StanGabarytow, form: FormData): Promise<StanGabarytow> {
  const ctx = await requirePermission('ustawienia')
  const raw = form.get('wiersze')
  let wiersze: unknown
  try {
    if (typeof raw !== 'string' || raw.length > MAX_JSON) throw new Error('rozmiar')
    wiersze = JSON.parse(raw)
  } catch {
    return { ok: false, komunikat: 'Nieczytelny formularz: odśwież stronę i wpisz zmiany jeszcze raz.' }
  }
  const kandydaci = wpisyZFormularza(wiersze)
  if (!kandydaci) return { ok: false, komunikat: 'Nieczytelny formularz: odśwież stronę i wpisz zmiany jeszcze raz.' }
  const v = walidujGabarytyFirmy(kandydaci)
  if (!v.ok) return { ok: false, komunikat: v.powod }
  const limit = ponadLimitPrzewoznika(v.wpisy)
  if (limit) return { ok: false, komunikat: limit }
  return zapisz(ctx, v.wpisy, 'Zapisano gabaryty paczek. Nowe ustawienia działają od następnego podglądu przesyłki.')
}

/** „Przywróć domyślne”: pusta lista = gabaryty jak w kodzie (nazwy, wymiary skrytek, bez limitów firmy, wszystkie włączone). */
export async function przywrocDomyslneGabaryty(_prev: StanGabarytow, _form: FormData): Promise<StanGabarytow> {
  const ctx = await requirePermission('ustawienia')
  return zapisz(ctx, [], 'Przywrócono domyślne gabaryty paczek.')
}
