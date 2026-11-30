// Zapis kopii źródeł (towary wFirmy, produkty BL, wynik mapowania ofert) porcjami zamiast upsertu na wiersz.
// Porcja: jeden odczyt istniejących wierszy, nowe jednym `createMany`, niezmienione jednym `updateMany` (tylko
// znacznik przebiegu), zmienione po jednym. Porcje mają stały rozmiar i nie są transakcją, więc zapis nie trzyma
// blokad dłużej niż jedno polecenie. Gdy polecenie zbiorcze padnie (np. jeden wiersz za długi), wiersze tej porcji
// idą starą ścieżką po jednym: błąd jednego wiersza zostaje błędem tego wiersza, reszta się zapisuje.
import { Prisma } from '@prisma/client'

export const PORCJA = 500

export function porcje<T>(xs: readonly T[], n = PORCJA): T[][] {
  const out: T[][] = []
  for (let i = 0; i < xs.length; i += n) out.push(xs.slice(i, i + n))
  return out
}

function kanoniczny(v: unknown): string {
  return JSON.stringify(v, (_k, x: unknown) =>
    x && typeof x === 'object' && !Array.isArray(x)
      ? Object.fromEntries(Object.entries(x as Record<string, unknown>).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
      : x,
  )
}

/**
 * Czy wartość z bazy jest równa wartości do zapisu. W razie wątpliwości „różna” (wiersz dostaje zwykły update),
 * nigdy odwrotnie. `undefined` do zapisu = pole bez zmian w update, więc zawsze równe.
 */
export function taSama(zBazy: unknown, doZapisu: unknown): boolean {
  if (doZapisu === undefined) return true
  if (doZapisu === Prisma.DbNull || doZapisu === Prisma.JsonNull) return zBazy === null
  if (zBazy === null || zBazy === undefined) return doZapisu === null
  if (doZapisu === null) return false
  if (Prisma.Decimal.isDecimal(zBazy)) {
    try {
      return (zBazy as Prisma.Decimal).equals(new Prisma.Decimal(doZapisu as Prisma.Decimal.Value))
    } catch {
      return false
    }
  }
  if (zBazy instanceof Date) return doZapisu instanceof Date && zBazy.getTime() === doZapisu.getTime()
  if (typeof zBazy === 'object') return typeof doZapisu === 'object' && kanoniczny(zBazy) === kanoniczny(doZapisu)
  return zBazy === doZapisu
}

/**
 * Porcje po `n` wierszy, nowa porcja na powtórzonym kluczu (jak porcje ofert w `zapis.ts`): w porcji każdy klucz
 * raz, więc kolejne wystąpienie widzi zapis poprzedniego i wygrywa ostatni wiersz, jak przy upsercie na wiersz.
 */
export function porcjeBezPowtorzen<T extends { klucz: string }>(xs: readonly T[], n = PORCJA): T[][] {
  const out: T[][] = []
  let klucze = new Set<string>()
  for (const x of xs) {
    if (!out.length || out.at(-1)!.length >= n || klucze.has(x.klucz)) {
      out.push([])
      klucze = new Set()
    }
    out.at(-1)!.push(x)
    klucze.add(x.klucz)
  }
  return out
}

export interface WierszPorcji<D> {
  klucz: string
  data: D
}

export interface OperacjePorcji<D, E> {
  /** Pola zapisywane, ale nieporównywane (znacznik przebiegu): niezmieniony wiersz dostaje je przez `oznacz`. */
  pomin: readonly string[]
  wczytaj: (klucze: string[]) => Promise<Map<string, E>>
  utworz: (nowe: WierszPorcji<D>[]) => Promise<unknown>
  oznacz: (bezZmian: E[]) => Promise<unknown>
  zmien: (byl: E, w: WierszPorcji<D>) => Promise<unknown>
  /** Stara ścieżka dla jednego wiersza (upsert): po błędzie polecenia zbiorczego. */
  pojedynczo: (w: WierszPorcji<D>) => Promise<unknown>
}

/** Zapis wierszy porcjami. `ok` i `blad` wołane dokładnie raz na wiersz. */
export async function zapiszPorcjami<D extends Record<string, unknown>, E extends Record<string, unknown>>(
  wiersze: readonly WierszPorcji<D>[],
  op: OperacjePorcji<D, E>,
  ok: (w: WierszPorcji<D>) => void,
  blad: (w: WierszPorcji<D>, e: unknown) => Promise<void>,
): Promise<void> {
  const poJednym = async (ws: WierszPorcji<D>[]) => {
    for (const w of ws) {
      try {
        await op.pojedynczo(w)
        ok(w)
      } catch (e) {
        await blad(w, e)
      }
    }
  }
  for (const porcja of porcjeBezPowtorzen(wiersze)) {
    let byly: Map<string, E>
    try {
      byly = await op.wczytaj(porcja.map((w) => w.klucz))
    } catch {
      await poJednym(porcja)
      continue
    }
    const nowe: WierszPorcji<D>[] = []
    const bez: { w: WierszPorcji<D>; byl: E }[] = []
    const zmienione: { w: WierszPorcji<D>; byl: E }[] = []
    for (const w of porcja) {
      const byl = byly.get(w.klucz)
      if (!byl) nowe.push(w)
      else if (Object.entries(w.data).every(([k, v]) => op.pomin.includes(k) || taSama(byl[k], v))) bez.push({ w, byl })
      else zmienione.push({ w, byl })
    }
    if (nowe.length) {
      try {
        await op.utworz(nowe)
        nowe.forEach(ok)
      } catch {
        await poJednym(nowe)
      }
    }
    if (bez.length) {
      try {
        await op.oznacz(bez.map((x) => x.byl))
        bez.forEach((x) => ok(x.w))
      } catch {
        await poJednym(bez.map((x) => x.w))
      }
    }
    for (const { w, byl } of zmienione) {
      try {
        await op.zmien(byl, w)
        ok(w)
      } catch (e) {
        await blad(w, e)
      }
    }
  }
}
