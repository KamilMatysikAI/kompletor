// POST /api/wydruki/pliki-produktow — druk plików przypiętych do produktów (karta produktu, druk masowy z listy) na
// stanowisko druku. Treść JSON:
// { stanowisko: <id stanowiska>, klucz: <losowy na jedno kliknięcie>, pozycje: [{ productId, kindId, kopie }] }
// (najwyżej 200 pozycji, kopie 1–500). Odpowiedź 200: { wyniki: [{ productId, kindId, stan: 'zlecone' | 'brak-pliku' |
// 'blad', jobId?, powod? }] } w kolejności pozycji; stan każdego zlecenia panel odpytuje przez GET
// /api/wydruki/zlecenia/<jobId>. Błąd całego żądania: { error } z kodem 400/403/404/413, a także 404 (nie ma
// stanowiska), 409 (stanowisko wyłączone albo jeden wspólny powód dla wszystkich pozycji z plikiem, np. stary
// program druku). Pozycje ponad 200 MiB łącznego rozmiaru plików: stan 'blad' z powodem „Za dużo danych…”.
// Uprawnienie `pakowanie.stanowisko` (requirePermissionApi; brak = 404). Żądanie z obcej strony (`Sec-Fetch-Site`) = 403.
// Powtórka z tym samym kluczem zwraca te same zlecenia bez drugiego wydruku (lib/druk/panel.ts, zlecPlikiProduktow).
import type { NextRequest } from 'next/server'
import { czytajJson } from '@/lib/druk/agent-api'
import { parsujPlikiProduktow, zlecPlikiProduktow } from '@/lib/druk/panel'
import { BladDruku } from '@/lib/druk/zlecenia'
import { requirePermissionApi } from '@/lib/stanowisko/sesja-api'

export const dynamic = 'force-dynamic'

// 200 pozycji × ok. 110 B (dwa identyfikatory do 64 znaków, kopie, nazwy pól) ≈ 22 KB przy najdłuższych
// identyfikatorach; zwykłe (cuid, 25 znaków) to ok. 70 B na pozycję. 64 KB daje zapas na formatowanie JSON-a,
// a nadal odcina śmieci przed parsowaniem.
const MAKS_TRESCI_PLIKOW = 64 * 1024

export async function POST(req: NextRequest): Promise<Response> {
  const ctx = await requirePermissionApi('pakowanie.stanowisko')
  if (ctx instanceof Response) return ctx
  const site = req.headers.get('sec-fetch-site')
  if (site && site !== 'same-origin') return Response.json({ error: 'Druk tylko z panelu' }, { status: 403 })
  const tresc = await czytajJson(req, MAKS_TRESCI_PLIKOW)
  if (!tresc.ok) return tresc.odpowiedz
  const z = parsujPlikiProduktow(tresc.json)
  if ('blad' in z) return Response.json({ error: z.blad }, { status: 400 })
  try {
    return Response.json(await zlecPlikiProduktow(ctx.db, { userId: ctx.user.id, nazwa: ctx.user.name }, z), { headers: { 'Cache-Control': 'no-store' } })
  } catch (e) {
    if (e instanceof BladDruku) return Response.json({ error: e.message }, { status: e.status })
    throw e
  }
}
