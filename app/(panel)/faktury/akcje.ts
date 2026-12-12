'use server'
import { revalidatePath } from 'next/cache'
import { appModeOf } from '@/lib/organizacje'
import { wyslijDoKsef, wyslijKorekteKsef, zLimitemProbyRecznej, type WynikWysylki } from '@/lib/ksef/wysylka'
import { requirePermission } from '@/lib/panel/kontekst'

type WynikAkcji = { blad: string | null; komunikat?: string }

const ID = /^[a-z0-9]{1,40}$/i

function opis(w: WynikWysylki): WynikAkcji {
  if (w.wynik === 'przyjeta') return { blad: null, komunikat: `Faktura ${w.numer} przyjęta w KSeF${w.ksefNumer ? `: ${w.ksefNumer}` : ''}` }
  if (w.wynik === 'wystawiona') return { blad: null, komunikat: `Dokument ${w.numer} wystawiony poza KSeF (osoba prywatna)` }
  if (w.wynik === 'w_toku') return { blad: null, komunikat: w.powod }
  return { blad: w.powod }
}

const zaleznosci = (actorId: string) => ({ secrets: { env: process.env, envFallback: appModeOf(process.env) === 'self-host' }, actorId })

export async function ponowDokument(klucz: string): Promise<WynikAkcji> {
  const ctx = await requirePermission('zamowienia.faktury')
  const [rodzaj, id] = String(klucz ?? '').split(':')
  if (!id || !ID.test(id)) return { blad: 'Nie ma takiego dokumentu.' }
  if (rodzaj === 'k') {
    const w = await zLimitemProbyRecznej(zaleznosci(ctx.user.id), (d) => wyslijDoKsef(ctx.db, id, d))
    revalidatePath('/faktury')
    return opis(w)
  }
  return { blad: 'Nie ma takiego dokumentu.' }
}

/** Korekta KSeF przy zwrocie (lista faktur i karta zwrotu): uprawnienie korekt zwrotów. */
export async function wyslijKorekte(returnId: string): Promise<WynikAkcji> {
  const ctx = await requirePermission('zwroty.korekty')
  const id = String(returnId ?? '')
  if (!ID.test(id)) return { blad: 'Nie ma takiego zwrotu.' }
  const w = await zLimitemProbyRecznej(zaleznosci(ctx.user.id), (d) => wyslijKorekteKsef(ctx.db, id, d))
  revalidatePath('/faktury')
  revalidatePath(`/zwroty/${id}`)
  return opis(w)
}
