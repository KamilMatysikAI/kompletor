// Miejsce na pliki i liczba produktów firmy na instalacji prowadzonej dla wielu firm (APP_MODE=hosted).
//
// Licznik zajętości: suma rozmiarów plików firmy w rejestrze StoredFile (lib/files/magazyn.ts) plus zdjęcia zapisane
// przed magazynem plików, które dalej leżą w ProductImageData (rozmiar składowany, pg_column_size, bez odczytu bajtów).
// Archiwum usuniętych zdjęć (archivedAt) też się liczy: usunięcie nie zwalnia miejsca, więc limitu nie obejdzie seria
// wgrań i usunięć. Trwałe czyszczenie archiwum nie istnieje (zasada modułu zdjęć: nic nie kasujemy).
// Logo, zdjęcia zwrotów i pliki wydruków nie wchodzą: jedno logo, pojedyncze zdjęcia, wydruki kasowane po wydruku.
//
// Limit: {@link limityFirmy} to jedyne miejsce, skąd przychodzi. Dziś z env instalacji (ten sam dla każdej firmy);
// pakiet hostingu z limitem na firmę dopina się tutaj. Self-host (APP_MODE inny niż hosted) = bez limitów, zawsze.
import type { Prisma, PrismaClient } from '@prisma/client'
import { appModeOf } from '../db'

type Db = PrismaClient | Prisma.TransactionClient

export interface LimityFirmy {
  /** miejsce na pliki w bajtach; null = bez limitu */
  bajty: number | null
  /** liczba produktów w katalogu; null = bez limitu */
  produkty: number | null
}

function liczba(env: Record<string, string | undefined>, nazwa: string): number | null {
  const v = env[nazwa]?.trim()
  if (!v) return null
  const n = Number(v)
  if (!Number.isInteger(n) || n < 0) throw new Error(`${nazwa} musi być liczbą całkowitą ≥ 0 (puste = bez limitu)`)
  return n
}

/** Limity z env (LIMIT_MIEJSCA_FIRMY_MB, LIMIT_PRODUKTOW_FIRMY); poza trybem hosted zawsze null. */
export function limityZEnv(env: Record<string, string | undefined> = process.env): LimityFirmy | null {
  if (appModeOf(env) !== 'hosted') return null
  const mb = liczba(env, 'LIMIT_MIEJSCA_FIRMY_MB')
  const produkty = liczba(env, 'LIMIT_PRODUKTOW_FIRMY')
  if (mb === null && produkty === null) return null
  return { bajty: mb === null ? null : mb * 1024 * 1024, produkty }
}

/** Limity firmy klienta bazy (null = bez limitów). */
export async function limityFirmy(_db: Db, env: Record<string, string | undefined> = process.env): Promise<LimityFirmy | null> {
  return limityZEnv(env)
}

/** Zajęte miejsce firmy w bajtach: pliki w użyciu i archiwum usuniętych zdjęć (dalej zajmuje miejsce). */
export interface Zajetosc {
  aktywne: number
  archiwum: number
}

/** Zajętość firmy klienta bazy (RLS: tylko jej wiersze). Sumy jako bigint: firma może mieć ponad 2 GB plików. */
export async function zajeteMiejsceFirmy(db: Db): Promise<Zajetosc> {
  const [nowe] = await db.$queryRaw<{ a: bigint; r: bigint }[]>`
    SELECT COALESCE(SUM("size") FILTER (WHERE "archivedAt" IS NULL), 0)::bigint AS a,
           COALESCE(SUM("size") FILTER (WHERE "archivedAt" IS NOT NULL), 0)::bigint AS r
    FROM "StoredFile"`
  const [stare] = await db.$queryRaw<{ a: bigint; r: bigint }[]>`
    SELECT COALESCE(SUM(pg_column_size("full") + pg_column_size("mini") + pg_column_size("druk")) FILTER (WHERE "archivedAt" IS NULL), 0)::bigint AS a,
           COALESCE(SUM(pg_column_size("full") + pg_column_size("mini") + pg_column_size("druk")) FILTER (WHERE "archivedAt" IS NOT NULL), 0)::bigint AS r
    FROM "ProductImageData"`
  return { aktywne: Number(nowe?.a ?? 0) + Number(stare?.a ?? 0), archiwum: Number(nowe?.r ?? 0) + Number(stare?.r ?? 0) }
}

/** Zajęte miejsce firmy klienta bazy w bajtach, z archiwum. */
export async function zajeteMiejsce(db: Db): Promise<number> {
  const z = await zajeteMiejsceFirmy(db)
  return z.aktywne + z.archiwum
}

const mb = (b: number) => `${(b / 1024 / 1024).toLocaleString('pl-PL', { maximumFractionDigits: 1 })} MB`

/**
 * Komunikat dla użytkownika, gdy plik się nie mieści. Usunięte zdjęcia idą do archiwum i dalej zajmują miejsce
 * (inaczej limit dałoby się obejść wgrywaniem i usuwaniem), więc komunikat nie każe usuwać zdjęć.
 */
export const komunikatBrakuMiejsca = (z: Zajetosc, limit: number) =>
  `Brak miejsca na pliki firmy: zajęte ${mb(z.aktywne + z.archiwum)} z ${mb(limit)} w pakiecie (zdjęcia w użyciu ${mb(z.aktywne)}, archiwum usuniętych zdjęć ${mb(z.archiwum)}). Usunięcie zdjęcia nie zwalnia miejsca, bo zdjęcie trafia do archiwum. Zmień pakiet na większy albo napisz do operatora instalacji.`

export const komunikatLimituProduktow = (limit: number) =>
  `Katalog ma już ${limit.toLocaleString('pl-PL')} produktów, tyle obejmuje pakiet. Zmień pakiet na większy, żeby dodać kolejny produkt.`

/**
 * Budżet miejsca na jedną operację: `zmiesci(n)` mówi, czy dołożenie n bajtów zmieści się w limicie, i od razu je
 * dolicza (kilka plików w jednym wgraniu). Bez limitu = zawsze tak, bez zapytania o zajętość.
 */
export interface BudzetMiejsca {
  zmiesci(n: number): boolean
  komunikat(): string
}

export async function budzetMiejsca(db: Db, env: Record<string, string | undefined> = process.env): Promise<BudzetMiejsca> {
  const limit = (await limityFirmy(db, env))?.bajty ?? null
  if (limit === null) return { zmiesci: () => true, komunikat: () => '' }
  const z = await zajeteMiejsceFirmy(db)
  return {
    zmiesci(n) {
      if (z.aktywne + z.archiwum + n > limit) return false
      z.aktywne += n
      return true
    },
    komunikat: () => komunikatBrakuMiejsca(z, limit),
  }
}

/** Odmowa dodania produktu ponad limit pakietu: komunikat albo null (mieści się). */
export async function sprawdzLimitProduktow(db: Db, env: Record<string, string | undefined> = process.env): Promise<string | null> {
  const limit = (await limityFirmy(db, env))?.produkty ?? null
  if (limit === null) return null
  return (await db.product.count()) >= limit ? komunikatLimituProduktow(limit) : null
}
