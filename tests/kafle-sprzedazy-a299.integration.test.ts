// kafle sprzedaży na Pulpicie na danych fikcyjnych bez sieci.
//  - kwoty kafli = kwoty raportu sprzedaży za ten sam zakres i to samo porównanie (jedna funkcja licząca), w obu
//    wariantach ustawienia (poprzedni okres, rok wcześniej) i dla bieżącego miesiąca;
//  - rok do roku z archiwum: zamówienia z archiwum liczą się w okresie odniesienia, procent jest;
//  - rok do roku bez archiwum: okres odniesienia przed początkiem danych = „brak danych sprzed …”, bez procentu;
//  - aktywne oferty: tylko aktywne, zatwierdzone, na aktywnych kontach;
//  - ustawienie firmy: domyślne 30 dni i poprzedni okres, zapis z AuditLog bez ruszania reszty ustawień, osobno dla firm.
//  - poprawki po przeglądzie: pełne dni do wczoraj, pamięć kafli na firmę, oferty zakończone przy
//    stanie 0 poza liczbą, akcja zapisu bez uprawnienia `ustawienia` = 404 bez zapisu.
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PrismaClient } from '@prisma/client'
import { OKNO_PIERWSZEGO_ODCZYTU_MS, raportSprzedazy, zapytanieSprzedazy } from '@/lib/api/raporty-sprzedaz'
import { aktywneOferty, kafleSprzedazy, kafleSprzedazyFirmy, ustawieniaKafli, wyczyscPamiecKafli, zakresKafli, zapiszUstawieniaKafli, type UstawieniaKafli } from '@/lib/panel/kafle-sprzedazy'
import { odswiezKursy } from '@/lib/kursy/nbp'
import { fromWarsaw } from '@/lib/rdzen/kalendarz'
import { ORG_A, ORG_B, testDb, testSystemDb, truncateAll } from './db'
import { ACC, product, seedBase, type TestChannel } from './rdzen-fixtures'

vi.mock('server-only', () => ({}))

// sesja panelu z atrapy kontekstu (akcja zapisu ustawienia); brak uprawnienia = 404 jak `requirePermission`
const sesja: { db: PrismaClient | null; uprawnienia: Set<string> } = { db: null, uprawnienia: new Set() }
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }))
vi.mock('next/navigation', () => ({
  redirect: (url: string) => {
    throw new Error(`PRZEKIEROWANIE ${url}`)
  },
}))
vi.mock('@/lib/panel/kontekst', () => ({
  requirePermission: async (p: string) => {
    if (!sesja.uprawnienia.has(p)) throw new Error('NEXT_NOT_FOUND')
    return { db: sesja.db, permissions: sesja.uprawnienia, user: { id: 'u-akcja' }, organization: { organizationId: ORG_A } }
  },
}))
const { zapiszKafleSprzedazy } = await import('@/app/(panel)/pulpit/akcje-kafli')

const sys = testSystemDb()
const a = testDb()
const b = testDb({ organizationId: ORG_B })
afterAll(async () => {
  await a.$disconnect()
  await b.$disconnect()
})

const NOW = new Date('2026-11-25T09:00:00Z')
let sku: string
beforeEach(async () => {
  await truncateAll(a)
  wyczyscPamiecKafli(ORG_A)
  wyczyscPamiecKafli(ORG_B)
  await seedBase(a)
  sku = await product(a, 'TEST-KAFLE', 1000)
  const atrapa = async () => ({ ok: true, status: 200, text: async () => JSON.stringify([{ table: 'A', no: 'TEST/A/NBP/2026-11-21', effectiveDate: '2026-11-21', rates: [{ currency: 'waluta', code: 'CZK', mid: 0.1712 }] }]) })
  await odswiezKursy(a, { fetch: atrapa, now: new Date('2026-11-21T12:30:00Z') })
})

async function zam(konto: TestChannel, id: string, dzien: string, brutto: string, opts: { status?: 'WYSLANE' | 'ANULOWANE'; qty?: number } = {}): Promise<void> {
  await a.order.create({ data: { id, ...ACC[konto], externalId: `T-${id}`, status: opts.status ?? 'WYSLANE', paymentState: 'PAID', paymentMethod: 'BLIK', totalGross: brutto, createdAtChannel: fromWarsaw(dzien, 12 * 3600_000) } })
  await a.orderLine.create({ data: { orderId: id, externalLineId: 'L0', productId: sku, qty: opts.qty ?? 1, unitPriceGross: brutto, vatRate: '23' } })
}
async function arch(konto: TestChannel, id: string, dzien: string, brutto: string, run: string, opts: { status?: 'WYSLANE' | 'ANULOWANE'; waluta?: string; qty?: number } = {}): Promise<void> {
  const o = await a.archivedOrder.create({ data: { source: 'TEST', ...ACC[konto], externalId: `A-${id}`, channelStatus: 'x', status: opts.status ?? 'WYSLANE', createdAtChannel: fromWarsaw(dzien, 12 * 3600_000), paymentState: 'PAID', totalGross: brutto, currency: opts.waluta ?? 'PLN', trackingNumbers: [], invoiceNumbers: [], importRunId: run } })
  await a.archivedOrderLine.create({ data: { orderId: o.id, externalLineId: 'L0', name: 'Pozycja testowa', productId: sku, qty: opts.qty ?? 1, lineGross: brutto, vatRate: '23' } })
}

/** Sklep czytany przez Kompletora od `od` (pierwszy udany odczyt = coverageFrom + okno 24 h). */
async function odczytOd(konto: TestChannel, od: string): Promise<void> {
  await a.channelCursor.create({ data: { ...ACC[konto], adapterKey: 'woo.rest.v1', coverageFrom: new Date(fromWarsaw(od, 0).getTime() - OKNO_PIERWSZEGO_ODCZYTU_MS) } })
}
async function archiwumOd(konto: TestChannel, od: string): Promise<string> {
  return (await a.importRun.create({ data: { kind: `archiwum-${konto.toLowerCase()}`, status: 'OK', stats: { konto: ACC[konto].channelAccountId, od: fromWarsaw(od, 0).toISOString(), do: '2026-11-19T00:00:00.000Z' } } })).id
}

/**
 * Sklep Woo: odczyt Kompletora od 19.11.2026, archiwum od 01.01.2025. Allegro: archiwum od 01.01.2025, odczyt od 19.11.
 * Bieżące 30 dni (27.10–25.11.2026): archiwum sklep 200 zł (2 szt.), Kompletor sklep 300 zł (3 szt.) + Allegro 100 zł
 * + anulowane 999 zł. Rok wcześniej (27.10–25.11.2025): archiwum sklep 150 zł, Allegro 584,11 CZK (= 100,00 zł) i
 * anulowane 40 zł. Poprzednie 30 dni (27.09–26.10.2026): archiwum sklep 80 zł.
 */
async function daneZArchiwum(): Promise<void> {
  await odczytOd('WOO_SD', '2026-11-19')
  await odczytOd('ALLEGRO', '2026-11-19')
  const runW = await archiwumOd('WOO_SD', '2025-01-01')
  const runA = await archiwumOd('ALLEGRO', '2025-01-01')
  await arch('WOO_SD', 'w-b1', '2026-11-05', '200.00', runW, { qty: 2 })
  await zam('WOO_SD', 'w-b2', '2026-11-20', '300.00', { qty: 3 })
  await zam('ALLEGRO', 'al-b1', '2026-11-21', '100.00')
  await zam('ALLEGRO', 'al-b2', '2026-11-22', '999.00', { status: 'ANULOWANE' })
  await arch('WOO_SD', 'w-r1', '2025-11-03', '150.00', runW)
  await arch('ALLEGRO', 'al-r1', '2025-11-10', '584.11', runA, { waluta: 'CZK' })
  await arch('ALLEGRO', 'al-r2', '2025-11-11', '40.00', runA, { status: 'ANULOWANE' })
  await arch('WOO_SD', 'w-p1', '2026-10-10', '80.00', runW)
}

const kafel = (k: Awaited<ReturnType<typeof kafleSprzedazy>>, klucz: string) => k.kafle.find((x) => x.klucz === klucz)!

describe('kafle sprzedaży na Pulpicie', () => {
  it('kwoty kafli równają się kwotom raportu sprzedaży za ten sam zakres i porównanie (oba warianty i bieżący miesiąc)', async () => {
    await daneZArchiwum()
    const warianty: [UstawieniaKafli, string][] = [
      [{ zakres: '30', odniesienie: 'rok' }, 'rok'],
      [{ zakres: '30', odniesienie: 'poprzedni' }, 'poprzedni'],
      [{ zakres: 'miesiac', odniesienie: 'poprzedni' }, 'miesiac'],
      [{ zakres: '90', odniesienie: 'rok' }, 'rok'],
    ]
    for (const [u, tryb] of warianty) {
      const k = await kafleSprzedazy(a, u, NOW)
      const { od, do: doDnia } = zakresKafli(u.zakres, NOW)
      expect(k.tryb).toBe(tryb)
      const r = await raportSprzedazy(a, zapytanieSprzedazy({ od, do: doDnia, porownaj: tryb }, NOW), NOW)
      expect(k.porownanieOd).toBe(r.poprzedni!.od)
      expect(k.porownanieDo).toBe(r.poprzedni!.do)
      expect(kafel(k, 'zamowienia').wartosc).toBe(r.razem.zamowien)
      expect(kafel(k, 'przychod').wartosc).toBe(r.razem.wartoscBrutto)
      expect(kafel(k, 'sztuki').wartosc).toBe(r.razem.sztuk)
      if (kafel(k, 'zamowienia').stan !== 'brak-danych') {
        expect(kafel(k, 'zamowienia').wczesniej).toBe(r.poprzedni!.razem.zamowien)
        expect(kafel(k, 'przychod').wczesniej).toBe(r.poprzedni!.razem.wartoscBrutto)
        expect(kafel(k, 'sztuki').wczesniej).toBe(r.poprzedni!.razem.sztuk)
      }
      // odnośnik: Raporty z tym samym zakresem i porównaniem
      expect(k.adresRaportu).toBe(`/raporty?od=${od}&do=${doDnia}${tryb === 'poprzedni' ? '' : `&porownaj=${tryb}`}`)
    }
  })

  it('rok do roku z archiwum: archiwum, obca waluta i anulowane jak w raporcie, procent zmiany jest', async () => {
    await daneZArchiwum()
    const k = await kafleSprzedazy(a, { zakres: '30', odniesienie: 'rok' }, NOW)
    // pełne dni do wczoraj: NOW = 25.11 o 10:00, zakres 26.10–24.11
    expect(k).toMatchObject({ od: '2026-10-26', do: '2026-11-24', porownanieOd: '2025-10-26', porownanieDo: '2025-11-24' })
    // bieżące: 200 (archiwum) + 300 + 100, anulowane poza; rok wcześniej: 150 + 100,00 zł z CZK, anulowane poza
    expect(kafel(k, 'zamowienia')).toMatchObject({ wartosc: 3, wczesniej: 2, zmiana: 50, stan: 'zmiana', podpis: 'vs. 26.10–24.11.2025' })
    expect(kafel(k, 'przychod').wartosc).toBeCloseTo(600, 2)
    expect(kafel(k, 'przychod').wczesniej).toBeCloseTo(250, 1)
    expect(kafel(k, 'przychod').zmiana).toBeCloseTo(140, 0)
    expect(kafel(k, 'przychod').stan).toBe('zmiana')
    expect(kafel(k, 'sztuki')).toMatchObject({ wartosc: 6, wczesniej: 2, zmiana: 200 })
  })

  it('rok do roku bez archiwum: okres odniesienia przed początkiem danych = „brak danych sprzed …”, bez fałszywego wzrostu', async () => {
    await odczytOd('WOO_SD', '2026-11-01')
    await zam('WOO_SD', 'w1', '2026-11-03', '300.00')
    await zam('WOO_SD', 'w2', '2026-11-20', '200.00')
    const k = await kafleSprzedazy(a, { zakres: '30', odniesienie: 'rok' }, NOW)
    for (const klucz of ['zamowienia', 'przychod', 'sztuki']) {
      expect(kafel(k, klucz)).toMatchObject({ stan: 'brak-danych', zmiana: null, wczesniej: null, podpis: 'brak danych sprzed 1.11.2026' })
    }
    expect(kafel(k, 'przychod').wartosc).toBe(500)
    // poprzedni okres (27.09–26.10) też przed odczytem: ta sama ochrona
    const p = await kafleSprzedazy(a, { zakres: '30', odniesienie: 'poprzedni' }, NOW)
    expect(kafel(p, 'zamowienia')).toMatchObject({ stan: 'brak-danych', zmiana: null })
    // bieżący miesiąc wobec tych samych dni października: także brak danych
    expect(kafel(await kafleSprzedazy(a, { zakres: 'miesiac', odniesienie: 'poprzedni' }, NOW), 'zamowienia').stan).toBe('brak-danych')
    // 7 dni wobec poprzednich 7 (12–18.11): dane są, procent jest
    const t = await kafleSprzedazy(a, { zakres: '7', odniesienie: 'poprzedni' }, NOW)
    expect(kafel(t, 'zamowienia')).toMatchObject({ wartosc: 1, wczesniej: 0, stan: 'bez-bazy', zmiana: null })
  })

  it('rok do roku, gdy tylko część kont ma archiwum: procent z kont z archiwum, konto bez danych nazwane', async () => {
    await odczytOd('WOO_SD', '2026-11-19')
    await odczytOd('ALLEGRO', '2026-11-19')
    const runW = await archiwumOd('WOO_SD', '2025-01-01')
    await arch('WOO_SD', 'w-r1', '2025-11-03', '150.00', runW)
    await zam('WOO_SD', 'w1', '2026-11-20', '300.00')
    await zam('ALLEGRO', 'al1', '2026-11-21', '100.00')
    const k = await kafleSprzedazy(a, { zakres: '30', odniesienie: 'rok' }, NOW)
    // 300 zł sklepu wobec 150 zł rok wcześniej; 100 zł Allegro (bez archiwum) jest w sumie, nie w procencie
    expect(kafel(k, 'przychod')).toMatchObject({ stan: 'zmiana', zmiana: 100, wartosc: 400, wczesniej: 150 })
    expect(kafel(k, 'przychod').podpis).toMatch(/^vs\. 26\.10–24\.11\.2025, bez /)
    expect(kafel(k, 'przychod').objasnienie).toContain('Zmiany w procentach liczymy bez konta')
  })

  it('aktywne oferty: tylko aktywne i zatwierdzone na aktywnych kontach kanałów, bez zakończonych przy stanie 0', async () => {
    const off = (konto: TestChannel, ext: string, v: { active?: boolean; needsApproval?: boolean; zakonczona?: Date } = {}) =>
      a.channelOffer.create({ data: { ...ACC[konto], externalId: ext, productId: sku, active: v.active ?? true, needsApproval: v.needsApproval ?? false, endedByZeroStockAt: v.zakonczona ?? null } })
    await off('WOO_SD', '1')
    await off('WOO_SD', '2')
    await off('ALLEGRO', '3')
    // zakończona przez Kompletora przy stanie 0 ma dalej active = true, ale w kanale jej nie ma
    await off('ALLEGRO', '7', { zakonczona: new Date('2026-11-24T10:00:00Z') })
    await off('WOO_SD', '4', { active: false })
    await off('WOO_SD', '5', { active: false, needsApproval: true })
    await off('EMPIK', '6')
    await a.channelConfig.update({ where: { organizationId_channel_channelAccountId: { organizationId: ORG_A, ...ACC.EMPIK } }, data: { active: false } })
    expect(await aktywneOferty(a)).toBe(3)
    const k = await kafleSprzedazy(a, { zakres: '30', odniesienie: 'poprzedni' }, NOW)
    expect(kafel(k, 'oferty')).toMatchObject({ wartosc: 3, stan: 'bez-porownania', zmiana: null })
    // firma B nie widzi ofert firmy A (RLS)
    expect(await aktywneOferty(b)).toBe(0)
  })

  it('ustawienie firmy: domyślnie 30 dni i poprzedni okres; zapis z AuditLog, reszta ustawień nietknięta, druga firma bez zmian', async () => {
    expect(await ustawieniaKafli(a)).toEqual({ zakres: '30', odniesienie: 'poprzedni' })
    await sys.organization.update({ where: { id: ORG_A }, data: { settings: { firma: { nazwa: 'Test' }, kafleSprzedazy: { zakres: 'zle' } } } })
    expect(await ustawieniaKafli(a)).toEqual({ zakres: '30', odniesienie: 'poprzedni' })
    await zapiszUstawieniaKafli(a, { zakres: 'miesiac', odniesienie: 'rok' }, 'u-test')
    expect(await ustawieniaKafli(a)).toEqual({ zakres: 'miesiac', odniesienie: 'rok' })
    expect(await ustawieniaKafli(b)).toEqual({ zakres: '30', odniesienie: 'poprzedni' })
    const org = await sys.organization.findUniqueOrThrow({ where: { id: ORG_A } })
    expect(org.settings).toMatchObject({ firma: { nazwa: 'Test' }, kafleSprzedazy: { zakres: 'miesiac', odniesienie: 'rok' } })
    const log = await sys.auditLog.findMany({ where: { entity: 'Organization.kafleSprzedazy' } })
    expect(log).toHaveLength(1)
    expect(log[0]).toMatchObject({ entityId: ORG_A, actorId: 'u-test', after: { zakres: 'miesiac', odniesienie: 'rok' } })
    // ponowny zapis tego samego: bez drugiego wpisu (idempotentnie)
    await zapiszUstawieniaKafli(a, { zakres: 'miesiac', odniesienie: 'rok' }, 'u-test')
    expect(await sys.auditLog.count({ where: { entity: 'Organization.kafleSprzedazy' } })).toBe(1)
  })

  it('pamięć kafli na firmę: dwie firmy na jednej pamięci nie widzą swoich liczb, drugie wejście bez liczenia, zapis ustawienia kasuje pamięć firmy', async () => {
    await daneZArchiwum()
    const licz = vi.fn(kafleSprzedazy)
    const ka = await kafleSprzedazyFirmy(a, NOW, licz)
    const kb = await kafleSprzedazyFirmy(b, NOW, licz)
    expect(licz).toHaveBeenCalledTimes(2)
    expect(kafel(ka, 'zamowienia').wartosc).toBe(3)
    expect(kafel(ka, 'przychod').wartosc).toBeCloseTo(600, 2)
    expect(kafel(kb, 'zamowienia').wartosc).toBe(0)
    expect(kafel(kb, 'przychod').wartosc).toBe(0)
    // drugie wejście obu firm z pamięci: nowe zamówienie firmy A nie zmienia liczby, nic się nie liczy
    await zam('WOO_SD', 'w-n1', '2026-11-23', '50.00')
    expect(kafel(await kafleSprzedazyFirmy(a, NOW, licz), 'zamowienia').wartosc).toBe(3)
    expect(kafel(await kafleSprzedazyFirmy(b, NOW, licz), 'zamowienia').wartosc).toBe(0)
    expect(licz).toHaveBeenCalledTimes(2)
    // zapis ustawienia (tam i z powrotem) kasuje pamięć firmy A: to samo ustawienie liczy się od nowa
    await zapiszUstawieniaKafli(a, { zakres: '30', odniesienie: 'rok' }, 'u-test')
    await zapiszUstawieniaKafli(a, { zakres: '30', odniesienie: 'poprzedni' }, 'u-test')
    expect(kafel(await kafleSprzedazyFirmy(a, NOW, licz), 'zamowienia').wartosc).toBe(4)
    expect(licz).toHaveBeenCalledTimes(3)
    // pamięć firmy B nietknięta zapisem firmy A
    await kafleSprzedazyFirmy(b, NOW, licz)
    expect(licz).toHaveBeenCalledTimes(3)
    // nowy dzień polski = nowy klucz
    await kafleSprzedazyFirmy(a, new Date('2026-11-26T09:00:00Z'), licz)
    expect(licz).toHaveBeenCalledTimes(4)
  })

  it('akcja zapisu ustawienia: bez uprawnienia „ustawienia” 404 i brak zapisu; z uprawnieniem zapis; podmieniony formularz bez zapisu', async () => {
    const form = (zakres: string, odniesienie: string) => {
      const f = new FormData()
      f.set('zakres', zakres)
      f.set('odniesienie', odniesienie)
      return f
    }
    sesja.db = a
    sesja.uprawnienia = new Set(['panel.podglad', 'raporty.sprzedaz'])
    await expect(zapiszKafleSprzedazy(form('7', 'rok'))).rejects.toThrow('NEXT_NOT_FOUND')
    expect(await ustawieniaKafli(a)).toEqual({ zakres: '30', odniesienie: 'poprzedni' })
    expect(await sys.auditLog.count({ where: { entity: 'Organization.kafleSprzedazy' } })).toBe(0)
    sesja.uprawnienia = new Set(['panel.podglad', 'ustawienia'])
    await expect(zapiszKafleSprzedazy(form('7', 'rok'))).rejects.toThrow('PRZEKIEROWANIE /pulpit?tryb=')
    expect(await ustawieniaKafli(a)).toEqual({ zakres: '7', odniesienie: 'rok' })
    expect(await sys.auditLog.count({ where: { entity: 'Organization.kafleSprzedazy', actorId: 'u-akcja' } })).toBe(1)
    await expect(zapiszKafleSprzedazy(form('365', 'rok'))).rejects.toThrow('PRZEKIEROWANIE /pulpit?trybBlad=')
    expect(await ustawieniaKafli(a)).toEqual({ zakres: '7', odniesienie: 'rok' })
  })
})
