// Nadanie w workerze dla modułów z długim sprawdzaniem u przewoźnika (manifest `shipmentCreateInWorker`, dziś GLS
// i Poczta Polska). Żądanie panelu nie woła przewoźnika: rezerwuje przesyłkę, zleca zadanie i czeka na wynik tylko
// chwilę. Kontrakt idempotencji bez zmian: drugie kliknięcie nie robi drugiej przesyłki ani drugiego zadania, wynik
// niejednoznaczny zostaje niejednoznaczny, zmiana danych po kliknięciu = BLAD bez wysyłki. Mechanizm hosta sprawdzany
// na atrapie DPD z manifestem oznaczonym jak GLS; dane fikcyjne, zero połączeń z przewoźnikami.
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PrismaClient } from '@prisma/client'
import type { AdapterDefinition, OrderRecipient } from '@/lib/adaptery/kontrakt'
import { defaultRegistry } from '@/lib/adaptery/domyslne'
import { AdapterRegistry, type CreateInput } from '@/lib/adaptery/rejestr'
import { rekordZOdbiorcy } from '@/lib/klienci/rekord'
import { zapiszRekordKlienta } from '@/lib/klienci/zapis'
import { ingestOrder } from '@/lib/rdzen/zamowienia'
import { wykonajPozycje } from '@/lib/zamowienia/masowo'
import { GLS_ZAPIS_MANIFEST } from '@/lib/adaptery/gls'
import { PP_ZAPIS_MANIFEST } from '@/lib/adaptery/pocztapolska'
import { KOMUNIKAT_NADANIA_W_TLE, nadanieWTle, utworzPrzesylke, widokPrzesylki, wykonajNadanieWTle, ZADANIE_NADANIA, ZMIANA_PRZED_NADANIEM, type DepsNadania } from '@/lib/wysylka/nadanie'
import { ORG_A, testDb, testSystemDb, truncateAll } from './db'
import { DPD_DEMO, DPD_FID, DPD_LOGIN, DPD_PASSWORD, DPD_WAYBILL, dpdAtrapa, NADAWCA_TESTOWY } from './dpd-atrapa'
import { order, product, seedBase, T0 } from './rdzen-fixtures'

const db = testDb()
const sys = testSystemDb()
afterAll(async () => {
  await db.$disconnect()
})

const KLUCZ = 'dpd.services.zapis.v1'
const ODBIORCA: OrderRecipient = {
  dostawa: { imieNazwisko: 'Jan Fikcyjny', firma: null, ulica: 'ul. Atrapowa', numerDomu: '9', numerLokalu: null, kodPocztowy: '60-002', miasto: 'Poznań', kraj: 'PL', telefon: '+48 511 222 333', email: 'jan@example.test' },
  punktOdbioru: null,
  faktura: null,
  problemy: [],
}
const ENV = { EKRANY_PRACA: '1', CUSTOMER_DATA_KEYS: `1:${'3'.repeat(64)}`, CUSTOMER_LOOKUP_KEY: 'c'.repeat(64), DPD_LOGIN, DPD_PASSWORD }
const KONFIG = { baseUrl: DPD_DEMO, payerFid: DPD_FID, zapisWlaczony: true, defaultSideXCm: 40, defaultSideYCm: 30, defaultSideZCm: 20, defaultWeightKg: 1 }
const POTWIERDZONE = ['waga_domyslna', 'gabaryt_podpowiedz']

/** Rejestr domyślny, w którym moduł DPD deklaruje nadanie w workerze (jak GLS i Poczta Polska). */
class RejestrWTle extends AdapterRegistry {
  constructor(
    private readonly baza: AdapterRegistry,
    private readonly klucz: string,
  ) {
    super()
  }
  override get(k: string): AdapterDefinition | undefined {
    const d = this.baza.get(k)
    return d && k === this.klucz ? { ...d, manifest: { ...d.manifest, shipmentCreateInWorker: true } } : d
  }
  override list() {
    return this.baza.list()
  }
  override create(k: string, i: CreateInput) {
    return this.baza.create(k, i)
  }
}

let atrapa: ReturnType<typeof dpdAtrapa>
/** Opóźnienie każdej odpowiedzi atrapy (wolny przewoźnik). */
let zwloka = 0
const wolnyFetch = async (url: string, init?: RequestInit) => {
  if (zwloka) await new Promise((r) => setTimeout(r, zwloka))
  return atrapa.fetchImpl(url, init)
}
const rejestrWTle = new RejestrWTle(defaultRegistry(), KLUCZ)
const deps = (registry: AdapterRegistry = rejestrWTle): DepsNadania => ({ fetch: wolnyFetch, env: ENV, secrets: { env: ENV, envFallback: true }, registry })
const panel = (czekajMs = 0, registry?: AdapterRegistry): DepsNadania => ({ ...deps(registry), interaktywne: true, wTle: { czekajMs, odstepMs: 20 } })
const numery = () => atrapa.calls.filter((c) => c.path.endsWith('/generatePackagesNumbers')).length
const kliknij = (orderId: string, d: DepsNadania = panel()) => utworzPrzesylke(db, { orderId, potwierdzoneOstrzezenia: POTWIERDZONE, userId: 'u-test' }, d)
const zadania = () => db.job.findMany({ where: { kind: ZADANIE_NADANIA }, orderBy: { createdAt: 'asc' } })
/** Worker: wykonanie zadań nadania jak handler (bez pętli kolejki). */
async function worker(): Promise<void> {
  for (const j of await db.job.findMany({ where: { kind: ZADANIE_NADANIA, status: 'PENDING' }, orderBy: { createdAt: 'asc' } })) {
    await db.job.update({ where: { id: j.id }, data: { status: 'DONE' } })
    await wykonajNadanieWTle(db, j.payload, deps())
  }
}

async function firma(c: PrismaClient = db): Promise<void> {
  await c.carrierRule.updateMany({ where: { carrier: 'DPD' }, data: { shippingModule: 'DPD_BEZPOSREDNIO', adapterKey: KLUCZ, config: KONFIG as object } })
  await c.channelConfig.updateMany({ where: { channel: 'WOO', channelAccountId: 'sd' }, data: { statusMode: 'PRACA' } })
  await sys.organization.update({ where: { id: ORG_A }, data: { settings: { nadawca: NADAWCA_TESTOWY } } })
}

async function zamowienie(): Promise<string> {
  const pid = await product(db, `HERB-${Math.random().toString(36).slice(2, 8)}`, 50)
  const r = await ingestOrder(db, order([{ productId: pid, qty: 1, unitPriceGross: 30 }], { deliveryMethod: 'Kurier DPD', paymentState: 'PAID', paymentMethod: 'Przelew' }), { now: T0 })
  await zapiszRekordKlienta(db, r.orderId!, rekordZOdbiorcy(ODBIORCA), { source: 'RECZNE', fetchedAt: T0, env: ENV })
  return r.orderId!
}

beforeEach(async () => {
  await truncateAll(db)
  await seedBase(db)
  atrapa = dpdAtrapa()
  zwloka = 0
  vi.stubEnv('CUSTOMER_DATA_KEYS', ENV.CUSTOMER_DATA_KEYS)
  await firma()
})
afterEach(() => {
  vi.unstubAllEnvs()
})

describe('manifesty: w workerze tylko GLS i Poczta Polska', () => {
  it('flaga w GLS i Poczcie Polskiej, u pozostałych przewoźników brak', () => {
    expect(GLS_ZAPIS_MANIFEST.shipmentCreateInWorker).toBe(true)
    expect(PP_ZAPIS_MANIFEST.shipmentCreateInWorker).toBe(true)
    const r = defaultRegistry()
    const inne = r.list().filter((m) => m.capabilities.includes('shipment.create') && m.adapterKey !== GLS_ZAPIS_MANIFEST.adapterKey && m.adapterKey !== PP_ZAPIS_MANIFEST.adapterKey)
    expect(inne.length).toBeGreaterThan(3)
    for (const m of inne) expect(nadanieWTle(m.adapterKey, r), m.adapterKey).toBe(false)
  })
})

describe('żądanie panelu nie czeka na przewoźnika', () => {
  it('pomiar: bez flagi żądanie trwa tyle co przewoźnik; z flagą wraca od razu, przewoźnik nie wołany w żądaniu', async () => {
    zwloka = 400
    const id = await zamowienie()
    const t0 = Date.now()
    const w = await kliknij(id)
    const czas = Date.now() - t0
    expect(w).toMatchObject({ wynik: 'W_TOKU', wTle: true })
    expect(atrapa.calls).toEqual([])
    expect(czas).toBeLessThan(400)
    const s = await db.shipment.findFirstOrThrow({ where: { orderId: id } })
    expect(s).toMatchObject({ state: 'TWORZENIE', attempt: 1 })
    const [j, ...reszta] = await zadania()
    expect(reszta).toEqual([])
    expect(j).toMatchObject({ status: 'PENDING', maxAttempts: 1, payload: { shipmentId: s.id, orderId: id, ponowienie: false, userId: 'u-test' } })
    // w zadaniu nie ma danych klienta (odbiorcę worker czyta sam)
    expect(JSON.stringify(j!.payload)).not.toMatch(/Fikcyjny|Atrapowa|511 222/)
    expect(await widokPrzesylki(db, id, new Date(), rejestrWTle)).toMatchObject({ stan: 'TWORZENIE', wToku: true, doSprawdzenia: false })

    // ten sam przewoźnik bez flagi: żądanie trwa co najmniej tyle, co odpowiedzi przewoźnika (2 × 400 ms)
    const id2 = await zamowienie()
    const t1 = Date.now()
    expect((await kliknij(id2, panel(0, defaultRegistry()))).wynik).toBe('UTWORZONA')
    expect(Date.now() - t1).toBeGreaterThanOrEqual(800)
    expect(await db.job.count({ where: { kind: ZADANIE_NADANIA } })).toBe(1)
  })

  it('worker kończy: UTWORZONA, jedno żądanie do przewoźnika; zadanie wykonane drugi raz nic nie wysyła', async () => {
    const id = await zamowienie()
    await kliknij(id)
    await worker()
    const s = await db.shipment.findFirstOrThrow({ where: { orderId: id } })
    expect(s).toMatchObject({ state: 'UTWORZONA', trackingNumber: DPD_WAYBILL, requestedBy: 'u-test' })
    expect(numery()).toBe(1)
    await wykonajNadanieWTle(db, (await zadania())[0]!.payload, deps())
    expect(numery()).toBe(1)
    expect(await widokPrzesylki(db, id, new Date(), rejestrWTle)).toMatchObject({ stan: 'UTWORZONA', wToku: false })
    expect((await kliknij(id)).wynik).toBe('UTWORZONA')
    expect(await db.job.count({ where: { kind: ZADANIE_NADANIA } })).toBe(1)
  })

  it('szybki worker w czasie czekania: żądanie dostaje UTWORZONA jak dotąd', async () => {
    const id = await zamowienie()
    const [w] = await Promise.all([
      kliknij(id, panel(5_000)),
      (async () => {
        while (!(await db.job.count({ where: { kind: ZADANIE_NADANIA } }))) await new Promise((r) => setTimeout(r, 10))
        await worker()
      })(),
    ])
    expect(w).toMatchObject({ wynik: 'UTWORZONA', istniala: false })
    expect(numery()).toBe(1)
  })

  it('akcja masowa od razu: pozycja z modułem w workerze wraca bez czekania, z komunikatem „w tle”', async () => {
    zwloka = 400
    const id = await zamowienie()
    const t0 = Date.now()
    const w = await wykonajPozycje(db, 'PRZESYLKI', {}, id, { id: 'u-test', uprawnienia: new Set(['pakowanie.stanowisko']) }, panel(0))
    expect(Date.now() - t0).toBeLessThan(400)
    expect(w).toMatchObject({ ok: true, komunikat: expect.stringMatching(/w tle/) })
    expect(atrapa.calls).toEqual([])
    expect(await db.job.count({ where: { kind: ZADANIE_NADANIA } })).toBe(1)
  })
})

describe('idempotencja bez zmian', () => {
  it('przewoźnik odpowiada wolno, człowiek klika drugi raz: W_TOKU, bez drugiego zadania i drugiej przesyłki', async () => {
    zwloka = 200
    const id = await zamowienie()
    await kliknij(id)
    const w = worker()
    await new Promise((r) => setTimeout(r, 50))
    expect(await kliknij(id)).toMatchObject({ wynik: 'W_TOKU' })
    await w
    expect(await kliknij(id)).toMatchObject({ wynik: 'UTWORZONA', istniala: true })
    expect(numery()).toBe(1)
    expect(await db.job.count({ where: { kind: ZADANIE_NADANIA } })).toBe(1)
    expect(await db.shipment.count({ where: { orderId: id } })).toBe(1)
  })

  it('zgubiona odpowiedź i błąd odszukania: zostaje NIEJEDNOZNACZNA, drugie kliknięcie nic nie wysyła i nie zleca', async () => {
    const id = await zamowienie()
    atrapa = dpdAtrapa([{ error: new TypeError('fetch failed') }, { status: 503, body: '{}' }, { status: 503, body: '{}' }, { status: 503, body: '{}' }])
    await kliknij(id)
    await worker()
    const s = await db.shipment.findFirstOrThrow({ where: { orderId: id } })
    expect(s.state).toBe('NIEJEDNOZNACZNA')
    expect(await db.alert.count({ where: { kind: 'PRZESYLKA_NIEJEDNOZNACZNA', closedAt: null } })).toBe(1)
    const przed = atrapa.calls.length
    expect((await kliknij(id)).wynik).toBe('NIEJEDNOZNACZNA')
    expect(atrapa.calls.length).toBe(przed)
    expect(numery()).toBe(1)
    expect(await db.job.count({ where: { kind: ZADANIE_NADANIA } })).toBe(1)
  })

  it('odmowa przewoźnika = BLAD; ponowienie zleca zadanie z `ponowienie` i tą samą referencją', async () => {
    const id = await zamowienie()
    atrapa = dpdAtrapa([{ status: 400, body: '{}' }])
    await kliknij(id)
    await worker()
    const s1 = await db.shipment.findFirstOrThrow({ where: { orderId: id } })
    expect(s1).toMatchObject({ state: 'BLAD', attempt: 1 })
    atrapa = dpdAtrapa()
    expect(await kliknij(id)).toMatchObject({ wynik: 'W_TOKU', wTle: true })
    const z = await zadania()
    expect(z).toHaveLength(2)
    expect(z[1]!.payload).toMatchObject({ shipmentId: s1.id, ponowienie: true })
    await worker()
    const s2 = await db.shipment.findFirstOrThrow({ where: { orderId: id } })
    expect(s2).toMatchObject({ id: s1.id, reference: s1.reference, attempt: 2, state: 'UTWORZONA' })
    expect(atrapa.calls[0]!.body).toMatchObject({ packages: [{ reference: s1.reference }] })
  })

  it('rezerwacja rozstrzygnięta przed workerem (np. „Sprawdź”): worker nic nie wysyła i nic nie tworzy', async () => {
    const id = await zamowienie()
    await kliknij(id)
    const s = await db.shipment.findFirstOrThrow({ where: { orderId: id } })
    await db.shipment.update({ where: { id: s.id }, data: { state: 'BLAD', lastError: 'nie powstała' } })
    await worker()
    expect(atrapa.calls).toEqual([])
    expect(await db.shipment.findMany({ where: { orderId: id } })).toMatchObject([{ id: s.id, state: 'BLAD', lastError: 'nie powstała' }])
  })

  it('dane przesyłki inne niż przy kliknięciu: BLAD z powodem, bez wysyłki; następne kliknięcie zleca od nowa', async () => {
    const id = await zamowienie()
    await kliknij(id)
    const s = await db.shipment.findFirstOrThrow({ where: { orderId: id } })
    await db.shipment.update({ where: { id: s.id }, data: { weightKg: 7.5 } })
    await worker()
    expect(atrapa.calls).toEqual([])
    expect(await db.shipment.findUniqueOrThrow({ where: { id: s.id } })).toMatchObject({ state: 'BLAD', lastError: ZMIANA_PRZED_NADANIEM })
    expect(await kliknij(id)).toMatchObject({ wynik: 'W_TOKU', wTle: true })
    await worker()
    expect(await db.shipment.findUniqueOrThrow({ where: { id: s.id } })).toMatchObject({ state: 'UTWORZONA' })
    expect(numery()).toBe(1)
  })

  it('zawieszona rezerwacja (worker nie ruszył przed progiem): „Sprawdź u przewoźnika” zamiast „tworzę”', async () => {
    const id = await zamowienie()
    await kliknij(id)
    const s = await db.shipment.findFirstOrThrow({ where: { orderId: id } })
    const pozniej = new Date(s.updatedAt.getTime() + 2 * 60 * 60_000)
    expect(await widokPrzesylki(db, id, pozniej, rejestrWTle)).toMatchObject({ stan: 'TWORZENIE', wToku: false, doSprawdzenia: true })
    expect(KOMUNIKAT_NADANIA_W_TLE).toMatch(/pojawi się na karcie/)
  })
})

it('pozostali przewoźnicy bez zmiany: żądanie panelu nadaje od razu, bez zadania', async () => {
  const id = await zamowienie()
  expect(await kliknij(id, panel(0, defaultRegistry()))).toMatchObject({ wynik: 'UTWORZONA' })
  expect(await db.job.count({ where: { kind: ZADANIE_NADANIA } })).toBe(0)
})
