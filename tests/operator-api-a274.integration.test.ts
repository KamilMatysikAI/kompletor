// API operatora i konto hostingu firmy na prawdziwej bazie z RLS. Dwie firmy: operator widzi obie, klient
// firmy A nie widzi nic z B; firma bez konta hostingu zachowuje się jak przed zmianą (regresja); zawieszona firma
// przyjmuje zamówienia z kanału, ale nie nadaje i nie drukuje etykiety, a panel nie zapisuje; zamknięta nie loguje się.
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'
import type { PrismaClient } from '@prisma/client'
import type { AdapterManifest, ChannelAdapter, ShipmentCreateRequest, WriteOutcome } from '@/lib/adaptery/kontrakt'
import { executeWrite } from '@/lib/adaptery/zapis'
import { createUser, grantMembership, login, resolveSession } from '@/lib/auth/sesje'
import { createOrgClient, KOMUNIKAT_ZAPISU_WSTRZYMANEGO, ZapisWstrzymanyError } from '@/lib/db'
import { banerPanelu, wyczyscLicznikiBanera } from '@/lib/hosting/baner-dane'
import { KontoZawieszoneError, oslonAdapter } from '@/lib/integracje/oslona'
import { ingestOrder } from '@/lib/rdzen/zamowienia'
import { ORG_A, ORG_B, testDb, testSystemDb, truncateAll } from './db'
import { testAppDbUrl, testDbUrl } from './global-setup'
import { order, product, seedBase, T0 } from './rdzen-fixtures'

vi.mock('server-only', () => ({}))
process.env.DATABASE_URL = testDbUrl()
process.env.APP_DATABASE_URL = testAppDbUrl()
const TOKEN = 't'.repeat(48)
process.env.OPERATOR_API_TOKEN = TOKEN

const { resetOperatorLimiters } = await import('@/lib/operator/dostep')
const firmy = await import('@/app/api/operator/v1/firmy/route')
const firma = await import('@/app/api/operator/v1/firmy/[firma]/route')
const zuzycie = await import('@/app/api/operator/v1/firmy/[firma]/zuzycie/route')
const hosting = await import('@/app/api/operator/v1/firmy/[firma]/hosting/route')
const moduly = await import('@/app/api/operator/v1/firmy/[firma]/moduly/route')
const modul = await import('@/app/api/operator/v1/firmy/[firma]/moduly/[klucz]/route')

const sys = testSystemDb()
const a = testDb()
const b = testDb({ organizationId: ORG_B })
const aRo = createOrgClient(ORG_A, { appConnectionString: testAppDbUrl(), readOnly: true })

afterAll(async () => {
  for (const d of [a, b, aRo]) await d.$disconnect()
})

function req(p: string, init: { method?: string; body?: unknown; token?: string | null; osoba?: string } = {}): NextRequest {
  const token = init.token === undefined ? TOKEN : init.token
  const headers: Record<string, string> = { 'x-forwarded-for': '198.51.100.30', ...(token ? { authorization: `Bearer ${token}` } : {}), ...(init.osoba ? { 'kompletor-operator-osoba': init.osoba } : {}) }
  const body = init.body === undefined ? undefined : JSON.stringify(init.body)
  return new NextRequest(`http://localhost:3100/api/operator/v1${p}`, { method: init.method ?? 'GET', headers, body, ...(body ? { duplex: 'half' } : {}) } as never)
}
const P = <T extends Record<string, string>>(o: T) => ({ params: Promise.resolve(o) })
const putHosting = (f: string, body: unknown, osoba?: string) => hosting.PUT(req(`/firmy/${f}/hosting`, { method: 'PUT', body, osoba }), P({ firma: f }))

beforeEach(async () => {
  await truncateAll()
  for (const db of [a, b]) await seedBase(db)
  resetOperatorLimiters()
  wyczyscLicznikiBanera()
  vi.stubEnv('OPERATOR_API_TOKEN', TOKEN)
})

describe('bramka', () => {
  it('bez OPERATOR_API_TOKEN każda trasa = 404; zły token = 401', async () => {
    vi.stubEnv('OPERATOR_API_TOKEN', '')
    expect((await firmy.GET(req('/firmy'))).status).toBe(404)
    expect((await hosting.PUT(req('/firmy/test-a/hosting', { method: 'PUT', body: { stan: 'suspended' } }), P({ firma: 'test-a' }))).status).toBe(404)
    expect(await sys.hostingAccount.count()).toBe(0)
    vi.stubEnv('OPERATOR_API_TOKEN', TOKEN)
    expect((await firmy.GET(req('/firmy', { token: 'zly' }))).status).toBe(401)
    expect((await firmy.GET(req('/firmy', { token: null }))).status).toBe(401)
    expect((await firmy.GET(req('/firmy'))).status).toBe(200)
  })
})

describe('dwie firmy: operator widzi obie, firma A nic z B', () => {
  it('lista, szczegóły i liczniki osobno dla każdej firmy, bez danych zamówień', async () => {
    await createUser(sys, { email: 'wlasciciel-a@example.com', name: 'Osoba A', password: 'Haslo-testowe-123' })
    await createUser(sys, { email: 'magazyn-b@example.com', name: 'Osoba B', password: 'Haslo-testowe-123' })
    await grantMembership(sys, { email: 'wlasciciel-a@example.com', organizationId: ORG_A, role: 'WLASCICIEL' })
    await grantMembership(sys, { email: 'magazyn-b@example.com', organizationId: ORG_B, role: 'MAGAZYN' })
    const pa = await product(a, 'TEST-A', 10)
    const pb = await product(b, 'TEST-B', 10)
    await ingestOrder(a, order([{ productId: pa, qty: 1 }], { channel: 'ALLEGRO' }), { now: T0 })
    await ingestOrder(a, order([{ productId: pa, qty: 1 }]), { now: T0 })
    await ingestOrder(b, order([{ productId: pb, qty: 1 }]), { now: T0 })
    await a.aiUsage.create({ data: { feature: 'opis-produktu', model: 'model-testowy', inputTokens: 100, outputTokens: 20, costGrosze: 3 } })

    const lista = await (await firmy.GET(req('/firmy'))).json()
    expect(lista.firmy.map((f: { id: string }) => f.id)).toEqual([ORG_A, ORG_B])
    expect(lista.firmy[0]).toMatchObject({ slug: 'test-a', nazwa: 'Firma testowa A', aktywna: true, hosting: null, osoby: 1 })
    expect(lista.firmy[0]).not.toHaveProperty('moduly')
    expect(lista.nastepna).toBeNull()
    // moduły wielu firm jednym zapytaniem (zmiana 1 kontraktu): to samo co GET /firmy/{firma}/moduly
    const zModulami = await (await firmy.GET(req('/firmy?moduly=tak'))).json()
    const modA = await (await moduly.GET(req('/firmy/test-a/moduly'), P({ firma: 'test-a' }))).json()
    expect(zModulami.firmy[0].moduly).toEqual(modA.moduly)
    expect(zModulami.firmy[1].moduly.map((m: { klucz: string }) => m.klucz)).toEqual(modA.moduly.map((m: { klucz: string }) => m.klucz))
    expect((await firmy.GET(req('/firmy?moduly=moze'))).status).toBe(400)
    const strona = await (await firmy.GET(req('/firmy?limit=1'))).json()
    expect(strona).toMatchObject({ firmy: [{ id: ORG_A }], nastepna: ORG_A })
    expect((await (await firmy.GET(req(`/firmy?limit=1&po=${ORG_A}`))).json()).firmy[0].id).toBe(ORG_B)
    expect((await firmy.GET(req('/firmy?limit=0'))).status).toBe(400)

    const det = await (await firma.GET(req('/firmy/test-a'), P({ firma: 'test-a' }))).json()
    expect(det.osoby).toEqual([expect.objectContaining({ email: 'wlasciciel-a@example.com', rola: 'WLASCICIEL', aktywna: true })])
    expect(JSON.stringify(det)).not.toMatch(/magazyn-b|passwordHash|TEST-A|BLIK/)
    expect((await firma.GET(req('/firmy/nie-ma'), P({ firma: 'nie-ma' }))).status).toBe(404)

    const zA = await (await zuzycie.GET(req('/firmy/test-a/zuzycie?od=2020-01-01T00:00:00Z&do=2020-12-31T00:00:00Z'), P({ firma: 'test-a' }))).json()
    expect(zA.zamowienia).toEqual({ razem: 0, wgKanalu: {} })
    const teraz = await (await zuzycie.GET(req('/firmy/test-a/zuzycie'), P({ firma: ORG_A }))).json()
    expect(teraz.zamowienia).toEqual({ razem: 2, wgKanalu: { ALLEGRO: 1, WOO: 1 } })
    expect(teraz.ai).toEqual({ wywolania: 1, tokenyWejscie: 100, tokenyWyjscie: 20, kosztGrosze: 3 })
    expect(teraz).toMatchObject({ uzytkownicy: 1, limity: null, przekroczenia: { zamowienia: false, uzytkownicy: false, kontaKanalow: false } })
    expect(teraz.kontaKanalow).toBeGreaterThan(0)
    const zB = await (await zuzycie.GET(req('/firmy/test-b/zuzycie'), P({ firma: 'test-b' }))).json()
    expect(zB.zamowienia).toEqual({ razem: 1, wgKanalu: { WOO: 1 } })
    expect(zB.ai.wywolania).toBe(0)
    expect((await zuzycie.GET(req('/firmy/test-a/zuzycie?miesiac=2026-13'), P({ firma: 'test-a' }))).status).toBe(400)
  })

  it('konto hostingu: klient firmy widzi tylko swój wiersz i nie może go zmienić', async () => {
    expect((await putHosting('test-a', { stan: 'active' })).status).toBe(200)
    expect((await putHosting('test-b', { stan: 'trial' })).status).toBe(200)
    expect(await a.hostingAccount.findMany({ select: { organizationId: true } })).toEqual([{ organizationId: ORG_A }])
    expect(await b.hostingAccount.findMany({ select: { organizationId: true } })).toEqual([{ organizationId: ORG_B }])
    await expect(a.hostingAccount.update({ where: { organizationId: ORG_A }, data: { stan: 'suspended' } })).rejects.toThrow()
    await expect(a.hostingAccount.deleteMany({})).rejects.toThrow()
    await expect(b.hostingAccount.create({ data: { stan: 'active' } })).rejects.toThrow()
    expect((await sys.hostingAccount.findUnique({ where: { organizationId: ORG_A } }))?.stan).toBe('active')
  })
})

describe('konto hostingu przez API', () => {
  it('PUT zakłada i zastępuje, powtórka bez zmian bez wpisu, DELETE usuwa; każdy zapis w historii firmy', async () => {
    const r1 = await (await putHosting('test-a', { stan: 'trial', pakiet: 'Start', koniecProby: '2026-12-01T00:00:00Z', limity: { zamowieniaNaMiesiac: 1 } }, 'admin@example.com')).json()
    expect(r1).toMatchObject({ zmienione: true, hosting: { stan: 'trial', pakiet: 'Start', limity: { zamowieniaNaMiesiac: 1, uzytkownicy: null, kontaKanalow: null }, koniecProby: '2026-12-01T00:00:00.000Z' } })
    const r2 = await (await putHosting('test-a', { stan: 'trial', pakiet: 'Start', koniecProby: '2026-12-01T00:00:00Z', limity: { zamowieniaNaMiesiac: 1 } })).json()
    expect(r2.zmienione).toBe(false)
    expect((await (await hosting.GET(req('/firmy/test-a/hosting'), P({ firma: 'test-a' }))).json()).hosting.stan).toBe('trial')
    expect((await putHosting('test-a', { stan: 'zle' })).status).toBe(400)
    expect(await (await putHosting('test-a', { stan: 'active', nowe: 1 })).json()).toMatchObject({ pole: 'nowe' })
    const del = await (await hosting.DELETE(req('/firmy/test-a/hosting', { method: 'DELETE' }), P({ firma: 'test-a' }))).json()
    expect(del).toEqual({ hosting: null, zmienione: true })
    const hist = await a.auditLog.findMany({ where: { entity: 'Organization.hosting' }, orderBy: { createdAt: 'asc' } })
    expect(hist.map((h) => h.actorId)).toEqual(['operator:admin@example.com', 'operator'])
    expect(hist[0]!.before).toBeNull()
    expect(hist[1]!.after).toBeNull()
    expect(await b.auditLog.count({ where: { entity: 'Organization.hosting' } })).toBe(0)
  })

  it('przekroczony limit zamówień: ostrzeżenie dla operatora i na banerze, bez blokady', async () => {
    const pa = await product(a, 'TEST-A', 10)
    await putHosting('test-a', { stan: 'active', pakiet: 'Start', limity: { zamowieniaNaMiesiac: 1 } })
    await ingestOrder(a, order([{ productId: pa, qty: 1 }]), { now: T0 })
    const r = await ingestOrder(a, order([{ productId: pa, qty: 1 }]), { now: T0 })
    expect(r).toBeTruthy()
    const z = await (await zuzycie.GET(req('/firmy/test-a/zuzycie'), P({ firma: 'test-a' }))).json()
    expect(z.przekroczenia.zamowienia).toBe(true)
    const baner = await banerPanelu(a, 'active')
    expect(baner).toMatchObject({ rodzaj: 'ostrzezenie', tytul: 'Przekroczony limit pakietu' })
  })
})

describe('moduły firmy', () => {
  it('odczyt i przełączenie tak jak z panelu, wpis w historii, nieznany klucz 404', async () => {
    const lista = await (await moduly.GET(req('/firmy/test-a/moduly'), P({ firma: 'test-a' }))).json()
    expect(lista.moduly.map((m: { klucz: string }) => m.klucz)).toEqual(['maile-do-zamowien', 'wyslane-po-przyjezdzie', 'sledzenie-przesylek', 'anulowanie-w-sklepie'])
    const przed = lista.moduly.find((m: { klucz: string }) => m.klucz === 'sledzenie-przesylek').wlaczony
    const r = await (await modul.PUT(req('/firmy/test-a/moduly/sledzenie-przesylek', { method: 'PUT', body: { wlaczony: !przed } }), P({ firma: 'test-a', klucz: 'sledzenie-przesylek' }))).json()
    expect(r).toMatchObject({ zmienione: true, modul: { klucz: 'sledzenie-przesylek', wlaczony: !przed } })
    const r2 = await (await modul.PUT(req('/firmy/test-a/moduly/sledzenie-przesylek', { method: 'PUT', body: { wlaczony: !przed } }), P({ firma: 'test-a', klucz: 'sledzenie-przesylek' }))).json()
    expect(r2.zmienione).toBe(false)
    expect(await a.auditLog.count({ where: { entity: 'Organization.wysylkaAutomaty', actorId: 'operator' } })).toBe(1)
    // pozostałe automaty bez zmian, firma B bez zmian
    const po = await (await moduly.GET(req('/firmy/test-a/moduly'), P({ firma: 'test-a' }))).json()
    expect(po.moduly.filter((m: { klucz: string; wlaczony: boolean }) => m.klucz !== 'sledzenie-przesylek').map((m: { wlaczony: boolean }) => m.wlaczony)).toEqual(
      lista.moduly.filter((m: { klucz: string }) => m.klucz !== 'sledzenie-przesylek').map((m: { wlaczony: boolean }) => m.wlaczony),
    )
    expect(await b.auditLog.count({ where: { entity: 'Organization.wysylkaAutomaty' } })).toBe(0)
    const plan = await (await modul.PUT(req('/firmy/test-a/moduly/maile-do-zamowien', { method: 'PUT', body: { wlaczony: false } }), P({ firma: 'test-a', klucz: 'maile-do-zamowien' }))).json()
    expect(plan.modul.wlaczony).toBe(false)
    expect(await a.auditLog.count({ where: { entity: 'Organization.akcje.planWbudowany', actorId: 'operator' } })).toBe(1)
    expect((await modul.PUT(req('/firmy/test-a/moduly/nie-ma', { method: 'PUT', body: { wlaczony: true } }), P({ firma: 'test-a', klucz: 'nie-ma' }))).status).toBe(404)
    expect((await modul.PUT(req('/firmy/test-a/moduly/maile-do-zamowien', { method: 'PUT', body: { wlaczony: 'tak' } }), P({ firma: 'test-a', klucz: 'maile-do-zamowien' }))).status).toBe(400)
  })
})

// ─── skutki stanów ────────────────────────────────────────────────────────────

const PRZEWOZNIK: AdapterManifest = {
  adapterKey: 'fakecarrier.zapis.v1',
  version: '1.0.0',
  displayName: 'Fałszywy przewoźnik',
  kind: 'carrier',
  capabilities: ['shipment.prepare', 'shipment.create'],
  rateLimit: { requestsPerMinute: 6000, maxConcurrent: 1, minPollIntervalMs: 0 },
  config: [],
  secrets: [],
  readOnly: false,
}

function przewoznik() {
  const created: string[] = []
  const a = {
    manifest: PRZEWOZNIK,
    async testConnection() {
      return { ok: true, message: 'OK' }
    },
    async createShipment(_req: ShipmentCreateRequest, reference: string): Promise<WriteOutcome> {
      created.push(reference)
      return { kind: 'OK', reference, externalRef: `X-${created.length}` }
    },
    async getLabel(_ref: string) {
      return { contentType: 'application/pdf', base64: 'JVBERi0=' }
    },
  }
  return { a: a as unknown as ChannelAdapter & typeof a, created }
}
const KONTO = { klucz: 'przewoznik:fake', rodzaj: 'carrier' as const, nazwa: 'Fałszywy przewoźnik' }

async function sesjaOsobyA(): Promise<string> {
  await createUser(sys, { email: 'osoba-a@example.com', name: 'Osoba A', password: 'Haslo-testowe-123' })
  await grantMembership(sys, { email: 'osoba-a@example.com', organizationId: ORG_A, role: 'WLASCICIEL' })
  const l = await login(sys, 'osoba-a@example.com', 'Haslo-testowe-123')
  if (!l.ok) throw new Error('logowanie nie przeszło')
  return l.token
}

describe('firma bez konta hostingu = bez zmian (regresja)', () => {
  it('sesja bez stanu, brak banera, nadawanie i etykieta działają, zapis z panelu działa', async () => {
    const token = await sesjaOsobyA()
    const s = (await resolveSession(sys, token))!
    expect(s.organization.hosting).toBeNull()
    expect(await banerPanelu(a, s.organization.hosting)).toBeNull()
    const { a: ad, created } = przewoznik()
    const o = await oslonAdapter(a, ad, KONTO)
    expect(await executeWrite(o, 'r1', () => o.createShipment({} as ShipmentCreateRequest, 'r1'))).toMatchObject({ kind: 'OK' })
    expect(await o.getLabel('X-1')).toMatchObject({ contentType: 'application/pdf' })
    expect(created).toEqual(['r1'])
    const pa = await product(a, 'TEST-A', 5)
    const r = await ingestOrder(a, order([{ productId: pa, qty: 1 }]), { now: T0 })
    expect(r).toBeTruthy()
  })
})

describe('zawieszona firma', () => {
  it('zamówienie z kanału wchodzi, ale etykieta nie powstaje i nie drukuje się; panel tylko czyta', async () => {
    const token = await sesjaOsobyA()
    const pa = await product(a, 'TEST-A', 5)
    await putHosting('test-a', { stan: 'suspended', komunikat: 'Zaległość do wyjaśnienia.' })
    const s = (await resolveSession(sys, token))!
    expect(s.organization.hosting).toBe('suspended')

    // kanał: zamówienie wchodzi zwykłym klientem firmy (worker)
    const przed = await a.order.count()
    await ingestOrder(a, order([{ productId: pa, qty: 1 }]), { now: T0 })
    expect(await a.order.count()).toBe(przed + 1)

    // nadawanie i etykieta: odłożone przez osłonę, nic nie wysłane do przewoźnika
    const { a: ad, created } = przewoznik()
    const o = await oslonAdapter(a, ad, KONTO)
    await expect(o.createShipment({} as ShipmentCreateRequest, 'r1')).rejects.toBeInstanceOf(KontoZawieszoneError)
    await expect(o.getLabel('X-1')).rejects.toBeInstanceOf(KontoZawieszoneError)
    expect(created).toEqual([])
    // ta sama osłona dla firmy B (bez konta) działa
    const ob = await oslonAdapter(b, przewoznik().a, KONTO)
    expect(await executeWrite(ob, 'r2', () => ob.createShipment({} as ShipmentCreateRequest, 'r2'))).toMatchObject({ kind: 'OK' })

    // panel: klient tylko do odczytu czyta, ale każdy zapis odrzuca baza
    expect(await aRo.order.count()).toBe(przed + 1)
    const id = (await aRo.order.findFirstOrThrow({ select: { id: true } })).id
    await expect(aRo.orderNote.create({ data: { orderId: id, body: 'notatka', actorId: 'user:x' } })).rejects.toBeInstanceOf(ZapisWstrzymanyError)
    await expect(aRo.$executeRaw`UPDATE "Order" SET "cancelReason" = 'x' WHERE id = ${id}`).rejects.toBeInstanceOf(ZapisWstrzymanyError)
    // akcje serwera pokazują e.message: ludzki komunikat zamiast surowego błędu bazy; transakcja interaktywna też
    await expect(aRo.$transaction((tx) => tx.orderNote.create({ data: { orderId: id, body: 'n', actorId: 'user:x' } }))).rejects.toThrow(KOMUNIKAT_ZAPISU_WSTRZYMANEGO)
    expect((await aRo.order.findUniqueOrThrow({ where: { id }, select: { cancelReason: true } })).cancelReason).not.toBe('x')
    // pooler, który gubi parametr startowy trybu tylko do odczytu: odmowa połączenia, nie cichy zapis
    const bezRo = createOrgClient(ORG_A, { appConnectionString: testAppDbUrl(), readOnly: true, testStartupOptions: `-c app.org_id=${ORG_A}` })
    await expect(bezRo.order.count()).rejects.toThrow(/default_transaction_read_only/)
    await bezRo.$disconnect()

    const baner = await banerPanelu(a, 'suspended')
    expect(baner).toMatchObject({ rodzaj: 'blokada' })
    expect(baner!.tresc.join(' ')).toContain('Zaległość do wyjaśnienia.')

    // odwieszenie: nadawanie wraca
    await putHosting('test-a', { stan: 'active' })
    const o2 = await oslonAdapter(a, ad, KONTO)
    expect(await executeWrite(o2, 'r3', () => o2.createShipment({} as ShipmentCreateRequest, 'r3'))).toMatchObject({ kind: 'OK' })
  })
})

describe('zamknięta firma', () => {
  it('logowanie odmówione z komunikatem zamknięcia, istniejąca sesja wygasa, dane zostają', async () => {
    const token = await sesjaOsobyA()
    await putHosting('test-a', { stan: 'closed' })
    expect(await resolveSession(sys, token)).toBeNull()
    expect(await login(sys, 'osoba-a@example.com', 'Haslo-testowe-123')).toEqual({ ok: false, reason: 'closed' })
    expect(await login(sys, 'osoba-a@example.com', 'zle-haslo-123456')).toMatchObject({ ok: false, reason: 'invalid' })
    expect(await sys.organization.count({ where: { id: ORG_A } })).toBe(1)
    await hosting.DELETE(req('/firmy/test-a/hosting', { method: 'DELETE' }), P({ firma: 'test-a' }))
    expect((await login(sys, 'osoba-a@example.com', 'Haslo-testowe-123')).ok).toBe(true)
  })
})
