'use server'
// Ustawienia → Integracje → Płatności online (PayU): zapis ustawień i kluczy firmy oraz „Sprawdź połączenie”. Tylko
// z uprawnieniem ustawień firmy (jak inne integracje). Zapis wyłącznie przez zapiszUstawieniaPayu (walidacja, klucze
// jako sekrety firmy, AuditLog bez wartości kluczy); klucze nie wracają do przeglądarki ani do adresu strony.
import { revalidatePath } from 'next/cache'
import { redirect } from 'next/navigation'
import { requirePermission } from '@/lib/panel/kontekst'
import { konfiguracjaPayu, zapiszUstawieniaPayu } from '@/lib/platnosci-online/konfiguracja'
import { sprawdzPolaczeniePayu } from '@/lib/platnosci-online/payu'

const PATH = '/ustawienia/integracje/platnosci-online'

export async function zapiszPayu(form: FormData): Promise<void> {
  const ctx = await requirePermission('ustawienia')
  let blad: string | null = null
  try {
    const r = await zapiszUstawieniaPayu(
      ctx.db,
      {
        wlaczone: form.get('wlaczone'),
        posId: form.get('pos_id'),
        sandbox: form.get('sandbox'),
        waznoscDni: form.get('waznosc_dni'),
        secondKey: form.get('second_key'),
        clientId: form.get('client_id'),
        clientSecret: form.get('client_secret'),
      },
      `user:${ctx.user.id}`,
      process.env,
    )
    if (!r.ok) blad = r.blad
  } catch {
    // błąd bazy albo szyfrowania: bez szczegółów (komunikaty walidacji wracają z zapiszUstawieniaPayu)
    blad = 'Nie udało się zapisać, spróbuj ponownie.'
  }
  revalidatePath(PATH)
  revalidatePath('/ustawienia/integracje')
  redirect(`${PATH}?${new URLSearchParams(blad ? { blad: blad.slice(0, 400) } : { zapisano: '1' })}`)
}

/** „Sprawdź połączenie”: czy PayU wydaje token OAuth dla zapisanych kluczy (także przy wyłączonym module). */
export async function sprawdzPayu(): Promise<void> {
  const ctx = await requirePermission('ustawienia')
  let wynik: Record<string, string>
  try {
    const k = await konfiguracjaPayu(ctx.db, process.env, { nawetWylaczona: true })
    if (!k) wynik = { blad: 'Najpierw zapisz identyfikator punktu płatności i trzy klucze z panelu PayU.' }
    else
      wynik = (await sprawdzPolaczeniePayu(k, { firma: ctx.organization.organizationId }))
        ? { polaczenie: k.sandbox ? 'test' : 'prod' }
        : { blad: `PayU nie przyjął kluczy${k.sandbox ? ' w środowisku testowym' : ''}. Sprawdź identyfikator i sekret OAuth (oraz przełącznik „Środowisko testowe”) i zapisz je jeszcze raz.` }
  } catch {
    wynik = { blad: 'Nie udało się sprawdzić połączenia, spróbuj ponownie.' }
  }
  redirect(`${PATH}?${new URLSearchParams(wynik)}`)
}
