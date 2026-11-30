// Zabezpieczenia trwałego celu ścieżki przed włączeniem procedury „Po utworzeniu etykiety”: cel sprawdzany pod blokadą
// w przebiegu automatu, zdejmowanie celu w transakcjach rdzenia (anulowanie, „Do wyjaśnienia”, przerwane zbieranie,
// „Nie spakowano”), termin ważności, wygaszenie po powrocie do „Nic nie zmieniaj”, okno wieku i potwierdzenie przy
// włączeniu, odmowy odsiewane w zapytaniu, reguła nadpisywania celu. Baza testowa, atrapa DPD, dane fikcyjne.
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { OrderRecipient } from '@/lib/adaptery/kontrakt'
import { rekordZOdbiorcy } from '@/lib/klienci/rekord'
import { zapiszRekordKlienta } from '@/lib/klienci/zapis'
import { kluczBlokadyPakowania } from '@/lib/rdzen/okno-pakowania'
import { cancelPicking, moveOrder, startPicking } from '@/lib/rdzen/przejscia'
import { packOrder } from '@/lib/rdzen/rozchod'
import { celSciezkiZFlag, przeprowadzZamowienie, SCIEZKA_WSTRZYMANA, SCIEZKA_ZATRZYMANA, WAZNOSC_CELU_MS } from '@/lib/rdzen/sciezka'
import { zdejmijCelSciezkiTx } from '@/lib/rdzen/sciezka-cel'
import { advisoryLock, DEFAULT_WAREHOUSE, orderLockKey } from '@/lib/rdzen/stan'
import { cancelOrder, clarifyOrder, ingestOrder } from '@/lib/rdzen/zamowienia'
import { otworzZamowienie, zakonczCwiczenie } from '@/lib/stanowisko/cwiczenie'
import { utworzPrzesylke, type DepsNadania } from '@/lib/wysylka/nadanie'
import { ileDomknieAutomat, kontynuujSciezki, OKNO_PO_ETYKIECIE_MS, proceduraPoEtykiecie, zapiszPoEtykiecie, type ProceduraPoEtykiecie } from '@/lib/wysylka/po-etykiecie'
import { ORG_A, testDb, testSystemDb, truncateAll } from './db'
import { DPD_DEMO, DPD_FID, DPD_LOGIN, DPD_PASSWORD, dpdAtrapa, NADAWCA_TESTOWY } from './dpd-atrapa'
import { order, product, seedBase } from './rdzen-fixtures'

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
const kontynuuj = (min = 3, limit?: number) => kontynuujSciezki(db, { env: ENV, now: zaChwile(min), odroczone: new Map(), ...(limit ? { limit } : {}) })
const fakturyIRozchod = async (id: string) => ({ spakowane: await zdarzenia(id, 'SPAKOWANE'), faktury: await db.invoiceAttempt.count({ where: { orderId: id } }), rezerwacje: await db.reservation.count({ where: { orderId: id, state: { in: ['CONSUMING', 'CONSUMED'] } } }) })

/** Zamówienie w zbieraniu z etykietą, ścieżka stoi na oknie stanowiska (CZEKA), cel zapisany. Zwraca okno. */
async function celNaOknie(): Promise<{ id: string; drillId: string }> {
  const { id } = await wZbieraniu()
  const okno = await otworzZamowienie(db, id, { userId: 'u-pakowacz' })
  expect(okno.typ).toBe('ok')
  await utworz(id)
  expect(await cel(id)).toMatchObject({ cel: 'DO_WYSLANIA', zrodlo: 'ETYKIETA', statusOd: 'ZBIERANIE', kod: 'OKNO_STANOWISKA' })
  return { id, drillId: (okno as { cwiczenie: { drillId: string } }).cwiczenie.drillId }
}

/** Postarza okno stanowiska (porzucone) i przesyłkę, żeby automat widział zamówienie jak po 30 minutach. */
const porzucOkno = (id: string) => db.packDrill.updateMany({ where: { orderId: id }, data: { startedAt: new Date(Date.now() - 31 * 60_000) } })

beforeEach(async () => {
  await truncateAll(db)
  await seedBase(db)
  atrapa = dpdAtrapa()
  vi.stubEnv('CUSTOMER_DATA_KEYS', ENV.CUSTOMER_DATA_KEYS)
})
afterEach(() => vi.unstubAllEnvs())

describe('cel sprawdzany pod blokadą w przebiegu automatu', () => {
  it('człowiek cofa zbieranie między odczytem listy a krokiem automatu: bez rozchodu, faktury, alertu i ponownego celu', async () => {
    await firma('DO_WYSLANIA')
    const { id } = await celNaOknie()
    const c = (await cel(id))!
    await porzucOkno(id)
    // automat przeczytał listę (cel, od), zanim osoba przerwała zbieranie
    await cancelPicking(db, id, { actorId: 'user:zbieracz' })
    const w = await przeprowadzZamowienie(db, { orderId: id, cel: c.cel, actorId: 'system:kontynuacja', zrodlo: 'KONTYNUACJA', tylkoGdyCel: { cel: c.cel, od: c.od } })
    expect(w).toMatchObject({ celZdjety: true, zatrzymanie: null })
    expect(await stan(id)).toBe('DO_REALIZACJI')
    expect(await fakturyIRozchod(id)).toEqual({ spakowane: 0, faktury: 0, rezerwacje: 0 })
    expect(await otwarte(id)).toBe(0)
    expect(await cel(id)).toBeNull()
    expect(await zdarzenia(id, SCIEZKA_ZATRZYMANA)).toBe(0)
  })

  it('cel zdjęty w trakcie, gdy automat czeka na blokadę pakowania: po jej zwolnieniu automat nic nie pakuje', async () => {
    await firma('DO_WYSLANIA')
    const { id } = await celNaOknie()
    const c = (await cel(id))!
    await porzucOkno(id)
    let zwolnij!: () => void
    const czekaj = new Promise<void>((r) => (zwolnij = r))
    let wzieta!: () => void
    const jest = new Promise<void>((r) => (wzieta = r))
    const osoba = db.$transaction(
      async (t) => {
        await advisoryLock(t, kluczBlokadyPakowania(ORG_A, id))
        wzieta()
        await czekaj
        await zdejmijCelSciezkiTx(t, id) // decyzja osoby zapisana pod blokadą pakowania
      },
      { timeout: 20_000, maxWait: 20_000 },
    )
    await jest
    const automat = przeprowadzZamowienie(db, { orderId: id, cel: c.cel, actorId: 'system:kontynuacja', zrodlo: 'KONTYNUACJA', tylkoGdyCel: { cel: c.cel, od: c.od } })
    await new Promise((r) => setTimeout(r, 300))
    zwolnij()
    await osoba
    expect(await automat).toMatchObject({ celZdjety: true })
    expect(await fakturyIRozchod(id)).toEqual({ spakowane: 0, faktury: 0, rezerwacje: 0 })
    expect(await cel(id)).toBeNull()
  })

  it('cel zastąpiony nowszym zleceniem (inne „od”): stary przebieg nic nie robi i nie nadpisuje celu', async () => {
    await firma('DO_WYSLANIA')
    const { id } = await celNaOknie()
    const stary = (await cel(id))!
    const f = (await db.order.findUniqueOrThrow({ where: { id }, select: { flags: true } })).flags as Record<string, unknown>
    await db.order.update({ where: { id }, data: { flags: { ...f, celSciezki: { ...stary, od: new Date(Date.now() + 1000).toISOString(), zrodlo: 'RECZNIE' } } } })
    await porzucOkno(id)
    const w = await przeprowadzZamowienie(db, { orderId: id, cel: stary.cel, actorId: 'system:kontynuacja', zrodlo: 'KONTYNUACJA', tylkoGdyCel: { cel: stary.cel, od: stary.od } })
    expect(w.celZdjety).toBe(true)
    expect(await stan(id)).toBe('ZBIERANIE')
    expect(await cel(id)).toMatchObject({ zrodlo: 'RECZNIE' })
  })
})

describe('zdejmowanie celu w rdzeniu', () => {
  it('„Nie spakowano” na stanowisku przy ścieżce na oknie: cel zdjęty, wpis w historii, automat po zamknięciu okna NIE pakuje', async () => {
    await firma('DO_WYSLANIA')
    const { id, drillId } = await celNaOknie()
    await zakonczCwiczenie(db, { drillId, wynik: 'NIE_SPAKOWANO', zebrane: {}, userId: 'u-pakowacz' })
    expect(await cel(id)).toBeNull()
    expect(await zdarzenia(id, SCIEZKA_WSTRZYMANA)).toBe(1)
    expect(await stan(id)).toBe('DO_REALIZACJI')
    expect(await kontynuuj(40)).toMatchObject({ przeprowadzone: 0, czeka: 0, odmowy: 0, bledy: 0 })
    expect(await fakturyIRozchod(id)).toEqual({ spakowane: 0, faktury: 0, rezerwacje: 0 })
    // ręczne „Spakuj” dalej działa
    await packOrder(db, id, { actorId: 'user:u-biuro' })
    expect(await stan(id)).toBe('SPAKOWANE')
  })

  it('przerwane zbieranie z etykietą bez celu: automat po etykiecie pomija zamówienie (jeden wpis na etykietę)', async () => {
    await firma(null)
    const { id } = await wZbieraniu()
    await utworz(id)
    await cancelPicking(db, id, { actorId: 'user:zbieracz' })
    await startPicking(db, id, { actorId: 'user:zbieracz' })
    await cancelPicking(db, id, { actorId: 'user:zbieracz' })
    expect(await zdarzenia(id, SCIEZKA_WSTRZYMANA)).toBe(1)
    await zapiszPoEtykiecie(db, 'DO_WYSLANIA', 'u-szef')
    expect(await proceduraPoEtykiecie(db)).toBe('DO_WYSLANIA') // pominięte zamówienie nie wymaga potwierdzenia
    expect(await kontynuuj()).toMatchObject({ przeprowadzone: 0 })
    expect(await stan(id)).toBe('DO_REALIZACJI')
  })

  it('anulowanie przy aktywnym celu: cel zdjęty i alerty ścieżki zamknięte w tej samej transakcji, automat bez wpisów', async () => {
    await firma('DO_WYSLANIA')
    const { id } = await celNaOknie()
    await db.alert.create({ data: { kind: SCIEZKA_ZATRZYMANA, ref: id, message: 'próba', dedupeKey: `sciezka:${id}:1:START` } })
    expect(await cancelOrder(db, id, { actorId: 'user:u-biuro' })).toBe('ANULOWANE')
    expect(await cel(id)).toBeNull()
    expect(await otwarte(id)).toBe(0)
    await porzucOkno(id)
    expect(await kontynuuj(40)).toMatchObject({ przeprowadzone: 0, odmowy: 0, czeka: 0 })
    expect(await zdarzenia(id, SCIEZKA_ZATRZYMANA)).toBe(0)
  })

  it('„Do wyjaśnienia” zdejmuje cel; odrzucone przez rdzeń zostawia cel', async () => {
    await firma('DO_WYSLANIA')
    const { id } = await celNaOknie()
    expect(await clarifyOrder(db, id, 'test: inny status', { allowed: ['DO_REALIZACJI'], actorId: 'user:u-biuro' })).toBe(false)
    expect(await cel(id)).not.toBeNull()
    expect(await clarifyOrder(db, id, 'test: klient pyta', { allowed: ['ZBIERANIE'], actorId: 'user:u-biuro' })).toBe(true)
    expect(await cel(id)).toBeNull()
    await porzucOkno(id)
    expect(await kontynuuj(40)).toMatchObject({ przeprowadzone: 0, odmowy: 0 })
    expect(await zdarzenia(id, SCIEZKA_ZATRZYMANA)).toBe(0)
  })

  it('cel zapisany przy wyższym statusie, zamówienie cofnięte drogą bez zdejmowania: automat zdejmuje cel po cichu', async () => {
    await firma('DO_WYSLANIA')
    const { id } = await celNaOknie()
    await db.order.update({ where: { id }, data: { status: 'DO_REALIZACJI' } }) // surowy zapis (np. narzędzie poza rdzeniem)
    await porzucOkno(id)
    expect(await kontynuuj(40)).toMatchObject({ przeprowadzone: 0, pominiete: 1 })
    expect(await cel(id)).toBeNull()
    expect(await fakturyIRozchod(id)).toEqual({ spakowane: 0, faktury: 0, rezerwacje: 0 })
  })
})

describe('termin ważności celu i wygaszenie', () => {
  it('faktura nie powstaje: po dobie jeden alert z prawdziwym powodem, cel zdjęty, bez ponawiania', async () => {
    await firma(null)
    const { id } = await wZbieraniu()
    const w = await przeprowadzZamowienie(db, { orderId: id, cel: 'DO_WYSLANIA', actorId: 'user:kierownik', zrodlo: 'RECZNIE' })
    expect(w.zatrzymanie).toMatchObject({ kod: 'FAKTURA_W_DRODZE' })
    expect(w.zatrzymanie!.powod).toMatch(/w ciągu doby/)
    expect(await cel(id)).toMatchObject({ kod: 'FAKTURA_W_DRODZE', statusOd: 'SPAKOWANE' })
    const poDobie = WAZNOSC_CELU_MS / 60_000 + 5
    expect(await kontynuuj(poDobie)).toMatchObject({ wygasle: 1, przeprowadzone: 0 })
    expect(await cel(id)).toBeNull()
    expect(await otwarte(id)).toBe(1)
    const a = await db.alert.findFirstOrThrow({ where: { kind: SCIEZKA_ZATRZYMANA, ref: id } })
    expect(a.message).toMatch(/ponad dobę/)
    expect(a.message).toMatch(/status nie przeszedł dalej/) // zamówienie spakowane: nie „pakowanie niedomknięte”
    expect(await kontynuuj(poDobie + 10)).toMatchObject({ wygasle: 0, przeprowadzone: 0 })
    expect(await zdarzenia(id, SCIEZKA_ZATRZYMANA)).toBe(1)
    expect(await stan(id)).toBe('SPAKOWANE')
  })

  it('firma wraca do „Nic nie zmieniaj”: cel z procedury po etykiecie wygasa (wpis w historii, bez alertu), cel ręczny zostaje', async () => {
    await firma('DO_WYSLANIA')
    const { id } = await celNaOknie()
    const b = await wZbieraniu()
    await przeprowadzZamowienie(db, { orderId: b.id, cel: 'DO_WYSLANIA', actorId: 'user:kierownik', zrodlo: 'RECZNIE' })
    expect(await cel(b.id)).toMatchObject({ zrodlo: 'RECZNIE' })
    await zapiszPoEtykiecie(db, 'NIC', 'u-szef')
    await porzucOkno(id)
    expect(await kontynuuj(40)).toMatchObject({ wygasle: 1 })
    expect(await cel(id)).toBeNull()
    expect(await zdarzenia(id, SCIEZKA_WSTRZYMANA)).toBe(1)
    expect(await otwarte(id)).toBe(0)
    expect(await stan(id)).toBe('ZBIERANIE')
    expect(await cel(b.id)).toMatchObject({ zrodlo: 'RECZNIE' })
  })

  it('faktura z BaseLinkera po spakowaniu: zamiast czekania bez końca odmowa z powodem', async () => {
    await firma(null)
    const { id } = await wZbieraniu()
    await packOrder(db, id, { actorId: 'user:pakowacz' })
    await db.orderEvent.create({ data: { orderId: id, kind: 'FAKTURA_BL', actorId: 'system:test', data: { docId: 'FV/1/TEST' } } })
    const w = await przeprowadzZamowienie(db, { orderId: id, cel: 'DO_WYSLANIA', actorId: 'user:kierownik', zrodlo: 'RECZNIE' })
    expect(w.zatrzymanie).toMatchObject({ rodzaj: 'ODMOWA', kod: 'FAKTURA_NIE_POWSTANIE' })
    expect(w.zatrzymanie!.powod).toMatch(/BaseLinkera/)
    expect(await cel(id)).toBeNull()
  })
})

describe('lista automatu po etykiecie i potwierdzenie przy włączeniu', () => {
  it('włączenie procedury: zapis wymaga potwierdzenia liczby; etykiety starsze niż 3 dni nie są brane', async () => {
    await firma(null)
    const a = await wZbieraniu()
    const b = await wZbieraniu()
    await utworz(a.id)
    await utworz(b.id)
    await db.shipment.updateMany({ where: { orderId: b.id }, data: { createdAt: new Date(Date.now() - OKNO_PO_ETYKIECIE_MS - 60 * 60_000) } })
    await db.shipment.updateMany({ where: { orderId: a.id }, data: { createdAt: new Date(Date.now() - 10 * 60_000) } })
    expect(await ileDomknieAutomat(db)).toBe(1)
    expect(await zapiszPoEtykiecie(db, 'DO_WYSLANIA', 'u-szef')).toEqual({ potwierdz: 1 })
    expect(await proceduraPoEtykiecie(db)).toBe('NIC')
    expect(await zapiszPoEtykiecie(db, 'DO_WYSLANIA', 'u-szef', { potwierdzonaLiczba: 2 })).toEqual({ potwierdz: 1 })
    expect(await zapiszPoEtykiecie(db, 'DO_WYSLANIA', 'u-szef', { potwierdzonaLiczba: 1 })).toEqual({ procedura: 'DO_WYSLANIA' })
    expect(await proceduraPoEtykiecie(db)).toBe('DO_WYSLANIA')
    expect(await kontynuuj()).toMatchObject({ przeprowadzone: 0, czeka: 1 }) // a: spakowane, czeka na fakturę
    expect(await stan(a.id)).toBe('SPAKOWANE')
    expect(await stan(b.id)).toBe('ZBIERANIE')
  })

  it('otwarte odmowy odsiewane w zapytaniu: starsze z alertem nie zagładzają nowszych przy limicie', async () => {
    await firma(null)
    const stare = await wZbieraniu({ brak: true })
    const nowe = await wZbieraniu()
    await utworz(stare.id)
    await utworz(nowe.id)
    expect(await zapiszPoEtykiecie(db, 'SPAKOWANE', 'u-szef', { potwierdzonaLiczba: 2 })).toEqual({ procedura: 'SPAKOWANE' })
    // etykiety młodsze niż 2 min wchodzą do liczby do potwierdzenia (automat domknie je po 2 minutach)
    expect(await proceduraPoEtykiecie(db)).toBe('SPAKOWANE')
    await db.order.update({ where: { id: stare.id }, data: { updatedAt: new Date(Date.now() - 60 * 60_000) } })
    expect(await kontynuuj(3, 1)).toMatchObject({ odmowy: 1 }) // stare: braki
    expect(await otwarte(stare.id)).toBe(1)
    expect(await kontynuuj(4, 1)).toMatchObject({ przeprowadzone: 1, odmowy: 0 })
    expect(await stan(nowe.id)).toBe('SPAKOWANE')
  })
})

describe('reguła nadpisywania celu', () => {
  it('dalszy zastępuje bliższy; bliższy z procedury nie skraca dalszego; człowiek może skrócić', async () => {
    await firma(null)
    const { id } = await wZbieraniu()
    await otworzZamowienie(db, id, { userId: 'u-pakowacz' })
    await przeprowadzZamowienie(db, { orderId: id, cel: 'SPAKOWANE', actorId: 'user:a', zrodlo: 'ETYKIETA' })
    expect(await cel(id)).toMatchObject({ cel: 'SPAKOWANE' })
    await przeprowadzZamowienie(db, { orderId: id, cel: 'WYSLANE', actorId: 'user:kierownik', zrodlo: 'RECZNIE' })
    expect(await cel(id)).toMatchObject({ cel: 'WYSLANE', zrodlo: 'RECZNIE' })
    await przeprowadzZamowienie(db, { orderId: id, cel: 'SPAKOWANE', actorId: 'user:b', zrodlo: 'ETYKIETA' })
    expect(await cel(id)).toMatchObject({ cel: 'WYSLANE', zrodlo: 'RECZNIE' })
    await przeprowadzZamowienie(db, { orderId: id, cel: 'DO_WYSLANIA', actorId: 'user:kierownik', zrodlo: 'RECZNIE' })
    expect(await cel(id)).toMatchObject({ cel: 'DO_WYSLANIA', zrodlo: 'RECZNIE' })
  })
})

describe('zdejmowanie celu pod blokadą zamówienia', () => {
  it('„Nie spakowano” w chwili, gdy hak etykiety zapisuje cel przy CZEKA: cel nie wraca, inne flagi zostają', async () => {
    await firma(null)
    const { id } = await wZbieraniu()
    await moveOrder(db, id, 'ZEBRANE', { actorId: 'user:zbieracz' }) // „Nie spakowano” bez cofnięcia zbierania
    const okno = await otworzZamowienie(db, id, { userId: 'u-pakowacz' })
    expect(okno.typ).toBe('ok')
    const drillId = (okno as { cwiczenie: { drillId: string } }).cwiczenie.drillId
    const o = await db.order.findUniqueOrThrow({ where: { id } })
    let zwolnij!: () => void
    const czekaj = new Promise<void>((r) => (zwolnij = r))
    let wzieta!: () => void
    const jest = new Promise<void>((r) => (wzieta = r))
    // hak etykiety: pod blokadą zamówienia zapisuje cel (CZEKA na stanowisko), zatwierdza dopiero po starcie „Nie spakowano”
    const hak = db.$transaction(
      async (t) => {
        await advisoryLock(t, orderLockKey(o))
        wzieta()
        await czekaj
        const f = (await t.order.findUniqueOrThrow({ where: { id }, select: { flags: true } })).flags as Record<string, unknown>
        const celZapis = { aktywny: true, cel: 'DO_WYSLANIA', zlecil: 'u-biuro', zrodlo: 'ETYKIETA', od: new Date().toISOString(), statusOd: 'ZEBRANE', kod: 'OKNO_STANOWISKA' }
        await t.order.update({ where: { id }, data: { flags: { ...f, celSciezki: celZapis, notatkaTestowa: 'inna flaga' } } })
      },
      { timeout: 20_000, maxWait: 20_000 },
    )
    await jest
    const osoba = zakonczCwiczenie(db, { drillId, wynik: 'NIE_SPAKOWANO', zebrane: {}, userId: 'u-pakowacz' })
    await new Promise((r) => setTimeout(r, 300))
    zwolnij()
    await hak
    await osoba
    expect(await cel(id)).toBeNull()
    const f = (await db.order.findUniqueOrThrow({ where: { id }, select: { flags: true } })).flags as Record<string, unknown>
    expect(f['notatkaTestowa']).toBe('inna flaga') // łatka zdejmuje tylko cel
    expect(await stan(id)).toBe('ZEBRANE')
    expect(await zdarzenia(id, SCIEZKA_WSTRZYMANA)).toBe(1)
  })
})

describe('lista po etykiecie sprawdzana pod blokadą zamówienia', () => {
  /** Zamówienie w zbieraniu z etykietą utworzoną przy „Nic nie zmieniaj” (hak nic nie zrobił). */
  async function zEtykieta(): Promise<string> {
    await firma(null)
    const { id } = await wZbieraniu()
    await utworz(id)
    await zapiszPoEtykiecie(db, 'DO_WYSLANIA', 'u-szef', { potwierdzonaLiczba: 1 })
    expect(await proceduraPoEtykiecie(db)).toBe('DO_WYSLANIA')
    return id
  }
  // automat przeczytał listę (zamówienie przed „Spakowane”), zanim osoba zdecydowała; krok idzie już po decyzji
  const krokAutomatu = (id: string) => przeprowadzZamowienie(db, { orderId: id, cel: 'DO_WYSLANIA', actorId: 'system:kontynuacja', zrodlo: 'ETYKIETA_AUTOMAT', tylkoBezWstrzymania: true })

  it('„Nie spakowano” między odczytem listy a krokiem: bez rozchodu, faktury, celu i alertu', async () => {
    const id = await zEtykieta()
    await moveOrder(db, id, 'ZEBRANE', { actorId: 'user:zbieracz' })
    const okno = await otworzZamowienie(db, id, { userId: 'u-pakowacz' })
    await zakonczCwiczenie(db, { drillId: (okno as { cwiczenie: { drillId: string } }).cwiczenie.drillId, wynik: 'NIE_SPAKOWANO', zebrane: {}, userId: 'u-pakowacz' })
    expect(await stan(id)).toBe('ZEBRANE')
    expect(await krokAutomatu(id)).toMatchObject({ celZdjety: true, zatrzymanie: null })
    expect(await fakturyIRozchod(id)).toEqual({ spakowane: 0, faktury: 0, rezerwacje: 0 })
    expect(await cel(id)).toBeNull()
    expect(await otwarte(id)).toBe(0)
    expect(await zdarzenia(id, SCIEZKA_ZATRZYMANA)).toBe(0)
    // hak etykiety w tej samej chwili (ta sama etykieta) też nie pakuje
    const hak = await przeprowadzZamowienie(db, { orderId: id, cel: 'DO_WYSLANIA', actorId: 'u-biuro', zrodlo: 'ETYKIETA' })
    expect(hak.celZdjety).toBe(true)
    expect(await fakturyIRozchod(id)).toEqual({ spakowane: 0, faktury: 0, rezerwacje: 0 })
    expect(await cel(id)).toBeNull()
  })

  it('przerwane zbieranie między odczytem listy a krokiem: bez rozchodu i faktury', async () => {
    const id = await zEtykieta()
    await cancelPicking(db, id, { actorId: 'user:zbieracz' })
    expect(await krokAutomatu(id)).toMatchObject({ celZdjety: true, zatrzymanie: null })
    expect(await fakturyIRozchod(id)).toEqual({ spakowane: 0, faktury: 0, rezerwacje: 0 })
    expect(await stan(id)).toBe('DO_REALIZACJI')
    expect(await cel(id)).toBeNull()
  })

  it('anulowanie między odczytem listy a krokiem: bez zdarzenia i wiszącego alertu', async () => {
    const id = await zEtykieta()
    expect(await cancelOrder(db, id, { actorId: 'user:u-biuro' })).toBe('ANULOWANE')
    expect(await krokAutomatu(id)).toMatchObject({ celZdjety: true, zatrzymanie: null })
    expect(await zdarzenia(id, SCIEZKA_ZATRZYMANA)).toBe(0)
    expect(await otwarte(id)).toBe(0)
    expect(await cel(id)).toBeNull()
  })

  it('zamówienie spakowane na stanowisku po odczycie listy: automat po etykiecie nie prowadzi go dalej', async () => {
    const id = await zEtykieta()
    await packOrder(db, id, { actorId: 'user:pakowacz' })
    expect(await krokAutomatu(id)).toMatchObject({ celZdjety: true })
    expect(await stan(id)).toBe('SPAKOWANE')
    expect(await cel(id)).toBeNull()
    expect(await otwarte(id)).toBe(0)
  })
})

describe('liczba do potwierdzenia przy włączeniu procedury', () => {
  it('etykieta sprzed minuty wchodzi do liczby i wymaga potwierdzenia; po 2 minutach automat ją domyka', async () => {
    await firma(null)
    const { id } = await wZbieraniu()
    await utworz(id)
    await db.shipment.updateMany({ where: { orderId: id }, data: { createdAt: new Date(Date.now() - 60_000) } })
    expect(await ileDomknieAutomat(db)).toBe(1)
    expect(await zapiszPoEtykiecie(db, 'SPAKOWANE', 'u-szef')).toEqual({ potwierdz: 1 })
    expect(await proceduraPoEtykiecie(db)).toBe('NIC')
    expect(await zapiszPoEtykiecie(db, 'SPAKOWANE', 'u-szef', { potwierdzonaLiczba: 1 })).toEqual({ procedura: 'SPAKOWANE' })
    expect(await kontynuuj()).toMatchObject({ przeprowadzone: 1 })
    expect(await stan(id)).toBe('SPAKOWANE')
  })
})

describe('cel osiągnięty inną drogą i decyzja człowieka o bliższym celu', () => {
  it('cel osiągnięty ręcznym przejściem schodzi w tej samej transakcji; czekający status firmy zostaje', async () => {
    await firma(null)
    const { id } = await wZbieraniu()
    const f = (await db.order.findUniqueOrThrow({ where: { id }, select: { flags: true } })).flags as Record<string, unknown>
    const celZapis = { aktywny: true, cel: 'ZEBRANE', zlecil: 'user:kierownik', zrodlo: 'RECZNIE', od: new Date().toISOString(), statusOd: 'ZBIERANIE', kod: 'OKNO_STANOWISKA' }
    const statusFirmy = { aktywny: true, klucz: 'zebrane-test', cel: 'ZEBRANE' }
    await db.order.update({ where: { id }, data: { flags: { ...f, celSciezki: celZapis, statusFirmySciezki: statusFirmy } } })
    await moveOrder(db, id, 'ZEBRANE', { actorId: 'user:zbieracz' })
    expect(await cel(id)).toBeNull()
    const po = (await db.order.findUniqueOrThrow({ where: { id }, select: { flags: true } })).flags as Record<string, unknown>
    expect(po['statusFirmySciezki']).toEqual(statusFirmy)
  })

  it('dalszy cel zostaje, gdy ruch nie osiąga jego rangi', async () => {
    await firma(null)
    const { id } = await wZbieraniu()
    const f = (await db.order.findUniqueOrThrow({ where: { id }, select: { flags: true } })).flags as Record<string, unknown>
    await db.order.update({ where: { id }, data: { flags: { ...f, celSciezki: { aktywny: true, cel: 'DO_WYSLANIA', zlecil: 'u-biuro', zrodlo: 'ETYKIETA', od: new Date().toISOString(), statusOd: 'ZBIERANIE' } } } })
    await moveOrder(db, id, 'ZEBRANE', { actorId: 'user:zbieracz' })
    expect(await cel(id)).toMatchObject({ cel: 'DO_WYSLANIA' })
  })

  it('człowiek zleca bliższy cel osiągnięty od razu: wcześniejszy dalszy cel schodzi, automat nie prowadzi dalej', async () => {
    await firma(null)
    const { id } = await wZbieraniu()
    await otworzZamowienie(db, id, { userId: 'u-pakowacz' })
    await przeprowadzZamowienie(db, { orderId: id, cel: 'WYSLANE', actorId: 'user:kierownik', zrodlo: 'RECZNIE' })
    expect(await cel(id)).toMatchObject({ cel: 'WYSLANE', kod: 'OKNO_STANOWISKA' })
    const w = await przeprowadzZamowienie(db, { orderId: id, cel: 'ZEBRANE', actorId: 'user:kierownik', zrodlo: 'RECZNIE' })
    expect(w).toMatchObject({ osiagniety: true, zatrzymanie: null })
    expect(await stan(id)).toBe('ZEBRANE')
    expect(await cel(id)).toBeNull()
    await porzucOkno(id)
    expect(await kontynuuj(40)).toMatchObject({ przeprowadzone: 0, czeka: 0 })
    expect(await stan(id)).toBe('ZEBRANE')
  })
})

describe('wstrzymanie do nowej etykiety, termin po ostatniej próbie, ślad potwierdzenia', () => {
  it('nowa etykieta po przerwanym zbieraniu znosi wstrzymanie: automat po etykiecie znowu domyka', async () => {
    await firma(null)
    const { id } = await wZbieraniu()
    await utworz(id)
    await db.shipment.updateMany({ where: { orderId: id }, data: { createdAt: new Date(Date.now() - 10 * 60_000) } })
    await cancelPicking(db, id, { actorId: 'user:zbieracz' })
    expect(await zdarzenia(id, SCIEZKA_WSTRZYMANA)).toBe(1)
    expect(await zapiszPoEtykiecie(db, 'SPAKOWANE', 'u-szef')).toEqual({ procedura: 'SPAKOWANE' }) // wstrzymane: 0 do potwierdzenia
    expect(await kontynuuj()).toMatchObject({ przeprowadzone: 0 })
    expect(await stan(id)).toBe('DO_REALIZACJI')
    // nowa etykieta (przesyłka utworzona po wstrzymaniu; data przesyłki później niż wpis w historii)
    await db.shipment.updateMany({ where: { orderId: id }, data: { createdAt: new Date(Date.now() + 1000) } })
    expect(await ileDomknieAutomat(db, zaChwile(3))).toBe(1)
    expect(await kontynuuj()).toMatchObject({ przeprowadzone: 1 })
    expect(await stan(id)).toBe('SPAKOWANE')
  })

  it('po terminie jedna ostatnia próba: okno stanowiska porzucone w ostatnich minutach doby, automat pakuje bez alertu', async () => {
    await firma('SPAKOWANE')
    const { id } = await wZbieraniu()
    await otworzZamowienie(db, id, { userId: 'u-pakowacz' })
    await utworz(id)
    expect(await cel(id)).toMatchObject({ cel: 'SPAKOWANE', kod: 'OKNO_STANOWISKA' })
    await porzucOkno(id)
    expect(await kontynuuj(WAZNOSC_CELU_MS / 60_000 + 5)).toMatchObject({ przeprowadzone: 1, wygasle: 0 })
    expect(await stan(id)).toBe('SPAKOWANE')
    expect(await cel(id)).toBeNull()
    expect(await otwarte(id)).toBe(0)
    expect(await zdarzenia(id, SCIEZKA_ZATRZYMANA)).toBe(0)
  })

  it('AuditLog zapisuje potwierdzoną liczbę przy włączeniu procedury', async () => {
    await firma(null)
    const { id } = await wZbieraniu()
    await utworz(id)
    expect(await zapiszPoEtykiecie(db, 'DO_WYSLANIA', 'u-szef', { potwierdzonaLiczba: 1 })).toEqual({ procedura: 'DO_WYSLANIA' })
    const wpis = await db.auditLog.findFirstOrThrow({ where: { entity: 'Organization.procedury' }, orderBy: { createdAt: 'desc' } })
    expect(wpis.after).toMatchObject({ poEtykiecie: 'DO_WYSLANIA', potwierdzoneDomkniecie: 1 })
  })
})
