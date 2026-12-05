// Faktury Kompletora (poza KSeF) w dwóch firmach z tą samą serią numeracji: niezależne liczniki, PDF cudzego dokumentu
// = 404, lista, CSV dla księgowej, dokumenty do maila i znacznik „Do korekty” bez cudzych wierszy (RLS). Dane fikcyjne,
// bez sieci.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PrismaClient } from '@prisma/client'
import type { OrderRecipient } from '@/lib/adaptery/kontrakt'
import { fakturyKsefZamowien } from '@/lib/dokumenty/faktury-do-maila'
import { eksportFakturCsv } from '@/lib/dokumenty/eksport-csv'
import { listaFaktur } from '@/lib/dokumenty/lista'
import { pdfDokumentuKsef } from '@/lib/dokumenty/pdf-ksef'
import { rekordZOdbiorcy } from '@/lib/klienci/rekord'
import { zapiszRekordKlienta } from '@/lib/klienci/zapis'
import { fakturyDoKorekty } from '@/lib/ksef/do-korekty'
import { wyslijFaktureKsef, type ZaleznosciWysylki } from '@/lib/ksef/wysylka'
import { ingestOrder } from '@/lib/rdzen/zamowienia'
import { ORG_A, ORG_B, crossOrgLeaks, testDb, testSystemDb, truncateAll } from './db'
import { order, product, seedBase } from './rdzen-fixtures'

vi.mock('server-only', () => ({}))

const a = testDb()
const b = testDb({ organizationId: ORG_B })
const sys = testSystemDb()
afterAll(async () => {
  await a.$disconnect()
  await b.$disconnect()
})

const T = new Date('2026-11-09T09:00:00.000Z')
const ENV = { DANE_KLIENTA_ZAPIS: '1', CUSTOMER_DATA_KEYS: `1:${'1'.repeat(64)}`, CUSTOMER_LOOKUP_KEY: 'a'.repeat(64) }
const odbiorca = (imie: string): OrderRecipient => ({
  dostawa: { imieNazwisko: imie, firma: null, ulica: 'ul. Fikcyjna', numerDomu: '9', numerLokalu: null, kodPocztowy: '60-001', miasto: 'Poznań', kraj: 'PL', telefon: '+48500000001', email: 'nabywca@example.test' },
  punktOdbioru: null,
  faktura: null,
  problemy: [],
})
const USTAWIENIA = {
  faktury: { program: 'ksef', fakturyWlaczone: true, fakturyWlaczoneOd: '2026-11-01T00:00:00.000Z', wystawiajPrzy: 'SPAKOWANE' },
  ksef: { sprzedawca: { nip: '1111111111', nazwa: 'Sprzedawca Testowy sp. z o.o.', adres: { linia1: 'ul. Testowa 1', linia2: '00-001 Warszawa' } }, seriaKod: 'FV', seriaWzor: '%N/%M/%Y', seriaReset: 'MIESIAC', srodowisko: 'TEST' },
}

beforeAll(() => {
  vi.stubEnv('CUSTOMER_DATA_KEYS', ENV.CUSTOMER_DATA_KEYS)
  vi.stubEnv('CUSTOMER_LOOKUP_KEY', ENV.CUSTOMER_LOOKUP_KEY)
})

beforeEach(async () => {
  await truncateAll()
  for (const [db, org] of [
    [a, ORG_A],
    [b, ORG_B],
  ] as const) {
    await seedBase(db)
    await db.warehouse.updateMany({ data: { stockSource: 'KOMPLETOR', wfirmaWarehouseId: null } })
    await db.channelConfig.updateMany({ where: { channel: 'WOO', channelAccountId: 'sd' }, data: { statusMode: 'PRACA' } })
    await sys.organization.update({ where: { id: org }, data: { settings: USTAWIENIA } })
  }
})

const deps: ZaleznosciWysylki = {
  secrets: { env: {}, envFallback: false },
  env: {},
  fetch: async () => {
    throw new Error('sieć zabroniona')
  },
  now: T,
}

async function wystawiona(db: PrismaClient, imie: string): Promise<{ orderId: string; draftId: string; numer: string }> {
  const pid = await product(db, `PK-${Math.random().toString(36).slice(2, 8)}`, 50)
  const { orderId } = await ingestOrder(db, order([{ productId: pid, qty: 1, unitPriceGross: 10 }], { totalGross: 10, createdAtChannel: T, wantInvoiceNip: false, paymentState: 'PAID' }), { now: T })
  await zapiszRekordKlienta(db, orderId!, rekordZOdbiorcy(odbiorca(imie)), { source: 'RECZNE', fetchedAt: T, env: ENV })
  const w = await wyslijFaktureKsef(db, orderId!, deps)
  expect(w).toMatchObject({ wynik: 'wystawiona' })
  const d = await db.ksefInvoiceDraft.findFirstOrThrow({ where: { orderId: orderId!, returnId: '' } })
  return { orderId: orderId!, draftId: d.id, numer: d.numer! }
}

describe('faktury poza KSeF w dwóch firmach (RLS)', () => {
  it('ta sama seria: niezależne liczniki, cudzy PDF = 404, lista, CSV, dokumenty do maila i „Do korekty” bez cudzych wierszy', async () => {
    const fa = await wystawiona(a, 'Jan Testowy')
    const fb = await wystawiona(b, 'Ewa Próbna')
    // każda firma liczy swoją serię od 1
    expect(fa.numer).toBe('1/11/2026')
    expect(fb.numer).toBe('1/11/2026')
    const fa2 = await wystawiona(a, 'Jan Testowy')
    expect(fa2.numer).toBe('2/11/2026')
    expect((await b.invoiceNumberSeries.findMany()).map((s) => s.lastNo)).toEqual([1])

    // PDF po identyfikatorze cudzego dokumentu: 404, bez wpisu w dzienniku
    await expect(pdfDokumentuKsef(b, fa.draftId, { actorId: 'u-b' })).rejects.toMatchObject({ status: 404 })
    await expect(pdfDokumentuKsef(a, fb.draftId, { actorId: 'u-a' })).rejects.toMatchObject({ status: 404 })
    expect((await pdfDokumentuKsef(b, fb.draftId, { actorId: 'u-b' })).numer).toBe('1/11/2026')

    // lista i CSV: tylko własne dokumenty
    const listaB = await listaFaktur(b, { zakladka: 'faktury', rok: 2026, miesiac: 11 })
    expect(listaB.razem).toBe(1)
    expect(listaB.wiersze.map((w) => w.nasz)).toEqual([fb.draftId])
    expect((await listaFaktur(a, { zakladka: 'faktury', rok: 2026, miesiac: 11 })).razem).toBe(2)
    const csvB = await eksportFakturCsv(b, { zakladka: 'faktury', rok: 2026, miesiac: 11 }, { actorId: 'u-b' })
    expect(csvB.dokumenty).toBe(1)
    expect(csvB.csv).toContain('Ewa Próbna')
    expect(csvB.csv).not.toContain('Jan Testowy')

    // dokumenty do maila i „Do korekty” po cudzych identyfikatorach: nic
    expect(await fakturyKsefZamowien(b, [fa.orderId, fa2.orderId])).toEqual([])
    expect((await fakturyKsefZamowien(b, [fb.orderId])).map((x) => x.docId)).toEqual([fb.draftId])
    await a.order.update({ where: { id: fa.orderId }, data: { status: 'ANULOWANE' } })
    expect(await fakturyDoKorekty(b)).toEqual([])
    expect(await fakturyDoKorekty(b, { ids: [fa.draftId] })).toEqual([])
    expect((await fakturyDoKorekty(a)).map((x) => x.id)).toEqual([fa.draftId])

    // zamrożona treść jest związana z firmą i dokumentem (AAD): wiersz B nie ma treści A
    const wiersze = await sys.ksefInvoiceDraft.findMany({ select: { organizationId: true, trescCiphertext: true } })
    expect(wiersze.filter((x) => x.trescCiphertext).length).toBe(3)
    expect(Object.values(await crossOrgLeaks(sys)).every((n) => n === 0)).toBe(true)
  })
})
