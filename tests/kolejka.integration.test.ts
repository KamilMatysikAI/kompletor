import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { INVOICES_JOB } from '@/lib/cien/faktury-bl'
import { WZ_JOB } from '@/lib/cien/wz-wfirmy'
import { ZADANIE_WYSYLKI } from '@/lib/poczta/wysylka'
import { PACKSHOT_JOB } from '@/lib/produkty/packshot'
import { ZDJECIA_Z_OFERTY_JOB } from '@/lib/produkty/zdjecia'
import { FEED_JOB } from '@/lib/produkty/zdjecia-feed'
import { OFERTY_MASOWO_JOB } from '@/lib/oferty/masowo'
import { PRZEPROWADZKA_JOB } from '@/lib/przeprowadzka/z-panelu'
import { ZADANIE_NADANIA } from '@/lib/wysylka/nadanie'
import {
  backoffMs,
  claimNext,
  complete,
  enqueue,
  fail,
  odswiezBlokade,
  PAMIEC_FIRM,
  RODZAJE_TLA,
  RODZAJE_BEZ_ODDANIA,
  RODZAJE_WYLACZNE,
  reapStale,
  release,
  sprzatajZadania,
  zapamietajObsluzona,
  ZAJECIE_BEZ_SYGNALU_MS,
} from '@/lib/worker/kolejka'
import { handlers } from '@/lib/worker/zadania'
import { ORG_A, ORG_B, TEST_ORGS, testDb, testSystemDb, truncateAll } from './db'

const db = testDb()
const dbB = testDb({ organizationId: ORG_B })
beforeEach(() => truncateAll(db))
afterAll(() => Promise.all([db.$disconnect(), dbB.$disconnect()]))

describe('kolejka zadań workera', () => {
  it('dedupeKey: to samo czekające zadanie nie dubluje się; po zakończeniu można dodać ponownie', async () => {
    const a = await enqueue(db, 'import-katalogu', null, { dedupeKey: 'import' })
    expect(await enqueue(db, 'import-katalogu', null, { dedupeKey: 'import' })).toBeNull()
    const job = await claimNext(db, 'w1')
    expect(job!.id).toBe(a)
    await complete(db, a!)
    expect(await enqueue(db, 'import-katalogu', null, { dedupeKey: 'import' })).not.toBeNull()
  })

  it('dwa równoległe pobrania nie dostają tego samego zadania (dwie firmy); krótkie tej samej firmy idą pojedynczo', async () => {
    const sys = testSystemDb()
    await enqueue(db, 'x')
    await enqueue(db, 'x')
    await enqueue(dbB, 'x')
    const [j1, j2] = await Promise.all([claimNext(sys, 'w1'), claimNext(sys, 'w2')])
    expect(j1).not.toBeNull()
    expect(j2).not.toBeNull()
    expect(j1!.id).not.toBe(j2!.id)
    expect(new Set([j1!.organizationId, j2!.organizationId])).toEqual(new Set([ORG_A, ORG_B]))
    // drugie krótkie firmy A czeka, aż pierwsze się skończy
    expect(await claimNext(sys, 'w3')).toBeNull()
    await complete(sys, (j1!.organizationId === ORG_A ? j1 : j2)!.id)
    expect(await claimNext(sys, 'w3')).toMatchObject({ organizationId: ORG_A })
  })

  it('błąd: ponowienie z opóźnieniem, po maxAttempts FAILED z treścią błędu', async () => {
    const id = await enqueue(db, 'x', null, { maxAttempts: 2 })
    const j1 = (await claimNext(db, 'w'))!
    expect(await fail(db, j1, new Error('pierwszy'))).toBe('RETRY')
    expect(await claimNext(db, 'w')).toBeNull() // runAfter w przyszłości
    await db.job.update({ where: { id: id! }, data: { runAfter: new Date(Date.now() - 1000) } })
    const j2 = (await claimNext(db, 'w'))!
    expect(j2.attempts).toBe(2)
    expect(await fail(db, j2, new Error('drugi'))).toBe('FAILED')
    const row = await db.job.findUniqueOrThrow({ where: { id: id! } })
    expect(row).toMatchObject({ status: 'FAILED', lastError: 'drugi' })
    expect(backoffMs(1)).toBe(30_000)
    expect(backoffMs(20)).toBe(60 * 60_000)
  })

  it('release: zadanie wraca bez zużycia próby i bez blokady, do ponownego wzięcia dopiero po terminie (P4)', async () => {
    const id = await enqueue(db, 'x', null, { maxAttempts: 1 })
    const job = (await claimNext(db, 'w'))!
    const t0 = Date.now()
    await release(db, job, 60_000)
    const row = await db.job.findUniqueOrThrow({ where: { id: id! } })
    expect(row).toMatchObject({ status: 'PENDING', attempts: 0, lockedBy: null, lockedAt: null })
    expect(Math.abs(row.runAfter.getTime() - (t0 + 60_000))).toBeLessThan(5_000)
    expect(await claimNext(db, 'w')).toBeNull() // przed terminem nikt go nie bierze
    await db.job.update({ where: { id: id! }, data: { runAfter: new Date(Date.now() - 1000) } })
    expect((await claimNext(db, 'w'))!).toMatchObject({ id, attempts: 1 }) // maxAttempts 1 nadal do wykorzystania
  })

  it('porzucone RUNNING wracają do kolejki', async () => {
    const id = await enqueue(db, 'x')
    await claimNext(db, 'martwy')
    await db.job.update({ where: { id: id! }, data: { lockedAt: new Date(Date.now() - 2 * 3600_000) } })
    expect(await reapStale(db, 3600_000)).toBe(1)
    // wraca z opóźnieniem jak po błędzie (backoffMs), nie od razu
    expect(await claimNext(db, 'zywy')).toBeNull()
    await db.job.update({ where: { id: id! }, data: { runAfter: new Date(Date.now() - 1000) } })
    expect((await claimNext(db, 'zywy'))!.id).toBe(id)
  })

  // zdjęcia i packshoty za zadaniami pilnymi, ale bez głodzenia.
  describe('priorytet: zadania w tle (zdjęcia, feed, packshot) za pilnymi', () => {
    const minus = (ms: number) => new Date(Date.now() - ms)

    it('lista rodzajów tła zgadza się ze stałymi modułów zdjęć', () => {
      expect([...RODZAJE_TLA].sort()).toEqual([FEED_JOB, PACKSHOT_JOB, ZDJECIA_Z_OFERTY_JOB, OFERTY_MASOWO_JOB].sort())
    })

    it('dojrzałe zdjęcia z wcześniejszym runAfter, faktura dodana później → najpierw faktura, potem WZ i mail, dopiero potem zdjęcia', async () => {
      const zdjecia: string[] = []
      for (let i = 0; i < 5; i++) zdjecia.push((await enqueue(db, ZDJECIA_Z_OFERTY_JOB, { productId: `p${i}` }, { runAfter: minus(600_000 - i * 5_000) }))!)
      const feed = (await enqueue(db, FEED_JOB, null, { runAfter: minus(700_000) }))!
      const packshot = (await enqueue(db, PACKSHOT_JOB, null, { runAfter: minus(800_000) }))!
      const faktura = (await enqueue(db, INVOICES_JOB, null, { runAfter: minus(3_000) }))!
      const wz = (await enqueue(db, WZ_JOB, null, { runAfter: minus(2_000) }))!
      const mail = (await enqueue(db, ZADANIE_WYSYLKI, null, { runAfter: minus(1_000) }))!

      const kolejnosc: string[] = []
      for (let job = await claimNext(db, 'w'); job; job = await claimNext(db, 'w')) {
        kolejnosc.push(job.id)
        await complete(db, job.id)
      }
      // pilne (runAfter kilka sekund temu, czyli później niż każde zdjęcie) w kolejności runAfter, tło w kolejności runAfter (packshot, feed, zdjęcia po kolei)
      expect(kolejnosc).toEqual([faktura, wz, mail, packshot, feed, ...zdjecia])
    })

    it('zdjęcia nie głodzą się: gdy pilne nie dojrzały (runAfter w przyszłości), worker bierze zdjęcie; pilne po dojrzeniu idzie przed resztą zdjęć', async () => {
      const z1 = (await enqueue(db, ZDJECIA_Z_OFERTY_JOB, { productId: 'a' }, { runAfter: minus(60_000) }))!
      const z2 = (await enqueue(db, ZDJECIA_Z_OFERTY_JOB, { productId: 'b' }, { runAfter: minus(50_000) }))!
      const faktura = (await enqueue(db, INVOICES_JOB, null, { runAfter: new Date(Date.now() + 60_000) }))!
      const j1 = (await claimNext(db, 'w'))!
      expect(j1.id).toBe(z1) // pilne jeszcze nie dojrzało: nic pilnego nie czeka, zdjęcie ma swoją kolej
      await complete(db, j1.id)
      await db.job.update({ where: { id: faktura }, data: { runAfter: minus(1_000) } })
      expect((await claimNext(db, 'w'))!.id).toBe(faktura)
      await complete(db, faktura)
      expect((await claimNext(db, 'w'))!.id).toBe(z2)
    })

    it('dwa workery naraz: jeden bierze pilne, drugi najstarsze zadanie tła; kolejne zdjęcie firmy po zakończeniu poprzedniego', async () => {
      const z = (await enqueue(db, PACKSHOT_JOB, null, { runAfter: minus(120_000) }))!
      const z2 = (await enqueue(db, ZDJECIA_Z_OFERTY_JOB, { productId: 'c' }, { runAfter: minus(110_000) }))!
      const mail = (await enqueue(db, ZADANIE_WYSYLKI, null, { runAfter: minus(1_000) }))!
      const [a, b] = await Promise.all([claimNext(db, 'w1'), claimNext(db, 'w2')])
      expect(new Set([a!.id, b!.id])).toEqual(new Set([mail, z]))
      // tor tła firmy zajęty (najwyżej jedno zadanie tła na firmę)
      expect(await claimNext(db, 'w3')).toBeNull()
      await complete(db, z)
      expect(await claimNext(db, 'w3')).toMatchObject({ id: z2 })
    })
  })

  // Tory firmy: krótkie pojedynczo, tło obok, import katalogu i przeprowadzka na wyłączność firmy; między firmami
  // sprawiedliwie. Jedno długie zadanie firmy A nie zatrzymuje firmy B.
  describe('tory firmy i sprawiedliwość między firmami', () => {
    const sys = testSystemDb()
    const minus = (ms: number) => new Date(Date.now() - ms)

    it('lista zadań na wyłączność zgadza się z nazwami zadań workera', () => {
      expect(RODZAJE_WYLACZNE).toContain(PRZEPROWADZKA_JOB)
      for (const k of RODZAJE_WYLACZNE) expect(Object.keys(handlers)).toContain(k)
    })

    it('lista zadań nieoddawanych przy zatrzymaniu zgadza się z nazwami zadań workera', () => {
      expect([...RODZAJE_BEZ_ODDANIA].sort()).toEqual([PACKSHOT_JOB, ZADANIE_NADANIA].sort())
      for (const k of RODZAJE_BEZ_ODDANIA) expect(Object.keys(handlers)).toContain(k)
    })

    it('przeprowadzka firmy A w toku: nic innego z firmy A, zadanie firmy B idzie od razu', async () => {
      const prz = (await enqueue(db, PRZEPROWADZKA_JOB, null, { runAfter: minus(60_000) }))!
      const faktA = (await enqueue(db, INVOICES_JOB, null, { runAfter: minus(30_000) }))!
      const zdjA = (await enqueue(db, ZDJECIA_Z_OFERTY_JOB, null, { runAfter: minus(30_000) }))!
      const faktB = (await enqueue(dbB, INVOICES_JOB, null, { runAfter: minus(1_000) }))!
      expect((await claimNext(sys, 'w1'))!.id).toBe(prz)
      expect((await claimNext(sys, 'w2'))!.id).toBe(faktB)
      expect(await claimNext(sys, 'w3')).toBeNull() // faktura i zdjęcie firmy A czekają na koniec przeprowadzki
      await complete(sys, prz)
      const [x, y] = [await claimNext(sys, 'w1'), await claimNext(sys, 'w3')]
      expect(new Set([x!.id, y!.id])).toEqual(new Set([faktA, zdjA]))
    })

    it('import firmy A w toku: krótkie firmy A idą obok; tło, drugi import i przeprowadzka firmy A czekają', async () => {
      const imp = (await enqueue(db, 'import-katalogu', null, { runAfter: minus(60_000) }))!
      const faktA = (await enqueue(db, INVOICES_JOB, null, { runAfter: minus(30_000) }))!
      const fakt2A = (await enqueue(db, INVOICES_JOB, null, { runAfter: minus(20_000) }))!
      const zdjA = (await enqueue(db, ZDJECIA_Z_OFERTY_JOB, null, { runAfter: minus(50_000) }))!
      const imp2 = (await enqueue(db, 'import-katalogu', null, { runAfter: minus(40_000) }))!
      const prz = (await enqueue(db, PRZEPROWADZKA_JOB, null, { runAfter: minus(45_000) }))!
      expect((await claimNext(sys, 'w1#a'))!.id).toBe(imp)
      expect((await claimNext(sys, 'w2#a'))!.id).toBe(faktA)
      expect(await claimNext(sys, 'w3#a')).toBeNull() // krótkie firmy dalej pojedynczo; długie firmy A czekają
      await complete(sys, faktA)
      expect((await claimNext(sys, 'w3#a'))!.id).toBe(fakt2A)
      await complete(sys, fakt2A)
      expect(await claimNext(sys, 'w4#a')).toBeNull()
      await complete(sys, imp)
      // po imporcie: przeprowadzka (najstarsza, na wyłączność), potem reszta
      expect((await claimNext(sys, 'w1#a'))!.id).toBe(prz)
      await complete(sys, prz)
      expect((await claimNext(sys, 'w1#a'))!.id).toBe(imp2)
      expect(await claimNext(sys, 'w2#a')).toBeNull() // zdjęcie dalej nie obok importu
      await complete(sys, imp2)
      expect((await claimNext(sys, 'w2#a'))!.id).toBe(zdjA)
    })

    it('import czekający w jednej firmie wstrzymuje start tła wszystkich firm (import przed zdjęciami)', async () => {
      const krotkie = (await enqueue(db, INVOICES_JOB, null, { runAfter: minus(120_000) }))!
      const zdjA = (await enqueue(db, ZDJECIA_Z_OFERTY_JOB, null, { runAfter: minus(100_000) }))!
      expect((await claimNext(sys, 'w1'))!.id).toBe(krotkie)
      expect((await claimNext(sys, 'w2'))!.id).toBe(zdjA) // tło firmy A w toku
      const imp = (await enqueue(db, 'import-katalogu', null, { runAfter: minus(60_000) }))!
      await enqueue(dbB, ZDJECIA_Z_OFERTY_JOB, null, { runAfter: minus(90_000) })
      expect(await claimNext(sys, 'w3')).toBeNull() // import czeka na tło firmy A; tło firmy B nie wchodzi przed import
      await complete(sys, zdjA)
      expect((await claimNext(sys, 'w3'))!.id).toBe(imp) // obok krótkiego w toku
      expect((await claimNext(sys, 'w4'))!.organizationId).toBe(ORG_B)
    })

    it('zadanie na wyłączność czeka, aż w firmie nic nie trwa; w tym czasie tło firmy nie startuje, krótkie idą', async () => {
      const krotkie = (await enqueue(db, INVOICES_JOB, null, { runAfter: minus(120_000) }))!
      expect((await claimNext(sys, 'w1'))!.id).toBe(krotkie)
      const prz = (await enqueue(db, PRZEPROWADZKA_JOB, null, { runAfter: minus(60_000) }))!
      await enqueue(db, ZDJECIA_Z_OFERTY_JOB, null, { runAfter: minus(90_000) })
      // zdjęcie innej firmy też ustępuje czekającej przeprowadzce (nie zajmie miejsca długiego przed nim)
      await enqueue(dbB, ZDJECIA_Z_OFERTY_JOB, null, { runAfter: minus(90_000) })
      expect(await claimNext(sys, 'w2')).toBeNull() // przeprowadzka czeka na krótkie, zdjęcia nie wchodzą przed nią
      await complete(sys, krotkie)
      expect((await claimNext(sys, 'w2'))!.id).toBe(prz)
      expect((await claimNext(sys, 'w3'))!.organizationId).toBe(ORG_B) // przeprowadzka wzięta: tło innych firm rusza
    })

    it('zadanie na wyłączność firmy wyłączonej nie wstrzymuje tła innych firm', async () => {
      await enqueue(db, 'import-katalogu', null, { runAfter: minus(60_000) })
      await sys.organization.update({ where: { id: ORG_A }, data: { active: false } })
      try {
        const z = (await enqueue(dbB, ZDJECIA_Z_OFERTY_JOB, null))!
        expect((await claimNext(sys, 'w'))!.id).toBe(z)
      } finally {
        await sys.organization.update({ where: { id: ORG_A }, data: { active: true } })
      }
    })

    it('zadanie tła w toku nie odsuwa krótkich zadań tej firmy za krótkie innych firm', async () => {
      await enqueue(db, PACKSHOT_JOB, null, { runAfter: minus(300_000) })
      expect((await claimNext(sys, 'w1'))!.kind).toBe(PACKSHOT_JOB) // firma A ma zadanie tła w toku
      const faktA = (await enqueue(db, INVOICES_JOB, null, { runAfter: minus(60_000) }))!
      const faktB = (await enqueue(dbB, INVOICES_JOB, null, { runAfter: minus(1_000) }))!
      expect((await claimNext(sys, 'w2'))!.id).toBe(faktA)
      expect((await claimNext(sys, 'w3'))!.id).toBe(faktB)
    })

    it('sprawiedliwie przy zaległości: firma obsłużona ostatnio w torze idzie na koniec, zadania drugiej wychodzą na przemian', async () => {
      for (let i = 0; i < 4; i++) await enqueue(db, INVOICES_JOB, null, { runAfter: minus(600_000 - i * 1000) })
      for (let i = 0; i < 2; i++) await enqueue(dbB, INVOICES_JOB, null, { runAfter: minus(10_000 - i * 1000) })
      const kolejnosc: string[] = []
      let ostatnia: string | null = null
      for (let job = await claimNext(sys, 'w#1', { ostatnia: { krotkie: ostatnia } }); job; job = await claimNext(sys, 'w#1', { ostatnia: { krotkie: ostatnia } })) {
        kolejnosc.push(job.organizationId === ORG_A ? 'A' : 'B')
        ostatnia = job.organizationId
        await complete(sys, job.id, job.lockedBy)
      }
      expect(kolejnosc.join('')).toBe('ABABAA')
    })

    it('jedna firma: kolejność bez zmian także z podaną ostatnią firmą (pilne przed tłem, potem runAfter)', async () => {
      const z = (await enqueue(db, ZDJECIA_Z_OFERTY_JOB, null, { runAfter: minus(900_000) }))!
      const k1 = (await enqueue(db, INVOICES_JOB, null, { runAfter: minus(600_000) }))!
      const k2 = (await enqueue(db, WZ_JOB, null, { runAfter: minus(300_000) }))!
      const ids: string[] = []
      for (let job = await claimNext(sys, 'w#1', { ostatnia: { krotkie: ORG_A, tlo: ORG_A } }); job; job = await claimNext(sys, 'w#1', { ostatnia: { krotkie: ORG_A, tlo: ORG_A } })) {
        ids.push(job.id)
        await complete(sys, job.id, job.lockedBy)
      }
      expect(ids).toEqual([k1, k2, z]) // jak bez sprawiedliwości: pilne w kolejności runAfter, tło na końcu
    })

    it('jedna firma z listą obsłużonych: kolejność i liczba zapytań na pobranie bez zmian (jedna transakcja, dwa zapytania)', async () => {
      const z = (await enqueue(db, ZDJECIA_Z_OFERTY_JOB, null, { runAfter: minus(900_000) }))!
      const k1 = (await enqueue(db, INVOICES_JOB, null, { runAfter: minus(600_000) }))!
      const k2 = (await enqueue(db, WZ_JOB, null, { runAfter: minus(300_000) }))!
      // licznik transakcji pobrania (Proxy, bo spyOn psuje klienta Prismy współdzielonego z truncateAll)
      const transakcje: unknown[][] = []
      const licz = new Proxy(sys, {
        get(t, k, r) {
          if (k !== '$transaction') return Reflect.get(t, k, r)
          return (arg: unknown[]) => {
            transakcje.push(arg)
            return t.$transaction(arg as unknown as Parameters<typeof sys.$transaction>[0])
          }
        },
      })
      const ids: string[] = []
      let krotkie: string[] = []
      let tlo: string[] = []
      for (let job = await claimNext(licz, 'w#1', { ostatnia: { krotkie, tlo } }); job; job = await claimNext(licz, 'w#1', { ostatnia: { krotkie, tlo } })) {
        ids.push(job.id)
        if (job.kind === ZDJECIA_Z_OFERTY_JOB) tlo = zapamietajObsluzona(tlo, job.organizationId)
        else krotkie = zapamietajObsluzona(krotkie, job.organizationId)
        await complete(sys, job.id, job.lockedBy)
      }
      expect(ids).toEqual([k1, k2, z])
      expect(transakcje).toHaveLength(4) // 3 pobrania + puste
      for (const arg of transakcje) expect(arg).toHaveLength(2) // blokada + pobranie, jak dotąd
    })

    describe('trzy firmy', () => {
      const ORG_C = 'test_c'
      const trzy = [...TEST_ORGS, { ...TEST_ORGS[1], id: ORG_C, slug: 'test-c', name: 'Firma testowa C' }]
      const dbC = testDb({ organizationId: ORG_C })
      const litera = (o: string) => (o === ORG_A ? 'A' : o === ORG_B ? 'B' : 'C')
      beforeEach(() => truncateAll(db, trzy))
      afterAll(() => dbC.$disconnect())

      it('zaległości trzech firm: zadania wychodzą po kolei ABCABC', async () => {
        for (const [i, d] of [db, dbB, dbC].entries())
          for (let k = 0; k < 2; k++) await enqueue(d, INVOICES_JOB, null, { runAfter: minus(900_000 - i * 100_000 - k * 1000) })
        const kolejnosc: string[] = []
        let lista: string[] = []
        for (let job = await claimNext(sys, 'w#1', { ostatnia: { krotkie: lista } }); job; job = await claimNext(sys, 'w#1', { ostatnia: { krotkie: lista } })) {
          kolejnosc.push(litera(job.organizationId))
          lista = zapamietajObsluzona(lista, job.organizationId)
          await complete(sys, job.id, job.lockedBy)
        }
        expect(kolejnosc.join('')).toBe('ABCABC')
      })

      it('świeże zadanie firmy C bez zaległości wychodzi przed kolejnymi starszymi zadaniami A i B', async () => {
        for (let k = 0; k < 3; k++) await enqueue(db, INVOICES_JOB, null, { runAfter: minus(900_000 - k * 1000) })
        for (let k = 0; k < 3; k++) await enqueue(dbB, INVOICES_JOB, null, { runAfter: minus(800_000 - k * 1000) })
        const kolejnosc: string[] = []
        let lista: string[] = []
        const wez = async () => {
          const job = await claimNext(sys, 'w#1', { ostatnia: { krotkie: lista } })
          if (!job) return false
          kolejnosc.push(litera(job.organizationId))
          lista = zapamietajObsluzona(lista, job.organizationId)
          await complete(sys, job.id, job.lockedBy)
          return true
        }
        await wez()
        await wez() // A, B: obie z zaległością
        await enqueue(dbC, INVOICES_JOB, null) // świeże, runAfter = teraz
        while (await wez());
        expect(kolejnosc.join('')).toBe('ABCABAB')
      })
    })

    it('lista obsłużonych: ostatnio obsłużona na końcu, bez powtórzeń, przycięta od najdawniej obsłużonych', () => {
      expect(zapamietajObsluzona([], 'a')).toEqual(['a'])
      expect(zapamietajObsluzona(['a', 'b', 'c'], 'a')).toEqual(['b', 'c', 'a'])
      expect(zapamietajObsluzona(['a', 'b', 'c'], 'd', 3)).toEqual(['b', 'c', 'd'])
      const duza = Array.from({ length: PAMIEC_FIRM }, (_, i) => `f${i}`)
      expect(zapamietajObsluzona(duza, 'x')).toEqual([...duza.slice(1), 'x'])
    })

    it('bez miejsca na długie (dlugie: false) pobranie bierze tylko krótkie', async () => {
      await enqueue(db, 'import-katalogu', null, { runAfter: minus(60_000) })
      await enqueue(dbB, ZDJECIA_Z_OFERTY_JOB, null, { runAfter: minus(60_000) })
      expect(await claimNext(sys, 'w', { dlugie: false })).toBeNull()
      const k = (await enqueue(dbB, ZADANIE_WYSYLKI, null))!
      expect((await claimNext(sys, 'w', { dlugie: false }))!.id).toBe(k)
    })
  })

  describe('sygnał życia i utracona blokada', () => {
    it('krótki próg porzucenia tylko dla wykonawcy z sygnałem życia; stary worker bez sygnału ma dawne 60 min', async () => {
      const sys = testSystemDb()
      const stary = (await enqueue(db, 'stary-worker', null, { maxAttempts: 3 }))!
      expect((await claimNext(sys, 'host:123'))!.id).toBe(stary) // znacznik starego workera, bez `#`
      const nowy = (await enqueue(dbB, 'nowy-worker', null, { maxAttempts: 3 }))!
      expect((await claimNext(sys, 'host:456#abcd1234'))!.id).toBe(nowy)
      await sys.job.update({ where: { id: stary }, data: { lockedAt: new Date(Date.now() - 10 * 60_000) } })
      await sys.job.update({ where: { id: nowy }, data: { lockedAt: new Date(Date.now() - 6 * 60_000) } })
      expect(await reapStale(sys, 5 * 60_000)).toBe(1)
      expect(await sys.job.findUniqueOrThrow({ where: { id: stary } })).toMatchObject({ status: 'RUNNING', lockedBy: 'host:123' })
      expect(await sys.job.findUniqueOrThrow({ where: { id: nowy } })).toMatchObject({ status: 'PENDING', lockedBy: null })
      // po dawnym progu zadanie starego workera też wraca
      await sys.job.update({ where: { id: stary }, data: { lockedAt: new Date(Date.now() - 61 * 60_000) } })
      expect(await reapStale(sys, 5 * 60_000)).toBe(1)
    })

    it('zadanie wykonawcy bez sygnału życia zajmuje tor firmy tylko przez kilka minut; z sygnałem do porzucenia', async () => {
      const sys = testSystemDb()
      const minus = (ms: number) => new Date(Date.now() - ms)
      const impA = (await enqueue(db, PRZEPROWADZKA_JOB, null, { maxAttempts: 1 }))!
      const impB = (await enqueue(dbB, PRZEPROWADZKA_JOB, null, { maxAttempts: 1 }))!
      expect((await claimNext(sys, 'host:1'))!.id).toBe(impA) // stary worker, bez `#`
      expect((await claimNext(sys, 'host:2#abcd1234'))!.id).toBe(impB) // pula z sygnałem życia
      const fA = (await enqueue(db, ZADANIE_WYSYLKI, null, { runAfter: minus(1_000) }))!
      const fB = (await enqueue(dbB, ZADANIE_WYSYLKI, null, { runAfter: minus(1_000) }))!
      const zA = (await enqueue(db, ZDJECIA_Z_OFERTY_JOB, null, { runAfter: minus(1_000) }))!
      const wiek = (id: string, ms: number) => sys.job.update({ where: { id }, data: { lockedAt: minus(ms) } })
      await wiek(impA, ZAJECIE_BEZ_SYGNALU_MS - 30_000)
      await wiek(impB, ZAJECIE_BEZ_SYGNALU_MS + 60_000) // kilka pominiętych sygnałów to jeszcze nie porzucenie
      expect(await claimNext(sys, 'w#1')).toBeNull()
      await wiek(impA, ZAJECIE_BEZ_SYGNALU_MS + 1_000)
      expect((await claimNext(sys, 'w#1'))!.id).toBe(fA)
      expect((await claimNext(sys, 'w#2'))!.id).toBe(zA) // tło firmy A też rusza
      expect(await claimNext(sys, 'w#3')).toBeNull() // firma B dalej czeka na przeprowadzkę z sygnałem życia
      expect(await sys.job.findUniqueOrThrow({ where: { id: fB } })).toMatchObject({ status: 'PENDING' })
      expect(await sys.job.findUniqueOrThrow({ where: { id: impA } })).toMatchObject({ status: 'RUNNING', lockedBy: 'host:1' })
    })

    it('próg porzucenia liczy zegar bazy: zegar workera spieszący 10 min nie porzuca żywego zadania', async () => {
      const sys = testSystemDb()
      const id = (await enqueue(db, 'x', null, { maxAttempts: 3 }))!
      await claimNext(sys, 'w#zywy') // lockedAt = now() bazy
      vi.useFakeTimers({ toFake: ['Date'] })
      try {
        vi.setSystemTime(Date.now() + 10 * 60_000)
        expect(await reapStale(sys, 5 * 60_000)).toBe(0)
      } finally {
        vi.useRealTimers()
      }
      expect(await sys.job.findUniqueOrThrow({ where: { id } })).toMatchObject({ status: 'RUNNING', lockedBy: 'w#zywy' })
    })

    it('odświeżenie trzyma zadanie; porzucone po limicie wraca, a stary wykonawca nie zapisuje wyniku', async () => {
      const sys = testSystemDb()
      const id = (await enqueue(db, 'x', null, { maxAttempts: 3 }))!
      const stary = (await claimNext(sys, 'w#stary'))!
      expect(stary.lockedBy).toBe('w#stary')
      await sys.job.update({ where: { id }, data: { lockedAt: new Date(Date.now() - 4 * 60_000) } })
      expect(await odswiezBlokade(sys, stary)).toBe(true)
      expect(await reapStale(sys, 5 * 60_000)).toBe(0) // świeży sygnał życia: nie porzucone
      // brak sygnału dłużej niż limit (5 min zamiast dawnej godziny) → wraca do kolejki
      await sys.job.update({ where: { id }, data: { lockedAt: new Date(Date.now() - 6 * 60_000) } })
      expect(await reapStale(sys, 5 * 60_000)).toBe(1)
      expect(await odswiezBlokade(sys, stary)).toBe(false)
      expect(await complete(sys, id, stary.lockedBy)).toBe(false)
      expect(await fail(sys, stary, new Error('stary'))).toBe('LOST')
      expect(await sys.job.findUniqueOrThrow({ where: { id } })).toMatchObject({ status: 'PENDING', lastError: 'porzucone przez worker (timeout)' })
      // nowy wykonawca przejmuje; wynik zapisuje tylko on
      await sys.job.update({ where: { id }, data: { runAfter: new Date(Date.now() - 1000) } })
      const nowy = (await claimNext(sys, 'w#nowy'))!
      expect(nowy.id).toBe(id)
      expect(await complete(sys, id, stary.lockedBy)).toBe(false)
      expect(await complete(sys, id, nowy.lockedBy)).toBe(true)
      expect(await sys.job.findUniqueOrThrow({ where: { id } })).toMatchObject({ status: 'DONE', attempts: 2 })
    })
  })

  describe('sprzątanie zakończonych zadań', () => {
    it('DONE z harmonogramu po dobie, inne DONE po N dniach, FAILED po dłuższym terminie, czekające zostają; w porcjach', async () => {
      const sys = testSystemDb()
      const now = new Date()
      const dni = (d: number) => new Date(now.getTime() - d * 24 * 3600_000)
      const wiersz = async (kind: string, status: 'DONE' | 'FAILED' | 'PENDING', updatedAt: Date) => {
        const id = (await enqueue(db, kind))!
        await sys.$executeRaw`UPDATE "Job" SET status = ${status}::"JobStatus", "updatedAt" = ${updatedAt} WHERE id = ${id}`
        return id
      }
      const zostaja = [
        await wiersz('kanaly-zapis', 'DONE', new Date(now.getTime() - 3600_000)), // z harmonogramu, świeże
        await wiersz('jednorazowe', 'DONE', dni(2)), // spoza harmonogramu, młodsze niż 30 dni
        await wiersz('jednorazowe', 'FAILED', dni(40)), // błąd: 90 dni
        await wiersz('jednorazowe', 'PENDING', dni(400)),
      ]
      const usuniete = [
        await wiersz('kanaly-zapis', 'DONE', dni(2)),
        await wiersz('rdzen-fanout', 'DONE', dni(2)),
        await wiersz('cien-cokolwiek', 'DONE', dni(2)),
        await wiersz('jednorazowe', 'DONE', dni(31)),
        await wiersz('jednorazowe', 'FAILED', dni(91)),
      ]
      expect(await sprzatajZadania(sys, { cykliczne: ['kanaly-zapis'], doneDni: 30, failedDni: 90, now, porcja: 2 })).toBe(usuniete.length)
      expect((await sys.job.findMany({ select: { id: true } })).map((j) => j.id).sort()).toEqual([...zostaja].sort())
    })
  })
})
