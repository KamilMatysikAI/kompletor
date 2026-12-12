import { describe, expect, it, vi } from 'vitest'
import { KlientFakturowni } from '../fakturownia/klient'
import { podgladTowaruFakturowni } from './podglad-fakturowni'

const karta = { id: 8, code: 'Kawa', name: 'Kawa Testowa', quantity_unit: 'kg', warehouse_quantity: '2.5', tax: '5.0', currency: 'PLN', price_gross: '20.00' }

function zrodlo(towary: Record<string, unknown>[], podglad: Record<string, unknown> = karta) {
  const fetch = vi.fn(async (url: string, init?: RequestInit) => {
    const u = new URL(url)
    if (init?.method !== 'GET') throw new Error('Zapis w Fakturowni')
    if (u.pathname === '/products.json') return Response.json(u.searchParams.get('page') === '1' ? towary : [])
    if (u.pathname === '/products/8.json' && u.searchParams.get('warehouse_id') === '7') return Response.json(podglad)
    return new Response(null, { status: 404 })
  })
  return { api: new KlientFakturowni({ subdomena: 'test', token: 't', minIntervalMs: 0, fetch }), magazynId: 7, suchyPrzebieg: true, fetch }
}

describe('podgląd produktu po SKU z magazynu Fakturowni', () => {
  it('wypełnia formularz danymi z magazynu i pokazuje kilogramy w jednostce formularza', async () => {
    const z = zrodlo([{ id: 8, code: ' KAWA ' }])
    await expect(podgladTowaruFakturowni(z, 'kawa')).resolves.toEqual({
      produkt: { sku: 'Kawa', nazwa: 'Kawa Testowa', jednostka: 'KG', stan: '2.5', cena: '20.00', vat: '5', ean: '' },
    })
  })

  it('zgłasza brak oraz duplikaty kodu bez pobierania niejednoznacznej karty', async () => {
    const z = zrodlo([{ id: 8, code: 'KAWA' }, { id: 9, code: 'kawa ' }])
    await expect(podgladTowaruFakturowni(z, 'KAWA')).resolves.toMatchObject({ error: expect.stringContaining('Kilka produktów') })
    expect(z.fetch.mock.calls.every(([url]) => new URL(url).pathname === '/products.json')).toBe(true)
    await expect(podgladTowaruFakturowni(z, 'KAKAO')).resolves.toMatchObject({ error: expect.stringContaining('Brak produktu') })
  })

  it('pozostawia niepotwierdzony stan i cenę z obcej waluty do decyzji operatora', async () => {
    const z = zrodlo([{ id: 8, code: 'KAWA' }], { ...karta, currency: 'EUR', warehouse_quantity: undefined })
    await expect(podgladTowaruFakturowni(z, 'kawa')).resolves.toMatchObject({ produkt: { stan: '', cena: '' } })
  })
})
