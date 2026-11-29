import { describe, expect, it } from 'vitest'
import { cenaOczekiwana, naGrosze, REGULA_DOMYSLNA, statusCeny, type RegulaKonta } from './cena'
import { cenaZGrupy } from './odswiezanie'

const cennik: RegulaKonta = { tryb: 'CENNIK', regula: 'BEZ_ZMIANY', narzutProc: null }
const narzut = (p: number): RegulaKonta => ({ tryb: 'CENNIK', regula: 'NARZUT', narzutProc: p })
const w = (o: Partial<Parameters<typeof cenaOczekiwana>[0]> = {}) => ({ regula: cennik, cenaRecznaGr: null, cenaCennikaGr: 1990, jednostekWOfercie: 1, jednostka: 'SZT' as const, ...o })

describe('cena oczekiwana w kanale', () => {
  it('konto bez reguły ma własne ceny kanału', () => {
    expect(cenaOczekiwana(w({ regula: REGULA_DOMYSLNA }))).toEqual({ jest: false, powod: 'WLASNE_CENY' })
  })

  it('konto „nie ruszaj” ignoruje także cenę ręczną oferty', () => {
    expect(cenaOczekiwana(w({ regula: REGULA_DOMYSLNA, cenaRecznaGr: 500 }))).toEqual({ jest: false, powod: 'WLASNE_CENY' })
  })

  it('cena z cennika bez zmian', () => {
    expect(cenaOczekiwana(w())).toEqual({ jest: true, gr: 1990, zrodlo: 'CENNIK' })
  })

  it('cena ręczna oferty wygrywa z cennikiem', () => {
    expect(cenaOczekiwana(w({ cenaRecznaGr: 2500 }))).toEqual({ jest: true, gr: 2500, zrodlo: 'RECZNA' })
  })

  it('brak ceny w cenniku', () => {
    expect(cenaOczekiwana(w({ cenaCennikaGr: null }))).toEqual({ jest: false, powod: 'BRAK_CENY_KOMPLETORA' })
  })

  it('cena 0 w cenniku to brak ceny, nigdy cena oczekiwana 0,00 zł ani różnica', () => {
    expect(cenaOczekiwana(w({ cenaCennikaGr: 0 }))).toEqual({ jest: false, powod: 'BRAK_CENY_KOMPLETORA' })
    expect(cenaOczekiwana(w({ cenaCennikaGr: 0, regula: narzut(10) }))).toEqual({ jest: false, powod: 'BRAK_CENY_KOMPLETORA' })
    expect(statusCeny(cenaOczekiwana(w({ cenaCennikaGr: 0 })), 219, null)).toMatchObject({ status: 'BRAK_CENY_KOMPLETORA', roznicaGr: null })
    // cena ręczna 0 nie wygrywa z cennikiem
    expect(cenaOczekiwana(w({ cenaRecznaGr: 0 }))).toEqual({ jest: true, gr: 1990, zrodlo: 'CENNIK' })
  })

  it('narzut −100% i cena poniżej grosza: brak ceny', () => {
    expect(cenaOczekiwana(w({ regula: narzut(-100) }))).toEqual({ jest: false, powod: 'BRAK_CENY_KOMPLETORA' })
    expect(cenaOczekiwana(w({ jednostka: 'KG', cenaCennikaGr: 1, jednostekWOfercie: 1 }))).toEqual({ jest: false, powod: 'BRAK_CENY_KOMPLETORA' })
  })

  it('wpis nieodświeżony w ostatnim pełnym odczycie: cena nieaktualna', () => {
    expect(cenaOczekiwana(w({ cenaAktualna: false }))).toEqual({ jest: false, powod: 'CENA_NIEAKTUALNA' })
    expect(statusCeny(cenaOczekiwana(w({ cenaAktualna: false })), 1990, null).status).toBe('CENA_NIEAKTUALNA')
    // cena ręczna oferty nie zależy od odczytu cennika
    expect(cenaOczekiwana(w({ cenaAktualna: false, cenaRecznaGr: 2500 }))).toMatchObject({ jest: true, zrodlo: 'RECZNA' })
  })

  it('narzut zaokrągla do grosza połówkami w górę', () => {
    // 19,90 × 1,10 = 21,89
    expect(cenaOczekiwana(w({ regula: narzut(10) }))).toEqual({ jest: true, gr: 2189, zrodlo: 'NARZUT' })
    // 0,05 × 1,10 = 0,055 → 0,06
    expect(cenaOczekiwana(w({ regula: narzut(10), cenaCennikaGr: 5 }))).toMatchObject({ gr: 6 })
    // ułamek procenta: 100,00 × 1,125 = 112,50
    expect(cenaOczekiwana(w({ regula: narzut(12.5), cenaCennikaGr: 10000 }))).toMatchObject({ gr: 11250 })
  })

  it('ujemny narzut to rabat', () => {
    expect(cenaOczekiwana(w({ regula: narzut(-5), cenaCennikaGr: 10000 }))).toMatchObject({ gr: 9500, zrodlo: 'NARZUT' })
  })

  it('narzut 0 liczy się jak cena z cennika', () => {
    expect(cenaOczekiwana(w({ regula: narzut(0) }))).toMatchObject({ gr: 1990, zrodlo: 'CENNIK' })
  })

  it('oferta z kilkoma sztukami w paczce', () => {
    expect(cenaOczekiwana(w({ jednostekWOfercie: 3 }))).toMatchObject({ gr: 5970 })
  })

  it('produkt na wagę: cena za kilogram × gramy w ofercie', () => {
    // 89,90 zł/kg, oferta 100 g = 8,99 zł; 250 g = 22,475 → 22,48
    expect(cenaOczekiwana(w({ jednostka: 'KG', cenaCennikaGr: 8990, jednostekWOfercie: 100 }))).toMatchObject({ gr: 899 })
    expect(cenaOczekiwana(w({ jednostka: 'KG', cenaCennikaGr: 8990, jednostekWOfercie: 250 }))).toMatchObject({ gr: 2248 })
  })
})

describe('status wiersza', () => {
  const ocz = { jest: true as const, gr: 1990, zrodlo: 'CENNIK' as const }

  it('zgodna i różnica liczona od ceny oczekiwanej', () => {
    expect(statusCeny(ocz, 1990, null)).toEqual({ status: 'ZGODNA', roznicaGr: 0, roznicaProc: 0, promocja: false })
    expect(statusCeny(ocz, 2189, null)).toEqual({ status: 'ROZNICA', roznicaGr: 199, roznicaProc: 10, promocja: false })
  })

  it('promocja w kanale nie jest różnicą: porównujemy cenę regularną', () => {
    expect(statusCeny(ocz, 1990, 1490)).toEqual({ status: 'ZGODNA', roznicaGr: 0, roznicaProc: 0, promocja: true })
  })

  it('różnica ceny regularnej zostaje różnicą także w czasie promocji, z oznaczeniem', () => {
    expect(statusCeny(ocz, 2490, 1490)).toMatchObject({ status: 'ROZNICA', roznicaGr: 500, promocja: true })
  })

  it('cena promocyjna nie niższa od regularnej nie jest promocją', () => {
    expect(statusCeny(ocz, 1990, 1990).promocja).toBe(false)
  })

  it('kanał bez ceny i konto z własnymi cenami', () => {
    expect(statusCeny(ocz, null, null).status).toBe('BRAK_CENY_KANALU')
    expect(statusCeny({ jest: false, powod: 'WLASNE_CENY' }, 1990, null)).toMatchObject({ status: 'WLASNE_CENY', roznicaGr: null })
  })

  it('kanał w innej walucie niż cennik: osobny status, nigdy różnica', () => {
    expect(statusCeny(ocz, 500, null, { cennika: 'PLN', kanalu: 'EUR' })).toEqual({ status: 'INNA_WALUTA', roznicaGr: null, roznicaProc: null, promocja: false })
    expect(statusCeny(ocz, null, null, { cennika: 'PLN', kanalu: 'CZK' }).status).toBe('INNA_WALUTA')
    expect(statusCeny(ocz, 1990, null, { cennika: 'PLN', kanalu: 'pln' }).status).toBe('ZGODNA')
    // waluta nieznana (kanał jej nie podaje): porównujemy jak dotąd
    expect(statusCeny(ocz, 1990, null, { cennika: 'PLN', kanalu: null }).status).toBe('ZGODNA')
  })

  it('kwoty na grosze', () => {
    expect(naGrosze('19.90')).toBe(1990)
    expect(naGrosze({ toString: () => '0.10' })).toBe(10)
    expect(naGrosze(null)).toBeNull()
  })
})

describe('cena z grupy cen wFirmy', () => {
  const prices = [
    { name: 'detaliczna', net: 16.18, gross: 19.9 },
    { name: 'Hurtowa', net: 10, gross: 12.3 },
    { name: 'pusta', net: 0, gross: 0 },
  ]

  it('nazwa grupy bez wielkości liter', () => {
    expect(cenaZGrupy(prices, 'hurtowa')).toEqual({ gross: 12.3, net: 10 })
    expect(cenaZGrupy(prices, ' DETALICZNA ')).toEqual({ gross: 19.9, net: 16.18 })
  })

  it('zero albo brak grupy = brak ceny', () => {
    expect(cenaZGrupy(prices, 'pusta')).toBeNull()
    expect(cenaZGrupy(prices, 'inna')).toBeNull()
    expect(cenaZGrupy(undefined, 'detaliczna')).toBeNull()
  })
})
