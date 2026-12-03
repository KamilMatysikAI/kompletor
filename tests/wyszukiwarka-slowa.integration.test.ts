// wyszukiwarki karty (zamiennik, „Dodaj pozycję”) szukają po słowach w nazwie w dowolnej
// kolejności; API v1 i MCP (bez `slowa`) szukają całej frazy jak dotąd.
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { parseProductSearch, productSearchQuery, searchProducts } from '@/lib/api/produkty'
import { LIMIT_WYNIKOW, szukajProduktuDoZamowienia, szukajZamiennika } from '@/lib/karta/szukaj-produktu'
import { ORG_B, testDb, testSystemDb, truncateAll } from './db'
import { product, seedBase } from './rdzen-fixtures'

vi.mock('server-only', () => ({}))

const db = testDb()
const dbB = testDb({ organizationId: ORG_B })
afterAll(async () => {
  await db.$disconnect()
  await dbB.$disconnect()
})

beforeEach(async () => {
  await truncateAll(db)
  await seedBase(db)
  await seedBase(dbB)
})

async function nazwany(sku: string, title: string, stan: number): Promise<string> {
  const id = await product(db, sku, stan)
  await db.product.update({ where: { id }, data: { title } })
  return id
}

const DLA = { sku: 'A525-WLASNY', jednostka: 'SZT' as const, potrzeba: 2 }
const skus = (r: { produkty: { sku: string }[] }) => r.produkty.map((p) => p.sku)

describe('szukanie po słowach w nazwie', () => {
  it('słowa w dowolnej kolejności, każde musi wystąpić', async () => {
    await nazwany('A525-1', 'Napar testowy zimowy z goździkiem', 9)
    await nazwany('A525-2', 'Napar testowy letni', 9)
    expect(skus(await szukajZamiennika(db, 'zimowy napar', DLA))).toEqual(['A525-1'])
    expect(skus(await szukajZamiennika(db, 'goździkiem   testowy', DLA))).toEqual(['A525-1'])
    expect(skus(await szukajZamiennika(db, 'napar testowy', DLA))).toEqual(['A525-1', 'A525-2'])
    expect(skus(await szukajZamiennika(db, 'zimowy letni', DLA))).toEqual([])
    expect(skus(await szukajProduktuDoZamowienia(db, 'letni NAPAR'))).toEqual(['A525-2'])
  })

  it('polskie znaki i wielkość liter: „świąteczna” znajduje „Świąteczna” i „ŚWIĄTECZNA”', async () => {
    await nazwany('A525-S1', 'Mieszanka Świąteczna testowa', 9)
    await nazwany('A525-S2', 'MIESZANKA ŚWIĄTECZNA TESTOWA', 9)
    await nazwany('A525-S3', 'mieszanka świąteczna testowa', 9)
    expect(skus(await szukajZamiennika(db, 'świąteczna mieszanka', DLA))).toEqual(['A525-S1', 'A525-S2', 'A525-S3'])
    expect(skus(await szukajZamiennika(db, 'ŚWIĄTECZNA', DLA))).toEqual(['A525-S1', 'A525-S2', 'A525-S3'])
    expect(skus(await szukajProduktuDoZamowienia(db, 'Świąteczna testowa'))).toEqual(['A525-S1', 'A525-S2', 'A525-S3'])
  })

  it('warianty wielkości liter działają także w bazie z lokalizacją C (ILIKE składa wtedy tylko ASCII)', async () => {
    const s = testSystemDb()
    const tytul = 'Mieszanka Świąteczna testowa'
    // sam ILIKE w kolacji C nie składa „Ś”/„ś” — stąd warianty w zapytaniu
    const [{ bez }] = (await s.$queryRaw<{ bez: boolean }[]>`SELECT (${tytul}::text COLLATE "C") ILIKE '%świąteczna%' AS bez`) as [{ bez: boolean }]
    expect(bez).toBe(false)
    const { wariantyWielkosci } = await import('@/lib/api/produkty')
    const wzorce = wariantyWielkosci('świąteczna').map((w) => `%${w}%`)
    const [{ z }] = (await s.$queryRaw<{ z: boolean }[]>`SELECT (${tytul}::text COLLATE "C") ILIKE ANY(${wzorce}::text[]) AS z`) as [{ z: boolean }]
    expect(z).toBe(true)
  })

  it('SKU dopasowuje całą frazę, EAN dokładnie; firma B nie widzi produktów firmy A', async () => {
    await nazwany('A525-KOD-77', 'Towar bez słów frazy', 9)
    const e = await nazwany('A525-EAN', 'Towar z kodem', 9)
    await db.product.update({ where: { id: e }, data: { ean: '5900000000017' } })
    expect(skus(await szukajZamiennika(db, 'kod-77', DLA))).toEqual(['A525-KOD-77'])
    expect(skus(await szukajZamiennika(db, '5900000000017', DLA))).toEqual(['A525-EAN'])
    expect(skus(await szukajZamiennika(dbB, 'towar', DLA))).toEqual([])
  })
})

describe('wyszukiwarka zamiennika: nadające się na górze, limit', () => {
  it('nadające się przed nienadającymi się, w grupach po SKU; nadające się nie przepadają za limitem', async () => {
    // 20 nienadających się (za mało na stanie) stoi po SKU przed dwoma nadającymi się
    for (let i = 0; i < 20; i++) await nazwany(`A525-A${String(i).padStart(2, '0')}`, `Towar zamiennik ${i}`, 0)
    await nazwany('A525-Z1', 'Towar zamiennik dobry', 9)
    await nazwany('A525-Z2', 'Towar zamiennik drugi', 9)
    const r = await szukajZamiennika(db, 'zamiennik towar', DLA)
    expect(r.produkty).toHaveLength(LIMIT_WYNIKOW)
    expect(r.produkty.slice(0, 2).map((p) => [p.sku, p.powod])).toEqual([
      ['A525-Z1', null],
      ['A525-Z2', null],
    ])
    expect(r.produkty.slice(2).map((p) => p.sku)).toEqual(Array.from({ length: LIMIT_WYNIKOW - 2 }, (_, i) => `A525-A${String(i).padStart(2, '0')}`))
    expect(r.produkty.slice(2).every((p) => p.powod === 'za mało na stanie (potrzeba 2)')).toBe(true)
  })

  it('„Dodaj pozycję” tnie do limitu', async () => {
    for (let i = 0; i < LIMIT_WYNIKOW + 3; i++) await nazwany(`A525-D${String(i).padStart(2, '0')}`, `Towar dodawany ${i}`, 1)
    expect((await szukajProduktuDoZamowienia(db, 'dodawany towar')).produkty).toHaveLength(LIMIT_WYNIKOW)
  })
})

describe('API v1 i MCP (bez `slowa`): cała fraza jak dotąd', () => {
  it('fraza z dwóch słów w innej kolejności nie znajduje nazwy; fraza ciągła znajduje', async () => {
    await nazwany('A525-API', 'Napar testowy zimowy', 9)
    // dokładnie te parsery, którymi idą trasa /api/v1/produkty i narzędzie MCP
    const api = (fraza: string) => parseProductSearch(new URLSearchParams({ fraza }))
    const mcp = (fraza: string) => productSearchQuery({ fraza, rodzaj: null, aktywne: null, kategoria: null, limit: null, po: null }, 50)
    expect(api('zimowy napar').slowa).toBeUndefined()
    expect(mcp('zimowy napar').slowa).toBeUndefined()
    expect((await searchProducts(db, api('zimowy napar'))).produkty).toEqual([])
    expect((await searchProducts(db, mcp('zimowy napar'))).produkty).toEqual([])
    expect((await searchProducts(db, api('testowy zim'))).produkty.map((p) => p.sku)).toEqual(['A525-API'])
    expect((await searchProducts(db, mcp('testowy zim'))).produkty.map((p) => p.sku)).toEqual(['A525-API'])
    expect((await searchProducts(db, { ...api('zimowy napar'), slowa: true })).produkty.map((p) => p.sku)).toEqual(['A525-API'])
  })
})
