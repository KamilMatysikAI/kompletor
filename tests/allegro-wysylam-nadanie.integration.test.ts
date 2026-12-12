// Wysyłam z Allegro wpięte w host przesyłek (lib/wysylka/nadanie.ts) na bazie testowej i atrapie
// zapisu Allegro (tests/allegro-zapis-atrapa.ts). Te same bramki co inni przewoźnicy (PRACA, moduł z nadawaniem,
// wyłącznik w regule), adapter na koncie Allegro zamówienia (te same tokeny co odczyt), jedna przesyłka przy powtórce
// i zgubionej odpowiedzi, numer nadania i etykieta, anulowanie z nową referencją dla następnej przesyłki.
// Dane fikcyjne, zero połączeń z prawdziwym Allegro.
import { afterAll, beforeEach, describe, expect, it } from 'vitest'
import type { OrderRecipient, PickupApplicability } from '@/lib/adaptery/kontrakt'
import { ALLEGRO_SECRETS as S } from '@/lib/adaptery/allegro'
import { defaultRegistry } from '@/lib/adaptery/domyslne'
import type { AdapterRegistry } from '@/lib/adaptery/rejestr'
import { writeAccountSecrets } from '@/lib/adaptery/rotacja-sekretow'
import { ordersByNumber } from '@/lib/api/zamowienia'
import { rekordZOdbiorcy } from '@/lib/klienci/rekord'
import { zapiszRekordKlienta } from '@/lib/klienci/zapis'
import { ingestOrder } from '@/lib/rdzen/zamowienia'
import { setSecret } from '@/lib/sekrety'
import { ALLEGRO_WYSYLAM_ZAPIS_KEY, commandIdUtworzenia, NAJDLUZSZE_UTWORZENIE_MS } from '@/lib/adaptery/allegro-wysylam-zapis'
import { adapterNadania, ANULOWANIE_AUDIT, anulujPrzesylke, bramkaNadania, regulaPoId, ROZSTRZYGNIECIE_AUDIT, rozstrzygnijRecznie, progZawieszenia, TWORZENIE_ZAWIESZONE_MS, utworzPrzesylke, widokPrzesylki, type DepsNadania, type ZlecenieNadania } from '@/lib/wysylka/nadanie'
import { NUMER_NADANIA_GOTOWY } from '@/lib/wysylka/zdarzenia'
import { sledzeniePrzesylek } from '@/lib/pakowanie/wyslane-po-przyjezdzie'
import { zapiszSledzeniePrzewoznikow } from '@/lib/wysylka/automaty'
import { zapiszProfilePaczek } from '@/lib/wysylka/profile-paczki-baza'
import { ustawNadaniePoPakowaniu } from '@/lib/wysylka/nadanie-po-pakowaniu'
import { packOrder } from '@/lib/rdzen/rozchod'
import { checkoutForm } from './allegro-atrapa'
import { defaultOption } from './allegro-wysylam-atrapa'
import { API, AUTH, deliveryProposal, FAKE_CLIENT_ID, FAKE_CLIENT_SECRET, FakeAllegroZapis, UA } from './allegro-zapis-atrapa'
import { ORG_A, testDb, testSystemDb, truncateAll } from './db'
import { order, product, seedBase, T0 } from './rdzen-fixtures'

const db = testDb()
const sys = testSystemDb()
afterAll(async () => {
  await db.$disconnect()
  await sys.$disconnect()
})

const FORM = '29a8e3c0-7f1b-11ef-9d6f-0d1c5b7a1e01'
const ENV = { APP_ENCRYPTION_KEY: '0'.repeat(64), EKRANY_PRACA: '1', CUSTOMER_DATA_KEYS: `1:${'3'.repeat(64)}`, CUSTOMER_LOOKUP_KEY: 'c'.repeat(64) }
const SCOPE = { channel: 'ALLEGRO' as const, channelAccountId: 'allegro' }
const ODBIORCA: OrderRecipient = {
  dostawa: { imieNazwisko: 'Anna Fikcyjna', firma: null, ulica: 'ul. Atrapowa 9', numerDomu: null, numerLokalu: null, kodPocztowy: '60-002', miasto: 'Poznań', kraj: 'PL', telefon: '+48 511 222 333', email: 'anna@example.test' },
  punktOdbioru: null,
  faktura: null,
  problemy: ['adres_bez_podzialu'],
}

let fake: FakeAllegroZapis
const deps = (): DepsNadania => ({ fetch: fake.fetch, env: ENV, secrets: { env: ENV, envFallback: false }, http: { pollDelayMs: 0, minIntervalMs: 0 } })

async function regula(o: { adapterKey?: string; zapisWlaczony?: boolean } = {}) {
  await db.carrierRule.updateMany({ where: { carrier: 'ALLEGRO' }, data: { shippingModule: 'WYSYLAM_Z_ALLEGRO', adapterKey: o.adapterKey ?? 'allegro.wysylam.zapis.v1', config: { zapisWlaczony: o.zapisWlaczony ?? true } } })
}

async function zamowienie(externalId = FORM): Promise<string> {
  const pid = await product(db, `HERB-${Math.random().toString(36).slice(2, 8)}`, 50)
  const r = await ingestOrder(db, order([{ productId: pid, qty: 1, unitPriceGross: 30 }], { channel: 'ALLEGRO', externalId, paymentState: 'PAID', paymentMethod: 'ONLINE' }), { now: T0 })
  await zapiszRekordKlienta(db, r.orderId!, rekordZOdbiorcy(ODBIORCA), { source: 'RECZNE', fetchedAt: T0, env: ENV })
  return r.orderId!
}

/** „Utwórz przesyłkę” z gabarytem A; ostrzeżenia robocze przyjęte jak przez człowieka (drugie kliknięcie). */
async function utworz(orderId: string) {
  const z: ZlecenieNadania = { orderId, gabaryt: 'ALLEGRO_A', userId: 'u-test' }
  const w = await utworzPrzesylke(db, z, deps())
  if (w.wynik === 'ODMOWA' && w.doPotwierdzenia) return utworzPrzesylke(db, { ...z, potwierdzoneOstrzezenia: w.doPotwierdzenia.map((d) => d.kod) }, deps())
  return w
}

beforeEach(async () => {
  await truncateAll(db)
  await seedBase(db)
  fake = new FakeAllegroZapis()
  fake.base.clock = () => T0.getTime()
  fake.wys.proposals.set(FORM, deliveryProposal(FORM))
  await db.channelConfig.updateMany({ where: SCOPE, data: { statusMode: 'PRACA', config: { apiUrl: API, authUrl: AUTH, userAgent: UA } } })
  await setSecret(db, S.clientId, FAKE_CLIENT_ID, ENV, SCOPE)
  await setSecret(db, S.clientSecret, FAKE_CLIENT_SECRET, ENV, SCOPE)
  const pair = fake.base.issuePair()
  await writeAccountSecrets(db, SCOPE, { [S.access]: pair.access, [S.refresh]: pair.refresh, [S.expiresAt]: new Date(T0.getTime() + 10 * 3600_000).toISOString() }, ENV)
})

describe('bramki', () => {
  it('„Sprawdź u przewoźnika” pojawia się dopiero po najgorszym czasie żywego utworzenia Wysyłam z Allegro', () => {
    // próg per moduł; Wysyłam z Allegro deklaruje najgorszy czas w manifeście, InPost i DPD zostają przy domyślnym
    expect(progZawieszenia(ALLEGRO_WYSYLAM_ZAPIS_KEY)).toBeGreaterThan(NAJDLUZSZE_UTWORZENIE_MS)
    expect(progZawieszenia('dpd.services.zapis.v1')).toBe(TWORZENIE_ZAWIESZONE_MS)
    expect(progZawieszenia('inpost.shipx.zapis.v1')).toBe(TWORZENIE_ZAWIESZONE_MS)
    expect(TWORZENIE_ZAWIESZONE_MS).toBeLessThan(NAJDLUZSZE_UTWORZENIE_MS)
  })

  it('moduł tylko do podglądu (allegro.wysylam.v1) i wyłączony zapis: odmowa z powodem, zero żądań do Allegro', async () => {
    const id = await zamowienie()
    await regula({ adapterKey: 'allegro.wysylam.v1' })
    expect((await bramkaNadania(db, id, deps()))!.powod).toMatch(/tylko liczy przesyłkę/)
    await regula({ zapisWlaczony: false })
    expect((await bramkaNadania(db, id, deps()))!.powod).toMatch(/wyłączone w ustawieniach przewoźnika/)
    expect((await utworz(id)).wynik).toBe('ODMOWA')
    expect(fake.writes()).toEqual([])
    expect(await db.shipment.count()).toBe(0)
  })
})

describe('nadanie przez Wysyłam z Allegro', () => {
  it.each(['z profilu', 'z własnymi wymiarami', 'automatyczne'] as const)('nadanie %s przez Allegro także gdy reguła wskazuje DPD', async (tryb) => {
    await regula()
    await db.carrierRule.updateMany({ where: { carrier: 'ALLEGRO' }, data: { carrier: 'DPD' } })
    const deliveryMethod = 'Allegro Kurier DPD'
    const checkout = checkoutForm({ id: FORM, updatedAt: T0.toISOString(), paid: 100, total: 100 })
    const delivery = checkout.delivery as Record<string, unknown>
    const method = delivery.method as Record<string, unknown>
    method.name = deliveryMethod
    fake.base.forms.set(FORM, checkout)
    const proposal = deliveryProposal(FORM, [defaultOption({ deliveryType: 'DOOR' })])
    const input = proposal.suggestedInput as Record<string, unknown>
    input.cashOnDelivery = null
    input.receiver = { ...input.receiver as object, point: null }
    fake.wys.proposals.set(FORM, proposal)

    const pid = await product(db, 'KARTON-DPD', 50)
    const orderData = order([{ productId: pid, qty: 1, unitPriceGross: 100 }], { ...SCOPE, externalId: FORM, paymentState: 'PAID', paymentMethod: 'ONLINE (P24)', totalGross: 100, currency: 'PLN', deliveryMethod })
    const { orderId } = await ingestOrder(db, orderData, { now: T0 })
    await zapiszRekordKlienta(db, orderId!, rekordZOdbiorcy(ODBIORCA), { source: 'RECZNE', fetchedAt: T0, env: ENV })
    const profil = { id: 'flakon', nazwa: 'Karton na flakon', operator: 'allegro' as const, lengthCm: 32, widthCm: 24, heightCm: 12, weightG: 1300 }
    await zapiszProfilePaczek(db, [profil, { ...profil, id: 'shipx', operator: 'shipx' }], 'u-test')
    const b = await bramkaNadania(db, orderId!, deps())
    expect(b?.carrier).toBe('DPD')
    expect(b?.gabaryty.filter((g) => g.kod.startsWith('profil_'))).toEqual([{ kod: 'profil_flakon', nazwa: 'Karton na flakon' }])
    let dane: ZlecenieNadania = { orderId: orderId!, gabaryt: 'profil_flakon', userId: 'u-test' }
    if (tryb === 'z własnymi wymiarami') {
      expect(b?.recznaDostepna).toBe(true)
      dane = { orderId: orderId!, userId: 'u-test', recznaPaczka: { lengthCm: 47, widthCm: 30, heightCm: 15, weightG: 2250 } }
    }
    if (tryb === 'automatyczne') {
      const st = await db.printStation.create({ data: { code: 'allegro-1', name: 'Stanowisko Allegro', tokenHash: 'test-allegro-1', lastReportAt: new Date(), printers: [{ rola: 'TERMICZNA_1', nazwa: 'Zebra', stan: 'DOSTEPNA', zleceniaWKolejce: 0 }] } })
      await packOrder(db, orderId!)
      const drill = await db.packDrill.create({ data: { orderId: orderId!, actorId: 'u-test', startedAt: T0, finishedAt: T0, outcome: 'SPAKOWANE', parcelSize: 'DPD' } })
      dane = { orderId: orderId!, userId: 'u-test', poPakowaniu: { drillId: drill.id, stationId: st.id } }
      expect(await utworzPrzesylke(db, dane, deps())).toMatchObject({ wynik: 'ODMOWA', powod: expect.stringContaining('wyłączone') })
      const para = { stationId: st.id, ruleId: b!.regula!.id }
      expect(await ustawNadaniePoPakowaniu(db, para, true, 'u-test')).toBe(true)
      await zapiszProfilePaczek(db, [profil, { ...profil, id: 'flakon_2' }], 'u-test')
      expect(await utworzPrzesylke(db, dane, deps())).toMatchObject({ wynik: 'ODMOWA', powod: expect.stringContaining('jednego profilu') })
      await zapiszProfilePaczek(db, [profil, { ...profil, id: 'shipx', operator: 'shipx' }], 'u-test')
      expect(fake.created).toHaveLength(0)
    }
    const w = await utworzPrzesylke(db, dane, deps())
    expect(w).toMatchObject({ wynik: 'UTWORZONA' })
    expect([...fake.createCommands.values()][0]?.input.packages).toMatchObject([
      tryb === 'z własnymi wymiarami'
        ? { type: 'PACKAGE', length: { value: 47 }, width: { value: 30 }, height: { value: 15 }, weight: { value: 2.25 } }
        : { type: 'PACKAGE', length: { value: 32 }, width: { value: 24 }, height: { value: 12 }, weight: { value: 1.3 } },
    ])
    if (tryb === 'automatyczne') {
      expect(await utworzPrzesylke(db, dane, deps())).toMatchObject({ wynik: 'UTWORZONA', istniala: true })
      expect(fake.created).toHaveLength(1)
      expect(await db.shipment.count({ where: { orderId: orderId! } })).toBe(1)
      expect(await db.printJob.findMany()).toMatchObject([{ stationId: dane.poPakowaniu!.stationId, status: 'OCZEKUJE' }])
    }
  })

  it('przesyłka, numer nadania, etykieta i zdarzenie; powtórne kliknięcie nie tworzy drugiej', async () => {
    await regula()
    fake.carrierForNew = 'INPOST'
    const id = await zamowienie()
    const w = await utworz(id)
    expect(w, JSON.stringify(w)).toMatchObject({ wynik: 'UTWORZONA', istniala: false })
    expect(fake.created).toHaveLength(1)
    const s = await db.shipment.findFirstOrThrow({ where: { orderId: id } })
    expect(s).toMatchObject({ state: 'UTWORZONA', externalRef: fake.created[0], trackingNumber: 'AL000111222PL', carrier: 'ALLEGRO', adapterKey: 'allegro.wysylam.zapis.v1', labelFormat: 'PDF' })
    expect(s.labelCiphertext).not.toBeNull()
    expect(await db.auditLog.count({ where: { entity: NUMER_NADANIA_GOTOWY, entityId: s.id } })).toBe(1)
    // komenda niesie propozycję Allegro z adresem z karty zamówienia (poprawka adresu wygrywa)
    const cmd = [...fake.createCommands.values()][0]!
    expect(cmd.input['receiver']).toMatchObject({ name: 'Anna Fikcyjna', street: 'ul. Atrapowa 9', point: 'WAW01A' })
    expect(await utworz(id)).toMatchObject({ wynik: 'UTWORZONA', istniala: true })
    expect(fake.created).toHaveLength(1)
    expect((await widokPrzesylki(db, id))!).toMatchObject({ stan: 'UTWORZONA', moznaAnulowac: true })
  })

  it('przewoźnik przesyłki w Allegro zapisany przy utworzeniu jako fakt (Allegro One i inny przewoźnik); ten sam odczyt co numer', async () => {
    await regula()
    const id = await zamowienie()
    expect(await utworz(id)).toMatchObject({ wynik: 'UTWORZONA' })
    expect(await db.shipment.findFirstOrThrow({ where: { orderId: id } })).toMatchObject({ pickupCarrierKey: 'ALLEGRO' })
    fake.carrierForNew = 'INPOST'
    const F2 = '29a8e3c0-7f1b-11ef-9d6f-0d1c5b7a1e02'
    fake.wys.proposals.set(F2, deliveryProposal(F2))
    const id2 = await zamowienie(F2)
    expect(await utworz(id2)).toMatchObject({ wynik: 'UTWORZONA' })
    const s2 = await db.shipment.findFirstOrThrow({ where: { orderId: id2 } })
    expect(s2).toMatchObject({ state: 'UTWORZONA', trackingNumber: 'AL000111222PL', pickupCarrierKey: 'INPOST' })
    // numer nadania i przewoźnik z jednego odczytu przesyłki
    expect(fake.requests.filter((r) => r.startsWith('GET') && r.includes(`/shipment-management/shipments/${s2.externalRef}`))).toHaveLength(1)
  })

  it('niedomyślny „Przewoźnik odbioru” w karcie Wysyłam z Allegro: adapter nadania dostaje go z ustawień firmy, przy przesyłce sam przewoźnik', async () => {
    await sys.organization.update({ where: { id: ORG_A }, data: { settings: { przewoznicy: { ustawienia: { allegro: { przewoznikOdbioru: 'INPOST' } } } } } })
    await regula()
    fake.carrierForNew = 'INPOST'
    const id = await zamowienie()
    expect(await utworz(id)).toMatchObject({ wynik: 'UTWORZONA' })
    const s = await db.shipment.findFirstOrThrow({ where: { orderId: id } })
    expect(s).toMatchObject({ state: 'UTWORZONA', pickupCarrierKey: 'INPOST' })
    const r = await regulaPoId(db, (await db.carrierRule.findFirstOrThrow({ where: { carrier: 'ALLEGRO' } })).id)
    const a = (await adapterNadania(db, r!, id, defaultRegistry(), deps())) as unknown as PickupApplicability
    // z ustawieniem INPOST przesyłka InPost jest przesyłką przewoźnika odbioru (bez ustawienia byłaby „inny przewoźnik”)
    expect(await a.odbiorPrzesylki(s.externalRef!)).toEqual({ dotyczy: true, grupa: 'INPOST' })
  })

  it('zgubiona odpowiedź na komendę: wynik komendy rozstrzyga, jedna przesyłka', async () => {
    await regula()
    const id = await zamowienie()
    fake.writeFailures.push('NIEJEDNOZNACZNY_WYKONANY')
    expect((await utworz(id)).wynik).toBe('UTWORZONA')
    expect(fake.created).toHaveLength(1)
  })

  it.each(['karton', 'ręcznie', 'bez limitu'] as const)('Packeta z ORLEN i pobraniem, %s: ochrona zawiera dostawę, do Allegro trafia waga rzeczywista', async (tryb) => {
    await regula()
    const deliveryMethod = 'Allegro Wysyłka z Polski do Czech – Odbiór w Punkcie Packeta pobranie, ORLEN Paczka'
    const metoda = 'eb55ad4c-9bbc-4a98-81a6-000000000022'
    const regulyAllegro = JSON.stringify(tryb === 'bez limitu' ? [] : [
      { metoda, waluta: 'CZK', limit: 30100, przedplata: false, pobranie: true, waga: 'profil' },
    ])
    await sys.organization.update({ where: { id: ORG_A }, data: { settings: { przewoznicy: { ustawienia: { allegro: { regulyAllegro } } } } } })
    const checkout = checkoutForm({ id: FORM, updatedAt: T0.toISOString(), paymentType: 'CASH_ON_DELIVERY', total: 595 })
    Object.assign(checkout.delivery as object, { method: { name: deliveryMethod, id: metoda } })
    checkout.summary = { totalToPay: { amount: '595.00', currency: 'CZK' } }
    fake.base.forms.set(FORM, checkout)
    const cod = { amount: '595.00', currency: 'CZK' }
    const proposal = deliveryProposal(FORM, [defaultOption({
      deliveryType: 'PUDO', destinationCountry: 'CZ', paymentType: 'POSTPAID',
      limits: {
        dimensions: { length: 120, width: 60, height: 50 }, weight: 15,
        cashOnDelivery: { amount: '20000.00', currency: 'CZK' }, insurance: { amount: '30100.00', currency: 'CZK' },
      },
    })])
    const input = proposal.suggestedInput as Record<string, unknown>
    input.deliveryMethodId = metoda
    input.cashOnDelivery = cod
    input.insurance = { amount: '500.00', currency: 'CZK' }
    input.receiver = { ...input.receiver as object, countryCode: 'CZ', point: 'CZ123' }
    fake.wys.proposals.set(FORM, proposal)
    const pid = await product(db, 'PACKETA-CZ', 5)
    await db.product.update({ where: { id: pid }, data: { weightG: 1300 } })
    const { orderId } = await ingestOrder(db, order([{ productId: pid, qty: 1, unitPriceGross: 500 }], {
      ...SCOPE, externalId: FORM, paymentState: 'COD', paymentMethod: 'CASH_ON_DELIVERY (P24)',
      totalGross: 595, shippingCostGross: 95, currency: 'CZK', deliveryMethod,
    }), { now: T0 })
    const odbiorca = { ...ODBIORCA, dostawa: { ...ODBIORCA.dostawa!, kraj: 'CZ', kodPocztowy: '11000', telefon: '+420777123456' }, punktOdbioru: { kod: 'CZ123', nazwa: 'Praha' } }
    await zapiszRekordKlienta(db, orderId!, rekordZOdbiorcy(odbiorca), { source: 'RECZNE', fetchedAt: T0, env: ENV })
    const karton = { lengthCm: 64, widthCm: 38, heightCm: 31, weightG: 19000 }
    await zapiszProfilePaczek(db, [{ ...karton, id: 'cz', nazwa: 'Karton CZ', wagaGabarytowa: true }], 'u-test')
    const wybor = tryb === 'ręcznie' ? { recznaPaczka: { ...karton, weightG: 1450 } } : { gabaryt: 'profil_cz' }
    const wynik = await utworzPrzesylke(db, { orderId: orderId!, userId: 'u-test', ...wybor }, deps())
    if (tryb === 'bez limitu') {
      expect(fake.createCommands.size).toBe(0)
      expect(wynik).toMatchObject({ powod: expect.stringMatching(/ochron|ubezpiecze/i) })
      return
    }
    expect(wynik, JSON.stringify(wynik)).toMatchObject({ wynik: 'UTWORZONA' })
    expect(fake.createCommands.size).toBe(1)
    const wyslane = [...fake.createCommands.values()][0]!.input
    expect(wyslane.cashOnDelivery).toEqual(cod)
    expect(wyslane.insurance).toEqual(cod)
    const waga = tryb === 'ręcznie' ? 1.45 : 1.3
    expect(wyslane.packages).toMatchObject([{ weight: { value: waga } }])
    const przesylka = await db.shipment.findFirstOrThrow({ where: { orderId: orderId! } })
    expect(Number(przesylka.weightKg)).toBe(waga)
  })

  it('pobranie w walucie zamówienia z rachunkiem tylko dla wymagającej go usługi krajowej', async () => {
    await regula()
    const iban = 'PL48109024022441789739167589'
    await testSystemDb().organization.update({ where: { id: ORG_A }, data: { settings: { przewoznicy: { ustawienia: { allegro: { kontoPobran: iban } } } } } })
    const wyslaneCod: unknown[] = []
    for (const waluta of ['CZK', null] as const) {
      const form = waluta ? FORM : '29a8e3c0-7f1b-11ef-9d6f-0d1c5b7a1e02'
      const kraj = waluta ? 'CZ' : 'PL'
      const pr = deliveryProposal(form, [defaultOption({ deliveryType: 'DOOR', destinationCountry: kraj, paymentType: 'POSTPAID', limits: {
        cashOnDelivery: { amount: '5000.00', currency: waluta ?? 'PLN' },
        dimensions: { length: 64, width: 38, height: 41 }, weight: 25,
      } })])
      const proposal = pr.suggestedInput as Record<string, unknown>
      proposal.receiver = { ...proposal.receiver as object, countryCode: kraj, point: null }
      proposal.cashOnDelivery = { amount: '30.00', currency: waluta ?? 'PLN', ...(!waluta && { iban, ownerName: 'Firma testowa' }) }
      fake.wys.proposals.set(form, pr)
      const pid = await product(db, `HERB-${Math.random().toString(36).slice(2, 8)}`, 50)
      const r = await ingestOrder(db, order([{ productId: pid, qty: 1, unitPriceGross: 30 }], { channel: 'ALLEGRO', externalId: form, paymentState: 'COD', paymentMethod: 'CASH_ON_DELIVERY', totalGross: 30, ...(waluta ? { currency: waluta } : {}) }), { now: T0 })
      await zapiszRekordKlienta(db, r.orderId!, rekordZOdbiorcy({ ...ODBIORCA, dostawa: { ...ODBIORCA.dostawa!, kraj, telefon: waluta ? '+420777123456' : '+48511222333' } }), { source: 'RECZNE', fetchedAt: T0, env: ENV })
      const o = await db.order.findUniqueOrThrow({ where: { id: r.orderId! } })
      expect(o.currency).toBe(waluta ?? 'PLN')
      const w = await utworz(o.id)
      expect(w, JSON.stringify(w)).toMatchObject({ wynik: 'UTWORZONA' })
      const s = await db.shipment.findFirstOrThrow({ where: { orderId: o.id } })
      const input = fake.createCommands.get(commandIdUtworzenia(s.reference, 1))!.input
      expect(input.referenceNumber).toBe(`K${o.kompletorNo} / ${form}`.slice(0, 20))
      expect(input.packages).toMatchObject([{ textOnLabel: input.referenceNumber }])
      wyslaneCod.push(input.cashOnDelivery)
    }
    expect(wyslaneCod).toEqual([{ amount: '30.00', currency: 'CZK' }, { amount: '30.00', currency: 'PLN', iban, ownerName: 'Firma testowa' }])
  })

    it('odrzucenie przez Allegro = BLAD; ponowienie tą samą referencją tworzy dokładnie jedną przesyłkę', async () => {
    await regula()
    const id = await zamowienie()
    fake.nextCreateOutcome = ['ERROR']
    expect(await utworz(id)).toMatchObject({ wynik: 'BLAD', powod: expect.stringMatching(/INVALID_DIMENSIONS/) })
    const ref = (await db.shipment.findFirstOrThrow({ where: { orderId: id } })).reference
    expect((await utworz(id)).wynik).toBe('UTWORZONA')
    expect((await db.shipment.findFirstOrThrow({ where: { orderId: id, state: 'UTWORZONA' } })).reference).toBe(ref)
    expect(fake.created).toHaveLength(1)
  })

  it('anulowanie: komenda w Allegro, przesyłka ANULOWANA, ślad; następna przesyłka z nową referencją', async () => {
    await regula()
    fake.carrierForNew = 'INPOST'
    const id = await zamowienie()
    expect((await utworz(id)).wynik).toBe('UTWORZONA')
    const s = await db.shipment.findFirstOrThrow({ where: { orderId: id } })
    expect(await anulujPrzesylke(db, s.id, { userId: 'u-test', deps: deps() })).toMatchObject({ wynik: 'ANULOWANA' })
    expect(await anulujPrzesylke(db, s.id, { userId: 'u-test', deps: deps() })).toMatchObject({ wynik: 'ODMOWA' })
    expect(fake.cancelled).toEqual([s.externalRef])
    expect(fake.cancelCommands.size).toBe(1)
    expect(await db.shipment.findUniqueOrThrow({ where: { id: s.id } })).toMatchObject({ state: 'ANULOWANA' })
    expect(await db.orderEvent.count({ where: { orderId: id, kind: 'PRZESYLKA_ANULOWANA' } })).toBe(1)
    expect(await db.auditLog.count({ where: { entity: ANULOWANIE_AUDIT, entityId: s.id } })).toBe(1)
    expect((await utworz(id)).wynik).toBe('UTWORZONA')
    const nowa = await db.shipment.findFirstOrThrow({ where: { orderId: id, state: 'UTWORZONA' } })
    expect(nowa.reference).not.toBe(s.reference)
    expect(fake.created).toHaveLength(2)
  })

  it('konto przełączone z powrotem na cień — anulowanie odmawia bez żądania do Allegro', async () => {
    await regula()
    const id = await zamowienie()
    expect((await utworz(id)).wynik).toBe('UTWORZONA')
    const s = await db.shipment.findFirstOrThrow({ where: { orderId: id } })
    await db.channelConfig.updateMany({ where: SCOPE, data: { statusMode: 'CIEN' } })
    const przed = fake.writes().length
    expect(await anulujPrzesylke(db, s.id, { userId: 'u-test', deps: deps() })).toMatchObject({ wynik: 'ODMOWA', komunikat: expect.stringMatching(/„Tylko podgląd”.*Anulowanie z Kompletora/) })
    expect(fake.writes().length).toBe(przed)
    expect(fake.cancelCommands.size).toBe(0)
    expect((await db.shipment.findUniqueOrThrow({ where: { id: s.id } })).state).toBe('UTWORZONA')
  })

  it('po anulowaniu oczekujący zapis numeru do kanału zamknięty bez alertu, numer zamówienia wyczyszczony', async () => {
    await regula()
    fake.carrierForNew = 'INPOST'
    const id = await zamowienie()
    expect((await utworz(id)).wynik).toBe('UTWORZONA')
    const s = await db.shipment.findFirstOrThrow({ where: { orderId: id } })
    const o = await db.order.findUniqueOrThrow({ where: { id }, select: { externalId: true } })
    // numer przekazany do zamówienia (przejście z numerem) i oczekujący zapis numeru do Allegro
    await db.orderEvent.create({ data: { orderId: id, kind: 'DO_WYSLANIA', actorId: 'test', data: { z: 'SPAKOWANE', na: 'DO_WYSLANIA', nadanie: s.trackingNumber! } } })
    const w = await db.channelWrite.create({
      data: { orderId: id, ...SCOPE, kind: 'NADANIE', key: s.trackingNumber!, carrier: 'ALLEGRO', mode: 'PRACA', reference: 'ref-nadanie-test', nextAttemptAt: T0, createdAt: T0, attempts: 2, lastError: 'Allegro jeszcze nie dopisało numeru' },
    })
    expect((await ordersByNumber(db, { numer: o.externalId }))[0]?.numerNadania).toBe(s.trackingNumber)
    expect(await anulujPrzesylke(db, s.id, { userId: 'u-test', deps: deps() })).toMatchObject({ wynik: 'ANULOWANA' })
    expect(await db.channelWrite.findUniqueOrThrow({ where: { id: w.id } })).toMatchObject({ state: 'WYSLANE', result: 'pominięte: przesyłka anulowana', lastError: null })
    expect((await ordersByNumber(db, { numer: o.externalId }))[0]?.numerNadania).toBeNull()
    const ev = await db.orderEvent.findFirstOrThrow({ where: { orderId: id, kind: 'PRZESYLKA_ANULOWANA' } })
    expect(ev.data).toMatchObject({ nadanie: '', anulowaneNadanie: s.trackingNumber, zamknieteZapisyNumeru: 1 })
    expect(await db.alert.count({ where: { kind: { startsWith: 'KANAL_ZAPIS' } } })).toBe(0)
  })

  it('zapis numeru po wyczerpanych ponowieniach (BLAD z alertem) zamknięty przy anulowaniu razem z alertem; cudzy alert zostaje', async () => {
    await regula()
    fake.carrierForNew = 'INPOST'
    const id = await zamowienie()
    expect((await utworz(id)).wynik).toBe('UTWORZONA')
    const s = await db.shipment.findFirstOrThrow({ where: { orderId: id } })
    const w = await db.channelWrite.create({
      data: { orderId: id, ...SCOPE, kind: 'NADANIE', key: s.trackingNumber!, carrier: 'ALLEGRO', mode: 'PRACA', reference: 'ref-nadanie-blad', state: 'BLAD', nextAttemptAt: T0, createdAt: T0, attempts: 5, lastError: 'Allegro odrzuca numer' },
    })
    await db.alert.create({ data: { kind: 'KANAL_ZAPIS_BLAD', ref: 'allegro', message: 'numer nie zapisał się', dedupeKey: `zapis:${w.id}:KANAL_ZAPIS_BLAD:5:${T0.toISOString()}` } })
    await db.alert.create({ data: { kind: 'KANAL_ZAPIS_BLAD', ref: 'allegro', message: 'inny zapis', dedupeKey: 'zapis:inny-zapis:KANAL_ZAPIS_BLAD:5:x' } })
    expect(await anulujPrzesylke(db, s.id, { userId: 'u-test', deps: deps() })).toMatchObject({ wynik: 'ANULOWANA' })
    expect(await db.channelWrite.findUniqueOrThrow({ where: { id: w.id } })).toMatchObject({ state: 'WYSLANE', result: 'pominięte: przesyłka anulowana' })
    const otwarte = await db.alert.findMany({ where: { kind: 'KANAL_ZAPIS_BLAD', closedAt: null }, select: { dedupeKey: true } })
    expect(otwarte.map((a) => a.dedupeKey)).toEqual(['zapis:inny-zapis:KANAL_ZAPIS_BLAD:5:x'])
  })

  it('widok przesyłki pyta o anulowanie ten rejestr, który dostał (bez anulowania = bez przycisku)', async () => {
    await regula()
    fake.carrierForNew = 'INPOST'
    const id = await zamowienie()
    expect((await utworz(id)).wynik).toBe('UTWORZONA')
    const reg = defaultRegistry()
    const bezAnulowania = { get: (k: string) => {
      const d = reg.get(k)
      return d ? { ...d, manifest: { ...d.manifest, capabilities: d.manifest.capabilities.filter((c) => c !== 'shipment.cancel') } } : d
    } } as unknown as AdapterRegistry
    expect((await widokPrzesylki(db, id, new Date(), reg))!.moznaAnulowac).toBe(true)
    expect((await widokPrzesylki(db, id, new Date(), bezAnulowania))!.moznaAnulowac).toBe(false)
  })

  it('usługa z carrierId ALLEGRO zachowuje etykietę i nie pokazuje anulowania', async () => {
    await regula()
    const id = await zamowienie()
    expect((await utworz(id)).wynik).toBe('UTWORZONA')
    const s = await db.shipment.findFirstOrThrow({ where: { orderId: id } })
    expect((await widokPrzesylki(db, id))?.moznaAnulowac).toBe(false)
    expect(await anulujPrzesylke(db, s.id, { userId: 'u-test', deps: deps() })).toMatchObject({ wynik: 'BLAD' })
    expect(fake.cancelCommands.size).toBe(0)
    expect(await db.shipment.findUniqueOrThrow({ where: { id: s.id }, select: { state: true } })).toEqual({ state: 'UTWORZONA' })
  })

  it('przewoźnik bez anulowania z Kompletora: odmowa bez żądania', async () => {
    await regula()
    const id = await zamowienie()
    expect((await utworz(id)).wynik).toBe('UTWORZONA')
    const s = await db.shipment.findFirstOrThrow({ where: { orderId: id } })
    await db.shipment.update({ where: { id: s.id }, data: { adapterKey: 'dpd.services.zapis.v1' } })
    expect((await widokPrzesylki(db, id))!.moznaAnulowac).toBe(false)
  })
})

describe('„Rozstrzygnij ręcznie” dla Wysyłam z Allegro', () => {
  const NASZA = '00000000-0000-4000-9000-00000000a125'
  const CUDZA = '00000000-0000-4000-9000-00000000a126'
  const REF = 'ref-a125-allegro'

  async function niejednoznaczna() {
    await regula()
    const id = await zamowienie()
    const s = await db.shipment.create({ data: { orderId: id, packageNo: 1, reference: REF, state: 'NIEJEDNOZNACZNA', adapterKey: ALLEGRO_WYSYLAM_ZAPIS_KEY, carrier: 'ALLEGRO', requestedBy: 'u' } })
    // w Allegro: cudza przesyłka (np. sąsiedni wiersz panelu) i nasza, utworzona komendą tej referencji (próba 1)
    for (const sid of [CUDZA, NASZA]) {
      fake.created.push(sid)
      fake.wys.shipments.set(sid, { id: sid, packages: [{ waybill: sid === NASZA ? 'AL000111222PL' : 'AL000999888PL' }] })
    }
    return { id, s }
  }
  const roz = (sid: string, numer: string) => rozstrzygnijRecznie(db, sid, { wariant: 'ISTNIEJE', numer }, { userId: 'u-biuro', deps: deps() })
  const bezZmian = async (sid: string) => {
    expect((await db.shipment.findUniqueOrThrow({ where: { id: sid } })).state).toBe('NIEJEDNOZNACZNA')
    expect(await db.auditLog.count({ where: { entity: ROZSTRZYGNIECIE_AUDIT } })).toBe(0)
  }
  const komend = () => fake.requests.filter((r) => r.startsWith('POST /shipment-management/shipments/create-commands')).length

  it('brak komendy tej referencji, komenda w toku, inna przesyłka pod referencją i zły format = odmowa bez zapisu; nasza = UTWORZONA; zero nowych komend', async () => {
    const { s } = await niejednoznaczna()
    expect(await roz(s.id, 'nie-uuid-1234')).toMatchObject({ wynik: 'ODMOWA', komunikat: expect.stringMatching(/8-4-4-4-12/) })
    // Allegro nie zna żadnej komendy tej referencji: istniejąca przesyłka na koncie to nie ta (nie „spróbuj za kilka minut”)
    expect(await roz(s.id, CUDZA)).toMatchObject({ wynik: 'ODMOWA', komunikat: expect.stringMatching(/nie ma przesyłki utworzonej przez Kompletor/) })
    await bezZmian(s.id)
    fake.createCommands.set(commandIdUtworzenia(REF, 1), { polls: 1, outcome: 'SUCCESS', shipmentId: NASZA, input: {} })
    expect(await roz(s.id, NASZA)).toMatchObject({ wynik: 'ODMOWA', komunikat: expect.stringMatching(/jeszcze tworzy/) })
    expect(await roz(s.id, CUDZA)).toMatchObject({ wynik: 'ODMOWA', komunikat: expect.stringContaining(`inną przesyłkę (${NASZA})`) })
    await bezZmian(s.id)
    const ok = await roz(s.id, NASZA.toUpperCase())
    expect(ok, JSON.stringify(ok)).toMatchObject({ wynik: 'UTWORZONA', komunikat: expect.stringMatching(/Sprawdzone w Allegro/) })
    expect(await db.shipment.findUniqueOrThrow({ where: { id: s.id } })).toMatchObject({ state: 'UTWORZONA', externalRef: NASZA, trackingNumber: 'AL000111222PL' })
    expect(await db.auditLog.count({ where: { entity: ROZSTRZYGNIECIE_AUDIT } })).toBe(1)
    expect(komend()).toBe(0)
    expect(fake.created).toEqual([CUDZA, NASZA])
  })

  it('wyłączone nadawanie: odmowa bez żądania do Allegro', async () => {
    const { s } = await niejednoznaczna()
    await regula({ zapisWlaczony: false })
    const przed = fake.requests.length
    expect(await roz(s.id, NASZA)).toMatchObject({ wynik: 'ODMOWA', komunikat: expect.stringMatching(/wyłączone/) })
    expect(fake.requests.length).toBe(przed)
    await bezZmian(s.id)
  })
})

describe('śledzenie przesyłki Wysyłam z Allegro w automacie', () => {
  it('włączone w ustawieniach: „w drodze” u przewoźnika = Wysłane; „czeka na nadanie” zostaje; tylko odczyty', async () => {
    await regula()
    const id = await zamowienie()
    expect((await utworz(id)).wynik).toBe('UTWORZONA')
    const s = await db.shipment.findFirstOrThrow({ where: { orderId: id } })
    await db.shipment.update({ where: { id: s.id }, data: { createdAt: T0 } })
    await db.order.update({ where: { id }, data: { status: 'DO_WYSLANIA' } })
    await db.invoiceAttempt.create({ data: { orderId: id, packageNo: 1, attemptNo: 1, idExternal: `${id}/1/1`, state: 'ISSUED', wfirmaDocId: 'FV/T/AL1' } })
    const przesylkaAllegro = fake.wys.shipments.get(s.externalRef!)!
    przesylkaAllegro['carrier'] = 'ALLEGRO'
    const t = (h: number) => ({ ...deps(), now: () => new Date(T0.getTime() + h * 3600_000) })
    // Wysyłam z Allegro jest śledzony domyślnie (jak na produkcji od 22.11.2026, SLEDZENIE_DOMYSLNIE_WLACZONE);
    // jawnie wyłączony w ustawieniach firmy nie jest pytany: zero przesyłek sprawdzonych i zero żądań do Allegro
    await zapiszSledzeniePrzewoznikow(db, { [ALLEGRO_WYSYLAM_ZAPIS_KEY]: false }, [ALLEGRO_WYSYLAM_ZAPIS_KEY], 'u-admin')
    const zadanPrzedWylaczonym = fake.requests.length
    expect(await sledzeniePrzesylek(db, t(3))).toMatchObject({ sprawdzone: 0, przeniesione: 0, bledy: [] })
    expect(fake.requests.length).toBe(zadanPrzedWylaczonym)
    await zapiszSledzeniePrzewoznikow(db, { [ALLEGRO_WYSYLAM_ZAPIS_KEY]: true }, [ALLEGRO_WYSYLAM_ZAPIS_KEY], 'u-admin')
    // klucz atrapy `carrierId:waybill` (tests/allegro-wysylam-atrapa.ts); historia naprawdę odczytana, nie pusta
    fake.wys.tracking.set('ALLEGRO:AL000111222PL', [{ code: 'PENDING', occurredAt: '2026-10-15T09:00:00Z' }])
    expect(await sledzeniePrzesylek(db, t(3))).toMatchObject({ sprawdzone: 1, przeniesione: 0, bledy: [] })
    expect((await db.order.findUniqueOrThrow({ where: { id } })).status).toBe('DO_WYSLANIA')
    expect((await db.shipment.findUniqueOrThrow({ where: { id: s.id } })).carrierStatus).toBe('PENDING')
    fake.wys.tracking.set('ALLEGRO:AL000111222PL', [
      { code: 'PENDING', occurredAt: '2026-10-15T09:00:00Z' },
      { code: 'IN_TRANSIT', occurredAt: '2026-10-15T12:00:00Z' },
    ])
    const przed = fake.requests.filter((r) => !r.startsWith('GET')).length
    expect(await sledzeniePrzesylek(db, t(4))).toMatchObject({ sprawdzone: 1, przeniesione: 1, bledy: [] })
    expect((await db.order.findUniqueOrThrow({ where: { id } })).status).toBe('WYSLANE')
    expect((await db.shipment.findUniqueOrThrow({ where: { id: s.id } })).carrierStatus).toBe('IN_TRANSIT')
    expect(fake.requests.filter((r) => !r.startsWith('GET')).length).toBe(przed)
  })
})
