// POST /api/wydruki/karty/sprawdz — przed „Drukuj karty”: które z zaznaczonych zamówień mają już wydrukowaną kartę.
// Treść JSON `{ z: <id zamówień>, informacyjne?: true }` (jak przy wydruku). Odpowiedź
// `{ juz: [{ id, numer, wydruk, kiedy, kto }], nowe, wszystkie }`; pusta lista = drukuj od razu, bez pytania.
// Sam odczyt (bez numerów i zmian), ale tylko z panelu i z uprawnieniem do druku kart (`pakowanie.stanowisko`).
import type { NextRequest } from 'next/server'
import { kartyJuzWydrukowane } from '@/lib/stanowisko/karty'
import { requirePermissionApi } from '@/lib/stanowisko/sesja-api'
import { idZamowien, MAX_ZAMOWIEN } from '@/lib/stanowisko/zamowienia'

export const dynamic = 'force-dynamic'

export async function POST(req: NextRequest): Promise<Response> {
  const ctx = await requirePermissionApi('pakowanie.stanowisko')
  if (ctx instanceof Response) return ctx
  const site = req.headers.get('sec-fetch-site')
  if (site && site !== 'same-origin') return Response.json({ error: 'Tylko z panelu' }, { status: 403 })
  let tresc: unknown
  try {
    tresc = await req.json()
  } catch {
    return Response.json({ error: 'Treść żądania: { z: [id zamówień] }' }, { status: 400 })
  }
  const o = (typeof tresc === 'object' && tresc !== null ? tresc : {}) as Record<string, unknown>
  const surowe = Array.isArray(o.z) ? o.z.filter((x): x is string => typeof x === 'string').join(',') : typeof o.z === 'string' ? o.z : ''
  const ids = idZamowien(surowe)
  if (!ids.length) return Response.json({ error: 'Brak zamówień do sprawdzenia' }, { status: 400 })
  if (ids.length > MAX_ZAMOWIEN) return Response.json({ error: `Najwyżej ${MAX_ZAMOWIEN} zamówień w jednym wydruku` }, { status: 400 })
  const s = await kartyJuzWydrukowane(ctx.db, ids, { informacyjne: o.informacyjne === true })
  return Response.json(
    {
      juz: s.juz.map((k) => ({ id: k.orderId, numer: k.numer, wydruk: k.printNo, kiedy: k.printedAt.toISOString(), kto: k.kto })),
      nowe: s.nowe,
      wszystkie: s.wszystkie,
    },
    { headers: { 'Cache-Control': 'no-store' } },
  )
}
