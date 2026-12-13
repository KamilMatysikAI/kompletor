// Punkt cięcia konta kanału: ustawienie `zamowieniaOd` (chwila podłączenia konta). Zamówienie złożone w kanale przed tą
// chwilą, którego Kompletor jeszcze nie przyjął, zostaje tylko w kopii z powodem pominięcia (`sprzed-punktu-ciecia`):
// bez rezerwacji, faktury i paczki. Chroni przed drugim wejściem zamówień obsłużonych przed podłączeniem konta (ręcznie
// albo w innym systemie), gdy kanał zmieni je już po starcie odczytu. Egzekucja w hoście odczytu
// (lib/cien/odczyt-zamowien.ts, `pollAccount` → `handleChannelOrder`), wyłącznie dla kont, których adapter deklaruje pole
// w swoim manifeście; punkt w przyszłości host pomija z alertem, a formularz konta odrzuca datę dalszą niż godzina od teraz.
import type { ConfigField } from './kontrakt'

export const ZAMOWIENIA_OD = 'zamowieniaOd'

/** Powód pominięcia kopii zamówienia złożonego przed `zamowieniaOd`. */
export const SPRZED_PUNKTU_CIECIA = 'sprzed-punktu-ciecia'

/** Data i godzina ze strefą (`Z` albo `±hh:mm`); sama data bez strefy liczyłaby się jako UTC, więc nie przechodzi. */
export const ZAMOWIENIA_OD_WZOR = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?(Z|[+-]\d{2}:\d{2})$/

/** Pole manifestu konta (formularz „Ustawienia i klucze”); opcjonalne, puste = bez punktu cięcia. */
export const POLE_ZAMOWIENIA_OD: ConfigField = {
  key: ZAMOWIENIA_OD,
  type: 'string',
  required: false,
  description: 'zamówienia od (punkt cięcia): zamówienia złożone wcześniej nie wchodzą do Kompletora',
  pattern: ZAMOWIENIA_OD_WZOR,
  maxLength: 40,
  przyklad: '2026-12-11T08:00:00+01:00',
}

/** `zamowieniaOd` konta albo null (brak albo nieczytelne; formularz konta przepuszcza tylko `ZAMOWIENIA_OD_WZOR`). */
export function zamowieniaOdKonta(config: Record<string, unknown> | undefined): Date | null {
  const v = config?.[ZAMOWIENIA_OD]
  if (typeof v !== 'string' || !ZAMOWIENIA_OD_WZOR.test(v.trim())) return null
  const t = Date.parse(v.trim())
  return Number.isFinite(t) ? new Date(t) : null
}

/** Najdalej tyle w przód formularz konta przyjmuje punkt cięcia (ustawienie „od pełnej godziny”); dalej = pomyłka. */
export const ZAPAS_PUNKTU_CIECIA_MS = 3600_000

/** Czy manifest adaptera konta deklaruje pole punktu cięcia (tylko wtedy host je stosuje). */
export function deklarujePunktCiecia(m: { config: readonly ConfigField[] } | null | undefined): boolean {
  return !!m?.config.some((f) => f.key === ZAMOWIENIA_OD)
}

/**
 * Problem punktu cięcia przy zapisie ustawień konta: data późniejsza niż `now` + `ZAPAS_PUNKTU_CIECIA_MS` (pomyłka w roku
 * albo strefie) pominęłaby po cichu każde nowe zamówienie. Zwraca zdanie dla człowieka albo null.
 */
export function problemPunktuCiecia(config: Record<string, unknown>, now: Date): string | null {
  const od = zamowieniaOdKonta(config)
  if (!od || od.getTime() <= now.getTime() + ZAPAS_PUNKTU_CIECIA_MS) return null
  return `„Zamówienia od” (${String(config[ZAMOWIENIA_OD]).trim()}) jest w przyszłości: najpóźniej godzina od teraz. Sprawdź rok, godzinę i strefę czasową (np. +01:00 zimą w Polsce)`
}

/**
 * Punkt cięcia, który host odczytu zamówień stosuje do konta: tylko gdy manifest adaptera deklaruje pole i data nie jest
 * dalej niż `ZAPAS_PUNKTU_CIECIA_MS` w przód (ten sam margines co formularz: punkt „od pełnej godziny” działa od razu,
 * więc zamówienia złożone przed nim nie wchodzą). `wPrzyszlosci` = punkt dalszy niż margines: host go pomija (zamówienia wchodzą normalnie)
 * i zgłasza alert konta, zamiast po cichu pomijać zamówienia.
 */
export function punktCieciaKonta(
  manifest: { config: readonly ConfigField[] } | null | undefined,
  config: Record<string, unknown> | undefined,
  now: Date,
): { od: Date | null; wPrzyszlosci: Date | null } {
  if (!deklarujePunktCiecia(manifest)) return { od: null, wPrzyszlosci: null }
  const od = zamowieniaOdKonta(config)
  if (od && od.getTime() > now.getTime() + ZAPAS_PUNKTU_CIECIA_MS) return { od: null, wPrzyszlosci: od }
  return { od, wPrzyszlosci: null }
}
