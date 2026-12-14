// GET /api/operator/v1/firmy/{firma}/moduly (kontrakt 4.5): przełączniki firmy, klient TEJ firmy (RLS).
import type { NextRequest } from 'next/server'
import { apiJson } from '@/lib/api/odpowiedzi'
import { modulyFirmy } from '@/lib/operator/moduly'
import { trasaFirmy } from '@/lib/operator/trasy'

export const dynamic = 'force-dynamic'

export async function GET(req: NextRequest, { params }: { params: Promise<{ firma: string }> }): Promise<Response> {
  const { firma } = await params
  return trasaFirmy(req, firma, 'moduly', async ({ db }) => apiJson({ moduly: await modulyFirmy(db()) }))
}
