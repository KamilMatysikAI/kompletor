// Eksport XLSX raportu „Ceny w kanałach” z tym samym filtrem co ekran (konto, status, szukanie). Sesja i `panel.podglad`
// przez requirePermissionApi, dane przez klienta firmy z sesji (RLS). Sam odczyt bazy, bez danych klientów.
import type { NextRequest } from 'next/server'
import { arkuszCen } from '@/lib/ceny/arkusz'
import { raportCen } from '@/lib/ceny/raport'
import { STATUSY, type StatusCeny } from '@/lib/ceny/cena'
import { XLSX_TYP, zapiszXlsx } from '@/lib/arkusz/xlsx'
import { requirePermissionApi } from '@/lib/stanowisko/sesja-api'

export const dynamic = 'force-dynamic'

export async function GET(req: NextRequest): Promise<Response> {
  const ctx = await requirePermissionApi('panel.podglad')
  if (ctx instanceof Response) return ctx
  const sp = req.nextUrl.searchParams
  const filtr = sp.get('status') || (sp.get('roznice') === '1' ? 'ROZNICA' : '')
  const status = (STATUSY as string[]).includes(filtr) ? (filtr as StatusCeny) : null
  const r = await raportCen(ctx.db, { konto: sp.get('konto') || null, status, tylkoReczne: filtr === 'reczne', szukaj: (sp.get('szukaj') ?? '').slice(0, 100) || null })
  const plik = zapiszXlsx(arkuszCen(r))
  const dzien = new Date().toISOString().slice(0, 10)
  return new Response(new Uint8Array(plik), {
    headers: {
      'Content-Type': XLSX_TYP,
      'Content-Disposition': `attachment; filename="ceny-w-kanalach-${dzien}.xlsx"`,
      'Cache-Control': 'private, no-store',
    },
  })
}
