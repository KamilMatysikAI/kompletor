// Klucz API nie daje więcej niż uprawnienia osoby, która go zakłada (ta sama zasada co przy nadawaniu uprawnień ludziom).
//  1. osoba z rolą Magazyn i dołożonym `ustawienia` nie założy klucza raporty:odczyt, mcp:odczyt ani zamowienia:zapis
//     (w panelu nie ma raportu sprzedaży ani dodawania zamówień); założy stany:odczyt; odebrane uprawnienie też liczy się;
//  2. akcje panelu (Klucze API, Agenci AI) zwracają czytelny komunikat, formularz pokazuje zakresy poza uprawnieniami
//     jako wyłączone, a formularz agenta jest zablokowany z wyjaśnieniem;
//  3. istniejące klucze działają dalej, gdy twórca stracił uprawnienia albo dostęp do firmy; lista pokazuje, kto
//     utworzył klucz, i oznacza osoby bez dostępu; licznik aktywnych kluczy osoby (ekran Użytkownicy);
//  4. stanowisko druku pokazuje, kto utworzył obecny token.
// Dane wyłącznie fikcyjne (adresy .test i .invalid), bez sieci.
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'
import { renderToStaticMarkup } from 'react-dom/server'
import type { ReactElement } from 'react'
import { createUser, grantMembership, login } from '@/lib/auth/sesje'
import type { ApiKeyFormState } from '@/lib/api/zarzadzanie'
import { ORG_A, testDb, testSystemDb, truncateAll } from './db'
import { testAppDbUrl, testDbUrl } from './global-setup'
import { tworcaKlucza } from './klucze-tworca'
import { seedBase } from './rdzen-fixtures'

let ciasteczko: string | undefined
vi.mock('server-only', () => ({}))
vi.mock('next/headers', () => ({
  cookies: async () => ({ get: (_n: string) => (ciasteczko ? { value: ciasteczko } : undefined) }),
  headers: async () => new Headers(),
}))
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }))
process.env.DATABASE_URL = testDbUrl()
process.env.APP_DATABASE_URL = testAppDbUrl()

const { createApiKey, listApiKeys, aktywneKluczeOsob } = await import('@/lib/api/zarzadzanie')
const { uprawnieniaOsoby } = await import('@/lib/klienci/odczyt')
const { resetApiLimiters } = await import('@/lib/api/klucze')
const { utworzKlucz } = await import('@/app/(panel)/ustawienia/klucze-api/akcje')
const { utworzKluczAgenta } = await import('@/app/(panel)/ustawienia/agenci-ai/akcje')
const { default: KluczeApi } = await import('@/app/(panel)/ustawienia/klucze-api/page')
const { default: AgenciAi } = await import('@/app/(panel)/ustawienia/agenci-ai/page')
const { setMemberActive } = await import('@/lib/panel/uzytkownicy')
const { dodajStanowisko, nowyToken, stanowiskaUstawien } = await import('@/lib/druk/stanowiska')
const stany = await import('@/app/api/v1/stany/route')

const sys = testSystemDb()
const a = testDb()
const HASLO = ['haslo', 'testowe', 'kluczy', '7'].join('-')
const START: ApiKeyFormState = { error: null, created: null }
const IP = '198.51.100.21'

const OSOBY = [
  { email: 'wlasciciel@firma-a.test', name: 'Właściciel Testowy', role: 'WLASCICIEL', permissions: [], denied: [] },
  { email: 'magazyn@firma-a.test', name: 'Magazyn Testowy', role: 'MAGAZYN', permissions: ['ustawienia'], denied: [] },
  { email: 'biuro@firma-a.test', name: 'Biuro Testowe', role: 'BIURO', permissions: ['ustawienia'], denied: [] },
  { email: 'biuro-bez-raportow@firma-a.test', name: 'Biuro Bez Raportów', role: 'BIURO', permissions: ['ustawienia'], denied: ['raporty.sprzedaz'] },
] as const

beforeEach(async () => {
  await truncateAll()
  await seedBase(a)
  resetApiLimiters()
  for (const o of OSOBY) {
    await createUser(sys, { email: o.email, name: o.name, password: HASLO })
    await grantMembership(sys, { email: o.email, organizationId: ORG_A, role: o.role, permissions: [...o.permissions], deniedPermissions: [...o.denied] })
  }
  ciasteczko = undefined
})
afterAll(async () => {
  await a.$disconnect()
})

const idOsoby = async (email: string) => (await sys.user.findUniqueOrThrow({ where: { email } })).id
async function jako(email: string): Promise<string> {
  const r = await login(sys, email, HASLO)
  if (!r.ok) throw new Error(`logowanie ${email}: ${r.reason}`)
  ciasteczko = r.token
  return idOsoby(email)
}
const form = (nazwa: string, zakresy: string[]) => {
  const f = new FormData()
  f.set('nazwa', nazwa)
  for (const z of zakresy) f.append('zakres', z)
  return f
}
const html = async (el: Promise<ReactElement>) => renderToStaticMarkup(await el)
const getStany = (token: string) => stany.GET(new NextRequest('http://localhost:3100/api/v1/stany?sku=BRAK-1', { headers: { authorization: `Bearer ${token}`, 'x-forwarded-for': IP } }))

describe('zakres klucza a uprawnienia twórcy', () => {
  it('Magazyn z `ustawienia`: bez raportu sprzedaży i dodawania zamówień w panelu = bez kluczy z tymi danymi', async () => {
    const mag = await idOsoby('magazyn@firma-a.test')
    const p = await uprawnieniaOsoby(a, mag)
    expect(p.has('ustawienia')).toBe(true)
    expect(p.has('raporty.sprzedaz')).toBe(false)
    expect(p.has('zamowienia.dodawanie')).toBe(false)
    await expect(createApiKey(a, { name: 'raport', scopes: ['raporty:odczyt'] }, mag)).rejects.toThrow(/raporty:odczyt nie możesz założyć.*„Raporty sprzedaży i marża”/)
    await expect(createApiKey(a, { name: 'agent', scopes: ['mcp:odczyt'] }, mag)).rejects.toThrow(/mcp:odczyt nie możesz założyć.*„Raporty sprzedaży i marża”/)
    await expect(createApiKey(a, { name: 'hurt', scopes: ['zamowienia:zapis'] }, mag)).rejects.toThrow(/zamowienia:zapis nie możesz założyć.*„Dodawanie zamówień ręcznych”/)
    // jeden zakres poza uprawnieniami blokuje cały klucz
    await expect(createApiKey(a, { name: 'mieszany', scopes: ['stany:odczyt', 'raporty:odczyt'] }, mag)).rejects.toThrow(/raporty:odczyt/)
    expect(await a.apiKey.count()).toBe(0)
    // to, co Magazyn widzi w panelu, wolno
    const k = await createApiKey(a, { name: 'sklep hurtowy', scopes: ['stany:odczyt', 'produkty:odczyt', 'zamowienia:odczyt'] }, mag)
    expect((await getStany(k.token)).status).toBe(200)
  })

  it('Biuro z `ustawienia` zakłada raporty i zapis zamówień; z odebranym raportem sprzedaży już nie', async () => {
    const biuro = await idOsoby('biuro@firma-a.test')
    await expect(createApiKey(a, { name: 'raport', scopes: ['raporty:odczyt', 'zamowienia:zapis', 'mcp:odczyt'] }, biuro)).resolves.toBeTruthy()
    const bez = await idOsoby('biuro-bez-raportow@firma-a.test')
    await expect(createApiKey(a, { name: 'raport', scopes: ['raporty:odczyt'] }, bez)).rejects.toThrow(/Raporty sprzedaży/)
    await expect(createApiKey(a, { name: 'hurt', scopes: ['zamowienia:zapis'] }, bez)).resolves.toBeTruthy()
  })

  it('akcja panelu: czytelny komunikat; formularz pokazuje zakresy poza uprawnieniami jako wyłączone', async () => {
    await jako('magazyn@firma-a.test')
    const s = await utworzKlucz(START, form('Raport', ['raporty:odczyt']))
    expect(s.created).toBeNull()
    expect(s.error).toMatch(/klucz nie może dawać więcej niż Twoje uprawnienia/)
    const ag = await utworzKluczAgenta(START, form('Agent', ['mcp:odczyt']))
    expect(ag.created).toBeNull()
    expect(ag.error).toMatch(/mcp:odczyt nie możesz założyć/)
    expect(await a.apiKey.count()).toBe(0)
    const ekran = await html(KluczeApi())
    const pole = (z: string) => ekran.match(new RegExp(`<input[^>]*value="${z}"[^>]*>`))?.[0] ?? ''
    for (const z of ['raporty:odczyt', 'mcp:odczyt', 'zamowienia:zapis', 'obsluga:odczyt']) expect(pole(z), z).toContain('disabled=""')
    expect(pole('stany:odczyt')).toMatch(/^<input/)
    expect(pole('stany:odczyt')).not.toContain('disabled')
    expect(ekran).toContain('data-brak-zakresu="raporty:odczyt"')
    const agenci = await html(AgenciAi())
    expect(agenci).toContain('id="agent-brak"')
    expect(agenci).toMatch(/<button[^>]*disabled=""[^>]*>Utwórz klucz agenta/)
    // właściciel: nic wyłączonego, formularz agenta czynny
    await jako('wlasciciel@firma-a.test')
    expect(await html(KluczeApi())).not.toContain('data-brak-zakresu')
    expect(await html(AgenciAi())).not.toContain('id="agent-brak"')
  })

  it('istniejący klucz działa dalej po utracie uprawnień i dostępu twórcy; lista pokazuje twórcę i oznaczenie', async () => {
    const szefId = await jako('wlasciciel@firma-a.test')
    const biuro = await idOsoby('biuro@firma-a.test')
    const k = await createApiKey(a, { name: 'Raport dla biura', scopes: ['raporty:odczyt', 'stany:odczyt'] }, biuro)
    await createApiKey(a, { name: 'Sklep hurtowy', scopes: ['stany:odczyt'] }, szefId)
    await createApiKey(a, { name: 'Agent biura', scopes: ['mcp:odczyt'] }, biuro)
    const stary = await createApiKey(a, { name: 'Odwołany', scopes: ['stany:odczyt'] }, biuro)
    await a.apiKey.update({ where: { id: stary.id }, data: { revokedAt: new Date() } })
    expect(await aktywneKluczeOsob(a)).toEqual(
      new Map([
        [biuro, 2],
        [szefId, 1],
      ]),
    )
    // odebrany raport sprzedaży: klucz bez zmian
    await sys.membership.update({ where: { organizationId_userId: { organizationId: ORG_A, userId: biuro } }, data: { deniedPermissions: ['raporty.sprzedaz'] } })
    expect((await getStany(k.token)).status).toBe(200)
    expect((await a.apiKey.findUniqueOrThrow({ where: { id: k.id } })).scopes).toEqual(['stany:odczyt', 'raporty:odczyt'])
    // wyłączony dostęp do firmy: klucz działa, lista oznacza osobę
    expect(await setMemberActive({ userId: szefId, organizationId: ORG_A }, biuro, false)).toEqual({ ok: true })
    expect((await getStany(k.token)).status).toBe(200)
    const lista = await listApiKeys(a)
    const wg = new Map(lista.map((x) => [x.name, x.tworca]))
    expect(wg.get('Raport dla biura')).toEqual({ id: biuro, nazwa: 'Biuro Testowe', wylaczony: true })
    expect(wg.get('Sklep hurtowy')).toEqual({ id: szefId, nazwa: 'Właściciel Testowy', wylaczony: false })
    const ekran = await html(KluczeApi())
    expect(ekran).toContain('Utworzył')
    expect(ekran).toContain('Biuro Testowe')
    // oznaczenie tylko przy aktywnym kluczu osoby bez dostępu (odwołany klucz tej osoby go nie dostaje)
    expect(ekran.split('osoba bez dostępu').length - 1).toBe(2)
    // klucz z autorem spoza listy firmy
    await createApiKey(a, { name: 'Inny', scopes: ['stany:odczyt'] }, await tworcaKlucza(a))
    await sys.apiKey.updateMany({ where: { name: 'Inny' }, data: { createdBy: 'cli:instalacja' } })
    expect((await listApiKeys(a)).find((x) => x.name === 'Inny')!.tworca).toEqual({ id: 'cli:instalacja', nazwa: null, wylaczony: true })
    const agenci = await html(AgenciAi())
    expect(agenci).toContain('Utworzył')
    expect(agenci.split('osoba bez dostępu').length - 1).toBe(1)
  })

  it('stanowisko druku: kto utworzył obecny token', async () => {
    const szef = await idOsoby('wlasciciel@firma-a.test')
    const biuro = await idOsoby('biuro@firma-a.test')
    const id = await dodajStanowisko(a, { code: 'mag-1', name: 'Magazyn 1' }, szef)
    expect((await stanowiskaUstawien(a))[0]!.tokenAutorId).toBeNull()
    await nowyToken(a, id, 'https://kompletor.example.invalid', szef, new Date('2026-11-20T10:00:00Z'))
    await nowyToken(a, id, 'https://kompletor.example.invalid', biuro, new Date('2026-11-21T10:00:00Z'))
    expect((await stanowiskaUstawien(a))[0]!.tokenAutorId).toBe(biuro)
  })
})
