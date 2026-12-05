// Zamrożona treść faktury i korekty wystawionej poza KSeF (osoba prywatna): kopia `WejscieFa3` z chwili wystawienia
// (nabywca z imieniem, nazwiskiem i adresem, wiersze, sumy), zaszyfrowana tym samym pierścieniem co dane klientów
// (CUSTOMER_DATA_KEYS, AES-256-GCM). AAD = „<firma>:faktura:<id wiersza KsefInvoiceDraft>”, więc szyfrogramu nie da się
// przenieść do innego dokumentu ani innej firmy. Jawny tekst nigdy nie trafia do bazy ani do logów.
// Odszyfrowanie tylko tutaj (strażnik tests/klienci-straznik.test.ts: pierścień kluczy klientów wyłącznie w lib/klienci).
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'
import type { PrismaClient } from '@prisma/client'
import { organizationIdOf } from '../db'
import type { WejscieFa3 } from '../ksef/fa3/typy'
import type { Env } from '../sekrety'
import { BladSzyfruKlienta, kluczeKlientowZEnv } from './szyfr'

export interface SzyfrogramTresci {
  trescCiphertext: Uint8Array<ArrayBuffer>
  trescIv: Uint8Array<ArrayBuffer>
  trescAuthTag: Uint8Array<ArrayBuffer>
  trescKeyVersion: number
}

const bajty = (b: Uint8Array): Uint8Array<ArrayBuffer> => new Uint8Array(b)
const aad = (organizationId: string, draftId: string) => Buffer.from(`${organizationId}:faktura:${draftId}`, 'utf8')

/** Szyfruje treść dokumentu najnowszym kluczem pierścienia; brak klucza = BrakKluczaKlientow (bez danych). */
export function zaszyfrujTrescFaktury(env: Env, organizationId: string, draftId: string, w: WejscieFa3): SzyfrogramTresci {
  const ring = kluczeKlientowZEnv(env)
  const iv = randomBytes(12)
  const c = createCipheriv('aes-256-gcm', ring.keys.get(ring.current)!, iv)
  c.setAAD(aad(organizationId, draftId))
  const ciphertext = Buffer.concat([c.update(JSON.stringify(w), 'utf8'), c.final()])
  return { trescCiphertext: bajty(ciphertext), trescIv: bajty(iv), trescAuthTag: bajty(c.getAuthTag()), trescKeyVersion: ring.current }
}

/** Czy wiersz ma zamrożoną treść (komplet kolumn). */
export function maZamrozonaTresc(d: { trescCiphertext: Uint8Array | null; trescIv: Uint8Array | null; trescAuthTag: Uint8Array | null; trescKeyVersion: number | null }): boolean {
  return !!(d.trescCiphertext && d.trescIv && d.trescAuthTag && d.trescKeyVersion !== null)
}

/** Odszyfrowuje zamrożoną treść. Zły klucz, inna firma albo inny dokument (AAD) = BladSzyfruKlienta bez danych. */
export function odszyfrujTrescFaktury(
  env: Env,
  organizationId: string,
  d: { id: string; trescCiphertext: Uint8Array | null; trescIv: Uint8Array | null; trescAuthTag: Uint8Array | null; trescKeyVersion: number | null },
): WejscieFa3 {
  if (!maZamrozonaTresc(d)) throw new BladSzyfruKlienta(`Dokument ${d.id} nie ma zamrożonej treści`)
  const ring = kluczeKlientowZEnv(env)
  const key = ring.keys.get(d.trescKeyVersion!)
  if (!key) throw new BladSzyfruKlienta(`Treść dokumentu zaszyfrowano kluczem v${d.trescKeyVersion}, którego nie ma w CUSTOMER_DATA_KEYS`)
  let json: string
  try {
    const x = createDecipheriv('aes-256-gcm', key, Buffer.from(d.trescIv!))
    x.setAAD(aad(organizationId, d.id))
    x.setAuthTag(Buffer.from(d.trescAuthTag!))
    json = Buffer.concat([x.update(Buffer.from(d.trescCiphertext!)), x.final()]).toString('utf8')
  } catch {
    throw new BladSzyfruKlienta(`Nie da się odszyfrować treści dokumentu ${d.id} (inny klucz v${d.trescKeyVersion}, inna firma albo uszkodzony wpis)`)
  }
  try {
    const w = JSON.parse(json) as WejscieFa3 & { wytworzono: string }
    return { ...w, wytworzono: new Date(w.wytworzono) }
  } catch {
    throw new BladSzyfruKlienta(`Treść dokumentu ${d.id} ma nieznany kształt`)
  }
}

/** Kolumny zamrożonej treści do wyzerowania (retencja danych klienta). */
export const BEZ_TRESCI = { trescCiphertext: null, trescIv: null, trescAuthTag: null, trescKeyVersion: null } as const

/**
 * Przeszyfrowanie zamrożonych treści faktur firmy (klient `db` tej firmy, RLS) najnowszym kluczem, partiami; część
 * rotacji kluczy danych klientów (`reencryptCustomers`). Zapis warunkowy (ta sama wersja klucza). Wynik to same liczby.
 */
export async function przeszyfrujTresciFaktur(db: PrismaClient, env: Env, partia = 200): Promise<{ przeszyfrowane: number; bledy: number }> {
  const ring = kluczeKlientowZEnv(env)
  const organizationId = organizationIdOf(db)
  let przeszyfrowane = 0
  let bledy = 0
  const pominiete: string[] = []
  for (;;) {
    const rows = await db.ksefInvoiceDraft.findMany({
      where: { trescKeyVersion: { not: null }, NOT: { trescKeyVersion: ring.current }, ...(pominiete.length ? { id: { notIn: pominiete } } : {}) },
      orderBy: { id: 'asc' },
      take: partia,
      select: { id: true, trescCiphertext: true, trescIv: true, trescAuthTag: true, trescKeyVersion: true },
    })
    if (!rows.length) break
    for (const r of rows) {
      try {
        const w = odszyfrujTrescFaktury(env, organizationId, r)
        const u = await db.ksefInvoiceDraft.updateMany({ where: { id: r.id, trescKeyVersion: r.trescKeyVersion }, data: zaszyfrujTrescFaktury(env, organizationId, r.id, w) })
        if (u.count) przeszyfrowane++
        else pominiete.push(r.id)
      } catch (e) {
        bledy++
        pominiete.push(r.id)
        console.warn(`[klienci] przeszyfrowanie treści faktury nie powiodło się: ${r.id}, ${e instanceof Error ? e.name : 'nieznany'}`)
      }
    }
  }
  return { przeszyfrowane, bledy }
}
