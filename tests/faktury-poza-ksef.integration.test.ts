// na bazie: faktury dla osób prywatnych w programie „KSeF bezpośrednio” przy wyłączonym „konsumenci do KSeF”
// (domyślnie). Kryteria: numer z serii, data i sumy zamrożone, status „wystawiona poza KSeF” bez żadnego żądania do
// KSeF i bez tokenu KSeF; ponowienie i wyścig bez dubla i bez dziury w serii; braki adresu nabywcy (paczkomat bez danych
// do faktury) odmawiają bez zużycia numeru; korekta poza KSeF z serii korekt; PDF bez napisów o KSeF; PDF faktury
// zamówienia dla poczty i karty (także dla faktury przyjętej w KSeF) z wpisem w dzienniku podglądów; przy „konsumenci do
// KSeF” osoba prywatna idzie do KSeF z `BrakID`; moment „po opłaceniu” bez drugiej faktury po spakowaniu.
// Dane fikcyjne, NIP-y testowe; sieć tylko przez atrapę KSeF TEST (tests/ksef-atrapa.ts).
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs'
import type { OrderRecipient } from '@/lib/adaptery/kontrakt'
import { listaFaktur } from '@/lib/dokumenty/lista'
import { CEL_PDF_FAKTURY, pdfFakturyZamowienia } from '@/lib/dokumenty/pdf'
import { pdfDokumentuKsef, STOPKA_POZA_KSEF } from '@/lib/dokumenty/pdf-ksef'
import { PODGLAD_AUDIT } from '@/lib/klienci/odczyt'
import { rekordZOdbiorcy } from '@/lib/klienci/rekord'
import { zapiszRekordKlienta } from '@/lib/klienci/zapis'
import { kandydaciKsef, przebiegKsef, wyslijFaktureKsef, wyslijKorekteKsef, wystawPozaKsef, type ZaleznosciWysylki } from '@/lib/ksef/wysylka'
import { parseUstawieniaDokumentow } from '@/lib/dokumenty/ustawienia'
import { zrodloPdfZDokumentow } from '@/lib/poczta/dokument-pdf'
import { dokumentSprzedazy } from '@/lib/rdzen/dokument-sprzedazy'
import { markShipped, readyForDispatch } from '@/lib/rdzen/przejscia'
import { packOrder } from '@/lib/rdzen/rozchod'
import { ingestOrder } from '@/lib/rdzen/zamowienia'
import { createReturn, receiveReturn } from '@/lib/rdzen/zwroty'
import { atrapaKsef } from './ksef-atrapa'
import { ORG_A, testDb, testSystemDb, truncateAll } from './db'
import { order, product, seedBase } from './rdzen-fixtures'

vi.mock('server-only', () => ({}))

const db = testDb()
const dbPula = testDb({ poolMax: 20 })
const sys = testSystemDb()
afterAll(async () => {
  await db.$disconnect()
  await dbPula.$disconnect()
})

const T = new Date('2026-11-09T09:00:00.000Z')
const ENV = { DANE_KLIENTA_ZAPIS: '1', CUSTOMER_DATA_KEYS: `1:${'1'.repeat(64)}`, CUSTOMER_LOOKUP_KEY: 'a'.repeat(64) }
const DOSTAWA = { imieNazwisko: 'Jan Testowy', firma: null, ulica: 'ul. Fikcyjna', numerDomu: '9', numerLokalu: '2', kodPocztowy: '60-001', miasto: 'Poznań', kraj: 'PL', telefon: '+48500000001', email: 'jan@example.test' }
/** Osoba prywatna bez danych do faktury: nabywca z adresu dostawy. */
const PRYWATNY: OrderRecipient = { dostawa: DOSTAWA, punktOdbioru: null, faktura: null, problemy: [] }
/** Paczkomat bez danych do faktury i bez ulicy: faktura imienna nie ma adresu nabywcy. */
const PACZKOMAT_BEZ_ADRESU: OrderRecipient = { dostawa: { ...DOSTAWA, ulica: null, numerDomu: null, numerLokalu: null }, punktOdbioru: { kod: 'TST01A', nazwa: 'Punkt testowy' }, faktura: null, problemy: [] }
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
let zegarMs = 0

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
  zegarMs = T.getTime()
  bezSieci.mockClear()
})

/** Sieć zabroniona: faktura poza KSeF nie może dotknąć KSeF ani niczego innego. */
const bezSieci = vi.fn(async () => {
  throw new Error('sieć zabroniona w fakturze poza KSeF')
})

/** Bez tokenu KSeF w sekretach: faktura poza KSeF go nie potrzebuje. */
const depsBezKsef = (over: Partial<ZaleznosciWysylki> = {}): ZaleznosciWysylki => ({ secrets: { env: {}, envFallback: false }, env: {}, fetch: bezSieci, now: T, ...over })

const depsAtrapy = (a: ReturnType<typeof atrapaKsef>): ZaleznosciWysylki => ({
  secrets: { env: { KSEF_TOKEN: 'token-testowy-atrapy' }, envFallback: true },
  env: {},
  fetch: a.fetch,
  sleep: async (ms: number) => {
    zegarMs += ms
  },
  zegar: () => zegarMs,
  now: T,
})

async function zamowienie(c: typeof db = db, o: { odbiorca?: OrderRecipient | null; platnosc?: 'PAID' | 'UNPAID' | 'COD'; prosbaOFakture?: boolean } = {}): Promise<string> {
  const pid = await product(c, `PK-${Math.random().toString(36).slice(2, 8)}`, 50)
  const { orderId } = await ingestOrder(c, order([{ productId: pid, qty: 2, unitPriceGross: 10 }], { totalGross: 32, createdAtChannel: T, wantInvoiceNip: o.prosbaOFakture ?? false, paymentState: o.platnosc ?? 'PAID' }), { now: T })
  const odbiorca = o.odbiorca === undefined ? PRYWATNY : o.odbiorca
  if (odbiorca) await zapiszRekordKlienta(c, orderId!, rekordZOdbiorcy(odbiorca), { source: 'RECZNE', fetchedAt: T, env: ENV })
  return orderId!
}

async function tekstPdf(pdf: Uint8Array): Promise<string> {
  const d = await getDocument({ data: new Uint8Array(pdf), useSystemFonts: false }).promise
  let t = ''
  for (let i = 1; i <= d.numPages; i++) t += (await (await d.getPage(i)).getTextContent()).items.map((x) => ('str' in x ? x.str : '')).join(' ')
  return t
}

const licznikSerii = async (code: string) => (await db.invoiceNumberSeries.findMany({ where: { code } })).reduce((s, r) => s + r.lastNo, 0)

describe('faktura dla osoby prywatnej poza KSeF', () => {
  it('numer z serii, data i sumy zamrożone, status „wystawiona poza KSeF”, bez sieci i bez tokenu KSeF; ponowienie zwraca ten sam numer', async () => {
    const id = await zamowienie()
    const w = await wyslijFaktureKsef(db, id, depsBezKsef())
    expect(w).toEqual({ wynik: 'wystawiona', numer: '1/11/2026' })
    expect(bezSieci).not.toHaveBeenCalled()
    const d = await db.ksefInvoiceDraft.findFirstOrThrow({ where: { orderId: id, returnId: '' } })
    expect(d).toMatchObject({ status: 'WYSTAWIONA_POZA_KSEF', numer: '1/11/2026', dataWystawienia: '2026-11-09', seriaKod: 'FV', bruttoGr: 3200, ksefNumer: null, sesjaRef: null, upo: null, problems: [] })
    expect(d.wytworzonaAt?.toISOString()).toBe(T.toISOString())
    expect(d.invoiceHash).toBeTruthy()
    // dane nabywcy nie trafiają do wiersza faktury
    expect(JSON.stringify(d)).not.toContain('Jan Testowy')
    expect(JSON.stringify(d)).not.toContain('Fikcyjna')
    // ponowienie (karta, lista, automat) bez drugiego numeru
    expect(await wyslijFaktureKsef(db, id, depsBezKsef({ now: new Date('2026-11-20T09:00:00.000Z') }))).toEqual({ wynik: 'wystawiona', numer: '1/11/2026' })
    expect(await wystawPozaKsef(db, d.id, depsBezKsef())).toEqual({ wynik: 'wystawiona', numer: '1/11/2026' })
    expect(await licznikSerii('FV')).toBe(1)
    // wystawiona faktura blokuje zmianę zamówienia jak faktura w KSeF
    expect(await dokumentSprzedazy(db, [id])).toBe('KSEF')
    // lista faktur: wystawiona, z PDF; dokument z numerem liczy się po dacie wystawienia (jak CSV), nie po chwili szkicu
    const lista = await listaFaktur(db, { zakladka: 'faktury', rok: 2026, miesiac: 11 })
    expect(lista.wiersze).toHaveLength(1)
    expect(lista.wiersze[0]).toMatchObject({ program: 'ksef', numer: '1/11/2026', dataWystawienia: '2026-11-09', doKorekty: null, stan: 'WYSTAWIONA', stanTekst: 'Wystawiona poza KSeF (osoba prywatna)', pdf: { draftId: d.id } })
    expect((await listaFaktur(db, { zakladka: 'faktury', rok: 2026, miesiac: 12 })).wiersze).toHaveLength(0)
  })

  it('środowisko produkcyjne KSeF zamknięte na serwerze nie blokuje faktury poza KSeF', async () => {
    await ustaw({ ksef: { srodowisko: 'PROD' } })
    const id = await zamowienie()
    expect(await wyslijFaktureKsef(db, id, depsBezKsef())).toEqual({ wynik: 'wystawiona', numer: '1/11/2026' })
    expect(bezSieci).not.toHaveBeenCalled()
  })

  it('bramka: wyłączone wystawianie albo konto „Tylko podgląd” = odmowa bez numeru', async () => {
    const id = await zamowienie()
    await ustaw({ faktury: { fakturyWlaczone: false } })
    expect(await wyslijFaktureKsef(db, id, depsBezKsef())).toMatchObject({ wynik: 'odmowa', powod: expect.stringMatching(/wyłączone/) })
    await ustaw()
    await db.channelConfig.updateMany({ where: { channel: 'WOO', channelAccountId: 'sd' }, data: { statusMode: 'CIEN' } })
    expect(await wyslijFaktureKsef(db, id, depsBezKsef())).toMatchObject({ wynik: 'odmowa', powod: expect.stringMatching(/Tylko podgląd/) })
    expect(await db.ksefInvoiceDraft.count({ where: { numer: { not: null } } })).toBe(0)
    expect(await licznikSerii('FV')).toBe(0)
  })

  it('paczkomat bez danych do faktury i bez ulicy: odmowa z brakami (art. 106e), numer nie zużyty, automat nie bierze szkicu', async () => {
    const zly = await zamowienie(db, { odbiorca: PACZKOMAT_BEZ_ADRESU })
    const w = await wyslijFaktureKsef(db, zly, depsBezKsef())
    expect(w).toMatchObject({ wynik: 'odmowa', powod: expect.stringMatching(/106e.*Brakuje: ulica i numer domu/) })
    const d = await db.ksefInvoiceDraft.findFirstOrThrow({ where: { orderId: zly } })
    expect(d).toMatchObject({ status: 'POZA_KSEF', numer: null })
    expect((d.problems as { kod: string }[]).map((p) => p.kod)).toEqual(['brak-danych-nabywcy-b2c'])
    expect(await licznikSerii('FV')).toBe(0)
    // bez danych klienta w bazie w ogóle: też odmowa bez numeru
    const bezDanych = await zamowienie(db, { odbiorca: null })
    expect(await wyslijFaktureKsef(db, bezDanych, depsBezKsef())).toMatchObject({ wynik: 'odmowa', powod: expect.stringMatching(/dane klienta w Kompletorze/) })
    // poprawne zamówienie dostaje pierwszy numer serii (bez dziury po odmowach)
    const dobry = await zamowienie()
    expect(await wyslijFaktureKsef(db, dobry, depsBezKsef())).toEqual({ wynik: 'wystawiona', numer: '1/11/2026' })
    // automat po spakowaniu: szkice z brakami poza kolejką
    for (const id of [zly, bezDanych]) await packOrder(db, id, { now: T })
    const k = await kandydaciKsef(db, parseUstawieniaDokumentow((await db.organization.findFirstOrThrow()).settings), 20, 'test')
    expect(k.map((x) => x.id)).not.toContain(zly)
    expect(k.map((x) => x.id)).not.toContain(bezDanych)
  })

  it('10 równoległych wystawień poza KSeF = numery 1–10 bez dziur i dubli', async () => {
    const ids: string[] = []
    for (let i = 0; i < 10; i++) ids.push(await zamowienie())
    const wyniki = await Promise.all(ids.map((id) => wyslijFaktureKsef(dbPula, id, depsBezKsef())))
    expect(wyniki.every((w) => w.wynik === 'wystawiona')).toBe(true)
    const numery = (await db.ksefInvoiceDraft.findMany({ select: { numer: true } })).map((d) => Number(d.numer!.split('/')[0])).sort((x, y) => x - y)
    expect(numery).toEqual(Array.from({ length: 10 }, (_, i) => i + 1))
    // ten sam wiersz dwa razy naraz: jeden numer
    const jeden = await zamowienie()
    const [a, b] = await Promise.all([wyslijFaktureKsef(dbPula, jeden, depsBezKsef()), wyslijFaktureKsef(dbPula, jeden, depsBezKsef())])
    expect(a).toEqual(b)
    expect(await licznikSerii('FV')).toBe(11)
  })

  it('PDF faktury poza KSeF: nabywca z adresem dostawy, stopka Kompletora, bez numeru KSeF; PDF zamówienia dla karty i poczty z wpisem w dzienniku', async () => {
    const id = await zamowienie()
    await wyslijFaktureKsef(db, id, depsBezKsef())
    const d = await db.ksefInvoiceDraft.findFirstOrThrow({ where: { orderId: id } })
    const pdf = await pdfDokumentuKsef(db, d.id, { actorId: 'test' })
    expect(pdf).toMatchObject({ nazwaPliku: 'faktura-1-11-2026.pdf', numer: '1/11/2026', zgodnaZKsef: true })
    const t = await tekstPdf(pdf.bytes)
    expect(t).toContain('Faktura VAT nr 1/11/2026')
    expect(t).toContain('Jan Testowy')
    expect(t).toContain('ul. Fikcyjna 9/2')
    expect(t).toContain('60-001 Poznań')
    expect(t).toContain(STOPKA_POZA_KSEF)
    expect(t).not.toContain('Numer KSeF')
    expect(t).not.toContain('Dokumentem jest faktura w KSeF')
    expect(t).not.toContain('Uwaga')
    // karta zamówienia i poczta: ta sama funkcja, program KSeF
    const zKarty = await pdfFakturyZamowienia(db, id, { secrets: { env: {}, envFallback: false }, actorId: 'test-karta' })
    expect(zKarty).toMatchObject({ numer: '1/11/2026', contentType: 'application/pdf' })
    const zPoczty = await zrodloPdfZDokumentow({ env: {} }).pobierz(db, { orderId: id, docId: d.id })
    expect(zPoczty).toMatchObject({ stan: 'PDF', numer: '1/11/2026', nazwaPliku: 'faktura-1-11-2026.pdf' })
    const wpisy = await db.auditLog.findMany({ where: { entity: PODGLAD_AUDIT, entityId: id } })
    const pdfWpisy = wpisy.filter((x) => (x.after as { cel?: string } | null)?.cel === CEL_PDF_FAKTURY)
    expect(pdfWpisy.map((x) => x.actorId).sort()).toEqual(['system:poczta', 'test', 'test-karta'])
    // zamówienie bez wystawionej faktury: 404, a poczta czeka (BRAK)
    const bez = await zamowienie()
    await expect(pdfFakturyZamowienia(db, bez, { secrets: { env: {}, envFallback: false }, actorId: 'test' })).rejects.toMatchObject({ status: 404 })
    expect(await zrodloPdfZDokumentow({ env: {} }).pobierz(db, { orderId: bez, docId: 'nie-ma' })).toMatchObject({ stan: 'BRAK' })
  })

  it('PDF po zmianie danych klienta po wystawieniu: treść zamrożona przy wystawieniu (stary nabywca), bez ostrzeżenia, numer i data bez zmian', async () => {
    const id = await zamowienie()
    await wyslijFaktureKsef(db, id, depsBezKsef())
    // zapis z pominięciem blokady edycji (np. skrypt): karta zamówienia i tak by go zatrzymała, bo faktura jest wystawiona
    expect(await zapiszRekordKlienta(db, id, rekordZOdbiorcy({ ...PRYWATNY, dostawa: { ...DOSTAWA, imieNazwisko: 'Anna Testowa' } }), { source: 'RECZNE', nadpiszReczne: true, fetchedAt: T, env: ENV })).toBe('ZAPISANO')
    const d = await db.ksefInvoiceDraft.findFirstOrThrow({ where: { orderId: id } })
    const pdf = await pdfDokumentuKsef(db, d.id, { actorId: 'test' })
    expect(pdf.zgodnaZKsef).toBe(true)
    const t = await tekstPdf(pdf.bytes)
    expect(t).toContain('Faktura VAT nr 1/11/2026')
    expect(t).toContain('Jan Testowy')
    expect(t).not.toContain('Anna Testowa')
    expect(t).not.toMatch(/zmieniły się po wystawieniu faktury/)
    // kopia treści w bazie jest zaszyfrowana: bez jawnego nazwiska nabywcy
    expect(d.trescCiphertext).not.toBeNull()
    expect(Buffer.from(d.trescCiphertext!).toString('utf8')).not.toContain('Jan Testowy')
  })

  it('korekta przy zwrocie faktury poza KSeF: numer z serii korekt, bez KSeF, PDF korekty bez napisów o KSeF; ponowienie bez dubla', async () => {
    const id = await zamowienie()
    expect(await wyslijFaktureKsef(db, id, depsBezKsef())).toMatchObject({ wynik: 'wystawiona' })
    await packOrder(db, id, { now: T })
    expect(await readyForDispatch(db, id, { now: T })).toBe('DO_WYSLANIA')
    await markShipped(db, id, { now: T })
    const ol = await db.orderLine.findFirstOrThrow({ where: { orderId: id } })
    const rid = await createReturn(db, id, [{ orderLineId: ol.id, qty: 1 }], { now: T })
    await receiveReturn(db, rid, 'NA_STAN', { now: T, actorId: 'test' })
    const k = await wyslijKorekteKsef(db, rid, depsBezKsef())
    expect(k).toEqual({ wynik: 'wystawiona', numer: '1/11/2026/K' })
    expect(bezSieci).not.toHaveBeenCalled()
    const fa = await db.ksefInvoiceDraft.findFirstOrThrow({ where: { orderId: id, returnId: '' } })
    const kor = await db.ksefInvoiceDraft.findFirstOrThrow({ where: { returnId: rid } })
    expect(kor).toMatchObject({ rodzaj: 'KOR', korygowanaId: fa.id, status: 'WYSTAWIONA_POZA_KSEF', seriaKod: 'KOR', numer: '1/11/2026/K', ksefNumer: null })
    expect(kor.bruttoGr).toBe(-1000)
    expect(await wyslijKorekteKsef(db, rid, depsBezKsef())).toEqual({ wynik: 'wystawiona', numer: '1/11/2026/K' })
    expect(await licznikSerii('KOR')).toBe(1)
    const t = await tekstPdf((await pdfDokumentuKsef(db, kor.id, { actorId: 'test' })).bytes)
    expect(t).toContain('Faktura korygująca nr 1/11/2026/K')
    expect(t).toContain('Koryguje fakturę 1/11/2026 z 2026-11-09')
    expect(t).toContain('Jan Testowy')
    expect(t).toContain(STOPKA_POZA_KSEF)
    expect(t).not.toMatch(/Numer KSeF|Dokumentem jest faktura w KSeF/)
  })
})

describe('przełącznik „konsumenci do KSeF” włączony', () => {
  it('osoba prywatna idzie do KSeF z BrakID, numer KSeF i UPO jak dotąd', async () => {
    await ustaw({ ksef: { konsumenciDoKsef: true } })
    const a = atrapaKsef()
    const id = await zamowienie()
    const w = await wyslijFaktureKsef(db, id, depsAtrapy(a))
    expect(w).toMatchObject({ wynik: 'przyjeta', numer: '1/11/2026', ksefNumer: expect.any(String) })
    expect(a.faktury).toHaveLength(1)
    expect(a.faktury[0]!.xml).toContain('<BrakID>1</BrakID>')
    expect(await db.ksefInvoiceDraft.findFirstOrThrow({ where: { orderId: id } })).toMatchObject({ status: 'PRZYJETA' })
    // PDF zamówienia dla poczty także dla faktury przyjętej w KSeF (z numerem KSeF)
    const t = await tekstPdf((await pdfFakturyZamowienia(db, id, { secrets: { env: {}, envFallback: false }, actorId: 'system:poczta' })).bytes)
    expect(t).toContain('Numer KSeF:')
    expect(t).not.toContain(STOPKA_POZA_KSEF)
  })
})

describe('automat: moment „po opłaceniu”', () => {
  it('opłacone zamówienie dostaje fakturę od razu, bez pakowania; nieopłacone i pobranie nie; spakowanie nie daje drugiej faktury', async () => {
    await ustaw({ faktury: { wystawiajPrzy: 'OPLACONE' } })
    const oplacone = await zamowienie()
    const nieoplacone = await zamowienie(db, { platnosc: 'UNPAID' })
    const pobranie = await zamowienie(db, { platnosc: 'COD' })
    const s = await przebiegKsef(db, depsBezKsef())
    expect(s).toMatchObject({ pozaKsef: 1, wyslane: 0, bledy: 0, logowanieNieudane: false })
    expect(bezSieci).not.toHaveBeenCalled()
    expect(await db.ksefInvoiceDraft.findFirstOrThrow({ where: { orderId: oplacone } })).toMatchObject({ status: 'WYSTAWIONA_POZA_KSEF', numer: '1/11/2026' })
    expect(await db.ksefInvoiceDraft.count({ where: { orderId: { in: [nieoplacone, pobranie] } } })).toBe(0)
    // spakowanie i wysyłka po fakturze przy opłaceniu: kolejne przebiegi nic nie dokładają
    await packOrder(db, oplacone, { now: T })
    await readyForDispatch(db, oplacone, { now: T })
    await markShipped(db, oplacone, { now: T })
    expect(await przebiegKsef(db, depsBezKsef())).toMatchObject({ pozaKsef: 0 })
    // ta sama firma po przełączeniu na „po spakowaniu”: zamówienie z fakturą dalej poza kolejką
    await ustaw({ faktury: { wystawiajPrzy: 'SPAKOWANE' } })
    expect(await przebiegKsef(db, depsBezKsef())).toMatchObject({ pozaKsef: 0 })
    expect(await db.ksefInvoiceDraft.count({ where: { numer: { not: null } } })).toBe(1)
    expect(await licznikSerii('FV')).toBe(1)
  })

  it('moment „po spakowaniu”: opłacone, ale niespakowane zamówienie czeka', async () => {
    const id = await zamowienie()
    expect(await przebiegKsef(db, depsBezKsef())).toMatchObject({ pozaKsef: 0 })
    expect(await db.ksefInvoiceDraft.count({ where: { orderId: id } })).toBe(0)
    await packOrder(db, id, { now: T })
    expect(await przebiegKsef(db, depsBezKsef())).toMatchObject({ pozaKsef: 1 })
    expect(bezSieci).not.toHaveBeenCalled()
  })
})
