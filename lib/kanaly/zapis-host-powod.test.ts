// Powód, dla którego dany rodzaj zapisu nie wychodzi do sklepu (ekran konta, sekcja „Zapis do sklepu”).
import { describe, expect, it } from 'vitest'
import { INPOST_BUY_MANIFEST, INPOST_BUY_ZAPIS_MANIFEST } from '../adaptery/inpost-buy'
import { powodBlokady } from './zapis-host'

const konto = (config: Record<string, unknown> = { zapisWlaczony: true }) => ({ active: true, config, wylaczonePoBledach: null }) as Parameters<typeof powodBlokady>[0]

describe('powodBlokady', () => {
  it('wersja tylko do odczytu: „tylko czyta ze sklepu” dla każdej zdolności zapisu', () => {
    expect(powodBlokady(konto(), 'PRACA', INPOST_BUY_MANIFEST, 'stock.write')).toMatch(/tylko czyta ze sklepu/)
    expect(powodBlokady(konto(), 'PRACA', INPOST_BUY_MANIFEST, 'order.tracking.write')).toMatch(/tylko czyta ze sklepu/)
  })

  it('wersja z zapisem bez danej zdolności: sklep tego nie przyjmuje (bez rady o wyborze wersji z zapisem)', () => {
    for (const z of ['order.tracking.write', 'order.status.write'] as const) {
      const p = powodBlokady(konto(), 'PRACA', INPOST_BUY_ZAPIS_MANIFEST, z)
      expect(p).toBe('sklep tego nie przyjmuje: Kompletor nie ma tu nic do wysłania')
    }
  })

  it('wersja z zapisem i zdolnością: blokuje tylko tryb podglądu albo wyłącznik', () => {
    expect(powodBlokady(konto(), 'PRACA', INPOST_BUY_ZAPIS_MANIFEST, 'stock.write')).toBeNull()
    expect(powodBlokady(konto(), 'CIEN', INPOST_BUY_ZAPIS_MANIFEST, 'stock.write')).toMatch(/trybie podglądu/)
    expect(powodBlokady(konto({}), 'PRACA', INPOST_BUY_ZAPIS_MANIFEST, 'stock.write')).toMatch(/wyłączony/)
  })
})
