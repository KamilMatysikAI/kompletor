// Raport sprzedaży liczy to, co realnie wyszło: braki po spakowaniu (zwrot pieniędzy przy przedpłacie, mniejsze
// pobranie) odejmują się od sztuk i wartości towaru tą samą regułą co faktura paczki (`BRAKI_POZA_DOKUMENTEM`,
// lib/dokumenty/pozycje.ts). Cały tor jak w produkcji: przyjęcie → kompletacja → pakowanie z brakiem → raport.
//  - odwzorowanie zamówienia z produkcji: 647,83 zł z wysyłką 24,60 zł, trzy pozycje bez towaru (3 + 4 + 4 szt. po
//    8,56 zł = 94,16 zł) → towar w raporcie 529,07 zł zamiast 623,23 zł, sztuki bez brakujących; wartość zamówień
//    brutto zostaje kwotą z kanału (jak pulpit);
//  - „Zwrócone” (REFUNDED) i pobranie (COD_REDUCED): ten sam wynik;
//  - zestaw: zdjęty tylko w całości (min po składnikach, w dół), brak części składników go nie zdejmuje;
//  - braki rozwiązane („Wyszedł komplet”) albo przed spakowaniem nie zmieniają raportu;
//  - popyt (podpowiedzi zatowarowania) liczy zamówione ilości.
// Dane wyłącznie testowe (zmyślone produkty, ceny i osoby).
import { afterAll, beforeEach, describe, expect, it } from 'vitest'
import { porownanieSprzedazy, raportSprzedazy, zapytanieSprzedazy } from '@/lib/api/raporty-sprzedaz'
import { markRefunded } from '@/lib/rdzen/brakuje'
import { finishPicking, startPicking } from '@/lib/rdzen/przejscia'
import { packOrder } from '@/lib/rdzen/rozchod'
import { ingestOrder } from '@/lib/rdzen/zamowienia'
import { testDb, truncateAll } from './db'
import { bundle, order, product, seedBase, T0 } from './rdzen-fixtures'

const db = testDb()
afterAll(() => db.$disconnect())

const NOW = new Date('2026-11-27T12:00:00Z')
const raport = () => raportSprzedazy(db, zapytanieSprzedazy({ od: '2026-10-01', do: '2026-10-31', grupuj: 'miesiac', porownaj: 'brak' }, NOW), NOW)
const popyt = () => porownanieSprzedazy(db, { od: '2026-10-01', do: '2026-10-31', grupuj: 'miesiac', konto: null, produktow: 50, porownanie: null, popyt: true }, NOW)
const sztukiProduktow = (r: Awaited<ReturnType<typeof raport>>) => Object.fromEntries(r.produkty.map((p) => [p.sku, p.ilosc]))

async function spakuj(id: string) {
  await startPicking(db, id, { now: T0 })
  await finishPicking(db, id, { now: T0 })
  await packOrder(db, id, { now: T0 })
}

/**
 * Odwzorowanie zamówienia z produkcji (kwoty jak w zamówieniu, towary zmyślone): trzy pozycje po 8,56 zł bez stanu,
 * zestaw ×3 (dwa składniki) i dwa inne towary w paczce.
 */
async function odwzorowanie(over: Parameters<typeof order>[1] = {}) {
  const lizA = await product(db, 'LIZ-A', 0)
  const lizB = await product(db, 'LIZ-B', 0)
  const lizC = await product(db, 'LIZ-C', 0)
  const skl1 = await product(db, 'SKL-1', 10, { priceGross: 20 })
  const skl2 = await product(db, 'SKL-2', 10, { priceGross: 15 })
  const zestaw = await bundle(db, 'ZEST-S', [
    { id: skl1, qty: 1 },
    { id: skl2, qty: 2 },
  ])
  const herbX = await product(db, 'HERB-X', 5)
  const herbY = await product(db, 'HERB-Y', 10)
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
  await spakuj(id)
  return { id, skl1, skl2 }
}

const W_PACZCE = { 'ZEST-S': 3, 'HERB-X': 1, 'HERB-Y': 5 }

beforeEach(async () => {
  await truncateAll(db)
  await seedBase(db)
})

describe('raport sprzedaży bez braków po spakowaniu', () => {
  it('odwzorowanie zamówienia z produkcji: towar 529,07 zł zamiast 623,23 zł, bez trzech brakujących pozycji', async () => {
    const { id } = await odwzorowanie()
    expect(await db.shortage.count({ where: { orderId: id, state: 'REFUND_PENDING' } })).toBe(3)
    const r = await raport()
    expect(r.razem.produktyBrutto).toBe(529.07)
    expect(r.razem.sztuk).toBe(9)
    expect(r.razem.zamowien).toBe(1)
    // wartość zamówień brutto = kwota z kanału z wysyłką (jak pulpit), tak jak przy zwrotach
    expect(r.razem.wartoscBrutto).toBe(647.83)
    expect(sztukiProduktow(r)).toEqual(W_PACZCE)
    // popyt (podpowiedzi zatowarowania): zamówione ilości, braki się nie odejmują
    const p = await popyt()
    expect(p.razem.produktyBrutto).toBe(623.23)
    expect(p.razem.sztuk).toBe(20)
    expect(sztukiProduktow(p)).toEqual({ ...W_PACZCE, 'LIZ-A': 3, 'LIZ-B': 4, 'LIZ-C': 4 })
  })

  it('„Zwrócone” (REFUNDED) liczy się tak samo jak brak do zwrotu', async () => {
    const { id } = await odwzorowanie()
    for (const s of await db.shortage.findMany({ where: { orderId: id } })) expect(await markRefunded(db, s.id, { now: T0 })).toBe(true)
    expect(await db.shortage.count({ where: { orderId: id, state: 'REFUNDED' } })).toBe(3)
    const r = await raport()
    expect(r.razem.produktyBrutto).toBe(529.07)
    expect(sztukiProduktow(r)).toEqual(W_PACZCE)
  })

  it('pobranie (COD_REDUCED): ten sam towar w raporcie', async () => {
    const { id } = await odwzorowanie({ paymentState: 'COD', paymentMethod: 'Pobranie' })
    expect(await db.shortage.count({ where: { orderId: id, state: 'COD_REDUCED' } })).toBe(3)
    const r = await raport()
    expect(r.razem.produktyBrutto).toBe(529.07)
    expect(sztukiProduktow(r)).toEqual(W_PACZCE)
  })

  it('brak rozwiązany („Wyszedł komplet”) albo jeszcze przed spakowaniem nie zmienia raportu', async () => {
    const { id } = await odwzorowanie()
    await db.shortage.updateMany({ where: { orderId: id }, data: { state: 'RESOLVED' } })
    expect((await raport()).razem.produktyBrutto).toBe(623.23)
    await db.shortage.updateMany({ where: { orderId: id }, data: { state: 'OPEN' } })
    expect((await raport()).razem.produktyBrutto).toBe(623.23)
  })

  it('zestaw: brak każdego składnika na jeden zestaw zdejmuje jeden zestaw, brak części składników nie zdejmuje', async () => {
    const skl1 = await product(db, 'SKL-1', 2, { priceGross: 20 }) // starczy na 2 z 3 zestawów
    const skl2 = await product(db, 'SKL-2', 10, { priceGross: 15 })
    const zestaw = await bundle(db, 'ZEST-S', [
      { id: skl1, qty: 1 },
      { id: skl2, qty: 2 },
    ])
    const herbX = await product(db, 'HERB-X', 5)
    const r1 = await ingestOrder(db, order([{ productId: zestaw, qty: 3, unitPriceGross: 49.9 }, { productId: herbX, qty: 1, unitPriceGross: 30 }], { totalGross: 194.7, shippingCostGross: 15 }), { now: T0 })
    await spakuj(r1.orderId!)
    expect((await db.shortage.findMany({ where: { orderId: r1.orderId! }, select: { productId: true, qtyBase: true } })).sort((a, b) => a.qtyBase - b.qtyBase)).toEqual([
      { productId: skl1, qtyBase: 1 },
      { productId: skl2, qtyBase: 2 },
    ])
    let r = await raport()
    expect(sztukiProduktow(r)).toEqual({ 'ZEST-S': 2, 'HERB-X': 1 })
    expect(r.razem.produktyBrutto).toBe(2 * 49.9 + 30)

    // ten sam zestaw z brakiem tylko jednego z dwóch składników (np. wpis ręczny): zestaw zostaje w całości
    await db.shortage.deleteMany({ where: { orderId: r1.orderId!, productId: skl2 } })
    r = await raport()
    expect(sztukiProduktow(r)).toEqual({ 'ZEST-S': 3, 'HERB-X': 1 })
    expect(r.razem.produktyBrutto).toBe(3 * 49.9 + 30)

    // brak składnika większy niż na jeden zestaw, ale drugi składnik tylko na jeden: zdjęty jeden (min, w dół)
    const linia = await db.orderLine.findFirstOrThrow({ where: { orderId: r1.orderId!, productId: zestaw } })
    await db.shortage.updateMany({ where: { orderId: r1.orderId!, productId: skl1 }, data: { qtyBase: 3 } })
    await db.shortage.create({ data: { orderId: r1.orderId!, orderLineId: linia.id, productId: skl2, qtyBase: 3, state: 'REFUND_PENDING' } })
    r = await raport()
    expect(sztukiProduktow(r)).toEqual({ 'ZEST-S': 2, 'HERB-X': 1 })
  })
})
