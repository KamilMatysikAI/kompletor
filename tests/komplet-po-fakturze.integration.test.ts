// Lista „Do zwrotu” po wystawionej fakturze: suma na zamówienie, „Wyszedł komplet” przy fakturze bez brakującego towaru
// (brak zamknięty bez zwrotu, towar zdjęty ze stanu ruchem do dofakturowania, alert dla biura z kwotą), „Zwrócone” dla
// całego zamówienia, ukrycie „Wyszedł komplet”, gdy akcja by odmówiła. Dane wyłącznie testowe (zmyślone produkty i osoby).
import { afterAll, beforeEach, describe, expect, it } from 'vitest'
import type { OrderRecipient } from '@/lib/adaptery/kontrakt'
import { shortagesData } from '@/lib/panel/dane'
import { grupyDoZwrotu } from '@/lib/panel/do-zwrotu'
import { markRefundedOrder } from '@/lib/rdzen/brakuje'
import { runWfirmaQueue } from '@/lib/rdzen/kolejka-wfirmy'
import { finishPicking, startPicking } from '@/lib/rdzen/przejscia'
import { applyBlInvoice, packOrder, potwierdzDokumentWystawiony, potwierdzPoprawioneWWfirmie } from '@/lib/rdzen/rozchod'
import { BEZ_KOMPLETU_PO_FAKTURZE, REZERWACJA_POZA_FAKTURA } from '@/lib/rdzen/komplet-po-fakturze'
import { ingestOrder } from '@/lib/rdzen/zamowienia'
import { BladStanowiska } from '@/lib/stanowisko/cwiczenie'
import { wyszedlKomplet } from '@/lib/stanowisko/decyzje'
import { FakturyWfirmaZapis } from '@/lib/wfirma/adapter-zapis'
import { WfirmaReadOnly } from '@/lib/zrodla/wfirma'
import { WfirmaZapis } from '@/lib/zrodla/wfirma-zapis'
import { testDb, testSystemDb, truncateAll } from './db'
import { ACC, bundle, expectInvariants, offer, order, product, seedBase, T0 } from './rdzen-fixtures'
import { KLUCZE_TESTOWE, WfirmaHttpAtrapa } from './wfirma-http-atrapa'

const db = testDb()
afterAll(() => db.$disconnect())

const KODY_VAT = { '23': 222, '8': 223, '5': 224, '0': 234 }
const ODBIORCA: OrderRecipient = {
  dostawa: { imieNazwisko: 'Anna Przykładowa', firma: 'Sklep Testowy', ulica: 'Próbna', numerDomu: '7', numerLokalu: null, kodPocztowy: '00-002', miasto: 'Testowo', kraj: 'PL', telefon: null, email: null },
  punktOdbioru: null,
  faktura: null,
  problemy: [],
}
const UZYTKOWNIK = 'biuro-testowe'
const adapter = (w: WfirmaHttpAtrapa) => new FakturyWfirmaZapis(new WfirmaReadOnly(KLUCZE_TESTOWE, w.fetch, 0), db, { zapis: new WfirmaZapis(KLUCZE_TESTOWE, w.fetch, 0), odbiorca: async () => ODBIORCA })
const min = (m: number) => new Date(T0.getTime() + m * 60_000)

beforeEach(async () => {
  await truncateAll(db)
  await seedBase(db)
  await db.channelConfig.updateMany({ where: ACC.WOO_SD, data: { statusMode: 'PRACA' } })
  await testSystemDb().organization.update({ where: { id: 'test_a' }, data: { settings: { faktury: { kodyVat: KODY_VAT, program: 'wfirma', fakturyWlaczone: true, fakturyWlaczoneOd: T0.toISOString() } } as never } })
})

/**
 * Zamówienie jak hurtowe z produkcji: zestaw startowy 184,50 zł, trzy drobiazgi po 8,56 zł i drugi zestaw 38,81 zł bez stanu
 * przy pakowaniu (5 braków „do zwrotu”, 248,99 zł), dwie sztuki spakowane. Faktura wystawiona przez kolejkę na spakowane.
 */
async function zamowienieZFaktura() {
  const zestaw = await product(db, 'ZESTAW-START-T', 0, { wfirmaGoodId: '9301' })
  const drobA = await product(db, 'DROB-A-T', 0, { wfirmaGoodId: '9302' })
  const drobB = await product(db, 'DROB-B-T', 0, { wfirmaGoodId: '9303' })
  const drobC = await product(db, 'DROB-C-T', 0, { wfirmaGoodId: '9304' })
  const zestawB = await product(db, 'ZESTAW-B-T', 0, { wfirmaGoodId: '9305' })
  const sztuka = await product(db, 'SZTUKA-T', 5, { wfirmaGoodId: '9306' })
  for (const [ext, p] of [['OZ', zestaw], ['OA', drobA], ['OB', drobB], ['OC', drobC], ['OW', zestawB], ['OM', sztuka]] as const) await offer(db, 'WOO_SD', ext, p)
  const lines = [
    { offerExternalId: 'OZ', qty: 1, unitPriceGross: 184.5 },
    { offerExternalId: 'OA', qty: 1, unitPriceGross: 8.56 },
    { offerExternalId: 'OB', qty: 1, unitPriceGross: 8.56 },
    { offerExternalId: 'OC', qty: 1, unitPriceGross: 8.56 },
    { offerExternalId: 'OW', qty: 1, unitPriceGross: 38.81 },
    { offerExternalId: 'OM', qty: 2, unitPriceGross: 15.99 },
  ]
  const r = await ingestOrder(db, order(lines, { totalGross: 280.97 }), { now: T0 })
  const id = r.orderId!
  await startPicking(db, id, { now: T0 })
  await finishPicking(db, id, { now: T0 })
  await packOrder(db, id, { now: T0 })
  const w = new WfirmaHttpAtrapa()
  await runWfirmaQueue(db, { faktury: adapter(w) }, { now: min(1), tylkoPraca: true })
  const liniaZestawu = await db.orderLine.findFirstOrThrow({ where: { orderId: id, productId: zestaw } })
  return { id, zestaw, sztuka, liniaZestawu, atrapa: w }
}

async function grupy() {
  const d = await shortagesData(db)
  return grupyDoZwrotu(db, d.refunds)
}

describe('„Do zwrotu” po wystawionej fakturze', () => {
  it('suma grupy zamówienia 248,99 zł; „Wyszedł komplet” na zestawie: dofakturuj 184,50 zł, do zwrotu zostaje 64,49 zł, towar zszedł ze stanu raz', async () => {
    const { id, zestaw, liniaZestawu, atrapa } = await zamowienieZFaktura()
    expect(atrapa.faktury).toHaveLength(1)
    expect(await db.invoiceAttempt.count({ where: { orderId: id, state: 'ISSUED' } })).toBe(1)
    let g = await grupy()
    expect(g).toHaveLength(1)
    expect(g[0]!.wiersze).toHaveLength(5)
    expect(g[0]!.sumaGr).toBe(24899)
    expect(g[0]!.faktura).not.toBeNull()
    // bez stanu żadnego brakującego towaru: przycisku nie ma i jest powód
    expect(g[0]!.komplet.size).toBe(0)
    expect(g[0]!.powodBezKompletu).toMatch(/nie ma na stanie/)

    // zestaw jednak pojechał: przyjęty na stan (jak odczyt wFirmy po przyjęciu), przycisk tylko przy nim
    await db.stock.updateMany({ where: { productId: zestaw }, data: { physical: { increment: 1 }, wfirmaCount: { increment: 1 } } })
    g = await grupy()
    const brakZestawu = g[0]!.wiersze.find((w) => w.productId === zestaw)!
    expect([...g[0]!.komplet]).toEqual([brakZestawu.id])

    const w = await wyszedlKomplet(db, { orderLineId: liniaZestawu.id, userId: UZYTKOWNIK }, min(5))
    expect(w).toMatchObject({ units: 1, poSpakowaniu: true, poFakturze: { doFaktury: [{ sku: 'ZESTAW-START-T', qty: 1, kwotaGr: 18450 }] } })
    expect(await db.shortage.findUniqueOrThrow({ where: { id: brakZestawu.id } })).toMatchObject({ state: 'RESOLVED', note: 'wyszedł komplet po fakturze' })
    // rozchód: ruch „wydane bez dokumentu” na 1 szt., stan fizyczny i dostępny 0
    expect(await db.pendingMovement.findMany({ where: { orderId: id, type: 'ISSUED_WITHOUT_DOCUMENT' }, select: { productId: true, delta: true, state: true } })).toEqual([{ productId: zestaw, delta: -1, state: 'MANUAL' }])
    expect(await db.stock.findFirstOrThrow({ where: { productId: zestaw } })).toMatchObject({ physical: 0, reserved: 0 })
    // sztuka, która wyszła, jako rezerwacja od razu zużyta (bilans pozycji), bez wpływu na `reserved`
    expect(await db.reservation.findMany({ where: { orderId: id, productId: zestaw }, select: { state: true, qtyBase: true, invoiceId: true, releasedReason: true } })).toEqual([{ state: 'CONSUMED', qtyBase: 1, invoiceId: null, releasedReason: REZERWACJA_POZA_FAKTURA }])
    const al = await db.alert.findFirstOrThrow({ where: { kind: 'FAKTURA_DO_KOREKTY', ref: id } })
    expect(al.message).toMatch(/ZESTAW-START-T × 1 \(184,50 zł brutto\)/)
    expect(al.message).toMatch(/Poprawione w wFirmie/)
    expect((await db.order.findUniqueOrThrow({ where: { id } })).flags).toMatchObject({ doKorekty: true })
    // nic nie poszło do wFirmy (dokument wystawia biuro)
    expect(atrapa.faktury).toHaveLength(1)

    g = await grupy()
    expect(g[0]!.wiersze).toHaveLength(4)
    expect(g[0]!.sumaGr).toBe(6449)

    // drugie kliknięcie: nic do zrobienia, bez drugiego ruchu
    const w2 = await wyszedlKomplet(db, { orderLineId: liniaZestawu.id, userId: UZYTKOWNIK }, min(6))
    expect(w2.units).toBe(0)
    expect(await db.pendingMovement.count({ where: { orderId: id, type: 'ISSUED_WITHOUT_DOCUMENT' } })).toBe(1)

    // biuro dofakturowało w wFirmie z WZ: „Poprawione w wFirmie” zamyka ruch, stan nie spada drugi raz
    const ruch = await db.pendingMovement.findFirstOrThrow({ where: { orderId: id, type: 'ISSUED_WITHOUT_DOCUMENT' } })
    await potwierdzPoprawioneWWfirmie(db, ruch.id, { actorId: UZYTKOWNIK, now: min(7) })
    expect((await db.pendingMovement.findUniqueOrThrow({ where: { id: ruch.id } })).state).toBe('APPLIED')
    expect(await db.stock.findFirstOrThrow({ where: { productId: zestaw } })).toMatchObject({ physical: 0 })
    await expectInvariants(db)
  })

  it('„Zwrócone” dla całego zamówienia zamyka wszystkie braki naraz, drugie kliknięcie nic nie zmienia', async () => {
    const { id } = await zamowienieZFaktura()
    expect(await markRefundedOrder(db, id, { actorId: UZYTKOWNIK, now: min(5) })).toBe(5)
    expect(await db.shortage.count({ where: { orderId: id, state: 'REFUNDED' } })).toBe(5)
    expect(await markRefundedOrder(db, id, { actorId: UZYTKOWNIK, now: min(6) })).toBe(0)
    expect(await db.orderEvent.count({ where: { orderId: id, kind: 'ZWROCONE' } })).toBe(1)
    expect(await grupy()).toEqual([])
  })

  it('stan za mały mimo widocznego przycisku (ktoś zarezerwował): czytelna odmowa, nic się nie zmienia', async () => {
    const { id, liniaZestawu } = await zamowienieZFaktura()
    await expect(wyszedlKomplet(db, { orderLineId: liniaZestawu.id, userId: UZYTKOWNIK }, min(5))).rejects.toThrow(BladStanowiska)
    await expect(wyszedlKomplet(db, { orderLineId: liniaZestawu.id, userId: UZYTKOWNIK }, min(5))).rejects.toThrow(/nie ma tego towaru na stanie/)
    expect(await db.shortage.count({ where: { orderId: id, state: 'REFUND_PENDING' } })).toBe(5)
    expect(await db.pendingMovement.count({ where: { orderId: id, type: 'ISSUED_WITHOUT_DOCUMENT' } })).toBe(0)
  })

  it('dokument bez rozchodu (magazyn Kompletora): przycisk ukryty z powodem, akcja odmawia', async () => {
    const { id, zestaw, liniaZestawu } = await zamowienieZFaktura()
    await db.invoiceAttempt.updateMany({ where: { orderId: id }, data: { documentOnly: true } })
    await db.stock.updateMany({ where: { productId: zestaw }, data: { physical: { increment: 1 }, wfirmaCount: { increment: 1 } } })
    const g = await grupy()
    expect(g[0]!.komplet.size).toBe(0)
    expect(g[0]!.powodBezKompletu).toMatch(/bez rozchodu/)
    await expect(wyszedlKomplet(db, { orderLineId: liniaZestawu.id, userId: UZYTKOWNIK }, min(5))).rejects.toThrow(/dokument bez rozchodu/)
  })
})


/** Spakowane z brakami i faktura wystawiona przez kolejkę na spakowaną część (jak wyżej, dowolne pozycje). */
async function spakowaneZFaktura(lines: { offerExternalId: string; qty: number; unitPriceGross: number }[], totalGross: number, over: { paymentState?: 'PAID' | 'COD'; paymentMethod?: string } = {}) {
  const r = await ingestOrder(db, order(lines, { totalGross, ...over }), { now: T0 })
  const id = r.orderId!
  await startPicking(db, id, { now: T0 })
  await finishPicking(db, id, { now: T0 })
  await packOrder(db, id, { now: T0 })
  const w = new WfirmaHttpAtrapa()
  await runWfirmaQueue(db, { faktury: adapter(w) }, { now: min(1), tylkoPraca: true })
  expect(await db.invoiceAttempt.count({ where: { orderId: id, state: 'ISSUED' } })).toBe(1)
  return { id, atrapa: w }
}

const przyjmij = (productId: string, ile: number) => db.stock.updateMany({ where: { productId }, data: { physical: { increment: ile }, wfirmaCount: { increment: ile } } })

describe('„Wyszedł komplet” po fakturze: zestaw, stan dzielony, pobranie, faktura BL', () => {
  it('zestaw: przycisk tylko przy pierwszym składniku i dopiero, gdy na stanie są wszystkie składniki; akcja zamyka całą pozycję', async () => {
    const a = await product(db, 'SKLADNIK-A-T', 0, { wfirmaGoodId: '9311' })
    const b = await product(db, 'SKLADNIK-B-T', 0, { wfirmaGoodId: '9312' })
    const luz = await product(db, 'LUZEM-T', 5, { wfirmaGoodId: '9313' })
    const z = await bundle(db, 'ZESTAW-AB-T', [{ id: a, qty: 1 }, { id: b, qty: 2 }])
    await offer(db, 'WOO_SD', 'OZS', z)
    await offer(db, 'WOO_SD', 'OLZ', luz)
    const { id } = await spakowaneZFaktura([{ offerExternalId: 'OZS', qty: 1, unitPriceGross: 50 }, { offerExternalId: 'OLZ', qty: 1, unitPriceGross: 10 }], 60)
    const linia = await db.orderLine.findFirstOrThrow({ where: { orderId: id, productId: z } })
    let g = await grupy()
    expect(g[0]!.wiersze.map((w) => w.productId).sort()).toEqual([a, b].sort())
    // jest tylko składnik A: wiersz A ma stan, ale rdzeń chce obu składników, więc przycisku nie ma
    await przyjmij(a, 1)
    g = await grupy()
    expect(g[0]!.komplet.size).toBe(0)
    await expect(wyszedlKomplet(db, { orderLineId: linia.id, userId: UZYTKOWNIK }, min(5))).rejects.toThrow(/nie ma tego towaru na stanie/)
    // B tylko 1 z 2: dalej bez przycisku
    await przyjmij(b, 1)
    expect((await grupy())[0]!.komplet.size).toBe(0)
    await przyjmij(b, 1)
    g = await grupy()
    expect(g[0]!.komplet.size).toBe(1)
    expect(g[0]!.wiersze.find((w) => g[0]!.komplet.has(w.id))!.orderLineId).toBe(linia.id)
    const w = await wyszedlKomplet(db, { orderLineId: linia.id, userId: UZYTKOWNIK }, min(6))
    // zestaw: składniki i ilości, bez kwoty (policz ręcznie)
    expect([...w.poFakturze!.doFaktury].sort((x, y) => (x.sku < y.sku ? -1 : 1))).toEqual([
      { sku: 'SKLADNIK-A-T', qty: 1, kwotaGr: null },
      { sku: 'SKLADNIK-B-T', qty: 2, kwotaGr: null },
    ])
    expect(await db.shortage.count({ where: { orderId: id, state: 'REFUND_PENDING' } })).toBe(0)
    const ruchy = await db.pendingMovement.findMany({ where: { orderId: id, type: 'ISSUED_WITHOUT_DOCUMENT' }, select: { productId: true, delta: true } })
    expect(new Map(ruchy.map((m) => [m.productId, m.delta]))).toEqual(new Map([[a, -1], [b, -2]]))
    expect(await db.stock.findFirstOrThrow({ where: { productId: b } })).toMatchObject({ physical: 0 })
    await expectInvariants(db)
  })

  it('dwie pozycje tego samego towaru, stanu na jedną: przycisk tylko przy pierwszej', async () => {
    const p = await product(db, 'TOWAR-DWA-T', 0, { wfirmaGoodId: '9321' })
    const luz = await product(db, 'LUZEM-2-T', 5, { wfirmaGoodId: '9322' })
    await offer(db, 'WOO_SD', 'OP1', p)
    await offer(db, 'WOO_SD', 'OP2', p)
    await offer(db, 'WOO_SD', 'OL2', luz)
    const { id } = await spakowaneZFaktura(
      [
        { offerExternalId: 'OP1', qty: 2, unitPriceGross: 10 },
        { offerExternalId: 'OP2', qty: 2, unitPriceGross: 10 },
        { offerExternalId: 'OL2', qty: 1, unitPriceGross: 10 },
      ],
      50,
    )
    await przyjmij(p, 3)
    const g = await grupy()
    const linie = [...new Set(g[0]!.wiersze.filter((w) => w.productId === p).map((w) => w.orderLineId))]
    expect(linie).toHaveLength(2)
    expect(g[0]!.komplet.size).toBe(1)
    const zPrzyciskiem = g[0]!.wiersze.find((w) => g[0]!.komplet.has(w.id))!.orderLineId
    expect(zPrzyciskiem).toBe(linie[0])
    await wyszedlKomplet(db, { orderLineId: zPrzyciskiem, userId: UZYTKOWNIK }, min(5))
    // została 1 szt. na 2 brakujące: druga pozycja bez przycisku, rdzeń też odmawia
    expect((await grupy())[0]!.komplet.size).toBe(0)
    await expect(wyszedlKomplet(db, { orderLineId: linie[1]!, userId: UZYTKOWNIK }, min(6))).rejects.toThrow(/nie ma tego towaru na stanie/)
    expect(await db.shortage.count({ where: { orderId: id, state: 'REFUND_PENDING', productId: p } })).toBe(1)
    await expectInvariants(db)
  })

  it('pobranie pomniejszone o brak (bez etykiety): alert „dofakturuj” podaje kwotę', async () => {
    const p = await product(db, 'POBRANIE-T', 0, { wfirmaGoodId: '9331' })
    const luz = await product(db, 'LUZEM-3-T', 5, { wfirmaGoodId: '9332' })
    await offer(db, 'WOO_SD', 'OPB', p)
    await offer(db, 'WOO_SD', 'OL3', luz)
    const { id } = await spakowaneZFaktura([{ offerExternalId: 'OPB', qty: 1, unitPriceGross: 42.3 }, { offerExternalId: 'OL3', qty: 1, unitPriceGross: 10 }], 52.3, { paymentState: 'COD', paymentMethod: 'Pobranie' })
    expect(await db.shortage.count({ where: { orderId: id, state: 'COD_REDUCED' } })).toBe(1)
    await przyjmij(p, 1)
    const linia = await db.orderLine.findFirstOrThrow({ where: { orderId: id, productId: p } })
    const w = await wyszedlKomplet(db, { orderLineId: linia.id, userId: UZYTKOWNIK }, min(5))
    expect(w.poFakturze!.doFaktury).toEqual([{ sku: 'POBRANIE-T', qty: 1, kwotaGr: 4230 }])
    expect((await db.alert.findFirstOrThrow({ where: { kind: 'FAKTURA_DO_KOREKTY', ref: id } })).message).toMatch(/POBRANIE-T × 1 \(42,30 zł brutto\)/)
    expect(await db.shortage.count({ where: { orderId: id, state: 'COD_REDUCED' } })).toBe(0)
    await expectInvariants(db)
  })

  it('rozliczenie faktury BL / WZ z wFirmy na tym zamówieniu nie przejmuje ruchu „komplet po fakturze”', async () => {
    const { id, zestaw, liniaZestawu } = await zamowienieZFaktura()
    await przyjmij(zestaw, 1)
    await wyszedlKomplet(db, { orderLineId: liniaZestawu.id, userId: UZYTKOWNIK }, min(5))
    const przed = await db.stock.findFirstOrThrow({ where: { productId: zestaw } })
    // bramka cienia WZ i odczytu faktur BL (liczba ruchów „wydane bez dokumentu” do przejęcia) nie widzi tego ruchu,
    // więc rozliczenia nie uruchamia
    const bezDokumentu = { orderId: id, type: 'ISSUED_WITHOUT_DOCUMENT' as const, state: 'MANUAL' as const }
    expect(await db.pendingMovement.count({ where: bezDokumentu })).toBe(1)
    expect(await db.pendingMovement.count({ where: { ...bezDokumentu, ...BEZ_KOMPLETU_PO_FAKTURZE } })).toBe(0)
    // a gdyby rozliczenie i tak poszło (WZ biura związany z zamówieniem po opisie), ruch zostaje przy biurze
    await applyBlInvoice(db, id, 'WZ-TEST-1', { [zestaw]: 1 }, { now: min(8) })
    const ruch = await db.pendingMovement.findFirstOrThrow({ where: { orderId: id, productId: zestaw } })
    expect(ruch).toMatchObject({ type: 'ISSUED_WITHOUT_DOCUMENT', state: 'MANUAL', wfirmaDocId: null })
    // „Dokument wystawiony” z karty (wysłane bez faktury) też go nie zamyka: ten ruch zamyka „Poprawione w wFirmie”
    await expect(potwierdzDokumentWystawiony(db, id, { actorId: UZYTKOWNIK, now: min(9) })).rejects.toThrow(/nie ma pozycji „wydane bez dokumentu”/)
    expect((await db.pendingMovement.findUniqueOrThrow({ where: { id: ruch.id } })).state).toBe('MANUAL')
    expect(await db.stock.findFirstOrThrow({ where: { productId: zestaw } })).toMatchObject({ physical: przed.physical, reserved: przed.reserved })
    await expectInvariants(db)
  })

  it('dwa zamówienia z brakiem tego samego towaru, stanu na jedno: przycisk tylko przy pierwszym na liście', async () => {
    const p = await product(db, 'TOWAR-WSPOLNY-T', 0, { wfirmaGoodId: '9341' })
    const luz = await product(db, 'LUZEM-4-T', 10, { wfirmaGoodId: '9342' })
    await offer(db, 'WOO_SD', 'OWS', p)
    await offer(db, 'WOO_SD', 'OL4', luz)
    const linie = [
      { offerExternalId: 'OWS', qty: 2, unitPriceGross: 10 },
      { offerExternalId: 'OL4', qty: 1, unitPriceGross: 10 },
    ]
    await spakowaneZFaktura(linie, 30)
    await spakowaneZFaktura(linie, 30)
    await przyjmij(p, 3)
    const g = await grupy()
    expect(g).toHaveLength(2)
    expect(g.map((x) => x.komplet.size)).toEqual([1, 0])
  })
})

