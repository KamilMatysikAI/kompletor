// Kto widzi cenę zakupu produktu. Koszt zakupu to dane właściciela, nie magazynu (lib/auth/uprawnienia.ts, opis
// `raporty.sprzedaz`): na karcie produktu cenę zakupu i jej zmiany w historii dostaje tylko osoba, która i tak widzi
// koszt w innej ścieżce: edycja katalogu i eksport CSV z cenami zakupu (`produkty.dodawanie`) albo raport sprzedaży
// z marżą (`raporty.sprzedaz`). Pozostałym pole nie trafia ani do HTML, ani do danych komponentu klienckiego.
import type { Permission } from '@/lib/auth/uprawnienia'

export const UPRAWNIENIA_CENY_ZAKUPU = ['produkty.dodawanie', 'raporty.sprzedaz'] as const satisfies readonly Permission[]

/** Klucze wpisów historii produktu (AuditLog `Product`) z ceną zakupu. */
export const POLA_CENY_ZAKUPU: readonly string[] = ['purchasePriceNet']

export function widziCeneZakupu(uprawnienia: ReadonlySet<Permission>): boolean {
  return UPRAWNIENIA_CENY_ZAKUPU.some((p) => uprawnienia.has(p))
}

/**
 * Wpis historii bez pól ceny zakupu (dla osoby, która jej nie widzi). Wpis, w którym zmieniła się tylko cena zakupu,
 * zostaje jako „zmiana” bez wartości: osoba widzi, że ktoś coś zmienił, ale nie co i na ile.
 */
export function bezCenyZakupu(v: unknown): unknown {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return v
  const out: Record<string, unknown> = {}
  for (const [k, x] of Object.entries(v as Record<string, unknown>)) if (!POLA_CENY_ZAKUPU.includes(k)) out[k] = x
  return out
}
