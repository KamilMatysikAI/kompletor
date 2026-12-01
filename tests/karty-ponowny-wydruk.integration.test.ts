// Ponowny wydruk karty zamówienia tylko po jawnej decyzji. Serwer bez decyzji („pytaj”) nie drukuje i nie nadaje
// numerów, gdy choć jedno zamówienie ma już wydrukowaną kartę (karta „na sucho” się nie liczy); „nowe” drukuje tylko
// zamówienia bez karty, „wszystkie” nadaje kolejny numer. Zamówienia bez karty drukują się jak dotąd, bez pytania.
// Dane wyłącznie fikcyjne.
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'
import { createUser, grantMembership, login } from '@/lib/auth/sesje'
import { parsujZlecenieZPanelu, zlecZPanelu } from '@/lib/druk/panel'
import { BladDruku } from '@/lib/druk/zlecenia'
import { resetLimitowDruku } from '@/lib/druk/tokeny'
import { ingestOrder } from '@/lib/rdzen/zamowienia'
import { BladKart, drukujKarty, kartyJuzWydrukowane, PonownyWydrukKart } from '@/lib/stanowisko/karty'
import { ORG_A, testDb, testSystemDb, truncateAll } from './db'
import { drukarka, fetchDruku, raportStanu, stanowiskoZTokenem, zaleznosci } from './druk-pomocnicze'
import { testAppDbUrl, testDbUrl } from './global-setup'
import { order, product, seedBase, T0 } from './rdzen-fixtures'

let ciasteczko: string | undefined
vi.mock('server-only', () => ({}))
vi.mock('next/headers', () => ({
  cookies: async () => ({ get: (_n: string) => (ciasteczko ? { value: ciasteczko } : undefined) }),
  headers: async () => new Headers(),
}))
process.env.DATABASE_URL = testDbUrl()
process.env.APP_DATABASE_URL = testAppDbUrl()

const db = testDb()
const sys = testSystemDb()
const KTO = { userId: 'uzytkownik-testowy', nazwa: 'Magazyn Testowy' }
const M = 60_000
const at = (ms: number) => new Date(T0.getTime() + ms)
let klik = 0
const klucz = () => `ponowny-klik-${String(++klik).padStart(8, '0')}`

beforeEach(async () => {
  await truncateAll(db)
  await seedBase(db)
  resetLimitowDruku()
  await db.channelConfig.updateMany({ where: { channelAccountId: 'sd' }, data: { statusMode: 'PRACA' } })
})
afterAll(async () => {
  await db.$disconnect()
  await sys.$disconnect()
})

let nr = 51600
async function zamowienie(over: Parameters<typeof order>[1] = {}): Promise<string> {
  const p = await product(db, `P-${nr}`, 20)
  const { orderId } = await ingestOrder(db, order([{ productId: p, qty: 1 }], { externalId: String(++nr), ...over }), { now: T0 })
  return orderId!
}
const wydrukow = () => db.orderCardPrint.count()

describe('drukujKarty: decyzja przy ponownym wydruku', () => {
  it('zamówienia bez karty drukują się bez pytania także przy „pytaj”', async () => {
    const a = await zamowienie()
    const b = await zamowienie()
    const w = await drukujKarty(db, [a, b], KTO, at(M), { ponowne: 'pytaj' })
    expect(w.wydruki.map((x) => x.printNo)).toEqual([1, 1])
    expect(w.juzWydrukowane).toEqual([])
  })

  it('„pytaj” z zamówieniem, które ma kartę: odmowa z listą, bez nowych wydruków i bez zmian w zamówieniach', async () => {
    const stara = await zamowienie()
    const nowa = await zamowienie()
    await drukujKarty(db, [stara], KTO, at(M))
    const przed = await db.order.findMany({ orderBy: { id: 'asc' }, select: { id: true, status: true, flags: true } })
    const e = await drukujKarty(db, [stara, nowa], KTO, at(2 * M), { ponowne: 'pytaj' }).catch((x: unknown) => x)
    expect(e).toBeInstanceOf(PonownyWydrukKart)
    expect(e).toBeInstanceOf(BladKart)
    const p = e as PonownyWydrukKart
    expect(p.status).toBe(409)
    expect(p.juz.map((x) => [x.orderId, x.printNo, x.printedAt.getTime()])).toEqual([[stara, 1, at(M).getTime()]])
    expect(p.message).toMatch(/ma już wydrukowaną kartę/)
    expect(p.message).toMatch(/unieważni/)
    expect(await wydrukow()).toBe(1)
    expect(await db.order.findMany({ orderBy: { id: 'asc' }, select: { id: true, status: true, flags: true } })).toEqual(przed)
  })

  it('„nowe” drukuje tylko zamówienia bez karty; stara karta zostaje ważna (bez kolejnego numeru)', async () => {
    const stara = await zamowienie()
    const nowa = await zamowienie()
    await drukujKarty(db, [stara], KTO, at(M))
    const w = await drukujKarty(db, [stara, nowa], KTO, at(2 * M), { ponowne: 'nowe' })
    expect(w.wydruki.map((x) => [x.orderId, x.printNo])).toEqual([[nowa, 1]])
    expect(w.juzWydrukowane.map((x) => x.orderId)).toEqual([stara])
    expect((await db.orderCardPrint.findMany({ where: { orderId: stara } })).map((x) => x.printNo)).toEqual([1])
  })

  it('„nowe”, gdy wszystkie mają kartę: komunikat zamiast pustego PDF, nic nie drukuje', async () => {
    const a = await zamowienie()
    await drukujKarty(db, [a], KTO, at(M))
    const e = await drukujKarty(db, [a], KTO, at(2 * M), { ponowne: 'nowe' }).catch((x: unknown) => x)
    expect(e).toBeInstanceOf(BladKart)
    expect(e).not.toBeInstanceOf(PonownyWydrukKart)
    expect((e as BladKart).message).toMatch(/Wszystkie zaznaczone zamówienia mają już wydrukowaną kartę/)
    expect(await wydrukow()).toBe(1)
  })

  it('„wszystkie” nadaje kolejny numer (stara karta przestaje działać)', async () => {
    const a = await zamowienie()
    await drukujKarty(db, [a], KTO, at(M))
    const w = await drukujKarty(db, [a], KTO, at(2 * M), { ponowne: 'wszystkie' })
    expect(w.wydruki.map((x) => x.printNo)).toEqual([2])
  })

  it('karta „na sucho” (konto w trybie podglądu) nie liczy się jako wydrukowana', async () => {
    const a = await zamowienie({ channel: 'ALLEGRO' })
    const p1 = await drukujKarty(db, [a], KTO, at(M), { ponowne: 'pytaj' })
    expect(p1.wydruki[0]).toMatchObject({ naSucho: true, printNo: 1 })
    expect((await kartyJuzWydrukowane(db, [a])).juz).toEqual([])
    const p2 = await drukujKarty(db, [a], KTO, at(2 * M), { ponowne: 'pytaj' })
    expect(p2.wydruki[0]).toMatchObject({ naSucho: true, printNo: 2 })
  })
})

describe('kartyJuzWydrukowane: dane do pytania w panelu', () => {
  it('bez kart = pusta lista; z kartą = numer, kiedy i kto ostatnio drukował, liczby do przycisków', async () => {
    await createUser(sys, { email: 'magazyn@firma-a.test', name: 'Magazyn A', password: 'haslo-testowe-ponowne' })
    await grantMembership(sys, { email: 'magazyn@firma-a.test', organizationId: ORG_A, role: 'MAGAZYN' })
    const u = await sys.user.findUniqueOrThrow({ where: { email: 'magazyn@firma-a.test' } })
    const a = await zamowienie()
    const b = await zamowienie()
    const wyslane = await zamowienie()
    await db.order.update({ where: { id: wyslane }, data: { status: 'WYSLANE' } })
    expect((await kartyJuzWydrukowane(db, [a, b, wyslane])).juz).toEqual([])
    await drukujKarty(db, [a], { userId: u.id, nazwa: 'Magazyn A' }, at(M))
    await drukujKarty(db, [a], { userId: u.id, nazwa: 'Magazyn A' }, at(3 * M), { ponowne: 'wszystkie' })
    const s = await kartyJuzWydrukowane(db, [a, b, wyslane])
    expect(s.nowe).toBe(1)
    expect(s.wszystkie).toBe(2)
    expect(s.juz).toHaveLength(1)
    expect(s.juz[0]).toMatchObject({ orderId: a, printNo: 2, kto: 'Magazyn A' })
    expect(s.juz[0]!.printedAt.getTime()).toBe(at(3 * M).getTime())
    expect(s.juz[0]!.numer).toMatch(/51\d{3}/)
    // z listy zamówień (informacyjne): wysłane dostaje wydruk informacyjny, więc liczy się do „wszystkich” i „nowych”
    expect(await kartyJuzWydrukowane(db, [a, b, wyslane], { informacyjne: true })).toMatchObject({ nowe: 2, wszystkie: 3 })
  })
})

describe('druk na stanowisku: decyzja w zleceniu', () => {
  async function stanowisko() {
    const f = fetchDruku(zaleznosci(sys, { [ORG_A]: db }), () => new Date())
    const s = await stanowiskoZTokenem(db, 'magazyn-ponowny')
    await raportStanu(f, s.token, s.code, [drukarka('A4')])
    return s
  }

  it('parsowanie: `ponowne` tylko „nowe” albo „wszystkie” i tylko dla kart', () => {
    const baza = { typ: 'karta', z: ['abc'], stanowisko: 'st1', klucz: 'klucz-testowy-00000001' }
    expect(parsujZlecenieZPanelu({ ...baza, ponowne: 'nowe' })).toMatchObject({ ponowne: 'nowe' })
    expect(parsujZlecenieZPanelu({ ...baza, ponowne: 'wszystkie' })).toMatchObject({ ponowne: 'wszystkie' })
    expect(parsujZlecenieZPanelu({ ...baza, ponowne: 'cokolwiek' })).not.toHaveProperty('ponowne')
    expect(parsujZlecenieZPanelu({ ...baza, typ: 'lista', ponowne: 'wszystkie' })).not.toHaveProperty('ponowne')
  })

  it('bez decyzji: odmowa 409 i żadnego nowego wydruku; „nowe” pomija kartę z wydrukiem; podwójny klik nadal jeden wydruk', async () => {
    const s = await stanowisko()
    const stara = await zamowienie()
    const nowa = await zamowienie()
    await zlecZPanelu(db, KTO, { typ: 'karta', ids: [stara], stationId: s.id, klucz: klucz() })
    expect(await wydrukow()).toBe(1)
    const e = await zlecZPanelu(db, KTO, { typ: 'karta', ids: [stara, nowa], stationId: s.id, klucz: klucz() }).catch((x: unknown) => x)
    expect(e).toBeInstanceOf(BladDruku)
    expect((e as BladDruku).status).toBe(409)
    expect(await wydrukow()).toBe(1)
    const z = { typ: 'karta' as const, ids: [stara, nowa], stationId: s.id, klucz: klucz(), ponowne: 'nowe' as const }
    const [w1, w2] = await Promise.all([zlecZPanelu(db, KTO, z), zlecZPanelu(db, KTO, z)])
    expect(new Set([w1.zlecenie.id, w2.zlecenie.id]).size).toBe(1)
    expect(await wydrukow()).toBe(2)
    expect((await db.orderCardPrint.findMany({ where: { orderId: stara } })).map((x) => x.printNo)).toEqual([1])
    const pierwszy = w1.istnialo ? w2 : w1
    expect(pierwszy.juzWydrukowane).toHaveLength(1)
    const w3 = await zlecZPanelu(db, KTO, { typ: 'karta', ids: [stara], stationId: s.id, klucz: klucz(), ponowne: 'wszystkie' })
    expect(w3.zlecenie.opis).toMatch(/\/2$/)
  })
})

describe('POST /api/wydruki/karty i /api/wydruki/karty/sprawdz', () => {
  async function zalogowany() {
    await createUser(sys, { email: 'magazyn@firma-a.test', name: 'Magazyn A', password: 'haslo-testowe-ponowne' })
    await grantMembership(sys, { email: 'magazyn@firma-a.test', organizationId: ORG_A, role: 'MAGAZYN' })
    const r = await login(sys, 'magazyn@firma-a.test', 'haslo-testowe-ponowne')
    if (!r.ok) throw new Error(r.reason)
    ciasteczko = r.token
  }

  it('formularz PDF bez decyzji: strona z wyjaśnieniem 409; z `ponowne=nowe` PDF tylko nowych; sprawdz zwraca listę', async () => {
    const { POST } = await import('@/app/api/wydruki/karty/route')
    const { POST: SPRAWDZ } = await import('@/app/api/wydruki/karty/sprawdz/route')
    await zalogowany()
    const stara = await zamowienie()
    const nowa = await zamowienie()
    const formularz = (pola: Record<string, string>, accept = 'text/html,*/*;q=0.8') =>
      new NextRequest('http://localhost/api/wydruki/karty', { method: 'POST', body: new URLSearchParams(pola), headers: { 'content-type': 'application/x-www-form-urlencoded', accept } })
    const sprawdz = (tresc: unknown) =>
      SPRAWDZ(new NextRequest('http://localhost/api/wydruki/karty/sprawdz', { method: 'POST', body: JSON.stringify(tresc), headers: { 'content-type': 'application/json' } }))

    const pierwszy = await POST(formularz({ z: stara }))
    expect(pierwszy.status).toBe(200)
    expect(await wydrukow()).toBe(1)

    const s = await sprawdz({ z: [stara, nowa] })
    expect(s.status).toBe(200)
    const j = (await s.json()) as { juz: { id: string; numer: string; kiedy: string; kto: string | null }[]; nowe: number; wszystkie: number }
    expect(j).toMatchObject({ nowe: 1, wszystkie: 2 })
    expect(j.juz.map((x) => [x.id, x.kto])).toEqual([[stara, 'Magazyn A']])

    const odmowa = await POST(formularz({ z: `${stara},${nowa}` }))
    expect(odmowa.status).toBe(409)
    expect(odmowa.headers.get('content-type')).toBe('text/html; charset=utf-8')
    expect(await odmowa.text()).toContain('ma już wydrukowaną kartę')
    expect(await wydrukow()).toBe(1)

    const tylkoNowe = await POST(formularz({ z: `${stara},${nowa}`, ponowne: 'nowe' }))
    expect(tylkoNowe.status).toBe(200)
    expect(tylkoNowe.headers.get('x-karty')).toMatch(/\/1$/)
    expect(tylkoNowe.headers.get('x-karty-juz-wydrukowane')).toBeTruthy()
    expect(await wydrukow()).toBe(2)

    const wszystkie = await POST(formularz({ z: `${stara},${nowa}`, ponowne: 'wszystkie' }))
    expect(wszystkie.status).toBe(200)
    expect(await wydrukow()).toBe(4)

    expect((await sprawdz({ z: [] })).status).toBe(400)
    ciasteczko = undefined
    expect((await sprawdz({ z: [stara] })).status).toBe(401)
  })
})
