// Lista produktów: zaznaczanie i pasek akcji według uprawnień. Osoba z samym `pakowanie.stanowisko` widzi zaznaczanie
// i tylko „Drukuj pliki” (gdy firma ma aktywny rodzaj pliku); osoba z `produkty.dodawanie` dotychczasowe akcje; znacznik
// „pliki do druku” w wierszu produktu z plikiem. Sesja z atrapy kontekstu panelu, dane fikcyjne.
import type { PrismaClient } from '@prisma/client'
import { isValidElement, type ReactNode } from 'react'
import { PDFDocument } from 'pdf-lib'
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { ORG_A, testDb, truncateAll } from './db'

const sesja: { db: PrismaClient | null; uprawnienia: Set<string> } = { db: null, uprawnienia: new Set() }

vi.mock('server-only', () => ({}))
vi.mock('next/headers', () => ({ cookies: async () => ({ get: () => undefined, set: () => {} }), headers: async () => new Headers() }))
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }))
vi.mock('next/navigation', () => ({
  redirect: (url: string) => {
    throw new Error(`PRZEKIEROWANIE ${url}`)
  },
  useRouter: () => ({ push: () => {}, refresh: () => {} }),
  usePathname: () => '/produkty',
  useSearchParams: () => new URLSearchParams(),
}))
const kontekst = () => ({ db: sesja.db, permissions: sesja.uprawnienia, user: { id: 'osoba-testowa' }, organization: { organizationId: ORG_A } })
vi.mock('@/lib/panel/kontekst', () => ({
  requireSession: async () => kontekst(),
  requirePermission: async () => kontekst(),
}))

const { default: Produkty } = await import('@/app/(panel)/produkty/page')
const { dodajPlik, listaRodzajow, zapiszRodzaje } = await import('@/lib/produkty/pliki-druku')
const { PasekAkcjiMasowych } = await import('@/app/ui')
const { DrukujPliki } = await import('@/app/(panel)/produkty/_lista/drukuj-pliki')
const { PrzygotujOferty } = await import('@/app/(panel)/produkty/_lista/przygotuj-oferty')
const { ZmienAktywnosc } = await import('@/app/(panel)/produkty/_lista/zmien-aktywnosc')
const { EtykietyZSzablonu } = await import('@/app/(panel)/produkty/_lista/etykiety-z-szablonu')

const a = testDb()
const PT = 72 / 25.4

afterAll(async () => {
  await a.$disconnect()
})
beforeEach(async () => {
  await truncateAll()
  vi.stubEnv('MAGAZYN_PLIKOW', 'baza')
  sesja.db = a
})

type PropsDruku = {
  produkty: unknown[]
  rodzaje: { id: string; nazwa: string; zSzablonu?: boolean }[]
  pliki: Record<string, string[]>
  daty?: Record<string, Record<string, string>>
  nieaktualne?: Record<string, string[]>
  mozeGenerowac?: boolean
}

async function strona(): Promise<{ html: string; akcje: string[]; druk: PropsDruku | null }> {
  const { renderToStaticMarkup } = await import('react-dom/server')
  const el = await Produkty({ searchParams: Promise.resolve({}) })
  // pasek akcji renderuje się dopiero po zaznaczeniu, więc przyciski czytamy z drzewa elementów strony
  const nazwy = new Map<unknown, string>([[PrzygotujOferty, 'oferty'], [ZmienAktywnosc, 'aktywnosc'], [EtykietyZSzablonu, 'szablon'], [DrukujPliki, 'druk']])
  const akcje: string[] = []
  let druk: PropsDruku | null = null
  const idz = (n: ReactNode, wPasku: boolean): void => {
    if (Array.isArray(n)) return n.forEach((x) => idz(x, wPasku))
    if (!isValidElement(n)) return
    const props = n.props as { children?: ReactNode }
    if (wPasku && nazwy.has(n.type)) akcje.push(nazwy.get(n.type)!)
    if (n.type === DrukujPliki) druk = n.props as never
    idz(props.children, wPasku || n.type === PasekAkcjiMasowych)
  }
  idz(el, false)
  return { html: renderToStaticMarkup(el), akcje, druk }
}

async function dane(zRodzajem = true) {
  const p1 = await a.product.create({ data: { sku: 'LISTA-1', kind: 'STOCKED', unit: 'SZT', nameAccounting: 'Produkt 1', title: 'Produkt 1' } })
  await a.product.create({ data: { sku: 'LISTA-2', kind: 'STOCKED', unit: 'SZT', nameAccounting: 'Produkt 2', title: 'Produkt 2' } })
  if (!zRodzajem) return
  await zapiszRodzaje(a, [{ id: null, name: 'Etykieta przednia', defaultCopies: 2, role: null, widthMm: null, heightMm: null }], 'osoba-testowa')
  const [przednia] = await listaRodzajow(a)
  const doc = await PDFDocument.create()
  doc.addPage([100 * PT, 150 * PT])
  const r = await dodajPlik(a, { productId: p1.id, kindId: przednia!.id, fileName: 'Plik.pdf', bytes: Buffer.from(await doc.save()), actorId: 'osoba-testowa' }, { env: { MAGAZYN_PLIKOW: 'baza' } })
  if (!r.ok) throw new Error(r.message)
}

const pola = (h: string) => (h.match(/type="checkbox"/g) ?? []).length

describe('lista produktów: zaznaczanie i druk plików według uprawnień', () => {
  it('sam `pakowanie.stanowisko`: zaznaczanie i tylko „Drukuj pliki”; znacznik pliku w wierszu z plikiem', async () => {
    await dane()
    sesja.uprawnienia = new Set(['panel.podglad', 'pakowanie.stanowisko'])
    const { html: h, akcje, druk } = await strona()
    expect(akcje).toEqual(['druk'])
    expect(pola(h)).toBe(3) // zaznacz wszystkie + 2 wiersze
    expect((h.match(/data-pliki-druku/g) ?? []).length).toBe(1)
    expect(druk!.produkty).toHaveLength(2)
    expect(druk!.rodzaje).toEqual([expect.objectContaining({ nazwa: 'Etykieta przednia', domyslnieSztuk: 2 })])
    expect(Object.values(druk!.pliki)).toEqual([[(druk!.rodzaje[0] as { id: string }).id]])
    expect(h).toContain('title="Pliki do druku: Etykieta przednia"')
  })

  it('`pakowanie.stanowisko` bez aktywnego rodzaju pliku: bez zaznaczania i bez przycisku druku', async () => {
    await dane(false)
    sesja.uprawnienia = new Set(['panel.podglad', 'pakowanie.stanowisko'])
    const { html: h, akcje } = await strona()
    expect(akcje).toEqual([])
    expect(pola(h)).toBe(0)
  })

  it('sam `produkty.dodawanie`: dotychczasowe akcje bez „Drukuj pliki”; oba uprawnienia: wszystkie', async () => {
    await dane()
    sesja.uprawnienia = new Set(['panel.podglad', 'produkty.dodawanie'])
    expect((await strona()).akcje).toEqual(['oferty', 'aktywnosc'])
    sesja.uprawnienia = new Set(['panel.podglad', 'produkty.dodawanie', 'pakowanie.stanowisko'])
    expect((await strona()).akcje).toEqual(['oferty', 'aktywnosc', 'druk'])
  })

  it('rodzaj z szablonu: przycisk „Etykiety z szablonu” i akcja na zaznaczonych (produkty.dodawanie), daty etykiet do okna druku', async () => {
    await dane()
    const p2 = await a.product.findFirstOrThrow({ where: { sku: 'LISTA-2' } })
    const p1 = await a.product.findFirstOrThrow({ where: { sku: 'LISTA-1' } })
    await zapiszRodzaje(
      a,
      [
        { id: (await listaRodzajow(a))[0]!.id, name: 'Etykieta przednia', defaultCopies: 2, role: null, widthMm: null, heightMm: null },
        { id: null, name: 'Etykieta tylna', defaultCopies: 1, role: null, widthMm: 58, heightMm: 43, source: 'SZABLON', templateDateFormat: 'MIESIAC' },
      ],
      'osoba-testowa',
    )
    const tylna = (await listaRodzajow(a)).find((r) => r.name === 'Etykieta tylna')!
    const doc = await PDFDocument.create()
    doc.addPage([58 * PT, 43 * PT])
    const bajty = Buffer.from(await doc.save())
    for (const [productId, labelDate] of [
      [p1.id, '06.2027'],
      [p2.id, '01.2020'],
    ] as const) {
      const r = await dodajPlik(a, { productId, kindId: tylna.id, fileName: 'Etykieta.pdf', bytes: bajty, actorId: 'osoba-testowa', generated: true, labelDate }, { env: { MAGAZYN_PLIKOW: 'baza' } })
      if (!r.ok) throw new Error(r.message)
    }

    sesja.uprawnienia = new Set(['panel.podglad', 'produkty.dodawanie', 'pakowanie.stanowisko'])
    const { html: h, akcje, druk } = await strona()
    expect(akcje).toEqual(['oferty', 'aktywnosc', 'szablon', 'druk'])
    // przycisk w nagłówku: zwykły odnośnik, działa bez zaznaczenia
    expect(h).toContain('href="/produkty/pliki-druku/z-szablonu"')
    expect(druk!.rodzaje.map((r) => [r.nazwa, r.zSzablonu])).toEqual([
      ['Etykieta przednia', false],
      ['Etykieta tylna', true],
    ])
    // tylko pliki rodzaju z szablonu; wgrany PDF zwykłego rodzaju nie ma daty
    expect(druk!.daty).toEqual({ [p1.id]: { [tylna.id]: '06.2027' }, [p2.id]: { [tylna.id]: '01.2020' } })

    // bez produkty.dodawanie: ani przycisku, ani akcji; okno druku dalej dostaje daty
    sesja.uprawnienia = new Set(['panel.podglad', 'pakowanie.stanowisko'])
    const bezDodawania = await strona()
    expect(bezDodawania.akcje).toEqual(['druk'])
    expect(bezDodawania.html).not.toContain('/produkty/pliki-druku/z-szablonu')
    expect(Object.keys(bezDodawania.druk!.daty!)).toHaveLength(2)
    expect(bezDodawania.druk!.mozeGenerowac).toBe(false)
    // etykiety bez skrótu danych (sprzed zapisu skrótu): stan nieznany, bez ostrzeżenia o nieaktualności
    expect(bezDodawania.druk!.nieaktualne).toEqual({})

    // r1: skrót danych inny niż dzisiejszy = nieaktualna etykieta (produkt → rodzaje) do okna druku
    await a.productPrintFile.updateMany({ where: { productId: p1.id, kindId: tylna.id, active: true }, data: { labelInputHash: '0'.repeat(64) } })
    sesja.uprawnienia = new Set(['panel.podglad', 'produkty.dodawanie', 'pakowanie.stanowisko'])
    const zNieaktualna = await strona()
    expect(zNieaktualna.druk!.nieaktualne).toEqual({ [p1.id]: [tylna.id] })
    expect(zNieaktualna.druk!.mozeGenerowac).toBe(true)

    // S5 r1: rodzaj przełączony na „Gotowy plik PDF”, wygenerowane etykiety zostały: daty dalej idą do okna
    await zapiszRodzaje(
      a,
      [
        { id: (await listaRodzajow(a))[0]!.id, name: 'Etykieta przednia', defaultCopies: 2, role: null, widthMm: null, heightMm: null },
        { id: tylna.id, name: 'Etykieta tylna', defaultCopies: 1, role: null, widthMm: 58, heightMm: 43, source: 'PLIK' },
      ],
      'osoba-testowa',
    )
    const poZmianie = await strona()
    expect(poZmianie.druk!.rodzaje.map((r) => [r.nazwa, r.zSzablonu])).toEqual([
      ['Etykieta przednia', false],
      ['Etykieta tylna', true],
    ])
    expect(poZmianie.druk!.daty).toEqual({ [p1.id]: { [tylna.id]: '06.2027' }, [p2.id]: { [tylna.id]: '01.2020' } })
  })

  it('firma bez rodzaju z szablonu: bez przycisku i akcji „Etykiety z szablonu”', async () => {
    await dane()
    sesja.uprawnienia = new Set(['panel.podglad', 'produkty.dodawanie', 'pakowanie.stanowisko'])
    const { html: h, akcje } = await strona()
    expect(akcje).not.toContain('szablon')
    expect(h).not.toContain('/produkty/pliki-druku/z-szablonu')
  })
})
