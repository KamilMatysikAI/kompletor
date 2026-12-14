// Ustawienia „Płatności online (PayU)” firmy: część jawna w `Organization.settings.platnosciOnline.payu` (włącznik,
// punkt płatności, środowisko testowe, ważność linku), klucze jako sekrety firmy (lib/sekrety.ts, AES-256-GCM w
// IntegrationSecret): drugi klucz (podpis powiadomień), identyfikator i sekret klienta OAuth. Klucze nigdy nie
// wracają do przeglądarki: odczyt dla ekranu zwraca tylko „jest / brak”.
//
// Bez zapasowego odczytu kluczy z env (inaczej niż BaseLinker w self-hoście): trasa powiadomień jest publiczna
// i wskazuje firmę po identyfikatorze próby, więc klucze muszą należeć do konkretnej firmy w bazie.
// Ekran ustawień (Ustawienia → Integracje i agenci AI → Integracje → Płatności online (PayU)) buduje część 2 zadania na kontrakcie z tego pliku.
import type { Prisma, PrismaClient } from '@prisma/client'
import { organizationIdOf } from '../db'
import { obiekt } from '../pomocniki/json'
import { resolveSecrets, zapiszSekretTx, zaszyfrujSekret, type Env } from '../sekrety'
import { konfiguracjaKompletna, type KonfiguracjaPayu } from './payu'

/** Nazwy sekretów firmy z kluczami PayU. */
export const SEKRETY_PAYU = { secondKey: 'PAYU_SECOND_KEY', clientId: 'PAYU_CLIENT_ID', clientSecret: 'PAYU_CLIENT_SECRET' } as const
const NAZWY_SEKRETOW = Object.values(SEKRETY_PAYU)

/** Klucz w `Organization.settings` i wpis dziennika zmian. */
export const KLUCZ_USTAWIEN = 'platnosciOnline'
export const AUDIT_USTAWIENIA_PAYU = 'Organization.platnosciOnline'

export const WAZNOSC_DNI_DOMYSLNA = 14
export const WAZNOSC_DNI_MIN = 1
export const WAZNOSC_DNI_MAX = 90

/** Część jawna ustawień (bez kluczy). */
export interface UstawieniaPayu {
  wlaczone: boolean
  posId: string
  sandbox: boolean
  waznoscDni: number
}

/** Ustawienia dla ekranu: część jawna i to, które klucze są zapisane (bez wartości). */
export interface UstawieniaPayuDoEkranu extends UstawieniaPayu {
  klucze: { secondKey: boolean; clientId: boolean; clientSecret: boolean }
  /** Komplet: punkt płatności i trzy klucze zapisane (włączyć można tylko komplet). */
  kompletne: boolean
}

const waznosc = (v: unknown): number => {
  const n = Number(v)
  return Number.isInteger(n) && n >= WAZNOSC_DNI_MIN && n <= WAZNOSC_DNI_MAX ? n : WAZNOSC_DNI_DOMYSLNA
}

/** Część jawna z `Organization.settings` (brak, zły kształt = wyłączone z wartościami domyślnymi). */
export function parseUstawieniaPayu(settings: unknown): UstawieniaPayu {
  const p = obiekt(obiekt(obiekt(settings)[KLUCZ_USTAWIEN])['payu'])
  return {
    wlaczone: p['wlaczone'] === true,
    posId: typeof p['posId'] === 'string' ? p['posId'] : '',
    sandbox: p['sandbox'] === true,
    waznoscDni: waznosc(p['waznoscDni']),
  }
}

/** Ustawienia firmy klienta `db` do ekranu (klucze tylko jako „jest / brak”). */
export async function czytajUstawieniaPayu(db: PrismaClient): Promise<UstawieniaPayuDoEkranu> {
  const [org, sekrety] = await Promise.all([
    db.organization.findFirst({ select: { settings: true } }),
    db.integrationSecret.findMany({ where: { name: { in: [...NAZWY_SEKRETOW] }, channel: null }, select: { name: true } }),
  ])
  const u = parseUstawieniaPayu(org?.settings)
  const jest = new Set(sekrety.map((s) => s.name))
  const klucze = { secondKey: jest.has(SEKRETY_PAYU.secondKey), clientId: jest.has(SEKRETY_PAYU.clientId), clientSecret: jest.has(SEKRETY_PAYU.clientSecret) }
  return { ...u, klucze, kompletne: !!u.posId && klucze.secondKey && klucze.clientId && klucze.clientSecret }
}

/**
 * Pełna konfiguracja PayU firmy klienta `db` (z odszyfrowanymi kluczami) albo null, gdy moduł wyłączony albo
 * konfiguracja niepełna. `nawetWylaczona` = także przy wyłączonym module (powiadomienie o płatności rozpoczętej przed
 * wyłączeniem i „Sprawdź połączenie” przed włączeniem). Wartości nie wychodzą poza wołającego.
 */
export async function konfiguracjaPayu(db: PrismaClient, env: Env = process.env, o: { nawetWylaczona?: boolean } = {}): Promise<KonfiguracjaPayu | null> {
  const org = await db.organization.findFirst({ select: { settings: true } })
  const u = parseUstawieniaPayu(org?.settings)
  if (!u.wlaczone && !o.nawetWylaczona) return null
  if (!u.posId) return null
  const s = await resolveSecrets(db, NAZWY_SEKRETOW, { env, envFallback: false })
  const k = { posId: u.posId, sandbox: u.sandbox, waznoscDni: u.waznoscDni, secondKey: s[SEKRETY_PAYU.secondKey] ?? '', clientId: s[SEKRETY_PAYU.clientId] ?? '', clientSecret: s[SEKRETY_PAYU.clientSecret] ?? '' }
  return konfiguracjaKompletna(k) ? k : null
}

/** Czy moduł jest włączony i kompletny (przycisk „Link do płatności” na karcie, automaty maili). Bez odszyfrowania. */
export async function modulPayuGotowy(db: PrismaClient): Promise<boolean> {
  const u = await czytajUstawieniaPayu(db)
  return u.wlaczone && u.kompletne
}

/** Dane z formularza ustawień. Puste pole klucza = bez zmiany zapisanego klucza. */
export interface ZmianaUstawienPayu {
  wlaczone: unknown
  posId: unknown
  sandbox: unknown
  waznoscDni: unknown
  secondKey?: unknown
  clientId?: unknown
  clientSecret?: unknown
}

export type WynikZapisuPayu = { ok: true; ustawienia: UstawieniaPayuDoEkranu } | { ok: false; blad: string }

const POS_RE = /^[0-9]{1,20}$/
const KLUCZ_RE = /^[A-Za-z0-9._-]{1,200}$/
const tak = (v: unknown) => v === true || v === 'on' || v === 'tak' || v === '1' || v === 'true'
const tekst = (v: unknown) => (typeof v === 'string' ? v.trim() : '')

/**
 * Zapis ustawień i kluczy w jednej transakcji pod blokadą wiersza firmy (jak lib/firma/zmiana-ustawien.ts), ślad
 * w AuditLog bez wartości kluczy (tylko nazwy zmienionych). Włączenie wymaga kompletu: punkt płatności i trzy klucze
 * (zapisane wcześniej albo podane teraz). Komunikaty błędów dla ekranu, po polsku.
 */
export async function zapiszUstawieniaPayu(db: PrismaClient, z: ZmianaUstawienPayu, actorId: string, env: Env = process.env): Promise<WynikZapisuPayu> {
  const posId = tekst(z.posId)
  if (posId && !POS_RE.test(posId)) return { ok: false, blad: 'Identyfikator punktu płatności (POS ID) to same cyfry z panelu PayU.' }
  const dniTxt = tekst(z.waznoscDni)
  const dni = dniTxt === '' ? WAZNOSC_DNI_DOMYSLNA : Number(dniTxt)
  if (!Number.isInteger(dni) || dni < WAZNOSC_DNI_MIN || dni > WAZNOSC_DNI_MAX) return { ok: false, blad: `Ważność linku: liczba dni od ${WAZNOSC_DNI_MIN} do ${WAZNOSC_DNI_MAX}.` }
  const nowe: Partial<Record<keyof typeof SEKRETY_PAYU, string>> = {}
  for (const pole of Object.keys(SEKRETY_PAYU) as (keyof typeof SEKRETY_PAYU)[]) {
    const v = tekst(z[pole])
    if (!v) continue
    if (!KLUCZ_RE.test(v)) return { ok: false, blad: 'Klucz PayU ma niedozwolone znaki. Skopiuj go jeszcze raz z panelu PayU (bez spacji).' }
    nowe[pole] = v
  }
  const wlaczone = tak(z.wlaczone)
  const sandbox = tak(z.sandbox)
  const organizationId = organizationIdOf(db)
  // szyfrowanie przed transakcją: brak klucza głównego = czytelny błąd, nic nie zapisane
  let zaszyfrowane: [string, ReturnType<typeof zaszyfrujSekret>][]
  try {
    zaszyfrowane = Object.entries(nowe).map(([pole, v]) => {
      const nazwa = SEKRETY_PAYU[pole as keyof typeof SEKRETY_PAYU]
      return [nazwa, zaszyfrujSekret(env, organizationId, nazwa, null, v!)]
    })
  } catch {
    return { ok: false, blad: 'Serwer nie ma klucza szyfrowania sekretów, więc kluczy PayU nie da się zapisać. Zgłoś to administratorowi.' }
  }
  const blad = await db.$transaction(async (tx) => {
    const rows = await tx.$queryRaw<{ settings: Prisma.JsonValue }[]>`SELECT settings FROM "Organization" WHERE id = ${organizationId} FOR UPDATE`
    if (!rows[0]) throw new Error('Brak firmy klienta')
    const ustawienia = obiekt(rows[0].settings) as Record<string, Prisma.JsonValue>
    const przed = parseUstawieniaPayu(ustawienia)
    const zapisane = new Set((await tx.integrationSecret.findMany({ where: { name: { in: [...NAZWY_SEKRETOW] }, channel: null }, select: { name: true } })).map((s) => s.name))
    const komplet = !!posId && (Object.keys(SEKRETY_PAYU) as (keyof typeof SEKRETY_PAYU)[]).every((p) => nowe[p] || zapisane.has(SEKRETY_PAYU[p]))
    if (wlaczone && !komplet) return 'Do włączenia potrzebny jest identyfikator punktu płatności i trzy klucze z panelu PayU.'
    for (const [nazwa, dane] of zaszyfrowane) await zapiszSekretTx(tx, organizationId, nazwa, null, dane)
    const po: UstawieniaPayu = { wlaczone, posId, sandbox, waznoscDni: dni }
    const sekcja = obiekt(ustawienia[KLUCZ_USTAWIEN]) as Record<string, Prisma.JsonValue>
    await tx.organization.update({ where: { id: organizationId }, data: { settings: { ...ustawienia, [KLUCZ_USTAWIEN]: { ...sekcja, payu: { ...po } } } as Prisma.InputJsonValue } })
    await tx.auditLog.create({
      data: { entity: AUDIT_USTAWIENIA_PAYU, entityId: organizationId, actorId, before: { ...przed }, after: { ...po, zmienioneKlucze: zaszyfrowane.map(([n]) => n) } },
    })
    return null
  })
  if (blad) return { ok: false, blad }
  return { ok: true, ustawienia: await czytajUstawieniaPayu(db) }
}
