// GET /api/panel/menu — menu boczne z licznikami dla karty panelu otwartej od dawna: layout Next nie renderuje
// się ponownie przy nawigacji ani przy zmianie z innej karty, stanowiska czy workera, więc menu pyta o liczniki samo
// (co 60 s przy widocznej karcie, po powrocie do karty, po nawigacji). Sesja i `panel.podglad` (requirePermissionApi:
// 401 bez sesji, 403 przy haśle startowym, 404 bez podglądu), klient bazy wyłącznie firmy z sesji (RLS), menu budowane
// wg uprawnień osoby tą samą funkcją co w layoucie. `firma` w odpowiedzi: karta innej firmy (zmiana firmy w drugiej
// karcie) nie podmienia swojego menu cudzym.
// odpytywanie nie przedłuża sesji (`requirePermissionApi(..., { odpytywanie: true })`: 12 h
// bezczynności dalej wylogowuje, kontrole sesji bez zmian); awaria liczników = 503 bez menu, karta zostaje na
// ostatnim stanie zamiast podmieniać pełne menu okrojonym.
import { menuPaneluZeStanem } from '@/lib/panel/menu-panelu'
import { requirePermissionApi } from '@/lib/stanowisko/sesja-api'

export const dynamic = 'force-dynamic'

const BEZ_CACHE = { 'Cache-Control': 'private, no-store' }

export async function GET(): Promise<Response> {
  const ctx = await requirePermissionApi('panel.podglad', { odpytywanie: true })
  if (ctx instanceof Response) return new Response(ctx.body, { status: ctx.status, headers: { ...Object.fromEntries(ctx.headers), ...BEZ_CACHE } })
  const { menu, pelne } = await menuPaneluZeStanem(ctx)
  if (!pelne) return Response.json({ error: 'Liczniki chwilowo niedostępne' }, { status: 503, headers: BEZ_CACHE })
  return Response.json({ firma: ctx.organization.organizationId, menu }, { headers: BEZ_CACHE })
}
