// podpowiedzi sprzedażowe rok do roku na bazie, dane fikcyjne bez sieci.
//  - liczby podpowiedzi = liczby raportu sprzedaży dla tych samych dat (odnośnik `raport` daje te same wiersze);
//  - archiwum (rok temu z importu) liczy się przez porownanieSprzedazy, jak w Raportach;
//  - spadek, szczyt z brakującą liczbą wobec stanu dostępnego, brak towaru z historii ruchów stanu;
//  - izolacja firm: podpowiedzi firmy B nie widzą produktów ani sprzedaży firmy A i odwrotnie.
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'
import { createApiKey } from '@/lib/api/zarzadzanie'
import { podpowiedziApi, zapytaniePodpowiedzi } from '@/lib/api/podpowiedzi'
import { ukrytePodpowiedzi, zapiszUkrycie } from '@/lib/podpowiedzi/ukryte'
import type { McpContext } from '@/lib/mcp/kontekst'
import { findTool } from '@/lib/mcp/narzedzia'
import { validate } from '@/lib/mcp/schemat'
import { dniSprzedazyProduktow, OKNO_PIERWSZEGO_ODCZYTU_MS, parseZapytanieSprzedazy, raportSprzedazy } from '@/lib/api/raporty-sprzedaz'
import { pamiecPodpowiedziWTestach, podpowiedziSprzedazowe } from '@/lib/podpowiedzi/dane'
import { fromWarsaw } from '@/lib/rdzen/kalendarz'
import { DEFAULT_WAREHOUSE } from '@/lib/rdzen/stan'
import { ORG_A, ORG_B, testDb, testSystemDb, truncateAll } from './db'
import { tworcaKlucza } from './klucze-tworca'
import { testAppDbUrl, testDbUrl } from './global-setup'
import { ACC, bundle, product, seedBase, type TestChannel } from './rdzen-fixtures'

vi.mock('server-only', () => ({}))
process.env.DATABASE_URL = testDbUrl()
process.env.APP_DATABASE_URL = testAppDbUrl()
const { resetApiLimiters } = await import('@/lib/api/klucze')
const trasa = await import('@/app/api/v1/raporty/podpowiedzi/route')
const { callTool } = await import('@/lib/mcp/serwer')
const { resetMcpLimiters } = await import('@/lib/mcp/limity')

testSystemDb()
const a = testDb()
const b = testDb({ organizationId: ORG_B })
afterAll(async () => {
  await a.$disconnect()
  await b.$disconnect()
})

// dzień odniesienia 24.11.2026: teraz 28.10–24.11.2026, rok temu 28.10–24.11.2025 (Wszystkich Świętych w oknie: 365 dni),
// szczyt 25.11–8.12.2026, rok temu 26.11–9.12.2025, przed szczytem rok temu 12–25.11.2025
const NOW = new Date('2026-11-25T09:00:00Z')

let n = 0
async function zam(db: typeof a, konto: TestChannel, dzien: string, productId: string, qty: number, cena = 10): Promise<void> {
  const id = `z${++n}`
  await db.order.create({ data: { id, ...ACC[konto], externalId: `T-${id}`, status: 'WYSLANE', paymentState: 'PAID', paymentMethod: 'BLIK', totalGross: (qty * cena).toFixed(2), createdAtChannel: fromWarsaw(dzien, 12 * 3600_000) } })
  await db.orderLine.create({ data: { orderId: id, externalLineId: 'L0', productId, qty, unitPriceGross: cena.toFixed(2), vatRate: '23' } })
}
async function arch(db: typeof a, dzien: string, productId: string, qty: number, run: string, cena = 10): Promise<void> {
  const o = await db.archivedOrder.create({ data: { source: 'TEST', ...ACC.ALLEGRO, externalId: `A-${++n}`, channelStatus: 'x', status: 'WYSLANE', createdAtChannel: fromWarsaw(dzien, 12 * 3600_000), paymentState: 'PAID', totalGross: (qty * cena).toFixed(2), currency: 'PLN', trackingNumbers: [], invoiceNumbers: [], importRunId: run } })
  await db.archivedOrderLine.create({ data: { orderId: o.id, externalLineId: 'L0', name: 'Pozycja testowa', productId, qty, lineGross: (qty * cena).toFixed(2), vatRate: '23' } })
}
/** `ile` zamówień po `qty` szt. w kolejnych dniach od `od` */
async function seria(db: typeof a, konto: TestChannel, od: string, ile: number, productId: string, qty: number): Promise<void> {
  for (let i = 0; i < ile; i++) await zam(db, konto, new Date(Date.parse(`${od}T00:00:00Z`) + i * 86_400_000).toISOString().slice(0, 10), productId, qty)
}

/** Konta z danymi od początku 2025 (odczyt sklepu, import archiwum Allegro): okna rok temu są pełne. */
async function poczatkiDanych(db: typeof a): Promise<string> {
  await db.channelCursor.create({ data: { ...ACC.WOO_SD, adapterKey: 'woo.rest.v1', coverageFrom: new Date(fromWarsaw('2025-01-01', 0).getTime() - OKNO_PIERWSZEGO_ODCZYTU_MS) } })
  return (await db.importRun.create({ data: { kind: 'archiwum-allegro', status: 'OK', stats: { konto: ACC.ALLEGRO.channelAccountId, od: fromWarsaw('2025-01-01', 0).toISOString(), do: '2026-11-19T00:00:00.000Z' } } })).id
}

let spadek: string, szczyt: string, brak: string
beforeEach(async () => {
  n = 0
  await truncateAll(a)
  await seedBase(a)
  await seedBase(b)
  const run = await poczatkiDanych(a)
  spadek = await product(a, 'TEST-SPADEK', 500)
  szczyt = await product(a, 'TEST-SZCZYT', 30)
  brak = await product(a, 'TEST-BRAK', 0)
  // historia stanów od 01.10.2026 (pierwszy ruch firmy); TEST-BRAK wyprzedany 30.10.2026 i bez dostawy
  await a.stockMovement.createMany({
    data: [
      { productId: spadek, warehouseId: DEFAULT_WAREHOUSE, deltaPhysical: 500, source: 'INITIAL_IMPORT', reason: 'start', actorId: 'test', createdAt: fromWarsaw('2026-10-01', 8 * 3600_000) },
      { productId: brak, warehouseId: DEFAULT_WAREHOUSE, deltaPhysical: 6, source: 'INITIAL_IMPORT', reason: 'start', actorId: 'test', createdAt: fromWarsaw('2026-10-01', 8 * 3600_000) },
      { productId: brak, warehouseId: DEFAULT_WAREHOUSE, deltaPhysical: -6, source: 'OWN_DISPATCH', reason: 'wydanie', actorId: 'test', createdAt: fromWarsaw('2026-10-30', 10 * 3600_000) },
    ],
  })
  // TEST-SPADEK: rok temu 20 zamówień po 5 szt. (sklep) + 10 z archiwum po 2 szt.; teraz 10 zamówień po 3 szt.
  await seria(a, 'WOO_SD', '2025-10-30', 20, spadek, 5)
  for (let i = 0; i < 10; i++) await arch(a, `2025-11-${String(10 + i).padStart(2, '0')}`, spadek, 2, run)
  await seria(a, 'WOO_SD', '2026-11-01', 10, spadek, 3)
  // TEST-SZCZYT: rok temu przed szczytem 4 szt., w oknie szczytu 12 zamówień po 10 szt.; teraz 7 szt.
  await seria(a, 'WOO_SD', '2025-11-12', 2, szczyt, 2)
  await seria(a, 'WOO_SD', '2025-11-27', 12, szczyt, 10)
  await seria(a, 'WOO_SD', '2026-11-10', 7, szczyt, 1)
  // TEST-BRAK: rok temu 25 zamówień po 2 szt.; teraz 2 zamówienia przed wyprzedaniem
  await seria(a, 'WOO_SD', '2025-10-29', 25, brak, 2)
  await seria(a, 'WOO_SD', '2026-10-28', 2, brak, 3)
})

describe('podpowiedzi sprzedażowe na bazie', () => {
  it('spadek, szczyt i brak towaru z liczbami, a liczby = raport sprzedaży dla tych samych dat', async () => {
    const w = await podpowiedziSprzedazowe(a, { now: NOW })
    expect(w.okna).toMatchObject({ dzien: '2026-11-24', teraz: { od: '2026-10-28', do: '2026-11-24' }, rokTemu: { od: '2025-10-28', do: '2025-11-24' } })
    const id = (x: string) => w.podpowiedzi.find((p) => p.id === x)
    expect(w.podpowiedzi.map((p) => p.id).sort()).toEqual(['brak_towaru:TEST-BRAK', 'spadek:TEST-SPADEK', 'szczyt:TEST-SZCZYT'])

    const sp = id('spadek:TEST-SPADEK')!
    // rok temu: 20 × 5 (sklep, od 30.10) + 10 × 2 (archiwum) = 120; zamówienia przed 28.10 i po 24.11 poza oknem
    expect(sp.liczby).toMatchObject({ teraz: { ilosc: 30, brutto: 300, zamowien: 10 }, rokTemu: { ilosc: 120, brutto: 1200, zamowien: 30 }, dniBezTowaru: 0, dniZTowarem: 28, zmianaProcent: -75 })
    // jeden rok historii i brak stanów sprzed roku idą w `uwagi` (raz), nie obniżają pozycji
    expect(sp.pewnosc).toMatchObject({ poziom: 'wysoka', znaczniki: [] })
    expect(w.uwagi).toHaveLength(2)
    // przesunięcie 365 (Wszystkich Świętych) = „ten sam okres”, nie „te same dni tygodnia”
    expect(sp.zdanie).toContain('w tym samym okresie rok temu')

    const sz = id('szczyt:TEST-SZCZYT')!
    // okno szczytu rok temu 26.11–9.12.2025: 12 × 10 = 120; przed nim 12–25.11.2025: 2 × 2 = 4; teraz 7 szt.
    expect(sz.liczby).toMatchObject({ prognoza: 120, brakuje: 90, dostepny: 30, szczytRokTemu: { ilosc: 120, zamowien: 12 }, przedSzczytemRokTemu: { ilosc: 4 }, teraz: { ilosc: 7 } })
    // Black Friday, Cyber Monday i Mikołajki są w obu oknach: kalendarz nie jest przybliżony
    expect(sz.pewnosc.znaczniki).not.toContain('kalendarz_przyblizony')
    expect(w.kotwice).toMatchObject({ szczyt: ['Black Friday', 'Cyber Monday', 'Mikołajki'], szczytRokTemu: ['Black Friday', 'Cyber Monday', 'Mikołajki'] })
    // szacunek, bez trybu rozkazującego
    expect(sz.zdanie).toContain('szacunek na 25.11–8.12: ok. 120 szt.')
    expect(sz.zdanie).not.toMatch(/przygotuj/i)

    const br = id('brak_towaru:TEST-BRAK')!
    // stan 0 od 30.10 (wydanie w ciągu dnia): bez towaru 31.10–24.11 = 25 dni, 28–30.10 z towarem
    expect(br.liczby).toMatchObject({ dniBezTowaru: 25, dniZTowarem: 3, dniNieznane: 0, dostepny: 0, rokTemu: { ilosc: 50 } })

    // zgodność z raportem: odnośnik podpowiedzi otwiera raport z tymi samymi liczbami produktu
    for (const p of [sp, br]) {
      const r = await raportSprzedazy(a, parseZapytanieSprzedazy(new URL(p.raport, 'http://x').searchParams, NOW), NOW)
      const wiersz = r.produkty.find((x) => x.sku === (p.obiekt as { sku: string }).sku)!
      expect({ ilosc: wiersz.ilosc, brutto: wiersz.brutto, zamowien: wiersz.zamowien }).toEqual(p.liczby.teraz)
      expect({ ilosc: wiersz.porownanie!.ilosc, brutto: wiersz.porownanie!.brutto, zamowien: wiersz.porownanie!.zamowien }).toEqual(p.liczby.rokTemu)
    }
    const rs = await raportSprzedazy(a, parseZapytanieSprzedazy(new URL(sz.raport, 'http://x').searchParams, NOW), NOW)
    const ws = rs.produkty.find((x) => x.sku === 'TEST-SZCZYT')!
    expect(ws.ilosc).toBe(120)
    expect(ws.porownanie!.ilosc).toBe(4)
  })

  it('bez historii stanów (żadnego ruchu) dni są nieznane, a spadek przy braku towaru zostaje sygnałem spadku', async () => {
    await testSystemDb().$executeRawUnsafe(`DELETE FROM "StockMovement"`)
    const w = await podpowiedziSprzedazowe(a, { now: NOW })
    const br = w.podpowiedzi.find((p) => p.obiekt.typ === 'produkt' && p.obiekt.sku === 'TEST-BRAK')!
    expect(br.rodzaj).toBe('spadek')
    expect(br.liczby).toMatchObject({ dniNieznane: 28, dniBezTowaru: 0 })
    expect(br.pewnosc.znaczniki).toContain('historia_stanow_niepelna')
  })

  it('izolacja firm: firma B widzi tylko swoje podpowiedzi, firma A nie widzi sprzedaży firmy B', async () => {
    await b.channelCursor.create({ data: { ...ACC.WOO_SD, adapterKey: 'woo.rest.v1', coverageFrom: new Date(fromWarsaw('2025-01-01', 0).getTime() - OKNO_PIERWSZEGO_ODCZYTU_MS) } })
    // firma B: ten sam SKU co w firmie A (SKU unikalne tylko w firmie), sprzedaż rośnie
    const pb = await product(b, 'TEST-SPADEK', 5)
    await seria(b, 'WOO_SD', '2025-11-01', 20, pb, 1)
    await seria(b, 'WOO_SD', '2026-11-01', 20, pb, 3)
    const wb = await podpowiedziSprzedazowe(b, { now: NOW })
    expect(wb.podpowiedzi.map((p) => p.id)).toEqual(['wzrost:TEST-SPADEK'])
    expect(wb.podpowiedzi[0]!.liczby).toMatchObject({ teraz: { ilosc: 60 }, rokTemu: { ilosc: 20 }, dostepny: 5 })
    expect(wb.wejscie.produkty.map((p) => p.sku)).toEqual(['TEST-SPADEK'])

    const wa = await podpowiedziSprzedazowe(a, { now: NOW })
    expect(wa.podpowiedzi.find((p) => p.id === 'spadek:TEST-SPADEK')!.liczby.teraz.ilosc).toBe(30)
    expect(wa.podpowiedzi.map((p) => p.id)).not.toContain('wzrost:TEST-SPADEK')
  })

  it('firma bez sprzedaży: pusta lista bez błędu', async () => {
    const w = await podpowiedziSprzedazowe(b, { now: NOW })
    expect(w.podpowiedzi).toEqual([])
    expect(w.wejscie.produkty).toEqual([])
  })
})

describe('GET /api/v1/raporty/podpowiedzi i ukrywanie', () => {
  const req = (p: string, token?: string) => new NextRequest(`http://localhost:3100${p}`, { headers: { 'x-forwarded-for': '198.51.100.53', ...(token ? { authorization: `Bearer ${token}` } : {}) } })
  beforeEach(() => resetApiLimiters())

  it('zakres raporty:odczyt, te same liczby co funkcja, filtr rodzaju, limit, 400 na złe parametry, bez danych klientów', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(NOW)
    try {
      expect((await trasa.GET(req('/api/v1/raporty/podpowiedzi'))).status).toBe(401)
      const zly = (await createApiKey(a, { name: 't', scopes: ['stany:odczyt'] }, await tworcaKlucza(a))).token
      expect((await trasa.GET(req('/api/v1/raporty/podpowiedzi', zly))).status).toBe(403)
      const t = (await createApiKey(a, { name: 't', scopes: ['raporty:odczyt'] }, await tworcaKlucza(a))).token
      const res = await trasa.GET(req('/api/v1/raporty/podpowiedzi', t))
      expect(res.status).toBe(200)
      const j = await res.json()
      expect(j).not.toHaveProperty('wejscie')
      expect(j).toMatchObject({ konto: null, wszystkich: 3, ukrytych: 0 })
      expect(j.podpowiedzi.map((p: { id: string }) => p.id).sort()).toEqual(['brak_towaru:TEST-BRAK', 'spadek:TEST-SPADEK', 'szczyt:TEST-SZCZYT'])
      expect(j.podpowiedzi[0]).not.toHaveProperty('waga')
      const funkcja = await podpowiedziApi(a, zapytaniePodpowiedzi({}), NOW)
      expect(j.podpowiedzi).toEqual(JSON.parse(JSON.stringify(funkcja.podpowiedzi)))
      expect(JSON.stringify(j)).not.toMatch(/email|telefon|adres|nazwisko/i)
      const sz = await (await trasa.GET(req('/api/v1/raporty/podpowiedzi?rodzaj=szczyt', t))).json()
      expect(sz.podpowiedzi.map((p: { id: string }) => p.id)).toEqual(['szczyt:TEST-SZCZYT'])
      expect(sz.wszystkich).toBe(1)
      const jeden = await (await trasa.GET(req('/api/v1/raporty/podpowiedzi?limit=1', t))).json()
      expect(jeden.podpowiedzi).toHaveLength(1)
      expect(jeden.wszystkich).toBe(3)
      const konto = await (await trasa.GET(req('/api/v1/raporty/podpowiedzi?konto=WOO:sd&rodzaj=spadek', t))).json()
      for (const p of konto.podpowiedzi) expect(p.raport).toMatch(/&konto=WOO%3Asd$/)
      for (const q of ['rodzaj=zly', 'limit=0', 'limit=51', 'konto=zle konto', 'ukryte=tak', 'od=2026-01-01', 'limit=1&limit=2']) {
        expect((await trasa.GET(req(`/api/v1/raporty/podpowiedzi?${q}`, t))).status, q).toBe(400)
      }
    } finally {
      vi.useRealTimers()
    }
  })

  it('„Nie pokazuj”: ukrycie per firma, idempotentne, wygasa po 30 dniach, przywrócenie; ślad w dzienniku zmian', async () => {
    await zapiszUkrycie(a, 'spadek:TEST-SPADEK', true, 'u1', NOW)
    await zapiszUkrycie(a, 'spadek:TEST-SPADEK', true, 'u2', new Date('2026-11-26T09:00:00Z')) // nie przesuwa daty
    const w = await podpowiedziApi(a, zapytaniePodpowiedzi({}), NOW)
    expect(w.ukrytych).toBe(1)
    expect(w.podpowiedzi.find((p) => p.id === 'spadek:TEST-SPADEK')!.ukryta).toBe(true)
    const bez = await podpowiedziApi(a, zapytaniePodpowiedzi({ ukryte: 'bez' }), NOW)
    expect(bez.podpowiedzi.map((p) => p.id)).not.toContain('spadek:TEST-SPADEK')
    expect(bez.wszystkich).toBe(3)
    // firma B ma własne ustawienia: ukrycie w A nic u niej nie zmienia, a jej zapis nie widzi ustawień A
    const orgB = await b.organization.findUnique({ where: { id: ORG_B }, select: { settings: true } })
    expect(JSON.stringify(orgB?.settings ?? {})).not.toContain('TEST-SPADEK')
    expect(await b.organization.findUnique({ where: { id: ORG_A }, select: { id: true } })).toBeNull()
    // po 30 dniach ukrycie wygasa (dzień ukrycia 25.11 → widoczne od 25.12)
    expect(Object.keys(await ukrytePodpowiedzi(a, new Date('2026-12-24T12:00:00Z')))).toEqual(['spadek:TEST-SPADEK'])
    expect(await ukrytePodpowiedzi(a, new Date('2026-12-25T12:00:00Z'))).toEqual({})
    const org = await a.organization.findUnique({ where: { id: ORG_A }, select: { settings: true } })
    expect((org!.settings as { podpowiedzi: { ukryte: Record<string, { od: string; kto: string }> } }).podpowiedzi.ukryte['spadek:TEST-SPADEK']).toEqual({ od: '2026-11-25', kto: 'u1' })
    await zapiszUkrycie(a, 'spadek:TEST-SPADEK', false, 'u1', NOW)
    expect((await podpowiedziApi(a, zapytaniePodpowiedzi({}), NOW)).ukrytych).toBe(0)
    const slad = await testSystemDb().auditLog.findMany({ where: { entity: 'Organization.podpowiedzi' }, orderBy: { createdAt: 'asc' } })
    expect(slad.map((x) => (x.after as { ukryta: boolean }).ukryta)).toEqual([true, false])
    await expect(zapiszUkrycie(a, 'inne:TEST', true, 'u1', NOW)).rejects.toThrow()
  })

  it('MCP podpowiedzi_sprzedazowe: zakres mcp:odczyt, wynik zgodny ze schematem i z API', async () => {
    resetMcpLimiters()
    const ctx = (scopes: string[]): McpContext => ({ db: a, organizationId: ORG_A, source: { kind: 'panel', userId: 'u' }, scopes: new Set(scopes) as McpContext['scopes'], now: () => NOW })
    const odmowa = await callTool(ctx([]), 'podpowiedzi_sprzedazowe', {})
    expect(odmowa.result.isError).toBe(true)
    const ok = await callTool(ctx(['mcp:odczyt']), 'podpowiedzi_sprzedazowe', { rodzaj: ['spadek', 'brak_towaru'], limit: 5 })
    expect(ok.result.isError, ok.result.content[0]?.text).toBeFalsy()
    const s = ok.result.structuredContent as { podpowiedzi: { id: string; rodzaj: string; raport: string }[] }
    expect(s.podpowiedzi.map((p) => p.id).sort()).toEqual(['brak_towaru:TEST-BRAK', 'spadek:TEST-SPADEK'])
    expect(validate(findTool('podpowiedzi_sprzedazowe')!.outputSchema, s)).toEqual([])
    const zle = await callTool(ctx(['mcp:odczyt']), 'podpowiedzi_sprzedazowe', { rodzaj: ['cos'] })
    expect(zle.result.isError).toBe(true)
    // opis mówi agentowi: fakty, sprawdź raportem, znaczniki pewności, decyzja człowieka
    const opis = findTool('podpowiedzi_sprzedazowe')!.description
    for (const frag of ['FAKTY', 'raport_sprzedazy', 'porownaj=wlasny', 'produktow=1000', 'zamień okresy miejscami', 'uwagi', 'kalendarz_przyblizony', 'malo_dni_z_towarem', 'stan_wspolny', 'decyzję podejmuje człowiek']) expect(opis).toContain(frag)
  })
  it('dane konta zaczynają się w 14 dniach przed szczytem rok temu = szczyt z niepełnymi danymi i dopiskiem', async () => {
    // sklep czytany od 20.11.2025: okno „przed szczytem” 12–25.11.2025 ucięte (wcześniej sprawdzane tylko od 26.11)
    await a.channelCursor.updateMany({ data: { coverageFrom: new Date(fromWarsaw('2025-11-20', 0).getTime() - OKNO_PIERWSZEGO_ODCZYTU_MS) } })
    const w = await podpowiedziSprzedazowe(a, { now: NOW })
    const sz = w.podpowiedzi.find((p) => p.id === 'szczyt:TEST-SZCZYT')
    expect(w.wejscie.znacznikiSzczytu.kontaNiepelne.length).toBeGreaterThan(0)
    expect(sz!.pewnosc.poziom).toBe('niska')
    expect(sz!.pewnosc.znaczniki).toContain('niepelne_dane_rok_temu')
    expect(sz!.zdanie).toContain('rok temu jest niepełny')
  })

  it('stan produktu zaimportowany kilka dni temu: dni przed importem nieznane, tempo z całego okna, zdanie bez absurdalnych liczb', async () => {
    // firma prowadzi stany od 01.10, ten produkt dostał stan importem dopiero 20.11 (122 szt.); sprzedaż 2 952 szt.
    // w 28 dni (24 dni po 105, 4 dni po 108) wobec 295 szt. rok temu (5 zamówień po 59)
    const imp = await product(a, 'TEST-IMPORT', 122)
    await a.stockMovement.create({ data: { productId: imp, warehouseId: DEFAULT_WAREHOUSE, deltaPhysical: 122, source: 'INITIAL_IMPORT', reason: 'start', actorId: 'test', createdAt: fromWarsaw('2026-11-20', 8 * 3600_000) } })
    for (let i = 0; i < 28; i++) await zam(a, 'WOO_SD', new Date(Date.parse('2026-10-28T00:00:00Z') + i * 86_400_000).toISOString().slice(0, 10), imp, i < 24 ? 105 : 108)
    await seria(a, 'WOO_SD', '2025-11-01', 5, imp, 59)
    const w = await podpowiedziSprzedazowe(a, { now: NOW })
    const p = w.podpowiedzi.find((x) => x.id === 'wzrost:TEST-IMPORT')!
    expect(p.liczby).toMatchObject({ teraz: { ilosc: 2952 }, rokTemu: { ilosc: 295 }, dniNieznane: 23, dniBezTowaru: 0, dniZTowarem: 5, dniTempa: 28, zmianaProcent: 900.7, zapasDni: 1.2, historiaStanowNiepelna: true })
    expect(p.zdanie).toContain('ok. 10 razy więcej')
    expect(p.zdanie).toContain('na ok. 1 dzień')
    expect(p.pewnosc.znaczniki).toContain('historia_stanow_niepelna')
  })

  it('towar wytwarzany na bieżąco: stan zerowy na granicach dni i sprzedaż codziennie = dni z towarem, tempo z całego okna', async () => {
    // stan od 01.10, w oknie zero na granicach każdego dnia (przyjęcie i wydanie z programu do faktur tego samego dnia
    // się znoszą), dziś rano przyjęcie 122 szt.; sprzedaż 100 szt. dziennie przez 28 dni wobec 280 szt. rok temu
    const biez = await product(a, 'TEST-BIEZACO', 122)
    const ruch = (deltaPhysical: number, dzien: string, h: number, source: 'INITIAL_IMPORT' | 'WFIRMA_SYNC') => ({ productId: biez, warehouseId: DEFAULT_WAREHOUSE, deltaPhysical, source, reason: 'test', actorId: 'test', createdAt: fromWarsaw(dzien, h * 3600_000) })
    await a.stockMovement.createMany({ data: [ruch(5, '2026-10-01', 8, 'INITIAL_IMPORT'), ruch(-5, '2026-10-01', 10, 'WFIRMA_SYNC'), ruch(122, '2026-11-25', 7, 'WFIRMA_SYNC')] })
    await seria(a, 'WOO_SD', '2026-10-28', 28, biez, 100)
    await seria(a, 'WOO_SD', '2025-11-01', 5, biez, 56)
    const w = await podpowiedziSprzedazowe(a, { now: NOW })
    const p = w.podpowiedzi.find((x) => x.id === 'wzrost:TEST-BIEZACO')!
    expect(p.liczby).toMatchObject({ teraz: { ilosc: 2800 }, rokTemu: { ilosc: 280 }, dniBezTowaru: 0, dniNieznane: 0, dniZTowarem: 28, dniTempa: 28, zmianaProcent: 900, zapasDni: 1.2 })
    expect(p.zdanie).toContain('ok. 10 razy więcej)')
    expect(p.zdanie).not.toContain('liczone z')
  })

  it('dni sprzedaży produktów: bez anulowanych, z archiwum, zestaw daje dzień sobie i składnikom, tylko dla podanych produktów', async () => {
    const skl = await product(a, 'TEST-SKL', 0)
    const zestaw = await bundle(a, 'TEST-ZESTAW', [{ id: skl, qty: 2 }])
    await zam(a, 'WOO_SD', '2026-11-03', zestaw, 1)
    await zam(a, 'WOO_SD', '2026-11-04', skl, 1)
    await zam(a, 'WOO_SD', '2026-11-05', skl, 1)
    await a.order.update({ where: { id: `z${n}` }, data: { status: 'ANULOWANE' } })
    const run = (await a.importRun.findFirst({ where: { kind: 'archiwum-allegro' } }))!.id
    await arch(a, '2026-11-06', skl, 1, run)
    const d = await dniSprzedazyProduktow(a, [skl, zestaw], '2026-10-28', '2026-11-24')
    expect([...(d.get(skl) ?? [])].sort()).toEqual(['2026-11-03', '2026-11-04', '2026-11-06'])
    expect([...(d.get(zestaw) ?? [])]).toEqual(['2026-11-03'])
    // produkty spoza listy nie wracają, choć sprzedawały się w oknie
    expect(d.has(spadek)).toBe(false)
    expect((await dniSprzedazyProduktow(a, [spadek], '2026-11-01', '2026-11-10')).get(spadek)?.size).toBe(10)
  })

  it('produkt sprzedawany tylko teraz (nowy) wchodzi do wejścia silnika ze sprzedażą teraz i zerem rok temu', async () => {
    const nowy = await product(a, 'TEST-NOWY', 100)
    await seria(a, 'WOO_SD', '2026-11-02', 6, nowy, 2)
    const w = await podpowiedziSprzedazowe(a, { now: NOW })
    expect(w.wejscie.produkty.find((p) => p.sku === 'TEST-NOWY')).toMatchObject({ teraz: { ilosc: 12, zamowien: 6 }, rokTemu: { ilosc: 0 } })
    expect(w.podpowiedzi.some((p) => p.id.endsWith(':TEST-NOWY'))).toBe(false)
  })

  it('brak towaru z zerową sprzedażą teraz: odnośnik z okresami zamienionymi miejscami daje wiersz z tymi samymi liczbami', async () => {
    const zero = await product(a, 'TEST-ZERO', 0)
    await a.stockMovement.createMany({
      data: [
        { productId: zero, warehouseId: DEFAULT_WAREHOUSE, deltaPhysical: 4, source: 'INITIAL_IMPORT', reason: 'start', actorId: 'test', createdAt: fromWarsaw('2026-10-01', 8 * 3600_000) },
        { productId: zero, warehouseId: DEFAULT_WAREHOUSE, deltaPhysical: -4, source: 'OWN_DISPATCH', reason: 'wydanie', actorId: 'test', createdAt: fromWarsaw('2026-10-02', 10 * 3600_000) },
      ],
    })
    await seria(a, 'WOO_SD', '2025-10-29', 25, zero, 2)
    const w = await podpowiedziSprzedazowe(a, { now: NOW })
    const p = w.podpowiedzi.find((x) => x.id === 'brak_towaru:TEST-ZERO')!
    expect(p.liczby).toMatchObject({ teraz: { ilosc: 0 }, rokTemu: { ilosc: 50 }, dniBezTowaru: 28 })
    const sp = new URL(p.raport, 'http://x').searchParams
    // A = teraz: produktu bez sprzedaży nie ma w tabeli raportu
    sp.set('produktow', '1000')
    const r = await raportSprzedazy(a, parseZapytanieSprzedazy(sp, NOW), NOW)
    expect(r.produkty.find((x) => x.sku === 'TEST-ZERO')).toBeUndefined()
    // zamiana okresów miejscami (opis MCP): wiersz jest, liczby te same
    const zam = new URLSearchParams({ od: sp.get('porownaj_od')!, do: sp.get('porownaj_do')!, grupuj: 'dzien', porownaj: 'wlasny', porownaj_od: sp.get('od')!, porownaj_do: sp.get('do')!, produktow: '1000' })
    const r2 = await raportSprzedazy(a, parseZapytanieSprzedazy(zam, NOW), NOW)
    const wiersz = r2.produkty.find((x) => x.sku === 'TEST-ZERO')!
    expect({ ilosc: wiersz.ilosc, brutto: wiersz.brutto, zamowien: wiersz.zamowien }).toEqual(p.liczby.rokTemu)
    expect(wiersz.porownanie).toMatchObject({ ilosc: 0, zamowien: 0 })
  })

  it('zapis ukrycia nie rusza innych kluczy ustawień firmy, trzy równoległe zapisy nie gubią się', async () => {
    await a.organization.update({ where: { id: ORG_A }, data: { settings: { firma: { nazwa: 'Sklep testowy' }, kafleSprzedazy: ['brutto'], podpowiedzi: { inne: 1 } } } })
    await Promise.all([
      zapiszUkrycie(a, 'spadek:TEST A', true, 'u1', NOW),
      zapiszUkrycie(a, 'spadek:TEST-B', true, 'u2', NOW),
      zapiszUkrycie(a, 'szczyt:TEST-C', true, 'u3', NOW),
    ])
    const org = await a.organization.findUnique({ where: { id: ORG_A }, select: { settings: true } })
    expect(org!.settings).toMatchObject({ firma: { nazwa: 'Sklep testowy' }, kafleSprzedazy: ['brutto'], podpowiedzi: { inne: 1 } })
    expect(Object.keys(await ukrytePodpowiedzi(a, NOW)).sort()).toEqual(['spadek:TEST A', 'spadek:TEST-B', 'szczyt:TEST-C'])
  })

  it('pamięć wyników per firma: dwie firmy nie widzą swoich wyników, „Nie pokazuj” działa od razu mimo pamięci', async () => {
    pamiecPodpowiedziWTestach(true)
    try {
      const wa = await podpowiedziApi(a, zapytaniePodpowiedzi({}), NOW)
      const wb = await podpowiedziApi(b, zapytaniePodpowiedzi({}), NOW)
      expect(wa.wszystkich).toBeGreaterThan(0)
      expect(wb.wszystkich).toBe(0)
      // nowa sprzedaż w trakcie TTL: wynik z pamięci (ten sam stanNa), więc druga firma i tak nie dostaje cudzego
      await seria(a, 'WOO_SD', '2026-11-20', 3, spadek, 30)
      const wa2 = await podpowiedziApi(a, zapytaniePodpowiedzi({}), new Date(NOW.getTime() + 60_000))
      expect(wa2.stanNa).toBe(wa.stanNa)
      expect((await podpowiedziApi(b, zapytaniePodpowiedzi({}), NOW)).wszystkich).toBe(0)
      // ukrycie czytane poza pamięcią
      await zapiszUkrycie(a, 'spadek:TEST-SPADEK', true, 'u1', NOW)
      const wa3 = await podpowiedziApi(a, zapytaniePodpowiedzi({ ukryte: 'bez' }), new Date(NOW.getTime() + 120_000))
      expect(wa3.stanNa).toBe(wa.stanNa)
      expect(wa3.podpowiedzi.map((p) => p.id)).not.toContain('spadek:TEST-SPADEK')
      // po TTL liczy od nowa
      const po = await podpowiedziApi(a, zapytaniePodpowiedzi({}), new Date(NOW.getTime() + 31 * 60_000))
      expect(po.stanNa).not.toBe(wa.stanNa)
    } finally {
      pamiecPodpowiedziWTestach(false)
    }
  })
})
