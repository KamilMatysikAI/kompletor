// Mail do klienta „Druga paczka w drodze” z planu akcji (reguła `mail.dosylka-wyslana`): wyłącznik firmy domyślnie
// wyłączony (plan bez zmian), jeden plan na dosyłkę (`…#dosle-n` z `parentOrderId`) wysłaną od włączenia, bez planu dla
// zamówienia głównego i paczki z ręcznego podziału (`…#paczka-n`), bez planu dla paczek wysłanych przed (ponownym)
// włączeniem. Wysyłka tylko do lokalnej atrapy SMTP (127.0.0.1), dane fikcyjne.
import type { PrismaClient } from '@prisma/client'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import type { OrderRecipient } from '@/lib/adaptery/kontrakt'
import { planujAkcje } from '@/lib/akcje/silnik'
import { ustawMailDosylki } from '@/lib/automaty/dane'
import { rekordZOdbiorcy } from '@/lib/klienci/rekord'
import { zapiszRekordKlienta } from '@/lib/klienci/zapis'
import { zapiszUstawieniaPoczty, type WejscieUstawien } from '@/lib/poczta/ustawienia'
import { wyslijZaplanowane } from '@/lib/poczta/wysylka'
import { markShipped, readyForDispatch } from '@/lib/rdzen/przejscia'
import { packOrder } from '@/lib/rdzen/rozchod'
import { ingestOrder } from '@/lib/rdzen/zamowienia'
import { ORG_A, ORG_B, testDb, truncateAll } from './db'
import { order, product, seedBase } from './rdzen-fixtures'
import { rozloz, uruchomAtrape, type Atrapa } from './smtp-atrapa'

const a = testDb()
const b = testDb({ organizationId: ORG_B })

const REGULA = 'mail.dosylka-wyslana'
const ENV = {
  POCZTA_WYSYLKA: '1',
  APP_ENCRYPTION_KEY: 'c'.repeat(64),
  CUSTOMER_DATA_KEYS: `1:${'1'.repeat(64)}`,
  CUSTOMER_LOOKUP_KEY: 'a'.repeat(64),
  PANEL_URL: 'https://panel.example.com',
}
const EMAIL = 'jan.probny@example.test'
const ODBIORCA: OrderRecipient = {
  dostawa: { imieNazwisko: 'Jan Próbny', firma: null, ulica: 'ul. Zmyślona', numerDomu: '7', numerLokalu: null, kodPocztowy: '00-002', miasto: 'Testowo', kraj: 'PL', telefon: '+48 500 000 002', email: EMAIL },
  punktOdbioru: null,
  faktura: null,
  problemy: [],
}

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
const skonfiguruj = () => zapiszUstawieniaPoczty(a, wejscie(), 'osoba-testowa', ENV, new Date(Date.now() - 60_000))
const wyslij = () => wyslijZaplanowane(a, ENV, {})
const plany = () => a.plannedAction.findMany({ where: { rule: REGULA }, orderBy: { createdAt: 'asc' } })
/** Włączenie maila o drugiej paczce; `zaMs` przesuwa chwilę włączenia (ujemne = w przeszłości). */
const wlacz = (zaMs = 0, db: PrismaClient = a) => ustawMailDosylki(db, true, 'osoba-testowa', new Date(Date.now() + zaMs))
const wylacz = () => ustawMailDosylki(a, false, 'osoba-testowa')

/** Zamówienie wysłane (zdarzenie „Wysłane” z markShipped) z danymi klienta, jedna pozycja. */
async function wyslane(db: PrismaClient = a) {
  const p = await product(db, `D-${Math.random().toString(36).slice(2, 7)}`, 10)
  const { orderId } = await ingestOrder(db, order([{ productId: p, qty: 1 }]))
  const id = orderId!
  await zapiszRekordKlienta(db, id, rekordZOdbiorcy(ODBIORCA), { source: 'KANAL', fetchedAt: new Date(), env: ENV })
  await packOrder(db, id)
  await readyForDispatch(db, id)
  await markShipped(db, id)
  return db.order.findUniqueOrThrow({ where: { id } })
}

/** Zamówienie główne i jego podzamówienie (oba wysłane); dopisek `#dosle-2` (dosyłka) albo `#paczka-1` (ręczny podział). */
async function zPodzamowieniem(dopisek: 'dosle-2' | 'paczka-1' = 'dosle-2', db: PrismaClient = a) {
  const glowny = await wyslane(db)
  const d = await wyslane(db)
  const dziecko = await db.order.update({ where: { id: d.id }, data: { externalId: `${glowny.externalId}#${dopisek}`, parentOrderId: glowny.id, channelNumber: null } })
  return { glowny, dziecko }
}

/** Przestawia chwilę zdarzeń „Wysłane” zamówienia (data wysłania dla reguły). */
const wyslanoO = (orderId: string, kiedy: Date) => a.orderEvent.updateMany({ where: { orderId, kind: 'WYSLANE' }, data: { createdAt: kiedy } })
/** Zmiana zamówienia „teraz” (świeże updatedAt), bez zmiany statusu. */
const dotknij = (orderId: string) => a.order.update({ where: { id: orderId }, data: { packageNo: 2 } })

describe('wyłącznik firmy (domyślnie wyłączony)', () => {
  it('(a) bez włączenia: dosyłka „Wysłane” nie daje planu ani klucza reguły w wyniku', async () => {
    await zPodzamowieniem()
    const w = await planujAkcje(a)
    expect(Object.keys(w.nowe)).not.toContain(REGULA)
    expect(await plany()).toHaveLength(0)
  })
})

describe('planowanie', () => {
  it('(b) włączony, dosyłka wysłana po włączeniu: jeden plan na id dosyłki; drugi przebieg nie dubluje', async () => {
    await wlacz()
    const { glowny, dziecko } = await zPodzamowieniem()
    expect((await planujAkcje(a)).nowe[REGULA]).toBe(1)
    const p = await plany()
    expect(p).toHaveLength(1)
    expect(p[0]).toMatchObject({ rule: REGULA, targetType: 'ZAMOWIENIE', targetId: dziecko.id, occasion: 'DOSYLKA_WYSLANA', state: 'PLANNED' })
    expect(p[0]!.targetId).not.toBe(glowny.id)
    expect((await planujAkcje(a)).nowe[REGULA]).toBe(0)
    expect(await plany()).toHaveLength(1)
  })

  it('(c) zamówienie główne i paczka z ręcznego podziału (`#paczka-1`) wysłane: brak planu', async () => {
    await wlacz()
    await zPodzamowieniem('paczka-1')
    expect((await planujAkcje(a)).nowe[REGULA]).toBe(0)
    expect(await plany()).toHaveLength(0)
  })

  it('(d) dosyłka ze zdarzeniem „Wysłane” sprzed włączenia (zmieniona po włączeniu): brak planu', async () => {
    await wlacz(-60_000)
    const { dziecko } = await zPodzamowieniem()
    await wyslanoO(dziecko.id, new Date(Date.now() - 120_000))
    await dotknij(dziecko.id)
    expect((await planujAkcje(a)).nowe[REGULA]).toBe(0)
    expect(await plany()).toHaveLength(0)
  })

  it('(e) wyłączenie i ponowne włączenie: dosyłka wysłana przed drugim włączeniem bez planu, wysłana po nim z planem', async () => {
    await wlacz(-600_000)
    const { dziecko: stara } = await zPodzamowieniem()
    await wyslanoO(stara.id, new Date(Date.now() - 300_000))
    await wylacz()
    await wlacz(-60_000)
    await dotknij(stara.id)
    expect((await planujAkcje(a)).nowe[REGULA]).toBe(0)
    expect(await plany()).toHaveLength(0)
    // kontrola: reguła po ponownym włączeniu działa dla paczki wysłanej po nim
    const { dziecko: nowa } = await zPodzamowieniem()
    expect((await planujAkcje(a)).nowe[REGULA]).toBe(1)
    expect((await plany()).map((p) => p.targetId)).toEqual([nowa.id])
  })

  it('druga firma z wyłączonym wyłącznikiem: jej dosyłka bez planu, pierwsza planuje swoją', async () => {
    await wlacz()
    const { dziecko } = await zPodzamowieniem()
    await zPodzamowieniem('dosle-2', b)
    await planujAkcje(a)
    const wb = await planujAkcje(b)
    expect(Object.keys(wb.nowe)).not.toContain(REGULA)
    expect(await b.plannedAction.count({ where: { rule: REGULA } })).toBe(0)
    expect((await plany()).map((p) => p.targetId)).toEqual([dziecko.id])
  })
})

describe('wysyłka pocztą firmy (lokalna atrapa)', () => {
  it('(f) plan z (b): mail „dosylka-wyslana” z numerem zamówienia GŁÓWNEGO w temacie; drugi przebieg nic', async () => {
    await wlacz()
    await skonfiguruj()
    const { glowny: g0, dziecko } = await zPodzamowieniem()
    // numer kanału głównego różny od id: w temacie numer kanału głównego (dosyłka nie ma własnego numeru)
    const nrKanalu = `NRK-${g0.externalId}`
    await a.order.update({ where: { id: g0.id }, data: { channelNumber: nrKanalu } })
    expect(dziecko.channelNumber).toBeNull()
    await a.shipment.create({ data: { orderId: dziecko.id, packageNo: 1, reference: 'ref-dosylka-1', adapterKey: 'dpd', carrier: 'DPD', state: 'UTWORZONA', trackingNumber: 'TESTNR0009' } })
    await planujAkcje(a)
    expect(await wyslij()).toMatchObject({ sent: 1, failed: 0, errors: [] })
    expect(atrapa.maile).toHaveLength(1)
    const m = atrapa.maile[0]!
    expect(m.do).toEqual([EMAIL])
    const x = rozloz(m.surowy)
    expect(x.temat).toMatch(/^Druga paczka do zamówienia .+ jest w drodze$/)
    expect(x.temat).toContain(nrKanalu)
    expect(x.temat).not.toContain('#dosle')
    expect(x.tekst).toContain('TESTNR0009')
    expect((await plany())[0]).toMatchObject({ state: 'DONE' })
    expect((await wyslij()).sent).toBe(0)
    expect(atrapa.maile).toHaveLength(1)
  })

  /** Włączony mail, poczta firmy, dosyłka z przesyłką i planem gotowym do wysyłki. */
  async function zPlanem(stanPrzesylki: 'UTWORZONA' | 'TWORZENIE' = 'UTWORZONA') {
    await wlacz()
    await skonfiguruj()
    const { dziecko } = await zPodzamowieniem()
    await a.shipment.create({ data: { orderId: dziecko.id, packageNo: 1, reference: 'ref-dosylka-2', adapterKey: 'dpd', carrier: 'DPD', state: stanPrzesylki, trackingNumber: stanPrzesylki === 'UTWORZONA' ? 'TESTNR0010' : null } })
    expect((await planujAkcje(a)).nowe[REGULA]).toBe(1)
    return dziecko
  }

  it('(g) status dosyłki cofnięty z „Wysłane” po zaplanowaniu: mail nie wychodzi, plan pominięty', async () => {
    const dziecko = await zPlanem()
    await a.order.update({ where: { id: dziecko.id }, data: { status: 'DO_WYSLANIA' } })
    const w = await wyslij()
    expect(w).toMatchObject({ sent: 0, failed: 0, skippedPlans: 1, errors: [] })
    expect(atrapa.maile).toHaveLength(0)
    expect((await plany())[0]).toMatchObject({ state: 'SKIPPED' })
  })

  it('(h) dosyłka „Wysłane” bez zdarzenia „Wysłane”, ze świeżą zmianą zamówienia: brak planu', async () => {
    await wlacz(-60_000)
    const { dziecko } = await zPodzamowieniem()
    await a.orderEvent.deleteMany({ where: { orderId: dziecko.id, kind: 'WYSLANE' } })
    await dotknij(dziecko.id)
    expect((await planujAkcje(a)).nowe[REGULA]).toBe(0)
    expect(await plany()).toHaveLength(0)
  })

  it('(i) wyłączenie między planem a wysyłką: mail nie wychodzi, drugi przebieg nic nie robi', async () => {
    await zPlanem()
    await wylacz()
    expect(await wyslij()).toMatchObject({ sent: 0, failed: 0, skippedPlans: 1, errors: [] })
    expect((await plany())[0]).toMatchObject({ state: 'SKIPPED' })
    expect(await wyslij()).toMatchObject({ sent: 0, failed: 0, retry: 0, waiting: 0, skippedPlans: 0 })
    expect(atrapa.maile).toHaveLength(0)
  })

  it('przesyłka dosyłki jeszcze się tworzy: plan czeka (bez maila i bez trwałego pominięcia)', async () => {
    await zPlanem('TWORZENIE')
    const w = await wyslij()
    expect(w).toMatchObject({ sent: 0, failed: 0, skippedPlans: 0, errors: [] })
    expect(atrapa.maile).toHaveLength(0)
    expect((await plany())[0]!.state).not.toBe('SKIPPED')
  })
})
