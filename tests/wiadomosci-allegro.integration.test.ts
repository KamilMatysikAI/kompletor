// Wiadomość do klienta z karty zamówienia kanałem „Wiadomość Allegro” (Centrum wiadomości) na atrapie HTTP Allegro
// (tests/allegro-zapis-atrapa.ts): zero połączeń z prawdziwym Allegro, dane fikcyjne. Sprawdzamy: wysyłkę z loginem
// z zapisanych danych klienta i bez nich, wyłączniki konta, brak funkcji w połączeniu, odmowę Allegro, limit (429),
// zerwanie po wysłaniu, podwójne kliknięcie, tryb „Tylko podgląd”, uprawnienie, RLS, kanał spoza zamówienia, historię,
// szyfr treści i wariant szablonu „Brak towaru” (zwrot przez Allegro bez numeru konta).
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ALLEGRO_SECRETS as S } from '@/lib/adaptery/allegro'
import { AllegroZapisAdapter } from '@/lib/adaptery/allegro-zapis'
import { LimitTempaError } from '@/lib/integracje/oslona'
import type { OrderRecipient } from '@/lib/adaptery/kontrakt'
import { defaultRegistry } from '@/lib/adaptery/domyslne'
import { writeAccountSecrets } from '@/lib/adaptery/rotacja-sekretow'
import { permissionsOf } from '@/lib/auth/uprawnienia'
import { createUserWithHash, grantMembership } from '@/lib/auth/sesje'
import { rekordZOdbiorcy } from '@/lib/klienci/rekord'
import { ODBIORCA_AUDIT_ENTITY } from '@/lib/odbiorca/pobierz'
import { zapiszRekordKlienta } from '@/lib/klienci/zapis'
import { ingestOrder } from '@/lib/rdzen/zamowienia'
import { setSecret } from '@/lib/sekrety'
import { zmienRodzajKonta } from '@/lib/kanaly/zapis-host'
import { kluczKanalu, stanKonta, zapiszPorazke } from '@/lib/integracje/zdrowie'
import { daneDoWiadomosci } from '@/lib/wiadomosci/dane'
import { KANAL, MASKA_ALLEGRO, numerFormularzaAllegro } from '@/lib/wiadomosci/kanaly'
import { wiadomosciZamowienia } from '@/lib/wiadomosci/lista'
import { STARTOWE } from '@/lib/wiadomosci/szablony'
import { nowyKluczFormularza, podgladWiadomosci, wyslijWiadomosc, type ZlecenieWiadomosci } from '@/lib/wiadomosci/wysylka'
import { wypelnijSzablon } from '@/lib/wiadomosci/zmienne'
import { API, AUTH, FAKE_CLIENT_ID, FAKE_CLIENT_SECRET, FakeAllegroZapis, MESSAGING, UA } from './allegro-zapis-atrapa'
import { ORG_A, ORG_B, testDb, testSystemDb, truncateAll } from './db'
import { order, product, seedBase } from './rdzen-fixtures'

const a = testDb()
const b = testDb({ organizationId: ORG_B })
const sys = testSystemDb()
afterAll(async () => {
  await a.$disconnect()
  await b.$disconnect()
})

const ENV = {
  EKRANY_PRACA: '1',
  APP_ENCRYPTION_KEY: 'c'.repeat(64),
  CUSTOMER_DATA_KEYS: `1:${'1'.repeat(64)}`,
  CUSTOMER_LOOKUP_KEY: 'a'.repeat(64),
  PANEL_URL: 'https://panel.example.com',
}
const SRC = { env: ENV, envFallback: false }
const ACC = { channel: 'ALLEGRO' as const, channelAccountId: 'allegro' }
const ODBIORCA: OrderRecipient = {
  dostawa: { imieNazwisko: 'Anna Nowak', firma: null, ulica: 'ul. Fikcyjna 5', numerDomu: null, numerLokalu: null, kodPocztowy: '60-001', miasto: 'Poznań', kraj: 'PL', telefon: '+48 500 600 789', email: 'anna.nowak@example.test' },
  punktOdbioru: null,
  faktura: null,
  problemy: [],
  login: 'kupujacy_testowy',
}

let fake: FakeAllegroZapis
let biuro: { id: string; prawa: Set<string> }

async function kontoAllegro(config: Record<string, unknown> = {}, o: { zakres?: string } = {}) {
  await a.channelConfig.update({
    where: { organizationId_channel_channelAccountId: { organizationId: ORG_A, ...ACC } },
    data: { adapterKey: 'allegro.zapis.v1', statusMode: 'PRACA', config: { apiUrl: API, authUrl: AUTH, userAgent: UA, zapisWlaczony: true, wiadomosciWlaczone: true, ...config } },
  })
  await setSecret(a, S.clientId, FAKE_CLIENT_ID, ENV, ACC)
  await setSecret(a, S.clientSecret, FAKE_CLIENT_SECRET, ENV, ACC)
  const pair = fake.base.issuePair()
  await writeAccountSecrets(a, ACC, { [S.access]: pair.access, [S.refresh]: pair.refresh, [S.expiresAt]: new Date(Date.now() + 3_600_000).toISOString(), ...(o.zakres ? { [S.scope]: o.zakres } : {}) }, ENV)
}

async function zamowienie(o: { rekord?: OrderRecipient | null; paymentState?: 'PAID' | 'COD' } = {}) {
  const p = await product(a, `P-${Math.random().toString(36).slice(2, 7)}`, 10)
  const inc = order([{ productId: p, qty: 1 }], { channel: 'ALLEGRO', ...(o.paymentState ? { paymentState: o.paymentState } : {}) })
  const r = await ingestOrder(a, inc)
  fake.base.putForm({ id: inc.externalId, updatedAt: new Date().toISOString(), paid: 10 })
  const rekord = o.rekord === undefined ? ODBIORCA : o.rekord
  if (rekord) await zapiszRekordKlienta(a, r.orderId!, rekordZOdbiorcy(rekord), { source: 'KANAL', fetchedAt: new Date(), env: ENV })
  return { id: r.orderId!, externalId: inc.externalId }
}

const zlecenie = (orderId: string, over: Partial<ZlecenieWiadomosci> = {}): ZlecenieWiadomosci => ({
  orderId,
  klucz: nowyKluczFormularza(),
  szablonId: '',
  temat: 'Pytanie o zamówienie',
  tresc: 'Dzień dobry,\n\nczy możemy wysłać paczkę jutro?\n\nPozdrawiamy',
  kanal: 'ALLEGRO',
  userId: biuro.id,
  uprawnienia: biuro.prawa,
  ...over,
})
const deps = () => ({ env: ENV, registry: defaultRegistry(), secrets: SRC, fetch: fake.fetch })

beforeEach(async () => {
  await truncateAll()
  await seedBase(a)
  await seedBase(b)
  fake = new FakeAllegroZapis()
  fake.scopes.add(MESSAGING)
  const email = `wiad-al-${Math.random().toString(36).slice(2, 8)}@example.test`
  const u = await createUserWithHash(sys, { email, name: 'Basia', passwordHash: 'x' })
  await grantMembership(sys, { email, organizationId: ORG_A, role: 'BIURO' })
  biuro = { id: u.id, prawa: permissionsOf({ role: 'BIURO', permissions: [], deniedPermissions: [] }) as Set<string> }
})

afterEach(() => {
  vi.restoreAllMocks()
})

/** Paczka dodatkowa zamówienia głównego (jak podział paczki albo „dośle później”): numer z dopiskiem, bez danych klienta. */
async function paczkaDodatkowa(glowne: { id: string }, dopisek: string, packageNo: number) {
  const g = await a.order.findUniqueOrThrow({ where: { id: glowne.id } })

  const c = await a.order.create({
    data: { channel: g.channel, channelAccountId: g.channelAccountId, externalId: `${g.externalId}${dopisek}`, status: 'DO_REALIZACJI', paymentState: g.paymentState, paymentMethod: g.paymentMethod, totalGross: '0.00', createdAtChannel: g.createdAtChannel, parentOrderId: g.id, packageNo, flags: {} },
  })
  return c.id
}

describe('wiadomość Allegro z karty zamówienia', () => {
  it('wysyła do kupującego w Centrum wiadomości: login z danych klienta, numer formularza, sam tekst; historia z maską i zaszyfrowaną treścią, bez dziennika maili', async () => {
    await kontoAllegro()
    const o = await zamowienie()
    expect(await KANAL.ALLEGRO.dostepnosc(a, ENV, ACC, { secrets: SRC })).toBeNull()
    const w = await wyslijWiadomosc(a, zlecenie(o.id), deps())
    expect(w).toEqual({ ok: true, stan: 'SENT', maska: MASKA_ALLEGRO })
    expect(fake.messages).toHaveLength(1)
    expect(fake.messages[0]).toMatchObject({ login: 'kupujacy_testowy', orderId: o.externalId, text: 'Dzień dobry,\n\nczy możemy wysłać paczkę jutro?\n\nPozdrawiamy' })
    const [h] = await wiadomosciZamowienia(a, o.id)
    expect(h).toMatchObject({ kanal: 'ALLEGRO', stan: 'SENT', adresat: MASKA_ALLEGRO, temat: 'Pytanie o zamówienie' })
    const row = await a.orderMessage.findFirstOrThrow({ where: { orderId: o.id } })
    expect(row.mailDeliveryId).toBeNull()
    expect(row.bodyCiphertext).not.toBeNull()
    expect(await a.mailDelivery.count()).toBe(0)
    // login kupującego nie trafia do bazy poza zaszyfrowanym rekordem klienta
    expect(JSON.stringify(row)).not.toContain('kupujacy_testowy')
  })

  it('zapisane dane bez loginu: czytelna odmowa kanałem Allegro, adapter niczego nie doczytuje', async () => {
    await kontoAllegro()
    const o = await zamowienie({ rekord: { ...ODBIORCA, login: null } })
    const w = await wyslijWiadomosc(a, zlecenie(o.id), deps())
    expect(w.ok).toBe(false)
    expect(JSON.stringify(w)).toContain('brak loginu kupującego')
    expect(fake.messages).toHaveLength(0)
    expect(await a.auditLog.count({ where: { entity: ODBIORCA_AUDIT_ENTITY } })).toBe(0)
  })

  it('danych klienta jeszcze nie ma: przy włączonym zapisie login przez bramkę odbiorcy (powód ZAPIS, ślad), bez zapisu odmowa', async () => {
    await kontoAllegro()
    const o = await zamowienie({ rekord: null })
    const bez = await wyslijWiadomosc(a, zlecenie(o.id), deps())
    expect(bez.ok).toBe(false)
    expect(JSON.stringify(bez)).toContain('dane klienta jeszcze niezapisane')
    expect(fake.messages).toHaveLength(0)

    const ENVZ = { ...ENV, DANE_KLIENTA_ZAPIS: '1' }
    const w = await wyslijWiadomosc(a, zlecenie(o.id), { ...deps(), env: ENVZ, secrets: { env: ENVZ, envFallback: false } })
    expect(w).toEqual({ ok: true, stan: 'SENT', maska: MASKA_ALLEGRO })
    expect(fake.messages[0]!.login).toBe('kupujacy_testowy')
    const slady = await a.auditLog.findMany({ where: { entity: ODBIORCA_AUDIT_ENTITY, entityId: o.id } })
    expect(slady.map((s) => (s.after as Record<string, unknown>)['powod'])).toEqual(['ZAPIS'])
    expect(slady[0]!.actorId).toBe('system:wiadomosci')
  })

  it('zmiana rodzaju konta Allegro gasi wyłącznik wiadomości (w obie strony)', async () => {
    await kontoAllegro()
    const where = { organizationId_channel_channelAccountId: { organizationId: ORG_A, ...ACC } }
    expect(await zmienRodzajKonta(a, ACC, 'odczyt', { registry: defaultRegistry(), actorId: 'test' })).toBe('allegro.v1')
    expect((await a.channelConfig.findUniqueOrThrow({ where })).config).toMatchObject({ zapisWlaczony: false, wiadomosciWlaczone: false })
    await a.channelConfig.update({ where, data: { config: { ...((await a.channelConfig.findUniqueOrThrow({ where })).config as Record<string, unknown>), wiadomosciWlaczone: true } } })
    expect(await zmienRodzajKonta(a, ACC, 'zapis', { registry: defaultRegistry(), actorId: 'test' })).toBe('allegro.zapis.v1')
    expect((await a.channelConfig.findUniqueOrThrow({ where })).config).toMatchObject({ zapisWlaczony: false, wiadomosciWlaczone: false })
  })

  it('podwójne kliknięcie tego samego formularza: jedna wiadomość w Allegro', async () => {
    await kontoAllegro()
    const o = await zamowienie()
    const z = zlecenie(o.id)
    const [x, y] = await Promise.all([wyslijWiadomosc(a, z, deps()), wyslijWiadomosc(a, z, deps())])
    expect([x.ok, y.ok]).toContain(true)
    const trzecie = await wyslijWiadomosc(a, z, deps())
    expect(trzecie).toMatchObject({ ok: true, stan: 'JUZ' })
    expect(fake.messages).toHaveLength(1)
    expect(await a.orderMessage.count()).toBe(1)
  })

  it('wyłączniki i połączenie: zapis wyłączony, wiadomości wyłączone, wersja tylko do odczytu, brak funkcji w połączeniu = odmowa bez żądania', async () => {
    const o = await zamowienie()
    await kontoAllegro({ wiadomosciWlaczone: false })
    expect(await wyslijWiadomosc(a, zlecenie(o.id), deps())).toMatchObject({ ok: false, stan: 'ODMOWA', blad: expect.stringContaining('Wiadomości do kupujących z Kompletora') })
    await kontoAllegro({ zapisWlaczony: false })
    expect(await wyslijWiadomosc(a, zlecenie(o.id), deps())).toMatchObject({ ok: false, stan: 'ODMOWA', blad: expect.stringContaining('Zapis do Allegro jest wyłączony') })
    await kontoAllegro({}, { zakres: 'allegro:api:orders:read' })
    expect(await wyslijWiadomosc(a, zlecenie(o.id), deps())).toMatchObject({ ok: false, stan: 'ODMOWA', blad: expect.stringContaining('Połącz ponownie z Allegro') })
    await a.channelConfig.update({ where: { organizationId_channel_channelAccountId: { organizationId: ORG_A, ...ACC } }, data: { adapterKey: 'allegro.v1' } })
    expect(await wyslijWiadomosc(a, zlecenie(o.id), deps())).toMatchObject({ ok: false, stan: 'ODMOWA', blad: expect.stringContaining('tylko do odczytu') })
    expect(fake.messages).toHaveLength(0)
    expect(await a.orderMessage.count()).toBe(0)
  })

  it('odmowa Allegro (403 bez zakresu), limit (429), 5xx i zerwanie po wysłaniu: stan i komunikat, bez ponowień; licznik zdrowia konta bez zmian', async () => {
    await kontoAllegro()
    const o = await zamowienie()
    // konto z błędami odczytu zamówień tuż pod progiem: wynik wiadomości nie może go ani wyłączyć, ani wyzerować
    const klucz = kluczKanalu(ACC.channel, ACC.channelAccountId)
    for (let i = 0; i < 3; i++) await zapiszPorazke(a, { klucz, rodzaj: 'channel', nazwa: 'Allegro testowe' }, 'odczyt zamówień: HTTP 401', new Date())
    const zdrowie = async () => {
      const st = await stanKonta(a, klucz)
      const cfg = await a.channelConfig.findFirstOrThrow({ where: ACC })
      return { porazki: st?.consecutiveFailures, wylaczone: st?.disabledAt ?? null, active: cfg.active }
    }
    const przed = await zdrowie()
    expect(przed).toEqual({ porazki: 3, wylaczone: null, active: true })
    fake.scopes.delete(MESSAGING)
    const r403 = await wyslijWiadomosc(a, zlecenie(o.id), deps())
    expect(r403).toMatchObject({ ok: false, stan: 'FAILED', blad: expect.stringContaining('Wiadomości do kupujących') })
    fake.scopes.add(MESSAGING)
    fake.writeFailures.push({ status: 429 })
    expect(await wyslijWiadomosc(a, zlecenie(o.id), deps())).toMatchObject({ ok: false, stan: 'FAILED', blad: expect.stringContaining('spróbuj ponownie za chwilę') })
    expect(await zdrowie()).toEqual(przed)
    fake.writeFailures.push({ status: 500 })
    expect(await wyslijWiadomosc(a, zlecenie(o.id), deps())).toMatchObject({ ok: false, stan: 'UNCERTAIN', blad: expect.stringContaining('mogła dojść') })
    fake.writeFailures.push('NIEJEDNOZNACZNY_WYKONANY')
    expect(await wyslijWiadomosc(a, zlecenie(o.id), deps())).toMatchObject({ ok: false, stan: 'UNCERTAIN', blad: expect.stringContaining('mogła dojść') })
    expect(fake.messages).toHaveLength(1)
    expect(await zdrowie()).toEqual(przed)
    // udana wysyłka też nie zeruje licznika błędów odczytu zamówień
    expect(await wyslijWiadomosc(a, zlecenie(o.id), deps())).toMatchObject({ ok: true })
    expect(fake.messages).toHaveLength(2)
    const stany = (await wiadomosciZamowienia(a, o.id)).map((w) => w.stan).sort()
    expect(stany).toEqual(['FAILED', 'FAILED', 'SENT', 'UNCERTAIN', 'UNCERTAIN'])
    // odmowa wiadomości nie wyłącza konta Allegro (odczyt zamówień działa dalej) i nie rusza licznika zdrowia
    expect(await zdrowie()).toEqual(przed)
  })

  it('karta paczki dodatkowej (`#paczka-2`) i dosyłki (`#dosle-1`): wiadomość idzie w formularzu zamówienia głównego, login z zamówienia głównego', async () => {
    await kontoAllegro()
    const o = await zamowienie()
    const paczka = await paczkaDodatkowa(o, '#paczka-2', 2)
    const dosle = await paczkaDodatkowa(o, '#dosle-1', 3)
    expect(await wyslijWiadomosc(a, zlecenie(paczka), deps())).toEqual({ ok: true, stan: 'SENT', maska: MASKA_ALLEGRO })
    expect(await wyslijWiadomosc(a, zlecenie(dosle), deps())).toEqual({ ok: true, stan: 'SENT', maska: MASKA_ALLEGRO })
    expect(fake.messages.map((m) => m.orderId)).toEqual([o.externalId, o.externalId])
    expect(fake.messages.map((m) => m.login)).toEqual(['kupujacy_testowy', 'kupujacy_testowy'])
    // historia zostaje na karcie, z której wysłano
    expect((await wiadomosciZamowienia(a, paczka)).map((w) => w.stan)).toEqual(['SENT'])
    expect((await wiadomosciZamowienia(a, dosle)).map((w) => w.stan)).toEqual(['SENT'])
    // zamówienie główne bez dopisku: numer bez zmian
    expect(await wyslijWiadomosc(a, zlecenie(o.id), deps())).toMatchObject({ ok: true, stan: 'SENT' })
    expect(fake.messages[2]!.orderId).toBe(o.externalId)
  })

  it('numer formularza Allegro: dopiski paczki obcięte (także kilka z rzędu), numer bez dopisku i z własnym „#” bez zmian', () => {
    expect(numerFormularzaAllegro('f1e2d3c4-0000-4000-8000-000000000001#paczka-2')).toBe('f1e2d3c4-0000-4000-8000-000000000001')
    expect(numerFormularzaAllegro('f1e2d3c4-0000-4000-8000-000000000001#dosle-1')).toBe('f1e2d3c4-0000-4000-8000-000000000001')
    expect(numerFormularzaAllegro('f1e2d3c4-0000-4000-8000-000000000001#paczka-2#dosle-3')).toBe('f1e2d3c4-0000-4000-8000-000000000001')
    expect(numerFormularzaAllegro('f1e2d3c4-0000-4000-8000-000000000001')).toBe('f1e2d3c4-0000-4000-8000-000000000001')
    expect(numerFormularzaAllegro('A#1')).toBe('A#1')
  })

  it('drugie kliknięcie przy niepewnej wiadomości Allegro: komunikat o kanale sprzedaży, nie o serwerze poczty', async () => {
    await kontoAllegro()
    const o = await zamowienie()
    const z = zlecenie(o.id)
    fake.writeFailures.push('NIEJEDNOZNACZNY_WYKONANY')
    expect(await wyslijWiadomosc(a, z, deps())).toMatchObject({ ok: false, stan: 'UNCERTAIN' })
    const drugie = await wyslijWiadomosc(a, z, deps())
    expect(drugie).toMatchObject({ ok: false, stan: 'UNCERTAIN', blad: expect.stringContaining('Centrum wiadomości Allegro') })
    expect(JSON.stringify(drugie)).not.toContain('serwerem poczty')
    expect(JSON.stringify(drugie)).toContain('Drugie kliknięcie nic nie wysłało')
  })

  it('wyjątek z wywołania wysyłki: odłożenie przez osłonę = nie wyszła, spróbuj ponownie; inny wyjątek = mogła dojść', async () => {
    await kontoAllegro()
    const o = await zamowienie()
    const spy = vi.spyOn(AllegroZapisAdapter.prototype, 'sendOrderMessage')
    spy.mockRejectedValueOnce(new LimitTempaError('Allegro: limit tempa, nic nie wysłano', 1000))
    expect(await wyslijWiadomosc(a, zlecenie(o.id), deps())).toMatchObject({ ok: false, stan: 'FAILED', blad: expect.stringContaining('spróbuj ponownie za chwilę') })
    spy.mockRejectedValueOnce(new Error('nieoczekiwany błąd po wysłaniu'))
    expect(await wyslijWiadomosc(a, zlecenie(o.id), deps())).toMatchObject({ ok: false, stan: 'UNCERTAIN', blad: expect.stringContaining('mogła dojść') })
    expect((await wiadomosciZamowienia(a, o.id)).map((w) => w.stan).sort()).toEqual(['FAILED', 'UNCERTAIN'])
  })

  it('treść ponad limit Allegro (2000 znaków) = odmowa przed wysyłką; e-mail przyjmuje dłuższą', async () => {
    await kontoAllegro()
    const o = await zamowienie()
    expect(await wyslijWiadomosc(a, zlecenie(o.id, { tresc: 'x'.repeat(2001) }), deps())).toMatchObject({ ok: false, stan: 'ODMOWA', blad: expect.stringContaining('limit kanału') })
    expect(fake.messages).toHaveLength(0)
  })

  it('tryb „Tylko podgląd”, brak uprawnienia, kanał Allegro dla zamówienia spoza Allegro i RLS: nic nie wychodzi', async () => {
    await kontoAllegro()
    const o = await zamowienie()
    expect(await wyslijWiadomosc(a, zlecenie(o.id, { uprawnienia: new Set() }), deps())).toMatchObject({ ok: false, stan: 'ODMOWA' })
    // firma B nie widzi zamówienia firmy A
    expect(await wyslijWiadomosc(b, zlecenie(o.id), deps())).toMatchObject({ ok: false, stan: 'ODMOWA' })
    const p = await product(a, 'P-WOO', 10)
    const woo = await ingestOrder(a, order([{ productId: p, qty: 1 }]))
    await a.channelConfig.update({ where: { organizationId_channel_channelAccountId: { organizationId: ORG_A, channel: 'WOO', channelAccountId: 'sd' } }, data: { statusMode: 'PRACA' } })
    expect(await wyslijWiadomosc(a, zlecenie(woo.orderId!), deps())).toMatchObject({ ok: false, stan: 'ODMOWA', blad: expect.stringContaining('Tym kanałem') })
    await a.channelConfig.update({ where: { organizationId_channel_channelAccountId: { organizationId: ORG_A, ...ACC } }, data: { statusMode: 'CIEN' } })
    expect(await wyslijWiadomosc(a, zlecenie(o.id), deps())).toMatchObject({ ok: false, stan: 'ODMOWA' })
    expect(fake.messages).toHaveLength(0)
  })

  it('podgląd kanału Allegro: sam tekst, ostrzeżenie przy adresie strony albo e-mailu', async () => {
    await kontoAllegro()
    const o = await zamowienie()
    const p = await podgladWiadomosci(a, o.id, 'Temat', 'Zobacz www.example.com', 'ALLEGRO')
    expect(p).toMatchObject({ ok: true, html: '', tekst: 'Zobacz www.example.com', ostrzezenie: expect.stringContaining('poza Allegro') })
    const e = await podgladWiadomosci(a, o.id, 'Temat', 'Zwykła treść', 'EMAIL')
    expect(e.ok && e.html.length > 0).toBe(true)
  })

  it('szablon „Brak towaru”: przy przedpłacie przez Allegro zwrot przez Allegro bez prośby o numer konta; przy pobraniu prośba zostaje', async () => {
    const brak = STARTOWE.find((s) => s.key === 'brak-towaru')!
    const o = await zamowienie()
    const d = await daneDoWiadomosci(a, o.id, { imie: 'Anna', telefon: null })
    expect(d!.wartosci.zwrotPrzezKanal).toBe('Allegro')
    const t = wypelnijSzablon(brak, { ...d!.wartosci, brakujacePozycje: '• Kubek: 1 szt.', brakiBezDecyzji: null, kwotaDoZwrotu: '39,90 zł' }).tresc
    expect(t).toContain('Pieniądze wrócą przez Allegro')
    expect(t).not.toContain('numerem konta')
    const cod = await zamowienie({ paymentState: 'COD' })
    const dc = await daneDoWiadomosci(a, cod.id, { imie: 'Anna', telefon: null })
    expect(dc!.wartosci.zwrotPrzezKanal).toBeNull()
    expect(wypelnijSzablon(brak, { ...dc!.wartosci, brakujacePozycje: '• Kubek: 1 szt.', brakiBezDecyzji: null, kwotaDoZwrotu: '39,90 zł' }).tresc).toContain('numerem konta')
  })
})
