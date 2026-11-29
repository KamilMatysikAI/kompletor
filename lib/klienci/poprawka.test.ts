// poprawka adresu zmienia odbiorcę (dostawę), nie nabywcę. Przy prezencie kupuje A,
// odbiera B: nazwisko kupującego zostaje w rekordzie (karta z pełnym adresem, odbiorca bez dostawy). Dane fikcyjne.
import { describe, expect, it } from 'vitest'
import { BladPoprawki, kodPunktuZTekstu, poprawkaZFormularza, PUNKT_SAM_KOD, rekordPoPoprawce, zmienionePola, type PoprawkaDostawy } from './poprawka'
import { PUSTY_REKORD, type RekordKlienta } from './rekord'

const PREZENT: RekordKlienta = {
  ...PUSTY_REKORD,
  nabywca: { imieNazwisko: 'Adam Kupujący', firma: null },
  dostawa: { imieNazwisko: 'Beata Odbierająca', firma: null, ulica: 'ul. Atrapowa', numerDomu: '9', numerLokalu: null, kodPocztowy: '60-002', miasto: 'Poznań', kraj: 'PL' },
  telefon: '+48511222333',
}

const z = (p: Partial<PoprawkaDostawy>): PoprawkaDostawy => ({
  imieNazwisko: 'Beata Odbierająca',
  firma: null,
  ulica: 'ul. Atrapowa',
  numerDomu: '9',
  numerLokalu: null,
  kodPocztowy: '60-002',
  miasto: 'Poznań',
  telefon: '+48511222333',
  punkt: null,
  ...p,
})

describe('poprawka nie nadpisuje nabywcy', () => {
  it('zmiana numeru domu przy prezencie: nabywca zostaje, dostawa poprawiona', () => {
    const r = rekordPoPoprawce(PREZENT, z({ numerDomu: '11' }))
    expect(r.nabywca).toEqual({ imieNazwisko: 'Adam Kupujący', firma: null })
    expect(r.dostawa).toMatchObject({ imieNazwisko: 'Beata Odbierająca', numerDomu: '11' })
  })

  it('zmiana nazwiska odbiorcy: zmienia się dostawa, nie nabywca; pole liczone względem dostawy', () => {
    expect(zmienionePola(PREZENT, z({}))).toEqual([])
    expect(zmienionePola(PREZENT, z({ imieNazwisko: 'Celina Inna' }))).toEqual(['imie_nazwisko'])
    const r = rekordPoPoprawce(PREZENT, z({ imieNazwisko: 'Celina Inna' }))
    expect(r.nabywca?.imieNazwisko).toBe('Adam Kupujący')
    expect(r.dostawa?.imieNazwisko).toBe('Celina Inna')
  })

  it('sam punkt odbioru bez adresu: odbiorca zapisany w dostawie z pustym adresem, nabywca zostaje', () => {
    const r = rekordPoPoprawce(PREZENT, z({ imieNazwisko: 'Celina Inna', ulica: null, numerDomu: null, kodPocztowy: null, miasto: null, punkt: 'POZ08M' }))
    expect(r.nabywca?.imieNazwisko).toBe('Adam Kupujący')
    expect(r.dostawa).toEqual({ imieNazwisko: 'Celina Inna', firma: null, ulica: null, numerDomu: null, numerLokalu: null, kodPocztowy: null, miasto: null, kraj: 'PL' })
    expect(r.punktOdbioru).toEqual({ kod: 'POZ08M', nazwa: null })
  })

  it('rekord bez nabywcy i bez dostawy (zamówienie ręczne): nabywca z poprawki', () => {
    const r = rekordPoPoprawce(PUSTY_REKORD, z({}))
    expect(r.nabywca).toEqual({ imieNazwisko: 'Beata Odbierająca', firma: null })
    // bez dostawy porównanie idzie do nabywcy (odbiorcaZRekordu bierze wtedy nabywcę)
    expect(zmienionePola({ ...PUSTY_REKORD, nabywca: { imieNazwisko: 'Beata Odbierająca', firma: null } }, z({ ulica: null, numerDomu: null, kodPocztowy: null, miasto: null, telefon: null }))).toEqual([])
  })
})

describe('kod punktu wklejony z nazwą albo adresem', () => {
  const formularz = (punkt: string) => {
    const f = new FormData()
    f.set('imie', 'Beata Odbierająca')
    f.set('punkt', punkt)
    return f
  }
  it('sam kod bez zmian (także mały, PaczkoPunkt, Orlen)', () => {
    for (const k of ['POZ08M', 'waw01a', 'POP-TST1', 'WS-116263-C3-01', 'PL11033', 'AB']) expect(kodPunktuZTekstu(k)).toBe(k)
  })
  it('kod z nazwą punktu albo adresem: wyciągnięty sam kod', () => {
    expect(kodPunktuZTekstu('Paczkomat POZ08M')).toBe('POZ08M')
    expect(kodPunktuZTekstu('POZ08M, ul. Atrapowa 12A, 60-002 Poznań')).toBe('POZ08M')
    expect(kodPunktuZTekstu('Paczkomat InPost POZ08M (przy sklepie)')).toBe('POZ08M')
    expect(kodPunktuZTekstu('POZ08M. Atrapowa 9')).toBe('POZ08M')
    expect(kodPunktuZTekstu('Punkt POP-TST1, ul. Atrapowa 9')).toBe('POP-TST1')
    expect(kodPunktuZTekstu('POZ08M poz08m')).toBe('POZ08M')
    expect(poprawkaZFormularza(formularz('Paczkomat POZ08M, ul. Atrapowa 12A')).punkt).toBe('POZ08M')
  })
  it('dwa różne kody albo sam adres: nie zgadujemy, formularz prosi o sam kod', () => {
    expect(kodPunktuZTekstu('POZ08M albo WAW01A')).toBeNull()
    expect(kodPunktuZTekstu('ul. Atrapowa 12A, 60-002 Poznań')).toBeNull()
    expect(kodPunktuZTekstu('Paczkomat przy sklepie')).toBeNull()
    // sam adres bez kodu punktu: kod pocztowy z prefiksem kraju, numer domu, ulice z cyfrą, UUID kodem nie są
    for (const v of ['ul. Atrapowa 12A, PL-60-002 Poznań', 'ul. Atrapowa 12AB, 60-002 Poznań', 'ul. 3-go Maja 5', 'Osiedle 1000-lecia 4', 'zamówienie 0f1e2d3c-4b5a-4978-8899-aabbccddeeff', 'nr deadbeef-1234-4abc-8def-001122334455'])
      expect(kodPunktuZTekstu(v), v).toBeNull()
    // znany kod obok kodu pocztowego z prefiksem dalej wygrywa; nieznany kształt zaczynający się literą też
    expect(kodPunktuZTekstu('POZ08M, PL-60-002 Poznań')).toBe('POZ08M')
    expect(kodPunktuZTekstu('Punkt AB12345 przy sklepie')).toBe('AB12345')
    for (const v of ['POZ08M albo WAW01A', 'ul. Atrapowa 12A, 60-002 Poznań']) {
      const e = (() => {
        try {
          poprawkaZFormularza(formularz(v))
        } catch (x) {
          return x
        }
      })()
      expect(e).toBeInstanceOf(BladPoprawki)
      expect((e as BladPoprawki).message).toBe(PUNKT_SAM_KOD)
      expect((e as BladPoprawki).pole).toBe('punkt')
      expect((e as BladPoprawki).message).not.toContain('Atrapowa')
    }
  })
  it('jedno słowo ze złymi znakami: dawny komunikat o znakach', () => {
    expect(() => poprawkaZFormularza(formularz('POZ08M!'))).toThrow(/kod z liter, cyfr/)
  })
})
