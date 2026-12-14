// /api/operator/v1/firmy/{firma}/hosting (kontrakt 4.4): odczyt, zapis (całość) i usunięcie konta hostingu.
// Zapis zmieniający stan = wpis w historii firmy (AuditLog `Organization.hosting`, autor `operator[:osoba]`).
import type { NextRequest } from 'next/server'
import { apiJson } from '@/lib/api/odpowiedzi'
import { apiZWiersza, parseKontoHostingu } from '@/lib/hosting/konto'
import { trescJson } from '@/lib/operator/dostep'
import { kontoHostingu, zapiszKontoHostingu } from '@/lib/operator/firmy'
import { trasaFirmy } from '@/lib/operator/trasy'

export const dynamic = 'force-dynamic'

type Params = { params: Promise<{ firma: string }> }

export async function GET(req: NextRequest, { params }: Params): Promise<Response> {
  const { firma } = await params
  return trasaFirmy(req, firma, 'hosting', async ({ sys, firma: f }) => {
    const k = await kontoHostingu(sys, f.id)
    return apiJson({ hosting: k ? apiZWiersza(k) : null })
  })
}

export async function PUT(req: NextRequest, { params }: Params): Promise<Response> {
  const { firma } = await params
  return trasaFirmy(req, firma, 'hosting', async ({ sys, firma: f, aktor }) => {
    const dane = parseKontoHostingu(await trescJson(req))
    return apiJson(await zapiszKontoHostingu(sys, f.id, dane, aktor))
  })
}

export async function DELETE(req: NextRequest, { params }: Params): Promise<Response> {
  const { firma } = await params
  return trasaFirmy(req, firma, 'hosting', async ({ sys, firma: f, aktor }) => apiJson(await zapiszKontoHostingu(sys, f.id, null, aktor)))
}
