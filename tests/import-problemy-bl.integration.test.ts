// Raport przebiegu importu katalogu: treść problemów pobierania w ImportRun.reportMarkdown; odmowa BaseLinkera przy
// ofertach sklepu albo zamówieniach daje PARTIAL bez wyłączania ofert.
import { afterAll, beforeEach, describe, expect, it } from 'vitest'
import { analyze } from '@/lib/import/katalog'
import { persistImport } from '@/lib/import/zapis'
import { seedImportConfig, testDb, truncateAll } from './db'
import { smallRaw } from './fixtures'

const db = testDb()
beforeEach(async () => {
  await truncateAll(db)
  await seedImportConfig()
})
afterAll(() => db.$disconnect())

const ODMOWA = 'ERROR_USER_ACCOUNT_BLOCKED Konto nieaktywne'

describe('import katalogu: BaseLinker odmawia części źródeł', () => {
  it('oferty sklepu i zamówienia odrzucone przez BL → PARTIAL z treścią w raporcie, aktywne oferty bez zmian', async () => {
    await persistImport(db, smallRaw(), analyze(smallRaw()))
    const aktywne = await db.channelOffer.findMany({ where: { active: true }, select: { externalId: true }, orderBy: { externalId: 'asc' } })
    expect(aktywne.length).toBeGreaterThan(0)
    const raw = smallRaw()
    raw.shopOffers = []
    raw.sales = { ...raw.sales, lines: [], complete: false }
    raw.issues.push(
      { kind: 'bl-sklep', ref: 'shop_7100001', message: `BL getInventoryExternalStorageProductsList: ${ODMOWA}` },
      { kind: 'bl-zamowienia', ref: 'getOrders', message: `BL getOrders: ${ODMOWA}` },
    )
    const s = await persistImport(db, raw, analyze(raw))
    expect(s.status).toBe('PARTIAL')
    expect(s.channelOffersDeactivated ?? 0).toBe(0)
    expect(s.staleRemoved ?? 0).toBe(0)
    expect(await db.channelOffer.findMany({ where: { active: true }, select: { externalId: true }, orderBy: { externalId: 'asc' } })).toEqual(aktywne)
    const run = await db.importRun.findUniqueOrThrow({ where: { id: s.runId } })
    expect(run.status).toBe('PARTIAL')
    expect(run.reportMarkdown).toContain('## Problemy pobierania (2)')
    expect(run.reportMarkdown).toContain('### BaseLinker (2)')
    expect(run.reportMarkdown).toContain(`oferty sklepu (magazyn zewnętrzny) (shop_7100001): BL getInventoryExternalStorageProductsList: ${ODMOWA}`)
    expect(run.reportMarkdown).toContain(`zamówienia (okno sprzedaży) (getOrders): BL getOrders: ${ODMOWA}`)
    expect(run.reportMarkdown).toContain('Co zrobić: Jeśli firma zakończyła BaseLinkera')
  })

  it('przebieg bez problemów: raport mówi, że wszystkie źródła pobrane', async () => {
    const s = await persistImport(db, smallRaw(), analyze(smallRaw()))
    const run = await db.importRun.findUniqueOrThrow({ where: { id: s.runId } })
    expect(run.status).toBe('OK')
    expect(run.reportMarkdown).toContain('Brak: wszystkie źródła pobrane.')
  })
})
