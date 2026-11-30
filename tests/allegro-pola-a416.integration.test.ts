// Wysyłam z Allegro odrzuca przesyłkę z powodu pola (FIELD_TOO_LONG): host zapisuje komunikat z nazwą pola
// i miejscem poprawki, bez wartości pola; limit długości z karty „Wysyłam z Allegro” daje ostrzeżenie w podglądzie
// i w kroku „Sprawdź przed nadaniem”, a po skróceniu pola w „Popraw adres…” ostrzeżenie znika.
// Baza testowa i atrapa zapisu Allegro (tests/allegro-zapis-atrapa.ts); dane fikcyjne, zero połączeń z Allegro.
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createUserWithHash, grantMembership } from '@/lib/auth/sesje'
import type { OrderRecipient } from '@/lib/adaptery/kontrakt'
import { ALLEGRO_SECRETS as S } from '@/lib/adaptery/allegro'
import { writeAccountSecrets } from '@/lib/adaptery/rotacja-sekretow'
import { poprawDostawe } from '@/lib/klienci/poprawka'
import { rekordZOdbiorcy } from '@/lib/klienci/rekord'
import { zapiszRekordKlienta } from '@/lib/klienci/zapis'
import { ingestOrder } from '@/lib/rdzen/zamowienia'
import { setSecret } from '@/lib/sekrety'
import { utworzPrzesylke, type DepsNadania, type ZlecenieNadania } from '@/lib/wysylka/nadanie'
import { ostrzezeniaDoPotwierdzenia, prepareForOrder, przeliczPodgladPoPoprawceOdbiorcy } from '@/lib/wysylka/podglad'
import { API, AUTH, deliveryProposal, FAKE_CLIENT_ID, FAKE_CLIENT_SECRET, FakeAllegroZapis, UA } from './allegro-zapis-atrapa'
import { ORG_A, testDb, testSystemDb, truncateAll } from './db'
import { order, product, seedBase, T0 } from './rdzen-fixtures'

const db = testDb()
const sys = testSystemDb()
afterAll(async () => {
  await db.$disconnect()
})

const FORM = '29a8e3c0-7f1b-11ef-9d6f-0d1c5b7a1e01'
const KLUCZE = `1:${'3'.repeat(64)}`
const ENV = { APP_ENCRYPTION_KEY: '0'.repeat(64), EKRANY_PRACA: '1', CUSTOMER_DATA_KEYS: KLUCZE, CUSTOMER_LOOKUP_KEY: 'c'.repeat(64) }
const SCOPE = { channel: 'ALLEGRO' as const, channelAccountId: 'allegro' }
/** Nazwa fikcyjna, 33 znaki: ponad limit 30 z ustawień testu; krótka mieści się w limicie. */
const FIRMA_DLUGA = 'Hurtownia Atrapka Nr 5 Testowo Sp'
const FIRMA_KROTKA = 'Hurtownia Atrapka Nr5'
const ODBIORCA: OrderRecipient = {
  dostawa: { imieNazwisko: 'Anna Fikcyjna', firma: FIRMA_DLUGA, ulica: 'ul. Atrapowa 9', numerDomu: null, numerLokalu: null, kodPocztowy: '60-002', miasto: 'Poznań', kraj: 'PL', telefon: '+48 511 222 333', email: 'anna@example.test' },
  punktOdbioru: null,
  faktura: null,
  problemy: ['adres_bez_podzialu'],
}

let fake: FakeAllegroZapis
const deps = (): DepsNadania => ({ fetch: fake.fetch, env: ENV, secrets: { env: ENV, envFallback: false }, http: { pollDelayMs: 0, minIntervalMs: 0 } })

async function zamowienie(): Promise<string> {
  const pid = await product(db, `HERB-${Math.random().toString(36).slice(2, 8)}`, 50)
  const r = await ingestOrder(db, order([{ productId: pid, qty: 1, unitPriceGross: 30 }], { channel: 'ALLEGRO', externalId: FORM, paymentState: 'PAID', paymentMethod: 'ONLINE' }), { now: T0 })
  await zapiszRekordKlienta(db, r.orderId!, rekordZOdbiorcy(ODBIORCA), { source: 'RECZNE', fetchedAt: T0, env: ENV })
  return r.orderId!
}

/** Limit z karty „Wysyłam z Allegro” (ustawienia konta `allegro`, jak zapisuje panel). */
async function limity(v: string) {
  const org = await db.organization.findFirstOrThrow({ select: { id: true, settings: true } })
  const s = (org.settings ?? {}) as Record<string, unknown>
  await db.organization.update({ where: { id: org.id }, data: { settings: { ...s, przewoznicy: { ustawienia: { allegro: { limityPolOdbiorcy: v } } } } } })
}

const zlecenie = (orderId: string, potwierdzone: string[] = []): ZlecenieNadania => ({ orderId, gabaryt: 'ALLEGRO_A', userId: 'u-test', potwierdzoneOstrzezenia: potwierdzone })

beforeEach(async () => {
  await truncateAll(db)
  await seedBase(db)
  // podgląd czyta dane klienta z bazy kluczami z procesu (jak punkt odbioru)
  vi.stubEnv('CUSTOMER_DATA_KEYS', KLUCZE)
  vi.stubEnv('CUSTOMER_LOOKUP_KEY', 'c'.repeat(64))
  fake = new FakeAllegroZapis()
  fake.base.clock = () => T0.getTime()
  fake.wys.proposals.set(FORM, deliveryProposal(FORM))
  await db.channelConfig.updateMany({ where: SCOPE, data: { statusMode: 'PRACA', config: { apiUrl: API, authUrl: AUTH, userAgent: UA } } })
  await setSecret(db, S.clientId, FAKE_CLIENT_ID, ENV, SCOPE)
  await setSecret(db, S.clientSecret, FAKE_CLIENT_SECRET, ENV, SCOPE)
  const pair = fake.base.issuePair()
  await writeAccountSecrets(db, SCOPE, { [S.access]: pair.access, [S.refresh]: pair.refresh, [S.expiresAt]: new Date(T0.getTime() + 10 * 3600_000).toISOString() }, ENV)
  await db.carrierRule.updateMany({ where: { carrier: 'ALLEGRO' }, data: { shippingModule: 'WYSYLAM_Z_ALLEGRO', adapterKey: 'allegro.wysylam.zapis.v1', config: { zapisWlaczony: true } } })
})
afterEach(() => {
  vi.unstubAllEnvs()
})

describe('odmowa Allegro z nazwą pola', () => {
  it('FIELD_TOO_LONG receiver.company: przesyłka BLAD, powód z polem Firma i miejscem poprawki, bez wartości pola', async () => {
    const id = await zamowienie()
    fake.nextCreateOutcome = ['ERROR']
    fake.createErrorCode = 'FIELD_TOO_LONG'
    fake.createErrorPath = 'input.receiver.company'
    const pierwsza = await utworzPrzesylke(db, zlecenie(id), deps())
    const w = pierwsza.wynik === 'ODMOWA' && pierwsza.doPotwierdzenia ? await utworzPrzesylke(db, zlecenie(id, pierwsza.doPotwierdzenia.map((d) => d.kod)), deps()) : pierwsza
    expect(w.wynik, JSON.stringify(w)).toBe('BLAD')
    const s = await db.shipment.findFirstOrThrow({ where: { orderId: id } })
    expect(s.state).toBe('BLAD')
    expect(s.lastError).toContain('pole Firma jest za długie. Skróć je w „Popraw adres albo punkt odbioru przed nadaniem”')
    expect(s.lastError).toContain('FIELD_TOO_LONG receiver.company')
    // atrapa powtarza wartość pola w message/userMessage/details: nie trafia ani do bazy, ani do wyniku
    expect(s.lastError).not.toContain('Atrapka')
    expect(JSON.stringify(w)).not.toContain('Atrapka')
    expect(JSON.stringify(await db.auditLog.findMany())).not.toContain('Atrapka')
  })
})

describe('limit długości pola w podglądzie i przed nadaniem', () => {
  it('bez limitu w ustawieniach: brak ostrzeżenia (limitów nie ma w kodzie)', async () => {
    const id = await zamowienie()
    const p = await prepareForOrder(db, id, 'ALLEGRO_A')
    expect(p.wynik === 'przygotowane' ? p.parcel.problems.map((x) => x.kod) : []).not.toContain('pole_za_dlugie_firma')
  })

  it('limit innej metody (InPost) nie dotyczy zamówienia „Allegro One Box”', async () => {
    await limity('InPost: firma=10')
    const id = await zamowienie()
    const p = await prepareForOrder(db, id, 'ALLEGRO_A')
    expect(p.wynik === 'przygotowane' ? p.parcel.problems.map((x) => x.kod) : []).not.toContain('pole_za_dlugie_firma')
  })

  it('Firma dłuższa niż limit: OSTRZEZENIE z długością i limitem, krok „Sprawdź przed nadaniem”, nadanie czeka na potwierdzenie; po skróceniu znika i przesyłka powstaje', async () => {
    await limity('Allegro One: firma=30')
    const id = await zamowienie()
    const p = await prepareForOrder(db, id, 'ALLEGRO_A')
    expect(p.wynik).toBe('przygotowane')
    const problem = p.wynik === 'przygotowane' ? p.parcel.problems.find((x) => x.kod === 'pole_za_dlugie_firma') : undefined
    expect(problem).toMatchObject({ poziom: 'OSTRZEZENIE', tekst: expect.stringContaining('Pole Firma odbiorcy ma 33 znaki, a limit tej metody dostawy w ustawieniach to 30') })
    expect(problem!.tekst).not.toContain('Atrapka')
    expect((await ostrzezeniaDoPotwierdzenia(db, id)).map((d) => d.kod)).toContain('pole_za_dlugie_firma')
    // zapisany podgląd w bazie bez wartości pola
    expect(JSON.stringify((await db.preparedShipment.findFirstOrThrow({ where: { orderId: id } })).problems)).not.toContain('Atrapka')

    // nadanie bez potwierdzenia: odmowa „do potwierdzenia” z tym ostrzeżeniem, nic nie poszło do Allegro
    const w = await utworzPrzesylke(db, zlecenie(id), deps())
    expect(w).toMatchObject({ wynik: 'ODMOWA' })
    expect(w.wynik === 'ODMOWA' ? (w.doPotwierdzenia ?? []).map((d) => d.kod) : []).toContain('pole_za_dlugie_firma')
    expect(fake.writes()).toEqual([])

    // poprawka odbiorcy (formularz „Popraw adres…”) i przeliczenie podglądu po zapisie
    const u = await createUserWithHash(sys, { email: 'biuro-a416@example.test', name: 'biuro', passwordHash: 'x' })
    await grantMembership(sys, { email: 'biuro-a416@example.test', organizationId: ORG_A, role: 'WLASCICIEL' })
    const r = await poprawDostawe(db, id, { imieNazwisko: 'Anna Fikcyjna', firma: FIRMA_KROTKA, ulica: 'ul. Atrapowa', numerDomu: '9', numerLokalu: null, kodPocztowy: '60-002', miasto: 'Poznań', telefon: '+48 511 222 333', punkt: null }, { actorId: u.id, env: ENV })
    expect(r.wynik).toBe('ZAPISANO')
    await przeliczPodgladPoPoprawceOdbiorcy(db, id)
    expect((await ostrzezeniaDoPotwierdzenia(db, id)).map((d) => d.kod)).not.toContain('pole_za_dlugie_firma')
    const po = await db.preparedShipment.findFirstOrThrow({ where: { orderId: id } })
    expect(po.parcelSize).toBe('ALLEGRO_A')

    const pierwsza = await utworzPrzesylke(db, zlecenie(id), deps())
    expect(pierwsza.wynik === 'ODMOWA' ? (pierwsza.doPotwierdzenia ?? []).map((d) => d.kod) : []).not.toContain('pole_za_dlugie_firma')
    const koniec = pierwsza.wynik === 'ODMOWA' && pierwsza.doPotwierdzenia ? await utworzPrzesylke(db, zlecenie(id, pierwsza.doPotwierdzenia.map((d) => d.kod)), deps()) : pierwsza
    expect(koniec.wynik, JSON.stringify(koniec)).toBe('UTWORZONA')
    expect([...fake.createCommands.values()][0]!.input['receiver']).toMatchObject({ company: FIRMA_KROTKA })
  })

  it('pakujący potwierdza ostrzeżenie świadomie: komenda idzie z pełną nazwą (bez ucinania)', async () => {
    await limity('firma=30')
    const id = await zamowienie()
    const pierwsza = await utworzPrzesylke(db, zlecenie(id), deps())
    const kody = pierwsza.wynik === 'ODMOWA' ? (pierwsza.doPotwierdzenia ?? []).map((d) => d.kod) : []
    expect(kody).toContain('pole_za_dlugie_firma')
    const w = await utworzPrzesylke(db, zlecenie(id, kody), deps())
    expect(w.wynik, JSON.stringify(w)).toBe('UTWORZONA')
    expect([...fake.createCommands.values()][0]!.input['receiver']).toMatchObject({ company: FIRMA_DLUGA })
  })
})
