// Link do płatności PayU w automatycznych mailach o płatności (A-572 cz. 2b): „Brak płatności” i „Nieudana płatność
// online” z przyciskiem „Zapłać za zamówienie”, gdy moduł PayU firmy jest gotowy. Wysyłka przez prawdziwy transport
// SMTP do lokalnej atrapy (tests/smtp-atrapa.ts), PayU tylko jako ustawienia firmy z kluczami testowymi: zakładanie
// linku nie łączy się z PayU. Dane fikcyjne (example.com / example.test).
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { OrderRecipient } from '@/lib/adaptery/kontrakt'
import { planujAkcje } from '@/lib/akcje/silnik'
import { rekordZOdbiorcy } from '@/lib/klienci/rekord'
import { zapiszRekordKlienta } from '@/lib/klienci/zapis'
import { zapiszUstawieniaPayu } from '@/lib/platnosci-online/konfiguracja'
import { AKTOR_POCZTY, linkDoMailaOPlatnosci, utworzLink, ZDARZENIE_LINK_UTWORZONY } from '@/lib/platnosci-online/link'
import { linkWMailuOPlatnosci } from '@/lib/platnosci-online/maile'
import { zapiszUstawieniaPoczty, type WejscieUstawien } from '@/lib/poczta/ustawienia'
import { wyslijZaplanowane } from '@/lib/poczta/wysylka'
import { ingestOrder, runReservationExpiry } from '@/lib/rdzen/zamowienia'
import { ORG_A, testDb, testSystemDb, truncateAll } from './db'
import { order, product, seedBase } from './rdzen-fixtures'
import { rozloz, uruchomAtrape, type Atrapa } from './smtp-atrapa'

vi.mock('server-only', () => ({}))

// awaria zakładania linku na żądanie testu (reszta modułu prawdziwa)
const awaria = vi.hoisted(() => ({ wlaczona: false }))
vi.mock('@/lib/platnosci-online/link', async (orig) => {
  const m = await orig<typeof import('@/lib/platnosci-online/link')>()
  return {
    ...m,
    linkDoMailaOPlatnosci: async (...args: Parameters<typeof m.linkDoMailaOPlatnosci>) => {
      if (awaria.wlaczona) throw Object.assign(new Error('awaria bazy w teście'), { code: 'P2034' })
      return m.linkDoMailaOPlatnosci(...args)
    },
  }
})

const a = testDb()
const sys = testSystemDb()

const K1 = '1'.repeat(64)
const ENV = {
  POCZTA_WYSYLKA: '1',
  APP_ENCRYPTION_KEY: 'c'.repeat(64),
  CUSTOMER_DATA_KEYS: `1:${K1}`,
  CUSTOMER_LOOKUP_KEY: 'a'.repeat(64),
  PANEL_URL: 'https://panel.example.com',
  EKRANY_PRACA: '1',
  APP_MODE: 'self-host',
}
const EMAIL = 'jan.kowalski@example.test'
const ODBIORCA: OrderRecipient = {
  dostawa: { imieNazwisko: 'Jan Kowalski', firma: null, ulica: 'ul. Fikcyjna', numerDomu: '17', numerLokalu: null, kodPocztowy: '60-001', miasto: 'Poznań', kraj: 'PL', telefon: '+48 500 000 000', email: EMAIL },
  punktOdbioru: null,
  faktura: null,
  problemy: [],
}
/** Fikcyjny, poprawny NRB (suma kontrolna), wyłącznie do testów. */
const RACHUNEK = '61109010140000071219812874'

let atrapa: Atrapa
beforeAll(async () => {
  atrapa = await uruchomAtrape({ login: 'kompletor', haslo: 'tajne-haslo-smtp' })
})
afterAll(async () => {
  await atrapa.zamknij()
  await a.$disconnect()
  await sys.$disconnect()
})

const logi: string[] = []
beforeEach(async () => {
  await truncateAll()
  await seedBase(a)
  atrapa.maile.length = 0
  atrapa.opcje.odrzuc = []
  atrapa.opcje.chwilowaOdmowa = false
  atrapa.opcje.zerwijPoDanych = false
  awaria.wlaczona = false
  logi.length = 0
  for (const k of [
    { channel: 'WOO' as const, channelAccountId: 'sd' },
    { channel: 'ALLEGRO' as const, channelAccountId: 'allegro' },
  ])
    await a.channelConfig.update({ where: { organizationId_channel_channelAccountId: { organizationId: ORG_A, ...k } }, data: { statusMode: 'PRACA' } })
})

function wejscie(): WejscieUstawien {
  return {
    enabled: true,
    host: '127.0.0.1',
    port: String(atrapa.port),
    bezpieczenstwo: 'BRAK',
    login: 'kompletor',
    haslo: 'tajne-haslo-smtp',
    usunHaslo: false,
    fromEmail: 'poczta@example.com',
    fromName: 'Firma Testowa',
    officeEmail: 'biuro@example.com',
    nadawcy: { 'WOO:sd': { nazwaSklepu: 'Pracownia Żółwik', email: 'sklep@example.com', odpowiedzDo: 'kontakt@example.com', kolor: '#2f6b3a', odbiorAdres: '', odbiorGodziny: '' } },
  }
}

async function wlaczPayu(): Promise<void> {
  const r = await zapiszUstawieniaPayu(a, { wlaczone: 'on', posId: '300746', sandbox: 'on', waznoscDni: '14', secondKey: 'drugi_klucz_a', clientId: '300746', clientSecret: 'sekret_testowy' }, 'user:u-test', ENV)
  expect(r).toMatchObject({ ok: true })
}

/** Dane firmy z rachunkiem (scalone z resztą ustawień: ustawienia PayU zostają). */
async function rachunekFirmy(rachunek: string | null): Promise<void> {
  const org = await sys.organization.findUniqueOrThrow({ where: { id: ORG_A }, select: { settings: true } })
  const s = (org.settings && typeof org.settings === 'object' && !Array.isArray(org.settings) ? org.settings : {}) as Record<string, unknown>
  await sys.organization.update({ where: { id: ORG_A }, data: { settings: { ...s, firma: { nazwa: 'Pracownia Testowa sp. z o.o.', ...(rachunek ? { rachunek } : {}) } } as never } })
}

async function zamowienie(over: Parameters<typeof order>[1] = {}): Promise<string> {
  const p = await product(a, `P-${Math.random().toString(36).slice(2, 7)}`, 10)
  const r = await ingestOrder(a, order([{ productId: p, qty: 2 }], { paymentState: 'UNPAID', totalGross: 40, createdAtChannel: new Date(), ...over }))
  await zapiszRekordKlienta(a, r.orderId!, rekordZOdbiorcy(ODBIORCA), { source: 'KANAL', fetchedAt: new Date(), env: ENV })
  return r.orderId!
}

/** Przypomnienie o płatności: termin z rdzenia, plan maila, poczta firmy włączona przed planem. Zwraca chwilę wysyłki. */
async function zaplanujPrzypomnienie(orderId: string): Promise<Date> {
  const o = await a.order.findUniqueOrThrow({ where: { id: orderId } })
  const at = new Date(o.remindAt!.getTime() + 60_000)
  await runReservationExpiry(a, { now: at })
  await planujAkcje(a, { now: at })
  expect(await a.plannedAction.findFirstOrThrow({ where: { targetId: orderId, rule: 'mail.brak-platnosci' } })).toMatchObject({ state: 'PLANNED' })
  await zapiszUstawieniaPoczty(a, wejscie(), 'osoba-testowa', ENV, new Date(at.getTime() - 3600_000))
  return new Date(at.getTime() + 60_000)
}

const wyslij = (kiedy: Date) => wyslijZaplanowane(a, ENV, { now: () => kiedy })
const linki = (orderId: string) => a.paymentLink.findMany({ where: { orderId }, orderBy: { createdAt: 'asc' } })

describe('„Brak płatności” z linkiem do płatności', () => {
  it('moduł gotowy: mail z przyciskiem i danymi do przelewu, jeden link „Cała kwota” od automatu poczty', async () => {
    await wlaczPayu()
    await rachunekFirmy(RACHUNEK)
    const id = await zamowienie()
    const kiedy = await zaplanujPrzypomnienie(id)
    expect(await wyslij(kiedy)).toMatchObject({ sent: 1, failed: 0 })
    const m = rozloz(atrapa.maile[0]!.surowy)
    expect(m.tekst).toMatch(/Zapłać za zamówienie: https:\/\/panel\.example\.com\/zaplac\/[A-Za-z0-9_-]{43}/)
    expect(m.tekst).toContain('Można też zapłacić zwykłym przelewem:')
    expect(m.tekst).toContain('Numer rachunku: 61 1090 1014 0000 0712 1981 2874')
    expect(m.tekst).toContain('Kwota do zapłaty: 40,00 zł')
    const [l] = await linki(id)
    expect(l).toMatchObject({ reason: 'CALOSC', status: 'AKTYWNY', actorId: AKTOR_POCZTY, currency: 'PLN' })
    expect(Number(l!.amount)).toBe(40)
    expect(await a.orderEvent.count({ where: { orderId: id, kind: ZDARZENIE_LINK_UTWORZONY, actorId: AKTOR_POCZTY } })).toBe(1)
  })

  it('moduł wyłączony: mail jak dotąd, bez przycisku i bez linku', async () => {
    await rachunekFirmy(RACHUNEK)
    const id = await zamowienie()
    const kiedy = await zaplanujPrzypomnienie(id)
    expect(await wyslij(kiedy)).toMatchObject({ sent: 1 })
    const m = rozloz(atrapa.maile[0]!.surowy)
    expect(m.tekst).not.toContain('Zapłać za zamówienie')
    expect(m.tekst).toContain('Płatności można dokonać w sposób wybrany przy składaniu zamówienia.')
    expect(m.tekst).not.toContain('Numer rachunku')
    expect(await linki(id)).toHaveLength(0)
  })

  it('błąd przy zakładaniu linku nie zatrzymuje maila: mail bez przycisku, powód w logu', async () => {
    await wlaczPayu()
    const id = await zamowienie()
    const kiedy = await zaplanujPrzypomnienie(id)
    awaria.wlaczona = true
    const blad = vi.spyOn(console, 'error').mockImplementation((m: unknown) => void logi.push(String(m)))
    try {
      expect(await wyslij(kiedy)).toMatchObject({ sent: 1, failed: 0 })
    } finally {
      blad.mockRestore()
    }
    expect(rozloz(atrapa.maile[0]!.surowy).tekst).not.toContain('Zapłać za zamówienie')
    expect(logi.join('\n')).toContain(`mail o płatności bez linku (zamówienie ${id}): Error P2034`)
    expect(logi.join('\n')).not.toContain(EMAIL)
    expect(await linki(id)).toHaveLength(0)
  })

  it('ponowienie po chwilowej odmowie serwera poczty nie zakłada drugiego linku', async () => {
    await wlaczPayu()
    const id = await zamowienie()
    const kiedy = await zaplanujPrzypomnienie(id)
    atrapa.opcje.chwilowaOdmowa = true
    expect(await wyslij(kiedy)).toMatchObject({ sent: 0, retry: 1 })
    atrapa.opcje.chwilowaOdmowa = false
    expect(await wyslij(new Date(kiedy.getTime() + 3 * 60_000))).toMatchObject({ sent: 1 })
    const l = await linki(id)
    expect(l).toHaveLength(1)
    expect(l[0]!.status).toBe('AKTYWNY')
    expect(atrapa.maile.at(-1)!.surowy).toContain('/zaplac/')
  })

  it('„Nieudana płatność online”: przycisk ponownej płatności obok danych do przelewu', async () => {
    await wlaczPayu()
    await rachunekFirmy(RACHUNEK)
    const id = await zamowienie({ paymentFailedOnline: true })
    const kiedy = await zaplanujPrzypomnienie(id)
    expect(await wyslij(kiedy)).toMatchObject({ sent: 1 })
    const m = rozloz(atrapa.maile[0]!.surowy)
    expect(m.temat).toContain('Czy był problem z płatnością')
    expect(m.tekst).toContain('Można spróbować zapłacić online jeszcze raz:')
    expect(m.tekst).toContain('Można też zapłacić zwykłym przelewem:')
    expect(m.tekst).toContain('61 1090 1014 0000 0712 1981 2874')
    expect(await linki(id)).toHaveLength(1)
  })
})

describe('linkDoMailaOPlatnosci: kiedy link powstaje', () => {
  const zalozyc = (orderId: string, now = new Date()) => linkDoMailaOPlatnosci(a, { orderId, tytul: 'Płatność za zamówienie X', actorId: AKTOR_POCZTY }, ENV, now)

  it('pobranie, Allegro i waluta inna niż PLN: bez linku (zwykłe pominięcie, ciche)', async () => {
    await wlaczPayu()
    expect(await zalozyc(await zamowienie({ paymentState: 'COD' }))).toMatchObject({ ok: false, rodzaj: 'POMIN', powod: 'zamówienie za pobraniem' })
    expect(await zalozyc(await zamowienie({ channel: 'ALLEGRO' }))).toMatchObject({ ok: false, rodzaj: 'POMIN', powod: 'zamówienie z Allegro' })
    expect(await zalozyc(await zamowienie({ currency: 'EUR' }))).toMatchObject({ ok: false, rodzaj: 'POMIN', powod: 'waluta EUR' })
    expect(await a.paymentLink.count()).toBe(0)
    const id = await zamowienie({ paymentState: 'COD' })
    expect(await linkWMailuOPlatnosci(a, { id, numer: 'X' }, { env: ENV, log: (m) => logi.push(m) })).toBeNull()
    expect(logi).toEqual([])
  })

  it('wpłata częściowa: link na kwotę do zapłaty po odjęciu wpłat; opłacone = nic do zapłaty', async () => {
    await wlaczPayu()
    const id = await zamowienie({ totalGross: 100 })
    await a.orderPayment.create({ data: { orderId: id, kind: 'WPLATA', amount: '30.00', method: 'przelew', paidAt: new Date(), actorId: 'user:u-test' } })
    const r = await zalozyc(id)
    expect(r).toMatchObject({ ok: true, nowy: true, link: { kwotaGr: 7000, powod: 'CALOSC' } })
    expect(await zalozyc(await zamowienie({ paymentState: 'PAID' }))).toMatchObject({ ok: false, powod: 'nic do zapłaty' })
  })

  it('idempotentnie: drugie wywołanie i dwa równoległe dają jeden link', async () => {
    await wlaczPayu()
    const id = await zamowienie()
    const [x, y] = await Promise.all([zalozyc(id), zalozyc(id)])
    const z = await zalozyc(id)
    const ids = [x, y, z].map((w) => (w.ok ? w.link.id : null))
    expect(new Set(ids).size).toBe(1)
    expect(ids[0]).not.toBeNull()
    expect([x, y].filter((w) => w.ok && w.nowy)).toHaveLength(1)
    expect(z).toMatchObject({ ok: true, nowy: false })
    expect(await a.paymentLink.count({ where: { orderId: id } })).toBe(1)
  })

  it('aktywny link z karty na inną kwotę zostaje nietknięty, a mail idzie bez przycisku', async () => {
    await wlaczPayu()
    const id = await zamowienie()
    const karta = await utworzLink(a, { orderId: id, kwotaGr: 1590, tytul: 'Dopłata za ponowną wysyłkę', powod: 'WYSYLKA', actorId: 'user:u-test' }, ENV)
    expect(karta.ok).toBe(true)
    expect(await zalozyc(id)).toMatchObject({ ok: false, rodzaj: 'POMIN', powod: 'aktywny link na inną kwotę' })
    expect(await linkWMailuOPlatnosci(a, { id, numer: 'X' }, { env: ENV })).toBeNull()
    const l = await linki(id)
    expect(l).toHaveLength(1)
    expect(l[0]).toMatchObject({ status: 'AKTYWNY', reason: 'WYSYLKA' })
  })

  it('link po terminie, który nie przeszedł jeszcze w „wygasł”: nowy link powstaje (jeden aktywny w bazie)', async () => {
    await wlaczPayu()
    const id = await zamowienie()
    const stary = await zalozyc(id, new Date(Date.now() - 20 * 86_400_000))
    expect(stary.ok).toBe(true)
    const nowy = await zalozyc(id)
    expect(nowy).toMatchObject({ ok: true, nowy: true })
    expect((await linki(id)).map((l) => l.status)).toEqual(['ANULOWANY', 'AKTYWNY'])
  })
})
