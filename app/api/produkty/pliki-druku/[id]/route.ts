// GET /api/produkty/pliki-druku/<id> — podgląd PDF-u do druku z karty produktu („Podgląd” otwiera nową kartę).
// Sesja i uprawnienie podglądu panelu (to samo, co otwiera kartę produktu; osoba ze stanowiskiem pakowania też je ma,
// bo bez niego nie ma panelu). Klient bazy firmy z sesji (RLS): plik innej firmy = 404. Tylko aktywny plik: plik
// z archiwum (podmieniony albo usunięty) = 404, żeby stary link nie pokazywał nieaktualnej wersji.
import { czytajBajty } from '@/lib/produkty/pliki-druku'
import { requirePermissionApi } from '@/lib/stanowisko/sesja-api'

export const dynamic = 'force-dynamic'

const ID_PLIKU = /^[0-9a-f-]{36}$/i

const nieMa = () => Response.json({ error: 'Nie znaleziono' }, { status: 404 })

/** Nazwa do nagłówka: wersja ASCII bez cudzysłowów i ukośników plus pełna nazwa w `filename*` (RFC 5987). */
function naglowekNazwy(nazwa: string): string {
  const czysta = nazwa.replace(/[\r\n"\\/]/g, '_').slice(0, 200) || 'plik.pdf'
  const ascii = czysta.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/[^\x20-\x7e]/g, '_')
  const utf = encodeURIComponent(czysta).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)
  return `inline; filename="${ascii}"; filename*=UTF-8''${utf}`
}

export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }): Promise<Response> {
  const ctx = await requirePermissionApi('panel.podglad')
  if (ctx instanceof Response) return ctx
  const { id } = await params
  if (!ID_PLIKU.test(id)) return nieMa()
  const r = await czytajBajty(ctx.db, id)
  if (!r || !r.plik.active) return nieMa()
  return new Response(new Uint8Array(r.bytes), {
    headers: {
      'Content-Type': 'application/pdf',
      'Content-Disposition': naglowekNazwy(r.plik.fileName),
      'Content-Length': String(r.bytes.length),
      'Cache-Control': 'private, no-store',
      'X-Content-Type-Options': 'nosniff',
    },
  })
}
