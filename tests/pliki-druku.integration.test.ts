// Pliki do druku przy produkcie: słownik rodzajów firmy (walidacje, kolejność, archiwizacja zamiast kasowania),
// pliki PDF przy produkcie dowolnego rodzaju (zapis i odczyt bajtów, podmiana archiwizuje poprzedni, nic nie znika
// z magazynu), pliki wielu produktów do druku masowego i izolacja dwóch firm. Dane fikcyjne.
import type { PrismaClient } from '@prisma/client'
import { PDFDocument } from 'pdf-lib'
import { afterAll, beforeEach, describe, expect, it } from 'vitest'
import { zajeteMiejsce } from '@/lib/files/miejsce'
import {
  archiwizuj,
  czytajBajty,
  dodajPlik,
  listaProduktu,
  listaRodzajow,
  MSG_BRAK_PRODUKTU,
  MSG_BRAK_RODZAJU,
  MSG_NIE_PDF,
  MSG_PUSTY_PLIK,
  MSG_ROWNOCZESNIE,
  plikiProduktow,
  RodzajePlikowError,
  type RodzajWejscie,
  zapiszRodzaje,
} from '@/lib/produkty/pliki-druku'
import { crossOrgLeaks, ORG_B, testDb, testSystemDb, truncateAll } from './db'

const a = testDb()
const b = testDb({ organizationId: ORG_B })
const sys = testSystemDb()
const USER = 'uzytkownik-testowy-druk'
const ENV = { MAGAZYN_PLIKOW: 'baza' }
const T1 = new Date('2026-12-15T10:00:00Z')
const T2 = new Date('2026-12-15T11:00:00Z')
const PT = 72 / 25.4

afterAll(async () => {
  await a.$disconnect()
  await b.$disconnect()
})
beforeEach(async () => {
  await truncateAll()
})

/** Prawdziwy PDF: `stron` stron o wymiarze w milimetrach. */
async function pdf(szerMm: number, wysMm: number, stron = 1): Promise<Buffer> {
  const doc = await PDFDocument.create()
  for (let i = 0; i < stron; i++) doc.addPage([szerMm * PT, wysMm * PT])
  return Buffer.from(await doc.save())
}

let nr = 0
async function produkt(db: PrismaClient, kind: 'STOCKED' | 'DIGITAL' = 'STOCKED') {
  nr++
  return db.product.create({ data: { sku: `DRUK-${nr}`, kind, unit: 'SZT', nameAccounting: `Produkt ${nr}`, title: `Produkt ${nr}` } })
}

const rodzaj = (name: string, p: Partial<RodzajWejscie> = {}): RodzajWejscie => ({ id: null, name, defaultCopies: 1, role: null, widthMm: null, heightMm: null, ...p })

/** Słownik z dwoma rodzajami: „Etykieta przednia” i „Instrukcja”. */
async function slownik(db: PrismaClient) {
  await zapiszRodzaje(db, [rodzaj('Etykieta przednia', { defaultCopies: 10, role: 'ETYKIETY_1', widthMm: 100, heightMm: 150 }), rodzaj('Instrukcja')], USER)
  const [przednia, instrukcja] = await listaRodzajow(db)
  return { przednia: przednia!, instrukcja: instrukcja! }
}

async function wgraj(db: PrismaClient, productId: string, kindId: string, bytes: Buffer, fileName = 'Etykieta.pdf', now = T1) {
  const r = await dodajPlik(db, { productId, kindId, fileName, bytes, actorId: USER }, { env: ENV, now })
  if (!r.ok) throw new Error(r.message)
  return r
}

describe('pliki do druku przy produkcie', () => {
  it('zapis pliku przy zwykłym produkcie z magazynem: ścieżka, liczba stron i wymiar, odczyt tych samych bajtów, wpis w historii', async () => {
    const { przednia } = await slownik(a)
    const p = await produkt(a, 'STOCKED')
    const bajty = await pdf(100, 150, 2)
    const r = await wgraj(a, p.id, przednia.id, bajty, 'Etykieta przednia.pdf')
    expect(r.zarchiwizowany).toBeNull()
    expect(r.plik).toMatchObject({ productId: p.id, kindId: przednia.id, fileName: 'Etykieta przednia.pdf', size: bajty.length, pages: 2, active: true, archivedAt: null })
    expect(r.plik.fileKey).toBe(`druk/${p.id}/${r.plik.id}`)
    expect(Number(r.plik.pageWidthMm)).toBe(100)
    expect(Number(r.plik.pageHeightMm)).toBe(150)
    expect(r.plik.kind).toMatchObject({ name: 'Etykieta przednia', role: 'ETYKIETY_1', defaultCopies: 10 })
    const odczyt = await czytajBajty(a, r.plik.id, { env: ENV })
    expect(odczyt?.bytes.equals(bajty)).toBe(true)
    expect(odczyt?.plik.kind.name).toBe('Etykieta przednia')
    const lista = await listaProduktu(a, p.id)
    expect(lista.map((f) => [f.id, f.kind.name])).toEqual([[r.plik.id, 'Etykieta przednia']])
    const wpis = await a.auditLog.findFirst({ where: { entity: 'Product', entityId: p.id } })
    expect(wpis?.after).toMatchObject({ plikDruku: 'plik do druku dodany', plik: r.plik.id, rodzaj: 'Etykieta przednia', stron: 2 })
  })

  it('plik także przy produkcie bez stanu; PDF, którego nie da się odczytać, zapisuje się bez liczby stron', async () => {
    const { instrukcja } = await slownik(a)
    const p = await produkt(a, 'DIGITAL')
    const r = await wgraj(a, p.id, instrukcja.id, Buffer.from('%PDF-1.4 nie do odczytu'), 'Instrukcja.pdf')
    expect(r.plik).toMatchObject({ pages: null, pageWidthMm: null, pageHeightMm: null, active: true })
  })

  it('wgranie nowego pliku tego samego rodzaju archiwizuje poprzedni; nic nie znika z magazynu, inny rodzaj bez zmian', async () => {
    const { przednia, instrukcja } = await slownik(a)
    const p = await produkt(a)
    const stary = await wgraj(a, p.id, przednia.id, await pdf(100, 150), 'Etykieta v1.pdf', T1)
    const inny = await wgraj(a, p.id, instrukcja.id, await pdf(210, 297), 'Instrukcja.pdf', T1)
    const noweBajty = await pdf(100, 150, 3)
    const nowy = await wgraj(a, p.id, przednia.id, noweBajty, 'Etykieta v2.pdf', T2)
    expect(nowy.zarchiwizowany).toBe(stary.plik.id)
    expect(await a.productPrintFile.findUnique({ where: { id: stary.plik.id } })).toMatchObject({ active: false, archivedAt: T2 })
    expect(await a.productPrintFile.findUnique({ where: { id: inny.plik.id } })).toMatchObject({ active: true, archivedAt: null })
    // bajty starego pliku zostają w magazynie (archiwum), dalej do odczytu
    expect(await a.storedFile.count({ where: { key: { startsWith: `druk/${p.id}/` } } })).toBe(3)
    expect((await a.storedFile.findFirst({ where: { key: stary.plik.fileKey } }))?.archivedAt).toEqual(T2)
    expect((await czytajBajty(a, stary.plik.id, { env: ENV }))?.bytes.length).toBe(stary.plik.size)
    expect((await listaProduktu(a, p.id)).map((f) => f.fileName)).toEqual(['Etykieta v2.pdf', 'Instrukcja.pdf'])
    expect(await listaProduktu(a, p.id, { zArchiwum: true })).toHaveLength(3)
    expect(await a.auditLog.findFirst({ where: { entity: 'Product', entityId: p.id, after: { path: ['zastapil'], equals: stary.plik.id } } })).not.toBeNull()
  })

  it('dwa równoległe wgrania tego samego rodzaju do tego samego produktu: jeden aktywny plik, drugi zapis odrzucony komunikatem albo zastępuje pierwszy; bez osieroconych bajtów', async () => {
    const { przednia } = await slownik(a)
    const p = await produkt(a)
    const [x, y] = await Promise.all([
      dodajPlik(a, { productId: p.id, kindId: przednia.id, fileName: 'A.pdf', bytes: await pdf(100, 150), actorId: USER }, { env: ENV, now: T1 }),
      dodajPlik(a, { productId: p.id, kindId: przednia.id, fileName: 'B.pdf', bytes: await pdf(100, 150, 2), actorId: USER }, { env: ENV, now: T1 }),
    ])
    for (const r of [x, y]) if (!r.ok) expect(r.message).toBe(MSG_ROWNOCZESNIE)
    expect([x, y].some((r) => r.ok)).toBe(true)
    expect(await a.productPrintFile.count({ where: { productId: p.id, active: true } })).toBe(1)
    // każdy obiekt w magazynie ma swój wiersz pliku (przegrany zapis wycofał swoje bajty)
    const wiersze = await a.productPrintFile.findMany({ where: { productId: p.id }, select: { fileKey: true } })
    const obiekty = await a.storedFile.findMany({ where: { key: { startsWith: `druk/${p.id}/` } }, select: { key: true } })
    expect(obiekty.map((o) => o.key).sort()).toEqual(wiersze.map((w) => w.fileKey).sort())
  })

  it('usunięcie = archiwum: idempotentne, plik zostaje w magazynie i liczy się do miejsca firmy', async () => {
    const { przednia } = await slownik(a)
    const p = await produkt(a)
    const r = await wgraj(a, p.id, przednia.id, await pdf(100, 150))
    const przed = await zajeteMiejsce(a)
    expect(await archiwizuj(a, r.plik.id, USER, T2)).toBe(true)
    expect(await archiwizuj(a, r.plik.id, USER, T2)).toBe(false)
    expect(await listaProduktu(a, p.id)).toEqual([])
    expect(await a.storedFile.count({ where: { key: r.plik.fileKey } })).toBe(1)
    expect(await zajeteMiejsce(a)).toBe(przed)
    // po usunięciu można wgrać nowy plik tego rodzaju
    expect((await wgraj(a, p.id, przednia.id, await pdf(100, 150))).zarchiwizowany).toBeNull()
  })

  it('odmowy: nie PDF, pusty plik, brak produktu, rodzaj zarchiwizowany; nic nie trafia do magazynu', async () => {
    const { przednia, instrukcja } = await slownik(a)
    const p = await produkt(a)
    const wynik = (bytes: Buffer, productId = p.id, kindId = przednia.id) => dodajPlik(a, { productId, kindId, fileName: 'Etykieta.pdf', bytes, actorId: USER }, { env: ENV })
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0])
    expect(await wynik(png)).toEqual({ ok: false, message: MSG_NIE_PDF })
    expect(await wynik(Buffer.alloc(0))).toEqual({ ok: false, message: MSG_PUSTY_PLIK })
    expect(await wynik(await pdf(100, 150), 'nie-ma-takiego')).toEqual({ ok: false, message: MSG_BRAK_PRODUKTU })
    await zapiszRodzaje(a, [{ ...rodzaj('Etykieta przednia'), id: przednia.id }], USER)
    expect(await wynik(await pdf(100, 150), p.id, instrukcja.id)).toEqual({ ok: false, message: MSG_BRAK_RODZAJU })
    expect(await a.storedFile.count()).toBe(0)
    expect(await a.productPrintFile.count()).toBe(0)
  })

  it('pliki wielu produktów do druku masowego: tylko aktywne, wybrane rodzaje, kolejność produktów z wejścia', async () => {
    const { przednia, instrukcja } = await slownik(a)
    const p1 = await produkt(a)
    const p2 = await produkt(a)
    const p3 = await produkt(a)
    await wgraj(a, p1.id, przednia.id, await pdf(100, 150))
    await wgraj(a, p1.id, instrukcja.id, await pdf(210, 297))
    const p2stary = await wgraj(a, p2.id, przednia.id, await pdf(100, 150))
    const p2nowy = await wgraj(a, p2.id, przednia.id, await pdf(100, 150))
    const pliki = await plikiProduktow(a, [p3.id, p2.id, p1.id, p2.id], [przednia.id])
    expect(pliki.map((f) => f.productId)).toEqual([p2.id, p1.id])
    expect(pliki.map((f) => f.id)).not.toContain(p2stary.plik.id)
    expect(pliki[0]!.id).toBe(p2nowy.plik.id)
    expect(pliki[0]!.kind).toMatchObject({ role: 'ETYKIETY_1', defaultCopies: 10 })
    expect((await plikiProduktow(a, [p1.id], [przednia.id, instrukcja.id])).map((f) => f.kind.name)).toEqual(['Etykieta przednia', 'Instrukcja'])
    expect(await plikiProduktow(a, [], [przednia.id])).toEqual([])
    expect(await plikiProduktow(a, [p1.id], [])).toEqual([])
  })
})

describe('słownik rodzajów plików do druku', () => {
  it('zapis listy: kolejność z formularza, zmiana nazw (także zamiana dwóch), usunięcie z listy = archiwum, plik zostaje', async () => {
    const { przednia, instrukcja } = await slownik(a)
    expect((await listaRodzajow(a)).map((k) => [k.name, k.sortOrder, k.defaultCopies, k.role, Number(k.widthMm)])).toEqual([
      ['Etykieta przednia', 10, 10, 'ETYKIETY_1', 100],
      ['Instrukcja', 20, 1, null, 0],
    ])
    // zamiana nazw dwóch rodzajów i kolejności w jednym zapisie
    await zapiszRodzaje(a, [{ ...rodzaj('Etykieta przednia'), id: instrukcja.id }, { ...rodzaj('Instrukcja', { role: 'A4' }), id: przednia.id }], USER)
    expect((await listaRodzajow(a)).map((k) => [k.id, k.name, k.role])).toEqual([
      [instrukcja.id, 'Etykieta przednia', null],
      [przednia.id, 'Instrukcja', 'A4'],
    ])
    const p = await produkt(a)
    const plik = await wgraj(a, p.id, przednia.id, await pdf(210, 297))
    // usunięcie z listy: rodzaj w archiwum (nie skasowany), nazwa wolna dla nowego rodzaju, plik przy produkcie zostaje
    const r = await zapiszRodzaje(a, [{ ...rodzaj('Etykieta przednia'), id: instrukcja.id }, rodzaj('Instrukcja')], USER, T2)
    expect(r).toEqual({ rodzaje: 2, zarchiwizowane: 1 })
    expect(await a.printFileKind.findUnique({ where: { id: przednia.id } })).toMatchObject({ archivedAt: T2 })
    expect(await listaRodzajow(a)).toHaveLength(2)
    expect(await listaRodzajow(a, { zArchiwum: true })).toHaveLength(3)
    expect((await listaProduktu(a, p.id)).map((f) => [f.id, f.kind.archivedAt])).toEqual([[plik.plik.id, T2]])
    expect(await a.auditLog.count({ where: { entity: 'PrintFileKind' } })).toBe(3)
  })

  it('walidacje: nazwa niepusta i unikalna (bez względu na wielkość liter), liczba sztuk 1–500, rola ze wzoru, wymiary dodatnie', async () => {
    const blad = async (lista: RodzajWejscie[]) => {
      try {
        await zapiszRodzaje(a, lista, USER)
      } catch (e) {
        if (e instanceof RodzajePlikowError) return { message: e.message, pole: e.pole }
        throw e
      }
      return null
    }
    expect(await blad([rodzaj('  ')])).toMatchObject({ pole: 'rodzaj-0-nazwa' })
    expect(await blad([rodzaj('Etykieta przednia'), rodzaj('etykieta  PRZEDNIA')])).toMatchObject({ pole: 'rodzaj-1-nazwa' })
    expect(await blad([rodzaj('Instrukcja', { defaultCopies: 0 })])).toMatchObject({ pole: 'rodzaj-0-kopie' })
    expect(await blad([rodzaj('Instrukcja', { defaultCopies: 501 })])).toMatchObject({ pole: 'rodzaj-0-kopie' })
    expect(await blad([rodzaj('Instrukcja', { defaultCopies: 2.5 })])).toMatchObject({ pole: 'rodzaj-0-kopie' })
    expect(await blad([rodzaj('Instrukcja', { role: 'KOLOROWA_1' })])).toMatchObject({ pole: 'rodzaj-0-rola' })
    expect(await blad([rodzaj('Instrukcja', { widthMm: -1 })])).toMatchObject({ pole: 'rodzaj-0-szerokosc' })
    expect(await blad([{ ...rodzaj('Instrukcja'), id: 'nie-ma-takiego' }])).toMatchObject({ pole: 'rodzaj-0-nazwa' })
    expect(await a.printFileKind.count()).toBe(0)
    // granice przyjęte; pusta rola = rola z ustawień stanowiska
    expect(await blad([rodzaj('Etykieta tylna', { defaultCopies: 500, role: 'TERMICZNA_2' }), rodzaj('Instrukcja', { defaultCopies: 1, role: '' })])).toBeNull()
    expect((await listaRodzajow(a)).map((k) => [k.defaultCopies, k.role])).toEqual([
      [500, 'TERMICZNA_2'],
      [1, null],
    ])
  })
})

describe('izolacja dwóch firm', () => {
  it('firma B nie widzi rodzajów ani plików firmy A, nie wgra do jej produktu ani rodzaju, nie przeczyta ani nie usunie jej pliku', async () => {
    const { przednia } = await slownik(a)
    const pA = await produkt(a)
    const plikA = await wgraj(a, pA.id, przednia.id, await pdf(100, 150))
    const { przednia: przedniaB } = await slownik(b)
    const pB = await produkt(b)

    expect((await listaRodzajow(b)).map((k) => k.id)).toEqual([przedniaB.id, expect.any(String)])
    expect((await listaRodzajow(b)).map((k) => k.id)).not.toContain(przednia.id)
    expect(await listaProduktu(b, pA.id)).toEqual([])
    expect(await czytajBajty(b, plikA.plik.id, { env: ENV })).toBeNull()
    expect(await plikiProduktow(b, [pA.id], [przednia.id])).toEqual([])
    expect(await archiwizuj(b, plikA.plik.id, USER)).toBe(false)
    expect(await dodajPlik(b, { productId: pA.id, kindId: przedniaB.id, fileName: 'x.pdf', bytes: await pdf(100, 150), actorId: USER }, { env: ENV })).toEqual({ ok: false, message: MSG_BRAK_PRODUKTU })
    expect(await dodajPlik(b, { productId: pB.id, kindId: przednia.id, fileName: 'x.pdf', bytes: await pdf(100, 150), actorId: USER }, { env: ENV })).toEqual({ ok: false, message: MSG_BRAK_RODZAJU })
    // zapis słownika B ze wskazaniem rodzaju A = jak nieistniejący rodzaj; słownik A bez zmian
    await expect(zapiszRodzaje(b, [{ ...rodzaj('Cudzy'), id: przednia.id }], USER)).rejects.toBeInstanceOf(RodzajePlikowError)
    expect((await listaRodzajow(a)).map((k) => k.name)).toEqual(['Etykieta przednia', 'Instrukcja'])
    // baza sama nie przyjmie pliku B wskazującego rodzaj A (klucz złożony z firmą), nawet z pominięciem kodu
    await expect(
      b.productPrintFile.create({ data: { id: 'obcy-rodzaj', productId: pB.id, kindId: przednia.id, fileKey: `druk/${pB.id}/obcy-rodzaj`, fileName: 'x.pdf', size: 1, actorId: USER } }),
    ).rejects.toThrow()
    expect(await sys.productPrintFile.count()).toBe(1)
    expect(await a.productPrintFile.findUnique({ where: { id: plikA.plik.id } })).toMatchObject({ active: true })
    const przecieki = await crossOrgLeaks(sys)
    expect(przecieki).toMatchObject({ plik_druku_produkt: 0, plik_druku_rodzaj: 0 })
  })
})
