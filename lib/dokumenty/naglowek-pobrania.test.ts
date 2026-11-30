// Nazwa pliku faktury z polskimi literami w nagłówku pobrania: zapas ASCII i pełna nazwa w filename*.
import { describe, expect, it, vi } from 'vitest'

vi.mock('server-only', () => ({}))
const { naglowekPobrania } = await import('./pdf')

describe('naglowekPobrania', () => {
  it('„ł” i inne litery z ogonkami: ASCII w filename, UTF-8 w filename*', () => {
    const h = naglowekPobrania('faktura-FV-1-Łódź-żółw.pdf')
    expect(h).toBe("inline; filename=\"faktura-FV-1-Lodz-zolw.pdf\"; filename*=UTF-8''faktura-FV-1-%C5%81%C3%B3d%C5%BA-%C5%BC%C3%B3%C5%82w.pdf")
    // nagłówek musi dać się ustawić (Node odrzuca znaki spoza Latin-1)
    expect(() => new Headers({ 'content-disposition': h })).not.toThrow()
    expect(/^[\x20-\x7e]+$/.test(h)).toBe(true)
  })

  it('nazwa bez polskich liter bez zmian, cudzysłów i ukośnik nie przechodzą do filename', () => {
    expect(naglowekPobrania('faktura-FV-12-2026.pdf', 'attachment')).toBe("attachment; filename=\"faktura-FV-12-2026.pdf\"; filename*=UTF-8''faktura-FV-12-2026.pdf")
    expect(naglowekPobrania('a"b/c.pdf')).toMatch(/^inline; filename="a-b-c\.pdf"; /)
  })
})
