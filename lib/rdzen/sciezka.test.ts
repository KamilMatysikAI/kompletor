// czysta część wspólnej funkcji ścieżki (kolejność kroków, odmowy, plan do podglądu) i procedury po etykiecie.
import { describe, expect, it } from 'vitest'
import { PRZEJECIE_OKNA_MS } from '@/lib/stanowisko/cwiczenie'
import { celPoEtykiecie, DOMYSLNA_PO_ETYKIECIE, komunikatPoEtykiecie, parsePoEtykiecie } from '@/lib/wysylka/po-etykiecie'
import { kluczBlokadyPakowania, OKNO_PAKOWANIA_MS } from './okno-pakowania'
import { celCofniety, celNadalWazny, celSciezkiZFlag, celWygasl, celZastepuje, nastepnyKrok, opisZatrzymaniaSciezki, planSciezki, WAZNOSC_CELU_MS } from './sciezka'

describe('nastepnyKrok / planSciezki', () => {
  it('ze „Zbierania” do „Do wysłania”: spakowanie (bez osobnego „Zebrane”), potem wydanie', () => {
    expect(planSciezki('ZBIERANIE', 'DO_WYSLANIA', 'PACZKOMATY')).toEqual({ kroki: [{ krok: 'SPAKOWANIE', na: 'SPAKOWANE' }, { krok: 'WYDANIE', na: 'DO_WYSLANIA' }], odmowa: null })
  })

  it('z „Do realizacji” do „Odebrane”: spakowanie, wydanie, wysłane, odebrane', () => {
    expect(planSciezki('DO_REALIZACJI', 'ODEBRANE', 'DPD').kroki.map((k) => k.na)).toEqual(['SPAKOWANE', 'DO_WYSLANIA', 'WYSLANE', 'ODEBRANE'])
  })

  it('odbiór osobisty: „Do odbioru”, a „Do wysłania” i „Wysłane” to odmowa', () => {
    expect(planSciezki('ZEBRANE', 'ODEBRANE', 'OSOBISTY').kroki.map((k) => k.na)).toEqual(['SPAKOWANE', 'DO_ODBIORU', 'ODEBRANE'])
    expect(planSciezki('ZEBRANE', 'DO_WYSLANIA', 'OSOBISTY').odmowa).toMatch(/Do odbioru/)
    expect(nastepnyKrok('DO_ODBIORU', 'WYSLANE', 'OSOBISTY')).toMatchObject({ typ: 'ODMOWA' })
  })

  it('cele „Zbieranie” i „Zebrane” idą zwykłymi przejściami', () => {
    expect(planSciezki('DO_REALIZACJI', 'ZEBRANE', 'DPD').kroki.map((k) => k.na)).toEqual(['ZBIERANIE', 'ZEBRANE'])
  })

  it('zamówienie bez paczki (sama usługa): po spakowaniu tylko „Odebrane”', () => {
    expect(planSciezki('DO_REALIZACJI', 'ODEBRANE', 'BEZ_WYSYLKI', true).kroki.map((k) => k.na)).toEqual(['SPAKOWANE', 'ODEBRANE'])
    expect(nastepnyKrok('SPAKOWANE', 'DO_WYSLANIA', 'BEZ_WYSYLKI', true)).toMatchObject({ typ: 'ODMOWA' })
  })

  it('status na celu albo dalej = gotowe (idempotencja), bez kroków', () => {
    expect(nastepnyKrok('SPAKOWANE', 'SPAKOWANE', 'DPD')).toEqual({ typ: 'GOTOWE', juzDalej: false })
    expect(nastepnyKrok('WYSLANE', 'SPAKOWANE', 'DPD')).toEqual({ typ: 'GOTOWE', juzDalej: true })
    expect(planSciezki('DO_WYSLANIA', 'SPAKOWANE', 'DPD')).toEqual({ kroki: [], odmowa: null })
  })

  it('nieopłacone, „Do wyjaśnienia”, anulowane, reklamacja: odmowa z powodem, zero kroków', () => {
    for (const s of ['NOWE', 'DO_WYJASNIENIA', 'ANULOWANE', 'REKLAMACJA'] as const) {
      const p = planSciezki(s, 'DO_WYSLANIA', 'DPD')
      expect(p.kroki).toEqual([])
      expect(p.odmowa).toBeTruthy()
    }
    expect(planSciezki('NOWE', 'SPAKOWANE', 'DPD').odmowa).toMatch(/nieopłacone/)
  })

  it('okno i blokada pakowania z jednego modułu (stanowisko i ścieżka); format klucza jak w otwarciu okna stanowiska', () => {
    expect(PRZEJECIE_OKNA_MS).toBe(OKNO_PAKOWANIA_MS)
    expect(OKNO_PAKOWANIA_MS).toBe(30 * 60_000)
    // otworzZamowienie (lib/stanowisko/cwiczenie.ts) składa ten klucz literałem do scalenia: muszą być równe
    expect(kluczBlokadyPakowania('org1', 'z1')).toBe('pakowanie:org1:z1')
  })

  it('odmowa ma kod maszynowy', () => {
    const kod = (s: Parameters<typeof nastepnyKrok>[0], c: Parameters<typeof nastepnyKrok>[1], k: Parameters<typeof nastepnyKrok>[2] = 'DPD') => {
      const n = nastepnyKrok(s, c, k)
      return n.typ === 'ODMOWA' ? n.kod : null
    }
    expect(kod('NOWE', 'SPAKOWANE')).toBe('NIEOPLACONE')
    expect(kod('DO_WYJASNIENIA', 'SPAKOWANE')).toBe('DO_WYJASNIENIA')
    expect(kod('ANULOWANE', 'SPAKOWANE')).toBe('ANULOWANE')
    expect(kod('REKLAMACJA', 'SPAKOWANE')).toBe('REKLAMACJA')
    expect(kod('SPAKOWANE', 'DO_WYSLANIA', 'OSOBISTY')).toBe('SPRZECZNY_CEL')
    expect(kod('ZBIERANIE', 'DO_WYSLANIA')).toBeNull()
  })
})

describe('trwały cel i opis zatrzymania', () => {
  it('celSciezkiZFlag: tylko aktywny i znany cel', () => {
    expect(celSciezkiZFlag(null)).toBeNull()
    expect(celSciezkiZFlag({ celSciezki: null })).toBeNull()
    expect(celSciezkiZFlag({ celSciezki: { aktywny: true, cel: 'COKOLWIEK' } })).toBeNull()
    expect(celSciezkiZFlag({ celSciezki: { aktywny: true, cel: 'DO_WYSLANIA', zlecil: 'user:a', zrodlo: 'RECZNIE', od: '2026-11-25T10:00:00.000Z' } })).toEqual({ aktywny: true, cel: 'DO_WYSLANIA', zlecil: 'user:a', zrodlo: 'RECZNIE', od: '2026-11-25T10:00:00.000Z' })
  })

  it('opis: „pakowanie niedomknięte” tylko przed spakowaniem, dalej neutralnie', () => {
    expect(opisZatrzymaniaSciezki({ zrodlo: 'ETYKIETA', krok: 'SPAKOWANIE', powod: 'Brakuje towaru.' })).toBe('Etykieta utworzona, pakowanie niedomknięte: Brakuje towaru.')
    expect(opisZatrzymaniaSciezki({ zrodlo: 'ETYKIETA', krok: 'WYDANIE', powod: 'Błąd faktury.' })).toBe('Etykieta utworzona, status nie przeszedł dalej: Błąd faktury.')
  })
})

describe('procedura po utworzeniu etykiety', () => {
  it('brak pola, zła wartość = NIC (firmy sprzed zmiany bez zmian)', () => {
    expect(DOMYSLNA_PO_ETYKIECIE).toBe('NIC')
    expect(parsePoEtykiecie(null)).toBe('NIC')
    expect(parsePoEtykiecie({ procedury: { poEtykiecie: 'COKOLWIEK' } })).toBe('NIC')
    expect(parsePoEtykiecie({ procedury: { poEtykiecie: 'DO_WYSLANIA' } })).toBe('DO_WYSLANIA')
  })

  it('cel: NIC = brak, SPAKOWANE, DO_WYSLANIA (odbiór osobisty: Do odbioru)', () => {
    expect(celPoEtykiecie('NIC', 'DPD')).toBeNull()
    expect(celPoEtykiecie('SPAKOWANE', 'DPD')).toBe('SPAKOWANE')
    expect(celPoEtykiecie('DO_WYSLANIA', 'DPD')).toBe('DO_WYSLANIA')
    expect(celPoEtykiecie('DO_WYSLANIA', 'OSOBISTY')).toBe('DO_ODBIORU')
  })

  it('komunikat: bez zatrzymania nic, CZEKA sam powód, ODMOWA z informacją, że etykieta jest', () => {
    expect(komunikatPoEtykiecie({ status: 'SPAKOWANE', osiagniety: true, kroki: [], zatrzymanie: null })).toBeNull()
    expect(komunikatPoEtykiecie({ status: 'SPAKOWANE', osiagniety: false, kroki: [], zatrzymanie: { krok: 'WYDANIE', rodzaj: 'CZEKA', kod: 'FAKTURA_W_DRODZE', powod: 'Czeka na fakturę.' } })).toBe('Czeka na fakturę.')
    expect(komunikatPoEtykiecie({ status: 'ZBIERANIE', osiagniety: false, kroki: [], zatrzymanie: { krok: 'SPAKOWANIE', rodzaj: 'ODMOWA', kod: 'BRAKI', powod: 'Brakuje.' } })).toMatch(/^Etykieta jest, ale pakowanie nie zostało domknięte: Brakuje\.$/)
  })
})

describe('trwały cel: ważność, cofnięcie, nadpisywanie', () => {
  const od = '2026-11-25T10:00:00.000Z'
  const flagi = (c: Record<string, unknown>) => ({ celSciezki: { aktywny: true, cel: 'DO_WYSLANIA', zlecil: 'user:a', zrodlo: 'ETYKIETA', od, ...c } })

  it('celNadalWazny: ten sam cel i ta sama chwila zapisu, zamówienie nie cofnięte', () => {
    expect(celNadalWazny(flagi({ statusOd: 'ZBIERANIE' }), 'ZBIERANIE', { cel: 'DO_WYSLANIA', od })).toBe(true)
    expect(celNadalWazny(flagi({ statusOd: 'ZBIERANIE' }), 'SPAKOWANE', { cel: 'DO_WYSLANIA', od })).toBe(true)
    expect(celNadalWazny(flagi({ statusOd: 'ZBIERANIE' }), 'DO_REALIZACJI', { cel: 'DO_WYSLANIA', od })).toBe(false)
    expect(celNadalWazny(flagi({}), 'ANULOWANE', { cel: 'DO_WYSLANIA', od })).toBe(false)
    expect(celNadalWazny(flagi({}), 'ZBIERANIE', { cel: 'DO_WYSLANIA', od: '2026-11-25T10:00:01.000Z' })).toBe(false)
    expect(celNadalWazny(flagi({}), 'ZBIERANIE', { cel: 'SPAKOWANE', od })).toBe(false)
    expect(celNadalWazny({ celSciezki: null }, 'ZBIERANIE', { cel: 'DO_WYSLANIA', od })).toBe(false)
  })

  it('celCofniety: statusy poza drogą do przodu zawsze; bez statusOd tylko one', () => {
    expect(celCofniety({}, 'DO_WYJASNIENIA')).toBe(true)
    expect(celCofniety({}, 'REKLAMACJA')).toBe(true)
    expect(celCofniety({}, 'DO_REALIZACJI')).toBe(false)
    expect(celCofniety({ statusOd: 'SPAKOWANE' }, 'ZEBRANE')).toBe(true)
  })

  it('celWygasl: po WAZNOSC_CELU_MS, zła data = wygasł', () => {
    expect(celWygasl({ od }, new Date(Date.parse(od) + WAZNOSC_CELU_MS - 1000))).toBe(false)
    expect(celWygasl({ od }, new Date(Date.parse(od) + WAZNOSC_CELU_MS + 1000))).toBe(true)
    expect(celWygasl({ od: '' }, new Date())).toBe(true)
  })

  it('celZastepuje: dalszy zastępuje bliższy, bliższy tylko z decyzji człowieka, ten sam cel tylko człowiek odświeża', () => {
    expect(celZastepuje({ cel: 'SPAKOWANE' }, { cel: 'DO_WYSLANIA', zrodlo: 'ETYKIETA' })).toBe(true)
    expect(celZastepuje({ cel: 'WYSLANE' }, { cel: 'SPAKOWANE', zrodlo: 'ETYKIETA' })).toBe(false)
    expect(celZastepuje({ cel: 'WYSLANE' }, { cel: 'SPAKOWANE', zrodlo: 'RECZNIE' })).toBe(true)
    expect(celZastepuje({ cel: 'DO_WYSLANIA' }, { cel: 'DO_ODBIORU', zrodlo: 'ETYKIETA_AUTOMAT' })).toBe(false)
    expect(celZastepuje({ cel: 'DO_WYSLANIA' }, { cel: 'DO_WYSLANIA', zrodlo: 'KONTYNUACJA' })).toBe(false)
    expect(celZastepuje({ cel: 'DO_WYSLANIA' }, { cel: 'DO_WYSLANIA', zrodlo: 'DOMKNIJ' })).toBe(true)
  })

  it('celSciezkiZFlag czyta statusOd i kod, odrzuca nieznane', () => {
    expect(celSciezkiZFlag(flagi({ statusOd: 'ZBIERANIE', kod: 'OKNO_STANOWISKA' }))).toMatchObject({ statusOd: 'ZBIERANIE', kod: 'OKNO_STANOWISKA' })
    expect(celSciezkiZFlag(flagi({ statusOd: 'COS', kod: 'COS' }))).not.toHaveProperty('statusOd')
  })

  it('opis zatrzymania: zamówienie już spakowane nie dostaje „pakowanie niedomknięte”', () => {
    expect(opisZatrzymaniaSciezki({ zrodlo: 'KONTYNUACJA', krok: 'START', status: 'SPAKOWANE', powod: 'x' })).toMatch(/status nie przeszedł dalej/)
    expect(opisZatrzymaniaSciezki({ zrodlo: 'ETYKIETA_AUTOMAT', krok: 'SPAKOWANIE', status: 'ZBIERANIE', powod: 'x' })).toMatch(/^Automat po etykiecie, pakowanie niedomknięte/)
  })
})
