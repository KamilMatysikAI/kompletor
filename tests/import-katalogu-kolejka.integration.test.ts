// Import katalogu w kolejce firmy: długie pobieranie źródeł (minuty) nie wstrzymuje krótkich zadań firmy (odczyt
// zamówień, przydział, stany), a na wyłączność idzie tylko zapis katalogu. Dwa importy jednej firmy naraz dalej
// niemożliwe, tło firmy nie startuje obok importu. Źródła i zapis to atrapy: liczy się zachowanie kolejki.
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { RawSources } from '@/lib/import/katalog'
import { PulaZadan } from '@/lib/worker/pula'
import { OrgClients } from '@/lib/worker/petla'
import type { Handler } from '@/lib/worker/zadania'
import { ORG_A, testDb, testDbNow, testSystemDb, truncateAll } from './db'
import { testAppDbUrl } from './global-setup'

/** Bramka: obietnica, którą test zwalnia ręcznie. */
function bramka() {
  let otworz!: () => void
  const otwarta = new Promise<void>((r) => (otworz = r))
  return { otwarta, otworz }
}

const stan = vi.hoisted(() => ({
  pobieranie: null as null | { otwarta: Promise<void> },
  pobieranieStart: 0,
  zapisStart: 0,
  /** sprawdzenie wykonywane w trakcie zapisu katalogu (test podstawia) */
  wZapisie: null as null | (() => Promise<void>),
}))

vi.mock('@/lib/konfiguracja', async (orig) => ({
  ...(await orig<typeof import('@/lib/konfiguracja')>()),
  clientsForOrg: vi.fn(async () => ({
    bl: {},
    fakturownia: null,
    empik: null,
    missingOptional: [],
    config: { inventoryId: '1', warehouseId: 'glowny', wfirmaWarehouseId: null, shops: [], empikAccountId: null, channelNames: {} },
  })),
}))
vi.mock('@/lib/import/katalog', async (orig) => ({
  ...(await orig<typeof import('@/lib/import/katalog')>()),
  // Atrapa odczytu źródeł trwa, dopóki test nie otworzy bramki.
  collectSources: vi.fn(async () => {
    stan.pobieranieStart++
    await stan.pobieranie?.otwarta
    return { issues: [], stockSource: 'bl' } as unknown as RawSources
  }),
  analyze: vi.fn(() => ({ overrideProblems: [] })),
}))
vi.mock('@/lib/import/nadpisania', async (orig) => ({ ...(await orig<typeof import('@/lib/import/nadpisania')>()), loadOfferOverrides: vi.fn(() => []) }))
vi.mock('@/lib/import/zapis', async (orig) => ({
  ...(await orig<typeof import('@/lib/import/zapis')>()),
  persistImport: vi.fn(async () => {
    stan.zapisStart++
    await stan.wZapisie?.()
    return { runId: 'atrapa' }
  }),
}))

const { handlers } = await import('@/lib/worker/zadania')
const { claimNext, enqueue, reapStale, ZAPIS_IMPORTU_JOB, zapisNaWylacznosc } = await import('@/lib/worker/kolejka')
const { planSchedule } = await import('@/lib/worker/petla')
const { ostatniUdanyImport } = await import('@/lib/worker/harmonogram')

const a = testDb()
const sys = testSystemDb()
const orgs = new OrgClients({ appConnectionString: testAppDbUrl() })
const lista = [{ id: ORG_A, slug: 'test-a', name: 'A' }]

beforeEach(async () => {
  await truncateAll()
  stan.pobieranie = null
  stan.pobieranieStart = 0
  stan.zapisStart = 0
  stan.wZapisie = null
})
afterAll(() => Promise.all([a.$disconnect(), orgs.closeAll()]))

async function czekajNa(warunek: () => Promise<boolean>, ms = 15_000): Promise<void> {
  const t0 = Date.now()
  while (!(await warunek())) {
    if (Date.now() - t0 > ms) throw new Error('warunek nie spełniony w czasie')
    await new Promise((r) => setTimeout(r, 25))
  }
}

const status = async (id: string) => (await sys.job.findUniqueOrThrow({ where: { id } })).status

describe('import katalogu nie zatrzymuje kolejki firmy', () => {
  let terazBazy: number
  beforeEach(async () => {
    terazBazy = (await testDbNow(sys)).getTime()
  })
  // claimNext i reapStale porównują czasy z zegarem bazy, nie z zegarem procesu.
  const minus = (ms: number) => new Date(terazBazy - ms)

  it('w trakcie długiego pobierania krótkie zadania firmy są brane i kończone; drugi import i tło firmy czekają; zapis czeka na krótkie i idzie na wyłączność', async () => {
    const pobieranie = bramka()
    stan.pobieranie = pobieranie
    const wolna = bramka()
    let wolnaStart = 0
    const zrobione: string[] = []
    const h: Record<string, Handler> = {
      'import-katalogu': handlers['import-katalogu']!,
      faktura: async () => void zrobione.push('faktura'),
      'faktura-wolna': async () => {
        wolnaStart++
        await wolna.otwarta
        zrobione.push('faktura-wolna')
      },
      'produkt-zdjecia-z-oferty': async () => void zrobione.push('zdjecie'),
    }
    // trzy miejsca = dwa na zadania długie: drugi import albo zdjęcie mogłyby wejść, gdyby reguły toru pozwalały
    const pula = new PulaZadan({ system: sys, orgs, handlers: h, env: {}, workerId: 'test' }, { miejsca: 3, heartbeatMs: 60_000 })
    const imp = (await enqueue(a, 'import-katalogu', { salesDays: 0 }, { runAfter: minus(60_000), maxAttempts: 1 }))!
    await pula.dobierz(lista)
    await czekajNa(async () => stan.pobieranieStart === 1)

    const f1 = (await enqueue(a, 'faktura', null, { runAfter: minus(30_000) }))!
    const f2 = (await enqueue(a, 'faktura', null, { runAfter: minus(20_000) }))!
    const drugiImport = (await enqueue(a, 'import-katalogu', { salesDays: 0 }, { runAfter: minus(50_000), maxAttempts: 1 }))!
    const zdjecie = (await enqueue(a, 'produkt-zdjecia-z-oferty', null, { runAfter: minus(40_000) }))!
    // krótkie zadania firmy wychodzą, choć import dalej czyta źródła
    await czekajNa(async () => {
      await pula.dobierz(lista)
      return (await status(f1)) === 'DONE' && (await status(f2)) === 'DONE'
    })
    expect(await status(imp)).toBe('RUNNING')
    expect(stan.zapisStart).toBe(0)
    // drugi import tej firmy i jej tło nie startują obok importu w toku
    await pula.dobierz(lista)
    expect(await status(drugiImport)).toBe('PENDING')
    expect(await status(zdjecie)).toBe('PENDING')
    expect(stan.pobieranieStart).toBe(1)

    // krótkie zadanie w toku w chwili końca pobierania: zapis katalogu czeka, aż się skończy
    const wolnaId = (await enqueue(a, 'faktura-wolna', null, { runAfter: minus(10_000) }))!
    await czekajNa(async () => {
      await pula.dobierz(lista)
      return wolnaStart === 1
    })
    stan.wZapisie = async () => {
      // w trakcie zapisu firma jest na wyłączność: nic innego z firmy nie trwa i nic nowego nie zostaje pobrane
      const trwa = await sys.job.findMany({ where: { organizationId: ORG_A, status: 'RUNNING', id: { not: imp } }, select: { kind: true } })
      expect(trwa.every((j) => j.kind.startsWith('import-katalogu'))).toBe(true)
      await enqueue(a, 'faktura', null, { runAfter: minus(1_000) })
      expect(await claimNext(sys, 'obcy#1')).toBeNull()
    }
    pobieranie.otworz()
    await new Promise((r) => setTimeout(r, 400))
    expect(stan.zapisStart).toBe(0)
    expect(await sys.job.count({ where: { organizationId: ORG_A, status: 'RUNNING', kind: 'faktura' } })).toBe(0)
    wolna.otworz()
    await czekajNa(async () => (await status(imp)) === 'DONE')
    expect(stan.zapisStart).toBe(1)
    expect(await status(wolnaId)).toBe('DONE')
    stan.wZapisie = null

    // po imporcie firma pracuje dalej: drugi import, zdjęcie i faktura z czasu zapisu wychodzą
    await czekajNa(async () => {
      await pula.dobierz(lista)
      return (await sys.job.count({ where: { status: { not: 'DONE' } } })) === 0
    })
    await pula.zakoncz()
    expect(stan.zapisStart).toBe(2)
    expect(zrobione.filter((z) => z === 'faktura')).toHaveLength(3)
    expect(zrobione).toContain('zdjecie')
    expect(await sys.job.count({ where: { kind: ZAPIS_IMPORTU_JOB } })).toBe(0)
  })

  it('zatrzymanie workera, gdy zapis czeka na krótkie zadanie: import i znacznik wracają do kolejki, nowy worker robi import, firma nie stoi', async () => {
    const wolna = bramka()
    const h = (wolnaCzeka: boolean): Record<string, Handler> => ({
      'import-katalogu': handlers['import-katalogu']!,
      [ZAPIS_IMPORTU_JOB]: handlers[ZAPIS_IMPORTU_JOB]!,
      'faktura-wolna': async () => {
        if (wolnaCzeka) await wolna.otwarta
      },
      faktura: async () => {},
    })
    const stary = new PulaZadan({ system: sys, orgs, handlers: h(true), env: {}, workerId: 'stary-host:1' }, { miejsca: 3, heartbeatMs: 60_000 })
    const wolnaId = (await enqueue(a, 'faktura-wolna', null, { runAfter: minus(90_000), maxAttempts: 1 }))!
    await stary.dobierz(lista)
    const imp = (await enqueue(a, 'import-katalogu', { salesDays: 0 }, { runAfter: minus(60_000), maxAttempts: 1 }))!
    await stary.dobierz(lista)
    // pobieranie (atrapa bez bramki) skończone, zapis czeka na krótkie zadanie w toku
    await czekajNa(async () => (await sys.job.count({ where: { kind: ZAPIS_IMPORTU_JOB, status: 'RUNNING' } })) === 1)
    expect(stan.zapisStart).toBe(0)
    stary.zatrzymaj()
    const w = await stary.zakonczZLimitem(100)
    expect(w.oddane.map((o) => o.id).sort()).toEqual(expect.arrayContaining([imp, wolnaId].sort()))
    // przerwany import zdejmuje znacznik sam (albo zostaje po nim wiersz do wzięcia, który kończy się bez skutku)
    await czekajNa(async () => (await sys.job.count({ where: { kind: ZAPIS_IMPORTU_JOB, status: 'RUNNING' } })) === 0)
    expect(stan.zapisStart).toBe(0)
    expect(await sys.job.findUniqueOrThrow({ where: { id: imp } })).toMatchObject({ status: 'PENDING', attempts: 0 })

    const nowy = new PulaZadan({ system: sys, orgs, handlers: h(false), env: {}, workerId: 'nowy-host:1' }, { miejsca: 3, heartbeatMs: 60_000 })
    const f = (await enqueue(a, 'faktura', null, { runAfter: minus(1_000) }))!
    await czekajNa(async () => {
      await nowy.dobierz(lista)
      return (await sys.job.count({ where: { status: { notIn: ['DONE'] } } })) === 0
    })
    await nowy.zakoncz()
    expect(stan.zapisStart).toBe(1)
    expect(await status(f)).toBe('DONE')
    wolna.otworz()
    await w.czekajNaZostajace()
    await stary.zakoncz()
    expect(await status(imp)).toBe('DONE')
  })

  it('proces zginął w trakcie zapisu: znacznik zamyka kolejka jak porzucone zadanie i firma znów dostaje zadania', async () => {
    const imp = (await enqueue(a, 'import-katalogu', null, { runAfter: minus(0), maxAttempts: 2 }))!
    expect(await claimNext(sys, 'martwy-host:1#abcd1234')).toMatchObject({ id: imp })
    const zapis = bramka()
    const p = zapisNaWylacznosc(a, { id: imp }, async () => {
      await zapis.otwarta
      return 'zapisane'
    })
    await czekajNa(async () => (await sys.job.count({ where: { kind: ZAPIS_IMPORTU_JOB, status: 'RUNNING' } })) === 1)
    const znacznik = (await sys.job.findFirstOrThrow({ where: { kind: ZAPIS_IMPORTU_JOB } }))!
    expect(znacznik.lockedBy).toBe('martwy-host:1#abcd1234') // znacznik wykonawcy importu: wraca z nim przy zatrzymaniu
    const f = (await enqueue(a, 'faktura', null, { runAfter: minus(1_000) }))!
    expect(await claimNext(sys, 'w#1')).toBeNull() // zapis trwa: firma na wyłączność
    // brak sygnału życia dłużej niż próg porzucenia
    await sys.job.updateMany({ where: { id: { in: [imp, znacznik.id] } }, data: { lockedAt: minus(6 * 60_000) } })
    expect(await reapStale(sys, 5 * 60_000)).toBe(2)
    expect(await sys.job.findUniqueOrThrow({ where: { id: znacznik.id } })).toMatchObject({ status: 'FAILED', dedupeKey: null })
    expect(await claimNext(sys, 'w#1')).toMatchObject({ id: f })
    zapis.otworz()
    expect(await p).toBe('zapisane')
    expect(await sys.job.count({ where: { kind: ZAPIS_IMPORTU_JOB } })).toBe(0)
  })
})

describe('import katalogu po restarcie workera', () => {
  const minus = (ms: number) => new Date(Date.now() - ms)
  const GODZINA = 3600_000
  const deps = { system: sys, orgs, handlers: {}, env: {}, workerId: 'test' }
  const plan = [{ kind: 'import-katalogu', everyMs: 24 * GODZINA, payload: { salesDays: 0 }, ostatniUdany: ostatniUdanyImport }]
  const przebieg = (status: 'OK' | 'PARTIAL' | 'FAILED', temuMs: number, kind = 'katalog-bl-wfirma') =>
    a.importRun.create({ data: { kind, status, startedAt: minus(temuMs), finishedAt: minus(temuMs - 60_000) } })
  const zaplanowane = () => sys.job.count({ where: { kind: 'import-katalogu' } })

  it('okres liczony od ostatniego udanego przebiegu w bazie, nie od startu procesu: seria restartów nie robi serii importów', async () => {
    await przebieg('PARTIAL', 2 * GODZINA) // udany z problemem jednego źródła też się liczy
    await przebieg('FAILED', GODZINA) // nieudany nie przesuwa okresu
    // trzy „restarty” (nowa pamięć procesu) w ciągu godziny: żadnego importu
    for (let i = 0; i < 3; i++) expect((await planSchedule(deps, lista, plan, new Map(), Date.now() + i * 20 * 60_000)).planned).toBe(0)
    expect(await zaplanowane()).toBe(0)
    // po upływie okresu od udanego przebiegu: import
    expect((await planSchedule(deps, lista, plan, new Map(), Date.now() + 22 * GODZINA + 60_000)).planned).toBe(1)
    expect(await zaplanowane()).toBe(1)
  })

  it('bez udanego przebiegu w bazie import planuje się od razu, jak dawniej', async () => {
    await przebieg('FAILED', GODZINA)
    await przebieg('OK', GODZINA, 'przeprowadzka-inna') // przebieg innego rodzaju się nie liczy
    const last = new Map<string, number>()
    expect((await planSchedule(deps, lista, plan, last, Date.now())).planned).toBe(1)
    // w tym samym procesie okres liczy pamięć harmonogramu
    expect((await planSchedule(deps, lista, plan, last, Date.now() + GODZINA)).planned).toBe(0)
  })
})
