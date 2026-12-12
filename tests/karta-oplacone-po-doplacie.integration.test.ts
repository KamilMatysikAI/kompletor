// „Oznacz jako opłacone” po dopłacie zapisanej na karcie: pełna wpłata to kwota zamówienia razem z wcześniejszymi
// wpisami, więc karta nie pokazuje fałszywego „Do zwrotu”, zwrot różnicy nie przechodzi, a faktura bierze tę samą kwotę.
// Prawdziwa nadpłata (zmniejszone zamówienie, dopłata większa niż brak) dalej daje „Do zwrotu”.
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { permissionsOf } from '@/lib/auth/uprawnienia'
import { daneKarty } from '@/lib/karta/dane'
import { oznaczOplacone, zapiszPlatnosc } from '@/lib/karta/platnosci'
import { splitOrder, removeOrderLine } from '@/lib/rdzen/edycja'
import { flagsOf } from '@/lib/rdzen/rezerwacja'
import { ingestOrder, markPaid } from '@/lib/rdzen/zamowienia'
import { zaplaconoDoFaktury } from '@/lib/dokumenty/platnosci'
import { testDb, truncateAll } from './db'
import { expectInvariants, order, product, seedBase, T0 } from './rdzen-fixtures'

vi.mock('server-only', () => ({}))

const db = testDb()
afterAll(async () => {
  await db.$disconnect()
})

const ENV = { EKRANY_PRACA: '1' }
const BIURO = permissionsOf({ role: 'BIURO', permissions: [], deniedPermissions: [] })
const WLASCICIEL = permissionsOf({ role: 'WLASCICIEL', permissions: [], deniedPermissions: [] })
const ctx = { actorId: 'user:u-test', now: T0 }
const w = (orderId: string) => ({ orderId, userId: 'u-test', uprawnienia: WLASCICIEL })

async function praca(): Promise<void> {
  await db.channelConfig.updateMany({ where: { channel: 'WOO', channelAccountId: 'sd' }, data: { statusMode: 'PRACA' } })
}
const platnosc = async (id: string) => (await daneKarty(db, id, { userId: 'u-test', uprawnienia: BIURO }, { env: ENV }))!.platnosc
const doFaktury = async (id: string) => zaplaconoDoFaktury(await db.order.findUniqueOrThrow({ where: { id } }), await db.orderPayment.findMany({ where: { orderId: id } }))

beforeEach(async () => {
  await truncateAll(db)
  await seedBase(db)
  await praca()
})

async function nieoplacone(kwota: number): Promise<string> {
  const a = await product(db, `KZ-OP-${Math.random().toString(36).slice(2, 7)}`, 10)
  return (await ingestOrder(db, order([{ productId: a, qty: 1 }], { paymentState: 'UNPAID', totalGross: kwota }), { now: T0 })).orderId!
}

describe('oznacz jako opłacone po dopłacie z karty', () => {
  it('zamówienie 50 zł, dopłata 30 zł, potem „Oznacz jako opłacone”: zapłacono 50, bez „Do zwrotu”, zwrot odrzucony', async () => {
    const id = await nieoplacone(50)
    expect(await zapiszPlatnosc(db, { ...w(id), rodzaj: 'DOPLATA', kwota: '30', metoda: 'przelew' }, ENV)).toMatchObject({ blad: null, zmiana: true })
    expect(await platnosc(id)).toMatchObject({ zamowienieGr: 5000, zaplaconoGr: 3000, roznicaGr: 2000 })
    expect(await oznaczOplacone(db, w(id), ENV)).toMatchObject({ blad: null, zmiana: true })
    expect(await platnosc(id)).toMatchObject({ zamowienieGr: 5000, zaplaconoGr: 5000, roznicaGr: 0 })
    expect((await zapiszPlatnosc(db, { ...w(id), rodzaj: 'ZWROT', kwota: '30', metoda: 'przelew' }, ENV)).blad).toMatch(/większa niż różnica/)
    expect((await zapiszPlatnosc(db, { ...w(id), rodzaj: 'ZWROT', kwota: '0,01', metoda: 'przelew' }, ENV)).blad).toMatch(/większa niż różnica/)
    expect(await db.orderPayment.count({ where: { orderId: id, kind: 'ZWROT' } })).toBe(0) // nic do eksportu przelewów
    expect(await doFaktury(id)).toBe(5000)
    expect(flagsOf(await db.order.findUniqueOrThrow({ where: { id } })).kwotaZaplacona).toBe('20.00')
    await expectInvariants(db)
  })

  it('to samo przez „opłacone” z listy (rdzeń markPaid) i po dopłacie z późniejszym zwrotem częściowym', async () => {
    const id = await nieoplacone(50)
    await zapiszPlatnosc(db, { ...w(id), rodzaj: 'DOPLATA', kwota: '30', metoda: 'przelew' }, ENV)
    await markPaid(db, id, 'PAID', ctx)
    expect(await platnosc(id)).toMatchObject({ zaplaconoGr: 5000, roznicaGr: 0 })
    expect(await doFaktury(id)).toBe(5000)
  })

  it('dopłata większa niż brak: nadwyżka zostaje „Do zwrotu” i da się ją zwrócić, nie więcej', async () => {
    const id = await nieoplacone(50)
    await zapiszPlatnosc(db, { ...w(id), rodzaj: 'DOPLATA', kwota: '60', metoda: 'przelew' }, ENV)
    expect(await platnosc(id)).toMatchObject({ zaplaconoGr: 6000, roznicaGr: -1000 })
    await oznaczOplacone(db, w(id), ENV)
    expect(await platnosc(id)).toMatchObject({ zaplaconoGr: 6000, roznicaGr: -1000 })
    expect(flagsOf(await db.order.findUniqueOrThrow({ where: { id } })).kwotaZaplacona).toBe('0.00')
    expect((await zapiszPlatnosc(db, { ...w(id), rodzaj: 'ZWROT', kwota: '10,01', metoda: 'przelew' }, ENV)).blad).toMatch(/większa niż różnica/)
    expect(await zapiszPlatnosc(db, { ...w(id), rodzaj: 'ZWROT', kwota: '10', metoda: 'przelew' }, ENV)).toMatchObject({ blad: null, zmiana: true })
    expect(await platnosc(id)).toMatchObject({ zaplaconoGr: 5000, roznicaGr: 0 })
    expect(await doFaktury(id)).toBe(5000)
  })

  it('bez wpisów na karcie „Oznacz jako opłacone” nie zapisuje kwoty: faktura w całości jak dotąd', async () => {
    const id = await nieoplacone(50)
    await oznaczOplacone(db, w(id), ENV)
    expect(flagsOf(await db.order.findUniqueOrThrow({ where: { id } })).kwotaZaplacona).toBeUndefined()
    expect(await platnosc(id)).toMatchObject({ zaplaconoGr: 5000, roznicaGr: 0 })
    expect(await doFaktury(id)).toBe('CALOSC')
  })

  it('opłacone po dopłacie, potem zmniejszone o pozycję: prawdziwa nadpłata „Do zwrotu”', async () => {
    const a = await product(db, 'KZ-OP-Z1', 10)
    const id = (await ingestOrder(db, order([{ productId: a, qty: 1 }, { productId: a, qty: 1 }], { paymentState: 'UNPAID', totalGross: 20 }), { now: T0 })).orderId!
    await zapiszPlatnosc(db, { ...w(id), rodzaj: 'DOPLATA', kwota: '5', metoda: 'przelew' }, ENV)
    await oznaczOplacone(db, w(id), ENV)
    expect(await platnosc(id)).toMatchObject({ zamowienieGr: 2000, zaplaconoGr: 2000, roznicaGr: 0 })
    const [l1] = await db.orderLine.findMany({ where: { orderId: id }, orderBy: { externalLineId: 'asc' } })
    await removeOrderLine(db, id, l1!.id, ctx)
    expect(await platnosc(id)).toMatchObject({ zamowienieGr: 1000, zaplaconoGr: 2000, roznicaGr: -1000 })
    expect(await zapiszPlatnosc(db, { ...w(id), rodzaj: 'ZWROT', kwota: '10', metoda: 'przelew' }, ENV)).toMatchObject({ blad: null, zmiana: true })
    expect(await doFaktury(id)).toBe(1000)
  })

  it('opłacone w sklepie, potem zmniejszone: „Do zwrotu” bez zmian (regresja)', async () => {
    const a = await product(db, 'KZ-OP-Z2', 10)
    const id = (await ingestOrder(db, order([{ productId: a, qty: 1 }, { productId: a, qty: 1 }], { totalGross: 20 }), { now: T0 })).orderId!
    const [l1] = await db.orderLine.findMany({ where: { orderId: id }, orderBy: { externalLineId: 'asc' } })
    await removeOrderLine(db, id, l1!.id, ctx)
    expect(await platnosc(id)).toMatchObject({ zamowienieGr: 1000, zaplaconoGr: 2000, roznicaGr: -1000 })
  })

  it('podział na paczki po „Oznacz jako opłacone” z dopłatą: zamówienie główne rozliczone, druga paczka w całości na fakturze', async () => {
    const a = await product(db, 'KZ-OP-P1', 10)
    const b = await product(db, 'KZ-OP-P2', 10)
    const id = (await ingestOrder(db, order([{ productId: a, qty: 1 }, { productId: b, qty: 1 }], { paymentState: 'UNPAID', totalGross: 20 }), { now: T0 })).orderId!
    await zapiszPlatnosc(db, { ...w(id), rodzaj: 'DOPLATA', kwota: '15', metoda: 'przelew' }, ENV)
    await oznaczOplacone(db, w(id), ENV)
    const la = (await db.orderLine.findFirstOrThrow({ where: { orderId: id, externalLineId: 'L1' } })).id
    const { childOrderId } = await splitOrder(db, id, { [la]: 1 }, ctx)
    expect(await platnosc(id)).toMatchObject({ zaplaconoGr: 2000, roznicaGr: 0 })
    expect(await doFaktury(id)).toBe(2000)
    expect(await doFaktury(childOrderId)).toBe('CALOSC')
    await expectInvariants(db)
  })
})
