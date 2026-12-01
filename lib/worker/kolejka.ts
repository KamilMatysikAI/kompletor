// Kolejka zadań w Postgresie (FOR UPDATE SKIP LOCKED): kilka workerów ani miejsc puli nie weźmie tego samego zadania,
// błąd zadania trafia do Job.lastError (nie tylko do logu), po maxAttempts zadanie staje jako FAILED.
// zadanie należy do firmy (Job.organizationId). `enqueue` woła klient firmy (firma z sesji, dedupeKey
// unikalny w obrębie firmy); `claimNext`/`complete`/`fail`/`reapStale` woła worker klientem systemowym (kolejka
// wszystkich firm), a handler dostaje klienta firmy zadania (lib/worker/petla.ts).
import { randomUUID } from 'node:crypto'
import type { Prisma, PrismaClient } from '@prisma/client'
import { isNonRetryable } from '../bledy'

/**
 * Znacznik pobrania przez wykonawcę z sygnałem życia (pula workera): `<workerId>#<losowe>`. Po `#` kolejka poznaje
 * zadania, które odświeżają `lockedAt`, i tylko je uznaje za porzucone po krótkim progu (`reapStale`). Nazwa hosta
 * ani numer procesu nie zawierają `#`, więc znacznik starego workera (bez sygnału życia) nigdy go nie ma.
 */
export function znacznikWykonawcy(workerId: string): string {
  return `${workerId}#${randomUUID().slice(0, 8)}`
}

/** Zadania wykonawców bez sygnału życia (stary worker przy wdrożeniu, `runNextJob` bez `heartbeatMs`): dawny próg. */
export const PORZUCONE_BEZ_SYGNALU_MS = 60 * 60_000

/**
 * Jak długo zadanie wykonawcy bez sygnału życia zajmuje tor swojej firmy w `claimNext`. Takiego wykonawcy nie da się
 * odróżnić od martwego (odchodzący kontener przy wdrożeniu nie odświeża `lockedAt`), a samo zadanie wraca do kolejki
 * dopiero po `PORZUCONE_BEZ_SYGNALU_MS`. Bez tego limitu import wzięty przez znikający kontener zatrzymuje całą firmę
 * na godzinę. Po limicie firma dostaje zadania obok niego (krótkie, a gdy wisi zadanie krótkie, także zadanie na
 * wyłączność innego rodzaju); drugi egzemplarz tego samego zadania z harmonogramu nie powstaje, bo jego `dedupeKey`
 * trzyma wiersz RUNNING. Zadanie zostaje RUNNING u swojego wykonawcy, więc żywy stary worker nadal może je skończyć.
 */
export const ZAJECIE_BEZ_SYGNALU_MS = 3 * 60_000

export interface ClaimedJob {
  id: string
  organizationId: string
  kind: string
  payload: Prisma.JsonValue
  attempts: number
  maxAttempts: number
  /** znacznik wykonawcy z pobrania; wynik zapisuje tylko ten, kto nadal trzyma zadanie (patrz `odswiezBlokade`) */
  lockedBy?: string | null
}

export async function enqueue(
  db: PrismaClient,
  kind: string,
  payload: Prisma.InputJsonValue | null = null,
  opts: { dedupeKey?: string; runAfter?: Date; maxAttempts?: number } = {},
): Promise<string | null> {
  try {
    const job = await db.job.create({
      data: {
        kind,
        payload: payload ?? undefined,
        dedupeKey: opts.dedupeKey ?? null,
        runAfter: opts.runAfter ?? new Date(),
        maxAttempts: opts.maxAttempts ?? 5,
      },
      select: { id: true },
    })
    return job.id
  } catch (e) {
    // To samo zadanie już czeka (dedupeKey) — idempotentnie nic nie dokładamy.
    if ((e as { code?: string }).code === 'P2002') return null
    throw e
  }
}

/**
 * rodzaje zadań „w tle” (zdjęcia z ofert i z feedu, packshot AI). Worker bierze je dopiero, gdy nie czeka
 * żadne dojrzałe zadanie innego rodzaju (faktura, WZ, etykieta, mail, synchronizacja), więc seria 200 zdjęć z wolnego
 * sklepu nie odsuwa dokumentów sprzedaży. Same zdjęcia się nie gubią: gdy nic pilnego nie czeka, idą w kolejności
 * `runAfter`. Teksty muszą się zgadzać ze stałymi `ZDJECIA_Z_OFERTY_JOB`, `FEED_JOB`, `PACKSHOT_JOB` (pilnuje tego
 * test `tests/kolejka.integration.test.ts`; import stałych stąd dałby cykl, bo te moduły importują `enqueue`).
 */
// masowe „Przygotuj oferty” (`OFERTY_MASOWO_JOB`) też w tle: sam odczyt kanałów, nie odsuwa dokumentów
export const RODZAJE_TLA = ['produkt-zdjecia-z-oferty', 'produkty-zdjecia-z-feedu', 'produkt-packshot', 'oferty-przygotuj-masowo'] as const

/**
 * Wiersz-znacznik zapisu katalogu (`zapisNaWylacznosc`): import katalogu zakłada go na czas `persistImport`, żeby firma
 * była wtedy na wyłączność. Nie jest zleceniem pracy; wiersz, który kolejka odda przy zatrzymaniu workera, worker kończy
 * bez skutku (pusty handler).
 */
export const ZAPIS_IMPORTU_JOB = 'import-katalogu-zapis'

/**
 * Rodzaje zadań, które biorą całą firmę na wyłączność, bo przepisują katalog wiersz po wierszu (bez jednej transakcji):
 * w tej samej firmie nic innego nie idzie obok nich. Inne firmy pracują dalej. Przeprowadzka trwa na wyłączność cała,
 * import katalogu tylko na czas zapisu (`ZAPIS_IMPORTU_JOB`). Teksty muszą się zgadzać z `PRZEPROWADZKA_JOB` (pilnuje
 * test `tests/kolejka.integration.test.ts`; import stałych stąd dałby cykl).
 */
export const RODZAJE_WYLACZNE = [ZAPIS_IMPORTU_JOB, 'przeprowadzka-panel'] as const

/**
 * Import katalogu: minuty odczytu źródeł (BL, sklepy, wFirma, Empik) i sekundy zapisu. Odczyt idzie obok krótkich
 * zadań firmy (odpytywanie kanałów, przydział, stany), ale nigdy obok drugiego importu, przeprowadzki ani tła tej
 * firmy; zapis bierze firmę na wyłączność (`zapisNaWylacznosc`).
 */
export const RODZAJE_IMPORTU = ['import-katalogu'] as const

/** Tor tła (zdjęcia, packshot, oferty masowo): osobna kolejność firm w `claimNext`. */
export function czyTlo(kind: string): boolean {
  return (RODZAJE_TLA as readonly string[]).includes(kind)
}

/** Zadania długie: tło, import i zadania na wyłączność. Pula workera trzyma dla krótkich co najmniej jedno miejsce. */
export function czyDlugie(kind: string): boolean {
  return [...RODZAJE_TLA, ...RODZAJE_IMPORTU, ...RODZAJE_WYLACZNE].includes(kind as never)
}

/** Kolejność obsłużenia firm w torze: od najdawniej do ostatnio obsłużonej (pojedyncza firma = lista jednoelementowa). */
export type KolejnoscFirm = readonly string[] | string | null | undefined

/** Ile ostatnio obsłużonych firm pamięta pula w torze; firma, która wypadła z listy, liczy się jak dawno nieobsłużona. */
export const PAMIEC_FIRM = 64

const listaFirm = (k: KolejnoscFirm): string[] => (k == null ? [] : typeof k === 'string' ? [k] : [...k])

/**
 * Zapisuje obsłużenie firmy: przenosi ją na koniec listy (ostatnio obsłużona) i przycina listę od najdawniej
 * obsłużonych do `max` pozycji. Zwraca nową listę, wejścia nie zmienia.
 */
export function zapamietajObsluzona(lista: readonly string[], organizationId: string, max = PAMIEC_FIRM): string[] {
  const nowa = lista.filter((o) => o !== organizationId)
  nowa.push(organizationId)
  return nowa.length > max ? nowa.slice(nowa.length - max) : nowa
}

/**
 * Pobranie zadania pod globalną blokadą (`pg_advisory_xact_lock`), żeby dwa równoległe pobrania nie ominęły reguł toru
 * firmy (każde widzi zadania wzięte przez poprzednie). Tory w obrębie firmy:
 * - krótkie (wszystko poza tłem, importem i zadaniami na wyłączność): najwyżej jedno naraz, w kolejności `runAfter`,
 *   jak przy jednym workerze, bo rdzeń, kolejka wFirmy i poczta liczą na kolejność przebiegów firmy; obok importu tak;
 * - import (`RODZAJE_IMPORTU`): najwyżej jeden naraz, obok krótkiego, nie obok tła ani zadania na wyłączność;
 * - tło (`RODZAJE_TLA`): najwyżej jedno naraz, obok krótkiego, nie obok importu; nie startuje, gdy którakolwiek aktywna
 *   firma czeka na import albo zadanie na wyłączność (inaczej seria zdjęć innej firmy trzymałaby miejsce długie, a import
 *   czekałby bez końca; jak przy jednym workerze: import przed zdjęciami);
 * - na wyłączność (`RODZAJE_WYLACZNE`): tylko gdy w firmie nic nie trwa, i nic obok niego (także znacznik zapisu
 *   katalogu, `zapisNaWylacznosc`).
 * Zadanie wykonawcy bez sygnału życia liczy się do „trwa” tylko przez `ZAJECIE_BEZ_SYGNALU_MS` od pobrania.
 * Między firmami sprawiedliwie: wśród zadań tej samej pilności decyduje kolejność obsłużenia firm w danym torze
 * (`ostatnia`, podaje pula: lista od najdawniej do ostatnio obsłużonej, `zapamietajObsluzona`). Firma spoza listy idzie
 * pierwsza, potem najdawniej obsłużona, ostatnio obsłużona na końcu. Firmy z zaległością setek krótkich zadań nie
 * wygrywają więc każdego pobrania, przy trzech i więcej firmach zadania wychodzą po kolei (ABCABC), a świeże zadanie
 * firmy bez zaległości nie czeka, aż zejdą starsze zadania pozostałych. Przy jednej firmie kolejność bez zmian.
 * `dlugie: false` = pula nie ma wolnego miejsca na zadanie długie, więc bierze tylko krótkie.
 */
export async function claimNext(
  db: PrismaClient,
  workerId: string,
  opts: { dlugie?: boolean; ostatnia?: { krotkie?: KolejnoscFirm; tlo?: KolejnoscFirm } } = {},
): Promise<ClaimedJob | null> {
  const tlo = [...RODZAJE_TLA]
  const wyl = [...RODZAJE_WYLACZNE]
  const imp = [...RODZAJE_IMPORTU]
  const dlugie = opts.dlugie ?? true
  const ostKrotkie = listaFirm(opts.ostatnia?.krotkie)
  const ostTlo = listaFirm(opts.ostatnia?.tlo)
  const [, rows] = await db.$transaction([
    db.$queryRaw`SELECT 1 AS ok FROM (SELECT pg_advisory_xact_lock(hashtextextended(${BLOKADA_POBRANIA}, 0))) AS blokada`,
    db.$queryRaw<ClaimedJob[]>`
    WITH zajete AS (
      SELECT "organizationId",
             bool_or(kind = ANY(${wyl}::text[])) AS wyl,
             bool_or(kind = ANY(${tlo}::text[])) AS tlo,
             bool_or(kind = ANY(${imp}::text[])) AS imp,
             bool_or(NOT (kind = ANY(${wyl}::text[]) OR kind = ANY(${tlo}::text[]) OR kind = ANY(${imp}::text[]))) AS krotkie
      FROM "Job" WHERE status = 'RUNNING'
        -- wykonawca bez sygnału życia (znacznik bez #) zajmuje tor tylko przez ZAJECIE_BEZ_SYGNALU_MS
        AND ("lockedBy" LIKE '%#%' OR "lockedAt" >= now() - ${ZAJECIE_BEZ_SYGNALU_MS}::float8 * INTERVAL '1 millisecond')
      GROUP BY "organizationId"
    ),
    czeka_wyl AS (
      SELECT 1 FROM "Job"
      WHERE status = 'PENDING' AND "runAfter" <= now() AND (kind = ANY(${wyl}::text[]) OR kind = ANY(${imp}::text[]))
        AND "organizationId" IN (SELECT o.id FROM "Organization" o WHERE o.active)
      LIMIT 1
    )
    UPDATE "Job" SET status = 'RUNNING', "lockedAt" = now(), "lockedBy" = ${workerId},
           attempts = attempts + 1, "updatedAt" = now()
    WHERE id = (
      SELECT j.id FROM "Job" j
      LEFT JOIN zajete z ON z."organizationId" = j."organizationId"
      WHERE j.status = 'PENDING' AND j."runAfter" <= now()
        -- zadania firmy wyłączonej czekają na jej włączenie
        AND j."organizationId" IN (SELECT o.id FROM "Organization" o WHERE o.active)
        AND (${dlugie}::boolean OR NOT (j.kind = ANY(${wyl}::text[]) OR j.kind = ANY(${tlo}::text[]) OR j.kind = ANY(${imp}::text[])))
        AND CASE
          WHEN j.kind = ANY(${wyl}::text[]) THEN z."organizationId" IS NULL
          WHEN j.kind = ANY(${imp}::text[]) THEN z."organizationId" IS NULL OR NOT (z.wyl OR z.tlo OR z.imp)
          WHEN j.kind = ANY(${tlo}::text[]) THEN (z."organizationId" IS NULL OR NOT (z.wyl OR z.tlo OR z.imp))
            AND NOT EXISTS (SELECT 1 FROM czeka_wyl)
          ELSE z."organizationId" IS NULL OR NOT (z.wyl OR z.krotkie)
        END
      -- najpierw zadania pilne, zadania w tle (RODZAJE_TLA) dopiero, gdy pilnych dojrzałych brak; w obrębie tej samej
      -- pilności firma spoza listy obsłużonych pierwsza, potem najdawniej obsłużona w tym torze, ostatnio obsłużona na końcu
      ORDER BY CASE WHEN j.kind = ANY(${tlo}::text[]) THEN 1 ELSE 0 END,
        COALESCE(array_position(CASE WHEN j.kind = ANY(${tlo}::text[]) THEN ${ostTlo}::text[] ELSE ${ostKrotkie}::text[] END,
                                j."organizationId"), 0),
        j."runAfter", j."createdAt"
      FOR UPDATE OF j SKIP LOCKED
      LIMIT 1
    )
    RETURNING id, "organizationId", kind, payload, attempts, "maxAttempts", "lockedBy"`,
  ])
  return rows[0] ?? null
}

/** Klucz blokady doradczej pobrania: pod nią `claimNext` i zakładanie znacznika zapisu (`zapisNaWylacznosc`). */
const BLOKADA_POBRANIA = 'kolejka-job:pobranie'

/** Co ile zapis na wyłączność sprawdza, czy reszta firmy skończyła, i co ile odświeża swój znacznik. */
export const ZAPIS_SPRAWDZANIE_MS = 250
export const ZAPIS_ODSWIEZANIE_MS = 20_000
/** Po tylu ms czekania na koniec zadań firmy zapis rezygnuje (znacznik zdjęty, błąd zadania; następny przebieg z harmonogramu). */
export const ZAPIS_CZEKANIE_MS = 10 * 60_000

/**
 * Wykonuje `zapis` (zapis katalogu z importu) na wyłączność firmy, choć samo zadanie importu trwa obok krótkich zadań
 * firmy. Zakłada wiersz-znacznik `ZAPIS_IMPORTU_JOB` (RUNNING, rodzaj na wyłączność) pod tą samą blokadą doradczą co
 * `claimNext`: każde wcześniejsze pobranie jest już widoczne jako RUNNING, każde późniejsze widzi znacznik i nie bierze
 * dla firmy nic. Potem czeka, aż zadania firmy w toku (poza tym importem) się skończą, liczone jak w `claimNext`
 * (wykonawca bez sygnału życia najwyżej przez `ZAJECIE_BEZ_SYGNALU_MS`), i dopiero wtedy zapisuje. Znacznik:
 * - ma znacznik wykonawcy importu (`lockedBy`), więc przy zatrzymaniu workera wraca do kolejki razem z importem
 *   (`oddajZadaniaWykonawcy`), a worker kończy go bez skutku;
 * - odświeża `lockedAt` co `ZAPIS_ODSWIEZANIE_MS` (do przerwania `signal`), a po śmierci procesu kolejka zamyka go jak
 *   każde porzucone zadanie (`reapStale`, jedna próba = FAILED), więc firma nie zostaje zablokowana na stałe;
 * - znika po zapisie, po błędzie zapisu i po rezygnacji z czekania (przerwany `signal`, `ZAPIS_CZEKANIE_MS`).
 * `db` to klient firmy (RLS: widzi i zakłada tylko wiersze tej firmy).
 */
export async function zapisNaWylacznosc<T>(
  db: PrismaClient,
  zadanie: { id: string },
  zapis: () => Promise<T>,
  opts: { signal?: AbortSignal; sprawdzanieMs?: number; odswiezanieMs?: number; czekanieMs?: number } = {},
): Promise<T> {
  const wlasne = await db.job.findUnique({ where: { id: zadanie.id }, select: { lockedBy: true } })
  // bez znacznika wykonawcy (zadanie wykonane poza pulą): znacznik bez „#” liczy się tylko świeżo odświeżony
  const lockedBy = wlasne?.lockedBy ?? ZAPIS_IMPORTU_JOB
  const id = `zapis-${randomUUID()}`
  await db.$executeRaw`
    INSERT INTO "Job" (id, kind, status, "runAfter", attempts, "maxAttempts", "lockedAt", "lockedBy", "updatedAt")
    SELECT ${id}, ${ZAPIS_IMPORTU_JOB}, 'RUNNING'::"JobStatus", now(), 1, 1, now(), ${lockedBy}, now()
    FROM (SELECT pg_advisory_xact_lock(hashtextextended(${BLOKADA_POBRANIA}, 0))) AS blokada`
  const odswiez = setInterval(() => {
    if (opts.signal?.aborted) return
    // błąd sieci: następna próba za chwilę; znacznik wygasa dopiero po progu porzucenia
    void db.$executeRaw`UPDATE "Job" SET "lockedAt" = now() WHERE id = ${id} AND status = 'RUNNING'`.catch(() => undefined)
  }, opts.odswiezanieMs ?? ZAPIS_ODSWIEZANIE_MS)
  try {
    const t0 = Date.now()
    for (;;) {
      opts.signal?.throwIfAborted()
      const [w] = await db.$queryRaw<{ n: number }[]>`
        SELECT count(*)::int AS n FROM "Job"
        WHERE status = 'RUNNING' AND id <> ${zadanie.id} AND id <> ${id}
          AND ("lockedBy" LIKE '%#%' OR "lockedAt" >= now() - ${ZAJECIE_BEZ_SYGNALU_MS}::float8 * INTERVAL '1 millisecond')`
      if (!w?.n) break
      if (Date.now() - t0 > (opts.czekanieMs ?? ZAPIS_CZEKANIE_MS))
        throw new Error(`zapis katalogu: zadania firmy w toku dłużej niż ${Math.round((opts.czekanieMs ?? ZAPIS_CZEKANIE_MS) / 60_000)} min, zapis odłożony do następnego przebiegu`)
      await new Promise((r) => setTimeout(r, opts.sprawdzanieMs ?? ZAPIS_SPRAWDZANIE_MS))
    }
    return await zapis()
  } finally {
    clearInterval(odswiez)
    // błąd usunięcia nie przykrywa wyniku zapisu: pozostawiony znacznik zamknie `reapStale` po progu porzucenia
    await db.job.deleteMany({ where: { id } }).catch(() => undefined)
  }
}

/**
 * Sygnał życia: wykonawca odświeża `lockedAt` zadania, które nadal trzyma (ten sam `lockedBy`). `false` = blokada
 * utracona (zadanie uznane za porzucone i oddane kolejce), więc wykonawca nie zapisuje już wyniku.
 */
export async function odswiezBlokade(db: PrismaClient, job: Pick<ClaimedJob, 'id' | 'lockedBy'>): Promise<boolean> {
  if (!job.lockedBy) return true
  const n = await db.$executeRaw`
    UPDATE "Job" SET "lockedAt" = now() WHERE id = ${job.id} AND "lockedBy" = ${job.lockedBy} AND status = 'RUNNING'`
  return n > 0
}

/**
 * Rodzaje, których worker NIE oddaje kolejce przy zatrzymaniu (`oddajZadaniaWykonawcy`): w chwili oddania wywołanie
 * zewnętrzne może być w locie, a nowy wykonawca nie zobaczy w bazie śladu, który chroni przed drugim skutkiem.
 * - `przesylka-nadanie` (ZADANIE_NADANIA): worker przejmuje wiersz przesyłki TWORZENIE i woła przewoźnika; drugi
 *   wykonawca przejąłby ten sam wiersz i wywołał przewoźnika równolegle (ta sama referencja, ale nie każdy przewoźnik
 *   odrzuca dubel), czyli możliwa druga, płatna etykieta;
 * - `produkt-packshot` (PACKSHOT_JOB): płatne zlecenie w Kie.ai zapisuje swój identyfikator w payloadzie dopiero po
 *   odpowiedzi; drugi wykonawca bez tego identyfikatora zleciłby i zapłacił drugi raz.
 * Te zadania zostają przy wykonawcy do progu porzucenia (`reapStale`). Teksty muszą się zgadzać ze stałymi (pilnuje
 * test `tests/kolejka.integration.test.ts`; import stałych stąd dałby cykl).
 */
export const RODZAJE_BEZ_ODDANIA = ['przesylka-nadanie', 'produkt-packshot'] as const

/**
 * Zatrzymanie workera po limicie: jednym zapytaniem oddaje kolejce zadania, które trzyma ten proces (znacznik
 * `<workerId>#…`, `znacznikWykonawcy`), poza `RODZAJE_BEZ_ODDANIA`. Jak `release`: PENDING, bez blokady, próba
 * niezaliczona, do wzięcia od razu i na swoim miejscu w kolejce (`runAfter` bez zmian). Spóźniony wynik starego wykonawcy odpada (`complete`/`fail` z `lockedBy` = LOST).
 * Bezpieczne, bo każde oddawane zadanie i tak musi przeżyć przejęcie przez kolejkę obok żywego wykonawcy (porzucenie
 * po `WORKER_STALE_MIN`): faktura ma próbę SENDING i zarezerwowany towar przed wywołaniem wFirmy, mail i alert Zulip
 * wiersz SENDING (porzucony = niepewny, bez ponowienia), KSeF próbę WYSYLANA ze znacznikiem, zamówienie kuriera wiersz
 * „w toku”, zapis do kanałów wiersz WYSYLANIE, anulowanie przesyłki jedną komendę, akcje masowe wynik pozycji
 * i przerwanie przed kolejną, a stany i statusy w kanałach to zapis wartości (powtórka niczego nie dubluje).
 * Zwraca oddane zadania.
 */
export async function oddajZadaniaWykonawcy(db: PrismaClient, workerId: string): Promise<{ id: string; kind: string }[]> {
  const prefiks = `${workerId}#`
  const bez = [...RODZAJE_BEZ_ODDANIA]
  return db.$queryRaw<{ id: string; kind: string }[]>`
    UPDATE "Job" SET status = 'PENDING', "lockedAt" = NULL, "lockedBy" = NULL, attempts = GREATEST(attempts - 1, 0),
           "runAfter" = LEAST("runAfter", now()), "updatedAt" = now()
    WHERE status = 'RUNNING' AND left("lockedBy", ${prefiks.length}::int) = ${prefiks} AND NOT (kind = ANY(${bez}::text[]))
    RETURNING id, kind`
}

/** Oddaje pobrane zadanie bez wykonania (np. firma jeszcze niewidoczna dla workera): bez zużycia próby. */
export async function release(db: PrismaClient, job: ClaimedJob, delayMs: number, now = new Date()): Promise<void> {
  await db.job.update({
    where: { id: job.id },
    data: { status: 'PENDING', lockedAt: null, lockedBy: null, attempts: { decrement: 1 }, runAfter: new Date(now.getTime() + delayMs) },
  })
}

/**
 * Zadanie zrobione. Z `lockedBy` (wykonawca z puli) tylko wtedy, gdy wykonawca nadal trzyma zadanie: po utracie
 * blokady zadanie należy już do kolejki albo innego wykonawcy i wynik starego się nie liczy. Zwraca, czy zapisano.
 */
export async function complete(db: PrismaClient, id: string, lockedBy?: string | null): Promise<boolean> {
  const data = { status: 'DONE' as const, lockedAt: null, lastError: null, dedupeKey: null }
  if (!lockedBy) {
    await db.job.update({ where: { id }, data })
    return true
  }
  const r = await db.job.updateMany({ where: { id, lockedBy, status: 'RUNNING' }, data })
  return r.count > 0
}

export function backoffMs(attempts: number): number {
  return Math.min(30_000 * 2 ** Math.max(0, attempts - 1), 60 * 60_000)
}

export async function fail(db: PrismaClient, job: ClaimedJob, error: unknown, now = new Date()): Promise<'RETRY' | 'FAILED' | 'LOST'> {
  const message = (error instanceof Error ? error.message : String(error)).slice(0, 4000)
  // Błąd nieponawialny (brak kluczy, odmowa importu) kończy zadanie od razu — bez kolejnych pełnych odczytów API.
  const final = job.attempts >= job.maxAttempts || isNonRetryable(error)
  const data = final
    ? { status: 'FAILED' as const, lockedAt: null, lastError: message, dedupeKey: null }
    : { status: 'PENDING' as const, lockedAt: null, lastError: message, runAfter: new Date(now.getTime() + backoffMs(job.attempts)) }
  if (job.lockedBy) {
    // wykonawca, który stracił blokadę, nie nadpisuje stanu zadania przejętego przez kolejkę
    const r = await db.job.updateMany({ where: { id: job.id, lockedBy: job.lockedBy, status: 'RUNNING' }, data })
    if (!r.count) return 'LOST'
  } else await db.job.update({ where: { id: job.id }, data })
  return final ? 'FAILED' : 'RETRY'
}

/**
 * Zadania porzucone przez martwy proces: z wyczerpanymi próbami → FAILED (inaczej zadanie, które zabija worker,
 * krążyłoby bez końca), reszta → PENDING z opóźnieniem jak po błędzie (backoffMs). Krótki próg `olderThanMs` tylko dla
 * zadań wykonawcy z sygnałem życia (znacznik z `#`, `znacznikWykonawcy`); zadania wykonawcy bez sygnału (stary worker
 * w trakcie wdrożenia) trwają legalnie dłużej, więc dla nich co najmniej `PORZUCONE_BEZ_SYGNALU_MS`. Granicę liczy
 * zegar bazy, tak jak `lockedAt` (`now()` w `claimNext` i `odswiezBlokade`): rozjazd zegara workera i bazy nie
 * porzuca żywych zadań. `now` tylko dla testów. Zwraca liczbę przywróconych i zamkniętych.
 */
export async function reapStale(db: PrismaClient, olderThanMs: number, now?: Date): Promise<number> {
  const bezSygnaluMs = Math.max(olderThanMs, PORZUCONE_BEZ_SYGNALU_MS)
  const teraz = now ?? null
  // Jedna transakcja: spójny licznik i jeden punkt awarii.
  const [failed, requeued] = await db.$transaction([
    db.$executeRaw`
    UPDATE "Job" SET status = 'FAILED', "lockedAt" = NULL, "lockedBy" = NULL, "dedupeKey" = NULL,
           "lastError" = 'porzucone przez worker (timeout), wyczerpane próby', "updatedAt" = COALESCE(${teraz}::timestamptz, now())
    WHERE status = 'RUNNING' AND attempts >= "maxAttempts"
      AND "lockedAt" < COALESCE(${teraz}::timestamptz, now())
          - (CASE WHEN "lockedBy" LIKE '%#%' THEN ${olderThanMs}::float8 ELSE ${bezSygnaluMs}::float8 END) * INTERVAL '1 millisecond'`,
    // backoffMs w SQL: min(30 s · 2^(attempts−1), 1 h)
    db.$executeRaw`
    UPDATE "Job" SET status = 'PENDING', "lockedAt" = NULL, "lockedBy" = NULL,
           "lastError" = 'porzucone przez worker (timeout)', "updatedAt" = COALESCE(${teraz}::timestamptz, now()),
           "runAfter" = COALESCE(${teraz}::timestamptz, now()) + LEAST(30000 * POWER(2, GREATEST(0, attempts - 1)), 3600000) * INTERVAL '1 millisecond'
    WHERE status = 'RUNNING' AND attempts < "maxAttempts"
      AND "lockedAt" < COALESCE(${teraz}::timestamptz, now())
          - (CASE WHEN "lockedBy" LIKE '%#%' THEN ${olderThanMs}::float8 ELSE ${bezSygnaluMs}::float8 END) * INTERVAL '1 millisecond'`,
  ])
  return failed + requeued
}

/** Ślad wykonania zadań z harmonogramu (DONE) trzymamy dobę: wynik przebiegu jest w danych, nie w wierszu kolejki. */
export const CYKLICZNE_DONE_MS = 24 * 3600_000

/**
 * Sprzątanie zakończonych wierszy `Job` w porcjach (krótkie zapytania, bez długiej blokady tabeli): DONE zadań
 * z harmonogramu (`cykliczne`, `rdzen-*`, `cien-*`) po dobie, pozostałe DONE po `doneDni`, FAILED po `failedDni`
 * (ślad błędu czytają ekrany, np. „dane klienta: błąd odczytu”). Zwraca liczbę usuniętych wierszy.
 */
export async function sprzatajZadania(
  db: PrismaClient,
  opts: { cykliczne: readonly string[]; doneDni: number; failedDni: number; now?: Date; porcja?: number; maxPorcji?: number },
): Promise<number> {
  const now = opts.now ?? new Date()
  const porcja = opts.porcja ?? 5_000
  const maxPorcji = opts.maxPorcji ?? 20
  const cykl = new Date(now.getTime() - CYKLICZNE_DONE_MS)
  const done = new Date(now.getTime() - opts.doneDni * 24 * 3600_000)
  const failed = new Date(now.getTime() - opts.failedDni * 24 * 3600_000)
  const kinds = [...opts.cykliczne]
  let razem = 0
  for (let i = 0; i < maxPorcji; i++) {
    const n = await db.$executeRaw`
      DELETE FROM "Job" WHERE id IN (
        SELECT id FROM "Job"
        WHERE (status = 'DONE' AND ("updatedAt" < ${done}
                 OR ("updatedAt" < ${cykl} AND (kind = ANY(${kinds}::text[]) OR kind LIKE 'rdzen-%' OR kind LIKE 'cien-%'))))
           OR (status = 'FAILED' AND "updatedAt" < ${failed})
        LIMIT ${porcja})`
    razem += n
    if (n < porcja) break
  }
  return razem
}
