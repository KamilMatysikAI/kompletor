// Pula workera: długie zadanie jednej firmy nie zatrzymuje pozostałych, jedno miejsce zawsze dla zadań krótkich,
// sygnał życia w trakcie wykonania i wynik pominięty po utracie blokady.
import { afterAll, beforeEach, describe, expect, it } from 'vitest'
import { PRZEPROWADZKA_JOB } from '@/lib/przeprowadzka/z-panelu'
import { claimNext, enqueue, reapStale, znacznikWykonawcy } from '@/lib/worker/kolejka'
import { executeJob, OrgClients, type JobOutcome, type WorkerDeps } from '@/lib/worker/petla'
import { limitDlugich, PulaZadan, pulaZEnv } from '@/lib/worker/pula'
import type { Handler } from '@/lib/worker/zadania'
import { ORG_A, ORG_B, TEST_ORGS, testDb, testSystemDb, truncateAll } from './db'
import { testAppDbUrl } from './global-setup'

const a = testDb()
const b = testDb({ organizationId: ORG_B })
const sys = testSystemDb()
const orgs = new OrgClients({ appConnectionString: testAppDbUrl() })
const lista = [
  { id: ORG_A, slug: 'test-a', name: 'A' },
  { id: ORG_B, slug: 'test-b', name: 'B' },
]
beforeEach(() => truncateAll(a))
afterAll(() => Promise.all([a.$disconnect(), b.$disconnect(), orgs.closeAll()]))

/** Handler, który trwa, dopóki test go nie zwolni. */
function zawieszony() {
  let zwolnij!: () => void
  const koniec = new Promise<void>((r) => (zwolnij = r))
  let start!: () => void
  const wystartowal = new Promise<void>((r) => (start = r))
  const handler: Handler = async () => {
    start()
    await koniec
  }
  return { handler, zwolnij, wystartowal }
}

const minus = (ms: number) => new Date(Date.now() - ms)

async function czekajNa(warunek: () => Promise<boolean>, ms = 10_000): Promise<void> {
  const t0 = Date.now()
  while (!(await warunek())) {
    if (Date.now() - t0 > ms) throw new Error('warunek nie spełniony w czasie')
    await new Promise((r) => setTimeout(r, 25))
  }
}

describe('pula workera', () => {
  it('ustawienia z env: domyślnie ostrożnie, zła wartość = błąd na starcie', () => {
    expect(pulaZEnv({})).toEqual({ miejsca: 2, heartbeatMs: 30_000, porzuconeMs: 5 * 60_000, retencjaDni: 30, retencjaBledowDni: 90, zatrzymanieMs: 45_000 })
    expect(pulaZEnv({ WORKER_STOP_LIMIT_S: '20' })).toMatchObject({ zatrzymanieMs: 20_000 })
    expect(() => pulaZEnv({ WORKER_STOP_LIMIT_S: '0' })).toThrow(/WORKER_STOP_LIMIT_S/)
    expect(pulaZEnv({ WORKER_CONCURRENCY: '4', JOB_RETENCJA_DNI: '120' })).toMatchObject({ miejsca: 4, retencjaDni: 120, retencjaBledowDni: 120 })
    expect(() => pulaZEnv({ WORKER_CONCURRENCY: '0' })).toThrow(/WORKER_CONCURRENCY/)
    expect(() => pulaZEnv({ WORKER_CONCURRENCY: 'dwa' })).toThrow(/WORKER_CONCURRENCY/)
    expect(() => pulaZEnv({ WORKER_HEARTBEAT_S: '120', WORKER_STALE_MIN: '5' })).toThrow(/WORKER_STALE_MIN/)
    expect([1, 2, 3, 4].map(limitDlugich)).toEqual([1, 1, 2, 3])
  })

  for (const miejsca of [1, 2]) {
    it(`długi import firmy A, pilna faktura firmy B (${miejsca} ${miejsca === 1 ? 'miejsce = dawny worker' : 'miejsca'})`, async () => {
      const imp = zawieszony()
      const zrobione: string[] = []
      const handlers: Record<string, Handler> = {
        'import-katalogu': imp.handler,
        faktura: async (_db, _p, ctx) => void zrobione.push(ctx.organizationId),
      }
      const deps: WorkerDeps = { system: sys, orgs, handlers, env: {}, workerId: 'test' }
      const pula = new PulaZadan(deps, { miejsca, heartbeatMs: 60_000 })
      await enqueue(a, 'import-katalogu', null, { runAfter: minus(60_000) })
      const faktB = (await enqueue(b, 'faktura', null, { runAfter: minus(1_000) }))!
      await pula.dobierz(lista)
      await imp.wystartowal
      if (miejsca === 1) {
        // jedno miejsce (jak dawny worker): faktura firmy B czeka na koniec importu firmy A
        await new Promise((r) => setTimeout(r, 300))
        expect(await pula.dobierz(lista)).toBe(0)
        expect(await sys.job.findUniqueOrThrow({ where: { id: faktB } })).toMatchObject({ status: 'PENDING' })
        imp.zwolnij()
        await pula.zakoncz()
        await pula.dobierz(lista)
        await pula.zakoncz()
        expect(zrobione).toEqual([ORG_B])
      } else {
        await czekajNa(async () => (await sys.job.findUniqueOrThrow({ where: { id: faktB } })).status === 'DONE')
        expect(zrobione).toEqual([ORG_B])
        expect(pula.zajete).toBe(1) // import dalej trwa
        imp.zwolnij()
        await pula.zakoncz()
      }
      expect((await sys.job.findMany({ select: { status: true } })).map((j) => j.status)).toEqual(['DONE', 'DONE'])
    })
  }

  it('jedno miejsce zawsze dla krótkich: przy imporcie A i zdjęciach B zadanie z harmonogramu B nie czeka', async () => {
    const imp = zawieszony()
    const zdj = zawieszony()
    const zrobione: string[] = []
    const handlers: Record<string, Handler> = {
      'import-katalogu': imp.handler,
      'produkt-zdjecia-z-oferty': zdj.handler,
      'rdzen-fanout': async (_db, _p, ctx) => void zrobione.push(ctx.organizationId),
    }
    const pula = new PulaZadan({ system: sys, orgs, handlers, env: {}, workerId: 'test' }, { miejsca: 2, heartbeatMs: 60_000 })
    await enqueue(a, 'import-katalogu', null, { runAfter: minus(60_000) })
    await enqueue(b, 'produkt-zdjecia-z-oferty', null, { runAfter: minus(50_000) })
    await pula.dobierz(lista)
    await imp.wystartowal
    expect(pula.zajete).toBe(1) // zdjęcie B nie zajmuje ostatniego miejsca
    await enqueue(b, 'rdzen-fanout', null, { dedupeKey: 'harmonogram:rdzen-fanout' })
    await pula.dobierz(lista)
    await czekajNa(async () => zrobione.length === 1)
    imp.zwolnij()
    await pula.zakoncz()
    await pula.dobierz(lista) // teraz zdjęcie
    await zdj.wystartowal
    zdj.zwolnij()
    await pula.zakoncz()
    expect(zrobione).toEqual([ORG_B])
  })

  it('zaległość firmy A nie wstrzymuje firmy B: przy jednym miejscu zadania obu firm wychodzą na przemian', async () => {
    const kolejnosc: string[] = []
    const handlers: Record<string, Handler> = { faktura: async (_db, _p, ctx) => void kolejnosc.push(ctx.organizationId === ORG_A ? 'A' : 'B') }
    const pula = new PulaZadan({ system: sys, orgs, handlers, env: {}, workerId: 'test' }, { miejsca: 1, heartbeatMs: 60_000 })
    for (let i = 0; i < 6; i++) await enqueue(a, 'faktura', null, { runAfter: minus(600_000 - i * 1000) })
    for (let i = 0; i < 3; i++) await enqueue(b, 'faktura', null, { runAfter: minus(10_000 - i * 1000) })
    for (let i = 0; i < 20 && kolejnosc.length < 9; i++) {
      await pula.dobierz(lista)
      await pula.zakoncz()
    }
    expect(kolejnosc.join('')).toBe('ABABABAAA')
  })

  it('błąd w obsłudze wyniku nie wywraca puli: zakończenie czeka i wraca, błąd trafia do logu', async () => {
    const log: string[] = []
    const pula = new PulaZadan(
      { system: sys, orgs, handlers: { x: async () => {} }, env: {}, workerId: 'test', log: (m) => void log.push(m) },
      { miejsca: 1, heartbeatMs: 60_000 },
      () => {
        throw new Error('log padł')
      },
    )
    await enqueue(a, 'x')
    await pula.dobierz(lista)
    await pula.zakoncz()
    await new Promise((r) => setTimeout(r, 20))
    expect(pula.zajete).toBe(0)
    expect(log.some((m) => m.includes('log padł'))).toBe(true)
  })

  it('sygnał życia odświeża lockedAt; po utracie blokady handler dostaje przerwanie, a wynik nie nadpisuje kolejki', async () => {
    const imp = zawieszony()
    let przerwany = false
    const wyniki: JobOutcome[] = []
    const handlers: Record<string, Handler> = {
      dlugie: async (_db, _p, ctx) => {
        ctx.signal?.addEventListener('abort', () => (przerwany = true))
        await imp.handler(_db, _p, ctx)
      },
    }
    const pula = new PulaZadan({ system: sys, orgs, handlers, env: {}, workerId: 'test' }, { miejsca: 2, heartbeatMs: 50 }, (o) => wyniki.push(o))
    const id = (await enqueue(a, 'dlugie'))!
    await pula.dobierz(lista)
    await imp.wystartowal
    const t0 = (await sys.job.findUniqueOrThrow({ where: { id } })).lockedAt!
    await czekajNa(async () => (await sys.job.findUniqueOrThrow({ where: { id } })).lockedAt!.getTime() > t0.getTime())
    // kolejka uznaje zadanie za porzucone (jak reapStale) i oddaje je do ponowienia
    await sys.job.update({ where: { id }, data: { status: 'PENDING', lockedAt: null, lockedBy: null, runAfter: new Date(Date.now() + 3600_000) } })
    await czekajNa(async () => przerwany)
    imp.zwolnij()
    await pula.zakoncz()
    expect(wyniki).toMatchObject([{ kind: 'LOST', jobId: id }])
    expect(await sys.job.findUniqueOrThrow({ where: { id } })).toMatchObject({ status: 'PENDING', lockedBy: null })
  })

  it('trzy firmy przy jednym miejscu: zaległości wychodzą po kolei, świeże zadanie C nie czeka na starsze A i B', async () => {
    const ORG_C = 'test_c'
    await truncateAll(a, [...TEST_ORGS, { ...TEST_ORGS[1], id: ORG_C, slug: 'test-c', name: 'Firma testowa C' }])
    const c = testDb({ organizationId: ORG_C })
    try {
      const kolejnosc: string[] = []
      const litera = (o: string) => (o === ORG_A ? 'A' : o === ORG_B ? 'B' : 'C')
      const handlers: Record<string, Handler> = { faktura: async (_db, _p, ctx) => void kolejnosc.push(litera(ctx.organizationId)) }
      const pula = new PulaZadan({ system: sys, orgs, handlers, env: {}, workerId: 'test' }, { miejsca: 1, heartbeatMs: 60_000 })
      const trzy = [...lista, { id: ORG_C, slug: 'test-c', name: 'C' }]
      const krok = async () => {
        await pula.dobierz(trzy)
        await pula.zakoncz()
      }
      for (let k = 0; k < 4; k++) await enqueue(a, 'faktura', null, { runAfter: minus(900_000 - k * 1000) })
      for (let k = 0; k < 4; k++) await enqueue(b, 'faktura', null, { runAfter: minus(800_000 - k * 1000) })
      for (let k = 0; k < 2; k++) await enqueue(c, 'faktura', null, { runAfter: minus(700_000 - k * 1000) })
      for (let i = 0; i < 6; i++) await krok()
      expect(kolejnosc.join('')).toBe('ABCABC')
      await enqueue(c, 'faktura', null) // świeże zadanie C, A i B mają jeszcze po dwa starsze
      for (let i = 0; i < 20 && kolejnosc.length < 11; i++) await krok()
      // C obsłużona ostatnia, więc A i B po jednym, potem świeże C, zanim zejdą ich pozostałe starsze zadania
      // (dawniej, z jedną zapamiętaną firmą: ABCABC + ABABC)
      expect(kolejnosc.join('')).toBe('ABCABCABCAB')
    } finally {
      await c.$disconnect()
    }
  })

  it('błąd handlera przy odświeżeniu blokady w locie: bez fałszywego logu „utracona blokada”', async () => {
    const log: string[] = []
    let odswiezenieRuszylo!: () => void
    const ruszylo = new Promise<void>((r) => (odswiezenieRuszylo = r))
    // odświeżenie blokady (jedyny $executeRaw w wykonaniu zadania) startuje, ale kończy się dopiero po zapisie błędu
    const system = new Proxy(sys, {
      get(t, k, r) {
        if (k !== '$executeRaw') return Reflect.get(t, k, r)
        return async (...args: Parameters<typeof sys.$executeRaw>) => {
          odswiezenieRuszylo()
          await new Promise((res) => setTimeout(res, 300))
          return t.$executeRaw(...args)
        }
      },
    })
    const handlers: Record<string, Handler> = {
      psuje: async () => {
        await ruszylo
        throw new Error('handler padł')
      },
    }
    const deps: WorkerDeps = { system, orgs, handlers, env: {}, workerId: 'test', log: (m) => void log.push(m) }
    const id = (await enqueue(a, 'psuje', null, { maxAttempts: 1 }))!
    const job = (await claimNext(sys, znacznikWykonawcy('test')))!
    const out = await executeJob(deps, lista, job, { heartbeatMs: 20 })
    expect(out).toMatchObject({ kind: 'FAILED', error: 'handler padł' })
    await new Promise((r) => setTimeout(r, 400)) // odświeżenie w locie kończy się po zapisie błędu (0 wierszy)
    expect(log.filter((m) => m.includes('utracona blokada'))).toEqual([])
    expect(await sys.job.findUniqueOrThrow({ where: { id } })).toMatchObject({ status: 'FAILED' })
  })
  it('wykonawca bez sygnału życia (starsza wersja workera) bierze zadanie na wyłączność (przeprowadzkę) i znika: dwa nowe procesy po kilku minutach obsługują resztę firmy', async () => {
    const zrobione: string[] = []
    const handlers: Record<string, Handler> = {
      faktura: async (_db, _p, ctx) => void zrobione.push(`faktura ${ctx.organizationId === ORG_A ? 'A' : 'B'}`),
      'rdzen-fanout': async (_db, _p, ctx) => void zrobione.push(`rdzen ${ctx.organizationId === ORG_A ? 'A' : 'B'}`),
    }
    // odchodzący kontener przy wdrożeniu: znacznik `host:pid` bez sygnału życia, zadanie zostaje RUNNING
    const imp = (await enqueue(a, PRZEPROWADZKA_JOB, null, { dedupeKey: 'przeprowadzka', maxAttempts: 1 }))!
    expect((await claimNext(sys, '46605bd7f973:1'))!.id).toBe(imp)
    await enqueue(a, 'faktura', null, { runAfter: minus(1_000) })
    await enqueue(a, 'rdzen-fanout', null, { dedupeKey: 'harmonogram:rdzen-fanout' })
    await enqueue(b, 'faktura', null, { runAfter: minus(1_000) })
    const p1 = new PulaZadan({ system: sys, orgs, handlers, env: {}, workerId: 'nowy-1:1' }, { miejsca: 2, heartbeatMs: 60_000 })
    const p2 = new PulaZadan({ system: sys, orgs, handlers, env: {}, workerId: 'nowy-2:1' }, { miejsca: 2, heartbeatMs: 60_000 })
    const obrot = async () => {
      await Promise.all([p1.dobierz(lista), p2.dobierz(lista)])
      await Promise.all([p1.zakoncz(), p2.zakoncz()])
    }
    // tuż po pobraniu przeprowadzka może jeszcze legalnie trwać: firma A czeka, firma B pracuje
    await sys.job.update({ where: { id: imp }, data: { lockedAt: minus(60_000) } })
    await obrot()
    expect(zrobione).toEqual(['faktura B'])
    // wykonawca nie odświeża zadania (nie umie albo nie żyje): po kilku minutach firma A znów dostaje zadania
    await sys.job.update({ where: { id: imp }, data: { lockedAt: minus(4 * 60_000) } })
    for (let i = 0; i < 3; i++) await obrot()
    expect(zrobione.sort()).toEqual(['faktura A', 'faktura B', 'rdzen A'])
    // samo zadanie nie wraca szybciej niż dawniej: wykonawca bez sygnału może nadal czytać źródła
    expect(await reapStale(sys, 5 * 60_000)).toBe(0)
    expect(await sys.job.findUniqueOrThrow({ where: { id: imp } })).toMatchObject({ status: 'RUNNING', lockedBy: '46605bd7f973:1' })
  })

  it('po sygnale zatrzymania pula nie bierze żadnego zadania: ani przed pobraniem (wolne miejsce, w kolejce import na wyłączność), ani w trakcie dobierania', async () => {
    const zrobione: string[] = []
    const handlers: Record<string, Handler> = {
      'import-katalogu': async () => void zrobione.push('import'),
      faktura: async (_db, _p, ctx) => void zrobione.push(ctx.organizationId),
    }
    const deps: WorkerDeps = { system: sys, orgs, handlers, env: {}, workerId: 'test' }
    // sygnał przyszedł w trakcie obrotu (sprzątanie, harmonogram, lista firm), zanim pętla doszła do dobierania
    const pula = new PulaZadan(deps, { miejsca: 2, heartbeatMs: 60_000 })
    const imp = (await enqueue(a, 'import-katalogu', null, { runAfter: minus(60_000) }))!
    pula.zatrzymaj()
    expect(await pula.dobierz(lista)).toBe(0)
    expect(await sys.job.findUniqueOrThrow({ where: { id: imp } })).toMatchObject({ status: 'PENDING', lockedBy: null, attempts: 0 })
    // sygnał w trakcie dobierania: pobranie w locie się kończy, następnego nie ma
    await sys.job.delete({ where: { id: imp } })
    await enqueue(a, 'faktura', null, { runAfter: minus(2_000) })
    await enqueue(b, 'faktura', null, { runAfter: minus(1_000) })
    const druga = new PulaZadan(deps, { miejsca: 2, heartbeatMs: 60_000 })
    const dobieranie = druga.dobierz(lista)
    druga.zatrzymaj()
    expect(await dobieranie).toBe(1)
    await druga.zakoncz()
    expect(zrobione).toHaveLength(1)
    expect(await sys.job.count({ where: { status: 'PENDING' } })).toBe(1)
  })

  it('zatrzymanie z limitem: zadanie dłuższe niż limit wraca do kolejki i bierze je drugi wykonawca od razu; packshot zostaje do progu porzucenia', async () => {
    const imp = zawieszony()
    const pack = zawieszony()
    let przerwany = false
    const wyniki: JobOutcome[] = []
    const zrobioneNowy: string[] = []
    const stareHandlery: Record<string, Handler> = {
      // zadanie, które nie kończy się przed limitem (np. przeprowadzka czytająca źródła)
      [PRZEPROWADZKA_JOB]: async (_db, _p, ctx) => {
        ctx.signal?.addEventListener('abort', () => (przerwany = true))
        await imp.handler(_db, _p, ctx)
      },
      'produkt-packshot': pack.handler,
    }
    const stary = new PulaZadan({ system: sys, orgs, handlers: stareHandlery, env: {}, workerId: 'stary-host:1' }, { miejsca: 3, heartbeatMs: 50 }, (o) => wyniki.push(o))
    const nowy = new PulaZadan(
      { system: sys, orgs, handlers: { [PRZEPROWADZKA_JOB]: async () => void zrobioneNowy.push('import'), faktura: async () => void zrobioneNowy.push('faktura') }, env: {}, workerId: 'nowy-host:1' },
      { miejsca: 2, heartbeatMs: 60_000 },
    )
    const impId = (await enqueue(a, PRZEPROWADZKA_JOB, null, { runAfter: minus(60_000), maxAttempts: 1 }))!
    const packId = (await enqueue(b, 'produkt-packshot', null, { runAfter: minus(50_000) }))!
    expect(await stary.dobierz(lista)).toBe(2)
    await Promise.all([imp.wystartowal, pack.wystartowal])
    // faktura firmy A czeka za przeprowadzką na wyłączność: firma A stoi, dopóki przeprowadzkę trzyma stary wykonawca
    await enqueue(a, 'faktura', null, { runAfter: minus(1_000) })
    expect(await nowy.dobierz(lista)).toBe(0)

    stary.zatrzymaj()
    // od sygnału zadanie do oddania nie odświeża już lockedAt; packshot (nieoddawany) odświeża dalej
    const impPrzed = (await sys.job.findUniqueOrThrow({ where: { id: impId } })).lockedAt!.getTime()
    const packPrzed = (await sys.job.findUniqueOrThrow({ where: { id: packId } })).lockedAt!.getTime()
    await new Promise((r) => setTimeout(r, 250))
    expect((await sys.job.findUniqueOrThrow({ where: { id: impId } })).lockedAt!.getTime()).toBe(impPrzed)
    expect((await sys.job.findUniqueOrThrow({ where: { id: packId } })).lockedAt!.getTime()).toBeGreaterThan(packPrzed)

    const w = await stary.zakonczZLimitem(100)
    expect(w.oddane).toEqual([{ id: impId, kind: PRZEPROWADZKA_JOB }])
    expect(w.zostaja).toEqual(['produkt-packshot'])
    // próba niezaliczona: zadanie z jedną próbą da się wziąć jeszcze raz
    expect(await sys.job.findUniqueOrThrow({ where: { id: impId } })).toMatchObject({ status: 'PENDING', lockedBy: null, lockedAt: null, attempts: 0 })
    expect(await sys.job.findUniqueOrThrow({ where: { id: packId } })).toMatchObject({ status: 'RUNNING', lockedBy: expect.stringMatching(/^stary-host:1#/) })
    await czekajNa(async () => przerwany)

    // drugi wykonawca bierze import od razu, bez czekania na próg porzucenia, a potem resztę firmy A
    expect(await reapStale(sys, 5 * 60_000)).toBe(0)
    await nowy.dobierz(lista)
    await nowy.zakoncz()
    await nowy.dobierz(lista)
    await nowy.zakoncz()
    expect(zrobioneNowy).toEqual(['import', 'faktura'])
    expect(await sys.job.findUniqueOrThrow({ where: { id: impId } })).toMatchObject({ status: 'DONE' })

    // spóźniony koniec starego wykonawcy nie nadpisuje wyniku nowego
    imp.zwolnij()
    pack.zwolnij()
    await w.czekajNaZostajace()
    await stary.zakoncz()
    expect(wyniki.find((o) => o.kind !== 'NONE' && o.jobId === impId)).toMatchObject({ kind: 'LOST' })
    expect(await sys.job.findUniqueOrThrow({ where: { id: impId } })).toMatchObject({ status: 'DONE' })
    expect(await sys.job.findUniqueOrThrow({ where: { id: packId } })).toMatchObject({ status: 'DONE' })
  })

  it('drugi sygnał: oddanie bez czekania na limit; oddaje tylko zadania tego procesu', async () => {
    const imp = zawieszony()
    const pula = new PulaZadan({ system: sys, orgs, handlers: { 'import-katalogu': imp.handler }, env: {}, workerId: 'host-x:7' }, { miejsca: 2, heartbeatMs: 60_000 })
    const id = (await enqueue(a, 'import-katalogu', null, { runAfter: minus(60_000) }))!
    // zadanie innego procesu o podobnym znaczniku nie jest oddawane
    const obce = (await enqueue(b, 'faktura'))!
    await sys.job.update({ where: { id: obce }, data: { status: 'RUNNING', lockedBy: 'host-x:70#abcdef12', lockedAt: new Date(), attempts: 1 } })
    await pula.dobierz(lista)
    await imp.wystartowal
    pula.zatrzymaj()
    const t0 = Date.now()
    const w = await pula.zakonczZLimitem(60_000, new Promise((r) => setTimeout(r, 50)))
    expect(Date.now() - t0).toBeLessThan(5_000)
    expect(w.oddane.map((o) => o.id)).toEqual([id])
    expect(await sys.job.findUniqueOrThrow({ where: { id: obce } })).toMatchObject({ status: 'RUNNING', lockedBy: 'host-x:70#abcdef12' })
    imp.zwolnij()
    await pula.zakoncz()
  })
})
