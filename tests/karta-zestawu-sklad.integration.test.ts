// Karta produktu zestawu (strona `app/(panel)/produkty/[id]/page.tsx`, zalogowany właściciel) a rodzaj „Z szablonu”:
//  1. zestaw bez własnego składu, którego wszystkie składniki mają skład = formularz „Wygeneruj i przypnij”;
//  2. jeden składnik bez składu = brak formularza, w zamian informacja z SKU tego składnika;
//  3. zestaw z własnym składem = formularz niezależnie od składników.
// Render całej strony (dane z bazy), potem sekcja „Pliki do druku” do HTML. Dane wyłącznie fikcyjne (adresy .test).
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createElement, isValidElement, type ReactElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { createUser, grantMembership, login } from '@/lib/auth/sesje'
import { ORG_A, testDb, testSystemDb, truncateAll } from './db'
import { testAppDbUrl, testDbUrl } from './global-setup'
import { bundle, product, seedBase } from './rdzen-fixtures'

let ciasteczko: string | undefined
vi.mock('server-only', () => ({}))
vi.mock('next/headers', () => ({
  cookies: async () => ({ get: (_n: string) => (ciasteczko ? { value: ciasteczko } : undefined) }),
  headers: async () => new Headers({ host: 'kompletor.example.test' }),
}))
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }))
// sekcja „Pliki do druku” to komponent kliencki z useRouter; poza drzewem App Routera podstawiamy atrapę
vi.mock('next/navigation', async (orig) => ({ ...(await orig<object>()), useRouter: () => ({ push: () => {}, refresh: () => {} }) }))
process.env.DATABASE_URL = testDbUrl()
process.env.APP_DATABASE_URL = testAppDbUrl()

const { default: KartaProduktu } = await import('@/app/(panel)/produkty/[id]/page')
const { PlikiDruku } = await import('@/app/(panel)/produkty/[id]/pliki-druku')
const { zapiszRodzaje } = await import('@/lib/produkty/pliki-druku')

const sys = testSystemDb()
const a = testDb()
const HASLO = ['haslo', 'testowe', 'zestawu', '7'].join('-')
const EMAIL = 'wlasciciel@firma-a.test'

beforeEach(async () => {
  await truncateAll()
  await seedBase(a)
  await createUser(sys, { email: EMAIL, name: 'Właściciel Testowy', password: HASLO })
  await grantMembership(sys, { email: EMAIL, organizationId: ORG_A, role: 'WLASCICIEL', permissions: [] })
  const r = await login(sys, EMAIL, HASLO)
  if (!r.ok) throw new Error(`logowanie: ${r.reason}`)
  ciasteczko = r.token
  await zapiszRodzaje(a, [{ id: null, name: 'Etykieta zestawu', defaultCopies: 1, role: null, widthMm: 76, heightMm: 51, source: 'SZABLON', templateLook: 'KOLOROWY' }], 'u')
})
afterAll(async () => {
  await a.$disconnect()
})

/** Pierwszy element `PlikiDruku` w drzewie strony (propsy z danymi z bazy). */
function znajdzPlikiDruku(n: unknown, seen = new Set<unknown>()): ReactElement<Record<string, unknown>> | null {
  if (!n || typeof n !== 'object' || seen.has(n)) return null
  seen.add(n)
  if (Array.isArray(n)) {
    for (const x of n) {
      const r = znajdzPlikiDruku(x, seen)
      if (r) return r
    }
    return null
  }
  if (isValidElement(n)) {
    if (n.type === PlikiDruku) return n as ReactElement<Record<string, unknown>>
    return znajdzPlikiDruku(n.props, seen)
  }
  for (const v of Object.values(n as Record<string, unknown>)) {
    const r = znajdzPlikiDruku(v, seen)
    if (r) return r
  }
  return null
}

async function sekcjaPlikow(id: string) {
  const strona = await KartaProduktu({ params: Promise.resolve({ id }), searchParams: Promise.resolve({}) })
  const el = znajdzPlikiDruku(strona)
  if (!el) throw new Error('brak sekcji „Pliki do druku” na karcie')
  return { props: el.props, html: renderToStaticMarkup(createElement(PlikiDruku as never, el.props)) }
}

async function skladnik(sku: string, sklad: string | null) {
  const id = await product(a, sku, 5)
  await a.product.update({ where: { id }, data: { labelText: sklad } })
  return id
}

describe('karta zestawu: generowanie z szablonu ze składu składników', () => {
  it('wszystkie składniki mają skład: formularz „Wygeneruj i przypnij”, bez informacji o brakach', async () => {
    const z = await bundle(a, 'ZK-ZESTAW-1', [
      { id: await skladnik('ZK-B-1', 'Skład: składnik A, składnik B'), qty: 1 },
      { id: await skladnik('ZK-B-2', 'Skład: składnik C'), qty: 1 },
    ])
    const { props, html } = await sekcjaPlikow(z)
    expect(props.maSklad).toBe(true)
    expect(props.zestawBezSkladu).toEqual([])
    expect(html).toContain('Wygeneruj i przypnij')
    expect(html).not.toContain('data-brak-skladu')
  })

  it('składnik bez składu: brak formularza, informacja z SKU składnika bez składu', async () => {
    const z = await bundle(a, 'ZK-ZESTAW-2', [
      { id: await skladnik('ZK-B-3', 'Skład: składnik D'), qty: 1 },
      { id: await skladnik('ZK-B-4', null), qty: 1 },
      { id: await skladnik('ZK-B-5', 'Skład:'), qty: 1 },
    ])
    const { props, html } = await sekcjaPlikow(z)
    expect(props.maSklad).toBe(false)
    expect(props.zestawBezSkladu).toEqual(expect.arrayContaining(['ZK-B-4', 'ZK-B-5']))
    expect(props.zestawBezSkladu).not.toContain('ZK-B-3')
    expect(html).not.toContain('Wygeneruj i przypnij')
    expect(html).toContain('bierze skład ze składników, a bez składu są:')
    expect(html).toMatch(/ZK-B-4/)
    expect(html).toMatch(/ZK-B-5/)
  })

  it('zestaw z własnym składem: formularz, nawet gdy składnik nie ma składu', async () => {
    const z = await bundle(a, 'ZK-ZESTAW-3', [{ id: await skladnik('ZK-B-6', null), qty: 1 }])
    await a.product.update({ where: { id: z }, data: { labelText: 'Skład: własny skład zestawu' } })
    const { props, html } = await sekcjaPlikow(z)
    expect(props.maSklad).toBe(true)
    expect(props.zestawBezSkladu).toBeNull()
    expect(html).toContain('Wygeneruj i przypnij')
  })
})
