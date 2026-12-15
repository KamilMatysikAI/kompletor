// Ustawienia Fakturowni firmy: `Organization.settings.fakturownia` (czysty parser, bez bazy). Subdomena konta i token
// API są sekretami firmy (IntegrationSecret bez konta kanału, szyfrowane), nie siedzą w ustawieniach.
// Każda funkcja ma własny przełącznik, domyślnie wyłączony, a `suchyPrzebieg` (domyślnie włączony) każe tylko
// policzyć plan i zapisać go w logu bez zapisu w Kompletorze ani w Fakturowni.
import type { Prisma } from '@prisma/client'
import { obiekt } from '../pomocniki/json'

/** Klucz adaptera Fakturowni w rejestrze i wartość `settings.faktury.program`. */
export const FAKTUROWNIA_KEY = 'fakturownia.v1'
export const FAKTUROWNIA_JOB = 'fakturownia'
export const FAKTUROWNIA_BRAK_NADANIA = 'Wystawianie w Fakturowni wymaga obiegu ZK, pełnej rezerwacji, etykiety i numeru przesyłki.'

export const SEKRET_DOMENA = 'FAKTUROWNIA_DOMENA'
export const SEKRET_TOKEN = 'FAKTUROWNIA_TOKEN'
export const SEKRETY_FAKTUROWNI = [SEKRET_DOMENA, SEKRET_TOKEN] as const

export interface UstawieniaFakturowni {
  /** Magazyn w Fakturowni (stany, rezerwacje, rozchód dokumentem). null = nieskonfigurowane: nic nie działa. */
  magazynId: number | null
  /** Cennik w Fakturowni (brutto, PLN). null = bez synchronizacji cen. */
  cennikId: number | null
  /** Klucz cennika Kompletora, do którego trafiają ceny z Fakturowni. */
  cennikKlucz: string | null
  /** Klient w Fakturowni wpisywany na dokumentach rezerwacji (jak `client_id` produkcji). null = bez klienta. */
  klientRezerwacjiId: number | null
  /** Podzbiór produktów (SKU Kompletora = `code` w Fakturowni), którym Fakturownia daje stan i cenę. */
  produkty: string[]
  pelnyKatalog?: boolean
  stany: boolean
  ceny: boolean
  rezerwacje: boolean
  /** Rezerwacje zakłada Fakturownia poza Kompletorem (własny obieg firmy), a jej stan ma je już odjęte: Kompletor
   *  nie trzyma lokalnych rezerwacji i bierze dostępność z Fakturowni (jak w obiegu ZK), bez własnych dokumentów REZ. */
  rezerwacjeZewnetrzne?: boolean
  dokumenty: boolean
  korekty?: boolean
  obiegZk?: boolean
  dzialId?: number | null
  miejsceWystawienia?: string
  wysylkaProduktId?: number
  vatZKartySku?: string[]
  paragonVat8Sku?: string[]
  suchyPrzebieg: boolean
  /** Chwila włączenia rezerwacji (ISO): rezerwację dostają tylko zamówienia przyjęte po niej, bez zaległości. */
  rezerwacjeOd: string | null
}

export const ODSTEP_STANOW_MS = 10 * 60_000
export const ODSTEP_CEN_MS = 90 * 60_000

export function identyfikatorFakturowni(v: unknown): number | null {
  const n = typeof v === 'string' && /^[1-9]\d*$/.test(v) ? Number(v) : v
  return typeof n === 'number' && Number.isSafeInteger(n) && n > 0 ? n : null
}

/** SKU w postaci porównania (jak produkcja: bez spacji na brzegach, bez wielkości liter). */
export const normalizujSku = (v: unknown): string => (typeof v === 'string' ? v.trim().toLocaleLowerCase('pl') : '')

export function parseUstawieniaFakturowni(settings: Prisma.JsonValue | null | undefined): UstawieniaFakturowni {
  const f = obiekt(obiekt(settings)['fakturownia'])
  const listaSku = (v: unknown) => Array.isArray(v) ? [...new Set(v.map(normalizujSku).filter(Boolean))] : []
  const produkty = listaSku(f['produkty'])
  const wysylkaProduktId = identyfikatorFakturowni(f['wysylkaProduktId'])
  const klucz = typeof f['cennikKlucz'] === 'string' && f['cennikKlucz'].trim() ? f['cennikKlucz'].trim() : null
  const od = typeof f['rezerwacjeOd'] === 'string' && !Number.isNaN(Date.parse(f['rezerwacjeOd'])) ? f['rezerwacjeOd'] : null
  return {
    magazynId: identyfikatorFakturowni(f['magazynId']),
    cennikId: identyfikatorFakturowni(f['cennikId']),
    cennikKlucz: klucz,
    klientRezerwacjiId: identyfikatorFakturowni(f['klientRezerwacjiId']),
    produkty,
    ...(f['pelnyKatalog'] === true ? { pelnyKatalog: true } : {}),
    stany: f['stany'] === true,
    ceny: f['ceny'] === true,
    rezerwacje: f['rezerwacje'] === true,
    ...(f['rezerwacjeZewnetrzne'] === true ? { rezerwacjeZewnetrzne: true } : {}),
    dokumenty: f['dokumenty'] === true,
    ...(f['korekty'] === true ? { korekty: true } : {}),
    ...(f['obiegZk'] === true ? { obiegZk: true } : {}),
    ...(typeof f['miejsceWystawienia'] === 'string' && f['miejsceWystawienia'].trim() ? { miejsceWystawienia: f['miejsceWystawienia'].trim() } : {}),
    ...(f['dzialId'] !== undefined ? { dzialId: identyfikatorFakturowni(f['dzialId']) } : {}),
    ...(wysylkaProduktId ? { wysylkaProduktId } : {}),
    ...(Array.isArray(f['vatZKartySku']) ? { vatZKartySku: listaSku(f['vatZKartySku']) } : {}),
    ...(Array.isArray(f['paragonVat8Sku']) ? { paragonVat8Sku: listaSku(f['paragonVat8Sku']) } : {}),
    suchyPrzebieg: f['suchyPrzebieg'] !== false,
    rezerwacjeOd: f['rezerwacje'] === true ? od : null,
  }
}

export function katalogNalezny(u: UstawieniaFakturowni, ostatni: { stany?: number; ceny?: number }, now: Date): { stany: boolean; ceny: boolean } {
  const nalezny = (poprzedni: number | undefined, odstep: number) => poprzedni === undefined || now.getTime() - poprzedni >= odstep
  const gotowy = !!u.magazynId && (!!u.pelnyKatalog || !!u.produkty.length)
  return {
    stany: gotowy && u.stany && nalezny(ostatni.stany, ODSTEP_STANOW_MS),
    ceny: gotowy && u.ceny && !!u.cennikId && !!u.cennikKlucz && nalezny(ostatni.ceny, ODSTEP_CEN_MS),
  }
}
