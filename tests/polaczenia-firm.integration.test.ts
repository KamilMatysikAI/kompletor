// Połączenia z bazą przy wielu firmach: liczba połączeń roli aplikacji ma górną granicę niezależną od liczby firm
// (limit Postgresa max_connections), a zamykanie nieaktywnych klientów nie zrywa zapytań ani transakcji i nie
// osłabia sprawdzania roli i firmy na każdym połączeniu.
import { afterEach, describe, expect, it } from 'vitest'
import type { PrismaClient } from '@prisma/client'
import { OrgClientCache, organizationIdOf, verifyOrgClient, type OrgClientLimits } from '@/lib/db'
import { OrgClients } from '@/lib/worker/petla'
import { testSystemDb } from './db'
import { testAppDbUrl } from './global-setup'

const sys = testSystemDb()
const opened: OrgClientCache[] = []
afterEach(async () => {
  await Promise.all(opened.splice(0).map((o) => o.closeAll()))
})

function cache(limits: Partial<OrgClientLimits> = {}, now?: () => number, extra: { testStartupOptions?: string } = {}): OrgClientCache {
  const c = new OrgClientCache({ maxClients: 8, idleMs: 60_000, poolMax: 3, ...limits }, { appConnectionString: testAppDbUrl(), ...extra }, now)
  opened.push(c)
  return c
}

/** Połączenia roli aplikacji w bazie testów (klient systemowy loguje się właścicielem, więc się nie liczy). */
async function appConnections(): Promise<number> {
  const [r] = await sys.$queryRaw<{ n: number }[]>`
    SELECT count(*)::int AS n FROM pg_stat_activity WHERE usename = 'logistyka_app' AND datname = current_database()`
  return r?.n ?? 0
}

const orgId = (i: number) => `polaczenia_${String(i).padStart(2, '0')}`
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

async function touch(db: PrismaClient): Promise<void> {
  await db.$queryRaw`SELECT 1`
}

describe('połączenia klientów firm', () => {
  it('worker: 50 firm po jednym zapytaniu, połączeń nie więcej niż limit klientów × pula', async () => {
    const orgs = new OrgClients({ appConnectionString: testAppDbUrl() }, { maxClients: 5 })
    opened.push(orgs)
    expect(orgs.limits).toEqual({ maxClients: 5, idleMs: 60_000, poolMax: 3 })
    for (let i = 0; i < 50; i++) await touch(orgs.get(orgId(i)))
    await orgs.sweep()
    expect(orgs.size).toBeLessThanOrEqual(5)
    expect(await appConnections()).toBeLessThanOrEqual(5 * 3)
  })

  it('obciążenie: 50 firm z ruchem na przemian, szczyt połączeń w limicie, bez błędów', async () => {
    const c = cache({ maxClients: 8, poolMax: 3 })
    const errors: string[] = []
    let peak = 0
    let stop = false
    const sampler = (async () => {
      while (!stop) {
        peak = Math.max(peak, await appConnections())
        await sleep(20)
      }
    })()
    // 6 równoległych „użytkowników”, każdy przechodzi po firmach na przemian: zapytanie, transakcja, zapytania równoległe
    await Promise.all(
      Array.from({ length: 6 }, async (_, u) => {
        for (let k = 0; k < 50; k++) {
          const id = orgId((k * 7 + u * 11) % 50)
          try {
            const db = c.get(id)
            if (k % 3 === 0) await db.$queryRaw`SELECT pg_sleep(0.01)::text AS x`
            else if (k % 3 === 1) await db.$transaction(async (tx) => tx.$queryRaw`SELECT current_setting('app.org_id') AS org`)
            else await Promise.all([touch(db), touch(db)])
            expect(organizationIdOf(db)).toBe(id)
          } catch (e) {
            errors.push(e instanceof Error ? e.message : String(e))
          }
        }
      }),
    )
    stop = true
    await sampler
    await c.sweep()
    console.log(`szczyt połączeń: ${peak}`)
    expect(errors).toEqual([])
    expect(peak).toBeLessThanOrEqual(8 * 3)
    expect(c.size).toBeLessThanOrEqual(8)
  })

  it('bezczynny dłużej niż idleMs jest zamykany razem z połączeniami, używany zostaje', async () => {
    let t = 1_000_000
    const c = cache({ idleMs: 1000 }, () => t)
    const stary = c.get(orgId(1))
    await touch(stary)
    t += 600
    await touch(c.get(orgId(2)))
    t += 600
    await c.sweep()
    expect(c.size).toBe(1)
    expect(c.get(orgId(2))).not.toBe(stary)
    await sleep(50)
    expect(await appConnections()).toBe(1)
  })

  it('nie zamyka klienta w trakcie transakcji ani zapytania', async () => {
    let t = 1_000_000
    const c = cache({ maxClients: 1, idleMs: 1 }, () => t)
    const db = c.get(orgId(1))
    let release!: () => void
    const gate = new Promise<void>((r) => (release = r))
    const tx = db.$transaction(async (x) => {
      await x.$queryRaw`SELECT 1`
      await gate
      return x.$queryRaw<{ org: string }[]>`SELECT current_setting('app.org_id') AS org`
    })
    await sleep(100)
    const query = db.$queryRaw`SELECT pg_sleep(0.3)::text AS x`
    await sleep(50)
    t += 10_000
    c.get(orgId(2)) // ponad limit: przegląd próbuje zwolnić najdawniej używanego
    await c.sweep()
    expect(c.get(orgId(1))).toBe(db)
    release()
    expect((await tx)[0]?.org).toBe(orgId(1))
    await query
  })

  it('referencja do zamkniętego klienta dalej działa i przechodzi sprawdzenie roli i firmy', async () => {
    let t = 1_000_000
    const c = cache({ idleMs: 1000 }, () => t)
    const db = c.get(orgId(3))
    await touch(db)
    t += 5000
    // zapytania wysłane w trakcie zamykania (przegląd już zdjął klienta z pamięci, $disconnect w toku) i po nim
    const closing = c.sweep()
    expect(c.size).toBe(0)
    await Promise.all([touch(db), touch(db), closing])
    await Promise.all([touch(db), touch(db)])
    await verifyOrgClient(db)
    expect(organizationIdOf(db)).toBe(orgId(3))
    await db.$disconnect()
  })

  it('hak sprawdzający firmę działa także na puli zestawionej po zamknięciu klienta', async () => {
    let t = 1_000_000
    // symulacja poolera, który gubi parametr firmy: połączenie bez app.org_id = odmowa
    const c = cache({ idleMs: 1000 }, () => t, { testStartupOptions: '-c statement_timeout=0' })
    const db = c.get(orgId(4))
    await expect(touch(db)).rejects.toThrow(/bez izolacji/)
    t += 5000
    await c.sweep()
    expect(c.size).toBe(0)
    await expect(touch(db)).rejects.toThrow(/bez izolacji/)
    await db.$disconnect()
  })

  it('closeAll zamyka połączenia (wcześniej $disconnect zostawiał je do wygaśnięcia bezczynności)', async () => {
    const c = cache()
    for (let i = 0; i < 5; i++) await touch(c.get(orgId(i)))
    expect(await appConnections()).toBe(5)
    await c.closeAll()
    await sleep(50)
    expect(await appConnections()).toBe(0)
  })
})
