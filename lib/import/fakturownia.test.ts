import type { PrismaClient } from '@prisma/client'
import { describe, expect, it, vi } from 'vitest'
import { bl, TEST_CHANNEL_MAP } from '@/tests/fixtures'
import { KlientFakturowni } from '../fakturownia/klient'
import { fakturowniaDoImportu } from '../konfiguracja'
import type { BaseLinkerReadOnly } from '../zrodla/baselinker'
import { pobierzTowaryFakturowni } from './fakturownia'
import { analyze, bladStanuKatalogu, collectSources } from './katalog'
import { upsertProduct } from './zapis-produktu'

const towary = [
  { id: 8, code: ' KAWA ', quantity_unit: 'kg' },
  { id: 9, code: 'ZEROWY', quantity_unit: 'szt' },
  { id: 10, code: 'DUBEL', quantity_unit: 'szt' },
  { id: 11, code: 'dubel', quantity_unit: 'szt' },
  { id: 12, code: 'METRY', quantity_unit: 'm' },
  { id: 13, code: 'USLUGA', service: true },
  { id: 14, code: 'WYLACZONY', disabled: '1' },
]

function klient(fetch: ConstructorParameters<typeof KlientFakturowni>[0]['fetch']) {
  return { api: new KlientFakturowni({ subdomena: 'test', token: 't', minIntervalMs: 0, proby: 1, fetch }), magazynId: 7, suchyPrzebieg: true }
}

describe('import katalogu z Fakturowni', () => {
  const methods: string[] = []
  const blApi = { async call(method: string) {
    methods.push(method)
    if (method === 'getInventories') return { inventories: [{ inventory_id: 1, default_price_group: 1 }] }
    return { products: {} }
  } } as unknown as BaseLinkerReadOnly
  const opcje = { bl: blApi, inventoryId: '1', salesDays: 0, empik: null, shopStorages: [], channels: { ...TEST_CHANNEL_MAP, empikAccountId: null } }

  it('czyta kartotekę i właściwy magazyn, przelicza kilogramy i pomija niejednoznaczne towary', async () => {
    const calls: string[] = []
    const source = klient(async (url, init) => {
      expect(init?.method).toBe('GET')
      const u = new URL(url)
      calls.push(u.searchParams.get('warehouse_id') ?? 'kartoteka')
      if (u.searchParams.get('page') !== '1') return Response.json([])
      return Response.json(u.searchParams.has('warehouse_id') ? [{ id: 8, warehouse_quantity: '2.5' }] : towary)
    })
    const issues: { kind: string; ref: string; message: string }[] = []
    const produkty = await pobierzTowaryFakturowni(source, issues)
    expect(produkty).toEqual([{ sku: 'kawa', unit: 'KG', count: 2500 }, { sku: 'zerowy', unit: 'SZT', count: 0 }])
    expect(calls).toEqual(['kartoteka', 'kartoteka', '7', '7'])
    expect(issues.map((i) => i.ref)).toEqual(['dubel', 'metry'])
    const raw = await collectSources(opcje)
    raw.stockSource = 'fakturownia'
    raw.fakturownia = produkty
    raw.bl.products = [bl({ id: '1', sku: 'Kawa', wfirmaGoodIdLink: '9' }), bl({ id: '2', sku: 'inny', wfirmaGoodIdLink: '8' })]
    const [plan] = analyze(raw).plan.products
    expect(plan).toMatchObject({ sku: 'Kawa', wf: null, unit: 'KG', startStock: 2500, blIds: ['1'] })
    expect(analyze(raw).plan.blToKey.has('2')).toBe(false)
    const create = vi.fn().mockResolvedValue({ id: 'id' })
    await upsertProduct({ product: { create } } as unknown as PrismaClient, 'firma', plan!, raw.fetchedAt)
    expect(create).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ wfirmaGoodId: null, dataSource: 'BL' }) }))
  })

  it('błąd Fakturowni blokuje zapis stanów zamiast przełączać źródło na BL', async () => {
    methods.length = 0
    const raw = await collectSources({ ...opcje, zrodloStanu: { fakturownia: klient(async () => new Response('', { status: 503 })) } })
    expect(raw).toMatchObject({ stockSource: 'fakturownia', fakturownia: null })
    expect(raw.blStock).toBeUndefined()
    expect(methods).not.toContain('getInventoryProductsStock')
    expect(bladStanuKatalogu(raw)).toMatchObject({ message: expect.stringContaining('Nie pobrano stanów z Fakturowni'), retryable: true })
  })

  it('odczytuje stan z magazynu BL, kiedy wybrano import bez Fakturowni', async () => {
    methods.length = 0
    const raw = await collectSources({ ...opcje, zrodloStanu: {} })
    expect(raw).toMatchObject({ stockSource: 'bl', blStock: {}, issues: [] })
    expect(methods).toContain('getInventoryProductsStock')
  })

  it('pomija zapisany magazyn Fakturowni po zmianie programu sprzedaży', async () => {
    const db = { organization: { findFirst: async () => ({ settings: { faktury: { program: 'ksef' }, fakturownia: { magazynId: 7 } } }) } } as unknown as PrismaClient
    await expect(fakturowniaDoImportu(db, { env: {}, envFallback: false })).resolves.toBeNull()
  })
})
