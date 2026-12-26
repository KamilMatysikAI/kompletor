// GET /api/produkty/pliki-druku/podglad-szablonu?kindId=…&productId=…&data=rrrr-mm-dd[&partia=…] — próbna etykieta
// z szablonu rodzaju dla jednego produktu („Podgląd” na karcie produktu otwiera nową kartę). Nic nie zapisuje.
// Sesja i uprawnienie `produkty.dodawanie` (to samo co „Wygeneruj i przypnij”). Klient bazy firmy z sesji (RLS):
// produkt albo rodzaj innej firmy = 404. Odmowa szablonu (zła albo miniona data, rodzaj bez wymiaru, brak składu)
// = 400 z komunikatem tekstowym do pokazania w karcie przeglądarki.
import { MSG_BRAK_PRODUKTU, MSG_BRAK_RODZAJU } from '@/lib/produkty/pliki-druku'
import { podgladSzablonu } from '@/lib/produkty/pliki-druku-szablon'
import { requirePermissionApi } from '@/lib/stanowisko/sesja-api'

export const dynamic = 'force-dynamic'

const ID = /^[a-z0-9]{1,40}$/i

const tekst = (message: string, status: number) =>
  new Response(message, { status, headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' } })

export async function GET(req: Request): Promise<Response> {
  const ctx = await requirePermissionApi('produkty.dodawanie')
  if (ctx instanceof Response) return ctx
  const q = new URL(req.url).searchParams
  const kindId = q.get('kindId') ?? ''
  const productId = q.get('productId') ?? ''
  if (!ID.test(kindId) || !ID.test(productId)) return tekst('Nie znaleziono', 404)
  const r = await podgladSzablonu(ctx.db, { kindId, productId, data: q.get('data') ?? '', partia: q.get('partia') })
  if (!r.ok) return tekst(r.message, r.message === MSG_BRAK_PRODUKTU || r.message === MSG_BRAK_RODZAJU ? 404 : 400)
  return new Response(new Uint8Array(r.pdf), {
    headers: {
      'Content-Type': 'application/pdf',
      'Content-Disposition': `inline; filename="podglad-etykiety-${r.data}.pdf"`,
      'Content-Length': String(r.pdf.length),
      'Cache-Control': 'private, no-store',
      'X-Content-Type-Options': 'nosniff',
      // tekst nie zmieścił się na etykiecie (PDF z „…”; generowanie takiej etykiety odmówi)
      ...(r.przycieto ? { 'X-Etykieta-Przycieta': '1' } : {}),
    },
  })
}
