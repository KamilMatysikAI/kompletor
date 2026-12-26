// Etykiety z szablonu z datą: rodzaj SZABLON generuje PDF-y z danych produktu i przypina je do produktów (poprzedni
// plik do archiwum), produkt bez tekstu na etykietę jest pomijany, odmowy całości (rodzaj z pliku, data w przeszłości),
// izolacja dwóch firm, ręczne wgranie po generowaniu, pola produktu na karcie (z historią) i w CSV. Dane fikcyjne.
import type { PrismaClient } from '@prisma/client'
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs'
import { PDFDocument } from 'pdf-lib'
import { afterAll, beforeEach, describe, expect, it } from 'vitest'
import { eksportCsv, importCsv } from '@/lib/produkty/csv'
import { edytujProdukt } from '@/lib/produkty/karta'
import { czytajBajty, dodajPlik, listaProduktu, listaRodzajow, RodzajePlikowError, type RodzajWejscie, zapiszRodzaje } from '@/lib/produkty/pliki-druku'
import {
  generujZSzablonu,
  MSG_BRAK_TEKSTU,
  MSG_DATA_MINELA,
  MSG_NIE_SZABLON,
  MSG_PRZYCIETO,
  MSG_ZA_DUZO,
  MSG_ZLY_MIESIAC,
  podgladSzablonu,
  produktyZPlikiem,
} from '@/lib/produkty/pliki-druku-szablon'
import { ORG_B, testDb, truncateAll } from './db'

const a = testDb()
const b = testDb({ organizationId: ORG_B })
const USER = 'uzytkownik-testowy-szablon'
const ENV = { MAGAZYN_PLIKOW: 'baza' }
const T1 = new Date('2026-12-15T10:00:00Z')
const T2 = new Date('2026-12-15T11:00:00Z')
const STOPKA = 'Producent: Firma Testowa, ul. Przykładowa 1\nPrzechowywać w suchym miejscu.'

afterAll(async () => {
  await a.$disconnect()
  await b.$disconnect()
})
beforeEach(async () => {
  await truncateAll()
})

async function tekstPdf(pdf: Buffer): Promise<string> {
  const zadanie = getDocument({ data: new Uint8Array(pdf), useSystemFonts: false })
  const dok = await zadanie.promise
  const strony: string[] = []
  for (let i = 1; i <= dok.numPages; i++) {
    const t = await (await dok.getPage(i)).getTextContent()
    strony.push(t.items.map((x) => ('str' in x ? x.str : '')).join(' '))
  }
  await zadanie.destroy()
  return strony.join(' ').replace(/\s+/g, ' ')
}

let nr = 0
async function produkt(db: PrismaClient, dane: { labelText?: string | null; labelNetWeight?: string | null; labelTitle?: string | null; labelBrewing?: string | null } = {}) {
  nr++
  return db.product.create({ data: { sku: `SZB-${nr}`, kind: 'STOCKED', unit: 'SZT', nameAccounting: `Produkt ${nr}`, title: `Produkt ${nr}`, ...dane } })
}

const rodzaj = (name: string, p: Partial<RodzajWejscie> = {}): RodzajWejscie => ({ id: null, name, defaultCopies: 1, role: null, widthMm: null, heightMm: null, ...p })

async function slownik(db: PrismaClient) {
  await zapiszRodzaje(
    db,
    [
      rodzaj('Etykieta tył', { widthMm: 100, heightMm: 50, source: 'SZABLON', templateFooter: STOPKA, templateDateLabel: 'Najlepiej spożyć przed', templateShowBatch: true }),
      rodzaj('Instrukcja'),
    ],
    USER,
  )
  const [tyl, instrukcja] = await listaRodzajow(db)
  return { tyl: tyl!, instrukcja: instrukcja! }
}

async function pdfTestowy(): Promise<Buffer> {
  const doc = await PDFDocument.create()
  doc.addPage([200, 100])
  return Buffer.from(await doc.save())
}

describe('ustawienia rodzaju: szablon', () => {
  it('zapis pól szablonu, wymóg wymiaru, limity, zmiana PLIK ↔ SZABLON bez utraty plików, pominięte pola bez zmian', async () => {
    const { tyl, instrukcja } = await slownik(a)
    expect(tyl).toMatchObject({ source: 'SZABLON', templateFooter: STOPKA, templateDateLabel: 'Najlepiej spożyć przed', templateShowBatch: true })
    expect(instrukcja).toMatchObject({ source: 'PLIK', templateFooter: null, templateShowBatch: false })

    const bezWymiaru = zapiszRodzaje(a, [rodzaj('Etykieta', { source: 'SZABLON', widthMm: 15, heightMm: 50 })], USER)
    await expect(bezWymiaru).rejects.toBeInstanceOf(RodzajePlikowError)
    await expect(zapiszRodzaje(a, [rodzaj('Etykieta', { source: 'SZABLON' })], USER)).rejects.toThrow(/20 × 15 mm/)
    await expect(zapiszRodzaje(a, [rodzaj('E', { source: 'SZABLON', widthMm: 50, heightMm: 30, templateFooter: 'x'.repeat(501) })], USER)).rejects.toThrow(/500 znaków/)
    await expect(zapiszRodzaje(a, [rodzaj('E', { source: 'SZABLON', widthMm: 50, heightMm: 30, templateDateLabel: 'x'.repeat(61) })], USER)).rejects.toThrow(/60 znaków/)

    // plik przy produkcie zostaje po zmianie rodzaju w obie strony
    const p = await produkt(a)
    const w = await dodajPlik(a, { productId: p.id, kindId: instrukcja.id, fileName: 'a.pdf', bytes: await pdfTestowy(), actorId: USER }, { env: ENV, now: T1 })
    expect(w.ok).toBe(true)
    const zapis = (zmiana: Partial<RodzajWejscie>) =>
      zapiszRodzaje(a, [{ id: tyl.id, name: tyl.name, defaultCopies: 1, role: null, widthMm: 100, heightMm: 50 }, { id: instrukcja.id, name: instrukcja.name, defaultCopies: 1, role: null, widthMm: 50, heightMm: 30, ...zmiana }], USER)
    await zapis({ source: 'SZABLON' })
    let [, ins] = await listaRodzajow(a)
    expect(ins!.source).toBe('SZABLON')
    // pominięte pola szablonu (stary formularz) zostawiają wartości bez zmian
    const [tylPo] = await listaRodzajow(a)
    expect(tylPo).toMatchObject({ source: 'SZABLON', templateFooter: STOPKA, templateShowBatch: true })
    await zapis({ source: 'PLIK' })
    ;[, ins] = await listaRodzajow(a)
    expect(ins!.source).toBe('PLIK')
    expect(await listaProduktu(a, p.id)).toHaveLength(1)
  })
})

describe('generowanie etykiet z szablonu', () => {
  it('3 produkty, jeden bez tekstu pominięty; pliki przypięte z datą i partią, PDF z nazwą, składem, masą, datą i stopką', async () => {
    const { tyl } = await slownik(a)
    const p1 = await produkt(a, { labelText: 'Skład: składnik 1, składnik 2', labelNetWeight: '50 g' })
    const p2 = await produkt(a, { labelText: 'Skład: składnik 3' })
    const p3 = await produkt(a)
    const r = await generujZSzablonu(a, { kindId: tyl.id, zakres: { productIds: [p1.id, p2.id, p3.id] }, data: '2027-06-30', partia: '12', actorId: USER }, { env: ENV, now: T1 })
    if (!r.ok) throw new Error(r.message)
    expect(r).toMatchObject({ data: '30.06.2027', ostrzezenie: false, partia: '12', wygenerowano: 2, pominieto: 1, bledy: 0 })
    expect(r.wyniki.find((w) => w.productId === p3.id)).toMatchObject({ status: 'pominieto', powod: MSG_BRAK_TEKSTU })

    const [plik] = await listaProduktu(a, p1.id)
    expect(plik).toMatchObject({ kindId: tyl.id, generated: true, labelDate: '30.06.2027', labelBatch: '12', active: true, fileName: `Etykieta tył ${p1.sku} 30.06.2027.pdf` })
    expect(plik!.kind.source).toBe('SZABLON')
    expect(Number(plik!.pageWidthMm)).toBe(100)
    expect(Number(plik!.pageHeightMm)).toBe(50)
    const odczyt = await czytajBajty(a, plik!.id, { env: ENV })
    const tekst = await tekstPdf(odczyt!.bytes)
    expect(tekst).toContain(p1.title)
    expect(tekst).toContain('składnik 2')
    expect(tekst).toContain('Masa netto: 50 g')
    expect(tekst).toContain('Partia: 12')
    expect(tekst).toContain('Najlepiej spożyć przed: 30.06.2027')
    expect(tekst).toContain('Producent: Firma Testowa')
    expect(await listaProduktu(a, p3.id)).toHaveLength(0)

    // wpis w historii produktu
    const wpis = await a.auditLog.findFirst({ where: { entity: 'Product', entityId: p1.id }, orderBy: { createdAt: 'desc' } })
    expect(wpis!.after).toMatchObject({ zSzablonu: true, dataNaEtykiecie: '30.06.2027', partia: '12' })
  })

  it('ponowne generowanie z nową datą archiwizuje poprzedni plik; zakres „wszystkie z plikiem” bierze tylko produkty z aktywnym plikiem', async () => {
    const { tyl } = await slownik(a)
    const p1 = await produkt(a, { labelText: 'Skład: składnik 1' })
    const p2 = await produkt(a, { labelText: 'Skład: składnik 2' })
    const p3 = await produkt(a, { labelText: 'Skład: składnik 3' }) // bez pliku tego rodzaju
    const pierwsze = await generujZSzablonu(a, { kindId: tyl.id, zakres: { productIds: [p1.id, p2.id] }, data: '2027-06-30', actorId: USER }, { env: ENV, now: T1 })
    expect(pierwsze.ok && pierwsze.wygenerowano).toBe(2)
    expect(await produktyZPlikiem(a, tyl.id)).toEqual([p1.id, p2.id])

    const drugie = await generujZSzablonu(a, { kindId: tyl.id, zakres: { wszystkieZPlikiem: true }, data: '2027-09-30', actorId: USER }, { env: ENV, now: T2 })
    if (!drugie.ok) throw new Error(drugie.message)
    expect(drugie.wyniki.map((w) => w.productId)).toEqual([p1.id, p2.id])
    expect(drugie.wyniki.every((w) => w.status === 'wygenerowano' && w.zarchiwizowany !== null)).toBe(true)
    const pliki = await listaProduktu(a, p1.id, { zArchiwum: true })
    expect(pliki.filter((x) => x.active).map((x) => x.labelDate)).toEqual(['30.09.2027'])
    expect(pliki.filter((x) => !x.active).map((x) => x.labelDate)).toEqual(['30.06.2027'])
    expect(await listaProduktu(a, p3.id)).toHaveLength(0)
  })

  it('rodzaj „gotowy plik” = odmowa; data w przeszłości = odmowa; data bliska = ostrzeżenie; partia ignorowana bez „pokaż partię”', async () => {
    const { tyl, instrukcja } = await slownik(a)
    const p = await produkt(a, { labelText: 'Skład: składnik 1' })
    expect(await generujZSzablonu(a, { kindId: instrukcja.id, zakres: { productIds: [p.id] }, data: '2027-06-30', actorId: USER }, { env: ENV, now: T1 })).toEqual({ ok: false, message: MSG_NIE_SZABLON })
    expect(await generujZSzablonu(a, { kindId: tyl.id, zakres: { productIds: [p.id] }, data: '2026-12-14', actorId: USER }, { env: ENV, now: T1 })).toEqual({ ok: false, message: MSG_DATA_MINELA })
    expect(await listaProduktu(a, p.id)).toHaveLength(0)
    const za = await generujZSzablonu(a, { kindId: tyl.id, zakres: { productIds: Array.from({ length: 501 }, (_, i) => `x${i}`) }, data: '2027-06-30', actorId: USER }, { env: ENV, now: T1 })
    expect(za).toEqual({ ok: false, message: MSG_ZA_DUZO })

    await zapiszRodzaje(a, [{ id: tyl.id, name: tyl.name, defaultCopies: 1, role: null, widthMm: 50, heightMm: 30, templateShowBatch: false }], USER)
    const blisko = await generujZSzablonu(a, { kindId: tyl.id, zakres: { productIds: [p.id] }, data: '2027-01-05', partia: '7', actorId: USER }, { env: ENV, now: T1 })
    expect(blisko).toMatchObject({ ok: true, ostrzezenie: true, partia: null, wygenerowano: 1 })
    const [plik] = await listaProduktu(a, p.id)
    expect(plik).toMatchObject({ labelDate: '05.01.2027', labelBatch: null })
    expect(Number(plik!.pageWidthMm)).toBe(50)
  })

  it('podgląd: PDF bez zapisu', async () => {
    const { tyl } = await slownik(a)
    const p = await produkt(a, { labelText: 'Skład: składnik 1', labelNetWeight: '20 g' })
    const r = await podgladSzablonu(a, { kindId: tyl.id, productId: p.id, data: '2027-06-30', partia: 'A1' }, { now: T1 })
    if (!r.ok) throw new Error(r.message)
    expect(await tekstPdf(r.pdf)).toContain('Najlepiej spożyć przed: 30.06.2027')
    expect(await listaProduktu(a, p.id)).toHaveLength(0)
    const brak = await podgladSzablonu(a, { kindId: tyl.id, productId: (await produkt(a)).id, data: '2027-06-30' }, { now: T1 })
    expect(brak.ok).toBe(false)
  })

  it('druga firma nie generuje dla cudzych produktów', async () => {
    const { tyl } = await slownik(a)
    const { tyl: tylB } = await slownik(b)
    const pA = await produkt(a, { labelText: 'Skład: składnik 1' })
    const r = await generujZSzablonu(b, { kindId: tylB.id, zakres: { productIds: [pA.id] }, data: '2027-06-30', actorId: USER }, { env: ENV, now: T1 })
    expect(r).toMatchObject({ ok: true, wygenerowano: 0, pominieto: 1 })
    // rodzaj firmy A niewidoczny dla firmy B
    expect((await generujZSzablonu(b, { kindId: tyl.id, zakres: { productIds: [pA.id] }, data: '2027-06-30', actorId: USER }, { env: ENV, now: T1 })).ok).toBe(false)
    expect(await listaProduktu(a, pA.id)).toHaveLength(0)
    expect(await b.productPrintFile.count()).toBe(0)
  })

  it('ręczne wgranie po generowaniu: plik bez daty i bez znacznika „z szablonu”', async () => {
    const { tyl } = await slownik(a)
    const p = await produkt(a, { labelText: 'Skład: składnik 1' })
    await generujZSzablonu(a, { kindId: tyl.id, zakres: { productIds: [p.id] }, data: '2027-06-30', partia: '3', actorId: USER }, { env: ENV, now: T1 })
    const w = await dodajPlik(a, { productId: p.id, kindId: tyl.id, fileName: 'Własna.pdf', bytes: await pdfTestowy(), actorId: USER }, { env: ENV, now: T2 })
    if (!w.ok) throw new Error(w.message)
    expect(w.plik).toMatchObject({ generated: false, labelDate: null, labelBatch: null })
    expect(w.zarchiwizowany).not.toBeNull()
  })
})

describe('etykieta jak prawdziwa: data miesięczna, własny tytuł, sposób przygotowania, przycięcie', () => {
  const PRZYGOTOWANIE = 'Sposób przygotowania:\n1. krok pierwszy\n2. krok drugi\n3. krok trzeci'
  async function rodzajMiesieczny(db: PrismaClient) {
    await zapiszRodzaje(
      db,
      [rodzaj('Etykieta mała', { widthMm: 58, heightMm: 43, source: 'SZABLON', templateFooter: STOPKA, templateDateLabel: 'Data ważności', templateDateFormat: 'MIESIAC' })],
      USER,
    )
    const [k] = await listaRodzajow(db)
    return k!
  }

  it('ustawienia: format daty zapisany i w historii, pominięty = bez zmiany, zła wartość = błąd przy polu', async () => {
    const k = await rodzajMiesieczny(a)
    expect(k.templateDateFormat).toBe('MIESIAC')
    await zapiszRodzaje(a, [{ id: k.id, name: k.name, defaultCopies: 1, role: null, widthMm: 58, heightMm: 43 }], USER)
    expect((await listaRodzajow(a))[0]!.templateDateFormat).toBe('MIESIAC')
    const wpis = await a.auditLog.findFirst({ where: { entity: 'PrintFileKind' }, orderBy: { createdAt: 'asc' } })
    expect(JSON.stringify(wpis!.after)).toContain('"templateDateFormat":"MIESIAC"')
    const zly = zapiszRodzaje(a, [{ id: k.id, name: k.name, defaultCopies: 1, role: null, widthMm: 58, heightMm: 43, templateDateFormat: 'ROK' as never }], USER)
    await expect(zly).rejects.toBeInstanceOf(RodzajePlikowError)
    await expect(zly).rejects.toMatchObject({ pole: 'rodzaj-0-format-daty' })
    // nowy rodzaj bez podanego formatu: dzień, miesiąc i rok
    await zapiszRodzaje(a, [{ id: k.id, name: k.name, defaultCopies: 1, role: null, widthMm: 58, heightMm: 43 }, rodzaj('Druga', { widthMm: 58, heightMm: 43, source: 'SZABLON' })], USER)
    expect((await listaRodzajow(a)).find((x) => x.name === 'Druga')!.templateDateFormat).toBe('DZIEN')
  })

  it('format MIESIAC: labelDate „mm.rrrr”, nazwa pliku z miesiącem, PDF z własnym tytułem, składem, przygotowaniem, datą i stopką', async () => {
    const k = await rodzajMiesieczny(a)
    const p = await produkt(a, { labelTitle: 'Produkt A\nwariant pierwszy', labelText: 'Składniki: składnik 1, składnik 2', labelBrewing: PRZYGOTOWANIE })
    const r = await generujZSzablonu(a, { kindId: k.id, zakres: { productIds: [p.id] }, data: '2027-04', actorId: USER }, { env: ENV, now: T1 })
    if (!r.ok) throw new Error(r.message)
    expect(r).toMatchObject({ data: '04.2027', ostrzezenie: false, wygenerowano: 1, bledy: 0 })
    const [plik] = await listaProduktu(a, p.id)
    expect(plik).toMatchObject({ generated: true, labelDate: '04.2027', fileName: `Etykieta mała ${p.sku} 04.2027.pdf` })
    expect(Number(plik!.pageWidthMm)).toBe(58)
    const tekst = await tekstPdf((await czytajBajty(a, plik!.id, { env: ENV }))!.bytes)
    expect(tekst).toContain('Produkt A')
    expect(tekst).toContain('wariant pierwszy')
    expect(tekst).not.toContain(p.title)
    expect(tekst).toContain('Składniki: składnik 1, składnik 2')
    expect(tekst).toContain('Sposób przygotowania:')
    expect(tekst).toContain('3. krok trzeci')
    expect(tekst).toContain('Data ważności: 04.2027')
    expect(tekst).toContain('Producent: Firma Testowa')

    // bieżący miesiąc z ostrzeżeniem, poprzedni i pełna data = odmowa
    expect(await generujZSzablonu(a, { kindId: k.id, zakres: { productIds: [p.id] }, data: '2026-12', actorId: USER }, { env: ENV, now: T1 })).toMatchObject({ ok: true, ostrzezenie: true, data: '12.2026' })
    expect(await generujZSzablonu(a, { kindId: k.id, zakres: { productIds: [p.id] }, data: '2026-11', actorId: USER }, { env: ENV, now: T1 })).toEqual({ ok: false, message: MSG_DATA_MINELA })
    expect(await generujZSzablonu(a, { kindId: k.id, zakres: { productIds: [p.id] }, data: '2027-04-30', actorId: USER }, { env: ENV, now: T1 })).toEqual({ ok: false, message: MSG_ZLY_MIESIAC })
    // podgląd też w formacie miesiąca
    const pod = await podgladSzablonu(a, { kindId: k.id, productId: p.id, data: '2027-04' }, { now: T1 })
    expect(pod).toMatchObject({ ok: true, data: '04.2027', przycieto: false })
  })

  it('pusty tytuł etykiety = nazwa produktu', async () => {
    const k = await rodzajMiesieczny(a)
    const p = await produkt(a, { labelTitle: '   ', labelText: 'Składniki: składnik 1' })
    const r = await generujZSzablonu(a, { kindId: k.id, zakres: { productIds: [p.id] }, data: '2027-04', actorId: USER }, { env: ENV, now: T1 })
    expect(r).toMatchObject({ ok: true, wygenerowano: 1 })
    const [plik] = await listaProduktu(a, p.id)
    expect(await tekstPdf((await czytajBajty(a, plik!.id, { env: ENV }))!.bytes)).toContain(p.title)
  })

  it('tekst nie mieści się: status „blad” z komunikatem, plik nie przypięty, poprzedni plik zostaje; inne produkty idą dalej; podgląd pokazuje przycięcie', async () => {
    const k = await rodzajMiesieczny(a)
    const ok = await produkt(a, { labelText: 'Składniki: składnik 1' })
    const dlugi = await produkt(a, { labelText: 'Składniki: składnik 1' })
    const pierwsze = await generujZSzablonu(a, { kindId: k.id, zakres: { productIds: [dlugi.id] }, data: '2027-04', actorId: USER }, { env: ENV, now: T1 })
    expect(pierwsze).toMatchObject({ ok: true, wygenerowano: 1 })
    await a.product.update({ where: { id: dlugi.id }, data: { labelText: `Składniki: ${'składnik długi, '.repeat(110)}koniec`.slice(0, 2000), labelBrewing: PRZYGOTOWANIE } })

    const r = await generujZSzablonu(a, { kindId: k.id, zakres: { productIds: [ok.id, dlugi.id] }, data: '2027-05', actorId: USER }, { env: ENV, now: T2 })
    if (!r.ok) throw new Error(r.message)
    expect(r).toMatchObject({ wygenerowano: 1, bledy: 1 })
    expect(r.wyniki.find((w) => w.productId === dlugi.id)).toMatchObject({ status: 'blad', message: MSG_PRZYCIETO })
    const pliki = await listaProduktu(a, dlugi.id, { zArchiwum: true })
    expect(pliki).toHaveLength(1)
    expect(pliki[0]).toMatchObject({ active: true, labelDate: '04.2027' })

    const pod = await podgladSzablonu(a, { kindId: k.id, productId: dlugi.id, data: '2027-05' }, { now: T2 })
    expect(pod).toMatchObject({ ok: true, przycieto: true })
  })

  it('plik z datą miesięczną przechodzi CHECK w bazie i ręczny zapis metadanych', async () => {
    const k = await rodzajMiesieczny(a)
    const p = await produkt(a)
    const z = await dodajPlik(a, { productId: p.id, kindId: k.id, fileName: 'a.pdf', bytes: await pdfTestowy(), actorId: USER, generated: true, labelDate: '04.2027' }, { env: ENV, now: T1 })
    expect(z.ok).toBe(true)
    const zly = await dodajPlik(a, { productId: p.id, kindId: k.id, fileName: 'b.pdf', bytes: await pdfTestowy(), actorId: USER, generated: true, labelDate: '4.2027' }, { env: ENV, now: T2 })
    expect(zly.ok).toBe(false)
  })
})

describe('pola produktu na etykietę', () => {
  it('karta: zapis składu i masy z historią zmian, limity', async () => {
    const p = await produkt(a)
    const r = await edytujProdukt(a, p.id, { etykieta_sklad: 'Skład: składnik 1\r\nskładnik 2', etykieta_masa: ' 50  g ' }, USER)
    expect(r.ok).toBe(true)
    const po = await a.product.findUniqueOrThrow({ where: { id: p.id } })
    expect(po).toMatchObject({ labelText: 'Skład: składnik 1\nskładnik 2', labelNetWeight: '50 g' })
    const wpis = await a.auditLog.findFirst({ where: { entity: 'Product', entityId: p.id }, orderBy: { createdAt: 'desc' } })
    expect(wpis!.before).toMatchObject({ labelText: null, labelNetWeight: null })
    expect(wpis!.after).toMatchObject({ labelText: 'Skład: składnik 1\nskładnik 2', labelNetWeight: '50 g' })

    const zaDlugi = await edytujProdukt(a, p.id, { etykieta_sklad: 'x'.repeat(2001) }, USER)
    expect(zaDlugi).toMatchObject({ ok: false, field: 'etykieta_sklad' })
    expect(await edytujProdukt(a, p.id, { etykieta_masa: 'x'.repeat(41) }, USER)).toMatchObject({ ok: false, field: 'etykieta_masa' })
    // puste pole czyści wartość
    expect((await edytujProdukt(a, p.id, { etykieta_masa: '' }, USER)).ok).toBe(true)
    expect((await a.product.findUniqueOrThrow({ where: { id: p.id } })).labelNetWeight).toBeNull()
  })

  it('CSV: eksport i import kolumn „Skład na etykietę” i „Masa netto na etykiecie”, brak kolumny = bez zmian', async () => {
    const p = await produkt(a, { labelText: 'Skład: składnik 1', labelNetWeight: '50 g' })
    const eks = await eksportCsv(a)
    const [naglowek, wiersz] = eks.tekst.replace(/^﻿/, '').split(/\r?\n/)
    expect(naglowek).toContain('Skład na etykietę;Masa netto na etykiecie')
    expect(wiersz).toContain('Skład: składnik 1;50 g')

    const imp = await importCsv(a, `SKU;Skład na etykietę;Masa netto na etykiecie\n${p.sku};"Skład: składnik 2\nskładnik 3";100 g\n`, USER, { hasWfirma: false })
    expect(imp).toMatchObject({ zmienione: 1, bledy: [] })
    expect(await a.product.findUniqueOrThrow({ where: { id: p.id } })).toMatchObject({ labelText: 'Skład: składnik 2\nskładnik 3', labelNetWeight: '100 g' })

    const bez = await importCsv(a, `SKU;Nazwa\n${p.sku};Produkt nowy\n`, USER, { hasWfirma: false })
    expect(bez).toMatchObject({ zmienione: 1, bledy: [] })
    expect(await a.product.findUniqueOrThrow({ where: { id: p.id } })).toMatchObject({ title: 'Produkt nowy', labelText: 'Skład: składnik 2\nskładnik 3', labelNetWeight: '100 g' })
  })
  it('CSV: kolumny „Tytuł na etykiecie” i „Sposób przygotowania na etykiecie”; akapity (nowe linie w cudzysłowach) przechodzą eksport i import', async () => {
    const p = await produkt(a, { labelText: 'Składniki: składnik 1', labelTitle: 'Produkt A\nwariant pierwszy', labelBrewing: 'Sposób przygotowania:\n1. krok "pierwszy"\n2. krok drugi' })
    const eks = await eksportCsv(a)
    expect(eks.tekst).toContain('Tytuł na etykiecie;Sposób przygotowania na etykiecie')
    expect(eks.tekst).toContain('"Produkt A\nwariant pierwszy";"Sposób przygotowania:\n1. krok ""pierwszy""\n2. krok drugi"')

    // eksport zaimportowany z powrotem nic nie zmienia w tych polach
    await a.product.update({ where: { id: p.id }, data: { labelTitle: null, labelBrewing: null } })
    const zwrot = await importCsv(a, eks.tekst, USER, { hasWfirma: false })
    expect(zwrot).toMatchObject({ bledy: [] })
    expect(await a.product.findUniqueOrThrow({ where: { id: p.id } })).toMatchObject({ labelTitle: 'Produkt A\nwariant pierwszy', labelBrewing: 'Sposób przygotowania:\n1. krok "pierwszy"\n2. krok drugi' })

    const imp = await importCsv(a, `SKU;Tytuł na etykiecie;Sposób przygotowania na etykiecie\r\n${p.sku};Produkt B;"Temperatura: 80°C\r\n1. krok"\r\n`, USER, { hasWfirma: false })
    expect(imp).toMatchObject({ zmienione: 1, bledy: [] })
    expect(await a.product.findUniqueOrThrow({ where: { id: p.id } })).toMatchObject({ labelTitle: 'Produkt B', labelBrewing: 'Temperatura: 80°C\n1. krok' })
    const zaDlugi = await importCsv(a, `SKU;Tytuł na etykiecie\n${p.sku};${'x'.repeat(121)}\n`, USER, { hasWfirma: false })
    expect('bledy' in zaDlugi && zaDlugi.bledy.length).toBe(1)
  })
})
