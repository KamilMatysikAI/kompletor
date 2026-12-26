import { describe, expect, it } from 'vitest'
import { dopasujPliki, kluczNazwy, raportTekstowy, type ProduktDoDopasowania } from './pliki-druku-import'

const P: ProduktDoDopasowania[] = [
  { id: 'p1', sku: 'AB-123', ean: '5901234123457' },
  { id: 'p2', sku: 'CD-9', ean: null },
  { id: 'p3', sku: 'X-1', ean: '5900000000002' },
  { id: 'p4', sku: 'X-2', ean: '5900000000002' },
  { id: 'p5', sku: 'case', ean: null },
  { id: 'p6', sku: 'CASE', ean: null },
]

describe('kluczNazwy', () => {
  it('ucina .pdf w dowolnej wielkości liter, katalog i spacje', () => {
    expect(kluczNazwy('AB-123.pdf')).toBe('AB-123')
    expect(kluczNazwy('  ab-123.PDF ')).toBe('ab-123')
    expect(kluczNazwy('folder/AB-123.Pdf')).toBe('AB-123')
    expect(kluczNazwy('AB-123.png')).toBe('AB-123.png')
    expect(kluczNazwy('.pdf')).toBe('')
  })
})

describe('dopasujPliki', () => {
  it('SKU bez rozróżniania wielkości liter, potem EAN, potem brak', () => {
    const w = dopasujPliki(['ab-123.pdf', 'brak.pdf', 'cd-9.PDF'], P.slice(0, 2))
    expect(w).toEqual([
      { nazwa: 'ab-123.pdf', stan: 'dopasowany', productId: 'p1', sku: 'AB-123', po: 'sku' },
      { nazwa: 'brak.pdf', stan: 'nie-znaleziono' },
      { nazwa: 'cd-9.PDF', stan: 'dopasowany', productId: 'p2', sku: 'CD-9', po: 'sku' },
    ])
  })

  it('EAN, gdy SKU nie pasuje', () => {
    expect(dopasujPliki(['5901234123457.pdf'], P)).toEqual([{ nazwa: '5901234123457.pdf', stan: 'dopasowany', productId: 'p1', sku: 'AB-123', po: 'ean' }])
  })

  it('kilka produktów pod jedną nazwą = niejednoznaczne (SKU różniące się wielkością liter, wspólny EAN)', () => {
    const [a, b] = dopasujPliki(['Case.pdf', '5900000000002.pdf'], P)
    expect(a).toMatchObject({ stan: 'niejednoznaczne' })
    expect(b).toMatchObject({ stan: 'niejednoznaczne' })
  })

  it('dwa pliki na ten sam produkt (SKU i EAN) = oba niejednoznaczne', () => {
    const w = dopasujPliki(['AB-123.pdf', '5901234123457.pdf', 'CD-9.pdf'], P.slice(0, 2))
    expect(w.map((x) => x.stan)).toEqual(['niejednoznaczne', 'niejednoznaczne', 'dopasowany'])
  })

  it('pusta nazwa nie pasuje do niczego', () => {
    expect(dopasujPliki(['.pdf', '   '], P)).toEqual([
      { nazwa: '.pdf', stan: 'nie-znaleziono' },
      { nazwa: '   ', stan: 'nie-znaleziono' },
    ])
  })
})

describe('raportTekstowy', () => {
  it('liczby i listy nazw z powodami', () => {
    const t = raportTekstowy([
      { nazwa: 'A.pdf', stan: 'przypiety', productId: 'p1', sku: 'A', po: 'sku', zastapiono: true },
      { nazwa: 'B.pdf', stan: 'przypiety', productId: 'p2', sku: 'B', po: 'ean', zastapiono: false },
      { nazwa: 'C.pdf', stan: 'nie-znaleziono' },
      { nazwa: 'D.pdf', stan: 'blad', powod: 'Plik do druku musi być w formacie PDF.' },
    ])
    expect(t).toContain('Przypięte: 2 (w tym zastąpione: 1)')
    expect(t).toContain('Nie znaleziono produktu: 1\n- C.pdf')
    expect(t).toContain('- D.pdf: Plik do druku musi być w formacie PDF.')
    expect(t).not.toContain('Niejednoznaczne')
  })
})
