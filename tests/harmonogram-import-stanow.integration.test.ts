// Harmonogram: odczyt wyniku importów stanów (`kanaly-importy-stanow`) planowany dla firmy z aktywnym kontem, którego
// adapter deklaruje `stock.import.status`, niezależnie od nazwy kanału. Dane fikcyjne.
import { afterAll, beforeEach, describe, expect, it } from 'vitest'
import { IMPORTY_STANOW_JOB } from '@/lib/kanaly/importy-stanow'
import { HARMONOGRAM_RDZENIA } from '@/lib/worker/harmonogram'
import { OrgClients, planSchedule, type WorkerDeps } from '@/lib/worker/petla'
import { ORG_A, ORG_B, testDb, testSystemDb, truncateAll } from './db'
import { testAppDbUrl } from './global-setup'

const a = testDb()
const b = testDb({ organizationId: ORG_B })
const sys = testSystemDb()
const orgs = new OrgClients({ appConnectionString: testAppDbUrl() })
const deps: WorkerDeps = { system: sys, orgs, handlers: {}, env: {}, workerId: 'test' }
const FIRMA_A = { id: ORG_A, slug: 'test-a', name: 'A' }
const FIRMA_B = { id: ORG_B, slug: 'test-b', name: 'B' }
const plan = HARMONOGRAM_RDZENIA.filter((h) => h.kind === IMPORTY_STANOW_JOB)
const T = 10 * 3600_000

beforeEach(async () => {
  await truncateAll()
})
afterAll(async () => {
  await orgs.closeAll()
  await a.$disconnect()
  await b.$disconnect()
})

const zadania = async (organizationId: string) => sys.job.count({ where: { kind: IMPORTY_STANOW_JOB, organizationId } })

describe('harmonogram: wynik importów stanów według zdolności konta', () => {
  it('wpis harmonogramu zależy od zdolności, nie od kanału', () => {
    expect(plan).toEqual([{ kind: IMPORTY_STANOW_JOB, everyMs: 60_000, requires: 'import-stanow' }])
  })

  it('firma tylko z kontem nowego kanału w wersji z zapisem → zadanie; firma z samym sklepem bez wyniku importu → nie', async () => {
    await a.channelConfig.create({ data: { channel: 'INPOST_BUY', channelAccountId: 'ib', name: 'kanał testowy', adapterKey: 'inpost.buy.zapis.v1' } })
    await b.channelConfig.create({ data: { channel: 'WOO', channelAccountId: 'sklep', name: 'sklep testowy', adapterKey: 'woo.rest.v1' } })
    expect(await planSchedule(deps, [FIRMA_A, FIRMA_B], plan, new Map(), T)).toEqual({ planned: 1, errors: [] })
    expect(await zadania(ORG_A)).toBe(1)
    expect(await zadania(ORG_B)).toBe(0)
  })

  it('konto w wersji tylko do odczytu albo nieaktywne → bez zadania', async () => {
    await a.channelConfig.create({ data: { channel: 'INPOST_BUY', channelAccountId: 'ib', name: 'kanał testowy', adapterKey: 'inpost.buy.v1' } })
    await a.channelConfig.create({ data: { channel: 'INPOST_BUY', channelAccountId: 'ib2', name: 'kanał wyłączony', adapterKey: 'inpost.buy.zapis.v1', active: false } })
    expect(await planSchedule(deps, [FIRMA_A], plan, new Map(), T)).toEqual({ planned: 0, errors: [] })
    expect(await zadania(ORG_A)).toBe(0)
  })

  it('firma z kontem Empik z zapisem → zadanie jak dotąd', async () => {
    await a.channelConfig.create({ data: { channel: 'EMPIK', channelAccountId: 'empik', name: 'marketplace testowy', adapterKey: 'mirakl.empik.zapis.v1' } })
    expect(await planSchedule(deps, [FIRMA_A], plan, new Map(), T)).toEqual({ planned: 1, errors: [] })
    expect(await zadania(ORG_A)).toBe(1)
  })
})
