// Audyt zależności produkcyjnych w CI: `npm audit --omit=dev` w podanych katalogach (każdy z własnym
// package-lock.json), próg „high” (wysokie i krytyczne). Zgłoszenie bez wyjątku albo wyjątek po terminie przeglądu
// = kod 1. Wyjątki są jawne, w pliku w repo (scripts/ci/audyt-zaleznosci-wyjatki.json): identyfikator zgłoszenia,
// pakiet, powód i data przeglądu nie starsza niż MAKS_DNI_PRZEGLADU, żeby znany problem bez poprawki nie wyłączył
// audytu na stałe, a każde nowe zgłoszenie czerwieniło CI od razu.
// Użycie: node scripts/ci/audyt-zaleznosci.mts [katalog ...]   (domyślnie „.”; Node >= 22.18 czyta TypeScript)
// Kody wyjścia: 0 = czysto albo tylko zgłoszenia z ważnym wyjątkiem; 1 = nowe zgłoszenie albo wyjątek po terminie;
// 2 = błąd audytu (brak sieci, brak package-lock.json) albo zły plik wyjątków.
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const TEN_PLIK = fileURLToPath(import.meta.url)

export const MAKS_DNI_PRZEGLADU = 30
const WAGI_BLOKUJACE = new Set(['high', 'critical'])

export type Zgloszenie = { id: string; pakiet: string; waga: string; tytul: string }
export type Wyjatek = { zgloszenie: string; pakiet: string; katalogi?: string[]; powod: string; przeglad: string }
export type Ocena = {
  nowe: Zgloszenie[]
  objete: Zgloszenie[]
  poTerminie: { wyjatek: Wyjatek; dni: number }[]
  nieuzyte: Wyjatek[]
}

/** Identyfikator zgłoszenia z adresu porady (GHSA-…), a bez adresu numer porady npm. */
const idZgloszenia = (via: { url?: unknown; source?: unknown }): string => {
  const m = typeof via.url === 'string' ? via.url.match(/GHSA-[\w-]+$/i) : null
  return m ? m[0] : `npm-${String(via.source)}`
}

/**
 * Zgłoszenia z wyniku `npm audit --json` (format lockfile v2/v3): tylko porady źródłowe (obiekty w `via`), bez pakietów,
 * które dziedziczą je po zależności; próg wysokie i krytyczne. Jeden wpis na parę zgłoszenie + pakiet.
 */
export function zgloszeniaZAudytu(audyt: unknown): Zgloszenie[] {
  const a = audyt as { error?: { summary?: string }; vulnerabilities?: Record<string, { via?: unknown[] }> }
  if (!a || typeof a !== 'object') throw new Error('npm audit: wynik nie jest obiektem JSON')
  if (a.error) throw new Error(`npm audit: ${a.error.summary ?? 'błąd'}`)
  if (!a.vulnerabilities || typeof a.vulnerabilities !== 'object') throw new Error('npm audit: brak pola vulnerabilities')
  const wynik = new Map<string, Zgloszenie>()
  for (const v of Object.values(a.vulnerabilities)) {
    for (const via of v.via ?? []) {
      if (!via || typeof via !== 'object') continue
      const o = via as { name?: string; severity?: string; title?: string; url?: string; source?: number }
      if (!o.severity || !WAGI_BLOKUJACE.has(o.severity)) continue
      const z: Zgloszenie = { id: idZgloszenia(o), pakiet: String(o.name), waga: o.severity, tytul: String(o.title ?? '') }
      wynik.set(`${z.id}|${z.pakiet}`, z)
    }
  }
  return [...wynik.values()].sort((x, y) => `${x.id}${x.pakiet}`.localeCompare(`${y.id}${y.pakiet}`))
}

/** Lista wyjątków z pliku JSON `{ "wyjatki": [...] }`; każdy wpis musi mieć zgłoszenie, pakiet, powód i datę przeglądu. */
export function wczytajWyjatki(tekst: string): Wyjatek[] {
  const j = JSON.parse(tekst) as { wyjatki?: unknown }
  if (!Array.isArray(j.wyjatki)) throw new Error('plik wyjątków: brak listy „wyjatki”')
  return j.wyjatki.map((w: Partial<Wyjatek>, i: number) => {
    for (const pole of ['zgloszenie', 'pakiet', 'powod', 'przeglad'] as const) {
      if (typeof w?.[pole] !== 'string' || !w[pole]!.trim()) throw new Error(`plik wyjątków: wyjatki[${i}] bez pola „${pole}”`)
    }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(w.przeglad!) || Number.isNaN(Date.parse(`${w.przeglad}T00:00:00Z`))) {
      throw new Error(`plik wyjątków: wyjatki[${i}].przeglad „${w.przeglad}” nie jest datą RRRR-MM-DD`)
    }
    if (w.katalogi !== undefined && (!Array.isArray(w.katalogi) || w.katalogi.some((k) => typeof k !== 'string'))) {
      throw new Error(`plik wyjątków: wyjatki[${i}].katalogi musi być listą katalogów`)
    }
    return w as Wyjatek
  })
}

/** Pełne dni od daty przeglądu (RRRR-MM-DD, UTC) do `dzis`. */
export const dniOdPrzegladu = (przeglad: string, dzis: Date): number =>
  Math.floor((Date.UTC(dzis.getUTCFullYear(), dzis.getUTCMonth(), dzis.getUTCDate()) - Date.parse(`${przeglad}T00:00:00Z`)) / 86_400_000)

/**
 * Ocena jednego katalogu: zgłoszenie z wyjątkiem (ten sam identyfikator i pakiet, katalog na liście albo lista pusta)
 * jest objęte, o ile przegląd wyjątku nie jest starszy niż MAKS_DNI_PRZEGLADU i nie jest z przyszłości; inaczej trafia
 * do „poTerminie”. Wyjątki tego katalogu, do których nic nie pasuje, wracają jako „nieuzyte” (do usunięcia z listy).
 */
export function ocen(zgloszenia: Zgloszenie[], wyjatki: Wyjatek[], katalog: string, dzis: Date): Ocena {
  const dlaKatalogu = wyjatki.filter((w) => !w.katalogi || w.katalogi.includes(katalog))
  const uzyte = new Set<Wyjatek>()
  const ocena: Ocena = { nowe: [], objete: [], poTerminie: [], nieuzyte: [] }
  for (const z of zgloszenia) {
    const w = dlaKatalogu.find((x) => x.zgloszenie.toUpperCase() === z.id.toUpperCase() && x.pakiet === z.pakiet)
    if (!w) {
      ocena.nowe.push(z)
      continue
    }
    uzyte.add(w)
    const dni = dniOdPrzegladu(w.przeglad, dzis)
    if (dni > MAKS_DNI_PRZEGLADU || dni < 0) ocena.poTerminie.push({ wyjatek: w, dni })
    else ocena.objete.push(z)
  }
  ocena.nieuzyte = dlaKatalogu.filter((w) => !uzyte.has(w))
  return ocena
}

const audytKatalogu = (katalog: string): unknown => {
  let wyjscie: string
  try {
    wyjscie = execFileSync('npm', ['audit', '--omit=dev', '--json'], {
      cwd: katalog,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      shell: process.platform === 'win32',
      maxBuffer: 64 * 1024 * 1024,
    })
  } catch (e) {
    // npm audit kończy się kodem != 0, gdy znajdzie podatności; wynik JSON jest wtedy na stdout
    wyjscie = String((e as { stdout?: unknown }).stdout ?? '')
    if (!wyjscie.trim()) throw new Error(`npm audit w ${katalog}: ${(e as Error).message}`)
  }
  return JSON.parse(wyjscie)
}

function main(argv: string[]): number {
  const katalogi = argv.length ? argv : ['.']
  const plikWyjatkow = path.join(path.dirname(TEN_PLIK), 'audyt-zaleznosci-wyjatki.json')
  let wyjatki: Wyjatek[]
  try {
    wyjatki = wczytajWyjatki(readFileSync(plikWyjatkow, 'utf8'))
  } catch (e) {
    console.error(`[audyt] ${(e as Error).message}`)
    return 2
  }
  let kod = 0
  for (const katalog of katalogi) {
    let zgl: Zgloszenie[]
    try {
      zgl = zgloszeniaZAudytu(audytKatalogu(katalog))
    } catch (e) {
      console.error(`[audyt] ${katalog}: ${(e as Error).message}`)
      kod = Math.max(kod, 2)
      continue
    }
    const o = ocen(zgl, wyjatki, katalog, new Date())
    console.log(`[audyt] ${katalog}: zgłoszeń wysokich i krytycznych ${zgl.length}, z ważnym wyjątkiem ${o.objete.length}`)
    for (const z of o.objete) console.log(`  wyjątek: ${z.id} ${z.pakiet} (${z.waga})`)
    for (const z of o.nowe) console.error(`  NOWE: ${z.id} ${z.pakiet} (${z.waga}) ${z.tytul}`)
    for (const { wyjatek: w, dni } of o.poTerminie) {
      console.error(`  WYJĄTEK PO TERMINIE: ${w.zgloszenie} ${w.pakiet}, przegląd ${w.przeglad} (${dni} dni, limit ${MAKS_DNI_PRZEGLADU}): sprawdź poprawkę i zaktualizuj datę albo zależność`)
    }
    for (const w of o.nieuzyte) console.log(`  uwaga: wyjątek ${w.zgloszenie} ${w.pakiet} już nic nie obejmuje, usuń go z listy`)
    if (o.nowe.length || o.poTerminie.length) kod = Math.max(kod, 1)
  }
  return kod
}

if (process.argv[1] && path.resolve(process.argv[1]) === TEN_PLIK) {
  process.exit(main(process.argv.slice(2)))
}
