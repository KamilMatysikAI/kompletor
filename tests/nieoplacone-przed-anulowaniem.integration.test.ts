// nieopłacone, które automat wkrótce anuluje — lista dla biura i jedno powiadomienie dziennie rano.
// Dane wyłącznie testowe (SKU i numery zmyślone).
//  - lista: NOWE + UNPAID z terminem anulowania w progu z zasad rezerwacji (dni robocze); bez niedopłat, opłaconych,
//    terminów za progiem i nieudanej płatności online ze zwolnionym towarem (pkt 4);
//  - próg 0 w zasadach wyłącza listę i powiadomienie;
//  - powiadomienie: dzień roboczy od 8:00, tylko gdy lista niepusta, jeden alert na dzień (bez powtórek), następnego
//    dnia nowy, a poprzedni zamknięty; pusta lista zamyka otwarty alert.
import type { Prisma } from '@prisma/client'
import { afterAll, beforeEach, describe, expect, it } from 'vitest'
import { viewWhere } from '@/lib/panel/dane'
import { granicaOstrzezenia, nieoplaconePrzedAnulowaniem, warunekNieoplaconychCzekajacych, warunekNieoplaconychDoDecyzji } from '@/lib/panel/nieoplacone-wymaga'
import { KIND_NIEOPLACONE_PRZED_ANULOWANIEM, ostrzezNieoplaconePrzedAnulowaniem } from '@/lib/panel/ostrzezenie-nieoplacone'
import { getPolicy, savePolicy } from '@/lib/rdzen/polityka'
import { ingestOrder } from '@/lib/rdzen/zamowienia'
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

// środa 25.11.2026 9:00 czasu polskiego (dzień roboczy, po 8:00)
const SRODA_RANO = new Date('2026-11-25T08:00:00Z')
const H = 3_600_000

async function zestaw(now: Date) {
  const p = await product(a, 'SKU-A535', 100)
  const zam = async (over: Parameters<typeof order>[1], termin: Date | null, inne: { stockReleasedAt?: Date } = {}) => {
    const id = (await ingestOrder(a, order([{ productId: p, qty: 1 }], { createdAtChannel: new Date(now.getTime() - 4 * 24 * H), ...over }))).orderId!
    await a.order.update({ where: { id }, data: { reservationDeadline: termin, ...inne } })
    return id
  }
  const jutro = await zam({ externalId: 'A535-1', paymentState: 'UNPAID', paymentMethod: 'przelew', totalGross: 123.45 }, new Date(now.getTime() + 20 * H))
  const zaChwile = await zam({ externalId: 'A535-2', paymentState: 'UNPAID', paymentMethod: 'przelew' }, new Date(now.getTime() + 2 * H))
  const zaTydzien = await zam({ externalId: 'A535-3', paymentState: 'UNPAID', paymentMethod: 'przelew' }, new Date(now.getTime() + 7 * 24 * H))
  const niedoplata = await zam({ externalId: 'A535-4', paymentState: 'PARTIAL', paymentMethod: 'przelew' }, new Date(now.getTime() + 2 * H))
  const onlineZwolnione = await zam({ externalId: 'A535-5', paymentState: 'UNPAID', paymentMethod: 'BLIK' }, new Date(now.getTime() + 3 * H), { stockReleasedAt: new Date(now.getTime() - 24 * H) })
  const oplacone = await zam({ externalId: 'A535-6', paymentState: 'PAID' }, null)
  return { jutro, zaChwile, zaTydzien, niedoplata, onlineZwolnione, oplacone }
}

describe('nieopłacone, anulują się w ciągu progu', () => {
  it('domyślny próg 1 dzień roboczy: lista od najbliższego terminu, bez wykluczonych; spójna z „Wymaga działania”', async () => {
    const z = await zestaw(SRODA_RANO)
    expect((await getPolicy(a)).unpaidWarningBusinessDays).toBe(1)

    const lista = await nieoplaconePrzedAnulowaniem(a, SRODA_RANO, 1)
    expect(lista.map((r) => r.id)).toEqual([z.zaChwile, z.jutro])
    expect(lista[1]).toMatchObject({ numer: 'A535-1', kwota: '123.45', waluta: 'PLN', sposobPlatnosci: 'przelew' })

    // z granicą: „do decyzji” = dotychczasowe + lista; „czekające” = dopełnienie wśród nieopłaconych w terminie
    const granica = granicaOstrzezenia(SRODA_RANO, 1)
    const ids = async (where: Prisma.OrderWhereInput) =>
      (await a.order.findMany({ where, select: { id: true } })).map((o) => o.id).sort()
    expect(await ids(warunekNieoplaconychDoDecyzji(SRODA_RANO, granica))).toEqual([z.jutro, z.zaChwile, z.niedoplata].sort())
    expect(await ids(warunekNieoplaconychCzekajacych(SRODA_RANO, granica))).toEqual([z.zaTydzien, z.onlineZwolnione].sort())
    // bez granicy (widok przed zmianą): niedopłata jak dotąd, reszta czeka na automat
    expect(await ids(viewWhere('wymaga', SRODA_RANO))).toEqual([z.niedoplata])

    // próg 2 dni robocze: dalej bez terminu za tydzień
    expect((await nieoplaconePrzedAnulowaniem(a, SRODA_RANO, 2)).map((r) => r.id)).toEqual([z.zaChwile, z.jutro])
    // próg 0 = wyłączone
    expect(await nieoplaconePrzedAnulowaniem(a, SRODA_RANO, 0)).toEqual([])
  })

  it('powiadomienie: jedno na dzień, bez powtórek; następnego dnia nowe, poprzednie zamknięte', async () => {
    const z = await zestaw(SRODA_RANO)
    // przed 8:00 i w weekend nic
    expect(await ostrzezNieoplaconePrzedAnulowaniem(a, new Date('2026-11-25T06:30:00Z'))).toEqual({ wynik: 'poza_oknem' })
    expect(await ostrzezNieoplaconePrzedAnulowaniem(a, new Date('2026-11-28T09:00:00Z'))).toEqual({ wynik: 'poza_oknem' })
    expect(await a.alert.count()).toBe(0)

    expect(await ostrzezNieoplaconePrzedAnulowaniem(a, SRODA_RANO)).toEqual({ wynik: 'nowy', zamowien: 2, zamkniete: 0 })
    // przebieg co 5 min tego samego dnia: bez drugiej wiadomości
    expect(await ostrzezNieoplaconePrzedAnulowaniem(a, new Date(SRODA_RANO.getTime() + 5 * 60_000))).toMatchObject({ wynik: 'juz_byl' })
    expect(await ostrzezNieoplaconePrzedAnulowaniem(a, new Date(SRODA_RANO.getTime() + 6 * H))).toMatchObject({ wynik: 'juz_byl' })
    const al = await a.alert.findMany({ where: { kind: KIND_NIEOPLACONE_PRZED_ANULOWANIEM } })
    expect(al).toHaveLength(1)
    expect(al[0]).toMatchObject({ ref: 'A535-2, A535-1', dedupeKey: `${KIND_NIEOPLACONE_PRZED_ANULOWANIEM}:2026-11-25`, closedAt: null, data: { orderIds: [z.zaChwile, z.jutro] } })

    // czwartek rano: jedno zamówienie dalej w progu (przesunięte na jutro), nowy alert, środowy zamknięty
    await a.order.update({ where: { id: z.jutro }, data: { reservationDeadline: new Date('2026-11-26T20:00:00Z') } })
    await a.order.update({ where: { id: z.zaChwile }, data: { paymentState: 'PAID', status: 'DO_REALIZACJI' } })
    const czwartek = new Date('2026-11-26T08:00:00Z')
    expect(await ostrzezNieoplaconePrzedAnulowaniem(a, czwartek)).toEqual({ wynik: 'nowy', zamowien: 1, zamkniete: 1 })
    const otwarte = await a.alert.findMany({ where: { kind: KIND_NIEOPLACONE_PRZED_ANULOWANIEM, closedAt: null } })
    expect(otwarte.map((x) => x.ref)).toEqual(['A535-1'])

    // lista pusta (opłacone): otwarty alert się zamyka, nowy nie powstaje
    await a.order.update({ where: { id: z.jutro }, data: { paymentState: 'PAID', status: 'DO_REALIZACJI' } })
    expect(await ostrzezNieoplaconePrzedAnulowaniem(a, new Date(czwartek.getTime() + H))).toEqual({ wynik: 'pusto', zamkniete: 1 })
    expect(await a.alert.count({ where: { kind: KIND_NIEOPLACONE_PRZED_ANULOWANIEM, closedAt: null } })).toBe(0)
  })

  it('próg 0 w zasadach rezerwacji wyłącza powiadomienie i zamyka otwarte', async () => {
    await zestaw(SRODA_RANO)
    expect(await ostrzezNieoplaconePrzedAnulowaniem(a, SRODA_RANO)).toMatchObject({ wynik: 'nowy' })
    await savePolicy(a, { unpaidWarningBusinessDays: 0 }, 'test')
    expect(await ostrzezNieoplaconePrzedAnulowaniem(a, new Date(SRODA_RANO.getTime() + H))).toEqual({ wynik: 'wylaczone' })
    expect(await a.alert.count({ where: { kind: KIND_NIEOPLACONE_PRZED_ANULOWANIEM, closedAt: null } })).toBe(0)
    await expect(savePolicy(a, { unpaidWarningBusinessDays: -1 }, 'test')).rejects.toThrow(/unpaidWarningBusinessDays/)
  })
})
