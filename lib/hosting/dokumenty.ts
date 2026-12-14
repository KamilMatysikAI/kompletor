// Akceptacja dokumentów hostingu: regulamin usługi i umowa powierzenia przetwarzania danych. Właściciel firmy akceptuje
// je przy pierwszym wejściu do panelu, a każda nowa wersja dokumentu wymaga ponownej akceptacji. Zapis: jaki dokument,
// która wersja, kiedy i kto (tabela `DocumentAcceptance`, tylko dopisywanie, plus wpis w historii firmy).
//
// Wyłącznik instancji: działa tylko przy `APP_MODE=hosted` i `DOKUMENTY_AKCEPTACJA=1`, a do tego każdy dokument musi
// mieć wersję i adres (`DOKUMENT_REGULAMIN_WERSJA`, `DOKUMENT_REGULAMIN_URL`, `DOKUMENT_UMOWA_POWIERZENIA_WERSJA`,
// `DOKUMENT_UMOWA_POWIERZENIA_URL`). Domyślnie wyłączone; self-host nigdy niczego tu nie pokazuje ani nie zapisuje.
// Niepełna konfiguracja przy włączonym wyłączniku = akceptacja nieaktywna i jeden wpis w logu (panel działa dalej).
//
// Data wejścia nowej wersji w życie (regulamin § 7 ust. 7): opcjonalne `DOKUMENT_REGULAMIN_OD` i
// `DOKUMENT_UMOWA_POWIERZENIA_OD` (RRRR-MM-DD, początek dnia w Polsce). Firma, która zaakceptowała wcześniejszą wersję
// danego dokumentu, przed tą datą widzi tylko pasek z linkiem do akceptacji i pracuje dalej; od tej daty ekran
// akceptacji zatrzymuje właściciela jak dotąd. Firma bez żadnej akceptacji danego dokumentu: ekran od razu.
//
// Kogo dotyczy: tylko osób z rolą właściciela. Pozostali pracują bez przerwy (nowa wersja regulaminu nie zatrzymuje
// pakowania). Firma z kontem zawieszonym albo zamkniętym nie dostaje ekranu akceptacji (panel i tak tylko czyta).
import type { PrismaClient } from '@prisma/client'
import { appModeOf } from '../db'
import { fromWarsaw } from '../rdzen/kalendarz'
import { tylkoOdczyt, type StanHostingu } from './konto'

type Env = Record<string, string | undefined>

export const DOKUMENTY = ['regulamin', 'umowa-powierzenia'] as const
export type RodzajDokumentu = (typeof DOKUMENTY)[number]

export const NAZWA_DOKUMENTU: Record<RodzajDokumentu, string> = {
  regulamin: 'Regulamin usługi',
  'umowa-powierzenia': 'Umowa powierzenia przetwarzania danych osobowych',
}

const ENV: Record<RodzajDokumentu, { wersja: string; url: string; od: string }> = {
  regulamin: { wersja: 'DOKUMENT_REGULAMIN_WERSJA', url: 'DOKUMENT_REGULAMIN_URL', od: 'DOKUMENT_REGULAMIN_OD' },
  'umowa-powierzenia': { wersja: 'DOKUMENT_UMOWA_POWIERZENIA_WERSJA', url: 'DOKUMENT_UMOWA_POWIERZENIA_URL', od: 'DOKUMENT_UMOWA_POWIERZENIA_OD' },
}

export interface Dokument {
  rodzaj: RodzajDokumentu
  nazwa: string
  wersja: string
  url: string
  /** chwila wejścia bieżącej wersji w życie (null = obowiązuje od razu) */
  od: Date | null
}

export type KonfiguracjaDokumentow = { aktywne: false; powod: string | null } | { aktywne: true; dokumenty: Dokument[] }

const WERSJA_RE = /^[A-Za-z0-9._-]{1,40}$/
const DZIEN_RE = /^(\d{4})-(\d{2})-(\d{2})$/

/** `RRRR-MM-DD` → początek dnia w Polsce; pusty = null; zły format albo nieistniejący dzień = undefined. */
function dzienWejscia(v: string): Date | null | undefined {
  if (!v) return null
  const m = DZIEN_RE.exec(v)
  if (!m) return undefined
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])))
  if (d.toISOString().slice(0, 10) !== v) return undefined
  return fromWarsaw(v, 0)
}

function adres(v: string): string | null {
  try {
    const u = new URL(v)
    return u.protocol === 'https:' || u.protocol === 'http:' ? u.toString() : null
  } catch {
    return null
  }
}

/** Konfiguracja dokumentów z env. `powod` != null = wyłącznik włączony, ale konfiguracja niepełna (do logu). */
export function dokumentyZEnv(env: Env): KonfiguracjaDokumentow {
  if (appModeOf(env) !== 'hosted') return { aktywne: false, powod: null }
  if ((env['DOKUMENTY_AKCEPTACJA'] ?? '').trim() !== '1') return { aktywne: false, powod: null }
  const dokumenty: Dokument[] = []
  for (const rodzaj of DOKUMENTY) {
    const wersja = (env[ENV[rodzaj].wersja] ?? '').trim()
    const url = adres((env[ENV[rodzaj].url] ?? '').trim())
    if (!WERSJA_RE.test(wersja)) return { aktywne: false, powod: `${ENV[rodzaj].wersja}: brak albo zły format (litery, cyfry, kropka, myślnik, do 40 znaków)` }
    if (!url) return { aktywne: false, powod: `${ENV[rodzaj].url}: brak albo zły adres (http/https)` }
    const od = dzienWejscia((env[ENV[rodzaj].od] ?? '').trim())
    if (od === undefined) return { aktywne: false, powod: `${ENV[rodzaj].od}: zły format daty (RRRR-MM-DD)` }
    dokumenty.push({ rodzaj, nazwa: NAZWA_DOKUMENTU[rodzaj], wersja, url, od })
  }
  return { aktywne: true, dokumenty }
}

let zgloszonyPowod: string | null = null

/** Konfiguracja z `process.env`; niepełna przy włączonym wyłączniku = jeden wpis w logu na proces i powód. */
export function dokumentyInstancji(env: Env = process.env): KonfiguracjaDokumentow {
  const k = dokumentyZEnv(env)
  if (!k.aktywne && k.powod && k.powod !== zgloszonyPowod) {
    zgloszonyPowod = k.powod
    console.error(`[dokumenty] DOKUMENTY_AKCEPTACJA=1, ale akceptacja jest nieaktywna: ${k.powod}`)
  }
  return k
}

/** Czy osoba w tej firmie ma zobaczyć ekran akceptacji (bez zapytania do bazy). */
export function akceptacjaDotyczy(k: KonfiguracjaDokumentow, s: { rola: string; hosting: StanHostingu | null | undefined }): k is { aktywne: true; dokumenty: Dokument[] } {
  return k.aktywne && s.rola === 'WLASCICIEL' && !tylkoOdczyt(s.hosting)
}

export interface StanAkceptacji {
  /** dokumenty, bez których akceptacji właściciel nie wejdzie do panelu */
  blokujace: Dokument[]
  /** nowe wersje przed dniem wejścia w życie: pasek z linkiem, panel działa */
  przedTerminem: Dokument[]
}

/**
 * Podział niezaakceptowanych bieżących wersji (czysta funkcja). `zaakceptowane` = akceptacje firmy (dokument,
 * wersja). Nowa wersja dokumentu, którego jakąś wersję firma już zaakceptowała, blokuje dopiero od `od`.
 */
export function podzielDoAkceptacji(dokumenty: readonly Dokument[], zaakceptowane: readonly { dokument: string; wersja: string }[], now: Date): StanAkceptacji {
  const jest = new Set(zaakceptowane.map((r) => `${r.dokument}@${r.wersja}`))
  const wczesniej = new Set(zaakceptowane.map((r) => r.dokument))
  const wynik: StanAkceptacji = { blokujace: [], przedTerminem: [] }
  for (const d of dokumenty) {
    if (jest.has(`${d.rodzaj}@${d.wersja}`)) continue
    if (wczesniej.has(d.rodzaj) && d.od && now.getTime() < d.od.getTime()) wynik.przedTerminem.push(d)
    else wynik.blokujace.push(d)
  }
  return wynik
}

/** Stan akceptacji firmy dla bieżących wersji. Klient firmy (RLS). */
export async function stanAkceptacji(db: PrismaClient, dokumenty: readonly Dokument[], now = new Date()): Promise<StanAkceptacji> {
  if (!dokumenty.length) return { blokujace: [], przedTerminem: [] }
  const rows = await db.documentAcceptance.findMany({ where: { dokument: { in: dokumenty.map((d) => d.rodzaj) } }, distinct: ['dokument', 'wersja'], select: { dokument: true, wersja: true } })
  return podzielDoAkceptacji(dokumenty, rows, now)
}

/** Dokumenty w bieżącej wersji, których firma jeszcze nie zaakceptowała (bez względu na datę wejścia). Klient firmy (RLS). */
export async function doAkceptacji(db: PrismaClient, dokumenty: readonly Dokument[]): Promise<Dokument[]> {
  const s = await stanAkceptacji(db, dokumenty, new Date(0))
  return [...s.blokujace, ...s.przedTerminem]
}

/** Dokumenty, które osoba widziała w formularzu (pole ukryte `wersja-<rodzaj>`); pozostałe zostają bez zmian. */
export function dokumentyZFormularza(dokumenty: readonly Dokument[], pola: { has(name: string): boolean }): Dokument[] {
  return dokumenty.filter((d) => pola.has(`wersja-${d.rodzaj}`))
}

export const MSG_ZMIENIONE = 'W międzyczasie pojawiła się nowa wersja dokumentu. Przeczytaj go jeszcze raz i zaakceptuj.'
export const MSG_BRAK_ZGODY = 'Zaznacz, że akceptujesz oba dokumenty.'

export type WynikAkceptacji = { ok: true; zapisane: number } | { ok: false; message: string }

/**
 * Zapis akceptacji z formularza: `wersje` = wersje, które osoba widziała (pola ukryte). Inna niż bieżąca = odmowa
 * (dokument zmienił się w trakcie). Jedna transakcja: wiersze akceptacji (powtórka = bez zmian) i wpis w historii firmy.
 */
export async function zaakceptujDokumenty(
  db: PrismaClient,
  dokumenty: readonly Dokument[],
  p: { userId: string; email: string; imie: string; wersje: Partial<Record<RodzajDokumentu, string>>; zgoda: boolean; now: Date; ip?: string | null },
): Promise<WynikAkceptacji> {
  if (!p.zgoda) return { ok: false, message: MSG_BRAK_ZGODY }
  for (const d of dokumenty) if (p.wersje[d.rodzaj] !== d.wersja) return { ok: false, message: MSG_ZMIENIONE }
  return db.$transaction(async (tx) => {
    const r = await tx.documentAcceptance.createManyAndReturn({
      data: dokumenty.map((d) => ({ dokument: d.rodzaj, wersja: d.wersja, userId: p.userId, email: p.email, imie: p.imie.slice(0, 120), acceptedAt: p.now, ip: p.ip?.slice(0, 64) ?? null })),
      skipDuplicates: true,
      select: { dokument: true, wersja: true },
    })
    if (r.length > 0) {
      await tx.auditLog.create({
        data: { entity: 'DocumentAcceptance', entityId: p.userId, actorId: p.userId, after: { dokumenty: r.map((d) => ({ dokument: d.dokument, wersja: d.wersja })) } },
      })
    }
    return { ok: true as const, zapisane: r.length }
  })
}

export interface AkceptacjaWidok {
  rodzaj: RodzajDokumentu | string
  nazwa: string
  wersja: string
  kiedy: Date
  /** imię i e-mail osoby, która zaakceptowała */
  kto: string
  /** samo imię (dla osób bez uprawnienia do listy użytkowników) */
  imie: string
  /** wersja aktualna według konfiguracji instancji */
  biezaca: boolean
}

/** Historia akceptacji firmy (ekran Rozliczenia), najnowsze najpierw. */
export async function historiaAkceptacji(db: PrismaClient, k: KonfiguracjaDokumentow, limit = 20): Promise<AkceptacjaWidok[]> {
  const rows = await db.documentAcceptance.findMany({ orderBy: { acceptedAt: 'desc' }, take: limit, select: { dokument: true, wersja: true, acceptedAt: true, imie: true, email: true } })
  const biezace = new Set(k.aktywne ? k.dokumenty.map((d) => `${d.rodzaj}@${d.wersja}`) : [])
  return rows.map((r) => ({
    rodzaj: r.dokument,
    nazwa: (NAZWA_DOKUMENTU as Record<string, string>)[r.dokument] ?? r.dokument,
    wersja: r.wersja,
    kiedy: r.acceptedAt,
    kto: `${r.imie} (${r.email})`,
    imie: r.imie,
    biezaca: biezace.has(`${r.dokument}@${r.wersja}`),
  }))
}
