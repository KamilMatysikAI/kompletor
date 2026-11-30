// Wspólne pomocniki do danych bez typu (kolumny Json, odpowiedzi API, formularze). Jedno miejsce zamiast kopii
// w każdym module: ta sama definicja „obiektu” i „tekstu” wszędzie, gdzie czytamy dane z granicy.

/** Zwykły obiekt JSON (nie null, nie tablica). Typ wyniku można zawęzić: `isObj<Prisma.JsonObject>(v)`. */
export function isObj<T extends object = Record<string, unknown>>(v: unknown): v is T {
  return !!v && typeof v === 'object' && !Array.isArray(v)
}

/** Obiekt albo pusty obiekt (brak, null, tablica, wartość prosta). */
export function obiekt(v: unknown): Record<string, unknown> {
  return isObj(v) ? v : {}
}

/** Obiekt albo null. */
export function obiektLubNull(v: unknown): Record<string, unknown> | null {
  return isObj(v) ? v : null
}

/**
 * Obiekt z wartości, która bywa obiektem albo tekstem JSON z obiektem (dawny zapis pól konfiguracji jako tekst).
 * Zły JSON, tablica albo wartość prosta = null.
 */
export function obiektZJson(v: unknown): Record<string, unknown> | null {
  if (isObj(v)) return v
  if (typeof v !== 'string' || !v.trim()) return null
  try {
    const o: unknown = JSON.parse(v)
    return isObj(o) ? o : null
  } catch {
    return null
  }
}

/**
 * Wartość pola konfiguracji typu `json` przed parserem pola: obiekt bez zmian, dawny tekst JSON sparsowany (zły JSON
 * rzuca, żeby wołający mógł zgłosić „nieczytelne dane”), reszta = null.
 */
export function wartoscPolaJson(v: unknown): unknown {
  if (isObj(v)) return v
  return typeof v === 'string' ? (JSON.parse(v) as unknown) : null
}

/** Pole konfiguracji jako tekst do formularza: obiekt (pole `json`) jako JSON, brak jako pusty tekst. */
export function tekstPola(v: unknown): string {
  if (v === undefined || v === null) return ''
  return isObj(v) ? JSON.stringify(v) : String(v)
}

/** Niepusty tekst (przycięty) albo skończona liczba jako tekst; reszta = null. */
export function tekst(v: unknown): string | null {
  if (typeof v === 'string') return v.trim() ? v.trim() : null
  return typeof v === 'number' && Number.isFinite(v) ? String(v) : null
}

/**
 * Jak `tekst`, ale liczba 0 = brak. Odpowiedzi BaseLinkera i wFirmy wpisują 0 tam, gdzie nie ma identyfikatora
 * (np. `invoice_id: 0`), więc zero nie może udawać numeru.
 */
export function tekstBezZera(v: unknown): string | null {
  return v === 0 ? null : tekst(v)
}

/** Tylko niepusty tekst (przycięty); liczby i reszta = null. */
export function tylkoTekst(v: unknown): string | null {
  return typeof v === 'string' && v.trim() ? v.trim() : null
}

/** Pole formularza jako tekst (brak = pusty); `max` ucina zbyt długą wartość. */
export function poleFormularza(form: FormData, k: string, max?: number): string {
  const v = String(form.get(k) ?? '')
  return max === undefined ? v : v.slice(0, max)
}
