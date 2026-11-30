// Schematy granic dla kolumn JSON: `Organization.settings` (sekcje z typu `OrgSettings`, lib/organizacje.ts) i
// `ChannelConfig.config`. Odczyt jest pobłażliwy jak dawne ręczne parsery: nieznane klucze zostają, zła wartość
// sekcji albo pola jest pomijana (fallback), a nie przerywa odczytu firmy. Wynik służy do czytania; zapis ustawień
// idzie przez `zmienUstawieniaFirmy` na surowym JSON (lib/firma/zmiana-ustawien.ts), żeby nie zgubić cudzych sekcji.
import type { OrderStatus } from '@prisma/client'
import { z } from 'zod'
import { isObj, obiektZJson } from '../pomocniki/json'
import { bezpiecznyAdresZdjecia } from '../produkty/zdjecia-url'

// `.optional()` przed `transform`: brak klucza ma dać wartość domyślną z transformacji, a nie błąd (zod 4 traktuje
// klucz z samą transformacją jako wymagany)
/** Lista tekstów: same teksty, przycięte, bez pustych i powtórek; nie-lista = pusta. */
const listaTekstow = z.unknown().optional().transform((v): string[] =>
  Array.isArray(v) ? [...new Set(v.filter((x): x is string => typeof x === 'string').map((x) => x.trim()).filter(Boolean))] : [],
)


// ─── baselinker ─────────────────────────────────────────────────────────────

/** wpis mapy statusów BL (przeprowadzka): status i nazwa wymagane, reszta uzupełniana jak w dawnym parserze. */
export const wpisStatusuBlSchema = z
  .object({ status: z.string(), nazwa: z.string(), pewnosc: z.unknown().optional(), klucz: z.unknown().optional() })
  .transform((e) => ({ status: e.status as OrderStatus, nazwa: e.nazwa, pewnosc: String(e.pewnosc ?? ''), ...(typeof e.klucz === 'string' ? { klucz: e.klucz } : {}) }))

export type WpisStatusuBl = z.infer<typeof wpisStatusuBlSchema>

/** mapa id statusu BL → wpis; zły wpis pominięty, nie-obiekt = pusta mapa. */
export const mapaStatusowBlSchema = z.unknown().optional().transform((v): Record<string, WpisStatusuBl> => {
  const out: Record<string, WpisStatusuBl> = {}
  for (const [id, e] of Object.entries(isObj(v) ? v : {})) {
    const r = wpisStatusuBlSchema.safeParse(e)
    if (r.success) out[id] = r.data
  }
  return out
})

export const baselinkerSchema = z
  .looseObject({
    /** katalog BaseLinkera; pusty albo nie-tekst = brak. */
    inventoryId: z.string().trim().min(1).optional().catch(undefined),
    statusy: mapaStatusowBlSchema,
  })
  .optional()
  .catch(undefined)

// ─── catalog ────────────────────────────────────────────────────────────────

export const catalogSchema = z
  .looseObject({
    noStock: z.looseObject({ skus: listaTekstow, shopCategories: listaTekstow }).catch({ skus: [], shopCategories: [] }),
    nonOfferSkus: listaTekstow,
  })
  .optional()
  .catch(undefined)

// ─── feedyProduktowe ────────────────────────────────────────────────────────

/** najwięcej feedów produktowych firmy (Produkty → „Zdjęcia z feedu”). */
export const FEED_MAX_ADRESOW = 5
/** sklep feedu „KANAŁ:konto”, np. „WOO:123”. */
export const KONTO_FEEDU_RE = /^([A-Z_]{2,20}):([A-Za-z0-9_.-]{1,100})$/

/** wpis feedu: tylko bezpieczny adres https; zły `konto` pomijany (feed zostaje). */
export const wpisFeeduSchema = z.object({
  url: z.string().refine((u) => bezpiecznyAdresZdjecia(u)),
  konto: z
    .string()
    .regex(KONTO_FEEDU_RE)
    .optional()
    .catch(undefined),
})

export const feedyProduktoweSchema = z
  .looseObject({
    adresy: z.unknown().optional().transform((v) => {
      const out: { url: string; konto?: string }[] = []
      for (const x of Array.isArray(v) ? v : []) {
        const r = wpisFeeduSchema.safeParse(x)
        if (!r.success) continue
        out.push({ url: r.data.url, ...(r.data.konto ? { konto: r.data.konto } : {}) })
        if (out.length >= FEED_MAX_ADRESOW) break
      }
      return out
    }),
  })
  .optional()
  .catch(undefined)

// ─── całe ustawienia firmy ──────────────────────────────────────────────────

/**
 * `Organization.settings` do odczytu. Sekcje opisane schematem są znormalizowane, pozostałe (faktury, profil firmy,
 * przewoźnicy…) przechodzą bez zmian i czytają je ich własne parsery. Nie-obiekt = pusty obiekt.
 */
export const ustawieniaFirmySchema = z
  .looseObject({
    baselinker: baselinkerSchema,
    catalog: catalogSchema,
    feedyProduktowe: feedyProduktoweSchema,
  })
  .catch({ baselinker: undefined, catalog: undefined, feedyProduktowe: undefined })

export type UstawieniaFirmyOdczyt = z.infer<typeof ustawieniaFirmySchema>

export const czytajUstawieniaFirmy = (v: unknown): UstawieniaFirmyOdczyt => ustawieniaFirmySchema.parse(v)

// ─── ChannelConfig.config ───────────────────────────────────────────────────

/** pola konfiguracji konta typu `json` (lib/adaptery/kontrakt.ts), zapisywane dawniej jako tekst JSON. */
export const POLA_JSON_KONTA = ['nadawca', 'kodyPrzewoznikow'] as const

/**
 * `ChannelConfig.config` do odczytu: obiekt z kluczami bez zmian (typy pól sprawdza potem manifest adaptera,
 * `validateAccountConfig`); pola json w dawnym zapisie tekstowym jako obiekt, zły JSON zostaje tekstem. Nie-obiekt = `{}`.
 */
export const konfiguracjaKontaSchema = z
  .record(z.string(), z.unknown())
  .catch({})
  .transform((c) => {
    const out: Record<string, unknown> = { ...c }
    for (const k of POLA_JSON_KONTA) if (typeof out[k] === 'string') out[k] = obiektZJson(out[k]) ?? out[k]
    return out
  })

export const czytajKonfiguracjeKonta = (v: unknown): Record<string, unknown> => konfiguracjaKontaSchema.parse(v)
