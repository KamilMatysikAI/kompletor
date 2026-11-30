// Zamówienie spakowane bez części towaru (brak „do zwrotu pieniędzy” przy przedpłacie, mniejsze pobranie
// przy pobraniu) dostaje fakturę automatycznie, na to, co wyszło w paczce. Cały tor jak w produkcji: kolejka wFirmy →
// adapter zapisu (`zlozFaktureZamowienia`) → klient `WfirmaZapis` → atrapa HTTP wFirmy (zero sieci). Bezpiecznik
// „faktura ≠ paczka” (`rozniceIlosci`) zostaje bez zmian i przechodzi, bo treść faktury nie ma już brakujących sztuk.
//  - odwzorowanie zamówienia z produkcji: przedpłata 647,83 zł z wysyłką 24,60 zł, trzy pozycje bez towaru
//    (3 + 4 + 4 szt. po 8,56 zł = 94,16 zł), zestaw ×3 w paczce → faktura 553,67 zł, zapłacono 553,67 zł;
//  - pobranie (COD_REDUCED): ta sama treść, bez zapłaty;
//  - zestaw z brakiem składnika: zestaw zdjęty w całości (sztuki zestawu = min po składnikach);
//  - „Zwrócone” (REFUNDED) przed fakturą: ten sam wynik co REFUND_PENDING;
//  - faktura robocza i szkic KSeF mają tę samą kwotę.
// Dane wyłącznie testowe (zmyślone produkty, ceny i osoby).
import { afterAll, beforeEach, describe, expect, it } from 'vitest'
import type { OrderRecipient } from '@/lib/adaptery/kontrakt'
import { zlozFaktureDoWysylki } from '@/lib/ksef/szkice'
import { markRefunded, moveToShortageByOffice } from '@/lib/rdzen/brakuje'
import { runWfirmaQueue } from '@/lib/rdzen/kolejka-wfirmy'
import { finishPicking, startPicking } from '@/lib/rdzen/przejscia'
import { packOrder } from '@/lib/rdzen/rozchod'
import { ingestOrder } from '@/lib/rdzen/zamowienia'
import { FakturyWfirmaZapis, zlozFaktureZamowienia } from '@/lib/wfirma/adapter-zapis'
import { zlozRobocza } from '@/lib/wfirma/faktura-robocza'
import { WfirmaReadOnly } from '@/lib/zrodla/wfirma'
import { WfirmaZapis } from '@/lib/zrodla/wfirma-zapis'
import { kwotyZwrotuBrakow } from '@/lib/zwroty/kwota-braku'
import { testDb, testSystemDb, truncateAll } from './db'
import { ACC, bundle, expectInvariants, order, product, seedBase, T0 } from './rdzen-fixtures'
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

/** Kolejka wFirmy jednym przebiegiem; faktury, które doszły do atrapy. */
async function wystaw(m: number): Promise<FakturaAtrapy[]> {
  const w = new WfirmaHttpAtrapa()
  await runWfirmaQueue(db, { faktury: adapter(w) }, { now: min(m), tylkoPraca: true })
  return w.faktury
}

/** Suma brutto faktury z atrapy w groszach (ilość × cena brutto każdej linii). */
const bruttoGr = (f: FakturaAtrapy) => f.pozycje.reduce((s, p) => s + Math.round(p.count * Number(p.price) * 100), 0)
/** Sztuki na fakturze per towar wFirmy. */
const sztuki = (f: FakturaAtrapy) => {
  const m = new Map<number, number>()
  for (const p of f.pozycje) m.set(p.goodId, (m.get(p.goodId) ?? 0) + p.count)
  return Object.fromEntries([...m].sort((a, b) => a[0] - b[0]))
}

// towary wFirmy w odwzorowaniu (id kartoteki = numer towaru w atrapie)
const G = { LIZ_A: 9301, LIZ_B: 9302, LIZ_C: 9303, SKL_1: 9311, SKL_2: 9312, HERB_X: 9321, HERB_Y: 9322 } as const

/**
 * Odwzorowanie zamówienia z produkcji (kwoty jak w zamówieniu, towary zmyślone): 647,83 zł z wysyłką 24,60 zł, trzy
 * pozycje po 8,56 zł bez stanu (3 + 4 + 4 szt. = 94,16 zł do zwrotu), zestaw ×3 (dwa składniki) i dwa inne towary w paczce.
 */
async function odwzorowanie(over: Parameters<typeof order>[1] = {}) {
  const lizA = await product(db, 'LIZ-A', 0, { wfirmaGoodId: String(G.LIZ_A) })
  const lizB = await product(db, 'LIZ-B', 0, { wfirmaGoodId: String(G.LIZ_B) })
  const lizC = await product(db, 'LIZ-C', 0, { wfirmaGoodId: String(G.LIZ_C) })
  const skl1 = await product(db, 'SKL-1', 10, { wfirmaGoodId: String(G.SKL_1), priceGross: 20 })
  const skl2 = await product(db, 'SKL-2', 10, { wfirmaGoodId: String(G.SKL_2), priceGross: 15 })
  const zestaw = await bundle(db, 'ZEST-S', [
    { id: skl1, qty: 1 },
    { id: skl2, qty: 2 },
  ])
  const herbX = await product(db, 'HERB-X', 5, { wfirmaGoodId: String(G.HERB_X) })
  const herbY = await product(db, 'HERB-Y', 10, { wfirmaGoodId: String(G.HERB_Y) })
  const r = await ingestOrder(
    db,
    order(
      [
        { productId: lizA, qty: 3, unitPriceGross: 8.56 },
        { productId: lizB, qty: 4, unitPriceGross: 8.56 },
        { productId: lizC, qty: 4, unitPriceGross: 8.56 },
        { productId: zestaw, qty: 3, unitPriceGross: 49.9 },
        { productId: herbX, qty: 1, unitPriceGross: 129.37 },
        { productId: herbY, qty: 5, unitPriceGross: 50 },
      ],
      { totalGross: 647.83, shippingCostGross: 24.6, paymentMethod: 'BLIK', ...over },
    ),
    { now: T0 },
  )
  const id = r.orderId!
  await startPicking(db, id, { now: T0 })
  await finishPicking(db, id, { now: T0 })
  await packOrder(db, id, { now: T0 })
  return { id }
}

beforeEach(async () => {
  await truncateAll(db)
  await seedBase(db)
  await db.channelConfig.updateMany({ where: ACC.WOO_SD, data: { statusMode: 'PRACA' } })
  await testSystemDb().organization.update({ where: { id: 'test_a' }, data: { settings: { faktury: { kodyVat: KODY_VAT, program: 'wfirma', fakturyWlaczone: true, fakturyWlaczoneOd: T0.toISOString() } } as never } })
})

describe('faktura po spakowaniu z brakiem „do zwrotu” obejmuje tylko spakowany towar', () => {
  it('odwzorowanie zamówienia z produkcji: 647,83 − 94,16 = 553,67 zł, bez trzech brakujących pozycji, zapłacono 553,67 zł', async () => {
    const { id } = await odwzorowanie()
    expect((await db.shortage.findMany({ where: { orderId: id }, select: { state: true, qtyBase: true }, orderBy: { qtyBase: 'asc' } })).map((s) => [s.state, s.qtyBase])).toEqual([
      ['REFUND_PENDING', 3],
      ['REFUND_PENDING', 4],
      ['REFUND_PENDING', 4],
    ])

    // ta sama treść co wystawienie: kwota i zapłata policzone przed wysłaniem do wFirmy
    const zl = await zlozFaktureZamowienia(db, id, { idExternal: `${id}/1/0`, odbiorca })
    expect(zl.kind).toBe('OK')
    if (zl.kind !== 'OK') return
    expect(zl.z.bruttoGr).toBe(55367)
    expect(zl.z.zaplaconoGr).toBe(55367)
    expect(zl.z.problemy).toEqual([])

    const faktury = await wystaw(1)
    expect(faktury).toHaveLength(1)
    const f = faktury[0]!
    expect(bruttoGr(f)).toBe(55367)
    expect(f.alreadypaidInitial).toBe('553.67')
    // bez lizaków; zestaw ×3 rozbity na składniki (1 + 2 na zestaw), pozostałe towary w całości, wysyłka 24,60 zł (towar 0)
    expect(sztuki(f)).toEqual({ 0: 1, [G.SKL_1]: 3, [G.SKL_2]: 6, [G.HERB_X]: 1, [G.HERB_Y]: 5 })
    expect(f.pozycje.find((p) => p.goodId === 0)).toMatchObject({ count: 1, price: '24.60' })
    const fv = await db.invoiceAttempt.findFirstOrThrow({ where: { orderId: id } })
    expect(fv.state).toBe('ISSUED')
    expect((await db.order.findUniqueOrThrow({ where: { id } })).flags).not.toMatchObject({ fakturaBlad: true })
    // braki zostają do zwrotu (zwrot robi obsługa), baza pozycji bez zmian
    expect(await db.shortage.count({ where: { orderId: id, state: 'REFUND_PENDING' } })).toBe(3)
    expect((await db.orderLine.findMany({ where: { orderId: id } })).every((l) => l.qtyRejected === 0)).toBe(true)
    await expectInvariants(db)
  })

  it('zamówienie stało na „faktura ≠ paczka” sprzed poprawki: „Ponów fakturę” wystawia fakturę na 553,67 zł', async () => {
    const { id } = await odwzorowanie()
    await db.invoiceAttempt.create({ data: { orderId: id, packageNo: 1, attemptNo: 1, idExternal: `${id}/1/1`, state: 'FAILED', lastError: 'Treść faktury różni się od spakowanego towaru (LIZ-A: faktura 3, paczka 0)', payload: [] } })
    const faktury = await wystaw(1)
    expect(faktury).toHaveLength(1)
    expect(bruttoGr(faktury[0]!)).toBe(55367)
  })

  it('„Zwrócone” (REFUNDED) przed fakturą daje ten sam wynik co REFUND_PENDING', async () => {
    const { id } = await odwzorowanie()
    for (const s of await db.shortage.findMany({ where: { orderId: id } })) expect(await markRefunded(db, s.id, { now: min(1) })).toBe(true)
    expect(await db.shortage.count({ where: { orderId: id, state: 'REFUNDED' } })).toBe(3)
    const faktury = await wystaw(2)
    expect(faktury).toHaveLength(1)
    expect(bruttoGr(faktury[0]!)).toBe(55367)
    expect(faktury[0]!.alreadypaidInitial).toBe('553.67')
    expect(sztuki(faktury[0]!)).toEqual({ 0: 1, [G.SKL_1]: 3, [G.SKL_2]: 6, [G.HERB_X]: 1, [G.HERB_Y]: 5 })
  })

  it('pobranie (COD_REDUCED): ta sama treść i kwota, bez zapłaty', async () => {
    const { id } = await odwzorowanie({ paymentState: 'COD', paymentMethod: 'Pobranie' })
    expect(await db.shortage.count({ where: { orderId: id, state: 'COD_REDUCED' } })).toBe(3)
    const faktury = await wystaw(1)
    expect(faktury).toHaveLength(1)
    expect(bruttoGr(faktury[0]!)).toBe(55367)
    expect(faktury[0]!.alreadypaidInitial).toBeNull()
    expect(sztuki(faktury[0]!)).toEqual({ 0: 1, [G.SKL_1]: 3, [G.SKL_2]: 6, [G.HERB_X]: 1, [G.HERB_Y]: 5 })
  })

  it('zestaw z brakiem składnika: zestaw bez kompletu zdjęty w całości (min po składnikach), reszta zestawów na fakturze', async () => {
    const skl1 = await product(db, 'SKL-1', 2, { wfirmaGoodId: String(G.SKL_1), priceGross: 20 }) // starczy na 2 z 3 zestawów
    const skl2 = await product(db, 'SKL-2', 10, { wfirmaGoodId: String(G.SKL_2), priceGross: 15 })
    const zestaw = await bundle(db, 'ZEST-S', [
      { id: skl1, qty: 1 },
      { id: skl2, qty: 2 },
    ])
    const herbX = await product(db, 'HERB-X', 5, { wfirmaGoodId: String(G.HERB_X) })
    const r = await ingestOrder(db, order([{ productId: zestaw, qty: 3, unitPriceGross: 49.9 }, { productId: herbX, qty: 1, unitPriceGross: 30 }], { totalGross: 194.7, shippingCostGross: 15 }), { now: T0 })
    const id = r.orderId!
    await startPicking(db, id, { now: T0 })
    await finishPicking(db, id, { now: T0 })
    await packOrder(db, id, { now: T0 })
    // brak 1 zestawu = brak każdego składnika na 1 zestaw
    expect((await db.shortage.findMany({ where: { orderId: id }, select: { productId: true, state: true, qtyBase: true } })).sort((a, b) => a.qtyBase - b.qtyBase)).toEqual([
      { productId: skl1, state: 'REFUND_PENDING', qtyBase: 1 },
      { productId: skl2, state: 'REFUND_PENDING', qtyBase: 2 },
    ])
    const faktury = await wystaw(1)
    expect(faktury).toHaveLength(1)
    expect(sztuki(faktury[0]!)).toEqual({ 0: 1, [G.SKL_1]: 2, [G.SKL_2]: 4, [G.HERB_X]: 1 })
    expect(bruttoGr(faktury[0]!)).toBe(19470 - 4990)
    expect(faktury[0]!.alreadypaidInitial).toBe('144.80')
    await expectInvariants(db)
  })

  it('faktura robocza i szkic KSeF mają tę samą treść co faktura (553,67 zł)', async () => {
    const { id } = await odwzorowanie()
    const rob = await zlozRobocza(db, id, odbiorca)
    expect(rob.kind).toBe('OK')
    if (rob.kind !== 'OK') return
    expect(rob.podsumowanie.bruttoGr).toBe(55367)
    const lizaki: string[] = [String(G.LIZ_A), String(G.LIZ_B), String(G.LIZ_C)]
    expect(rob.podsumowanie.pozycje.filter((p) => lizaki.includes(p.towarWfirmy))).toEqual([])

    await testSystemDb().organization.update({
      where: { id: 'test_a' },
      data: {
        settings: {
          faktury: { program: 'ksef', fakturyWlaczone: true, fakturyWlaczoneOd: T0.toISOString(), wystawiajPrzy: 'SPAKOWANE' },
          ksef: { sprzedawca: { nip: '1111111111', nazwa: 'Sprzedawca Testowy sp. z o.o.', adres: { linia1: 'ul. Testowa 1', linia2: '00-001 Warszawa' } }, seriaKod: 'FV', seriaWzor: '%N/%M/%Y', seriaReset: 'MIESIAC', srodowisko: 'TEST' },
        } as never,
      },
    })
    const ksef = await zlozFaktureDoWysylki(db, id, 1, { numer: 'FV/1/10/2026', dataWystawienia: '2026-10-15', now: min(1) })
    expect(ksef).toMatchObject({ ok: true, bruttoGr: 55367 })
  })
})

/** Kwoty z listy „Do zwrotu” dla braków zamówienia (to samo źródło co mail do klienta), grosze. */
async function zwroty(orderId: string): Promise<(number | null)[]> {
  const braki = await db.shortage.findMany({ where: { orderId }, select: { id: true, orderId: true, orderLineId: true, productId: true, qtyBase: true }, orderBy: { qtyBase: 'asc' } })
  const k = await kwotyZwrotuBrakow(db, braki)
  return braki.map((b) => k.get(b.id) ?? null)
}

/** Przedpłata z brakiem 1 szt. pozycji X po spakowaniu (Y w komplecie), wysyłka 15,00 zł; X: 1 szt. za 10,00 zł albo oferta 3 szt. za 10,00 zł. */
async function zBrakiem(totalGross: number, naOferte: 1 | 3) {
  const x = await product(db, 'RAB-X', naOferte === 3 ? 2 : 1, { wfirmaGoodId: String(G.HERB_X) })
  const y = await product(db, 'RAB-Y', 5, { wfirmaGoodId: String(G.HERB_Y) })
  if (naOferte === 3) await db.channelOffer.create({ data: { ...ACC.WOO_SD, externalId: 'O-RAB-3', productId: x, qtyBasePerOffer: 3 } })
  const linia = naOferte === 3 ? { offerExternalId: 'O-RAB-3', qty: 1, unitPriceGross: 10 } : { productId: x, qty: 2, unitPriceGross: 10 }
  const r = await ingestOrder(db, order([linia, { productId: y, qty: 1, unitPriceGross: 20 }], { totalGross, shippingCostGross: 15 }), { now: T0 })
  const id = r.orderId!
  await startPicking(db, id, { now: T0 })
  await finishPicking(db, id, { now: T0 })
  await packOrder(db, id, { now: T0 })
  expect((await db.shortage.findMany({ where: { orderId: id }, select: { state: true, qtyBase: true } })).map((s) => [s.state, s.qtyBase])).toEqual([['REFUND_PENDING', 1]])
  return { id }
}

describe('lista „Do zwrotu” liczy brak ceną dokumentu (rabat na całe zamówienie)', () => {
  it('odwzorowanie zamówienia z produkcji: do zwrotu 94,16 zł (3 + 4 + 4 szt. po 8,56 zł), faktura 553,67 zł', async () => {
    const { id } = await odwzorowanie()
    const k = await zwroty(id)
    expect(k).toEqual([2568, 3424, 3424])
    expect(k.reduce((s: number, x) => s + x!, 0)).toBe(9416)
    const zl = await zlozFaktureZamowienia(db, id, { idExternal: `${id}/1/0`, odbiorca })
    expect(zl.kind === 'OK' && zl.z.bruttoGr).toBe(64783 - 9416)
  })

  it('rabat 10%, naOferte 1: 2 × 10,00 + 20,00, wysyłka 15,00 (51,00 zł), brak 1 szt.: faktura 42,00, zwrot 9,00, wysyłka bez zmian', async () => {
    const { id } = await zBrakiem(51, 1)
    expect(await zwroty(id)).toEqual([900])
    const faktury = await wystaw(1)
    expect(faktury).toHaveLength(1)
    const f = faktury[0]!
    expect(bruttoGr(f)).toBe(4200)
    expect(5100 - bruttoGr(f)).toBe(900) // spadek faktury = kwota z listy
    expect(f.pozycje.find((p) => p.goodId === 0)).toMatchObject({ count: 1, price: '15.00' })
    expect(bruttoGr(f) - 1500 + 900).toBe(3600) // dokument + zwrot = wartość pozycji po rabacie
    expect(f.alreadypaidInitial).toBe('42.00')
  })

  it('rabat 10%, naOferte 3: oferta 3 szt. za 10,00 + 20,00, wysyłka 15,00 (42,00 zł), brak 1 szt.: faktura 39,00, zwrot 3,00', async () => {
    const { id } = await zBrakiem(42, 3)
    expect(await zwroty(id)).toEqual([300])
    const faktury = await wystaw(1)
    expect(faktury).toHaveLength(1)
    expect(bruttoGr(faktury[0]!)).toBe(3900)
    expect(bruttoGr(faktury[0]!) - 1500 + 300).toBe(2700)
  })

  it('bez rabatu jak dotąd: naOferte 1 zwrot 10,00 (faktura 45,00); naOferte 3 zwrot 3,33 (faktura 41,67)', async () => {
    const a = await zBrakiem(55, 1)
    expect(await zwroty(a.id)).toEqual([1000])
    expect(bruttoGr((await wystaw(1))[0]!)).toBe(4500)
    await truncateAll(db)
    await seedBase(db)
    await db.channelConfig.updateMany({ where: ACC.WOO_SD, data: { statusMode: 'PRACA' } })
    await testSystemDb().organization.update({ where: { id: 'test_a' }, data: { settings: { faktury: { kodyVat: KODY_VAT, program: 'wfirma', fakturyWlaczone: true, fakturyWlaczoneOd: T0.toISOString() } } as never } })
    const b = await zBrakiem(45, 3)
    expect(await zwroty(b.id)).toEqual([333])
    expect(bruttoGr((await wystaw(1))[0]!)).toBe(4167)
  })
})

describe('zestaw z brakami składników, które nie dają pełnych zestawów', () => {
  it('faktura nie wychodzi sama: czytelny błąd na karcie zamiast faktury na pełny zestaw', async () => {
    const skl1 = await product(db, 'SKL-1', 10, { wfirmaGoodId: String(G.SKL_1), priceGross: 20 })
    const skl2 = await product(db, 'SKL-2', 10, { wfirmaGoodId: String(G.SKL_2), priceGross: 15 })
    const zestaw = await bundle(db, 'ZEST-N', [
      { id: skl1, qty: 1 },
      { id: skl2, qty: 2 },
    ])
    const r = await ingestOrder(db, order([{ productId: zestaw, qty: 2, unitPriceGross: 49.9 }], { totalGross: 114.8, shippingCostGross: 15 }), { now: T0 })
    const id = r.orderId!
    const linia = await db.orderLine.findFirstOrThrow({ where: { orderId: id } })
    // biuro przenosi do braku tylko składnik SKL-2 jednego zestawu; SKL-1 zostaje w rezerwacji w pełnej liczbie
    await moveToShortageByOffice(db, linia.id, skl2, 2, { now: T0 })
    await startPicking(db, id, { now: T0 })
    await finishPicking(db, id, { now: T0 })
    await packOrder(db, id, { now: T0 })
    expect((await db.shortage.findMany({ where: { orderId: id }, select: { productId: true, state: true, qtyBase: true } })).map((s) => [s.productId, s.state, s.qtyBase])).toEqual([[skl2, 'REFUND_PENDING', 2]])

    const zl = await zlozFaktureZamowienia(db, id, { idExternal: `${id}/1/0`, odbiorca })
    expect(zl.kind).toBe('ERROR')
    expect(zl.kind === 'ERROR' && zl.message).toContain('Braki składników zestawu ZEST-N nie dają pełnych zestawów')
    expect(await wystaw(1)).toEqual([])
    const fv = await db.invoiceAttempt.findFirstOrThrow({ where: { orderId: id } })
    expect(fv.state).toBe('FAILED')
    expect(fv.lastError).toContain('Braki składników zestawu ZEST-N nie dają pełnych zestawów')
  })
})
