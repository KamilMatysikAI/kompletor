// Lista produktów sortowana po kolumnie liczonej (stan) przy dużym katalogu: pomiar czasu i liczby poleceń SQL
// oraz poprawność pierwszej strony. Dane fikcyjne.
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { PAGE_SIZE, productsPage } from '@/lib/panel/dane'
import { DEFAULT_WAREHOUSE } from '@/lib/rdzen/stan'
import { testDb, truncateAll } from './db'
import { policzZapytania } from './licznik-zapytan'

const db = testDb()
const N = 20_000

beforeAll(async () => {
  await truncateAll()
  await db.warehouse.create({ data: { id: DEFAULT_WAREHOUSE, name: 'Główny (test)' } })
  const produkty = Array.from({ length: N }, (_, i) => ({
    sku: `DUZY-${String(i).padStart(5, '0')}`,
    kind: 'STOCKED' as const,
    unit: 'SZT' as const,
    title: `Produkt testowy ${String(i).padStart(5, '0')}`,
    nameAccounting: `Towar testowy ${i}`,
  }))
  for (let i = 0; i < N; i += 5000) await db.product.createMany({ data: produkty.slice(i, i + 5000) })
  const ids = await db.product.findMany({ select: { id: true, sku: true } })
  const stany = ids.map((p) => ({ productId: p.id, warehouseId: DEFAULT_WAREHOUSE, physical: Number(p.sku.slice(-5)) % 997, wfirmaCount: Number(p.sku.slice(-5)) % 997, wfirmaReadAt: new Date(), reserved: 0 }))
  for (let i = 0; i < stany.length; i += 5000) await db.stock.createMany({ data: stany.slice(i, i + 5000) })
}, 300_000)
afterAll(() => db.$disconnect())

describe(`lista produktów: sortowanie po stanie przy ${N} produktach`, () => {
  it('pierwsza strona „Dostępne” malejąco: największe stany, kolejność jak w kolumnie; pomiar czasu i zapytań', async () => {
    const t0 = performance.now()
    const zNazwa = await policzZapytania(() => productsPage(db, { filter: 'wszystkie', sort: { klucz: 'produkt', kierunek: 'rosnaco' } }))
    const t1 = performance.now()
    const zStan = await policzZapytania(() => productsPage(db, { filter: 'wszystkie', sort: { klucz: 'dostepne', kierunek: 'malejaco' } }))
    const t2 = performance.now()
    const zStanSzukaj = await policzZapytania(() => productsPage(db, { filter: 'wszystkie', q: 'Produkt testowy 1', sort: { klucz: 'dostepne', kierunek: 'malejaco' }, page: 3 }))
    const t3 = performance.now()
    console.log(
      `[zapytania] lista produktów ${N}: nazwa ${Math.round(t1 - t0)} ms / ${zNazwa.zapytan} zap., stan ${Math.round(t2 - t1)} ms / ${zStan.zapytan} zap., stan z wyszukiwaniem s.3 ${Math.round(t3 - t2)} ms / ${zStanSzukaj.zapytan} zap.`,
    )
    expect(zStan.wynik.total).toBe(N)
    expect(zStan.wynik.rows).toHaveLength(PAGE_SIZE)
    const dostepne = zStan.wynik.rows.map((r) => r.available!)
    expect(dostepne[0]).toBe(996)
    expect([...dostepne].sort((x, y) => y - x)).toEqual(dostepne)
    // remisy po nazwie rosnąco
    const pierwsze996 = zStan.wynik.rows.filter((r) => r.available === 996).map((r) => r.title)
    expect([...pierwsze996].sort()).toEqual(pierwsze996)
    expect(zStanSzukaj.wynik.total).toBe(10_000)
    expect(zStanSzukaj.wynik.rows.every((r) => r.title.startsWith('Produkt testowy 1'))).toBe(true)
  }, 300_000)
})
