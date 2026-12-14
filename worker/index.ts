// Worker: osobny proces obok aplikacji Next. Bierze zadania z kolejki Job (wszystkich firm) i wykonuje kilka naraz
// (pula, lib/worker/pula.ts: WORKER_CONCURRENCY), każde klientem swojej firmy (lib/worker/petla.ts).
// Uruchomienie: npm run worker (env z .env). Zatrzymanie: Ctrl+C albo SIGTERM — bez nowych zadań, zadania w toku
// najwyżej WORKER_STOP_LIMIT_S (domyślnie 45 s), potem oddane kolejce; drugi sygnał = oddanie i wyjście od razu.
import 'dotenv/config'
import { writeFile } from 'node:fs/promises'
import os from 'node:os'
import { poraSprzatania, sprzatajKonta } from '../lib/auth/sprzatanie-kont'
import { createSystemClient, verifyOrgClient } from '../lib/db'
import type { OrgRef } from '../lib/organizacje'
import { appModeOf } from '../lib/organizacje'
import { encryptionKeysStatus, keyCoverage, SecretError, secretKeyVersionsInDb } from '../lib/sekrety'
import { harmonogramPoStarcie, harmonogramZEnv } from '../lib/worker/harmonogram'
import { reapStale, sprzatajZadania } from '../lib/worker/kolejka'
import { activeOrganizations, type JobOutcome, OrgClients, planSchedule, type WorkerDeps } from '../lib/worker/petla'
import { PulaZadan, pulaZEnv } from '../lib/worker/pula'
import { handlers } from '../lib/worker/zadania'
import { przeniesZdjeciaZDysku } from '../lib/produkty/zdjecia'
import { firmyUspione, zakonczOkresyProbne } from '../lib/hosting/rejestracja'
import { loopAlive } from './zycie'

const POLL_MS = Number(process.env.WORKER_POLL_MS) || 2_000
const ORGS_REFRESH_MS = 60_000
const SPRZATANIE_MS = 3600_000

// Plik życia workera: zapisywany co 30 s z timera, więc długie zadanie (import katalogu) go nie
// postarza, a martwy albo zablokowany proces — tak. Timer pisze tylko, gdy pętla zadań przeszła obrót
// w ciągu 2 h (worker/zycie.ts), więc pętla zawieszona np. na połączeniu z bazą też gasi plik. Healthcheck kontenera
// (docker/healthcheck.sh) uznaje workera za żywego, gdy plik ma mniej niż 3 min. Puste = wyłączone (lokalnie).
const HEARTBEAT_FILE = process.env.WORKER_HEARTBEAT_FILE || ''

// WORKER_LOG_DONE=1: loguj też każde udane zadanie rdzenia z harmonogramu (diagnoza lokalna).
const LOG_DONE_RDZEN = process.env.WORKER_LOG_DONE === '1'

const msg = (e: unknown) => (e instanceof Error ? e.message : String(e))

// Udane zadania rdzenia z harmonogramu (co 5–30 s) nie zapełniają logu; błędy zawsze, reszta zadań zawsze.
function logWyniku(out: JobOutcome): void {
  if (out.kind === 'NONE') return
  if (out.kind === 'DONE') {
    if (LOG_DONE_RDZEN || !out.jobKind.startsWith('rdzen-')) console.log(`[worker] ${out.organizationId} ${out.jobKind} ${out.jobId}: zrobione`)
  } else if (out.kind === 'RELEASED') console.warn(`[worker] ${out.organizationId} ${out.jobKind} ${out.jobId}: firma jeszcze niewidoczna, zadanie wraca do kolejki`)
  else if (out.kind === 'LOST') console.warn(`[worker] ${out.organizationId} ${out.jobKind} ${out.jobId}: blokada utracona, wynik pominięty (zadaniem rządzi kolejka)`)
  else console.error(`[worker] ${out.organizationId} ${out.jobKind} ${out.jobId}: błąd (${out.kind}): ${out.error}`)
}

async function main(): Promise<void> {
  appModeOf(process.env) // zły APP_MODE = błąd na starcie, nie w połowie pracy
  const keys = encryptionKeysStatus(process.env) // zły zestaw kluczy głównych = błąd na starcie, nie w Job.lastError każdej firmy
  if (keys.status === 'error') throw new SecretError(keys.message ?? 'zły zestaw kluczy głównych')
  const HARMONOGRAM = harmonogramZEnv(process.env) // zła wartość KATALOG_IMPORT_* = błąd na starcie
  const PULA = pulaZEnv(process.env) // zła wartość WORKER_CONCURRENCY i pokrewnych = błąd na starcie
  // połączenia systemowe: pobrania, sygnały życia i zapisy wyników zadań w toku
  const system = createSystemClient({ poolMax: Math.max(3, PULA.miejsca + 2) })
  // klucze z env muszą otworzyć wpisy z bazy (np. zostawiony sam stary APP_ENCRYPTION_KEY przy wpisach v2);
  // baza niedostępna na starcie = tylko log, worker i tak ją toleruje
  try {
    const cov = keyCoverage(keys.ring ?? null, await secretKeyVersionsInDb(system))
    if (cov.status === 'error') throw new SecretError(cov.message ?? 'klucze z env nie otworzą sekretów z bazy')
  } catch (e) {
    if (e instanceof SecretError) throw e
    console.error(`[worker] sprawdzenie kluczy względem bazy pominięte: ${msg(e)}`)
  }
  const orgs = new OrgClients()
  const deps: WorkerDeps = { system, orgs, handlers, env: process.env, workerId: `${os.hostname()}:${process.pid}`, log: (s) => console.warn(s) }
  let lastTick = Date.now()
  const beat = () => {
    if (loopAlive(Date.now(), lastTick)) void writeFile(HEARTBEAT_FILE, new Date().toISOString()).catch(() => undefined)
  }
  const heartbeat = HEARTBEAT_FILE ? setInterval(beat, 30_000) : null
  if (HEARTBEAT_FILE) beat()
  console.log(`[worker] start ${deps.workerId}, rodzaje zadań: ${Object.keys(handlers).join(', ')}`)
  console.log(`[worker] pula: ${PULA.miejsca} miejsc, sygnał życia co ${PULA.heartbeatMs / 1000} s, porzucone po ${PULA.porzuconeMs / 60_000} min`)
  console.log(`[worker] harmonogram: ${HARMONOGRAM.map((h) => `${h.kind} co ${Math.round(h.everyMs / 1000)} s`).join(', ')}`)
  const start = Date.now()
  let lastReap = 0
  let lastSprzatanieKont = 0
  let lastProby = 0
  // firmy z rejestracji bez kanału i zamówień: bez zadań okresowych, dopóki nie podłączą pierwszego kanału
  let uspione = new Set<string>()
  const hosting = appModeOf(process.env) === 'hosted'
  let lastSprzatanie = 0
  const cykliczne = HARMONOGRAM.map((h) => h.kind)
  const pula = new PulaZadan(deps, PULA, logWyniku)
  let stop = false
  let drugi!: () => void
  const drugiSygnal = new Promise<void>((r) => (drugi = r))
  // Po sygnale pula nie bierze już żadnego zadania (flaga sprawdzana przed każdym pobraniem, także gdy sygnał
  // przyjdzie w trakcie sprzątania, planowania albo odświeżania listy firm). Zadania w toku mają najwyżej
  // WORKER_STOP_LIMIT_S, potem wracają do kolejki (pula.zakonczZLimitem), więc firma nie czeka na próg porzucenia.
  // Czas na zatrzymanie kontenera musi być dłuższy niż ten limit (docs/instalacja.md, compose.yaml).
  const zatrzymaj = (sygnal: string) => {
    if (stop) {
      console.warn(`[worker] ${sygnal} ponownie: oddaję zadania w toku kolejce i wychodzę od razu`)
      drugi()
      return
    }
    stop = true
    pula.zatrzymaj()
    console.log(`[worker] ${sygnal}: bez nowych zadań; zadania w toku (${pula.zajete}) czekają najwyżej ${PULA.zatrzymanieMs / 1000} s, potem wracają do kolejki`)
  }
  process.on('SIGINT', () => zatrzymaj('SIGINT'))
  process.on('SIGTERM', () => zatrzymaj('SIGTERM'))
  let lastOrgs = 0
  let active: OrgRef[] = []
  const verified = new Set<string>()
  const lastPlanned = new Map<string, number>()
  while (!stop) {
    lastTick = Date.now()
    if (Date.now() - lastOrgs > ORGS_REFRESH_MS) {
      try {
        active = await activeOrganizations(deps)
        lastOrgs = Date.now()
        if (hosting) uspione = await firmyUspione(system).catch((e: unknown) => (console.error('[worker] firmy uśpione:', msg(e)), new Set<string>()))
        for (const o of active) {
          if (verified.has(o.id)) continue
          // połączenie firmy musi mieć izolację (rola bez obejścia RLS) — inaczej firma nie dostaje zadań
          await verifyOrgClient(orgs.get(o.id)).then(
            () => {
              verified.add(o.id)
              // zdjęcia sprzed przeniesienia do bazy, zapisane w katalogu tego kontenera — raz po starcie, w tle
              // (entrypoint przenosi do 60 s, tu reszta bez limitu); idempotentne, pliki zostają na dysku
              void przeniesZdjeciaZDysku(orgs.get(o.id)).then(
                (r) => {
                  if (r.przeniesione || r.bledy.length) console.log(`[worker] firma ${o.slug}: zdjęcia z dysku do bazy ${r.przeniesione}, błędy ${r.bledy.length}`)
                  for (const b of r.bledy.slice(0, 5)) console.error(`[worker] zdjęcie ${b.imageId}: ${b.komunikat}`)
                },
                (e: unknown) => console.error(`[worker] firma ${o.slug}: zdjęcia z dysku do bazy: ${msg(e)}`),
              )
            },
            (e: unknown) => console.error(`[worker] firma ${o.slug}: ${msg(e)}`),
          )
        }
        if (!active.length) console.warn('[worker] brak aktywnych firm — załóż firmę: npm run org:create')
      } catch (e) {
        console.error('[worker] lista firm:', msg(e))
      }
    }
    if (Date.now() - lastReap > 60_000) {
      const n = await reapStale(system, PULA.porzuconeMs).catch(() => 0)
      if (n) console.warn(`[worker] przywrócono ${n} porzuconych zadań`)
      lastReap = Date.now()
    }
    // raz na dobę (pierwszy raz po starcie): wygasłe sesje, wygasłe i cofnięte zaproszenia, stare linki resetu hasła
    // i niepotwierdzone rejestracje starsze niż 30 dni, całej instalacji (lib/auth/sprzatanie-kont.ts); każdy krok
    // osobno, błąd w logu, pora liczona także po błędzie
    if (poraSprzatania(Date.now(), lastSprzatanieKont)) {
      lastSprzatanieKont = Date.now()
      const s = await sprzatajKonta(system)
      if (s.sesje || s.zaproszenia || s.resety || s.rejestracje)
        console.log(`[worker] sprzątanie kont: sesje ${s.sesje ?? '?'}, zaproszenia ${s.zaproszenia ?? '?'}, linki resetu ${s.resety ?? '?'}, rejestracje ${s.rejestracje ?? '?'}`)
      for (const b of s.bledy) console.error(`[worker] sprzątanie kont: ${b}`)
    }
    // koniec okresu próbnego (hosting): trial firmy z rejestracji po dacie → active (rozliczanie z dołu), raz na godzinę
    if (hosting && Date.now() - lastProby > 3600_000) {
      lastProby = Date.now()
      const n = await zakonczOkresyProbne(system, new Date()).catch((e: unknown) => (console.error('[worker] koniec okresu próbnego:', msg(e)), 0))
      if (n) console.log(`[worker] koniec okresu próbnego: ${n} kont przeszło na rozliczanie (aktywne)`)
    }
    // zakończone wiersze kolejki: ślad wykonania, nie dane (wynik przebiegów jest w tabelach danych)
    if (Date.now() - lastSprzatanie > SPRZATANIE_MS) {
      await sprzatajZadania(system, { cykliczne, doneDni: PULA.retencjaDni, failedDni: PULA.retencjaBledowDni }).then(
        (n) => n && console.log(`[worker] usunięto ${n} zakończonych zadań kolejki`),
        (e: unknown) => console.error('[worker] sprzątanie kolejki:', msg(e)),
      )
      lastSprzatanie = Date.now()
    }
    const ready = active.filter((o) => verified.has(o.id) && !uspione.has(o.id))
    await planSchedule(deps, ready, harmonogramPoStarcie(HARMONOGRAM, Date.now() - start), lastPlanned).catch((e: unknown) => console.error('[worker] harmonogram:', msg(e)))
    if (stop) break
    await pula.dobierz(active)
    await pula.czekaj(POLL_MS)
  }
  let natychmiast = false
  void drugiSygnal.then(() => (natychmiast = true))
  const w = await pula.zakonczZLimitem(PULA.zatrzymanieMs, drugiSygnal)
  if (w.oddane.length) console.warn(`[worker] oddano kolejce ${w.oddane.length} zadań w toku: ${w.oddane.map((o) => `${o.kind} ${o.id}`).join(', ')}`)
  if (w.zostaja.length) {
    // zadania, których oddanie mogłoby zdublować skutek u przewoźnika albo płatne zlecenie (RODZAJE_BEZ_ODDANIA)
    console.warn(`[worker] zostają przy tym procesie do końca albo do progu porzucenia: ${w.zostaja.join(', ')}`)
    if (!natychmiast) await Promise.race([w.czekajNaZostajace(), drugiSygnal])
  }
  if (heartbeat) clearInterval(heartbeat)
  // zadania oddane kolejce mogą jeszcze trwać w tym procesie (ich wynik już się nie liczy): zamykamy połączenia
  // i wychodzimy, zamiast czekać na nie
  await orgs.closeAll().catch(() => undefined)
  await system.$disconnect().catch(() => undefined)
  console.log('[worker] koniec')
  process.exit(0)
}

main().catch((e: unknown) => {
  console.error(e)
  process.exit(1)
})
