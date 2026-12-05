// GET /api/faktury/csv: zestawienie wystawionych faktur i korekt („KSeF bezpośrednio”, w KSeF i poza KSeF) dla
// księgowej, za okres daty wystawienia z filtrów listy faktur (te same parametry adresu: rok, mies, seria, stan, nz).
// Sesja z uprawnieniem `zamowienia.faktury` (lista faktur) i `klienci.dane` (plik niesie nazwy nabywców i NIP-y); wpis
// w dzienniku podglądów danych klienta przy każdym pobraniu (lib/dokumenty/eksport-csv.ts). Żądanie z obcej strony = 403.
// Plik nie jest zapisywany po naszej stronie, a błąd nie trafia do logów z danymi nabywcy.
import type { NextRequest } from 'next/server'
import { eksportFakturCsv } from '@/lib/dokumenty/eksport-csv'
import { filtryZAdresu, parametryZUrl } from '@/lib/dokumenty/lista-adres'
import { naglowekPobrania } from '@/lib/dokumenty/pdf'
import { requirePermissionApi } from '@/lib/stanowisko/sesja-api'

export const dynamic = 'force-dynamic'

export async function GET(req: NextRequest): Promise<Response> {
  const ctx = await requirePermissionApi('zamowienia.faktury')
  if (ctx instanceof Response) return ctx
  if (!ctx.permissions.has('klienci.dane')) return Response.json({ error: 'Zestawienie zawiera dane nabywców: potrzebne uprawnienie do danych klientów' }, { status: 403 })
  const site = req.headers.get('sec-fetch-site')
  if (site && site !== 'same-origin' && site !== 'none') return Response.json({ error: 'Zestawienie tylko z panelu' }, { status: 403 })
  const { f } = await filtryZAdresu(ctx.db, parametryZUrl(req.nextUrl.searchParams), { env: process.env, organizationId: ctx.organization.organizationId, userId: ctx.user.id, mozeKlient: true })
  const w = await eksportFakturCsv(ctx.db, f, { actorId: ctx.user.id })
  const okres = f.rok ? `${f.rok}${f.miesiac ? `-${String(f.miesiac).padStart(2, '0')}` : ''}` : 'wszystkie'
  return new Response(w.csv, {
    headers: {
      'content-type': 'text/csv; charset=utf-8',
      'content-disposition': naglowekPobrania(`faktury-${okres}.csv`, 'attachment'),
      'cache-control': 'no-store',
      'x-dokumenty': String(w.dokumenty),
      ...(w.obciete ? { 'x-obciete': '1' } : {}),
    },
  })
}
