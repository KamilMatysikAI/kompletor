// Pułap zapytań automatów: przebieg reguły czasowej i podgląd na sucho przy kilkuset zamówieniach nie mogą
// pytać bazy o każde zamówienie osobno. Wynik (liczba okazji, wykonań, kroków podglądu) taki jak dotąd. Dane fikcyjne.
import { afterAll, beforeEach, describe, expect, it } from 'vitest'
import { DOMYSLNE_GRUPY_STATUSOW, DOMYSLNE_STATUSY } from '@/lib/panel/statusy'
import { ingestOrder } from '@/lib/rdzen/zamowienia'
import { DEFAULT_WAREHOUSE } from '@/lib/rdzen/stan'
import { DEFAULT_CHANNEL_ADAPTER } from '@/lib/adaptery'
import { zapiszRegule } from '@/lib/automaty/dane'
import { podgladNaSucho, przetworzCzas, regulyWKolejnosci } from '@/lib/automaty/silnik'
import { ORG_A, TEST_ORGS, testDb, truncateAll } from './db'
import { order, product } from './rdzen-fixtures'
import { policzZapytania } from './licznik-zapytan'

const db = testDb()
afterAll(async () => {
  await db.$disconnect()
})
const ENV = { EKRANY_PRACA: '1' }
const USER = 'u-test'
const ORGS = TEST_ORGS.map((o) => (o.id === ORG_A ? { ...o, statuses: [...DOMYSLNE_STATUSY], statusGroups: [...DOMYSLNE_GRUPY_STATUSOW] } : o))
const N = 300

beforeEach(async () => {
  await truncateAll(undefined, ORGS)
  await db.warehouse.create({ data: { id: DEFAULT_WAREHOUSE, name: 'Magazyn', stockSource: 'KOMPLETOR' } })
  await db.channelConfig.create({ data: { channel: 'WOO', channelAccountId: 'sd', name: 'Sklep demo', adapterKey: DEFAULT_CHANNEL_ADAPTER.WOO, statusMode: 'PRACA' } })
})

async function zamowienia(n: number): Promise<string[]> {
  const p = await product(db, 'P-ZBIORCZE', 100_000)
  const ids: string[] = []
  for (let i = 0; i < n; i++) ids.push((await ingestOrder(db, order([{ productId: p, qty: 1 }], { paymentState: 'UNPAID', paymentMethod: 'przelew' }))).orderId!)
  return ids
}

describe('automaty: odczyt zbiorczy faktów zamówień', () => {
  it(`reguła czasowa i podgląd na sucho przy ${N} zamówieniach: liczba zapytań nie rośnie z liczbą zamówień`, async () => {
    const regula = await zapiszRegule(db, { enabled: true, regula: { name: 'Przypomnienie', event: 'W_STATUSIE_DNI', conditions: [{ typ: 'dniWStatusie', dni: 3, robocze: false }, { typ: 'status', wartosci: ['NOWE'] }], actions: [{ typ: 'wyslijEmail', szablon: 'brak-platnosci' }] } }, USER)
    const ids = await zamowienia(N)
    // jutro: żadne zamówienie nie stoi jeszcze 3 dni, nic się nie wykonuje
    const jutro = new Date(Date.now() + 86_400_000)
    const czas = await policzZapytania(() => przetworzCzas(db, { env: ENV, now: jutro }))
    expect(czas.wynik).toMatchObject({ zdarzen: N, wykonan: 0, bledy: [] })
    const r = (await regulyWKolejnosci(db, { id: regula.id }))[0]!
    const za5dni = new Date(Date.now() + 5 * 86_400_000)
    const podglad = await policzZapytania(() => podgladNaSucho(db, r, { env: ENV, now: za5dni }))
    console.log(`[zapytania] automaty: przebieg czasowy ${czas.zapytan}, podgląd na sucho ${podglad.zapytan}`)
    expect(podglad.wynik.zamowien).toBe(N)
    expect(podglad.wynik.kroki).toEqual({ wyslijEmail: N })
    expect(czas.zapytan).toBeLessThan(60)
    expect(podglad.zapytan).toBeLessThan(60)
    // pojutrze + 3 dni: wszystkie pasują, każde wykonane raz (ścieżka wykonania bez zmian)
    const w = await przetworzCzas(db, { env: ENV, now: za5dni })
    expect(w).toMatchObject({ zdarzen: N, wykonan: N, bledy: [] })
    expect(await db.automationRun.count({ where: { orderId: { in: ids } } })).toBe(N)
  })
})
