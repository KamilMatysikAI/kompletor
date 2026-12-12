import { afterAll, beforeEach, describe, expect, it } from 'vitest'
import { applyOrgPreset, loadImportConfig } from '@/lib/organizacje'
import { NoStockConflict, readNoStock, saveNoStock } from '@/lib/produkty/bez-stanu'
import { zalozProduktReczny } from '@/lib/produkty/karta'
import { ACME_PRESET } from '@/tests/preset-testowy'
import { ORG_A, ORG_B, seedImportConfig, TEST_ORGS, testDb, testSystemDb, truncateAll } from './db'

const a = testDb()
const b = testDb({ organizationId: ORG_B })
const sys = testSystemDb()
const USER = 'uzytkownik-testowy-1'

afterAll(async () => {
  await a.$disconnect()
  await b.$disconnect()
})
beforeEach(async () => {
  await truncateAll()
  await seedImportConfig()
})

describe('lista noStock w panelu', () => {
  it('zapis zmienia tylko noStock: reszta ustawień zostaje; flaga edytowanoWPanelu i AuditLog', async () => {
    await saveNoStock(a, { skus: ['ebook1', 'ebook2'], shopCategories: ['7100001:117'] }, USER)
    const org = await sys.organization.findUniqueOrThrow({ where: { id: ORG_A } })
    const st = org.settings as Record<string, Record<string, unknown>>
    expect(st['baselinker']).toEqual({ inventoryId: '77701' })
    expect(st['faktury']).toEqual(ACME_PRESET.settings!.faktury)
    expect(st['catalog']!['nonOfferSkus']).toEqual(ACME_PRESET.settings!.catalog!.nonOfferSkus)
    expect(st['catalog']!['edytowanoWPanelu']).toBe(true)
    expect(await readNoStock(a)).toEqual({ skus: ['ebook1', 'ebook2'], shopCategories: ['7100001:117'], editedInPanel: true })
    expect((await loadImportConfig(a)).catalog).toMatchObject({ noStockSkus: ['ebook1', 'ebook2'], noStockShopCategories: ['7100001:117'] })
    expect(await a.auditLog.count({ where: { entity: 'Organization.catalog.noStock', actorId: USER } })).toBe(1)
    // zapis bez zmian nie dokłada wpisu
    await saveNoStock(a, { skus: ['ebook1', 'ebook2'], shopCategories: ['7100001:117'] }, USER)
    expect(await a.auditLog.count({ where: { entity: 'Organization.catalog.noStock' } })).toBe(1)
  })

  it('wyczyszczona lista zostaje pusta po applyOrgPreset; bez flagi preset ją uzupełnia (jak dotąd)', async () => {
    const org = TEST_ORGS.find((o) => o.id === ORG_A)!
    const preset = { ...ACME_PRESET, channels: ACME_PRESET.channels!.map((c) => ({ ...c, active: true })), id: org.id, slug: org.slug, name: org.name }
    await saveNoStock(a, { skus: [], shopCategories: [] }, USER)
    await applyOrgPreset(sys, preset)
    expect(await readNoStock(a)).toEqual({ skus: [], shopCategories: [], editedInPanel: true })

    // kontrola: firma B z pustą listą bez flagi dostaje listę z presetu
    const orgB = TEST_ORGS.find((o) => o.id === ORG_B)!
    await sys.organization.update({ where: { id: ORG_B }, data: { settings: { catalog: { noStock: { skus: [] } } } } })
    await applyOrgPreset(sys, { ...preset, id: orgB.id, slug: orgB.slug, name: orgB.name })
    expect((await readNoStock(b)).skus).toEqual(['ebook1'])
  })

  it('SKU produktu ze stanem albo zestawu na liście = odmowa z wyjaśnieniem; usunięcie z listy nie rusza produktu', async () => {
    await a.warehouse.updateMany({ data: { stockSource: 'KOMPLETOR' } })
    expect((await zalozProduktReczny(a, { sku: 'STAN-1', rodzaj: 'zwykly', form: { nazwa: 'Towar' } }, USER, { hasWfirma: false })).ok).toBe(true)
    await expect(saveNoStock(a, { skus: ['ebook1', 'STAN-1'], shopCategories: [] }, USER)).rejects.toBeInstanceOf(NoStockConflict)
    await expect(saveNoStock(a, { skus: ['STAN-1'], shopCategories: [] }, USER)).rejects.toThrow(/produktem ze stanem/)
    expect((await readNoStock(a)).skus).toEqual(['ebook1'])

    expect((await zalozProduktReczny(a, { sku: 'EBOOK-X', rodzaj: 'bez-stanu', form: { nazwa: 'E-book X' } }, USER, { hasWfirma: false })).ok).toBe(true)
    await saveNoStock(a, { skus: ['ebook1'], shopCategories: [] }, USER)
    expect(await a.product.findFirstOrThrow({ where: { sku: 'EBOOK-X' } })).toMatchObject({ kind: 'DIGITAL', active: true })
  })
})
