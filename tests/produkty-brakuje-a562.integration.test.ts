// Kolumna „Brakuje” na liście produktów (sztuki do nadrobienia dla czekających zamówień).
//  1. liczba = suma braków OPEN i SHIP_LATER przy zamówieniach niezamkniętych (= „Brakuje razem” na liście Braki towaru),
//     bez braków „do zwrotu” i bez zamówień wysłanych/anulowanych; przedsprzedaż liczona, z plakietką;
//  2. zestaw wirtualny: liczba przy składniku, zestaw sam 0;
//  3. sortowanie po „Brakuje” przez całą listę (strony), produkty bez braku na końcu, zgodne z liczbą w kolumnie;
//  4. zakładka „Brakuje”: tylko produkty z brakiem, razem z sortem i wyszukiwaniem;
//  5. izolacja firm: braki firmy B nie trafiają do listy ani liczb firmy A.
// Dane wyłącznie testowe (zmyślone produkty i zamówienia).
import { afterAll, beforeEach, describe, expect, it } from 'vitest'
import { brakujeProduktow, PAGE_SIZE, productsPage, type ProductFilter, type ProductRow } from '@/lib/panel/dane'
import { grupujPoProdukcie, pozycjeBrakow } from '@/lib/panel/braki'
import { ingestOrder } from '@/lib/rdzen/zamowienia'
import type { SortTabeli } from '@/lib/panel/tabela'
import { ORG_B, testDb, truncateAll } from './db'
import { bundle, order, product, seedBase, T0 } from './rdzen-fixtures'

const a = testDb()
const b = testDb({ organizationId: ORG_B })

afterAll(async () => {
  await a.$disconnect()
  await b.$disconnect()
})

type Ids = { lizak: string; przed: string; skladnik: string; zestaw: string; pozniej: string; zwrot: string; anul: string; pelny: string; wypelniacze: string[]; bB: string }

async function zamow(db: typeof a, productId: string, qty: number): Promise<string> {
  const r = await ingestOrder(db, order([{ productId, qty }]), { now: T0 })
  return r.orderId!
}

async function seed(): Promise<Ids> {
  await truncateAll()
  await seedBase(a)
  await seedBase(b)
  // lizak: dwa zamówienia bez towaru (3 + 2 = 5)
  const lizak = await product(a, 'LIZAK', 0)
  await zamow(a, lizak, 3)
  await zamow(a, lizak, 2)
  // przedsprzedaż: 4 szt. czekają na dostawę
  const przed = await product(a, 'PRZED', 0)
  await a.product.update({ where: { id: przed }, data: { presale: true, presaleLimit: 100 } })
  await zamow(a, przed, 4)
  // zestaw 2 × składnik bez stanu, 3 zestawy → brak 6 na składniku
  const skladnik = await product(a, 'SKLADNIK', 0)
  const zestaw = await bundle(a, 'ZESTAW', [{ id: skladnik, qty: 2 }])
  await zamow(a, zestaw, 3)
  // „wyślij później” (SHIP_LATER) też czeka na towar: 7
  const pozniej = await product(a, 'POZNIEJ', 0)
  const oP = await zamow(a, pozniej, 7)
  await a.shortage.updateMany({ where: { orderId: oP }, data: { state: 'SHIP_LATER' } })
  // brak „do zwrotu” (paczka wyszła bez towaru) i brak przy anulowanym zamówieniu: nie do nadrobienia
  const zwrot = await product(a, 'ZWROT', 0)
  const oZ = await zamow(a, zwrot, 9)
  await a.shortage.updateMany({ where: { orderId: oZ }, data: { state: 'REFUND_PENDING' } })
  const anul = await product(a, 'ANUL', 0)
  const oA = await zamow(a, anul, 8)
  await a.order.update({ where: { id: oA }, data: { status: 'ANULOWANE' } })
  // ten sam produkt: drugie zamówienie wysłane (nie liczy się), trzecie czeka (1)
  const oW = await zamow(a, anul, 5)
  await a.order.update({ where: { id: oW }, data: { status: 'WYSLANE' } })
  await zamow(a, anul, 1)
  // towar na stanie: zamówienie zarezerwowane, brak 0
  const pelny = await product(a, 'PELNY', 50)
  await zamow(a, pelny, 2)
  // wypełniacze: lista ma dwie strony
  const wypelniacze: string[] = []
  for (let i = 0; i < PAGE_SIZE; i++) wypelniacze.push(await product(a, `W-${String(i).padStart(3, '0')}`, 1))
  // firma B: duży brak, który przy wycieku stanąłby na początku listy A
  const bB = await product(b, 'B-BRAK', 0)
  await zamow(b, bB, 999)
  return { lizak, przed, skladnik, zestaw, pozniej, zwrot, anul, pelny, wypelniacze, bB }
}

async function wszystkieStrony(db: typeof a, sort: SortTabeli, filter: ProductFilter = 'wszystkie', q?: string): Promise<{ rows: ProductRow[]; total: number }> {
  const first = await productsPage(db, { filter, sort, page: 1, q })
  const strony = Math.max(1, Math.ceil(first.total / PAGE_SIZE))
  const rows = [...first.rows]
  for (let s = 2; s <= strony; s++) rows.push(...(await productsPage(db, { filter, sort, page: s, q })).rows)
  return { rows, total: first.total }
}

/** Kolejność oczekiwana: liczba „Brakuje” (0 = bez liczby, na końcu w obu kierunkach), remis po nazwie i id. */
function oczekiwana(rows: ProductRow[], malejaco: boolean): string[] {
  const v = (r: ProductRow) => (r.brakuje > 0 ? r.brakuje : null)
  return [...rows]
    .sort((x, y) => {
      const vx = v(x)
      const vy = v(y)
      if (vx === null && vy !== null) return 1
      if (vy === null && vx !== null) return -1
      if (vx !== null && vy !== null && vx !== vy) return (vx < vy ? -1 : 1) * (malejaco ? -1 : 1)
      if (x.title !== y.title) return x.title < y.title ? -1 : 1
      return x.id < y.id ? -1 : 1
    })
    .map((r) => r.id)
}

let ids: Ids
beforeEach(async () => {
  ids = await seed()
}, 120_000)

describe('lista produktów: kolumna „Brakuje”', () => {
  it('liczba = otwarte braki przy czekających zamówieniach; zestaw na składniku; przedsprzedaż z plakietką', async () => {
    const m = await brakujeProduktow(a, [ids.lizak, ids.przed, ids.skladnik, ids.zestaw, ids.pozniej, ids.zwrot, ids.anul, ids.pelny, ids.bB])
    expect(Object.fromEntries(m)).toEqual({ [ids.lizak]: 5, [ids.przed]: 4, [ids.skladnik]: 6, [ids.pozniej]: 7, [ids.anul]: 1 })
    const { rows } = await wszystkieStrony(a, { klucz: 'produkt', kierunek: 'rosnaco' })
    const w = (id: string) => rows.find((r) => r.id === id)!
    expect([w(ids.lizak).brakuje, w(ids.przed).brakuje, w(ids.skladnik).brakuje, w(ids.zestaw).brakuje, w(ids.zwrot).brakuje, w(ids.pelny).brakuje]).toEqual([5, 4, 6, 0, 0, 0])
    expect(w(ids.przed).presale).toBe(true)
    expect(w(ids.lizak).presale).toBe(false)
  })

  it('ta sama liczba co „Brakuje razem” na liście Braki towaru (widok po produkcie)', async () => {
    const grupy = grupujPoProdukcie(await pozycjeBrakow(a, {}))
    const m = await brakujeProduktow(a, grupy.map((g) => g.productId))
    expect(Object.fromEntries(grupy.map((g) => [g.productId, g.qty]))).toEqual(Object.fromEntries(m))
  })

  it('sortowanie po „Brakuje” przez wszystkie strony, w obu kierunkach; bez braku na końcu', async () => {
    for (const kierunek of ['malejaco', 'rosnaco'] as const) {
      const { rows, total } = await wszystkieStrony(a, { klucz: 'brakuje', kierunek })
      expect(total).toBe(8 + PAGE_SIZE) // 7 towarów + zestaw + wypełniacze
      expect(new Set(rows.map((r) => r.id)).size).toBe(total)
      expect(rows.map((r) => r.id)).toEqual(oczekiwana(rows, kierunek === 'malejaco'))
    }
    const malejaco = (await productsPage(a, { filter: 'wszystkie', sort: { klucz: 'brakuje', kierunek: 'malejaco' } })).rows
    expect(malejaco.slice(0, 5).map((r) => [r.id, r.brakuje])).toEqual([
      [ids.pozniej, 7],
      [ids.skladnik, 6],
      [ids.lizak, 5],
      [ids.przed, 4],
      [ids.anul, 1],
    ])
    expect(malejaco.some((r) => r.id === ids.bB)).toBe(false)
  })

  it('zakładka „Brakuje”: tylko produkty z brakiem, z sortem i wyszukiwaniem', async () => {
    const { rows, total } = await wszystkieStrony(a, { klucz: 'brakuje', kierunek: 'malejaco' }, 'brakuje')
    expect(total).toBe(5)
    expect(rows.map((r) => r.id)).toEqual([ids.pozniej, ids.skladnik, ids.lizak, ids.przed, ids.anul])
    expect(rows.every((r) => r.brakuje > 0)).toBe(true)
    const szukaj = await productsPage(a, { filter: 'brakuje', q: 'LIZAK' })
    expect(szukaj.rows.map((r) => [r.id, r.brakuje])).toEqual([[ids.lizak, 5]])
    // nazwa rosnąco (sort domyślny) też działa w zakładce
    expect((await productsPage(a, { filter: 'brakuje' })).rows.map((r) => r.title)).toEqual(['Towar testowy ANUL', 'Towar testowy LIZAK', 'Towar testowy POZNIEJ', 'Towar testowy PRZED', 'Towar testowy SKLADNIK'])
  })

  it('izolacja firm: firma B widzi tylko swój brak, firma A nie widzi braku B', async () => {
    const zB = await productsPage(b, { filter: 'brakuje', sort: { klucz: 'brakuje', kierunek: 'malejaco' } })
    expect(zB.rows.map((r) => [r.id, r.brakuje])).toEqual([[ids.bB, 999]])
    expect((await brakujeProduktow(a, [ids.bB])).size).toBe(0)
    expect((await productsPage(a, { filter: 'brakuje' })).rows.some((r) => r.id === ids.bB)).toBe(false)
  })
})
