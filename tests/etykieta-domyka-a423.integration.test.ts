// procedura firmy „Po utworzeniu etykiety” i wspólna funkcja ścieżki (`przeprowadzZamowienie`) na bazie
// testowej i atrapie DPDServices. Przypadek ze zgłoszenia: etykieta utworzona z karty w „Zbieraniu” (status stał,
// rezerwacje aktywne, faktury brak). Trzy wartości ustawienia, faktura i rozchód tą samą drogą co pakowanie,
// idempotencja i wyścig, zatrzymania z powodem (braki, stanowisko), lista „do domknięcia”. Dane wyłącznie fikcyjne.
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { OrderRecipient } from '@/lib/adaptery/kontrakt'
import { rekordZOdbiorcy } from '@/lib/klienci/rekord'
import { zapiszRekordKlienta } from '@/lib/klienci/zapis'
import { startPicking } from '@/lib/rdzen/przejscia'
import { issueInvoice } from '@/lib/rdzen/rozchod'
import { przeprowadzZamowienie, SCIEZKA_ZATRZYMANA } from '@/lib/rdzen/sciezka'
import { DEFAULT_WAREHOUSE } from '@/lib/rdzen/stan'
import { ingestOrder } from '@/lib/rdzen/zamowienia'
import { doWyslaniaPoFakturze } from '@/lib/worker/zadania'
import { utworzPrzesylke, type DepsNadania } from '@/lib/wysylka/nadanie'
import { doDomkniecia, domknijPoEtykiecie, poUtworzeniuEtykiety, proceduraPoEtykiecie, zapiszPoEtykiecie, type ProceduraPoEtykiecie } from '@/lib/wysylka/po-etykiecie'
import { ORG_A, testDb, testSystemDb, truncateAll } from './db'
import { DPD_DEMO, DPD_FID, DPD_LOGIN, DPD_PASSWORD, dpdAtrapa, NADAWCA_TESTOWY } from './dpd-atrapa'
import { FakeWfirma, order, product, seedBase, stockOf, T0 } from './rdzen-fixtures'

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

/** Firma: DPD bezpośrednio z zapisem, konto WOO/sd w PRACA, procedura po etykiecie. */
async function firma(p: ProceduraPoEtykiecie | null, o: { magazynKompletora?: boolean } = {}): Promise<void> {
  await db.carrierRule.updateMany({ where: { carrier: 'DPD' }, data: { shippingModule: 'DPD_BEZPOSREDNIO', adapterKey: 'dpd.services.zapis.v1', config: KONFIG as object } })
  await db.channelConfig.updateMany({ where: { channel: 'WOO', channelAccountId: 'sd' }, data: { statusMode: 'PRACA' } })
  await sys.organization.update({ where: { id: ORG_A }, data: { settings: { nadawca: NADAWCA_TESTOWY } } })
  if (o.magazynKompletora) await db.warehouse.updateMany({ where: { id: DEFAULT_WAREHOUSE }, data: { stockSource: 'KOMPLETOR' } })
  if (p) await zapiszPoEtykiecie(db, p, 'u-szef')
}

/** Zamówienie opłacone, kurier DPD, w „Zbieraniu”. `brak` = druga pozycja bez towaru (brak OPEN). */
async function wZbieraniu(o: { brak?: boolean } = {}): Promise<{ id: string; pid: string }> {
  const pid = await product(db, `HERB-${Math.random().toString(36).slice(2, 8)}`, 50)
  const lines = [{ productId: pid, qty: 2, unitPriceGross: 30 }]
  if (o.brak) lines.push({ productId: await product(db, `BRAK-${Math.random().toString(36).slice(2, 8)}`, 0), qty: 1, unitPriceGross: 10 })
  const r = await ingestOrder(db, order(lines, { deliveryMethod: 'Kurier DPD', paymentState: 'PAID', paymentMethod: 'Przelew' }), { now: T0 })
  await zapiszRekordKlienta(db, r.orderId!, rekordZOdbiorcy(ODBIORCA), { source: 'RECZNE', fetchedAt: T0, env: ENV })
  await startPicking(db, r.orderId!, { actorId: 'user:zbieracz' })
  return { id: r.orderId!, pid }
}

const utworz = (orderId: string) => utworzPrzesylke(db, { orderId, potwierdzoneOstrzezenia: POTWIERDZONE, userId: 'u-biuro' }, deps())
const stan = async (id: string) => db.order.findUniqueOrThrow({ where: { id }, select: { status: true } })
const rezerwacje = async (id: string, state: 'ACTIVE' | 'CONSUMED') => db.reservation.count({ where: { orderId: id, state } })
const zdarzenia = async (id: string, kind: string) => db.orderEvent.count({ where: { orderId: id, kind } })

beforeEach(async () => {
  await truncateAll(db)
  await seedBase(db)
  atrapa = dpdAtrapa()
  vi.stubEnv('CUSTOMER_DATA_KEYS', ENV.CUSTOMER_DATA_KEYS)
})
afterEach(() => vi.unstubAllEnvs())

describe('ustawienie firmy', () => {
  it('bez zapisu = NIC; zapis zmienia tylko swoje pole i zostawia ślad w AuditLog (raz na zmianę)', async () => {
    await firma(null)
    expect(await proceduraPoEtykiecie(db)).toBe('NIC')
    await zapiszPoEtykiecie(db, 'DO_WYSLANIA', 'u-szef')
    await zapiszPoEtykiecie(db, 'DO_WYSLANIA', 'u-szef')
    expect(await proceduraPoEtykiecie(db)).toBe('DO_WYSLANIA')
    const org = await sys.organization.findUniqueOrThrow({ where: { id: ORG_A }, select: { settings: true } })
    expect(org.settings).toMatchObject({ nadawca: NADAWCA_TESTOWY, procedury: { poEtykiecie: 'DO_WYSLANIA' } })
    const slady = await db.auditLog.findMany({ where: { entity: 'Organization.procedury' } })
    expect(slady).toHaveLength(1)
    expect(slady[0]).toMatchObject({ actorId: 'u-szef', before: { poEtykiecie: 'NIC' }, after: { poEtykiecie: 'DO_WYSLANIA' } })
  })
})

describe('etykieta z karty w „Zbieraniu” (przypadek ze zgłoszenia)', () => {
  it('NIC (domyślnie, firmy sprzed zmiany): jak dotąd, status stoi, rezerwacje aktywne, zamówienie na liście „do domknięcia”', async () => {
    await firma(null)
    const { id } = await wZbieraniu()
    expect(await utworz(id)).toMatchObject({ wynik: 'UTWORZONA' })
    expect((await stan(id)).status).toBe('ZBIERANIE')
    expect(await rezerwacje(id, 'ACTIVE')).toBe(1)
    expect(await zdarzenia(id, SCIEZKA_ZATRZYMANA)).toBe(0)
    const lista = await doDomkniecia(db)
    expect(lista.razem).toBe(1)
    expect(lista.lista[0]).toMatchObject({ id, status: 'ZBIERANIE' })
    // „Domknij” z listy kontrolnej przy procedurze NIC: do „Spakowane”
    expect(await domknijPoEtykiecie(db, id, 'u-biuro', ENV)).toEqual({ blad: null, info: null })
    expect((await stan(id)).status).toBe('SPAKOWANE')
    expect((await doDomkniecia(db)).razem).toBe(0)
  })

  it('SPAKOWANE: etykieta pakuje (packOrder), faktura i rozchód tą samą drogą, status zostaje „Spakowane”', async () => {
    await firma('SPAKOWANE')
    const { id } = await wZbieraniu()
    const w = await utworz(id)
    expect(w).toMatchObject({ wynik: 'UTWORZONA' })
    expect((await stan(id)).status).toBe('SPAKOWANE')
    expect(await zdarzenia(id, 'SPAKOWANE')).toBe(1)
    expect(await db.orderEvent.findFirst({ where: { orderId: id, kind: 'SPAKOWANE' }, select: { actorId: true } })).toEqual({ actorId: 'user:u-biuro' })
    // faktura z kolejki faktur rdzenia (ta sama, która działa po pakowaniu na stanowisku): rozchód rezerwacji
    expect(await issueInvoice(db, id, new FakeWfirma())).toBe('WYSTAWIONA')
    expect(await rezerwacje(id, 'CONSUMED')).toBe(1)
    expect(await db.invoiceAttempt.count({ where: { orderId: id, state: 'ISSUED' } })).toBe(1)
    // procedura SPAKOWANE nie przesuwa dalej przy etykiecie
    expect((await stan(id)).status).toBe('SPAKOWANE')
  })

  it('DO_WYSLANIA, magazyn lustro wFirmy: spakowane od razu, „Do wysłania” czeka na fakturę i przechodzi samo po niej', async () => {
    await firma('DO_WYSLANIA')
    const { id } = await wZbieraniu()
    const w = await utworz(id)
    expect(w).toMatchObject({ wynik: 'UTWORZONA', info: expect.stringMatching(/Czeka na fakturę/) })
    expect((await stan(id)).status).toBe('SPAKOWANE')
    expect(await zdarzenia(id, SCIEZKA_ZATRZYMANA)).toBe(0) // czekanie na fakturę to zwykły tok, bez wpisu w historii
    expect(await db.alert.count({ where: { kind: SCIEZKA_ZATRZYMANA } })).toBe(0) // czekanie na fakturę to nie alarm
    expect(await issueInvoice(db, id, new FakeWfirma())).toBe('WYSTAWIONA')
    expect(await doWyslaniaPoFakturze(db, new Date(), { odrzucone: new Map() })).toBe(1)
    expect((await stan(id)).status).toBe('DO_WYSLANIA')
    expect(await db.invoiceAttempt.count({ where: { orderId: id } })).toBe(1)
  })

  it('DO_WYSLANIA, magazyn prowadzony przez Kompletor (bez dokumentu przed wysyłką): od razu „Do wysłania” i zdjęty stan', async () => {
    await firma('DO_WYSLANIA', { magazynKompletora: true })
    const { id, pid } = await wZbieraniu()
    const przed = (await stockOf(db, pid)).physical
    expect(await utworz(id)).toMatchObject({ wynik: 'UTWORZONA', info: null })
    expect((await stan(id)).status).toBe('DO_WYSLANIA')
    expect((await stockOf(db, pid)).physical).toBe(przed - 2)
    expect(await zdarzenia(id, 'SPAKOWANE')).toBe(1)
    expect(await zdarzenia(id, 'DO_WYSLANIA')).toBe(1)
  })
})

describe('idempotencja i wyścigi', () => {
  it('ponowienie (druga etykieta, „Sprawdź”, paczka dodatkowa) nie pakuje drugi raz', async () => {
    await firma('DO_WYSLANIA', { magazynKompletora: true })
    const { id, pid } = await wZbieraniu()
    await utworz(id)
    const po = (await stockOf(db, pid)).physical
    for (let i = 0; i < 2; i++) expect(await poUtworzeniuEtykiety(db, { orderId: id, actorId: 'user:u-biuro', numer: null })).toEqual({ obsluzone: true, info: null })
    expect(await zdarzenia(id, 'SPAKOWANE')).toBe(1)
    expect(await zdarzenia(id, 'DO_WYSLANIA')).toBe(1)
    expect((await stockOf(db, pid)).physical).toBe(po)
  })

  it('dwie osoby naraz (automat i człowiek): jedno spakowanie, obie ścieżki kończą u celu', async () => {
    await firma(null)
    const { id } = await wZbieraniu()
    const [a, b] = await Promise.all([
      przeprowadzZamowienie(db, { orderId: id, cel: 'SPAKOWANE', actorId: 'user:a', zrodlo: 'RECZNIE' }),
      przeprowadzZamowienie(db, { orderId: id, cel: 'SPAKOWANE', actorId: 'user:b', zrodlo: 'ETYKIETA' }),
    ])
    expect([a.osiagniety, b.osiagniety]).toEqual([true, true])
    expect(await zdarzenia(id, 'SPAKOWANE')).toBe(1)
    expect([...a.kroki, ...b.kroki].filter((k) => k.wynik === 'WYKONANY')).toHaveLength(1)
  })
})

describe('zatrzymania z powodem widocznym dla człowieka', () => {
  it('brak towaru: etykieta zostaje, status stoi, powód w historii i alert; „Domknij” odmawia tym samym powodem', async () => {
    await firma('DO_WYSLANIA')
    const { id } = await wZbieraniu({ brak: true })
    const w = await utworz(id)
    expect(w).toMatchObject({ wynik: 'UTWORZONA', info: expect.stringMatching(/^Etykieta jest, ale pakowanie nie zostało domknięte: Brakuje towaru \(1 poz\.\)/) })
    expect((await stan(id)).status).toBe('ZBIERANIE')
    expect(await db.shortage.count({ where: { orderId: id, state: 'OPEN' } })).toBe(1)
    expect(await db.shipment.count({ where: { orderId: id, state: 'UTWORZONA' } })).toBe(1)
    expect(await db.alert.count({ where: { kind: SCIEZKA_ZATRZYMANA, ref: id, closedAt: null } })).toBe(1)
    const d = await domknijPoEtykiecie(db, id, 'u-biuro', ENV)
    expect(d.blad).toMatch(/Brakuje towaru/)
    expect(await db.alert.count({ where: { kind: SCIEZKA_ZATRZYMANA, ref: id } })).toBe(1) // ten sam alert, bez dubla
    // świadoma decyzja człowieka (zBrakami) domyka i zamyka alert
    const z = await przeprowadzZamowienie(db, { orderId: id, cel: 'SPAKOWANE', actorId: 'user:u-biuro', zrodlo: 'RECZNIE', zBrakami: true })
    expect(z).toMatchObject({ status: 'SPAKOWANE', osiagniety: true, zatrzymanie: null })
    expect(await db.alert.count({ where: { kind: SCIEZKA_ZATRZYMANA, ref: id, closedAt: null } })).toBe(0)
  })

  it('zamówienie otwarte na stanowisku pakowania: czeka na stanowisko, bez alertu i bez spakowania', async () => {
    await firma('SPAKOWANE')
    const { id } = await wZbieraniu()
    await db.packDrill.create({ data: { orderId: id, actorId: 'u-pakowacz', startedAt: new Date() } })
    const w = await utworz(id)
    expect(w).toMatchObject({ wynik: 'UTWORZONA', info: expect.stringMatching(/otwarte na stanowisku pakowania/) })
    expect((await stan(id)).status).toBe('ZBIERANIE')
    expect(await db.alert.count({ where: { kind: SCIEZKA_ZATRZYMANA } })).toBe(0)
  })

  it('„Do wyjaśnienia” i nieopłacone: odmowa bez żadnego kroku', async () => {
    await firma(null)
    const { id } = await wZbieraniu()
    await db.order.update({ where: { id }, data: { status: 'DO_WYJASNIENIA' } })
    const w = await przeprowadzZamowienie(db, { orderId: id, cel: 'DO_WYSLANIA', actorId: 'user:x', zrodlo: 'RECZNIE' })
    expect(w).toMatchObject({ status: 'DO_WYJASNIENIA', osiagniety: false, kroki: [], zatrzymanie: { rodzaj: 'ODMOWA', krok: 'START' } })
    await db.order.update({ where: { id }, data: { status: 'NOWE' } })
    expect((await przeprowadzZamowienie(db, { orderId: id, cel: 'SPAKOWANE', actorId: 'user:x', zrodlo: 'RECZNIE' })).zatrzymanie?.powod).toMatch(/nieopłacone/)
    expect(await rezerwacje(id, 'ACTIVE')).toBe(1)
  })
})
