// Strażnik zapisu `Organization.settings`. Ustawienia firmy to jeden JSON z sekcjami wielu modułów, a zapis podmienia
// go w całości, więc „przeczytaj, zmień, zapisz” bez blokady wiersza gubi równoległą zmianę innej sekcji. Zapis idzie
// przez `zmienUstawieniaFirmy` (lib/firma/zmiana-ustawien.ts) albo, w starszych miejscach, w transakcji po
// `SELECT … FOR UPDATE` na wierszu firmy. Strażnik jest zgrubny: wymaga takiej blokady wyżej w tym samym pliku.
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

const ROOT = path.resolve(__dirname, '..')
const POMOCNIK = 'lib/firma/zmiana-ustawien.ts'

const pliki = (): string[] =>
  execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard', '-z', '--', 'lib', 'app', 'worker', 'scripts'], { cwd: ROOT, encoding: 'utf8' })
    .split('\0')
    .filter((f) => /\.tsx?$/.test(f) && !/\.test\.tsx?$/.test(f) && f !== POMOCNIK)

/** Zapisy ustawień firmy bez blokady: `organization.update/updateMany/upsert` z `settings` w 3 liniach od wywołania. */
function zapisyBezBlokady(plik: string, tekst: string): string[] {
  const linie = tekst.split('\n')
  const zle: string[] = []
  linie.forEach((l, i) => {
    if (!/\.organization\.(update|updateMany|upsert)\(/.test(l)) return
    if (!/\bsettings\b/.test(linie.slice(i, i + 3).join('\n'))) return
    const wyzej = linie.slice(0, i).join('\n')
    if (!/FROM "Organization"[^\n]*FOR UPDATE/.test(wyzej)) zle.push(`${plik}:${i + 1}`)
  })
  return zle
}

describe('zapis ustawień firmy', () => {
  it('wykrywa zapis bez blokady i przepuszcza zapis po FOR UPDATE', () => {
    expect(zapisyBezBlokady('x.ts', 'const o = await db.organization.findFirst()\nawait db.organization.update({ where: { id }, data: { settings: s } })')).toEqual(['x.ts:2'])
    const zBlokada = 'const r = await tx.$queryRaw`SELECT settings FROM "Organization" WHERE id = ${id} FOR UPDATE`\nawait tx.organization.update({ where: { id }, data: { settings: s } })'
    expect(zapisyBezBlokady('x.ts', zBlokada)).toEqual([])
    expect(zapisyBezBlokady('x.ts', 'await tx.organization.update({ where: { id }, data: { active: false } })')).toEqual([])
  })

  it('w kodzie nie ma zapisu `settings` bez blokady wiersza firmy (użyj zmienUstawieniaFirmy)', () => {
    const zle = pliki().flatMap((f) => {
      let tresc: string
      try {
        tresc = readFileSync(path.join(ROOT, f), 'utf8')
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code === 'ENOENT') return []
        throw e
      }
      return zapisyBezBlokady(f, tresc)
    })
    expect(zle).toEqual([])
  })
})
