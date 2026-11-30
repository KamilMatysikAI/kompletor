// Sposób wysyłki nowej paczki przy jej tworzeniu: „Dośle później” (decyzja o braku) i „Podziel zamówienie”. Wybór inny
// niż w zamówieniu przechodzi tą samą drogą co „Zmień sposób wysyłki” na karcie (walidacja, znacznik ręcznej zmiany,
// historia), błędny wybór odrzuca decyzję bez tworzenia paczki, kwoty i dokumenty zamówienia zostają bez zmian, reguły
// przewoźników i kolejna rewizja z kanału wyboru nie cofają, a przesyłka i numer nadania niosą przewoźnika paczki.
// Paczka dodatkowa nie idzie przez Wysyłam z Allegro. Dane wyłącznie fikcyjne, zero połączeń z przewoźnikami.
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { OrderRecipient } from '@/lib/adaptery/kontrakt'
import { createUserWithHash, grantMembership } from '@/lib/auth/sesje'
import { permissionsOf } from '@/lib/auth/uprawnienia'
import { podzielZamowienie } from '@/lib/karta/pozycje'
import { sposobZPol } from '@/lib/karta/sposob-paczki'
import { zapiszPozycje, zmianyZFormularza } from '@/lib/karta/zapis-pozycji'
import { daneKlienta } from '@/lib/klienci/odczyt'
import type { PoprawkaDostawy } from '@/lib/klienci/poprawka'
import { rekordZOdbiorcy } from '@/lib/klienci/rekord'
import { zapiszRekordKlienta } from '@/lib/klienci/zapis'
import { regulaDlaZamowienia } from '@/lib/rdzen/przewoznicy'
import { flagsOf } from '@/lib/rdzen/rezerwacja'
import { ingestOrder } from '@/lib/rdzen/zamowienia'
import { BladStanowiska } from '@/lib/stanowisko/cwiczenie'
import { zdecydujOBraku } from '@/lib/stanowisko/decyzje'
import { utworzPrzesylke, type DepsNadania } from '@/lib/wysylka/nadanie'
import { NUMER_NADANIA_GOTOWY } from '@/lib/wysylka/zdarzenia'
import { PACZKA_BEZ_ALLEGRO, PACZKA_Z_PRZEWOZNIKIEM_ZAMOWIENIA, stanSposobuNowejPaczki, stanZmianySposobu, zmienSposobWysylki } from '@/lib/wysylka/zmiana-sposobu'
import { fakturaWOkresie, przebiegRetencji, usunDaneKlientow, usunDaneRodziny } from '@/lib/klienci/retencja'
import { krajDostawyZBazy, odbiorcaDoCelu, punktOdbioruZBazy } from '@/lib/klienci/wejscia'
import { ORG_A, testDb, testSystemDb, truncateAll } from './db'
import { DPD_DEMO, DPD_FID, DPD_LOGIN, DPD_PASSWORD, dpdAtrapa, NADAWCA_TESTOWY } from './dpd-atrapa'
import { expectInvariants, order, product, seedBase, T0 } from './rdzen-fixtures'

const db = testDb()
const sys = testSystemDb()
afterAll(async () => {
  await db.$disconnect()
})

const NAZWISKO = 'Ewa Fikcyjna'
const EMAIL = 'ewa@example.test'
const TELEFON = '+48 511 222 444'
const PACZKOMAT = 'TST01M'
const ODBIORCA_PACZKOMAT: OrderRecipient = {
  dostawa: { imieNazwisko: NAZWISKO, firma: null, ulica: null, numerDomu: null, numerLokalu: null, kodPocztowy: null, miasto: null, kraj: 'PL', telefon: TELEFON, email: EMAIL },
  punktOdbioru: { kod: PACZKOMAT, nazwa: null },
  faktura: null,
  problemy: [],
}
const ENV = { EKRANY_PRACA: '1', CUSTOMER_DATA_KEYS: `1:${'4'.repeat(64)}`, CUSTOMER_LOOKUP_KEY: 'd'.repeat(64), DPD_LOGIN, DPD_PASSWORD }
const KONFIG_DPD = { baseUrl: DPD_DEMO, payerFid: DPD_FID, zapisWlaczony: true, defaultSideXCm: 40, defaultSideYCm: 30, defaultSideZCm: 20, defaultWeightKg: 1 }
const ADRES_DPD: PoprawkaDostawy = { imieNazwisko: NAZWISKO, firma: null, ulica: 'ul. Atrapowa', numerDomu: '7', numerLokalu: null, kodPocztowy: '60-003', miasto: 'Poznań', telefon: TELEFON, punkt: null }
const DPD = 'DPD:DPD_BEZPOSREDNIO'
const WLASCICIEL = permissionsOf({ role: 'WLASCICIEL', permissions: [], deniedPermissions: [] })

let atrapa: ReturnType<typeof dpdAtrapa>
const deps = (): DepsNadania => ({ fetch: atrapa.fetchImpl, env: ENV, secrets: { env: ENV, envFallback: true } })

async function osoba(email = 'biuro@example.test'): Promise<string> {
  const u = await createUserWithHash(sys, { email, name: email, passwordHash: 'x' })
  await grantMembership(sys, { email, organizationId: ORG_A, role: 'WLASCICIEL' })
  return u.id
}

/** Firma: DPD bezpośrednio z zapisem, konta WOO/sd i Allegro w PRACA. */
async function firma(): Promise<void> {
  await db.carrierRule.updateMany({ where: { carrier: 'DPD' }, data: { shippingModule: 'DPD_BEZPOSREDNIO', adapterKey: 'dpd.services.zapis.v1', config: KONFIG_DPD } })
  await db.channelConfig.updateMany({ where: { OR: [{ channel: 'WOO', channelAccountId: 'sd' }, { channel: 'ALLEGRO' }] }, data: { statusMode: 'PRACA' } })
  await sys.organization.update({ where: { id: ORG_A }, data: { settings: { nadawca: NADAWCA_TESTOWY } } })
}

/** Zamówienie z jedną pozycją dostępną i jedną brakującą (brak = otwarty, do „Dośle później”). */
async function zamowienie(o: { channel?: 'WOO_SD' | 'ALLEGRO'; deliveryMethod?: string; paymentState?: 'PAID' | 'COD'; externalId?: string; stanBraku?: number } = {}) {
  const jest = await product(db, `HERB-A-${Math.random().toString(36).slice(2, 8)}`, 50)
  const brak = await product(db, `HERB-B-${Math.random().toString(36).slice(2, 8)}`, o.stanBraku ?? 0)
  const r = await ingestOrder(
    db,
    order(
      [
        { productId: jest, qty: 2, unitPriceGross: 30 },
        { productId: brak, qty: 1, unitPriceGross: 40 },
      ],
      {
        totalGross: 100,
        deliveryMethod: o.deliveryMethod ?? 'Paczkomaty InPost',
        paymentState: o.paymentState ?? 'PAID',
        paymentMethod: o.paymentState === 'COD' ? 'Pobranie' : 'Przelew',
        ...(o.channel ? { channel: o.channel } : {}),
        ...(o.externalId ? { externalId: o.externalId } : {}),
      },
    ),
    { now: T0 },
  )
  const id = r.orderId!
  await zapiszRekordKlienta(db, id, rekordZOdbiorcy(ODBIORCA_PACZKOMAT), { source: 'KANAL', fetchedAt: T0, env: ENV })
  const linie = await db.orderLine.findMany({ where: { orderId: id } })
  return { id, jest, brak, liniaJest: linie.find((l) => l.productId === jest)!.id, liniaBraku: linie.find((l) => l.productId === brak)!.id }
}

const dosylka = async (orderId: string) => db.order.findFirst({ where: { parentOrderId: orderId } })

beforeEach(async () => {
  await truncateAll(db)
  await seedBase(db)
  atrapa = dpdAtrapa()
  vi.stubEnv('CUSTOMER_DATA_KEYS', ENV.CUSTOMER_DATA_KEYS)
  vi.stubEnv('CUSTOMER_LOOKUP_KEY', ENV.CUSTOMER_LOOKUP_KEY)
})
afterEach(() => {
  vi.unstubAllEnvs()
})

describe('„Dośle później” z wyborem przewoźnika', () => {
  it('kurier DPD zamiast paczkomatu: dosyłka dostaje przewoźnika, moduł i znacznik; zamówienie główne, kwoty i faktura bez zmian', async () => {
    await firma()
    const uid = await osoba()
    const z = await zamowienie()
    const przed = await db.order.findUniqueOrThrow({ where: { id: z.id } })
    expect(przed.carrier).toBe('PACZKOMATY')

    const w = await zdecydujOBraku(db, { orderLineId: z.liniaBraku, akcja: 'DOSLIJ', sposob: { klucz: DPD, dostawa: ADRES_DPD }, userId: uid })
    expect(w).toMatchObject({ zmiana: true, dryRun: false })
    expect(w.uwaga).toBeUndefined()

    const d = (await dosylka(z.id))!
    expect(d).toMatchObject({ carrier: 'DPD', shippingModule: 'DPD_BEZPOSREDNIO', deliveryMethod: 'Paczkomaty InPost', paymentState: 'PAID' })
    expect(d.totalGross.toString()).toBe('0')
    expect(flagsOf(d).przewoznikRecznie).toBe(true)
    // zamówienie główne: przewoźnik, kwota i płatność jak przed dosłaniem, bez znacznika ręcznej zmiany
    const po = await db.order.findUniqueOrThrow({ where: { id: z.id } })
    expect(po).toMatchObject({ carrier: 'PACZKOMATY', shippingModule: przed.shippingModule, paymentState: 'PAID', paymentMethod: przed.paymentMethod })
    expect(po.totalGross.toString()).toBe(przed.totalGross.toString())
    expect(flagsOf(po).przewoznikRecznie).toBeUndefined()
    expect(await db.orderEvent.count({ where: { orderId: z.id, kind: 'SPOSOB_WYSYLKI_ZMIENIONY' } })).toBe(0)
    const ev = await db.orderEvent.findFirstOrThrow({ where: { orderId: d.id, kind: 'SPOSOB_WYSYLKI_ZMIENIONY' } })
    expect(ev.data).toMatchObject({ z: 'PACZKOMATY', na: 'DPD', naModul: 'DPD_BEZPOSREDNIO' })
    expect(JSON.stringify(ev.data)).not.toContain(NAZWISKO)

    // dane odbiorcy dosyłki: adres z wyboru, a e-mail i reszta z rekordu zamówienia głównego (nie pusty rekord)
    const k = await daneKlienta(db, d.id, { actorId: uid, zakres: 'PELNY', cel: 'PODGLAD', env: ENV })
    expect(k.stan).toBe('PELNY')
    if (k.stan !== 'PELNY') return
    expect(k.rekord.dostawa).toMatchObject({ ulica: 'ul. Atrapowa', kodPocztowy: '60-003', miasto: 'Poznań' })
    expect(k.rekord.punktOdbioru).toBeNull()
    expect(k.rekord.email).toBe(EMAIL)
    // rekord zamówienia głównego nietknięty (paczkomat zostaje)
    const kg = await daneKlienta(db, z.id, { actorId: uid, zakres: 'PELNY', cel: 'PODGLAD', env: ENV })
    expect(kg.stan === 'PELNY' && kg.rekord.punktOdbioru?.kod).toBe(PACZKOMAT)
    await expectInvariants(db)
  })

  it('błędny wybór (kurier bez adresu, usługa spoza reguł, bez pobrania przy pobraniu): odmowa, dosyłka nie powstaje, brak zostaje otwarty', async () => {
    await firma()
    const uid = await osoba()
    const z = await zamowienie()
    const bezAdresu = { ...ADRES_DPD, ulica: null, numerDomu: null, kodPocztowy: null, miasto: null }
    await expect(zdecydujOBraku(db, { orderLineId: z.liniaBraku, akcja: 'DOSLIJ', sposob: { klucz: DPD, dostawa: bezAdresu }, userId: uid })).rejects.toThrow(/Sposób wysyłki dosyłki: .*adres/)
    await expect(zdecydujOBraku(db, { orderLineId: z.liniaBraku, akcja: 'DOSLIJ', sposob: { klucz: 'GLS:GLS_ADE', dostawa: ADRES_DPD }, userId: uid })).rejects.toBeInstanceOf(BladStanowiska)
    expect(await dosylka(z.id)).toBeNull()
    expect(await db.shortage.count({ where: { orderLineId: z.liniaBraku, state: 'OPEN' } })).toBe(1)
    expect(await db.shortageDecision.count()).toBe(0)

    // pobranie: usługa bez pobrania (Orlen Paczka) odrzucona przed utworzeniem
    await db.carrierRule.create({ data: { priority: 90, channel: null, pattern: 'orlen', carrier: 'ORLEN_PACZKA', shippingModule: 'ORLEN_PACZKA' } })
    const c = await zamowienie({ paymentState: 'COD' })
    await expect(zdecydujOBraku(db, { orderLineId: c.liniaBraku, akcja: 'DOSLIJ', sposob: { klucz: 'ORLEN_PACZKA:ORLEN_PACZKA', dostawa: { ...ADRES_DPD, punkt: 'WS-116263-C3-01' } }, userId: uid })).rejects.toThrow(/pobrania/)
    expect(await dosylka(c.id)).toBeNull()
  })

  it('bez wyboru (jak w zamówieniu): dosyłka dziedziczy przewoźnika, bez wpisu o zmianie', async () => {
    await firma()
    const uid = await osoba()
    const z = await zamowienie()
    await zdecydujOBraku(db, { orderLineId: z.liniaBraku, akcja: 'DOSLIJ', sposob: null, userId: uid })
    const d = (await dosylka(z.id))!
    expect(d).toMatchObject({ carrier: 'PACZKOMATY' })
    expect(flagsOf(d).przewoznikRecznie).toBeUndefined()
    expect(await db.orderEvent.count({ where: { orderId: d.id, kind: 'SPOSOB_WYSYLKI_ZMIENIONY' } })).toBe(0)
    // ten sam sposób co zamówienie wybrany wprost = też bez zmiany
    const z2 = await zamowienie()
    const s = (await stanSposobuNowejPaczki(db, z2.id))!
    await zdecydujOBraku(db, { orderLineId: z2.liniaBraku, akcja: 'DOSLIJ', sposob: { klucz: s.obecna!, dostawa: null }, userId: uid })
    expect(await db.orderEvent.count({ where: { orderId: (await dosylka(z2.id))!.id, kind: 'SPOSOB_WYSYLKI_ZMIENIONY' } })).toBe(0)
  })

  it('reguły przewoźników i kolejna rewizja z kanału nie cofają wyboru dosyłki; przesyłka i numer nadania do kanału z przewoźnikiem dosyłki', async () => {
    await firma()
    const uid = await osoba()
    const z = await zamowienie({ externalId: 'np-1', stanBraku: 0 })
    await zdecydujOBraku(db, { orderLineId: z.liniaBraku, akcja: 'DOSLIJ', sposob: { klucz: DPD, dostawa: ADRES_DPD }, userId: uid })
    const d = (await dosylka(z.id))!

    // kolejny odczyt zamówienia z kanału (ta sama metoda dostawy „Paczkomaty InPost”)
    await ingestOrder(
      db,
      order(
        [
          { productId: z.jest, qty: 2, unitPriceGross: 30 },
          { productId: z.brak, qty: 1, unitPriceGross: 40 },
        ],
        { externalId: 'np-1', externalRevision: 'r2', totalGross: 100, deliveryMethod: 'Paczkomaty InPost', paymentState: 'PAID', paymentMethod: 'Przelew' },
      ),
      { now: new Date(T0.getTime() + 60_000) },
    )
    const po = await db.order.findUniqueOrThrow({ where: { id: d.id } })
    expect(po).toMatchObject({ carrier: 'DPD', shippingModule: 'DPD_BEZPOSREDNIO' })
    expect(flagsOf(po).przewoznikRecznie).toBe(true)

    // reguła przesyłki: znacznik = przewoźnik dosyłki wprost; bez znacznika metoda dostawy wskazałaby paczkomat
    const reguly = await db.carrierRule.findMany()
    const zam = { channel: po.channel, carrier: po.carrier, metodaDostawy: po.deliveryMethod, shippingModule: po.shippingModule }
    expect(regulaDlaZamowienia(reguly, { ...zam, przewoznikRecznie: true }).regula?.carrier).toBe('DPD')
    expect(regulaDlaZamowienia(reguly, { ...zam, przewoznikRecznie: false }).regula).toBeNull()

    // towar przychodzi do dosyłki: przesyłka DPD na adres z wyboru, numer nadania do kanału z przewoźnikiem DPD
    await db.shortage.updateMany({ where: { orderId: d.id }, data: { state: 'RESOLVED', resolvedAt: T0 } })
    const n = await utworzPrzesylke(db, { orderId: d.id, potwierdzoneOstrzezenia: ['waga_domyslna', 'gabaryt_podpowiedz'], userId: uid }, deps())
    expect(n).toMatchObject({ wynik: 'UTWORZONA' })
    const s = await db.shipment.findFirstOrThrow({ where: { orderId: d.id } })
    expect(s.carrier).toBe('DPD')
    expect(JSON.stringify(atrapa.calls[0]!.body)).not.toContain(PACZKOMAT)
    const numer = await db.auditLog.findFirst({ where: { entity: NUMER_NADANIA_GOTOWY, entityId: s.id } })
    expect(numer?.after).toMatchObject({ orderId: d.id, carrier: 'DPD' })
    expect(await db.shipment.count({ where: { orderId: z.id } })).toBe(0)
  })

  it('zapis sekcji „Pozycje” z karty: pola `dosylka_<id>_*` → dosyłka z wybranym przewoźnikiem; bez uprawnienia do nadawania odmowa', async () => {
    await firma()
    const uid = await osoba()
    const z = await zamowienie()
    const f = new FormData()
    f.set(`decyzja_${z.liniaBraku}`, 'DOSLIJ')
    f.set(`dosylka_${z.liniaBraku}_sposob`, DPD)
    for (const [k, v] of Object.entries({ imie: NAZWISKO, ulica: 'ul. Atrapowa', dom: '7', kod: '60-003', miasto: 'Poznań', telefon: TELEFON })) f.set(`dosylka_${z.liniaBraku}_${k}`, v)
    const zmiany = zmianyZFormularza(f)
    expect(zmiany[0]!.sposob).toMatchObject({ klucz: DPD, dostawa: { ulica: 'ul. Atrapowa', kodPocztowy: '60-003' } })

    const bezNadania = new Set([...WLASCICIEL].filter((p) => p !== 'pakowanie.stanowisko'))
    const odm = await zapiszPozycje(db, { orderId: z.id, userId: uid, uprawnienia: bezNadania, zmiany, tylkoDecyzje: true }, ENV)
    expect(odm.blad).toMatch(/pakowania i nadawania/)
    expect(await dosylka(z.id)).toBeNull()

    const w = await zapiszPozycje(db, { orderId: z.id, userId: uid, uprawnienia: WLASCICIEL, zmiany, tylkoDecyzje: true }, ENV)
    expect(w).toMatchObject({ blad: null, zmiana: true })
    expect(await dosylka(z.id)).toMatchObject({ carrier: 'DPD', shippingModule: 'DPD_BEZPOSREDNIO' })
  })
})

describe('dosyłka, która już istnieje', () => {
  it('zmiana sposobu na karcie dosyłki działa: dane odbiorcy z zamówienia głównego, główne bez zmian', async () => {
    await firma()
    const uid = await osoba()
    const z = await zamowienie()
    await zdecydujOBraku(db, { orderLineId: z.liniaBraku, akcja: 'DOSLIJ', userId: uid })
    const d = (await dosylka(z.id))!
    const s = (await stanZmianySposobu(db, d.id, ENV))!
    expect(s.powod).toBeNull()
    expect(s.ukryj).toBe(false)
    expect(s.opcje.map((o) => o.klucz)).toContain(DPD)

    expect(await zmienSposobWysylki(db, d.id, { klucz: DPD, dostawa: ADRES_DPD }, { actorId: uid, env: ENV })).toMatchObject({ wynik: 'ZAPISANO' })
    expect(await db.order.findUniqueOrThrow({ where: { id: d.id } })).toMatchObject({ carrier: 'DPD' })
    expect(await db.order.findUniqueOrThrow({ where: { id: z.id } })).toMatchObject({ carrier: 'PACZKOMATY' })
    const k = await daneKlienta(db, d.id, { actorId: uid, zakres: 'PELNY', cel: 'PODGLAD', env: ENV })
    expect(k.stan === 'PELNY' && k.rekord.email).toBe(EMAIL)
  })
})

describe('Allegro', () => {
  it('dosyłka zamówienia z Wysyłam z Allegro: lista bez tej usługi, okno ostrzega; DPD działa; powrót paczki na Wysyłam z Allegro odrzucony', async () => {
    await firma()
    const uid = await osoba()
    const z = await zamowienie({ channel: 'ALLEGRO', deliveryMethod: 'Allegro Paczkomaty InPost' })
    expect((await db.order.findUniqueOrThrow({ where: { id: z.id } })).shippingModule).toBe('WYSYLAM_Z_ALLEGRO')
    const s = (await stanSposobuNowejPaczki(db, z.id))!
    expect(s.domyslnaBezNadania).toBe(true)
    expect(s.opcje.some((o) => o.shippingModule === 'WYSYLAM_Z_ALLEGRO')).toBe(false)
    expect(s.opcje.map((o) => o.klucz)).toContain(DPD)

    // dosyłka jak w zamówieniu: karta dosyłki mówi, że Wysyłam z Allegro jej nie nada, i nie podsuwa tej usługi
    await zdecydujOBraku(db, { orderLineId: z.liniaBraku, akcja: 'DOSLIJ', userId: uid })
    const d1 = (await dosylka(z.id))!
    const k1 = (await stanZmianySposobu(db, d1.id, ENV))!
    expect(k1.uwagi).toContain(PACZKA_BEZ_ALLEGRO)
    expect(k1.opcje.some((o) => o.shippingModule === 'WYSYLAM_Z_ALLEGRO')).toBe(false)
    expect(await zmienSposobWysylki(db, d1.id, { klucz: DPD, dostawa: ADRES_DPD }, { actorId: uid, env: ENV })).toMatchObject({ wynik: 'ZAPISANO' })
    expect(await zmienSposobWysylki(db, d1.id, { klucz: 'ALLEGRO:WYSYLAM_Z_ALLEGRO', dostawa: null }, { actorId: uid, env: ENV })).toEqual({ wynik: 'ODMOWA', powod: PACZKA_BEZ_ALLEGRO })
    // zamówienie główne dalej przez Wysyłam z Allegro
    expect(await db.order.findUniqueOrThrow({ where: { id: z.id } })).toMatchObject({ carrier: 'ALLEGRO', shippingModule: 'WYSYLAM_Z_ALLEGRO' })
  })
})

describe('„Podziel zamówienie” z wyborem przewoźnika', () => {
  it('nowa paczka kurierem DPD; błędny wybór = bez podziału; pola formularza `paczka_*`', async () => {
    await firma()
    const uid = await osoba()
    const z = await zamowienie({ stanBraku: 5 })
    const ctx = { orderId: z.id, userId: uid, uprawnienia: WLASCICIEL }
    const zle = await podzielZamowienie(db, { ...ctx, wybor: { [z.liniaJest]: '1' }, sposob: { klucz: DPD, dostawa: { ...ADRES_DPD, miasto: null } } }, ENV)
    expect(zle).toMatchObject({ zmiana: false, blad: expect.stringMatching(/Sposób wysyłki nowej paczki: .*adres/) })
    expect(await dosylka(z.id)).toBeNull()

    const f = new FormData()
    f.set('paczka_sposob', DPD)
    for (const [k, v] of Object.entries({ imie: NAZWISKO, ulica: 'ul. Atrapowa', dom: '7', kod: '60-003', miasto: 'Poznań', telefon: TELEFON })) f.set(`paczka_${k}`, v)
    const sposob = sposobZPol((n) => f.get(n), 'paczka_')
    const w = await podzielZamowienie(db, { ...ctx, wybor: { [z.liniaJest]: '1' }, sposob }, ENV)
    expect(w).toMatchObject({ blad: null, zmiana: true })
    const p = (await db.order.findUniqueOrThrow({ where: { id: w.childOrderId! } }))!
    expect(p).toMatchObject({ carrier: 'DPD', shippingModule: 'DPD_BEZPOSREDNIO', parentOrderId: z.id })
    expect(p.totalGross.toString()).toBe('0')
    expect(flagsOf(p).przewoznikRecznie).toBe(true)
    expect((await db.order.findUniqueOrThrow({ where: { id: z.id } })).carrier).toBe('PACZKOMATY')
    expect(sposobZPol(() => null, 'paczka_')).toBeNull()
    await expectInvariants(db)
  })
})

describe('uprawnienia wyboru przewoźnika nowej paczki', () => {
  it('bez pełnych danych klientów (także dla odbioru osobistego): odmowa, paczka nie powstaje', async () => {
    await firma()
    const uid = await osoba()
    const z = await zamowienie({ stanBraku: 5 })
    const bezDanych = new Set([...WLASCICIEL].filter((p) => p !== 'klienci.dane')) as typeof WLASCICIEL
    const w = await podzielZamowienie(db, { orderId: z.id, userId: uid, uprawnienia: bezDanych, wybor: { [z.liniaJest]: '1' }, sposob: { klucz: 'OSOBISTY:BRAK', dostawa: null } }, ENV)
    expect(w).toMatchObject({ zmiana: false, blad: expect.stringMatching(/pełnych danych klientów/) })
    expect(await dosylka(z.id)).toBeNull()
  })
})

describe('wyjątek przy zapisie sposobu wysyłki na utworzonej paczce', () => {
  it('dosyłka: decyzja o braku i zdarzenie zapisane, uwaga zamiast błędu; ponowny klik nie robi drugiej dosyłki', async () => {
    await firma()
    const uid = await osoba()
    const z = await zamowienie()
    const bledy = vi.spyOn(console, 'error').mockImplementation(() => {})
    // instancja bez klucza skrótów: zapis rekordu klienta na paczce rzuca dopiero po utworzeniu dosyłki
    vi.stubEnv('CUSTOMER_LOOKUP_KEY', '')
    const w = await zdecydujOBraku(db, { orderLineId: z.liniaBraku, akcja: 'DOSLIJ', sposob: { klucz: DPD, dostawa: ADRES_DPD }, userId: uid })
    expect(w).toMatchObject({ zmiana: true, dryRun: false })
    expect(w.uwaga).toBe(`Dosyłka: ${PACZKA_Z_PRZEWOZNIKIEM_ZAMOWIENIA}`)
    const d = (await dosylka(z.id))!
    expect(d.carrier).toBe('PACZKOMATY')
    expect(await db.shortageDecision.count({ where: { orderLineId: z.liniaBraku, action: 'DOSLIJ' } })).toBe(1)
    expect(await db.orderEvent.count({ where: { orderId: z.id, kind: 'DECYZJA_BRAK' } })).toBe(1)
    // log z przyczyną, bez danych klienta
    expect(bledy.mock.calls.flat().join(' ')).toMatch(/sposob-nowej-paczki.*BrakKluczaSkrotow/)
    expect(bledy.mock.calls.flat().join(' ')).not.toContain(NAZWISKO)
    await zdecydujOBraku(db, { orderLineId: z.liniaBraku, akcja: 'DOSLIJ', sposob: { klucz: DPD, dostawa: ADRES_DPD }, userId: uid })
    expect(await db.order.count({ where: { parentOrderId: z.id } })).toBe(1)
  })

  it('podział: paczka powstała, wynik z uwagą zamiast wyjątku, druga paczka nie powstaje', async () => {
    await firma()
    const uid = await osoba()
    const z = await zamowienie({ stanBraku: 5 })
    const bledy = vi.spyOn(console, 'error').mockImplementation(() => {})
    const ctx = { orderId: z.id, userId: uid, uprawnienia: WLASCICIEL }
    const w = await podzielZamowienie(db, { ...ctx, wybor: { [z.liniaJest]: '1' }, sposob: { klucz: DPD, dostawa: ADRES_DPD } }, { ...ENV, CUSTOMER_LOOKUP_KEY: '' })
    expect(w).toMatchObject({ zmiana: true, blad: expect.stringContaining(PACZKA_Z_PRZEWOZNIKIEM_ZAMOWIENIA) })
    expect(await db.order.count({ where: { parentOrderId: z.id } })).toBe(1)
    expect((await db.order.findUniqueOrThrow({ where: { id: w.childOrderId! } })).carrier).toBe('PACZKOMATY')
    expect(bledy.mock.calls.flat().join(' ')).not.toContain(NAZWISKO)
    await expectInvariants(db)
  })
})

describe('dane klienta w rodzinie zamówienia', () => {
  /** Rekord głównego z danymi, których kopia paczki nie potrzebuje: faktura z NIP-em, login, uwagi. */
  async function glowneZFaktura(o: Parameters<typeof zamowienie>[0] = {}) {
    const z = await zamowienie(o)
    const r = rekordZOdbiorcy(ODBIORCA_PACZKOMAT)
    const faktura = { nazwa: 'Firma Testowa', nip: '9999999999', ulica: 'ul. Fakturowa 1', kodPocztowy: '60-001', miasto: 'Poznań', kraj: 'PL' }
    await zapiszRekordKlienta(db, z.id, { ...r, faktura, login: 'kupujacy_test', uwagiKlienta: 'proszę dzwonić' }, { source: 'RECZNE', fetchedAt: T0, env: ENV, nadpiszReczne: true })
    return z
  }
  const doslij = async (z: { liniaBraku: string; id: string }, uid: string, zWyborem = true) => {
    await zdecydujOBraku(db, { orderLineId: z.liniaBraku, akcja: 'DOSLIJ', ...(zWyborem ? { sposob: { klucz: DPD, dostawa: ADRES_DPD } } : {}), userId: uid })
    return (await dosylka(z.id))!
  }

  it('kopia na dosyłce: tylko dane odbiorcy (adres, punkt, telefon, e-mail), bez faktury, NIP-u, loginu i uwag', async () => {
    await firma()
    const uid = await osoba()
    const z = await glowneZFaktura()
    const d = await doslij(z, uid)
    const k = await daneKlienta(db, d.id, { actorId: uid, zakres: 'PELNY', cel: 'PODGLAD', env: ENV })
    expect(k.stan).toBe('PELNY')
    if (k.stan !== 'PELNY') return
    expect(k.rekord).toMatchObject({ faktura: null, uwagiKlienta: null, email: EMAIL, telefon: TELEFON })
    expect(k.rekord.login ?? null).toBeNull()
    expect(k.rekord.dostawa).toMatchObject({ ulica: 'ul. Atrapowa' })
    expect((await db.orderCustomer.findUniqueOrThrow({ where: { orderId: d.id } })).nipHash).toBeNull()
  })

  it('„Usuń dane klienta” z karty głównego i z karty paczki czyści całą rodzinę; faktura paczki blokuje jak faktura głównego', async () => {
    await firma()
    const uid = await osoba()
    const z = await glowneZFaktura()
    const d = await doslij(z, uid)
    const obce = await glowneZFaktura()
    expect(await usunDaneRodziny(db, ENV, z.id, new Date())).toEqual({ usuniete: 2, bledy: 0, glowne: z.id })
    expect(await db.orderCustomer.count({ where: { orderId: { in: [z.id, d.id] }, purgedAt: null } })).toBe(0)
    expect(await db.orderCustomer.count({ where: { orderId: obce.id, purgedAt: null } })).toBe(1)

    // z karty paczki: rodzina od zamówienia głównego
    const z2 = await glowneZFaktura()
    const d2 = await doslij(z2, uid)
    // id zamówienia głównego trafia do wpisu audytu akcji (wpis jest na id klikniętej paczki)
    expect(await usunDaneRodziny(db, ENV, d2.id, new Date())).toEqual({ usuniete: 2, bledy: 0, glowne: z2.id })
    expect(await db.orderCustomer.count({ where: { orderId: { in: [z2.id, d2.id] }, purgedAt: null } })).toBe(0)

    // faktura na paczce: usunięcie zablokowane także z karty głównego
    const z3 = await glowneZFaktura()
    const d3 = await doslij(z3, uid, false)
    expect(await fakturaWOkresie(db, z3.id)).toEqual({ blokada: false, do: null })
    await db.invoiceAttempt.create({ data: { orderId: d3.id, packageNo: d3.packageNo, attemptNo: 1, idExternal: `${d3.id}/${d3.packageNo}/1`, state: 'ISSUED' } })
    expect((await fakturaWOkresie(db, z3.id)).blokada).toBe(true)
    expect((await fakturaWOkresie(db, d3.id)).blokada).toBe(true)
  })

  /** Dosyłka z własną kopią danych odbiorcy, której zamówienie główne ma już dane usunięte (np. stan sprzed tej zasady). */
  async function kopiaZaUsunietymGlownym(uid: string, status: 'DO_REALIZACJI' | 'WYSLANE' = 'WYSLANE') {
    const z = await glowneZFaktura()
    const d = await doslij(z, uid)
    await usunDaneKlientow(db, ENV, { where: { purgedAt: null, orderId: z.id }, now: new Date() })
    if (status !== 'DO_REALIZACJI') await db.order.update({ where: { id: d.id }, data: { status } })
    expect(await db.orderCustomer.count({ where: { orderId: d.id, purgedAt: null } })).toBe(1)
    return d
  }
  const maDane = async (orderId: string) => (await db.orderCustomer.count({ where: { orderId, purgedAt: null } })) === 1
  const trybUsuwania = () => db.customerDataSettings.upsert({ where: { organizationId: ORG_A }, update: { trybRetencji: 'USUWAJ' }, create: { trybRetencji: 'USUWAJ' } })

  it('retencja: tryb raport tylko liczy kopie paczek za usuniętym głównym, tryb usuwania je usuwa', async () => {
    await firma()
    const uid = await osoba()
    const d = await kopiaZaUsunietymGlownym(uid)
    // paczka, której główne ma dane: zostaje w obu trybach
    const z2 = await glowneZFaktura()
    const d2 = await doslij(z2, uid)
    await db.order.update({ where: { id: d2.id }, data: { status: 'WYSLANE' } })

    const raport = await przebiegRetencji(db, ENV, { now: new Date() })
    expect(await maDane(d.id)).toBe(true)
    expect(await db.auditLog.count({ where: { entity: 'KLIENT_USUNIECIE' } })).toBe(0)
    expect(raport).toMatchObject({ tryb: 'RAPORT', kopiePaczek: 1, usuniete: 0 })
    expect((await db.customerDataSettings.findFirstOrThrow()).ostatniPoTerminie).toBe(1)

    await trybUsuwania()
    const usun = await przebiegRetencji(db, ENV, { now: new Date() })
    expect(usun).toMatchObject({ tryb: 'USUWAJ', kopiePaczek: 1 })
    expect(await maDane(d.id)).toBe(false)
    expect(await maDane(d2.id)).toBe(true)
    expect(await db.customerDataSettings.findFirstOrThrow()).toMatchObject({ ostatniPoTerminie: 0, ostatnioUsunieto: 1 })
  })

  it('retencja: kopia zostaje na paczce w realizacji, z własną fakturą w okresie przechowywania i z otwartym zwrotem', async () => {
    await firma()
    const uid = await osoba()
    const wRealizacji = await kopiaZaUsunietymGlownym(uid, 'DO_REALIZACJI')
    const zFaktura = await kopiaZaUsunietymGlownym(uid)
    await db.invoiceAttempt.create({ data: { orderId: zFaktura.id, packageNo: zFaktura.packageNo, attemptNo: 1, idExternal: `${zFaktura.id}/${zFaktura.packageNo}/1`, state: 'ISSUED' } })
    const zeZwrotem = await kopiaZaUsunietymGlownym(uid)
    await db.return.create({ data: { orderId: zeZwrotem.id, status: 'ZGLOSZONY' } })
    const wyslana = await kopiaZaUsunietymGlownym(uid)
    await trybUsuwania()
    const r = await przebiegRetencji(db, ENV, { now: new Date() })
    expect(await maDane(wyslana.id)).toBe(false)
    expect(await maDane(wRealizacji.id)).toBe(true)
    expect(await maDane(zFaktura.id)).toBe(true)
    expect(await maDane(zeZwrotem.id)).toBe(true)
    expect(r.kopiePaczek).toBe(1)
    // po wysyłce paczka w realizacji traci kopię w kolejnym przebiegu
    await db.order.update({ where: { id: wRealizacji.id }, data: { status: 'WYSLANE' } })
    await przebiegRetencji(db, ENV, { now: new Date() })
    expect(await maDane(wRealizacji.id)).toBe(false)
  })

  it('dokument sprzedaży paczki z własną kopią czyta nabywcę z zamówienia głównego', async () => {
    await firma()
    const uid = await osoba()
    const z = await glowneZFaktura()
    const d = await doslij(z, uid)
    expect(await db.orderCustomer.count({ where: { orderId: d.id } })).toBe(1)
    const f = await odbiorcaDoCelu(db, d.id, 'FAKTURA', { modul: 'faktury', env: ENV })
    expect(f).toMatchObject({ zrodlo: 'BAZA', odbiorca: { faktura: { nip: '9999999999', nazwa: 'Firma Testowa' } } })
    // przesyłka dalej z własnej kopii paczki (adres wybrany przy tworzeniu)
    const p = await odbiorcaDoCelu(db, d.id, 'PRZESYLKA', { modul: 'wysylka', env: ENV })
    expect(p.odbiorca?.dostawa).toMatchObject({ ulica: 'ul. Atrapowa' })
  })
})

describe('odbiorca paczki dodatkowej bez własnego rekordu', () => {
  for (const channel of ['WOO_SD', 'ALLEGRO'] as const) {
    it(`${channel}: nadanie i faktura czytają rekord zamówienia głównego (z ręczną poprawką adresu), nie kanał`, async () => {
      await firma()
      const uid = await osoba()
      const z = await zamowienie({ channel })
      const poprawiona = { imieNazwisko: NAZWISKO, firma: null, ulica: 'ul. Poprawiona', numerDomu: '3', numerLokalu: null, kodPocztowy: '60-002', miasto: 'Poznań', kraj: 'PL' }
      await zapiszRekordKlienta(db, z.id, { ...rekordZOdbiorcy(ODBIORCA_PACZKOMAT), dostawa: poprawiona }, { source: 'RECZNE', fetchedAt: T0, env: ENV, nadpiszReczne: true })
      await zdecydujOBraku(db, { orderLineId: z.liniaBraku, akcja: 'DOSLIJ', userId: uid })
      const d = (await dosylka(z.id))!
      expect(await db.orderCustomer.count({ where: { orderId: d.id } })).toBe(0)
      const p = await odbiorcaDoCelu(db, d.id, 'PRZESYLKA', { modul: 'wysylka', env: ENV })
      expect(p.zrodlo).toBe('BAZA')
      expect(p.odbiorca?.dostawa).toMatchObject({ ulica: 'ul. Poprawiona', kodPocztowy: '60-002' })
      expect(p.odbiorca?.faktura).toBeNull()
      const f = await odbiorcaDoCelu(db, d.id, 'FAKTURA', { modul: 'faktury', env: ENV })
      expect(f.odbiorca?.dostawa).toMatchObject({ ulica: 'ul. Poprawiona' })
    })
  }

  it('podgląd przesyłki (punkt odbioru, kraj) czyta rekord zamówienia głównego, jak nadanie', async () => {
    await firma()
    const uid = await osoba()
    const z = await zamowienie()
    await zdecydujOBraku(db, { orderLineId: z.liniaBraku, akcja: 'DOSLIJ', userId: uid })
    const d = (await dosylka(z.id))!
    expect(await db.orderCustomer.count({ where: { orderId: d.id } })).toBe(0)
    expect(await punktOdbioruZBazy(db, d.id, ENV)).toEqual({ stan: 'JEST', kod: PACZKOMAT })
    expect(await krajDostawyZBazy(db, d.id)).toBe('PL')
  })
})
