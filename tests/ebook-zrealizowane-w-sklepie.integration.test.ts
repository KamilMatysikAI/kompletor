// E-book zamknięty przez sklep, zanim Kompletor go przeczytał: WooCommerce sam ustawia `completed` opłaconemu
// online zamówieniu z samymi produktami „wirtualny + do pobrania”. Takie zamówienie widziane pierwszy raz jako
// zrealizowane trafia do obiegu (faktura usługi, plik, „Odebrane”) tylko gdy jednocześnie: opłacone bramką online,
// same pozycje bez stanu, konto w trybie pracy, złożone w ostatnich 48 h; punkt cięcia konta dalej obowiązuje.
// Każde inne zamówienie zrealizowane przed pierwszym odczytem pomijane jak dotąd. Ścieżka publiczna: prawdziwa mapa
// adaptera (`wooOrderFromApi`) → odczyt kanału (`handleChannelOrder`) → kolejka wFirmy (atrapa) → plan akcji i wysyłka
// do lokalnej atrapy SMTP. Dane fikcyjne, zero połączeń zewnętrznych.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import type { ChannelOrder, OrderRecipient } from '@/lib/adaptery/kontrakt'
import { loadChannelAccounts, type ChannelAccountSettings } from '@/lib/adaptery/konta'
import { wooOrderFromApi } from '@/lib/adaptery/woo'
import { planujAkcje } from '@/lib/akcje/silnik'
import { handleChannelOrder } from '@/lib/cien/odczyt-zamowien'
import { zapiszUstawieniaCyfrowe } from '@/lib/cyfrowe/ustawienia'
import { dodajPlik } from '@/lib/cyfrowe/zasoby'
import { rekordZOdbiorcy } from '@/lib/klienci/rekord'
import { zapiszRekordKlienta } from '@/lib/klienci/zapis'
import { zapiszUstawieniaPoczty, type WejscieUstawien } from '@/lib/poczta/ustawienia'
import { wyslijZaplanowane } from '@/lib/poczta/wysylka'
import { FAKTURA_BL_POMINIETA } from '@/lib/rdzen/faktura-bl'
import { runWfirmaQueue } from '@/lib/rdzen/kolejka-wfirmy'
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
const RULE = 'mail.tresc-cyfrowa'
const USER = 'osoba-testowa'
const ODBIORCA: OrderRecipient = {
  dostawa: { imieNazwisko: 'Ewa Przykładowa', firma: null, ulica: 'ul. Zmyślona', numerDomu: '7', numerLokalu: null, kodPocztowy: '00-002', miasto: 'Testowo', kraj: 'PL', telefon: '+48 500 000 002', email: 'ewa.przykladowa@example.test' },
  punktOdbioru: null,
  faktura: null,
  problemy: [],
}
const EBOOK_OFERTA = 501
const TOWAR_OFERTA = 502
const NIEPOWIAZANA_OFERTA = 503
const H = 3600_000

let atrapa: Atrapa
let acc: ChannelAccountSettings
let ebook: string
// odczyt na zegarze rzeczywistym: plan maili liczy okno od `now` i od daty włączenia modułu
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

const trybKonta = (statusMode: 'PRACA' | 'CIEN') =>
  db.channelConfig.update({ where: { organizationId_channel_channelAccountId: { organizationId: ORG_A, channel: 'WOO', channelAccountId: 'sd' } }, data: { statusMode } })

beforeEach(async () => {
  NOW = new Date()
  await truncateAll(db)
  await seedBase(db)
  atrapa.maile.length = 0
  await trybKonta('PRACA')
  // poczta i moduł plików włączone minutę wstecz (zegar bazy w kontenerze może się rozjeżdżać o ułamki sekund)
  await zapiszUstawieniaPoczty(db, wejsciePoczty(), USER, ENV, przed(60_000))
  await db.$transaction((tx) => zapiszUstawieniaCyfrowe(tx, ORG_A, { wlaczone: true, waznoscDni: 30, limitPobran: 5, znakWodny: false }, { now: przed(60_000) }))
  const p = await db.product.create({ data: { sku: 'EBOOK-ZR-1', kind: 'DIGITAL', unit: 'SZT', nameAccounting: 'Poradnik przykładowy', title: 'Poradnik przykładowy', vatRate: '5' } })
  ebook = p.id
  const plik = await dodajPlik(db, { productId: ebook, fileName: 'Poradnik.pdf', mime: 'application/pdf', bytes: Buffer.from('%PDF-1.4 plik testowy'), actorId: USER }, { env: ENV })
  if (!plik.ok) throw new Error(plik.message)
  await offer(db, 'WOO_SD', String(EBOOK_OFERTA), ebook)
  await offer(db, 'WOO_SD', String(TOWAR_OFERTA), await product(db, 'HERB-ZR-1', 5))
  acc = (await loadChannelAccounts(db)).find((x) => x.channel === 'WOO' && x.channelAccountId === 'sd')!
})

interface Opcje {
  utworzone?: Date
  zmienione?: Date
  metoda?: string
  oplacone?: Date | null
  pozycje?: { oferta: number; qty: number; cena: number }[]
}

/** Zamówienie WC REST v3 w statusie `completed` (fikcyjne, bez danych odbiorcy, bez wysyłki). */
function zrealizowane(id: number, o: Opcje = {}): ChannelOrder {
  return wooOrderFromApi(surowe(id, o.utworzone ?? przed(30 * 60_000), o))
}

/** Surowa odpowiedź sklepu (WC REST v3) dla `zrealizowane`; status do podmiany w teście szkicu. */
function surowe(id: number, utworzone: Date, o: Opcje = {}): Record<string, unknown> {
  const pozycje = o.pozycje ?? [{ oferta: EBOOK_OFERTA, qty: 1, cena: 29.9 }]
  const metoda = o.metoda ?? 'payu'
  return {
    id,
    status: 'completed',
    currency: 'PLN',
    date_created_gmt: iso19(utworzone),
    date_modified_gmt: iso19(o.zmienione ?? new Date(utworzone.getTime() + 60_000)),
    date_paid_gmt: o.oplacone === null ? null : iso19(o.oplacone ?? new Date(utworzone.getTime() + 30_000)),
    total: pozycje.reduce((s, p) => s + p.qty * p.cena, 0).toFixed(2),
    payment_method: metoda,
    payment_method_title: metoda,
    shipping_lines: [],
    line_items: pozycje.map((p, i) => ({ id: i + 1, product_id: p.oferta, variation_id: 0, quantity: p.qty, total: (p.qty * p.cena).toFixed(2), total_tax: '0', meta_data: [] })),
  }
}

const zamowienie = (externalId: number) => db.order.findFirst({ where: { channel: 'WOO', channelAccountId: 'sd', externalId: String(externalId) } })
const kopia = (externalId: number) =>
  db.channelOrderSnapshot.findUniqueOrThrow({ where: { organizationId_channel_channelAccountId_externalId: { organizationId: ORG_A, channel: 'WOO', channelAccountId: 'sd', externalId: String(externalId) } } })

/** Dane klienta przy zamówieniu (w pracy dociąga je odczyt odbiorcy z kanału; tu z atrapy). */
async function zKlientem(externalId: number): Promise<void> {
  const o = await zamowienie(externalId)
  if (!o) throw new Error(`brak zamówienia ${externalId}`)
  await zapiszRekordKlienta(db, o.id, rekordZOdbiorcy(ODBIORCA), { source: 'KANAL', fetchedAt: new Date(), env: ENV })
}

/** Jeden obieg automatów: kolejka wFirmy, plan akcji, wysyłka maili. */
async function obieg(wf: FakeWfirma, chwila: Date): Promise<void> {
  await runWfirmaQueue(db, { faktury: wf }, { now: chwila })
  await planujAkcje(db, { env: ENV })
  await wyslijZaplanowane(db, ENV, {})
}

async function pominiete(externalId: number, powod = 'zrealizowane-przed-pierwszym-odczytem'): Promise<void> {
  expect(await zamowienie(externalId)).toBeNull()
  expect((await kopia(externalId)).skipReason).toBe(powod)
  const wf = new FakeWfirma()
  await obieg(wf, po(60_000))
  expect(wf.invoices).toHaveLength(0)
  expect(atrapa.maile).toHaveLength(0)
}

describe('e-book zrealizowany w sklepie przed pierwszym odczytem', () => {
  it('opłacony e-book: w obiegu, jedna faktura usługi, plik raz, „Odebrane”; drugi odczyt i nowa rewizja bez drugiej faktury i maila', async () => {
    const z = zrealizowane(9101)
    expect(await handleChannelOrder(db, acc, z, NOW)).toBe('NOWE')
    const o = await zamowienie(9101)
    expect(o).toMatchObject({ status: 'DO_REALIZACJI', paymentState: 'PAID', carrier: 'BEZ_WYSYLKI' })
    const k = await kopia(9101)
    expect(k.skipReason).toBeNull()
    expect(k.warnings.join(' ')).toMatch(/zrealizowane w sklepie przed pierwszym odczytem/)
    await zKlientem(9101)

    const wf = new FakeWfirma()
    await obieg(wf, po(60_000))
    expect(wf.invoices).toHaveLength(1)
    expect(wf.invoices[0]!.lines).toEqual([{ productId: ebook, qty: 1, unitGrossGr: 2990, vatRate: '5', service: true }])
    expect((await db.order.findUniqueOrThrow({ where: { id: o!.id } })).status).toBe('ODEBRANE')
    expect(atrapa.maile).toHaveLength(1)
    expect(await db.plannedAction.count({ where: { rule: RULE } })).toBe(1)

    // drugi odczyt tej samej rewizji: bez zmian
    expect(await handleChannelOrder(db, acc, z, po(2 * 60_000))).toBe('BEZ_ZMIAN')
    // nowa rewizja w sklepie (np. notatka po zamknięciu): zamówienie już w rdzeniu, bez drugiej faktury i maila
    await handleChannelOrder(db, acc, zrealizowane(9101, { zmienione: po(3 * 60_000) }), po(4 * 60_000))
    await obieg(wf, po(5 * 60_000))
    await obieg(wf, po(6 * 60_000))
    expect(wf.invoices).toHaveLength(1)
    expect(await db.invoiceAttempt.count({ where: { orderId: o!.id } })).toBe(1)
    expect(atrapa.maile).toHaveLength(1)
    expect(await db.digitalDelivery.count({ where: { orderId: o!.id } })).toBe(1)
    expect(await db.order.count({ where: { channel: 'WOO', externalId: '9101' } })).toBe(1)
    await expectInvariants(db)
  })

  it('zamówienie mieszane (e-book + towar ze stanem): pominięte jak dotąd', async () => {
    expect(await handleChannelOrder(db, acc, zrealizowane(9102, { pozycje: [{ oferta: EBOOK_OFERTA, qty: 1, cena: 29.9 }, { oferta: TOWAR_OFERTA, qty: 1, cena: 12 }] }), NOW)).toBe('POMINIETE')
    await pominiete(9102)
  })

  it('pozycja z ofertą niepowiązaną z produktem: pominięte', async () => {
    expect(await handleChannelOrder(db, acc, zrealizowane(9103, { pozycje: [{ oferta: NIEPOWIAZANA_OFERTA, qty: 1, cena: 29.9 }] }), NOW)).toBe('POMINIETE')
    await pominiete(9103)
  })

  it('nieopłacone: pobranie, przelew tradycyjny bez wpłaty i zamówienie bez metody płatności (założone w panelu sklepu) pominięte', async () => {
    expect(await handleChannelOrder(db, acc, zrealizowane(9104, { metoda: 'cod', oplacone: null }), NOW)).toBe('POMINIETE')
    expect(await handleChannelOrder(db, acc, zrealizowane(9105, { metoda: 'bacs', oplacone: null }), NOW)).toBe('POMINIETE')
    expect(await handleChannelOrder(db, acc, zrealizowane(9106, { metoda: '', oplacone: null }), NOW)).toBe('POMINIETE')
    for (const id of [9104, 9105, 9106]) await pominiete(id)
  })

  it('złożone ponad 48 h temu: pominięte; tuż przed granicą: w obiegu', async () => {
    expect(await handleChannelOrder(db, acc, zrealizowane(9107, { utworzone: przed(48 * H + 60_000) }), NOW)).toBe('POMINIETE')
    await pominiete(9107)
    expect(await handleChannelOrder(db, acc, zrealizowane(9108, { utworzone: przed(47 * H) }), NOW)).toBe('NOWE')
  })

  it('konto w cieniu: pominięte; po przełączeniu na pracę nowa rewizja tej kopii dalej pominięta (mogła być rozliczona poza Kompletorem)', async () => {
    await trybKonta('CIEN')
    acc = (await loadChannelAccounts(db)).find((x) => x.channel === 'WOO' && x.channelAccountId === 'sd')!
    expect(await handleChannelOrder(db, acc, zrealizowane(9109), NOW)).toBe('POMINIETE')
    expect(await zamowienie(9109)).toBeNull()
    expect((await kopia(9109)).skipReason).toBe('zrealizowane-przed-pierwszym-odczytem')

    await trybKonta('PRACA')
    acc = (await loadChannelAccounts(db)).find((x) => x.channel === 'WOO' && x.channelAccountId === 'sd')!
    expect(await handleChannelOrder(db, acc, zrealizowane(9109, { zmienione: po(60_000) }), po(2 * 60_000))).toBe('POMINIETE')
    await pominiete(9109)
  })

  it('pierwszy odczyt jako szkic zamówienia (checkout-draft), potem zrealizowane: w obiegu', async () => {
    const utworzone = przed(10 * 60_000)
    const szkic = wooOrderFromApi({ ...surowe(9112, utworzone), status: 'checkout-draft', date_paid_gmt: null })
    expect(await handleChannelOrder(db, acc, szkic, NOW)).toBe('POMINIETE')
    expect((await kopia(9112)).skipReason).toBe('szkic')
    expect(await handleChannelOrder(db, acc, zrealizowane(9112, { utworzone, zmienione: po(60_000) }), po(2 * 60_000))).toBe('NOWE')
    expect(await zamowienie(9112)).toMatchObject({ status: 'DO_REALIZACJI', carrier: 'BEZ_WYSYLKI' })
  })

  it('złożone przed punktem cięcia konta: pominięte powodem punktu cięcia', async () => {
    const z = zrealizowane(9110, { utworzone: przed(2 * H) })
    expect(await handleChannelOrder(db, acc, z, NOW, { punktCiecia: przed(H) })).toBe('POMINIETE')
    expect(await zamowienie(9110)).toBeNull()
    expect((await kopia(9110)).skipReason).not.toBe('zrealizowane-przed-pierwszym-odczytem')
    expect((await kopia(9110)).skipReason).toBeTruthy()
  })

  it('zamówienie z fakturą z BL: bez drugiej faktury, ślad pominięcia', async () => {
    expect(await handleChannelOrder(db, acc, zrealizowane(9111), NOW)).toBe('NOWE')
    const o = (await zamowienie(9111))!
    await db.order.update({ where: { id: o.id }, data: { blOrderId: 77001 } })
    await db.blInvoiceSnapshot.create({ data: { blInvoiceId: 77001, blOrderId: 77001, number: 'FV/BL/77001', kind: 'normal', dateAdd: przed(H), fetchedAt: przed(H) } })
    const wf = new FakeWfirma()
    await runWfirmaQueue(db, { faktury: wf }, { now: po(60_000) })
    await runWfirmaQueue(db, { faktury: wf }, { now: po(2 * 60_000) })
    expect(wf.invoices).toHaveLength(0)
    expect(await db.invoiceAttempt.count({ where: { orderId: o.id } })).toBe(0)
    expect(await db.orderEvent.count({ where: { orderId: o.id, kind: FAKTURA_BL_POMINIETA } })).toBe(1)
  })
})
