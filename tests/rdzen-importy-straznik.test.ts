// Strażnik kodu, wzorem tests/archiwum-straznik.test.ts: rdzeń (lib/rdzen/*) nie importuje niczego spoza siebie
// i spoza paczek npm. Wyjątkiem są krawędzie z listy ALLOWED, które istnieją dziś (plik -> moduł docelowy); lista
// ma się tylko kurczyć: nowa krawędź na zewnątrz łamie test, więc albo zostaw rdzeń niezależny (zależność
// przekaż parametrem), albo świadomie dopisz wpis. Import typu (`import type`) liczy się jak każdy inny.
// Wyjątek: lib/db to liść infrastruktury (importuje tylko paczki npm), więc import z niego nie liczy się do listy.
// Wpisu, którego kodu już nie ma, test nie wymaga usuwać. Bez bazy.
import { readdirSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import ts from 'typescript'
import { describe, expect, it } from 'vitest'

const ROOT = path.resolve(__dirname, '..')

/** Dzisiejsze importy z lib/rdzen poza lib/rdzen: `plik -> moduł docelowy` (bez rozszerzenia), posortowane. */
const ALLOWED = [
  'lib/rdzen/brakuje.ts -> lib/adaptery/domyslne',
  'lib/rdzen/kolejka-wfirmy.ts -> lib/ceny/odswiezanie',
  'lib/rdzen/kolejka-wfirmy.ts -> lib/dokumenty/ustawienia',
  'lib/rdzen/kolejka-wfirmy.ts -> lib/import/normalizacja',
  'lib/rdzen/kolejka-wfirmy.ts -> lib/zamowienia/ponowna-wysylka-widok',
  'lib/rdzen/propagacja.ts -> lib/adaptery/kontrakt',
  'lib/rdzen/przedsprzedaz-split.ts -> lib/dokumenty/pozycje',
  'lib/rdzen/przedsprzedaz-split.ts -> lib/dokumenty/ustawienia',
  'lib/rdzen/przedsprzedaz-split.ts -> lib/ksef/szkice',
  'lib/rdzen/przejscia.ts -> lib/dokumenty/ustawienia',
  'lib/rdzen/przejscia.ts -> lib/koszyki/zwolnienie',
  'lib/rdzen/przewoznicy.ts -> lib/adaptery',
  'lib/rdzen/rozchod.ts -> lib/cyfrowe/dostarczenia',
  'lib/rdzen/rozchod.ts -> lib/dokumenty/ustawienia',
  'lib/rdzen/rozchod.ts -> lib/koszyki/zwolnienie',
  'lib/rdzen/rozchod.ts -> lib/platnosci-online/anulowanie',
  'lib/rdzen/sciezka.ts -> lib/panel/format',
  'lib/rdzen/waluta.ts -> lib/dokumenty/ustawienia',
  'lib/rdzen/wplata-klienta.ts -> lib/panel/format',
  'lib/rdzen/wz-wydanie.ts -> lib/dokumenty/kontrakt',
  'lib/rdzen/wz-wydanie.ts -> lib/dokumenty/ustawienia',
  'lib/rdzen/zamowienia.ts -> lib/cyfrowe/dostarczenia',
  'lib/rdzen/zamowienia.ts -> lib/klienci/kolejka',
  'lib/rdzen/zamowienia.ts -> lib/klienci/usuniete',
  'lib/rdzen/zamowienia.ts -> lib/koszyki/zwolnienie',
  'lib/rdzen/zamowienia.ts -> lib/platnosci-online/anulowanie',
  'lib/rdzen/zwroty.ts -> lib/wysylka/reguly-drogi',
]

const INFRA = new Set(['lib/db']) // liść: tylko paczki npm, bez importów z repo

function pliki(): string[] {
  const files: string[] = []
  const walk = (dir: string) => {
    for (const f of readdirSync(dir)) {
      const p = path.join(dir, f)
      if (statSync(p).isDirectory()) walk(p)
      else if (/\.(tsx?|mts)$/.test(f) && !/\.test\.(tsx?|mts)$/.test(f)) files.push(path.relative(ROOT, p).replace(/\\/g, '/'))
    }
  }
  walk(path.join(ROOT, 'lib/rdzen'))
  return files
}

/** Cel importu jako znormalizowana ścieżka od korzenia repo bez rozszerzenia; `null` dla paczek npm i `node:`. */
function cel(plik: string, spec: string): string | null {
  const t = spec.startsWith('@/') ? spec.slice(2) : spec.startsWith('.') ? path.posix.join(path.posix.dirname(plik), spec) : null
  return t && path.posix.normalize(t).replace(/\.(js|ts|tsx)$/, '')
}

/** Cele importów z repo w danym źródle: statyczne, `export ... from`, `import 'x'`, typów i dynamiczne; bez komentarzy. */
function importyZRepo(plik: string, zrodlo: string): string[] {
  return ts
    .preProcessFile(zrodlo, true, true)
    .importedFiles.map((i) => cel(plik, i.fileName))
    .filter((t): t is string => t !== null)
}

const naZewnatrz = (t: string): boolean => t !== 'lib/rdzen' && !t.startsWith('lib/rdzen/') && !INFRA.has(t)

function krawedzieNaZewnatrz(): string[] {
  const out = new Set<string>()
  for (const f of pliki()) {
    for (const t of importyZRepo(f, readFileSync(path.join(ROOT, f), 'utf8'))) if (naZewnatrz(t)) out.add(`${f} -> ${t}`)
  }
  return [...out].sort()
}

describe('strażnik kodu: rdzeń (lib/rdzen) nie importuje nowych modułów spoza siebie', () => {
  it('skaner: względne i `@/`, typy, wielolinijkowe, efekt uboczny, dynamiczne; komentarze pomija', () => {
    const f = 'lib/rdzen/a.ts'
    const zrodlo = [
      "export * from '../x'",
      "import type { T } from '../y'",
      'import {',
      '  a,',
      '  b,',
      "} from './b.js'",
      "import '../z'",
      "const d = await import('@/lib/db')",
      "// import { c } from '../komentarz'",
      "/* import { c } from '../blok' */",
      "import { p } from '@/lib/rdzen/../panel/format'",
      "import { n } from 'node:path'",
      "import zod from 'zod'",
    ].join('\n')
    expect(importyZRepo(f, zrodlo)).toEqual(['lib/x', 'lib/y', 'lib/rdzen/b', 'lib/z', 'lib/db', 'lib/panel/format'])
    expect(naZewnatrz('lib/panel/format')).toBe(true)
    expect(naZewnatrz('lib/rdzen/b')).toBe(false)
  })

  it('skan widzi kod (kontrola: lib/rdzen/zamowienia.ts jest na liście plików)', () => {
    expect(pliki()).toContain('lib/rdzen/zamowienia.ts')
  })

  it('lib/db.ts nadal jest liściem: żadnego importu z repo', () => {
    expect(importyZRepo('lib/db.ts', readFileSync(path.join(ROOT, 'lib/db.ts'), 'utf8'))).toEqual([])
  })

  it('lista ALLOWED jest posortowana i bez duplikatów', () => {
    expect(ALLOWED).toEqual([...new Set(ALLOWED)].sort())
  })

  it('rdzeń importuje na zewnątrz tylko to, co jest na liście ALLOWED', () => {
    const krawedzie = krawedzieNaZewnatrz()
    const nowe = krawedzie.filter((e) => !ALLOWED.includes(e))
    expect(
      nowe,
      [
        'Nowy import z lib/rdzen poza lib/rdzen. Zostaw rdzeń niezależny (np. przekaż zależność parametrem) albo świadomie',
        'dopisz krawędź do ALLOWED. Aktualna pełna lista do wklejenia:',
        ...krawedzie.map((e) => `  '${e}',`),
      ].join('\n'),
    ).toEqual([])
  })
})
