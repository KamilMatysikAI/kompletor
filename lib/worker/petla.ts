// Pętla workera dla wielu firm. Kod systemowy: kolejka Job jest wspólna (klient systemowy bierze
// zadanie dowolnej firmy przez FOR UPDATE SKIP LOCKED), a handler dostaje klienta TEJ firmy (RLS). Awaria jednej
// firmy — błąd handlera, zła konfiguracja, brak klucza — kończy się błędem jej zadania (Job.lastError), a
// harmonogram i zadania pozostałych firm idą dalej (try/catch per firma i per zadanie).
import type { Channel, Prisma, PrismaClient } from '@prisma/client'
import { DEFAULT_CHANNEL_ADAPTER } from '../adaptery'
import { defaultRegistry } from '../adaptery/domyslne'
import type { AdapterRegistry } from '../adaptery/rejestr'
import { blConfigured } from '../cien/harmonogram'
import { OrgClientCache, orgClientLimitsOf, type ClientOpts, type OrgClientLimits } from '../db'
import { envSecretsAllowed, listActiveOrganizations, type OrgRef } from '../organizacje'
import type { Env } from '../sekrety'
import { type ClaimedJob, claimNext, complete, enqueue, fail, odswiezBlokade, release } from './kolejka'
import type { Handler } from './zadania'
import { feedyFirmy } from '../produkty/zdjecia-feed'

/**
 * Klienci firm workera: na żądanie, z górnym limitem i zamykaniem nieaktywnych (pula 3 na firmę). Limity z env
 * (`DB_ORG_CLIENTS_MAX`, `DB_ORG_CLIENT_IDLE_MS`), w testach podawane jawnie.
 */
export class OrgClients extends OrgClientCache {
  constructor(opts: ClientOpts = {}, limits: Partial<OrgClientLimits> = {}) {
    super({ ...orgClientLimitsOf(process.env, opts.poolMax ?? 3), ...limits }, opts)
  }
}

export interface WorkerDeps {
  system: PrismaClient
  orgs: OrgClients
  handlers: Record<string, Handler>
  env: Env
  workerId: string
  log?: (s: string) => void
  /** rejestr adapterów do warunków harmonogramu zależnych od zdolności konta (domyślnie rejestr aplikacji). */
  registry?: AdapterRegistry
}

let rejestrDomyslny: AdapterRegistry | null = null

/**
 * Czy wśród kont firmy jest konto, którego adapter deklaruje `stock.import.status` (wynik importu stanów czytany po
 * przyjęciu). Decyduje manifest z rejestru (klucz adaptera konta, pusty = domyślny dla kanału), nie nazwa kanału.
 */
export function kontoZWynikiemImportu(konta: readonly { channel: Channel; adapterKey: string | null }[], registry: AdapterRegistry): boolean {
  return konta.some((k) => registry.get(k.adapterKey || DEFAULT_CHANNEL_ADAPTER[k.channel])?.manifest.capabilities.includes('stock.import.status') ?? false)
}

export interface ScheduleEntry {
  kind: string
  everyMs: number
  /** Payload zadania okresowego (np. import katalogu bez sprzedaży: `{ salesDays: 0 }`). */
  payload?: Prisma.InputJsonValue
  /** Zadanie tylko dla firmy z tą integracją (np. porównanie z BL); bez niej nie powstaje wiersz `Job`. */
  // „empik” = firma z aktywnym kontem Empik; „feed” = firma z adresem feedu produktowego; „import-stanow” = firma z aktywnym
  // kontem kanału, którego adapter (manifest w rejestrze) deklaruje `stock.import.status` (`kontoZWynikiemImportu`)
  requires?: 'baselinker' | 'empik' | 'feed' | 'import-stanow'
  /**
   * Chwila ostatniego udanego przebiegu zapisana w bazie firmy (`null` = brak). Z nią pierwszy okres po starcie procesu
   * liczy się od tego przebiegu, nie od startu: seria wdrożeń nie robi serii pełnych przebiegów.
   */
  ostatniUdany?: (db: PrismaClient) => Promise<Date | null>
}

/** Jak długo pamiętamy, czy firma ma BL: bez tego `cien-bl-faktury` co 2 min = 2 zapytania na firmę. */
export const BL_CONFIGURED_TTL_MS = 10 * 60_000

export type BlConfiguredCache = Map<string, { at: number; value: boolean }>

/** Wynik `compute` dla firmy z pamięci młodszej niż TTL, inaczej liczony od nowa. Błąd nie jest pamiętany. */
export async function cachedBlConfigured(cache: BlConfiguredCache, organizationId: string, nowMs: number, compute: () => Promise<boolean>): Promise<boolean> {
  const hit = cache.get(organizationId)
  if (hit && nowMs - hit.at < BL_CONFIGURED_TTL_MS) return hit.value
  const value = await compute()
  cache.set(organizationId, { at: nowMs, value })
  return value
}

/**
 * Pamięć `blConfigured` związana z mapą `lastPlanned` wywołującego: pętla workera trzyma jedną mapę przez cały proces
 * (pamięć trwa), a każde wywołanie z nową mapą (testy, jednorazowe planowanie) liczy od nowa.
 */
const blCaches = new WeakMap<Map<string, number>, BlConfiguredCache>()

export async function activeOrganizations(deps: WorkerDeps): Promise<OrgRef[]> {
  return listActiveOrganizations(deps.system)
}

/**
 * Harmonogram: zadania okresowe każdej firmy (dedupeKey w obrębie firmy — nie piętrzą się). Błąd jednej firmy
 * (np. baza odrzuca jej zapis) zostaje w wyniku i logu, reszta firm dostaje swoje zadania.
 */
export async function planSchedule(
  deps: WorkerDeps,
  orgs: OrgRef[],
  schedule: ScheduleEntry[],
  lastPlanned: Map<string, number>,
  nowMs = Date.now(),
): Promise<{ planned: number; errors: string[] }> {
  let planned = 0
  const errors: string[] = []
  let activeCount: number | null = null
  let blCache = blCaches.get(lastPlanned)
  if (!blCache) blCaches.set(lastPlanned, (blCache = new Map()))
  let slady = sladyPlanu.get(lastPlanned)
  if (!slady) sladyPlanu.set(lastPlanned, (slady = new Map()))
  for (const org of orgs) {
    for (const h of schedule) {
      const key = `${org.id}:${h.kind}`
      if (h.ostatniUdany && !lastPlanned.has(key)) {
        // pierwszy obrót procesu dla tej firmy: okres od ostatniego udanego przebiegu w bazie (błąd odczytu = jak dawniej, od razu)
        try {
          const t = await h.ostatniUdany(deps.orgs.get(org.id))
          if (t) lastPlanned.set(key, t.getTime())
        } catch (e) {
          deps.log?.(`[worker] ${org.slug}: ostatni przebieg ${h.kind}: ${e instanceof Error ? e.message : String(e)}`)
        }
      }
      if (nowMs - (lastPlanned.get(key) ?? 0) < h.everyMs) {
        // przed końcem okresu: zadanie tego okresu mogło przepaść bez pracy (porzucone przez wykonawcę)
        const slad = slady.get(key)
        if (!slad || h.everyMs <= PONOWIENIE_ZGUBIONEGO_MS || nowMs - slad.sprawdzone < PONOWIENIE_ZGUBIONEGO_MS) continue
        slad.sprawdzone = nowMs
        try {
          if (await ponowZgubione(deps.orgs.get(org.id), h, slad)) {
            planned++
            deps.log?.(`[worker] ${org.slug}: ${h.kind} porzucone przez wykonawcę bez wykonania, ponowione (${slad.ponowienia}/${LIMIT_PONOWIEN_W_OKRESIE} w tym okresie)`)
          }
        } catch (e) {
          const msg = `${org.slug}: ponowienie ${h.kind}: ${e instanceof Error ? e.message : String(e)}`
          errors.push(msg)
          deps.log?.(`[worker] ${msg}`)
        }
        continue
      }
      try {
        // krok 7: zadania BL tylko dla firm z tokenem i inventory BL — inaczej handler i tak
        // kończy cicho, a co 10 min powstawałby pusty wiersz kolejki. Wynik pamiętany per firma przez BL_CONFIGURED_TTL_MS.
        if (h.requires === 'baselinker') {
          const ok = await cachedBlConfigured(blCache, org.id, nowMs, async () => {
            activeCount ??= await deps.system.organization.count({ where: { active: true } })
            return blConfigured(deps.orgs.get(org.id), { env: deps.env, envFallback: envSecretsAllowed(deps.env, org, activeCount) })
          })
          if (!ok) {
            lastPlanned.set(key, nowMs)
            continue
          }
        }
        // przyjmowanie zamówień Empiku tylko dla firm z aktywnym kontem Empik
        if (h.requires === 'empik') {
          const ok = await cachedBlConfigured(blCache, `${org.id}:empik`, nowMs, async () => (await deps.orgs.get(org.id).channelConfig.count({ where: { channel: 'EMPIK', active: true } })) > 0)
          if (!ok) {
            lastPlanned.set(key, nowMs)
            continue
          }
        }
        // wynik importów stanów tylko dla firm z aktywnym kontem, którego adapter podaje ten wynik (zdolność, nie kanał)
        if (h.requires === 'import-stanow') {
          const registry = deps.registry ?? (rejestrDomyslny ??= defaultRegistry())
          const ok = await cachedBlConfigured(blCache, `${org.id}:import-stanow`, nowMs, async () =>
            kontoZWynikiemImportu(await deps.orgs.get(org.id).channelConfig.findMany({ where: { active: true }, select: { channel: true, adapterKey: true } }), registry),
          )
          if (!ok) {
            lastPlanned.set(key, nowMs)
            continue
          }
        }
        // zdjęcia z feedu tylko dla firm z adresem feedu w ustawieniach
        if (h.requires === 'feed') {
          const ok = await cachedBlConfigured(blCache, `${org.id}:feed`, nowMs, async () => (await feedyFirmy(deps.orgs.get(org.id))).length > 0)
          if (!ok) {
            lastPlanned.set(key, nowMs)
            continue
          }
        }
        const z = await zaplanujOkresowe(deps.orgs.get(org.id), h)
        lastPlanned.set(key, nowMs)
        slady.set(key, { jobId: z.id, ponowienia: 0, sprawdzone: nowMs })
        if (z.nowe) planned++
      } catch (e) {
        const msg = `${org.slug}: harmonogram ${h.kind}: ${e instanceof Error ? e.message : String(e)}`
        errors.push(msg)
        deps.log?.(`[worker] ${msg}`)
      }
    }
  }
  return { planned, errors }
}

/**
 * Po ilu ms od zaplanowania (i potem co tyle) harmonogram sprawdza, czy zadanie okresowe tego okresu nie przepadło bez
 * wykonania pracy. Zadania z okresem nie dłuższym niż ta zwłoka i tak wracają same w następnym okresie.
 */
export const PONOWIENIE_ZGUBIONEGO_MS = 5 * 60_000

/** Najwyżej tyle ponowień zgubionego zadania w jednym okresie: trwała przyczyna nie zamienia się w pętlę pełnych przebiegów. */
export const LIMIT_PONOWIEN_W_OKRESIE = 2

/**
 * Początek `lastError`, z jakim kolejka zamyka zadanie porzucone przez wykonawcę (`reapStale`: martwy albo wyłączony
 * worker, przy `maxAttempts: 1` od razu FAILED). Praca nie została wykonana z przyczyny wykonawcy, nie danych, więc
 * ponowienie jest tym samym przebiegiem, który harmonogram i tak by zlecił. Błąd zgłoszony przez sam handler (dane,
 * konfiguracja, odmowa źródła) nie jest ponawiany: wraca dopiero w następnym okresie.
 */
export const BLAD_PORZUCENIA = 'porzucone przez worker'

/** Ślad ostatniego zaplanowania zadania okresowego firmy (pamięć procesu, jak `lastPlanned`). */
interface SladPlanu {
  jobId: string | null
  ponowienia: number
  sprawdzone: number
}

/** Ślady związane z mapą `lastPlanned` wywołującego (jak `blCaches`): nowa mapa = nowy proces bez śladów. */
const sladyPlanu = new WeakMap<Map<string, number>, Map<string, SladPlanu>>()

const kluczHarmonogramu = (kind: string) => `harmonogram:${kind}`

/**
 * Zakłada zadanie okresowe (jedna próba, `dedupeKey` harmonogramu). Gdy klucz trzyma już zadanie w kolejce albo w toku,
 * zwraca jego id (`nowe: false`). Gdy klucz został na zadaniu zakończonym (DONE/FAILED; kolejka czyści go przy
 * zakończeniu, więc zostaje tylko po ręcznej zmianie stanu poza nią), bez tego harmonogram nie założyłby zadania
 * nigdy: klucz jest zdejmowany z zakończonego wiersza i zadanie zakładane od nowa.
 */
export async function zaplanujOkresowe(db: PrismaClient, h: ScheduleEntry): Promise<{ id: string | null; nowe: boolean }> {
  const dedupeKey = kluczHarmonogramu(h.kind)
  const opts = { dedupeKey, maxAttempts: 1 }
  const id = await enqueue(db, h.kind, h.payload ?? null, opts)
  if (id) return { id, nowe: true }
  const trzyma = await db.job.findFirst({ where: { dedupeKey }, select: { id: true, status: true } })
  if (trzyma && (trzyma.status === 'PENDING' || trzyma.status === 'RUNNING')) return { id: trzyma.id, nowe: false }
  if (trzyma) await db.job.updateMany({ where: { id: trzyma.id, status: { in: ['DONE', 'FAILED'] } }, data: { dedupeKey: null } })
  const id2 = await enqueue(db, h.kind, h.payload ?? null, opts)
  return { id: id2, nowe: id2 !== null }
}

/**
 * Ponowienie zadania okresowego, które w tym okresie przepadło bez pracy: zadanie ze śladu skończyło FAILED z błędem
 * porzucenia (`BLAD_PORZUCENIA`). Najwyżej `LIMIT_PONOWIEN_W_OKRESIE` razy na okres; zadanie zrobione, zakończone
 * błędem handlera albo usunięte kończy śledzenie do następnego okresu. Zwraca, czy założono nowe zadanie.
 */
async function ponowZgubione(db: PrismaClient, h: ScheduleEntry, slad: SladPlanu): Promise<boolean> {
  if (!slad.jobId || slad.ponowienia >= LIMIT_PONOWIEN_W_OKRESIE) return false
  const job = await db.job.findUnique({ where: { id: slad.jobId }, select: { status: true, lastError: true } })
  if (job && (job.status === 'PENDING' || job.status === 'RUNNING')) return false
  if (!job || job.status !== 'FAILED' || !job.lastError?.startsWith(BLAD_PORZUCENIA)) {
    slad.jobId = null
    return false
  }
  const z = await zaplanujOkresowe(db, h)
  slad.ponowienia++
  slad.jobId = z.id
  return z.nowe
}

export type JobOutcome =
  | { kind: 'NONE' }
  | { kind: 'DONE' | 'RETRY' | 'FAILED' | 'RELEASED' | 'LOST'; jobId: string; organizationId: string; jobKind: string; error?: string }

/** Opóźnienie ponownego wzięcia zadania firmy, której worker jeszcze nie widzi (lista firm odświeżana co 60 s). */
export const RELEASE_DELAY_MS = 30_000

/**
 * Jedno zadanie z kolejki wszystkich firm, wykonane klientem jego firmy. `orgs` to ostatnio znana lista aktywnych
 * firm; firma spoza niej (np. założona przed chwilą) → świeży odczyt listy, a gdy dalej jej nie ma, zadanie wraca do
 * kolejki bez zużycia próby (claimNext i tak bierze tylko zadania firm aktywnych).
 * Fallback kluczy z env liczy WSZYSTKIE aktywne firmy w bazie, nie te, które akurat przeszły weryfikację.
 */
export async function runNextJob(deps: WorkerDeps, orgs: OrgRef[], opts: RunOpts = {}): Promise<JobOutcome> {
  const job = await claimNext(deps.system, opts.lockedBy ?? deps.workerId, { dlugie: opts.dlugie ?? true })
  if (!job) return { kind: 'NONE' }
  return executeJob(deps, orgs, job, opts)
}

export interface RunOpts {
  /** znacznik tego pobrania w `Job.lockedBy` (pula: osobny na każde pobranie); domyślnie `deps.workerId` */
  lockedBy?: string
  /** `false` = tylko zadania krótkie (pula nie ma miejsca na długie) */
  dlugie?: boolean
  /** co ile odświeżać `lockedAt` w trakcie wykonania (sygnał życia); brak = bez odświeżania */
  heartbeatMs?: number
  /** sterowanie z puli przy zatrzymaniu workera (`KontrolaZadania`) */
  kontrola?: KontrolaZadania
}

/**
 * Sterowanie zadaniem w toku przy zatrzymaniu workera. `bezSygnalu` = sygnał życia przestaje odświeżać `lockedAt`
 * (zadanie i tak zostanie oddane kolejce, a gdyby proces zginął przed oddaniem, porzucenie liczy się od sygnału
 * zatrzymania). `przerwij` ustawia `executeJob`: po oddaniu zadania kolejce wynik się nie liczy (LOST), a handler
 * dostaje przerwany `signal`, jak po utracie blokady.
 */
export interface KontrolaZadania {
  bezSygnalu?: boolean
  przerwij?: () => void
}

/**
 * Wykonanie pobranego zadania. Z `heartbeatMs` wykonawca co tyle odświeża `lockedAt`; gdy odświeżenie nie znajdzie
 * zadania (uznane za porzucone i oddane kolejce), wynik nie jest zapisywany (`LOST`): zadaniem rządzi już kolejka.
 * Handler dostaje wtedy przerwany `signal`: zadania wielopozycyjne (akcje masowe, oferty masowo, import, przeprowadzka)
 * kończą przed kolejną pozycją albo przed zapisem, ale pozycja już rozpoczęta (faktura, etykieta, zapis do kanału)
 * może się dokończyć, a zadanie jednopozycyjne wykonuje się do końca. Przed podwójnym skutkiem chroni wtedy
 * idempotencja handlera (wynik pozycji w akcji masowej, blokady na zamówienie).
 */
export async function executeJob(deps: WorkerDeps, orgs: OrgRef[], job: ClaimedJob, opts: RunOpts = {}): Promise<JobOutcome> {
  const base = { jobId: job.id, organizationId: job.organizationId, jobKind: job.kind }
  const abort = new AbortController()
  let lost = false
  // handler skończył: odświeżenie w locie nie może już zgłosić utraty blokady (wynik zapisuje `complete`)
  let koniec = false
  const timer =
    opts.heartbeatMs && job.lockedBy
      ? setInterval(() => {
          if (opts.kontrola?.bezSygnalu) return
          void odswiezBlokade(deps.system, job).then(
            (ok) => {
              if (ok || lost || koniec) return
              lost = true
              abort.abort(new Error('zadanie przejęte przez kolejkę (utracona blokada)'))
              deps.log?.(`[worker] ${job.organizationId} ${job.kind} ${job.id}: utracona blokada, wynik nie zostanie zapisany`)
            },
            // błąd sieci przy odświeżaniu: następna próba za chwilę; blokada wygasa dopiero po limicie porzucenia
            (e: unknown) => deps.log?.(`[worker] ${job.id}: odświeżenie blokady: ${e instanceof Error ? e.message : String(e)}`),
          )
        }, opts.heartbeatMs)
      : null
  if (opts.kontrola)
    opts.kontrola.przerwij = () => {
      if (lost || koniec) return
      lost = true
      abort.abort(new Error('zadanie oddane kolejce przy zatrzymaniu workera'))
    }
  try {
    let org = orgs.find((o) => o.id === job.organizationId)
    if (!org) org = (await activeOrganizations(deps)).find((o) => o.id === job.organizationId)
    if (!org) {
      await release(deps.system, job, RELEASE_DELAY_MS)
      return { kind: 'RELEASED', ...base }
    }
    const handler = deps.handlers[job.kind]
    if (!handler) throw new Error(`nieznany rodzaj zadania: ${job.kind}`)
    const activeCount = await deps.system.organization.count({ where: { active: true } })
    const secrets = { env: deps.env, envFallback: envSecretsAllowed(deps.env, org, activeCount) }
    await handler(deps.orgs.get(org.id), job.payload, {
      organizationId: org.id,
      secrets,
      job: { id: job.id, attempts: job.attempts, maxAttempts: job.maxAttempts },
      signal: abort.signal,
    })
    if (timer) clearInterval(timer)
    koniec = true
    if (lost || !(await complete(deps.system, job.id, job.lockedBy))) return { kind: 'LOST', ...base }
    return { kind: 'DONE', ...base }
  } catch (e) {
    if (timer) clearInterval(timer)
    // handler skończył błędem: odświeżenie w locie nie zgłasza już utraty blokady (stan zapisuje `fail`)
    koniec = true
    const error = e instanceof Error ? e.message : String(e)
    if (lost) return { kind: 'LOST', ...base, error }
    const outcome = await fail(deps.system, job, e)
    return { kind: outcome, ...base, error }
  } finally {
    if (timer) clearInterval(timer)
  }
}
