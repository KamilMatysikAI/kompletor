// zawieszona firma nie zapisuje także klientem systemowym (osoby, zaproszenia),
// odczyty przez integracje działają w panelu tylko do odczytu, klucze API i stanowiska druku znają stan konta,
// rola aplikacji nie zapisze konta hostingu nawet po przyszłym GRANT.
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AdapterManifest, ChannelAdapter, ShipmentCreateRequest } from '@/lib/adaptery/kontrakt'
import { createUser, grantMembership } from '@/lib/auth/sesje'
import { acceptAsUser, createInvitation } from '@/lib/auth/zaproszenia'
import { APP_ROLE, createOrgClient, KOMUNIKAT_ZAPISU_WSTRZYMANEGO, ZapisWstrzymanyError } from '@/lib/db'
import { oslonAdapter } from '@/lib/integracje/oslona'
import { addMember, revokeInvitation, setMemberActive, updateMember } from '@/lib/panel/uzytkownicy'
import { ORG_A, ORG_B, testDb, testSystemDb, truncateAll } from './db'

import { testAppDbUrl, testDbUrl } from './global-setup'
import { seedBase } from './rdzen-fixtures'
import { NextRequest } from 'next/server'
import { createApiKey } from '@/lib/api/zarzadzanie'
import { ALL_API_SCOPES } from '@/lib/api/zakresy'
import { utworzZlecenie } from '@/lib/druk/zlecenia'
import { drukarka, fetchDruku, raportStanu, stanowiskoZTokenem, zadanie, zaleznosci } from './druk-pomocnicze'

vi.mock('server-only', () => ({}))
process.env.DATABASE_URL = testDbUrl()
process.env.APP_DATABASE_URL = testAppDbUrl()

const { authenticateApiKey, requireApiKey } = await import('@/lib/api/klucze')
const { resetOperatorLimiters } = await import('@/lib/operator/dostep')
const firma = await import('@/app/api/operator/v1/firmy/[firma]/route')

const sys = testSystemDb()
const a = testDb()
const b = testDb({ organizationId: ORG_B })
const aRo = createOrgClient(ORG_A, { appConnectionString: testAppDbUrl(), readOnly: true })

afterAll(async () => {
  for (const d of [a, b, aRo]) await d.$disconnect()
})

const zawies = (org: string, stan: 'suspended' | 'closed' | 'active') =>
  sys.hostingAccount.upsert({ where: { organizationId: org }, create: { organizationId: org, stan }, update: { stan } })

beforeEach(async () => {
  await truncateAll()
  for (const db of [a, b]) await seedBase(db)
})

async function osoby() {
  const w = await createUser(sys, { email: 'wlasciciel@example.com', name: 'Właściciel', password: 'Haslo-testowe-123' })
  const m = await createUser(sys, { email: 'magazyn@example.com', name: 'Magazyn', password: 'Haslo-testowe-123' })
  await grantMembership(sys, { email: 'wlasciciel@example.com', organizationId: ORG_A, role: 'WLASCICIEL' })
  await grantMembership(sys, { email: 'magazyn@example.com', organizationId: ORG_A, role: 'MAGAZYN' })
  return { owner: w.id, magazyn: m.id }
}

const stanTabel = async () => ({
  czlonkostwa: await sys.membership.findMany({ where: { organizationId: ORG_A }, select: { userId: true, role: true, permissions: true, active: true }, orderBy: { userId: 'asc' } }),
  zaproszenia: await sys.invitation.findMany({ where: { organizationId: ORG_A }, select: { id: true, revokedAt: true, acceptedAt: true }, orderBy: { id: 'asc' } }),
  konta: await sys.user.count(),
  historia: await sys.auditLog.count({ where: { organizationId: ORG_A } }),
})

describe('zawieszona firma nie zmienia osób ani zaproszeń (klient systemowy)', () => {
  it('dodanie, zmiana roli, wyłączenie, zaproszenie, cofnięcie i przyjęcie zaproszenia = odmowa z komunikatem, zero zmian', async () => {
    const { owner, magazyn } = await osoby()
    const actor = { userId: owner, organizationId: ORG_A }
    const inv = await createInvitation(sys, { organizationId: ORG_A, email: 'nowa@example.com', role: 'MAGAZYN', permissions: [], invitedById: owner, now: new Date() })
    const przyjmujaca = await createUser(sys, { email: 'nowa@example.com', name: 'Nowa', password: 'Haslo-testowe-123' })
    for (const stan of ['suspended', 'closed'] as const) {
      await zawies(ORG_A, stan)
      const przed = await stanTabel()
      const odmowa = { ok: false, message: KOMUNIKAT_ZAPISU_WSTRZYMANEGO }
      expect(await updateMember(actor, magazyn, { role: 'BIURO', permissions: [] }, { sys })).toEqual(odmowa)
      expect(await setMemberActive(actor, magazyn, false, { sys })).toEqual(odmowa)
      expect(await addMember(actor, { email: 'trzecia@example.com', name: 'Trzecia', role: 'MAGAZYN', permissions: [] }, { sys, appMode: 'self-host' })).toEqual(odmowa)
      expect(await addMember(actor, { email: 'trzecia@example.com', name: '', role: 'MAGAZYN', permissions: [] }, { sys, appMode: 'hosted', panelUrl: 'https://panel.example.com' })).toEqual(odmowa)
      expect(await revokeInvitation(actor, inv.id, { sys })).toEqual(odmowa)
      expect(await acceptAsUser(sys, { token: inv.token, userId: przyjmujaca.id, now: new Date() })).toEqual({ ok: false, reason: 'zawieszone' })
      expect(await stanTabel()).toEqual(przed)
    }
    // odwieszenie: te same operacje przechodzą (zaproszenie przetrwało zawieszenie)
    await zawies(ORG_A, 'active')
    expect(await updateMember(actor, magazyn, { role: 'BIURO', permissions: [] }, { sys })).toEqual({ ok: true })
    expect(await acceptAsUser(sys, { token: inv.token, userId: przyjmujaca.id, now: new Date() })).toEqual({ ok: true, organizationId: ORG_A })
  })

  it('firma B bez konta hostingu zmienia osoby jak dotąd, mimo zawieszonej A', async () => {
    const w = await createUser(sys, { email: 'wlasciciel-b@example.com', name: 'Właściciel B', password: 'Haslo-testowe-123' })
    await grantMembership(sys, { email: 'wlasciciel-b@example.com', organizationId: ORG_B, role: 'WLASCICIEL' })
    await zawies(ORG_A, 'suspended')
    const r = await addMember({ userId: w.id, organizationId: ORG_B }, { email: 'nowa-b@example.com', name: 'Nowa B', role: 'MAGAZYN', permissions: [] }, { sys, appMode: 'self-host' })
    expect(r).toMatchObject({ ok: true, kind: 'added' })
  })
})

// ───: odczyt przez osłonę klientem tylko do odczytu ───────────────────────

const PRZEWOZNIK: AdapterManifest = {
  adapterKey: 'fakecarrier.r2.v1',
  version: '1.0.0',
  displayName: 'Fałszywy przewoźnik',
  kind: 'carrier',
  capabilities: ['shipment.prepare', 'shipment.create', 'shipment.track'],
  rateLimit: { requestsPerMinute: 6000, maxConcurrent: 1, minPollIntervalMs: 0 },
  config: [],
  secrets: [],
  readOnly: false,
}
const KONTO = { klucz: 'przewoznik:fake-r2', rodzaj: 'carrier' as const, nazwa: 'Fałszywy przewoźnik' }

describe('zawieszony panel czyta przez integracje', () => {
  it('odczyt (śledzenie przesyłki) przechodzi bez zapisu żetonu limitu; zapis dalej wstrzymany', async () => {
    await zawies(ORG_A, 'suspended')
    let sledzone = 0
    const ad = {
      manifest: PRZEWOZNIK,
      async testConnection() {
        return { ok: true, message: 'OK' }
      },
      async trackShipment() {
        sledzone++
        return { status: 'W drodze' }
      },
      async pushStock() {
        return { kind: 'OK', reference: 'x' }
      },
      async createShipment() {
        throw new Error('nie powinno dojść do przewoźnika')
      },
    } as unknown as ChannelAdapter & { trackShipment(): Promise<unknown>; pushStock(): Promise<unknown>; createShipment(r: ShipmentCreateRequest, ref: string): Promise<unknown> }
    const o = await oslonAdapter(aRo, ad, KONTO)
    expect(await o.trackShipment()).toEqual({ status: 'W drodze' })
    expect(sledzone).toBe(1)
    await expect(o.createShipment({} as ShipmentCreateRequest, 'r1')).rejects.toThrow(/zawieszone/)
    // zapis spoza listy wstrzymanych (stany do sklepu) z panelu tylko do odczytu: odmowa bazy, nic nie wychodzi
    await expect(o.pushStock()).rejects.toBeInstanceOf(ZapisWstrzymanyError)
  })
})

// ───: rola aplikacji nie zapisze konta hostingu ───────────────────────────

describe('konto hostingu tylko do odczytu dla roli aplikacji', () => {
  it('brak prawa INSERT/UPDATE/DELETE i polityka tylko dla SELECT', async () => {
    const [p] = await sys.$queryRaw<{ ins: boolean; upd: boolean; del: boolean; sel: boolean }[]>`
      SELECT has_table_privilege(${APP_ROLE}, '"HostingAccount"', 'INSERT') AS ins,
             has_table_privilege(${APP_ROLE}, '"HostingAccount"', 'UPDATE') AS upd,
             has_table_privilege(${APP_ROLE}, '"HostingAccount"', 'DELETE') AS del,
             has_table_privilege(${APP_ROLE}, '"HostingAccount"', 'SELECT') AS sel`
    expect(p).toEqual({ ins: false, upd: false, del: false, sel: true })
    const pol = await sys.$queryRaw<{ cmd: string }[]>`SELECT cmd FROM pg_policies WHERE schemaname = 'public' AND tablename = 'HostingAccount'`
    expect(pol).toEqual([{ cmd: 'SELECT' }])
  })
})

// ───: klucze API, MCP i agent druku a stan konta ──────────────────────────

describe('klucze API i stanowiska druku przy zawieszeniu i zamknięciu', () => {
  const depsApi = { sys: () => sys, orgDb: (o: string) => (o === ORG_A ? a : b) }
  const reqApi = (token: string) => new Request('http://localhost/api/v1/zamowienia', { headers: { authorization: `Bearer ${token}`, 'x-forwarded-for': '198.51.100.40' } })

  it('klucz API: zawieszona czyta (kontekst firmy), zamknięta = 403 z komunikatem; firma B bez zmian', async () => {
    // od 30.11 (main) klucz zakłada osoba z uprawnieniami do jego zakresów: właściciel w każdej firmie
    const { owner } = await osoby()
    await createUser(sys, { email: 'wlasciciel-b@example.com', name: 'Właściciel B', password: 'Haslo-testowe-123' })
    await grantMembership(sys, { email: 'wlasciciel-b@example.com', organizationId: ORG_B, role: 'WLASCICIEL' })
    const ownerB = (await sys.user.findUniqueOrThrow({ where: { email: 'wlasciciel-b@example.com' }, select: { id: true } })).id
    const tA = (await createApiKey(a, { name: 'test', scopes: ALL_API_SCOPES }, owner)).token
    const tB = (await createApiKey(b, { name: 'test', scopes: ALL_API_SCOPES }, ownerB)).token
    await zawies(ORG_A, 'suspended')
    expect(await requireApiKey(reqApi(tA), 'zamowienia:odczyt', depsApi)).toMatchObject({ organizationId: ORG_A })
    expect(await authenticateApiKey(reqApi(tA), depsApi)).toMatchObject({ organizationId: ORG_A })
    await zawies(ORG_A, 'closed')
    for (const r of [await requireApiKey(reqApi(tA), 'zamowienia:odczyt', depsApi), await authenticateApiKey(reqApi(tA), depsApi)]) {
      expect(r).toBeInstanceOf(Response)
      expect((r as Response).status).toBe(403)
      expect(JSON.stringify(await (r as Response).json())).toContain('zamknięte')
    }
    expect(await requireApiKey(reqApi(tB), 'zamowienia:odczyt', depsApi)).toMatchObject({ organizationId: ORG_B })
  })

  it('agent druku: zawieszona = pusta lista i 423 na plik, stan i wynik działają; zamknięta = 403; po odwieszeniu zlecenie wychodzi', async () => {
    const deps = zaleznosci(sys, { [ORG_A]: a, [ORG_B]: b })
    const f = fetchDruku(deps)
    const s = await stanowiskoZTokenem(a)
    await raportStanu(f, s.token, s.code, [drukarka('A4'), drukarka('TERMICZNA_1')])
    const z = (await utworzZlecenie(a, { stationId: s.id, typ: 'etykieta', zrodlo: 'PANEL', klucz: 'klik-testowy-r2-00000001', now: new Date(), rysuj: async () => ({ pliki: { pdf: Buffer.from('%PDF-1.7 test'), zpl: Buffer.from('^XA^XZ') } }) })).zlecenie
    await zawies(ORG_A, 'suspended')
    const l = await zadanie(f, s.token, 'GET', `/api/druk/zlecenia?stanowisko=${s.code}`)
    expect(l.status).toBe(200)
    expect(await l.json()).toEqual({ zlecenia: [] })
    const p = await zadanie(f, s.token, 'GET', `/api/druk/pliki/${z.id}`)
    expect(p.status).toBe(423)
    expect((await p.json()).error).toContain('zawieszone')
    await raportStanu(f, s.token, s.code, [drukarka('A4')]) // rzuca przy statusie innym niż 200
    await zawies(ORG_A, 'closed')
    expect((await zadanie(f, s.token, 'GET', `/api/druk/zlecenia?stanowisko=${s.code}`)).status).toBe(403)
    await zawies(ORG_A, 'active')
    const po = await (await zadanie(f, s.token, 'GET', `/api/druk/zlecenia?stanowisko=${s.code}`)).json()
    expect(po.zlecenia.map((x: { id: string }) => x.id)).toContain(z.id)
  })
})

// ───: niepoprawne „%” w adresie firmy ────────────────────────────────────

describe('adres firmy z niepoprawnym kodowaniem', () => {
  it('= 404, nie 500', async () => {
    vi.stubEnv('OPERATOR_API_TOKEN', 'k'.repeat(40))
    resetOperatorLimiters()
    const r = await firma.GET(
      new NextRequest('http://localhost:3100/api/operator/v1/firmy/x', { headers: { authorization: `Bearer ${'k'.repeat(40)}`, 'x-forwarded-for': '198.51.100.41' } }),
      { params: Promise.resolve({ firma: '%E0%A4%A' }) },
    )
    expect(r.status).toBe(404)
    vi.unstubAllEnvs()
  })
})
