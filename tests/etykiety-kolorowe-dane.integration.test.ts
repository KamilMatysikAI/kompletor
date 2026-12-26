// Etykiety kolorowe, warstwa danych: ustawienia wyglądu rodzaju (zapis, odczyt, pominięte pola bez zmian, odmowa złego
// koloru z nazwą rodzaju i pola), logo i tło rodzaju w magazynie firmy (PNG, JPG, nie-obraz i za duży plik odrzucone,
// druga firma nie widzi i nie zapisze, odpięcie bez kasowania, podmieniony albo brakujący plik = `brakPliku`), kolor
// kropki i krótka nazwa produktu na karcie i w CSV oraz CHECK-i migracji. Dane fikcyjne.
import type { PrismaClient } from '@prisma/client'
import sharp from 'sharp'
import { afterAll, beforeEach, describe, expect, it } from 'vitest'
import { eksportCsv, importCsv } from '@/lib/produkty/csv'
import { edytujProdukt } from '@/lib/produkty/karta'
import { listaRodzajow, MSG_BRAK_RODZAJU, RodzajePlikowError, type RodzajWejscie, zapiszRodzaje } from '@/lib/produkty/pliki-druku'
import { czytajObrazyRodzaju, MSG_NIE_SZABLON, skrotObrazu, usunObrazRodzaju, WPIS_OBRAZ_DODANY, WPIS_OBRAZ_ODPIETY, zapiszObrazRodzaju } from '@/lib/produkty/pliki-druku-obrazy'
import { koloryKrokowZPola, rodzajeZFormularza, ustawieniaRodzajow } from '@/lib/produkty/pliki-druku-ustawienia'
import { etykietaKolorowa } from '@/lib/wydruki/etykieta-kolorowa'
import zlib from 'node:zlib'
import { ORG_A, ORG_B, testDb, testSystemDb, truncateAll } from './db'

const a = testDb()
const b = testDb({ organizationId: ORG_B })
const sys = testSystemDb()
const USER = 'uzytkownik-testowy-etykiety'
const ENV = { MAGAZYN_PLIKOW: 'baza' }
const T1 = new Date('2026-12-15T10:00:00Z')
const T2 = new Date('2026-12-15T11:00:00Z')

afterAll(async () => {
  await a.$disconnect()
  await b.$disconnect()
})
beforeEach(async () => {
  await truncateAll()
})

const png = (w = 40, h = 20) => sharp({ create: { width: w, height: h, channels: 4, background: { r: 120, g: 180, b: 90, alpha: 1 } } }).png().toBuffer()
const jpg = (w = 40, h = 20) => sharp({ create: { width: w, height: h, channels: 3, background: { r: 250, g: 245, b: 230 } } }).jpeg({ quality: 80 }).toBuffer()

const rodzaj = (name: string, p: Partial<RodzajWejscie> = {}): RodzajWejscie => ({ id: null, name, defaultCopies: 1, role: null, widthMm: 76, heightMm: 51, source: 'SZABLON', ...p })

/** Rodzaj z szablonu „Etykieta zestawu” w firmie `db`. */
async function rodzajSzablonu(db: PrismaClient, p: Partial<RodzajWejscie> = {}) {
  await zapiszRodzaje(db, [rodzaj('Etykieta zestawu', p)], USER, T1)
  return (await listaRodzajow(db))[0]!
}

/** Kolory wypełnień (operator „scn” pdfkit) w kolejności rysowania, ze strumieni PDF. */
function wypelnieniaPdf(pdf: Buffer): string[] {
  const tekst = pdf.toString('latin1')
  const out: string[] = []
  for (const m of tekst.matchAll(/stream\r?\n([\s\S]*?)\r?\nendstream/g)) {
    let s = m[1]!
    try {
      s = zlib.inflateSync(Buffer.from(m[1]!, 'latin1')).toString('latin1')
    } catch {
      // strumień bez kompresji
    }
    for (const r of s.matchAll(/([\d.]+) ([\d.]+) ([\d.]+) scn/g)) out.push(`${r[1]} ${r[2]} ${r[3]}`)
  }
  return out
}

/** Kolor #RRGGBB w zapisie operatora „scn” (jak w wypelnieniaPdf). */
const rgPdf = (hex: string) => [1, 3, 5].map((i) => String(parseInt(hex.slice(i, i + 2), 16) / 255)).join(' ')

let nr = 0
async function produkt(db: PrismaClient) {
  nr++
  return db.product.create({ data: { sku: `KOL-${nr}`, kind: 'STOCKED', unit: 'SZT', nameAccounting: `Produkt ${nr}`, title: `Produkt ${nr}` } })
}

describe('wygląd kolorowy rodzaju: zapis i odczyt', () => {
  it('nowy rodzaj: PROSTY i puste pola; zapis pól kolorowych z normalizacją; odczyt na ekranie ustawień', async () => {
    const k0 = await rodzajSzablonu(a)
    expect(k0).toMatchObject({ templateLook: 'PROSTY', templateOverline: null, templateAccentColor: null, templateBackgroundColor: null, templateRightFreeMm: null, templateStepColors: [], templateLogoKey: null })
    await zapiszRodzaje(
      a,
      [
        rodzaj('Etykieta zestawu', {
          id: k0.id,
          templateLook: 'KOLOROWY',
          templateOverline: '  W tym​   pudełku ',
          templateAccentColor: 'bfd15c',
          templateBackgroundColor: ' #fafaf5 ',
          templateRightFreeMm: 18.25,
          templateStepColors: ['#aabbcc', '', 'DDEEFF'],
        }),
      ],
      USER,
      T2,
    )
    const k = (await listaRodzajow(a))[0]!
    expect(k).toMatchObject({ templateLook: 'KOLOROWY', templateOverline: 'W tym pudełku', templateAccentColor: '#BFD15C', templateBackgroundColor: '#FAFAF5', templateStepColors: ['#AABBCC', '', '#DDEEFF'] })
    expect(Number(k.templateRightFreeMm)).toBe(18.3)
    const ekran = await ustawieniaRodzajow(a)
    expect(ekran.rodzaje[0]).toMatchObject({
      templateLook: 'KOLOROWY',
      templateOverline: 'W tym pudełku',
      templateAccentColor: '#BFD15C',
      templateBackgroundColor: '#FAFAF5',
      templateRightFreeMm: 18.3,
      templateStepColors: ['#AABBCC', '', '#DDEEFF'],
      maLogo: false,
      maTlo: false,
    })
    const wpis = await a.auditLog.findFirst({ where: { entity: 'PrintFileKind' }, orderBy: { createdAt: 'desc' } })
    expect(wpis?.after).toMatchObject({ rodzaje: [{ templateLook: 'KOLOROWY', templateAccentColor: '#BFD15C', templateStepColors: ['#AABBCC', '', '#DDEEFF'] }] })
  })

  it('pominięte pola = bez zmian; pusty tekst czyści pole; pusta lista czyści kolory kroków', async () => {
    const k0 = await rodzajSzablonu(a, { templateLook: 'KOLOROWY', templateOverline: 'Napis', templateAccentColor: '#112233', templateBackgroundColor: '#445566', templateRightFreeMm: 10, templateStepColors: ['#778899'] })
    // zapis bez pól kolorowych (np. starszy formularz): nic się nie zmienia
    await zapiszRodzaje(a, [{ id: k0.id, name: 'Etykieta zestawu 2', defaultCopies: 2, role: null, widthMm: 76, heightMm: 51 }], USER, T2)
    const k1 = (await listaRodzajow(a))[0]!
    expect(k1).toMatchObject({ name: 'Etykieta zestawu 2', defaultCopies: 2, templateLook: 'KOLOROWY', templateOverline: 'Napis', templateAccentColor: '#112233', templateBackgroundColor: '#445566', templateStepColors: ['#778899'] })
    expect(Number(k1.templateRightFreeMm)).toBe(10)
    await zapiszRodzaje(a, [rodzaj('Etykieta zestawu 2', { id: k0.id, templateOverline: '  ', templateAccentColor: '', templateBackgroundColor: null, templateRightFreeMm: null, templateStepColors: [] })], USER, T2)
    const k2 = (await listaRodzajow(a))[0]!
    expect(k2).toMatchObject({ templateLook: 'KOLOROWY', templateOverline: null, templateAccentColor: null, templateBackgroundColor: null, templateRightFreeMm: null, templateStepColors: [] })
  })

  it('zły kolor, wygląd, napis, wolne miejsce albo za dużo kolorów kroków = odmowa z nazwą rodzaju i pola, nic nie zapisane', async () => {
    const k0 = await rodzajSzablonu(a)
    const proba = async (p: Partial<RodzajWejscie>) => {
      try {
        await zapiszRodzaje(a, [rodzaj('Etykieta zestawu', { id: k0.id }), rodzaj('Druga etykieta', p)], USER, T2)
      } catch (e) {
        expect(e).toBeInstanceOf(RodzajePlikowError)
        return { message: (e as RodzajePlikowError).message, pole: (e as RodzajePlikowError).pole }
      }
      throw new Error('zapis przeszedł')
    }
    expect(await proba({ templateAccentColor: '#12345' })).toEqual({ message: expect.stringContaining('„Druga etykieta”: kolor akcentu'), pole: 'rodzaj-1-kolor-akcentu' })
    expect(await proba({ templateBackgroundColor: 'biały' })).toEqual({ message: expect.stringContaining('„Druga etykieta”: kolor tła'), pole: 'rodzaj-1-kolor-tla' })
    expect(await proba({ templateStepColors: ['#112233', 'zielony'] })).toEqual({ message: expect.stringContaining('„Druga etykieta”: kolory kroków'), pole: 'rodzaj-1-kolory-krokow' })
    expect(await proba({ templateStepColors: ['#111111', '#222222', '#333333', '#444444', '#555555'] })).toMatchObject({ pole: 'rodzaj-1-kolory-krokow' })
    expect(await proba({ templateLook: 'NEONOWY' as never })).toMatchObject({ pole: 'rodzaj-1-wyglad' })
    expect(await proba({ templateOverline: 'x'.repeat(61) })).toMatchObject({ pole: 'rodzaj-1-napis' })
    expect(await proba({ templateRightFreeMm: 200.1 })).toMatchObject({ pole: 'rodzaj-1-wolne-z-prawej' })
    expect(await proba({ templateRightFreeMm: -1 })).toMatchObject({ pole: 'rodzaj-1-wolne-z-prawej' })
    expect(await proba({ templateRightFreeMm: NaN })).toMatchObject({ pole: 'rodzaj-1-wolne-z-prawej' })
    expect((await listaRodzajow(a)).map((k) => k.name)).toEqual(['Etykieta zestawu'])
  })

  it('wolne miejsce z prawej najwyżej połowa szerokości etykiety, także przy zmianie samego wymiaru (przegląd r1, W3)', async () => {
    const k0 = await rodzajSzablonu(a, { templateLook: 'KOLOROWY', templateRightFreeMm: 38 })
    expect(Number(k0.templateRightFreeMm)).toBe(38)
    const blad = async (p: Partial<RodzajWejscie>) => {
      try {
        await zapiszRodzaje(a, [rodzaj('Etykieta zestawu', { id: k0.id, ...p })], USER, T2)
      } catch (e) {
        expect(e).toBeInstanceOf(RodzajePlikowError)
        return { message: (e as RodzajePlikowError).message, pole: (e as RodzajePlikowError).pole }
      }
      throw new Error('zapis przeszedł')
    }
    expect(await blad({ templateRightFreeMm: 72 })).toEqual({ message: expect.stringContaining('najwyżej połowa szerokości etykiety (do 38 mm przy 76 mm)'), pole: 'rodzaj-0-wolne-z-prawej' })
    expect(await blad({ templateRightFreeMm: 38.1 })).toMatchObject({ pole: 'rodzaj-0-wolne-z-prawej' })
    // pole pominięte (bez zmiany), ale etykieta zwężona: zapisane 38 mm to więcej niż połowa 60 mm
    expect(await blad({ widthMm: 60 })).toMatchObject({ pole: 'rodzaj-0-wolne-z-prawej' })
    expect(Number((await listaRodzajow(a))[0]!.templateRightFreeMm)).toBe(38)
    await zapiszRodzaje(a, [rodzaj('Etykieta zestawu', { id: k0.id, widthMm: 60, templateRightFreeMm: 30 })], USER, T2)
    expect(Number((await listaRodzajow(a))[0]!.templateRightFreeMm)).toBe(30)
    // wygląd prosty i gotowy PDF: pole jest ukryte, więc wartość nie blokuje zapisu; powrót do kolorowego znów ją sprawdza
    await zapiszRodzaje(a, [rodzaj('Etykieta zestawu', { id: k0.id, templateLook: 'PROSTY', widthMm: 58, templateRightFreeMm: 30 })], USER, T2)
    await zapiszRodzaje(a, [rodzaj('Etykieta zestawu', { id: k0.id, source: 'PLIK', templateLook: 'KOLOROWY', widthMm: 58, templateRightFreeMm: 30 })], USER, T2)
    expect(Number((await listaRodzajow(a))[0]!.widthMm)).toBe(58)
    expect(await blad({ templateLook: 'KOLOROWY', widthMm: 58 })).toMatchObject({ pole: 'rodzaj-0-wolne-z-prawej' })
  })

  it('kolory kroków zachowują pozycję: formularz „,,#AABBCC” → zapis → odczyt → rysunek z kolorem tylko w kroku 3 (przegląd r1, W4)', async () => {
    const k0 = await rodzajSzablonu(a)
    const f = new FormData()
    for (const [k, v] of [
      ['rodzaj-id', k0.id],
      ['rodzaj-nazwa', 'Etykieta zestawu'],
      ['rodzaj-kopie', '1'],
      ['rodzaj-rola', ''],
      ['rodzaj-szerokosc', '76'],
      ['rodzaj-wysokosc', '51'],
      ['rodzaj-zrodlo', 'SZABLON'],
      ['rodzaj-wyglad', 'KOLOROWY'],
      ['rodzaj-kolor-akcentu', '#BFD15C'],
      ['rodzaj-kolory-krokow', ',,#aabbcc'],
    ])
      f.append(k!, v!)
    await zapiszRodzaje(a, rodzajeZFormularza(f), USER, T2)
    const ekran = await ustawieniaRodzajow(a)
    expect(ekran.rodzaje[0]!.templateStepColors).toEqual(['', '', '#AABBCC'])
    // rysunek: kroki 1, 2 i 4 w odcieniach akcentu (jak bez kolorów), krok 3 w #AABBCC
    const dane = {
      tytul: 'Zestaw',
      pozycje: [{ nazwa: 'Produkt', sklad: 'woda', temperatura: '80°C', kolor: null }],
      przygotowanie: '1. raz\n2. dwa\n3. trzy\n4. cztery',
      data: '06.2027',
      podpisDaty: 'Data ważności',
    }
    const o = { szerokoscMm: 76, wysokoscMm: 51, utworzono: T2 }
    const kolory = async (koloryKrokow: string[] | null) => {
      const r = await etykietaKolorowa(dane, { ...o, wyglad: { kolorAkcentu: '#BFD15C', koloryKrokow } })
      expect(r.ostrzezenia.join(' ')).not.toContain('Kolor kroku')
      return wypelnieniaPdf(r.pdf)
    }
    const odcienie = await kolory(null)
    const zapisane = await kolory(ekran.rodzaje[0]!.templateStepColors)
    // jedyna różnica: kółko kroku 3 — w rysunku bez kolorów odcień akcentu 0,32 (#EBF0CB), w zapisanym #AABBCC
    expect(zapisane).toHaveLength(odcienie.length)
    const inne = zapisane.flatMap((k, i) => (k !== odcienie[i] ? [[odcienie[i], k]] : []))
    expect(inne).toEqual([[rgPdf('#EBF0CB'), rgPdf('#AABBCC')]])
    // formularz bez zmiany kolorów oddaje te same pozycje (pola ukryte: „,,#AABBCC”)
    expect(koloryKrokowZPola(['', '', '#AABBCC'].join(',').replace(/,+$/, ''))).toEqual(['', '', '#AABBCC'])
    expect(koloryKrokowZPola('#111111,,,')).toEqual(['#111111'])
    expect(koloryKrokowZPola('')).toEqual([])
  })

  it('formularz ustawień: pola kolorowe tylko, gdy formularz je wysłał; kolory kroków po przecinku albo spacji', async () => {
    const f = new FormData()
    for (const [k, v] of [
      ['rodzaj-id', ''],
      ['rodzaj-nazwa', 'X'],
      ['rodzaj-kopie', '1'],
      ['rodzaj-rola', ''],
      ['rodzaj-szerokosc', '76'],
      ['rodzaj-wysokosc', '51'],
      ['rodzaj-wyglad', 'KOLOROWY'],
      ['rodzaj-napis', 'W tym pudełku'],
      ['rodzaj-kolor-akcentu', '#bfd15c'],
      ['rodzaj-kolor-tla', ''],
      ['rodzaj-wolne-z-prawej', '12,5'],
      ['rodzaj-kolory-krokow', '#111111, #222222;#333333  #444444'],
    ])
      f.append(k!, v!)
    expect(rodzajeZFormularza(f)).toEqual([
      {
        id: null,
        name: 'X',
        defaultCopies: 1,
        role: null,
        widthMm: 76,
        heightMm: 51,
        templateLook: 'KOLOROWY',
        templateOverline: 'W tym pudełku',
        templateAccentColor: '#bfd15c',
        templateBackgroundColor: '',
        templateRightFreeMm: 12.5,
        templateStepColors: ['#111111', '#222222', '#333333', '#444444'],
      },
    ])
    const bez = new FormData()
    for (const [k, v] of [['rodzaj-nazwa', 'Y'], ['rodzaj-kopie', '1']]) bez.append(k!, v!)
    expect(rodzajeZFormularza(bez)[0]).not.toHaveProperty('templateLook')
    expect(rodzajeZFormularza(bez)[0]).not.toHaveProperty('templateStepColors')
  })

  it('zapiszRodzaje nie rusza logo ani tła', async () => {
    const k0 = await rodzajSzablonu(a)
    const r = await zapiszObrazRodzaju(a, { kindId: k0.id, ktory: 'logo', bytes: await png(), actorId: USER }, { env: ENV, now: T1 })
    expect(r.ok).toBe(true)
    await zapiszRodzaje(a, [rodzaj('Etykieta zestawu', { id: k0.id, templateLook: 'KOLOROWY' })], USER, T2)
    const k = (await listaRodzajow(a))[0]!
    expect(k.templateLogoKey).toBe(r.ok ? r.klucz : '')
    expect(k.templateLogoHash).toBe(r.ok ? r.skrot : '')
    expect((await ustawieniaRodzajow(a)).rodzaje[0]).toMatchObject({ maLogo: true, maTlo: false })
  })
})

describe('logo i tło rodzaju', () => {
  it('PNG jako logo (bajt w bajt) i JPG jako tło (zapisany od nowa): zapis w magazynie firmy ze skrótem zapisanych bajtów, odczyt, wpis w historii', async () => {
    const k0 = await rodzajSzablonu(a)
    const logo = await png(120, 60)
    const tlo = await jpg(300, 200)
    const rl = await zapiszObrazRodzaju(a, { kindId: k0.id, ktory: 'logo', bytes: logo, actorId: USER }, { env: ENV, now: T1 })
    const rt = await zapiszObrazRodzaju(a, { kindId: k0.id, ktory: 'tlo', bytes: tlo, actorId: USER }, { env: ENV, now: T1 })
    expect(rl).toMatchObject({ ok: true, skrot: skrotObrazu(logo), zastapiony: null })
    if (!rl.ok || !rt.ok) throw new Error('zapis nie przeszedł')
    // JPG zawsze zapisany od nowa (obrót i metadane, przegląd r1 W2): skrót z zapisanych bajtów, nie z wgranych
    const tloZapisane = (await czytajObrazyRodzaju(a, k0.id, { env: ENV })).tlo!
    expect(rt).toMatchObject({ ok: true, skrot: skrotObrazu(tloZapisane), zastapiony: null })
    expect((await sharp(tloZapisane).metadata())).toMatchObject({ format: 'jpeg', width: 300, height: 200 })
    expect(rl.klucz).toMatch(new RegExp(`^druk-szablon/${k0.id}/logo-[0-9a-f-]{36}$`))
    expect(rt.klucz).toMatch(new RegExp(`^druk-szablon/${k0.id}/tlo-[0-9a-f-]{36}$`))
    const pliki = await a.storedFile.findMany({ orderBy: { key: 'asc' } })
    expect(pliki.map((p) => [p.key, p.mime, p.size, p.archivedAt])).toEqual([
      [rl.klucz, 'image/png', logo.length, null],
      [rt.klucz, 'image/jpeg', tloZapisane.length, null],
    ])
    const o = await czytajObrazyRodzaju(a, k0.id, { env: ENV })
    expect(o.brakPliku).toEqual([])
    expect(o.logo?.equals(logo)).toBe(true)
    expect(o.tlo?.equals(tloZapisane)).toBe(true)
    // wariant z wierszem rodzaju (bez zapytania o rodzaj)
    const wiersz = (await listaRodzajow(a))[0]!
    expect((await czytajObrazyRodzaju(a, wiersz, { env: ENV })).logo?.equals(logo)).toBe(true)
    const wpisy = await a.auditLog.findMany({ where: { entity: 'PrintFileKind', entityId: k0.id }, orderBy: { createdAt: 'asc' } })
    expect(wpisy.map((w) => w.after)).toEqual(
      expect.arrayContaining([expect.objectContaining({ obrazRodzaju: WPIS_OBRAZ_DODANY, ktory: 'logo', klucz: rl.klucz, skrot: rl.skrot, rozmiar: logo.length })]),
    )
  })

  it('nowy plik = nowy klucz, poprzedni zostaje w magazynie jako archiwum; odpięcie zostawia bajty i jest idempotentne', async () => {
    const k0 = await rodzajSzablonu(a)
    const r1 = await zapiszObrazRodzaju(a, { kindId: k0.id, ktory: 'logo', bytes: await png(40, 20), actorId: USER }, { env: ENV, now: T1 })
    const nowe = await png(80, 40)
    const r2 = await zapiszObrazRodzaju(a, { kindId: k0.id, ktory: 'logo', bytes: nowe, actorId: USER }, { env: ENV, now: T2 })
    if (!r1.ok || !r2.ok) throw new Error('zapis nie przeszedł')
    expect(r2.klucz).not.toBe(r1.klucz)
    expect(r2.zastapiony).toBe(r1.klucz)
    const pliki = new Map((await a.storedFile.findMany()).map((p) => [p.key, p.archivedAt]))
    expect(pliki.get(r1.klucz)).toEqual(T2)
    expect(pliki.get(r2.klucz)).toBeNull()
    expect((await czytajObrazyRodzaju(a, k0.id, { env: ENV })).logo?.equals(nowe)).toBe(true)

    expect(await usunObrazRodzaju(a, { kindId: k0.id, ktory: 'logo', actorId: USER }, { now: T2 })).toEqual({ ok: true, odpiety: true })
    expect(await usunObrazRodzaju(a, { kindId: k0.id, ktory: 'logo', actorId: USER }, { now: T2 })).toEqual({ ok: true, odpiety: false })
    const k = (await listaRodzajow(a))[0]!
    expect([k.templateLogoKey, k.templateLogoHash]).toEqual([null, null])
    expect(await czytajObrazyRodzaju(a, k0.id, { env: ENV })).toEqual({ logo: null, tlo: null, brakPliku: [] })
    // nic nie skasowane: oba pliki w magazynie, w archiwum
    const po = await a.storedFile.findMany()
    expect(po).toHaveLength(2)
    expect(po.every((p) => p.archivedAt !== null)).toBe(true)
    expect(await a.auditLog.count({ where: { entity: 'PrintFileKind', entityId: k0.id, after: { path: ['obrazRodzaju'], equals: WPIS_OBRAZ_ODPIETY } } })).toBe(1)
  })

  it('nie-obraz, SVG, PNG z przeplotem albo uszkodzony, pusty i za duży plik odrzucone; nic nie trafia do magazynu', async () => {
    const k0 = await rodzajSzablonu(a)
    const proba = (bytes: Buffer, ktory: 'logo' | 'tlo' = 'logo') => zapiszObrazRodzaju(a, { kindId: k0.id, ktory, bytes, actorId: USER }, { env: ENV, now: T1 })
    expect(await proba(Buffer.from('%PDF-1.4 to nie obraz'))).toMatchObject({ ok: false, message: expect.stringContaining('Logo: plik nie jest poprawnym obrazem') })
    expect(await proba(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>'), 'tlo')).toMatchObject({ ok: false, message: expect.stringContaining('Tło:') })
    expect(await proba(Buffer.alloc(0))).toMatchObject({ ok: false, message: expect.stringContaining('pusty') })
    const przeplot = await sharp({ create: { width: 40, height: 20, channels: 3, background: { r: 1, g: 2, b: 3 } } }).png({ progressive: true }).toBuffer()
    expect(await proba(przeplot)).toMatchObject({ ok: false })
    expect(await proba((await png()).subarray(0, 30))).toMatchObject({ ok: false })
    // nazwa pliku nie gra roli: PNG z dopisanymi bajtami do ponad 2 MB odrzucony przez rozmiar
    const duzy = Buffer.concat([await png(), Buffer.alloc(2 * 1024 * 1024)])
    expect(await proba(duzy)).toMatchObject({ ok: false, message: expect.stringContaining('2 MB') })
    expect(await a.storedFile.count()).toBe(0)
    expect((await listaRodzajow(a))[0]!.templateLogoKey).toBeNull()
  })

  it('ucięty JPG albo PNG z poprawnym nagłówkiem: odmowa „uszkodzony albo niekompletny”, nic w magazynie (przegląd r1, W1)', async () => {
    const k0 = await rodzajSzablonu(a)
    const proba = (bytes: Buffer) => zapiszObrazRodzaju(a, { kindId: k0.id, ktory: 'tlo', bytes, actorId: USER }, { env: ENV, now: T1 })
    // szum, żeby dane obrazu zajmowały większość pliku i cięcie trafiło w środek skanu
    const szum = Buffer.alloc(400 * 300 * 3)
    for (let i = 0; i < szum.length; i++) szum[i] = (i * 2654435761) >>> 24
    const pelny = await sharp(szum, { raw: { width: 400, height: 300, channels: 3 } }).jpeg({ quality: 90 }).toBuffer()
    expect(await proba(pelny)).toMatchObject({ ok: true })
    const uciety = pelny.subarray(0, Math.floor(pelny.length * 0.4))
    expect(await proba(uciety)).toEqual({ ok: false, message: expect.stringContaining('Tło: plik jest uszkodzony albo niekompletny') })
    const pngPelny = await sharp(szum, { raw: { width: 400, height: 300, channels: 3 } }).png().toBuffer()
    expect(await proba(pngPelny.subarray(0, Math.floor(pngPelny.length * 0.6)))).toMatchObject({ ok: false })
    expect(await a.storedFile.count()).toBe(1)
  })

  it('JPG z obrotem EXIF 6: obrót wypalony w pikselach, bez EXIF i bez orientacji; skrót z zapisanych bajtów (przegląd r1, W2)', async () => {
    const k0 = await rodzajSzablonu(a)
    const wejscie = await sharp({ create: { width: 800, height: 600, channels: 3, background: { r: 250, g: 245, b: 230 } } })
      .jpeg({ quality: 85 })
      .withMetadata({ orientation: 6, exif: { IFD0: { Copyright: 'test' } } })
      .toBuffer()
    expect((await sharp(wejscie).metadata()).orientation).toBe(6)
    const r = await zapiszObrazRodzaju(a, { kindId: k0.id, ktory: 'tlo', bytes: wejscie, actorId: USER }, { env: ENV, now: T1 })
    if (!r.ok) throw new Error(r.message)
    const zapisane = (await czytajObrazyRodzaju(a, k0.id, { env: ENV })).tlo!
    const m = await sharp(zapisane).metadata()
    expect([m.format, m.width, m.height, m.orientation, m.exif, m.icc]).toEqual(['jpeg', 600, 800, undefined, undefined, undefined])
    expect(r.skrot).toBe(skrotObrazu(zapisane))
    expect(r.skrot).not.toBe(skrotObrazu(wejscie))
    // kolor sRGB bez zmian (tolerancja kompresji JPG)
    const { channels } = await sharp(zapisane).stats()
    const roznice = channels.slice(0, 3).map((c, i) => Math.abs(c.mean - [250, 245, 230][i]!))
    expect(Math.max(...roznice)).toBeLessThanOrEqual(2)
  })

  it('PNG bez obrotu zostaje bajt w bajt (z przezroczystością); PNG z obrotem zapisany od nowa (przegląd r1, W2)', async () => {
    const k0 = await rodzajSzablonu(a)
    const przezroczysty = await sharp({ create: { width: 60, height: 30, channels: 4, background: { r: 10, g: 20, b: 30, alpha: 0.5 } } }).png().toBuffer()
    const r1 = await zapiszObrazRodzaju(a, { kindId: k0.id, ktory: 'logo', bytes: przezroczysty, actorId: USER }, { env: ENV, now: T1 })
    expect(r1).toMatchObject({ ok: true, skrot: skrotObrazu(przezroczysty) })
    expect((await czytajObrazyRodzaju(a, k0.id, { env: ENV })).logo?.equals(przezroczysty)).toBe(true)
    const obrocony = await sharp({ create: { width: 60, height: 30, channels: 4, background: { r: 10, g: 20, b: 30, alpha: 0.5 } } }).png().withMetadata({ orientation: 8 }).toBuffer()
    expect((await sharp(obrocony).metadata()).orientation).toBe(8)
    const r2 = await zapiszObrazRodzaju(a, { kindId: k0.id, ktory: 'logo', bytes: obrocony, actorId: USER }, { env: ENV, now: T2 })
    if (!r2.ok) throw new Error(r2.message)
    const m = await sharp((await czytajObrazyRodzaju(a, k0.id, { env: ENV })).logo!).metadata()
    expect([m.format, m.width, m.height, m.orientation, m.hasAlpha]).toEqual(['png', 30, 60, undefined, true])
  })

  it('JPG CMYK przekształcony do sRGB; JPG 12000 × 9000 px odrzucony mimo małego pliku (przegląd r1, D2)', async () => {
    const k0 = await rodzajSzablonu(a)
    const cmyk = await sharp({ create: { width: 80, height: 40, channels: 3, background: { r: 200, g: 30, b: 40 } } }).toColourspace('cmyk').jpeg().toBuffer()
    expect((await sharp(cmyk).metadata()).space).toBe('cmyk')
    const r = await zapiszObrazRodzaju(a, { kindId: k0.id, ktory: 'logo', bytes: cmyk, actorId: USER }, { env: ENV, now: T1 })
    if (!r.ok) throw new Error(r.message)
    expect((await sharp((await czytajObrazyRodzaju(a, k0.id, { env: ENV })).logo!).metadata()).space).toBe('srgb')
    const wielki = await sharp({ create: { width: 12000, height: 9000, channels: 3, background: { r: 255, g: 255, b: 255 } } }).jpeg({ quality: 10 }).toBuffer({ resolveWithObject: false })
    expect(wielki.length).toBeLessThan(2 * 1024 * 1024)
    expect(await zapiszObrazRodzaju(a, { kindId: k0.id, ktory: 'tlo', bytes: wielki, actorId: USER }, { env: ENV, now: T1 })).toEqual({
      ok: false,
      message: expect.stringContaining('Tło: obraz ma 12000 × 9000 px'),
    })
    expect(await a.storedFile.count()).toBe(1)
  })

  it('rodzaj zwykłego PDF, zarchiwizowany albo nieistniejący: odmowa zapisu', async () => {
    await zapiszRodzaje(a, [rodzaj('Szablon'), rodzaj('Instrukcja', { source: 'PLIK', widthMm: null, heightMm: null })], USER, T1)
    const [szablon, instrukcja] = await listaRodzajow(a)
    const logo = await png()
    expect(await zapiszObrazRodzaju(a, { kindId: instrukcja!.id, ktory: 'logo', bytes: logo, actorId: USER }, { env: ENV })).toEqual({ ok: false, message: MSG_NIE_SZABLON })
    expect(await zapiszObrazRodzaju(a, { kindId: 'nie-ma-takiego', ktory: 'logo', bytes: logo, actorId: USER }, { env: ENV })).toEqual({ ok: false, message: MSG_BRAK_RODZAJU })
    expect(await zapiszObrazRodzaju(a, { kindId: szablon!.id, ktory: 'inne' as never, bytes: logo, actorId: USER }, { env: ENV })).toMatchObject({ ok: false })
    await zapiszRodzaje(a, [rodzaj('Instrukcja', { id: instrukcja!.id, source: 'PLIK', widthMm: null, heightMm: null })], USER, T2)
    expect(await zapiszObrazRodzaju(a, { kindId: szablon!.id, ktory: 'logo', bytes: logo, actorId: USER }, { env: ENV })).toEqual({ ok: false, message: MSG_BRAK_RODZAJU })
    expect(await usunObrazRodzaju(a, { kindId: szablon!.id, ktory: 'logo', actorId: USER })).toEqual({ ok: false, message: MSG_BRAK_RODZAJU })
    expect(await a.storedFile.count()).toBe(0)
  })

  it('druga firma nie widzi pliku, nie zapisze go do cudzego rodzaju i nie odepnie', async () => {
    const k0 = await rodzajSzablonu(a)
    const logo = await png()
    const r = await zapiszObrazRodzaju(a, { kindId: k0.id, ktory: 'logo', bytes: logo, actorId: USER }, { env: ENV, now: T1 })
    expect(r.ok).toBe(true)
    expect(await zapiszObrazRodzaju(b, { kindId: k0.id, ktory: 'logo', bytes: await png(80, 40), actorId: USER }, { env: ENV })).toEqual({ ok: false, message: MSG_BRAK_RODZAJU })
    expect(await usunObrazRodzaju(b, { kindId: k0.id, ktory: 'logo', actorId: USER })).toEqual({ ok: false, message: MSG_BRAK_RODZAJU })
    expect(await czytajObrazyRodzaju(b, k0.id, { env: ENV })).toEqual({ logo: null, tlo: null, brakPliku: [] })
    // nawet z wierszem rodzaju firmy A w ręku: magazyn B nie ma tego pliku → brakPliku, bajtów nie widać
    const wiersz = (await listaRodzajow(a))[0]!
    expect(await czytajObrazyRodzaju(b, wiersz, { env: ENV })).toEqual({ logo: null, tlo: null, brakPliku: ['logo'] })
    expect(await b.storedFile.count()).toBe(0)
    expect((await czytajObrazyRodzaju(a, k0.id, { env: ENV })).logo?.equals(logo)).toBe(true)
  })

  it('podmieniony albo brakujący plik w magazynie = brakPliku, bez cichej zamiany na „bez logo”', async () => {
    const k0 = await rodzajSzablonu(a)
    const rl = await zapiszObrazRodzaju(a, { kindId: k0.id, ktory: 'logo', bytes: await png(), actorId: USER }, { env: ENV, now: T1 })
    const rt = await zapiszObrazRodzaju(a, { kindId: k0.id, ktory: 'tlo', bytes: await jpg(), actorId: USER }, { env: ENV, now: T1 })
    if (!rl.ok || !rt.ok) throw new Error('zapis nie przeszedł')
    await sys.storedFile.update({ where: { organizationId_key: { organizationId: ORG_A, key: rl.klucz } }, data: { data: await png(41, 20) } })
    expect(await czytajObrazyRodzaju(a, k0.id, { env: ENV })).toMatchObject({ logo: null, brakPliku: ['logo'] })
    await sys.storedFile.delete({ where: { organizationId_key: { organizationId: ORG_A, key: rt.klucz } } })
    expect(await czytajObrazyRodzaju(a, k0.id, { env: ENV })).toEqual({ logo: null, tlo: null, brakPliku: ['logo', 'tlo'] })
  })
})

describe('produkt: kolor na etykiecie i krótka nazwa w zestawie', () => {
  it('karta: zapis z normalizacją, historia, zły kolor odrzucony bez zmian, pominięte pola bez zmian', async () => {
    const p = await produkt(a)
    expect((await edytujProdukt(a, p.id, { etykieta_kolor: '9ca3af', etykieta_krotka_nazwa: '  Produkt   A ' }, USER)).ok).toBe(true)
    expect(await a.product.findUnique({ where: { id: p.id }, select: { labelDotColor: true, labelShortName: true } })).toEqual({ labelDotColor: '#9CA3AF', labelShortName: 'Produkt A' })
    const zly = await edytujProdukt(a, p.id, { etykieta_kolor: '#12' }, USER)
    expect(zly).toMatchObject({ ok: false, field: 'etykieta_kolor' })
    expect((await edytujProdukt(a, p.id, { nazwa: 'Produkt nowy' }, USER)).ok).toBe(true)
    expect(await a.product.findUnique({ where: { id: p.id }, select: { labelDotColor: true, labelShortName: true } })).toEqual({ labelDotColor: '#9CA3AF', labelShortName: 'Produkt A' })
    expect((await edytujProdukt(a, p.id, { etykieta_kolor: '', etykieta_krotka_nazwa: '' }, USER)).ok).toBe(true)
    expect(await a.product.findUnique({ where: { id: p.id }, select: { labelDotColor: true, labelShortName: true } })).toEqual({ labelDotColor: null, labelShortName: null })
    const wpis = await a.auditLog.findFirst({ where: { entity: 'Product', entityId: p.id, after: { path: ['labelDotColor'], equals: '#9CA3AF' } } })
    expect(wpis?.after).toMatchObject({ labelDotColor: '#9CA3AF', labelShortName: 'Produkt A' })
  })

  it('CSV: import kolumn z normalizacją, pusta komórka = bez zmian, zły kolor = błąd wiersza; eksport z tymi kolumnami', async () => {
    const p = await produkt(a)
    const q = await produkt(a)
    const imp = await importCsv(a, `SKU;Kolor na etykiecie;Krótka nazwa w zestawie\n${p.sku};bfd15c;Produkt A\n${q.sku};#zzzzzz;Produkt B\n`, USER, { hasWfirma: false })
    expect(imp).toMatchObject({ zmienione: 1, bledy: [{ sku: q.sku, komunikat: expect.stringContaining('#RRGGBB') }] })
    expect(await a.product.findUnique({ where: { id: p.id }, select: { labelDotColor: true, labelShortName: true } })).toEqual({ labelDotColor: '#BFD15C', labelShortName: 'Produkt A' })
    expect(await a.product.findUnique({ where: { id: q.id }, select: { labelDotColor: true, labelShortName: true } })).toEqual({ labelDotColor: null, labelShortName: null })
    expect(await importCsv(a, `SKU;Kolor na etykiecie;Krótka nazwa w zestawie\n${p.sku};;\n`, USER, { hasWfirma: false })).toMatchObject({ bezZmian: 1, bledy: [] })
    expect(await a.product.findUnique({ where: { id: p.id }, select: { labelDotColor: true, labelShortName: true } })).toEqual({ labelDotColor: '#BFD15C', labelShortName: 'Produkt A' })
    const { tekst } = await eksportCsv(a)
    const [naglowek, ...wiersze] = tekst.replace(/^﻿/, '').trim().split('\r\n')
    const kol = naglowek!.split(';')
    const iKolor = kol.indexOf('Kolor na etykiecie')
    const iNazwa = kol.indexOf('Krótka nazwa w zestawie')
    expect(iKolor).toBeGreaterThan(-1)
    expect(iNazwa).toBeGreaterThan(-1)
    const wp = wiersze.map((w) => w.split(';')).find((w) => w[0] === p.sku)!
    expect([wp[iKolor], wp[iNazwa]]).toEqual(['#BFD15C', 'Produkt A'])
    // wyeksportowany plik wraca importem bez zmian
    expect(await importCsv(a, tekst, USER, { hasWfirma: false })).toMatchObject({ zmienione: 0, bledy: [] })
  })
})

describe('CHECK-i migracji', () => {
  it('baza odrzuca złe wartości zapisane z pominięciem kodu', async () => {
    const k0 = await rodzajSzablonu(a)
    const p = await produkt(a)
    const zle: [string, Record<string, unknown>][] = [
      ['kolor akcentu małymi literami', { templateAccentColor: '#bfd15c' }],
      ['kolor tła bez #', { templateBackgroundColor: 'BFD15C' }],
      ['napis 61 znaków', { templateOverline: 'x'.repeat(61) }],
      ['wolne miejsce 200,1 mm', { templateRightFreeMm: 200.1 }],
      ['wolne miejsce ujemne', { templateRightFreeMm: -0.1 }],
      ['5 kolorów kroków', { templateStepColors: ['#111111', '#222222', '#333333', '#444444', '#555555'] }],
      ['zły kolor kroku', { templateStepColors: ['#11111G'] }],
      ['pusty kolor kroku na końcu', { templateStepColors: ['#111111', ''] }],
      ['sam pusty kolor kroku', { templateStepColors: [''] }],
      ['5 elementów z pustymi', { templateStepColors: ['', '', '', '', '#111111'] }],
      ['klucz logo bez skrótu', { templateLogoKey: 'druk-szablon/x/logo-1' }],
      ['skrót logo bez klucza', { templateLogoHash: 'a'.repeat(64) }],
      ['skrót logo wielkimi literami', { templateLogoKey: 'druk-szablon/x/logo-1', templateLogoHash: 'A'.repeat(64) }],
      ['klucz tła bez skrótu', { templateBackgroundKey: 'druk-szablon/x/tlo-1' }],
      ['skrót tła za krótki', { templateBackgroundKey: 'druk-szablon/x/tlo-1', templateBackgroundHash: 'a'.repeat(63) }],
    ]
    for (const [opis, data] of zle) await expect(sys.printFileKind.update({ where: { id: k0.id }, data }), opis).rejects.toThrow(/check constraint|violates/i)
    await expect(sys.$executeRawUnsafe(`UPDATE "PrintFileKind" SET "templateStepColors" = ARRAY[NULL]::text[] WHERE id = $1`, k0.id)).rejects.toThrow(/check constraint|violates/i)
    for (const data of [{ labelDotColor: '#abcdef' }, { labelDotColor: 'czerwony' }, { labelShortName: 'x'.repeat(61) }])
      await expect(sys.product.update({ where: { id: p.id }, data })).rejects.toThrow(/check constraint|violates/i)
    // poprawne wartości przechodzą
    await sys.printFileKind.update({
      where: { id: k0.id },
      data: { templateLook: 'KOLOROWY', templateAccentColor: '#BFD15C', templateRightFreeMm: 200, templateStepColors: ['#111111', '#222222', '#333333', '#444444'], templateLogoKey: 'druk-szablon/x/logo-1', templateLogoHash: 'a'.repeat(64) },
    })
    await sys.product.update({ where: { id: p.id }, data: { labelDotColor: '#ABCDEF', labelShortName: 'x'.repeat(60) } })
    // pusty element w środku listy kolorów kroków (pozycja zachowana, migracja 20261216010000)
    await sys.printFileKind.update({ where: { id: k0.id }, data: { templateStepColors: ['', '', '#333333'] } })
    await sys.printFileKind.update({ where: { id: k0.id }, data: { templateStepColors: ['#111111', '', '', '#444444'] } })
  })
})
