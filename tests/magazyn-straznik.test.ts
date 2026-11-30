// Strażnik kodu: klucz `Stock` to (productId, warehouseId). Kod zakłada dziś jeden magazyn firmy (DEFAULT_WAREHOUSE),
// więc każde zapytanie o `Stock` podaje magazyn jawnie. Zapytanie po samym productId z mapą po productId przy drugim
// magazynie brałoby przypadkowy wiersz i liczyło stan kanału albo rezerwacji z cudzego magazynu.
// Świadome zapytanie po wszystkich magazynach (wiersz po wierszu, zapis po kluczu złożonym) dostaje w tej samej albo
// jednej z dwóch poprzednich linii komentarz `wszystkie magazyny:` z uzasadnieniem. Bez bazy.
import { readdirSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

const ROOT = path.resolve(__dirname, '..')

/** metody Prismy, które nie idą po kluczu złożonym (findUnique/update/upsert wymagają productId_warehouseId) */
const PRISMA_CALL = /\.stock\.(findMany|findFirst|findFirstOrThrow|count|aggregate|groupBy|updateMany|deleteMany)\(/g
const MARKER = 'wszystkie magazyny:'

function pliki(): string[] {
  const files: string[] = []
  const walk = (dir: string) => {
    for (const f of readdirSync(dir)) {
      const p = path.join(dir, f)
      if (statSync(p).isDirectory()) walk(p)
      else if (/\.(ts|tsx)$/.test(f) && !/\.test\.tsx?$/.test(f)) files.push(path.relative(ROOT, p).replace(/\\/g, '/'))
    }
  }
  for (const d of ['lib', 'app', 'worker']) {
    try {
      if (statSync(path.join(ROOT, d)).isDirectory()) walk(path.join(ROOT, d))
    } catch {
      // katalogu nie ma w tej wersji repo
    }
  }
  return files
}

/** Treść argumentów wywołania od nawiasu otwierającego do domykającego. */
function argumenty(src: string, open: number): string {
  let depth = 0
  for (let i = open; i < src.length; i++) {
    if (src[i] === '(') depth++
    else if (src[i] === ')' && --depth === 0) return src.slice(open, i + 1)
  }
  return src.slice(open)
}

const lineOf = (src: string, i: number) => src.slice(0, i).split('\n').length

function oznaczone(src: string, i: number): boolean {
  const lines = src.split('\n')
  const n = lineOf(src, i)
  return [lines[n - 1], lines[n - 2], lines[n - 3]].some((l) => l?.includes(MARKER))
}

/** Zapytania o `Stock` bez magazynu: Prisma poza kluczem złożonym i surowy SQL z tabelą `Stock`. */
function naruszenia(file: string, src: string): string[] {
  const out: string[] = []
  for (const m of src.matchAll(PRISMA_CALL)) {
    const args = argumenty(src, m.index! + m[0].length - 1)
    if (!args.includes('warehouseId') && !oznaczone(src, m.index!)) out.push(`${file}:${lineOf(src, m.index!)} stock.${m[1]}`)
  }
  for (const m of src.matchAll(/"Stock"/g)) {
    // szablon SQL, w którym stoi tabela: od poprzedniego do następnego grawisu
    const start = src.lastIndexOf('`', m.index!)
    const end = src.indexOf('`', m.index! + 1)
    const sql = src.slice(start, end < 0 ? undefined : end)
    if (!sql.includes('warehouseId') && !oznaczone(src, m.index!)) out.push(`${file}:${lineOf(src, m.index!)} SQL "Stock"`)
  }
  return out
}

describe('strażnik kodu: zapytania o Stock podają magazyn', () => {
  it('wzorzec łapie zapytanie po samym productId i przepuszcza jawny magazyn albo oznaczone wszystkie magazyny', () => {
    expect(naruszenia('x.ts', 'await tx.stock.findMany({ where: { productId: { in: ids } } })')).toHaveLength(1)
    expect(naruszenia('x.ts', 'await db.stock.findFirst({ where: { productId }, select: { physical: true } })')).toHaveLength(1)
    expect(naruszenia('x.ts', 'await tx.$queryRaw`SELECT 1 FROM "Stock" st WHERE st.physical > 0`')).toHaveLength(1)
    expect(naruszenia('x.ts', 'await tx.stock.findMany({ where: { productId: { in: ids }, warehouseId: DEFAULT_WAREHOUSE } })')).toEqual([])
    expect(naruszenia('x.ts', 'await tx.stock.findUnique({ where: { productId_warehouseId: { productId, warehouseId } } })')).toEqual([])
    expect(naruszenia('x.ts', '// wszystkie magazyny: suma\nawait db.stock.groupBy({ by: [\'productId\'], _sum: { physical: true } })')).toEqual([])
  })

  it('kod aplikacji nie pyta o Stock bez magazynu', () => {
    const found = pliki().flatMap((f) => naruszenia(f, readFileSync(path.join(ROOT, f), 'utf8')))
    expect(found).toEqual([])
  })
})
