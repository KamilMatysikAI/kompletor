// Etykiety z szablonu, poprawki po przeglądzie r1, przez publiczne wejścia: generujZSzablonu, podgląd,
// akcje ekranu hurtowego i karty produktu, edycja karty i import CSV, zapis ustawień rodzaju.
//  - W1: znak bez glifu = błąd z polem i znakiem, plik nie przypięty, podgląd odmawia tym samym komunikatem; tekst
//    rozłożony (NFD) i znaki zerowej szerokości normalizowane przy zapisie karty / CSV / ustawień i przed rysowaniem;
//  - S1: każdy wynik bez nowego pliku mówi, co dalej się drukuje (data albo „wgrany ręcznie”), w akcji hurtowej i na karcie;
//  - S2: skrót danych przy pliku, stan aktualna / nieaktualna / nie wiadomo po zmianie składu, stopki, wymiaru;
//  - S3: domyślny podpis daty wg formatu; S4: ostrzeżenie o małej czcionce w wyniku; D4: CHECK wymiaru szablonu;
//  - dwa równoległe generowania tego samego produktu, wyjątek w połowie paczki. Dane fikcyjne.
import type { PrismaClient } from '@prisma/client'
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs'
import { PDFDocument } from 'pdf-lib'
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ORG_A, testDb, truncateAll } from './db'

const sesja: { db: PrismaClient | null; uprawnienia: Set<string> } = { db: null, uprawnienia: new Set() }

vi.mock('server-only', () => ({}))
vi.mock('next/headers', () => ({ cookies: async () => ({ get: () => undefined, set: () => {} }), headers: async () => new Headers() }))
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }))
vi.mock('@/lib/panel/kontekst', () => {
  const kontekst = () => ({ db: sesja.db, permissions: sesja.uprawnienia, user: { id: 'osoba-testowa' }, organization: { organizationId: ORG_A } })
  return {
    requireSession: async () => kontekst(),
    requirePermission: async (p: string) => {
      if (!sesja.uprawnienia.has(p)) throw new Error(`brak uprawnienia ${p}`)
      return kontekst()
    },
    requirePermissionAkcji: async (p: string) => {
      if (!sesja.uprawnienia.has(p)) throw new Error(`brak uprawnienia ${p}`)
      return kontekst()
    },
  }
})
// wyjątek w połowie paczki: rysowanie produktu o tytule „WYJĄTEK” rzuca, pozostałe idą przez prawdziwe rysowanie
vi.mock('@/lib/wydruki/etykieta-szablon', async (oryginal) => {
  const m = await oryginal<typeof import('@/lib/wydruki/etykieta-szablon')>()
  return {
    ...m,
    etykietaZSzablonu: async (...args: Parameters<typeof m.etykietaZSzablonu>) => {
      if (args[0].tytul === 'WYJĄTEK') throw new Error('awaria rysowania (test)')
      return m.etykietaZSzablonu(...args)
    },
  }
})

const { generujPaczkeSzablonu } = await import('@/app/(panel)/produkty/pliki-druku/z-szablonu/akcje')
const { akcjaPlikowDruku } = await import('@/app/(panel)/produkty/[id]/pliki-druku-akcje')
const { dodajPlik, listaProduktu, listaRodzajow, zapiszRodzaje } = await import('@/lib/produkty/pliki-druku')
type RodzajWejscie = import('@/lib/produkty/pliki-druku').RodzajWejscie
const { generujZSzablonu, nieaktualneWRodzaju, podgladSzablonu, stanEtykiet, stanEtykietProduktu, MSG_BLAD_GENEROWANIA, MSG_BRAK_TEKSTU, MSG_PRZYCIETO } = await import(
  '@/lib/produkty/pliki-druku-szablon'
)
const { raportTekstowy } = await import('@/lib/produkty/pliki-druku-szablon-hurt')
const { edytujProdukt } = await import('@/lib/produkty/karta')
const { importCsv } = await import('@/lib/produkty/csv')

const a = testDb()
const USER = 'osoba-testowa'
const ENV = { MAGAZYN_PLIKOW: 'baza' }
const T1 = new Date('2026-12-15T10:00:00Z')
const T2 = new Date('2026-12-15T11:00:00Z')
const STOPKA = 'Producent: Firma Testowa, ul. Przykładowa 1\nPrzechowywać w suchym miejscu.'

afterAll(async () => {
  await a.$disconnect()
})
beforeEach(async () => {
  await truncateAll()
  vi.stubEnv('MAGAZYN_PLIKOW', 'baza')
  Object.assign(sesja, { db: a, uprawnienia: new Set(['panel.podglad', 'produkty.dodawanie']) })
})
afterEach(() => {
  vi.unstubAllEnvs()
})

async function tekstPdf(pdf: Buffer): Promise<string> {
  const zadanie = getDocument({ data: new Uint8Array(pdf), useSystemFonts: false })
  const dok = await zadanie.promise
  const strony: string[] = []
  for (let i = 1; i <= dok.numPages; i++) strony.push((await (await dok.getPage(i)).getTextContent()).items.map((x) => ('str' in x ? x.str : '')).join(' '))
  await zadanie.destroy()
  return strony.join(' ').replace(/\s+/g, ' ')
}

let nr = 0
async function produkt(dane: { labelText?: string | null; labelTitle?: string | null; title?: string } = {}) {
  nr++
  return a.product.create({ data: { sku: `R1-${nr}`, kind: 'STOCKED', unit: 'SZT', nameAccounting: `Produkt ${nr}`, title: `Produkt ${nr}`, ...dane } })
}

const rodzaj = (name: string, p: Partial<RodzajWejscie> = {}): RodzajWejscie => ({ id: null, name, defaultCopies: 1, role: null, widthMm: null, heightMm: null, ...p })
async function rodzajSzablonu(p: Partial<RodzajWejscie> = {}) {
  await zapiszRodzaje(a, [rodzaj('Etykieta', { widthMm: 58, heightMm: 43, source: 'SZABLON', templateFooter: STOPKA, templateDateFormat: 'MIESIAC', ...p })], USER)
  return (await listaRodzajow(a))[0]!
}
async function pdfTestowy(): Promise<Buffer> {
  const doc = await PDFDocument.create()
  doc.addPage([200, 100])
  return Buffer.from(await doc.save())
}
const wynik = <T extends { ok: boolean }>(r: T) => {
  if (!r.ok) throw new Error(JSON.stringify(r))
  return r as Extract<T, { ok: true }>
}
const plikTekstu = async (productId: string) => {
  const [plik] = await listaProduktu(a, productId)
  const { czytajBajty } = await import('@/lib/produkty/pliki-druku')
  return tekstPdf((await czytajBajty(a, plik!.id, { env: ENV }))!.bytes)
}

describe('W1: znaki na etykiecie', () => {
  it('znak bez glifu: błąd z polem i znakiem, plik nie przypięty, stary plik zostaje i raport to mówi; podgląd odmawia tym samym komunikatem', async () => {
    const k = await rodzajSzablonu()
    const p = await produkt({ labelText: 'Składniki: cukier' })
    wynik(await generujZSzablonu(a, { kindId: k.id, zakres: { productIds: [p.id] }, data: '2027-04', actorId: USER }, { env: ENV, now: T1 }))
    await a.product.update({ where: { id: p.id }, data: { labelText: 'Składniki: cukier, β-karoten' } })

    const r = wynik(await generujZSzablonu(a, { kindId: k.id, zakres: { productIds: [p.id] }, data: '2027-05', actorId: USER }, { env: ENV, now: T2 }))
    expect(r.wyniki[0]).toMatchObject({ status: 'blad', rodzaj: 'znak', message: 'Znak „β” w polu Skład nie da się wydrukować.', bezGlifu: [{ pole: 'sklad', znak: 'β' }], poprzedniPlik: { data: '04.2027', wgranyRecznie: false } })
    const pliki = await listaProduktu(a, p.id, { zArchiwum: true })
    expect(pliki).toHaveLength(1)
    expect(pliki[0]).toMatchObject({ active: true, labelDate: '04.2027' })

    expect(await podgladSzablonu(a, { kindId: k.id, productId: p.id, data: '2027-05' }, { now: T2 })).toEqual({ ok: false, message: 'Znak „β” w polu Skład nie da się wydrukować.' })

    // ekran hurtowy: wiersz błędu z komunikatem i plikiem, który dalej się drukuje
    const paczka = wynik(await generujPaczkeSzablonu({ rodzaj: k.id, productIds: [p.id], data: '2027-05' }))
    expect(paczka.wiersze[0]).toMatchObject({ status: 'blad', znakBezGlifu: true, opis: 'Znak „β” w polu Skład nie da się wydrukować.', poprzedniPlik: { data: '04.2027', wgranyRecznie: false } })
    expect(raportTekstowy(paczka.wiersze, { rodzaj: k.name, data: '05.2027' })).toContain('Dalej drukuje się POPRZEDNI plik z datą 04.2027.')
    // nazwa produktu jako tytuł: pole nazwane „Nazwa produktu”
    const q = await produkt({ labelText: 'Składniki: cukier', title: 'Napój чай' })
    const rq = wynik(await generujZSzablonu(a, { kindId: k.id, zakres: { productIds: [q.id] }, data: '2027-05', actorId: USER }, { env: ENV, now: T2 }))
    expect(rq.wyniki[0]).toMatchObject({ status: 'blad', message: 'Znaków „ч”, „а”, „й” w polu Nazwa produktu nie da się wydrukować.', poprzedniPlik: null })
  })

  it('NFD i znaki zerowej szerokości: karta, CSV i ustawienia zapisują NFC bez nich; etykieta bez „?”', async () => {
    const nfd = (s: string) => s.normalize('NFD')
    const k = await rodzajSzablonu({ templateFooter: nfd('Wyprodukowano w Polsce.\u200B Przechowywać z dala od światła.'), templateDateLabel: nfd('Najlepiej spożyć przed końcem:') })
    expect(k.templateFooter).toBe('Wyprodukowano w Polsce. Przechowywać z dala od światła.')
    expect(k.templateDateLabel).toBe('Najlepiej spożyć przed końcem')

    const p = await produkt()
    expect((await edytujProdukt(a, p.id, { etykieta_sklad: nfd('Składniki: żółte, śliwka, zie\u200Blona\u2060 mię\u00ADta\uFEFF'), etykieta_tytul: nfd('Mięta żółta') }, USER)).ok).toBe(true)
    const po = await a.product.findUniqueOrThrow({ where: { id: p.id } })
    expect(po.labelText).toBe('Składniki: żółte, śliwka, zielona mięta')
    expect(po.labelText).toBe(po.labelText!.normalize('NFC'))
    expect(po.labelTitle).toBe('Mięta żółta')

    const q = await produkt()
    expect(await importCsv(a, `SKU;Skład na etykietę\n${q.sku};"${nfd('Składniki: źdźbło\u200B trawy')}"\n`, USER, { hasWfirma: false })).toMatchObject({ zmienione: 1, bledy: [] })
    expect((await a.product.findUniqueOrThrow({ where: { id: q.id } })).labelText).toBe('Składniki: źdźbło trawy')

    // stara wartość zapisana przed normalizacją (bezpośrednio w bazie) też rysuje się bez „?”
    await a.product.update({ where: { id: q.id }, data: { labelText: nfd('Składniki: żółte\u200B') } })
    const r = wynik(await generujZSzablonu(a, { kindId: k.id, zakres: { productIds: [p.id, q.id] }, data: '2027-04', actorId: USER }, { env: ENV, now: T1 }))
    expect(r.wygenerowano).toBe(2)
    const t = await plikTekstu(p.id)
    expect(t).not.toContain('?')
    expect(t).toContain('żółte, śliwka, zielona mięta')
    expect(t).toContain('Najlepiej spożyć przed końcem: 04.2027')
    expect(await plikTekstu(q.id)).toContain('Składniki: żółte')
  })
})

describe('S1: stary plik dalej się drukuje', () => {
  it('pominięty produkt z ręcznie wgranym PDF: wynik, raport hurtowy i komunikat karty mówią, że stary plik dalej się drukuje', async () => {
    const k = await rodzajSzablonu()
    const p = await produkt()
    expect((await dodajPlik(a, { productId: p.id, kindId: k.id, fileName: 'reczny.pdf', bytes: await pdfTestowy(), actorId: USER }, { env: ENV, now: T1 })).ok).toBe(true)
    const bez = await produkt()

    const r = wynik(await generujZSzablonu(a, { kindId: k.id, zakres: { wszystkieZPlikiem: true }, data: '2027-04', actorId: USER }, { env: ENV, now: T1 }))
    expect(r.wyniki).toEqual([expect.objectContaining({ productId: p.id, status: 'pominieto', powod: MSG_BRAK_TEKSTU, poprzedniPlik: expect.objectContaining({ data: null, wgranyRecznie: true }) })])

    const paczka = wynik(await generujPaczkeSzablonu({ rodzaj: k.id, productIds: [p.id, bez.id], data: '2027-04' }))
    expect(paczka.wiersze.find((w) => w.productId === p.id)).toMatchObject({ status: 'pominieto', poprzedniPlik: { data: null, wgranyRecznie: true } })
    expect(paczka.wiersze.find((w) => w.productId === bez.id)).toMatchObject({ status: 'pominieto', poprzedniPlik: null })
    const raport = raportTekstowy(paczka.wiersze, { rodzaj: k.name, data: '04.2027' })
    expect(raport).toContain('Dalej drukuje się POPRZEDNI plik wgrany ręcznie (bez daty).')

    const form = new FormData()
    for (const [kl, v] of Object.entries({ co: 'generuj', produkt: p.id, rodzaj: k.id, data: '2027-04' })) form.set(kl, v)
    const stan = await akcjaPlikowDruku({ ok: true, komunikat: null }, form)
    expect(stan).toEqual({ ok: false, komunikat: `Nie wygenerowano: ${MSG_BRAK_TEKSTU}. Dalej drukuje się POPRZEDNI plik wgrany ręcznie (bez daty).` })
  })

  it('przycięty tekst na karcie: komunikat mówi o pliku ze starą datą', async () => {
    const k = await rodzajSzablonu()
    const p = await produkt({ labelText: 'Składniki: cukier' })
    wynik(await generujZSzablonu(a, { kindId: k.id, zakres: { productIds: [p.id] }, data: '2027-04', actorId: USER }, { env: ENV, now: T1 }))
    await a.product.update({ where: { id: p.id }, data: { labelText: `Składniki: ${'składnik długi, '.repeat(110)}koniec`.slice(0, 2000) } })
    const form = new FormData()
    for (const [kl, v] of Object.entries({ co: 'generuj', produkt: p.id, rodzaj: k.id, data: '2027-05' })) form.set(kl, v)
    expect(await akcjaPlikowDruku({ ok: true, komunikat: null }, form)).toEqual({ ok: false, komunikat: `${MSG_PRZYCIETO} Dalej drukuje się POPRZEDNI plik z datą 04.2027.` })
  })
})

describe('S2: etykieta nieaktualna po zmianie danych', () => {
  it('skład, stopka i wymiar zmieniają stan na „nieaktualna”, spacje nie; ponowne generowanie przywraca „aktualna”; plik bez skrótu = „nie wiadomo”', async () => {
    const k = await rodzajSzablonu({ templateShowBatch: true })
    const p = await produkt({ labelText: 'Składniki: cukier' })
    const q = await produkt({ labelText: 'Składniki: woda' })
    const reczny = await produkt()
    wynik(await generujZSzablonu(a, { kindId: k.id, zakres: { productIds: [p.id, q.id] }, data: '2027-04', partia: 'A1', actorId: USER }, { env: ENV, now: T1 }))
    expect((await dodajPlik(a, { productId: reczny.id, kindId: k.id, fileName: 'r.pdf', bytes: await pdfTestowy(), actorId: USER }, { env: ENV, now: T1 })).ok).toBe(true)
    const stany = async () => Object.fromEntries((await stanEtykiet(a)).map((s) => [s.productId, s.stan]))
    expect(await stany()).toEqual({ [p.id]: 'aktualna', [q.id]: 'aktualna', [reczny.id]: 'nie_wiadomo' })

    // inna data i partia przy generowaniu nie robią etykiety nieaktualną; spacje na brzegach linii też nie
    wynik(await generujZSzablonu(a, { kindId: k.id, zakres: { productIds: [q.id] }, data: '2027-06', partia: 'B2', actorId: USER }, { env: ENV, now: T2 }))
    expect((await edytujProdukt(a, q.id, { etykieta_sklad: '  Składniki: woda  ' }, USER)).ok).toBe(true)
    expect((await stanEtykietProduktu(a, q.id))[0]).toMatchObject({ stan: 'aktualna', labelDate: '06.2027' })

    // zmiana składu na karcie
    expect((await edytujProdukt(a, p.id, { etykieta_sklad: 'Składniki: cukier, mleko' }, USER)).ok).toBe(true)
    expect(await stany()).toEqual({ [p.id]: 'nieaktualna', [q.id]: 'aktualna', [reczny.id]: 'nie_wiadomo' })
    expect(await nieaktualneWRodzaju(a, k.id)).toEqual([p.id])
    wynik(await generujZSzablonu(a, { kindId: k.id, zakres: { productIds: [p.id] }, data: '2027-04', actorId: USER }, { env: ENV, now: T2 }))
    expect((await stanEtykietProduktu(a, p.id))[0]!.stan).toBe('aktualna')

    // zmiana stopki rodzaju: wszystkie wygenerowane nieaktualne, ręczny dalej „nie wiadomo”
    const zapis = (zmiana: Partial<RodzajWejscie>) => zapiszRodzaje(a, [{ id: k.id, name: k.name, defaultCopies: 1, role: null, widthMm: 58, heightMm: 43, ...zmiana }], USER)
    await zapis({ templateFooter: `${STOPKA}\nNowa linia.` })
    expect(await stany()).toEqual({ [p.id]: 'nieaktualna', [q.id]: 'nieaktualna', [reczny.id]: 'nie_wiadomo' })
    expect(await nieaktualneWRodzaju(a, k.id)).toEqual([p.id, q.id])
    await zapis({ templateFooter: STOPKA })
    expect(await stany()).toEqual({ [p.id]: 'aktualna', [q.id]: 'aktualna', [reczny.id]: 'nie_wiadomo' })
    // zmiana wymiaru
    await zapiszRodzaje(a, [{ id: k.id, name: k.name, defaultCopies: 1, role: null, widthMm: 60, heightMm: 43 }], USER)
    expect(await nieaktualneWRodzaju(a, k.id)).toEqual([p.id, q.id])
    // filtry: pusta lista = nic, inny produkt = nic
    expect(await stanEtykiet(a, { productIds: [] })).toEqual([])
    expect(await stanEtykiet(a, { kindIds: ['nieistniejacy'] })).toEqual([])
  })
})

describe('S3, S4: podpis daty i mała czcionka', () => {
  it('domyślny podpis wg formatu (także zapisany dawniej „Najlepiej spożyć przed” przy miesiącu), własny bez zmian', async () => {
    await zapiszRodzaje(
      a,
      [
        rodzaj('Miesiąc', { widthMm: 58, heightMm: 43, source: 'SZABLON', templateDateFormat: 'MIESIAC', templateDateLabel: 'Najlepiej spożyć przed' }),
        rodzaj('Dzień', { widthMm: 58, heightMm: 43, source: 'SZABLON', templateDateFormat: 'DZIEN' }),
        rodzaj('Własny', { widthMm: 58, heightMm: 43, source: 'SZABLON', templateDateFormat: 'MIESIAC', templateDateLabel: 'Data ważności' }),
      ],
      USER,
    )
    const rodzaje = await listaRodzajow(a)
    const id = (n: string) => rodzaje.find((x) => x.name === n)!.id
    const p = await produkt({ labelText: 'Składniki: cukier' })
    const tekst = async (kindId: string, data: string) => {
      const r = await podgladSzablonu(a, { kindId, productId: p.id, data }, { now: T1 })
      return tekstPdf(wynik(r).pdf)
    }
    expect(await tekst(id('Miesiąc'), '2027-04')).toContain('Najlepiej spożyć przed końcem: 04.2027')
    expect(await tekst(id('Dzień'), '2027-04-30')).toContain('Najlepiej spożyć przed: 30.04.2027')
    const wlasny = await tekst(id('Własny'), '2027-04')
    expect(wlasny).toContain('Data ważności: 04.2027')
    expect(wlasny).not.toContain('końcem')
  })

  it('mała czcionka: etykieta powstaje, wynik i komunikat karty mają ostrzeżenie z wysokością „x”', async () => {
    const k = await rodzajSzablonu({ widthMm: 40, heightMm: 40, templateFooter: 'Data ważności jest numerem partii. Produkt przechowywać w suchym i chłodnym miejscu. Wyprodukowano w Polsce.\nFirma Testowa\nul. Przykładowa 1\n00-000 Miasto' })
    const p = await produkt({
      labelText: 'Składniki: składnik 1 zielony, składnik 2 liofilizowany, składnik 3, składnik 4, składnik 5, aromat, składnik 6, składnik 7, składnik 8, składnik 9',
    })
    await a.product.update({ where: { id: p.id }, data: { labelBrewing: 'Sposób przygotowania:\n1. włóż do zamrażalnika na 10 min.\n2. wrzuć do szklanego czajnika z ok. 400 ml gorącej wody\n3. zaparzaj przez ok. 5 minut, zamieszaj i gotowe' } })
    const r = wynik(await generujZSzablonu(a, { kindId: k.id, zakres: { productIds: [p.id] }, data: '2027-04', actorId: USER }, { env: ENV, now: T1 }))
    const w = r.wyniki[0]!
    if (w.status !== 'wygenerowano') throw new Error(JSON.stringify(w))
    expect(w.wysokoscXMm).toBeLessThan(0.9)
    expect(w.ostrzezenia[0]).toMatch(/^Mała czcionka \(0,\d\d mm\)/)
    const form = new FormData()
    for (const [kl, v] of Object.entries({ co: 'generuj', produkt: p.id, rodzaj: k.id, data: '2027-04' })) form.set(kl, v)
    const stan = await akcjaPlikowDruku({ ok: true, komunikat: null }, form)
    expect(stan.ok).toBe(true)
    expect(stan.komunikat).toMatch(/Uwaga: Mała czcionka \(0,\d\d mm\): zwiększ wymiar albo skróć tekst\.$/)
    const paczka = wynik(await generujPaczkeSzablonu({ rodzaj: k.id, productIds: [p.id], data: '2027-04' }))
    expect(paczka.wiersze[0]!.ostrzezenia?.[0]).toMatch(/^Mała czcionka/)
  })
})

describe('odporność: równoległość, wyjątek w paczce, CHECK wymiaru', () => {
  it('dwa równoległe generowania tego samego produktu: bez wyjątku, dokładnie jeden aktywny plik', async () => {
    const k = await rodzajSzablonu()
    const p = await produkt({ labelText: 'Składniki: cukier' })
    const [r1, r2] = await Promise.all([
      generujZSzablonu(a, { kindId: k.id, zakres: { productIds: [p.id] }, data: '2027-04', actorId: USER }, { env: ENV, now: T1 }),
      generujZSzablonu(a, { kindId: k.id, zakres: { productIds: [p.id] }, data: '2027-05', actorId: USER }, { env: ENV, now: T2 }),
    ])
    const statusy = [wynik(r1).wyniki[0]!.status, wynik(r2).wyniki[0]!.status]
    expect(statusy).toContain('wygenerowano')
    for (const w of [...wynik(r1).wyniki, ...wynik(r2).wyniki]) if (w.status === 'blad') expect(w.rodzaj).toBe('zapis')
    const aktywne = (await listaProduktu(a, p.id, { zArchiwum: true })).filter((f) => f.active)
    expect(aktywne).toHaveLength(1)
  })

  it('wyjątek przy jednym produkcie w środku paczki: ten produkt ma błąd i stary plik, pozostałe wygenerowane', async () => {
    const k = await rodzajSzablonu()
    const p1 = await produkt({ labelText: 'Składniki: cukier' })
    const zly = await produkt({ labelText: 'Składniki: cukier', labelTitle: 'WYJĄTEK' })
    const p3 = await produkt({ labelText: 'Składniki: woda' })
    expect((await dodajPlik(a, { productId: zly.id, kindId: k.id, fileName: 'stary.pdf', bytes: await pdfTestowy(), actorId: USER, generated: true, labelDate: '01.2027' }, { env: ENV, now: T1 })).ok).toBe(true)
    const blad = vi.spyOn(console, 'error').mockImplementation(() => {})
    const r = wynik(await generujZSzablonu(a, { kindId: k.id, zakres: { productIds: [p1.id, zly.id, p3.id] }, data: '2027-04', actorId: USER }, { env: ENV, now: T2 }))
    blad.mockRestore()
    expect(r).toMatchObject({ wygenerowano: 2, bledy: 1 })
    expect(r.wyniki.map((w) => w.status)).toEqual(['wygenerowano', 'blad', 'wygenerowano'])
    expect(r.wyniki[1]).toMatchObject({ rodzaj: 'wyjatek', message: MSG_BLAD_GENEROWANIA, poprzedniPlik: { data: '01.2027', wgranyRecznie: false } })
    expect((await listaProduktu(a, zly.id))[0]).toMatchObject({ labelDate: '01.2027', fileName: 'stary.pdf' })
  })

  it('D4: baza odrzuca rodzaj z szablonu bez wymiaru', async () => {
    const k = await rodzajSzablonu()
    await expect(a.printFileKind.update({ where: { id: k.id }, data: { widthMm: null } })).rejects.toThrow(/PrintFileKind_szablon_wymiar/)
    await expect(a.printFileKind.update({ where: { id: k.id }, data: { heightMm: null } })).rejects.toThrow(/PrintFileKind_szablon_wymiar/)
  })
})
