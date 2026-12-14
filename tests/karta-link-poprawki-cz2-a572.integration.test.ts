// Poprawki z przeglądu cz. 2 (A-572): bramka trybu PRACA przed każdym wyborem „Link do płatności” (także „Ponowna
// wysyłka”, która zakłada zamówienie) i przy „Anuluj link”, konto tylko do odczytu (zawieszone) z komunikatem zamiast
// strony błędu, izolacja firm dla wszystkich wyborów i anulowania, link anulowany razem z zamówieniem albo przy zmianie
// na pobranie (i niewracający po zmianie z powrotem), stary aktywny link przy anulowanym zamówieniu niewidoczny dla
// maila, link do maila bez adresu publicznego = błąd bez wiersza, wygaszanie po błędzie jednego linku idzie dalej.
// Dane fikcyjne, bez PayU.
import { randomBytes } from 'node:crypto'
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PrismaClient } from '@prisma/client'
import type { OrderRecipient } from '@/lib/adaptery/kontrakt'
import { permissionsOf } from '@/lib/auth/uprawnienia'
import { createUserWithHash, grantMembership } from '@/lib/auth/sesje'
import { rekordZOdbiorcy } from '@/lib/klienci/rekord'
import { zapiszRekordKlienta } from '@/lib/klienci/zapis'
import { ORG_A, ORG_B, testDb, testSystemDb, truncateAll } from './db'
import { testAppDbUrl, testDbUrl } from './global-setup'
import { order, product, seedBase, T0 } from './rdzen-fixtures'

const kontekst = vi.hoisted(() => ({ ctx: null as unknown }))
vi.mock('server-only', () => ({}))
vi.mock('next/headers', () => ({
  cookies: async () => ({ get: () => undefined, set: () => undefined }),
  headers: async () => new Headers(),
}))
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }))
vi.mock('next/navigation', () => ({
  redirect: (url: string) => {
    throw new Error(`PRZEKIEROWANIE ${url}`)
  },
  notFound: () => {
    throw new Error('NIE_ZNALEZIONO')
  },
}))
vi.mock('@/lib/panel/kontekst', () => ({ requirePermission: async () => kontekst.ctx, requireSession: async () => kontekst.ctx }))
process.env.DATABASE_URL = testDbUrl()
process.env.APP_DATABASE_URL = testAppDbUrl()

const { createOrgClient, KOMUNIKAT_ZAPISU_WSTRZYMANEGO } = await import('@/lib/db')
const { utworzLinkKarta } = await import('@/lib/karta/link-platnosci')
const { ODMOWA_CIEN, BRAK_ZAMOWIENIA } = await import('@/lib/karta/bramka')
const { daneKarty } = await import('@/lib/karta/dane')
const { zmienPlatnosc } = await import('@/lib/karta/pobranie')
const { zapiszUstawieniaPayu } = await import('@/lib/platnosci-online/konfiguracja')
const { aktywnyLink, anulujLink, linkDoMailaOPlatnosci, utworzLink, wygasLinki, ZDARZENIE_LINK_ANULOWANY } = await import('@/lib/platnosci-online/link')
const { cancelOrder, ingestOrder } = await import('@/lib/rdzen/zamowienia')
const { daneDoWiadomosci } = await import('@/lib/wiadomosci/dane')
const { anulujLinkPlatnosciKarta, utworzLinkPlatnosciKarta } = await import('@/app/(panel)/zamowienia/[id]/akcje-platnosc')

const db = testDb()
const dbB = testDb({ organizationId: ORG_B })
const sys = testSystemDb()
const aRo = createOrgClient(ORG_A, { appConnectionString: testAppDbUrl(), readOnly: true })
afterAll(async () => {
  for (const d of [db, dbB, aRo]) await d.$disconnect()
})

const ENV = { EKRANY_PRACA: '1', APP_ENCRYPTION_KEY: randomBytes(32).toString('hex'), APP_PUBLIC_URL: 'https://panel.example.com', APP_MODE: 'self-host', CUSTOMER_DATA_KEYS: `1:${'6'.repeat(64)}`, CUSTOMER_LOOKUP_KEY: 'f'.repeat(64) }
const ODBIORCA: OrderRecipient = {
  dostawa: { imieNazwisko: 'Anna Fikcyjna', firma: null, ulica: 'ul. Próbna', numerDomu: '5', numerLokalu: null, kodPocztowy: '60-005', miasto: 'Poznań', kraj: 'PL', telefon: '+48 500 500 600', email: 'anna@example.test' },
  punktOdbioru: null,
  faktura: null,
  problemy: [],
}
const WLASCICIEL = permissionsOf({ role: 'WLASCICIEL', permissions: [], deniedPermissions: [] })
let userId = ''

async function wlacz(): Promise<void> {
  const r = await zapiszUstawieniaPayu(db, { wlaczone: 'on', posId: '300746', sandbox: 'on', waznoscDni: '14', secondKey: ['klucz', 'testowy', 'cz2'].join('_'), clientId: '300746', clientSecret: ['sekret', 'testowy', 'cz2'].join('_') }, 'user:u-test', ENV)
  expect(r).toMatchObject({ ok: true })
}

async function zamowienie(c: PrismaClient = db, over: Parameters<typeof order>[1] = {}): Promise<string> {
  const a = await product(c, `TEST-CZ2-${Math.random().toString(36).slice(2, 7)}`, 50)
  return (await ingestOrder(c, order([{ productId: a, qty: 9, unitPriceGross: 10 }], { channel: 'RECZNE', paymentState: 'UNPAID', totalGross: 100, shippingCostGross: 10, ...over }), { now: T0 })).orderId!
}

async function wyslane(): Promise<string> {
  const id = await zamowienie(db, { paymentState: 'PAID', deliveryMethod: 'Kurier DPD' })
  await zapiszRekordKlienta(db, id, rekordZOdbiorcy(ODBIORCA), { source: 'RECZNE', fetchedAt: T0, env: ENV })
  await db.order.update({ where: { id }, data: { status: 'WYSLANE' } })
  return id
}

const ZLECENIA = (orderId: string) =>
  [
    { orderId, wybor: 'CALOSC', kwotaBylo: '10000' },
    { orderId, wybor: 'DOPLATA', kwotaBylo: '2000' },
    { orderId, wybor: 'WYSYLKA', kwota: '18,99' },
  ] as const

const karta = (c: PrismaClient, z: { orderId: string; wybor: string; kwota?: string; kwotaBylo?: string }, klucz = 'okno-cz2-0001') => utworzLinkKarta(c, { ...z, tytul: 'Płatność testowa', userId, uprawnienia: WLASCICIEL, klucz }, ENV, new Date())
const calosc = (orderId: string) => utworzLink(db, { orderId, kwotaGr: 10000, tytul: 'Płatność testowa', powod: 'CALOSC', actorId: 'user:u-test' }, ENV, new Date())
const linki = (orderId: string) => db.paymentLink.findMany({ where: { orderId }, orderBy: { createdAt: 'asc' } })
const formularz = (pola: Record<string, string>) => {
  const f = new FormData()
  for (const [k, v] of Object.entries(pola)) f.set(k, v)
  return f
}

beforeEach(async () => {
  await truncateAll(db)
  await seedBase(db)
  await seedBase(dbB)
  await db.channelConfig.updateMany({ data: { statusMode: 'PRACA' } })
  kontekst.ctx = null
  const email = `karta-cz2-${Math.random().toString(36).slice(2, 8)}@firma-a.test`
  const u = await createUserWithHash(sys, { email, name: 'Właściciel karty', passwordHash: 'x' })
  await grantMembership(sys, { email, organizationId: ORG_A, role: 'WLASCICIEL' })
  userId = u.id
})
afterEach(() => {
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

describe('WAŻNE 1 i 2: tryb podglądu konta', () => {
  it('konto w podglądzie: każdy wybór odmówiony przed zapisem, „Ponowna wysyłka” nie zakłada zamówienia', async () => {
    await wlacz()
    const src = await wyslane()
    await db.channelConfig.updateMany({ data: { statusMode: 'CIEN' } })
    for (const z of ZLECENIA(src)) {
      const w = await karta(db, z)
      expect(w).toMatchObject({ ok: false, blad: ODMOWA_CIEN })
    }
    expect(await db.order.count({ where: { flags: { path: ['ponownaWysylkaZ'], equals: src } } })).toBe(0)
    expect(await db.orderEvent.count({ where: { orderId: src, kind: 'PONOWNA_WYSYLKA_ZALOZONA' } })).toBe(0)
    expect(await db.paymentLink.count()).toBe(0)
  })

  it('„Anuluj link” przy koncie w podglądzie: odmowa, link dalej aktywny', async () => {
    await wlacz()
    const id = await zamowienie()
    expect(await calosc(id)).toMatchObject({ ok: true })
    await db.channelConfig.updateMany({ data: { statusMode: 'CIEN' } })
    expect(await anulujLink(db, { orderId: id, actorId: 'user:u-test' }, new Date(), ENV)).toEqual({ ok: false, blad: ODMOWA_CIEN })
    expect((await linki(id)).map((l) => l.status)).toEqual(['AKTYWNY'])
    expect(await db.orderEvent.count({ where: { orderId: id, kind: ZDARZENIE_LINK_ANULOWANY } })).toBe(0)
  })

  it('konto tylko do odczytu (zawieszone): akcje karty wracają z komunikatem, link się nie zmienia', async () => {
    await wlacz()
    const id = await zamowienie()
    expect(await calosc(id)).toMatchObject({ ok: true })
    for (const [k, v] of Object.entries(ENV)) vi.stubEnv(k, v)
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
    kontekst.ctx = { db: aRo, user: { id: userId }, permissions: WLASCICIEL }

    const e = await anulujLinkPlatnosciKarta(formularz({ zamowienie: id })).then(
      () => null,
      (x: unknown) => x,
    )
    // wynik wraca na kartę przekierowaniem z komunikatem, nie wyjątkiem bazy
    expect(e instanceof Error && e.message.startsWith('PRZEKIEROWANIE ')).toBe(true)
    expect((await linki(id)).map((l) => l.status)).toEqual(['AKTYWNY'])

    const w = await utworzLinkPlatnosciKarta(formularz({ zamowienie: id, wybor: 'CALOSC', kwota_bylo: '10000', tytul: 'Płatność testowa', klucz: 'okno-cz2-0002' }))
    expect(w.ok).toBe(false)
    expect(await db.paymentLink.count({ where: { orderId: id } })).toBe(1)
    // anulowanie bez akcji: klient tylko do odczytu odmawia zapisu komunikatem o zawieszeniu
    await expect(anulujLink(aRo, { orderId: id, actorId: 'user:u-test' }, new Date(), ENV)).rejects.toThrow(KOMUNIKAT_ZAPISU_WSTRZYMANEGO)
  })
})

describe('izolacja firm', () => {
  it('firma B: żaden wybór ani anulowanie nie dotyka zamówienia firmy A', async () => {
    await wlacz()
    await zapiszUstawieniaPayu(dbB, { wlaczone: 'on', posId: '300746', sandbox: 'on', waznoscDni: '14', secondKey: ['klucz', 'b', 'cz2'].join('_'), clientId: '300746', clientSecret: ['sekret', 'b', 'cz2'].join('_') }, 'user:u-test', ENV)
    await dbB.channelConfig.updateMany({ data: { statusMode: 'PRACA' } })
    const src = await wyslane()
    const id = await zamowienie()
    expect(await calosc(id)).toMatchObject({ ok: true })
    for (const z of [...ZLECENIA(src), ...ZLECENIA(id)]) expect(await karta(dbB, z)).toMatchObject({ ok: false, blad: BRAK_ZAMOWIENIA })
    expect(await anulujLink(dbB, { orderId: id, actorId: 'user:u-test' }, new Date(), ENV)).toEqual({ ok: false, blad: BRAK_ZAMOWIENIA })
    expect((await linki(id)).map((l) => l.status)).toEqual(['AKTYWNY'])
    expect(await linki(src)).toHaveLength(0)
    expect(await dbB.order.count()).toBe(0)
    expect(await dbB.paymentLink.count()).toBe(0)
  })
})

describe('WAŻNE 5: link przy anulowanym zamówieniu i przy pobraniu', () => {
  it('anulowana ponowna wysyłka: link anulowany ze zdarzeniem, karta źródła pokazuje „anulowane” bez adresu', async () => {
    await wlacz()
    const src = await wyslane()
    const w = await karta(db, ZLECENIA(src)[2])
    expect(w).toMatchObject({ ok: true })
    if (!w.ok || !w.ponowna) throw new Error('brak ponownej wysyłki')
    const nowe = w.ponowna.orderId
    await cancelOrder(db, nowe, { actorId: 'user:u-test' })
    expect((await linki(nowe)).map((l) => [l.status, l.sealedToken])).toEqual([['ANULOWANY', null]])
    expect(await db.orderEvent.count({ where: { orderId: nowe, kind: ZDARZENIE_LINK_ANULOWANY } })).toBe(1)
    const ds = (await daneKarty(db, src, { userId, uprawnienia: WLASCICIEL }, { env: ENV }))!
    expect(ds.linkPlatnosci.ponowne).toEqual([expect.objectContaining({ id: nowe, status: 'ANULOWANE', link: expect.objectContaining({ status: 'ANULOWANY', adres: null }) })])
    expect(await aktywnyLink(db, nowe, ENV)).toBeNull()
  })

  it('zmiana na pobranie anuluje link; powrót na nieopłacone go nie przywraca', async () => {
    await wlacz()
    const id = await zamowienie()
    expect(await calosc(id)).toMatchObject({ ok: true })
    expect(await zmienPlatnosc(db, { orderId: id, kierunek: 'NA_POBRANIE', userId, uprawnienia: WLASCICIEL }, ENV)).toMatchObject({ blad: null, zmiana: true })
    expect((await linki(id)).map((l) => l.status)).toEqual(['ANULOWANY'])
    const ev = await db.orderEvent.findFirstOrThrow({ where: { orderId: id, kind: ZDARZENIE_LINK_ANULOWANY } })
    expect(ev.data).toMatchObject({ powod: 'zmiana na pobranie' })
    expect(await zmienPlatnosc(db, { orderId: id, kierunek: 'NA_NIEOPLACONE', userId, uprawnienia: WLASCICIEL }, ENV)).toMatchObject({ blad: null, zmiana: true })
    expect((await linki(id)).map((l) => l.status)).toEqual(['ANULOWANY'])
    expect(await aktywnyLink(db, id, ENV)).toBeNull()
  })

  it('stary aktywny link przy zamówieniu anulowanym poza rdzeniem: mail go nie dostaje, karta pokazuje bez adresu', async () => {
    await wlacz()
    const id = await zamowienie()
    expect(await calosc(id)).toMatchObject({ ok: true })
    await db.order.update({ where: { id }, data: { status: 'ANULOWANE' } })
    expect(await aktywnyLink(db, id, ENV)).toBeNull()
    const d = await daneDoWiadomosci(db, id, null, { env: ENV })
    expect(d).toMatchObject({ wartosci: { linkPlatnosci: null, kwotaLinku: null, tytulLinku: null } })
  })
})

describe('DROBNE 2 i wygaszanie', () => {
  it('link do maila bez adresu publicznego: błąd, wiersz linku nie powstaje', async () => {
    await wlacz()
    const id = await zamowienie()
    const { APP_PUBLIC_URL: _bez, ...bezAdresu } = ENV
    const w = await linkDoMailaOPlatnosci(db, { orderId: id, tytul: 'Płatność testowa', actorId: 'system:maile' }, bezAdresu, new Date())
    expect(w).toMatchObject({ ok: false, rodzaj: 'BLAD' })
    expect(await db.paymentLink.count()).toBe(0)
  })

  it('błąd jednego linku przy wygaszaniu nie zatrzymuje pozostałych', async () => {
    await wlacz()
    const a = await zamowienie()
    const b = await zamowienie()
    expect(await calosc(a)).toMatchObject({ ok: true })
    expect(await calosc(b)).toMatchObject({ ok: true })
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    let wywolan = 0
    const zAwaria = new Proxy(db, {
      get(t, p) {
        if (p === '$transaction') {
          return (...args: unknown[]) => {
            wywolan++
            if (wywolan === 1) return Promise.reject(new Error('awaria testowa'))
            return (t.$transaction as (...x: unknown[]) => Promise<unknown>)(...args)
          }
        }
        const v = Reflect.get(t, p, t) as unknown
        return typeof v === 'function' ? (v as (...x: unknown[]) => unknown).bind(t) : v
      },
    }) as typeof db
    const poTerminie = new Date(Date.now() + 15 * 86400_000)
    expect(await wygasLinki(zAwaria, poTerminie)).toBe(1)
    expect(wywolan).toBe(2)
    expect(log).toHaveBeenCalledTimes(1)
    expect(String(log.mock.calls[0]?.[0])).not.toContain('awaria testowa')
    expect((await db.paymentLink.findMany({ select: { status: true } })).map((l) => l.status).sort()).toEqual(['AKTYWNY', 'WYGASL'])
    // następny przebieg dokańcza
    expect(await wygasLinki(db, poTerminie)).toBe(1)
  })
})
