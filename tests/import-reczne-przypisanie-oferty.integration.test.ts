// Potwierdzenie źródła aktywnej oferty idzie na końcu porcji, po odczycie ofert
// sprzed pętli. Ręczne przypisanie oferty w panelu zrobione w tym oknie nie może zostać nadpisane źródłem importu.
// Dane fikcyjne.
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { analyze } from '@/lib/import/katalog'
import { persistImport } from '@/lib/import/zapis'
import { smallRaw } from './fixtures'
import { seedImportConfig, testDb, testSystemDb, truncateAll } from './db'

const db = testDb()
beforeEach(async () => {
  await truncateAll(db)
  await seedImportConfig()
})
afterAll(() => db.$disconnect())

describe('import: potwierdzenie źródła nie nadpisuje ręcznego przypisania', () => {
  it('oferta przypisana ręcznie w trakcie porcji zostaje MANUAL', async () => {
    const raw = smallRaw()
    await persistImport(db, raw, analyze(raw))
    const cel = await db.channelOffer.findFirst({ where: { active: true, mappingSource: { not: 'MANUAL' } }, orderBy: { externalId: 'asc' } })
    expect(cel).not.toBeNull()
    const zrodlo = cel!.mappingSource
    // „panel”: przypisanie ręczne zaraz po tym, jak import przeczytał oferty porcji
    const sys = testSystemDb()
    const orig = db.channelOffer.findMany.bind(db.channelOffer)
    let zrobione = false
    const spy = vi.spyOn(db.channelOffer, 'findMany').mockImplementation((async (args: never) => {
      const wynik = (await orig(args)) as { id: string }[]
      if (!zrobione && wynik.some((r) => r.id === cel!.id)) {
        zrobione = true
        await sys.channelOffer.update({ where: { id: cel!.id }, data: { mappingSource: 'MANUAL' } })
      }
      return wynik
    }) as never)
    try {
      const raw2 = smallRaw()
      const s = await persistImport(db, raw2, analyze(raw2))
      expect(zrobione).toBe(true)
      expect((await sys.channelOffer.findUnique({ where: { id: cel!.id } }))!.mappingSource).toBe('MANUAL')
      expect(zrodlo).not.toBe('MANUAL')
      // licznik z faktycznie zmienionych wierszy: ta oferta nie została potwierdzona
      const bez = await persistImport(db, raw2, analyze(raw2))
      expect(s.channelOffers).toBe(bez.channelOffers)
    } finally {
      spy.mockRestore()
    }
  })
})
