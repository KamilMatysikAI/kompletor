// Data wpłaty ze sklepu (WooCommerce `date_paid_gmt`) w zamówieniu kanału. Data znaczy „sklep uznał zamówienie za
// opłacone” (WooCommerce wpisuje ją także przy ręcznej zmianie statusu), nie jest dowodem wpłaty z bramki. Status
// płatności zamówienia zostaje taki jak przed odczytem daty (`processing`/`completed` = opłacone). Data działa tylko w
// wyjątku e-booka zrealizowanego przed pierwszym odczytem: bez niej przy bramce online zamówienie jest pominięte, bez
// faktury i pliku, z alertem dla obsługi. Ścieżka publiczna: prawdziwa mapa adaptera (`wooOrderFromApi`) → odczyt kanału
// (`handleChannelOrder`) → kolejka wFirmy (atrapa) → plan akcji i wysyłka do lokalnej atrapy SMTP; dla zamówień z
// towarem także rezerwacje i termin płatności (`runReservationExpiry`). Dane fikcyjne, zero połączeń zewnętrznych.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import type { OrderRecipient } from '@/lib/adaptery/kontrakt'
import { loadChannelAccounts, type ChannelAccountSettings } from '@/lib/adaptery/konta'
import { wooOrderFromApi } from '@/lib/adaptery/woo'
import { planujAkcje } from '@/lib/akcje/silnik'
import { ALERT_ZREALIZOWANE_BEZ_WPLATY, handleChannelOrder } from '@/lib/cien/odczyt-zamowien'
import { zapiszUstawieniaCyfrowe } from '@/lib/cyfrowe/ustawienia'
import { dodajPlik } from '@/lib/cyfrowe/zasoby'
import { rekordZOdbiorcy } from '@/lib/klienci/rekord'
import { zapiszRekordKlienta } from '@/lib/klienci/zapis'
import { zapiszUstawieniaPoczty, type WejscieUstawien } from '@/lib/poczta/ustawienia'
import { wyslijZaplanowane } from '@/lib/poczta/wysylka'
import { runWfirmaQueue } from '@/lib/rdzen/kolejka-wfirmy'
import { runReservationExpiry } from '@/lib/rdzen/zamowienia'
import { ORG_A, testDb, truncateAll } from './db'
import { expectInvariants, FakeWfirma, offer, product, seedBase } from './rdzen-fixtures'
import { uruchomAtrape, type Atrapa } from './smtp-atrapa'

const db = testDb()

const ENV = {
  POCZTA_WYSYLKA: '1',
  APP_ENCRYPTION_KEY: 'c'.repeat(64),
  CUSTOMER_DATA_KEYS: `1:${'1'.repeat(64)}`,
  CUSTOMER_LOOKUP_KEY: 'a'.repeat(64),
  PANEL_URL: 'https://panel.example.com',
  MAGAZYN_PLIKOW: 'baza',
}
const USER = 'osoba-testowa'
const ODBIORCA: OrderRecipient = {
  dostawa: { imieNazwisko: 'Osoba Testowa', firma: null, ulica: 'ul. Zmyślona', numerDomu: '9', numerLokalu: null, kodPocztowy: '00-003', miasto: 'Testowo', kraj: 'PL', telefon: '+48 500 000 003', email: 'osoba.testowa@example.test' },
  punktOdbioru: null,
  faktura: null,
  problemy: [],
}
const EBOOK_OFERTA = 601
const TOWAR_OFERTA = 602

let atrapa: Atrapa
let acc: ChannelAccountSettings
let ebook: string
let NOW: Date
const przed = (ms: number) => new Date(NOW.getTime() - ms)
const po = (ms: number) => new Date(NOW.getTime() + ms)
const iso19 = (d: Date) => d.toISOString().slice(0, 19)

beforeAll(async () => {
  atrapa = await uruchomAtrape({ login: 'kompletor', haslo: 'haslo-atrapy' })
})
afterAll(async () => {
  await atrapa.zamknij()
  await db.$disconnect()
})

function wejsciePoczty(): WejscieUstawien {
  return {
    enabled: true,
    host: '127.0.0.1',
    port: String(atrapa.port),
    bezpieczenstwo: 'BRAK',
    login: 'kompletor',
    haslo: 'haslo-atrapy',
    usunHaslo: false,
    fromEmail: 'poczta@example.com',
    fromName: 'Firma Testowa',
    officeEmail: 'biuro@example.com',
    nadawcy: { 'WOO:sd': { nazwaSklepu: 'Sklep Przykładowy', email: 'sklep@example.com', odpowiedzDo: 'kontakt@example.com', kolor: '#2f6b3a', odbiorAdres: '', odbiorGodziny: '' } },
  }
}

beforeEach(async () => {
  NOW = new Date()
  await truncateAll(db)
  await seedBase(db)
  atrapa.maile.length = 0
  await db.channelConfig.update({ where: { organizationId_channel_channelAccountId: { organizationId: ORG_A, channel: 'WOO', channelAccountId: 'sd' } }, data: { statusMode: 'PRACA' } })
  await zapiszUstawieniaPoczty(db, wejsciePoczty(), USER, ENV, przed(60_000))
  await db.$transaction((tx) => zapiszUstawieniaCyfrowe(tx, ORG_A, { wlaczone: true, waznoscDni: 30, limitPobran: 5, znakWodny: false }, { now: przed(60_000) }))
  const p = await db.product.create({ data: { sku: 'EBOOK-WPL-1', kind: 'DIGITAL', unit: 'SZT', nameAccounting: 'Poradnik testowy', title: 'Poradnik testowy', vatRate: '5' } })
  ebook = p.id
  const plik = await dodajPlik(db, { productId: ebook, fileName: 'Poradnik.pdf', mime: 'application/pdf', bytes: Buffer.from('%PDF-1.4 plik testowy'), actorId: USER }, { env: ENV })
  if (!plik.ok) throw new Error(plik.message)
  await offer(db, 'WOO_SD', String(EBOOK_OFERTA), ebook)
  await offer(db, 'WOO_SD', String(TOWAR_OFERTA), await product(db, 'TOWAR-WPL-1', 10))
  acc = (await loadChannelAccounts(db)).find((x) => x.channel === 'WOO' && x.channelAccountId === 'sd')!
})

interface Opcje {
  status?: string
  metoda?: string
  /** data wpłaty w sklepie; null = pole puste */
  oplacone?: Date | null
  zmienione?: Date
  /** oferta jedynej pozycji (domyślnie e-book) */
  oferta?: number
}

/** Surowa odpowiedź sklepu (WC REST v3), fikcyjna, bez danych odbiorcy i wysyłki; jedna pozycja (domyślnie e-book). */
function surowe(id: number, utworzone: Date, o: Opcje = {}): Record<string, unknown> {
  const metoda = o.metoda ?? 'payu'
  return {
    id,
    status: o.status ?? 'completed',
    currency: 'PLN',
    date_created_gmt: iso19(utworzone),
    date_modified_gmt: iso19(o.zmienione ?? new Date(utworzone.getTime() + 60_000)),
    date_paid_gmt: o.oplacone ? iso19(o.oplacone) : null,
    total: '29.90',
    payment_method: metoda,
    payment_method_title: metoda,
    shipping_lines: [],
    line_items: [{ id: 1, product_id: o.oferta ?? EBOOK_OFERTA, variation_id: 0, quantity: 1, total: '29.90', total_tax: '0', meta_data: [] }],
  }
}

const zamowienie = (externalId: number) => db.order.findFirst({ where: { channel: 'WOO', channelAccountId: 'sd', externalId: String(externalId) } })
const kopia = (externalId: number) =>
  db.channelOrderSnapshot.findUniqueOrThrow({ where: { organizationId_channel_channelAccountId_externalId: { organizationId: ORG_A, channel: 'WOO', channelAccountId: 'sd', externalId: String(externalId) } } })
const alerty = () => db.alert.findMany({ where: { kind: ALERT_ZREALIZOWANE_BEZ_WPLATY } })

async function zKlientem(externalId: number): Promise<void> {
  const o = await zamowienie(externalId)
  if (!o) throw new Error(`brak zamówienia ${externalId}`)
  await zapiszRekordKlienta(db, o.id, rekordZOdbiorcy(ODBIORCA), { source: 'KANAL', fetchedAt: new Date(), env: ENV })
}

async function obieg(wf: FakeWfirma, chwila: Date): Promise<void> {
  await runWfirmaQueue(db, { faktury: wf }, { now: chwila })
  await planujAkcje(db, { env: ENV })
  await wyslijZaplanowane(db, ENV, {})
}

describe('data wpłaty ze sklepu (Woo date_paid_gmt)', () => {
  it('wyjątek e-booka: zrealizowane z bramką online bez daty wpłaty → pominięte, bez faktury i pliku, jeden alert na zamówienie', async () => {
    const utworzone = przed(20 * 60_000)
    const z = wooOrderFromApi(surowe(9201, utworzone, { oplacone: null }))
    // status płatności jak dotąd (sklep zamknął zamówienie), sama data pusta
    expect(z.paymentState).toBe('PAID')
    expect(z.paidAt).toBeNull()
    expect(await handleChannelOrder(db, acc, z, NOW)).toBe('POMINIETE')
    expect(await zamowienie(9201)).toBeNull()
    const k = await kopia(9201)
    expect(k.skipReason).toBe('zrealizowane-przed-pierwszym-odczytem')
    expect(k.paidAtChannel).toBeNull()

    const wf = new FakeWfirma()
    await obieg(wf, po(60_000))
    expect(wf.invoices).toHaveLength(0)
    expect(atrapa.maile).toHaveLength(0)
    const a = await alerty()
    expect(a).toHaveLength(1)
    expect(a[0]!.message).toMatch(/9201/)
    expect(a[0]!.message).not.toMatch(/osoba\.testowa|Osoba Testowa/)

    // ponowny odczyt tej samej rewizji i nowa rewizja (np. notatka w sklepie): bez drugiego alertu, dalej pominięte
    expect(await handleChannelOrder(db, acc, z, po(2 * 60_000))).toBe('BEZ_ZMIAN')
    expect(await handleChannelOrder(db, acc, wooOrderFromApi(surowe(9201, utworzone, { oplacone: null, zmienione: po(3 * 60_000) })), po(3 * 60_000))).toBe('POMINIETE')
    expect(await alerty()).toHaveLength(1)
    expect(await zamowienie(9201)).toBeNull()
  })

  it('wyjątek e-booka bez daty wpłaty: błąd bazy przy zapisie pominięcia nie gubi alertu (ponowienie bez duplikatu)', async () => {
    const utworzone = przed(20 * 60_000)
    const z = wooOrderFromApi(surowe(9209, utworzone, { oplacone: null }))
    const rejestr = (globalThis as unknown as { kompletorOrgOfClient: WeakMap<object, unknown> }).kompletorOrgOfClient
    let awaria = true
    const kopie = db.channelOrderSnapshot
    const zepsuty = new Proxy(db, {
      get(t, p) {
        if (p === 'channelOrderSnapshot')
          return new Proxy(kopie, {
            get(k, m) {
              if (m === 'update')
                return (args: { data: Record<string, unknown> }) => {
                  if (awaria && 'skipReason' in args.data) {
                    awaria = false
                    return Promise.reject(new Error('awaria bazy (test)'))
                  }
                  return kopie.update(args as Parameters<typeof kopie.update>[0])
                }
              const v = Reflect.get(k, m, k) as unknown
              return typeof v === 'function' ? (v as (...x: unknown[]) => unknown).bind(k) : v
            },
          })
        const v = Reflect.get(t, p, t) as unknown
        return typeof v === 'function' ? (v as (...x: unknown[]) => unknown).bind(t) : v
      },
    })
    rejestr.set(zepsuty, rejestr.get(db))
    await expect(handleChannelOrder(zepsuty, acc, z, NOW)).rejects.toThrow(/awaria bazy/)
    expect(await alerty()).toHaveLength(1)
    // ponowienie tej samej rewizji po awarii: pominięte, alert dalej jeden
    expect(await handleChannelOrder(db, acc, z, po(60_000))).toBe('POMINIETE')
    expect((await kopia(9209)).skipReason).toBe('zrealizowane-przed-pierwszym-odczytem')
    expect(await alerty()).toHaveLength(1)
  })

  it('wyjątek e-booka z datą wpłaty: w obiegu jak dotąd, data wpłaty zapisana w kopii', async () => {
    const utworzone = przed(20 * 60_000)
    const oplacone = new Date(utworzone.getTime() + 30_000)
    const z = wooOrderFromApi(surowe(9202, utworzone, { oplacone }))
    expect(z.paidAt?.toISOString()).toBe(iso19(oplacone) + '.000Z')
    expect(await handleChannelOrder(db, acc, z, NOW)).toBe('NOWE')
    expect(await zamowienie(9202)).toMatchObject({ status: 'DO_REALIZACJI', paymentState: 'PAID' })
    expect((await kopia(9202)).paidAtChannel?.toISOString()).toBe(iso19(oplacone) + '.000Z')
    await zKlientem(9202)
    const wf = new FakeWfirma()
    await obieg(wf, po(60_000))
    expect(wf.invoices).toHaveLength(1)
    expect(atrapa.maile).toHaveLength(1)
    expect(await alerty()).toHaveLength(0)
  })

  it('zwykła ścieżka: zamówienie w rdzeniu, sklep zamyka je bez daty wpłaty → opłacone jak dotąd (faktura i plik raz), jeden alert na zamówienie', async () => {
    const utworzone = przed(20 * 60_000)
    expect(await handleChannelOrder(db, acc, wooOrderFromApi(surowe(9203, utworzone, { status: 'pending' })), NOW)).toBe('NOWE')
    expect(await zamowienie(9203)).toMatchObject({ paymentState: 'UNPAID' })
    await zKlientem(9203)

    const bezWplaty = wooOrderFromApi(surowe(9203, utworzone, { status: 'completed', zmienione: po(60_000) }))
    expect(bezWplaty).toMatchObject({ paymentState: 'PAID', paidAt: null })
    await handleChannelOrder(db, acc, bezWplaty, po(2 * 60_000))
    expect(await zamowienie(9203)).toMatchObject({ paymentState: 'PAID' })
    const wf = new FakeWfirma()
    await obieg(wf, po(3 * 60_000))
    await obieg(wf, po(4 * 60_000))
    expect(wf.invoices).toHaveLength(1)
    expect(await db.digitalDelivery.count()).toBe(1)
    const a = await alerty()
    expect(a).toHaveLength(1)
    expect(a[0]!.message).toMatch(/9203/)
    expect(a[0]!.message).not.toMatch(/osoba\.testowa|Osoba Testowa/)

    // kolejna rewizja bez daty (np. notatka w sklepie): bez drugiego alertu, bez drugiej faktury
    await handleChannelOrder(db, acc, wooOrderFromApi(surowe(9203, utworzone, { status: 'completed', zmienione: po(5 * 60_000) })), po(5 * 60_000))
    await obieg(wf, po(6 * 60_000))
    expect(wf.invoices).toHaveLength(1)
    expect(await db.digitalDelivery.count()).toBe(1)
    expect(await alerty()).toHaveLength(1)
    await expectInvariants(db)
  })

  it('zamówienie z towarem w realizacji bez daty wpłaty (bramka online): nowe → jak z datą wpłaty (opłacone, poza „Nowe”), bez terminów, przypomnienia i anulowania', async () => {
    const utworzone = przed(20 * 60_000)
    const z = wooOrderFromApi(surowe(9210, utworzone, { status: 'processing', oferta: TOWAR_OFERTA }))
    expect(z).toMatchObject({ paymentState: 'PAID', paidAt: null, paymentOnlineInProgress: false })
    expect(z.warnings.join(' ')).not.toMatch(/wpłat/)
    // bliźniak z datą wpłaty: ten sam wynik w rdzeniu (data nie zmienia ścieżki zamówienia z towarem)
    const zData = wooOrderFromApi(surowe(9212, utworzone, { status: 'processing', oferta: TOWAR_OFERTA, oplacone: new Date(utworzone.getTime() + 30_000) }))
    expect(zData.paymentState).toBe('PAID')
    expect(await handleChannelOrder(db, acc, z, NOW)).toBe('NOWE')
    expect(await handleChannelOrder(db, acc, zData, NOW)).toBe('NOWE')
    const bez = (await zamowienie(9210))!
    const zData2 = (await zamowienie(9212))!
    expect(bez).toMatchObject({ paymentState: 'PAID', reservationDeadline: null, remindAt: null, reminderSentAt: null })
    expect(['NOWE', 'ANULOWANE']).not.toContain(bez.status)
    expect(bez.status).toBe(zData2.status)
    await zKlientem(9210)
    await runReservationExpiry(db, { now: po(30 * 24 * 3600_000) })
    await planujAkcje(db, { env: ENV })
    await wyslijZaplanowane(db, ENV, {})
    expect(await zamowienie(9210)).toMatchObject({ status: bez.status, paymentState: 'PAID', reminderSentAt: null, cancelReason: null })
    expect(atrapa.maile.filter((m) => /brak p(ł|l)atno/i.test(JSON.stringify(m)))).toHaveLength(0)
    expect(await alerty()).toHaveLength(0)
    await expectInvariants(db)
  })

  it('zamówienie z towarem: oczekujące na płatność → w realizacji bez daty wpłaty → opłacone jak z datą wpłaty, bez anulowania', async () => {
    const utworzone = przed(20 * 60_000)
    expect(await handleChannelOrder(db, acc, wooOrderFromApi(surowe(9211, utworzone, { status: 'pending', oferta: TOWAR_OFERTA })), NOW)).toBe('NOWE')
    expect(await zamowienie(9211)).toMatchObject({ paymentState: 'UNPAID' })
    await zKlientem(9211)
    // bliźniak: to samo przejście z datą wpłaty
    expect(await handleChannelOrder(db, acc, wooOrderFromApi(surowe(9213, utworzone, { status: 'pending', oferta: TOWAR_OFERTA })), NOW)).toBe('NOWE')
    const w = wooOrderFromApi(surowe(9211, utworzone, { status: 'processing', oferta: TOWAR_OFERTA, zmienione: po(60_000) }))
    expect(w).toMatchObject({ paymentState: 'PAID', paidAt: null })
    await handleChannelOrder(db, acc, w, po(2 * 60_000))
    await handleChannelOrder(db, acc, wooOrderFromApi(surowe(9213, utworzone, { status: 'processing', oferta: TOWAR_OFERTA, oplacone: po(30_000), zmienione: po(60_000) })), po(2 * 60_000))
    const bez = (await zamowienie(9211))!
    const zData = (await zamowienie(9213))!
    expect(bez).toMatchObject({ paymentState: 'PAID', reservationDeadline: null })
    expect(['NOWE', 'ANULOWANE']).not.toContain(bez.status)
    expect(bez.status).toBe(zData.status)
    expect(bez.flags).toEqual(zData.flags)
    await runReservationExpiry(db, { now: po(30 * 24 * 3600_000) })
    await planujAkcje(db, { env: ENV })
    await wyslijZaplanowane(db, ENV, {})
    expect(await zamowienie(9211)).toMatchObject({ status: bez.status, paymentState: 'PAID', cancelReason: null })
    expect(atrapa.maile.filter((m) => /brak p(ł|l)atno/i.test(JSON.stringify(m)))).toHaveLength(0)
    expect(await alerty()).toHaveLength(0)
    await expectInvariants(db)
  })

  it('przelew tradycyjny i czek w realizacji bez daty wpłaty: opłacone jak dotąd, bez alertu; pobranie bez zmian', async () => {
    const utworzone = przed(20 * 60_000)
    expect(wooOrderFromApi(surowe(9204, utworzone, { status: 'processing', metoda: 'bacs' })).paymentState).toBe('PAID')
    expect(wooOrderFromApi(surowe(9205, utworzone, { status: 'completed', metoda: 'cheque' })).paymentState).toBe('PAID')
    expect(wooOrderFromApi(surowe(9206, utworzone, { status: 'processing', metoda: 'cod' })).paymentState).toBe('COD')
    expect(await handleChannelOrder(db, acc, wooOrderFromApi(surowe(9204, utworzone, { status: 'processing', metoda: 'bacs' })), NOW)).toBe('NOWE')
    expect(await zamowienie(9204)).toMatchObject({ paymentState: 'PAID' })
    expect(await alerty()).toHaveLength(0)
  })

  it('zamówienie opłacone w rdzeniu wcześniej: nowa rewizja bez daty wpłaty nie cofa opłacenia i nie robi drugiej faktury ani alertu', async () => {
    const utworzone = przed(20 * 60_000)
    const oplacone = new Date(utworzone.getTime() + 30_000)
    expect(await handleChannelOrder(db, acc, wooOrderFromApi(surowe(9207, utworzone, { status: 'processing', oplacone })), NOW)).toBe('NOWE')
    await zKlientem(9207)
    const wf = new FakeWfirma()
    await obieg(wf, po(60_000))
    expect(wf.invoices).toHaveLength(1)
    await handleChannelOrder(db, acc, wooOrderFromApi(surowe(9207, utworzone, { status: 'completed', oplacone: null, zmienione: po(2 * 60_000) })), po(2 * 60_000))
    expect(await zamowienie(9207)).toMatchObject({ paymentState: 'PAID' })
    await obieg(wf, po(3 * 60_000))
    expect(wf.invoices).toHaveLength(1)
    expect(await alerty()).toHaveLength(0)
  })

  it('kopia zapisana przed zmianą (bez daty wpłaty w bazie): ten sam odczyt bez zmian, nowa rewizja z datą działa jak dotąd', async () => {
    const utworzone = przed(20 * 60_000)
    const oplacone = new Date(utworzone.getTime() + 30_000)
    const z = wooOrderFromApi(surowe(9208, utworzone, { status: 'processing', oplacone }))
    expect(await handleChannelOrder(db, acc, z, NOW)).toBe('NOWE')
    // stan sprzed migracji: kolumna pusta
    await db.channelOrderSnapshot.updateMany({ where: { externalId: '9208' }, data: { paidAtChannel: null } })
    expect(await handleChannelOrder(db, acc, z, po(60_000))).toBe('BEZ_ZMIAN')
    expect((await kopia(9208)).paidAtChannel).toBeNull()
    await handleChannelOrder(db, acc, wooOrderFromApi(surowe(9208, utworzone, { status: 'completed', oplacone, zmienione: po(2 * 60_000) })), po(2 * 60_000))
    expect((await kopia(9208)).paidAtChannel?.toISOString()).toBe(iso19(oplacone) + '.000Z')
    expect(await zamowienie(9208)).toMatchObject({ paymentState: 'PAID' })
    expect(await alerty()).toHaveLength(0)
  })
})
