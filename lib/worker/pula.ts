// Pula workera: kilka zadań naraz w jednym procesie. Reguły torów firmy (krótkie pojedynczo, tło obok, zadania na
// wyłączność same) pilnuje `claimNext` w bazie, więc działają też przy kilku procesach workera. Pula dokłada dwie
// rzeczy: limit miejsc (`WORKER_CONCURRENCY`) z co najmniej jednym miejscem zawsze wolnym dla zadań krótkich (zadania
// z harmonogramu, faktury, etykiety nie czekają za importem ani zdjęciami) i sygnał życia każdego zadania w toku.
import type { OrgRef } from '../organizacje'
import { type ClaimedJob, claimNext, czyDlugie, czyTlo, oddajZadaniaWykonawcy, RODZAJE_BEZ_ODDANIA, zapamietajObsluzona, znacznikWykonawcy } from './kolejka'
import { executeJob, type JobOutcome, type KontrolaZadania, type WorkerDeps } from './petla'

export interface UstawieniaPuli {
  /** ile zadań naraz w procesie */
  miejsca: number
  /** co ile wykonawca odświeża `lockedAt` */
  heartbeatMs: number
  /** po ilu ms bez odświeżenia zadanie RUNNING uznajemy za porzucone (reapStale) */
  porzuconeMs: number
  /** po ilu dniach usuwamy zrobione zadania spoza harmonogramu */
  retencjaDni: number
  /** po ilu dniach usuwamy zadania zakończone błędem */
  retencjaBledowDni: number
  /**
   * ile po sygnale zatrzymania worker czeka na zadania w toku, zanim odda je kolejce (`zakonczZLimitem`); musi być
   * krótszy niż czas, jaki platforma daje kontenerowi na zatrzymanie (potem zabija proces)
   */
  zatrzymanieMs: number
}

const liczba = (env: Record<string, string | undefined>, nazwa: string, domyslna: number, min: number, max: number): number => {
  const v = (env[nazwa] ?? '').trim()
  if (v === '') return domyslna
  const n = Number(v)
  if (!Number.isInteger(n) || n < min || n > max) throw new Error(`${nazwa}: liczba całkowita od ${min} do ${max} albo puste (domyślnie ${domyslna})`)
  return n
}

/**
 * Ustawienia puli z env; zła wartość = błąd na starcie, nie po cichu. Domyślnie ostrożnie: 2 miejsca (jedno zawsze dla
 * zadań krótkich), sygnał życia co 30 s, porzucenie po 5 min bez sygnału (kilka pominiętych sygnałów to jeszcze nie
 * porzucenie), zrobione zadania 30 dni, błędy 90 dni, na zadania w toku przy zatrzymaniu 45 s (`WORKER_STOP_LIMIT_S`).
 */
export function pulaZEnv(env: Record<string, string | undefined>): UstawieniaPuli {
  const miejsca = liczba(env, 'WORKER_CONCURRENCY', 2, 1, 32)
  const heartbeatMs = liczba(env, 'WORKER_HEARTBEAT_S', 30, 5, 600) * 1000
  const porzuconeMs = liczba(env, 'WORKER_STALE_MIN', 5, 1, 24 * 60) * 60_000
  if (porzuconeMs < 3 * heartbeatMs) throw new Error('WORKER_STALE_MIN: co najmniej trzy odstępy WORKER_HEARTBEAT_S, inaczej żywe zadanie zostanie uznane za porzucone')
  const retencjaDni = liczba(env, 'JOB_RETENCJA_DNI', 30, 1, 3650)
  const retencjaBledowDni = Math.max(retencjaDni, 90)
  const zatrzymanieMs = liczba(env, 'WORKER_STOP_LIMIT_S', 45, 1, 3600) * 1000
  return { miejsca, heartbeatMs, porzuconeMs, retencjaDni, retencjaBledowDni, zatrzymanieMs }
}

/** Najwięcej zadań długich naraz: jedno miejsce zostaje dla krótkich (przy jednym miejscu pula działa jak dawny worker). */
export function limitDlugich(miejsca: number): number {
  return miejsca > 1 ? miejsca - 1 : 1
}

export class PulaZadan {
  private readonly trwajace = new Map<string, { jobId: string; kind: string; dlugie: boolean; p: Promise<void>; kontrola: KontrolaZadania }>()
  /** po sygnale zatrzymania pula nie bierze już żadnego zadania */
  private zatrzymana = false
  private zmiana: (() => void) | null = null
  /** miejsce zwolniło się, gdy nikt nie czekał: następne `czekaj` wraca od razu */
  private zwolnione = false
  /**
   * kolejność obsłużenia firm w danym torze (od najdawniej do ostatnio obsłużonej, najwyżej `PAMIEC_FIRM`): pobranie
   * stawia firmę spoza listy pierwszą, potem najdawniej obsłużoną
   */
  private readonly ostatnia: { krotkie: string[]; tlo: string[] } = { krotkie: [], tlo: [] }

  constructor(
    private readonly deps: WorkerDeps,
    private readonly ust: Pick<UstawieniaPuli, 'miejsca' | 'heartbeatMs'>,
    private readonly poZadaniu: (out: JobOutcome) => void = () => {},
  ) {}

  get zajete(): number {
    return this.trwajace.size
  }

  get czyZatrzymana(): boolean {
    return this.zatrzymana
  }

  /**
   * Sygnał zatrzymania: od tej chwili `dobierz` nie bierze żadnego zadania (także w trakcie trwającego dobierania), a
   * zadania, które pula odda kolejce po limicie, przestają odświeżać `lockedAt`. Budzi `czekaj`.
   */
  zatrzymaj(): void {
    this.zatrzymana = true
    for (const t of this.trwajace.values()) if (!bezOddania(t.kind)) t.kontrola.bezSygnalu = true
    this.zmiana?.()
  }

  private dlugieWToku(): number {
    let n = 0
    for (const t of this.trwajace.values()) if (t.dlugie) n++
    return n
  }

  /**
   * Dobiera zadania do wolnych miejsc; nie czeka na ich wykonanie. Zwraca liczbę wziętych. Błąd pobrania (baza) kończy
   * dobieranie w tym obrocie i trafia do logu.
   */
  async dobierz(orgs: OrgRef[]): Promise<number> {
    let wziete = 0
    // flaga sprawdzana przed każdym pobraniem: sygnał w trakcie dobierania (czekanie na bazę) kończy je od razu
    while (!this.zatrzymana && this.trwajace.size < this.ust.miejsca) {
      const dlugie = this.dlugieWToku() < limitDlugich(this.ust.miejsca)
      // osobny znacznik na każde pobranie: wynik zapisze tylko ten wykonawca, który nadal trzyma zadanie
      const lockedBy = znacznikWykonawcy(this.deps.workerId)
      let job: ClaimedJob | null
      try {
        job = await claimNext(this.deps.system, lockedBy, { dlugie, ostatnia: { krotkie: this.ostatnia.krotkie, tlo: this.ostatnia.tlo } })
      } catch (e) {
        this.deps.log?.(`[worker] błąd pobrania zadania: ${e instanceof Error ? e.message : String(e)}`)
        break
      }
      if (!job) break
      const tor = czyTlo(job.kind) ? 'tlo' : 'krotkie'
      this.ostatnia[tor] = zapamietajObsluzona(this.ostatnia[tor], job.organizationId)
      const kontrola: KontrolaZadania = {}
      const p = executeJob(this.deps, orgs, job, { heartbeatMs: this.ust.heartbeatMs, kontrola }).then(
        (out) => {
          // błąd w obsłudze wyniku (log) nie może zostawić odrzuconej obietnicy: `finally` niżej i `zakoncz` czekają na nią
          try {
            this.poZadaniu(out)
          } catch (e) {
            this.deps.log?.(`[worker] ${job.id}: obsługa wyniku: ${e instanceof Error ? e.message : String(e)}`)
          }
        },
        // executeJob łapie błędy handlera; tu tylko awaria zapisu wyniku (baza) — zadanie odzyska reapStale
        (e: unknown) => this.deps.log?.(`[worker] ${job.organizationId} ${job.kind} ${job.id}: zapis wyniku: ${e instanceof Error ? e.message : String(e)}`),
      )
      this.trwajace.set(lockedBy, { jobId: job.id, kind: job.kind, dlugie: czyDlugie(job.kind), p, kontrola })
      void p.finally(() => {
        this.trwajace.delete(lockedBy)
        if (this.zmiana) this.zmiana()
        else this.zwolnione = true
      })
      wziete++
    }
    return wziete
  }

  /** Czeka, aż zwolni się miejsce, albo najwyżej `ms`. */
  async czekaj(ms: number): Promise<void> {
    if (this.zwolnione) {
      this.zwolnione = false
      return
    }
    await new Promise<void>((r) => {
      const t = setTimeout(() => this.zmiana?.(), ms)
      this.zmiana = () => {
        clearTimeout(t)
        this.zmiana = null
        r()
      }
    })
    this.zwolnione = false
  }

  /** Czeka na koniec wszystkich zadań w toku (zatrzymanie workera). */
  async zakoncz(): Promise<void> {
    await Promise.all([...this.trwajace.values()].map((t) => t.p))
  }

  /**
   * Zatrzymanie z limitem: czeka na zadania w toku najwyżej `limitMs` (albo do `natychmiast`, drugi sygnał), potem
   * jednym zapytaniem oddaje kolejce zadania tego procesu (`oddajZadaniaWykonawcy`) i przerywa ich wykonanie, więc
   * firma nie czeka na próg porzucenia. Zadania z `RODZAJE_BEZ_ODDANIA` zostają przy wykonawcy: `zostaja` (rodzaje)
   * i `czekajNaZostajace`. Błąd oddania (baza) trafia do logu; zadania wrócą wtedy po progu porzucenia.
   */
  async zakonczZLimitem(
    limitMs: number,
    natychmiast?: Promise<void>,
  ): Promise<{ oddane: { id: string; kind: string }[]; zostaja: string[]; czekajNaZostajace: () => Promise<void> }> {
    const brak = { oddane: [], zostaja: [], czekajNaZostajace: async () => {} }
    if (!this.trwajace.size) return brak
    let t: ReturnType<typeof setTimeout> | undefined
    const wynik = await Promise.race([
      this.zakoncz().then(() => 'koniec' as const),
      new Promise<'limit'>((r) => (t = setTimeout(() => r('limit'), limitMs))),
      ...(natychmiast ? [natychmiast.then(() => 'limit' as const)] : []),
    ])
    clearTimeout(t)
    if (wynik === 'koniec') return brak
    let oddane: { id: string; kind: string }[] = []
    try {
      oddane = await oddajZadaniaWykonawcy(this.deps.system, this.deps.workerId)
    } catch (e) {
      this.deps.log?.(`[worker] oddanie zadań przy zatrzymaniu: ${e instanceof Error ? e.message : String(e)}`)
    }
    const ids = new Set(oddane.map((o) => o.id))
    const zostajace = [...this.trwajace.values()].filter((x) => !ids.has(x.jobId))
    for (const x of this.trwajace.values()) if (ids.has(x.jobId)) x.kontrola.przerwij?.()
    return {
      oddane,
      zostaja: zostajace.map((x) => x.kind),
      czekajNaZostajace: async () => {
        await Promise.all(zostajace.map((x) => x.p))
      },
    }
  }
}

const bezOddania = (kind: string) => (RODZAJE_BEZ_ODDANIA as readonly string[]).includes(kind)
