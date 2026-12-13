// Odczyt listy szablonów, gdy zapis (dołożenie albo podmiana startowych) się nie udaje: lista wraca z tym, co jest
// w bazie, a w logu jest sama nazwa albo kod błędu. Baza zastąpiona atrapą (bez Postgresa).
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('../db', () => ({ organizationIdOf: () => 'org-test', klientTylkoDoOdczytu: () => false }))

import { POPRZEDNIE_STARTOWE, STARTOWE, szablonyWiadomosci } from './szablony'

const stary = POPRZEDNIE_STARTOWE['brak-towaru']![0]!
const wiersz = { id: 'w1', key: 'brak-towaru', name: 'Brak towaru, wysyłamy bez niego', subject: stary.temat, body: stary.tresc, enabled: true, sortOrder: 20, updatedAt: new Date('2026-11-01T10:00:00Z') }

function atrapa(bladZapisu: Error) {
  const updateMany = vi.fn(async () => {
    throw bladZapisu
  })
  const db = {
    orderMessageTemplate: {
      findMany: vi.fn(async () => [wiersz]),
      createMany: vi.fn(async () => {
        throw bladZapisu
      }),
    },
    $transaction: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) => fn({ orderMessageTemplate: { updateMany }, auditLog: { create: vi.fn() } })),
  }
  return { db: db as never, updateMany, createMany: db.orderMessageTemplate.createMany }
}

afterEach(() => vi.restoreAllMocks())

describe('szablony wiadomości: błąd zapisu przy odczycie listy', () => {
  it('podmiana i dołożenie startowych rzucają: lista wraca ze starą treścią, log bez treści błędu', async () => {
    const blad = Object.assign(new Error(`zapis odrzucony: ${stary.tresc}`), { name: 'PrismaClientKnownRequestError', code: 'P2034' })
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    const { db, updateMany, createMany } = atrapa(blad)
    const lista = await szablonyWiadomosci(db)
    expect(updateMany).toHaveBeenCalledTimes(1)
    expect(createMany).toHaveBeenCalledTimes(1)
    expect(lista).toHaveLength(1)
    expect(lista[0]).toMatchObject({ id: 'w1', key: 'brak-towaru', temat: stary.temat, tresc: stary.tresc })
    expect(lista[0]!.tresc).not.toBe(STARTOWE.find((s) => s.key === 'brak-towaru')!.tresc)
    expect(log).toHaveBeenCalledTimes(2)
    const wpisy = log.mock.calls.flat().map(String).join('\n')
    expect(wpisy).toContain('PrismaClientKnownRequestError P2034')
    expect(wpisy).not.toContain('zapis odrzucony')
    expect(wpisy).not.toContain('Dzień dobry')
  })
})
