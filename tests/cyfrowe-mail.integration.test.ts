// Mail „Pliki do pobrania” z planu akcji: opłacone zamówienie z produktem bez stanu, który ma plik, dostaje link
// w najbliższym przebiegu planu i wysyłki, niezależnie od statusu paczki (zamówienie mieszane też). Moduł wyłączony,
// pozycja bez pliku i nieopłacone = nic; anulowanie gasi link; „Wyślij ponownie” daje nowy plan i nowy link. Token
// nie trafia jawnie do planu ani do historii wysyłki. Wysyłka tylko do lokalnej atrapy SMTP (127.0.0.1), dane fikcyjne.
import type { PrismaClient } from '@prisma/client'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { OrderRecipient } from '@/lib/adaptery/kontrakt'
import { podgladPlanu } from '@/lib/akcje/panel'
import { planujAkcje } from '@/lib/akcje/silnik'
import { ALERT_LINK_NIEPRZYWROCONY, przedluz, sprzatajTokeny, wyslijPonownie, ZDARZENIE_UNIEWAZNIONE, ZDARZENIE_WYSLANE } from '@/lib/cyfrowe/dostarczenia'
import { cyfroweKarty, POWOD_BEZ_TOKENU } from '@/lib/cyfrowe/karta'
import { BEZ_SZYFROGRAMU } from '@/lib/cyfrowe/token'
import { sprawdzToken } from '@/lib/cyfrowe/pobranie'
import { skrotTokenu } from '@/lib/cyfrowe/token'
import { zapiszUstawieniaCyfrowe } from '@/lib/cyfrowe/ustawienia'
import { archiwizuj, dodajPlik } from '@/lib/cyfrowe/zasoby'
import { rekordZOdbiorcy } from '@/lib/klienci/rekord'
import { zapiszRekordKlienta } from '@/lib/klienci/zapis'
import { zapiszUstawieniaPoczty, type WejscieUstawien } from '@/lib/poczta/ustawienia'
import { wyslijZaplanowane } from '@/lib/poczta/wysylka'
import { beginInvoice, completeInvoice, failInvoice, packOrder } from '@/lib/rdzen/rozchod'
import { cancelOrder, ingestOrder } from '@/lib/rdzen/zamowienia'
import { ORG_A, ORG_B, testDb, testSystemDb, truncateAll } from './db'
import { order, product, seedBase } from './rdzen-fixtures'
import { rozloz, uruchomAtrape, type Atrapa } from './smtp-atrapa'

const a = testDb()
const b = testDb({ organizationId: ORG_B })
const sys = testSystemDb()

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
const EMAIL = 'anna.testowa@example.test'
const PDF = Buffer.from('%PDF-1.4 plik testowy')
const ODBIORCA: OrderRecipient = {
  dostawa: { imieNazwisko: 'Anna Testowa', firma: null, ulica: 'ul. Fikcyjna', numerDomu: '3', numerLokalu: null, kodPocztowy: '00-001', miasto: 'Testowo', kraj: 'PL', telefon: '+48 500 000 001', email: EMAIL },
  punktOdbioru: null,
  faktura: null,
  problemy: [],
}
const TOKEN_RE = /\/pobierz\/([A-Za-z0-9_-]{43})/

let atrapa: Atrapa

beforeAll(async () => {
  atrapa = await uruchomAtrape({ login: 'kompletor', haslo: 'haslo-atrapy' })
})
afterAll(async () => {
  await atrapa.zamknij()
  await a.$disconnect()
  await b.$disconnect()
})
beforeEach(async () => {
  await truncateAll()
  await seedBase(a)
  await seedBase(b)
  atrapa.maile.length = 0
  for (const [db, org] of [[a, ORG_A], [b, ORG_B]] as const) {
    await db.warehouse.updateMany({ data: { stockSource: 'KOMPLETOR', wfirmaWarehouseId: null } })
    await db.channelConfig.update({ where: { organizationId_channel_channelAccountId: { organizationId: org, channel: 'WOO', channelAccountId: 'sd' } }, data: { statusMode: 'PRACA' } })
  }
})

function wejscie(): WejscieUstawien {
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
    nadawcy: { 'WOO:sd': { nazwaSklepu: 'Sklep Żółwik', email: 'sklep@example.com', odpowiedzDo: 'kontakt@example.com', kolor: '#2f6b3a', odbiorAdres: '', odbiorGodziny: '' } },
  }
}
const skonfiguruj = () => zapiszUstawieniaPoczty(a, wejscie(), USER, ENV, new Date(Date.now() - 60_000))
const plan = () => planujAkcje(a, { env: ENV })
const wyslij = () => wyslijZaplanowane(a, ENV, {})
const plany = () => a.plannedAction.findMany({ where: { rule: RULE }, orderBy: { createdAt: 'asc' } })
// data włączenia minutę wstecz: zegar bazy w kontenerze może się rozjeżdżać z zegarem testu o ułamki sekund
const wlaczModul = (db: PrismaClient = a, org = ORG_A, now = new Date(Date.now() - 60_000)) =>
  db.$transaction((tx) => zapiszUstawieniaCyfrowe(tx, org, { wlaczone: true, waznoscDni: 30, limitPobran: 5, znakWodny: false }, { now }))

let nr = 0
/** Produkt bez stanu; `zPlikiem` = z przypiętym PDF. */
async function cyfrowy(zPlikiem = true, db: PrismaClient = a) {
  nr++
  const p = await db.product.create({ data: { sku: `CYF-M-${nr}`, kind: 'DIGITAL', unit: 'SZT', nameAccounting: `Poradnik testowy ${nr}`, title: `Poradnik testowy ${nr}`, vatRate: '5' } })
  if (zPlikiem) {
    const r = await dodajPlik(db, { productId: p.id, fileName: 'Poradnik.pdf', mime: 'application/pdf', bytes: PDF, actorId: USER }, { env: ENV })
    if (!r.ok) throw new Error(r.message)
  }
  return p.id
}

/** Zamówienie z kanału z danymi klienta; zwraca id i wejście (do ponownego przyjęcia z nową rewizją). */
async function przyjmij(linie: { productId: string; qty: number }[], p: { paymentState?: 'PAID' | 'UNPAID'; paczka?: boolean } = {}, db: PrismaClient = a) {
  // sam plik: metoda dostawy bez przewoźnika (zamówienie bez wysyłki); z towarem: metoda przewoźnika z fikstury
  const wej = order(linie, { paymentState: p.paymentState ?? 'PAID', paymentMethod: 'przelew', ...(p.paczka ? {} : { deliveryMethod: 'Dostawa elektroniczna (test)' }) })
  const r = await ingestOrder(db, wej)
  const id = r.orderId!
  await zapiszRekordKlienta(db, id, rekordZOdbiorcy(ODBIORCA), { source: 'KANAL', fetchedAt: new Date(), env: ENV })
  return { id, wej }
}

const tokenZMaila = (i: number) => {
  const m = rozloz(atrapa.maile[i]!.surowy)
  const t = TOKEN_RE.exec(m.tekst)?.[1]
  if (!t) throw new Error('mail bez linku do pobrania')
  return { mail: m, token: t }
}

describe('mail z linkiem po wpłacie', () => {
  it('samo cyfrowe opłacone: plan, wysyłka, link działa, sentAt ustawione, drugi przebieg nic nie planuje ani nie wysyła', async () => {
    await skonfiguruj()
    await wlaczModul()
    const { id } = await przyjmij([{ productId: await cyfrowy(), qty: 1 }])
    expect((await plan()).nowe[RULE]).toBe(1)
    const [p] = await plany()
    expect(p).toMatchObject({ targetId: id, mode: 'PRACA', state: 'PLANNED' })
    expect(p!.occasion).toMatch(/^link:[\w-]+:[0-9a-f]{12}$/)

    expect((await wyslij()).sent).toBe(1)
    expect(atrapa.maile).toHaveLength(1)
    const { mail, token } = tokenZMaila(0)
    expect(mail.temat).toMatch(/^Pliki do pobrania z zamówienia /)
    expect(mail.tekst).toContain('Pliki można pobrać 5 razy')
    expect(mail.tekst).toContain(`https://panel.example.com/pobierz/${token}`)
    expect(mail.tekst).not.toContain('w paczce')
    const d = await a.digitalDelivery.findFirstOrThrow({ where: { orderId: id } })
    expect(d.tokenHash).toBe(skrotTokenu(token))
    expect(d.sentAt).not.toBeNull()
    expect(d.sealedToken).toBeNull()
    expect(await a.orderEvent.count({ where: { orderId: id, kind: ZDARZENIE_WYSLANE } })).toBe(1)
    expect((await plany())[0]!.state).toBe('DONE')

    // token jawnie ani jego skrót nie leżą w planie ani w historii wysyłki
    const zapisy = JSON.stringify([await a.plannedAction.findMany(), await a.mailDelivery.findMany()])
    expect(zapisy).not.toContain(token)
    expect(zapisy).not.toContain(d.tokenHash)

    expect((await plan()).nowe[RULE]).toBe(0)
    expect((await wyslij()).sent).toBe(0)
    expect(atrapa.maile).toHaveLength(1)
  })

  it('zamówienie mieszane w „Do realizacji”: plik od razu mimo niespakowanej paczki, paczka bez zmian', async () => {
    await skonfiguruj()
    await wlaczModul()
    const towar = await product(a, 'HERB-CYF-1', 5)
    const { id } = await przyjmij([
      { productId: towar, qty: 1 },
      { productId: await cyfrowy(), qty: 1 },
    ], { paczka: true })
    expect((await a.order.findUniqueOrThrow({ where: { id } })).status).toBe('DO_REALIZACJI')
    expect((await plan()).nowe[RULE]).toBe(1)
    expect((await wyslij()).sent).toBe(1)
    expect(tokenZMaila(0).mail.tekst).toContain('wyślemy osobno, w paczce')
    expect((await a.order.findUniqueOrThrow({ where: { id } })).status).toBe('DO_REALIZACJI')
    // jedna pozycja cyfrowa = jedno dostarczenie; towar bez linku
    expect(await a.digitalDelivery.count({ where: { orderId: id } })).toBe(1)
  })

  it('nieopłacone: nic; po opłaceniu (nowa rewizja z kanału) plan w najbliższym przebiegu', async () => {
    await skonfiguruj()
    await wlaczModul()
    const { id, wej } = await przyjmij([{ productId: await cyfrowy(), qty: 1 }], { paymentState: 'UNPAID' })
    expect((await plan()).nowe[RULE]).toBe(0)
    expect(await a.digitalDelivery.count()).toBe(0)
    await ingestOrder(a, { ...wej, externalRevision: '2', paymentState: 'PAID' })
    expect((await a.order.findUniqueOrThrow({ where: { id } })).paymentState).toBe('PAID')
    expect((await plan()).nowe[RULE]).toBe(1)
    expect((await wyslij()).sent).toBe(1)
  })

  it('pozycja bez pliku: nic (jak przed modułem)', async () => {
    await skonfiguruj()
    await wlaczModul()
    await przyjmij([{ productId: await cyfrowy(false), qty: 1 }])
    expect((await plan()).nowe[RULE]).toBe(0)
    expect(await a.digitalDelivery.count()).toBe(0)
    expect(await plany()).toHaveLength(0)
  })

  it('moduł wyłączony: bez planu, bez linków i bez klucza reguły w wyniku', async () => {
    await skonfiguruj()
    await przyjmij([{ productId: await cyfrowy(), qty: 1 }])
    const w = await plan()
    expect(Object.keys(w.nowe)).not.toContain(RULE)
    expect(await a.digitalDelivery.count()).toBe(0)
    expect(await plany()).toHaveLength(0)
  })

  it('konto w podglądzie: plan „wysłałbym” bez tworzenia linku, nic nie wychodzi', async () => {
    await skonfiguruj()
    await wlaczModul()
    await a.channelConfig.update({ where: { organizationId_channel_channelAccountId: { organizationId: ORG_A, channel: 'WOO', channelAccountId: 'sd' } }, data: { statusMode: 'CIEN' } })
    await przyjmij([{ productId: await cyfrowy(), qty: 1 }])
    expect((await plan()).nowe[RULE]).toBe(1)
    expect((await plany())[0]).toMatchObject({ mode: 'SUCHO', occasion: expect.stringMatching(/^podglad:/) })
    expect(await a.digitalDelivery.count()).toBe(0)
    expect((await plan()).nowe[RULE]).toBe(0)
    expect((await wyslij()).sent).toBe(0)
  })

  it('druga firma nie widzi planów ani linków pierwszej', async () => {
    await skonfiguruj()
    await wlaczModul()
    await przyjmij([{ productId: await cyfrowy(), qty: 1 }])
    await plan()
    expect(await b.digitalDelivery.count()).toBe(0)
    expect(await b.plannedAction.count({ where: { rule: RULE } })).toBe(0)
    expect((await planujAkcje(b, { env: ENV })).nowe[RULE]).toBeUndefined()
  })
})

describe('anulowanie i ponowne wysłanie', () => {
  it('anulowanie po wysłaniu gasi link; anulowanie przed wysyłką = mail pominięty', async () => {
    await skonfiguruj()
    await wlaczModul()
    const e = await cyfrowy()
    const wyslane = await przyjmij([{ productId: e, qty: 1 }])
    const czeka = await przyjmij([{ productId: e, qty: 1 }])
    expect((await plan()).nowe[RULE]).toBe(2)
    // drugie zamówienie anulowane zanim poczta ruszyła
    await cancelOrder(a, czeka.id)
    expect((await wyslij()).sent).toBe(1)
    expect(atrapa.maile).toHaveLength(1)
    const pominiety = (await plany()).find((p) => p.targetId === czeka.id)!
    expect(pominiety.state).toBe('SKIPPED')
    expect((await a.digitalDelivery.findFirstOrThrow({ where: { orderId: czeka.id } })).revokedAt).not.toBeNull()

    await cancelOrder(a, wyslane.id)
    const d = await a.digitalDelivery.findFirstOrThrow({ where: { orderId: wyslane.id } })
    expect(d.revokedAt).not.toBeNull()
    expect(await a.orderEvent.count({ where: { orderId: wyslane.id, kind: ZDARZENIE_UNIEWAZNIONE } })).toBe(1)
    expect((await plan()).nowe[RULE]).toBe(0)
  })

  it('anulowanie odłożone (faktura w drodze): mail czeka, link gaśnie dopiero przy faktycznym anulowaniu, w obu torach', async () => {
    await skonfiguruj()
    await wlaczModul()
    // faktura z magazynu programu do faktur: w drodze wstrzymuje anulowanie
    await a.warehouse.updateMany({ data: { stockSource: 'WFIRMA', wfirmaWarehouseId: '999001' } })
    const e = await cyfrowy()
    const poFakturze = await przyjmij([{ productId: e, qty: 1 }])
    const bezFaktury = await przyjmij([{ productId: e, qty: 1 }])
    expect((await plan()).nowe[RULE]).toBe(2)
    const proby: string[] = []
    for (const o of [poFakturze, bezFaktury]) {
      await packOrder(a, o.id)
      const p = await beginInvoice(a, o.id)
      if (p.outcome !== 'START') throw new Error(p.outcome)
      proby.push(p.attemptId)
      expect(await cancelOrder(a, o.id)).not.toBe('ANULOWANE')
    }
    expect(await a.order.count({ where: { pendingAction: { startsWith: 'CANCEL' } } })).toBe(2)
    // w toku: mail czeka, linki działają dalej, nowy przebieg planu nic nie dokłada
    const w = await wyslij()
    expect(w.sent).toBe(0)
    expect(w.waiting).toBe(2)
    expect(await a.digitalDelivery.count({ where: { revokedAt: { not: null } } })).toBe(0)
    expect((await plan()).nowe[RULE]).toBe(0)
    // faktura weszła → anulowanie po fakturze; faktura nieudana → anulowanie przed fakturą
    await completeInvoice(a, proby[0]!, 'FV/9', {})
    await failInvoice(a, proby[1]!, 'odmowa programu do faktur (test)', { definite: true })
    for (const o of [poFakturze, bezFaktury]) {
      expect((await a.order.findUniqueOrThrow({ where: { id: o.id } })).status).toBe('ANULOWANE')
      expect((await a.digitalDelivery.findFirstOrThrow({ where: { orderId: o.id } })).revokedAt).not.toBeNull()
      expect(await a.orderEvent.count({ where: { orderId: o.id, kind: ZDARZENIE_UNIEWAZNIONE } })).toBe(1)
    }
    expect(atrapa.maile).toHaveLength(0)
  })

  it('„Wyślij ponownie”: nowy token, nowy plan i drugi mail; stary link już nie pasuje', async () => {
    await skonfiguruj()
    await wlaczModul()
    const { id } = await przyjmij([{ productId: await cyfrowy(), qty: 1 }])
    await plan()
    await wyslij()
    const pierwszy = tokenZMaila(0).token
    const d = await a.digitalDelivery.findFirstOrThrow({ where: { orderId: id } })
    const r = await wyslijPonownie(a, d.id, { actorId: USER, env: ENV })
    expect(r.ok).toBe(true)
    expect((await plan()).nowe[RULE]).toBe(1)
    expect(await plany()).toHaveLength(2)
    expect((await wyslij()).sent).toBe(1)
    const drugi = tokenZMaila(1).token
    expect(drugi).not.toBe(pierwszy)
    const po = await a.digitalDelivery.findFirstOrThrow({ where: { id: d.id } })
    expect(po.tokenHash).toBe(skrotTokenu(drugi))
    expect(po.tokenHash).not.toBe(skrotTokenu(pierwszy))
    expect(po.sentAt).not.toBeNull()
    // trzeci przebieg: nic nowego
    expect((await plan()).nowe[RULE]).toBe(0)
    const zapisy = JSON.stringify([await a.plannedAction.findMany(), await a.mailDelivery.findMany()])
    expect(zapisy).not.toContain(pierwszy)
    expect(zapisy).not.toContain(drugi)
  })

  it('dane klienta jeszcze niepobrane: link czeka, token nie jest zużyty', async () => {
    await skonfiguruj()
    await wlaczModul()
    const wej = order([{ productId: await cyfrowy(), qty: 1 }], { paymentState: 'PAID', paymentMethod: 'przelew', deliveryMethod: 'Dostawa elektroniczna (test)' })
    const id = (await ingestOrder(a, wej)).orderId!
    expect((await plan()).nowe[RULE]).toBe(1)
    const w = await wyslij()
    expect(w.sent).toBe(0)
    const d = await a.digitalDelivery.findFirstOrThrow({ where: { orderId: id } })
    expect(d.sentAt).toBeNull()
    expect(d.sealedToken).not.toBeNull()
  })
})

describe('poprawki: granica „od kiedy”, przywrócenie po anulowaniu, plik niedostarczony', () => {
  afterEach(() => {
    vi.unstubAllEnvs()
  })
  const sprawdz = (token: string) => sprawdzToken(token, { sys: () => sys, orgDb: () => a, env: ENV, log: () => {} })

  it('włączenie modułu i dopięcie pliku nie wysyłają linków do wcześniejszych zamówień; zamówienie po obu dostaje', async () => {
    await skonfiguruj()
    const e = await cyfrowy()
    // zamówienie sprzed włączenia modułu (przy włączonym planie przebieg je widzi, bo zmieniło się w ostatnich 7 dniach)
    const przedModulem = await przyjmij([{ productId: e, qty: 1 }])
    await a.order.update({ where: { id: przedModulem.id }, data: { createdAt: new Date(Date.now() - 3600_000) } })
    await wlaczModul(a, ORG_A, new Date(Date.now() - 1800_000))
    // produkt, do którego plik dopięto po złożeniu zamówienia
    const bezPliku = await cyfrowy(false)
    const przedPlikiem = await przyjmij([{ productId: bezPliku, qty: 1 }])
    await a.order.update({ where: { id: przedPlikiem.id }, data: { createdAt: new Date(Date.now() - 600_000) } })
    const r = await dodajPlik(a, { productId: bezPliku, fileName: 'Poradnik.pdf', mime: 'application/pdf', bytes: PDF, actorId: USER }, { env: ENV })
    if (!r.ok) throw new Error(r.message)
    expect((await plan()).nowe[RULE]).toBe(0)
    expect(await a.digitalDelivery.count()).toBe(0)
    // nowe zamówienie po włączeniu i po dopięciu pliku: link i mail
    const po = await przyjmij([{ productId: bezPliku, qty: 1 }, { productId: e, qty: 1 }])
    expect((await plan()).nowe[RULE]).toBe(2)
    expect((await plany()).every((p) => p.targetId === po.id)).toBe(true)
    expect((await wyslij()).sent).toBe(2)
  })

  it('podmiana pliku między złożeniem zamówienia a wpłatą: plan, mail i link do nowego pliku', async () => {
    await skonfiguruj()
    await wlaczModul(a, ORG_A, new Date(Date.now() - 3600_000))
    const e = await cyfrowy()
    const stary = await a.digitalAsset.findFirstOrThrow({ where: { productId: e } })
    await a.digitalAsset.update({ where: { id: stary.id }, data: { createdAt: new Date(Date.now() - 1800_000) } })
    const { id, wej } = await przyjmij([{ productId: e, qty: 1 }], { paymentState: 'UNPAID' })
    await a.order.update({ where: { id }, data: { createdAt: new Date(Date.now() - 600_000) } })
    // nowy plik i archiwizacja starego po złożeniu zamówienia
    const nowy = await dodajPlik(a, { productId: e, fileName: 'Poradnik poprawiony.pdf', mime: 'application/pdf', bytes: PDF, actorId: USER }, { env: ENV })
    if (!nowy.ok) throw new Error(nowy.message)
    expect(await archiwizuj(a, stary.id, USER)).toBe(true)
    await ingestOrder(a, { ...wej, externalRevision: '2', paymentState: 'PAID' })
    expect((await plan()).nowe[RULE]).toBe(1)
    expect((await wyslij()).sent).toBe(1)
    expect(await sprawdz(tokenZMaila(0).token)).toMatchObject({ ok: true, pliki: [{ id: nowy.zasob.id, nazwa: 'Poradnik poprawiony.pdf' }] })
  })

  it('zamówienie opłacone przywrócone w kanale po anulowaniu: nowy link, nowy plan i mail; stary link nie działa', async () => {
    vi.stubEnv('APP_ENCRYPTION_KEY', ENV.APP_ENCRYPTION_KEY)
    await skonfiguruj()
    await wlaczModul()
    const { id, wej } = await przyjmij([{ productId: await cyfrowy(), qty: 1 }])
    await plan()
    expect((await wyslij()).sent).toBe(1)
    const stary = tokenZMaila(0).token
    expect((await sprawdz(stary)).ok).toBe(true)
    await ingestOrder(a, { ...wej, externalRevision: '2', eventKey: undefined, cancelled: true })
    expect((await a.order.findUniqueOrThrow({ where: { id } })).status).toBe('ANULOWANE')
    expect((await sprawdz(stary)).ok).toBe(false)
    await ingestOrder(a, { ...wej, externalRevision: '3', eventKey: undefined, cancelled: false })
    expect((await a.order.findUniqueOrThrow({ where: { id } })).status).not.toBe('ANULOWANE')
    expect(await a.digitalDelivery.findFirstOrThrow({ where: { orderId: id } })).toMatchObject({ revokedAt: null, sentAt: null, downloads: 0 })
    expect((await plan()).nowe[RULE]).toBe(1)
    expect((await wyslij()).sent).toBe(1)
    const nowy = tokenZMaila(1).token
    expect(nowy).not.toBe(stary)
    expect((await sprawdz(nowy)).ok).toBe(true)
    expect((await sprawdz(stary)).ok).toBe(false)
    expect(await a.alert.count({ where: { kind: ALERT_LINK_NIEPRZYWROCONY } })).toBe(0)
  })

  it('przywrócenie bez klucza sekretów: zamówienie wraca, link zostaje unieważniony, alert dla biura', async () => {
    await skonfiguruj()
    await wlaczModul()
    const { id, wej } = await przyjmij([{ productId: await cyfrowy(), qty: 1 }])
    await plan()
    await ingestOrder(a, { ...wej, externalRevision: '2', eventKey: undefined, cancelled: true })
    vi.stubEnv('APP_ENCRYPTION_KEY', '')
    vi.stubEnv('APP_ENCRYPTION_KEYS', '')
    await ingestOrder(a, { ...wej, externalRevision: '3', eventKey: undefined, cancelled: false })
    expect((await a.order.findUniqueOrThrow({ where: { id } })).status).not.toBe('ANULOWANE')
    expect((await a.digitalDelivery.findFirstOrThrow({ where: { orderId: id } })).revokedAt).not.toBeNull()
    expect(await a.alert.count({ where: { kind: ALERT_LINK_NIEPRZYWROCONY, ref: id } })).toBe(1)
  })

  it('klient bez adresu e-mail: błąd z alertem „Plik niedostarczony”, karta pokazuje powód i „Wyślij ponownie”', async () => {
    await skonfiguruj()
    await wlaczModul()
    const wej = order([{ productId: await cyfrowy(), qty: 1 }], { paymentState: 'PAID', paymentMethod: 'przelew', deliveryMethod: 'Dostawa elektroniczna (test)' })
    const id = (await ingestOrder(a, wej)).orderId!
    const bezAdresu: OrderRecipient = { ...ODBIORCA, dostawa: { ...ODBIORCA.dostawa!, email: null } }
    await zapiszRekordKlienta(a, id, rekordZOdbiorcy(bezAdresu), { source: 'KANAL', fetchedAt: new Date(), env: ENV })
    expect((await plan()).nowe[RULE]).toBe(1)
    const w = await wyslij()
    expect(w).toMatchObject({ sent: 0, failed: 1 })
    expect(atrapa.maile).toHaveLength(0)
    const wpis = await a.mailDelivery.findFirstOrThrow({ where: { kind: 'tresc-cyfrowa' } })
    expect(wpis).toMatchObject({ state: 'FAILED', nextAttemptAt: null })
    expect(wpis.lastError).toContain('Plik niedostarczony: brak adresu e-mail w danych klienta')
    const al = await a.alert.findFirstOrThrow({ where: { kind: 'POCZTA_BLAD', ref: id } })
    expect(al.message).toContain('Plik niedostarczony: brak adresu e-mail w danych klienta')
    // karta: powód z zapisu poczty i przycisk, bo sam mail już nie wyjdzie
    const o = await a.order.findUniqueOrThrow({ where: { id } })
    const k = await cyfroweKarty(a, o, 'PRACA', { env: ENV })
    expect(k.linki[0]!.stan).toMatchObject({ rodzaj: 'czeka', ton: 'blad', wyslijPonownie: true })
    expect(k.linki[0]!.stan.tekst).toContain('Plik niedostarczony: brak adresu e-mail w danych klienta')
    // kolejny przebieg nie ponawia i nie dubluje alertu
    expect((await wyslij()).failed).toBe(0)
    expect(await a.alert.count({ where: { kind: 'POCZTA_BLAD', ref: id } })).toBe(1)
    // biuro uzupełnia adres i klika „Wyślij ponownie”: nowy plan i mail
    await zapiszRekordKlienta(a, id, rekordZOdbiorcy(ODBIORCA), { source: 'KANAL', fetchedAt: new Date(), env: ENV })
    const d = await a.digitalDelivery.findFirstOrThrow({ where: { orderId: id } })
    // alert innego maila tego zamówienia nie ma nic wspólnego z linkiem i zostaje otwarty
    await a.alert.create({ data: { kind: 'POCZTA_BLAD', ref: id, message: 'Mail „Zamówienie wysłane” nie wyszedł: test', dedupeKey: 'poczta:inny-wpis:POCZTA_BLAD' } })
    expect((await wyslijPonownie(a, d.id, { actorId: USER, env: ENV })).ok).toBe(true)
    expect((await plan()).nowe[RULE]).toBe(1)
    expect((await wyslij()).sent).toBe(1)
    expect(atrapa.maile).toHaveLength(1)
    // mail z linkiem wyszedł: alert „Plik niedostarczony” tego linku zamknięty, inny alert otwarty
    expect((await a.alert.findFirstOrThrow({ where: { kind: 'POCZTA_BLAD', ref: id, message: { contains: 'Plik niedostarczony' } } })).closedAt).not.toBeNull()
    expect(await a.alert.findMany({ where: { kind: 'POCZTA_BLAD', ref: id, closedAt: null }, select: { dedupeKey: true } })).toEqual([{ dedupeKey: 'poczta:inny-wpis:POCZTA_BLAD' }])
  })

  it('pozycja usunięta z zamówienia, zanim mail wyszedł, a plan się zestarzał: bez alertu „Plik niedostarczony”', async () => {
    await skonfiguruj()
    await wlaczModul()
    const { id } = await przyjmij([{ productId: await cyfrowy(), qty: 1 }])
    expect((await plan()).nowe[RULE]).toBe(1)
    const [p] = await plany()
    const d = await a.digitalDelivery.findFirstOrThrow({ where: { orderId: id } })
    await a.orderLine.update({ where: { id: d.orderLineId }, data: { removed: true } })
    await a.plannedAction.update({ where: { id: p!.id }, data: { dueAt: new Date(Date.now() - 8 * 24 * 3600_000) } })
    await wyslij()
    expect(atrapa.maile).toHaveLength(0)
    expect(await a.alert.count({ where: { kind: 'POCZTA_BLAD', ref: id } })).toBe(0)
    expect(await a.mailDelivery.count({ where: { state: 'FAILED' } })).toBe(0)
  })

  it('produkt bez aktywnego pliku w chwili wysyłki: mail czeka, nie wychodzi link do pustej strony', async () => {
    await skonfiguruj()
    await wlaczModul()
    const e = await cyfrowy()
    await przyjmij([{ productId: e, qty: 1 }])
    expect((await plan()).nowe[RULE]).toBe(1)
    await a.digitalAsset.updateMany({ where: { productId: e }, data: { active: false } })
    const w = await wyslij()
    expect(w).toMatchObject({ sent: 0, waiting: 1 })
    expect(atrapa.maile).toHaveLength(0)
  })
})

describe('karta: powód z poczty i wyjście z linku, którego mail sam nie wyjdzie', () => {
  const DZIEN = 24 * 3600_000
  const karta = async (id: string, now = new Date()) => (await cyfroweKarty(a, await a.order.findUniqueOrThrow({ where: { id } }), 'PRACA', { env: ENV, now })).linki[0]!.stan

  it('link i plan z jednego przebiegu, plan pominięty z powodem: karta pokazuje ten powód i tylko „Wyślij ponownie”; po kliknięciu nowy plan i mail', async () => {
    await skonfiguruj()
    await wlaczModul()
    const { id } = await przyjmij([{ productId: await cyfrowy(), qty: 1 }])
    // jeden przebieg: link i jego plan
    expect(await a.digitalDelivery.count({ where: { orderId: id } })).toBe(0)
    expect((await plan()).nowe[RULE]).toBe(1)
    const [p] = await plany()
    const d = await a.digitalDelivery.findFirstOrThrow({ where: { orderId: id } })
    expect(p!.createdAt.getTime()).toBeLessThanOrEqual(d.updatedAt.getTime())
    await a.plannedAction.update({ where: { id: p!.id }, data: { state: 'SKIPPED', reason: 'przed wysyłką: konto sklepu poza trybem aktywnym' } })
    const st = await karta(id)
    expect(st).toMatchObject({ rodzaj: 'czeka', ton: 'blad', wyslijPonownie: true, przedluz: false })
    expect(st.tekst).toBe('Link czeka na wysyłkę: przed wysyłką: konto sklepu poza trybem aktywnym')
    // bramki otwarte: „Wyślij ponownie” daje nowy plan i mail
    expect((await wyslijPonownie(a, d.id, { actorId: USER, env: ENV })).ok).toBe(true)
    expect((await plan()).nowe[RULE]).toBe(1)
    expect((await wyslij()).sent).toBe(1)
    expect(atrapa.maile).toHaveLength(1)
  })

  it('powód czekania z poczty (dane klienta niepobrane) zostaje na karcie także po „Przedłuż” na czekającym linku', async () => {
    await skonfiguruj()
    await wlaczModul()
    const wej = order([{ productId: await cyfrowy(), qty: 1 }], { paymentState: 'PAID', paymentMethod: 'przelew', deliveryMethod: 'Dostawa elektroniczna (test)' })
    const id = (await ingestOrder(a, wej)).orderId!
    expect((await plan()).nowe[RULE]).toBe(1)
    expect((await wyslij()).sent).toBe(0)
    const wpis = await a.mailDelivery.findFirstOrThrow({ where: { kind: 'tresc-cyfrowa' } })
    expect(wpis.state).toBe('CZEKA')
    const przed = await karta(id)
    expect(przed).toMatchObject({ rodzaj: 'czeka', ton: 'ostrzezenie', wyslijPonownie: false, przedluz: true })
    expect(przed.tekst).toBe(`Link czeka na wysyłkę: ${wpis.lastError}`)
    const d = await a.digitalDelivery.findFirstOrThrow({ where: { orderId: id } })
    await new Promise((r) => setTimeout(r, 20))
    expect((await przedluz(a, d.id, { actorId: USER })).ok).toBe(true)
    expect((await a.digitalDelivery.findUniqueOrThrow({ where: { id: d.id } })).updatedAt.getTime()).toBeGreaterThan(d.updatedAt.getTime())
    expect((await karta(id)).tekst).toBe(przed.tekst)
  })

  it('mail nie wyszedł przez 7 dni (plan bez wpisu wysyłki): alert „Plik niedostarczony”, karta daje „Wyślij ponownie”; kolejny przebieg nie dubluje alertu', async () => {
    await skonfiguruj()
    await wlaczModul()
    const { id } = await przyjmij([{ productId: await cyfrowy(), qty: 1 }])
    expect((await plan()).nowe[RULE]).toBe(1)
    const [p] = await plany()
    await a.plannedAction.update({ where: { id: p!.id }, data: { dueAt: new Date(Date.now() - 8 * DZIEN) } })
    await wyslij()
    expect(atrapa.maile).toHaveLength(0)
    expect((await a.plannedAction.findUniqueOrThrow({ where: { id: p!.id } })).state).toBe('SKIPPED')
    const wpis = await a.mailDelivery.findFirstOrThrow({ where: { plannedActionId: p!.id } })
    expect(wpis).toMatchObject({ state: 'FAILED', nextAttemptAt: null })
    expect(wpis.lastError).toContain('Plik niedostarczony: mail nie wyszedł')
    expect((await a.alert.findFirstOrThrow({ where: { kind: 'POCZTA_BLAD', ref: id } })).message).toContain('Plik niedostarczony')
    expect(await karta(id)).toMatchObject({ rodzaj: 'czeka', ton: 'blad', wyslijPonownie: true, przedluz: false })
    await wyslij()
    expect(await a.alert.count({ where: { kind: 'POCZTA_BLAD', ref: id } })).toBe(1)
    // zwykłe maile (nie plik) dalej pomijane po cichu: bez wpisu z błędem
    expect(await a.mailDelivery.count({ where: { state: 'FAILED' } })).toBe(1)
  })

  it('link niewysłany wygasł i sprzątanie usunęło token: karta daje tylko „Wyślij ponownie”, „Przedłuż” odmawia; po nowym linku mail wychodzi', async () => {
    await skonfiguruj()
    await wlaczModul()
    const wej = order([{ productId: await cyfrowy(), qty: 1 }], { paymentState: 'PAID', paymentMethod: 'przelew', deliveryMethod: 'Dostawa elektroniczna (test)' })
    const id = (await ingestOrder(a, wej)).orderId!
    expect((await plan()).nowe[RULE]).toBe(1)
    const d = await a.digitalDelivery.findFirstOrThrow({ where: { orderId: id } })
    const po = new Date(d.expiresAt.getTime() + DZIEN)
    expect(await sprzatajTokeny(a, po)).toBe(1)
    expect(await karta(id, po)).toEqual({ rodzaj: 'wygasl', ton: 'blad', tekst: expect.stringContaining('przed wysyłką maila: wyślij nowy link'), wyslijPonownie: true, przedluz: false })
    expect(await przedluz(a, d.id, { actorId: USER, now: po })).toEqual({ ok: false, powod: 'niewyslany' })
    // link w terminie, ale bez zapisanego tokenu (np. przedłużony przed tą poprawką): koniec z powodem i przyciskiem
    await a.digitalDelivery.update({ where: { id: d.id }, data: { expiresAt: new Date(Date.now() + 10 * DZIEN), ...BEZ_SZYFROGRAMU } })
    expect(await karta(id)).toMatchObject({ rodzaj: 'czeka', ton: 'blad', tekst: `Link czeka na wysyłkę: ${POWOD_BEZ_TOKENU}`, wyslijPonownie: true, przedluz: false })
    expect(await przedluz(a, d.id, { actorId: USER })).toEqual({ ok: false, powod: 'niewyslany' })
    await zapiszRekordKlienta(a, id, rekordZOdbiorcy(ODBIORCA), { source: 'KANAL', fetchedAt: new Date(), env: ENV })
    expect((await wyslijPonownie(a, d.id, { actorId: USER, env: ENV })).ok).toBe(true)
    expect((await plan()).nowe[RULE]).toBe(1)
    expect((await wyslij()).sent).toBe(1)
  })
})

describe('pozycja odrzucona, awaria po wysłaniu, wyłącznik modułu i podgląd maila', () => {
  const DZIEN = 24 * 3600_000
  const ustawCyfrowe = (wlaczone: boolean) => a.$transaction((tx) => zapiszUstawieniaCyfrowe(tx, ORG_A, { wlaczone, waznoscDni: 30, limitPobran: 5, znakWodny: false }, { now: new Date(Date.now() - 60_000) }))

  it('pozycja w całości odrzucona, zanim mail wyszedł: mail pominięty bez alertu, nowego planu nie ma', async () => {
    await skonfiguruj()
    await wlaczModul()
    const { id } = await przyjmij([{ productId: await cyfrowy(), qty: 1 }])
    expect((await plan()).nowe[RULE]).toBe(1)
    const d = await a.digitalDelivery.findFirstOrThrow({ where: { orderId: id } })
    await a.orderLine.update({ where: { id: d.orderLineId }, data: { qtyRejected: 1 } })
    await wyslij()
    expect(atrapa.maile).toHaveLength(0)
    const [p] = await plany()
    expect(p!.state).toBe('SKIPPED')
    expect(p!.reason).toContain('w całości odrzucona')
    expect(await a.alert.count({ where: { kind: 'POCZTA_BLAD', ref: id } })).toBe(0)
    expect((await plan()).nowe[RULE]).toBe(0)
  })

  it('pozycja w całości odrzucona, a plan się zestarzał: bez alertu „Plik niedostarczony”', async () => {
    await skonfiguruj()
    await wlaczModul()
    const { id } = await przyjmij([{ productId: await cyfrowy(), qty: 1 }])
    expect((await plan()).nowe[RULE]).toBe(1)
    const [p] = await plany()
    const d = await a.digitalDelivery.findFirstOrThrow({ where: { orderId: id } })
    await a.orderLine.update({ where: { id: d.orderLineId }, data: { qtyRejected: 1 } })
    await a.plannedAction.update({ where: { id: p!.id }, data: { dueAt: new Date(Date.now() - 8 * DZIEN) } })
    await wyslij()
    expect(atrapa.maile).toHaveLength(0)
    expect(await a.alert.count({ where: { kind: 'POCZTA_BLAD', ref: id } })).toBe(0)
    expect(await a.mailDelivery.count({ where: { state: 'FAILED' } })).toBe(0)
  })

  it('zamówienie mieszane z pozycją fizyczną w całości odrzuconą: mail bez zdania o paczce', async () => {
    await skonfiguruj()
    await wlaczModul()
    const towar = await product(a, 'HERB-CYF-2', 5)
    const { id } = await przyjmij([
      { productId: towar, qty: 1 },
      { productId: await cyfrowy(), qty: 1 },
    ], { paczka: true })
    await a.orderLine.updateMany({ where: { orderId: id, productId: towar }, data: { qtyRejected: 1 } })
    expect((await plan()).nowe[RULE]).toBe(1)
    expect((await wyslij()).sent).toBe(1)
    expect(tokenZMaila(0).mail.tekst).not.toContain('w paczce')
  })

  it('awaria po wysłaniu maila, przed oznaczeniem linku: następny przebieg domyka link (czas z wpisu, bez szyfrogramu, jeden wpis w historii); drugi mail i alert nie powstają', async () => {
    await skonfiguruj()
    await wlaczModul()
    const { id } = await przyjmij([{ productId: await cyfrowy(), qty: 1 }])
    expect((await plan()).nowe[RULE]).toBe(1)
    const przed = await a.digitalDelivery.findFirstOrThrow({ where: { orderId: id } })
    expect((await wyslij()).sent).toBe(1)
    const wpis = await a.mailDelivery.findFirstOrThrow({ where: { state: 'SENT' } })
    // stan jak po przerwaniu procesu między zapisem wysyłki (wpis SENT, plan DONE) a oznaczeniem linku
    const awaria = () =>
      a.digitalDelivery.update({ where: { id: przed.id }, data: { sentAt: null, sealedToken: przed.sealedToken, sealedIv: przed.sealedIv, sealedTag: przed.sealedTag, keyVersion: przed.keyVersion } })
    await awaria()
    await a.orderEvent.deleteMany({ where: { orderId: id, kind: ZDARZENIE_WYSLANE } })
    expect((await plan()).nowe[RULE]).toBe(0)
    const po = await a.digitalDelivery.findUniqueOrThrow({ where: { id: przed.id } })
    expect(po.sentAt).toEqual(wpis.sentAt)
    expect(po.sealedToken).toBeNull()
    expect(await a.orderEvent.count({ where: { orderId: id, kind: ZDARZENIE_WYSLANE } })).toBe(1)
    expect((await wyslij()).sent).toBe(0)
    expect(atrapa.maile).toHaveLength(1)
    expect(await a.alert.count({ where: { ref: id } })).toBe(0)
    // awaria po zapisie wpisu w historii: uzgodnienie domyka link bez drugiego wpisu
    await awaria()
    await plan()
    expect((await a.digitalDelivery.findUniqueOrThrow({ where: { id: przed.id } })).sentAt).toEqual(wpis.sentAt)
    expect(await a.orderEvent.count({ where: { orderId: id, kind: ZDARZENIE_WYSLANE } })).toBe(1)
    // plan za stary (po tygodniu) nie daje fałszywego alertu „Plik niedostarczony”
    await a.plannedAction.updateMany({ where: { rule: RULE }, data: { dueAt: new Date(Date.now() - 8 * DZIEN) } })
    await wyslij()
    expect(await a.alert.count({ where: { ref: id } })).toBe(0)
  })

  it('wynik niepewny (mail mógł nie dojść) nie domyka linku', async () => {
    await skonfiguruj()
    await wlaczModul()
    const { id } = await przyjmij([{ productId: await cyfrowy(), qty: 1 }])
    expect((await plan()).nowe[RULE]).toBe(1)
    const przed = await a.digitalDelivery.findFirstOrThrow({ where: { orderId: id } })
    expect((await wyslij()).sent).toBe(1)
    // ten sam stan linku co po awarii, ale wpis wysyłki niepewny
    await a.digitalDelivery.update({ where: { id: przed.id }, data: { sentAt: null, sealedToken: przed.sealedToken, sealedIv: przed.sealedIv, sealedTag: przed.sealedTag, keyVersion: przed.keyVersion } })
    await a.mailDelivery.updateMany({ data: { state: 'UNCERTAIN' } })
    await plan()
    const po = await a.digitalDelivery.findUniqueOrThrow({ where: { id: przed.id } })
    expect(po.sentAt).toBeNull()
    expect(po.sealedToken).not.toBeNull()
  })

  it('moduł wyłączony między planem a wysyłką: mail czeka, link nietknięty; po ponownym włączeniu wychodzi z tego samego planu', async () => {
    await skonfiguruj()
    await wlaczModul()
    const { id } = await przyjmij([{ productId: await cyfrowy(), qty: 1 }])
    expect((await plan()).nowe[RULE]).toBe(1)
    await ustawCyfrowe(false)
    expect(await wyslij()).toMatchObject({ sent: 0, waiting: 1 })
    expect(atrapa.maile).toHaveLength(0)
    const d = await a.digitalDelivery.findFirstOrThrow({ where: { orderId: id } })
    expect(d.sentAt).toBeNull()
    expect(d.sealedToken).not.toBeNull()
    const [p] = await plany()
    expect(p!.state).toBe('PLANNED')
    const wpis = await a.mailDelivery.findFirstOrThrow({ where: { plannedActionId: p!.id } })
    expect(wpis.state).toBe('CZEKA')
    expect(wpis.lastError).toContain('wyłączony')
    await ustawCyfrowe(true)
    // kolejne sprawdzenie czekającego maila (zwykle po kwadransie)
    await a.mailDelivery.update({ where: { id: wpis.id }, data: { nextAttemptAt: new Date(Date.now() - 1000) } })
    expect((await wyslij()).sent).toBe(1)
    expect(skrotTokenu(tokenZMaila(0).token)).toBe(d.tokenHash)
    expect(await plany()).toHaveLength(1)
  })

  it('podgląd zaplanowanego maila w zamówieniu mieszanym: tylko pozycja cyfrowa i zdanie o paczce, jak w wysłanym mailu; plan bez danych klienta', async () => {
    await skonfiguruj()
    await wlaczModul()
    const towar = await product(a, 'HERB-CYF-3', 5)
    const e = await cyfrowy()
    const nazwa = (await a.product.findUniqueOrThrow({ where: { id: e } })).nameAccounting
    await przyjmij([
      { productId: towar, qty: 1 },
      { productId: e, qty: 1 },
    ], { paczka: true })
    expect((await plan()).nowe[RULE]).toBe(1)
    const [p] = await plany()
    expect(Object.keys(p!.vars as object).sort()).toEqual(['deliveryId', 'limitPobran', 'numerZamowienia', 'waznyDo'])
    const pg = (await podgladPlanu(a, p!.id, ENV))!
    expect(pg.braki.filter((x) => x.includes('pozycji'))).toEqual([])
    expect(pg.tekst).toContain(nazwa)
    expect(pg.tekst).not.toContain('Towar testowy HERB-CYF-3')
    expect(pg.tekst).toContain('wyślemy osobno, w paczce')
    expect(pg.tekst).not.toContain(EMAIL)
    expect((await wyslij()).sent).toBe(1)
    const mail = tokenZMaila(0).mail.tekst
    expect(mail).toContain(nazwa)
    expect(mail).not.toContain('Towar testowy HERB-CYF-3')
    expect(mail).toContain('wyślemy osobno, w paczce')
    // pozycja odrzucona po zaplanowaniu: podgląd mówi, że mail nie wyjdzie, zamiast pokazywać nazwę zastępczą
    await a.orderLine.updateMany({ where: { productId: e }, data: { qtyRejected: 1 } })
    const pg2 = (await podgladPlanu(a, p!.id, ENV))!
    expect(pg2.braki.some((x) => x.includes('w całości odrzucona'))).toBe(true)
    expect(pg2.tekst).not.toContain('Towar testowy HERB-CYF-3')
  })
})
