// biała lista parametrów podpowiedzi (API v1 i MCP).
import { describe, expect, it } from 'vitest'
import { ApiInputError } from '@/lib/api/odpowiedzi'
import { parseZapytaniePodpowiedzi, zapytaniePodpowiedzi } from './podpowiedzi'

const sp = (q: string) => new URLSearchParams(q)

describe('parseZapytaniePodpowiedzi', () => {
  it('domyślne: wszystkie rodzaje, 20, wszystkie konta, z ukrytymi', () => {
    expect(parseZapytaniePodpowiedzi(sp(''))).toEqual({ rodzaje: [], limit: 20, konto: null, zUkrytymi: true })
  })
  it('rodzaj po przecinku, limit, konto, ukryte=bez', () => {
    expect(parseZapytaniePodpowiedzi(sp('rodzaj=szczyt,spadek,szczyt&limit=5&konto=WOO:sd&ukryte=bez'))).toEqual({ rodzaje: ['szczyt', 'spadek'], limit: 5, konto: 'WOO:sd', zUkrytymi: false })
  })
  it.each(['rodzaj=cos', 'limit=0', 'limit=51', 'limit=2.5', 'limit=abc', 'konto=zle konto', 'ukryte=tak', 'od=2026-01-01', 'limit=5&limit=6', 'organizacja=org-b'])('400 na %s', (q) => {
    expect(() => parseZapytaniePodpowiedzi(sp(q))).toThrow(ApiInputError)
  })
  it('MCP: lista rodzajów i liczba', () => {
    expect(zapytaniePodpowiedzi({ rodzaj: ['wzrost'], limit: 3, konto: null, ukryte: null })).toEqual({ rodzaje: ['wzrost'], limit: 3, konto: null, zUkrytymi: true })
    expect(() => zapytaniePodpowiedzi({ rodzaj: ['wzrost', 'x'] })).toThrow(ApiInputError)
  })
})
