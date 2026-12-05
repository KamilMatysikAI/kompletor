// na bazie, etap 2 faktur programu „Faktury Kompletora + KSeF”: mail „Faktura” planowany i wysyłany z PDF także dla
// faktury wystawionej poza KSeF (osoba prywatna) i przyjętej w KSeF (wbudowany plan maili i krok reguły „Wyślij e-mail”),
// bez regresji dla dokumentów wFirmy; filtr stanu listy faktur (KSeF / poza KSeF); eksport CSV dla księgowej (kolumny,
// stawki, NIP pusty dla osoby prywatnej, bez formuł, wpis w dzienniku podglądów); karta zwrotu z „Wystaw korektę”
// dla faktury poza KSeF; karta zamówienia (podgląd szkicu poza KSeF). Dane fikcyjne, bez sieci poza atrapą SMTP.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs'
import type { OrderRecipient } from '@/lib/adaptery/kontrakt'
import { planujAkcje } from '@/lib/akcje/silnik'
import { podgladPlanu } from '@/lib/akcje/panel'
import { zapiszRegule } from '@/lib/automaty/dane'
import { kliknijPrzycisk } from '@/lib/automaty/silnik'
import { CEL_FAKTURY_CSV, eksportFakturCsv, NAGLOWEK_CSV, UWAGA_ROZJAZD } from '@/lib/dokumenty/eksport-csv'
import { fakturaZPlanu, ostatniaFakturaDoMaila } from '@/lib/dokumenty/faktury-do-maila'
import { listaFaktur } from '@/lib/dokumenty/lista'
import { filtryZAdresu } from '@/lib/dokumenty/lista-adres'
import { CEL_PDF_FAKTURY } from '@/lib/dokumenty/pdf'
import { PODGLAD_AUDIT } from '@/lib/klienci/odczyt'
import { rekordZOdbiorcy } from '@/lib/klienci/rekord'
import { zapiszRekordKlienta } from '@/lib/klienci/zapis'
import { prepareKsefForOrder } from '@/lib/ksef/szkice'
import { wyslijFaktureKsef, wyslijKorekteKsef, type ZaleznosciWysylki } from '@/lib/ksef/wysylka'
import { zapiszUstawieniaPoczty, type WejscieUstawien } from '@/lib/poczta/ustawienia'
import { wyslijZaplanowane } from '@/lib/poczta/wysylka'
import { markShipped, readyForDispatch } from '@/lib/rdzen/przejscia'
import { packOrder } from '@/lib/rdzen/rozchod'
import { ingestOrder } from '@/lib/rdzen/zamowienia'
import { createReturn, receiveReturn } from '@/lib/rdzen/zwroty'
import { kartaZwrotu } from '@/lib/zwroty/karta'
import { ORG_A, testDb, testSystemDb, truncateAll } from './db'
import { order, product, seedBase } from './rdzen-fixtures'
import { rozloz, uruchomAtrape, type Atrapa } from './smtp-atrapa'

vi.mock('server-only', () => ({}))

const db = testDb()
const sys = testSystemDb()

const T = new Date('2026-11-09T09:00:00.000Z')
const ENV = {
  DANE_KLIENTA_ZAPIS: '1',
  CUSTOMER_DATA_KEYS: `1:${'1'.repeat(64)}`,
  CUSTOMER_LOOKUP_KEY: 'a'.repeat(64),
  POCZTA_WYSYLKA: '1',
  APP_ENCRYPTION_KEY: 'c'.repeat(64),
  PANEL_URL: 'https://panel.example.com',
}
const DOSTAWA = { imieNazwisko: 'Jan Testowy', firma: null, ulica: 'ul. Fikcyjna', numerDomu: '9', numerLokalu: '2', kodPocztowy: '60-001', miasto: 'Poznań', kraj: 'PL', telefon: '+48500000001', email: 'jan@example.test' }
const PRYWATNY: OrderRecipient = { dostawa: DOSTAWA, punktOdbioru: null, faktura: null, problemy: [] }
/** Nabywca z nazwą zaczynającą się od znaku formuły (CSV injection). */
const FORMULA: OrderRecipient = { dostawa: { ...DOSTAWA, imieNazwisko: '=Formuła Testowa' }, punktOdbioru: null, faktura: null, problemy: [] }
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

let atrapa: Atrapa
beforeAll(async () => {
  vi.stubEnv('CUSTOMER_DATA_KEYS', ENV.CUSTOMER_DATA_KEYS)
  vi.stubEnv('CUSTOMER_LOOKUP_KEY', ENV.CUSTOMER_LOOKUP_KEY)
  atrapa = await uruchomAtrape({ login: 'kompletor', haslo: 'haslo-testowe-smtp' })
})
afterAll(async () => {
  await atrapa.zamknij()
  await db.$disconnect()
})

beforeEach(async () => {
  await truncateAll(db)
  await seedBase(db)
  await db.warehouse.updateMany({ data: { stockSource: 'KOMPLETOR', wfirmaWarehouseId: null } })
  await db.channelConfig.updateMany({ where: { channel: 'WOO', channelAccountId: 'sd' }, data: { statusMode: 'PRACA' } })
  await sys.organization.update({ where: { id: ORG_A }, data: { settings: USTAWIENIA } })
  atrapa.maile.length = 0
  bezSieci.mockClear()
})

const bezSieci = vi.fn(async () => {
  throw new Error('sieć zabroniona w fakturze poza KSeF')
})
const deps = (over: Partial<ZaleznosciWysylki> = {}): ZaleznosciWysylki => ({ secrets: { env: {}, envFallback: false }, env: {}, fetch: bezSieci, now: T, ...over })

async function zamowienie(odbiorca: OrderRecipient = PRYWATNY): Promise<string> {
  const pid = await product(db, `PK-${Math.random().toString(36).slice(2, 8)}`, 50)
  const { orderId } = await ingestOrder(db, order([{ productId: pid, qty: 2, unitPriceGross: 10 }], { totalGross: 32, createdAtChannel: T, wantInvoiceNip: false, paymentState: 'PAID' }), { now: T })
  await zapiszRekordKlienta(db, orderId!, rekordZOdbiorcy(odbiorca), { source: 'RECZNE', fetchedAt: T, env: ENV })
  return orderId!
}

/** Zamówienie z fakturą wystawioną poza KSeF, spakowane i wysłane (stan, w którym klient dostaje mail „Faktura”). */
async function wyslaneZFaktura(odbiorca: OrderRecipient = PRYWATNY): Promise<{ id: string; draftId: string; numer: string }> {
  const id = await zamowienie(odbiorca)
  const w = await wyslijFaktureKsef(db, id, deps())
  if (w.wynik !== 'wystawiona') throw new Error(`faktura nie wystawiona: ${JSON.stringify(w)}`)
  await packOrder(db, id, { now: T })
  expect(await readyForDispatch(db, id, { now: T })).toBe('DO_WYSLANIA')
  await markShipped(db, id, { now: T })
  const d = await db.ksefInvoiceDraft.findFirstOrThrow({ where: { orderId: id, returnId: '' } })
  return { id, draftId: d.id, numer: w.numer }
}

const skonfigurujPoczte = () =>
  zapiszUstawieniaPoczty(
    db,
    {
      enabled: true,
      host: '127.0.0.1',
      port: String(atrapa.port),
      bezpieczenstwo: 'BRAK',
      login: 'kompletor',
      haslo: 'haslo-testowe-smtp',
      usunHaslo: false,
      fromEmail: 'poczta@example.com',
      fromName: 'Firma Testowa',
      officeEmail: 'biuro@example.com',
      nadawcy: { 'WOO:sd': { nazwaSklepu: 'Sklep Testowy', email: 'sklep@example.com', odpowiedzDo: 'kontakt@example.com', kolor: '#2f6b3a', odbiorAdres: '', odbiorGodziny: '' } },
    } satisfies WejscieUstawien,
    'osoba-testowa',
    ENV,
    new Date(Date.now() - 60_000),
  )

async function tekstPdf(pdf: Uint8Array): Promise<string> {
  const d = await getDocument({ data: new Uint8Array(pdf), useSystemFonts: false }).promise
  let t = ''
  for (let i = 1; i <= d.numPages; i++) t += (await (await d.getPage(i)).getTextContent()).items.map((x) => ('str' in x ? x.str : '')).join(' ')
  return t
}

describe('mail „Faktura” dla faktur programu „Faktury Kompletora + KSeF”', () => {
  it('wbudowany plan planuje mail dla faktury poza KSeF (dokument = wiersz faktury KSeF), poczta wysyła go z PDF i wpisem w dzienniku', async () => {
    const f = await wyslaneZFaktura()
    expect((await planujAkcje(db)).nowe['mail.faktura']).toBe(1)
    const plan = await db.plannedAction.findFirstOrThrow({ where: { rule: 'mail.faktura', targetId: f.id } })
    expect(plan.occasion).toBe(`FV:${f.draftId}`)
    expect(plan.vars).toMatchObject({ wfirmaDocId: f.draftId })
    // drugi przebieg nic nie dokłada
    expect((await planujAkcje(db)).nowe['mail.faktura']).toBe(0)
    // podgląd planu w panelu zna numer faktury (bez „PDF spoza Kompletora”)
    expect(await fakturaZPlanu(db, f.id, f.draftId)).toEqual({ numer: f.numer })
    const podglad = await podgladPlanu(db, plan.id)
    expect(JSON.stringify(podglad)).toContain(f.numer)
    expect(JSON.stringify(podglad)).not.toMatch(/spoza Kompletora/)

    await skonfigurujPoczte()
    expect(await wyslijZaplanowane(db, ENV)).toMatchObject({ sent: 1 })
    expect(atrapa.maile).toHaveLength(1)
    const m = rozloz(atrapa.maile[0]!.surowy)
    expect(m.temat).toContain(`Faktura ${f.numer}`)
    expect(m.zalaczniki).toHaveLength(1)
    expect(m.zalaczniki[0]!.typ).toBe('application/pdf')
    const t = await tekstPdf(new Uint8Array(m.zalaczniki[0]!.tresc))
    expect(t).toContain(`Faktura VAT nr ${f.numer}`)
    expect(t).toContain('Jan Testowy')
    expect(t).not.toMatch(/Numer KSeF|Dokumentem jest faktura w KSeF/)
    const wpis = await db.auditLog.findFirst({ where: { entity: PODGLAD_AUDIT, entityId: f.id, actorId: 'system:poczta' } })
    expect(wpis?.after).toMatchObject({ cel: CEL_PDF_FAKTURY, ksef: f.draftId })
    expect(bezSieci).not.toHaveBeenCalled()
  })

  it('faktura przyjęta w KSeF też dostaje plan maila; szkic bez numeru i program wFirma nie', async () => {
    const f = await wyslaneZFaktura()
    // stan po przyjęciu w KSeF (sama zmiana statusu: wysyłkę do KSeF sprawdzają testy KSeF)
    await db.ksefInvoiceDraft.update({ where: { id: f.draftId }, data: { status: 'PRZYJETA', ksefNumer: '1111111111-20261109-ABCDEF-01', przyjetaAt: T } })
    expect((await planujAkcje(db)).nowe['mail.faktura']).toBe(1)
    // szkic bez numeru (drugie zamówienie, faktura nie wystawiona) nie daje maila
    const id2 = await zamowienie()
    await packOrder(db, id2, { now: T })
    await readyForDispatch(db, id2, { now: T })
    await markShipped(db, id2, { now: T })
    await db.ksefInvoiceDraft.deleteMany({ where: { orderId: id2 } })
    expect((await planujAkcje(db)).nowe['mail.faktura']).toBe(0)
    // ta sama baza z programem wFirma: wiersze KSeF nie są dokumentem do maila (wFirma bierze tylko swoje próby)
    await sys.organization.update({ where: { id: ORG_A }, data: { settings: { ...USTAWIENIA, faktury: { ...USTAWIENIA.faktury, program: 'wfirma' } } } })
    expect(await ostatniaFakturaDoMaila(db, f.id)).toBeNull()
    await db.invoiceAttempt.create({ data: { orderId: id2, packageNo: 1, attemptNo: 1, idExternal: `${id2}/1/1`, state: 'ISSUED', wfirmaDocId: 'FV-WF-1', number: 'FV 1/2026' } })
    expect(await ostatniaFakturaDoMaila(db, id2)).toMatchObject({ docId: 'FV-WF-1', numer: 'FV 1/2026' })
  })

  it('krok reguły „Wyślij e-mail: Faktura” bierze fakturę KSeF; wbudowany plan jej potem nie dubluje', async () => {
    const r = await zapiszRegule(db, { enabled: true, regula: { name: 'Faktura od razu', event: 'PRZYCISK', buttonPlaces: ['karta'], conditions: [], actions: [{ typ: 'wyslijEmail', szablon: 'faktura' }] } }, 'u-test')
    const id = await zamowienie()
    expect(await wyslijFaktureKsef(db, id, deps())).toMatchObject({ wynik: 'wystawiona' })
    const d = await db.ksefInvoiceDraft.findFirstOrThrow({ where: { orderId: id, returnId: '' } })
    expect((await kliknijPrzycisk(db, r.id, id, 'klik-faktura-k001', 'karta', { env: { EKRANY_PRACA: '1' } })).blad).toBeNull()
    const zReguly = await db.plannedAction.findMany({ where: { targetId: id, rule: 'mail.faktura', occasion: { startsWith: 'automat:' } } })
    expect(zReguly).toHaveLength(1)
    expect(zReguly[0]!.vars).toMatchObject({ wfirmaDocId: d.id })
    await packOrder(db, id, { now: T })
    await readyForDispatch(db, id, { now: T })
    await markShipped(db, id, { now: T })
    expect((await planujAkcje(db)).nowe['mail.faktura']).toBe(0)
    expect(await db.plannedAction.count({ where: { targetId: id, rule: 'mail.faktura' } })).toBe(1)
  })
})

describe('lista faktur: filtr stanu, CSV dla księgowej', () => {
  it('filtr „poza KSeF” i „KSeF” rozdziela dokumenty; szkic poza KSeF ma „Wystaw fakturę” (tor ksef)', async () => {
    const a = await wyslaneZFaktura()
    const b = await wyslaneZFaktura()
    await db.ksefInvoiceDraft.update({ where: { id: b.draftId }, data: { status: 'PRZYJETA', ksefNumer: '1111111111-20261109-ABCDEF-02' } })
    const szkic = await zamowienie()
    await packOrder(db, szkic, { now: T })
    // szkic przygotowany (jak przy przebiegu automatu), jeszcze bez numeru
    expect(await prepareKsefForOrder(db, szkic)).toMatchObject({ status: 'POZA_KSEF' })
    // bez okresu: szkice liczą się po chwili utworzenia, wystawione po dacie wystawienia (11.2026), a test sprawdza sam stan
    const okres = { zakladka: 'faktury' as const }
    const numery = async (stan: Parameters<typeof listaFaktur>[1]['stan']) => (await listaFaktur(db, { ...okres, stan })).wiersze.map((w) => w.nasz).sort()
    expect(await numery('poza_ksef')).toEqual([a.draftId])
    expect(await numery('ksef')).toEqual([b.draftId])
    expect(await numery('wystawione')).toEqual([a.draftId, b.draftId].sort())
    const wToku = (await listaFaktur(db, { ...okres, stan: 'w_toku' })).wiersze
    expect(wToku).toHaveLength(1)
    expect(wToku[0]).toMatchObject({ orderId: szkic, stan: 'POZA_KSEF', ponow: 'ksef', pdf: null })
    expect((await listaFaktur(db, { ...okres, stan: 'blad' })).wiersze).toHaveLength(0)
    // filtry z adresu: `stan` i stary `blad=tak`
    const k = { env: ENV, organizationId: ORG_A, userId: 'u-test', mozeKlient: true }
    expect((await filtryZAdresu(db, { stan: 'poza_ksef' }, k)).f.stan).toBe('poza_ksef')
    expect((await filtryZAdresu(db, { blad: 'tak' }, k)).f.stan).toBe('blad')
    expect((await filtryZAdresu(db, { stan: 'cokolwiek' }, k)).f.stan).toBeNull()
  })

  it('CSV: wystawione w KSeF i poza KSeF z datą wystawienia z okresu, NIP pusty dla osoby prywatnej, korekta ujemna, bez formuł, wpis w dzienniku', async () => {
    const a = await wyslaneZFaktura(FORMULA)
    const ol = await db.orderLine.findFirstOrThrow({ where: { orderId: a.id } })
    const rid = await createReturn(db, a.id, [{ orderLineId: ol.id, qty: 1 }], { now: T })
    await receiveReturn(db, rid, 'NA_STAN', { now: T, actorId: 'test' })
    expect(await wyslijKorekteKsef(db, rid, deps())).toEqual({ wynik: 'wystawiona', numer: '1/11/2026/K' })
    const b = await wyslaneZFaktura()
    await db.ksefInvoiceDraft.update({ where: { id: b.draftId }, data: { status: 'PRZYJETA', ksefNumer: '1111111111-20261109-ABCDEF-03' } })

    const w = await eksportFakturCsv(db, { zakladka: 'faktury', rok: 2026, miesiac: 11 }, { actorId: 'u-test' })
    expect(w.dokumenty).toBe(3)
    expect(w.csv.startsWith('﻿')).toBe(true)
    const linie = w.csv.slice(1).trimEnd().split('\r\n')
    expect(linie[0]).toBe(NAGLOWEK_CSV.map((n) => `"${n}"`).join(';'))
    const wiersze = linie.slice(1).map((l) => l.split(';'))
    const fa = wiersze.find((x) => x[0] === `"${a.numer}"`)!
    // stawka z produktu testowego, netto + VAT = brutto, waluta PLN, NIP pusty, nazwa z apostrofem (bez formuły)
    expect(fa).toEqual([`"${a.numer}"`, '2026-11-09', 'VAT', '"poza KSeF"', '""', `"'=Formuła Testowa"`, '""', expect.any(String), expect.any(String), '32,00', expect.stringMatching(/^"\d+%"$/), '"PLN"', '""'])
    const gr = (v: string) => Math.round(Number(v.replace(',', '.')) * 100)
    expect(gr(fa[7]!) + gr(fa[8]!)).toBe(3200)
    const kor = wiersze.find((x) => x[0] === '"1/11/2026/K"')!
    expect(kor.slice(1, 4)).toEqual(['2026-11-09', 'KOR', '"poza KSeF"'])
    expect(kor[9]).toBe('-10,00')
    const ksef = wiersze.find((x) => x[0] === `"${b.numer}"`)!
    // (status przestawiony ręcznie na przyjęty: nabywca jak w ścieżce KSeF dla osoby prywatnej, bez nazwiska)
    expect(ksef.slice(3, 5)).toEqual(['"KSeF"', '"1111111111-20261109-ABCDEF-03"'])
    // filtr stanu i okres daty wystawienia
    expect((await eksportFakturCsv(db, { zakladka: 'faktury', rok: 2026, miesiac: 11, stan: 'ksef' }, { actorId: 'u-test' })).dokumenty).toBe(1)
    expect((await eksportFakturCsv(db, { zakladka: 'faktury', rok: 2026, miesiac: 11, stan: 'poza_ksef' }, { actorId: 'u-test' })).dokumenty).toBe(2)
    expect((await eksportFakturCsv(db, { zakladka: 'faktury', rok: 2026, miesiac: 11, stan: 'blad' }, { actorId: 'u-test' })).dokumenty).toBe(0)
    expect((await eksportFakturCsv(db, { zakladka: 'faktury', rok: 2026, miesiac: 12 }, { actorId: 'u-test' })).dokumenty).toBe(0)
    // dziennik podglądów: liczba dokumentów i zamówienia, bez danych nabywcy
    const wpis = await db.auditLog.findFirstOrThrow({ where: { entity: PODGLAD_AUDIT, entityId: 'faktury-csv', actorId: 'u-test' }, orderBy: { createdAt: 'asc' } })
    expect(wpis.after).toMatchObject({ cel: CEL_FAKTURY_CSV, dokumenty: 3 })
    expect(JSON.stringify(wpis.after)).not.toMatch(/Formuła|Testowy|Fikcyjna/)
  })

  it('CSV: dane zamówienia zmienione po wystawieniu = treść zamrożona przy wystawieniu (kwoty i stawki), bez uwagi o rozjeździe', async () => {
    const a = await wyslaneZFaktura()
    await db.orderLine.updateMany({ where: { orderId: a.id }, data: { unitPriceGross: 15 } })
    await db.order.update({ where: { id: a.id }, data: { totalGross: 42 } })
    const w = await eksportFakturCsv(db, { zakladka: 'faktury', rok: 2026, miesiac: 11 }, { actorId: 'u-test' })
    const l = w.csv.slice(1).trimEnd().split('\r\n')[1]!.split(';')
    expect(l[9]).toBe('32,00')
    expect(l[10]).toBe('"23%"')
    expect(l[12]).not.toBe(`"${UWAGA_ROZJAZD}"`)
  })
})

describe('karta zwrotu: korekta faktury wystawionej poza KSeF', () => {
  it('„Wystaw korektę” (pozaKsef) zamiast wysyłki do KSeF; dla osoby prywatnej w KSeF dalej „Wyślij korektę do KSeF”', async () => {
    const a = await wyslaneZFaktura()
    const ol = await db.orderLine.findFirstOrThrow({ where: { orderId: a.id } })
    const rid = await createReturn(db, a.id, [{ orderLineId: ol.id, qty: 1 }], { now: T })
    await receiveReturn(db, rid, 'NA_STAN', { now: T, actorId: 'test' })
    const k = (await kartaZwrotu(db, rid))!.korekta
    expect(k).toMatchObject({ szkicKsef: true, pozaKsef: true, powod: expect.stringMatching(/Wystaw korektę/) })
    // ta sama sytuacja, ale faktura przyjęta w KSeF: dotychczasowy przycisk
    await db.ksefInvoiceDraft.update({ where: { id: a.draftId }, data: { status: 'PRZYJETA', ksefNumer: '1111111111-20261109-ABCDEF-04' } })
    const k2 = (await kartaZwrotu(db, rid))!.korekta
    expect(k2.pozaKsef).toBeFalsy()
    expect(k2.powod).toMatch(/Wyślij korektę do KSeF/)
  })
})
