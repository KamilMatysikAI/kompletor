// Ustawienia → Pliki do druku: zapis listy rodzajów przez akcję ekranu (pola formularza jak w przeglądarce), błąd
// walidacji przy właściwym polu, archiwizacja przy usunięciu wiersza (pliki przy produktach zostają), drukarka spoza
// dzisiejszych raportów stanowisk zachowana przy zapisie, odmowa bez uprawnienia `ustawienia`, lista drukarek
// do wyboru z raportów włączonych stanowisk, rodzaj „z szablonu” (pola etykiety, wymagany wymiar, przełączenie z powrotem
// na gotowy plik bez utraty plików i pól). Do tego odmowa wydruku testowego A4 na drukarce etykiet kolorowych.
// Sesja z atrapy kontekstu panelu, dane fikcyjne.
import type { PrismaClient } from '@prisma/client'
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { ORG_A, ORG_B, testDb, truncateAll } from './db'
import { drukarka } from './druk-pomocnicze'

const sesja: { db: PrismaClient | null; uprawnienia: Set<string> } = { db: null, uprawnienia: new Set() }

vi.mock('server-only', () => ({}))
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }))
const kontekst = () => ({ db: sesja.db, permissions: sesja.uprawnienia, user: { id: 'osoba-testowa' }, organization: { organizationId: ORG_A } })
vi.mock('@/lib/panel/kontekst', () => ({
  requireSession: async () => kontekst(),
  requirePermission: async (p: string) => {
    if (!sesja.uprawnienia.has(p)) throw new Error(`brak uprawnienia ${p}`)
    return kontekst()
  },
}))

const { zapiszRodzajeAkcja } = await import('@/app/(panel)/ustawienia/pliki-druku/akcje')
const { testuj } = await import('@/app/(panel)/ustawienia/druk/akcje')
const { ustawieniaRodzajow, rodzajeZFormularza } = await import('@/lib/produkty/pliki-druku-ustawienia')
const { listaRodzajow } = await import('@/lib/produkty/pliki-druku')
const { dodajStanowisko } = await import('@/lib/druk/stanowiska')
const { wydrukTestowy, MSG_BEZ_TESTU_ETYKIET } = await import('@/lib/druk/panel')

const a = testDb()
const b = testDb({ organizationId: ORG_B })
const T = new Date('2026-12-15T10:00:00Z')

afterAll(async () => {
  await a.$disconnect()
  await b.$disconnect()
})
beforeEach(async () => {
  await truncateAll()
  Object.assign(sesja, { db: a, uprawnienia: new Set(['panel.podglad', 'ustawienia']) })
})

interface Wiersz {
  id?: string
  nazwa: string
  kopie?: string
  rola?: string
  szer?: string
  wys?: string
  /** pola szablonu: formularz wysyła je w każdym wierszu, gdy którykolwiek wiersz je ma (jak ekran) */
  zrodlo?: string
  stopka?: string
  podpis?: string
  partia?: boolean
  formatDaty?: string
}
/** Formularz jak z przeglądarki: pola wierszy po kolei. */
function formularz(wiersze: Wiersz[]): FormData {
  const f = new FormData()
  f.set('zmiany', 'tak')
  for (const w of wiersze) {
    f.append('rodzaj-id', w.id ?? '')
    f.append('rodzaj-nazwa', w.nazwa)
    f.append('rodzaj-kopie', w.kopie ?? '1')
    f.append('rodzaj-rola', w.rola ?? '')
    f.append('rodzaj-szerokosc', w.szer ?? '')
    f.append('rodzaj-wysokosc', w.wys ?? '')
    if (wiersze.some((x) => x.zrodlo !== undefined)) {
      f.append('rodzaj-zrodlo', w.zrodlo ?? 'PLIK')
      f.append('rodzaj-stopka', w.stopka ?? '')
      f.append('rodzaj-podpis-daty', w.podpis ?? 'Najlepiej spożyć przed')
      f.append('rodzaj-partia', w.partia ? 'tak' : 'nie')
      if (w.formatDaty !== undefined) f.append('rodzaj-format-daty', w.formatDaty)
    }
  }
  return f
}

async function stanowisko(db: PrismaClient, code: string, role: string[], wersja = '0.3.0') {
  const id = await dodajStanowisko(db, { code, name: `Komputer ${code}` }, 'u')
  await db.printStation.update({ where: { id }, data: { printers: role.map((r) => drukarka(r)), lastReportAt: T, agentVersion: wersja } })
  return id
}

describe('Ustawienia → Pliki do druku: zapis listy rodzajów', () => {
  it('zapis listy z formularza: kolejność, liczba sztuk, drukarka, wymiar z przecinkiem, puste pola = wg stanowiska', async () => {
    const r = await zapiszRodzajeAkcja({}, formularz([
      { nazwa: 'Etykieta przednia', kopie: '2', rola: 'ETYKIETY_1', szer: '50', wys: '70,5' },
      { nazwa: '  Instrukcja ', kopie: '1' },
    ]))
    expect(r.ok).toBe(true)
    expect(r.komunikat).toBe('Zapisano rodzaje plików: 2.')
    expect(r.rodzaje!.map((x) => [x.name, x.defaultCopies, x.role, x.widthMm, x.heightMm, x.pliki])).toEqual([
      ['Etykieta przednia', 2, 'ETYKIETY_1', 50, 70.5, 0],
      ['Instrukcja', 1, null, null, null, 0],
    ])
    expect(await a.auditLog.count({ where: { entity: 'PrintFileKind' } })).toBe(1)
    // druga firma nic nie widzi
    expect((await ustawieniaRodzajow(b)).rodzaje).toEqual([])
  })

  it('błąd walidacji wraca z id pola wiersza i niczego nie zapisuje', async () => {
    const zlaKopia = await zapiszRodzajeAkcja({}, formularz([{ nazwa: 'Etykieta przednia' }, { nazwa: 'Instrukcja', kopie: '501' }]))
    expect(zlaKopia).toMatchObject({ ok: false, pole: 'rodzaj-1-kopie' })
    expect(zlaKopia.komunikat).toMatch(/od 1 do 500/)
    expect(await zapiszRodzajeAkcja({}, formularz([{ nazwa: 'Instrukcja', kopie: '' }]))).toMatchObject({ ok: false, pole: 'rodzaj-0-kopie' })
    expect(await zapiszRodzajeAkcja({}, formularz([{ nazwa: '   ' }]))).toMatchObject({ ok: false, pole: 'rodzaj-0-nazwa' })
    expect(await zapiszRodzajeAkcja({}, formularz([{ nazwa: 'A' }, { nazwa: 'a' }]))).toMatchObject({ ok: false, pole: 'rodzaj-1-nazwa' })
    expect(await zapiszRodzajeAkcja({}, formularz([{ nazwa: 'A', szer: 'abc' }]))).toMatchObject({ ok: false, pole: 'rodzaj-0-szerokosc' })
    expect(await zapiszRodzajeAkcja({}, formularz([{ nazwa: 'A', wys: '0' }]))).toMatchObject({ ok: false, pole: 'rodzaj-0-wysokosc' })
    expect(await zapiszRodzajeAkcja({}, formularz([{ nazwa: 'A', rola: 'DOWOLNA' }]))).toMatchObject({ ok: false, pole: 'rodzaj-0-rola' })
    expect(await listaRodzajow(a)).toEqual([])
  })

  it('usunięcie wiersza archiwizuje rodzaj (pliki przy produktach zostają), zmiana kolejności i nazwy zachowuje id', async () => {
    const r1 = await zapiszRodzajeAkcja({}, formularz([{ nazwa: 'Etykieta przednia' }, { nazwa: 'Etykieta tylna' }, { nazwa: 'Instrukcja' }]))
    const [przod, tyl, instr] = r1.rodzaje!
    const produkt = await a.product.create({ data: { sku: 'P-1', kind: 'STOCKED', unit: 'SZT', nameAccounting: 'Produkt', title: 'Produkt' } })
    await a.productPrintFile.create({ data: { id: 'plik-1', productId: produkt.id, kindId: tyl!.id, fileKey: `druk/${produkt.id}/plik-1`, fileName: 'tyl.pdf', size: 10, actorId: 'u' } })
    expect((await ustawieniaRodzajow(a)).rodzaje.map((x) => x.pliki)).toEqual([0, 1, 0])

    const r2 = await zapiszRodzajeAkcja({}, formularz([{ id: instr!.id, nazwa: 'Instrukcja obsługi' }, { id: przod!.id, nazwa: 'Etykieta przednia' }]))
    expect(r2).toMatchObject({ ok: true, komunikat: 'Zapisano rodzaje plików: 2, usunięte z listy: 1.' })
    expect(r2.rodzaje!.map((x) => [x.id, x.name])).toEqual([
      [instr!.id, 'Instrukcja obsługi'],
      [przod!.id, 'Etykieta przednia'],
    ])
    const wszystkie = await listaRodzajow(a, { zArchiwum: true })
    expect(wszystkie.find((k) => k.id === tyl!.id)!.archivedAt).not.toBeNull()
    expect(await a.productPrintFile.findUnique({ where: { id: 'plik-1' } })).toMatchObject({ active: true, kindId: tyl!.id })
  })

  it('drukarka, której dziś nie zgłasza żadne stanowisko, jest na liście jako niedostępna i zostaje po zapisie', async () => {
    await stanowisko(a, 'biuro', ['A4', 'ETYKIETY_1'])
    const wylaczone = await stanowisko(a, 'stare', ['TERMICZNA_1'])
    await a.printStation.update({ where: { id: wylaczone }, data: { disabledAt: T } })
    await stanowisko(b, 'obca', ['ETYKIETY_2'])
    const r1 = await zapiszRodzajeAkcja({}, formularz([{ nazwa: 'Etykieta przednia', rola: 'ETYKIETY_3' }]))
    expect(r1.ok).toBe(true)
    expect(r1.drukarki).toEqual([
      { rola: 'A4', etykieta: 'A4 (Komputer biuro)', niedostepna: false },
      { rola: 'ETYKIETY_1', etykieta: 'Etykiety kolorowe 1 (Komputer biuro)', niedostepna: false },
      { rola: 'ETYKIETY_3', etykieta: 'Etykiety kolorowe 3 (niedostępna)', niedostepna: true },
    ])
    // ponowny zapis formularza z tą samą wartością pola (zmiana samej liczby sztuk) nie gubi drukarki
    const r2 = await zapiszRodzajeAkcja({}, formularz([{ id: r1.rodzaje![0]!.id, nazwa: 'Etykieta przednia', kopie: '3', rola: 'ETYKIETY_3' }]))
    expect(r2.rodzaje![0]).toMatchObject({ role: 'ETYKIETY_3', defaultCopies: 3 })
  })

  it('bez uprawnienia `ustawienia` akcja odmawia i nic nie zapisuje', async () => {
    sesja.uprawnienia = new Set(['panel.podglad', 'produkty.dodawanie', 'pakowanie.stanowisko'])
    await expect(zapiszRodzajeAkcja({}, formularz([{ nazwa: 'Etykieta przednia' }]))).rejects.toThrow(/brak uprawnienia ustawienia/)
    expect(await a.printFileKind.count()).toBe(0)
  })

  it('rodzaj z szablonu: format daty „miesiąc i rok” zapisany z formularza, zła wartość = błąd przy polu, brak pola = bez zmiany', async () => {
    expect(await zapiszRodzajeAkcja({}, formularz([{ nazwa: 'Etykieta mała', zrodlo: 'SZABLON', szer: '58', wys: '43', formatDaty: 'ROK' }]))).toMatchObject({ ok: false, pole: 'rodzaj-0-format-daty' })
    const r1 = await zapiszRodzajeAkcja({}, formularz([{ nazwa: 'Etykieta mała', zrodlo: 'SZABLON', szer: '58', wys: '43', formatDaty: 'MIESIAC' }]))
    expect(r1.ok).toBe(true)
    expect(r1.rodzaje![0]).toMatchObject({ source: 'SZABLON', templateDateFormat: 'MIESIAC' })
    // wiersz bez pola formatu (np. starszy formularz): format zostaje
    const r2 = await zapiszRodzajeAkcja({}, formularz([{ id: r1.rodzaje![0]!.id, nazwa: 'Etykieta mała', zrodlo: 'SZABLON', szer: '58', wys: '43' }]))
    expect(r2.rodzaje![0]).toMatchObject({ templateDateFormat: 'MIESIAC' })
    const r3 = await zapiszRodzajeAkcja({}, formularz([{ id: r1.rodzaje![0]!.id, nazwa: 'Etykieta mała', zrodlo: 'SZABLON', szer: '58', wys: '43', formatDaty: 'DZIEN' }]))
    expect(r3.rodzaje![0]).toMatchObject({ templateDateFormat: 'DZIEN' })
  })

  it('rodzaj z szablonu: pola etykiety zapisane, bez wymiaru błąd przy szerokości, powrót na gotowy plik zostawia pliki i pola', async () => {
    const bezWymiaru = await zapiszRodzajeAkcja({}, formularz([{ nazwa: 'Etykieta przednia' }, { nazwa: 'Etykieta tylna', zrodlo: 'SZABLON' }]))
    expect(bezWymiaru).toMatchObject({ ok: false, pole: 'rodzaj-1-szerokosc' })
    expect(bezWymiaru.komunikat).toMatch(/co najmniej 20 × 15 mm/)
    expect(await zapiszRodzajeAkcja({}, formularz([{ nazwa: 'Etykieta tylna', zrodlo: 'SZABLON', szer: '10', wys: '40' }]))).toMatchObject({ ok: false, pole: 'rodzaj-0-szerokosc' })
    expect(await zapiszRodzajeAkcja({}, formularz([{ nazwa: 'Etykieta tylna', zrodlo: 'INNE', szer: '60', wys: '40' }]))).toMatchObject({ ok: false, pole: 'rodzaj-0-zrodlo' })
    expect(await zapiszRodzajeAkcja({}, formularz([{ nazwa: 'Etykieta tylna', zrodlo: 'SZABLON', szer: '60', wys: '40', stopka: 'x'.repeat(501) }]))).toMatchObject({ ok: false, pole: 'rodzaj-0-stopka' })
    expect(await zapiszRodzajeAkcja({}, formularz([{ nazwa: 'Etykieta tylna', zrodlo: 'SZABLON', szer: '60', wys: '40', podpis: 'p'.repeat(61) }]))).toMatchObject({ ok: false, pole: 'rodzaj-0-podpis-daty' })
    expect(await listaRodzajow(a)).toEqual([])

    const r1 = await zapiszRodzajeAkcja({}, formularz([
      { nazwa: 'Etykieta przednia' },
      { nazwa: 'Etykieta tylna', zrodlo: 'SZABLON', szer: '60', wys: '40', stopka: 'Producent: nazwa producenta\r\nPrzechowywać w suchym miejscu.  ', podpis: 'Najlepiej spożyć przed', partia: true },
    ]))
    expect(r1.ok).toBe(true)
    const [przod, tyl] = r1.rodzaje!
    expect(przod).toMatchObject({ source: 'PLIK', templateShowBatch: false })
    expect(tyl).toMatchObject({ source: 'SZABLON', widthMm: 60, heightMm: 40, templateFooter: 'Producent: nazwa producenta\nPrzechowywać w suchym miejscu.', templateDateLabel: 'Najlepiej spożyć przed', templateShowBatch: true })

    // plik przy produkcie, potem rodzaj z powrotem na gotowy plik: plik i pola szablonu zostają
    const produkt = await a.product.create({ data: { sku: 'P-1', kind: 'STOCKED', unit: 'SZT', nameAccounting: 'Produkt', title: 'Produkt' } })
    await a.productPrintFile.create({ data: { id: 'plik-1', productId: produkt.id, kindId: tyl!.id, fileKey: `druk/${produkt.id}/plik-1`, fileName: 'tyl.pdf', size: 10, actorId: 'u', generated: true, labelDate: '30.06.2027' } })
    const r2 = await zapiszRodzajeAkcja({}, formularz([
      { id: przod!.id, nazwa: 'Etykieta przednia' },
      { id: tyl!.id, nazwa: 'Etykieta tylna', zrodlo: 'PLIK', szer: '60', wys: '40', stopka: tyl!.templateFooter!, podpis: tyl!.templateDateLabel!, partia: true },
    ]))
    expect(r2.ok).toBe(true)
    expect(r2.rodzaje![1]).toMatchObject({ id: tyl!.id, source: 'PLIK', templateFooter: tyl!.templateFooter, templateShowBatch: true, pliki: 1 })
    expect(await a.productPrintFile.findUnique({ where: { id: 'plik-1' } })).toMatchObject({ active: true, kindId: tyl!.id })
    // gotowy plik nie wymaga wymiaru
    const r3 = await zapiszRodzajeAkcja({}, formularz([{ id: przod!.id, nazwa: 'Etykieta przednia' }, { id: tyl!.id, nazwa: 'Etykieta tylna', zrodlo: 'PLIK' }]))
    expect(r3.ok).toBe(true)
  })

  it('odczyt formularza: pola szablonu tylko, gdy formularz je wysłał; „tak” = numer partii', () => {
    expect(rodzajeZFormularza(formularz([{ nazwa: 'X', zrodlo: 'SZABLON', stopka: 'S', podpis: '', partia: true }, { nazwa: 'Y' }]))).toEqual([
      { id: null, name: 'X', defaultCopies: 1, role: null, widthMm: null, heightMm: null, source: 'SZABLON', templateFooter: 'S', templateDateLabel: '', templateShowBatch: true },
      { id: null, name: 'Y', defaultCopies: 1, role: null, widthMm: null, heightMm: null, source: 'PLIK', templateFooter: '', templateDateLabel: 'Najlepiej spożyć przed', templateShowBatch: false },
    ])
  })

  it('odczyt formularza: liczby z polskim przecinkiem, puste wymiary = null, pusty id = nowy rodzaj', () => {
    expect(rodzajeZFormularza(formularz([{ id: 'k1', nazwa: 'X', kopie: '4', rola: 'A4', szer: '12,5', wys: ' ' }, { nazwa: 'Y', kopie: 'x' }]))).toEqual([
      { id: 'k1', name: 'X', defaultCopies: 4, role: 'A4', widthMm: 12.5, heightMm: null },
      { id: null, name: 'Y', defaultCopies: NaN, role: null, widthMm: null, heightMm: null },
    ])
  })
})

describe('Ustawienia → Druk: wydruk testowy na drukarce etykiet kolorowych', () => {
  it('ETYKIETY_1: funkcja i akcja odmawiają czytelnym komunikatem, zlecenie nie powstaje; A4 tego samego stanowiska drukuje', async () => {
    const id = await stanowisko(a, 'etykiety', ['A4', 'ETYKIETY_1'])
    await expect(wydrukTestowy(a, id, 'ETYKIETY_1', 'u', T)).rejects.toThrow(MSG_BEZ_TESTU_ETYKIET)
    const f = new FormData()
    f.set('id', id)
    f.set('rola', 'ETYKIETY_1')
    expect(await testuj({ error: null, ok: null }, f)).toEqual({ error: MSG_BEZ_TESTU_ETYKIET, ok: null })
    expect(await a.printJob.count()).toBe(0)
    const ok = await wydrukTestowy(a, id, 'A4', 'u', T)
    expect(ok).toMatchObject({ status: 'OCZEKUJE' })
    expect(await a.printJob.count()).toBe(1)
  })
})
