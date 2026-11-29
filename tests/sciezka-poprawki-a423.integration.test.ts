// poprawki po przeglądzie: blokady przy spakowaniu, alert zamykany według stanu zamówienia
// kontynuacja przez przebieg workera i trwały cel, znaczenie opcji SPAKOWANE, historia bez wpisu
// w zwykłym toku. Baza testowa, atrapa DPDServices, dane wyłącznie fikcyjne.
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { OrderRecipient } from '@/lib/adaptery/kontrakt'
import { rekordZOdbiorcy } from '@/lib/klienci/rekord'
import { zapiszRekordKlienta } from '@/lib/klienci/zapis'
import { kluczBlokadyPakowania } from '@/lib/rdzen/okno-pakowania'
import { startPicking } from '@/lib/rdzen/przejscia'
import { issueInvoice, packOrder } from '@/lib/rdzen/rozchod'
import { celSciezkiZFlag, przeprowadzZamowienie, SCIEZKA_ZATRZYMANA } from '@/lib/rdzen/sciezka'
import { advisoryLock, DEFAULT_WAREHOUSE } from '@/lib/rdzen/stan'
import { ingestOrder } from '@/lib/rdzen/zamowienia'
import { doWyslaniaPoFakturze } from '@/lib/worker/zadania'
import { utworzPrzesylke, type DepsNadania } from '@/lib/wysylka/nadanie'
import { kontynuujSciezki, zapiszPoEtykiecie, type ProceduraPoEtykiecie } from '@/lib/wysylka/po-etykiecie'
import { ORG_A, testDb, testSystemDb, truncateAll } from './db'
import { DPD_DEMO, DPD_FID, DPD_LOGIN, DPD_PASSWORD, dpdAtrapa, NADAWCA_TESTOWY } from './dpd-atrapa'
import { FakeWfirma, order, product, seedBase } from './rdzen-fixtures'

const db = testDb()
const sys = testSystemDb()
afterAll(() => db.$disconnect())

const ODBIORCA: OrderRecipient = {
  dostawa: { imieNazwisko: 'Ewa Fikcyjna', firma: null, ulica: 'ul. Testowa', numerDomu: '3', numerLokalu: null, kodPocztowy: '60-001', miasto: 'Poznań', kraj: 'PL', telefon: '+48 500 100 200', email: 'ewa@example.test' },
  punktOdbioru: null,
  faktura: null,
  problemy: [],
}
const ENV = { EKRANY_PRACA: '1', CUSTOMER_DATA_KEYS: `1:${'3'.repeat(64)}`, CUSTOMER_LOOKUP_KEY: 'c'.repeat(64), DPD_LOGIN, DPD_PASSWORD }
const KONFIG = { baseUrl: DPD_DEMO, payerFid: DPD_FID, zapisWlaczony: true, defaultSideXCm: 40, defaultSideYCm: 30, defaultSideZCm: 20, defaultWeightKg: 1 }
const POTWIERDZONE = ['waga_domyslna', 'gabaryt_podpowiedz']

let atrapa: ReturnType<typeof dpdAtrapa>
const deps = (): DepsNadania => ({ fetch: atrapa.fetchImpl, env: ENV, secrets: { env: ENV, envFallback: true } })

async function firma(p: ProceduraPoEtykiecie | null, o: { magazynKompletora?: boolean } = {}): Promise<void> {
  await db.carrierRule.updateMany({ where: { carrier: 'DPD' }, data: { shippingModule: 'DPD_BEZPOSREDNIO', adapterKey: 'dpd.services.zapis.v1', config: KONFIG as object } })
  await db.channelConfig.updateMany({ where: { channel: 'WOO', channelAccountId: 'sd' }, data: { statusMode: 'PRACA' } })
  await sys.organization.update({ where: { id: ORG_A }, data: { settings: { nadawca: NADAWCA_TESTOWY } } })
  if (o.magazynKompletora) await db.warehouse.updateMany({ where: { id: DEFAULT_WAREHOUSE }, data: { stockSource: 'KOMPLETOR' } })
  if (p) await zapiszPoEtykiecie(db, p, 'u-szef')
}

async function wZbieraniu(o: { brak?: boolean } = {}): Promise<{ id: string; pid: string }> {
  const pid = await product(db, `HERB-${Math.random().toString(36).slice(2, 8)}`, 50)
  const lines = [{ productId: pid, qty: 2, unitPriceGross: 30 }]
  if (o.brak) lines.push({ productId: await product(db, `BRAK-${Math.random().toString(36).slice(2, 8)}`, 0), qty: 1, unitPriceGross: 10 })
  const r = await ingestOrder(db, order(lines, { deliveryMethod: 'Kurier DPD', paymentState: 'PAID', paymentMethod: 'Przelew' }), { now: new Date() })
  await zapiszRekordKlienta(db, r.orderId!, rekordZOdbiorcy(ODBIORCA), { source: 'RECZNE', fetchedAt: new Date(), env: ENV })
  await startPicking(db, r.orderId!, { actorId: 'user:zbieracz' })
  return { id: r.orderId!, pid }
}

const utworz = (orderId: string) => utworzPrzesylke(db, { orderId, potwierdzoneOstrzezenia: POTWIERDZONE, userId: 'u-biuro' }, deps())
const stan = async (id: string) => (await db.order.findUniqueOrThrow({ where: { id }, select: { status: true } })).status
const cel = async (id: string) => celSciezkiZFlag((await db.order.findUniqueOrThrow({ where: { id }, select: { flags: true } })).flags)
const zdarzenia = async (id: string, kind: string) => db.orderEvent.count({ where: { orderId: id, kind } })
const otwarte = async (id: string) => db.alert.count({ where: { kind: SCIEZKA_ZATRZYMANA, ref: id, closedAt: null } })
const zaChwile = (min: number) => new Date(Date.now() + min * 60_000)
const kontynuuj = (min = 3) => kontynuujSciezki(db, { env: ENV, now: zaChwile(min), odroczone: new Map() })

/** Trzyma blokadę pakowania (jak stanowisko) i w niej robi `w`, aż test zwolni; zwraca zwalniacz po wzięciu blokady. */
async function trzymajBlokadePakowania(orderId: string, w: (tx: Parameters<Parameters<typeof db.$transaction>[0]>[0]) => Promise<unknown>) {
  let zwolnij!: () => void
  const czekaj = new Promise<void>((r) => (zwolnij = r))
  let wzieta!: () => void
  const jest = new Promise<void>((r) => (wzieta = r))
  const tx = db.$transaction(
    async (t) => {
      await advisoryLock(t, kluczBlokadyPakowania(ORG_A, orderId))
      await w(t)
      wzieta()
      await czekaj
    },
    { timeout: 20_000, maxWait: 20_000 },
  )
  await jest
  return { zwolnij, koniec: tx }
}

beforeEach(async () => {
  await truncateAll(db)
  await seedBase(db)
  atrapa = dpdAtrapa()
  vi.stubEnv('CUSTOMER_DATA_KEYS', ENV.CUSTOMER_DATA_KEYS)
})
afterEach(() => vi.unstubAllEnvs())

describe('spakowanie pod blokadą pakowania i zamówienia', () => {
  it('okno stanowiska otwarte w trakcie: ścieżka czeka na blokadę i widzi okno (CZEKA), bez spakowania', async () => {
    await firma(null)
    const { id } = await wZbieraniu()
    const b = await trzymajBlokadePakowania(id, (t) => t.packDrill.create({ data: { orderId: id, actorId: 'u-pakowacz', startedAt: new Date() } }))
    const sciezka = przeprowadzZamowienie(db, { orderId: id, cel: 'SPAKOWANE', actorId: 'user:a', zrodlo: 'RECZNIE' })
    await new Promise((r) => setTimeout(r, 300))
    b.zwolnij()
    await b.koniec
    const w = await sciezka
    expect(w.zatrzymanie).toMatchObject({ rodzaj: 'CZEKA', kod: 'OKNO_STANOWISKA' })
    expect(await stan(id)).toBe('ZBIERANIE')
    expect(await zdarzenia(id, 'SPAKOWANE')).toBe(0)
  })

  it('brak zgłoszony w trakcie: ścieżka zatrzymuje się z kodem BRAKI, brak zostaje otwarty (bez zwrotu ani mniejszego pobrania)', async () => {
    await firma(null)
    const { id, pid } = await wZbieraniu()
    const linia = await db.orderLine.findFirstOrThrow({ where: { orderId: id }, select: { id: true } })
    const b = await trzymajBlokadePakowania(id, (t) => t.shortage.create({ data: { orderId: id, orderLineId: linia.id, productId: pid, qtyBase: 1 } }))
    const sciezka = przeprowadzZamowienie(db, { orderId: id, cel: 'SPAKOWANE', actorId: 'user:a', zrodlo: 'RECZNIE' })
    await new Promise((r) => setTimeout(r, 300))
    b.zwolnij()
    await b.koniec
    const w = await sciezka
    expect(w.zatrzymanie).toMatchObject({ rodzaj: 'ODMOWA', kod: 'BRAKI' })
    expect(await stan(id)).toBe('ZBIERANIE')
    expect(await db.shortage.count({ where: { orderId: id, state: 'OPEN' } })).toBe(1)
    expect(await db.shortage.count({ where: { orderId: id, state: { in: ['REFUND_PENDING', 'COD_REDUCED'] } } })).toBe(0)
  })
})

describe('alert zamyka stan zamówienia', () => {
  it('odmowa na brakach → „Spakuj” z karty (packOrder) zamyka alert; kolejne zatrzymanie po zamknięciu daje nowy alert', async () => {
    await firma('DO_WYSLANIA')
    const { id } = await wZbieraniu({ brak: true })
    await utworz(id)
    expect(await otwarte(id)).toBe(1)
    const a = await db.alert.findFirstOrThrow({ where: { kind: SCIEZKA_ZATRZYMANA, ref: id } })
    expect(a.message).toMatch(/w statusie „Zbieranie”/) // nazwa statusu, nie enum
    expect(a.message).toMatch(/kartę zamówienia/) // droga dostępna dla magazynu
    await packOrder(db, id, { actorId: 'user:u-biuro' })
    expect(await otwarte(id)).toBe(0)
    // zamknięty alert nie blokuje nowego dla tej samej sprawy (nowe zamówienie w tym samym stanie)
    const { id: id2 } = await wZbieraniu()
    await db.order.update({ where: { id: id2 }, data: { status: 'DO_WYJASNIENIA' } })
    await przeprowadzZamowienie(db, { orderId: id2, cel: 'SPAKOWANE', actorId: 'user:x', zrodlo: 'RECZNIE' })
    await db.alert.updateMany({ where: { ref: id2 }, data: { closedAt: new Date() } })
    await przeprowadzZamowienie(db, { orderId: id2, cel: 'SPAKOWANE', actorId: 'user:x', zrodlo: 'RECZNIE' })
    expect(await otwarte(id2)).toBe(1)
    expect(await db.alert.count({ where: { kind: SCIEZKA_ZATRZYMANA, ref: id2 } })).toBe(2)
  })

  it('błąd faktury przy wydaniu: alert zostaje po spakowaniu, zamyka go przejście workera do „Do wysłania”', async () => {
    await firma(null)
    const { id } = await wZbieraniu()
    await packOrder(db, id, { actorId: 'user:pakowacz' })
    const o = await db.order.findUniqueOrThrow({ where: { id }, select: { flags: true } })
    await db.order.update({ where: { id }, data: { flags: { ...(o.flags as object), fakturaBlad: true } } })
    const w = await przeprowadzZamowienie(db, { orderId: id, cel: 'DO_WYSLANIA', actorId: 'user:x', zrodlo: 'RECZNIE' })
    expect(w.zatrzymanie).toMatchObject({ rodzaj: 'ODMOWA', kod: 'BLAD_FAKTURY', krok: 'WYDANIE' })
    expect(await otwarte(id)).toBe(1)
    expect(await cel(id)).toBeNull() // odmowa zdejmuje cel: worker jej nie ponawia
    await db.order.update({ where: { id }, data: { flags: { ...(o.flags as object), fakturaBlad: false } } })
    expect(await issueInvoice(db, id, new FakeWfirma())).toBe('WYSTAWIONA')
    await db.shipment.create({ data: { orderId: id, packageNo: 1, carrier: 'DPD', adapterKey: 'dpd.services.zapis.v1', reference: `T-${id}`, state: 'UTWORZONA', trackingNumber: 'TEST123' } as never })
    expect(await doWyslaniaPoFakturze(db, new Date(), { odrzucone: new Map() })).toBe(1)
    expect(await stan(id)).toBe('DO_WYSLANIA')
    expect(await otwarte(id)).toBe(0)
  })
})

describe('kontynuacja w workerze i trwały cel', () => {
  it('hak nie zadziałał (procedura włączona po etykiecie albo awaria procesu): przebieg workera domyka do „Do wysłania”', async () => {
    await firma(null, { magazynKompletora: true })
    const { id } = await wZbieraniu()
    await utworz(id)
    expect(await stan(id)).toBe('ZBIERANIE')
    // etykieta sprzed chwili wchodzi do liczby do potwierdzenia przy włączeniu
    expect(await zapiszPoEtykiecie(db, 'DO_WYSLANIA', 'u-szef')).toEqual({ potwierdz: 1 })
    expect(await zapiszPoEtykiecie(db, 'DO_WYSLANIA', 'u-szef', { potwierdzonaLiczba: 1 })).toEqual({ procedura: 'DO_WYSLANIA' })
    // przesyłka młodsza niż 2 minuty: jeszcze hak, nie worker
    expect((await kontynuujSciezki(db, { env: ENV, odroczone: new Map() })).przeprowadzone).toBe(0)
    expect(await kontynuuj()).toMatchObject({ przeprowadzone: 1, bledy: 0 })
    expect(await stan(id)).toBe('DO_WYSLANIA')
    expect(await zdarzenia(id, 'SPAKOWANE')).toBe(1)
  })

  it('CZEKA na stanowisko, okno porzucone bez wyniku (po 30 min): worker pakuje, czeka na fakturę i kończy w „Do wysłania”; cel zdjęty, bez wpisów zatrzymania', async () => {
    await firma('DO_WYSLANIA')
    const { id } = await wZbieraniu()
    const okno = await db.packDrill.create({ data: { orderId: id, actorId: 'u-pakowacz', startedAt: new Date() } })
    expect(await utworz(id)).toMatchObject({ info: expect.stringMatching(/stanowisku pakowania/) })
    expect(await cel(id)).toMatchObject({ cel: 'DO_WYSLANIA', zlecil: 'user:u-biuro', zrodlo: 'ETYKIETA' })
    await db.packDrill.update({ where: { id: okno.id }, data: { startedAt: new Date(Date.now() - 31 * 60_000) } })
    expect(await kontynuuj()).toMatchObject({ czeka: 1 })
    expect(await stan(id)).toBe('SPAKOWANE')
    expect(await cel(id)).toMatchObject({ cel: 'DO_WYSLANIA', zlecil: 'user:u-biuro' }) // pierwszy zlecający zostaje
    expect(await issueInvoice(db, id, new FakeWfirma())).toBe('WYSTAWIONA')
    expect(await kontynuuj(4)).toMatchObject({ przeprowadzone: 1 })
    expect(await stan(id)).toBe('DO_WYSLANIA')
    expect(await cel(id)).toBeNull()
    expect(await zdarzenia(id, SCIEZKA_ZATRZYMANA)).toBe(0)
  })

  it('ODMOWA nie jest ponawiana: braki zostają dla człowieka, bez kolejnych wpisów i alertów', async () => {
    await firma('DO_WYSLANIA')
    const { id } = await wZbieraniu({ brak: true })
    await utworz(id)
    expect(await zdarzenia(id, SCIEZKA_ZATRZYMANA)).toBe(1)
    expect(await kontynuuj()).toMatchObject({ przeprowadzone: 0, odmowy: 0 })
    expect(await zdarzenia(id, SCIEZKA_ZATRZYMANA)).toBe(1)
    expect(await stan(id)).toBe('ZBIERANIE')
  })

  it('bez przesyłki: cel zapisany przy CZEKA na fakturę, worker kończy po fakturze', async () => {
    await firma(null)
    const { id } = await wZbieraniu()
    const w = await przeprowadzZamowienie(db, { orderId: id, cel: 'DO_WYSLANIA', actorId: 'user:kierownik', zrodlo: 'RECZNIE' })
    expect(w).toMatchObject({ status: 'SPAKOWANE', zatrzymanie: { rodzaj: 'CZEKA', kod: 'FAKTURA_W_DRODZE' } })
    expect(await cel(id)).toMatchObject({ cel: 'DO_WYSLANIA', zlecil: 'user:kierownik', zrodlo: 'RECZNIE' })
    expect(await kontynuuj()).toMatchObject({ czeka: 1 })
    expect(await issueInvoice(db, id, new FakeWfirma())).toBe('WYSTAWIONA')
    expect(await kontynuuj()).toMatchObject({ przeprowadzone: 1 })
    expect(await stan(id)).toBe('DO_WYSLANIA')
    expect(await cel(id)).toBeNull()
  })
})

describe('SPAKOWANE = domknij pakowanie, dalej jak dotąd', () => {
  it('firma bez faktur (magazyn Kompletora): etykieta na zamówieniu już spakowanym daje dawne „Do wysłania”; na niespakowanym tylko pakuje', async () => {
    await firma('SPAKOWANE', { magazynKompletora: true })
    const a = await wZbieraniu()
    await packOrder(db, a.id, { actorId: 'user:pakowacz' })
    await utworz(a.id)
    expect(await stan(a.id)).toBe('DO_WYSLANIA')
    const b = await wZbieraniu()
    await utworz(b.id)
    expect(await stan(b.id)).toBe('SPAKOWANE')
    expect(await cel(b.id)).toBeNull()
  })

  it('firma z fakturami (lustro wFirmy): etykieta pakuje, po fakturze zamówienie przechodzi do „Do wysłania” jak dotąd', async () => {
    await firma('SPAKOWANE')
    const { id } = await wZbieraniu()
    expect(await utworz(id)).toMatchObject({ info: null })
    expect(await stan(id)).toBe('SPAKOWANE')
    expect(await issueInvoice(db, id, new FakeWfirma())).toBe('WYSTAWIONA')
    expect(await doWyslaniaPoFakturze(db, new Date(), { odrzucone: new Map() })).toBe(1)
    expect(await stan(id)).toBe('DO_WYSLANIA')
  })
})

describe('zwykły tok bez wpisu zatrzymania', () => {
  it('stanowisko pakuje, potem etykieta, faktura w drodze: komunikat dla osoby, bez zdarzenia i bez alertu', async () => {
    await firma('DO_WYSLANIA')
    const { id } = await wZbieraniu()
    await packOrder(db, id, { actorId: 'user:pakowacz' })
    expect(await utworz(id)).toMatchObject({ info: expect.stringMatching(/Czeka na fakturę/) })
    expect(await zdarzenia(id, SCIEZKA_ZATRZYMANA)).toBe(0)
    expect(await db.alert.count({ where: { kind: SCIEZKA_ZATRZYMANA } })).toBe(0)
  })
})
