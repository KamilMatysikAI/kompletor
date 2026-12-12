import { indeksTowarow, naJednostkeBazowa, stanyZMagazynu } from '../fakturownia/katalog'
import type { KlientFakturowni } from '../fakturownia/klient'
import { identyfikatorFakturowni, normalizujSku } from '../fakturownia/ustawienia'
import type { UnitT } from './normalizacja'
import type { FetchIssue } from './pobieranie'

export type ZrodloKataloguFakturowni = { api: KlientFakturowni; magazynId: number; suchyPrzebieg: boolean }
export type TowarImportuFakturowni = { sku: string; unit: UnitT; count: number }

export function jednostkaTowaruFakturowni(v: unknown): UnitT | null {
  const jednostka = normalizujSku(v)
  if (jednostka === 'kg') return 'KG'
  return ['', 'szt', 'szt.', 'sztuka'].includes(jednostka) ? 'SZT' : null
}

export const wycofanyTowarFakturowni = (r: Record<string, unknown>) => ['1', 'true', 'yes'].includes(String(r['disabled']).toLowerCase())

export async function pobierzTowaryFakturowni({ api, magazynId }: ZrodloKataloguFakturowni, issues: FetchIssue[]): Promise<TowarImportuFakturowni[]> {
  const rows = await api.wszystkie('/products.json')
  const indeks = indeksTowarow(rows)
  const stany = stanyZMagazynu(await api.wszystkie('/products.json', { warehouse_id: magazynId }))
  const wyniki = new Map<string, TowarImportuFakturowni>()
  for (const sku of indeks.dublety) issues.push({ kind: 'fakturownia-towar', ref: sku, message: 'Kilka towarów Fakturowni ma ten sam kod SKU.' })
  for (const row of rows) {
    const sku = normalizujSku(row['code'])
    const id = identyfikatorFakturowni(row['id'])
    if (!id || indeks.poKodzie.get(sku) !== id) continue
    if (wycofanyTowarFakturowni(row)) continue
    const unit = jednostkaTowaruFakturowni(row['quantity_unit'])
    if (!unit) {
      issues.push({ kind: 'fakturownia-towar', ref: sku, message: 'Jednostka Fakturowni spoza sztuk i kilogramów.' })
      continue
    }
    const count = naJednostkeBazowa(stany.get(id) ?? 0, unit)
    if (count === null) {
      issues.push({ kind: 'fakturownia-towar', ref: sku, message: 'Nieprawidłowy stan magazynowy Fakturowni.' })
      continue
    }
    wyniki.set(sku, { sku, unit, count })
  }
  return [...wyniki.values()]
}
