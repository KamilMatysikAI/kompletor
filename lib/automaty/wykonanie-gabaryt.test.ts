// krok automatu „Utwórz przesyłkę” z gabarytem, bez bazy: gabaryt wyłączony w „Gabaryty paczek” chowa tylko
// przycisk, a automat dalej nadaje (ustawienie nie może zatrzymać nadania). Bramka i nadanie podmienione.
import { beforeEach, describe, expect, it, vi } from 'vitest'

const bramka = vi.fn()
const utworz = vi.fn()
vi.mock('@/lib/wysylka/nadanie', () => ({ bramkaNadania: (...a: unknown[]) => bramka(...a), utworzPrzesylke: (...a: unknown[]) => utworz(...a) }))

import { wykonajKroki, type KontekstWykonania } from './wykonanie'

const zdarzenia: unknown[] = []
const db = { orderEvent: { create: async (x: unknown) => (zdarzenia.push(x), x) } } as never
const k = { regulaId: 'r1', regulaNazwa: 'Paczka', lancuch: 0, okazja: 'o', statusy: [], env: {}, now: new Date('2026-12-09T03:00:00Z') } as unknown as KontekstWykonania

beforeEach(() => {
  zdarzenia.length = 0
  bramka.mockReset()
  utworz.mockReset()
  utworz.mockResolvedValue({ wynik: 'UTWORZONA', przesylka: { id: 's1' }, istniala: false, info: null })
})

describe('automat „Utwórz przesyłkę” a wyłączone gabaryty firmy', () => {
  it('gabaryt wyłączony przez firmę (brak przycisku) → przesyłka utworzona, nie POMINIĘTY', async () => {
    // firma wyłączyła INPOST_A: przyciski bramki to tylko B i C
    bramka.mockResolvedValue({ powod: null, nieDotyczy: false, carrier: 'PACZKOMATY', regula: null, modul: null, gabaryty: [{ kod: 'INPOST_B', nazwa: 'InPost B' }, { kod: 'INPOST_C', nazwa: 'InPost C' }] })
    const [w] = await wykonajKroki(db, 'z1', [{ typ: 'utworzPrzesylke', gabaryt: 'INPOST_A' }], k)
    expect(w).toMatchObject({ wynik: 'WYKONANY' })
    expect(utworz).toHaveBeenCalledWith(db, expect.objectContaining({ orderId: 'z1', gabaryt: 'INPOST_A' }), expect.anything())
    expect(zdarzenia).toEqual([])
  })

  it('gabaryt innego przewoźnika dalej POMINIĘTY z powodem', async () => {
    bramka.mockResolvedValue({ powod: null, nieDotyczy: false, carrier: 'DPD', regula: null, modul: null, gabaryty: [{ kod: 'DPD', nazwa: 'DPD' }] })
    const [w] = await wykonajKroki(db, 'z1', [{ typ: 'utworzPrzesylke', gabaryt: 'INPOST_A' }], k)
    expect(w).toMatchObject({ wynik: 'POMINIETY', opis: 'gabaryt INPOST_A nie pasuje do przewoźnika zamówienia' })
    expect(utworz).not.toHaveBeenCalled()
  })
})
