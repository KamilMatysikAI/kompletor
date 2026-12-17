import type { Prisma } from '@prisma/client'
import { describe, expect, it, vi } from 'vitest'
import { DEFAULT_CARRIER_RULES, POPRZEDNIE_DEFAULT_CARRIER_RULES, WCZESNIEJSZE_DEFAULT_CARRIER_RULES, dopasowanaRegula, type CarrierRuleT } from '../rdzen/przewoznicy'
import { planPresetuUmow, presetUmow, zastosujPresetUmow } from './preset-umow'

describe('preset umów przewoźników', () => {
  it.each([
    ['ALLEGRO', 'Allegro Paczkomaty InPost', 'PACZKOMATY', 'inpost.shipx.zapis.v1'],
    ['ALLEGRO', 'ALLEGRO KURIER INPOST', 'INPOST_KURIER', 'inpost.shipx.zapis.v1'],
    ['ALLEGRO', 'Allegro Kurier24 InPost', 'INPOST_KURIER', 'inpost.shipx.zapis.v1'],
    ['ALLEGRO', 'Allegro miniKurier Inpost 24', 'INPOST_KURIER', 'inpost.shipx.zapis.v1'],
    ['ALLEGRO', 'Allegro miniKurier 24 InPost pobranie', 'INPOST_KURIER', 'inpost.shipx.zapis.v1'],
    ['ALLEGRO', 'Allegro Automat InPost', 'PACZKOMATY', 'inpost.shipx.zapis.v1'],
    ['ALLEGRO', 'Allegro One Box', 'ALLEGRO', 'allegro.wysylam.zapis.v1'],
    ['ALLEGRO', 'Allegro Kurier DHL', 'ALLEGRO', 'allegro.wysylam.zapis.v1'],
    ['WOO', 'Paczkomaty InPost (Darmowa wysyłka)', 'PACZKOMATY', 'basecourier.zapis.v1'],
    ['WOO', 'Kurier InPost', 'INPOST_KURIER', 'basecourier.zapis.v1'],
    ['WOO', 'Kurier', 'INPOST_KURIER', 'basecourier.zapis.v1'],
    ['WOO', 'Kurier (Bezpłatnie)', 'INPOST_KURIER', 'basecourier.zapis.v1'],
    ['WOO', 'Kurier za pobraniem', 'INPOST_KURIER', 'basecourier.zapis.v1'],
    ['WOO', 'Kurier (pobranie)', 'INPOST_KURIER', 'basecourier.zapis.v1'],
  ] as const)('%s / %s → %s przez %s', (channel, metoda, carrier, adapterKey) => {
    expect(dopasowanaRegula(presetUmow(), channel, metoda)).toMatchObject({ carrier, adapterKey })
  })

  it.each([
    ['WOO', 'Kurier DPD'], ['WOO', 'Kurier DHL'], ['WOO', 'Kurier GLS'], ['WOO', 'Automat Orlen'],
    ['WOO', 'Odbiór osobisty'], ['WOO', 'Allegro One Box'], ['ALLEGRO', 'Kurier DHL'], ['ALLEGRO', null],
    ['EMPIK', 'Kurier InPost'], ['ALLEGRO', 'Allegro Kurier Międzynarodowy InPost'],
  ] as const)('nie zgaduje umowy: %s / %s', (channel, metoda) => {
    expect(dopasowanaRegula(presetUmow(), channel, metoda)).toBeNull()
  })

  it.each([
    ['poprzednie', WCZESNIEJSZE_DEFAULT_CARRIER_RULES, 5],
    ['poprzednie z ShipX (Wysyłam z Allegro w podglądzie)', POPRZEDNIE_DEFAULT_CARRIER_RULES, 3],
    ['nowe', DEFAULT_CARRIER_RULES, 3],
  ] as const)('%s startowe reguły zostają, preset ma pierwszeństwo i ponowne zastosowanie nic nie dodaje', (_, startowe, nowe) => {
    const przed = structuredClone(startowe)
    const p = planPresetuUmow(przed)
    expect(p.powodOdmowy).toBeNull()
    expect(p.nowe).toHaveLength(nowe)
    expect(Math.max(...p.nowe.map((r) => r.priority))).toBeLessThan(10)
    expect(dopasowanaRegula([...przed, ...p.nowe], 'ALLEGRO', 'Allegro Kurier InPost')).toMatchObject({ shippingModule: 'INPOST_SHIPX' })
    expect(planPresetuUmow([...przed, ...p.nowe])).toEqual({ nowe: [], istniejace: 5, powodOdmowy: null })
    expect(przed).toEqual(startowe)
  })

  it('własne reguły wymagają osobnej jawnej zgody na pierwszeństwo', () => {
    const wlasne: CarrierRuleT[] = [{ priority: 10, channel: 'WOO', pattern: null, carrier: 'DPD', shippingModule: 'BASE_COURIER', adapterKey: 'basecourier.zapis.v1' }]
    expect(planPresetuUmow(wlasne)).toMatchObject({ nowe: [], powodOdmowy: expect.stringContaining('--przed-wlasnymi') })
    expect(planPresetuUmow(wlasne, { przedWlasnymi: true }).nowe).toHaveLength(5)
  })

  it('nie przesuwa ani nie zastępuje zajętych priorytetów', () => {
    const wlasne: CarrierRuleT[] = [{ ...WCZESNIEJSZE_DEFAULT_CARRIER_RULES[0]!, priority: 0 }]
    expect(planPresetuUmow(wlasne, { przedWlasnymi: true })).toMatchObject({ nowe: [], powodOdmowy: expect.stringContaining('Brak wolnych priorytetów') })
  })
})

function baza() {
  const carrierRule = { findMany: vi.fn().mockResolvedValue(WCZESNIEJSZE_DEFAULT_CARRIER_RULES), createMany: vi.fn().mockResolvedValue({ count: 5 }) }
  const auditLog = { create: vi.fn().mockResolvedValue({}) }
  return { carrierRule, auditLog, tx: { carrierRule, auditLog } as unknown as Prisma.TransactionClient }
}

it('dry-run nie zapisuje reguł ani audytu i filtruje odczyt po firmie', async () => {
  const db = baza()
  expect((await zastosujPresetUmow(db.tx, 'firma')).nowe).toHaveLength(5)
  expect(db.carrierRule.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { organizationId: 'firma' } }))
  expect(db.carrierRule.createMany).not.toHaveBeenCalled()
  expect(db.auditLog.create).not.toHaveBeenCalled()
})

it('jawny zapis tworzy wyłącznie nowe reguły z wyłączonym nadawaniem', async () => {
  const db = baza()
  await zastosujPresetUmow(db.tx, 'firma', { wykonaj: true, srodowisko: 'produkcja' })
  const data = db.carrierRule.createMany.mock.calls[0]![0].data
  expect(data).toHaveLength(5)
  for (const r of data) expect(r).toMatchObject({ organizationId: 'firma', config: { zapisWlaczony: false } })
  expect(data[0].config.baseUrl).toBe('https://api-shipx-pl.easypack24.net')
  expect(data[2].config).not.toHaveProperty('baseUrl')
  expect(data[3].config.baseUrl).toBe('https://api.basecourier.com/api')
  expect(db.auditLog.create).toHaveBeenCalledOnce()
})

it('odmowa zastosowania nie zapisuje nic nawet z --wykonaj', async () => {
  const db = baza()
  db.carrierRule.findMany.mockResolvedValue([{ ...WCZESNIEJSZE_DEFAULT_CARRIER_RULES[0], priority: 0 }])
  expect((await zastosujPresetUmow(db.tx, 'firma', { wykonaj: true })).powodOdmowy).not.toBeNull()
  expect(db.carrierRule.createMany).not.toHaveBeenCalled()
  expect(db.auditLog.create).not.toHaveBeenCalled()
})
