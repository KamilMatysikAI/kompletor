// Etykieta zestawu ze składników i generowanie w wyglądzie kolorowym: zestaw bez własnego składu dostaje pozycje ze
// składników (wygląd prosty: akapity „Nazwa: skład (80°C)”, kolorowy: pozycje z kropką i temperaturą), składnik bez
// składu = pominięcie z SKU, logo i tło rodzaju czytane raz (brakujący albo podmieniony plik = odmowa całości, nic nie
// zostaje przypięte), znak bez glifu z SKU składnika, nieaktualność po zmianie składu składnika i wyglądu rodzaju,
// stała liczba zapytań. Dane fikcyjne.
import type { PrismaClient } from '@prisma/client'
import sharp from 'sharp'
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs'
import { afterAll, beforeEach, describe, expect, it } from 'vitest'
import { MSG_SKLADNIKI_BEZ_SKLADU } from '@/lib/produkty/etykieta-zestawu'
import { czytajBajty, listaProduktu, listaRodzajow, type RodzajWejscie, zapiszRodzaje } from '@/lib/produkty/pliki-druku'
import { zapiszObrazRodzaju } from '@/lib/produkty/pliki-druku-obrazy'
import { generujZSzablonu, podgladSzablonu, stanEtykiet } from '@/lib/produkty/pliki-druku-szablon'
import { policzZapytania } from './licznik-zapytan'
import { ORG_A, testDb, testSystemDb, truncateAll } from './db'

const a = testDb()
const sys = testSystemDb()
const USER = 'uzytkownik-testowy-zestaw'
const ENV = { MAGAZYN_PLIKOW: 'baza' }
const T1 = new Date('2026-12-15T10:00:00Z')
const DATA = '2027-06-30'

afterAll(async () => {
  await a.$disconnect()
})
beforeEach(async () => {
  await truncateAll()
})

const png = (w = 60, h = 30) => sharp({ create: { width: w, height: h, channels: 4, background: { r: 120, g: 180, b: 90, alpha: 1 } } }).png().toBuffer()
const jpg = (w = 76, h = 51) => sharp({ create: { width: w, height: h, channels: 3, background: { r: 250, g: 245, b: 230 } } }).jpeg({ quality: 80 }).toBuffer()

async function tekstPdf(pdf: Buffer): Promise<string> {
  const zadanie = getDocument({ data: new Uint8Array(pdf), useSystemFonts: false })
  const dok = await zadanie.promise
  const strony: string[] = []
  for (let i = 1; i <= dok.numPages; i++) {
    const t = await (await dok.getPage(i)).getTextContent()
    strony.push(t.items.map((x) => ('str' in x ? x.str : '')).join(' '))
  }
  await zadanie.destroy()
  return strony.join(' ')
}
/** Tekst bez odstępów: łamanie linii i podział na kawałki nie zmienia porównania. */
const bezOdstepow = (t: string) => t.replace(/\s+/g, '')

const rodzaj = (name: string, p: Partial<RodzajWejscie> = {}): RodzajWejscie => ({ id: null, name, defaultCopies: 1, role: null, widthMm: 76, heightMm: 51, source: 'SZABLON', ...p })

async function rodzajSzablonu(db: PrismaClient, p: Partial<RodzajWejscie> = {}) {
  await zapiszRodzaje(db, [rodzaj('Etykieta zestawu', { templateFooter: 'Producent: Firma Testowa', templateDateLabel: 'Najlepiej spożyć przed', ...p })], USER, T1)
  return (await listaRodzajow(db))[0]!
}

let nr = 0
type DaneProduktu = { labelText?: string | null; labelBrewing?: string | null; labelShortName?: string | null; labelDotColor?: string | null; labelTitle?: string | null; labelNetWeight?: string | null }
async function produkt(db: PrismaClient, dane: DaneProduktu = {}, kind: 'STOCKED' | 'BUNDLE' = 'STOCKED') {
  nr++
  const sku = `ZES-${String(nr).padStart(3, '0')}`
  return db.product.create({ data: { sku, kind, unit: 'SZT', nameAccounting: `Produkt ${nr}`, title: `Produkt ${nr}`, ...dane } })
}

/** Zestaw z trzema składnikami (jeden ×2), bez własnego składu. */
async function zestawTrzech(db: PrismaClient) {
  const s1 = await produkt(db, { labelText: 'Składniki: cukier, aromat cytrynowy', labelBrewing: '1. zalej wodą 80°C\n2. parz 3 minuty', labelShortName: 'Produkt pierwszy', labelDotColor: '#F3D95A' })
  const s2 = await produkt(db, { labelText: 'skrobia, mąka, płatki owsiane', labelBrewing: 'Zalej wodą 95 °C.', labelShortName: 'Produkt drugi', labelDotColor: '#F0A3BE' })
  const s3 = await produkt(db, { labelText: 'skrobia, kakao', labelBrewing: 'Zalej wrzątkiem.', labelTitle: 'Produkt trzeci' })
  const z = await produkt(db, { labelTitle: 'Zestaw trzech', labelBrewing: '1. włóż do kubka\n2. zalej wodą', labelNetWeight: '120 g' }, 'BUNDLE')
  await db.bundleComponent.createMany({
    data: [
      { bundleId: z.id, componentId: s3.id, qtyBase: 1 },
      { bundleId: z.id, componentId: s1.id, qtyBase: 2 },
      { bundleId: z.id, componentId: s2.id, qtyBase: 1 },
    ],
  })
  return { z, s1, s2, s3 }
}

async function pdfProduktu(db: PrismaClient, productId: string): Promise<Buffer> {
  const [plik] = await listaProduktu(db, productId)
  const odczyt = await czytajBajty(db, plik!.id, { env: ENV })
  return odczyt!.bytes
}

async function kolorowyZObrazami(db: PrismaClient) {
  const k = await rodzajSzablonu(db, { templateLook: 'KOLOROWY', templateOverline: 'W tym pudełku', templateAccentColor: '#BFD15C', templateRightFreeMm: 12 })
  const rl = await zapiszObrazRodzaju(db, { kindId: k.id, ktory: 'logo', bytes: await png(), actorId: USER }, { env: ENV, now: T1 })
  const rt = await zapiszObrazRodzaju(db, { kindId: k.id, ktory: 'tlo', bytes: await jpg(), actorId: USER }, { env: ENV, now: T1 })
  if (!rl.ok || !rt.ok) throw new Error('zapis obrazu nie przeszedł')
  return { k, logo: rl.klucz, tlo: rt.klucz }
}

describe('zestaw w wyglądzie prostym', () => {
  it('pozycje ze składników jako akapity, kolejność po SKU, „2 × nazwa”, temperatury; ostrzeżenie z SKU przy braku temperatury', async () => {
    const k = await rodzajSzablonu(a)
    const { z, s1, s2, s3 } = await zestawTrzech(a)
    const r = await generujZSzablonu(a, { kindId: k.id, zakres: { productIds: [z.id] }, data: DATA, actorId: USER }, { env: ENV, now: T1 })
    if (!r.ok) throw new Error(r.message)
    const w = r.wyniki[0]!
    expect(w.status).toBe('wygenerowano')
    if (w.status !== 'wygenerowano') return
    expect(w.ostrzezenia).toEqual(expect.arrayContaining([expect.stringMatching(new RegExp(`^${s3.sku}: brak temperatury`))]))
    const t = bezOdstepow(await tekstPdf(await pdfProduktu(a, z.id)))
    for (const linia of ['2 × Produkt pierwszy: cukier, aromat cytrynowy (80°C)', 'Produkt drugi: skrobia, mąka, płatki owsiane (95°C)', 'Produkt trzeci: skrobia, kakao']) expect(t).toContain(bezOdstepow(linia))
    expect(t).not.toContain('Składniki:')
    // kolejność po SKU składników
    const poz = [s1, s2, s3].map((s) => t.indexOf(bezOdstepow(s === s1 ? 'Produkt pierwszy' : s === s2 ? 'Produkt drugi' : 'Produkt trzeci')))
    expect(poz).toEqual([...poz].sort((x, y) => x - y))
  })

  it('składnik bez składu (np. pudełko) = zestaw pominięty z SKU, nic nie przypięte; własny skład zestawu ma pierwszeństwo', async () => {
    const k = await rodzajSzablonu(a)
    const { z } = await zestawTrzech(a)
    const pudelko = await produkt(a, {})
    await a.bundleComponent.create({ data: { bundleId: z.id, componentId: pudelko.id, qtyBase: 1 } })
    const r = await generujZSzablonu(a, { kindId: k.id, zakres: { productIds: [z.id] }, data: DATA, actorId: USER }, { env: ENV, now: T1 })
    if (!r.ok) throw new Error(r.message)
    expect(r.wyniki[0]).toMatchObject({ status: 'pominieto', poprzedniPlik: null })
    const powod = (r.wyniki[0] as { powod: string }).powod
    expect(powod.startsWith(MSG_SKLADNIKI_BEZ_SKLADU)).toBe(true)
    expect(powod).toContain(pudelko.sku)
    expect(await listaProduktu(a, z.id)).toHaveLength(0)
    expect((await podgladSzablonu(a, { kindId: k.id, productId: z.id, data: DATA }, { now: T1 })) as { message?: string }).toMatchObject({ ok: false, message: powod })

    await a.product.update({ where: { id: z.id }, data: { labelText: 'Skład własny zestawu: wszystko razem' } })
    const r2 = await generujZSzablonu(a, { kindId: k.id, zakres: { productIds: [z.id] }, data: DATA, actorId: USER }, { env: ENV, now: T1 })
    if (!r2.ok) throw new Error(r2.message)
    expect(r2.wyniki[0]!.status).toBe('wygenerowano')
    const t = bezOdstepow(await tekstPdf(await pdfProduktu(a, z.id)))
    expect(t).toContain(bezOdstepow('wszystko razem'))
    expect(t).not.toContain(bezOdstepow('aromat cytrynowy'))
  })

  it('znak bez glifu w składzie składnika: błąd z SKU składnika', async () => {
    const k = await rodzajSzablonu(a)
    const { z, s2 } = await zestawTrzech(a)
    await a.product.update({ where: { id: s2.id }, data: { labelText: 'skrobia, β-karoten' } })
    const r = await generujZSzablonu(a, { kindId: k.id, zakres: { productIds: [z.id] }, data: DATA, actorId: USER }, { env: ENV, now: T1 })
    if (!r.ok) throw new Error(r.message)
    expect(r.wyniki[0]).toMatchObject({ status: 'blad', rodzaj: 'znak', bezGlifu: [{ pole: 'sklad', znak: 'β', sku: s2.sku }] })
    expect((r.wyniki[0] as { message: string }).message).toContain(`składnika ${s2.sku}`)
  })
})

describe('wygląd kolorowy', () => {
  it('zestaw: PDF ze składami wszystkich składników, logo i tło czytane raz, kolejny produkt pojedynczy = jedna pozycja', async () => {
    const { k } = await kolorowyZObrazami(a)
    const { z } = await zestawTrzech(a)
    const pojedynczy = await produkt(a, { labelText: 'Składniki: woda, sól', labelBrewing: 'Zalej wodą 70-80°C.', labelShortName: 'Krótka nazwa', labelTitle: 'Tytuł pojedynczy' })
    const r = await generujZSzablonu(a, { kindId: k.id, zakres: { productIds: [z.id, pojedynczy.id] }, data: DATA, actorId: USER }, { env: ENV, now: T1 })
    if (!r.ok) throw new Error(r.message)
    expect(r.wyniki.map((w) => w.status)).toEqual(['wygenerowano', 'wygenerowano'])
    const t = bezOdstepow(await tekstPdf(await pdfProduktu(a, z.id)))
    for (const s of ['cukier, aromat cytrynowy', 'skrobia, mąka, płatki owsiane', 'skrobia, kakao', '2 × Produkt pierwszy', 'Produkt drugi', 'Produkt trzeci', '80°C', '95°C', 'Zestaw trzech']) expect(t).toContain(bezOdstepow(s))
    const tp = bezOdstepow(await tekstPdf(await pdfProduktu(a, pojedynczy.id)))
    expect(tp).toContain(bezOdstepow('Krótka nazwa'))
    expect(tp).toContain(bezOdstepow('woda, sól'))
    expect(tp).toContain('70-80°C')
    expect(tp).not.toContain('Składniki:')
    // podgląd tego samego zestawu
    const pg = await podgladSzablonu(a, { kindId: k.id, productId: z.id, data: DATA }, { env: ENV, now: T1 })
    expect(pg.ok).toBe(true)
  })

  it('podmienione logo albo brakujące tło = odmowa całości z miejscem naprawy, nic nie przypięte', async () => {
    const { k, logo, tlo } = await kolorowyZObrazami(a)
    const { z } = await zestawTrzech(a)
    const p = await produkt(a, { labelText: 'woda' })
    await sys.storedFile.update({ where: { organizationId_key: { organizationId: ORG_A, key: logo } }, data: { data: await png(61, 30) } })
    const r = await generujZSzablonu(a, { kindId: k.id, zakres: { productIds: [z.id, p.id] }, data: DATA, actorId: USER }, { env: ENV, now: T1 })
    expect(r.ok).toBe(false)
    if (r.ok) return
    expect(r.message).toContain('Pliku logo rodzaju „Etykieta zestawu”')
    expect(r.message).toContain('Ustawienia → Wysyłka i druk → Pliki do druku')
    expect(await a.productPrintFile.count()).toBe(0)
    await sys.storedFile.delete({ where: { organizationId_key: { organizationId: ORG_A, key: tlo } } })
    const r2 = await generujZSzablonu(a, { kindId: k.id, zakres: { productIds: [p.id] }, data: DATA, actorId: USER }, { env: ENV, now: T1 })
    expect(r2).toMatchObject({ ok: false, message: expect.stringContaining('Plików logo i tła rodzaju') })
    const pg = await podgladSzablonu(a, { kindId: k.id, productId: p.id, data: DATA }, { env: ENV, now: T1 })
    expect(pg).toMatchObject({ ok: false, message: expect.stringContaining('Plików logo i tła rodzaju') })
    expect(await a.productPrintFile.count()).toBe(0)
  })

  it('uszkodzony plik z poprawnym skrótem (np. wpisany do bazy ręcznie) = odmowa całości, nic nie przypięte', async () => {
    const { k, logo } = await kolorowyZObrazami(a)
    const p = await produkt(a, { labelText: 'woda' })
    const zly = Buffer.from('to nie jest obraz')
    const { createHash } = await import('node:crypto')
    await sys.storedFile.update({ where: { organizationId_key: { organizationId: ORG_A, key: logo } }, data: { data: zly } })
    await sys.printFileKind.update({ where: { id: k.id }, data: { templateLogoHash: createHash('sha256').update(zly).digest('hex') } })
    const r = await generujZSzablonu(a, { kindId: k.id, zakres: { productIds: [p.id] }, data: DATA, actorId: USER }, { env: ENV, now: T1 })
    expect(r).toMatchObject({ ok: false, message: expect.stringContaining('Logo:') })
    expect((r as { message: string }).message).toContain('Ustawienia → Wysyłka i druk → Pliki do druku')
    expect(await a.productPrintFile.count()).toBe(0)
  })

  it('znak bez glifu w składzie składnika: błąd z SKU składnika', async () => {
    const { k } = await kolorowyZObrazami(a)
    const { z, s3 } = await zestawTrzech(a)
    await a.product.update({ where: { id: s3.id }, data: { labelText: 'skrobia, β-karoten' } })
    const r = await generujZSzablonu(a, { kindId: k.id, zakres: { productIds: [z.id] }, data: DATA, actorId: USER }, { env: ENV, now: T1 })
    if (!r.ok) throw new Error(r.message)
    expect(r.wyniki[0]).toMatchObject({ status: 'blad', rodzaj: 'znak', bezGlifu: [{ pole: 'sklad', znak: 'β', pozycja: 2, sku: s3.sku }] })
  })
})

describe('nieaktualność i liczba zapytań', () => {
  it('zmiana składu, nazwy albo koloru składnika = zestaw nieaktualny; produkt zwykły bez zmian', async () => {
    const { k } = await kolorowyZObrazami(a)
    const { z, s1, s2 } = await zestawTrzech(a)
    const zwykly = await produkt(a, { labelText: 'woda' })
    const r = await generujZSzablonu(a, { kindId: k.id, zakres: { productIds: [z.id, zwykly.id] }, data: DATA, actorId: USER }, { env: ENV, now: T1 })
    if (!r.ok) throw new Error(r.message)
    const stan = async () => Object.fromEntries((await stanEtykiet(a, { kindIds: [k.id] })).map((s) => [s.productId, s.stan]))
    expect(await stan()).toEqual({ [z.id]: 'aktualna', [zwykly.id]: 'aktualna' })
    await a.product.update({ where: { id: s1.id }, data: { labelText: 'Składniki: cukier, aromat pomarańczowy' } })
    expect(await stan()).toEqual({ [z.id]: 'nieaktualna', [zwykly.id]: 'aktualna' })
    await a.product.update({ where: { id: s1.id }, data: { labelText: 'Składniki: cukier, aromat cytrynowy' } })
    expect((await stan())[z.id]).toBe('aktualna')
    await a.product.update({ where: { id: s2.id }, data: { labelDotColor: '#112233' } })
    expect((await stan())[z.id]).toBe('nieaktualna')
    await a.product.update({ where: { id: s2.id }, data: { labelDotColor: '#F0A3BE' } })
    expect((await stan())[z.id]).toBe('aktualna')
    // nowy składnik bez składu: zestaw nieaktualny (nie da się go teraz złożyć)
    const nowy = await produkt(a, {})
    await a.bundleComponent.create({ data: { bundleId: z.id, componentId: nowy.id, qtyBase: 1 } })
    expect((await stan())[z.id]).toBe('nieaktualna')
    await a.bundleComponent.delete({ where: { bundleId_componentId: { bundleId: z.id, componentId: nowy.id } } })
    expect((await stan())[z.id]).toBe('aktualna')
    // wygląd rodzaju: kolor akcentu i nowe logo
    await zapiszRodzaje(a, [rodzaj('Etykieta zestawu', { id: k.id, templateAccentColor: '#123456' })], USER, T1)
    expect(await stan()).toEqual({ [z.id]: 'nieaktualna', [zwykly.id]: 'nieaktualna' })
    await zapiszRodzaje(a, [rodzaj('Etykieta zestawu', { id: k.id, templateAccentColor: '#BFD15C' })], USER, T1)
    expect((await stan())[zwykly.id]).toBe('aktualna')
    await zapiszObrazRodzaju(a, { kindId: k.id, ktory: 'logo', bytes: await png(62, 30), actorId: USER }, { env: ENV, now: T1 })
    expect(await stan()).toEqual({ [z.id]: 'nieaktualna', [zwykly.id]: 'nieaktualna' })
  })

  it('wygląd prosty: zmiana składu składnika = zestaw nieaktualny; kolor kropki (niedrukowany) nie zmienia stanu', async () => {
    const k = await rodzajSzablonu(a)
    const { z, s1 } = await zestawTrzech(a)
    const r = await generujZSzablonu(a, { kindId: k.id, zakres: { productIds: [z.id] }, data: DATA, actorId: USER }, { env: ENV, now: T1 })
    if (!r.ok) throw new Error(r.message)
    const stan = async () => (await stanEtykiet(a, { productIds: [z.id] }))[0]!.stan
    expect(await stan()).toBe('aktualna')
    await a.product.update({ where: { id: s1.id }, data: { labelDotColor: '#000000' } })
    expect(await stan()).toBe('aktualna')
    await a.product.update({ where: { id: s1.id }, data: { labelBrewing: 'Zalej wodą 90°C' } })
    expect(await stan()).toBe('nieaktualna')
  })

  it('stanEtykiet i generowanie: liczba zapytań nie rośnie z liczbą produktów', async () => {
    const { k } = await kolorowyZObrazami(a)
    const zestawy = [] as string[]
    for (let i = 0; i < 6; i++) zestawy.push((await zestawTrzech(a)).z.id)
    const gen1 = await policzZapytania(() => generujZSzablonu(a, { kindId: k.id, zakres: { productIds: zestawy.slice(0, 1) }, data: DATA, actorId: USER }, { env: ENV, now: T1 }))
    const gen5 = await policzZapytania(() => generujZSzablonu(a, { kindId: k.id, zakres: { productIds: zestawy.slice(1, 6) }, data: DATA, actorId: USER }, { env: ENV, now: T1 }))
    if (!gen1.wynik.ok || !gen5.wynik.ok) throw new Error('generowanie nie przeszło')
    expect(gen5.wynik.wygenerowano).toBe(5)
    const jeden = await policzZapytania(() => stanEtykiet(a, { productIds: zestawy.slice(0, 1) }))
    const szesc = await policzZapytania(() => stanEtykiet(a, { productIds: zestawy }))
    expect(jeden.wynik).toHaveLength(1)
    expect(szesc.wynik).toHaveLength(6)
    expect(szesc.zapytan).toBe(jeden.zapytan)
    // generowanie: zapytania przed pętlą zapisu stałe; zapis każdego pliku to osobna transakcja (dodajPlik)
    const naPlik = (gen5.zapytan - gen1.zapytan) / 4
    expect(gen1.zapytan - naPlik).toBeGreaterThan(0)
    expect(Number.isInteger(naPlik)).toBe(true)
  })
})
