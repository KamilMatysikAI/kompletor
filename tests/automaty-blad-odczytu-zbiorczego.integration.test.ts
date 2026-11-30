// Błąd odczytu zbiorczego faktów zamówień nie może pominąć całej reguły
// czasowej. Reguła wraca do ścieżki po jednym zamówieniu (jak przed odczytem zbiorczym). Dane fikcyjne.
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { DOMYSLNE_GRUPY_STATUSOW, DOMYSLNE_STATUSY } from '@/lib/panel/statusy'
import { ingestOrder } from '@/lib/rdzen/zamowienia'
import { DEFAULT_WAREHOUSE } from '@/lib/rdzen/stan'
import { DEFAULT_CHANNEL_ADAPTER } from '@/lib/adaptery'
import { zapiszRegule } from '@/lib/automaty/dane'
import { przetworzCzas } from '@/lib/automaty/silnik'
import { ORG_A, TEST_ORGS, testDb, truncateAll } from './db'
import { order, product } from './rdzen-fixtures'

const db = testDb()
afterAll(async () => {
  await db.$disconnect()
})
const ENV = { EKRANY_PRACA: '1' }
const ORGS = TEST_ORGS.map((o) => (o.id === ORG_A ? { ...o, statuses: [...DOMYSLNE_STATUSY], statusGroups: [...DOMYSLNE_GRUPY_STATUSOW] } : o))

beforeEach(async () => {
  await truncateAll(undefined, ORGS)
  await db.warehouse.create({ data: { id: DEFAULT_WAREHOUSE, name: 'Magazyn', stockSource: 'KOMPLETOR' } })
  await db.channelConfig.create({ data: { channel: 'WOO', channelAccountId: 'sd', name: 'Sklep demo', adapterKey: DEFAULT_CHANNEL_ADAPTER.WOO, statusMode: 'PRACA' } })
})

describe('automaty: błąd odczytu zbiorczego', () => {
  it('reguła czasowa wykonuje się po jednym zamówieniu, gdy odczyt zbiorczy padnie', async () => {
    await zapiszRegule(db, { enabled: true, regula: { name: 'Przypomnienie', event: 'W_STATUSIE_DNI', conditions: [{ typ: 'dniWStatusie', dni: 3, robocze: false }, { typ: 'status', wartosci: ['NOWE'] }], actions: [{ typ: 'wyslijEmail', szablon: 'brak-platnosci' }] } }, 'u-test')
    const p = await product(db, 'P-A496', 1000)
    const ids: string[] = []
    for (let i = 0; i < 3; i++) ids.push((await ingestOrder(db, order([{ productId: p, qty: 1 }], { paymentState: 'UNPAID', paymentMethod: 'przelew' }))).orderId!)
    // odczyt zbiorczy wejść w status (DISTINCT ON po OrderEvent) pada; reszta zapytań bez zmian
    const orig = db.$queryRaw.bind(db)
    const spy = vi.spyOn(db, '$queryRaw').mockImplementation(((q: TemplateStringsArray, ...v: unknown[]) => {
      if (q.join('?').includes('DISTINCT ON ("orderId")') && q.join('?').includes('"OrderEvent"')) return Promise.reject(new Error('odczyt zbiorczy padł'))
      return orig(q, ...v)
    }) as never)
    try {
      const w = await przetworzCzas(db, { env: ENV, now: new Date(Date.now() + 5 * 86_400_000) })
      expect(spy).toHaveBeenCalled()
      expect(w.zdarzen).toBe(3)
      expect(w.wykonan).toBe(3)
      expect(w.bledy).toHaveLength(1)
      expect(w.bledy[0]).toContain('odczyt zbiorczy')
      expect(await db.automationRun.count({ where: { orderId: { in: ids } } })).toBe(3)
    } finally {
      spy.mockRestore()
    }
  })
})
