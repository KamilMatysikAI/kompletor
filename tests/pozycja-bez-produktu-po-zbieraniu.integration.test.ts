// Pozycja bez produktu (oferta powiązana dopiero po przyjęciu zamówienia) w zamówieniu już zbieranym albo zebranym.
// „Powiąż z produktem” dopina produkt bez rezerwacji, a cała pozycja staje się brakiem OPEN: przy spakowaniu brak idzie
// na „Do zwrotu” (przedpłata) albo mniejsze pobranie, faktura wychodzi bez tej pozycji, kwota zwrotu = cena pozycji.
//  - odwzorowanie zamówienia z produkcji (kwoty jak w zamówieniu, towary zmyślone): 673,40 zł z wysyłką 24,60 zł,
//    pozycja bez produktu 38,81 zł i trzy pozycje po 8,56 zł bez stanu → faktura 673,40 − 38,81 − 3 × 8,56 = 608,91 zł;
//    stanowisko po dopięciu nie każe drukować karty od nowa, a przy „Poczekaj na towar” mówi, gdzie zmienić decyzję;
//  - zamówienie zebrane, oferta bez żadnego powiązania, zestaw za pobraniem: powiązanie oferty zapisane, brak na każdym
//    składniku, przy spakowaniu mniejsze pobranie; kolejne zamówienie przed zbieraniem dostaje produkt i rezerwację;
//  - spakowane: odmowa bez zmian w pozycji.
// Dane wyłącznie testowe (zmyślone produkty, ceny i osoby).
import { afterAll, beforeEach, describe, expect, it } from 'vitest'
import type { OrderRecipient } from '@/lib/adaptery/kontrakt'
import { powiazPozycje } from '@/lib/karta/powiaz'
import { runWfirmaQueue } from '@/lib/rdzen/kolejka-wfirmy'
import { finishPicking, startPicking } from '@/lib/rdzen/przejscia'
import { packOrder } from '@/lib/rdzen/rozchod'
import { ingestOrder, resolveClarification, ZDARZENIE_DOPIETO_PO_ZBIERANIU } from '@/lib/rdzen/zamowienia'
import { zdecydujOBraku } from '@/lib/stanowisko/decyzje'
import { sesjaZamowien } from '@/lib/stanowisko/cwiczenie'
import { drukujKarty } from '@/lib/stanowisko/karty'
import { wczytajZamowienia } from '@/lib/stanowisko/zamowienia'
import { FakturyWfirmaZapis, zlozFaktureZamowienia } from '@/lib/wfirma/adapter-zapis'
import { WfirmaReadOnly } from '@/lib/zrodla/wfirma'
import { WfirmaZapis } from '@/lib/zrodla/wfirma-zapis'
import { kwotyZwrotuBrakow } from '@/lib/zwroty/kwota-braku'
import { testDb, testSystemDb, truncateAll } from './db'
import { ACC, bundle, expectInvariants, order, product, seedBase, stockOf, T0 } from './rdzen-fixtures'
import { KLUCZE_TESTOWE, type FakturaAtrapy, WfirmaHttpAtrapa } from './wfirma-http-atrapa'

const db = testDb()
afterAll(() => db.$disconnect())

const KODY_VAT = { '23': 222, '8': 223, '5': 224, '0': 234 }
const ODBIORCA: OrderRecipient = {
  dostawa: { imieNazwisko: 'Jan Testowy', firma: null, ulica: 'Testowa', numerDomu: '1', numerLokalu: null, kodPocztowy: '00-001', miasto: 'Testowo', kraj: 'PL', telefon: null, email: null },
  punktOdbioru: null,
  faktura: null,
  problemy: [],
}
const odbiorca = async () => ODBIORCA
const adapter = (w: WfirmaHttpAtrapa) => new FakturyWfirmaZapis(new WfirmaReadOnly(KLUCZE_TESTOWE, w.fetch, 0), db, { zapis: new WfirmaZapis(KLUCZE_TESTOWE, w.fetch, 0), odbiorca })
const min = (m: number) => new Date(T0.getTime() + m * 60_000)
const KTO = { userId: 'uzytkownik-testowy', nazwa: 'Magazyn Testowy' }
const BIURO = 'biuro-testowe'

async function wystaw(m: number): Promise<FakturaAtrapy[]> {
  const w = new WfirmaHttpAtrapa()
  await runWfirmaQueue(db, { faktury: adapter(w) }, { now: min(m), tylkoPraca: true })
  return w.faktury
}
const bruttoGr = (f: FakturaAtrapy) => f.pozycje.reduce((s, p) => s + Math.round(p.count * Number(p.price) * 100), 0)

const OFERTA = '900733'
let gid = 9400
const towar = (sku: string, stan: number) => product(db, sku, stan, { wfirmaGoodId: String(++gid) })

/**
 * Odwzorowanie zamówienia z produkcji: 18 pozycji, suma 648,80 zł + wysyłka 24,60 zł = 673,40 zł. Zestaw startowy
 * (184,50 zł) jest na stanie i wychodzi w paczce, trzy pozycje po 8,56 zł nie mają stanu, pozycja z oferty `OFERTA`
 * (38,81 zł) przyszła bez produktu, bo oferta była wtedy wyłączona.
 */
async function odwzorowanie() {
  const start = await towar('ZEST-START', 1)
  const braki = [await towar('LIZ-A', 0), await towar('LIZ-B', 0), await towar('LIZ-C', 0)]
  const wiosna = await towar('WIOSNA', 3)
  const ceny = [9.04, 15.99, 15.99, 17.22, 31.13, 29.19, 55.05, 9.04, 9.04]
  const inne = []
  for (const [i, c] of ceny.entries()) inne.push({ productId: await towar(`HERB-${i}`, 10), qty: 1, unitPriceGross: c })
  const dwa = [
    { productId: await towar('HERB-D2', 10), qty: 2, unitPriceGross: 15.99 },
    { productId: await towar('HERB-E2', 10), qty: 2, unitPriceGross: 40.1 },
    { productId: await towar('HERB-F3', 10), qty: 3, unitPriceGross: 15.99 },
    { productId: await towar('HERB-G3', 10), qty: 3, unitPriceGross: 15.99 },
  ]
  // oferta była powiązana z tym produktem, ale wyłączona: zamówienie przyszło z pozycją bez produktu
  await db.channelOffer.create({ data: { ...ACC.WOO_SD, externalId: OFERTA, productId: wiosna, active: false, mappingSource: 'SKU' } })
  const r = await ingestOrder(
    db,
    order(
      [
        { productId: start, qty: 1, unitPriceGross: 184.5 },
        ...braki.map((productId) => ({ productId, qty: 1, unitPriceGross: 8.56 })),
        { offerExternalId: OFERTA, qty: 1, unitPriceGross: 38.81, name: 'Zestaw wiosenny fikcyjny' },
        ...inne,
        ...dwa,
      ],
      { externalId: '5907', createdAtChannel: new Date(), totalGross: 673.4, shippingCostGross: 24.6, paymentMethod: 'BLIK' },
    ),
    { now: T0 },
  )
  const id = r.orderId!
  // pozycja bez produktu: „Do wyjaśnienia”; biuro wyjaśniło zamówienie, zanim ktoś powiązał ofertę
  expect((await db.order.findUniqueOrThrow({ where: { id } })).status).toBe('DO_WYJASNIENIA')
  expect(await resolveClarification(db, id, { now: T0 })).toBe('DO_REALIZACJI')
  const linia = await db.orderLine.findFirstOrThrow({ where: { orderId: id, productId: null } })
  return { id, wiosna, braki, linia }
}

beforeEach(async () => {
  await truncateAll(db)
  await seedBase(db)
  await db.channelConfig.updateMany({ where: ACC.WOO_SD, data: { statusMode: 'PRACA' } })
  await testSystemDb().organization.update({ where: { id: 'test_a' }, data: { settings: { faktury: { kodyVat: KODY_VAT, program: 'wfirma', fakturyWlaczone: true, fakturyWlaczoneOd: T0.toISOString() } } as never } })
})

describe('pozycja bez produktu po zbieraniu: produkt jako brak, faktura bez pozycji', () => {
  it('odwzorowanie zamówienia z produkcji: dopięcie w zbieraniu, stanowisko bez nowej karty, faktura 608,91 zł, zwrot 38,81 zł', async () => {
    const { id, wiosna, braki, linia } = await odwzorowanie()
    // biuro zdecydowało „Poczekaj na towar” przy jednym braku jeszcze przed wydrukiem karty (jak w zamówieniu z produkcji)
    const lizA = await db.orderLine.findFirstOrThrow({ where: { orderId: id, productId: braki[0] } })
    await zdecydujOBraku(db, { orderLineId: lizA.id, akcja: 'POCZEKAJ', userId: BIURO })
    const { wydruki } = await drukujKarty(db, [id], KTO)
    expect(wydruki.map((w) => w.orderId)).toEqual([id])
    expect((await db.order.findUniqueOrThrow({ where: { id } })).status).toBe('ZBIERANIE')

    // stanowisko odmawia i mówi, gdzie zmienić decyzję
    const [s1] = await sesjaZamowien(db, [id])
    expect(s1).toMatchObject({ czerwona: true, komunikat: expect.stringContaining('czeka na towar') })
    expect(s1!.komunikat).toContain('kolumna „Decyzja o braku”')

    const w = await powiazPozycje(db, { orderId: id, lineId: linia.id, sku: 'WIOSNA', sztuk: '1', actorId: 'u-test' })
    expect(w).toMatchObject({ zmiana: true, blad: null, info: 'powiaz.po-zbieraniu' })
    const po = await db.orderLine.findUniqueOrThrow({ where: { id: linia.id }, include: { shortages: true, reservations: true } })
    expect(po).toMatchObject({ productId: wiosna, qty: 1, qtyChannel: 1, qtyRejected: 0 })
    expect(po.reservations).toHaveLength(0)
    expect(po.shortages.map((x) => [x.productId, x.qtyBase, x.state])).toEqual([[wiosna, 1, 'OPEN']])
    // stan magazynu bez zmian; oferta włączona na stałe, kolejne zamówienia przyjdą z produktem
    expect(await stockOf(db, wiosna)).toMatchObject({ physical: 3, reserved: 0 })
    expect(await db.channelOffer.findFirstOrThrow({ where: { externalId: OFERTA } })).toMatchObject({ productId: wiosna, active: true, mappingSource: 'MANUAL' })
    expect(await db.orderEvent.count({ where: { orderId: id, kind: ZDARZENIE_DOPIETO_PO_ZBIERANIU } })).toBe(1)
    expect((await db.order.findUniqueOrThrow({ where: { id } })).status).toBe('ZBIERANIE')
    await expectInvariants(db)

    // drugi klik nic nie dubluje
    const drugi = await powiazPozycje(db, { orderId: id, lineId: linia.id, sku: 'WIOSNA', sztuk: '1', actorId: 'u-test' })
    expect(drugi).toMatchObject({ zmiana: false, blad: 'Pozycja jest już powiązana z produktem.' })
    expect(await db.shortage.count({ where: { orderLineId: linia.id } })).toBe(1)

    // stanowisko: pozycja jest teraz w ramce „Brakuje”, nie do zebrania, a karta zostaje aktualna
    const [z] = await wczytajZamowienia(db, [id])
    expect(z!.pozycje.some((p) => p.orderLineId === linia.id)).toBe(false)
    expect(z!.brakujace.filter((b) => b.orderLineId === linia.id).map((b) => b.ilosc)).toEqual([1])
    const [s2] = await sesjaZamowien(db, [id])
    expect(s2!.komunikat).not.toContain('wydrukuj kartę ponownie')
    expect(s2!.komunikat).toContain('czeka na towar')
    await zdecydujOBraku(db, { orderLineId: lizA.id, akcja: 'WYSLIJ_RESZTE', userId: BIURO })
    expect((await sesjaZamowien(db, [id]))[0]).toMatchObject({ czerwona: false })

    await finishPicking(db, id, { now: T0 })
    await packOrder(db, id, { now: T0 })
    const sh = await db.shortage.findMany({ where: { orderId: id }, select: { id: true, orderId: true, orderLineId: true, productId: true, qtyBase: true, state: true } })
    expect(sh.map((x) => x.state).sort()).toEqual(['REFUND_PENDING', 'REFUND_PENDING', 'REFUND_PENDING', 'REFUND_PENDING'])

    // kwota zwrotu za dopiętą pozycję = jej cena, jak za każdy brak
    const kwoty = await kwotyZwrotuBrakow(db, sh)
    expect(kwoty.get(sh.find((x) => x.productId === wiosna)!.id)).toBe(3881)
    expect([...kwoty.values()].reduce<number>((a, k) => a + (k ?? 0), 0)).toBe(3881 + 3 * 856)

    const zl = await zlozFaktureZamowienia(db, id, { idExternal: `${id}/1/0`, odbiorca })
    expect(zl.kind).toBe('OK')
    if (zl.kind !== 'OK') return
    expect(zl.z.problemy).toEqual([])
    expect(zl.z.bruttoGr).toBe(60891)
    const faktury = await wystaw(1)
    expect(faktury).toHaveLength(1)
    expect(bruttoGr(faktury[0]!)).toBe(60891)
    expect(faktury[0]!.alreadypaidInitial).toBe('608.91')
    expect((await db.invoiceAttempt.findFirstOrThrow({ where: { orderId: id } })).state).toBe('ISSUED')
    await expectInvariants(db)
  })

  it('zebrane, oferta bez powiązania, zestaw za pobraniem: powiązanie zapisane, brak na składnikach, mniejsze pobranie; zamówienie przed zbieraniem dostaje rezerwację', async () => {
    const s1 = await towar('SKL-1', 10)
    const s2 = await towar('SKL-2', 10)
    const zestaw = await bundle(db, 'ZEST-W', [
      { id: s1, qty: 1 },
      { id: s2, qty: 2 },
    ])
    const herb = await towar('HERB-Z', 10)
    const r = await ingestOrder(
      db,
      order(
        [
          { productId: herb, qty: 1, unitPriceGross: 20 },
          { offerExternalId: '900801', qty: 2, unitPriceGross: 30, name: 'Zestaw fikcyjny W' },
        ],
        { totalGross: 95, shippingCostGross: 15, paymentState: 'COD', paymentMethod: 'Pobranie' },
      ),
      { now: T0 },
    )
    const id = r.orderId!
    await resolveClarification(db, id, { now: T0 })
    await startPicking(db, id, { now: T0 })
    await finishPicking(db, id, { now: T0 })
    expect((await db.order.findUniqueOrThrow({ where: { id } })).status).toBe('ZEBRANE')
    // drugie zamówienie z tej samej oferty czeka przed zbieraniem
    const drugie = (await ingestOrder(db, order([{ offerExternalId: '900801', qty: 1, unitPriceGross: 30 }], { totalGross: 45, shippingCostGross: 15 }), { now: T0 })).orderId!
    const linia = await db.orderLine.findFirstOrThrow({ where: { orderId: id, productId: null } })

    const w = await powiazPozycje(db, { orderId: id, lineId: linia.id, sku: 'ZEST-W', sztuk: '1', actorId: 'u-test' })
    expect(w).toMatchObject({ zmiana: true, blad: null, info: 'powiaz.po-zbieraniu' })
    const braki = await db.shortage.findMany({ where: { orderLineId: linia.id }, orderBy: { qtyBase: 'asc' } })
    expect(braki.map((x) => [x.productId, x.qtyBase, x.state])).toEqual([
      [s1, 2, 'OPEN'],
      [s2, 4, 'OPEN'],
    ])
    expect(await db.reservation.count({ where: { orderLineId: linia.id } })).toBe(0)
    expect(await db.auditLog.count({ where: { entity: 'ChannelOffer' } })).toBe(1)
    // zamówienie przed zbieraniem przeliczone jak dotąd: produkt i rezerwacja składników
    const d = await db.order.findUniqueOrThrow({ where: { id: drugie }, include: { lines: true, reservations: true } })
    expect(d.lines[0]!.productId).toBe(zestaw)
    expect(d.reservations.reduce((a, x) => a + x.qtyBase, 0)).toBe(3)
    await expectInvariants(db)

    await packOrder(db, id, { now: T0 })
    expect((await db.shortage.findMany({ where: { orderLineId: linia.id } })).map((x) => x.state)).toEqual(['COD_REDUCED', 'COD_REDUCED'])
    const zl = await zlozFaktureZamowienia(db, id, { idExternal: `${id}/1/0`, odbiorca })
    expect(zl.kind).toBe('OK')
    if (zl.kind !== 'OK') return
    expect(zl.z.problemy).toEqual([])
    // 95,00 − 2 × 30,00 = 35,00 zł (towar 20,00 + wysyłka 15,00)
    expect(zl.z.bruttoGr).toBe(3500)
    await expectInvariants(db)
  })

  it('spakowane: odmowa, pozycja zostaje bez produktu i bez braku', async () => {
    const herb = await towar('HERB-S', 10)
    const wiosna = await towar('WIOSNA-S', 3)
    const id = (await ingestOrder(db, order([{ productId: herb, qty: 1 }, { offerExternalId: '900901', qty: 1 }], { totalGross: 20 }), { now: T0 })).orderId!
    // oferta powiązana po przyjęciu zamówienia (bez przeliczenia)
    await db.channelOffer.create({ data: { ...ACC.WOO_SD, externalId: '900901', productId: wiosna } })
    await resolveClarification(db, id, { now: T0 })
    await startPicking(db, id, { now: T0 })
    await packOrder(db, id, { now: T0 })
    const linia = await db.orderLine.findFirstOrThrow({ where: { orderId: id, productId: null } })
    const w = await powiazPozycje(db, { orderId: id, lineId: linia.id, sku: 'WIOSNA-S', sztuk: '1', actorId: 'u-test' })
    expect(w.zmiana).toBe(false)
    expect(w.blad).toContain('już spakowane albo dalej')
    expect((await db.orderLine.findUniqueOrThrow({ where: { id: linia.id } })).productId).toBeNull()
    expect(await db.shortage.count({ where: { orderLineId: linia.id } })).toBe(0)
    await expectInvariants(db)
  })
})
