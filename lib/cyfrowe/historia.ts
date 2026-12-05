// Wpisy historii zmian produktu (AuditLog) o plikach i linkach dla klienta: zapis w lib/cyfrowe/zasoby.ts, opis
// słowami na karcie produktu (app/(panel)/produkty/[id]/page.tsx). Jedno miejsce na wartości pola `trescCyfrowa`,
// żeby zapis i opis się nie rozjechały.

export const WPIS_PLIK_DODANY = 'plik dodany'
export const WPIS_LINK_DODANY = 'link dodany'
export const WPIS_USUNIETY = 'usunięte (archiwum)'

/** Opis wpisu o pliku albo linku dla klienta; null = wpis nie dotyczy plików dla klienta. */
export function opisWpisuTresci(after: Record<string, unknown>): string | null {
  const co = after['trescCyfrowa']
  if (typeof co !== 'string') return null
  const nazwa = typeof after['nazwa'] === 'string' && after['nazwa'] ? `: ${after['nazwa']}` : ''
  if (co === WPIS_PLIK_DODANY) return `dodany plik dla klienta${nazwa}`
  if (co === WPIS_LINK_DODANY) return `dodany link dla klienta${nazwa}`
  if (co === WPIS_USUNIETY) return `usunięty plik albo link dla klienta${nazwa}`
  return `pliki dla klienta: ${co}${nazwa}`
}
