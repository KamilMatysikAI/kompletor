import { normalizujSku, identyfikatorFakturowni } from './ustawienia'
import type { PozycjeRezerwacji } from './rezerwacje'

type Produkt = { id: string; sku: string; kind: string; unit: string }
type Linia = { id: string; productId: string | null; qty: number; qtyRejected: number; removed: boolean }
type Rezerwacja = { orderLineId: string; productId: string; warehouseId: string; qtyBase: number; state: string }

type Paczka = {
  parentOrderId: string | null
  packageNo: number
  dzieci: number
  braki: number
  lokalnyMagazynId: string
  linie: readonly Linia[]
  rezerwacje: readonly Rezerwacja[]
  produkty: readonly Produkt[]
  dopuszczoneSku: readonly string[] | null
  towary: ReadonlyMap<string, number>
}

export function pozycjePelnejPaczki(p: Paczka): PozycjeRezerwacji | null {
  if (p.parentOrderId || p.packageNo !== 1 || p.dzieci !== 0 || p.braki !== 0 || !p.lokalnyMagazynId || !p.linie.length) return null
  const produkty = new Map(p.produkty.map((x) => [x.id, x]))
  if (produkty.size !== p.produkty.length) return null
  const dopuszczone = p.dopuszczoneSku && new Set(p.dopuszczoneSku.map(normalizujSku))
  const zliczone = new Map<string, number>()
  const lokalneId = new Map<number, string>()
  const tysiaczne = new Map<number, number>()
  const linie = new Map(p.linie.map((l) => [l.id, l]))
  if (linie.size !== p.linie.length) return null
  for (const l of p.linie) {
    const produkt = l.productId && produkty.get(l.productId)
    if (!produkt || l.removed || !Number.isSafeInteger(l.qty) || l.qty <= 0 || l.qtyRejected !== 0 ||
        (produkt.kind !== 'STOCKED' && produkt.kind !== 'DIGITAL')) return null
  }
  for (const r of p.rezerwacje) {
    if (r.state === 'RELEASED') continue
    if (r.state !== 'ACTIVE' || r.warehouseId !== p.lokalnyMagazynId) return null
    const linia = linie.get(r.orderLineId)
    const produkt = produkty.get(r.productId)
    const sku = produkt && normalizujSku(produkt.sku)
    const id = sku && identyfikatorFakturowni(p.towary.get(sku))
    if (!linia || !produkt || produkt.kind !== 'STOCKED' || linia.productId !== r.productId || !sku ||
        (dopuszczone && !dopuszczone.has(sku)) || !id || !Number.isSafeInteger(r.qtyBase) || r.qtyBase <= 0 ||
        (produkt.unit !== 'SZT' && produkt.unit !== 'KG')) return null
    const poprzedni = lokalneId.get(id)
    if (poprzedni && poprzedni !== produkt.id) return null
    lokalneId.set(id, produkt.id)
    const nastepna = (zliczone.get(linia.id) ?? 0) + r.qtyBase
    if (!Number.isSafeInteger(nastepna)) return null
    zliczone.set(linia.id, nastepna)
    const ilosc = produkt.unit === 'KG' ? r.qtyBase : r.qtyBase * 1000
    const suma = (tysiaczne.get(id) ?? 0) + ilosc
    if (!Number.isSafeInteger(ilosc) || !Number.isSafeInteger(suma)) return null
    tysiaczne.set(id, suma)
  }
  for (const l of p.linie) {
    const produkt = produkty.get(l.productId!)!
    if (produkt.kind === 'STOCKED' && zliczone.get(l.id) !== l.qty) return null
    if (produkt.kind === 'DIGITAL' && zliczone.has(l.id)) return null
  }
  if (!tysiaczne.size) return null
  const wynik: PozycjeRezerwacji = {}
  for (const [id, ilosc] of tysiaczne) wynik[String(id)] = ilosc / 1000
  return wynik
}
