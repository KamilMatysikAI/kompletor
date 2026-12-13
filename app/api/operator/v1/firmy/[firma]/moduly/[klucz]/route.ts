// PUT /api/operator/v1/firmy/{firma}/moduly/{klucz} (kontrakt 4.5): przełączenie modułu tak jak z panelu
// (ta sama funkcja zapisu, ten sam wpis w historii, autor `operator[:osoba]`).
import type { NextRequest } from 'next/server'
import { ApiInputError, apiError, apiJson } from '@/lib/api/odpowiedzi'
import { trescJson } from '@/lib/operator/dostep'
import { przelaczModul } from '@/lib/operator/moduly'
import { trasaFirmy } from '@/lib/operator/trasy'

export const dynamic = 'force-dynamic'

export async function PUT(req: NextRequest, { params }: { params: Promise<{ firma: string; klucz: string }> }): Promise<Response> {
  const { firma, klucz } = await params
  return trasaFirmy(req, firma, 'modul', async ({ db, aktor }) => {
    const body = await trescJson(req)
    const w = body && typeof body === 'object' && !Array.isArray(body) ? (body as Record<string, unknown>)['wlaczony'] : undefined
    if (typeof w !== 'boolean') throw new ApiInputError('Pole wlaczony musi być true albo false', 'wlaczony')
    const r = await przelaczModul(db(), klucz, w, aktor)
    if (!r) return apiError(404, 'Nie ma takiego modułu')
    return apiJson(r)
  })
}
