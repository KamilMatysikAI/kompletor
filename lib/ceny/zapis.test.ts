// Decyzja dla jednego wiersza planu wysyłki cen (czysta funkcja, bez bazy) i części referencji importu cen.
import { describe, expect, it } from 'vitest'
import { czesciRefImportu, decyzjaWiersza, wymagaPotwierdzenia, type OpcjeDecyzji, type WpisRejestru } from './zapis'

const H = 3_600_000
const T0 = new Date('2026-06-01T10:00:00Z')
const at = (ms: number) => new Date(T0.getTime() + ms)
const o = (now: Date, extra: Partial<OpcjeDecyzji> = {}): OpcjeDecyzji => ({ prog: 30, dolnaGranica: 50, maksNieprzyjetych: 3, now, siatkaMs: 24 * H, odczytMaksMs: 24 * H, ...extra })
const wiersz = (extra: Partial<Parameters<typeof decyzjaWiersza>[0]> = {}): Parameters<typeof decyzjaWiersza>[0] => ({
  status: 'ROZNICA',
  oczekiwanaGr: 2000,
  cenaKanaluGr: 1900,
  walutaKanalu: 'PLN',
  promocjaGr: null,
  kanalOdczytAt: T0,
  ...extra,
})
const wpis = (extra: Partial<WpisRejestru> = {}): WpisRejestru => ({ offerExternalId: '1', sentGr: null, sentAt: null, failures: 0, lastError: null, failedGr: null, failedAt: null, confirmedGr: null, ...extra })

describe('decyzjaWiersza', () => {
  it('zwykła zmiana bez historii = wysyłka', () => {
    expect(decyzjaWiersza(wiersz(), null, o(at(H)))).toMatchObject({ decyzja: 'WYSLIJ', powod: null })
  })

  it('brak różnicy, brak waluty i odczyt starszy niż limit = pominięcie', () => {
    expect(decyzjaWiersza(wiersz({ status: 'ZGODNA' as never }), null, o(at(H))).decyzja).toBe('POMIN')
    expect(decyzjaWiersza(wiersz({ walutaKanalu: null }), null, o(at(H))).powod).toMatch(/nie podał waluty/)
    expect(decyzjaWiersza(wiersz(), null, o(at(25 * H))).powod).toMatch(/odczyt nieaktualny/)
    expect(decyzjaWiersza(wiersz({ kanalOdczytAt: null }), null, o(at(H))).powod).toMatch(/odczyt nieaktualny.*nigdy/)
  })

  it('promocja w kanale równa albo wyższa od nowej ceny = pominięcie', () => {
    expect(decyzjaWiersza(wiersz({ promocjaGr: 2000 }), null, o(at(H))).decyzja).toBe('POMIN')
    expect(decyzjaWiersza(wiersz({ promocjaGr: 1500 }), null, o(at(H))).decyzja).toBe('WYSLIJ')
  })

  it('odrzucona ta sama cena wraca dopiero po siatce konta', () => {
    const w = wpis({ failures: 1, failedGr: 2000, failedAt: at(H), lastError: 'zła cena' })
    expect(decyzjaWiersza(wiersz({ kanalOdczytAt: at(2 * H) }), w, o(at(2 * H))).powod).toMatch(/odrzucił tę cenę/)
    expect(decyzjaWiersza(wiersz({ kanalOdczytAt: at(26 * H) }), w, o(at(26 * H))).decyzja).toBe('WYSLIJ')
  })

  it('wysłana cena: czeka na odczyt po wysyłce i siatkę, potem ponowienie; po limicie prób koniec z oznaczeniem do alertu', () => {
    const w = wpis({ sentGr: 2000, sentAt: at(H) })
    expect(decyzjaWiersza(wiersz({ kanalOdczytAt: at(H) }), w, o(at(2 * H))).powod).toMatch(/pokaże ją po/)
    expect(decyzjaWiersza(wiersz({ kanalOdczytAt: at(2 * H) }), w, o(at(3 * H))).powod).toMatch(/ponowienie po/)
    expect(decyzjaWiersza(wiersz({ kanalOdczytAt: at(25 * H) }), w, o(at(26 * H)))).toMatchObject({ decyzja: 'WYSLIJ', ponowienie: true })
    const ostatnia = decyzjaWiersza(wiersz({ kanalOdczytAt: at(25 * H) }), wpis({ sentGr: 2000, sentAt: at(H), unconfirmed: 2 }), o(at(26 * H)))
    expect(ostatnia).toMatchObject({ decyzja: 'POMIN', nieprzyjeta: true, nieprzyjeteDotad: 2 })
  })

  it('zmiana ponad próg czeka na potwierdzenie; potwierdzenie tej samej kwoty ważne 7 dni', () => {
    const duza = wiersz({ oczekiwanaGr: 3000, cenaKanaluGr: 2000 })
    expect(decyzjaWiersza(duza, null, o(at(H))).decyzja).toBe('DO_POTWIERDZENIA')
    expect(decyzjaWiersza(duza, wpis({ confirmedGr: 3000, confirmedAt: at(0) }), o(at(H))).decyzja).toBe('WYSLIJ')
    expect(decyzjaWiersza(duza, wpis({ confirmedGr: 3100, confirmedAt: at(0) }), o(at(H))).decyzja).toBe('DO_POTWIERDZENIA')
    const stare = wpis({ confirmedGr: 3000, confirmedAt: at(-8 * 24 * H) })
    expect(decyzjaWiersza(duza, stare, o(at(H))).decyzja).toBe('DO_POTWIERDZENIA')
  })

  it('przerwana próba tej samej ceny w siatce = dokończenie tą samą referencją; po siatce nowa próba', () => {
    const w = wpis({ pendingGr: 2000, pendingAt: at(H), reference: 'ref-1' })
    expect(decyzjaWiersza(wiersz(), w, o(at(2 * H))).wznowienieRef).toBe('ref-1')
    expect(decyzjaWiersza(wiersz({ kanalOdczytAt: at(25 * H) }), w, o(at(26 * H))).wznowienieRef).toBeUndefined()
    expect(decyzjaWiersza(wiersz({ oczekiwanaGr: 2100 }), w, o(at(2 * H))).wznowienieRef).toBeUndefined()
  })
})

describe('wymagaPotwierdzenia', () => {
  const u = { prog: 30, dolnaGranica: 50 }
  it('próg bez zaokrąglenia, dolna granica obniżki i brak ceny w kanale', () => {
    expect(wymagaPotwierdzenia(10000, 13000, u)).toBeNull()
    expect(wymagaPotwierdzenia(10000, 13004, u)).toMatch(/ponad 30%/)
    expect(wymagaPotwierdzenia(10000, 4999, { prog: 100, dolnaGranica: 50 })).toMatch(/poniżej 50%/)
    expect(wymagaPotwierdzenia(null, 1000, u)).toMatch(/nie podał ceny/)
  })
})

describe('czesciRefImportu', () => {
  it('rozkłada referencję importu na import, linię i ofertę; inna referencja = null', () => {
    const r = czesciRefImportu('PRI01:imp-7#3#sku-1')
    expect(r).toMatchObject({ importRef: expect.stringContaining('imp-7'), linia: 3, sku: 'sku-1' })
    expect(czesciRefImportu(null)).toBeNull()
  })
})
