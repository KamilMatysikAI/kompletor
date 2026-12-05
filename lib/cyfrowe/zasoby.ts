// Pliki i linki przypięte do produktu bez stanu (DIGITAL): to, co klient dostaje po opłaceniu zamówienia.
//
// Plik leży w magazynie plików firmy (lib/files/magazyn.ts, baza albo S3) pod ścieżką `cyfrowe/<productId>/<assetId>`,
// a wiersz DigitalAsset trzyma nazwę dla klienta, typ i rozmiar. Link to adres https (np. materiał wideo), na który
// strona pobierania przekierowuje po sprawdzeniu tokenu. Nic nie kasujemy: „usuń” = `active: false` + `archivedAt`,
// plik zostaje w magazynie i liczy się do miejsca firmy (jak archiwum zdjęć, lib/files/miejsce.ts), więc limitu
// miejsca nie obejdzie seria wgrań i usunięć. Zamówienia sprzedane wcześniej dostają już tylko aktywne pozycje.
//
// Wszystko na kliencie firmy (RLS). Ekran karty produktu i trasa wgrywania wołają te funkcje (część z ekranami);
// limit rozmiaru pojedynczego pliku i dozwolone typy sprawdza trasa wgrywania, tu tylko miejsce firmy.
import { randomUUID } from 'node:crypto'
import type { DigitalAsset, PrismaClient } from '@prisma/client'
import { organizationIdOf } from '../db'
import { budzetMiejsca } from '../files/miejsce'
import { przygotujZapis, sprawdzKlucz, type KluczPliku } from '../files/magazyn'
import { ALERT_ZNAK_WODNY, kluczAlertuZnaku } from './dostarczenia'
import { WPIS_LINK_DODANY, WPIS_PLIK_DODANY, WPIS_USUNIETY } from './historia'

type Env = Record<string, string | undefined>

export const KATALOG_CYFROWYCH = 'cyfrowe'
export const MAX_NAZWA = 200
export const MAX_URL = 2000

export type WynikZasobu = { ok: true; zasob: DigitalAsset } | { ok: false; message: string }

export const MSG_NIE_DIGITAL = 'Plik albo link można przypiąć tylko do produktu bez stanu (e-book, usługa).'
export const MSG_ZLA_NAZWA = 'Podaj nazwę pliku (do 200 znaków).'
export const MSG_ZLY_LINK = 'Link musi zaczynać się od https:// i nie może zawierać loginu ani hasła.'
export const MSG_PUSTY_PLIK = 'Plik jest pusty.'

/**
 * Limity transakcji zapisu pliku (wzór: lib/sekrety.ts). Przy magazynie „baza” bajty pliku (do 40 MB) idą do bazy
 * w środku transakcji: na bazie w tej samej sieci to ok. 1–2 s, ale przy zdalnej bazie na łączu 20 Mb/s ok. 17 s,
 * a domyślne 5 s klienta bazy przerwałoby zapis. 120 s mieści 40 MB od ok. 3 Mb/s do bazy. Przy magazynie S3
 * transakcja zapisuje tylko wiersze (obiekt idzie do zasobnika wcześniej), więc limit nie gra roli.
 */
export const TRANSAKCJA_ZAPISU_PLIKU = { maxWait: 30_000, timeout: 120_000 } as const

/** Ścieżka pliku w magazynie firmy. */
export const sciezkaZasobu = (productId: string, assetId: string) => `${KATALOG_CYFROWYCH}/${productId}/${assetId}`

/**
 * Nazwa pliku dla klienta: bez katalogów (ostatni człon po `/` albo `\`), bez znaków sterujących i cudzysłowów
 * (trafia do nagłówka Content-Disposition), przycięta do 200 znaków. Pusty wynik = null.
 */
export function bezpiecznaNazwaPliku(nazwa: string): string | null {
  const ostatni = nazwa.split(/[\\/]/).pop() ?? ''
  // eslint-disable-next-line no-control-regex
  const czysta = ostatni.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/"/g, '').replace(/\s+/g, ' ').trim().replace(/^\.+/, '')
  return czysta ? czysta.slice(0, MAX_NAZWA) : null
}

/** Adres linku: tylko https, bez danych logowania w adresie, do 2000 znaków. Zwraca znormalizowany adres albo null. */
export function poprawnyLink(url: string): string | null {
  const v = url.trim()
  if (!v || v.length > MAX_URL) return null
  try {
    const u = new URL(v)
    if (u.protocol !== 'https:' || u.username || u.password || !u.hostname) return null
    const href = u.toString()
    return href.length <= MAX_URL ? href : null
  } catch {
    return null
  }
}

async function produktCyfrowy(db: PrismaClient, productId: string): Promise<boolean> {
  return !!(await db.product.findFirst({ where: { id: productId, kind: 'DIGITAL' }, select: { id: true } }))
}

/**
 * Przypina plik do produktu DIGITAL. Przy magazynie S3 obiekt idzie do zasobnika PRZED transakcją (wysyłka do 100 MB nie
 * trzyma transakcji), a transakcja zapisuje wiersz rejestru, pozycję produktu i wpis w historii; nieudana transakcja
 * usuwa obiekt z zasobnika, więc nie zostaje plik bez wiersza. Przy magazynie „baza” bajty, wiersz i pozycja w jednej
 * transakcji z jawnym limitem czasu (`TRANSAKCJA_ZAPISU_PLIKU`). Brak miejsca w pakiecie = komunikat, nie błąd.
 */
export async function dodajPlik(
  db: PrismaClient,
  p: { productId: string; fileName: string; mime: string; bytes: Buffer; actorId: string },
  opts: { env?: Env } = {},
): Promise<WynikZasobu> {
  const env = opts.env ?? process.env
  const organizationId = organizationIdOf(db)
  if (!(await produktCyfrowy(db, p.productId))) return { ok: false, message: MSG_NIE_DIGITAL }
  const nazwa = bezpiecznaNazwaPliku(p.fileName)
  if (!nazwa) return { ok: false, message: MSG_ZLA_NAZWA }
  if (p.bytes.length === 0) return { ok: false, message: MSG_PUSTY_PLIK }
  const budzet = await budzetMiejsca(db, env)
  if (!budzet.zmiesci(p.bytes.length)) return { ok: false, message: budzet.komunikat() }
  const id = randomUUID()
  const klucz: KluczPliku = { organizationId, sciezka: sciezkaZasobu(p.productId, id) }
  // identyfikator produktu w ścieżce: zły kształt (np. wielkie litery z importu) = błąd programisty, nie zapis obok
  sprawdzKlucz(klucz)
  const mime = (p.mime || 'application/octet-stream').slice(0, 100)
  const zapis = await przygotujZapis(klucz, p.bytes, mime, env)
  let zasob: DigitalAsset
  try {
    zasob = await db.$transaction(async (tx) => {
      await zapis.zapiszWiersz(tx)
      const a = await tx.digitalAsset.create({
        data: { id, productId: p.productId, kind: 'PLIK', fileKey: klucz.sciezka, fileName: nazwa, mime, size: p.bytes.length, actorId: p.actorId },
      })
      await tx.auditLog.create({ data: { entity: 'Product', entityId: p.productId, actorId: p.actorId, after: { trescCyfrowa: WPIS_PLIK_DODANY, zasob: id, nazwa, rozmiar: p.bytes.length } } })
      return a
    }, TRANSAKCJA_ZAPISU_PLIKU)
  } catch (e) {
    await zapis.wycofaj()
    throw e
  }
  return { ok: true, zasob }
}

/** Przypina link https do produktu DIGITAL. `nazwa` = opis widoczny dla klienta na stronie pobierania. */
export async function dodajLink(db: PrismaClient, p: { productId: string; url: string; nazwa: string; actorId: string }): Promise<WynikZasobu> {
  if (!(await produktCyfrowy(db, p.productId))) return { ok: false, message: MSG_NIE_DIGITAL }
  const url = poprawnyLink(p.url)
  if (!url) return { ok: false, message: MSG_ZLY_LINK }
  const nazwa = bezpiecznaNazwaPliku(p.nazwa)
  if (!nazwa) return { ok: false, message: MSG_ZLA_NAZWA }
  const id = randomUUID()
  const zasob = await db.$transaction(async (tx) => {
    const a = await tx.digitalAsset.create({ data: { id, productId: p.productId, kind: 'LINK', url, fileName: nazwa, actorId: p.actorId } })
    // bez adresu w dzienniku: link bywa materiałem płatnym, a dziennik czyta każdy z dostępem do historii
    await tx.auditLog.create({ data: { entity: 'Product', entityId: p.productId, actorId: p.actorId, after: { trescCyfrowa: WPIS_LINK_DODANY, zasob: id, nazwa } } })
    return a
  })
  return { ok: true, zasob }
}

/**
 * „Usuń” z karty produktu: pozycja przestaje być wydawana (także w już wysłanych linkach), plik zostaje w archiwum
 * magazynu. Idempotentne: druga archiwizacja niczego nie zmienia. Zwraca, czy coś zarchiwizowano.
 */
export async function archiwizuj(db: PrismaClient, assetId: string, actorId: string, now = new Date()): Promise<boolean> {
  return db.$transaction(async (tx) => {
    const a = await tx.digitalAsset.findFirst({ where: { id: assetId, active: true }, select: { id: true, productId: true, fileKey: true, fileName: true } })
    if (!a) return false
    const r = await tx.digitalAsset.updateMany({ where: { id: a.id, active: true }, data: { active: false, archivedAt: now } })
    if (!r.count) return false
    if (a.fileKey) await tx.storedFile.updateMany({ where: { key: a.fileKey, archivedAt: null }, data: { archivedAt: now } })
    await tx.auditLog.create({ data: { entity: 'Product', entityId: a.productId, actorId, after: { trescCyfrowa: WPIS_USUNIETY, zasob: a.id, nazwa: a.fileName } } })
    // pozycja nie jest już wydawana, więc alert „plik bez znaku wodnego” przestaje być sprawą do załatwienia;
    // klucz deduplikacji czyszczony jak przy wyłączeniu znaku (zamknięty alert nie blokuje nowego)
    await tx.alert.updateMany({ where: { kind: ALERT_ZNAK_WODNY, dedupeKey: kluczAlertuZnaku(a.id), closedAt: null }, data: { closedAt: now, dedupeKey: null } })
    return true
  })
}

/** Pozycje produktu do karty (najstarsze pierwsze); z archiwum tylko na życzenie. */
export async function listaProduktu(db: PrismaClient, productId: string, opts: { zArchiwum?: boolean } = {}): Promise<DigitalAsset[]> {
  return db.digitalAsset.findMany({ where: { productId, ...(opts.zArchiwum ? {} : { active: true }) }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] })
}
