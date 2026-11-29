// odczyt ukrytych podpowiedzi z ustawień firmy i ich wygasanie.
import { describe, expect, it } from 'vitest'
import { DNI_UKRYCIA, ID_PODPOWIEDZI_RE, parseUkryte, ukrycieAktywne } from './ukryte'

describe('ukryte podpowiedzi', () => {
  it('parsuje poprawne wpisy, pomija śmieci', () => {
    const s = { inne: 1, podpowiedzi: { ukryte: { 'spadek:TEST-A': { od: '2026-11-20', kto: 'u1' }, 'szczyt:TEST-B': { od: 'wczoraj' }, 'cos:TEST-C': { od: '2026-11-20' }, 'wzrost:TEST-D': 'x' } } }
    expect(parseUkryte(s)).toEqual({ 'spadek:TEST-A': { od: '2026-11-20', kto: 'u1' } })
    expect(parseUkryte(null)).toEqual({})
    expect(parseUkryte({ podpowiedzi: [] })).toEqual({})
  })
  it(`ukrycie trwa ${DNI_UKRYCIA} dni od dnia ukrycia`, () => {
    const u = { od: '2026-11-01' as const, kto: '' }
    expect(ukrycieAktywne(u, '2026-11-01')).toBe(true)
    expect(ukrycieAktywne(u, '2026-11-30')).toBe(true)
    expect(ukrycieAktywne(u, '2026-12-01')).toBe(false)
  })
  it('id podpowiedzi z silnika przechodzi, inne nie', () => {
    // SKU ze spacją w środku i SKU o długości 64 znaków (maksimum produktu) przechodzą
    for (const id of ['spadek:TEST-A', 'szczyt:TEST-B/1', 'brak_towaru:TEST-C', 'spadek:kategoria:ckabc123', 'spadek:A B', `wzrost:${'X'.repeat(64)}`]) expect(ID_PODPOWIEDZI_RE.test(id), id).toBe(true)
    for (const id of ['', 'spadek:', 'inne:TEST', 'spadek:\u0000', 'spadek:A\tB', `spadek:${'X'.repeat(161)}`]) expect(ID_PODPOWIEDZI_RE.test(id), id).toBe(false)
  })
})
