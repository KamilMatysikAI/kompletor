'use server'
// Ustawienia → Przewoźnicy → karta „Po utworzeniu etykiety”: zapis procedury firmy (uprawnienie ustawień,
// ślad w AuditLog) i „Domknij” pojedynczego zamówienia z listy kontrolnej (bramki trybu pracy jak na karcie zamówienia).
// „Domknij” pakuje (faktura, rozchód), więc oprócz dostępu do ekranu wymaga tego samego uprawnienia co „Spakuj” na karcie
// zamówienia (`zamowienia.przejscia`).
import { revalidatePath } from 'next/cache'
import { notFound } from 'next/navigation'
import { requirePermission } from '@/lib/panel/kontekst'
import { domknijPoEtykiecie, isProceduraPoEtykiecie, zapiszPoEtykiecie, type ProceduraPoEtykiecie } from '@/lib/wysylka/po-etykiecie'

export interface StanPoEtykiecie {
  ok?: boolean
  komunikat?: string
  procedura?: ProceduraPoEtykiecie
  /** Włączenie procedury domknie od razu tyle zamówień: zapis czeka na świadome potwierdzenie tej liczby. */
  potwierdz?: { liczba: number; procedura: ProceduraPoEtykiecie }
}

export async function zapiszProcedure(_prev: StanPoEtykiecie, form: FormData): Promise<StanPoEtykiecie> {
  const ctx = await requirePermission('ustawienia')
  const v = form.get('poEtykiecie')
  if (!isProceduraPoEtykiecie(v)) return { ok: false, komunikat: 'Wybierz jedną z opcji.' }
  // potwierdzenie liczby sprawdza serwer: liczba z formularza musi się zgadzać z policzoną przy zapisie
  const p = form.get('potwierdzonaLiczba')
  const potwierdzonaLiczba = typeof p === 'string' && /^\d+$/.test(p) ? Number(p) : null
  try {
    const w = await zapiszPoEtykiecie(ctx.db, v, ctx.user.id, { potwierdzonaLiczba })
    if (w.potwierdz !== undefined)
      return {
        ok: false,
        potwierdz: { liczba: w.potwierdz, procedura: v },
        komunikat: `Nie zapisano: po włączeniu automat w ciągu kilku minut domknie do ${w.potwierdz} zam. z etykietą z ostatnich 3 dni (faktura i zdjęcie towaru ze stanu). Potwierdź liczbę i zapisz jeszcze raz.`,
      }
    revalidatePath('/ustawienia/przewoznicy')
    return { ok: true, komunikat: 'Zapisano: co robi utworzenie etykiety.', procedura: w.procedura }
  } catch (e) {
    console.error('[po-etykiecie] zapis procedury:', e instanceof Error ? e.name : 'błąd')
    return { ok: false, komunikat: 'Nie udało się zapisać, spróbuj ponownie' }
  }
}

export interface StanDomkniecia {
  ok?: boolean
  komunikat?: string
}

export async function domknijZamowienie(_prev: StanDomkniecia, form: FormData): Promise<StanDomkniecia> {
  const ctx = await requirePermission('ustawienia')
  if (!ctx.permissions.has('zamowienia.przejscia')) notFound()
  const id = form.get('orderId')
  if (typeof id !== 'string' || !id) return { ok: false, komunikat: 'Brak zamówienia.' }
  try {
    const w = await domknijPoEtykiecie(ctx.db, id, ctx.user.id)
    revalidatePath('/ustawienia/przewoznicy')
    if (w.blad) return { ok: false, komunikat: w.blad }
    return { ok: true, komunikat: w.info ?? 'Domknięte: zamówienie spakowane.' }
  } catch (e) {
    // bez danych klienta: sam rodzaj błędu i id zamówienia
    console.error(`[po-etykiecie] domknij ${id}:`, e instanceof Error ? e.name : 'błąd')
    return { ok: false, komunikat: 'Nie udało się domknąć, spróbuj ponownie' }
  }
}
