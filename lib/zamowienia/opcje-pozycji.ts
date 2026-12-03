/**
 * Opcje pozycji wybrane przez klienta w kanale (mielenie kawy, pojemność, kolor, pola wtyczek),
 * zapisane w `OrderLine.channelOptions` jako `[{ name, value }]`. Moduł bez bazy i bez Prisma:
 * używają go widoki serwerowe, komponenty klienta, wydruki i API.
 */
export type OpcjaPozycjiWidok = { name: string; value: string }

const MAX_OPCJI = 20

function tekst(v: unknown, max: number): string | null {
  if (typeof v !== 'string' && typeof v !== 'number') return null
  const t = String(v).replace(/\s+/g, ' ').trim()
  if (!t) return null
  return t.length > max ? `${t.slice(0, max - 1).trimEnd()}…` : t
}

/** `channelOptions` z bazy (Json?) jako lista opcji; NULL, nie-tablica albo same śmieci = pusta lista. */
export function opcjePozycjiZKolumny(v: unknown): OpcjaPozycjiWidok[] {
  if (!Array.isArray(v)) return []
  const wynik: OpcjaPozycjiWidok[] = []
  for (const x of v as unknown[]) {
    if (wynik.length >= MAX_OPCJI) break
    if (!x || typeof x !== 'object' || Array.isArray(x)) continue
    const r = x as Record<string, unknown>
    const name = tekst(r['name'], 100)
    const value = tekst(r['value'], 300)
    if (name && value) wynik.push({ name, value })
  }
  return wynik
}

/** pole `opcje` do rozpięcia w obiekcie pozycji widoku: tylko gdy są opcje (brak opcji = brak pola). */
export function opcjeLinii(v: unknown): { opcje?: OpcjaPozycjiWidok[] } {
  const o = opcjePozycjiZKolumny(v)
  return o.length ? { opcje: o } : {}
}

/** jedna opcja jako „Nazwa: wartość”. */
export function opcjaTekst(o: OpcjaPozycjiWidok): string {
  return `${o.name}: ${o.value}`
}

/** wszystkie opcje w jednej linii („Mielenie kawy: drobno · Pojemność: 50g”); brak opcji = pusty tekst. */
export function opcjeTekst(opcje: readonly OpcjaPozycjiWidok[] | null | undefined, sep = ' · '): string {
  return (opcje ?? []).map(opcjaTekst).join(sep)
}
