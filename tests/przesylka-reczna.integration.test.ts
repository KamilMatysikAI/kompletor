// Paczka nadana poza Kompletorem: numer nadania wpisany ręcznie to przesyłka zamówienia (lib/wysylka/reczna.ts).
// Wpis w „Spakowane” i „Do wysłania” bez zmiany statusu, „Wysłane” z numerem w jednej transakcji, numer do kanału raz
// i do maila, poprawka i wycofanie, druga przesyłka przy istniejącej, śledzenie i lista przesyłek, zgodność wstecz
// (numer tylko w zdarzeniu „Wysłane”), uprawnienia. Dane fikcyjne, zero połączeń zewnętrznych.
import { afterAll, beforeEach, describe, expect, it } from 'vitest'
import type { Prisma } from '@prisma/client'
import { fakeDefinition, FakeChannelState } from '@/lib/adaptery/falszywy'
import { AdapterRegistry } from '@/lib/adaptery/rejestr'
import { permissionsOf } from '@/lib/auth/uprawnienia'
import { historiaZamowienia } from '@/lib/karta/historia'
import { wykonajZapisy, zaplanujZapisy } from '@/lib/kanaly/zapis-host'
import { sledzeniePrzesylek } from '@/lib/pakowanie/wyslane-po-przyjezdzie'
import { przesylkaDoMaila } from '@/lib/poczta/wysylka'
import { stanCoDalej } from '@/lib/praca/dane'
import { wykonajPrzejscie } from '@/lib/praca/wykonaj'
import { ingestOrder } from '@/lib/rdzen/zamowienia'
import { SORT_PRZESYLEK_DOMYSLNY, stronaPrzesylek } from '@/lib/wysylka/lista'
import { powodEtykietyPrzesylki, POWOD_RECZNA_ETYKIETA } from '@/lib/wysylka/masowo-progi'
import { anulujPrzesylke, utworzPrzesylke, widokPrzesylki } from '@/lib/wysylka/nadanie'
import { bramkaRecznej, poprawNumerRecznie, RECZNA_KEY, stanRecznej, wpiszNumerRecznie, wycofajReczna } from '@/lib/wysylka/reczna'
import { protokolPrzesylek } from '@/lib/wysylka/protokol'
import { doWyslaniaPoFakturze } from '@/lib/worker/zadania'
import { ORG_A, testDb, truncateAll } from './db'
import { ACC, order, product, seedBase, T0 } from './rdzen-fixtures'

const db = testDb()
afterAll(() => db.$disconnect())

const ENV = { EKRANY_PRACA: '1' }
const DEPS = { env: ENV }
const WLASCICIEL = permissionsOf({ role: 'WLASCICIEL', permissions: [], deniedPermissions: [] })
const MAGAZYN = permissionsOf({ role: 'MAGAZYN', permissions: [], deniedPermissions: [] })
const BIURO = permissionsOf({ role: 'BIURO', permissions: [], deniedPermissions: [] })
const SD = ACC.WOO_SD
const NUMER = 'TEST-0000-1111'
const NUMER2 = 'TEST00002222'

async function zamowienie(status: 'SPAKOWANE' | 'DO_WYSLANIA' | 'DO_REALIZACJI' | 'WYSLANE' = 'SPAKOWANE', extra: Prisma.OrderUpdateInput = {}): Promise<string> {
  const a = await product(db, `P-${Math.random().toString(36).slice(2, 8)}`, 5)
  const r = await ingestOrder(db, order([{ productId: a, qty: 1 }]), { now: T0 })
  await db.order.update({ where: { id: r.orderId! }, data: { status, carrier: 'DPD', ...extra } })
  return r.orderId!
}
const status = async (id: string) => (await db.order.findUniqueOrThrow({ where: { id } })).status
const wpisz = (id: string, numer: string, przewoznik = 'DPD', userId = 'u-test') => wpiszNumerRecznie(db, { orderId: id, numer, przewoznik, userId }, DEPS)
const klik = (id: string, akcja: string, o: { nadanie?: string; przewoznikNadania?: string; uprawnienia?: ReadonlySet<string> } = {}) =>
  wykonajPrzejscie(db, { orderId: id, akcja, userId: 'u-test', uprawnienia: o.uprawnienia ?? WLASCICIEL, nadanie: o.nadanie, przewoznikNadania: o.przewoznikNadania }, ENV)
const reczne = (id: string) => db.shipment.findMany({ where: { orderId: id, adapterKey: RECZNA_KEY }, orderBy: { createdAt: 'asc' } })

let state: FakeChannelState
let registry: AdapterRegistry

beforeEach(async () => {
  await truncateAll(db)
  await seedBase(db)
  await db.channelConfig.updateMany({ where: SD, data: { statusMode: 'PRACA' } })
  // przewoźnicy z reguł firmy: lista „Przewoźnik paczki”
  await db.carrierRule.create({ data: { priority: 980, pattern: 'test-nic-nie-pasuje-dpd', carrier: 'DPD', shippingModule: 'BRAK' } })
  await db.carrierRule.create({ data: { priority: 981, pattern: 'test-nic-nie-pasuje-inpost', carrier: 'PACZKOMATY', shippingModule: 'BRAK' } })
  state = new FakeChannelState()
  registry = new AdapterRegistry([fakeDefinition(state, 'WOO')])
})

describe('wpisanie numeru bez zmiany statusu', () => {
  it('„Spakowane”: przesyłka ręczna UTWORZONA, status bez zmian, zdarzenie i zgłoszenie numeru do kanału', async () => {
    const id = await zamowienie('SPAKOWANE')
    const w = await wpisz(id, 'TEST 0000 1111')
    expect(w).toMatchObject({ wynik: 'ZAPISANA', istniala: false })
    expect(await status(id)).toBe('SPAKOWANE')
    const [s] = await reczne(id)
    expect(s).toMatchObject({ state: 'UTWORZONA', adapterKey: RECZNA_KEY, carrier: 'DPD', trackingNumber: 'TEST00001111', externalRef: null, labelCiphertext: null, extraNo: 0, requestedBy: 'u-test' })
    expect(await db.orderEvent.count({ where: { orderId: id, kind: 'PRZESYLKA_RECZNA' } })).toBe(1)
    expect(await db.orderEvent.count({ where: { orderId: id, kind: { in: ['WYSLANE', 'DO_WYSLANIA', 'PRZESYLKA_UTWORZONA'] } } })).toBe(0)
    expect(await db.auditLog.count({ where: { entity: 'NUMER_NADANIA_GOTOWY', entityId: s!.id } })).toBe(1)
    // podwójne kliknięcie: ta sama przesyłka, bez drugiego zdarzenia
    expect(await wpisz(id, 'TEST00001111')).toMatchObject({ wynik: 'ZAPISANA', istniala: true })
    expect(await reczne(id)).toHaveLength(1)
    expect(await db.orderEvent.count({ where: { orderId: id, kind: 'PRZESYLKA_RECZNA' } })).toBe(1)
  })

  it('„Do wysłania”: tak samo; widok bloku „Przesyłka” zna przesyłkę ręczną (przewoźnik, numer, link, kto i kiedy)', async () => {
    const id = await zamowienie('DO_WYSLANIA')
    expect(await wpisz(id, NUMER2)).toMatchObject({ wynik: 'ZAPISANA' })
    expect(await status(id)).toBe('DO_WYSLANIA')
    const v = await widokPrzesylki(db, id)
    expect(v).toMatchObject({ stan: 'UTWORZONA', numer: NUMER2, moznaAnulowac: false, doSprawdzenia: false, etykieta: false, reczna: { przewoznik: 'DPD' } })
    expect(v!.link).toBe(`https://tracktrace.dpd.com.pl/parcelDetails?typ=1&p1=${NUMER2}`)
    // „inny przewoźnik”: bez linku śledzenia
    const id2 = await zamowienie('DO_WYSLANIA')
    expect(await wpisz(id2, 'TEST00003333', '')).toMatchObject({ wynik: 'ZAPISANA' })
    expect(await widokPrzesylki(db, id2)).toMatchObject({ link: null, reczna: { przewoznik: 'inny przewoźnik' } })
  })

  it('bramka: przed spakowaniem i po „Wysłane” nie, odbiór osobisty nie dotyczy, konto w podglądzie nie, zły numer i przewoźnik spoza listy nie', async () => {
    const przed = await zamowienie('DO_REALIZACJI')
    expect(await wpisz(przed, NUMER)).toMatchObject({ wynik: 'ODMOWA', powod: expect.stringMatching(/po spakowaniu/) })
    expect((await stanRecznej(db, przed, DEPS)).wpis).toBeNull()
    expect((await stanRecznej(db, await zamowienie('SPAKOWANE'), DEPS)).wpis).toMatchObject({ powod: null, domyslny: 'DPD' })
    const osobisty = await zamowienie('SPAKOWANE', { carrier: 'OSOBISTY' })
    expect(await bramkaRecznej(db, osobisty, DEPS)).toMatchObject({ nieDotyczy: true })
    const id = await zamowienie('SPAKOWANE')
    expect(await wpisz(id, 'ab')).toMatchObject({ wynik: 'ODMOWA', powod: expect.stringMatching(/od 4 do 40 znaków/) })
    expect(await wpisz(id, NUMER, 'GLS')).toMatchObject({ wynik: 'ODMOWA', powod: expect.stringMatching(/Przewoźnik paczki/) })
    await db.channelConfig.updateMany({ where: SD, data: { statusMode: 'CIEN' } })
    expect(await wpisz(id, NUMER)).toMatchObject({ wynik: 'ODMOWA', powod: expect.stringMatching(/Tylko podgląd/) })
    expect(await reczne(id)).toHaveLength(0)
  })

  it('ten sam numer na innym zamówieniu firmy (wspólna paczka): bez potwierdzenia nic się nie zapisuje, z potwierdzeniem przesyłka i zapis do kanału przy obu', async () => {
    await db.channelConfig.update({ where: { organizationId_channel_channelAccountId: { organizationId: ORG_A, ...SD } }, data: { adapterKey: 'fake.v1', trackingMode: 'PRACA', config: { zapisWlaczony: true } } })
    const a = await zamowienie('SPAKOWANE')
    const b = await zamowienie('SPAKOWANE')
    const extA = (await db.order.findUniqueOrThrow({ where: { id: a } })).externalId
    expect(await wpisz(a, NUMER)).toMatchObject({ wynik: 'ZAPISANA' })
    expect(await wpisz(b, NUMER)).toMatchObject({ wynik: 'POTWIERDZ', zamowienie: extA, powod: expect.stringContaining(`zamówienie ${extA}`) })
    expect(await reczne(b)).toHaveLength(0)
    expect(await wpiszNumerRecznie(db, { orderId: b, numer: NUMER, przewoznik: 'DPD', userId: 'u-test', wspolnaPaczka: 'on' }, DEPS)).toMatchObject({ wynik: 'ZAPISANA', istniala: false })
    expect((await db.orderEvent.findFirstOrThrow({ where: { orderId: b, kind: 'PRZESYLKA_RECZNA' } })).data).toMatchObject({ wspolnaPaczkaZ: extA })
    // unikalność zapisu numeru do kanału jest per zamówienie: drugie zamówienie dostaje swój zapis
    expect(await zaplanujZapisy(db, registry, { now: new Date() })).toMatchObject({ nadania: 2 })
    expect(await db.channelWrite.count({ where: { key: NUMER, kind: 'NADANIE', orderId: { in: [a, b] } } })).toBe(2)
  })
})

describe('„Wysłane”: numer w kanale i w mailu raz', () => {
  it('wpis w „Do wysłania”, potem „Wysłane” bez numeru: numer z przesyłki w mailu, w kanale jeden zapis', async () => {
    await db.channelConfig.update({ where: { organizationId_channel_channelAccountId: { organizationId: ORG_A, ...SD } }, data: { adapterKey: 'fake.v1', trackingMode: 'PRACA', config: { zapisWlaczony: true } } })
    const id = await zamowienie('DO_WYSLANIA')
    expect(await wpisz(id, NUMER)).toMatchObject({ wynik: 'ZAPISANA' })
    expect(await zaplanujZapisy(db, registry, { now: new Date() })).toMatchObject({ nadania: 1 })
    expect(await klik(id, 'wyslane')).toEqual({ blad: null, zmiana: true })
    expect(await status(id)).toBe('WYSLANE')
    expect(await zaplanujZapisy(db, registry, { now: new Date() })).toMatchObject({ nadania: 0 })
    expect(await db.channelWrite.findMany({ where: { orderId: id, kind: 'NADANIE' }, select: { key: true, carrier: true } })).toEqual([{ key: NUMER, carrier: 'DPD' }])
    // numer z myślnikiem nie idzie do adresu śledzenia w mailu (sam numer)
    expect(await przesylkaDoMaila(db, id)).toEqual({ numerPrzesylki: NUMER, linkSledzenia: null })
  })

  it('„Wysłane” z numerem w polu: przesyłka ręczna i status w jednej transakcji; numer z pola i z przesyłki = jeden zapis do kanału', async () => {
    await db.channelConfig.update({ where: { organizationId_channel_channelAccountId: { organizationId: ORG_A, ...SD } }, data: { adapterKey: 'fake.v1', trackingMode: 'PRACA', config: { zapisWlaczony: true } } })
    const id = await zamowienie('DO_WYSLANIA')
    expect(await klik(id, 'wyslane', { nadanie: '6000 0000 0000 0000 0000 0001', przewoznikNadania: 'PACZKOMATY' })).toEqual({ blad: null, zmiana: true })
    const numer = '600000000000000000000001'
    expect(await status(id)).toBe('WYSLANE')
    expect(await reczne(id)).toMatchObject([{ state: 'UTWORZONA', carrier: 'PACZKOMATY', trackingNumber: numer }])
    expect((await db.orderEvent.findFirstOrThrow({ where: { orderId: id, kind: 'WYSLANE' } })).data).toMatchObject({ nadanie: numer, przewoznikNadania: 'PACZKOMATY' })
    expect(await zaplanujZapisy(db, registry, { now: new Date() })).toMatchObject({ nadania: 1 })
    expect(await db.channelWrite.count({ where: { orderId: id, kind: 'NADANIE' } })).toBe(1)
    expect(await przesylkaDoMaila(db, id)).toEqual({ numerPrzesylki: numer, linkSledzenia: `https://inpost.pl/sledzenie-przesylek?number=${numer}` })
  })

  it('„Wysłane” odmówione przez rdzeń: przesyłka ręczna się nie zapisuje (transakcja)', async () => {
    const id = await zamowienie('DO_REALIZACJI')
    const w = await klik(id, 'wyslane', { nadanie: NUMER })
    expect(w.zmiana).toBe(false)
    expect(await reczne(id)).toHaveLength(0)
    expect(await db.auditLog.count({ where: { entity: 'NUMER_NADANIA_GOTOWY' } })).toBe(0)
  })
})

describe('poprawka, wycofanie i druga przesyłka', () => {
  it('poprawka: stara wycofana, nowa z nowym numerem, oczekujący zapis starego numeru zamknięty, historia z oboma numerami', async () => {
    await db.channelConfig.update({ where: { organizationId_channel_channelAccountId: { organizationId: ORG_A, ...SD } }, data: { adapterKey: 'fake.v1', trackingMode: 'PRACA', config: { zapisWlaczony: true } } })
    const id = await zamowienie('SPAKOWANE')
    await wpisz(id, NUMER)
    await zaplanujZapisy(db, registry, { now: new Date() })
    const [stara] = await reczne(id)
    const w = await poprawNumerRecznie(db, { orderId: id, shipmentId: stara!.id, numer: NUMER2, przewoznik: 'PACZKOMATY', userId: 'u-test' }, DEPS)
    expect(w).toMatchObject({ wynik: 'ZAPISANA', istniala: false })
    expect((await reczne(id)).map((s) => [s.state, s.trackingNumber, s.carrier])).toEqual([
      ['ANULOWANA', NUMER, 'DPD'],
      ['UTWORZONA', NUMER2, 'PACZKOMATY'],
    ])
    expect(await db.channelWrite.findFirstOrThrow({ where: { orderId: id, key: NUMER } })).toMatchObject({ state: 'WYSLANE', result: 'pominięte: przesyłka anulowana' })
    await zaplanujZapisy(db, registry, { now: new Date() })
    expect(await db.channelWrite.count({ where: { orderId: id, kind: 'NADANIE', key: NUMER2 } })).toBe(1)
    expect(await status(id)).toBe('SPAKOWANE')
    const opisy = (await historiaZamowienia(db, id)).map((h) => h.opis)
    expect(opisy.some((o) => o.includes(`${NUMER} → ${NUMER2}`))).toBe(true)
    // poprawka na numer innego zamówienia: cała transakcja cofnięta, stara przesyłka dalej aktywna
    const inne = await zamowienie('SPAKOWANE')
    await wpisz(inne, 'TEST-INNE-1')
    const [aktualna] = (await reczne(id)).filter((s) => s.state === 'UTWORZONA')
    expect(await poprawNumerRecznie(db, { orderId: id, shipmentId: aktualna!.id, numer: 'TEST-INNE-1', przewoznik: '', userId: 'u' }, DEPS)).toMatchObject({ wynik: 'POTWIERDZ' })
    expect((await reczne(id)).filter((s) => s.state === 'UTWORZONA').map((s) => s.trackingNumber)).toEqual([NUMER2])
  })

  it('wycofanie: przesyłka znika z bloku, numer nie idzie do kanału, API bez numeru; potem można utworzyć z modułu albo wpisać inny', async () => {
    await db.channelConfig.update({ where: { organizationId_channel_channelAccountId: { organizationId: ORG_A, ...SD } }, data: { adapterKey: 'fake.v1', trackingMode: 'PRACA', config: { zapisWlaczony: true } } })
    const id = await zamowienie('DO_WYSLANIA')
    await wpisz(id, NUMER)
    const [s] = await reczne(id)
    expect(await wycofajReczna(db, { orderId: id, shipmentId: s!.id, userId: 'u-test' }, DEPS)).toMatchObject({ wynik: 'WYCOFANA' })
    expect(await wycofajReczna(db, { orderId: id, shipmentId: s!.id, userId: 'u-test' }, DEPS)).toMatchObject({ wynik: 'ODMOWA' })
    expect(await widokPrzesylki(db, id)).toBeNull()
    expect(await zaplanujZapisy(db, registry, { now: new Date() })).toMatchObject({ nadania: 0 })
    expect((await db.orderEvent.findFirstOrThrow({ where: { orderId: id, kind: 'PRZESYLKA_RECZNA_WYCOFANA' } })).data).toMatchObject({ nadanie: '', wycofaneNadanie: NUMER })
    expect(await przesylkaDoMaila(db, id)).toEqual({ numerPrzesylki: null, linkSledzenia: null })
    expect(await wpisz(id, NUMER2)).toMatchObject({ wynik: 'ZAPISANA' })
  })

  it('druga przesyłka przy istniejącej ręcznej: wpis innego numeru, „Wysłane” z innym numerem i „Utwórz przesyłkę” odmawiają; anulowanie u przewoźnika odsyła do „Wycofaj”', async () => {
    const id = await zamowienie('DO_WYSLANIA')
    await wpisz(id, NUMER)
    expect(await wpisz(id, NUMER2)).toMatchObject({ wynik: 'ODMOWA', powod: expect.stringMatching(/popraw go albo wycofaj/) })
    expect(await klik(id, 'wyslane', { nadanie: NUMER2 })).toMatchObject({ zmiana: false, blad: expect.stringMatching(/popraw go albo wycofaj/) })
    expect(await status(id)).toBe('DO_WYSLANIA')
    expect(await utworzPrzesylke(db, { orderId: id, userId: 'u' }, DEPS)).toMatchObject({ wynik: 'UTWORZONA', istniala: true })
    const [s] = await reczne(id)
    expect(await anulujPrzesylke(db, s!.id, { userId: 'u', deps: DEPS })).toMatchObject({ wynik: 'ODMOWA', komunikat: expect.stringMatching(/Wycofaj numer/) })
    // pole przy „Wysłane” pokazuje numer przesyłki zamiast pustego pola; ten sam numer przy „Wysłane” przechodzi
    expect((await stanCoDalej(db, id, WLASCICIEL, ENV))?.przesylka).toEqual({ numer: NUMER, przewoznik: 'DPD', reczna: true, wTrakcie: false })
    expect(await klik(id, 'wyslane', { nadanie: NUMER })).toEqual({ blad: null, zmiana: true })
    expect(await reczne(id)).toHaveLength(1)
  })

  it('przesyłka z modułu już jest: wpis ręczny odmawia (najpierw anuluj)', async () => {
    const id = await zamowienie('DO_WYSLANIA')
    await db.shipment.create({ data: { orderId: id, packageNo: 1, reference: 'mod-1', state: 'UTWORZONA', adapterKey: 'dpd.services.zapis.v1', carrier: 'DPD', externalRef: 'X1', trackingNumber: 'MOD000001' } })
    expect(await wpisz(id, NUMER)).toMatchObject({ wynik: 'ODMOWA', powod: expect.stringMatching(/najpierw ją anuluj/) })
    expect((await stanCoDalej(db, id, WLASCICIEL, ENV))?.przesylka).toMatchObject({ numer: 'MOD000001', reczna: false })
  })
})

describe('śledzenie, lista przesyłek, etykieta, protokół', () => {
  it('śledzenie u przewoźnika pomija przesyłkę ręczną (bez identyfikatora u przewoźnika); lista ma konto „Nadane poza Kompletorem”', async () => {
    const id = await zamowienie('DO_WYSLANIA')
    await wpisz(id, NUMER)
    await db.shipment.updateMany({ where: { orderId: id }, data: { createdAt: new Date(Date.now() - 3 * 3600_000) } })
    const w = await sledzeniePrzesylek(db, { env: ENV })
    expect(w.sprawdzone).toBe(0)
    expect((await reczne(id))[0]!.trackedAt).toBeNull()
    const lista = await stronaPrzesylek(db, {}, { sort: SORT_PRZESYLEK_DOMYSLNY, pomin: 0, ile: 10 })
    expect(lista.wiersze).toHaveLength(1)
    expect(lista.wiersze[0]).toMatchObject({ numer: NUMER, przewoznik: 'DPD', konto: { nazwa: 'Nadane poza Kompletorem (numer wpisany ręcznie)', nadawanie: false } })
    expect(powodEtykietyPrzesylki({ mozeMagazyn: true, wylaczone: 'nadawanie wyłączone', stan: 'UTWORZONA', etykieta: false, reczna: true })).toBe(POWOD_RECZNA_ETYKIETA)
    const p = await protokolPrzesylek(db, [lista.wiersze[0]!.id], { nazwa: 'Test' })
    expect(p.pominiete).toEqual([])
  })
})

describe('zgodność wstecz i uprawnienia', () => {
  it('numer tylko w zdarzeniu „Wysłane” (sprzed przesyłek ręcznych), obok nieudanej próby modułu: blok pokazuje numer zamiast błędu', async () => {
    const id = await zamowienie('WYSLANE')
    await db.shipment.create({ data: { orderId: id, packageNo: 1, reference: 'blad-1', state: 'BLAD', adapterKey: 'allegro.wysylam.zapis.v1', carrier: 'ALLEGRO', lastError: 'odmowa przewoźnika (test)' } })
    await db.orderEvent.create({ data: { orderId: id, kind: 'WYSLANE', actorId: 'user:u-test', data: { z: 'DO_WYSLANIA', na: 'WYSLANE', nadanie: 'STARY000123', przewoznikNadania: 'DPD' } } })
    const r = await stanRecznej(db, id, DEPS)
    expect(r.wpis).toBeNull()
    expect(r.zeZdarzenia).toMatchObject({ numer: 'STARY000123', przewoznik: 'DPD', link: 'https://tracktrace.dpd.com.pl/parcelDetails?typ=1&p1=STARY000123' })
    // numer, który ma przesyłka (np. anulowana z modułu), nie udaje paczki nadanej poza Kompletorem
    await db.shipment.create({ data: { orderId: id, packageNo: 1, reference: 'anul-1', state: 'ANULOWANA', adapterKey: 'dpd.services.zapis.v1', carrier: 'DPD', trackingNumber: 'STARY000123' } })
    expect((await stanRecznej(db, id, DEPS)).zeZdarzenia).toBeNull()
  })

  it('uprawnienia: numer przy „Wysłane” ma Biuro (zmiana statusu), wpis w bloku wymaga stanowiska (akcja serwera); Magazyn ma oba', () => {
    expect(BIURO.has('zamowienia.przejscia')).toBe(true)
    expect(BIURO.has('pakowanie.stanowisko')).toBe(false)
    expect(MAGAZYN.has('pakowanie.stanowisko') && MAGAZYN.has('zamowienia.przejscia')).toBe(true)
  })
})

describe('zapis numeru do kanału przy poprawce, przewoźnik „Allegro” i przewoźnik zamówienia', () => {
  const SRC = { env: {}, envFallback: false }
  const kanal = (acc: { channel: 'WOO' | 'ALLEGRO' | 'EMPIK'; channelAccountId: string }, adapterKey: string) =>
    db.channelConfig.update({ where: { organizationId_channel_channelAccountId: { organizationId: ORG_A, ...acc } }, data: { adapterKey, statusMode: 'PRACA', trackingMode: 'PRACA', config: { zapisWlaczony: true } } })
  const zapisy = (id: string) => db.channelWrite.findMany({ where: { orderId: id, kind: 'NADANIE' }, select: { key: true, carrier: true, state: true } })
  const wyslij = async () => {
    await zaplanujZapisy(db, registry, { now: new Date() })
    await wykonajZapisy(db, { registry, secrets: SRC, now: new Date() })
  }
  const zKanalu = async (id: string) => state.trackings.get((await db.order.findUniqueOrThrow({ where: { id } })).externalId) ?? []

  it('poprawka samego przewoźnika, gdy zapis numeru czeka: ten sam wiersz z nowym przewoźnikiem, numer wychodzi do kanału', async () => {
    await kanal(SD, 'fake.v1')
    const id = await zamowienie('SPAKOWANE')
    await wpisz(id, NUMER, 'DPD')
    await zaplanujZapisy(db, registry, { now: new Date() })
    const [s] = await reczne(id)
    expect(await poprawNumerRecznie(db, { orderId: id, shipmentId: s!.id, numer: NUMER, przewoznik: 'PACZKOMATY', userId: 'u-test' }, DEPS)).toMatchObject({ wynik: 'ZAPISANA', istniala: false })
    expect(await zapisy(id)).toEqual([{ key: NUMER, carrier: 'PACZKOMATY', state: 'OCZEKUJE' }])
    await wyslij()
    expect(await zKanalu(id)).toMatchObject([{ number: NUMER, carrier: 'PACZKOMATY' }])
  })

  it('poprawka samego przewoźnika, gdy numer już wyszedł: numer nie idzie drugi raz, zapis wraca do kolejki z nowym przewoźnikiem (kanał decyduje, czy przyjmie)', async () => {
    await kanal(SD, 'fake.v1')
    const id = await zamowienie('SPAKOWANE')
    await wpisz(id, NUMER, 'DPD')
    await wyslij()
    expect(await zKanalu(id)).toHaveLength(1)
    const [s] = await reczne(id)
    await poprawNumerRecznie(db, { orderId: id, shipmentId: s!.id, numer: NUMER, przewoznik: 'PACZKOMATY', userId: 'u-test' }, DEPS)
    expect(await zapisy(id)).toEqual([{ key: NUMER, carrier: 'PACZKOMATY', state: 'OCZEKUJE' }])
    await wyslij()
    expect(await zapisy(id)).toEqual([{ key: NUMER, carrier: 'PACZKOMATY', state: 'WYSLANE' }])
    // atrapa kanału, jak Allegro i Woo, nie dopisuje drugi raz numeru, który już ma
    expect(await zKanalu(id)).toHaveLength(1)
  })

  it('wycofanie i ponowny wpis tego samego numeru: zamknięty zapis wraca do kolejki, numer wychodzi do kanału', async () => {
    await kanal(SD, 'fake.v1')
    const id = await zamowienie('DO_WYSLANIA')
    await wpisz(id, NUMER, 'DPD')
    await zaplanujZapisy(db, registry, { now: new Date() })
    const [s] = await reczne(id)
    await wycofajReczna(db, { orderId: id, shipmentId: s!.id, userId: 'u-test' }, DEPS)
    expect(await zapisy(id)).toMatchObject([{ state: 'WYSLANE' }])
    expect(await wpisz(id, NUMER, 'PACZKOMATY')).toMatchObject({ wynik: 'ZAPISANA', istniala: false })
    expect(await zapisy(id)).toEqual([{ key: NUMER, carrier: 'PACZKOMATY', state: 'OCZEKUJE' }])
    await wyslij()
    expect(await zKanalu(id)).toMatchObject([{ number: NUMER, carrier: 'PACZKOMATY' }])
  })

  it('„Allegro” nie jest przewoźnikiem paczki nadanej poza Kompletorem; przy „Wysyłam z Allegro” wybór wymagany, zapis numeru do Allegro z przewoźnikiem paczki', async () => {
    await db.carrierRule.create({ data: { priority: 982, pattern: 'test-nic-nie-pasuje-allegro', carrier: 'ALLEGRO', shippingModule: 'WYSYLAM_Z_ALLEGRO' } })
    registry = new AdapterRegistry([fakeDefinition(state, 'WOO'), fakeDefinition(state, 'ALLEGRO', 'fake.allegro.v1')])
    await kanal(ACC.ALLEGRO, 'fake.allegro.v1')
    const a = await ingestOrder(db, order([{ productId: await product(db, 'P-AL-1', 5), qty: 1 }], { channel: 'ALLEGRO' }), { now: T0 })
    const id = a.orderId!
    await db.order.update({ where: { id }, data: { status: 'SPAKOWANE', carrier: 'ALLEGRO', shippingModule: 'WYSYLAM_Z_ALLEGRO' } })
    const b = await bramkaRecznej(db, id, DEPS)
    expect(b).toMatchObject({ domyslny: '', wymagaWyboru: true })
    expect(b!.przewoznicy.map((x) => x.carrier)).not.toContain('ALLEGRO')
    expect(await wpisz(id, NUMER, 'ALLEGRO')).toMatchObject({ wynik: 'ODMOWA', powod: expect.stringMatching(/Przewoźnik paczki/) })
    expect(await wpisz(id, NUMER, '')).toMatchObject({ wynik: 'ODMOWA', powod: expect.stringMatching(/Wysyłam z Allegro/) })
    expect(await wpisz(id, NUMER, 'DPD')).toMatchObject({ wynik: 'ZAPISANA' })
    await wyslij()
    expect(await zapisy(id)).toEqual([{ key: NUMER, carrier: 'DPD', state: 'WYSLANE' }])
    expect(await zKanalu(id)).toMatchObject([{ number: NUMER, carrier: 'DPD' }])
    // „Wysłane” z numerem: bez wyboru odmowa; „inny przewoźnik” wybrany jawnie = do Allegro „BRAK” (inny), nie ALLEGRO
    const c = await ingestOrder(db, order([{ productId: await product(db, 'P-AL-2', 5), qty: 1 }], { channel: 'ALLEGRO' }), { now: T0 })
    await db.order.update({ where: { id: c.orderId! }, data: { status: 'DO_WYSLANIA', carrier: 'ALLEGRO', shippingModule: 'WYSYLAM_Z_ALLEGRO' } })
    expect(await klik(c.orderId!, 'wyslane', { nadanie: NUMER2 })).toMatchObject({ zmiana: false, blad: expect.stringMatching(/Wysyłam z Allegro/) })
    expect(await klik(c.orderId!, 'wyslane', { nadanie: NUMER2, przewoznikNadania: 'ALLEGRO' })).toMatchObject({ zmiana: false })
    expect(await klik(c.orderId!, 'wyslane', { nadanie: NUMER2, przewoznikNadania: 'BRAK' })).toEqual({ blad: null, zmiana: true })
    await zaplanujZapisy(db, registry, { now: new Date() })
    expect(await zapisy(c.orderId!)).toMatchObject([{ key: NUMER2, carrier: 'BRAK' }])
  })

  it('„Wysłane” z numerem bez wyboru przewoźnika: Woo, Allegro i Empik dostają przewoźnika zamówienia, jak przed przesyłkami ręcznymi', async () => {
    registry = new AdapterRegistry([fakeDefinition(state, 'WOO'), fakeDefinition(state, 'ALLEGRO', 'fake.allegro.v1'), fakeDefinition(state, 'EMPIK', 'fake.empik.v1')])
    await kanal(SD, 'fake.v1')
    await kanal(ACC.ALLEGRO, 'fake.allegro.v1')
    await kanal(ACC.EMPIK, 'fake.empik.v1')
    const ids: string[] = []
    for (const [i, ch] of (['WOO_SD', 'ALLEGRO', 'EMPIK'] as const).entries()) {
      const r = await ingestOrder(db, order([{ productId: await product(db, `P-K-${i}`, 5), qty: 1 }], { channel: ch }), { now: T0 })
      await db.order.update({ where: { id: r.orderId! }, data: { status: 'DO_WYSLANIA', carrier: 'PACZKOMATY' } })
      expect(await klik(r.orderId!, 'wyslane', { nadanie: `TEST-K-${i}` })).toEqual({ blad: null, zmiana: true })
      ids.push(r.orderId!)
    }
    await zaplanujZapisy(db, registry, { now: new Date() })
    for (const id of ids) expect(await zapisy(id)).toMatchObject([{ carrier: 'PACZKOMATY' }])
    // przesyłka ręczna zapisana jako „inny przewoźnik”, mail bez linku (przewoźnik paczki nieznany)
    expect(await reczne(ids[0]!)).toMatchObject([{ carrier: 'BRAK' }])
    expect((await przesylkaDoMaila(db, ids[0]!)).linkSledzenia).toBeNull()
  })

  it('„Wysłane” z numerem innego zamówienia: bez potwierdzenia odmowa z numerem tamtego zamówienia, z potwierdzeniem przechodzi', async () => {
    const a = await zamowienie('DO_WYSLANIA')
    const b = await zamowienie('DO_WYSLANIA')
    const extA = (await db.order.findUniqueOrThrow({ where: { id: a } })).externalId
    await wpisz(a, NUMER)
    expect(await klik(b, 'wyslane', { nadanie: NUMER })).toMatchObject({ zmiana: false, blad: expect.stringContaining(`zamówienie ${extA}`) })
    expect(await status(b)).toBe('DO_WYSLANIA')
    expect(await reczne(b)).toHaveLength(0)
    expect(await wykonajPrzejscie(db, { orderId: b, akcja: 'wyslane', userId: 'u-test', uprawnienia: WLASCICIEL, nadanie: NUMER, wspolnaPaczka: 'on' }, ENV)).toEqual({ blad: null, zmiana: true })
    expect(await reczne(b)).toMatchObject([{ trackingNumber: NUMER, state: 'UTWORZONA' }])
  })

  it('status po wpisaniu numeru: „Spakowane” z dokumentem sprzedaży i przesyłką ręczną przechodzi samo do „Do wysłania”, nie do „Wysłane”', async () => {
    const id = await zamowienie('SPAKOWANE')
    // towar wydany przy pakowaniu, dokument sprzedaży wystawiony (warunki przejścia „Do wysłania”)
    await db.reservation.updateMany({ where: { orderId: id }, data: { state: 'CONSUMED' } })
    await db.invoiceAttempt.create({ data: { orderId: id, packageNo: 1, attemptNo: 1, idExternal: `${id}/1/1`, state: 'ISSUED', wfirmaDocId: 'FV/T/1' } })
    expect(await doWyslaniaPoFakturze(db, new Date(), { odrzucone: new Map() })).toBe(0)
    await wpisz(id, NUMER)
    expect(await doWyslaniaPoFakturze(db, new Date(), { odrzucone: new Map() })).toBe(1)
    expect(await status(id)).toBe('DO_WYSLANIA')
  })
})
