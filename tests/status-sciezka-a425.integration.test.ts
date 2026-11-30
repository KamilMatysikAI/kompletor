// ręczna zmiana statusu „do przodu” z całą ścieżką (karta i akcja masowa) na bazie testowej. Przypadek ze
// zgłoszenia: zamówienie w „Zbieraniu”, wybór „Do wysłania”. Ustawienie firmy, uprawnienie, podgląd kroków,
// potwierdzenie, ślad w historii, zatrzymanie w połowie z powodem, dokończenie po fakturze bez przesyłki (trwały cel
// rdzenia i przebieg workera), status firmy po dokończeniu, idempotentne ponowienie. Dane wyłącznie fikcyjne.
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { moveOrder, startPicking } from '@/lib/rdzen/przejscia'
import { createUserWithHash, grantMembership } from '@/lib/auth/sesje'
import { otworzZamowienie } from '@/lib/stanowisko/cwiczenie'
import { issueInvoice } from '@/lib/rdzen/rozchod'
import { SCIEZKA_ZATRZYMANA } from '@/lib/rdzen/sciezka'
import { DEFAULT_WAREHOUSE } from '@/lib/rdzen/stan'
import { ingestOrder } from '@/lib/rdzen/zamowienia'
import { stanZmianyStatusu, zmienStatus } from '@/lib/praca/status-dowolny'
import { BEZ_POTWIERDZENIA, BEZ_UPRAWNIENIA_SCIEZKI, celeDoPrzodu, dokonczStatusyFirmySciezki, podgladSciezki, STATUS_SCIEZKA, zapiszZmianaDoPrzodu } from '@/lib/praca/status-sciezka'
import { kontynuujSciezki } from '@/lib/wysylka/po-etykiecie'
import { bladParametrow, stanAkcji, wykonajPozycje, wykonajWTle, zlecWTle } from '@/lib/zamowienia/masowo'
import { ORG_A, ORG_B, testDb, testSystemDb, truncateAll } from './db'
import { FakeWfirma, order, product, seedBase, stockOf, T0 } from './rdzen-fixtures'

const db = testDb()
const dbB = testDb({ organizationId: ORG_B })
const sys = testSystemDb()
afterAll(async () => {
  await db.$disconnect()
  await dbB.$disconnect()
})

const ENV = { EKRANY_PRACA: '1' }
const PRAWA = new Set(['zamowienia.status_dowolny', 'zamowienia.status_sciezka'])

async function firma(cele: string[] | null, o: { magazynKompletora?: boolean } = {}): Promise<void> {
  await db.channelConfig.updateMany({ where: { channel: 'WOO', channelAccountId: 'sd' }, data: { statusMode: 'PRACA' } })
  await sys.organization.update({ where: { id: ORG_A }, data: { settings: {} } })
  if (o.magazynKompletora) await db.warehouse.updateMany({ where: { id: DEFAULT_WAREHOUSE }, data: { stockSource: 'KOMPLETOR' } })
  if (cele) await zapiszZmianaDoPrzodu(db, cele, 'u-szef')
}

async function wZbieraniu(o: { brak?: boolean; nieoplacone?: boolean } = {}): Promise<{ id: string; pid: string }> {
  const pid = await product(db, `HERB-${Math.random().toString(36).slice(2, 8)}`, 50)
  const lines = [{ productId: pid, qty: 2, unitPriceGross: 30 }]
  if (o.brak) lines.push({ productId: await product(db, `BRAK-${Math.random().toString(36).slice(2, 8)}`, 0), qty: 1, unitPriceGross: 10 })
  const r = await ingestOrder(db, order(lines, { deliveryMethod: 'Kurier DPD', paymentState: o.nieoplacone ? 'UNPAID' : 'PAID', paymentMethod: 'Przelew' }), { now: T0 })
  if (!o.nieoplacone) await startPicking(db, r.orderId!, { actorId: 'user:zbieracz' })
  return { id: r.orderId!, pid }
}

const flagi = async (id: string) => (await db.order.findUniqueOrThrow({ where: { id }, select: { flags: true } })).flags as Record<string, unknown>
// przebieg workera `wysylka-kontynuacja-sciezek` (świeża pamięć odroczeń w każdym wywołaniu)
const automat = () => kontynuujSciezki(db, { env: ENV, odroczone: new Map() })
const stan = async (id: string) => (await db.order.findUniqueOrThrow({ where: { id }, select: { status: true } })).status
const zmien = (id: string, status: string, o: { prawa?: Set<string>; potwierdz?: boolean } = {}) =>
  zmienStatus(db, { orderId: id, status, powod: 'klient prosi o szybką wysyłkę', userId: 'u-szef', uprawnienia: o.prawa ?? PRAWA, potwierdzonaSciezka: o.potwierdz ?? true }, ENV)

beforeEach(async () => {
  await truncateAll(db)
  await seedBase(db)
})
afterEach(() => vi.unstubAllEnvs())

describe('ustawienie firmy i lista „Nowy status”', () => {
  it('bez ustawienia: funkcja wyłączona, na liście tylko dotychczasowe opcje; zapis zostawia ślad w AuditLog', async () => {
    await firma(null)
    const { id } = await wZbieraniu()
    expect(await celeDoPrzodu(db)).toEqual([])
    expect((await stanZmianyStatusu(db, id, PRAWA, ENV))!.some((x) => x.wartosc.startsWith('S:'))).toBe(false)
    expect((await zmien(id, 'S:DO_WYSLANIA')).blad).toMatch(/Firma nie pozwala/)
    await zapiszZmianaDoPrzodu(db, ['WYSLANE', 'DO_WYSLANIA', 'bzdura'], 'u-szef')
    expect(await celeDoPrzodu(db)).toEqual(['DO_WYSLANIA', 'WYSLANE'])
    expect(await db.auditLog.count({ where: { entity: 'Organization.procedury' } })).toBe(1)
  })

  it('ze „Zbierania”: opcje dalsze niż następny z całą ścieżką, bez „Do odbioru” dla kuriera; bez uprawnienia brak opcji', async () => {
    await firma(['SPAKOWANE', 'DO_WYSLANIA', 'DO_ODBIORU', 'WYSLANE', 'ODEBRANE'])
    const { id } = await wZbieraniu()
    const opcje = (await stanZmianyStatusu(db, id, PRAWA, ENV))!.filter((x) => x.droga === 'SCIEZKA').map((x) => x.wartosc)
    // firma testowa ma statusy własne z kluczami jak statusy rdzenia: opcje idą pod ich nazwą
    expect(opcje).toEqual(['S:F:SPAKOWANE', 'S:F:DO_WYSLANIA', 'S:F:WYSLANE', 'S:F:ODEBRANE'])
    const bez = await stanZmianyStatusu(db, id, new Set(['zamowienia.status_dowolny']), ENV)
    expect(bez!.some((x) => x.droga === 'SCIEZKA')).toBe(false)
  })
})

describe('wykonanie z karty', () => {
  it('serwer pilnuje uprawnienia i potwierdzenia: bez nich nic się nie zmienia', async () => {
    await firma(['DO_WYSLANIA'])
    const { id } = await wZbieraniu()
    expect(await zmien(id, 'S:DO_WYSLANIA', { prawa: new Set(['zamowienia.status_dowolny']) })).toMatchObject({ blad: BEZ_UPRAWNIENIA_SCIEZKI, zmiana: false })
    expect(await zmien(id, 'S:DO_WYSLANIA', { potwierdz: false })).toMatchObject({ blad: BEZ_POTWIERDZENIA, zmiana: false })
    expect(await stan(id)).toBe('ZBIERANIE')
    expect(await db.orderEvent.count({ where: { orderId: id, kind: STATUS_SCIEZKA } })).toBe(0)
  })

  it('podgląd skutku: spakowanie i wydanie z opisem, bez zapisu', async () => {
    await firma(['DO_WYSLANIA'], { magazynKompletora: true })
    const { id } = await wZbieraniu()
    const p = await podgladSciezki(db, id, 'DO_WYSLANIA')
    expect(p).toMatchObject({ z: 'ZBIERANIE', cel: 'DO_WYSLANIA', odmowa: null })
    expect(p!.kroki.map((k) => k.krok)).toEqual(['SPAKOWANIE', 'WYDANIE'])
    expect(p!.kroki[0]!.opis).toMatch(/Spakuje zamówienie tak jak przycisk „Spakuj” \(1 pozycja zamówienia\)/)
    expect(p!.kroki[1]!.opis).toMatch(/Zdejmie ze stanu magazynu cały zarezerwowany towar/)
    expect(p!.akcja).toBeNull()
    expect(await stan(id)).toBe('ZBIERANIE')
  })

  it('magazyn Kompletora: ze „Zbierania” od razu „Wysłane”, stan zdjęty, ślad z krokami; ponowienie nic nie robi', async () => {
    await firma(['WYSLANE'], { magazynKompletora: true })
    const { id, pid } = await wZbieraniu()
    const przed = await stockOf(db, pid)
    expect(await zmien(id, 'S:F:WYSLANE')).toMatchObject({ blad: null, zmiana: true, info: null })
    expect((await db.order.findUniqueOrThrow({ where: { id }, select: { companyStatus: true } })).companyStatus).toBe('WYSLANE')
    expect(await stan(id)).toBe('WYSLANE')
    expect(await db.reservation.count({ where: { orderId: id, state: 'CONSUMED' } })).toBe(1)
    expect(await stockOf(db, pid)).not.toEqual(przed)
    const e = await db.orderEvent.findFirstOrThrow({ where: { orderId: id, kind: STATUS_SCIEZKA } })
    expect(e).toMatchObject({ actorId: 'user:u-szef', data: { z: 'ZBIERANIE', na: 'WYSLANE', cel: 'WYSLANE', kroki: ['SPAKOWANIE', 'WYDANIE', 'WYSLANE'], powod: 'klient prosi o szybką wysyłkę' } })
    expect(await zmien(id, 'S:WYSLANE')).toMatchObject({ blad: null, zmiana: false })
    expect(await db.orderEvent.count({ where: { orderId: id, kind: STATUS_SCIEZKA } })).toBe(1)
  })

  it('lustro wFirmy, bez przesyłki: spakowane, czeka na fakturę; po fakturze automat doprowadza do „Do wysłania” raz, ze statusem firmy', async () => {
    await firma(['DO_WYSLANIA'])
    const { id } = await wZbieraniu()
    const w = await zmien(id, 'S:F:DO_WYSLANIA')
    expect(w).toMatchObject({ blad: null, zmiana: true, info: expect.stringMatching(/Czeka na fakturę.*w ciągu doby/), kod: 'FAKTURA_W_DRODZE' })
    expect(await stan(id)).toBe('SPAKOWANE')
    expect(await db.shipment.count({ where: { orderId: id } })).toBe(0)
    expect(await flagi(id)).toMatchObject({
      celSciezki: { aktywny: true, cel: 'DO_WYSLANIA', zlecil: 'user:u-szef', zrodlo: 'RECZNIE' },
      statusFirmySciezki: { aktywny: true, klucz: 'DO_WYSLANIA', cel: 'DO_WYSLANIA' },
    })
    // bez faktury automat nic nie przesuwa, status firmy czeka
    expect(await automat()).toMatchObject({ przeprowadzone: 0, czeka: 1, odmowy: 0, bledy: 0 })
    expect(await dokonczStatusyFirmySciezki(db)).toEqual({ przypisane: 0, zdjete: 0, bledy: 0 })
    expect(await stan(id)).toBe('SPAKOWANE')
    expect(await issueInvoice(db, id, new FakeWfirma())).toBe('WYSTAWIONA')
    expect(await automat()).toMatchObject({ przeprowadzone: 1, czeka: 0, odmowy: 0, bledy: 0 })
    expect(await stan(id)).toBe('DO_WYSLANIA')
    expect(await dokonczStatusyFirmySciezki(db)).toEqual({ przypisane: 1, zdjete: 0, bledy: 0 })
    expect((await db.order.findUniqueOrThrow({ where: { id }, select: { companyStatus: true } })).companyStatus).toBe('DO_WYSLANIA')
    expect(await flagi(id)).toMatchObject({ celSciezki: null, statusFirmySciezki: null })
    // ponowienie nic nie robi
    expect(await automat()).toMatchObject({ przeprowadzone: 0, czeka: 0 })
    expect(await dokonczStatusyFirmySciezki(db)).toEqual({ przypisane: 0, zdjete: 0, bledy: 0 })
    expect(await db.invoiceAttempt.count({ where: { orderId: id } })).toBe(1)
    expect(await db.orderEvent.count({ where: { orderId: id, kind: STATUS_SCIEZKA, data: { path: ['dokonczenie'], equals: true } } })).toBe(1)
  })

  it('późniejsza ręczna zmiana wyłącza dokończenie: cel i status firmy zdjęte, automat nic nie robi', async () => {
    await firma(['DO_WYSLANIA'])
    const { id } = await wZbieraniu()
    await zmien(id, 'S:F:DO_WYSLANIA')
    expect((await flagi(id))['celSciezki']).toMatchObject({ aktywny: true })
    // człowiek zmienia status zwykłą opcją z karty
    expect(await zmien(id, 'DO_WYJASNIENIA')).toMatchObject({ blad: null, zmiana: true })
    expect(await flagi(id)).toMatchObject({ celSciezki: null, statusFirmySciezki: null })
    // nawet gdy zamówienie wróci na „Spakowane” i faktura powstanie, automat już go nie rusza
    await db.order.update({ where: { id }, data: { status: 'SPAKOWANE' } })
    expect(await issueInvoice(db, id, new FakeWfirma())).toBe('WYSTAWIONA')
    expect(await automat()).toMatchObject({ przeprowadzone: 0, czeka: 0, odmowy: 0 })
    expect(await dokonczStatusyFirmySciezki(db)).toEqual({ przypisane: 0, zdjete: 0, bledy: 0 })
    expect(await stan(id)).toBe('SPAKOWANE')
    expect(await db.alert.count({ where: { kind: SCIEZKA_ZATRZYMANA } })).toBe(0)
  })

  it('cel osiągnięty inną drogą przed automatem: status firmy nie trafia na inny status, wpis zdjęty', async () => {
    await firma(['DO_WYSLANIA'])
    const { id } = await wZbieraniu()
    await zmien(id, 'S:F:DO_WYSLANIA')
    // np. ODMOWA w automacie zdjęła cel rdzenia, zamówienie stoi dalej na „Spakowane”
    await db.order.update({ where: { id }, data: { flags: { ...(await flagi(id)), celSciezki: null } } })
    expect(await dokonczStatusyFirmySciezki(db)).toEqual({ przypisane: 0, zdjete: 1, bledy: 0 })
    expect((await db.order.findUniqueOrThrow({ where: { id }, select: { companyStatus: true } })).companyStatus).not.toBe('DO_WYSLANIA')
    expect((await flagi(id))['statusFirmySciezki']).toBeNull()
  })

  it('odmowa w połowie (brak towaru): zostaje na ostatnim udanym kroku, powód w odpowiedzi i historii', async () => {
    await firma(['DO_WYSLANIA'], { magazynKompletora: true })
    const { id } = await wZbieraniu({ brak: true })
    const w = await zmien(id, 'S:DO_WYSLANIA')
    expect(w.blad).toMatch(/^Zamówienie stoi w statusie „.+”\. Brakuje towaru.*„Spakuj”.*jeszcze raz\.$/)
    expect(await stan(id)).toBe('ZBIERANIE')
    expect(await db.orderEvent.count({ where: { orderId: id, kind: SCIEZKA_ZATRZYMANA } })).toBe(1)
    expect(await db.orderEvent.findFirstOrThrow({ where: { orderId: id, kind: STATUS_SCIEZKA } })).toMatchObject({ data: { kroki: [], zatrzymanie: { rodzaj: 'ODMOWA', kod: 'BRAKI' } } })
    expect((await flagi(id))['celSciezki'] ?? null).toBeNull()
  })

  it('cofanie tą drogą niemożliwe: cel wcześniejszy niż obecny status = nic', async () => {
    await firma(['SPAKOWANE'], { magazynKompletora: true })
    const { id } = await wZbieraniu()
    await zmien(id, 'S:SPAKOWANE')
    await db.order.update({ where: { id }, data: { status: 'WYSLANE' } })
    expect(await zmien(id, 'S:SPAKOWANE')).toMatchObject({ blad: null, zmiana: false })
    expect(await stan(id)).toBe('WYSLANE')
  })
})

describe('akcja masowa', () => {
  it('bez „Rozumiem” odmowa przed startem; z nim każde zamówienie osobno, wynik per zamówienie', async () => {
    await firma(['DO_WYSLANIA'], { magazynKompletora: true })
    const a = await wZbieraniu()
    const b = await wZbieraniu({ brak: true })
    expect(bladParametrow('STATUS', { status: 'S:DO_WYSLANIA', powod: 'wysyłka hurtem' })).toBe(BEZ_POTWIERDZENIA)
    const p = { status: 'S:DO_WYSLANIA', powod: 'wysyłka hurtem', potwierdzonaSciezka: true }
    expect(bladParametrow('STATUS', p)).toBeNull()
    vi.stubEnv('EKRANY_PRACA', '1')
    const osoba = { id: 'u-szef', uprawnienia: PRAWA }
    const wa = await wykonajPozycje(db, 'STATUS', p, a.id, osoba)
    const wb = await wykonajPozycje(db, 'STATUS', p, b.id, osoba)
    expect(wa).toMatchObject({ ok: true, komunikat: 'Status zmieniony.' })
    expect(wb).toMatchObject({ ok: false, komunikat: expect.stringMatching(/Brakuje towaru/) })
    expect([await stan(a.id), await stan(b.id)]).toEqual(['DO_WYSLANIA', 'ZBIERANIE'])
  })
})

const statusFirmy = async (id: string) => (await db.order.findUniqueOrThrow({ where: { id }, select: { companyStatus: true } })).companyStatus

describe('bramki i odmowy serwera', () => {
  it('konto poza trybem pracy: odmowa bez zmian i bez śladu', async () => {
    await firma(['DO_WYSLANIA'], { magazynKompletora: true })
    const { id } = await wZbieraniu()
    await db.channelConfig.updateMany({ where: { channel: 'WOO', channelAccountId: 'sd' }, data: { statusMode: 'CIEN' } })
    expect(await zmien(id, 'S:DO_WYSLANIA')).toMatchObject({ blad: expect.stringMatching(/trybie PRACA/), zmiana: false })
    expect(await stan(id)).toBe('ZBIERANIE')
    expect(await db.orderEvent.count({ where: { orderId: id, kind: STATUS_SCIEZKA } })).toBe(0)
  })

  it('anulowanie tą drogą, status firmy cudzego przewoźnika i nieaktywny: odrzucone', async () => {
    await firma(['DO_WYSLANIA'], { magazynKompletora: true })
    const { id } = await wZbieraniu()
    await db.orderStatusDef.create({ data: { key: 'gotowe-allegro', name: 'Gotowe Allegro', baseStatus: 'DO_WYSLANIA', carriers: ['ALLEGRO'] } })
    await db.orderStatusDef.create({ data: { key: 'stary', name: 'Stary status', baseStatus: 'DO_WYSLANIA', active: false } })
    expect((await zmien(id, 'S:ANULOWANE')).blad).toBe('Nieznany status.')
    expect((await zmien(id, 'S:F:gotowe-allegro')).blad).toMatch(/nie pasuje do przewoźnika/)
    expect((await zmien(id, 'S:F:stary')).blad).toMatch(/Tego statusu firma już nie ma/)
    expect(await stan(id)).toBe('ZBIERANIE')
    expect(await db.invoiceAttempt.count({ where: { orderId: id } })).toBe(0)
  })
})

describe('podgląd: pewna odmowa bez formularza', () => {
  it('braki przed spakowaniem: odmowa z przyciskiem „Spakuj”', async () => {
    await firma(['DO_WYSLANIA'], { magazynKompletora: true })
    const { id } = await wZbieraniu({ brak: true })
    const p = await podgladSciezki(db, id, 'DO_WYSLANIA')
    expect(p).toMatchObject({ odmowa: expect.stringMatching(/Brakuje towaru \(1 pozycja\)/), akcja: { etykieta: 'Spakuj' } })
  })
  it('nieopłacone i „Do wyjaśnienia”: odmowa z właściwym przyciskiem; wykonanie też odmawia', async () => {
    await firma(['DO_WYSLANIA'], { magazynKompletora: true })
    const { id } = await wZbieraniu({ nieoplacone: true })
    expect(await stan(id)).toBe('NOWE')
    expect(await podgladSciezki(db, id, 'DO_WYSLANIA')).toMatchObject({ odmowa: expect.stringMatching(/nieopłacone/), akcja: { etykieta: 'Oznacz jako opłacone' } })
    expect((await zmien(id, 'S:DO_WYSLANIA')).blad).toMatch(/nieopłacone/)
    const b = await wZbieraniu()
    expect(await zmien(b.id, 'DO_WYJASNIENIA')).toMatchObject({ blad: null, zmiana: true })
    expect(await podgladSciezki(db, b.id, 'DO_WYSLANIA')).toMatchObject({ odmowa: expect.stringMatching(/Do wyjaśnienia/), akcja: { etykieta: 'Wyjaśnione' } })
  })
})

describe('aktywny cel a decyzje człowieka', () => {
  it('anulowanie przy aktywnym celu: cel i status firmy znikają, automat nic nie robi', async () => {
    await firma(['DO_WYSLANIA'])
    const { id } = await wZbieraniu()
    await zmien(id, 'S:F:DO_WYSLANIA')
    expect((await flagi(id))['celSciezki']).toMatchObject({ aktywny: true })
    expect(await zmien(id, 'ANULOWANE')).toMatchObject({ blad: null })
    expect(await flagi(id)).toMatchObject({ celSciezki: null, statusFirmySciezki: null })
    expect(await automat()).toMatchObject({ przeprowadzone: 0, czeka: 0, odmowy: 0 })
    expect(await dokonczStatusyFirmySciezki(db)).toEqual({ przypisane: 0, zdjete: 0, bledy: 0 })
    expect(await db.alert.count({ where: { kind: SCIEZKA_ZATRZYMANA } })).toBe(0)
  })

  it('okno stanowiska: czeka, a cofnięcie „Zebrane” → „Do realizacji” zdejmuje cel; po zamknięciu okna automat nic nie pakuje', async () => {
    await firma(['DO_WYSLANIA'], { magazynKompletora: true })
    const { id } = await wZbieraniu()
    await moveOrder(db, id, 'ZEBRANE', { actorId: 'user:zbieracz' })
    expect((await otworzZamowienie(db, id, { userId: 'u-pakowacz' })).typ).toBe('ok')
    const w = await zmien(id, 'S:DO_WYSLANIA')
    expect(w).toMatchObject({ blad: null, kod: 'OKNO_STANOWISKA', info: expect.stringMatching(/najpóźniej po 30 minutach/) })
    expect((await flagi(id))['celSciezki']).toMatchObject({ aktywny: true, cel: 'DO_WYSLANIA', kod: 'OKNO_STANOWISKA' })
    expect(await zmien(id, 'DO_REALIZACJI')).toMatchObject({ blad: null, zmiana: true })
    expect((await flagi(id))['celSciezki']).toBeNull()
    await db.packDrill.updateMany({ where: { orderId: id }, data: { startedAt: new Date(Date.now() - 31 * 60_000) } })
    expect(await automat()).toMatchObject({ przeprowadzone: 0 })
    expect(await stan(id)).toBe('DO_REALIZACJI')
    expect(await db.reservation.count({ where: { orderId: id, state: { in: ['CONSUMING', 'CONSUMED'] } } })).toBe(0)
  })

  it('okno stanowiska porzucone: po 30 minutach automat dokańcza ścieżkę, status firmy przypisany', async () => {
    await firma(['DO_WYSLANIA'], { magazynKompletora: true })
    const { id } = await wZbieraniu()
    expect((await otworzZamowienie(db, id, { userId: 'u-pakowacz' })).typ).toBe('ok')
    expect(await zmien(id, 'S:F:DO_WYSLANIA')).toMatchObject({ kod: 'OKNO_STANOWISKA' })
    expect(await stan(id)).toBe('ZBIERANIE')
    await db.packDrill.updateMany({ where: { orderId: id }, data: { startedAt: new Date(Date.now() - 31 * 60_000) } })
    expect(await automat()).toMatchObject({ przeprowadzone: 1 })
    expect(await stan(id)).toBe('DO_WYSLANIA')
    expect(await dokonczStatusyFirmySciezki(db)).toMatchObject({ przypisane: 1 })
    expect(await statusFirmy(id)).toBe('DO_WYSLANIA')
  })

  it('dwie równoległe ścieżki na jednym zamówieniu: jedno spakowanie i jeden rozchód', async () => {
    await firma(['WYSLANE'], { magazynKompletora: true })
    const { id } = await wZbieraniu()
    const w = await Promise.all([zmien(id, 'S:WYSLANE'), zmien(id, 'S:WYSLANE')])
    expect(w.every((x) => x.blad === null)).toBe(true)
    expect(await stan(id)).toBe('WYSLANE')
    expect(await db.orderEvent.count({ where: { orderId: id, kind: 'SPAKOWANE' } })).toBe(1)
    expect(await db.reservation.count({ where: { orderId: id, state: 'CONSUMED' } })).toBe(1)
    expect(await db.invoiceAttempt.count({ where: { orderId: id } })).toBeLessThanOrEqual(1)
  })
})

describe('akcja masowa w tle i izolacja firm', () => {
  it('uprawnienie odebrane po zleceniu: w tle odmowa per zamówienie, nic się nie zmienia', async () => {
    await firma(['DO_WYSLANIA'], { magazynKompletora: true })
    vi.stubEnv('EKRANY_PRACA', '1')
    const email = 'szef-a425@example.invalid'
    const u = await createUserWithHash(sys, { email, name: email, passwordHash: 'x' })
    // właściciel ma zawsze wszystko (odebrane uprawnienia go nie dotyczą): osoba z biura z nadanymi uprawnieniami
    await grantMembership(sys, { email, organizationId: ORG_A, role: 'BIURO', permissions: ['zamowienia.status_dowolny', 'zamowienia.status_sciezka'] })
    const { id } = await wZbieraniu()
    const akcja = await zlecWTle(db, 'STATUS', { status: 'S:DO_WYSLANIA', powod: 'wysyłka hurtem', potwierdzonaSciezka: true }, [id], u.id)
    await grantMembership(sys, { email, organizationId: ORG_A, role: 'BIURO', permissions: ['zamowienia.status_dowolny'] })
    await wykonajWTle(db, { akcja })
    expect(await stanAkcji(db, akcja, u.id)).toMatchObject({ stan: 'GOTOWE', ok: 0, bledy: 1 })
    expect(await stan(id)).toBe('ZBIERANIE')
    expect(await db.invoiceAttempt.count({ where: { orderId: id } })).toBe(0)
  })

  it('druga firma nie widzi i nie wykona ścieżki zamówienia firmy A', async () => {
    await firma(['DO_WYSLANIA'])
    const { id } = await wZbieraniu()
    expect((await zmienStatus(dbB, { orderId: id, status: 'S:DO_WYSLANIA', powod: 'próba z innej firmy', userId: 'u-obcy', uprawnienia: PRAWA, potwierdzonaSciezka: true }, ENV)).blad).toBe('Nie ma takiego zamówienia.')
    expect(await podgladSciezki(dbB, id, 'DO_WYSLANIA')).toBeNull()
    await zmien(id, 'S:F:DO_WYSLANIA')
    await db.order.update({ where: { id }, data: { flags: { ...(await flagi(id)), celSciezki: null } } })
    expect(await dokonczStatusyFirmySciezki(dbB)).toEqual({ przypisane: 0, zdjete: 0, bledy: 0 })
    expect((await flagi(id))['statusFirmySciezki']).toMatchObject({ aktywny: true })
    expect(await stan(id)).toBe('SPAKOWANE')
  })
})

// ——— faktura, której Kompletor sam nie wystawi (obca waluta, faktura z innego systemu) ———

/** Kopia zamówienia z kanału w danej walucie (tak, jak zostawia ją odczyt kanału). */
async function wWalucie(id: string, currency: string): Promise<void> {
  // waluta zamówienia to kolumna `Order.currency` (odczyt kanału zapisuje ją przy przyjęciu); kopia ma tę samą
  await db.order.update({ where: { id }, data: { currency } })
  const o = await db.order.findUniqueOrThrow({ where: { id }, select: { channel: true, channelAccountId: true, externalId: true } })
  const klucz = { organizationId_channel_channelAccountId_externalId: { organizationId: ORG_A, channel: o.channel, channelAccountId: o.channelAccountId, externalId: o.externalId } }
  const dane = { channel: o.channel, channelAccountId: o.channelAccountId, externalId: o.externalId, revision: '1', channelStatus: 'READY_FOR_PROCESSING', lifecycle: 'OPEN', paymentState: 'PAID', totalGross: 60, currency, lineCount: 1, warnings: [], createdAtChannel: T0, firstSeenAt: T0, lastSeenAt: T0, orderId: id }
  await db.channelOrderSnapshot.upsert({ where: klucz, update: { currency, orderId: id }, create: dane as never })
}

async function dokumenty(faktury: Record<string, unknown>): Promise<void> {
  const org = await sys.organization.findUniqueOrThrow({ where: { id: ORG_A }, select: { settings: true } })
  await sys.organization.update({ where: { id: ORG_A }, data: { settings: { ...(org.settings as object), faktury } as never } })
}

describe('podgląd: faktura, której Kompletor sam nie wystawi', () => {
  it('obca waluta przy magazynie Kompletora z „Dokument przed wysyłką”: zdanie mówi, że faktury nie będzie, status przechodzi dalej', async () => {
    await firma(['DO_WYSLANIA'], { magazynKompletora: true })
    await dokumenty({ program: 'wfirma', przedWysylka: true, fakturyWlaczone: true })
    const { id } = await wZbieraniu()
    await wWalucie(id, 'CZK')
    const p = await podgladSciezki(db, id, 'DO_WYSLANIA')
    expect(p).toMatchObject({ odmowa: null, uwagi: [] })
    expect(p!.kroki[0]!.opis).toMatch(/Kompletor nie wystawi tu faktury: Zamówienie w CZK: wystaw fakturę ręcznie/)
    expect(p!.kroki[0]!.opis).not.toMatch(/Wystawi fakturę/)
    expect(p!.kroki[1]!.opis).toMatch(/Status przejdzie dalej bez faktury z Kompletora\./)
    expect(p!.kroki[1]!.opis).not.toMatch(/po jej wystawieniu/)
    // podgląd mówi prawdę: status przechodzi od razu, faktury nie ma
    expect(await zmien(id, 'S:DO_WYSLANIA')).toMatchObject({ blad: null, info: null })
    expect(await stan(id)).toBe('DO_WYSLANIA')
    expect(await db.invoiceAttempt.count({ where: { orderId: id, state: 'ISSUED' } })).toBe(0)
  })
  it('lustro programu księgowego z obcą walutą: pewna odmowa z powodem zamiast formularza', async () => {
    await firma(['DO_WYSLANIA'])
    const { id } = await wZbieraniu()
    await wWalucie(id, 'EUR')
    const p = await podgladSciezki(db, id, 'DO_WYSLANIA')
    expect(p!.odmowa).toMatch(/^Kompletor nie wystawi tu faktury: Zamówienie w EUR: .* Wydanie towaru czeka na fakturę, więc ścieżka nie dojdzie dalej niż „Spakowane”\. Co zrobić: wystaw fakturę ręcznie/)
    expect(p!.odmowa).not.toMatch(/[—–]/)
    // ścieżka do samego „Spakowane” nie czeka na wydanie: bez odmowy, z prawdziwym zdaniem o fakturze
    await firma(['SPAKOWANE', 'DO_WYSLANIA'])
    const s = await podgladSciezki(db, id, 'SPAKOWANE')
    expect(s).toMatchObject({ odmowa: null })
    expect(s!.kroki[0]!.opis).toMatch(/Kompletor nie wystawi tu faktury: Zamówienie w EUR/)
  })
  it('faktura z innego systemu: spakowanie odrzucone z góry; po „Pakuj mimo…” odmowa wydania z powodem', async () => {
    await firma(['DO_WYSLANIA'])
    const { id } = await wZbieraniu()
    await db.orderEvent.create({ data: { orderId: id, kind: 'FAKTURA_BL', actorId: 'system:test', data: { docId: 'FV 7/11/2026' } } })
    expect((await podgladSciezki(db, id, 'DO_WYSLANIA'))!.odmowa).toMatch(/fakturę FV 7\/11\/2026 wystawioną w BaseLinkerze, Kompletor wstrzymał pakowanie/)
    await db.order.update({ where: { id }, data: { flags: { ...(await flagi(id)), pakujMimoFakturyBl: true } } })
    expect((await podgladSciezki(db, id, 'DO_WYSLANIA'))!.odmowa).toMatch(/^Kompletor nie wystawi tu faktury: zamówienie ma fakturę z BaseLinkera \(FV 7\/11\/2026\), druga nie powstanie\. Wydanie towaru czeka/)
  })
})

describe('status firmy obok ścieżki', () => {
  it('„Do realizacji” po zdjęciu celu: czekający status firmy schodzi przy najbliższym przebiegu', async () => {
    await firma(['DO_WYSLANIA'])
    const { id } = await wZbieraniu()
    await db.order.update({ where: { id }, data: { status: 'DO_REALIZACJI', flags: { ...(await flagi(id)), statusFirmySciezki: { aktywny: true, klucz: 'DO_WYSLANIA', cel: 'DO_WYSLANIA' } } } })
    expect(await dokonczStatusyFirmySciezki(db)).toEqual({ przypisane: 0, zdjete: 1, bledy: 0 })
    expect((await flagi(id))['statusFirmySciezki']).toBeNull()
  })
  it('pusty plan ze statusem firmy: przypisanie zostawia wpis w historii', async () => {
    await firma(['DO_WYSLANIA'], { magazynKompletora: true })
    const { id } = await wZbieraniu()
    await zmien(id, 'S:DO_WYSLANIA')
    await db.order.update({ where: { id }, data: { companyStatus: null } })
    expect(await zmien(id, 'S:F:DO_WYSLANIA')).toMatchObject({ blad: null })
    expect(await statusFirmy(id)).toBe('DO_WYSLANIA')
    const ev = await db.orderEvent.findMany({ where: { orderId: id, kind: STATUS_SCIEZKA, data: { path: ['statusFirmy'], equals: 'DO_WYSLANIA' } } })
    expect(ev).toHaveLength(1)
    expect(ev[0]!.actorId).toBe('user:u-szef')
  })
})
