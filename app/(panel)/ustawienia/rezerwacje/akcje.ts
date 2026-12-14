'use server'
// Ustawienia → Zasady rezerwacji: zapis przełącznika sezonu i długości okresów. Tylko z uprawnieniem
// ustawień firmy; zapis wyłącznie przez savePolicy (walidacja + AuditLog) z id zalogowanej osoby.
import { revalidatePath } from 'next/cache'
import { requirePermission } from '@/lib/panel/kontekst'
import { formValuesOf, parsePolicyForm, policyOf, readableError, type PolicyFormState } from '@/lib/panel/ustawienia-rezerwacji-opis'
import { getPolicy, savePolicy } from '@/lib/rdzen/polityka'
import { podgladSkrocenia, zastosujSkrocenie, ZASADY_ZMIENIONE } from '@/lib/rdzen/skrocenie-terminow-zlozonych'
import { opisWyniku, podgladDoPokazania, type StanSkrocenia } from '@/lib/panel/skrocenie-terminow-opis'

export async function zapiszZasady(prev: PolicyFormState, form: FormData): Promise<PolicyFormState> {
  const ctx = await requirePermission('ustawienia')
  const { values, patch } = parsePolicyForm(form)
  try {
    const version = form.get('wersja')
    const saved = await savePolicy(ctx.db, patch, ctx.user.id, typeof version === 'string' ? version : undefined)
    revalidatePath('/ustawienia/rezerwacje')
    return { values: formValuesOf(saved.policy), current: saved.policy, version: saved.version, error: null, field: null, savedAt: Date.now() }
  } catch (e) {
    const { message, field } = readableError(e)
    // wpisane wartości wracają do formularza; „obowiązuje teraz” — z bazy, a gdy baza nie odpowiada, ostatnie znane
    const current = await getPolicy(ctx.db).then(policyOf, () => prev.current)
    // wersja zostaje ta z odczytu: po cudzym zapisie kolejne kliknięcie też odmawia, aż ktoś odświeży ekran
    return { values, current, version: prev.version, error: message, field, savedAt: null }
  }
}

/**
 * „Nieopłacone już złożone”: podgląd zamówień, którym bieżące zasady skrócą terminy. Te same uprawnienia
 * co zapis zasad; klient bazy z RLS firmy, więc lista tylko z własnej firmy.
 */
export async function pokazTerminyZlozonych(): Promise<StanSkrocenia> {
  const ctx = await requirePermission('ustawienia')
  try {
    return { etap: 'podglad', podglad: podgladDoPokazania(await podgladSkrocenia(ctx.db)) }
  } catch (e) {
    console.error('podgląd skrócenia terminów', e)
    return { etap: 'blad', komunikat: 'Nie udało się przygotować listy. Spróbuj jeszcze raz za chwilę.' }
  }
}

/** Skrócenie terminów zaznaczonych zamówień (pola `zamowienie`), z wersją zasad z podglądu (`wersja`). */
export async function zastosujTerminyZlozonych(_prev: StanSkrocenia, form: FormData): Promise<StanSkrocenia> {
  const ctx = await requirePermission('ustawienia')
  const ids = form.getAll('zamowienie').filter((v): v is string => typeof v === 'string' && v !== '')
  const wersja = form.get('wersja')
  if (!ids.length) return { etap: 'blad', komunikat: 'Zaznacz co najmniej jedno zamówienie.' }
  try {
    const wynik = await zastosujSkrocenie(ctx.db, ids, ctx.user.id, typeof wersja === 'string' ? wersja : '')
    // ślad w logu serwera (id zamówienia i komunikat, bez danych klienta); na ekranie tylko liczba
    for (const b of wynik.bledy) console.error('skrócenie terminów: zamówienie', b.id, b.komunikat)
    revalidatePath('/ustawienia/rezerwacje')
    return { etap: 'wynik', ...opisWyniku(wynik) }
  } catch (e) {
    if (e instanceof Error && e.message === ZASADY_ZMIENIONE) return { etap: 'blad', komunikat: ZASADY_ZMIENIONE }
    console.error('skrócenie terminów', e)
    return { etap: 'blad', komunikat: 'Nie udało się skrócić terminów. Spróbuj jeszcze raz za chwilę.' }
  }
}
