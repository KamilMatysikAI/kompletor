// lista zamówień: wyszukiwanie po kwocie i filtr „Kwota od – do” przez klienta firmy (RLS). Dane wyłącznie testowe.
//  1. „201,62”, „201.62”, „201,62 zł” = dokładna kwota; „201” = 201,00–201,99; zamówienia innej firmy o tej kwocie niewidoczne;
//  2. liczba będąca fragmentem numeru zamówienia dalej znajduje to zamówienie (kwota to dodatkowy warunek OR);
//  3. filtr kwoty z adresu: zakres włącznie, od > do zamienione, razem z sortowaniem, stronami i akcją na wszystkich.
import { afterAll, beforeEach, describe, expect, it } from 'vitest'
import { filtryZ, idPasujacych, stronaListy } from '@/lib/panel/zamowienia-lista'
import { ingestOrder } from '@/lib/rdzen/zamowienia'
import { ORG_B, testDb, testSystemDb, truncateAll } from './db'
import { order, product, seedBase } from './rdzen-fixtures'

const a = testDb()
const b = testDb({ organizationId: ORG_B })
const sys = testSystemDb()

beforeEach(async () => {
  await truncateAll()
  await seedBase(a)
  await seedBase(b)
})
afterAll(async () => {
  await a.$disconnect()
  await b.$disconnect()
  await sys.$disconnect()
})

async function zamowienie(db: typeof a, pid: string, externalId: string, kwota: string): Promise<string> {
  const id = (await ingestOrder(db, order([{ productId: pid, qty: 1 }], { externalId }))).orderId!
  // kwota ustawiona wprost (test listy, nie rdzenia)
  await sys.order.update({ where: { id }, data: { totalGross: kwota } })
  return id
}

const SORT = { klucz: 'kwota', kierunek: 'rosnaco' } as const
const lista = (db: typeof a, sp: Record<string, string>, o: { pomin?: number; ile?: number } = {}) => stronaListy(db, filtryZ({ widok: 'wszystkie', ...sp }), { sort: SORT, pomin: o.pomin ?? 0, ile: o.ile ?? 50 })

describe('kwota na liście zamówień', () => {
  it('wyszukiwarka: kwota z groszami, bez groszy, fragment numeru i izolacja firm', async () => {
    const p = await product(a, 'TOWAR-A', 100)
    const pb = await product(b, 'TOWAR-B', 100)
    const dokladna = await zamowienie(a, p, 'K-1001', '201.62')
    const zlotowka = await zamowienie(a, p, 'K-1002', '201.05')
    const inna = await zamowienie(a, p, 'K-1003', '202.00')
    const numer201 = await zamowienie(a, p, 'K-2015', '15.00') // „201” w numerze, inna kwota
    await zamowienie(b, pb, 'B-1001', '201.62') // ta sama kwota w innej firmie

    for (const q of ['201,62', '201.62', '201,62 zł', ' 201,62zł ']) {
      const r = await lista(a, { q })
      expect(r.wiersze.map((w) => w.id), q).toEqual([dokladna])
    }
    // bez groszy: cały złoty + zamówienie z „201” w numerze; 202,00 poza
    const r201 = await lista(a, { q: '201' })
    expect(new Set(r201.wiersze.map((w) => w.id))).toEqual(new Set([dokladna, zlotowka, numer201]))
    expect(r201.wiersze.map((w) => w.id)).not.toContain(inna)
    // fragment numeru, który nie jest kwotą żadnego zamówienia, dalej znajduje numer
    expect((await lista(a, { q: '2015' })).wiersze.map((w) => w.id)).toEqual([numer201])
    // druga firma widzi tylko swoje zamówienie o tej kwocie
    const rb = await lista(b, { q: '201,62' })
    expect(rb.wiersze.map((w) => w.externalId)).toEqual(['B-1001'])
  })

  it('filtr „Kwota od – do”: włącznie, od > do zamienione, sortowanie, strony i akcja na wszystkich', async () => {
    const p = await product(a, 'KAWA-A', 100)
    const pb = await product(b, 'KAWA-B', 100)
    const ids: Record<string, string> = {}
    for (const k of ['10.00', '99.99', '100.00', '150.50', '200.00', '200.01']) ids[k] = await zamowienie(a, p, `F-${k}`, k)
    await zamowienie(b, pb, 'FB-150', '150.00')

    const r = await lista(a, { kwota_od: '100', kwota_do: '200,00' })
    expect(r.razem).toBe(3)
    expect(r.wiersze.map((w) => w.totalGross)).toEqual([100, 150.5, 200])
    const odwrotnie = await lista(a, { kwota_od: '200 zł', kwota_do: '100' })
    expect(odwrotnie.wiersze.map((w) => w.id)).toEqual(r.wiersze.map((w) => w.id))
    // sama dolna granica, druga strona
    const od = await lista(a, { kwota_od: '99,99' }, { pomin: 2, ile: 2 })
    expect(od.razem).toBe(5)
    expect(od.wiersze.map((w) => w.totalGross)).toEqual([150.5, 200])
    // śmieci w adresie = bez filtra
    expect((await lista(a, { kwota_od: 'abc', kwota_do: '-5' })).razem).toBe(6)
    // akcja „na wszystkich stronach” liczy ten sam zbiór
    const wsz = await idPasujacych(a, filtryZ({ widok: 'wszystkie', kwota_od: '100', kwota_do: '200' }), 100)
    expect(new Set(wsz.ids)).toEqual(new Set([ids['100.00'], ids['150.50'], ids['200.00']]))
    // filtr razem z wyszukiwaniem po kwocie
    expect((await lista(a, { q: '150', kwota_od: '150', kwota_do: '160' })).wiersze.map((w) => w.id)).toEqual([ids['150.50']])
  })
})
