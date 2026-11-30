// podpowiedzi sprzedażowe rok do roku dla API v1 (GET /api/v1/raporty/podpowiedzi), MCP
// (`podpowiedzi_sprzedazowe`) i ekranu Raporty. Jedno wejście: zapytanie z białej listy → silnik (lib/podpowiedzi/dane.ts,
// liczby z porownanieSprzedazy, te same co Raporty) → filtr rodzaju, limit, znacznik `ukryta` (przycisk „Nie pokazuj”
// w panelu). Bez pola `wejscie` silnika. Firma zawsze z `db` (RLS), nigdy z parametrów. Opis: docs/podpowiedzi.md.
import type { PrismaClient } from '@prisma/client'
import { ApiInputError } from '@/lib/api/odpowiedzi'
import { podpowiedziSprzedazowe, type WynikPodpowiedzi } from '@/lib/podpowiedzi/dane'
import { RODZAJE_PODPOWIEDZI, type Podpowiedz, type RodzajPodpowiedzi } from '@/lib/podpowiedzi/silnik'
import { ukrytePodpowiedzi } from '@/lib/podpowiedzi/ukryte'

export const PODPOWIEDZI_LIMIT_DOMYSLNY = 20
export const PODPOWIEDZI_LIMIT_MAKS = 50
// ten sam format co `konto` w raporcie sprzedaży (lib/api/raporty-sprzedaz.ts, KONTO_RE)
const KONTO_RE = /^[A-Z_]{2,20}:[^\s]{1,100}$/
const PARAMETRY = new Set(['rodzaj', 'limit', 'konto', 'ukryte'])

export interface ZapytaniePodpowiedzi {
  /** pusta lista = wszystkie rodzaje */
  rodzaje: RodzajPodpowiedzi[]
  limit: number
  konto: string | null
  /** false = bez podpowiedzi ukrytych w panelu (domyślnie API i MCP zwracają wszystkie z polem `ukryta`) */
  zUkrytymi: boolean
}

export type PodpowiedzApi = Omit<Podpowiedz, 'waga'> & { ukryta: boolean }

export interface OdpowiedzPodpowiedzi {
  stanNa: string
  okna: WynikPodpowiedzi['okna']
  kotwice: WynikPodpowiedzi['kotwice']
  /** zdania wspólne dla wszystkich podpowiedzi (jeden rok historii, brak stanów sprzed roku, filtr konta) */
  uwagi: string[]
  konto: string | null
  /** wszystkie podpowiedzi po filtrze rodzaju (przed limitem), w tym ukryte */
  wszystkich: number
  ukrytych: number
  podpowiedzi: PodpowiedzApi[]
}

export function zapytaniePodpowiedzi(v: { rodzaj?: string | string[] | null; limit?: number | null; konto?: string | null; ukryte?: string | boolean | null }): ZapytaniePodpowiedzi {
  const surowe = v.rodzaj === null || v.rodzaj === undefined ? [] : (Array.isArray(v.rodzaj) ? v.rodzaj : v.rodzaj.split(',')).map((s) => s.trim()).filter(Boolean)
  for (const r of surowe) if (!(RODZAJE_PODPOWIEDZI as readonly string[]).includes(r)) throw new ApiInputError(`rodzaj: jedno z ${RODZAJE_PODPOWIEDZI.join(', ')}`, 'rodzaj')
  const limit = v.limit === null || v.limit === undefined ? PODPOWIEDZI_LIMIT_DOMYSLNY : v.limit
  if (!Number.isInteger(limit) || limit < 1 || limit > PODPOWIEDZI_LIMIT_MAKS) throw new ApiInputError(`limit: liczba 1–${PODPOWIEDZI_LIMIT_MAKS}`, 'limit')
  const konto = v.konto === null || v.konto === undefined || v.konto === '' ? null : v.konto
  if (konto !== null && !KONTO_RE.test(konto)) throw new ApiInputError('konto: klucz konta kanału, np. WOO:sklep', 'konto')
  const u = v.ukryte
  if (u !== null && u !== undefined && u !== true && u !== false && u !== 'pokaz' && u !== 'bez') throw new ApiInputError('ukryte: pokaz albo bez', 'ukryte')
  return { rodzaje: [...new Set(surowe)] as RodzajPodpowiedzi[], limit, konto, zUkrytymi: !(u === false || u === 'bez') }
}

export function parseZapytaniePodpowiedzi(sp: URLSearchParams): ZapytaniePodpowiedzi {
  for (const k of sp.keys()) if (!PARAMETRY.has(k)) throw new ApiInputError(`Nieznany parametr ${k}`, k)
  for (const k of PARAMETRY) if (sp.getAll(k).length > 1) throw new ApiInputError(`${k}: podaj raz`, k)
  const l = sp.get('limit')
  return zapytaniePodpowiedzi({ rodzaj: sp.get('rodzaj'), limit: l === null ? null : /^\d{1,4}$/.test(l) ? Number(l) : NaN, konto: sp.get('konto'), ukryte: sp.get('ukryte') })
}

/**
 * Podpowiedzi firmy klienta `db` w kształcie API (lista już posortowana silnikiem: największa kwota pierwsza). Wynik
 * silnika z pamięci procesu per firma i konto (dane.ts), ukrycia czytane przy każdym wywołaniu, więc „Nie pokazuj”
 * działa od razu. `bezLimitu` (tylko panel): pełna lista, żeby ukryte nie zjadały limitu widocznych.
 */
export async function podpowiedziApi(db: PrismaClient, q: ZapytaniePodpowiedzi, now = new Date(), opts: { bezLimitu?: boolean } = {}): Promise<OdpowiedzPodpowiedzi> {
  const [w, ukryte] = await Promise.all([podpowiedziSprzedazowe(db, { now, konto: q.konto, pamiec: true }), ukrytePodpowiedzi(db, now)])
  const wybrane = q.rodzaje.length ? w.podpowiedzi.filter((p) => q.rodzaje.includes(p.rodzaj)) : w.podpowiedzi
  const zFlaga: PodpowiedzApi[] = wybrane.map(({ waga: _waga, ...p }) => ({
    ...p,
    // odnośnik do Raportów z tym samym kontem, gdy podpowiedzi liczone dla jednego konta
    raport: q.konto ? `${p.raport}&${new URLSearchParams({ konto: q.konto }).toString()}` : p.raport,
    ukryta: Object.prototype.hasOwnProperty.call(ukryte, p.id),
  }))
  const ukrytych = zFlaga.filter((p) => p.ukryta).length
  return {
    stanNa: w.stanNa,
    okna: w.okna,
    kotwice: w.kotwice,
    uwagi: w.uwagi,
    konto: q.konto,
    wszystkich: zFlaga.length,
    ukrytych,
    podpowiedzi: (q.zUkrytymi ? zFlaga : zFlaga.filter((p) => !p.ukryta)).slice(0, opts.bezLimitu ? undefined : q.limit),
  }
}
