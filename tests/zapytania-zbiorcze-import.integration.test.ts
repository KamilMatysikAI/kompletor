// Pułap zapytań importu katalogu: przy kilku tysiącach wierszy (towary wFirmy, produkty BL, oferty sklepu) zapis kopii
// i ofert nie może pytać bazy o każdy wiersz osobno. Wynik (statystyki przebiegu, wiersze w bazie) taki jak dotąd.
// Dane fikcyjne.
import { afterAll, beforeEach, describe, expect, it } from 'vitest'
import { analyze, type RawSources } from '@/lib/import/katalog'
import { persistImport } from '@/lib/import/zapis'
import { bl, shop, smallRaw, wf } from './fixtures'
import { seedImportConfig, testDb, truncateAll } from './db'
import { policzZapytania } from './licznik-zapytan'

const db = testDb()
beforeEach(async () => {
  await truncateAll(db)
  await seedImportConfig()
})
afterAll(() => db.$disconnect())

const N = 1000

function duzyKatalog(): RawSources {
  const raw = smallRaw()
  const goods = Array.from({ length: N }, (_, i) =>
    wf({
      id: `9${i}`,
      code: `KAT-${i}`,
      name: `Towar katalogowy ${i}`,
      count: i % 7,
      countBase: i % 7,
    }),
  )
  const products = Array.from({ length: N }, (_, i) =>
    bl({
      id: `8${i}`,
      sku: `KAT-${i}`,
      name: `Produkt katalogowy ${i}`,
      wfirmaGoodIdLink: `9${i}`,
      links: { shop_7100001: { productId: `7${i}`, variantId: '0' } },
      locations: i % 2 ? { bl_1: `R-${i % 40}` } : null,
    }),
  )
  const shopOffers = Array.from({ length: N }, (_, i) => shop({ productId: `7${i}`, sku: `KAT-${i}` }))
  return {
    ...raw,
    bl: { ...raw.bl, products: [...raw.bl.products, ...products] },
    wfirma: {
      goods: [...raw.wfirma!.goods, ...goods],
      total: raw.wfirma!.goods.length + N,
    },
    shopOffers: [...raw.shopOffers, ...shopOffers],
  }
}

describe('import katalogu: zapis kopii i ofert zbiorczo', () => {
  it(`${N} towarów, ${N} produktów BL i ${N} ofert: zapytań nie przybywa z każdym wierszem, wynik bez zmian`, async () => {
    const raw = duzyKatalog()
    const a = analyze(raw)
    const pierwszy = await policzZapytania(() => persistImport(db, raw, a))
    const drugi = await policzZapytania(() => persistImport(db, raw, analyze(raw)))
    console.log(`[zapytania] import ${3 * N} wierszy: pierwszy przebieg ${pierwszy.zapytan}, drugi ${drugi.zapytan}`)
    const bezRunId = ({ runId: _r, ...s }: { runId: string }) => s
    expect(bezRunId(pierwszy.wynik)).toMatchObject({
      status: 'OK',
      products: N + 3,
      bundles: 1,
      stocksCreated: N + 3,
      stocksKept: 0,
      locationsSet: 0,
      wfirmaGoods: N + 3,
      blProducts: N + 4,
      channelOffers: N + 3,
      channelOffersDeactivated: 0,
      issues: 0,
    })
    expect(bezRunId(drugi.wynik)).toMatchObject({
      status: 'OK',
      products: N + 3,
      stocksCreated: 0,
      stocksKept: N + 3,
      locationsSet: 0,
      wfirmaGoods: N + 3,
      blProducts: N + 4,
      channelOffers: N + 3,
      issues: 0,
    })
    expect(await db.wfirmaGood.count()).toBe(N + 3)
    expect(await db.blProduct.count({ where: { productId: { not: null } } })).toBe(N + 4)
    expect(await db.channelOffer.count({ where: { active: true } })).toBe(N + 3)
    expect(await db.stock.count({ where: { location: { not: null } } })).toBe(N / 2)
    const k5 = await db.blProduct.findFirstOrThrow({
      where: { id: '85' },
      select: { productId: true, locations: true },
    })
    expect(k5.locations).toEqual({ bl_1: 'R-5' })
    expect(
      await db.product.findUniqueOrThrow({
        where: { id: k5.productId! },
        select: { sku: true },
      }),
    ).toEqual({ sku: 'KAT-5' })
  }, 600_000)
})

describe('import katalogu: błąd jednego wiersza w porcji', () => {
  it('towar z ceną poza zakresem kolumny: tylko ten wiersz w ImportIssue, reszta porcji zapisana (nowe i zmienione)', async () => {
    const raw = duzyKatalog()
    raw.wfirma!.goods.push(wf({ id: 'ZLY-1', name: 'Towar z ceną poza zakresem', priceNetRetail: 1e13 }))
    const s = await persistImport(db, raw, analyze(raw))
    expect(s.wfirmaGoods).toBe(N + 3)
    expect(s.status).toBe('PARTIAL')
    expect(await db.importIssue.count({ where: { runId: s.runId, kind: 'wfirma-towar', ref: 'ZLY-1' } })).toBe(1)
    expect(await db.wfirmaGood.count()).toBe(N + 3)
    // drugi przebieg: zmieniona nazwa jednego towaru i dalej zły wiersz
    raw.wfirma!.goods[5] = { ...raw.wfirma!.goods[5]!, name: 'Nazwa zmieniona' }
    const s2 = await persistImport(db, raw, analyze(raw))
    expect(s2.wfirmaGoods).toBe(N + 3)
    expect(await db.importIssue.count({ where: { runId: s2.runId, kind: 'wfirma-towar' } })).toBe(1)
    expect((await db.wfirmaGood.findFirstOrThrow({ where: { id: raw.wfirma!.goods[5]!.id } })).name).toBe('Nazwa zmieniona')
    expect(await db.wfirmaGood.count({ where: { importRunId: s2.runId } })).toBe(N + 3)
  }, 600_000)
})
