// Magazyn plików firmy: jeden interfejs (zapisz, czytaj, usuń) i dwie implementacje.
//
//   „baza” (domyślna): bajty w tabeli StoredFile w Postgresie. Prosta instalacja (jedna baza, jedna kopia zapasowa),
//          ten sam model co dotąd zdjęcia w ProductImageData.
//   „s3”:  bajty w zasobniku zgodnym z S3 (MAGAZYN_PLIKOW=s3 i zmienne S3_*, lib/files/s3.ts), w bazie tylko wiersz
//          rejestru. Dla instalacji z wieloma firmami: baza i jej kopie nie rosną o zdjęcia.
//
// Każdy plik ma wiersz w StoredFile (firma, ścieżka, magazyn, rozmiar, typ), także w S3: wiersz to rejestr pliku,
// licznik zajętości firmy (lib/files/miejsce.ts) i strażnik izolacji. Tabela ma RLS, więc klient bazy jednej firmy nie
// widzi wiersza innej, a odczyt z S3 idzie dopiero po znalezieniu wiersza; klucz obiektu w zasobniku zawsze zaczyna się
// od identyfikatora firmy. Odczyt bierze magazyn z wiersza, nie z bieżącej konfiguracji: po przełączeniu instalacji na
// S3 stare pliki w bazie dalej się czytają (przeniesienie: `org.ts pliki-do-magazynu`).
import type { Prisma, PrismaClient } from '@prisma/client'
import { klientS3, konfiguracjaS3, type ObiektyS3 } from './s3'

export type RodzajMagazynu = 'baza' | 's3'
type Db = PrismaClient | Prisma.TransactionClient

/** Plik firmy: identyfikator firmy i ścieżka w jej obrębie (np. `zdjecia/<id>/o`). */
export interface KluczPliku {
  organizationId: string
  sciezka: string
}

export interface Plik {
  bytes: Buffer
  mime: string
}

export interface MagazynPlikow {
  readonly rodzaj: RodzajMagazynu
  /** Zapis albo nadpisanie pliku (ta sama ścieżka = ten sam plik). */
  zapisz(db: Db, k: KluczPliku, bytes: Buffer, mime: string): Promise<void>
  /** Bajty pliku tej firmy albo null (brak pliku albo plik innej firmy). */
  czytaj(db: Db, k: KluczPliku): Promise<Plik | null>
  /** Usuwa plik; true = był. */
  usun(db: Db, k: KluczPliku): Promise<boolean>
}

const ORG_RE = /^[A-Za-z0-9_-]{1,64}$/
const SCIEZKA_RE = /^[a-z0-9][a-z0-9_.-]*(\/[a-z0-9_.-]+)*$/

/** Sprawdza klucz (firma i ścieżka bez „..”, bez ukośnika na początku). Zły klucz = błąd programisty, nie użytkownika. */
export function sprawdzKlucz(k: KluczPliku): void {
  if (!ORG_RE.test(k.organizationId)) throw new Error('magazyn plików: zły identyfikator firmy')
  if (k.sciezka.length > 200 || !SCIEZKA_RE.test(k.sciezka) || k.sciezka.split('/').some((s) => s === '..' || s === '.'))
    throw new Error('magazyn plików: zła ścieżka pliku')
}

/** Klucz obiektu w zasobniku S3: zawsze z identyfikatorem firmy na początku. */
export const kluczObiektu = (k: KluczPliku) => `${k.organizationId}/${k.sciezka}`

const gdzie = (k: KluczPliku) => ({ organizationId_key: { organizationId: k.organizationId, key: k.sciezka } })

/**
 * Bajty bufora jako `Uint8Array` bez kopiowania (widok na tę samą pamięć). Duży plik (do 40 MB) nie dostaje przy zapisie
 * kolejnej kopii tylko po to, żeby zgodził się typ pola `Bytes`. Bufor po zapisie nikt nie zmienia.
 */
const widok = (b: Uint8Array): Uint8Array<ArrayBuffer> => new Uint8Array(b.buffer as ArrayBuffer, b.byteOffset, b.byteLength)
/** Bajty z bazy jako `Buffer` bez kopiowania (widok). */
const buforZ = (b: Uint8Array): Buffer => Buffer.from(b.buffer, b.byteOffset, b.byteLength)

/** Magazyn w bazie: bajty w StoredFile.data. */
export const magazynWBazie: MagazynPlikow = {
  rodzaj: 'baza',
  async zapisz(db, k, bytes, mime) {
    sprawdzKlucz(k)
    const dane = { backend: 'baza', size: bytes.length, mime, data: widok(bytes) }
    await db.storedFile.upsert({ where: gdzie(k), create: { organizationId: k.organizationId, key: k.sciezka, ...dane }, update: dane })
  },
  async czytaj(db, k) {
    sprawdzKlucz(k)
    const r = await db.storedFile.findUnique({ where: gdzie(k), select: { data: true, mime: true } })
    return r?.data ? { bytes: buforZ(r.data), mime: r.mime } : null
  },
  async usun(db, k) {
    sprawdzKlucz(k)
    return (await db.storedFile.deleteMany({ where: { organizationId: k.organizationId, key: k.sciezka } })).count > 0
  },
}

/** Magazyn w zasobniku S3: bajty w obiekcie `<firma>/<ścieżka>`, w bazie wiersz rejestru bez bajtów. */
export function magazynS3(obiekty: ObiektyS3): MagazynPlikow {
  return {
    rodzaj: 's3',
    async zapisz(db, k, bytes, mime) {
      sprawdzKlucz(k)
      // najpierw obiekt, potem wiersz: wiersz bez obiektu byłby plikiem „jest, ale nie da się przeczytać”;
      // obiekt bez wiersza (wiersz się nie zapisał) nadpisze ponowny zapis tej samej ścieżki.
      await obiekty.put(kluczObiektu(k), bytes, mime)
      const dane = { backend: 's3', size: bytes.length, mime, data: null }
      await db.storedFile.upsert({ where: gdzie(k), create: { organizationId: k.organizationId, key: k.sciezka, ...dane }, update: dane })
    },
    async czytaj(db, k) {
      sprawdzKlucz(k)
      // wiersz przez RLS: plik innej firmy nie ma tu wiersza, więc nie ma też odczytu obiektu
      const r = await db.storedFile.findUnique({ where: gdzie(k), select: { backend: true, mime: true } })
      if (!r) return null
      const bytes = await obiekty.get(kluczObiektu(k))
      return bytes ? { bytes, mime: r.mime } : null
    },
    async usun(db, k) {
      sprawdzKlucz(k)
      const byl = (await db.storedFile.deleteMany({ where: { organizationId: k.organizationId, key: k.sciezka } })).count > 0
      // wiersz pierwszy: nieudane usunięcie obiektu zostawia sierotę w zasobniku (bez wpływu na firmę), nie odwrotnie
      if (byl) await obiekty.delete(kluczObiektu(k)).catch((e: unknown) => console.error(`[magazyn] ${kluczObiektu(k)}: usunięcie z zasobnika nieudane: ${e instanceof Error ? e.message : e}`))
      return byl
    },
  }
}

/**
 * Zapis dużego pliku w dwóch krokach, żeby wysyłka bajtów nie trwała w środku transakcji bazy. `przygotujZapis` przy
 * magazynie S3 od razu wysyła obiekt do zasobnika (poza transakcją), a `zapiszWiersz` w transakcji wywołującego zapisuje
 * tylko wiersz rejestru; przy magazynie „baza” bajty idą w `zapiszWiersz` (wtedy transakcja potrzebuje dłuższego limitu
 * czasu, patrz lib/cyfrowe/zasoby.ts). `wycofaj` po nieudanej transakcji usuwa obiekt z zasobnika, żeby nie został plik
 * bez wiersza; błąd usunięcia trafia do logu. Ścieżka musi być nowa (identyfikator w ścieżce), bo wycofanie usuwa
 * obiekt pod tym kluczem.
 */
export interface ZapisPliku {
  zapiszWiersz(db: Db): Promise<void>
  wycofaj(): Promise<void>
}

export async function przygotujZapis(k: KluczPliku, bytes: Buffer, mime: string, env: Record<string, string | undefined> = process.env): Promise<ZapisPliku> {
  sprawdzKlucz(k)
  if (rodzajMagazynu(env) !== 's3') return { zapiszWiersz: (db) => magazynWBazie.zapisz(db, k, bytes, mime), wycofaj: async () => {} }
  const obiekty = obiektyS3(env)
  await obiekty.put(kluczObiektu(k), bytes, mime)
  return {
    async zapiszWiersz(db) {
      const dane = { backend: 's3', size: bytes.length, mime, data: null }
      await db.storedFile.upsert({ where: gdzie(k), create: { organizationId: k.organizationId, key: k.sciezka, ...dane }, update: dane })
    },
    async wycofaj() {
      await obiekty.delete(kluczObiektu(k)).catch((e: unknown) => console.error(`[magazyn] ${kluczObiektu(k)}: wycofanie z zasobnika nieudane: ${e instanceof Error ? e.message : e}`))
    },
  }
}

/** Magazyn nowych plików z konfiguracji: MAGAZYN_PLIKOW = „baza” (domyślnie) albo „s3”. */
export function rodzajMagazynu(env: Record<string, string | undefined> = process.env): RodzajMagazynu {
  const v = (env['MAGAZYN_PLIKOW'] ?? '').trim() || 'baza'
  if (v !== 'baza' && v !== 's3') throw new Error(`MAGAZYN_PLIKOW musi być „baza” albo „s3”, jest „${v}”`)
  return v
}

let obiektyTestowe: ObiektyS3 | null = null
let obiektyZEnv: { env: Record<string, string | undefined>; obiekty: ObiektyS3 } | null = null

/** Tylko testy: atrapa zasobnika zamiast klienta z env (null = z powrotem env). */
export function ustawObiektyS3DoTestow(o: ObiektyS3 | null): void {
  obiektyTestowe = o
}

function obiektyS3(env: Record<string, string | undefined>): ObiektyS3 {
  if (obiektyTestowe) return obiektyTestowe
  if (obiektyZEnv?.env !== env) obiektyZEnv = { env, obiekty: klientS3(konfiguracjaS3(env)) }
  return obiektyZEnv.obiekty
}

/** Implementacja danego rodzaju (odczyt i usunięcie biorą rodzaj z wiersza pliku). */
export function magazyn(rodzaj: RodzajMagazynu, env: Record<string, string | undefined> = process.env): MagazynPlikow {
  return rodzaj === 's3' ? magazynS3(obiektyS3(env)) : magazynWBazie
}

/** Magazyn, do którego idą nowe pliki. */
export const magazynZapisu = (env: Record<string, string | undefined> = process.env) => magazyn(rodzajMagazynu(env), env)

/** Odczyt pliku z magazynu, w którym leży (wg wiersza rejestru). */
export async function czytajPlik(db: Db, k: KluczPliku, env: Record<string, string | undefined> = process.env): Promise<Plik | null> {
  sprawdzKlucz(k)
  const r = await db.storedFile.findUnique({ where: gdzie(k), select: { backend: true } })
  if (!r) return null
  return magazyn(r.backend === 's3' ? 's3' : 'baza', env).czytaj(db, k)
}

/** Usunięcie pliku z magazynu, w którym leży. */
export async function usunPlik(db: Db, k: KluczPliku, env: Record<string, string | undefined> = process.env): Promise<boolean> {
  sprawdzKlucz(k)
  const r = await db.storedFile.findUnique({ where: gdzie(k), select: { backend: true } })
  if (!r) return false
  return magazyn(r.backend === 's3' ? 's3' : 'baza', env).usun(db, k)
}
