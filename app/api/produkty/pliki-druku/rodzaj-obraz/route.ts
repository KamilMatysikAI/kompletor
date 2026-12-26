// GET /api/produkty/pliki-druku/rodzaj-obraz?rodzaj=<id>&k=logo|tlo — miniatura logo albo tła rodzaju pliku do druku
// na ekranie Ustawienia → Wysyłka i druk → Pliki do druku. Sesja i uprawnienie `ustawienia` (jak reszta ekranu),
// klient bazy firmy z sesji (RLS): rodzaj innej firmy, brak pliku albo plik o zmienionych bajtach = 404. Bajty to
// plik sprawdzony przy wgraniu (PNG albo JPG po treści), typ podawany z treści, `nosniff`, bez publicznego cache.
import type { NextRequest } from 'next/server'
import { sniffFileKind } from '@/lib/files/upload-guard'
import { czytajObrazyRodzaju } from '@/lib/produkty/pliki-druku-obrazy'
import { requirePermissionApi } from '@/lib/stanowisko/sesja-api'

export const dynamic = 'force-dynamic'

const ID_RODZAJU = /^[a-z0-9]{1,40}$/i
const nieMa = () => Response.json({ error: 'Nie znaleziono' }, { status: 404 })

export async function GET(req: NextRequest): Promise<Response> {
  const ctx = await requirePermissionApi('ustawienia')
  if (ctx instanceof Response) return ctx
  const rodzaj = req.nextUrl.searchParams.get('rodzaj') ?? ''
  const k = req.nextUrl.searchParams.get('k')
  if (!ID_RODZAJU.test(rodzaj) || (k !== 'logo' && k !== 'tlo')) return nieMa()
  const obrazy = await czytajObrazyRodzaju(ctx.db, rodzaj)
  const bytes = obrazy[k]
  if (!bytes) return nieMa()
  const typ = sniffFileKind(bytes)
  if (typ !== 'png' && typ !== 'jpg') return nieMa()
  return new Response(new Uint8Array(bytes), {
    headers: {
      'Content-Type': typ === 'png' ? 'image/png' : 'image/jpeg',
      'Content-Disposition': 'inline',
      'Content-Length': String(bytes.length),
      'Cache-Control': 'private, no-store',
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'none'; sandbox",
    },
  })
}
