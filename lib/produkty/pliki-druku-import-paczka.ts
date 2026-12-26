// Masowe wgrywanie plików do druku: import jednej paczki (kilka PDF-ów jednego rodzaju, nazwa pliku = SKU albo EAN).
// Każdy plik osobno: dopasowanie do produktu (lib/produkty/pliki-druku-import.ts), osłona uploadu (`readUpload`
// z PLIK_DRUKU_POLICY: rozmiar przed odczytem, typ po treści) i `dodajPlik`. Błąd jednego pliku nie przerywa
// pozostałych. Plik tego samego rodzaju już przypięty do produktu idzie do archiwum (`dodajPlik`), więc ponowne
// wgranie tej samej paczki tylko podmienia pliki. Klient bazy firmy (RLS): produkt innej firmy nie jest widoczny.
import type { PrismaClient } from '@prisma/client'
import { organizationIdOf } from '../db'
import { PLIK_DRUKU_POLICY, readUpload, UPLOAD_REQUEST_MAX_BYTES } from '../files/upload-guard'
import { dodajPlik, MSG_BRAK_RODZAJU, MSG_PUSTY_PLIK } from './pliki-druku'
import { dopasujPliki, kluczNazwy, MAX_PLIKOW_PACZKI, type WynikPlikuImportu } from './pliki-druku-import'

type Env = Record<string, string | undefined>

export type WynikPaczki = { ok: true; wyniki: WynikPlikuImportu[] } | { ok: false; message: string }

// pusty plik też jest plikiem: trafia do raportu jako błąd, zamiast zniknąć bez śladu
const czyPlik = (v: unknown): v is Blob => typeof Blob !== 'undefined' && v instanceof Blob
const nazwaPliku = (b: Blob) => {
  const n = (b as { name?: unknown }).name
  return typeof n === 'string' ? n : ''
}

export const MSG_BRAK_PLIKOW = 'Wybierz pliki PDF do wgrania.'
export const MSG_ZA_DUZO_PLIKOW = `Na raz najwyżej ${MAX_PLIKOW_PACZKI} plików.`
export const MSG_BLAD_ZAPISU = 'Nie udało się zapisać pliku. Spróbuj wgrać go ponownie.'

/** `%`, `_` i `\\` w kluczu to zwykłe znaki: Prisma zamienia `equals` bez rozróżniania wielkości liter na ILIKE bez ucieczki. */
const doIlike = (k: string) => k.replace(/[\\%_]/g, (z) => `\\${z}`)

/**
 * Produkty firmy, które mogą pasować do nazw plików: SKU równe kluczowi bez względu na wielkość liter albo EAN równy
 * kluczowi. Ostateczne dopasowanie robi `dopasujPliki` (porównanie dokładne).
 */
export async function kandydaciDopasowania(db: PrismaClient, klucze: readonly string[]): Promise<{ id: string; sku: string; ean: string | null }[]> {
  if (!klucze.length) return []
  return db.product.findMany({
    where: { organizationId: organizationIdOf(db), OR: [...klucze.map((k) => ({ sku: { equals: doIlike(k), mode: 'insensitive' as const } })), { ean: { in: [...klucze] } }] },
    select: { id: true, sku: true, ean: true },
  })
}

export async function importujPaczke(
  db: PrismaClient,
  p: { kindId: string; wpisy: readonly unknown[]; actorId: string },
  opts: { env?: Env } = {},
): Promise<WynikPaczki> {
  const pliki = p.wpisy.filter(czyPlik)
  if (!pliki.length) return { ok: false, message: MSG_BRAK_PLIKOW }
  if (pliki.length > MAX_PLIKOW_PACZKI) return { ok: false, message: MSG_ZA_DUZO_PLIKOW }
  // suma z `size`, zanim przeczytamy choć bajt (trasa i tak ucina treść ponad swój limit)
  const razem = pliki.reduce((s, b) => s + b.size, 0)
  if (razem > UPLOAD_REQUEST_MAX_BYTES) return { ok: false, message: 'Pliki są za duże, żeby wgrać je jednym razem: wgraj je w kilku turach.' }
  if (!(await db.printFileKind.findFirst({ where: { id: p.kindId, archivedAt: null }, select: { id: true } }))) return { ok: false, message: MSG_BRAK_RODZAJU }

  const nazwy = pliki.map(nazwaPliku)
  const klucze = [...new Set(nazwy.map(kluczNazwy).filter(Boolean))]
  const produkty = await kandydaciDopasowania(db, klucze)
  const dopasowania = dopasujPliki(nazwy, produkty)

  const wyniki: WynikPlikuImportu[] = []
  for (const [i, d] of dopasowania.entries()) {
    if (pliki[i]!.size === 0) {
      wyniki.push({ nazwa: d.nazwa, stan: 'blad', powod: MSG_PUSTY_PLIK })
      continue
    }
    if (d.stan !== 'dopasowany') {
      wyniki.push(d)
      continue
    }
    try {
      const plik = await readUpload(pliki[i], PLIK_DRUKU_POLICY, { fallbackName: 'plik' })
      if (!plik) {
        wyniki.push({ nazwa: d.nazwa, stan: 'blad', powod: MSG_PUSTY_PLIK })
        continue
      }
      if (!plik.ok) {
        wyniki.push({ nazwa: d.nazwa, stan: 'blad', powod: plik.message.slice(0, 300) })
        continue
      }
      const r = await dodajPlik(db, { productId: d.productId, kindId: p.kindId, fileName: plik.file.fileName, bytes: plik.file.content, actorId: p.actorId }, { env: opts.env })
      wyniki.push(r.ok ? { nazwa: d.nazwa, stan: 'przypiety', productId: d.productId, sku: d.sku, po: d.po, zastapiono: r.zarchiwizowany !== null } : { nazwa: d.nazwa, stan: 'blad', powod: r.message.slice(0, 300) })
    } catch (e) {
      // jeden zły plik nie zatrzymuje paczki; przyczyna do logu serwera, użytkownik dostaje pozycję z błędem
      console.error('[pliki-druku-import] plik', d.nazwa, e)
      wyniki.push({ nazwa: d.nazwa, stan: 'blad', powod: MSG_BLAD_ZAPISU })
    }
  }
  return { ok: true, wyniki }
}
