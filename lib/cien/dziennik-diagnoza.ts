// Diagnoza surowej odpowiedzi `getJournalList` (tylko odczyt BL, bez zapisu do bazy). Po włączeniu dziennika
// na koncie BL produkcja dalej widzi 0 zdarzeń przy kursorze 0, więc sprawdzamy, co BL naprawdę odpowiada: najwyżej trzy
// wywołania (jak dziś w `fetchBlJournal`, bez filtra typów, od id 1 bez filtra) i z każdego WYŁĄCZNIE struktura: klucze,
// typ pola `logs`, liczba wpisów, nazwy pól pierwszego wpisu, zakres `log_id`, histogram `log_type`, zakres `date`.
// Żadnych numerów zamówień, treści wpisów, danych klientów ani tokena (błąd BL: sam kod, bez treści komunikatu).
import { BL_LOG_STATUS_CHANGE, parseJournalPage } from './dziennik-bl'

export interface WywolanieDiagnozy {
  nazwa: string
  parametry: Record<string, unknown>
}

export interface StrukturaOdpowiedzi {
  nazwa: string
  parametry: Record<string, unknown>
  /** Kod błędu BL (`ERROR_…`) albo `HTTP nnn`; null = odpowiedź przyszła. */
  blad: string | null
  /** Klucze najwyższego poziomu (posortowane). */
  klucze: string[]
  /** Wartość pola `status`, tylko gdy to SUCCESS albo ERROR. */
  status: string | null
  typLogs: 'tablica' | 'obiekt' | 'brak' | 'null' | `inny: ${string}`
  /** Obiekt `logs`: czy wszystkie klucze mapy są liczbami (mapa id → wpis). */
  kluczeLogsLiczbowe: boolean | null
  wpisow: number
  /** Nazwy pól pierwszego wpisu (posortowane); null = brak wpisów albo wpis nie jest obiektem. */
  polaPierwszego: string[] | null
  logId: { min: string | null; max: string | null; bezId: number }
  /** `log_type` → liczba wpisów („?” = nieczytelny). */
  logType: Record<string, number>
  date: { min: string | null; max: string | null }
  /** Wynik obecnego parsera na tej odpowiedzi (kursor jak w zapytaniu − 1, czyli bez pomijania). */
  parser: { zdarzen: number; zle: number; innyTyp: number; stare: number; nieznanyKsztalt: string | null } | null
}

/** Trzy warianty zapytania: (a) dokładnie jak dziś, (b) bez filtra typów, (c) od id 1 bez filtra. */
export function wywolaniaDiagnozy(lastLogId: bigint): WywolanieDiagnozy[] {
  const od = Math.max(1, Number(lastLogId))
  return [
    { nazwa: 'a) jak dziś (last_log_id = max(1, kursor), logs_types = [18])', parametry: { last_log_id: od, logs_types: [BL_LOG_STATUS_CHANGE] } },
    { nazwa: 'b) bez logs_types', parametry: { last_log_id: od } },
    { nazwa: 'c) last_log_id = 1, bez logs_types', parametry: { last_log_id: 1 } },
  ]
}

/**
 * Druga tura (po wyniku z 17.11: a–c zwracają SUCCESS i pustą tablicę): bez `last_log_id` w ogóle, sam filtr typów
 * oraz dziennik jednego zamówienia (`order_id` = id zamówienia w BL, nie dane klienta).
 */
export function wywolaniaSzerokie(blOrderId: number | null): WywolanieDiagnozy[] {
  const w: WywolanieDiagnozy[] = [
    { nazwa: 'd) bez parametrów', parametry: {} },
    { nazwa: 'e) samo logs_types = [18]', parametry: { logs_types: [BL_LOG_STATUS_CHANGE] } },
  ]
  if (blOrderId !== null) w.push({ nazwa: 'f) order_id jednego zamówienia, bez last_log_id', parametry: { order_id: blOrderId } }, { nazwa: 'g) order_id + last_log_id = 1', parametry: { order_id: blOrderId, last_log_id: 1 } })
  return w
}

const liczba = (v: unknown): number | null => {
  const n = typeof v === 'number' ? v : typeof v === 'string' && /^\s*\d+\s*$/.test(v) ? Number(v) : Number.NaN
  return Number.isSafeInteger(n) && n >= 0 ? n : null
}
const bigId = (v: unknown): bigint | null => {
  if (typeof v === 'number') return Number.isSafeInteger(v) && v > 0 ? BigInt(v) : null
  if (typeof v === 'string' && /^\d+$/.test(v.trim())) return BigInt(v.trim())
  return null
}

/** Sam kod błędu (BL `ERROR_…` albo `HTTP nnn`), bez treści komunikatu. */
export function kodBledu(e: unknown): string {
  const m = (e instanceof Error ? e.message : String(e)).match(/\b(ERROR_[A-Z_]+|HTTP \d{3})\b/)
  return m ? m[1]! : `inny błąd (${e instanceof Error ? e.name : typeof e})`
}

/** Struktura jednej odpowiedzi (czysta funkcja; bez wartości pól poza id, typem i datą). */
export function strukturaOdpowiedzi(w: WywolanieDiagnozy, raw: unknown): StrukturaOdpowiedzi {
  const out: StrukturaOdpowiedzi = {
    nazwa: w.nazwa,
    parametry: w.parametry,
    blad: null,
    klucze: [],
    status: null,
    typLogs: 'brak',
    kluczeLogsLiczbowe: null,
    wpisow: 0,
    polaPierwszego: null,
    logId: { min: null, max: null, bezId: 0 },
    logType: {},
    date: { min: null, max: null },
    parser: null,
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    out.typLogs = `inny: odpowiedź ${Array.isArray(raw) ? 'tablica' : raw === null ? 'null' : typeof raw}`
    return out
  }
  const r = raw as Record<string, unknown>
  out.klucze = Object.keys(r).sort()
  if (r['status'] === 'SUCCESS' || r['status'] === 'ERROR') out.status = r['status']
  let wpisy: unknown[] = []
  if (!('logs' in r)) out.typLogs = 'brak'
  else if (r['logs'] === null) out.typLogs = 'null'
  else if (Array.isArray(r['logs'])) {
    out.typLogs = 'tablica'
    wpisy = r['logs']
  } else if (typeof r['logs'] === 'object') {
    out.typLogs = 'obiekt'
    const mapa = r['logs'] as Record<string, unknown>
    out.kluczeLogsLiczbowe = Object.keys(mapa).every((k) => /^\d+$/.test(k))
    wpisy = Object.values(mapa)
  } else out.typLogs = `inny: ${typeof r['logs']}`
  out.wpisow = wpisy.length
  const pierwszy = wpisy[0]
  if (pierwszy && typeof pierwszy === 'object' && !Array.isArray(pierwszy)) out.polaPierwszego = Object.keys(pierwszy).sort()
  let minId: bigint | null = null
  let maxId: bigint | null = null
  let minD: number | null = null
  let maxD: number | null = null
  for (const e of wpisy) {
    const x = e && typeof e === 'object' && !Array.isArray(e) ? (e as Record<string, unknown>) : {}
    const id = bigId(x['log_id'] ?? x['id'])
    if (id === null) out.logId.bezId++
    else {
      if (minId === null || id < minId) minId = id
      if (maxId === null || id > maxId) maxId = id
    }
    const t = liczba(x['log_type'])
    const k = t === null ? '?' : String(t)
    out.logType[k] = (out.logType[k] ?? 0) + 1
    const d = liczba(x['date'])
    if (d !== null) {
      if (minD === null || d < minD) minD = d
      if (maxD === null || d > maxD) maxD = d
    }
  }
  out.logId.min = minId?.toString() ?? null
  out.logId.max = maxId?.toString() ?? null
  const iso = (s: number | null) => (s === null ? null : new Date(s * 1000).toISOString())
  out.date = { min: iso(minD), max: iso(maxD) }
  const od = liczba(w.parametry['last_log_id']) ?? 1
  const p = parseJournalPage(raw, BigInt(Math.max(0, od - 1)))
  out.parser = { zdarzen: p.events.length, zle: p.bad, innyTyp: p.otherType, stare: p.old, nieznanyKsztalt: p.unknownShape }
  return out
}

/** Klient z jedną metodą odczytu (BaseLinkerReadOnly albo atrapa w teście). */
export interface KlientOdczytuBl {
  call(method: string, params: Record<string, unknown>): Promise<unknown>
}

/**
 * Jedno wywołanie `getJournalList` na wariant: domyślnie 3 (`wywolaniaDiagnozy`), z `--szeroko` do 4
 * (`wywolaniaSzerokie`). Klient BL ponawia błędy przejściowe (`withRetry`, do 4 prób), więc żądań HTTP może być
 * więcej niż wariantów. Błąd jednego wariantu nie zatrzymuje pozostałych.
 */
export async function diagnozaDziennika(bl: KlientOdczytuBl, lastLogId: bigint, wywolania: WywolanieDiagnozy[] = wywolaniaDiagnozy(lastLogId)): Promise<StrukturaOdpowiedzi[]> {
  const wyniki: StrukturaOdpowiedzi[] = []
  for (const w of wywolania) {
    try {
      wyniki.push(strukturaOdpowiedzi(w, await bl.call('getJournalList', w.parametry)))
    } catch (e) {
      wyniki.push({ ...strukturaOdpowiedzi(w, {}), klucze: [], typLogs: 'brak', parser: null, blad: kodBledu(e) })
    }
  }
  return wyniki
}

/** Raport tekstowy (liczby, nazwy pól, czasy; bez treści wpisów). */
export function opisDiagnozy(firma: string, kursor: { lastLogId: string; lastReadAt: Date | null; lastEventAt: Date | null } | null, wyniki: StrukturaOdpowiedzi[], teraz: Date): string {
  const L: string[] = []
  L.push(`# Diagnoza dziennika BL (getJournalList), firma ${firma}, ${teraz.toISOString()}`)
  L.push(`Kursor w bazie: ${kursor ? `lastLogId ${kursor.lastLogId}, ostatni udany odczyt ${kursor.lastReadAt?.toISOString() ?? '—'}, ostatnie zdarzenie ${kursor.lastEventAt?.toISOString() ?? '—'}` : 'brak'}`)
  for (const w of wyniki) {
    L.push('')
    L.push(`## ${w.nazwa}`)
    L.push(`parametry: ${JSON.stringify(w.parametry)}`)
    if (w.blad) {
      L.push(`błąd: ${w.blad}`)
      continue
    }
    L.push(`klucze: ${w.klucze.join(', ') || '—'}; status: ${w.status ?? '—'}`)
    L.push(`logs: ${w.typLogs}${w.kluczeLogsLiczbowe === null ? '' : `, klucze mapy liczbowe: ${w.kluczeLogsLiczbowe ? 'tak' : 'nie'}`}; wpisów: ${w.wpisow}`)
    L.push(`pola pierwszego wpisu: ${w.polaPierwszego?.join(', ') ?? '—'}`)
    L.push(`log_id: min ${w.logId.min ?? '—'}, max ${w.logId.max ?? '—'}, bez id ${w.logId.bezId}`)
    L.push(`log_type: ${Object.entries(w.logType).map(([k, n]) => `${k}: ${n}`).join(', ') || '—'}`)
    L.push(`date: min ${w.date.min ?? '—'}, max ${w.date.max ?? '—'}`)
    if (w.parser) L.push(`obecny parser: zdarzeń ${w.parser.zdarzen}, złych ${w.parser.zle}, innego typu ${w.parser.innyTyp}, starych ${w.parser.stare}, nieznany kształt: ${w.parser.nieznanyKsztalt ?? 'nie'}`)
  }
  L.push('')
  return L.join('\n')
}
