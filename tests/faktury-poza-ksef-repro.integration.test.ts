// Faktury poza KSeF: testy odtwarzające uwagi z przeglądu (stary szkic poza KSeF wobec NIP-u i przełącznika, treść
// wystawionej faktury, automat po 500 zamówieniach z fakturą, podział zamówienia po fakturze) oraz poprawki: twardy
// bezpiecznik wystawienia, retencja zamrożonej treści, znacznik „Do korekty”, mail „Faktura” przy „po opłaceniu”.
// Każdy test opisuje stan oczekiwany. Dane fikcyjne, NIP testowy, bez sieci.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs'
import type { OrderRecipient } from '@/lib/adaptery/kontrakt'
import { eksportFakturCsv } from '@/lib/dokumenty/eksport-csv'
import { pdfDokumentuKsef } from '@/lib/dokumenty/pdf-ksef'
import { parseUstawieniaDokumentow } from '@/lib/dokumenty/ustawienia'
import { rekordZOdbiorcy } from '@/lib/klienci/rekord'
import { zapiszRekordKlienta } from '@/lib/klienci/zapis'
import { prepareKsefForOrder } from '@/lib/ksef/szkice'
import { kandydaciKsef, wyslijDoKsef, wyslijFaktureKsef, wystawPozaKsef, type ZaleznosciWysylki } from '@/lib/ksef/wysylka'
import { alertyFakturDoKorekty, fakturyDoKorekty } from '@/lib/ksef/do-korekty'
import { usunDaneKlientow } from '@/lib/klienci/retencja'
import { listaFaktur } from '@/lib/dokumenty/lista'
import { planujAkcje } from '@/lib/akcje/silnik'
import { splitOrder } from '@/lib/rdzen/edycja'
import { packOrder } from '@/lib/rdzen/rozchod'
import { ingestOrder } from '@/lib/rdzen/zamowienia'
import { ORG_A, testDb, testSystemDb, truncateAll } from './db'
import { order, product, seedBase } from './rdzen-fixtures'

vi.mock('server-only', () => ({}))

const db = testDb()
const sys = testSystemDb()
afterAll(async () => {
  await db.$disconnect()
})

const T = new Date('2026-11-09T09:00:00.000Z')
const ENV = { DANE_KLIENTA_ZAPIS: '1', CUSTOMER_DATA_KEYS: `1:${'1'.repeat(64)}`, CUSTOMER_LOOKUP_KEY: 'a'.repeat(64) }
const DOSTAWA = { imieNazwisko: 'Jan Testowy', firma: null, ulica: 'ul. Fikcyjna', numerDomu: '9', numerLokalu: '2', kodPocztowy: '60-001', miasto: 'Poznań', kraj: 'PL', telefon: '+48500000001', email: 'jan@example.test' }
const PRYWATNY: OrderRecipient = { dostawa: DOSTAWA, punktOdbioru: null, faktura: null, problemy: [] }
const FIRMA_Z_NIP: OrderRecipient = { dostawa: DOSTAWA, punktOdbioru: null, faktura: { nazwa: 'Firma Testowa sp. z o.o.', nip: '5260250274', ulica: 'ul. Fikcyjna 9', kodPocztowy: '60-001', miasto: 'Poznań', kraj: 'PL' }, problemy: [] }
const USTAWIENIA = {
  faktury: { program: 'ksef', fakturyWlaczone: true, fakturyWlaczoneOd: '2026-11-01T00:00:00.000Z', wystawiajPrzy: 'SPAKOWANE' },
  ksef: {
    sprzedawca: { nip: '1111111111', nazwa: 'Sprzedawca Testowy sp. z o.o.', adres: { linia1: 'ul. Testowa 1', linia2: '00-001 Warszawa' } },
    seriaKod: 'FV',
    seriaWzor: '%N/%M/%Y',
    seriaReset: 'MIESIAC',
    seriaKorektKod: 'KOR',
    seriaKorektWzor: '%N/%M/%Y/K',
    seriaKorektReset: 'MIESIAC',
    srodowisko: 'TEST',
  },
}

beforeAll(() => {
  vi.stubEnv('CUSTOMER_DATA_KEYS', ENV.CUSTOMER_DATA_KEYS)
  vi.stubEnv('CUSTOMER_LOOKUP_KEY', ENV.CUSTOMER_LOOKUP_KEY)
})

async function ustaw(over: { faktury?: Record<string, unknown>; ksef?: Record<string, unknown> } = {}) {
  await sys.organization.update({ where: { id: ORG_A }, data: { settings: { faktury: { ...USTAWIENIA.faktury, ...over.faktury }, ksef: { ...USTAWIENIA.ksef, ...over.ksef } } } })
}

beforeEach(async () => {
  await truncateAll(db)
  await seedBase(db)
  await db.warehouse.updateMany({ data: { stockSource: 'KOMPLETOR', wfirmaWarehouseId: null } })
  await db.channelConfig.updateMany({ where: { channel: 'WOO', channelAccountId: 'sd' }, data: { statusMode: 'PRACA' } })
  await ustaw()
})

const bezSieci = vi.fn(async () => {
  throw new Error('sieć zabroniona')
})
const deps = (over: Partial<ZaleznosciWysylki> = {}): ZaleznosciWysylki => ({ secrets: { env: {}, envFallback: false }, env: {}, fetch: bezSieci, now: T, ...over })

async function zamowienie(o: { odbiorca?: OrderRecipient; pid?: string } = {}): Promise<string> {
  const pid = o.pid ?? (await product(db, `PK-${Math.random().toString(36).slice(2, 8)}`, 50))
  const { orderId } = await ingestOrder(db, order([{ productId: pid, qty: 2, unitPriceGross: 10 }], { totalGross: 32, createdAtChannel: T, wantInvoiceNip: false, paymentState: 'PAID' }), { now: T })
  await zapiszRekordKlienta(db, orderId!, rekordZOdbiorcy(o.odbiorca ?? PRYWATNY), { source: 'RECZNE', fetchedAt: T, env: ENV })
  return orderId!
}

async function tekstPdf(pdf: Uint8Array): Promise<string> {
  const d = await getDocument({ data: new Uint8Array(pdf), useSystemFonts: false }).promise
  let t = ''
  for (let i = 1; i <= d.numPages; i++) t += (await (await d.getPage(i)).getTextContent()).items.map((x) => ('str' in x ? x.str : '')).join(' ')
  return t
}

describe('faktury poza KSeF: uwagi z przeglądu', () => {
  it('W1a: szkic „poza KSeF”, potem NIP w danych do faktury, potem przycisk „Wystaw fakturę” — faktura z NIP-em nie może wyjść poza KSeF', async () => {
    const id = await zamowienie()
    const p = await prepareKsefForOrder(db, id, { now: T })
    expect(p).toMatchObject({ wynik: 'przygotowana', status: 'POZA_KSEF' })
    // biuro dopisuje dane firmy z NIP-em (klient poprosił o fakturę na firmę), szkicu nikt nie przygotował ponownie
    // jak edycja danych na karcie: ręczny zapis nadpisuje ręczny (`nadpiszReczne`), bez tego zapis kończy się BEZ_ZMIAN_RECZNE
    expect(await zapiszRekordKlienta(db, id, rekordZOdbiorcy(FIRMA_Z_NIP), { source: 'RECZNE', fetchedAt: T, env: ENV, nadpiszReczne: true })).toBe('ZAPISANO')
    const d = await db.ksefInvoiceDraft.findFirstOrThrow({ where: { orderId: id, returnId: '' } })
    // ta sama droga co przycisk „Wystaw fakturę” na karcie i na liście: ponowDokument('k:<id>') → wyslijDoKsef
    const w = await wyslijDoKsef(db, d.id, deps())
    const po = await db.ksefInvoiceDraft.findFirstOrThrow({ where: { id: d.id } })
    // oczekiwane: dokument NIE zostaje wystawiony poza KSeF (odmowa albo skierowanie do KSeF)
    expect({ wynik: w.wynik, status: po.status }).not.toEqual({ wynik: 'wystawiona', status: 'WYSTAWIONA_POZA_KSEF' })
  })

  it('W1b: szkic „poza KSeF”, potem firma włącza „osoby prywatne też do KSeF”, potem „Wystaw fakturę” — nie poza KSeF', async () => {
    const id = await zamowienie()
    await prepareKsefForOrder(db, id, { now: T })
    await ustaw({ ksef: { konsumenciDoKsef: true } })
    const d = await db.ksefInvoiceDraft.findFirstOrThrow({ where: { orderId: id, returnId: '' } })
    const w = await wyslijDoKsef(db, d.id, deps())
    const po = await db.ksefInvoiceDraft.findFirstOrThrow({ where: { id: d.id } })
    expect({ wynik: w.wynik, status: po.status }).not.toEqual({ wynik: 'wystawiona', status: 'WYSTAWIONA_POZA_KSEF' })
  })

  it('W2: brak z rozliczeniem po wystawieniu (moment „po opłaceniu”) nie może zmienić treści wystawionej faktury', async () => {
    const id = await zamowienie()
    expect(await wyslijFaktureKsef(db, id, deps())).toMatchObject({ wynik: 'wystawiona' })
    const d = await db.ksefInvoiceDraft.findFirstOrThrow({ where: { orderId: id, returnId: '' } })
    const przed = await tekstPdf((await pdfDokumentuKsef(db, d.id, { actorId: 'u-test' })).bytes)
    expect(przed).toContain('32,00')
    // przy pakowaniu jednej sztuki nie ma: brak rozliczony zwrotem pieniędzy (stan z listy BRAKI_POZA_DOKUMENTEM)
    const l = await db.orderLine.findFirstOrThrow({ where: { orderId: id } })
    await db.shortage.create({ data: { orderId: id, orderLineId: l.id, productId: l.productId!, qtyBase: 1, state: 'REFUNDED' } })
    const po = await tekstPdf((await pdfDokumentuKsef(db, d.id, { actorId: 'u-test' })).bytes)
    // oczekiwane: PDF wystawionej faktury ma te same pozycje i kwotę co w chwili wystawienia
    expect(po).toContain('32,00')
    expect(po).not.toContain('22,00')
    const csv = (await eksportFakturCsv(db, { zakladka: 'faktury', rok: 2026, miesiac: 11 }, { actorId: 'u-test' })).csv
    expect(csv).toContain('32,00')
  })

  it('W3: automat bierze nowe zamówienie także wtedy, gdy 500 starszych ma już fakturę', async () => {
    await ustaw({ faktury: { wystawiajPrzy: 'OPLACONE' } })
    const pid = await product(db, 'PK-seria', 5000)
    const stare: string[] = []
    for (let i = 0; i < 500; i++) {
      const { orderId } = await ingestOrder(db, order([{ productId: pid, qty: 1, unitPriceGross: 10 }], { totalGross: 10, createdAtChannel: T, paymentState: 'PAID' }), { now: T })
      stare.push(orderId!)
    }
    const paczki = new Map((await db.order.findMany({ where: { id: { in: stare } }, select: { id: true, packageNo: true } })).map((o) => [o.id, o.packageNo]))
    await db.ksefInvoiceDraft.createMany({
      data: stare.map((orderId, i) => ({ id: `repro${String(i).padStart(4, '0')}`, orderId, packageNo: paczki.get(orderId)!, status: 'WYSTAWIONA_POZA_KSEF', numer: `${i + 1}/R/2026`, wersjaSchemy: 'FA(3)', bruttoGr: 1000, nettoGr: 813, dataWystawienia: '2026-11-09' })),
    })
    const nowe = await zamowienie({ pid })
    const u = parseUstawieniaDokumentow((await sys.organization.findUniqueOrThrow({ where: { id: ORG_A } })).settings)
    const k = await kandydaciKsef(db, u, 20, 'u-test')
    expect(k.map((x) => x.id)).toContain(nowe)
  }, 600_000)

  it('W4: podział zamówienia po fakturze wystawionej przy opłaceniu nie daje drugiej faktury na ten sam towar', async () => {
    await ustaw({ faktury: { wystawiajPrzy: 'OPLACONE' } })
    const id = await zamowienie()
    expect(await wyslijFaktureKsef(db, id, deps())).toMatchObject({ wynik: 'wystawiona' })
    const l = await db.orderLine.findFirstOrThrow({ where: { orderId: id } })
    // faktura obejmuje całe zamówienie (32,00); biuro dzieli zamówienie na dwie paczki
    let podzial: { childOrderId: string } | { blad: string }
    try {
      podzial = await splitOrder(db, id, { [l.id]: 1 }, { now: T })
    } catch (e) {
      podzial = { blad: e instanceof Error ? e.message : String(e) }
    }
    // oczekiwane: podział odmawia (dokument wystawiony) ALBO paczka dodatkowa nie trafia do automatu faktur
    if ('blad' in podzial) return
    await packOrder(db, podzial.childOrderId, { now: T })
    const u = parseUstawieniaDokumentow((await sys.organization.findUniqueOrThrow({ where: { id: ORG_A } })).settings)
    const k = await kandydaciKsef(db, u, 20, 'u-test')
    expect(k.map((x) => x.id)).not.toContain(podzial.childOrderId)
  })
})

describe('poprawki po przeglądzie: bezpiecznik, blokada podziału, retencja, „Do korekty”, mail przy „po opłaceniu”', () => {
  it('twardy bezpiecznik: szkic „poza KSeF” bez ponownego przygotowania, nabywca z NIP-em = odmowa bez zużycia numeru', async () => {
    const id = await zamowienie()
    await prepareKsefForOrder(db, id, { now: T })
    expect(await zapiszRekordKlienta(db, id, rekordZOdbiorcy(FIRMA_Z_NIP), { source: 'RECZNE', fetchedAt: T, env: ENV, nadpiszReczne: true })).toBe('ZAPISANO')
    const d = await db.ksefInvoiceDraft.findFirstOrThrow({ where: { orderId: id, returnId: '' } })
    // `przygotowany: true` pomija ponowne przygotowanie: zostaje sam bezpiecznik w transakcji
    const w = await wystawPozaKsef(db, d.id, deps(), { przygotowany: true })
    expect(w).toMatchObject({ wynik: 'odmowa', powod: expect.stringMatching(/idzie do KSeF/) })
    expect((await db.ksefInvoiceDraft.findFirstOrThrow({ where: { id: d.id } })).numer).toBeNull()
    expect((await db.invoiceNumberSeries.findMany()).reduce((s, r) => s + r.lastNo, 0)).toBe(0)
  })

  it('podział zamówienia z wystawioną fakturą odmawia z jasnym komunikatem', async () => {
    await ustaw({ faktury: { wystawiajPrzy: 'OPLACONE' } })
    const id = await zamowienie()
    expect(await wyslijFaktureKsef(db, id, deps())).toMatchObject({ wynik: 'wystawiona' })
    const l = await db.orderLine.findFirstOrThrow({ where: { orderId: id } })
    await expect(splitOrder(db, id, { [l.id]: 1 }, { now: T })).rejects.toThrow(/wystawiony dokument sprzedaży/)
  })

  it('zamrożona treść: zaszyfrowana w bazie, retencja danych klienta ją zeruje (numer, data i sumy zostają)', async () => {
    const id = await zamowienie()
    expect(await wyslijFaktureKsef(db, id, deps())).toMatchObject({ wynik: 'wystawiona' })
    const d = await db.ksefInvoiceDraft.findFirstOrThrow({ where: { orderId: id, returnId: '' } })
    expect(d.trescCiphertext && d.trescIv && d.trescAuthTag).toBeTruthy()
    expect(d.trescKeyVersion).toBe(1)
    expect(Buffer.from(d.trescCiphertext!).toString('utf8')).not.toMatch(/Jan Testowy|Fikcyjna/)
    const r = await usunDaneKlientow(db, ENV, { where: { purgedAt: null, orderId: id }, now: T })
    expect(r).toEqual({ usuniete: 1, bledy: 0 })
    const po = await db.ksefInvoiceDraft.findFirstOrThrow({ where: { id: d.id } })
    expect(po).toMatchObject({ trescCiphertext: null, trescIv: null, trescAuthTag: null, trescKeyVersion: null, numer: d.numer, bruttoGr: 3200 })
  })

  it('„Do korekty”: brak z rozliczeniem po fakturze „po opłaceniu” = znacznik na liście i jeden alert dla biura; anulowanie też', async () => {
    await ustaw({ faktury: { wystawiajPrzy: 'OPLACONE' } })
    const id = await zamowienie()
    expect(await wyslijFaktureKsef(db, id, deps())).toMatchObject({ wynik: 'wystawiona' })
    expect(await fakturyDoKorekty(db)).toEqual([])
    const l = await db.orderLine.findFirstOrThrow({ where: { orderId: id } })
    await db.shortage.create({ data: { orderId: id, orderLineId: l.id, productId: l.productId!, qtyBase: 1, state: 'REFUNDED', resolvedAt: new Date(T.getTime() + 60_000) } })
    const k = await fakturyDoKorekty(db)
    expect(k).toMatchObject([{ orderId: id, powod: 'BRAK' }])
    const lista = await listaFaktur(db, { zakladka: 'faktury', rok: 2026, miesiac: 11 })
    expect(lista.wiersze[0]?.doKorekty).toMatch(/wystaw korektę/)
    expect(await alertyFakturDoKorekty(db)).toBe(1)
    expect(await alertyFakturDoKorekty(db)).toBe(0)
    expect(await db.alert.count({ where: { kind: 'FAKTURA_DO_KOREKTY', ref: id } })).toBe(1)
    // drugie zamówienie: anulowane po fakturze
    const id2 = await zamowienie()
    expect(await wyslijFaktureKsef(db, id2, deps())).toMatchObject({ wynik: 'wystawiona' })
    await db.order.update({ where: { id: id2 }, data: { status: 'ANULOWANE' } })
    expect((await fakturyDoKorekty(db)).find((x) => x.orderId === id2)).toMatchObject({ powod: 'ANULOWANE' })
  })

  it('mail „Faktura” przy „po opłaceniu”: plan od wystawienia faktury, bez czekania na „Wysłane”; „po spakowaniu” bez zmian', async () => {
    await ustaw({ faktury: { wystawiajPrzy: 'OPLACONE' } })
    const id = await zamowienie()
    expect(await wyslijFaktureKsef(db, id, deps())).toMatchObject({ wynik: 'wystawiona' })
    const po = new Date(T.getTime() + 60_000)
    expect((await planujAkcje(db, { now: po })).nowe['mail.faktura']).toBe(1)
    expect((await planujAkcje(db, { now: po })).nowe['mail.faktura']).toBe(0)
    const plan = await db.plannedAction.findFirstOrThrow({ where: { rule: 'mail.faktura', targetId: id } })
    expect(plan.dueAt.toISOString()).toBe(T.toISOString())
    // ten sam dokument po „Wysłane” nie daje drugiego planu (okazja = dokument)
    await db.order.update({ where: { id }, data: { status: 'WYSLANE' } })
    expect((await planujAkcje(db, { now: po })).nowe['mail.faktura']).toBe(0)

    await ustaw({ faktury: { wystawiajPrzy: 'SPAKOWANE' } })
    const id2 = await zamowienie()
    // faktura z ręki (karta) przed spakowaniem: przy „po spakowaniu” mail dalej czeka na „Wysłane”
    expect(await wyslijFaktureKsef(db, id2, deps())).toMatchObject({ wynik: 'wystawiona' })
    expect((await planujAkcje(db, { now: po })).nowe['mail.faktura']).toBe(0)
  })
})
