// „Zwrot różnicy”, gdy „Do zwrotu” powstało z opłacenia przez kanał po dopłacie zapisanej na karcie:
// sklep zgłasza „opłacone” na całą kwotę, a dopłata z karty liczy się drugi raz. Kod nie odróżni tego od prawdziwej
// podwójnej wpłaty, więc karta ostrzega i zwrot przechodzi dopiero z potwierdzeniem. Zwykłe nadpłaty bez zmian.
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { permissionsOf } from '@/lib/auth/uprawnienia'
import { daneKarty } from '@/lib/karta/dane'
import { oznaczOplacone, zapiszPlatnosc } from '@/lib/karta/platnosci'
import { removeOrderLine } from '@/lib/rdzen/edycja'
import { ingestOrder } from '@/lib/rdzen/zamowienia'
import { testDb, truncateAll } from './db'
import { order, product, seedBase, T0 } from './rdzen-fixtures'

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
const platnosc = async (id: string) => (await daneKarty(db, id, { userId: 'u-test', uprawnienia: BIURO }, { env: ENV }))!.platnosc
const zwrot = (id: string, kwota: string, potwierdzenie?: string) => zapiszPlatnosc(db, { ...w(id), rodzaj: 'ZWROT', kwota, metoda: 'przelew', potwierdzenie }, ENV)

beforeEach(async () => {
  await truncateAll(db)
  await seedBase(db)
  await db.channelConfig.updateMany({ where: { channel: 'WOO', channelAccountId: 'sd' }, data: { statusMode: 'PRACA' } })
})

describe('zwrot różnicy po opłaceniu przez kanał', () => {
  it('dopłata na pełną kwotę z karty, potem sklep zgłasza opłacone: „Do zwrotu” z ostrzeżeniem, zwrot tylko z potwierdzeniem', async () => {
    const a = await product(db, 'KZ-NK-1', 10)
    const o = order([{ productId: a, qty: 1 }], { paymentState: 'UNPAID', totalGross: 50 })
    const id = (await ingestOrder(db, o, { now: T0 })).orderId!
    expect(await zapiszPlatnosc(db, { ...w(id), rodzaj: 'DOPLATA', kwota: '50', metoda: 'przelew' }, ENV)).toMatchObject({ blad: null, zmiana: true })
    expect(await platnosc(id)).toMatchObject({ roznicaGr: 0, ostrzezenieNadplatyGr: 0 })
    await ingestOrder(db, { ...o, externalRevision: '2', paymentState: 'PAID' }, { now: T0 })
    expect(await platnosc(id)).toMatchObject({ zaplaconoGr: 10000, roznicaGr: -5000, zwrotMaxGr: 5000, ostrzezenieNadplatyGr: 5000 })
    expect((await zwrot(id, '50')).blad).toMatch(/może być pomyłką/)
    expect((await zwrot(id, '50', 'nie')).blad).toMatch(/może być pomyłką/)
    expect(await db.orderPayment.count({ where: { orderId: id, kind: 'ZWROT' } })).toBe(0)
    expect(await zwrot(id, '50', 'tak')).toMatchObject({ blad: null, zmiana: true })
    expect(await platnosc(id)).toMatchObject({ roznicaGr: 0, zwrotMaxGr: 0, ostrzezenieNadplatyGr: 0 })
  })

  it('opłacone w sklepie, potem zmniejszone: zwykła nadpłata bez ostrzeżenia (regresja)', async () => {
    const a = await product(db, 'KZ-NK-2', 10)
    const id = (await ingestOrder(db, order([{ productId: a, qty: 1 }, { productId: a, qty: 1 }], { totalGross: 20 }), { now: T0 })).orderId!
    const [l1] = await db.orderLine.findMany({ where: { orderId: id }, orderBy: { externalLineId: 'asc' } })
    await removeOrderLine(db, id, l1!.id, ctx)
    expect(await platnosc(id)).toMatchObject({ roznicaGr: -1000, ostrzezenieNadplatyGr: 0 })
    expect(await zwrot(id, '10')).toMatchObject({ blad: null, zmiana: true })
  })

  it('dopłata większa niż brak i „Oznacz jako opłacone” na karcie: prawdziwa nadpłata bez ostrzeżenia', async () => {
    const a = await product(db, 'KZ-NK-3', 10)
    const id = (await ingestOrder(db, order([{ productId: a, qty: 1 }], { paymentState: 'UNPAID', totalGross: 50 }), { now: T0 })).orderId!
    await zapiszPlatnosc(db, { ...w(id), rodzaj: 'DOPLATA', kwota: '60', metoda: 'przelew' }, ENV)
    await oznaczOplacone(db, w(id), ENV)
    expect(await platnosc(id)).toMatchObject({ roznicaGr: -1000, ostrzezenieNadplatyGr: 0 })
    expect(await zwrot(id, '10')).toMatchObject({ blad: null, zmiana: true })
  })

  it('opłacone w sklepie, potem dopłata z karty: dopłata po opłaceniu to nie ten przypadek, bez ostrzeżenia', async () => {
    const a = await product(db, 'KZ-NK-4', 10)
    const id = (await ingestOrder(db, order([{ productId: a, qty: 1 }], { totalGross: 50 }), { now: T0 })).orderId!
    await zapiszPlatnosc(db, { ...w(id), rodzaj: 'DOPLATA', kwota: '5', metoda: 'przelew' }, ENV)
    expect(await platnosc(id)).toMatchObject({ roznicaGr: -500, ostrzezenieNadplatyGr: 0 })
    expect(await zwrot(id, '5')).toMatchObject({ blad: null, zmiana: true })
  })

  // przegląd r1 (WAŻNE 1): potwierdzenie tylko dla części „Do zwrotu” z dopłaty sprzed opłacenia
  const doplata1ZlIOplacenie = async (sku: string) => {
    const a = await product(db, sku, 20)
    const o = order([{ productId: a, qty: 3 }, { productId: a, qty: 2 }], { paymentState: 'UNPAID', totalGross: 100 })
    const id = (await ingestOrder(db, o, { now: T0 })).orderId!
    await zapiszPlatnosc(db, { ...w(id), rodzaj: 'DOPLATA', kwota: '1', metoda: 'przelew' }, ENV)
    await ingestOrder(db, { ...o, externalRevision: '2', paymentState: 'PAID' }, { now: T0 })
    const linie = await db.orderLine.findMany({ where: { orderId: id }, orderBy: { externalLineId: 'asc' } })
    return { id, druga: linie.find((l) => l.qty === 2)! }
  }

  it('1 zł z karty zwrócone z potwierdzeniem, potem zamówienie zmniejszone o 20 zł (przegląd: 40 zł, ta sama sytuacja): zwrot 20 zł bez potwierdzenia', async () => {
    const { id, druga } = await doplata1ZlIOplacenie('KZ-NK-5')
    expect(await platnosc(id)).toMatchObject({ roznicaGr: -100, ostrzezenieNadplatyGr: 100 })
    expect(await zwrot(id, '1', 'tak')).toMatchObject({ blad: null, zmiana: true })
    await removeOrderLine(db, id, druga.id, ctx)
    expect(await platnosc(id)).toMatchObject({ roznicaGr: -2000, zwrotMaxGr: 2000, ostrzezenieNadplatyGr: 0 })
    expect(await zwrot(id, '20')).toMatchObject({ blad: null, zmiana: true })
  })

  it('1 zł z karty i zamówienie zmniejszone o 20 zł (przegląd: 40 zł, ta sama sytuacja) („Do zwrotu” 21 zł): 20 zł bez potwierdzenia, ostatni 1 zł z potwierdzeniem', async () => {
    const { id, druga } = await doplata1ZlIOplacenie('KZ-NK-6')
    await removeOrderLine(db, id, druga.id, ctx)
    expect(await platnosc(id)).toMatchObject({ roznicaGr: -2100, zwrotMaxGr: 2100, ostrzezenieNadplatyGr: 100 })
    const caly = await zwrot(id, '21')
    expect(caly.blad).toMatch(/może być pomyłką/)
    expect(caly.blad).toMatch(/Dotyczy 1,00/)
    expect(await zwrot(id, '20')).toMatchObject({ blad: null, zmiana: true })
    expect(await platnosc(id)).toMatchObject({ roznicaGr: -100, ostrzezenieNadplatyGr: 100 })
    expect((await zwrot(id, '1')).blad).toMatch(/może być pomyłką/)
    expect(await zwrot(id, '1', 'tak')).toMatchObject({ blad: null, zmiana: true })
    expect(await platnosc(id)).toMatchObject({ roznicaGr: 0, ostrzezenieNadplatyGr: 0 })
  })

  it('21 zł naraz z potwierdzeniem: zapis całości, potem bez ostrzeżenia', async () => {
    const { id, druga } = await doplata1ZlIOplacenie('KZ-NK-7')
    await removeOrderLine(db, id, druga.id, ctx)
    expect(await zwrot(id, '21', 'tak')).toMatchObject({ blad: null, zmiana: true })
    expect(await platnosc(id)).toMatchObject({ roznicaGr: 0, zwrotMaxGr: 0, ostrzezenieNadplatyGr: 0 })
  })

  it('anulowane w kanale, dopłata z karty, potem sklep zgłasza opłacone (PLATNOSC_PO_ANULOWANIU): zwrot z potwierdzeniem', async () => {
    const a = await product(db, 'KZ-NK-8', 10)
    const o = order([{ productId: a, qty: 1 }], { paymentState: 'UNPAID', totalGross: 50 })
    const id = (await ingestOrder(db, o, { now: T0 })).orderId!
    await zapiszPlatnosc(db, { ...w(id), rodzaj: 'DOPLATA', kwota: '50', metoda: 'przelew' }, ENV)
    await db.order.update({ where: { id }, data: { status: 'ANULOWANE', cancelReason: 'CANCELLED' } })
    await ingestOrder(db, { ...o, externalRevision: '2', paymentState: 'PAID' }, { now: T0 })
    expect(await db.orderEvent.count({ where: { orderId: id, kind: 'PLATNOSC_PO_ANULOWANIU' } })).toBe(1)
    expect(await platnosc(id)).toMatchObject({ roznicaGr: -5000, ostrzezenieNadplatyGr: 5000 })
    expect((await zwrot(id, '50')).blad).toMatch(/może być pomyłką/)
    expect(await zwrot(id, '50', 'tak')).toMatchObject({ blad: null, zmiana: true })
  })
})
