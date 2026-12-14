// GET /api/operator/v1/firmy/{firma} (kontrakt 4.2): szczegóły firmy bez danych klientów sklepu.
import type { NextRequest } from 'next/server'
import { apiJson } from '@/lib/api/odpowiedzi'
import { szczegolyFirmy } from '@/lib/operator/firmy'
import { trasaFirmy } from '@/lib/operator/trasy'

export const dynamic = 'force-dynamic'

export async function GET(req: NextRequest, { params }: { params: Promise<{ firma: string }> }): Promise<Response> {
  const { firma } = await params
  return trasaFirmy(req, firma, 'firma', async ({ sys, firma: f }) => apiJson(await szczegolyFirmy(sys, f)))
}
