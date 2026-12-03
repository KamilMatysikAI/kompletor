import { describe, expect, it } from 'vitest'
import { decyzjeNaKarcie, etapZamowienia, POWOD_BRAK_ROZLICZONY, POWOD_PACZKA_WYSZLA, POWOD_SPAKOWANE_DO_WYJASNIENIA, przedSpakowaniem } from './decyzje-karta'

describe('etapZamowienia', () => {
  it('„Do wyjaśnienia” liczy się jako etap sprzed cofnięcia, bez zapisu jako NOWE', () => {
    expect(etapZamowienia({ status: 'DO_WYJASNIENIA', statusBeforeClarify: 'DO_WYSLANIA' })).toBe('DO_WYSLANIA')
    expect(etapZamowienia({ status: 'DO_WYJASNIENIA', statusBeforeClarify: null })).toBe('NOWE')
    expect(etapZamowienia({ status: 'ZEBRANE', statusBeforeClarify: 'DO_WYSLANIA' })).toBe('ZEBRANE')
  })
  it('przed spakowaniem: zbieranie tak, spakowane i „Do wyjaśnienia” ze spakowanego nie', () => {
    expect(przedSpakowaniem({ status: 'ZBIERANIE' })).toBe(true)
    expect(przedSpakowaniem({ status: 'DO_WYJASNIENIA', statusBeforeClarify: 'ZEBRANE' })).toBe(true)
    expect(przedSpakowaniem({ status: 'SPAKOWANE' })).toBe(false)
    expect(przedSpakowaniem({ status: 'DO_WYJASNIENIA', statusBeforeClarify: 'DO_WYSLANIA' })).toBe(false)
  })
})

describe('decyzjeNaKarcie', () => {
  it('stan po „wyślij resztę” i spakowaniu, cofnięty do „Do wyjaśnienia”: bez zamiany, z powodem', () => {
    // DO_WYJASNIENIA ← DO_WYSLANIA, brak w REFUND_PENDING (nie OPEN), zapisana decyzja WYSLIJ_RESZTE
    const w = decyzjeNaKarcie({ mode: 'PRACA', status: 'DO_WYJASNIENIA', statusBeforeClarify: 'DO_WYSLANIA' }, { otwartyBrak: false, zapisana: 'WYSLIJ_RESZTE' })
    expect(w.zamiana).toBe(false)
    expect(w.akcje).not.toContain('ZAMIEN')
    expect(w.akcje).not.toContain('POCZEKAJ')
    expect(w.akcje).toEqual(['WYSLIJ_RESZTE', 'DOSLIJ'])
    expect(w.powod).toBe(POWOD_SPAKOWANE_DO_WYJASNIENIA)
  })
  it('przed spakowaniem, ale brak już rozliczony (czeka na zwrot): bez zamiany', () => {
    const w = decyzjeNaKarcie({ mode: 'PRACA', status: 'ZEBRANE' }, { otwartyBrak: false, zapisana: 'WYSLIJ_RESZTE' })
    expect(w.zamiana).toBe(false)
    expect(w.akcje).toEqual(['WYSLIJ_RESZTE', 'DOSLIJ'])
    expect(w.powod).toBe(POWOD_BRAK_ROZLICZONY)
  })
  it('spakowane bez „Do wyjaśnienia”: zostaje „Dośle później”', () => {
    const w = decyzjeNaKarcie({ mode: 'PRACA', status: 'SPAKOWANE' }, { otwartyBrak: true, zapisana: null })
    expect(w).toEqual({ akcje: ['DOSLIJ'], zamiana: false, powod: POWOD_PACZKA_WYSZLA })
  })
  it('otwarty brak przed spakowaniem (także „Do wyjaśnienia” ze zbierania): wszystkie decyzje', () => {
    for (const o of [{ mode: 'PRACA', status: 'ZEBRANE' as const }, { mode: 'PRACA', status: 'DO_WYJASNIENIA' as const, statusBeforeClarify: 'ZBIERANIE' as const }]) {
      const w = decyzjeNaKarcie(o, { otwartyBrak: true, zapisana: null })
      expect(w).toEqual({ akcje: ['WYSLIJ_RESZTE', 'DOSLIJ', 'POCZEKAJ', 'ZAMIEN'], zamiana: true, powod: null })
    }
  })
  it('konto w podglądzie zapisuje samą decyzję: wszystkie decyzje niezależnie od etapu', () => {
    const w = decyzjeNaKarcie({ mode: 'CIEN', status: 'DO_WYJASNIENIA', statusBeforeClarify: 'DO_WYSLANIA' }, { otwartyBrak: false, zapisana: null })
    expect(w.zamiana).toBe(true)
    expect(w.powod).toBeNull()
  })
})
