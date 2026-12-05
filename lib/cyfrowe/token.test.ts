import { randomBytes } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { bezpiecznyTyp, naglowekZalacznika, naglowkiPliku } from './pobranie'
import { czyKsztaltTokenu, nowyToken, odpieczetujToken, skrotTokenu } from './token'
import { bezpiecznaNazwaPliku, poprawnyLink, sciezkaZasobu } from './zasoby'

const env = { APP_ENCRYPTION_KEYS: `1:${randomBytes(32).toString('base64')}` }

describe('token linku do pobrania', () => {
  it('nowy token: 43 znaki base64url, skrót SHA-256, szyfrogram odpieczętowuje się tylko w tej firmie i tym wierszu', () => {
    const t = nowyToken('firma-a', 'd1', env)
    expect(czyKsztaltTokenu(t.token)).toBe(true)
    expect(t.tokenHash).toBe(skrotTokenu(t.token))
    expect(t.tokenHash).toMatch(/^[0-9a-f]{64}$/)
    expect(t.sealedToken).not.toEqual(new Uint8Array(Buffer.from(t.token)))
    const w = { id: 'd1', sealedToken: t.sealedToken, sealedIv: t.sealedIv, sealedTag: t.sealedTag, keyVersion: t.keyVersion }
    expect(odpieczetujToken('firma-a', w, env)).toBe(t.token)
    // AAD = firma + id: szyfrogram przeniesiony do innej firmy albo innego wiersza się nie otworzy
    expect(() => odpieczetujToken('firma-b', w, env)).toThrow()
    expect(() => odpieczetujToken('firma-a', { ...w, id: 'd2' }, env)).toThrow()
    expect(odpieczetujToken('firma-a', { ...w, sealedToken: null }, env)).toBeNull()
  })

  it('każdy token inny', () => {
    const a = nowyToken('firma-a', 'd1', env)
    const b = nowyToken('firma-a', 'd1', env)
    expect(a.token).not.toBe(b.token)
    expect(a.tokenHash).not.toBe(b.tokenHash)
  })

  it('kształt tokenu sprawdzany przed bazą', () => {
    expect(czyKsztaltTokenu('a'.repeat(43))).toBe(true)
    expect(czyKsztaltTokenu('a'.repeat(42))).toBe(false)
    expect(czyKsztaltTokenu(`${'a'.repeat(42)}/`)).toBe(false)
    expect(czyKsztaltTokenu(undefined)).toBe(false)
    expect(czyKsztaltTokenu(42)).toBe(false)
  })
})

describe('nazwy, linki i nagłówki plików', () => {
  it('nazwa pliku bez katalogów, znaków sterujących i cudzysłowów', () => {
    expect(bezpiecznaNazwaPliku('C:\\pliki\\Poradnik.pdf')).toBe('Poradnik.pdf')
    expect(bezpiecznaNazwaPliku('../../etc/passwd')).toBe('passwd')
    expect(bezpiecznaNazwaPliku('Zażółć "gęślą"\njaźń.epub')).toBe('Zażółć gęślą jaźń.epub')
    expect(bezpiecznaNazwaPliku('...ukryty')).toBe('ukryty')
    expect(bezpiecznaNazwaPliku('   ')).toBeNull()
    expect(bezpiecznaNazwaPliku('a'.repeat(300))).toHaveLength(200)
  })

  it('link tylko https, bez loginu w adresie', () => {
    expect(poprawnyLink(' https://przyklad.test/wideo?id=1 ')).toBe('https://przyklad.test/wideo?id=1')
    expect(poprawnyLink('http://przyklad.test/')).toBeNull()
    expect(poprawnyLink('javascript:alert(1)')).toBeNull()
    expect(poprawnyLink('https://login:haslo@przyklad.test/')).toBeNull()
    expect(poprawnyLink(`https://przyklad.test/${'a'.repeat(2000)}`)).toBeNull()
    expect(poprawnyLink('nie link')).toBeNull()
  })

  it('ścieżka pliku w magazynie firmy', () => {
    expect(sciezkaZasobu('p1', 'a1')).toBe('cyfrowe/p1/a1')
  })

  it('Content-Disposition: załącznik, wersja ASCII i pełna nazwa UTF-8', () => {
    expect(naglowekZalacznika('Poradnik.pdf')).toBe(`attachment; filename="Poradnik.pdf"; filename*=UTF-8''Poradnik.pdf`)
    expect(naglowekZalacznika('Żółta łódź.epub')).toBe(`attachment; filename="Zolta lodz.epub"; filename*=UTF-8''%C5%BB%C3%B3%C5%82ta%20%C5%82%C3%B3d%C5%BA.epub`)
    expect(naglowekZalacznika('a;b\\c.pdf')).toMatch(/^attachment; filename="a_b_c\.pdf"; /)
    expect(naglowekZalacznika('漢字')).toMatch(/^attachment; filename="__"; filename\*=UTF-8''%E6%BC%A2%E5%AD%97$/)
  })

  it('odpowiedź z plikiem: bez zakresów (Accept-Ranges: none), załącznik, nosniff i sandbox', () => {
    expect(naglowkiPliku({ mime: 'application/pdf', nazwa: 'Poradnik.pdf', rozmiar: 21 })).toEqual({
      'Content-Type': 'application/pdf',
      'Content-Length': '21',
      'Accept-Ranges': 'none',
      'Content-Disposition': `attachment; filename="Poradnik.pdf"; filename*=UTF-8''Poradnik.pdf`,
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "sandbox; default-src 'none'",
    })
  })

  it('Content-Type tylko w poprawnym kształcie', () => {
    expect(bezpiecznyTyp('application/pdf')).toBe('application/pdf')
    expect(bezpiecznyTyp('application/epub+zip')).toBe('application/epub+zip')
    expect(bezpiecznyTyp('text/html\r\nX-Evil: 1')).toBe('application/octet-stream')
    expect(bezpiecznyTyp(null)).toBe('application/octet-stream')
  })
})
