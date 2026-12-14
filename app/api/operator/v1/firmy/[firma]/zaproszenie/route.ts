// POST /api/operator/v1/firmy/{firma}/zaproszenie (kontrakt docs/api-operatora.md, zmiana 4): nowe zaproszenie
// właściciela firmy bez aktywnego właściciela (mail nie doszedł, link wygasł); firma z właścicielem = 409. Tylko
// w trybie hostingu; poprzednie otwarte zaproszenie na ten adres zostaje cofnięte.
import type { NextRequest } from 'next/server'
import { apiJson } from '@/lib/api/odpowiedzi'
import { HostingInputError } from '@/lib/hosting/konto'
import { zaproszeniaPocztaInstancji } from '@/lib/hosting/poczta-instancji'
import { trescJson } from '@/lib/operator/dostep'
import { trasaFirmy } from '@/lib/operator/trasy'
import { parseWlasciciel, zaprosWlasciciela } from '@/lib/operator/zakladanie'

export const dynamic = 'force-dynamic'

type Params = { params: Promise<{ firma: string }> }

export async function POST(req: NextRequest, { params }: Params): Promise<Response> {
  const { firma } = await params
  return trasaFirmy(req, firma, 'zaproszenie', async ({ sys, firma: f, aktor }) => {
    const tresc = await trescJson(req)
    if (!tresc || typeof tresc !== 'object' || Array.isArray(tresc)) throw new HostingInputError('Treść musi być obiektem JSON', 'tresc')
    for (const k of Object.keys(tresc)) if (k !== 'wlasciciel') throw new HostingInputError(`Nieznane pole ${k}`, k)
    const wlasciciel = parseWlasciciel((tresc as Record<string, unknown>)['wlasciciel'])
    return apiJson(await zaprosWlasciciela(sys, f, wlasciciel, aktor, { env: process.env, now: new Date(), sender: zaproszeniaPocztaInstancji(process.env) }), 201)
  })
}
