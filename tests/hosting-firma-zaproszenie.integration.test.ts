// Hosting: założenie firmy przez API operatora z zaproszeniem pierwszego właściciela, ponowne zaproszenie, akceptacja
// dokumentów hostingu i dane ekranu „Rozliczenia”. Prawdziwa baza z RLS, dwie firmy testowe A i B.
//  1. bramka: bez tokenu operatora 404, poza trybem hostingu 409 bez zmian w bazie, bez PANEL_URL 409;
//  2. zaproszenie bez zapraszającego: tylko od operatora i tylko na właściciela (kod i ograniczenie w bazie);
//  3. link: jednorazowy, z terminem, konto z linku zwróconego operatorowi ma hasło do zmiany; token i link poza logami
//     i historią firmy; adres istniejącego konta innej firmy nie daje dostępu do niczego poza nową firmą;
//  4. akceptacja dokumentów: tylko własna firma, bez zmiany i usuwania rolą aplikacji, nowa wersja = ponowna akceptacja;
//  5. ekran Rozliczenia: dane tylko własnej firmy; pamięć liczników banera.
// Dane wyłącznie fikcyjne (domeny .test), maile nie wychodzą (nadawca bez konfiguracji albo atrapa).
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'
import { createUser, grantMembership } from '@/lib/auth/sesje'
import { SlidingLimiter } from '@/lib/auth/limiter'
import { acceptWithLogin, acceptWithNewAccount, attemptAccept, createInvitation, invitationInfo, MSG_INVITE_OWNER_TAKEN } from '@/lib/auth/zaproszenia'
import { createOrgClient } from '@/lib/db'
import { banerPanelu, wyczyscLicznikiBanera } from '@/lib/hosting/baner-dane'
import { doAkceptacji, dokumentyZEnv, stanAkceptacji, historiaAkceptacji, MSG_BRAK_ZGODY, MSG_ZMIENIONE, zaakceptujDokumenty, type Dokument } from '@/lib/hosting/dokumenty'
import { widokRozliczen } from '@/lib/hosting/rozliczenia'
import { MSG_MA_WLASCICIELA, zalozFirmeZZaproszeniem } from '@/lib/operator/zakladanie'
import { ingestOrder } from '@/lib/rdzen/zamowienia'
import { ORG_A, ORG_B, testDb, testSystemDb, truncateAll } from './db'
import { testAppDbUrl, testDbUrl } from './global-setup'
import { order, product, seedBase, T0 } from './rdzen-fixtures'

vi.mock('server-only', () => ({}))
// Okno wyścigu przy zakładaniu firmy: losowe opóźnienie przed presetem, żeby równoległe żądania trafiały między
// sprawdzenie zajętości sluga a zapis także na szybkiej maszynie (domyślnie 0 = bez zmian w działaniu).
const wyscig = vi.hoisted(() => ({ maxMs: 0 }))
vi.mock('@/lib/organizacje', async (importOriginal) => {
  const o = await importOriginal<typeof import('@/lib/organizacje')>()
  return {
    ...o,
    applyOrgPresetTx: async (...args: Parameters<typeof o.applyOrgPresetTx>) => {
      if (wyscig.maxMs) await new Promise((r) => setTimeout(r, Math.random() * wyscig.maxMs))
      return o.applyOrgPresetTx(...args)
    },
  }
})
process.env.DATABASE_URL = testDbUrl()
process.env.APP_DATABASE_URL = testAppDbUrl()
const TOKEN = 'o'.repeat(48)
const PANEL = 'https://panel.example.test'
const HASLO = 'Haslo-testowe-123'
const LINK_RE = /^https:\/\/panel\.example\.test\/zaproszenie\?t=([A-Za-z0-9_-]{43})$/

const { resetOperatorLimiters } = await import('@/lib/operator/dostep')
const firmy = await import('@/app/api/operator/v1/firmy/route')
const zaproszenie = await import('@/app/api/operator/v1/firmy/[firma]/zaproszenie/route')
const hosting = await import('@/app/api/operator/v1/firmy/[firma]/hosting/route')

const sys = testSystemDb()
const a = testDb()
const b = testDb({ organizationId: ORG_B })
const extra: { $disconnect(): Promise<void> }[] = []

afterAll(async () => {
  for (const d of [a, b, ...extra]) await d.$disconnect()
})

function req(p: string, init: { method?: string; body?: unknown; token?: string | null } = {}): NextRequest {
  const token = init.token === undefined ? TOKEN : init.token
  const headers: Record<string, string> = { 'x-forwarded-for': '198.51.100.40', ...(token ? { authorization: `Bearer ${token}` } : {}) }
  const body = init.body === undefined ? undefined : JSON.stringify(init.body)
  return new NextRequest(`http://localhost:3100/api/operator/v1${p}`, { method: init.method ?? 'GET', headers, body, ...(body ? { duplex: 'half' } : {}) } as never)
}
const P = <T extends Record<string, string>>(o: T) => ({ params: Promise.resolve(o) })
const zaloz = (body: unknown, token?: string | null) => firmy.POST(req('/firmy', { method: 'POST', body, token }))
const zapros = (f: string, body: unknown, token?: string | null) => zaproszenie.POST(req(`/firmy/${f}/zaproszenie`, { method: 'POST', body, token }), P({ firma: f }))
const tokenZ = (link: string | null) => {
  const m = LINK_RE.exec(link ?? '')
  if (!m) throw new Error('brak linku w odpowiedzi')
  return m[1]!
}
const limiter = () => ({ limiter: new SlidingLimiter(100, 60_000) })

/** Wszystko, co trafiło do konsoli w trakcie testu (sprawdzenie, że token i link nie wyciekają do logów). */
let logi: string[] = []

beforeEach(async () => {
  await truncateAll()
  for (const db of [a, b]) await seedBase(db)
  resetOperatorLimiters()
  wyczyscLicznikiBanera()
  vi.stubEnv('OPERATOR_API_TOKEN', TOKEN)
  vi.stubEnv('APP_MODE', 'hosted')
  vi.stubEnv('PANEL_URL', PANEL)
  vi.stubEnv('POCZTA_WYSYLKA', '')
  vi.stubEnv('POCZTA_INSTANCJI_HOST', '')
  logi = []
  for (const m of ['log', 'info', 'warn', 'error'] as const) {
    vi.spyOn(console, m).mockImplementation((...args: unknown[]) => {
      logi.push(args.map((x) => (typeof x === 'string' ? x : JSON.stringify(x))).join(' '))
    })
  }
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
})

describe('bramka zakładania firm', () => {
  it('bez OPERATOR_API_TOKEN obie trasy = 404, zły token = 401, bez zmian w bazie', async () => {
    const przed = await sys.organization.count()
    vi.stubEnv('OPERATOR_API_TOKEN', '')
    expect((await zaloz({ nazwa: 'Nowa', slug: 'nowa', wlasciciel: { email: 'w@firma-c.test' } })).status).toBe(404)
    expect((await zapros('test-a', { wlasciciel: { email: 'w@firma-c.test' } })).status).toBe(404)
    vi.stubEnv('OPERATOR_API_TOKEN', TOKEN)
    expect((await zaloz({ nazwa: 'Nowa', slug: 'nowa', wlasciciel: { email: 'w@firma-c.test' } }, 'zly')).status).toBe(401)
    expect((await zapros('test-a', { wlasciciel: { email: 'w@firma-c.test' } }, null)).status).toBe(401)
    expect(await sys.organization.count()).toBe(przed)
    expect(await sys.invitation.count()).toBe(0)
  })

  it('poza trybem hostingu (self-host i brak APP_MODE) 409 z komunikatem, zero zmian; bez PANEL_URL też 409', async () => {
    const przed = await sys.organization.count()
    for (const tryb of ['self-host', null]) {
      vi.stubEnv('APP_MODE', tryb ?? 'self-host')
      // brak zmiennej = self-host (pusta wartość to błąd konfiguracji, nie tryb); unstubAllEnvs przywraca stan
      if (tryb === null) delete process.env['APP_MODE']
      const r = await zaloz({ nazwa: 'Nowa', slug: 'nowa', wlasciciel: { email: 'w@firma-c.test' } })
      expect(r.status).toBe(409)
      expect((await r.json()).error).toMatch(/tylko w trybie hostingu/)
      expect((await zapros('test-a', { wlasciciel: { email: 'w@firma-c.test' } })).status).toBe(409)
    }
    vi.stubEnv('APP_MODE', 'hosted')
    vi.stubEnv('PANEL_URL', '')
    expect((await zaloz({ nazwa: 'Nowa', slug: 'nowa', wlasciciel: { email: 'w@firma-c.test' } })).status).toBe(409)
    expect(await sys.organization.count()).toBe(przed)
    expect(await sys.invitation.count()).toBe(0)
    expect(await sys.auditLog.count({ where: { entity: { in: ['Organization', 'Invitation'] } } })).toBe(0)
  })

  it('walidacja treści: nieznane pole, brak adresu, brak sluga, zarezerwowany i zły slug = 400', async () => {
    const brak = await zaloz({ nazwa: 'Nowa', wlasciciel: { email: 'w@firma-c.test' } })
    expect(brak.status).toBe(400)
    expect((await brak.json()).pole).toBe('slug')
    expect((await zaloz({ nazwa: 'Nowa', slug: 'nowa', wlasciciel: { email: 'w@firma-c.test' }, rola: 'WLASCICIEL' })).status).toBe(400)
    expect((await zaloz({ nazwa: 'Nowa', slug: 'nowa', wlasciciel: { email: 'nie-adres' } })).status).toBe(400)
    expect((await zaloz({ nazwa: 'Nowa', slug: 'nowa', wlasciciel: { email: 'w@firma-c.test', rola: 'BIURO' } })).status).toBe(400)
    expect((await zaloz({ nazwa: 'Nowa', slug: 'demo', wlasciciel: { email: 'w@firma-c.test' } })).status).toBe(400)
    expect((await zaloz({ nazwa: 'Nowa', slug: '-Zly', wlasciciel: { email: 'w@firma-c.test' } })).status).toBe(400)
    expect((await zaloz({ nazwa: '', slug: 'nowa', wlasciciel: { email: 'w@firma-c.test' } })).status).toBe(400)
    expect((await zapros('test-a', { wlasciciel: { email: 'w@firma-c.test' }, rola: 'BIURO' })).status).toBe(400)
    expect(await sys.invitation.count()).toBe(0)
  })
})

describe('założenie firmy i zaproszenie właściciela', () => {
  it('201: firma, konto hostingu, zaproszenie od operatora na właściciela, historia bez tokenu; link wraca, gdy mail nie wyszedł', async () => {
    const r = await zaloz({ nazwa: 'Sklep Testowy', slug: 'sklep-testowy', wlasciciel: { email: 'Wlasciciel@Firma-C.test' }, hosting: { stan: 'trial', pakiet: 'Start' } })
    expect(r.status).toBe(201)
    const j = await r.json()
    expect(j.firma).toMatchObject({ slug: 'sklep-testowy', nazwa: 'Sklep Testowy' })
    expect(j.hosting).toMatchObject({ stan: 'trial', pakiet: 'Start' })
    expect(j.zaproszenie).toMatchObject({ email: 'wlasciciel@firma-c.test', wyslane: false })
    const token = tokenZ(j.zaproszenie.link)
    const inv = await sys.invitation.findFirstOrThrow({ where: { organizationId: j.firma.id } })
    expect(inv).toMatchObject({ role: 'WLASCICIEL', permissions: [], invitedById: null, odOperatora: true, delivered: false, acceptedAt: null })
    expect(inv.expiresAt.getTime()).toBe(new Date(j.zaproszenie.wazneDo).getTime())
    const hist = await sys.auditLog.findMany({ where: { organizationId: j.firma.id } })
    expect(hist.map((h) => h.entity).sort()).toEqual(['Invitation', 'Organization', 'Organization.hosting'])
    const wszystko = JSON.stringify(hist) + logi.join('\n')
    expect(wszystko).not.toContain(token)
    expect(wszystko).not.toContain(inv.tokenHash)
    expect(wszystko).not.toContain('/zaproszenie?t=')
    // ponowienie tego samego żądania (np. po zerwanym połączeniu) = 409 na slugu, bez drugiej firmy i zaproszenia
    const dubel = await zaloz({ nazwa: 'Sklep Testowy', slug: 'sklep-testowy', wlasciciel: { email: 'Wlasciciel@Firma-C.test' }, hosting: { stan: 'trial', pakiet: 'Start' } })
    expect(dubel.status).toBe(409)
    expect((await dubel.json()).pole).toBe('slug')
    expect(await sys.organization.count({ where: { name: 'Sklep Testowy' } })).toBe(1)
    expect(await sys.invitation.count({ where: { email: 'wlasciciel@firma-c.test' } })).toBe(1)
    // droga naprawy z kontraktu: nowe zaproszenie drugą trasą (firma nie ma jeszcze właściciela)
    const naprawa = await zapros('sklep-testowy', { wlasciciel: { email: 'wlasciciel@firma-c.test' } })
    expect(naprawa.status).toBe(201)
    expect(await invitationInfo(sys, token)).toBeNull()
  })

  it('10 równoległych założeń z tym samym slugiem: dokładnie jedno 201, reszta 409, jedna firma i jedno zaproszenie', async () => {
    const body = { nazwa: 'Firma Wyścig', slug: 'firma-wyscig', wlasciciel: { email: 'w@firma-wyscig.test' } }
    wyscig.maxMs = 300
    try {
      const statusy = (await Promise.all(Array.from({ length: 10 }, () => zaloz(body)))).map((r) => r.status).sort()
      expect(statusy).toEqual([201, ...Array<number>(9).fill(409)])
    } finally {
      wyscig.maxMs = 0
    }
    expect(await sys.organization.count({ where: { slug: 'firma-wyscig' } })).toBe(1)
    const firma = await sys.organization.findUniqueOrThrow({ where: { slug: 'firma-wyscig' }, select: { id: true } })
    expect(await sys.invitation.count({ where: { email: 'w@firma-wyscig.test' } })).toBe(1)
    expect(await sys.invitation.count({ where: { organizationId: firma.id } })).toBe(1)
    expect(await sys.auditLog.count({ where: { organizationId: firma.id, entity: 'Organization' } })).toBe(1)
  })

  it('link jednorazowy: nowe konto = właściciel z hasłem do zmiany i listą uruchomienia; drugie użycie i wygasły link odrzucone', async () => {
    const j = await (await zaloz({ nazwa: 'Firma C', slug: 'firma-c', wlasciciel: { email: 'wlasciciel@firma-c.test' } })).json()
    const token = tokenZ(j.zaproszenie.link)
    const inv = await sys.invitation.findFirstOrThrow({ where: { organizationId: j.firma.id } })
    // po terminie: nie da się przyjąć
    const poTerminie = new Date(inv.expiresAt.getTime() + 1)
    expect(await acceptWithNewAccount(sys, { token, email: 'wlasciciel@firma-c.test', name: 'Właściciel C', password: HASLO, now: poTerminie })).toEqual({ ok: false })
    expect(await invitationInfo(sys, token, poTerminie)).toBeNull()
    // przed terminem: przyjęcie nowym kontem przez formularz strony
    const r = await attemptAccept(sys, { kind: 'new', token, email: 'wlasciciel@firma-c.test', name: 'Właściciel C', password: HASLO, repeat: HASLO }, { ip: '203.0.113.40' }, limiter())
    expect(r).toMatchObject({ ok: true, organizationId: j.firma.id, pierwszeUruchomienie: true })
    const u = await sys.user.findUniqueOrThrow({ where: { email: 'wlasciciel@firma-c.test' }, include: { memberships: true } })
    expect(u.mustChangePassword).toBe(true)
    expect(u.memberships).toEqual([expect.objectContaining({ organizationId: j.firma.id, role: 'WLASCICIEL', permissions: [], active: true })])
    // drugie użycie tego samego linku: odmowa w każdej drodze
    expect(await invitationInfo(sys, token)).toBeNull()
    expect(await acceptWithNewAccount(sys, { token, email: 'drugi@firma-c.test', name: 'Drugi', password: HASLO, now: new Date() })).toEqual({ ok: false })
    expect(await acceptWithLogin(sys, { token, email: 'wlasciciel@firma-c.test', password: HASLO, now: new Date() })).toEqual({ ok: false })
    expect(await sys.membership.count({ where: { organizationId: j.firma.id } })).toBe(1)
    const przyjecie = await sys.auditLog.findFirstOrThrow({ where: { organizationId: j.firma.id, entity: 'Membership' } })
    expect(przyjecie.actorId).toBe('operator')
    expect(przyjecie.after).toMatchObject({ role: 'WLASCICIEL', odOperatora: true, przyjete: true })
    expect(JSON.stringify(przyjecie) + logi.join('\n')).not.toContain(token)
  })

  it('mail przyjęty przez serwer poczty: link nie wraca operatorowi, konto z linku bez wymuszonej zmiany hasła', async () => {
    let wyslanyLink = ''
    const sender = {
      async send(m: { link: string }) {
        wyslanyLink = m.link
        return { delivered: true }
      },
    }
    const r = await zalozFirmeZZaproszeniem(sys, { nazwa: 'Firma D', slug: 'firma-d', wlasciciel: { email: 'wlasciciel@firma-d.test' }, hosting: null }, 'operator', { env: { APP_MODE: 'hosted', PANEL_URL: PANEL }, now: new Date(), sender })
    expect(r.zaproszenie).toMatchObject({ wyslane: true, link: null })
    expect((await sys.invitation.findFirstOrThrow({ where: { organizationId: r.firma.id } })).delivered).toBe(true)
    const ok = await acceptWithNewAccount(sys, { token: tokenZ(wyslanyLink), email: 'wlasciciel@firma-d.test', name: 'Właściciel D', password: HASLO, now: new Date() })
    expect(ok).toMatchObject({ ok: true, organizationId: r.firma.id, odOperatora: true })
    expect((await sys.user.findUniqueOrThrow({ where: { email: 'wlasciciel@firma-d.test' } })).mustChangePassword).toBe(false)
    // awaria nadawcy nie przerywa założenia: link wraca, w logu bez linku
    const zly = { send: async () => Promise.reject(new Error(`awaria ${PANEL}/zaproszenie?t=xyz`)) }
    const r2 = await zalozFirmeZZaproszeniem(sys, { nazwa: 'Firma E', slug: 'firma-e', wlasciciel: { email: 'w@firma-e.test' }, hosting: null }, 'operator', { env: { APP_MODE: 'hosted', PANEL_URL: PANEL }, now: new Date(), sender: zly })
    expect(r2.zaproszenie.wyslane).toBe(false)
    tokenZ(r2.zaproszenie.link)
    expect(logi.join('\n')).not.toContain('/zaproszenie?t=')
  })

  it('adres istniejącego konta innej firmy: nowe konto z linku odrzucone, logowanie daje tylko nową firmę, rola w B bez zmian, nowa firma nie widzi danych B', async () => {
    await createUser(sys, { email: 'magazyn@firma-b.test', name: 'Magazyn B', password: HASLO })
    await grantMembership(sys, { email: 'magazyn@firma-b.test', organizationId: ORG_B, role: 'MAGAZYN' })
    const pb = await product(b, 'TEST-B', 10)
    await ingestOrder(b, order([{ productId: pb, qty: 1 }]), { now: T0 })
    const j = await (await zaloz({ nazwa: 'Firma F', slug: 'firma-f', wlasciciel: { email: 'magazyn@firma-b.test' } })).json()
    const token = tokenZ(j.zaproszenie.link)
    // przed przyjęciem: żadnego dostępu do nowej firmy
    expect(await sys.membership.count({ where: { organizationId: j.firma.id } })).toBe(0)
    // nowe konto na zajęty adres: odmowa (nie przejmie istniejącego konta)
    expect(await acceptWithNewAccount(sys, { token, email: 'magazyn@firma-b.test', name: 'Ktoś', password: 'Inne-haslo-testowe-9', now: new Date() })).toEqual({ ok: false })
    // logowanie złym hasłem: odmowa
    expect(await acceptWithLogin(sys, { token, email: 'magazyn@firma-b.test', password: 'zle-haslo-0000000', now: new Date() })).toEqual({ ok: false })
    const ok = await acceptWithLogin(sys, { token, email: 'magazyn@firma-b.test', password: HASLO, now: new Date() })
    expect(ok).toMatchObject({ ok: true, organizationId: j.firma.id, odOperatora: true })
    const czl = await sys.membership.findMany({ where: { user: { email: 'magazyn@firma-b.test' } }, orderBy: { organizationId: 'asc' }, select: { organizationId: true, role: true } })
    expect(czl).toEqual(expect.arrayContaining([{ organizationId: ORG_B, role: 'MAGAZYN' }, { organizationId: j.firma.id, role: 'WLASCICIEL' }]))
    expect(czl).toHaveLength(2)
    const f = createOrgClient(j.firma.id, { appConnectionString: testAppDbUrl() })
    extra.push(f)
    expect(await f.order.count()).toBe(0)
    expect(await f.product.count()).toBe(0)
    expect(await f.membership.count()).toBe(1)
    expect(await b.order.count()).toBe(1)
  })

  it('ponowne zaproszenie: stary link przepada, nowy działa; 409 dla właściciela, zawieszonej firmy, wyłączonej firmy; 404 dla nieznanej', async () => {
    const j = await (await zaloz({ nazwa: 'Firma G', slug: 'firma-g', wlasciciel: { email: 'w@firma-g.test' } })).json()
    const stary = tokenZ(j.zaproszenie.link)
    const r = await zapros('firma-g', { wlasciciel: { email: 'w@firma-g.test' } })
    expect(r.status).toBe(201)
    const nowy = tokenZ((await r.json()).zaproszenie.link)
    expect(nowy).not.toBe(stary)
    expect(await invitationInfo(sys, stary)).toBeNull()
    expect(await invitationInfo(sys, nowy)).toEqual({ organizationName: 'Firma G', role: 'WLASCICIEL' })
    expect((await acceptWithNewAccount(sys, { token: nowy, email: 'w@firma-g.test', name: 'W', password: HASLO, now: new Date() })).ok).toBe(true)
    const juz = await zapros('firma-g', { wlasciciel: { email: 'w@firma-g.test' } })
    expect(juz.status).toBe(409)
    // ten sam komunikat dla adresu właściciela i dla obcego adresu: token operatora nie sprawdzi, kto jest właścicielem
    const juzBody = await juz.json()
    expect(juzBody).toMatchObject({ error: MSG_MA_WLASCICIELA })
    expect(juzBody.pole).toBeUndefined()
    const obcy = await zapros('firma-g', { wlasciciel: { email: 'ktos-inny@firma-g.test' } })
    expect(obcy.status).toBe(409)
    expect(await obcy.json()).toEqual(juzBody)
    // istniejąca osoba z inną rolą: 409 (rolę zmienia właściciel w panelu)
    await createUser(sys, { email: 'biuro@firma-a.test', name: 'Biuro A', password: HASLO })
    await grantMembership(sys, { email: 'biuro@firma-a.test', organizationId: ORG_A, role: 'BIURO' })
    expect((await zapros('test-a', { wlasciciel: { email: 'biuro@firma-a.test' } })).status).toBe(409)
    // zawieszone konto hostingu: 409, bez nowego zaproszenia
    expect((await hosting.PUT(req('/firmy/test-a/hosting', { method: 'PUT', body: { stan: 'suspended' } }), P({ firma: 'test-a' }))).status).toBe(200)
    expect((await zapros('test-a', { wlasciciel: { email: 'nowy@firma-a.test' } })).status).toBe(409)
    await sys.organization.update({ where: { id: ORG_B }, data: { active: false } })
    expect((await zapros('test-b', { wlasciciel: { email: 'nowy@firma-b.test' } })).status).toBe(409)
    expect((await zapros('nie-ma', { wlasciciel: { email: 'nowy@firma-b.test' } })).status).toBe(404)
    expect(await sys.invitation.count({ where: { organizationId: { in: [ORG_A, ORG_B] } } })).toBe(0)
    expect(logi.join('\n')).not.toContain(nowy)
  })
})

describe('zaproszenie od operatora tylko do firmy bez aktywnego właściciela', () => {
  it('firma z aktywnym właścicielem (bez konta hostingu, jak firma założona przed hostingiem, i z kontem) = 409, zero zaproszeń', async () => {
    await createUser(sys, { email: 'szef@firma-a.test', name: 'Szef A', password: HASLO })
    await grantMembership(sys, { email: 'szef@firma-a.test', organizationId: ORG_A, role: 'WLASCICIEL' })
    expect(await sys.hostingAccount.count({ where: { organizationId: ORG_A } })).toBe(0)
    const r = await zapros('test-a', { wlasciciel: { email: 'obcy@napastnik.test' } })
    expect(r.status).toBe(409)
    expect((await r.json()).error).toBe(MSG_MA_WLASCICIELA)
    expect((await hosting.PUT(req('/firmy/test-a/hosting', { method: 'PUT', body: { stan: 'active', pakiet: 'Start' } }), P({ firma: 'test-a' }))).status).toBe(200)
    expect((await zapros('test-a', { wlasciciel: { email: 'obcy@napastnik.test' } })).status).toBe(409)
    expect(await sys.invitation.count({ where: { organizationId: ORG_A } })).toBe(0)
    // właściciel z wyłączonym dostępem nie liczy się jako działający: firmie można przywrócić właściciela
    await sys.membership.updateMany({ where: { organizationId: ORG_A, user: { email: 'szef@firma-a.test' } }, data: { active: false } })
    expect((await zapros('test-a', { wlasciciel: { email: 'nowy-szef@firma-a.test' } })).status).toBe(201)
  })

  it('dwa zaproszenia operatora przyjmowane naraz: właścicielem zostaje tylko jedna osoba, druga dostaje odmowę', async () => {
    const j = await (await zaloz({ nazwa: 'Firma H', slug: 'firma-h', wlasciciel: { email: 'pierwszy@firma-h.test' } })).json()
    const t1 = tokenZ(j.zaproszenie.link)
    const r2 = await zapros('firma-h', { wlasciciel: { email: 'drugi@firma-h.test' } })
    expect(r2.status).toBe(201)
    const t2 = tokenZ((await r2.json()).zaproszenie.link)
    const now = new Date()
    const wyniki = await Promise.all([
      acceptWithNewAccount(sys, { token: t1, email: 'pierwszy@firma-h.test', name: 'Pierwszy', password: HASLO, now }),
      acceptWithNewAccount(sys, { token: t2, email: 'drugi@firma-h.test', name: 'Drugi', password: HASLO, now }),
    ])
    expect(wyniki.filter((w) => w.ok)).toHaveLength(1)
    expect(wyniki.filter((w) => !w.ok)).toEqual([{ ok: false, wlasciciel: true }])
    expect(await sys.membership.count({ where: { organizationId: j.firma.id } })).toBe(1)
    // przegrane zaproszenie przepada, a konto z niego nie powstało
    expect(await sys.invitation.count({ where: { organizationId: j.firma.id, acceptedAt: null, revokedAt: null } })).toBe(0)
    expect(await sys.user.count({ where: { email: { in: ['pierwszy@firma-h.test', 'drugi@firma-h.test'] } } })).toBe(1)
  })

  it('zaproszenie wystawione przed pojawieniem się właściciela: formularz i logowanie dają czytelną odmowę, bez drugiego właściciela', async () => {
    const j = await (await zaloz({ nazwa: 'Firma K', slug: 'firma-k', wlasciciel: { email: 'pierwszy@firma-k.test' } })).json()
    const t1 = tokenZ(j.zaproszenie.link)
    const t2 = tokenZ((await (await zapros('firma-k', { wlasciciel: { email: 'drugi@firma-k.test' } })).json()).zaproszenie.link)
    await createUser(sys, { email: 'trzeci@firma-b.test', name: 'Trzeci', password: HASLO })
    await grantMembership(sys, { email: 'trzeci@firma-b.test', organizationId: ORG_B, role: 'MAGAZYN' })
    const t3 = tokenZ((await (await zapros('firma-k', { wlasciciel: { email: 'trzeci@firma-b.test' } })).json()).zaproszenie.link)
    const ip = { ip: '203.0.113.41' }
    expect(await attemptAccept(sys, { kind: 'new', token: t1, email: 'pierwszy@firma-k.test', name: 'Pierwszy', password: HASLO, repeat: HASLO }, ip, limiter())).toMatchObject({ ok: true })
    // po przyjęciu pierwszego operator nie wystawi już kolejnego zaproszenia
    expect((await zapros('firma-k', { wlasciciel: { email: 'czwarty@firma-k.test' } })).status).toBe(409)
    expect(await attemptAccept(sys, { kind: 'new', token: t2, email: 'drugi@firma-k.test', name: 'Drugi', password: HASLO, repeat: HASLO }, ip, limiter())).toEqual({ ok: false, message: MSG_INVITE_OWNER_TAKEN })
    expect(await attemptAccept(sys, { kind: 'login', token: t3, email: 'trzeci@firma-b.test', password: HASLO }, ip, limiter())).toEqual({ ok: false, message: MSG_INVITE_OWNER_TAKEN })
    const czlonkowie = await sys.membership.findMany({ where: { organizationId: j.firma.id }, select: { role: true, user: { select: { email: true } } } })
    expect(czlonkowie).toEqual([{ role: 'WLASCICIEL', user: { email: 'pierwszy@firma-k.test' } }])
    expect(await sys.membership.count({ where: { user: { email: 'trzeci@firma-b.test' } } })).toBe(1)
    expect(await invitationInfo(sys, t2)).toBeNull()
    expect(await invitationInfo(sys, t3)).toBeNull()
  })
})

describe('zaproszenie bez zapraszającego: tylko od operatora i tylko na właściciela', () => {
  it('kod odrzuca każdą inną kombinację', async () => {
    const now = new Date()
    const u = await createUser(sys, { email: 'w@firma-a.test', name: 'W', password: HASLO })
    await expect(createInvitation(sys, { organizationId: ORG_A, email: 'x@firma-a.test', role: 'WLASCICIEL', permissions: [], invitedById: null, now })).rejects.toThrow(/tylko od operatora/)
    await expect(createInvitation(sys, { organizationId: ORG_A, email: 'x@firma-a.test', role: 'BIURO', permissions: [], invitedById: null, odOperatora: true, now })).rejects.toThrow(/tylko na właściciela/)
    await expect(createInvitation(sys, { organizationId: ORG_A, email: 'x@firma-a.test', role: 'WLASCICIEL', permissions: [], invitedById: u.id, odOperatora: true, now })).rejects.toThrow(/tylko od operatora/)
    expect(await sys.invitation.count()).toBe(0)
  })

  it('ograniczenie w bazie: zapis z pominięciem kodu też odrzucony', async () => {
    const u = await createUser(sys, { email: 'w@firma-a.test', name: 'W', password: HASLO })
    const base = { organizationId: ORG_A, email: 'x@firma-a.test', permissions: [], expiresAt: new Date(Date.now() + 60_000) }
    await expect(sys.invitation.create({ data: { ...base, role: 'WLASCICIEL', invitedById: null, odOperatora: false, tokenHash: 'a'.repeat(64) } })).rejects.toThrow(/Invitation_operator_check|check/i)
    await expect(sys.invitation.create({ data: { ...base, role: 'BIURO', invitedById: null, odOperatora: true, tokenHash: 'b'.repeat(64) } })).rejects.toThrow(/Invitation_operator_check|check/i)
    await expect(sys.invitation.create({ data: { ...base, role: 'WLASCICIEL', invitedById: u.id, odOperatora: true, tokenHash: 'c'.repeat(64) } })).rejects.toThrow(/Invitation_operator_check|check/i)
    // próba podniesienia zwykłego zaproszenia na „od operatora” też nie przejdzie
    const ok = await sys.invitation.create({ data: { ...base, role: 'BIURO', invitedById: u.id, tokenHash: 'd'.repeat(64) } })
    await expect(sys.invitation.update({ where: { id: ok.id }, data: { invitedById: null, odOperatora: true } })).rejects.toThrow(/Invitation_operator_check|check/i)
    // rola aplikacji zaproszeń w ogóle nie widzi
    await expect(a.$queryRawUnsafe('SELECT 1 FROM "Invitation"')).rejects.toThrow()
  })
})

const DOK: Dokument[] = [
  { rodzaj: 'regulamin', nazwa: 'Regulamin usługi', wersja: '2026-11', url: 'https://kompletor.example.test/regulamin', od: null },
  { rodzaj: 'umowa-powierzenia', nazwa: 'Umowa powierzenia', wersja: '2026-11', url: 'https://kompletor.example.test/umowa', od: null },
]
const osoba = { userId: 'u-test', email: 'w@firma-a.test', imie: 'Właściciel A', zgoda: true, now: new Date('2026-11-13T10:00:00Z') }
const wersje = (r: string, u: string) => ({ regulamin: r, 'umowa-powierzenia': u })

describe('akceptacja dokumentów hostingu', () => {
  it('zapis dla własnej firmy, powtórka bez dubla, zła wersja i brak zgody odrzucone; B nie widzi akceptacji A', async () => {
    expect(await doAkceptacji(a, DOK)).toHaveLength(2)
    expect(await zaakceptujDokumenty(a, DOK, { ...osoba, zgoda: false, wersje: wersje('2026-11', '2026-11') })).toEqual({ ok: false, message: MSG_BRAK_ZGODY })
    expect(await zaakceptujDokumenty(a, DOK, { ...osoba, wersje: wersje('2026-10', '2026-11') })).toEqual({ ok: false, message: MSG_ZMIENIONE })
    expect(await a.documentAcceptance.count()).toBe(0)
    expect(await zaakceptujDokumenty(a, DOK, { ...osoba, wersje: wersje('2026-11', '2026-11') })).toEqual({ ok: true, zapisane: 2 })
    expect(await zaakceptujDokumenty(a, DOK, { ...osoba, wersje: wersje('2026-11', '2026-11') })).toEqual({ ok: true, zapisane: 0 })
    expect(await a.documentAcceptance.count()).toBe(2)
    expect(await a.auditLog.count({ where: { entity: 'DocumentAcceptance' } })).toBe(1)
    expect(await doAkceptacji(a, DOK)).toEqual([])
    expect(await b.documentAcceptance.count()).toBe(0)
    expect(await doAkceptacji(b, DOK)).toHaveLength(2)
    const hist = await historiaAkceptacji(a, { aktywne: true, dokumenty: DOK })
    expect(hist).toHaveLength(2)
    expect(hist[0]).toMatchObject({ wersja: '2026-11', kto: 'Właściciel A (w@firma-a.test)', biezaca: true })
  })

  it('rola aplikacji: bez zmiany i usuwania, bez wpisu do cudzej firmy', async () => {
    await zaakceptujDokumenty(a, DOK, { ...osoba, wersje: wersje('2026-11', '2026-11') })
    const w = await a.documentAcceptance.findFirstOrThrow()
    await expect(a.documentAcceptance.update({ where: { id: w.id }, data: { wersja: '2099-01' } })).rejects.toThrow()
    await expect(a.documentAcceptance.deleteMany({})).rejects.toThrow()
    await expect(a.$executeRawUnsafe('DELETE FROM "DocumentAcceptance"')).rejects.toThrow()
    await expect(b.documentAcceptance.create({ data: { organizationId: ORG_A, dokument: 'regulamin', wersja: 'x', userId: 'u', email: 'e@x.test', imie: 'X' } })).rejects.toThrow()
    expect(await b.documentAcceptance.updateMany({ data: { wersja: 'x' } }).catch(() => 'odmowa')).toBe('odmowa')
    expect(await sys.documentAcceptance.count()).toBe(2)
    const grants = await sys.$queryRaw<{ p: string }[]>`
      SELECT privilege_type AS p FROM information_schema.role_table_grants WHERE grantee = 'logistyka_app' AND table_name = 'DocumentAcceptance' ORDER BY 1`
    expect(grants.map((g) => g.p)).toEqual(['INSERT', 'SELECT'])
  })

  it('nowa wersja z datą wejścia: przed datą pasek, od daty ekran; firma bez akceptacji: ekran od razu', async () => {
    await zaakceptujDokumenty(a, DOK, { ...osoba, wersje: wersje('2026-11', '2026-11') })
    const od = new Date('2026-12-14T23:00:00Z')
    const nowe = [{ ...DOK[0]!, wersja: '2027-01', od }, DOK[1]!]
    const przed = await stanAkceptacji(a, nowe, new Date('2026-12-10T12:00:00Z'))
    expect([przed.blokujace.length, przed.przedTerminem.map((d) => d.rodzaj)]).toEqual([0, ['regulamin']])
    const po = await stanAkceptacji(a, nowe, od)
    expect([po.blokujace.map((d) => d.rodzaj), po.przedTerminem.length]).toEqual([['regulamin'], 0])
    // izolacja: akceptacje firmy A nie liczą się firmie B
    const b0 = await stanAkceptacji(b, nowe, new Date('2026-12-10T12:00:00Z'))
    expect([b0.blokujace.length, b0.przedTerminem.length]).toEqual([2, 0])
  })

  it('nowa wersja dokumentu = ponowna akceptacja tylko tego dokumentu', async () => {
    await zaakceptujDokumenty(a, DOK, { ...osoba, wersje: wersje('2026-11', '2026-11') })
    const nowe = [{ ...DOK[0]!, wersja: '2027-01' }, DOK[1]!]
    expect((await doAkceptacji(a, nowe)).map((d) => d.rodzaj)).toEqual(['regulamin'])
    expect(await zaakceptujDokumenty(a, nowe, { ...osoba, wersje: wersje('2027-01', '2026-11') })).toEqual({ ok: true, zapisane: 1 })
    // historia firmy wymienia tylko faktycznie dopisany dokument
    const wpis = await sys.auditLog.findFirstOrThrow({ where: { organizationId: ORG_A, entity: 'DocumentAcceptance' }, orderBy: { createdAt: 'desc' } })
    expect(wpis.after).toEqual({ dokumenty: [{ dokument: 'regulamin', wersja: '2027-01' }] })
    expect(await doAkceptacji(a, nowe)).toEqual([])
    const hist = await historiaAkceptacji(a, { aktywne: true, dokumenty: nowe })
    expect(hist.every((h) => h.kto.startsWith(h.imie) && !h.imie.includes('@'))).toBe(true)
    expect(hist.map((h) => [h.rodzaj, h.wersja, h.biezaca])).toEqual(expect.arrayContaining([['regulamin', '2027-01', true], ['regulamin', '2026-11', false]]))
  })

  it('wyłącznik: bez pełnej konfiguracji albo poza hostingiem akceptacja nieaktywna', () => {
    const pelne = {
      APP_MODE: 'hosted',
      DOKUMENTY_AKCEPTACJA: '1',
      DOKUMENT_REGULAMIN_WERSJA: '2026-11',
      DOKUMENT_REGULAMIN_URL: 'https://kompletor.example.test/r',
      DOKUMENT_UMOWA_POWIERZENIA_WERSJA: '2026-11',
      DOKUMENT_UMOWA_POWIERZENIA_URL: 'https://kompletor.example.test/u',
    }
    expect(dokumentyZEnv(pelne).aktywne).toBe(true)
    expect(dokumentyZEnv({ ...pelne, APP_MODE: 'self-host' })).toEqual({ aktywne: false, powod: null })
    expect(dokumentyZEnv({ ...pelne, DOKUMENTY_AKCEPTACJA: '' })).toEqual({ aktywne: false, powod: null })
    expect(dokumentyZEnv({ ...pelne, DOKUMENT_REGULAMIN_URL: 'javascript:alert(1)' })).toMatchObject({ aktywne: false, powod: expect.stringMatching(/REGULAMIN_URL/) })
    expect(dokumentyZEnv({ ...pelne, DOKUMENT_UMOWA_POWIERZENIA_WERSJA: '1 2' })).toMatchObject({ aktywne: false, powod: expect.stringMatching(/WERSJA/) })
  })
})

describe('ekran Rozliczenia i baner', () => {
  it('dane tylko własnej firmy: pakiet, limity i zużycie miesiąca; firma bez konta hostingu bez pakietu', async () => {
    const pa = await product(a, 'TEST-A', 10)
    const pb = await product(b, 'TEST-B', 10)
    const now = new Date()
    await ingestOrder(a, order([{ productId: pa, qty: 1 }]), { now })
    await ingestOrder(a, order([{ productId: pa, qty: 1 }]), { now })
    await ingestOrder(b, order([{ productId: pb, qty: 1 }]), { now })
    await hosting.PUT(req('/firmy/test-a/hosting', { method: 'PUT', body: { stan: 'active', pakiet: 'Start', limity: { zamowieniaNaMiesiac: 1, uzytkownicy: 5 } } }), P({ firma: 'test-a' }))
    const wa = await widokRozliczen(a, now)
    expect(wa.konto).toMatchObject({ stan: 'active', pakiet: 'Start' })
    expect(wa.zuzycie.find((z) => z.klucz === 'zamowienia')).toMatchObject({ wartosc: 2, limit: 1, ponad: true })
    expect(wa.zuzycie.find((z) => z.klucz === 'uzytkownicy')).toMatchObject({ limit: 5, ponad: false })
    const wb = await widokRozliczen(b, now)
    expect(wb.konto).toBeNull()
    expect(wb.zuzycie.find((z) => z.klucz === 'zamowienia')).toMatchObject({ wartosc: 1, limit: null, ponad: false })
  })

  it('liczniki banera z pamięci przez minutę, po minucie i po wyczyszczeniu liczone od nowa', async () => {
    const pa = await product(a, 'TEST-A', 10)
    const now = new Date()
    await hosting.PUT(req('/firmy/test-a/hosting', { method: 'PUT', body: { stan: 'active', limity: { zamowieniaNaMiesiac: 1 } } }), P({ firma: 'test-a' }))
    await ingestOrder(a, order([{ productId: pa, qty: 1 }]), { now })
    expect(await banerPanelu(a, 'active', now)).toBeNull()
    await ingestOrder(a, order([{ productId: pa, qty: 1 }]), { now })
    expect(await banerPanelu(a, 'active', new Date(now.getTime() + 1_000))).toBeNull()
    expect(await banerPanelu(a, 'active', new Date(now.getTime() + 61_000))).toMatchObject({ tytul: 'Przekroczony limit pakietu' })
    wyczyscLicznikiBanera()
    expect(await banerPanelu(a, 'active', now)).toMatchObject({ tytul: 'Przekroczony limit pakietu' })
    // pamięć osobno dla każdej firmy
    expect(await banerPanelu(b, 'active', now)).toBeNull()
  })
})
