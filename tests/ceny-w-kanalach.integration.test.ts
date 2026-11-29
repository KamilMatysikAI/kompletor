// Ceny w kanałach: cenniki odświeżane z pełnego odczytu lustra wFirmy (atrapa w pamięci, zero połączeń), reguły kont,
// ceny ręczne i raport różnic z promocjami oznaczonymi osobno. Zmyślone produkty i oferty; nic nie idzie do kanałów.
import { afterAll, beforeEach, describe, expect, it } from 'vitest'
import { raportCen } from '@/lib/ceny/raport'
import { CenyError, kwotaZFormularza, usunCennik, ustawCeneOferty, ustawCeneWCenniku, ustawRegulaKonta, utworzCennik, zmienCennik } from '@/lib/ceny/ustawienia'
import { requestFullRead, runWfirmaQueue, type GoodCount, type OdczytStanowWfirma } from '@/lib/rdzen/kolejka-wfirmy'
import { crossOrgLeaks, ORG_B, testDb, truncateAll } from './db'
import { ACC, offer, product, seedBase, T0 } from './rdzen-fixtures'

const db = testDb()
const dbB = testDb({ organizationId: ORG_B })
beforeEach(async () => {
  await truncateAll(db)
  await seedBase(db)
})
afterAll(async () => {
  await db.$disconnect()
  await dbB.$disconnect()
})

const M = 60_000
const at = (ms: number) => new Date(T0.getTime() + ms)

/** Atrapa odczytu stanów: jedna strona pełnego odczytu ze stanami i grupami cen. */
class OdczytZCenami implements OdczytStanowWfirma {
  pages = 0
  constructor(public items: GoodCount[]) {}
  async readGoods(): Promise<GoodCount[]> {
    return []
  }
  async readGoodsPage(): Promise<{ items: GoodCount[]; last: boolean }> {
    this.pages++
    return { items: this.items, last: true }
  }
}

const ceny = (det: number, hurt: number | null) => [{ name: 'detaliczna', net: Math.round((det / 1.23) * 100) / 100, gross: det }, ...(hurt === null ? [] : [{ name: 'Hurtowa', net: null, gross: hurt }])]

/** Atrapa odczytu stanów z kilkoma stronami pełnego odczytu. */
class OdczytStronami implements OdczytStanowWfirma {
  constructor(public strony: GoodCount[][]) {}
  async readGoods(): Promise<GoodCount[]> {
    return []
  }
  async readGoodsPage(page: number): Promise<{ items: GoodCount[]; last: boolean }> {
    return { items: this.strony[page - 1] ?? [], last: page >= this.strony.length }
  }
}

async function pelnyOdczyt(r: OdczytStanowWfirma, when: Date) {
  await requestFullRead(db, { now: when })
  return runWfirmaQueue(db, { odczyt: r }, { now: when })
}

async function cenniki() {
  const det = await utworzCennik(db, { key: 'detaliczny', name: 'Detaliczny', source: 'WFIRMA', wfirmaPriceName: 'detaliczna' }, 'test')
  const hurt = await utworzCennik(db, { key: 'hurtowy', name: 'Hurtowy', source: 'WFIRMA', wfirmaPriceName: 'hurtowa' }, 'test')
  const wlasny = await utworzCennik(db, { key: 'wlasny', name: 'Własny', source: 'KOMPLETOR' }, 'test')
  return { det, hurt, wlasny }
}

async function cenaWKanale(label: keyof typeof ACC, externalId: string, priceGross: number | null, promo: number | null = null, currency: string | null = null) {
  await db.channelOfferRead.create({
    data: { ...ACC[label], externalId, priceGross: priceGross === null ? null : priceGross.toFixed(2), promoPriceGross: promo === null ? null : promo.toFixed(2), currency, state: 'POWIAZANA', runId: 'test', seenAt: T0 },
  })
}

describe('świeżość cenników z wFirmy i błąd zapisu cen', () => {
  it('pełny odczyt na kilku stronach: data odczytu cennika dopiero po ostatniej stronie, równa początkowi odczytu', async () => {
    const { det } = await cenniki()
    await product(db, 'A', 10, { wfirmaGoodId: 'g-a' })
    await product(db, 'B', 5, { wfirmaGoodId: 'g-b' })
    const r = new OdczytStronami([[{ wfirmaGoodId: 'g-a', count: 10, prices: ceny(19.9, null) }], [{ wfirmaGoodId: 'g-b', count: 5, prices: ceny(9.9, null) }]])
    await requestFullRead(db, { now: at(M) })
    await runWfirmaQueue(db, { odczyt: r }, { now: at(M), clock: () => at(M), maxCalls: 1 })
    expect((await db.priceList.findFirstOrThrow({ where: { id: det } })).lastReadAt).toBeNull()
    await runWfirmaQueue(db, { odczyt: r }, { now: at(2 * M), clock: () => at(2 * M), maxCalls: 1 })
    expect((await db.priceList.findFirstOrThrow({ where: { id: det } })).lastReadAt).toEqual(at(M))
    expect(await db.priceListEntry.count({ where: { priceListId: det } })).toBe(2)
    // nazwy grup cen z odczytu do podpowiedzi
    expect((await db.wfirmaQueueState.findFirstOrThrow()).wfirmaPriceGroups).toEqual(['detaliczna'])
  })

  it('wyjątek w kroku cen nie zatrzymuje ani nie cofa zapisu stanów; alert i brak daty odczytu cennika', async () => {
    const { det } = await cenniki()
    const a = await product(db, 'A', 10, { wfirmaGoodId: 'g-a' })
    const b = await product(db, 'B', 5, { wfirmaGoodId: 'g-b' })
    // kwota poza zakresem kolumny: zapis ceny rzuca błąd bazy
    const r = new OdczytStronami([[{ wfirmaGoodId: 'g-a', count: 7, prices: ceny(1e13, null) }], [{ wfirmaGoodId: 'g-b', count: 3, prices: ceny(9.9, null) }]])
    await requestFullRead(db, { now: at(M) })
    const st = await runWfirmaQueue(db, { odczyt: r }, { now: at(M), clock: () => at(M) })
    expect(st).toMatchObject({ fullReadDone: true, fullReadPages: 2, prices: { errors: 1 } })
    expect((await db.stock.findFirstOrThrow({ where: { productId: a } })).wfirmaCount).toBe(7)
    expect((await db.stock.findFirstOrThrow({ where: { productId: b } })).wfirmaCount).toBe(3)
    expect(await db.wfirmaQueueState.findFirstOrThrow()).toMatchObject({ fullReadDueSince: null, fullReadPage: 0, fullReadPriceErrorAt: null })
    expect((await db.priceList.findFirstOrThrow({ where: { id: det } })).lastReadAt).toBeNull()
    expect(await db.alert.count({ where: { kind: 'WFIRMA_CENY_BLAD', closedAt: null } })).toBe(1)
    // druga strona zapisała cenę, ale bez pełnego odczytu bez błędów raport nie liczy jej jako aktualnej
    await ustawRegulaKonta(db, { ...ACC.WOO_SD, mode: 'CENNIK', priceListId: det }, 'test')
    await offer(db, 'WOO_SD', 'sd-b', b)
    await cenaWKanale('WOO_SD', 'sd-b', 9.9)
    expect((await raportCen(db)).wiersze[0]).toMatchObject({ status: 'CENA_NIEAKTUALNA', roznicaGr: null })

    // ten sam błąd tego samego dnia: bez drugiego alertu
    await requestFullRead(db, { now: at(5 * M) })
    await runWfirmaQueue(db, { odczyt: r }, { now: at(5 * M), clock: () => at(5 * M) })
    expect(await db.alert.count({ where: { kind: 'WFIRMA_CENY_BLAD' } })).toBe(1)

    // odczyt bez błędów: data odczytu wraca, alert się zamyka, cena zgodna
    r.strony[0] = [{ wfirmaGoodId: 'g-a', count: 7, prices: ceny(19.9, null) }]
    await requestFullRead(db, { now: at(10 * M) })
    await runWfirmaQueue(db, { odczyt: r }, { now: at(10 * M), clock: () => at(10 * M) })
    expect((await db.priceList.findFirstOrThrow({ where: { id: det } })).lastReadAt).toEqual(at(10 * M))
    expect(await db.alert.count({ where: { kind: 'WFIRMA_CENY_BLAD', closedAt: null } })).toBe(0)
    expect((await raportCen(db)).wiersze[0]).toMatchObject({ status: 'ZGODNA' })
  })

  it('towar, który stracił cenę w grupie albo zniknął z odczytu: cena nieaktualna, nie zgodna ani różnica', async () => {
    const { hurt } = await cenniki()
    const a = await product(db, 'A', 10, { wfirmaGoodId: 'g-a' })
    const b = await product(db, 'B', 5, { wfirmaGoodId: 'g-b' })
    const r = new OdczytZCenami([
      { wfirmaGoodId: 'g-a', count: 10, prices: ceny(19.9, 12.3) },
      { wfirmaGoodId: 'g-b', count: 5, prices: ceny(9.9, 6.5) },
    ])
    await pelnyOdczyt(r, at(M))
    await ustawRegulaKonta(db, { ...ACC.WOO_LAMPY, mode: 'CENNIK', priceListId: hurt }, 'test')
    await offer(db, 'WOO_LAMPY', 'h-a', a)
    await cenaWKanale('WOO_LAMPY', 'h-a', 12.3)
    await offer(db, 'WOO_LAMPY', 'h-b', b)
    await cenaWKanale('WOO_LAMPY', 'h-b', 7)
    expect((await raportCen(db)).wiersze.map((w) => w.status)).toEqual(['ZGODNA', 'ROZNICA'])

    // A traci cenę hurtową, B znika z odczytu
    r.items = [{ wfirmaGoodId: 'g-a', count: 10, prices: ceny(19.9, null) }]
    await pelnyOdczyt(r, at(10 * M))
    const w = await raportCen(db)
    expect(w.wiersze.map((x) => [x.externalId, x.status, x.roznicaGr])).toEqual([
      ['h-a', 'CENA_NIEAKTUALNA', null],
      ['h-b', 'CENA_NIEAKTUALNA', null],
    ])
    expect(w.podsumowanie).toMatchObject({ CENA_NIEAKTUALNA: 2, ZGODNA: 0, ROZNICA: 0 })
  })
})

describe('waluta, cena 0 i ograniczenia cenników', () => {
  it('konto w innej walucie: status „inna waluta” i odmowa wskazania cennika w PLN', async () => {
    const { wlasny } = await cenniki()
    const a = await product(db, 'A', 10)
    await ustawCeneWCenniku(db, wlasny, a, '19.90', 'test', at(M))
    await ustawRegulaKonta(db, { ...ACC.WOO_SD, mode: 'CENNIK', priceListId: wlasny }, 'test')
    await offer(db, 'WOO_SD', 'sd-a', a)
    await cenaWKanale('WOO_SD', 'sd-a', 4.6, null, 'EUR')
    expect((await raportCen(db)).wiersze[0]).toMatchObject({ status: 'INNA_WALUTA', roznicaGr: null, walutaKanalu: 'EUR' })
    // nowe wskazanie cennika w PLN na koncie w EUR: odmowa
    await expect(ustawRegulaKonta(db, { ...ACC.WOO_SD, mode: 'CENNIK', priceListId: wlasny }, 'test')).rejects.toThrow('nie przelicza kursów')
    // cennik w EUR: wolno, porównanie działa
    const eur = await utworzCennik(db, { key: 'euro', name: 'Euro', source: 'KOMPLETOR', currency: 'eur' }, 'test')
    await ustawCeneWCenniku(db, eur, a, '4.60', 'test', at(M))
    await ustawRegulaKonta(db, { ...ACC.WOO_SD, mode: 'CENNIK', priceListId: eur }, 'test')
    expect((await raportCen(db)).wiersze[0]).toMatchObject({ status: 'ZGODNA' })
    await expect(utworzCennik(db, { key: 'wf-eur', name: 'X', source: 'WFIRMA', wfirmaPriceName: 'eur', currency: 'EUR' }, 'test')).rejects.toThrow('PLN')
    // zmiana waluty cennika wskazanego przez konto w EUR: odmowa
    await expect(zmienCennik(db, eur, { name: 'Euro', currency: 'PLN' }, 'test')).rejects.toThrow('waluta cennika')
  })

  it('cena 0 w cenniku to „brak ceny w cenniku”, nigdy różnica', async () => {
    const { wlasny } = await cenniki()
    const a = await product(db, 'A', 10)
    await db.priceListEntry.create({ data: { priceListId: wlasny, productId: a, priceGross: '0.00', source: 'RECZNE', readAt: T0, changedAt: T0 } })
    await ustawRegulaKonta(db, { ...ACC.WOO_SD, mode: 'CENNIK', priceListId: wlasny }, 'test')
    await offer(db, 'WOO_SD', 'sd-a', a)
    await cenaWKanale('WOO_SD', 'sd-a', 2.19)
    expect((await raportCen(db)).wiersze[0]).toMatchObject({ status: 'BRAK_CENY_KOMPLETORA', oczekiwanaGr: null, roznicaGr: null })
    expect(() => kwotaZFormularza('0,00')).toThrow('większa od zera')
    await expect(ustawCeneWCenniku(db, wlasny, a, '0.00', 'test')).rejects.toThrow('większa od zera')
    await expect(ustawCeneOferty(db, await offer(db, 'WOO_SD', 'sd-b', a), '0.00', 'test')).rejects.toThrow('większa od zera')
  })

  it('firma bez lustra wFirmy: cennik z wFirmy odrzucony z wyjaśnieniem', async () => {
    await db.warehouse.updateMany({ data: { stockSource: 'KOMPLETOR' } })
    await expect(utworzCennik(db, { key: 'detaliczny', name: 'Detaliczny', source: 'WFIRMA', wfirmaPriceName: 'detaliczna' }, 'test')).rejects.toThrow('nigdy by się nie odczytały')
    await expect(utworzCennik(db, { key: 'wlasny', name: 'Własny', source: 'KOMPLETOR' }, 'test')).resolves.toBeTruthy()
  })

  it('edycja grupy cen, usunięcie cennika (odmowa, gdy wskazuje go konto), szukanie i filtr statusu', async () => {
    const { det, hurt, wlasny } = await cenniki()
    const a = await product(db, 'A', 10, { wfirmaGoodId: 'g-a' })
    await pelnyOdczyt(new OdczytZCenami([{ wfirmaGoodId: 'g-a', count: 10, prices: ceny(19.9, 12.3) }]), at(M))
    await zmienCennik(db, hurt, { name: 'Hurt', wfirmaPriceName: 'hurt-2' }, 'test')
    expect(await db.priceList.findFirstOrThrow({ where: { id: hurt } })).toMatchObject({ name: 'Hurt', wfirmaPriceName: 'hurt-2', lastReadAt: null })
    await expect(zmienCennik(db, hurt, { name: 'Hurt', wfirmaPriceName: 'DETALICZNA' }, 'test')).rejects.toThrow('czyta już inny cennik')

    await ustawRegulaKonta(db, { ...ACC.WOO_SD, mode: 'CENNIK', priceListId: det }, 'test')
    await expect(usunCennik(db, det, 'test')).rejects.toThrow('najpierw zmień źródło ceny')
    await usunCennik(db, hurt, 'test')
    expect(await db.priceList.count({ where: { id: hurt } })).toBe(0)
    expect(await db.priceListEntry.count({ where: { priceListId: hurt } })).toBe(0)
    await usunCennik(db, wlasny, 'test')

    const b = await product(db, 'B-KUBEK', 5)
    await offer(db, 'WOO_SD', 'sd-a', a)
    await cenaWKanale('WOO_SD', 'sd-a', 19.9)
    await offer(db, 'WOO_SD', 'sd-777', b)
    expect((await raportCen(db, { szukaj: 'kubek' })).wiersze.map((w) => w.externalId)).toEqual(['sd-777'])
    expect((await raportCen(db, { szukaj: 'SD-A' })).wiersze.map((w) => w.externalId)).toEqual(['sd-a'])
    expect((await raportCen(db, { status: 'BRAK_CENY_KOMPLETORA' })).wiersze.map((w) => w.externalId)).toEqual(['sd-777'])
  })
})

describe('cenniki z wFirmy przy pełnym odczycie lustra', () => {
  it('każdy cennik bierze swoją grupę cen; ta sama kwota odświeża tylko datę odczytu', async () => {
    const { det, hurt } = await cenniki()
    const a = await product(db, 'A', 10, { wfirmaGoodId: 'g-a' })
    const b = await product(db, 'B', 5, { wfirmaGoodId: 'g-b' })
    const r = new OdczytZCenami([
      { wfirmaGoodId: 'g-a', count: 10, prices: ceny(19.9, 12.3) },
      { wfirmaGoodId: 'g-b', count: 5, prices: ceny(9.9, null) },
      { wfirmaGoodId: 'g-obcy', count: 1, prices: ceny(1, 1) }, // towar bez produktu w Kompletorze
    ])
    const st = await pelnyOdczyt(r, at(M))
    expect(st).toMatchObject({ fullReadDone: true, prices: { changed: 3, errors: 0 } })
    const e = await db.priceListEntry.findMany({ orderBy: [{ priceListId: 'asc' }, { productId: 'asc' }] })
    expect(e.map((x) => [x.priceListId === det ? 'det' : x.priceListId === hurt ? 'hurt' : '?', x.productId === a ? 'A' : 'B', x.priceGross.toFixed(2), x.source])).toEqual(
      expect.arrayContaining([
        ['det', 'A', '19.90', 'WFIRMA'],
        ['det', 'B', '9.90', 'WFIRMA'],
        ['hurt', 'A', '12.30', 'WFIRMA'],
      ]),
    )
    expect(e).toHaveLength(3)
    expect((await db.priceList.findFirstOrThrow({ where: { id: det } })).lastReadAt).toEqual(at(M))

    // drugi odczyt: A bez zmian, B nowa cena
    r.items = [
      { wfirmaGoodId: 'g-a', count: 10, prices: ceny(19.9, 12.3) },
      { wfirmaGoodId: 'g-b', count: 5, prices: ceny(10.9, null) },
    ]
    const st2 = await pelnyOdczyt(r, at(10 * M))
    expect(st2.prices).toEqual({ changed: 1, errors: 0 })
    const ea = await db.priceListEntry.findFirstOrThrow({ where: { priceListId: det, productId: a } })
    expect(ea).toMatchObject({ readAt: at(10 * M), changedAt: at(M) })
    const eb = await db.priceListEntry.findFirstOrThrow({ where: { priceListId: det, productId: b } })
    expect(eb).toMatchObject({ readAt: at(10 * M), changedAt: at(10 * M) })
    expect(eb.priceGross.toFixed(2)).toBe('10.90')
  })

  it('bez cenników firma nie dostaje wpisów, a stany z tego samego odczytu zapisują się jak dotąd', async () => {
    const a = await product(db, 'A', 10, { wfirmaGoodId: 'g-a' })
    const st = await pelnyOdczyt(new OdczytZCenami([{ wfirmaGoodId: 'g-a', count: 7, prices: ceny(19.9, null) }]), at(M))
    expect(st).toMatchObject({ fullReadDone: true, prices: { changed: 0, errors: 0 } })
    expect(await db.priceListEntry.count()).toBe(0)
    expect((await db.stock.findFirstOrThrow({ where: { productId: a } })).wfirmaCount).toBe(7)
  })
})

describe('raport „Ceny w kanałach”', () => {
  it('reguły kont, narzut, cennik hurtowy, cena ręczna, promocja i brak ceny', async () => {
    const { det, hurt } = await cenniki()
    const a = await product(db, 'A', 10, { wfirmaGoodId: 'g-a' })
    const b = await product(db, 'B', 5, { wfirmaGoodId: 'g-b' })
    await pelnyOdczyt(new OdczytZCenami([{ wfirmaGoodId: 'g-a', count: 10, prices: ceny(19.9, 12.3) }, { wfirmaGoodId: 'g-b', count: 5, prices: ceny(9.9, null) }]), at(M))

    await ustawRegulaKonta(db, { ...ACC.WOO_SD, mode: 'CENNIK', priceListId: det }, 'test')
    await ustawRegulaKonta(db, { ...ACC.WOO_LAMPY, mode: 'CENNIK', priceListId: hurt }, 'test')
    await ustawRegulaKonta(db, { ...ACC.ALLEGRO, mode: 'CENNIK', priceListId: det, rule: 'NARZUT', markupPct: 10 }, 'test')
    // Empik bez reguły: własne ceny kanału

    await offer(db, 'WOO_SD', 'sd-a', a)
    await cenaWKanale('WOO_SD', 'sd-a', 19.9, 14.9) // zgodna, w kanale promocja
    await offer(db, 'WOO_SD', 'sd-b', b)
    await cenaWKanale('WOO_SD', 'sd-b', 11.9) // różnica
    await offer(db, 'WOO_LAMPY', 'h-a', a)
    await cenaWKanale('WOO_LAMPY', 'h-a', 12.3) // hurtowa zgodna
    await offer(db, 'WOO_LAMPY', 'h-b', b) // B nie ma ceny hurtowej
    await cenaWKanale('WOO_LAMPY', 'h-b', 9.9)
    const al = await offer(db, 'ALLEGRO', 'al-a', a, { qtyBasePerOffer: 2 })
    await cenaWKanale('ALLEGRO', 'al-a', 43.78) // 19,90 × 2 × 1,10
    await offer(db, 'ALLEGRO', 'al-b', b) // brak odczytu z kanału
    await offer(db, 'EMPIK', 'em-a', a)
    await cenaWKanale('EMPIK', 'em-a', 25)

    const r = await raportCen(db)
    const by = new Map(r.wiersze.map((w) => [w.externalId, w]))
    expect(by.get('sd-a')).toMatchObject({ status: 'ZGODNA', promocja: true, promocjaGr: 1490, oczekiwanaGr: 1990, zrodloOpis: 'cennik Detaliczny', cenaOdczytAt: at(M) })
    expect(by.get('sd-b')).toMatchObject({ status: 'ROZNICA', roznicaGr: 200, oczekiwanaGr: 990, promocja: false })
    expect(by.get('h-a')).toMatchObject({ status: 'ZGODNA', oczekiwanaGr: 1230, zrodloOpis: 'cennik Hurtowy' })
    expect(by.get('h-b')).toMatchObject({ status: 'BRAK_CENY_KOMPLETORA', oczekiwanaGr: null })
    expect(by.get('al-a')).toMatchObject({ status: 'ZGODNA', oczekiwanaGr: 4378, zrodlo: 'NARZUT', zrodloOpis: 'cennik Detaliczny +10%' })
    expect(by.get('al-b')).toMatchObject({ status: 'BRAK_CENY_KANALU', oczekiwanaGr: 1089 })
    expect(by.get('em-a')).toMatchObject({ status: 'WLASNE_CENY', zrodloOpis: 'kanał ma własne ceny' })
    expect(r.podsumowanie).toMatchObject({ wszystkie: 7, ZGODNA: 3, ROZNICA: 1, BRAK_CENY_KOMPLETORA: 1, BRAK_CENY_KANALU: 1, WLASNE_CENY: 1, promocje: 1 })

    // cena ręczna oferty wygrywa z regułą konta
    await ustawCeneOferty(db, al, '45.00', 'test')
    const r2 = await raportCen(db, { konto: 'ALLEGRO:allegro' })
    expect(r2.wiersze.map((w) => w.externalId)).toEqual(['al-a', 'al-b'])
    expect(r2.wiersze[0]).toMatchObject({ status: 'ROZNICA', oczekiwanaGr: 4500, zrodlo: 'RECZNA', zrodloOpis: 'cena ręczna oferty', roznicaGr: -122 })
    await ustawCeneOferty(db, al, null, 'test')
    expect((await raportCen(db, { konto: 'ALLEGRO:allegro' })).wiersze[0]).toMatchObject({ status: 'ZGODNA', zrodlo: 'NARZUT' })

    // tylko różnice
    expect((await raportCen(db, { tylkoRoznice: true })).wiersze.map((w) => w.externalId)).toEqual(['sd-b'])
    // zmiany ustawień w dzienniku zmian
    expect(await db.auditLog.count({ where: { entity: { in: ['PriceList', 'ChannelPriceRule', 'ChannelOfferPrice'] } } })).toBe(3 + 3 + 2)
  })

  it('cennik wpisany w Kompletorze; cennika z wFirmy nie da się edytować; walidacje', async () => {
    const { det, wlasny } = await cenniki()
    const a = await product(db, 'A', 10)
    await ustawCeneWCenniku(db, wlasny, a, '15.50', 'test', at(M))
    await ustawRegulaKonta(db, { ...ACC.WOO_KOLOROWYKUBEK, mode: 'CENNIK', priceListId: wlasny }, 'test')
    await offer(db, 'WOO_KOLOROWYKUBEK', 'k-a', a)
    await cenaWKanale('WOO_KOLOROWYKUBEK', 'k-a', 15.5)
    expect((await raportCen(db)).wiersze[0]).toMatchObject({ status: 'ZGODNA', oczekiwanaGr: 1550, cenaOdczytAt: at(M), zrodloOpis: 'cennik Własny' })

    await expect(ustawCeneWCenniku(db, det, a, '1.00', 'test')).rejects.toBeInstanceOf(CenyError)
    await expect(utworzCennik(db, { key: 'inny', name: 'Inny', source: 'WFIRMA', wfirmaPriceName: 'DETALICZNA' }, 'test')).rejects.toThrow('czyta już inny cennik')
    await expect(utworzCennik(db, { key: 'detaliczny', name: 'X', source: 'KOMPLETOR' }, 'test')).rejects.toThrow('już jest')
    await expect(utworzCennik(db, { key: 'bez-grupy', name: 'X', source: 'WFIRMA' }, 'test')).rejects.toThrow('grupy cen')
    await expect(ustawRegulaKonta(db, { ...ACC.ALLEGRO, mode: 'CENNIK', priceListId: null }, 'test')).rejects.toThrow('Wybierz cennik')
    await expect(ustawRegulaKonta(db, { channel: 'WOO', channelAccountId: 'nie-ma', mode: 'NIE_RUSZAJ' }, 'test')).rejects.toThrow('konta')
  })

  it('cenniki i reguły jednej firmy są niewidoczne dla drugiej', async () => {
    const { det } = await cenniki()
    const a = await product(db, 'A', 10)
    await ustawRegulaKonta(db, { ...ACC.WOO_SD, mode: 'CENNIK', priceListId: det }, 'test')
    const o = await offer(db, 'WOO_SD', 'sd-a', a)
    await ustawCeneOferty(db, o, '9.99', 'test')
    expect(await dbB.priceList.count()).toBe(0)
    expect(await dbB.channelPriceRule.count()).toBe(0)
    expect(await dbB.channelOfferPrice.count()).toBe(0)
    // firma B nie wskaże cennika firmy A (klucz złożony z firmą)
    await expect(dbB.channelPriceRule.create({ data: { channel: 'WOO', channelAccountId: 'x', mode: 'CENNIK', priceListId: det } })).rejects.toThrow()
    expect(Object.values(await crossOrgLeaks()).every((n) => n === 0)).toBe(true)
  })
})
