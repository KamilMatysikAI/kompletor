import { describe, expect, it } from 'vitest'
import { isObj, obiekt, obiektLubNull, obiektZJson, poleFormularza, tekst, tekstBezZera, tylkoTekst } from './json'

describe('pomocniki JSON', () => {
  it('isObj: tylko zwykły obiekt', () => {
    expect(isObj({ a: 1 })).toBe(true)
    expect(isObj({})).toBe(true)
    for (const v of [null, undefined, [], [1], 'x', 1, true]) expect(isObj(v)).toBe(false)
  })

  it('obiekt i obiektLubNull', () => {
    expect(obiekt({ a: 1 })).toEqual({ a: 1 })
    expect(obiekt([1])).toEqual({})
    expect(obiekt(null)).toEqual({})
    expect(obiektLubNull('x')).toBeNull()
    const o = { b: 2 }
    expect(obiektLubNull(o)).toBe(o)
  })

  it('obiektZJson: obiekt albo dawny tekst JSON', () => {
    expect(obiektZJson({ name: 'A' })).toEqual({ name: 'A' })
    expect(obiektZJson('{"name":"A"}')).toEqual({ name: 'A' })
    for (const v of ['', '  ', '{zły', '[1,2]', '"x"', '1', null, undefined, 5, [{}]]) expect(obiektZJson(v)).toBeNull()
  })

  it('tekst: przycięty tekst albo skończona liczba', () => {
    expect(tekst('  a ')).toBe('a')
    expect(tekst('   ')).toBeNull()
    expect(tekst(0)).toBe('0')
    expect(tekst(12.5)).toBe('12.5')
    expect(tekst(Number.NaN)).toBeNull()
    expect(tekst(true)).toBeNull()
    expect(tekst(null)).toBeNull()
  })

  it('tekstBezZera: zero to brak identyfikatora', () => {
    expect(tekstBezZera(0)).toBeNull()
    expect(tekstBezZera(7)).toBe('7')
    expect(tekstBezZera(' x ')).toBe('x')
    expect(tekstBezZera('0')).toBe('0')
  })

  it('tylkoTekst: liczby odrzucone', () => {
    expect(tylkoTekst(' a ')).toBe('a')
    expect(tylkoTekst(5)).toBeNull()
    expect(tylkoTekst('')).toBeNull()
  })

  it('poleFormularza: brak = pusty, max ucina', () => {
    const f = new FormData()
    f.set('a', 'abcdef')
    expect(poleFormularza(f, 'a')).toBe('abcdef')
    expect(poleFormularza(f, 'a', 3)).toBe('abc')
    expect(poleFormularza(f, 'b')).toBe('')
  })
})
