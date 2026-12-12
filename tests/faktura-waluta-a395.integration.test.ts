// Blokada obcych walut w KSeF i odczyt zachowanych ustawień dokumentów.
import type { Order } from '@prisma/client'
import { afterAll, beforeEach, describe, expect, it } from 'vitest'
import { defaultRegistry } from '@/lib/adaptery/domyslne'
import { dokumentyZFormularza, programyDoWyboru, zapiszUstawieniaDokumentow } from '@/lib/dokumenty/zapis'
import { finishPicking, startPicking } from '@/lib/rdzen/przejscia'
import { packOrder } from '@/lib/rdzen/rozchod'
import { blokadaFakturyWaluta, powodFakturyRecznej } from '@/lib/rdzen/waluta'
import { ingestOrder } from '@/lib/rdzen/zamowienia'
import { ORG_A, testDb, testSystemDb, truncateAll } from './db'
import { ACC, order, product, seedBase, T0 } from './rdzen-fixtures'

const db = testDb()
const sys = testSystemDb()
afterAll(() => db.$disconnect())

const min = (m: number) => new Date(T0.getTime() + m * 60_000)

/**
 * Ustawienia firmy jak po zapisie ekranu. `od` = chwila włączenia „Faktury w walucie zamówienia” (domyślnie T0, przed
 * każdym spakowaniem w teście: zdarzenia statusu dostają zegar rzeczywisty, późniejszy niż T0).
 */
async function ustawFirme(walutaZamowienia: boolean | undefined, od: Date = T0): Promise<void> {
  await sys.organization.update({
    where: { id: ORG_A },
    data: {
      settings: {
        faktury: {
          kodyVat: { '23': 222, '8': 223, '5': 224, '0': 234 },
          program: 'wfirma',
          fakturyWlaczone: true,
          fakturyWlaczoneOd: T0.toISOString(),
          ...(walutaZamowienia === undefined ? {} : { walutaZamowienia }),
          ...(walutaZamowienia ? { walutaZamowieniaOd: od.toISOString() } : {}),
        },
      } as never,
    },
  })
}

/** Kopia zamówienia z kanału z walutą (tak, jak zostawia ją odczyt kanału). */
async function kopiaKanalu(o: Pick<Order, 'id' | 'channel' | 'channelAccountId' | 'externalId'>, currency: string): Promise<void> {
  // waluta zamówienia to kolumna `Order.currency` (odczyt kanału zapisuje ją przy przyjęciu); kopia ma tę samą
  await db.order.update({ where: { id: o.id }, data: { currency } })
  await db.channelOrderSnapshot.create({
    data: { channel: o.channel, channelAccountId: o.channelAccountId, externalId: o.externalId, revision: '1', channelStatus: 'READY_FOR_PROCESSING', lifecycle: 'OPEN', paymentState: 'PAID', totalGross: 957, currency, lineCount: 1, warnings: [], createdAtChannel: T0, firstSeenAt: T0, lastSeenAt: T0, orderId: o.id },
  })
}

/** Zamówienie Allegro: 2 × 400 + wysyłka 157 = 957 w walucie zamówienia; opcjonalnie spakowane. */
async function zamowienie(sku: string, waluta: string | null, opts: { spakuj?: boolean; goodId?: string } = { spakuj: true }): Promise<Order> {
  const tea = await product(db, sku, 5, { wfirmaGoodId: opts.goodId ?? '7101' })
  const r = await ingestOrder(db, order([{ productId: tea, qty: 2, unitPriceGross: 400 }], { channel: 'ALLEGRO', totalGross: 957 }), { now: T0 })
  const o = await db.order.findUniqueOrThrow({ where: { id: r.orderId! } })
  if (waluta) await kopiaKanalu(o, waluta)
  if (opts.spakuj) {
    await startPicking(db, o.id, { now: T0 })
    await finishPicking(db, o.id, { now: T0 })
    await packOrder(db, o.id, { now: T0 })
  }
  return o
}


beforeEach(async () => {
  await truncateAll(db)
  await seedBase(db)
  await db.channelConfig.updateMany({ where: ACC.ALLEGRO, data: { statusMode: 'PRACA' } })
})

describe('KSeF nadal odrzuca obcą walutę', () => {
  it('KSeF (bezpiecznik bez drogi wFirmy) zostaje zablokowany także przy włączonym wyłączniku', async () => {
    await ustawFirme(true)
    const o = await zamowienie('A395-KSEF', 'CZK', { spakuj: false })
    expect(await blokadaFakturyWaluta(db, o)).toEqual({ waluta: 'CZK', powod: powodFakturyRecznej('CZK') })
    expect(await blokadaFakturyWaluta(db, o, { wfirma: true })).toBeNull()
  })
})

describe('zgodność zapisanej konfiguracji z archiwum', () => {
  it('zapis ekranu: chwila włączenia przy przejściu z wyłączonego na włączony, bez przesunięcia przy kolejnym zapisie, znika po wyłączeniu', async () => {
    const programy = programyDoWyboru(defaultRegistry().list())
    const form = (pola: Record<string, string>) => {
      const f = new FormData()
      for (const [k, v] of Object.entries({ program: 'wfirma', wystawiajPrzy: 'SPAKOWANE', rodzaj: 'faktura', wysylkaStawka: '23', fakturyWlaczonePole: 'tak', fakturyWlaczone: 'tak', walutaZamowieniaPole: 'tak', ...pola })) f.set(k, v)
      return dokumentyZFormularza(f)
    }
    const faktury = async () => ((await sys.organization.findUniqueOrThrow({ where: { id: ORG_A } })).settings as { faktury: Record<string, unknown> }).faktury
    await zapiszUstawieniaDokumentow(db, form({}), 'u1', programy, { now: min(1) })
    expect(await faktury()).not.toHaveProperty('walutaZamowieniaOd')
    await zapiszUstawieniaDokumentow(db, form({ walutaZamowienia: 'tak' }), 'u1', programy, { now: min(2) })
    expect(await faktury()).toMatchObject({ walutaZamowienia: true, walutaZamowieniaOd: min(2).toISOString() })
    await zapiszUstawieniaDokumentow(db, form({ walutaZamowienia: 'tak' }), 'u1', programy, { now: min(5) })
    expect((await faktury())['walutaZamowieniaOd']).toBe(min(2).toISOString())
    await zapiszUstawieniaDokumentow(db, form({}), 'u1', programy, { now: min(6) })
    expect(await faktury()).toMatchObject({ walutaZamowienia: false })
    expect(await faktury()).not.toHaveProperty('walutaZamowieniaOd')
    await zapiszUstawieniaDokumentow(db, form({ walutaZamowienia: 'tak' }), 'u1', programy, { now: min(7) })
    expect((await faktury())['walutaZamowieniaOd']).toBe(min(7).toISOString())
  })
})
