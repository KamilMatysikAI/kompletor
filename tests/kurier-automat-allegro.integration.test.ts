// Automat „Zamawiaj kuriera automatycznie” dla modułu po przesyłkach (Wysyłam z Allegro): okno zbierania, przesyłki
// po przyjętym odbiorze, godzina graniczna z harmonogramu, odmowa z alertem, równoległe przebiegi, ręczne „nie
// przyjął”, informacja na pasku przy wyłączonym automacie. Baza testowa i atrapa zapisu Allegro
// (tests/allegro-zapis-atrapa.ts), dane fikcyjne, zero połączeń z prawdziwym Allegro.
//
// Zegar: automat liczy czas z `deps.now` (tu stała chwila), a zamówienie odbioru zapisuje chwilę odczytu listy z zegara
// bazy (prawdziwy czas). W produkcji to ten sam zegar; test po każdym przebiegu przestawia createdAt nowych wierszy
// na chwilę testu (`zegarJedenDlaWszystkich`).
import { afterAll, beforeEach, describe, expect, it } from 'vitest'
import { ALLEGRO_SECRETS as S } from '@/lib/adaptery/allegro'
import { writeAccountSecrets } from '@/lib/adaptery/rotacja-sekretow'
import { ingestOrder } from '@/lib/rdzen/zamowienia'
import { setSecret } from '@/lib/sekrety'
import { AUTOMAT_ID } from '@/lib/wysylka/kurier-regula'
import { ALERT_KURIERA_AUTOMAT, RECZNIE, stanZamawianiaKuriera, zamowKuriera, zamowKurieraAutomatycznie, type DepsKuriera } from '@/lib/wysylka/zamowienie-kuriera'
import { API, AUTH, FAKE_CLIENT_ID, FAKE_CLIENT_SECRET, FakeAllegroZapis, UA } from './allegro-zapis-atrapa'
import { ORG_A, ORG_B, testDb, testSystemDb, truncateAll } from './db'
import { NADAWCA_TESTOWY } from './dpd-atrapa'
import { order, product, seedBase } from './rdzen-fixtures'

const db = testDb()
const sys = testSystemDb()
afterAll(async () => {
  await db.$disconnect()
  await sys.$disconnect()
})

const DZIS = '2026-11-23' // poniedziałek
/** Chwila w czasie polskim (zima, UTC+1). */
const o = (hm: string, dzien = DZIS) => new Date(`${dzien}T${hm}:00+01:00`)
const ENV = { APP_ENCRYPTION_KEY: '0'.repeat(64), EKRANY_PRACA: '1', CUSTOMER_DATA_KEYS: `1:${'3'.repeat(64)}`, CUSTOMER_LOOKUP_KEY: 'c'.repeat(64) }
const SCOPE = { channel: 'ALLEGRO' as const, channelAccountId: 'allegro' }
const KEY = 'allegro.wysylam.zapis.v1'
const P = (n: number) => `00000000-0000-4000-9000-${String(n).padStart(12, '0')}`

let fake: FakeAllegroZapis
let teraz = o('09:00')
const deps = (): DepsKuriera => ({ fetch: fake.fetch, env: ENV, secrets: { env: ENV, envFallback: false }, now: () => teraz, http: { pollDelayMs: 0, minIntervalMs: 0 } })
const komendy = () => fake.writes().filter((w) => w.includes('/pickups/create-commands') && w.startsWith('POST'))
const alerty = () => db.alert.findMany({ where: { kind: ALERT_KURIERA_AUTOMAT }, orderBy: { createdAt: 'asc' } })

async function zegarJedenDlaWszystkich() {
  await db.courierPickupOrder.updateMany({ where: { createdAt: { gt: teraz } }, data: { createdAt: teraz } })
}
async function automat(o2: { o?: string } = {}) {
  if (o2.o) teraz = o(o2.o)
  const w = await zamowKurieraAutomatycznie(db, deps())
  await zegarJedenDlaWszystkich()
  return w.find((x) => x.carrier === 'ALLEGRO')
}

async function firma(o2: { automat?: boolean; limit?: number; przewoznikOdbioru?: string } = {}) {
  await db.carrierRule.updateMany({ where: { carrier: 'ALLEGRO' }, data: { shippingModule: 'WYSYLAM_Z_ALLEGRO', adapterKey: KEY, config: { zapisWlaczony: true } } })
  await sys.organization.update({ where: { id: ORG_A }, data: { settings: { nadawca: NADAWCA_TESTOWY, przewoznicy: { ustawienia: { allegro: { zamawianieKuriera: true, ...(o2.automat === false ? {} : { zamawianieKurieraAutomat: true }), ...(o2.limit ? { zamawianieKurieraAutomatLimit: o2.limit } : {}), ...(o2.przewoznikOdbioru ? { przewoznikOdbioru: o2.przewoznikOdbioru } : {}) } } } } } })
  // odbiór Allegro w dni robocze o 14:00, „wyślemy dziś do” 15:00 (godzina graniczna automatu)
  await db.carrierPickup.create({ data: { carrier: 'ALLEGRO', weekdays: [1, 2, 3, 4, 5], pickupMinute: 14 * 60, promiseUntilMinute: 15 * 60, active: true } })
}

let nr = 0
async function przesylka(id: string, utworzona: string, o2: { dzien?: string; konto?: string } = {}) {
  const pid = await product(db, `HERB-${++nr}-${Math.random().toString(36).slice(2, 6)}`, 50)
  const form = `29a8e3c0-7f1b-11ef-9d6f-${String(nr).padStart(12, '0')}`
  const r = await ingestOrder(db, order([{ productId: pid, qty: 1, unitPriceGross: 30 }], { channel: 'ALLEGRO', externalId: form, paymentState: 'PAID', paymentMethod: 'ONLINE' }), { now: o('08:00') })
  await db.order.update({ where: { id: r.orderId! }, data: { status: 'SPAKOWANE', ...(o2.konto ? { channelAccountId: o2.konto } : {}) } })
  await db.shipment.create({ data: { orderId: r.orderId!, packageNo: 1, reference: `ref-${r.orderId}`, state: 'UTWORZONA', adapterKey: KEY, carrier: 'ALLEGRO', weightKg: 1.5, externalRef: id, createdAt: o(utworzona, o2.dzien) } })
  fake.wys.shipments.set(id, { id, carrier: 'ALLEGRO', canceledDate: null, packages: [{ waybill: `A00${id.slice(-3)}` }] })
}

beforeEach(async () => {
  await truncateAll(db)
  await seedBase(db)
  teraz = o('09:00')
  fake = new FakeAllegroZapis()
  fake.base.clock = () => teraz.getTime()
  await db.channelConfig.updateMany({ where: SCOPE, data: { statusMode: 'PRACA', config: { apiUrl: API, authUrl: AUTH, userAgent: UA } } })
  await setSecret(db, S.clientId, FAKE_CLIENT_ID, ENV, SCOPE)
  await setSecret(db, S.clientSecret, FAKE_CLIENT_SECRET, ENV, SCOPE)
  const pair = fake.base.issuePair()
  await writeAccountSecrets(db, SCOPE, { [S.access]: pair.access, [S.refresh]: pair.refresh, [S.expiresAt]: new Date(o('09:00').getTime() + 30 * 86_400_000).toISOString() }, ENV)
})

describe('automat Wysyłam z Allegro: włącznik', () => {
  it('bez „Zamawiaj kuriera automatycznie” nic nie zamawia; pasek mówi o przesyłkach po przyjętym odbiorze', async () => {
    await firma({ automat: false })
    await przesylka(P(1), '08:00')
    expect(await automat({ o: '12:00' })).toBeUndefined()
    expect(komendy()).toEqual([])
    // przyjęty odbiór o 11:00 i nowa przesyłka po nim
    await db.courierPickupOrder.create({ data: { carrier: 'ALLEGRO', adapterKey: KEY, accountKey: 'allegro', pickupDay: DZIS, attempt: 1, reference: 'ref-reczny', state: 'ZAMOWIONY', fromMinute: 14 * 60, toMinute: 16 * 60, parcels: 1, weightKg: 1.5, requestedBy: 'u-test', requestedName: 'Magazyn Test', createdAt: o('11:00') } })
    await przesylka(P(2), '12:30')
    teraz = o('13:00')
    const k = (await stanZamawianiaKuriera(db, deps())).get('ALLEGRO')
    expect(k?.automat).toBeNull()
    expect(k?.informacja).toContain('1 przesyłka powstała po zamówieniu odbioru')
  })
})

describe('automat Wysyłam z Allegro: zamawianie', () => {
  it('okno zbierania: przed godziną od pierwszej przesyłki czeka, potem jedno zamówienie z kompletem; kolejny przebieg nic nie wysyła', async () => {
    await firma()
    await przesylka(P(1), '09:00')
    await przesylka(P(2), '09:20')
    expect(await automat({ o: '09:30' })).toMatchObject({ decyzja: 'CZEKA' })
    expect(((await stanZamawianiaKuriera(db, deps())).get('ALLEGRO'))?.automat?.opis).toContain('automat zamówi je o 10:00')
    expect(komendy()).toEqual([])
    expect(await automat({ o: '10:00' })).toMatchObject({ decyzja: 'ZAMOW', wynik: 'ZAMOWIONY' })
    expect(fake.pickups).toHaveLength(1)
    expect(fake.pickups[0]!['shipmentIds']).toEqual([P(1), P(2)])
    const w = await db.courierPickupOrder.findMany()
    expect(w).toEqual([expect.objectContaining({ state: 'ZAMOWIONY', requestedBy: 'automat', parcels: 2 })])
    expect(await automat({ o: '10:02' })).toMatchObject({ decyzja: 'CZEKA' })
    expect(await automat({ o: '11:30' })).toMatchObject({ decyzja: 'CZEKA' })
    expect(komendy()).toHaveLength(1)
  })

  it('przesyłki po przyjętym odbiorze: drugie zamówienie tylko z nowymi (najpóźniej pół godziny przed godziną graniczną)', async () => {
    await firma()
    await przesylka(P(1), '09:00')
    await automat({ o: '10:00' })
    await przesylka(P(2), '14:00')
    expect(await automat({ o: '14:20' })).toMatchObject({ decyzja: 'CZEKA' })
    expect((await stanZamawianiaKuriera(db, deps())).get('ALLEGRO')?.automat?.opis).toContain('1 przesyłka powstała po zamówieniu odbioru: automat zamówi ją o 14:30')
    expect(await automat({ o: '14:30' })).toMatchObject({ decyzja: 'ZAMOW', wynik: 'ZAMOWIONY' })
    expect(fake.pickups.map((p) => p['shipmentIds'])).toEqual([[P(1)], [P(2)]])
  })

  it('po godzinie granicznej przesyłki czekają na kolejny dzień odbioru i zamawiają się w nim', async () => {
    await firma()
    await przesylka(P(1), '15:20')
    expect(await automat({ o: '16:30' })).toMatchObject({ decyzja: 'CZEKA', powod: expect.stringContaining('w dniu odbioru od 07:00') })
    expect(komendy()).toEqual([])
    // następny dzień: śledzenie potwierdziło rano, że przesyłka dalej czeka (bez tego przesyłka z wczoraj się nie liczy)
    // po północy (udany odczyt w nocy) automat czeka na start dnia; trackedAt bez udanego odczytu nie wystarcza
    await db.shipment.updateMany({ data: { trackState: 'UTWORZONA', trackedAt: o('07:30', '2026-11-24') } })
    teraz = o('07:40', '2026-11-24')
    expect((await zamowKurieraAutomatycznie(db, deps())).find((x) => x.carrier === 'ALLEGRO')).toMatchObject({ decyzja: 'CZEKA', powod: expect.stringContaining('bez świeżego odczytu') })
    await db.shipment.updateMany({ data: { trackOkAt: o('00:30', '2026-11-24') } })
    teraz = o('00:40', '2026-11-24')
    expect((await zamowKurieraAutomatycznie(db, deps())).find((x) => x.carrier === 'ALLEGRO')).toMatchObject({ decyzja: 'CZEKA', powod: expect.stringContaining('od 07:00') })
    await db.shipment.updateMany({ data: { trackOkAt: o('07:30', '2026-11-24') } })
    fake.domyslneTerminy = [{ date: '2026-11-24', minTime: '12:00', maxTime: '16:00' }]
    teraz = o('08:00', '2026-11-24')
    expect((await zamowKurieraAutomatycznie(db, deps())).find((x) => x.carrier === 'ALLEGRO')).toMatchObject({ decyzja: 'ZAMOW', wynik: 'ZAMOWIONY' })
    expect(fake.pickups).toHaveLength(1)
  })

  it('przesyłka trwale odrzucana: po drugiej odmowie wyłączona z jednym alertem, reszta zamawiana normalnie', async () => {
    await firma()
    await przesylka(P(1), '09:00')
    fake.nextPickupOutcome = ['ERROR', 'ERROR']
    expect(await automat({ o: '10:00' })).toMatchObject({ decyzja: 'ZAMOW', wynik: 'BLAD' })
    expect(await db.courierPickupOrder.findMany()).toEqual([expect.objectContaining({ state: 'BLAD', requestedBy: 'automat', shipmentRefs: [P(1)] })])
    expect((await alerty()).map((a) => a.message)).toEqual([expect.stringContaining('Automat nie zamówił odbioru')])
    expect(await automat({ o: '10:02' })).toMatchObject({ decyzja: 'ZAMOW', wynik: 'BLAD' })
    expect(await automat({ o: '10:04' })).toMatchObject({ decyzja: 'CZEKA' })
    expect(komendy()).toHaveLength(2)
    const wyl = (await alerty()).filter((a) => a.message.includes('nie zamawia już odbioru przesyłki'))
    expect(wyl).toHaveLength(1)
    expect(wyl[0]!.message).toContain('29a8e3c0-7f1b-11ef-9d6f-')
    expect((await stanZamawianiaKuriera(db, deps())).get('ALLEGRO')?.automat?.opis).toContain('wymaga ręcznej decyzji')
    // nowa przesyłka jedzie normalnie, bez wyłączonej
    await przesylka(P(2), '10:10')
    expect(await automat({ o: '11:10' })).toMatchObject({ decyzja: 'ZAMOW', wynik: 'ZAMOWIONY' })
    expect(fake.pickups.map((p) => p['shipmentIds'])).toEqual([[P(2)]])
    expect((await alerty()).filter((a) => a.message.includes('nie zamawia już odbioru przesyłki'))).toHaveLength(1)
  })

  it('jedna odmowa grupy bez wskazania przesyłki: kolejna próba wysyła przesyłki osobno', async () => {
    await firma()
    await przesylka(P(1), '09:00')
    await przesylka(P(2), '09:05')
    fake.nextPickupOutcome = ['ERROR', 'SUCCESS', 'ERROR']
    expect(await automat({ o: '10:00' })).toMatchObject({ wynik: 'BLAD' })
    expect(await automat({ o: '10:02' })).toMatchObject({ decyzja: 'ZAMOW', wynik: 'ODBIORY' })
    expect(fake.pickups.map((p) => p['shipmentIds'])).toEqual([[P(1)]])
    // P(2) odrzucona drugi raz = wyłączona; automat nie staje (odmowa wyjaśniona przesyłką)
    expect(await automat({ o: '10:04' })).toMatchObject({ decyzja: 'CZEKA' })
    expect((await alerty()).filter((a) => a.message.includes('nie zamawia już odbioru przesyłki'))).toHaveLength(1)
  })

  it('błąd przejściowy (Allegro 503): ponowienie po odstępie, bez alertu odmowy i bez liczenia do limitu', async () => {
    await firma()
    await przesylka(P(1), '09:00')
    const zwykly = fake.fetch
    let awaria = true
    const zAwaria: typeof fake.fetch = (async (u: Parameters<typeof fake.fetch>[0], i?: Parameters<typeof fake.fetch>[1]) =>
      awaria && String(u).includes('/shipment-management/') ? new Response('{}', { status: 503 }) : zwykly(u, i)) as typeof fake.fetch
    const d = (): DepsKuriera => ({ ...deps(), fetch: zAwaria })
    teraz = o('10:00')
    expect((await zamowKurieraAutomatycznie(db, d())).find((x) => x.carrier === 'ALLEGRO')).toMatchObject({ decyzja: 'ZAMOW', wynik: 'ODMOWA' })
    teraz = o('10:02')
    expect((await zamowKurieraAutomatycznie(db, d())).find((x) => x.carrier === 'ALLEGRO')).toMatchObject({ decyzja: 'CZEKA', powod: expect.stringContaining('ponowi o 10:05') })
    expect(await alerty()).toEqual([])
    awaria = false
    teraz = o('10:06')
    expect((await zamowKurieraAutomatycznie(db, d())).find((x) => x.carrier === 'ALLEGRO')).toMatchObject({ decyzja: 'ZAMOW', wynik: 'ZAMOWIONY' })
  })

  it('limit przyjętych zamówień konta: po limicie automat nie zamawia, pasek to mówi', async () => {
    await firma({ limit: 1 })
    await przesylka(P(1), '09:00')
    expect(await automat({ o: '10:00' })).toMatchObject({ wynik: 'ZAMOWIONY' })
    await przesylka(P(2), '10:30')
    expect(await automat({ o: '11:40' })).toMatchObject({ decyzja: 'STOP', powod: expect.stringContaining('limit konta') })
    expect(komendy()).toHaveLength(1)
    expect((await stanZamawianiaKuriera(db, deps())).get('ALLEGRO')?.automat?.opis).toContain('limit konta')
  })

  // wczorajszy przyjęty odbiór z identyfikatorem w Allegro i listą przesyłek (dane fikcyjne)
  const wczorajszyOdbior = (requestedBy = AUTOMAT_ID) =>
    db.courierPickupOrder.create({ data: { carrier: 'ALLEGRO', adapterKey: KEY, accountKey: 'allegro#odbior:ALLEGRO', pickupDay: '2026-11-22', attempt: 1, reference: 'ref-wczoraj', state: 'ZAMOWIONY', fromMinute: 14 * 60, toMinute: 16 * 60, parcels: 1, weightKg: 1.5, requestedBy, requestedName: 'automat', checkSum: 'odbior-wczoraj', shipmentRefs: [P(1)], createdAt: o('10:00', '2026-11-22') } })

  it('przesyłka z wczorajszego przyjętego odbioru nie wchodzi do nowego zamówienia automatu (z naszego zapisu, bez odczytu odbioru w Allegro)', async () => {
    await firma()
    await przesylka(P(1), '16:00', { dzien: '2026-11-20' })
    await db.shipment.updateMany({ data: { trackState: 'UTWORZONA', trackOkAt: o('09:30') } })
    await wczorajszyOdbior()
    expect(await automat({ o: '10:00' })).toMatchObject({ decyzja: 'CZEKA' })
    expect(komendy()).toEqual([])
    // nowa przesyłka dziś: automat zamawia tylko ją i nie czyta wczorajszego odbioru
    await przesylka(P(2), '10:05')
    expect(await automat({ o: '11:05' })).toMatchObject({ decyzja: 'ZAMOW', wynik: 'ZAMOWIONY' })
    expect(fake.pickups.map((p) => p['shipmentIds'])).toEqual([[P(2)]])
    expect(fake.pickupReads).not.toContain('odbior-wczoraj')
  })

  it('ręczne „Zamów kuriera” i licznik paska bez zmian względem wczorajszego przyjętego odbioru: przesyłki liczone, stary identyfikator nie idzie do Allegro', async () => {
    await firma({ automat: false })
    await przesylka(P(1), '16:00', { dzien: '2026-11-20' })
    await wczorajszyOdbior('u-test')
    teraz = o('10:00')
    expect((await stanZamawianiaKuriera(db, deps())).get('ALLEGRO')?.paczki.liczba).toBe(1)
    const w = await zamowKuriera(db, { carrier: 'ALLEGRO', data: DZIS, odMin: 14 * 60, doMin: 16 * 60, liczba: 0, wagaKg: 0, userId: 'u-test', userName: 'Magazyn Test' }, deps())
    expect(w).toMatchObject({ wynik: 'ZAMOWIONY' })
    expect(fake.pickups.map((p) => p['shipmentIds'])).toEqual([[P(1)]])
    expect(fake.pickupReads).not.toContain('odbior-wczoraj')
  })

  it('etykieta ponowiona po błędzie (utworzona przed przyjętym odbiorem, poza jego listą): automat i „Zamów drugi raz” ją biorą', async () => {
    await firma({ automat: false })
    await przesylka(P(1), '09:00')
    await przesylka(P(2), '09:50')
    await db.courierPickupOrder.create({ data: { carrier: 'ALLEGRO', adapterKey: KEY, accountKey: 'allegro#odbior:ALLEGRO', pickupDay: DZIS, attempt: 1, reference: 'ref-10', state: 'ZAMOWIONY', fromMinute: 14 * 60, toMinute: 16 * 60, parcels: 1, weightKg: 1.5, requestedBy: 'u-test', requestedName: 'Magazyn Test', shipmentRefs: [P(1)], createdAt: o('10:00') } })
    teraz = o('10:40')
    expect((await stanZamawianiaKuriera(db, deps())).get('ALLEGRO')?.informacja).toContain('1 przesyłka powstała po zamówieniu odbioru')
    const w = await zamowKuriera(db, { carrier: 'ALLEGRO', data: DZIS, odMin: 14 * 60, doMin: 16 * 60, liczba: 0, wagaKg: 0, drugi: true, userId: 'u-test', userName: 'Magazyn Test' }, deps())
    expect(w).toMatchObject({ wynik: 'ZAMOWIONY' })
    expect(fake.pickups.map((p) => p['shipmentIds'])).toEqual([[P(2)]])
  })

  it('niewiadoma po wysłaniu komendy (przerwane zamawianie): automat zatrzymany dziś, bez nowej komendy', async () => {
    await firma()
    await przesylka(P(1), '09:00')
    await db.courierPickupOrder.create({ data: { carrier: 'ALLEGRO', adapterKey: KEY, accountKey: 'allegro#odbior:ALLEGRO', pickupDay: DZIS, attempt: 1, reference: 'ref-przerwane', state: 'TWORZENIE', fromMinute: 14 * 60, toMinute: 16 * 60, parcels: 1, weightKg: 1.5, requestedBy: AUTOMAT_ID, requestedName: 'automat', shipmentRefs: [P(1)], createdAt: o('09:59') } })
    await sys.$executeRaw`UPDATE "CourierPickupOrder" SET "updatedAt" = ${o('10:20')}`
    expect(await automat({ o: '10:30' })).toMatchObject({ decyzja: 'STOP' })
    expect(komendy()).toEqual([])
    expect(await db.courierPickupOrder.findFirst()).toMatchObject({ state: 'NIEJEDNOZNACZNY' })
    expect((await stanZamawianiaKuriera(db, deps())).get('ALLEGRO')?.automat?.opis).toContain('Automat zatrzymany dziś')
  })

  it('klik ręczny równolegle z automatem: jedno zamówienie odbioru', async () => {
    await firma()
    await przesylka(P(1), '09:00')
    teraz = o('10:00')
    await Promise.all([zamowKurieraAutomatycznie(db, deps()), zamowKuriera(db, { carrier: 'ALLEGRO', data: DZIS, odMin: 14 * 60, doMin: 16 * 60, liczba: 0, wagaKg: 0, userId: 'u-test', userName: 'Magazyn Test' }, deps())])
    expect(fake.pickups).toHaveLength(1)
  })

  it('dzień wolny: w sobotę automat nie zamawia, przesyłki czekają na poniedziałek', async () => {
    await firma()
    await przesylka(P(1), '09:00', { dzien: '2026-11-28' })
    teraz = o('11:00', '2026-11-28')
    expect((await zamowKurieraAutomatycznie(db, deps())).find((x) => x.carrier === 'ALLEGRO')).toMatchObject({ decyzja: 'CZEKA', powod: expect.stringContaining('na 30.11') })
    expect(komendy()).toEqual([])
  })

  it('dwa konta Allegro z przesyłkami czekającymi naraz: automat zatrzymany dziś z jednym alertem, bez komendy do Allegro', async () => {
    await firma()
    await przesylka(P(1), '09:00')
    await przesylka(P(2), '09:05', { konto: 'allegro-drugie' })
    expect(await automat({ o: '10:00' })).toMatchObject({ decyzja: 'STOP', powod: expect.stringContaining('kilku kontach Allegro') })
    expect(await automat({ o: '10:02' })).toMatchObject({ decyzja: 'STOP' })
    expect(komendy()).toEqual([])
    expect(await db.courierPickupOrder.count()).toBe(0)
    expect((await alerty()).filter((a) => a.message.includes('kilku kontach Allegro'))).toHaveLength(1)
  })

  it('dwie firmy: automat firmy A nie widzi i nie zapisuje niczego w firmie B', async () => {
    await firma()
    await przesylka(P(1), '09:00')
    const dbB = testDb({ organizationId: ORG_B })
    try {
      teraz = o('10:00')
      expect(await zamowKurieraAutomatycznie(dbB, deps())).toEqual([])
      expect(await automat({ o: '10:00' })).toMatchObject({ wynik: 'ZAMOWIONY' })
      expect(await dbB.courierPickupOrder.count()).toBe(0)
      expect(await dbB.alert.count()).toBe(0)
      expect(await db.courierPickupOrder.count()).toBe(1)
    } finally {
      await dbB.$disconnect()
    }
  })

  it('konto z samymi przesyłkami innego przewoźnika w Allegro (bez podjazdu): jeden odczyt, przewoźnik przy przesyłkach, bez zamówień, alertów i zatrzymania dnia', async () => {
    await firma()
    await przesylka(P(1), '09:00')
    await przesylka(P(2), '09:10')
    for (const id of [P(1), P(2)]) fake.wys.shipments.set(id, { id, carrier: 'INPOST', canceledDate: null, packages: [{ waybill: `A00${id.slice(-3)}` }] })
    expect(await automat({ o: '10:10' })).toMatchObject({ decyzja: 'ZAMOW', wynik: 'ODMOWA' })
    expect(await db.shipment.count({ where: { pickupCarrierKey: 'INPOST' } })).toBe(2)
    const odczyty = fake.requests.length
    for (const g of ['10:12', '11:00', '14:20']) expect(await automat({ o: g })).not.toMatchObject({ decyzja: 'ZAMOW' })
    // przesyłki z innym zapisanym przewoźnikiem nie wracają: żadnego kolejnego odczytu w Allegro
    expect(fake.requests.length).toBe(odczyty)
    expect(await alerty()).toEqual([])
    expect(komendy()).toEqual([])
    expect(await db.courierPickupOrder.count()).toBe(0)
    expect((await stanZamawianiaKuriera(db, deps())).get('ALLEGRO')).toMatchObject({ paczki: { liczba: 0 } })
    // nowa przesyłka Allegro One tego dnia: automat zamawia normalnie (dzień nie jest zatrzymany)
    await przesylka(P(3), '13:00')
    expect(await automat({ o: '14:05' })).toMatchObject({ decyzja: 'ZAMOW', wynik: 'ZAMOWIONY' })
    expect(fake.pickups.map((p) => p['shipmentIds'])).toEqual([[P(3)]])
  })

  it('przesyłki mieszane: odbiór tylko przesyłek Allegro One, inne dostają zapisanego przewoźnika i nie wracają do kolejnych zamówień', async () => {
    await firma()
    await przesylka(P(1), '09:00')
    await przesylka(P(2), '09:05')
    fake.wys.shipments.set(P(2), { id: P(2), carrier: 'INPOST', canceledDate: null, packages: [{ waybill: 'A00002' }] })
    expect(await automat({ o: '10:00' })).toMatchObject({ decyzja: 'ZAMOW', wynik: 'ZAMOWIONY' })
    expect(fake.pickups.map((p) => p['shipmentIds'])).toEqual([[P(1)]])
    expect(await db.shipment.findFirstOrThrow({ where: { externalRef: P(2) } })).toMatchObject({ pickupCarrierKey: 'INPOST' })
    await przesylka(P(3), '11:00')
    expect(await automat({ o: '14:30' })).toMatchObject({ decyzja: 'ZAMOW', wynik: 'ZAMOWIONY' })
    expect(fake.pickups.map((p) => p['shipmentIds'])).toEqual([[P(1)], [P(3)]])
    expect(await alerty()).toEqual([])
  })

  it('„*”: paczki każdego przewoźnika w automacie, osobny odbiór na przewoźnika; powtarzalna odmowa dla INPOST = jeden alert „nadaj w punkcie”, Allegro One jedzie dalej', async () => {
    await firma({ przewoznikOdbioru: '*' })
    const inpost = async (id: string, utworzona: string) => {
      await przesylka(id, utworzona)
      fake.wys.shipments.set(id, { id, carrier: 'INPOST', canceledDate: null, packages: [{ waybill: `A00${id.slice(-3)}` }] })
      // przewoźnik zapisany przy tworzeniu przesyłki (host nadania)
      await db.shipment.updateMany({ where: { externalRef: id }, data: { pickupCarrierKey: 'INPOST' } })
    }
    await inpost(P(1), '09:00')
    await przesylka(P(2), '09:05')
    await db.shipment.updateMany({ where: { externalRef: P(2) }, data: { pickupCarrierKey: 'ALLEGRO' } })
    // komendy w kolejności kluczy grup: ALLEGRO (przyjęty), INPOST (odmowa)
    fake.nextPickupOutcome = ['SUCCESS', 'ERROR', 'ERROR']
    expect(await automat({ o: '10:00' })).toMatchObject({ decyzja: 'ZAMOW', wynik: 'ODBIORY' })
    expect(fake.pickups.map((p) => p['shipmentIds'])).toEqual([[P(2)]])
    expect(komendy()).toHaveLength(2)
    await inpost(P(3), '10:01')
    expect(await automat({ o: '14:30' })).toMatchObject({ decyzja: 'ZAMOW' })
    expect(komendy()).toHaveLength(3)
    // drugie kliknięcie z odmową INPOST: przewoźnik wypada na dziś, bez alertu na każdą przesyłkę i bez zatrzymania konta
    expect(await automat({ o: '14:32' })).not.toMatchObject({ decyzja: 'STOP' })
    expect(komendy()).toHaveLength(3)
    const a = (await alerty()).map((x) => x.message)
    expect(a.filter((m) => m.includes('Allegro nie zamawia kuriera dla paczek INPOST (2 przesyłki), nadaj je w punkcie'))).toHaveLength(1)
    expect(a.filter((m) => m.includes('nie zamawia już odbioru przesyłki'))).toEqual([])
    expect(a.filter((m) => m.includes('zatrzymany'))).toEqual([])
    expect((await stanZamawianiaKuriera(db, deps())).get('ALLEGRO')?.automat?.opis).toContain('Allegro nie zamawia kuriera dla paczek INPOST')
  })

  it('„*”: zaległość u InPost (PICKUP_INPOST_DEBT_COLLECTION) wyłącza InPost po pierwszej odmowie, bez pojedynczych prób; Allegro One dalej, następny dzień od nowa', async () => {
    await firma({ przewoznikOdbioru: '*' })
    const inpost = async (id: string, utworzona: string, dzien?: string) => {
      await przesylka(id, utworzona, dzien ? { dzien } : {})
      fake.wys.shipments.set(id, { id, carrier: 'INPOST', canceledDate: null, packages: [{ waybill: `A00${id.slice(-3)}` }] })
      await db.shipment.updateMany({ where: { externalRef: id }, data: { pickupCarrierKey: 'INPOST' } })
    }
    const allegro = async (id: string, utworzona: string) => {
      await przesylka(id, utworzona)
      await db.shipment.updateMany({ where: { externalRef: id }, data: { pickupCarrierKey: 'ALLEGRO' } })
    }
    await inpost(P(1), '09:00')
    await inpost(P(2), '09:01')
    await allegro(P(3), '09:05')
    fake.pickupErrorCode = 'PICKUP_INPOST_DEBT_COLLECTION'
    // komendy w kolejności kluczy grup: ALLEGRO (przyjęty), INPOST (odmowa z zaległością)
    fake.nextPickupOutcome = ['SUCCESS', 'ERROR']
    expect(await automat({ o: '10:00' })).toMatchObject({ decyzja: 'ZAMOW', wynik: 'ODBIORY' })
    expect(komendy()).toHaveLength(2)
    // od razu jeden alert „sprawdź płatności”, bez alertu wiersza „automat spróbuje jeszcze raz”
    expect((await alerty()).map((x) => x.message)).toEqual([expect.stringContaining('InPost wstrzymał odbiory: zaległość na koncie u przewoźnika. Sprawdź płatności w InPost')])
    // nowe paczki obu przewoźników: zamówienie tylko Allegro One, żadnej komendy InPost (ani grupy, ani pojedynczych)
    await inpost(P(4), '10:01')
    await allegro(P(5), '10:02')
    expect(await automat({ o: '14:30' })).toMatchObject({ decyzja: 'ZAMOW' })
    expect(komendy()).toHaveLength(3)
    expect(fake.pickups.map((p) => p['shipmentIds'])).toEqual([[P(3)], [P(5)]])
    expect(await automat({ o: '14:32' })).not.toMatchObject({ decyzja: 'STOP', zatrzymany: true })
    expect(komendy()).toHaveLength(3)
    const a = (await alerty()).map((x) => x.message)
    expect(a).toHaveLength(1)
    expect(a[0]).toContain('InPost wstrzymał odbiory: zaległość na koncie u przewoźnika. Sprawdź płatności w InPost; do tego czasu Allegro nie zamówi kuriera dla tych paczek (2 przesyłki)')
    expect((await stanZamawianiaKuriera(db, deps())).get('ALLEGRO')?.automat?.opis).toContain('InPost wstrzymał odbiory')
    // dzień 2, zaległość trwa: jedna komenda InPost dla całej grupy (bez pojedynczych), jeden nowy alert dnia
    await inpost(P(6), '09:00', '2026-11-24')
    fake.nextPickupOutcome = ['ERROR']
    teraz = o('10:30', '2026-11-24')
    await automat()
    expect(komendy()).toHaveLength(4)
    expect(fake.pickups).toHaveLength(2)
    await automat({ o: '10:32' })
    expect(komendy()).toHaveLength(4)
    const a2 = (await alerty()).map((x) => x.message)
    expect(a2).toHaveLength(2)
    expect(a2[1]).toContain('InPost wstrzymał odbiory')
    // dzień 3, po spłacie: paczki InPost nie są wyłączone, jedzie jedna zwykła grupa ze wszystkimi
    fake.pickupErrorCode = null
    await inpost(P(7), '09:00', '2026-11-25')
    teraz = o('10:30', '2026-11-25')
    await automat()
    // dwie komendy: InPost i ponownie paczki Allegro One z dnia 1 (atrapa nie zmienia stanu przesyłek po odbiorze)
    expect(komendy()).toHaveLength(6)
    const zP7 = fake.pickups.filter((p) => (p['shipmentIds'] as string[]).includes(P(7)))
    expect(zP7.map((p) => [...(p['shipmentIds'] as string[])].sort())).toEqual([[P(1), P(2), P(4), P(6), P(7)].sort()])
    expect((await alerty()).map((x) => x.message).filter((m) => m.includes('nie zamawia już odbioru przesyłki') || m.includes('Automat nie zamówił'))).toEqual([])
  })

  it('zaległość przy pojedynczych po zwykłej odmowie: pierwsza pojedyncza z kodem zaległości, pozostałe tego przewoźnika nie wychodzą', async () => {
    await firma({ przewoznikOdbioru: '*' })
    for (const [i, hm] of [[1, '09:00'], [2, '09:01'], [3, '09:02']] as const) {
      await przesylka(P(i), hm)
      fake.wys.shipments.set(P(i), { id: P(i), carrier: 'INPOST', canceledDate: null, packages: [{ waybill: `A00${i}` }] })
      await db.shipment.updateMany({ where: { externalRef: P(i) }, data: { pickupCarrierKey: 'INPOST' } })
    }
    fake.nextPickupOutcome = ['ERROR']
    await automat({ o: '10:00' })
    expect(komendy()).toHaveLength(1)
    // druga próba dzieli na pojedyncze; pierwsza dostaje zaległość, dwie kolejne nie idą do Allegro
    fake.pickupErrorCode = 'PICKUP_INPOST_DEBT_COLLECTION'
    fake.nextPickupOutcome = ['ERROR']
    await automat({ o: '10:02' })
    expect(komendy()).toHaveLength(2)
    expect(fake.pickups).toEqual([])
    await automat({ o: '10:04' })
    expect(komendy()).toHaveLength(2)
    const a = (await alerty()).map((x) => x.message)
    expect(a).toHaveLength(2)
    expect(a.filter((m) => m.includes('Automat nie zamówił odbioru'))).toHaveLength(1)
    expect(a.filter((m) => m.includes('InPost wstrzymał odbiory'))).toHaveLength(1)
    expect((await stanZamawianiaKuriera(db, deps())).get('ALLEGRO')?.automat?.opis).not.toContain('zatrzymany')
  })

  it('jeden przewoźnik w „Przewoźnik odbioru”: zaległość bez zatrzymania konta, automat nie próbuje, pasek mówi o zaległości, ręczne „Zamów kuriera” działa', async () => {
    await firma({ przewoznikOdbioru: 'INPOST' })
    const inpost = async (id: string, utworzona: string) => {
      await przesylka(id, utworzona)
      fake.wys.shipments.set(id, { id, carrier: 'INPOST', canceledDate: null, packages: [{ waybill: `A00${id.slice(-3)}` }] })
      await db.shipment.updateMany({ where: { externalRef: id }, data: { pickupCarrierKey: 'INPOST' } })
    }
    await inpost(P(1), '09:00')
    fake.pickupErrorCode = 'PICKUP_INPOST_DEBT_COLLECTION'
    fake.nextPickupOutcome = ['ERROR']
    await automat({ o: '10:00' })
    expect(komendy()).toHaveLength(1)
    await inpost(P(2), '10:01')
    expect(await automat({ o: '11:30' })).not.toMatchObject({ decyzja: 'STOP', zatrzymany: true })
    expect(await automat({ o: '11:32' })).not.toMatchObject({ decyzja: 'ZAMOW' })
    expect(komendy()).toHaveLength(1)
    const opis = (await stanZamawianiaKuriera(db, deps())).get('ALLEGRO')?.automat?.opis ?? ''
    expect(opis).toContain('InPost wstrzymał odbiory')
    expect(opis).not.toContain('zamówi odbiór po pierwszej przesyłce')
    expect(opis).not.toContain('zatrzymany')
    expect((await alerty()).map((x) => x.message)).toEqual([expect.stringContaining('InPost wstrzymał odbiory')])
    // po spłacie ręczne zamówienie wychodzi
    fake.pickupErrorCode = null
    const w = await zamowKuriera(db, { carrier: 'ALLEGRO', data: DZIS, odMin: 14 * 60, doMin: 16 * 60, liczba: 0, wagaKg: 0, userId: 'u-test', userName: 'Magazyn Test' }, deps())
    expect(w).toMatchObject({ wynik: 'ZAMOWIONY' })
    expect(komendy()).toHaveLength(2)
  })

  it('zaległość przy przesyłce bez zapisanego przewoźnika: najwyżej dwie komendy przez kolejne przebiegi, potem automat zatrzymany', async () => {
    await firma()
    await przesylka(P(1), '09:00')
    fake.pickupErrorCode = 'PICKUP_INPOST_DEBT_COLLECTION'
    fake.nextPickupOutcome = ['ERROR', 'ERROR', 'ERROR', 'ERROR', 'ERROR']
    let ostatni
    for (const g of ['10:00', '10:10', '10:20', '10:30', '10:40']) ostatni = await automat({ o: g })
    expect(komendy().length).toBeLessThanOrEqual(2)
    expect(ostatni).toMatchObject({ decyzja: 'STOP' })
    expect((await stanZamawianiaKuriera(db, deps())).get('ALLEGRO')?.automat?.opis).toContain('zatrzymany')
  })

  it('odmowa bez wysłania (przesyłka anulowana w Allegro): jeden alert, ta sama lista nie wraca co przebieg', async () => {
    await firma()
    await przesylka(P(1), '09:00')
    fake.wys.shipments.set(P(1), { id: P(1), carrier: 'ALLEGRO', canceledDate: '2026-11-23T08:30:00Z', packages: [{ waybill: 'A00001' }] })
    expect(await automat({ o: '10:00' })).toMatchObject({ decyzja: 'ZAMOW', wynik: 'ODMOWA' })
    // anulowana to nie „inny przewoźnik”: bez zapisu przewoźnika (stan przesyłki rozstrzyga człowiek)
    expect(await db.shipment.count({ where: { pickupCarrierKey: { not: null } } })).toBe(0)
    expect(await automat({ o: '10:02' })).toMatchObject({ decyzja: 'CZEKA', powod: expect.stringContaining('poprzednia próba') })
    expect(await automat({ o: '10:30' })).toMatchObject({ decyzja: 'CZEKA' })
    expect(await alerty()).toHaveLength(1)
    expect(komendy()).toEqual([])
    expect(await db.courierPickupOrder.count()).toBe(0)
  })

  it('równoległe przebiegi: jedno zamówienie odbioru', async () => {
    await firma()
    await przesylka(P(1), '09:00')
    teraz = o('10:00')
    await Promise.all([zamowKurieraAutomatycznie(db, deps()), zamowKurieraAutomatycznie(db, deps()), zamowKurieraAutomatycznie(db, deps())])
    expect(fake.pickups).toHaveLength(1)
  })

  it('ręczne „nie przyjął” na ten dzień zatrzymuje automat', async () => {
    await firma()
    await db.courierPickupOrder.create({ data: { carrier: 'ALLEGRO', adapterKey: KEY, accountKey: 'allegro', pickupDay: DZIS, attempt: 1, reference: 'ref-reczny', state: 'BLAD', failureKind: RECZNIE, fromMinute: 14 * 60, toMinute: 16 * 60, parcels: 1, weightKg: 1.5, requestedBy: 'u-test', requestedName: 'Magazyn Test', createdAt: o('08:30') } })
    await przesylka(P(1), '09:00')
    expect(await automat({ o: '10:00' })).toMatchObject({ decyzja: 'STOP' })
    expect(komendy()).toEqual([])
  })
})
