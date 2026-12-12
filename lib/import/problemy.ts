// Problemy pobierania importu katalogu opisane dla człowieka: które źródło zawiodło, dlaczego i co z tym zrobić.
// Treść przyczyny to komunikat źródła (kod i opis błędu API, kod HTTP) albo nasz opis; bez danych klientów i bez
// sekretów (klienci źródeł nie wkładają tokenów do komunikatów, zamówienia BL nie są tu cytowane).
import { NonRetryableError } from '../bledy'
import type { FetchIssue } from './pobieranie'

export interface OpisProblemu {
  zrodlo: string
  co: string
  przyczyna: string
  coZrobic?: string
}

/** Co zrobić, gdy BaseLinker odmawia: import katalogu czyta katalog z BL, więc bez BL go nie ma. */
export const CO_ZROBIC_BL =
  'Jeśli firma zakończyła BaseLinkera, wyłącz import katalogu z BL (harmonogram KATALOG_IMPORT_CO_GODZIN puste, token BASELINKER_TOKEN firmy usunięty); jeśli nadal z niego korzysta, odnów dostęp w BaseLinkerze (subskrypcja, token API).'

const ZAKRES: Record<string, string> = {
  'bl-produkt': 'produkt katalogu',
  'bl-paczka-produktow': 'paczka produktów katalogu',
  'bl-sklep': 'oferty sklepu (magazyn zewnętrzny)',
  'bl-sklep-paczka': 'oferty sklepu (paczka)',
  'bl-zamowienia': 'zamówienia (okno sprzedaży)',
  'bl-zamowienie': 'zamówienie (okno sprzedaży)',
  'bl-integracje': 'lista integracji',
  wfirma: 'towary i stany',
  'wfirma-towar': 'towar',
  'wfirma-liczba': 'liczba towarów',
  'wfirma-inny-magazyn': 'towar z innego magazynu',
  'empik-oferty': 'lista ofert (OF21)',
}

/** Najdłuższa przyczyna w raporcie, ImportRun.error i logu; reszta zostaje w ImportIssue. */
export const LIMIT_PRZYCZYNY = 300

/**
 * Przyczyna w jednej linii i o ograniczonej długości: komunikat źródła (np. opis błędu z API strony trzeciej) albo
 * wyjątku może być długi i wielolinijkowy, a trafia do logu workera przy każdym przebiegu i rozbijałby listę raportu.
 */
export function przytnijPrzyczyne(tekst: string): string {
  // eslint-disable-next-line no-control-regex
  const jednaLinia = tekst.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, ' ').replace(/ {2,}/g, ' ').trim()
  return jednaLinia.length > LIMIT_PRZYCZYNY ? `${jednaLinia.slice(0, LIMIT_PRZYCZYNY - 1)}…` : jednaLinia
}

/** Opis jednego problemu pobierania (`FetchIssue`, w bazie `ImportIssue` z rodzajem `pobieranie:<kind>`). */
export function opisProblemu(i: Pick<FetchIssue, 'kind' | 'ref' | 'message'>): OpisProblemu {
  const o = opisBezPrzyciecia(i)
  return { ...o, przyczyna: przytnijPrzyczyne(o.przyczyna) }
}

function opisBezPrzyciecia(i: Pick<FetchIssue, 'kind' | 'ref' | 'message'>): OpisProblemu {
  const kind = i.kind.replace(/^pobieranie:/, '')
  if (kind === 'brak-kluczy') {
    const zrodlo = i.ref === 'wfirma' ? 'wFirma' : i.ref === 'empik' ? 'Empik' : i.ref
    return { zrodlo, co: 'całe źródło pominięte', przyczyna: i.message, coZrobic: `Ustaw klucze ${zrodlo} w sekretach firmy albo wyłącz to źródło.` }
  }
  const zakres = `${ZAKRES[kind] ?? kind}${i.ref ? ` (${i.ref})` : ''}`
  if (kind.startsWith('bl-')) return { zrodlo: 'BaseLinker', co: zakres, przyczyna: i.message, coZrobic: CO_ZROBIC_BL }
  if (kind.startsWith('wfirma')) return { zrodlo: 'wFirma', co: zakres, przyczyna: i.message }
  if (kind.startsWith('fakturownia')) return { zrodlo: 'Fakturownia', co: zakres, przyczyna: i.message }
  if (kind.startsWith('empik')) return { zrodlo: 'Empik', co: zakres, przyczyna: i.message }
  return { zrodlo: kind, co: i.ref, przyczyna: i.message }
}

/** Jedna linia problemu (wyjście polecenia, log workera). */
export function liniaProblemu(i: Pick<FetchIssue, 'kind' | 'ref' | 'message'>): string {
  const o = opisProblemu(i)
  return `${o.zrodlo}: ${o.co}: ${o.przyczyna}`
}

/** Najwyżej tyle problemów wypisujemy z treścią; reszta jako liczba (np. setki pojedynczych produktów). */
export const LIMIT_TRESCI = 50

/**
 * Raport przebiegu importu katalogu do `ImportRun.reportMarkdown`: liczby przebiegu i każdy problem pobierania ze
 * źródłem i przyczyną, pogrupowany po źródle, z jedną wskazówką „co zrobić” na źródło.
 */
export function raportPrzebiegu(issues: readonly Pick<FetchIssue, 'kind' | 'ref' | 'message'>[], liczby: Record<string, unknown>, inne: readonly string[] = []): string {
  const out = ['# Import katalogu: przebieg', '']
  for (const [k, v] of Object.entries(liczby)) if (v !== undefined && v !== null && typeof v !== 'object') out.push(`- ${k}: ${String(v)}`)
  out.push('', `## Problemy pobierania (${issues.length})`, '')
  if (!issues.length) out.push('Brak: wszystkie źródła pobrane.')
  const wg = new Map<string, OpisProblemu[]>()
  for (const i of issues) {
    const o = opisProblemu(i)
    wg.set(o.zrodlo, [...(wg.get(o.zrodlo) ?? []), o])
  }
  let wypisane = 0
  for (const [zrodlo, lista] of wg) {
    out.push(`### ${zrodlo} (${lista.length})`, '')
    for (const o of lista) {
      if (wypisane >= LIMIT_TRESCI) break
      out.push(`- ${o.co}: ${o.przyczyna}`)
      wypisane++
    }
    const rada = lista.find((o) => o.coZrobic)?.coZrobic
    if (rada) out.push('', `Co zrobić: ${rada}`)
    out.push('')
  }
  if (issues.length > wypisane) out.push(`…i ${issues.length - wypisane} kolejnych (pełna lista: ImportIssue tego przebiegu).`, '')
  if (inne.length) out.push(`## Inne problemy przebiegu (${inne.length})`, '', ...inne.slice(0, LIMIT_TRESCI).map((l) => `- ${l}`), '')
  return out.join('\n').trimEnd() + '\n'
}

/**
 * BaseLinker odmówił katalogu (lista magazynów albo produktów): bez katalogu BL import nie ma czego zapisać, więc
 * przebieg kończy się od razu, nic nie zapisuje i nie wyłącza ofert. Bez ponawiania: odmowa (subskrypcja, token)
 * nie mija sama w minutę, a kolejna próba przyjdzie z harmonogramu.
 */
export class BlOdmowaKatalogu extends NonRetryableError {
  constructor(przyczyna: string) {
    super(`BaseLinker odmówił katalogu: ${przytnijPrzyczyne(przyczyna)}. Nic nie zostało zapisane ani wyłączone. ${CO_ZROBIC_BL}`)
    this.name = 'BlOdmowaKatalogu'
  }
}
