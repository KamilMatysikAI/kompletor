// Wzorce strażnika publicznego wydania (tests/publiczne-wydanie.test.ts) i testów treści wbudowanych (szablony
// automatów, przykładowy preset, pomoc). W repo jest tylko mechanizm i wzorce ogólne: lista nazw konkretnej firmy
// (sklepy, asortyment, osoby, konta, adresy) leży w jej prywatnej nakładce `prywatne/straznik-nazw.json`, poza repo
// i obrazem, bo plik z listą zdradzałby dokładnie to, czego strażnik pilnuje. Bez nakładki strażnik firmy pomija się
// jawnie (jak testy presetu firmy); w CI prywatnego repo nakładka przychodzi z sekretu i jest wymagana.
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'

type Wzorzec = [kategoria: string, wzorzec: RegExp]

/** Przykład z nakładki: tekst, który wzorce firmy mają złapać (z kategorią) albo przepuścić. */
type Przyklad = { tekst: string; kategoria?: string; plik?: string }

/** Lista jednej firmy wczytana z nakładki. */
export interface NakladkaStraznika {
  plik: string
  /** Słowa, których nie ma być w treściach wbudowanych (szablony automatów, przykłady). */
  nazwyFirmWTresci: RegExp
  /** Ślady firmy: [kategoria, wzorzec], szukane we wszystkich plikach tekstowych repo. */
  zakazane: Wzorzec[]
  /** Fragmenty wycinane przed sprawdzeniem (klucze danych zapisane w bazach, pojęcia techniczne); każdy z flagą g. */
  dozwolone: RegExp[]
  /** Nazwa właściciela praw, dozwolona tylko w plikach projektu (licencja, README, zasady wkładu). */
  wlasciciel: { wzorzec: RegExp; pliki: Set<string> } | null
  przyklady: { lapie: Przyklad[]; przepuszcza: Przyklad[] }
}

/** Ścieżka nakładki: zmienna `KOMPLETOR_STRAZNIK_NAZW_PLIK` (narzędzie wydania), inaczej `prywatne/` w katalogu roboczym. */
export const sciezkaNakladki = (): string =>
  process.env.KOMPLETOR_STRAZNIK_NAZW_PLIK || path.join(process.cwd(), 'prywatne', 'straznik-nazw.json')

const wyrazenie = (pole: string, w: unknown, flagiWymuszone = '', flagiZakazane = ''): RegExp => {
  const o = w as { wzorzec?: unknown; flagi?: unknown }
  if (!o || typeof o.wzorzec !== 'string' || !o.wzorzec || (o.flagi !== undefined && typeof o.flagi !== 'string')) {
    throw new Error(`nakładka strażnika nazw: pole ${pole} wymaga { wzorzec: string, flagi?: string }`)
  }
  const flagi = new Set([...((o.flagi as string | undefined) ?? '')].filter((f) => !flagiZakazane.includes(f)))
  for (const f of flagiWymuszone) flagi.add(f)
  return new RegExp(o.wzorzec, [...flagi].join(''))
}

const przyklady = (pole: string, w: unknown): Przyklad[] => {
  if (w === undefined) return []
  if (!Array.isArray(w) || w.some((p) => !p || typeof p.tekst !== 'string')) {
    throw new Error(`nakładka strażnika nazw: ${pole} wymaga listy { tekst, kategoria?, plik? }`)
  }
  return w as Przyklad[]
}

/**
 * Wczytuje nakładkę z pliku JSON. Brak pliku = null (strażnik firmy się pomija); plik zepsuty = błąd, nigdy cichy
 * strażnik bez wzorców. Wzorce śladów dostają flagę bez `g` (test() bez stanu), dozwolone fragmenty zawsze z `g`.
 */
export function wczytajNakladke(plik: string = sciezkaNakladki()): NakladkaStraznika | null {
  if (!existsSync(plik)) return null
  let j: Record<string, unknown>
  try {
    j = JSON.parse(readFileSync(plik, 'utf8'))
  } catch (e) {
    throw new Error(`nakładka strażnika nazw ${plik}: zły JSON (${(e as Error).message})`)
  }
  if (!Array.isArray(j.zakazane) || j.zakazane.length === 0) throw new Error(`nakładka strażnika nazw ${plik}: brak listy zakazane`)
  const zakazane = j.zakazane.map((w: { kategoria?: unknown }, i: number): Wzorzec => {
    if (typeof w?.kategoria !== 'string' || !w.kategoria) throw new Error(`nakładka strażnika nazw: zakazane[${i}] bez kategorii`)
    return [w.kategoria, wyrazenie(`zakazane[${i}]`, w, '', 'gy')]
  })
  const dozwolone = ((j.dozwolone as unknown[] | undefined) ?? []).map((w, i) => wyrazenie(`dozwolone[${i}]`, w, 'g'))
  const wl = j.wlasciciel as { pliki?: unknown } | undefined
  if (wl !== undefined && (!Array.isArray(wl.pliki) || wl.pliki.some((p) => typeof p !== 'string'))) {
    throw new Error('nakładka strażnika nazw: wlasciciel wymaga listy pliki')
  }
  const pr = (j.przyklady ?? {}) as { lapie?: unknown; przepuszcza?: unknown }
  return {
    plik,
    nazwyFirmWTresci: wyrazenie('nazwyFirmWTresci', j.nazwyFirmWTresci, '', 'gy'),
    zakazane,
    dozwolone,
    wlasciciel: wl ? { wzorzec: wyrazenie('wlasciciel', wl, 'g'), pliki: new Set(wl.pliki as string[]) } : null,
    przyklady: { lapie: przyklady('przyklady.lapie', pr.lapie), przepuszcza: przyklady('przyklady.przepuszcza', pr.przepuszcza) },
  }
}

/** Nakładka bieżącego przebiegu (null = brak pliku, strażnik firmy pominięty). */
export const NAKLADKA: NakladkaStraznika | null = wczytajNakladke()

/** Wyrażenie, które nigdy nie pasuje (zastępuje listę firmy, gdy nakładki nie ma). */
const NIGDY = /(?!)/

/** Słowa firmy, których nie ma być w treściach wbudowanych; bez nakładki nic nie łapie. */
export const NAZWY_FIRM_W_TRESCI: RegExp = NAKLADKA?.nazwyFirmWTresci ?? NIGDY

/** Wzorce ogólne, niezależne od firmy: każde wydanie, z nakładką i bez. */
export const ZAKAZANE_OGOLNE: Wzorzec[] = [
  ['katalog notatek', /materia[lł]y\//i],
  ['ścieżka profilu użytkownika', /(?<![a-z])[a-z]:\\+(?:users|użytkownicy)\\+/i],
]

/** Wszystkie stałe ślady: ogólne i (z nakładką) wzorce firmy. */
export const ZAKAZANE: Wzorzec[] = [...ZAKAZANE_OGOLNE, ...(NAKLADKA?.zakazane ?? [])]

/**
 * Wewnętrzne identyfikatory zadań i nazwy modeli z przeglądów: WŁĄCZONE po codemodzie identyfikatorów (komentarze,
 * tytuły testów i dokumentacja bez nich). Same wzorce sprawdza też test na przykładach.
 */
export const WLACZ_WZORCE_PRZED_PUBLIKACJA = true
export const WZORCE_PRZED_PUBLIKACJA: Wzorzec[] = [
  ['identyfikator zadania', /(?<![a-z])LOG-[AKD]-\d+/i],
  ['nazwa modelu', /(?<![a-z])(?:fable|opus|grok|sonnet|glm|qwen)(?![a-z])/i],
]

/**
 * Dozwolone fragmenty ogólne: identyfikatory i nazwy modeli dostawcy AI do wyboru w panelu (`claude-opus-…`,
 * „Claude Sonnet 5.5”) to funkcja produktu (lib/ai.ts), nie ślad przeglądu kodu. Fragmenty dozwolone z powodu
 * danych konkretnej firmy (klucze zapisane w jej bazie, stare parametry adresu) są w nakładce, przy jej wzorcach.
 */
export const DOZWOLONE_FRAGMENTY: RegExp[] = [/\bclaude-(?:opus|sonnet)-\d[\w.-]*/g, /\bClaude (?:Opus|Sonnet) \d+(?:\.\d+)?/g]

/**
 * Pliki pominięte w całości (jawna lista, każdy z powodem):
 * - definicja wzorców i jej test: zawierają wzorce ogólne i przykłady na nich (sprawdzane tylko wzorcami firmy,
 *   PLIKI_Z_PRZYKLADAMI_WZORCOW);
 * - testy presetu prywatnej firmy: biegną tylko z nakładką prywatne/ (sekret CI, `skipIf` bez niej), nazwy wynikają
 *   z treści presetu;
 * - testy migracji z danymi pierwszej firmy: migracje to historia, decyzja o migracji bazowej przed publikacją;
 * - krok CI rozpakowujący nakładkę wymienia testy presetu z nazwy.
 */
export const PLIKI_POZA_STRAZNIKIEM = new Set([
  'tests/straznik-nazw.ts',
  'tests/publiczne-wydanie.test.ts',
])

/** Pliki z przykładami wzorców ogólnych: pominięte dla wzorców ogólnych, ale sprawdzane wzorcami firmy z nakładki. */
export const PLIKI_Z_PRZYKLADAMI_WZORCOW = new Set(['tests/straznik-nazw.ts', 'tests/publiczne-wydanie.test.ts'])

/** Pliki poza zakresem z natury: historia migracji, binaria, schematy MF (kody krajów), lock zależności. */
export const pozaZakresem = (f: string): boolean =>
  f.startsWith('prisma/migrations/') ||
  f === 'package-lock.json' ||
  /\.(png|jpe?g|gif|ico|pdf|ttf|otf|woff2?|webp|zip|xsd)$/i.test(f)

/** Aktywne wzorce: ogólne, firmy z nakładki, a po włączeniu także identyfikatory zadań i nazwy modeli. */
export const wzorceAktywne = (wlaczPrzedPublikacja = WLACZ_WZORCE_PRZED_PUBLIKACJA, n: NakladkaStraznika | null = NAKLADKA): Wzorzec[] => [
  ...ZAKAZANE_OGOLNE,
  ...(n?.zakazane ?? []),
  ...(wlaczPrzedPublikacja ? WZORCE_PRZED_PUBLIKACJA : []),
]

/** Trafienia w jednym pliku: „plik:linia: kategoria” (bez treści linii, żeby raport nie powielał danych). */
export function slady(plik: string, tresc: string, wzorce: Wzorzec[] = wzorceAktywne(), n: NakladkaStraznika | null = NAKLADKA): string[] {
  const dozwolone = [...DOZWOLONE_FRAGMENTY, ...(n?.dozwolone ?? [])]
  const wlasciciel = n?.wlasciciel?.pliki.has(plik) ? n.wlasciciel.wzorzec : null
  const wynik: string[] = []
  tresc.split(/\r?\n/).forEach((linia, i) => {
    let czysta = linia
    for (const d of dozwolone) czysta = czysta.replace(d, ' ')
    if (wlasciciel) czysta = czysta.replace(wlasciciel, ' ')
    for (const [kategoria, re] of wzorce) {
      if (re.test(czysta)) wynik.push(`${plik}:${i + 1}: ${kategoria}`)
    }
  })
  return wynik
}

/**
 * Skan listy plików repo (jedno miejsce dla testu strażnika i narzędzia wydania): pliki z jawnej listy wyjątków
 * pominięte, pliki z przykładami wzorców sprawdzane samymi wzorcami firmy.
 */
export function sladyRepo(
  pliki: string[],
  czytaj: (f: string) => string,
  opcje: { wlaczPrzedPublikacja?: boolean; nakladka?: NakladkaStraznika | null; bezWyjatkow?: boolean } = {},
): string[] {
  const n = opcje.nakladka === undefined ? NAKLADKA : opcje.nakladka
  const wzorce = wzorceAktywne(opcje.wlaczPrzedPublikacja ?? WLACZ_WZORCE_PRZED_PUBLIKACJA, n)
  return pliki
    .filter((f) => !pozaZakresem(f))
    .flatMap((f) => {
      if (opcje.bezWyjatkow || !PLIKI_POZA_STRAZNIKIEM.has(f)) return slady(f, czytaj(f), wzorce, n)
      if (PLIKI_Z_PRZYKLADAMI_WZORCOW.has(f) && n) return slady(f, czytaj(f), n.zakazane, n)
      return []
    })
}
