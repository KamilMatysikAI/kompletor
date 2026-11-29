// Menu boczne panelu z licznikami: jedno miejsce, z którego menu budują layout panelu (pierwsze wczytanie
// strony) i trasa GET /api/panel/menu (odświeżanie liczników w otwartej karcie bez przeładowania). Ten sam zestaw
// zapytań co dotąd w layoucie: braki do decyzji, `licznikiPanelu` (groupBy statusów, „Wymaga działania”, statusy
// firmy, „Po terminie”) i to, czy firma ma sekcję BL. Uprawnienia i klient bazy wyłącznie z sesji (RLS firmy).
import 'server-only'
import { safeError } from '@/lib/auth/zmiana-hasla'
import { firmaMaBlWPanelu } from '@/lib/kanaly/firma'
import { navCounts } from '@/lib/panel/dane'
import type { PanelContext } from '@/lib/panel/kontekst'
import { pozycjeStatusow } from '@/lib/panel/menu-statusy'
import { zbudujMenu, type SekcjaMenu } from '@/lib/panel/nawigacja'
import { licznikiPanelu } from '@/lib/panel/zamowienia-lista'

function bladLicznika(co: string, e: unknown): null {
  console.error(`[panel] liczniki menu (${co}): ${safeError(e)}`)
  return null
}

/**
 * Menu osoby z licznikami. Liczniki menu to dodatek; ich awaria (np. przekroczony
 * czas zapytania) daje menu bez liczników i statusów oraz wpis w logu serwera, a nie błąd całego panelu.
 */
export async function menuPanelu(ctx: Pick<PanelContext, 'db' | 'permissions'>): Promise<SekcjaMenu[]> {
  return (await menuPaneluZeStanem(ctx)).menu
}

/**
 * Jak `menuPanelu`, plus `pelne`: `false`, gdy któryś licznik padł i menu jest okrojone (bez liczników i statusów).
 * Layout rysuje okrojone menu (lepsze niż błąd panelu); trasa odświeżania go NIE oddaje, żeby karta
 * nie podmieniała pełnego menu pustym do następnego odświeżenia.
 */
export async function menuPaneluZeStanem(ctx: Pick<PanelContext, 'db' | 'permissions'>): Promise<{ menu: SekcjaMenu[]; pelne: boolean }> {
  const [counts, statusy, maBl] = await Promise.all([
    navCounts(ctx.db).catch((e: unknown) => bladLicznika('braki', e)),
    licznikiPanelu(ctx.db).catch((e: unknown) => bladLicznika('statusy', e)),
    firmaMaBlWPanelu(ctx.db),
  ])
  const menu = zbudujMenu({
    uprawnienia: ctx.permissions,
    maBl,
    liczniki: { zamowienia: statusy?.grupy.wymaga ?? 0, braki: counts?.shortages ?? 0 },
    // statusy firmy (grupy, kolory, liczniki) z tych samych liczników; „Ustaw statusy” dla osoby z ustawieniami
    statusyZamowien: statusy ? pozycjeStatusow(statusy, { ustawienia: ctx.permissions.has('ustawienia') }) : [],
  })
  return { menu, pelne: counts !== null && statusy !== null }
}
