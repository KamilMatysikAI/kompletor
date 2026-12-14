// „Wymaga działania” bez nieopłaconych, które czekają na wpłatę (prowadzi je automat). Dane wyłącznie testowe.
//  - nieopłacone w terminie płatności: poza „Wymaga działania” (lista, licznik menu), w widoku „Nieopłacone z rezerwacją”;
//  - niedopłata, termin minął bez anulowania, brak terminu: w „Wymaga działania” z powodem w wierszu;
//  - automat po terminie anuluje nieopłacone, więc samo wyjście zamówienia z widoku robi `runReservationExpiry`.
import { afterAll, beforeEach, describe, expect, it } from 'vitest'
import { viewWhere } from '@/lib/panel/dane'
import { powodNieoplaconego, warunekNieoplaconychCzekajacych } from '@/lib/panel/nieoplacone-wymaga'
import { licznikiPanelu } from '@/lib/panel/zamowienia-lista'
import { granicaOstrzezenia } from '@/lib/panel/nieoplacone-wymaga'
import { savePolicy } from '@/lib/rdzen/polityka'
import { ingestOrder, runReservationExpiry } from '@/lib/rdzen/zamowienia'
import { testDb, truncateAll } from './db'
import { order, product, seedBase } from './rdzen-fixtures'

const a = testDb()

beforeEach(async () => {
  await truncateAll()
  await seedBase(a)
})
afterAll(async () => {
  await a.$disconnect()
})

const GODZINA = 60 * 60_000

describe('nieopłacone w „Wymaga działania”', () => {
  it('czekające na wpłatę poza widokiem; niedopłata, termin minięty i brak terminu w widoku z powodem', async () => {
    const now = new Date()
    const p = await product(a, 'SKU-A421', 100)
    const zam = async (over: Parameters<typeof order>[1]) => (await ingestOrder(a, order([{ productId: p, qty: 1 }], { createdAtChannel: now, ...over }))).orderId!
    const oplacone = await zam({})
    const czeka = await zam({ paymentState: 'UNPAID', paymentMethod: 'przelew' })
    const niedoplata = await zam({ paymentState: 'PARTIAL', paymentMethod: 'przelew' })
    const poTerminie = await zam({ paymentState: 'UNPAID', paymentMethod: 'przelew' })
    const tuzPoTerminie = await zam({ paymentState: 'UNPAID', paymentMethod: 'przelew' })
    const bezTerminu = await zam({ paymentState: 'UNPAID', paymentMethod: 'przelew' })
    // automat nie zamknął (np. faktura w drodze): termin minął 2 h temu, a zamówienie dalej „Nowe”
    await a.order.update({ where: { id: poTerminie }, data: { reservationDeadline: new Date(now.getTime() - 2 * GODZINA) } })
    // termin minął 10 min temu: automat (co 5 min) ma jeszcze czas, człowiek nic nie robi
    await a.order.update({ where: { id: tuzPoTerminie }, data: { reservationDeadline: new Date(now.getTime() - 10 * 60_000) } })
    await a.order.update({ where: { id: bezTerminu }, data: { reservationDeadline: null } })
    // termin daleko za progiem ostrzeżenia (niezależnie od dnia tygodnia, w którym idzie test)
    await a.order.update({ where: { id: czeka }, data: { reservationDeadline: new Date(now.getTime() + 10 * 24 * GODZINA) } })

    const wszystkie = await a.order.findMany({ select: { id: true, status: true, paymentState: true, reservationDeadline: true } })
    expect(wszystkie.find((o) => o.id === czeka)).toMatchObject({ status: 'NOWE', paymentState: 'UNPAID' })
    expect(wszystkie.find((o) => o.id === oplacone)?.status).toBe('DO_REALIZACJI')

    const wymaga = (await a.order.findMany({ where: viewWhere('wymaga', now), select: { id: true } })).map((o) => o.id).sort()
    expect(wymaga).toEqual([niedoplata, poTerminie, bezTerminu].sort())
    // licznik menu („Zamówienia” i „Wymaga działania”) = ten sam warunek z progiem ostrzeżenia z zasad rezerwacji:
    // przy progu 0 jak wyżej, przy domyślnym 1 dniu roboczym dochodzi `tuzPoTerminie` (automat anuluje je za chwilę)
    await savePolicy(a, { unpaidWarningBusinessDays: 0 }, 'test')
    expect((await licznikiPanelu(a)).grupy.wymaga).toBe(3)
    await savePolicy(a, { unpaidWarningBusinessDays: 1 }, 'test')
    expect((await licznikiPanelu(a)).grupy.wymaga).toBe(4)
    expect((await a.order.findMany({ where: viewWhere('wymaga', now, granicaOstrzezenia(now, 1)), select: { id: true } })).map((o) => o.id).sort()).toEqual([niedoplata, poTerminie, tuzPoTerminie, bezTerminu].sort())
    // każdy wiersz z „Wymaga działania” ma powód, czekające go nie mają (ten sam warunek w kodzie listy)
    for (const o of wszystkie) expect(!!powodNieoplaconego(o, now)).toBe(wymaga.includes(o.id))

    // nieopłacone dalej łatwo znaleźć: widok „Nieopłacone z rezerwacją” (kafel pulpitu) ma wszystkie pięć
    expect(await a.order.count({ where: viewWhere('nieoplacone', now) })).toBe(5)
    // podpowiedź nad „Wymaga działania” liczy te, które prowadzi automat
    expect((await a.order.findMany({ where: warunekNieoplaconychCzekajacych(now), select: { id: true } })).map((o) => o.id).sort()).toEqual([czeka, tuzPoTerminie].sort())
  })

  it('automat po terminie anuluje nieopłacone, więc wychodzi ono z „Wymaga działania” i z widoku nieopłaconych', async () => {
    const now = new Date()
    const p = await product(a, 'SKU-A421-B', 100)
    const id = (await ingestOrder(a, order([{ productId: p, qty: 2 }], { createdAtChannel: now, paymentState: 'UNPAID', paymentMethod: 'przelew' }))).orderId!
    await a.order.update({ where: { id }, data: { reservationDeadline: new Date(now.getTime() - 2 * GODZINA) } })
    expect(await a.order.count({ where: viewWhere('wymaga', now) })).toBe(1)

    const st = await runReservationExpiry(a, { now })
    expect(st.released).toBe(1)
    expect(await a.order.findUniqueOrThrow({ where: { id }, select: { status: true, cancelReason: true } })).toEqual({ status: 'ANULOWANE', cancelReason: 'EXPIRED_UNPAID' })
    expect(await a.order.count({ where: viewWhere('wymaga', now) })).toBe(0)
    expect(await a.order.count({ where: viewWhere('nieoplacone', now) })).toBe(0)
  })
})
