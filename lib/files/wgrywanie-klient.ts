'use client'
// Formularz z plikami w panelu: wysyłka na trasę /api/wgraj/<cel> zamiast akcji serwera (limit treści akcji jest mały,
// lib/files/trasa-wgrywania.ts). Hook ma ten sam kształt co useActionState: [stan, akcja formularza, czy w toku].
import { useActionState } from 'react'
import { useRouter } from 'next/navigation'
import type { OdpowiedzWgrywania } from './trasa-wgrywania'

export async function wyslijDoTrasy<S>(cel: string, form: FormData): Promise<OdpowiedzWgrywania<S>> {
  let r: Response
  try {
    const wyslij = () => fetch(`/api/wgraj/${encodeURIComponent(cel)}`, { method: 'POST', body: form, headers: { accept: 'application/json' }, credentials: 'same-origin' })
    r = await wyslij()
    // 503 = trwa inne duże wgrywanie: jedna ponowna próba po chwili, żeby nie wybierać plików od nowa
    if (r.status === 503) {
      await new Promise((res) => setTimeout(res, 2500))
      r = await wyslij()
    }
  } catch {
    return { blad: 'Brak połączenia z panelem. Sprawdź internet i spróbuj ponownie.' }
  }
  const j = (await r.json().catch(() => null)) as Record<string, unknown> | null
  if (j && ('stan' in j || typeof j.przekierowanie === 'string' || typeof j.blad === 'string')) return j as OdpowiedzWgrywania<S>
  if (r.status === 401) return { blad: 'Sesja wygasła. Zaloguj się ponownie i wgraj pliki jeszcze raz.' }
  if (j && typeof j.error === 'string') return { blad: j.error }
  return { blad: 'Nie udało się wgrać plików. Spróbuj ponownie.' }
}

/** `naBlad`: jak pokazać błąd trasy (413, 503, brak sesji) w stanie formularza. */
export function useWgrywanie<S extends object>(cel: string, start: Awaited<S>, naBlad: (komunikat: string) => Awaited<S>) {
  const router = useRouter()
  return useActionState(async (prev: Awaited<S>, form: FormData): Promise<Awaited<S>> => {
    const o = await wyslijDoTrasy<S>(cel, form)
    if ('przekierowanie' in o) {
      router.push(o.przekierowanie)
      return prev
    }
    if ('blad' in o) return naBlad(o.blad)
    // akcja serwera odświeżała ekran sama (revalidatePath); po fetch trzeba poprosić o to router
    router.refresh()
    return o.stan as Awaited<S>
  }, start)
}
