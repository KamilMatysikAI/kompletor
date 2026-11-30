// Rdzeń: zapisy Order.flags i kolejność blokad (zamówienie → Stock) przy równoległej transakcji rdzenia.
// Transakcja „obca” trzyma blokadę zamówienia i niezatwierdzoną zmianę flag; sprawdzamy, że druga ścieżka
// nie nadpisuje jej starym odczytem i nie wchodzi w zakleszczenie.
import { afterAll, beforeEach, describe, expect, it } from 'vitest'
import { lockOrder } from '@/lib/rdzen/przejscia'
import { mergeFlags } from '@/lib/rdzen/rezerwacja'
import { issueInvoice, packOrder, resolveWzReads } from '@/lib/rdzen/rozchod'
import { DEFAULT_WAREHOUSE, StockBook, txStats } from '@/lib/rdzen/stan'
import { ingestOrder, recordOrderError } from '@/lib/rdzen/zamowienia'
import { testDb, testSystemDb, truncateAll } from './db'
import { FakeWfirma, order, product, seedBase, T0 } from './rdzen-fixtures'

const db = testDb({ poolMax: 10 })
beforeEach(async () => {
  await truncateAll(db)
  await seedBase(db)
})
afterAll(() => db.$disconnect())

const S = 1000
const at = (ms: number) => new Date(T0.getTime() + ms)

async function packed(productId: string, qty: number) {
  const { orderId } = await ingestOrder(db, order([{ productId, qty }]), { now: T0 })
  await packOrder(db, orderId!, { now: T0 })
  return orderId!
}

/** Czeka, aż w bazie pojawi się transakcja czekająca na blokadę (wiersz albo blokada doradcza). */
async function untilSomeoneWaits(timeoutMs = 10_000): Promise<void> {
  const sys = testSystemDb()
  const end = Date.now() + timeoutMs
  while (Date.now() < end) {
    const r = await sys.$queryRaw<{ n: bigint }[]>`SELECT count(*) AS n FROM pg_locks WHERE NOT granted`
    if (Number(r[0]?.n ?? 0) > 0) return
    await new Promise((res) => setTimeout(res, 25))
  }
  throw new Error('nikt nie czeka na blokadę')
}

/**
 * Transakcja jak w rdzeniu: blokada zamówienia, zapis flagi, (opcjonalnie) potem blokada Stock. Zatwierdza się
 * dopiero po `release()`, więc druga ścieżka zastaje niezatwierdzoną zmianę.
 */
function coreWriter(orderId: string, flag: Record<string, unknown>, then?: { stockOf: string }) {
  let release!: () => void
  const gate = new Promise<void>((r) => (release = r))
  let ready!: () => void
  const locked = new Promise<void>((r) => (ready = r))
  const done = db.$transaction(
    async (tx) => {
      const o = await lockOrder(tx, orderId)
      await tx.order.update({ where: { id: orderId }, data: { flags: mergeFlags(o, flag) } })
      ready()
      await gate
      if (then) await StockBook.lock(tx, DEFAULT_WAREHOUSE, [then.stockOf])
    },
    { maxWait: 30_000, timeout: 30_000 },
  )
  return { locked, release, done }
}

/** Ruch faktury APPLIED bez WZ (odczyt WZ przy fakturze nieudany); następny odczyt WZ zwróci 0 → flaga fakturaBezWz. */
async function invoiceWaitingForWz(productId: string) {
  const id = await packed(productId, 2)
  const wf = new FakeWfirma()
  wf.wzReadFailures = 1
  await issueInvoice(db, id, wf, { now: at(S) })
  expect(await db.pendingMovement.findFirstOrThrow({ where: { orderId: id } })).toMatchObject({ state: 'APPLIED', wzQty: null })
  wf.wzOverride = () => 0
  return { id, wf }
}

const flagsOfOrder = async (id: string) => (await db.order.findUniqueOrThrow({ where: { id } })).flags as Record<string, unknown>

describe('flagi zamówienia pod blokadą zamówienia', () => {
  it('odczyt WZ (faktura bez WZ) w trakcie transakcji rdzenia na tym zamówieniu → obie flagi zostają', async () => {
    const a = await product(db, 'A', 10)
    const { id, wf } = await invoiceWaitingForWz(a)
    const w = coreWriter(id, { lastError: 'zmiana równoległa' })
    await w.locked
    const settle = resolveWzReads(db, wf, { now: at(31 * S) })
    await untilSomeoneWaits()
    w.release()
    await w.done
    expect(await settle).toMatchObject({ settled: 1, errors: 0 })
    expect(await flagsOfOrder(id)).toMatchObject({ lastError: 'zmiana równoległa', fakturaBezWz: true })
  })

  it('odczyt WZ i transakcja rdzenia (zamówienie → Stock) równolegle → bez zakleszczenia i bez ponowień', async () => {
    const a = await product(db, 'A', 10)
    const { id, wf } = await invoiceWaitingForWz(a)
    const w = coreWriter(id, { lastError: 'zmiana równoległa' }, { stockOf: a })
    await w.locked
    const before = txStats.retries
    const settle = resolveWzReads(db, wf, { now: at(31 * S) })
    await untilSomeoneWaits()
    w.release()
    await expect(w.done).resolves.toBeUndefined()
    expect(await settle).toMatchObject({ settled: 1, errors: 0 })
    expect(txStats.retries - before).toBe(0)
    expect(await flagsOfOrder(id)).toMatchObject({ lastError: 'zmiana równoległa', fakturaBezWz: true })
  })

  it('zapis błędu zamówienia w trakcie transakcji rdzenia → nie nadpisuje jej flagi', async () => {
    const a = await product(db, 'A', 10)
    const id = await packed(a, 1)
    const w = coreWriter(id, { fakturaBezWz: true })
    await w.locked
    const rec = recordOrderError(db, id, new Error('błąd testowy'))
    await untilSomeoneWaits()
    w.release()
    await w.done
    await rec
    expect(await flagsOfOrder(id)).toMatchObject({ fakturaBezWz: true, lastError: 'błąd testowy' })
  })
})
