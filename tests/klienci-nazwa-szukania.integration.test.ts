// Szukanie klienta po imieniu, nazwisku i firmie przez jawne pole `OrderCustomer.searchName` z indeksem trygramów:
// zapis liczy pole, fragment (środek słowa, wielkość liter, polskie znaki, kolejność słów), od najnowszych z obcięciem,
// izolacja firm (RLS), uprawnienie `klienci.dane`, ślad w dzienniku bez frazy, czyszczenie przy usunięciu danych
// (retencja, RODO), przeliczenie przy rotacji, uzupełnienie starszych rekordów (raz, idempotentnie, bez zmiany
// `updatedAt`), licznik w ustawieniach, indeks GIN pg_trgm w użyciu. Dane fikcyjne, bez sieci.
import { afterAll, beforeEach, describe, expect, it } from 'vitest'
import type { MemberRole, PrismaClient } from '@prisma/client'
import { createUserWithHash, grantMembership } from '@/lib/auth/sesje'
import { uzupelnijNazwyDoSzukania } from '@/lib/klienci/nazwy-uzupelnij'
import { PODGLAD_AUDIT } from '@/lib/klienci/odczyt'
import type { RekordKlienta } from '@/lib/klienci/rekord'
import { usunDaneKlientow } from '@/lib/klienci/retencja'
import { zamowieniaKlienta } from '@/lib/klienci/szukaj-klienta'
import { reencryptCustomers } from '@/lib/klienci/szyfr'
import { licznikiKlientow } from '@/lib/klienci/ustawienia'
import { zapiszRekordKlienta } from '@/lib/klienci/zapis'
import { ingestOrder } from '@/lib/rdzen/zamowienia'
import { ORG_A, ORG_B, testDb, testSystemDb, truncateAll } from './db'
import { order, product, seedBase } from './rdzen-fixtures'

const a = testDb()
const b = testDb({ organizationId: ORG_B })
const sys = testSystemDb()
afterAll(async () => {
  await a.$disconnect()
  await b.$disconnect()
})

const ENV = { CUSTOMER_DATA_KEYS: `1:${'7'.repeat(64)}`, CUSTOMER_LOOKUP_KEY: 'd'.repeat(64) }
const T = new Date('2026-11-20T12:00:00.000Z')

beforeEach(async () => {
  await truncateAll()
  await seedBase(a)
  await seedBase(b)
})

async function zamowienie(db: PrismaClient, kiedy = T): Promise<string> {
  const p = await product(db, `N-${Math.random().toString(36).slice(2, 8)}`, 10)
  return (await ingestOrder(db, order([{ productId: p, qty: 1 }], { createdAtChannel: kiedy }), { now: kiedy })).orderId!
}

async function osoba(email: string, role: MemberRole, org = ORG_A): Promise<string> {
  const u = await createUserWithHash(sys, { email, name: email, passwordHash: 'x' })
  await grantMembership(sys, { email, organizationId: org, role })
  return u.id
}

const rekord = (o: { kto?: string | null; firma?: string | null; odbiorca?: string | null; faktura?: string | null; email?: string }): RekordKlienta => ({
  v: 1,
  nabywca: o.kto || o.firma ? { imieNazwisko: o.kto ?? null, firma: o.firma ?? null } : null,
  dostawa: o.odbiorca ? { imieNazwisko: o.odbiorca, firma: null, ulica: 'ul. Testowa 5', numerDomu: null, numerLokalu: null, kodPocztowy: '00-001', miasto: 'Testowo', kraj: 'PL' } : null,
  punktOdbioru: null,
  faktura: o.faktura ? { nazwa: o.faktura, nip: '5260001246', ulica: 'ul. Testowa 5', kodPocztowy: '00-001', miasto: 'Testowo', kraj: 'PL' } : null,
  telefon: '+48 500 100 200',
  email: o.email ?? 'klient@example.test',
  uwagiKlienta: 'zostaw u sąsiada',
  problemy: [],
})

const zapisz = (db: PrismaClient, id: string, k: RekordKlienta) => zapiszRekordKlienta(db, id, k, { source: 'RECZNE', fetchedAt: T, env: ENV, nadpiszReczne: true })
const ids = async (db: PrismaClient, fraza: string, actorId: string, limit?: number) => {
  const w = await zamowieniaKlienta(db, fraza, { actorId, env: ENV, limit })
  return w.stan === 'OK' ? [...w.orderIds].sort() : w.stan
}

describe('pole szukania po nazwie: zapis i wyszukiwanie', () => {
  it('zapis liczy tylko imię, nazwisko i firmy (znormalizowane, bez powtórzeń); reszta zostaje w szyfrogramie', async () => {
    const z = await zamowienie(a)
    await zapisz(a, z, rekord({ kto: 'Łucja Żółtowska-Nowak', firma: 'P.H.U. Gęś Sp. z o.o.', odbiorca: 'Łucja Żółtowska-Nowak', faktura: 'P.H.U. Gęś Sp. z o.o.' }))
    const r = await sys.orderCustomer.findUniqueOrThrow({ where: { orderId: z }, select: { searchName: true } })
    expect(r.searchName).toBe('lucja zoltowska nowak | phu ges sp z oo')
    expect(r.searchName).not.toMatch(/testowa|example|500|5260001246|sąsiad|sasiad/)
  })

  it('fragment ze środka słowa, bez wielkości liter i polskich znaków, w dowolnej kolejności słów; suma ze skrótami', async () => {
    const z1 = await zamowienie(a)
    const z2 = await zamowienie(a)
    const z3 = await zamowienie(a)
    await zapisz(a, z1, rekord({ kto: 'Zofia Przykładowa' }))
    await zapisz(a, z2, rekord({ odbiorca: 'Jan Fikcyjny', faktura: 'Hurtownia Testowa Żuraw' }))
    await zapisz(a, z3, rekord({ firma: 'Kwiaciarnia Wzorcowa', email: 'inny@example.test' }))
    const szef = await osoba('szef-n1@example.test', 'WLASCICIEL')
    expect(await ids(a, 'przykładowa', szef)).toEqual([z1])
    expect(await ids(a, 'PRZYKLADOWA', szef)).toEqual([z1])
    expect(await ids(a, 'zykład', szef)).toEqual([z1])
    expect(await ids(a, 'przykładowa zofia', szef)).toEqual([z1])
    expect(await ids(a, 'zuraw', szef)).toEqual([z2]) // nazwa z danych do faktury
    expect(await ids(a, 'fikcyjny', szef)).toEqual([z2]) // odbiorca
    expect(await ids(a, 'wzorcowa', szef)).toEqual([z3]) // firma nabywcy
    expect(await ids(a, 'zofia fikcyjny', szef)).toEqual([]) // każde słowo musi wystąpić w tym samym rekordzie
    expect(await ids(a, 'inny@example.test', szef)).toEqual([z3]) // e-mail dalej po skrócie
    // procent i podkreślnik znikają przy normalizacji (nie działają jak symbole wieloznaczne LIKE)
    expect(await ids(a, '%%%', szef)).toBe('INNA_FRAZA')
    expect(await ids(a, 'w%a%', szef)).toBe('INNA_FRAZA')
    expect(await ids(a, 'ab', szef)).toBe('INNA_FRAZA')
    expect(await ids(a, '123456', szef)).toEqual([]) // same cyfry: nie po nazwie (numer, telefon); jako numer konta kanału bez trafień
  })

  it('najnowsze zamówienia pierwsze, obcięcie do limitu z flagą', async () => {
    const stare = await zamowienie(a, new Date('2024-01-10T10:00:00Z'))
    const srednie = await zamowienie(a, new Date('2025-06-10T10:00:00Z'))
    const nowe = await zamowienie(a, new Date('2026-11-10T10:00:00Z'))
    for (const z of [stare, srednie, nowe]) await zapisz(a, z, rekord({ kto: 'Zofia Przykładowa' }))
    const szef = await osoba('szef-n2@example.test', 'WLASCICIEL')
    const w = await zamowieniaKlienta(a, 'przykładowa', { actorId: szef, env: ENV, limit: 2 })
    expect(w).toMatchObject({ stan: 'OK', orderIds: [nowe, srednie], obciete: true, poNazwie: true })
    expect(await zamowieniaKlienta(a, 'przykładowa', { actorId: szef, env: ENV, limit: 3 })).toMatchObject({ orderIds: [nowe, srednie, stare], obciete: false })
  })

  it('izolacja firm, uprawnienie klienci.dane, ślad w dzienniku bez frazy (tylko przy trafieniu)', async () => {
    const zA = await zamowienie(a)
    const zB = await zamowienie(b)
    await zapisz(a, zA, rekord({ kto: 'Zofia Przykładowa' }))
    await zapisz(b, zB, rekord({ kto: 'Zofia Przykładowa' }))
    const szefA = await osoba('szef-n3@example.test', 'WLASCICIEL')
    const szefB = await osoba('szef-n3b@example.test', 'WLASCICIEL', ORG_B)
    const mag = await osoba('magazyn-n3@example.test', 'MAGAZYN')
    expect(await ids(a, 'przykładowa', szefA)).toEqual([zA])
    expect(await ids(b, 'przykładowa', szefB)).toEqual([zB])
    expect(await ids(a, 'przykładowa', mag)).toBe('BEZ_UPRAWNIEN')
    const wpisy = await a.auditLog.findMany({ where: { entity: PODGLAD_AUDIT, actorId: szefA } })
    expect(wpisy).toHaveLength(1)
    expect(wpisy[0]).toMatchObject({ entityId: 'wyszukiwanie', after: { cel: 'WYSZUKIWANIE', trafienia: 1, zakres: 'NAZWA' } })
    expect(JSON.stringify(wpisy[0])).not.toMatch(/przyk|zofia/i)
    expect(await ids(a, 'nieistniejąca', szefA)).toEqual([])
    expect(await a.auditLog.count({ where: { entity: PODGLAD_AUDIT, actorId: szefA } })).toBe(1)
  })

  it('bez klucza skrótów szuka dalej po nazwie; poprawka danych przelicza pole', async () => {
    const z = await zamowienie(a)
    await zapisz(a, z, rekord({ kto: 'Zofia Przykładowa' }))
    const szef = await osoba('szef-n4@example.test', 'WLASCICIEL')
    expect(await zamowieniaKlienta(a, 'przykładowa', { actorId: szef, env: { CUSTOMER_DATA_KEYS: ENV.CUSTOMER_DATA_KEYS } })).toMatchObject({ stan: 'OK', orderIds: [z] })
    expect(await zamowieniaKlienta(a, 'klient@example.test', { actorId: szef, env: { CUSTOMER_DATA_KEYS: ENV.CUSTOMER_DATA_KEYS } })).toEqual({ stan: 'BRAK_KLUCZA' })
    await zapisz(a, z, rekord({ kto: 'Zofia Wzorcowa' }))
    expect(await ids(a, 'przykładowa', szef)).toEqual([])
    expect(await ids(a, 'wzorcowa', szef)).toEqual([z])
  })
})

describe('pole szukania po nazwie: usunięcie, rotacja, uzupełnienie', () => {
  it('usunięcie danych (retencja, RODO) czyści pole; rekord nie wraca w wynikach', async () => {
    const z = await zamowienie(a)
    await zapisz(a, z, rekord({ kto: 'Zofia Przykładowa' }))
    const szef = await osoba('szef-n5@example.test', 'WLASCICIEL')
    expect(await usunDaneKlientow(a, ENV, { where: { purgedAt: null, orderId: z }, now: T })).toEqual({ usuniete: 1, bledy: 0 })
    expect((await sys.orderCustomer.findUniqueOrThrow({ where: { orderId: z } })).searchName).toBeNull()
    expect(await ids(a, 'przykładowa', szef)).toEqual([])
  })

  it('rotacja z przeliczeniem skrótów liczy też pole (rekord z danymi i usunięty)', async () => {
    const z = await zamowienie(a)
    const u = await zamowienie(a)
    await zapisz(a, z, rekord({ kto: 'Zofia Przykładowa' }))
    await zapisz(a, u, rekord({ kto: 'Jan Fikcyjny' }))
    await usunDaneKlientow(a, ENV, { where: { purgedAt: null, orderId: u }, now: T })
    await sys.orderCustomer.updateMany({ where: { orderId: z }, data: { searchName: null } })
    const r = await reencryptCustomers(a, ORG_A, ENV, { skroty: true })
    expect(r.bledy).toBe(0)
    const po = await sys.orderCustomer.findMany({ where: { orderId: { in: [z, u] } }, select: { orderId: true, searchName: true } })
    expect(Object.fromEntries(po.map((x) => [x.orderId, x.searchName]))).toEqual({ [z]: 'zofia przykladowa', [u]: null })
  })

  it('uzupełnienie starszych rekordów: każdy raz, idempotentnie, bez zmiany updatedAt; licznik w ustawieniach', async () => {
    const zs: string[] = []
    for (let i = 0; i < 5; i++) zs.push(await zamowienie(a))
    for (const [i, z] of zs.entries()) await zapisz(a, z, rekord({ kto: `Zofia Przykładowa${i}` }))
    const usuniete = zs[4]!
    await usunDaneKlientow(a, ENV, { where: { purgedAt: null, orderId: usuniete }, now: T })
    // stan sprzed migracji: pole puste w rekordach z danymi
    await sys.orderCustomer.updateMany({ where: { organizationId: ORG_A }, data: { searchName: null } })
    const przed = await sys.orderCustomer.findMany({ where: { organizationId: ORG_A }, select: { orderId: true, updatedAt: true, revision: true }, orderBy: { orderId: 'asc' } })
    expect(await licznikiKlientow(a)).toMatchObject({ zDanymi: 4, usuniete: 1, bezNazwy: 4 })
    const szef = await osoba('szef-n6@example.test', 'WLASCICIEL')
    expect(await ids(a, 'przykładowa', szef)).toEqual([])

    expect(await uzupelnijNazwyDoSzukania(a, ENV, { partia: 3, limit: 3 })).toEqual({ uzupelnione: 3, pominiete: 0, bledy: 0, pozostale: 1 })
    expect(await uzupelnijNazwyDoSzukania(a, ENV, { partia: 3 })).toEqual({ uzupelnione: 1, pominiete: 0, bledy: 0, pozostale: 0 })
    expect(await uzupelnijNazwyDoSzukania(a, ENV)).toEqual({ uzupelnione: 0, pominiete: 0, bledy: 0, pozostale: 0 })
    expect(await licznikiKlientow(a)).toMatchObject({ zDanymi: 4, usuniete: 1, bezNazwy: 0 })
    expect(await ids(a, 'przykładowa', szef)).toEqual(zs.slice(0, 4).sort())
    expect((await sys.orderCustomer.findUniqueOrThrow({ where: { orderId: usuniete } })).searchName).toBeNull() // usunięte zostaje puste
    const po = await sys.orderCustomer.findMany({ where: { organizationId: ORG_A }, select: { orderId: true, updatedAt: true, revision: true }, orderBy: { orderId: 'asc' } })
    expect(po).toEqual(przed)
  })

  it('uszkodzony rekord: błąd liczony, przebieg idzie dalej; druga firma nietknięta', async () => {
    const dobry = await zamowienie(a)
    const zly = await zamowienie(a)
    const zB = await zamowienie(b)
    await zapisz(a, dobry, rekord({ kto: 'Zofia Przykładowa' }))
    await zapisz(a, zly, rekord({ kto: 'Jan Fikcyjny' }))
    await zapisz(b, zB, rekord({ kto: 'Jan Fikcyjny' }))
    await sys.orderCustomer.updateMany({ data: { searchName: null } })
    await sys.orderCustomer.updateMany({ where: { orderId: zly }, data: { authTag: Buffer.alloc(16) } })
    expect(await uzupelnijNazwyDoSzukania(a, ENV)).toEqual({ uzupelnione: 1, pominiete: 0, bledy: 1, pozostale: 1 })
    expect((await sys.orderCustomer.findUniqueOrThrow({ where: { orderId: zB } })).searchName).toBeNull()
  })
})

describe('indeks trygramów', () => {
  it('migracja zakłada pg_trgm i indeks GIN, a LIKE z fragmentem idzie przez indeks', async () => {
    const ext = await sys.$queryRawUnsafe<{ extname: string }[]>(`SELECT extname FROM pg_extension WHERE extname = 'pg_trgm'`)
    expect(ext).toHaveLength(1)
    const idx = await sys.$queryRawUnsafe<{ indexdef: string }[]>(`SELECT indexdef FROM pg_indexes WHERE indexname = 'OrderCustomer_searchName_idx'`)
    expect(idx[0]?.indexdef).toMatch(/USING gin \("searchName" gin_trgm_ops\)/)
    const plan = await sys.$transaction(async (tx) => {
      await tx.$executeRawUnsafe('SET LOCAL enable_seqscan = off')
      return tx.$queryRawUnsafe<{ 'QUERY PLAN': string }[]>(`EXPLAIN SELECT "orderId" FROM "OrderCustomer" WHERE "searchName" LIKE '%kladow%'`)
    })
    expect(plan.map((r) => r['QUERY PLAN']).join('\n')).toMatch(/OrderCustomer_searchName_idx/)
  })
})
