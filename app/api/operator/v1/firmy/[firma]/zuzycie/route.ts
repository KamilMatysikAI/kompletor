// GET /api/operator/v1/firmy/{firma}/zuzycie (kontrakt 4.3): liczniki za okres. Zamówienia, AI i konta
// kanałów liczy klient TEJ firmy (RLS), użytkowników i konto hostingu klient systemowy (lib/operator/firmy.ts).
import type { NextRequest } from 'next/server'
import { apiJson } from '@/lib/api/odpowiedzi'
import { daneZWiersza, przekroczenia } from '@/lib/hosting/konto'
import { kontoHostingu, liczbaUzytkownikow } from '@/lib/operator/firmy'
import { trasaFirmy } from '@/lib/operator/trasy'
import { parseOkres, zuzycieFirmy } from '@/lib/operator/zuzycie'

export const dynamic = 'force-dynamic'

export async function GET(req: NextRequest, { params }: { params: Promise<{ firma: string }> }): Promise<Response> {
  const { firma } = await params
  return trasaFirmy(req, firma, 'zuzycie', async ({ sys, firma: f, db }) => {
    const okres = parseOkres(req.nextUrl.searchParams, new Date())
    const [z, uzytkownicy, konto] = await Promise.all([zuzycieFirmy(db(), okres), liczbaUzytkownikow(sys, f.id), kontoHostingu(sys, f.id)])
    const limity = konto ? daneZWiersza(konto).limity : null
    const p = przekroczenia(limity, { zamowieniaWMiesiacu: okres.pelnyMiesiac ? z.zamowienia.razem : 0, uzytkownicy, kontaKanalow: z.kontaKanalow })
    return apiJson({
      okres: { od: okres.od.toISOString(), do: okres.do.toISOString() },
      zamowienia: z.zamowienia,
      ai: z.ai,
      uzytkownicy,
      kontaKanalow: z.kontaKanalow,
      limity,
      przekroczenia: p,
    })
  })
}
