import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { sprawdzOpcje } from './opcje'

const OPIS = { pomoc: 'Użycie: x [--firma <slug>] [--zapisz]', opcje: ['--firma', '--zapisz'] }

describe('sprawdzOpcje', () => {
  it('-h, --help i --pomoc dają pomoc, także obok innych opcji i przed nieznaną', () => {
    for (const argv of [['--help'], ['-h'], ['--pomoc'], ['--firma', 'a', '--help'], ['--nieznana', '-h']])
      expect(sprawdzOpcje(argv, OPIS)).toEqual({ kod: 'pomoc', tekst: OPIS.pomoc })
  })

  it('nieznana opcja = błąd z nazwą i pomocą; forma --opcja=wartość też (polecenia jej nie rozumieją)', () => {
    const w = sprawdzOpcje(['--firma', 'a', '--zapisuj'], OPIS)
    expect(w.kod).toBe('blad')
    expect(w.kod === 'blad' && w.tekst).toContain('Nieznana opcja: --zapisuj')
    expect(sprawdzOpcje(['--firma=a'], OPIS).kod).toBe('blad')
    expect(sprawdzOpcje(['-x'], OPIS).kod).toBe('blad')
  })

  it('znane opcje, podpolecenia, wartości (także ujemne liczby) i separator -- przechodzą', () => {
    expect(sprawdzOpcje([], OPIS)).toEqual({ kod: 'dalej' })
    expect(sprawdzOpcje(['lista', '--firma', 'moja-firma', '--zapisz', '--'], OPIS)).toEqual({ kod: 'dalej' })
    expect(sprawdzOpcje(['--firma', '-5'], OPIS)).toEqual({ kod: 'dalej' })
  })
})

// Polecenia `kompletor …` (docker/kompletor-cli.sh): każde zaczyna `main()` od bramki opcji, zanim cokolwiek połączy się
// z bazą albo źródłem, a lista opcji bramki obejmuje każdą opcję, którą polecenie czyta.
const ROOT = path.resolve(__dirname, '..', '..')
const POLECENIA = ['org', 'sekret', 'uzytkownik', 'cien', 'import-katalogu', 'przelicz-zamowienia', 'uzupelnij-walute', 'uzupelnij-opcje-pozycji', 'klienci']

describe('polecenia kompletor: bramka opcji', () => {
  it('lista poleceń zgodna z docker/kompletor-cli.sh', () => {
    const cli = readFileSync(path.join(ROOT, 'docker', 'kompletor-cli.sh'), 'utf8')
    const m = /\n\s*([a-z|-]+)\) shift ;;/.exec(cli)
    expect(m?.[1]?.split('|').sort()).toEqual([...POLECENIA].sort())
  })

  it.each(POLECENIA)('%s: bramka pierwszą instrukcją main() i zna wszystkie czytane opcje', (nazwa) => {
    const src = readFileSync(path.join(ROOT, 'scripts', `${nazwa}.ts`), 'utf8')
    const m = /\nasync function main\(\)[^{]*\{\n\s*bramkaOpcji\(\{ pomoc: POMOC, opcje: \[([^\]]*)\] \}\)\n/.exec(src)
    expect(m, 'bramkaOpcji na początku main()').not.toBeNull()
    const znane = new Set([...(m?.[1] ?? '').matchAll(/'(--[^']+)'/g)].map((x) => x[1]))
    const czytane = new Set([...src.matchAll(/'(--[a-z0-9][a-z0-9-]*)'/g)].map((x) => x[1]))
    expect([...czytane].filter((o) => !znane.has(o))).toEqual([])
  })
})
