// Limit produktów pakietu hostingu przy imporcie katalogu: nowe pozycje ponad limit odrzucone z linią w raporcie
// importu, istniejące aktualizują się normalnie; self-host bez limitu. Dane fikcyjne (tests/fixtures.ts).
import { afterAll, beforeEach, describe, expect, it } from 'vitest'
import { analyze } from '@/lib/import/katalog'
import { persistImport } from '@/lib/import/zapis'
import { smallRaw } from './fixtures'
import { seedImportConfig, testDb, truncateAll } from './db'

const db = testDb()
beforeEach(async () => {
  await truncateAll(db)
  await seedImportConfig()
})
afterAll(() => db.$disconnect())

const HOSTED = { APP_MODE: 'hosted', LIMIT_PRODUKTOW_FIRMY: '2' }

describe('limit produktów przy imporcie katalogu (tryb hosted)', () => {
  it('nowe ponad limit: linia w raporcie, reszta zapisana; drugi przebieg aktualizuje istniejące bez odmowy', async () => {
    const s = await persistImport(db, smallRaw(), analyze(smallRaw()), { env: HOSTED })
    expect(await db.product.count()).toBe(2)
    const odmowy = await db.importIssue.findMany({ where: { runId: s.runId, kind: 'limit-produktow' }, select: { message: true } })
    expect(odmowy.length).toBeGreaterThan(0)
    expect(odmowy[0]!.message).toMatch(/pakiet/)
    expect(s.status).toBe('PARTIAL')

    const przed = await db.product.findMany({ orderBy: { sku: 'asc' }, select: { id: true, sku: true } })
    await db.product.updateMany({ data: { priceGross: null } })
    const s2 = await persistImport(db, smallRaw(), analyze(smallRaw()), { env: HOSTED })
    expect(await db.product.findMany({ orderBy: { sku: 'asc' }, select: { id: true, sku: true } })).toEqual(przed)
    // istniejące produkty odświeżone z wFirmy mimo pełnego limitu
    expect(await db.product.count({ where: { wfirmaGoodId: { not: null }, priceGross: { not: null } } })).toBe(2)
    expect(await db.importIssue.count({ where: { runId: s2.runId, kind: 'limit-produktow' } })).toBe(odmowy.length)
  })

  it('self-host: bez limitu', async () => {
    const s = await persistImport(db, smallRaw(), analyze(smallRaw()), { env: { LIMIT_PRODUKTOW_FIRMY: '2' } })
    expect(await db.importIssue.count({ where: { runId: s.runId, kind: 'limit-produktow' } })).toBe(0)
    expect(await db.product.count()).toBeGreaterThan(2)
  })
})
