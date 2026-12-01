// Harmonogram: zadanie okresowe, które przepadło bez wykonania pracy, wraca po krótkiej zwłoce, a nie po pełnym okresie.
import { afterAll, beforeEach, describe, expect, it } from 'vitest'
import { claimNext, complete, enqueue, fail, reapStale } from '@/lib/worker/kolejka'
import { LIMIT_PONOWIEN_W_OKRESIE, OrgClients, PONOWIENIE_ZGUBIONEGO_MS, planSchedule, type ScheduleEntry, type WorkerDeps } from '@/lib/worker/petla'
import { ORG_A, testDb, testSystemDb, truncateAll } from './db'
import { testAppDbUrl } from './global-setup'
import { seedBase } from './rdzen-fixtures'

const a = testDb()
const sys = testSystemDb()
const orgs = new OrgClients({ appConnectionString: testAppDbUrl() })
const deps: WorkerDeps = { system: sys, orgs, handlers: {}, env: {}, workerId: 'test' }
const firmy = [{ id: ORG_A, slug: 'test-a', name: 'A' }]
const GODZINA = 3600_000
const plan: ScheduleEntry[] = [{ kind: 'okresowe', everyMs: GODZINA }]
const T = 10 * GODZINA

beforeEach(async () => {
  await truncateAll()
  await seedBase(a)
})
afterAll(async () => {
  await orgs.closeAll()
  await a.$disconnect()
})

/** Bierze zadanie jak stary worker (bez sygnału życia) i porzuca je: `reapStale` z zegarem 2 h później. */
async function porzuc(): Promise<void> {
  const job = await claimNext(sys, 'stary-worker')
  expect(job).not.toBeNull()
  expect(await reapStale(sys, 60_000, new Date(Date.now() + 2 * GODZINA))).toBe(1)
}

const zadania = () => sys.job.findMany({ where: { kind: 'okresowe' }, orderBy: { createdAt: 'asc' }, select: { status: true, lastError: true, dedupeKey: true } })

describe('harmonogram: zgubione zadanie okresowe', () => {
  it('klucz harmonogramu na zakończonym wierszu (ręczne zamknięcie poza kolejką) nie blokuje zakładania zadań', async () => {
    const id = await enqueue(a, 'okresowe', null, { dedupeKey: 'harmonogram:okresowe', maxAttempts: 1 })
    // stan po ręcznym „zwolnieniu”: FAILED, ale klucz został
    await sys.job.update({ where: { id: id! }, data: { status: 'FAILED', lastError: 'porzucone przez worker wyłączony przy wdrożeniu (zwolnione ręcznie)' } })
    expect(await planSchedule(deps, firmy, plan, new Map(), T)).toEqual({ planned: 1, errors: [] })
    const z = await zadania()
    expect(z.map((j) => [j.status, j.dedupeKey])).toEqual([
      ['FAILED', null],
      ['PENDING', 'harmonogram:okresowe'],
    ])
  })

  it('porzucone przez wykonawcę → ponowione po krótkiej zwłoce, najwyżej LIMIT_PONOWIEN_W_OKRESIE razy na okres', async () => {
    const last = new Map<string, number>()
    expect((await planSchedule(deps, firmy, plan, last, T)).planned).toBe(1)
    await porzuc()
    expect((await zadania()).map((j) => j.status)).toEqual(['FAILED'])
    // przed zwłoką nic
    expect((await planSchedule(deps, firmy, plan, last, T + PONOWIENIE_ZGUBIONEGO_MS - 1)).planned).toBe(0)
    let t = T + PONOWIENIE_ZGUBIONEGO_MS
    for (let i = 0; i < LIMIT_PONOWIEN_W_OKRESIE; i++) {
      expect((await planSchedule(deps, firmy, plan, last, t)).planned).toBe(1)
      await porzuc()
      t += PONOWIENIE_ZGUBIONEGO_MS
    }
    // limit wyczerpany: dalej nic aż do końca okresu
    expect((await planSchedule(deps, firmy, plan, last, t)).planned).toBe(0)
    expect((await planSchedule(deps, firmy, plan, last, T + GODZINA - 1)).planned).toBe(0)
    // nowy okres: zwykłe zaplanowanie i nowy limit
    expect((await planSchedule(deps, firmy, plan, last, T + GODZINA)).planned).toBe(1)
    await porzuc()
    expect((await planSchedule(deps, firmy, plan, last, T + GODZINA + PONOWIENIE_ZGUBIONEGO_MS)).planned).toBe(1)
  })

  it('zadanie zrobione albo zakończone błędem handlera nie jest ponawiane przed końcem okresu', async () => {
    const last = new Map<string, number>()
    expect((await planSchedule(deps, firmy, plan, last, T)).planned).toBe(1)
    const j1 = await claimNext(sys, 'w')
    await complete(sys, j1!.id)
    expect((await planSchedule(deps, firmy, plan, last, T + PONOWIENIE_ZGUBIONEGO_MS)).planned).toBe(0)
    expect((await planSchedule(deps, firmy, plan, last, T + GODZINA)).planned).toBe(1)
    const j2 = await claimNext(sys, 'w')
    expect(await fail(sys, j2!, new Error('źródło odmówiło'))).toBe('FAILED')
    expect((await planSchedule(deps, firmy, plan, last, T + GODZINA + PONOWIENIE_ZGUBIONEGO_MS)).planned).toBe(0)
    expect((await planSchedule(deps, firmy, plan, last, T + GODZINA + 3 * PONOWIENIE_ZGUBIONEGO_MS)).planned).toBe(0)
  })

  it('zadanie z poprzedniego procesu w toku: nowy proces śledzi je i ponawia po porzuceniu', async () => {
    expect((await planSchedule(deps, firmy, plan, new Map(), T)).planned).toBe(1)
    await claimNext(sys, 'stary-worker')
    const last = new Map<string, number>() // nowy proces
    expect((await planSchedule(deps, firmy, plan, last, T)).planned).toBe(0)
    expect(await reapStale(sys, 60_000, new Date(Date.now() + 2 * GODZINA))).toBe(1)
    expect((await planSchedule(deps, firmy, plan, last, T + PONOWIENIE_ZGUBIONEGO_MS)).planned).toBe(1)
    expect((await zadania()).map((j) => j.status)).toEqual(['FAILED', 'PENDING'])
  })
})
