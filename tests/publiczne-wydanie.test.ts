// Strażnik publicznego wydania: do kodu produkcyjnego nie wraca nic specyficznego dla jednej firmy.
// Konfiguracja konkretnej firmy żyje w presecie i w tabeli nadpisań ofert w prywatnej nakładce (prywatne/presety,
// prywatne/nadpisania-ofert; poza repo i obrazem), obie opcjonalne; w repo tylko przykład. Migracje są
// historią i ich się nie zmienia. Mechanizm, wzorce ogólne i jawna lista wyjątków: tests/straznik-nazw.ts; wzorce
// konkretnej firmy: jej nakładka prywatne/straznik-nazw.json. Testy są w zakresie strażnika, wielkość liter bez znaczenia.
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  NAKLADKA,
  PLIKI_POZA_STRAZNIKIEM,
  PLIKI_Z_PRZYKLADAMI_WZORCOW,
  WLACZ_WZORCE_PRZED_PUBLIKACJA,
  WZORCE_PRZED_PUBLIKACJA,
  ZAKAZANE,
  pozaZakresem,
  slady,
  sladyRepo,
  wczytajNakladke,
  wzorceAktywne,
} from './straznik-nazw'

const ROOT = path.resolve(__dirname, '..')

/** Pliki śledzone w repo (to, co trafia do publicznego wydania; lokalne notatki w klonie nie), istniejące na dysku. */
const plikiRepo = (): string[] =>
  execFileSync('git', ['ls-files', '--cached', '-z'], { cwd: ROOT, encoding: 'utf8' })
    .split('\0')
    .filter((f) => f && existsSync(path.join(ROOT, f)) && statSync(path.join(ROOT, f)).isFile())

/** Treść pliku czytana z dysku raz na przebieg (dwa testy przechodzą przez te same pliki repo). */
const tresci = new Map<string, string>()
const czytaj = (f: string): string => {
  let t = tresci.get(f)
  if (t === undefined) {
    t = readFileSync(path.join(ROOT, f), 'utf8')
    tresci.set(f, t)
  }
  return t
}

/**
 * Skan wszystkich plików repo to odczyt z dysku (osobno ok. 1 s). Obok testów integracyjnych i innych przebiegów
 * na tym samym dysku potrafi przekroczyć domyślne 5 s vitest; jawny limit chroni przed zawieszeniem, nie mierzy szybkości.
 */
const LIMIT_SKANU_REPO_MS = 60_000

describe('strażnik publicznego wydania', () => {
  const pliki = plikiRepo().filter((f) => !pozaZakresem(f))

  it('w kodzie, testach i dokumentacji nie ma śladów firmy (z nakładką), notatek ani identyfikatorów zadań', () => {
    expect(pliki.filter((f) => !PLIKI_POZA_STRAZNIKIEM.has(f)).length).toBeGreaterThan(500)
    expect(pliki.some((f) => f.startsWith('tests/'))).toBe(true)
    expect(sladyRepo(pliki, czytaj)).toEqual([])
  }, LIMIT_SKANU_REPO_MS)

  it('wyjątki strażnika istnieją (lista nie gnije po przeniesieniu pliku)', () => {
    for (const f of PLIKI_POZA_STRAZNIKIEM) expect(existsSync(path.join(ROOT, f)), f).toBe(true)
    for (const f of PLIKI_Z_PRZYKLADAMI_WZORCOW) expect(PLIKI_POZA_STRAZNIKIEM.has(f), f).toBe(true)
  })

  it('wzorce ogólne łapią notatki i ścieżki profilu, bez fałszywych trafień', () => {
    const kat = (tresc: string) => slady('lib/x.ts', tresc, wzorceAktywne(true, null), null).map((s) => s.split(': ')[1])
    expect(kat('plan: Materialy/a-1/plan.md')).toContain('katalog notatek')
    expect(kat('zob. materiały/notatka.md')).toContain('katalog notatek')
    expect(kat('C:\\Users\\jan\\repo')).toContain('ścieżka profilu użytkownika')
    expect(kat('C:\\Kompletor\\agent-druku; D:\\ścieżka\\plik.json; C:\\Program Files\\x')).toEqual([])
  })

  it('mechanizm nakładki na danych fikcyjnych: wzorce, wielkość liter, dozwolone fragmenty, właściciel praw', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'straznik-'))
    const plik = path.join(dir, 'straznik-nazw.json')
    await writeFile(
      plik,
      JSON.stringify({
        nazwyFirmWTresci: { wzorzec: 'pszczel|miodek', flagi: 'i' },
        zakazane: [
          { kategoria: 'nazwa sklepu', wzorzec: 'pszczeladolina|pszczela dolina', flagi: 'gi' },
          { kategoria: 'osoba z zespołu', wzorzec: '(?<![a-z])zbyszk\\w*', flagi: 'i' },
          { kategoria: 'identyfikator konta', wzorzec: '(?<!\\d)7654321(?!\\d)' },
        ],
        dozwolone: [{ wzorzec: 'PSZCZELA_DOLINA_V1' }],
        wlasciciel: { wzorzec: 'Pszczela Dolina Sp\\. z o\\.o\\.', pliki: ['LICENSE'] },
      }),
    )
    const n = wczytajNakladke(plik)!
    expect(n.dozwolone[0]!.flags).toContain('g')
    expect(n.zakazane[0]![1].flags).not.toContain('g')
    const kat = (tresc: string, f = 'lib/x.ts') => slady(f, tresc, wzorceAktywne(true, n), n).map((s) => s.split(': ')[1])
    expect(kat('PSZCZELADOLINA.pl')).toContain('nazwa sklepu')
    // bez flagi g ten sam wzorzec łapie w kolejnych liniach (test() bez stanu lastIndex)
    expect(slady('lib/x.ts', 'pszczela dolina\npszczela dolina', n.zakazane, n)).toHaveLength(2)
    expect(kat('(decyzja Zbyszka 05.11)')).toContain('osoba z zespołu')
    expect(kat('konto 7654321')).toContain('identyfikator konta')
    expect(kat('konto 76543210; klucz PSZCZELA_DOLINA_V1')).toEqual([])
    expect(kat('prawa autorskie: Pszczela Dolina Sp. z o.o.', 'LICENSE')).toEqual([])
    expect(kat('prawa autorskie: Pszczela Dolina Sp. z o.o.')).toContain('nazwa sklepu')
    expect('Miodek lipowy').toMatch(n.nazwyFirmWTresci)
    // pliki z przykładami wzorców ogólnych sprawdza się samymi wzorcami firmy
    const tresc: Record<string, string> = { 'tests/straznik-nazw.ts': 'grok; Materialy/; zbyszka', 'lib/a.ts': 'grok' }
    expect(sladyRepo(Object.keys(tresc), (f) => tresc[f]!, { nakladka: n })).toEqual(['tests/straznik-nazw.ts:1: osoba z zespołu', 'lib/a.ts:1: nazwa modelu'])
    expect(sladyRepo(Object.keys(tresc), (f) => tresc[f]!, { nakladka: null })).toEqual(['lib/a.ts:1: nazwa modelu'])
    // brak pliku = strażnik firmy pominięty; plik zepsuty = błąd, nigdy cichy strażnik bez wzorców
    expect(wczytajNakladke(path.join(dir, 'nie-ma.json'))).toBeNull()
    await writeFile(plik, '{ "zakazane": ')
    expect(() => wczytajNakladke(plik)).toThrow(/zły JSON/)
    await writeFile(plik, JSON.stringify({ zakazane: [] }))
    expect(() => wczytajNakladke(plik)).toThrow(/brak listy zakazane/)
    await writeFile(plik, JSON.stringify({ nazwyFirmWTresci: { wzorzec: 'x' }, zakazane: [{ wzorzec: 'x' }] }))
    expect(() => wczytajNakladke(plik)).toThrow(/bez kategorii/)
  })

  // Lista firmy leży w prywatnej nakładce (prywatne/straznik-nazw.json, w CI z sekretu): bez niej ten blok pomija
  // się jawnie, a skan repo działa na samych wzorcach ogólnych.
  describe.skipIf(!NAKLADKA)('wzorce firmy z prywatnej nakładki', () => {
    it('łapią przykłady z nakładki i przepuszczają jej dozwolone fragmenty', () => {
      const n = NAKLADKA!
      expect(n.przyklady.lapie.length).toBeGreaterThan(0)
      n.przyklady.lapie.forEach((p, i) => {
        expect(slady(p.plik ?? 'lib/x.ts', p.tekst).map((s) => s.split(': ')[1]), `łapie[${i}]`).toContain(p.kategoria)
      })
      n.przyklady.przepuszcza.forEach((p, i) => {
        expect(slady(p.plik ?? 'lib/x.ts', p.tekst), `przepuszcza[${i}]`).toEqual([])
      })
    })
  })

  it('wzorce sprzed publikacji (identyfikatory zadań, nazwy modeli) są włączone i działają', () => {
    // Włączone po codemodzie identyfikatorów (WLACZ_WZORCE_PRZED_PUBLIKACJA w tests/straznik-nazw.ts).
    expect(WLACZ_WZORCE_PRZED_PUBLIKACJA).toBe(true)
    expect(wzorceAktywne()).toEqual([...ZAKAZANE, ...WZORCE_PRZED_PUBLIKACJA])
    const kat = (tresc: string) => slady('lib/x.ts', tresc).map((s) => s.split(': ')[1])
    expect(kat('// LOG-A-154: poprawka')).toContain('identyfikator zadania')
    expect(kat('// log-k-018')).toContain('identyfikator zadania')
    expect(kat('po przeglądzie Fable')).toContain('nazwa modelu')
    expect(kat('recenzja: Grok, potem Opus')).toContain('nazwa modelu')
    expect(kat('Claude Code — Anna; BLOG-A-1x; opusy')).toEqual([])
    // modele dostawcy AI do wyboru w panelu to funkcja produktu, nie ślad przeglądu
    expect(kat("{ id: 'claude-opus-5-5', etykieta: 'Claude Opus 5.5 (najlepsze teksty)' }")).toEqual([])
    expect(kat("model: 'claude-sonnet-5-5'")).toEqual([])
    expect(kat('przegląd: Claude Opus')).toContain('nazwa modelu')
  })

  it('kod produkcyjny nie importuje z seed/ (presety czyta się z pliku w czasie działania)', () => {
    const IMPORT_SEED = /(?:from\s+|import\s*\(\s*|require\(\s*)['"](?:@\/seed\/|(?:\.\.?\/)+seed\/)/
    const kod = pliki.filter((f) => /\.(ts|tsx|mts|cts|js|mjs|cjs)$/.test(f) && !f.startsWith('tests/') && !/\.test\.tsx?$/.test(f))
    expect(kod.filter((f) => IMPORT_SEED.test(czytaj(f)))).toEqual([])
    expect(IMPORT_SEED.test("import { X } from '../seed/firma'")).toBe(true)
    expect(IMPORT_SEED.test("import x from '@/seed/presety/firma.json'")).toBe(true)
    expect(IMPORT_SEED.test("const p = path.join(cwd, 'seed', 'presety')")).toBe(false)
  }, LIMIT_SKANU_REPO_MS)

  it('kod i testy budują się bez presetu firmy: przykładowy preset jest w repo', () => {
    expect(existsSync(path.join(ROOT, 'seed', 'presety', 'przyklad.json'))).toBe(true)
    expect(existsSync(path.join(ROOT, 'dane', 'nadpisania-ofert', '.gitkeep'))).toBe(true)
  })

  it('presety i nadpisania firm są poza repo i obrazem (prywatna nakładka prywatne/, montowana)', () => {
    const sledzone = execFileSync('git', ['ls-files', '--cached', '-z', '--', 'seed', 'dane', 'prywatne'], { cwd: ROOT, encoding: 'utf8' }).split('\0').filter(Boolean)
    expect(sledzone.sort()).toEqual(['dane/nadpisania-ofert/.gitkeep', 'seed/presety/przyklad.json'])
    const linie = (f: string) => readFileSync(path.join(ROOT, f), 'utf8').split(/\r?\n/).map((l) => l.trim())
    expect(linie('.gitignore')).toContain('/prywatne/')
    const di = linie('.dockerignore')
    for (const l of ['prywatne', 'seed/presety/*', '!seed/presety/przyklad.json', 'dane/nadpisania-ofert/*', '!dane/nadpisania-ofert/.gitkeep']) expect(di).toContain(l)
    // Dockerfile kopiuje do obrazu tylko katalogi (filtrowane przez .dockerignore), nigdy pliku konkretnej firmy
    expect(linie('Dockerfile').filter((l) => l.startsWith('COPY') && /prywatne|presety\/|nadpisania-ofert\/|\.csv\b/i.test(l))).toEqual([])
  })
})
