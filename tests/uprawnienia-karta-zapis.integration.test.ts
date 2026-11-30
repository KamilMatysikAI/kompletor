// Dane za uprawnieniem na ekranach panelu:
//  1. karta produktu: cena zakupu i jej zmiany w historii trafiają do danych strony tylko przy `produkty.dodawanie`
//     albo `raporty.sprzedaz`; osoba z rolą Magazyn nie dostaje wartości ani w polach, ani w danych komponentów;
//  2. „Wypchnij teraz”, „Wyślij stany ponownie” i przejście na wersję z zapisem wymagają `kanaly.tryb` obok
//     `ustawienia` (akcja = 404), a ekran konta bez `kanaly.tryb` nie pokazuje tych przycisków;
//  3. nowy token stanowiska druku tylko z `ustawienia` i `pakowanie.stanowisko`; przycisk bez uprawnienia wyłączony.
// Dane wyłącznie fikcyjne (adresy .test), bez sieci.
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createElement, isValidElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { createUser, grantMembership, login } from '@/lib/auth/sesje'
import { ORG_A, testDb, testSystemDb, truncateAll } from './db'
import { testAppDbUrl, testDbUrl } from './global-setup'
import { ACC, product, seedBase } from './rdzen-fixtures'

let ciasteczko: string | undefined
vi.mock('server-only', () => ({}))
vi.mock('next/headers', () => ({
  cookies: async () => ({ get: (_n: string) => (ciasteczko ? { value: ciasteczko } : undefined) }),
  headers: async () => new Headers({ host: 'kompletor.example.test' }),
}))
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }))
process.env.DATABASE_URL = testDbUrl()
process.env.APP_DATABASE_URL = testAppDbUrl()

const { default: KartaProduktu } = await import('@/app/(panel)/produkty/[id]/page')
const { edytujProdukt } = await import('@/lib/produkty/karta')
const { wypchnijTerazKonto, wyslijStanyPonownieKonto, przelaczNaZapis } = await import('@/app/(panel)/ustawienia/kanaly/[konto]/zapis-akcje')
const { ZapisDoSklepu } = await import('@/app/(panel)/ustawienia/kanaly/[konto]/zapis')
const { ekranZapisu } = await import('@/lib/kanaly/zapis-host')
const { defaultRegistry } = await import('@/lib/adaptery/domyslne')
const { utworzToken } = await import('@/app/(panel)/ustawienia/druk/akcje')
const { TokenStanowiska } = await import('@/app/(panel)/ustawienia/druk/formularz')
const { STAN_TOKENU } = await import('@/app/(panel)/ustawienia/druk/stan-formularzy')
const { dodajStanowisko } = await import('@/lib/druk/stanowiska')

const sys = testSystemDb()
const a = testDb()
const HASLO = ['haslo', 'testowe', 'karty', '9'].join('-')
const OSOBY = [
  { email: 'wlasciciel@firma-a.test', name: 'Właściciel Testowy', role: 'WLASCICIEL', permissions: [] },
  { email: 'magazyn@firma-a.test', name: 'Magazyn Testowy', role: 'MAGAZYN', permissions: ['ustawienia'] },
  { email: 'biuro@firma-a.test', name: 'Biuro Testowe', role: 'BIURO', permissions: ['ustawienia'] },
] as const

beforeEach(async () => {
  await truncateAll()
  await seedBase(a)
  for (const o of OSOBY) {
    await createUser(sys, { email: o.email, name: o.name, password: HASLO })
    await grantMembership(sys, { email: o.email, organizationId: ORG_A, role: o.role, permissions: [...o.permissions] })
  }
  ciasteczko = undefined
})
afterAll(async () => {
  await a.$disconnect()
})

async function jako(email: string): Promise<string> {
  const r = await login(sys, email, HASLO)
  if (!r.ok) throw new Error(`logowanie ${email}: ${r.reason}`)
  ciasteczko = r.token
  return (await sys.user.findUniqueOrThrow({ where: { email } })).id
}

/** Wszystkie teksty i liczby z drzewa elementów strony (propsy komponentów klienckich też), bez renderowania. */
function wartosciDrzewa(n: unknown, out: string[] = [], seen = new Set<unknown>()): string[] {
  if (n === null || n === undefined || typeof n === 'boolean' || typeof n === 'function' || typeof n === 'symbol') return out
  if (typeof n === 'string' || typeof n === 'number' || typeof n === 'bigint') {
    out.push(String(n))
    return out
  }
  if (typeof n !== 'object' || seen.has(n)) return out
  seen.add(n)
  if (n instanceof Date) return out
  if (typeof (n as { toFixed?: unknown }).toFixed === 'function' && typeof (n as { toString: () => string }).toString === 'function') {
    out.push((n as { toString: () => string }).toString()) // Decimal
    return out
  }
  if (Array.isArray(n)) {
    for (const x of n) wartosciDrzewa(x, out, seen)
    return out
  }
  if (isValidElement(n)) return wartosciDrzewa(n.props, out, seen)
  for (const v of Object.values(n as Record<string, unknown>)) wartosciDrzewa(v, out, seen)
  return out
}

const CENA = /12[.,]3456|17[.,]8912/

describe('karta produktu: cena zakupu', () => {
  it('Magazyn nie dostaje ceny zakupu ani jej zmian; właściciel widzi obie', async () => {
    const id = await product(a, 'KARTA-1', 4)
    await a.product.update({ where: { id }, data: { purchasePriceNet: '12.3456' } })
    const szef = await jako('wlasciciel@firma-a.test')
    expect(await edytujProdukt(a, id, { cenaZakupu: '17,8912' }, szef)).toMatchObject({ ok: true })
    const strona = async () => wartosciDrzewa(await KartaProduktu({ params: Promise.resolve({ id }), searchParams: Promise.resolve({}) })).join('\n')
    // kontrola: właściciel widzi cenę w polu i w historii
    const uSzefa = await strona()
    expect(uSzefa).toMatch(/17[.,]8912/)
    expect(uSzefa).toContain('cena zakupu netto')
    await jako('magazyn@firma-a.test')
    const uMagazynu = await strona()
    expect(uMagazynu).toContain('Towar testowy KARTA-1')
    expect(uMagazynu).not.toMatch(CENA)
    expect(uMagazynu).not.toContain('cena zakupu netto')
  })
})

describe('zapis do sklepu: kanaly.tryb', () => {
  const kod = `${ACC.WOO_SD.channel}.${ACC.WOO_SD.channelAccountId}`
  const form = () => {
    const f = new FormData()
    f.set('konto', kod)
    return f
  }
  it('Biuro z `ustawienia` bez `kanaly.tryb`: akcje wysyłające do sklepu = 404, bez zapisu w historii', async () => {
    await jako('biuro@firma-a.test')
    const nie404 = { digest: expect.stringMatching(/NEXT_HTTP_ERROR_FALLBACK;404/) }
    await expect(wypchnijTerazKonto(form())).rejects.toMatchObject(nie404)
    await expect(wyslijStanyPonownieKonto(form())).rejects.toMatchObject(nie404)
    await expect(przelaczNaZapis(form())).rejects.toMatchObject(nie404)
    expect(await a.auditLog.count({ where: { entity: 'ChannelConfig' } })).toBe(0)
  })
  it('ekran konta bez `kanaly.tryb` nie pokazuje przycisków wysyłki', async () => {
    const now = new Date('2026-11-20T10:00:00Z')
    const odczyt = (await ekranZapisu(a, defaultRegistry(), ACC.WOO_SD as never, now))!
    expect(odczyt.manifest).toBeTruthy()
    // konto w wersji z zapisem (domyślny adapter testowego konta tylko czyta)
    const e = { ...odczyt, manifest: { ...odczyt.manifest!, readOnly: false } }
    const html = (u: boolean) => renderToStaticMarkup(createElement(ZapisDoSklepu, { kod, e, now, aktywne: true, warunki: [], uprawnienie: u }))
    const z = html(true)
    expect(z).toContain('Wypchnij teraz</button>')
    expect(z).toContain('Wyślij stany ponownie')
    const bez = html(false)
    expect(bez).not.toContain('Wypchnij teraz</button>')
    expect(bez).not.toMatch(/<button[^>]*>Wyślij stany ponownie/)
    expect(bez).toContain('wymagają uprawnienia do zmiany trybu kanału')
  })
})

describe('token stanowiska druku', () => {
  it('nowy token tylko z `pakowanie.stanowisko`; Biuro z `ustawienia` dostaje komunikat, token nie powstaje', async () => {
    const szef = await jako('wlasciciel@firma-a.test')
    const id = await dodajStanowisko(a, { code: 'mag-1', name: 'Magazyn 1' }, szef)
    const f = new FormData()
    f.set('id', id)
    await jako('biuro@firma-a.test')
    const odmowa = await utworzToken(STAN_TOKENU, f)
    expect(odmowa.utworzony).toBeNull()
    expect(odmowa.error).toMatch(/Stanowisko pakowania/)
    expect((await a.printStation.findUniqueOrThrow({ where: { id } })).tokenHash).toBeNull()
    // Magazyn z `ustawienia` pakuje, więc token założy
    await jako('magazyn@firma-a.test')
    const ok = await utworzToken(STAN_TOKENU, f)
    expect(ok.error).toBeNull()
    expect(ok.utworzony?.token).toBeTruthy()
  })
  it('przycisk bez uprawnienia wyłączony z powodem', () => {
    const html = (m: boolean) => renderToStaticMarkup(createElement(TokenStanowiska, { id: 's1', nazwa: 'Magazyn 1', maToken: false, utworzono: null, pobranieUrl: null, mozeTworzyc: m }))
    expect(html(false)).toContain('data-powod="Token stanowiska zakłada osoba z uprawnieniem')
    expect(html(true)).not.toContain('data-powod="Token stanowiska')
  })
})
