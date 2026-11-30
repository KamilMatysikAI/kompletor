// Nagłówek Cache-Control z next.config.ts nadpisuje nagłówek ustawiony przez trasę. Trasa, która sama ustawia
// `max-age`, musi być wyłączona z reguły `no-store`, inaczej przeglądarka pobiera plik przy każdym wyświetleniu.
import { readdirSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { BEZ_PAMIECI_PODRECZNEJ } from '../next.config'

const ROOT = path.resolve(__dirname, '..')

function trasy(dir: string, out: string[] = []): string[] {
  for (const n of readdirSync(dir)) {
    const p = path.join(dir, n)
    if (statSync(p).isDirectory()) trasy(p, out)
    else if (n === 'route.ts') out.push(p)
  }
  return out
}

/** `app/api/produkty/zdjecia/[id]/route.ts` → `/api/produkty/zdjecia/x` */
function adres(plik: string): string {
  const rel = path.relative(path.join(ROOT, 'app'), path.dirname(plik)).split(path.sep)
  return '/' + rel.filter((s) => !/^\(.*\)$/.test(s)).map((s) => (s.startsWith('[') ? 'x' : s)).join('/')
}

// składnia `source` w next.config: negatywne wyprzedzenie zakotwiczone na początku ścieżki
const regula = new RegExp('^' + BEZ_PAMIECI_PODRECZNEJ + '$')

describe('pamięć podręczna tras', () => {
  it('trasa z własnym max-age nie dostaje no-store z konfiguracji', () => {
    const zWlasna = trasy(path.join(ROOT, 'app')).filter((p) => /max-age=[1-9]/.test(readFileSync(p, 'utf8')))
    expect(zWlasna.map(adres).sort()).toEqual(['/api/firma/logo', '/api/produkty/zdjecia/x'])
    for (const p of zWlasna) expect(regula.test(adres(p)), adres(p)).toBe(false)
  })

  it('pozostałe ścieżki dalej dostają no-store', () => {
    for (const a of ['/', '/zamowienia', '/api/health', '/api/v1/zamowienia', '/api/produkty/ceny/eksport', '/logowanie']) expect(regula.test(a), a).toBe(true)
    for (const a of ['/_next/static/chunks/a.js', '/_next/image']) expect(regula.test(a), a).toBe(false)
  })
})
