// GET /api/v1/raporty/podpowiedzi (zakres `raporty:odczyt`): podpowiedzi sprzedażowe rok do roku (spadek,
// szczyt z liczbą do przygotowania, wzrost ponad zapas, brak towaru) z liczbami źródłowymi, znacznikiem pewności
// i odnośnikiem do Raportów z dokładnymi datami. Te same liczby co GET /api/v1/raporty/sprzedaz dla tych dat. Same
// agregaty, bez danych klientów. Klucz API (requireApiKey), dane firmy klucza (RLS). Opis: docs/api.md, docs/podpowiedzi.md.
import type { NextRequest } from 'next/server'
import { requireApiKey } from '@/lib/api/klucze'
import { ApiInputError, apiError, apiJson, inputErrorResponse } from '@/lib/api/odpowiedzi'
import { parseZapytaniePodpowiedzi, podpowiedziApi } from '@/lib/api/podpowiedzi'

export const dynamic = 'force-dynamic'

export async function GET(req: NextRequest): Promise<Response> {
  const ctx = await requireApiKey(req, 'raporty:odczyt')
  if (ctx instanceof Response) return ctx
  try {
    return apiJson(await podpowiedziApi(ctx.db, parseZapytaniePodpowiedzi(req.nextUrl.searchParams)))
  } catch (e) {
    if (e instanceof ApiInputError) return inputErrorResponse(e)
    console.error('[api/v1/raporty/podpowiedzi] błąd odczytu', (e as Error)?.name)
    return apiError(500, 'Błąd serwera')
  }
}
