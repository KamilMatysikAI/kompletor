// /api/operator/v1/firmy (kontrakt docs/api-operatora.md 4.1 i zmiana 4): lista firm instalacji stronami po id, założenie firmy.
import type { NextRequest } from 'next/server'
import { ApiInputError, apiJson } from '@/lib/api/odpowiedzi'
import { listaFirm } from '@/lib/operator/firmy'
import { trasaOperatora } from '@/lib/operator/trasy'
import { trescJson } from '@/lib/operator/dostep'
import { parseNowaFirma, zalozFirmeZZaproszeniem } from '@/lib/operator/zakladanie'
import { zaproszeniaPocztaInstancji } from '@/lib/hosting/poczta-instancji'

export const dynamic = 'force-dynamic'

export async function GET(req: NextRequest): Promise<Response> {
  return trasaOperatora(req, 'firmy', async ({ sys }) => {
    const q = req.nextUrl.searchParams
    const limitRaw = q.get('limit')
    const limit = limitRaw === null ? 200 : Number(limitRaw)
    if (!Number.isInteger(limit) || limit < 1 || limit > 500) throw new ApiInputError('limit musi być liczbą 1–500', 'limit')
    const aktywne = q.get('aktywne') ?? 'wszystkie'
    if (aktywne !== 'tak' && aktywne !== 'nie' && aktywne !== 'wszystkie') throw new ApiInputError('aktywne: tak, nie albo wszystkie', 'aktywne')
    const po = q.get('po')
    if (po !== null && !/^[a-z0-9_-]{1,64}$/.test(po)) throw new ApiInputError('po: id firmy', 'po')
    const moduly = q.get('moduly') ?? 'nie'
    if (moduly !== 'tak' && moduly !== 'nie') throw new ApiInputError('moduly: tak albo nie', 'moduly')
    return apiJson(await listaFirm(sys, { limit, po, aktywne, moduly: moduly === 'tak' }))
  })
}

/**
 * POST /api/operator/v1/firmy (kontrakt, zmiana 4): nowa firma z zaproszeniem pierwszego właściciela, tylko w trybie
 * hostingu. 201 z firmą, kontem hostingu i stanem zaproszenia (link tylko wtedy, gdy mail nie wyszedł).
 */
export async function POST(req: NextRequest): Promise<Response> {
  return trasaOperatora(req, 'firmy:zaloz', async ({ sys, aktor }) => {
    const dane = parseNowaFirma(await trescJson(req))
    const r = await zalozFirmeZZaproszeniem(sys, dane, aktor, { env: process.env, now: new Date(), sender: zaproszeniaPocztaInstancji(process.env) })
    return apiJson(r, 201)
  })
}
