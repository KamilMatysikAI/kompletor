import { expect, it, vi } from 'vitest'
import { DEFAULT_WAREHOUSE, StockBook, type Tx } from './stan'

vi.mock('../fakturownia/zrodlo-stanu', () => ({ stanFakturowni: async () => true }))

function baza(reserved: number) {
  return {
    $queryRaw: vi.fn().mockResolvedValue([{ productId: 'A', physical: 5, wfirmaCount: 5, pendingDelta: 0, reserved, version: 1 }]),
    stock: { update: vi.fn() },
    outboxEvent: { create: vi.fn() },
  } as unknown as Tx
}

it('przydział ogranicza tylko bieżący podział dostawy i nie zmienia stanu Fakturowni', async () => {
  const tx = baza(0)
  const book = await StockBook.lock(tx, DEFAULT_WAREHOUSE, ['A'])
  book.change('A', { reserved: 3 })
  expect(book.available('A')).toBe(2)
  expect(book.get('A')).toMatchObject({ physical: 5, reserved: 0 })
  await book.flush(tx, new Date())
  expect(tx.stock.update).not.toHaveBeenCalled()
  expect(tx.outboxEvent.create).not.toHaveBeenCalled()
})

it('zwolnienie starego przydziału zachowuje ostatnią dostępność do synchronizacji', async () => {
  const tx = baza(2)
  const book = await StockBook.lock(tx, DEFAULT_WAREHOUSE, ['A'])
  book.change('A', { reserved: -2 })
  expect(book.available('A')).toBe(3)
  await book.flush(tx, new Date())
  expect(tx.stock.update).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ physical: 3, wfirmaCount: 3, reserved: 0 }) }))
  expect(tx.outboxEvent.create).not.toHaveBeenCalled()
})

it('drugi magazyn nadal prowadzi własne rezerwacje', async () => {
  const tx = baza(1)
  const book = await StockBook.lock(tx, 'drugi', ['A'])
  book.change('A', { reserved: 2 })
  expect(book.get('A')).toMatchObject({ physical: 5, reserved: 3 })
  expect(book.available('A')).toBe(2)
})
