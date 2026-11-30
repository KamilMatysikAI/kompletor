// Pętla workera dla wielu firm. Kod systemowy: kolejka Job jest wspólna (klient systemowy bierze
// zadanie dowolnej firmy przez FOR UPDATE SKIP LOCKED), a handler dostaje klienta TEJ firmy (RLS). Awaria jednej
// firmy — błąd handlera, zła konfiguracja, brak klucza — kończy się błędem jej zadania (Job.lastError), a
// harmonogram i zadania pozostałych firm idą dalej (try/catch per firma i per zadanie).
import type { Prisma, PrismaClient } from '@prisma/client'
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
}

export interface ScheduleEntry {
  kind: string
  everyMs: number
  /** Payload zadania okresowego (np. import katalogu bez sprzedaży: `{ salesDays: 0 }`). */
  payload?: Prisma.InputJsonValue
  /** Zadanie tylko dla firmy z tą integracją (np. porównanie z BL); bez niej nie powstaje wiersz `Job`. */
  requires?: 'baselinker' | 'empik' | 'feed' // „empik” = firma z aktywnym kontem Empik; „feed” = firma z adresem feedu produktowego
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
  for (const org of orgs) {
    for (const h of schedule) {
      const key = `${org.id}:${h.kind}`
      if (nowMs - (lastPlanned.get(key) ?? 0) < h.everyMs) continue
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
        // zdjęcia z feedu tylko dla firm z adresem feedu w ustawieniach
        if (h.requires === 'feed') {
          const ok = await cachedBlConfigured(blCache, `${org.id}:feed`, nowMs, async () => (await feedyFirmy(deps.orgs.get(org.id))).length > 0)
          if (!ok) {
            lastPlanned.set(key, nowMs)
            continue
          }
        }
        const id = await enqueue(deps.orgs.get(org.id), h.kind, h.payload ?? null, { dedupeKey: `harmonogram:${h.kind}`, maxAttempts: 1 })
        lastPlanned.set(key, nowMs)
        if (id) planned++
      } catch (e) {
        const msg = `${org.slug}: harmonogram ${h.kind}: ${e instanceof Error ? e.message : String(e)}`
        errors.push(msg)
        deps.log?.(`[worker] ${msg}`)
      }
    }
  }
  return { planned, errors }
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
