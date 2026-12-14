// Wysyłka cen regularnych do kanałów na bazie, z fałszywym kanałem w pamięci (zero połączeń, zmyślone produkty
// i oferty): wyłącznik konta = 0 żądań z powodem, zmiana = jedno żądanie, brak zmiany = 0, próg zmiany czeka na
// „Potwierdź”, otwarty alert o cenach z wFirmy i przerwany zapis cen odczytu wstrzymują całość, statusy „inna waluta”,
// „cena nieaktualna”, „brak ceny w cenniku” nigdy nie wysyłają, promocja w kanale chroni przed ceną poniżej promocji,
// trwały błąd tej samej ceny nie wraca w pętli, błąd jednego konta nie zatrzymuje drugiego.
import { afterAll, beforeEach, describe, expect, it } from 'vitest'
import type { Prisma } from '@prisma/client'
import { FakeChannelState, fakeDefinition, fakeManifest } from '@/lib/adaptery/falszywy'
import type { ChannelAdapter, ChannelOfferRow, PriceImportStatus } from '@/lib/adaptery/kontrakt'
import { loadChannelAccounts } from '@/lib/adaptery/konta'
import { AdapterRegistry } from '@/lib/adaptery/rejestr'
import { CENY_ZAPIS_ALERT, firmaWysylaCeny, planCen, potwierdzZmiane, sprawdzImportyCen, ustawProgZmianyCen, WSTRZYMANE_ALERT, WSTRZYMANE_ODCZYT, wyslijCeny, ZapisCenError } from '@/lib/ceny/zapis'
import { ustawCeneWCenniku, ustawRegulaKonta, utworzCennik } from '@/lib/ceny/ustawienia'
import { pobierzOferty } from '@/lib/kanaly/oferty'
import { ustawCenyKonta, ustawZapisKonta } from '@/lib/kanaly/tryb'
import { requestFullRead, runWfirmaQueue, type GoodCount, type OdczytStanowWfirma } from '@/lib/rdzen/kolejka-wfirmy'
import { ORG_A, testDb, truncateAll } from './db'
import { ACC, offer, product, seedBase, T0 } from './rdzen-fixtures'

const db = testDb()
afterAll(() => db.$disconnect())

// instancja z włączonym trybem pracy (bramka instancji ma osobny test niżej)
const SRC = { env: { EKRANY_PRACA: '1' } as Record<string, string | undefined>, envFallback: false }
const H = 3_600_000
const at = (ms: number) => new Date(T0.getTime() + ms)
const SD = ACC.WOO_SD
const LAMPY = ACC.WOO_LAMPY

let state: FakeChannelState
let registry: AdapterRegistry
let cennik: string

const ctx = (now: Date) => ({ registry, secrets: SRC, now })
const cenoweWywolania = () => state.writeCalls.filter((c) => c.op === 'price')

async function konto(ref: { channel: 'WOO'; channelAccountId: string }, config: Record<string, unknown>, tryb: 'PRACA' | 'CIEN' = 'PRACA') {
  await db.channelConfig.update({
    where: { organizationId_channel_channelAccountId: { organizationId: ORG_A, ...ref } },
    data: { adapterKey: 'fake.v1', config: config as Prisma.InputJsonValue, stockMode: tryb, statusMode: tryb, trackingMode: tryb },
  })
}

/** Kolejny odczyt ofert („Pobierz oferty”) w chwili `kiedy`, z ceną w kanale `cena` (null = bez zmiany ceny). */
async function odczyt(ref: typeof SD | typeof LAMPY, externalId: string, kiedy: Date, cena: number | null = null) {
  await db.channelOfferRead.updateMany({ where: { ...ref, externalId }, data: { seenAt: kiedy, ...(cena !== null ? { priceGross: cena.toFixed(2) } : {}) } })
}

/** Oferta konta z ceną w kanale (odczyt „Pobierz oferty”) i ceną produktu w cenniku konta. */
async function ofertaZCena(ref: typeof SD | typeof LAMPY, externalId: string, cenaCennika: string | null, cenaKanalu: number | null, opts: { promo?: number; waluta?: string | null } = {}) {
  const label = ref === SD ? 'WOO_SD' : 'WOO_LAMPY'
  const p = await product(db, `SKU-${ref.channelAccountId}-${externalId}`, 5)
  await offer(db, label, externalId, p)
  if (cenaCennika !== null) await ustawCeneWCenniku(db, cennik, p, cenaCennika, 'test', T0)
  await db.channelOfferRead.create({
    data: {
      ...ref,
      externalId,
      priceGross: cenaKanalu === null ? null : cenaKanalu.toFixed(2),
      promoPriceGross: opts.promo === undefined ? null : opts.promo.toFixed(2),
      currency: opts.waluta === undefined ? 'PLN' : opts.waluta,
      state: 'POWIAZANA',
      runId: 'test',
      seenAt: T0,
    },
  })
  return p
}

beforeEach(async () => {
  await truncateAll(db)
  await seedBase(db)
  state = new FakeChannelState()
  registry = new AdapterRegistry([fakeDefinition(state, 'WOO', 'fake.v1', { prices: true })])
  cennik = await utworzCennik(db, { key: 'detal', name: 'Detal', source: 'KOMPLETOR' }, 'test')
  for (const ref of [SD, LAMPY]) {
    await konto(ref, { zapisWlaczony: true, cenyWlaczone: true })
    await ustawRegulaKonta(db, { ...ref, mode: 'CENNIK', priceListId: cennik }, 'test')
  }
})

describe('bramki konta', () => {
  it('konto bez wyłącznika cen: zero żądań i powód w planie; drugie konto wysyła', async () => {
    await konto(LAMPY, { zapisWlaczony: true })
    await ofertaZCena(SD, '10', '20.00', 19)
    await ofertaZCena(LAMPY, '11', '20.00', 19)
    const plan = await planCen(db, ctx(at(H)))
    expect(plan.konta.find((k) => k.channelAccountId === 'lampy')?.powod).toMatch(/Wysyłaj ceny z Kompletora/)
    expect(plan.pozycje.map((p) => p.externalId)).toEqual(['10'])
    const w = await wyslijCeny(db, ctx(at(H)))
    expect(w.konta.map((k) => k.key)).toEqual(['WOO:sd'])
    expect(cenoweWywolania().map((c) => c.target)).toEqual(['10=2000PLN'])
    expect(state.prices.has('11')).toBe(false)
  })

  it('żadne konto z wyłącznikiem: przebieg nic nie liczy i nie wysyła; zapis do sklepu wyłączony też blokuje', async () => {
    await konto(SD, { zapisWlaczony: false, cenyWlaczone: true })
    await konto(LAMPY, { zapisWlaczony: true, cenyWlaczone: false })
    await ofertaZCena(SD, '10', '20.00', 19)
    expect(await wyslijCeny(db, ctx(at(H)))).toEqual({ wstrzymane: null, konta: [] })
    expect(cenoweWywolania()).toHaveLength(0)
    expect(await firmaWysylaCeny(db)).toBe(true) // sam wyłącznik cen (zlecenie z automatu), wysyłkę i tak trzyma host
  })

  it('źródło ceny „nie ruszaj”: konto nic nie wysyła', async () => {
    await ustawRegulaKonta(db, { ...SD, mode: 'NIE_RUSZAJ' }, 'test')
    await ofertaZCena(SD, '10', '20.00', 19)
    const plan = await planCen(db, ctx(at(H)))
    expect(plan.konta.find((k) => k.channelAccountId === 'sd')?.powod).toMatch(/nie ruszaj/)
    await wyslijCeny(db, ctx(at(H)))
    expect(cenoweWywolania()).toHaveLength(0)
  })

  it('wyłączenie zapisu do sklepu gasi też wysyłkę cen; włączenie wymaga adaptera z zapisem cen', async () => {
    await ustawZapisKonta(db, SD, false, { actorId: 'test', registry })
    expect((await db.channelConfig.findFirstOrThrow({ where: SD })).config).toMatchObject({ zapisWlaczony: false, cenyWlaczone: false })
    // bez „Zapisu do sklepu” wysyłki cen nie da się włączyć
    await expect(ustawCenyKonta(db, SD, true, { actorId: 'test', registry })).rejects.toThrow(/Zapis do sklepu jest wyłączony/)
    await ustawZapisKonta(db, SD, true, { actorId: 'test', registry })
    const bezCen = new AdapterRegistry([fakeDefinition(state, 'WOO', 'fake.v1')])
    await expect(ustawCenyKonta(db, SD, true, { actorId: 'test', registry: bezCen })).rejects.toThrow(/nie wysyła cen/)
    expect(await ustawCenyKonta(db, SD, true, { actorId: 'test', registry, env: SRC.env, firmaZBl: false })).toBe('ZMIENIONO')
    expect(await ustawCenyKonta(db, SD, true, { actorId: 'test', registry, env: SRC.env, firmaZBl: false })).toBe('BEZ_ZMIAN')
  })
})

describe('plan i wykonanie', () => {
  it('zmiana ceny = jedno żądanie i wpis w rejestrze; ten sam przebieg drugi raz = 0 żądań', async () => {
    await ofertaZCena(SD, '10', '20.00', 19)
    const plan = await planCen(db, ctx(at(H)))
    expect(plan).toMatchObject({ wstrzymane: null, doWyslania: 1, doPotwierdzenia: 0, sumaZmianGr: { PLN: 100 } })
    expect(cenoweWywolania()).toHaveLength(0) // podgląd nic nie wysyła
    const w = await wyslijCeny(db, ctx(at(H)))
    expect(w.konta).toEqual([{ key: 'WOO:sd', wyslane: 1, przyjete: 1, odrzucone: 0 }])
    expect(state.prices.get('10')).toBe(2000)
    expect(await db.channelPriceSync.findFirstOrThrow({ where: { ...SD, offerExternalId: '10' } })).toMatchObject({ sentGr: 2000, currency: 'PLN', failures: 0, unconfirmed: 0, pendingAt: null, pendingGr: null })
    // odczyt kanału jeszcze nie odświeżony: ta sama cena nie idzie drugi raz w terminie siatki
    await wyslijCeny(db, ctx(at(2 * H)))
    expect(cenoweWywolania()).toHaveLength(1)
    // bez odczytu PO wysyłce nie idzie drugi raz nawet po siatce (świeży odczyt sprzed wysyłki nie mówi, czy kanał ją przyjął)
    await odczyt(SD, '10', at(H - 1))
    await wyslijCeny(db, ctx(at(23 * H)))
    expect(cenoweWywolania()).toHaveLength(1)
  })

  it('cena, której kanał nie pokazał po wysyłce: ponowienie po siatce z nową referencją, po 3 razach koniec i jeden alert', async () => {
    await ofertaZCena(SD, '10', '20.00', 19)
    await wyslijCeny(db, ctx(at(H)))
    const ref1 = (await db.channelPriceSync.findFirstOrThrow({ where: { ...SD, offerExternalId: '10' } })).reference
    // odczyt po wysyłce dalej pokazuje 19 zł: w siatce nie wraca, po siatce wraca jako nowa próba
    await odczyt(SD, '10', at(2 * H))
    await wyslijCeny(db, ctx(at(3 * H)))
    expect(cenoweWywolania()).toHaveLength(1)
    await wyslijCeny(db, ctx(at(26 * H)))
    expect(cenoweWywolania()).toHaveLength(2)
    const w2 = await db.channelPriceSync.findFirstOrThrow({ where: { ...SD, offerExternalId: '10' } })
    expect(w2.unconfirmed).toBe(1)
    expect(w2.reference).not.toBe(ref1) // nowa próba = nowa referencja (Allegro: nowa komenda)
    await odczyt(SD, '10', at(27 * H))
    await wyslijCeny(db, ctx(at(51 * H)))
    expect(cenoweWywolania()).toHaveLength(3)
    // trzeci raz kanał nie pokazał ceny: koniec wysyłek tej ceny, jeden alert z listą ofert
    await odczyt(SD, '10', at(52 * H))
    for (const h of [76, 100]) {
      await odczyt(SD, '10', at((h - 1) * H))
      await wyslijCeny(db, ctx(at(h * H)))
    }
    expect(cenoweWywolania()).toHaveLength(3)
    const plan = await planCen(db, ctx(at(100 * H)))
    expect(plan.pozycje[0]).toMatchObject({ decyzja: 'POMIN', nieprzyjeta: true })
    const alerty = await db.alert.findMany({ where: { kind: CENY_ZAPIS_ALERT, closedAt: null } })
    expect(alerty).toHaveLength(1)
    expect(alerty[0]!.message).toMatch(/nie pokazał cen.*10/)
    // nowa cena zaczyna od zera
    await ustawCeneWCenniku(db, cennik, (await db.product.findFirstOrThrow({ where: { sku: 'SKU-sd-10' } })).id, '21.00', 'test', at(100 * H))
    await wyslijCeny(db, ctx(at(101 * H)))
    expect(cenoweWywolania()).toHaveLength(4)
    expect((await db.channelPriceSync.findFirstOrThrow({ where: { ...SD, offerExternalId: '10' } })).unconfirmed).toBe(0)
  })

  it('odczyt ofert kanału starszy niż 24 h: brak wysyłki z powodem „odczyt nieaktualny”', async () => {
    await ofertaZCena(SD, '10', '20.00', 19)
    const plan = await planCen(db, ctx(at(25 * H)))
    expect(plan.pozycje[0]).toMatchObject({ decyzja: 'POMIN', powod: expect.stringMatching(/^odczyt nieaktualny/) })
    await wyslijCeny(db, ctx(at(25 * H)))
    expect(cenoweWywolania()).toHaveLength(0)
    await odczyt(SD, '10', at(24 * H))
    await wyslijCeny(db, ctx(at(25 * H)))
    expect(cenoweWywolania()).toHaveLength(1)
  })

  it('ślad próby przed żądaniem: przerwany przebieg kończy następny tą samą referencją, reszta w tym samym przebiegu nową', async () => {
    await ofertaZCena(SD, '10', '20.00', 19)
    await ofertaZCena(SD, '12', '30.00', 29)
    // przerwany przebieg: ślad zapisany, wyniku brak (proces padł po żądaniu)
    await db.channelPriceSync.create({ data: { ...SD, offerExternalId: '10', pendingGr: 2000, pendingAt: at(H), reference: 'ref-przerwanej-proby' } })
    const w = await wyslijCeny(db, ctx(at(2 * H)))
    // dokończenie przerwanej próby tą samą referencją, potem druga oferta nową referencją, w jednym przebiegu
    expect(cenoweWywolania().map((c) => c.target)).toEqual(['10=2000PLN', '12=3000PLN'])
    expect(cenoweWywolania()[0]!.reference).toBe('ref-przerwanej-proby')
    expect(cenoweWywolania()[1]!.reference).not.toBe('ref-przerwanej-proby')
    expect(w.konta.find((k) => k.key === 'WOO:sd')).toMatchObject({ wyslane: 2, przyjete: 2, odrzucone: 0 })
    expect(await db.channelPriceSync.findFirstOrThrow({ where: { ...SD, offerExternalId: '10' } })).toMatchObject({ sentGr: 2000, pendingAt: null, reference: 'ref-przerwanej-proby' })
    await wyslijCeny(db, ctx(at(3 * H)))
    expect(cenoweWywolania()).toHaveLength(2)
  })

  it('dwie przerwane próby (dwie referencje) i nowa cena: każda referencja dokończona osobno, nowa cena też wychodzi', async () => {
    await ofertaZCena(SD, '10', '20.00', 19)
    await ofertaZCena(SD, '12', '30.00', 29)
    await ofertaZCena(SD, '14', '40.00', 39)
    await db.channelPriceSync.create({ data: { ...SD, offerExternalId: '10', pendingGr: 2000, pendingAt: at(H), reference: 'ref-a' } })
    await db.channelPriceSync.create({ data: { ...SD, offerExternalId: '12', pendingGr: 3000, pendingAt: at(H), reference: 'ref-b' } })
    await wyslijCeny(db, ctx(at(2 * H)))
    const w = cenoweWywolania().map((c) => [c.reference, c.target])
    expect(w).toHaveLength(3)
    expect(w).toContainEqual(['ref-a', '10=2000PLN'])
    expect(w).toContainEqual(['ref-b', '12=3000PLN'])
    expect(w[2]![1]).toBe('14=4000PLN')
    expect(['ref-a', 'ref-b']).not.toContain(w[2]![0])
  })

  it('pozycja z błędem przejściowym nie wstrzymuje innych cen konta', async () => {
    await ofertaZCena(SD, '10', '20.00', 19)
    state.priceFailures = ['PRZEJSCIOWY']
    await wyslijCeny(db, ctx(at(H)))
    await ofertaZCena(SD, '12', '30.00', 29)
    state.priceFailures = ['PRZEJSCIOWY']
    await wyslijCeny(db, ctx(at(2 * H)))
    // druga oferta wyszła w tym samym przebiegu co (znowu nieudane) dokończenie pierwszej
    expect(cenoweWywolania().map((c) => c.target)).toEqual(['10=2000PLN', '10=2000PLN', '12=3000PLN'])
    expect(state.prices.get('12')).toBe(3000)
  })

  it('błąd przejściowy zostawia ślad: następny przebieg ponawia tę samą próbę tą samą referencją', async () => {
    await ofertaZCena(SD, '10', '20.00', 19)
    state.priceFailures = ['PRZEJSCIOWY']
    await wyslijCeny(db, ctx(at(H)))
    const w = await db.channelPriceSync.findFirstOrThrow({ where: { ...SD, offerExternalId: '10' } })
    expect(w).toMatchObject({ pendingGr: 2000, sentGr: null })
    await wyslijCeny(db, ctx(at(2 * H)))
    expect(cenoweWywolania().map((c) => c.reference)).toEqual([w.reference, w.reference])
  })

  it('Allegro: najwyżej 100 różnych cen na przebieg, reszta w następnym; ta sama cena wielu ofert to jedna komenda', async () => {
    const AL = ACC.ALLEGRO
    registry = new AdapterRegistry([fakeDefinition(state, 'WOO', 'fake.v1', { prices: true }), fakeDefinition(state, 'ALLEGRO', 'fakeal.v1', { prices: true })])
    await db.channelConfig.update({
      where: { organizationId_channel_channelAccountId: { organizationId: ORG_A, ...AL } },
      data: { adapterKey: 'fakeal.v1', active: true, config: { zapisWlaczony: true, cenyWlaczone: true }, stockMode: 'PRACA', statusMode: 'PRACA', trackingMode: 'PRACA' },
    })
    await ustawRegulaKonta(db, { ...AL, mode: 'CENNIK', priceListId: cennik }, 'test')
    // 101 różnych cen + druga oferta z ceną pierwszej (ta sama komenda, nie liczy się do limitu)
    for (let i = 0; i < 102; i++) {
      const cena = i === 101 ? '30.00' : (30 + i).toFixed(2)
      const p = await product(db, `SKU-al-${i}`, 5)
      await offer(db, 'ALLEGRO', `a${i}`, p)
      await ustawCeneWCenniku(db, cennik, p, cena, 'test', T0)
      // w kanale o złotówkę mniej: zmiana poniżej progu, bez „Potwierdź”
      await db.channelOfferRead.create({ data: { ...AL, externalId: `a${i}`, priceGross: (Number(cena) - 1).toFixed(2), currency: 'PLN', state: 'POWIAZANA', runId: 'test', seenAt: T0 } })
    }
    const plan = await planCen(db, ctx(at(H)))
    const al = plan.pozycje.filter((p) => p.channel === 'ALLEGRO')
    expect(al.filter((p) => p.decyzja === 'WYSLIJ')).toHaveLength(101)
    expect(al.filter((p) => p.decyzja === 'POMIN').map((p) => p.powod)).toEqual([expect.stringMatching(/ponad 100 różnych cen/)])
  })

  it('brak zmiany = zero żądań', async () => {
    await ofertaZCena(SD, '10', '20.00', 20)
    expect((await planCen(db, ctx(at(H)))).pozycje).toHaveLength(0)
    await wyslijCeny(db, ctx(at(H)))
    expect(cenoweWywolania()).toHaveLength(0)
  })

  it('„inna waluta”, „cena nieaktualna”, „brak ceny w cenniku”, „kanał nie podał ceny” i nieznana waluta nigdy nie wysyłają', async () => {
    await ofertaZCena(SD, '20', '20.00', 19, { waluta: 'EUR' }) // inna waluta
    await ofertaZCena(SD, '21', null, 19) // brak ceny w cenniku
    await ofertaZCena(SD, '22', '20.00', null) // kanał nie podał ceny
    await ofertaZCena(SD, '23', '20.00', 19, { waluta: null }) // waluta nieznana
    // cennik z wFirmy bez pełnego odczytu = ceny nieaktualne
    const wf = await utworzCennik(db, { key: 'wf', name: 'Z wFirmy', source: 'WFIRMA', wfirmaPriceName: 'detaliczna' }, 'test')
    const p = await ofertaZCena(LAMPY, '24', null, 19)
    await db.priceListEntry.create({ data: { priceListId: wf, productId: p, priceGross: '20.00', source: 'WFIRMA', readAt: T0, changedAt: T0 } })
    await ustawRegulaKonta(db, { ...LAMPY, mode: 'CENNIK', priceListId: wf }, 'test')
    const plan = await planCen(db, ctx(at(H)))
    expect(plan.doWyslania).toBe(0)
    expect(plan.pozycje.map((x) => [x.externalId, x.decyzja])).toEqual([['23', 'POMIN']])
    await wyslijCeny(db, ctx(at(H)))
    expect(cenoweWywolania()).toHaveLength(0)
  })

  it('promocja w kanale: nowa cena regularna nie wyższa od promocyjnej jest pomijana; wyższa idzie', async () => {
    await ofertaZCena(SD, '30', '13.00', 14, { promo: 13 })
    await ofertaZCena(SD, '31', '15.00', 14, { promo: 12 })
    const plan = await planCen(db, ctx(at(H)))
    expect(plan.pozycje.map((x) => [x.externalId, x.decyzja])).toEqual([
      ['30', 'POMIN'],
      ['31', 'WYSLIJ'],
    ])
    await wyslijCeny(db, ctx(at(H)))
    expect(cenoweWywolania().map((c) => c.target)).toEqual(['31=1500PLN'])
  })
})

describe('próg zmiany ceny', () => {
  it('zmiana ponad 30% czeka na „Potwierdź”; potwierdzona kwota idzie, inna kwota nie', async () => {
    await ofertaZCena(SD, '10', '20.00', 10)
    let plan = await planCen(db, ctx(at(H)))
    expect(plan.pozycje[0]).toMatchObject({ decyzja: 'DO_POTWIERDZENIA', zmianaProc: 100 })
    await wyslijCeny(db, ctx(at(H)))
    expect(cenoweWywolania()).toHaveLength(0)
    await expect(potwierdzZmiane(db, ctx(at(H)), { konto: 'WOO:sd', externalId: '10', nowaGr: 1900 }, 'test')).rejects.toBeInstanceOf(ZapisCenError)
    await potwierdzZmiane(db, ctx(at(H)), { konto: 'WOO:sd', externalId: '10', nowaGr: 2000 }, 'test')
    plan = await planCen(db, ctx(at(H)))
    expect(plan.pozycje[0]).toMatchObject({ decyzja: 'WYSLIJ' })
    await wyslijCeny(db, ctx(at(H)))
    expect(cenoweWywolania().map((c) => c.target)).toEqual(['10=2000PLN'])
    // potwierdzenie było na 20,00: cena z cennika zmieniona na 25,00 znów czeka
    const p = (await db.channelOffer.findFirstOrThrow({ where: { ...SD, externalId: '10' } })).productId
    await ustawCeneWCenniku(db, cennik, p, '25.00', 'test', at(H))
    expect((await planCen(db, ctx(at(2 * H)))).pozycje[0]).toMatchObject({ decyzja: 'DO_POTWIERDZENIA', nowaGr: 2500 })
  })

  it('próg ustawiany w firmie w zakresie 1–100%; ponad 100 i zła wartość = odmowa', async () => {
    await ofertaZCena(SD, '10', '20.00', 10)
    await expect(ustawProgZmianyCen(db, '0', 'test')).rejects.toBeInstanceOf(ZapisCenError)
    await expect(ustawProgZmianyCen(db, '12,5', 'test')).rejects.toBeInstanceOf(ZapisCenError)
    await expect(ustawProgZmianyCen(db, '150', 'test')).rejects.toBeInstanceOf(ZapisCenError)
    await ustawProgZmianyCen(db, '100', 'test')
    const plan = await planCen(db, ctx(at(H)))
    expect(plan.prog).toBe(100)
    expect(plan.pozycje[0]).toMatchObject({ decyzja: 'WYSLIJ' }) // podwyżka o 100% przy progu 100%
  })

  it('obniżka poniżej dolnej granicy i oferta bez ceny w kanale czekają na „Potwierdź” przy każdym progu', async () => {
    await ustawProgZmianyCen(db, '100', 'test')
    await ofertaZCena(SD, '10', '0.01', 50) // 50,00 → 0,01 zł (literówka w cenniku)
    await ofertaZCena(SD, '12', '9.00', 20) // 20,00 → 9,00 zł: poniżej 50% ceny w kanale
    await ofertaZCena(SD, '14', '20.00', null) // kanał bez ceny
    await ofertaZCena(SD, '16', '10.00', 20) // dokładnie 50%: przechodzi
    const plan = await planCen(db, ctx(at(H)))
    const d = Object.fromEntries(plan.pozycje.map((p) => [p.externalId, p.decyzja]))
    expect(d).toMatchObject({ '10': 'DO_POTWIERDZENIA', '12': 'DO_POTWIERDZENIA', '16': 'WYSLIJ' })
    // kanał bez ceny: wiersz „kanał nie podał ceny” nie jest różnicą, a gdyby był, czeka na potwierdzenie
    expect(d['14']).toBeUndefined()
    // dolna granica ustawialna (1–99); próg i granica w jednej akcji
    await ustawProgZmianyCen(db, '100', 'test', '40')
    expect(Object.fromEntries((await planCen(db, ctx(at(H)))).pozycje.map((p) => [p.externalId, p.decyzja]))).toMatchObject({ '12': 'WYSLIJ', '10': 'DO_POTWIERDZENIA' })
    await expect(ustawProgZmianyCen(db, '30', 'test', '100')).rejects.toBeInstanceOf(ZapisCenError)
    await wyslijCeny(db, ctx(at(H)))
    expect(cenoweWywolania().map((c) => c.target)).toEqual(['12=900PLN,16=1000PLN'])
  })

  it('próg: porównanie bez zaokrąglenia (30,04% przy progu 30% czeka); potwierdzenie ważne 7 dni', async () => {
    await ofertaZCena(SD, '10', '130.04', 100)
    let plan = await planCen(db, ctx(at(H)))
    expect(plan.pozycje[0]).toMatchObject({ decyzja: 'DO_POTWIERDZENIA' })
    await potwierdzZmiane(db, ctx(at(H)), { konto: 'WOO:sd', externalId: '10', nowaGr: 13004 }, 'test')
    await odczyt(SD, '10', at(8 * 24 * H))
    plan = await planCen(db, ctx(at(8 * 24 * H + H)))
    expect(plan.pozycje[0]).toMatchObject({ decyzja: 'DO_POTWIERDZENIA' }) // potwierdzenie sprzed 8 dni wygasło
  })
})

describe('tryb konta i instancja', () => {
  it('konto w trybie podglądu z oboma wyłącznikami: zero żądań, powód jak na ekranie konta; włączenie wysyłki cen odmówione', async () => {
    await konto(SD, { zapisWlaczony: true, cenyWlaczone: true }, 'CIEN')
    await ofertaZCena(SD, '10', '20.00', 19)
    const plan = await planCen(db, ctx(at(H)))
    expect(plan.konta.find((k) => k.channelAccountId === 'sd')?.powod).toBe('konto w trybie podglądu: liczymy, co byśmy wysłali, ale nic nie wychodzi')
    await wyslijCeny(db, ctx(at(H)))
    expect(cenoweWywolania()).toHaveLength(0)
    await konto(SD, { zapisWlaczony: true }, 'CIEN')
    await expect(ustawCenyKonta(db, SD, true, { actorId: 'test', registry, env: SRC.env, firmaZBl: false })).rejects.toThrow(/Tylko podgląd/)
    await konto(SD, { zapisWlaczony: false }, 'PRACA')
    await expect(ustawCenyKonta(db, SD, true, { actorId: 'test', registry, env: SRC.env, firmaZBl: false })).rejects.toThrow(/Zapis do sklepu/)
  })

  it('kolejna oferta, której kanał nie pokazał ceny po 3 próbach, daje nowy alert; ten sam zestaw nie dubluje', async () => {
    await ofertaZCena(SD, '10', '20.00', 19)
    await ofertaZCena(SD, '12', '30.00', 29)
    // stan po trzech wysyłkach, których kanał nie pokazał (odczyt po wysyłce dalej ze starą ceną)
    const nieprzyjeta = (id: string, gr: number) => db.channelPriceSync.create({ data: { ...SD, offerExternalId: id, sentGr: gr, currency: 'PLN', sentAt: at(H), unconfirmed: 2 } })
    await nieprzyjeta('10', 2000)
    for (const id of ['10', '12']) await odczyt(SD, id, at(2 * H))
    const alerty = () => db.alert.findMany({ where: { kind: CENY_ZAPIS_ALERT }, orderBy: { createdAt: 'asc' } })
    await wyslijCeny(db, ctx(at(3 * H)))
    await wyslijCeny(db, ctx(at(4 * H)))
    expect(await alerty()).toHaveLength(1)
    await db.channelPriceSync.deleteMany({ where: { ...SD, offerExternalId: '12' } })
    await nieprzyjeta('12', 3000)
    await wyslijCeny(db, ctx(at(5 * H)))
    const po = await alerty()
    expect(po).toHaveLength(2)
    expect(po[1]!.message).toMatch(/2 ofert: 10, 12/)
    // stary alert zamknięty, otwarty tylko aktualny zestaw
    expect(po.filter((a) => a.closedAt === null).map((a) => a.id)).toEqual([po[1]!.id])
    await wyslijCeny(db, ctx(at(6 * H)))
    expect(await alerty()).toHaveLength(2)
  })

  it('firma bez przeprowadzki z zewnętrznego systemu na instancji bez zgody na tryb pracy wysyła ceny', async () => {
    await ofertaZCena(SD, '10', '20.00', 19)
    const bezZgody = { registry, secrets: { env: {}, envFallback: false }, now: at(H) }
    const plan = await planCen(db, { ...bezZgody, env: {} })
    expect(plan.konta.find((k) => k.channelAccountId === 'sd')?.powod).toBeNull()
    await wyslijCeny(db, bezZgody)
    expect(cenoweWywolania()).toHaveLength(1)
  })

  it('bramka instancji: firma przechodząca z BaseLinkera bez trybu pracy na instancji nic nie wysyła', async () => {
    await db.organization.update({ where: { id: ORG_A }, data: { settings: { baselinker: { inventoryId: '1' } } } })
    await ofertaZCena(SD, '10', '20.00', 19)
    const bezPracy = { registry, secrets: { env: {}, envFallback: false }, now: at(H) }
    const plan = await planCen(db, { ...bezPracy, env: {} })
    expect(plan.konta.find((k) => k.channelAccountId === 'sd')?.powod).toMatch(/tryb pracy/)
    await wyslijCeny(db, bezPracy)
    expect(cenoweWywolania()).toHaveLength(0)
    await expect(ustawCenyKonta(db, LAMPY, false, { actorId: 'test', registry })).resolves.toBe('ZMIENIONO')
    await expect(ustawCenyKonta(db, LAMPY, true, { actorId: 'test', registry, env: {}, firmaZBl: true })).rejects.toThrow(/tryb pracy/)
    await wyslijCeny(db, ctx(at(H)))
    expect(cenoweWywolania()).toHaveLength(1)
  })
})

describe('wstrzymanie całości', () => {
  it('otwarty alert o cenach z wFirmy: nic nie wychodzi', async () => {
    await ofertaZCena(SD, '10', '20.00', 19)
    await db.alert.create({ data: { kind: 'WFIRMA_CENY_BLAD', ref: 'ceny', message: 'test' } })
    const w = await wyslijCeny(db, ctx(at(H)))
    expect(w).toEqual({ wstrzymane: WSTRZYMANE_ALERT, konta: [] })
    expect(cenoweWywolania()).toHaveLength(0)
  })

  it('przerwany zapis cen ostatniej strony odczytu wFirmy: nic nie wychodzi; udany odczyt zdejmuje blokadę', async () => {
    await ofertaZCena(SD, '10', '20.00', 19)
    await db.wfirmaQueueState.upsert({ where: { organizationId: ORG_A }, create: { fullReadPricesPendingAt: T0 }, update: { fullReadPricesPendingAt: T0 } })
    expect(await wyslijCeny(db, ctx(at(H)))).toEqual({ wstrzymane: WSTRZYMANE_ODCZYT, konta: [] })
    expect(cenoweWywolania()).toHaveLength(0)
    const odczyt: OdczytStanowWfirma = {
      readGoods: async (): Promise<GoodCount[]> => [],
      readGoodsPage: async () => ({ items: [], last: true }),
    }
    await requestFullRead(db, { now: at(H) })
    await runWfirmaQueue(db, { odczyt }, { now: at(H), clock: () => at(H) })
    expect((await db.wfirmaQueueState.findFirstOrThrow()).fullReadPricesPendingAt).toBeNull()
    await wyslijCeny(db, ctx(at(2 * H)))
    expect(cenoweWywolania()).toHaveLength(1)
  })

  it('błąd zapisu cen na ostatniej stronie: alert otwarty, znacznik zdjęty, wysyłka wstrzymana przez alert', async () => {
    const wf = await utworzCennik(db, { key: 'wf', name: 'Z wFirmy', source: 'WFIRMA', wfirmaPriceName: 'detaliczna' }, 'test')
    await product(db, 'G-1', 1, { wfirmaGoodId: 'g-1' })
    const odczyt: OdczytStanowWfirma = {
      readGoods: async (): Promise<GoodCount[]> => [],
      // kwota poza zakresem kolumny: zapis ceny rzuca błąd bazy
      readGoodsPage: async () => ({ items: [{ wfirmaGoodId: 'g-1', count: 1, prices: [{ name: 'detaliczna', net: null, gross: 1e13 }] }], last: true }),
    }
    await requestFullRead(db, { now: at(H) })
    await runWfirmaQueue(db, { odczyt }, { now: at(H), clock: () => at(H) })
    expect((await db.wfirmaQueueState.findFirstOrThrow()).fullReadPricesPendingAt).toBeNull()
    expect(await db.alert.count({ where: { kind: 'WFIRMA_CENY_BLAD', closedAt: null } })).toBe(1)
    expect((await db.priceList.findFirstOrThrow({ where: { id: wf } })).lastReadAt).toBeNull()
    expect((await planCen(db, ctx(at(H)))).wstrzymane).toBe(WSTRZYMANE_ALERT)
  })
})

describe('błędy kanału', () => {
  it('trwały błąd tej samej ceny nie wraca w pętli; jeden alert na konto i przebieg; nowa cena idzie od razu', async () => {
    const p = await ofertaZCena(SD, '10', '20.00', 19)
    await ofertaZCena(SD, '12', '20.00', 19)
    state.priceRejects.set('10', 'oferta zakończona')
    const w = await wyslijCeny(db, ctx(at(H)))
    expect(w.konta[0]).toMatchObject({ wyslane: 2, przyjete: 1, odrzucone: 1 })
    expect(await db.channelPriceSync.findFirstOrThrow({ where: { ...SD, offerExternalId: '10' } })).toMatchObject({ failures: 1, failedGr: 2000, lastError: 'oferta zakończona' })
    expect(await db.alert.count({ where: { kind: CENY_ZAPIS_ALERT } })).toBe(1)
    await wyslijCeny(db, ctx(at(2 * H)))
    await wyslijCeny(db, ctx(at(3 * H)))
    expect(cenoweWywolania()).toHaveLength(1)
    expect(await db.alert.count({ where: { kind: CENY_ZAPIS_ALERT } })).toBe(1)
    const plan = await planCen(db, ctx(at(3 * H)))
    expect(plan.pozycje.find((x) => x.externalId === '10')?.powod).toMatch(/kanał odrzucił tę cenę/)
    await ustawCeneWCenniku(db, cennik, p, '21.00', 'test', at(3 * H))
    await wyslijCeny(db, ctx(at(4 * H)))
    expect(cenoweWywolania().map((c) => c.target)).toEqual(['10=2000PLN,12=2000PLN', '10=2100PLN'])
  })

  it('wyjątek na jednym koncie nie zatrzymuje drugiego; błąd zapisany, następny przebieg ponawia', async () => {
    await ofertaZCena(SD, '10', '20.00', 19)
    await ofertaZCena(LAMPY, '11', '20.00', 19)
    state.priceFailures.push('WYJATEK') // pierwsze konto w kolejności (lampy)
    const w = await wyslijCeny(db, ctx(at(H)))
    expect(w.konta.find((k) => k.key === 'WOO:lampy')?.blad).toMatch(/gniazdo/)
    expect(w.konta.find((k) => k.key === 'WOO:sd')).toMatchObject({ przyjete: 1 })
    expect(await db.alert.count({ where: { kind: CENY_ZAPIS_ALERT, ref: 'WOO:lampy' } })).toBe(1)
    expect(await db.channelPriceSync.findFirstOrThrow({ where: { ...LAMPY, offerExternalId: '11' } })).toMatchObject({ failures: 0, lastError: expect.stringMatching(/gniazdo/) })
    await wyslijCeny(db, ctx(at(2 * H)))
    expect(state.prices.get('11')).toBe(2000)
  })

  it('przejściowy błąd kanału (429): bez licznika trwałych błędów, następny przebieg wysyła', async () => {
    await ofertaZCena(SD, '10', '20.00', 19)
    await konto(LAMPY, { zapisWlaczony: true })
    state.priceFailures.push('PRZEJSCIOWY')
    const w = await wyslijCeny(db, ctx(at(H)))
    expect(w.konta[0]?.przyjete).toBe(0)
    await wyslijCeny(db, ctx(at(2 * H)))
    expect(state.prices.get('10')).toBe(2000)
  })
})

describe('odczyt ofert a waluta', () => {
  it('chwilowy brak waluty w odczycie nie kasuje waluty znanej z poprzedniego odczytu', async () => {
    let waluta: string | null = 'PLN'
    const manifest = { ...fakeManifest('WOO'), capabilities: [...fakeManifest('WOO').capabilities, 'offers.read' as const] }
    const adapter = {
      manifest,
      testConnection: async () => ({ ok: true, message: 'OK' }),
      listOffers: async () => ({ items: [{ externalId: '40', sku: 'SKU-W', ean: null, name: 'Oferta testowa', qty: 1, active: true, priceGross: 10, currency: waluta } as ChannelOfferRow], nextCursor: null }),
    } as unknown as ChannelAdapter
    const opts = { hasBl: false, hasWfirma: false, actorId: 'test', now: T0 }
    await pobierzOferty(db, SD, adapter, opts)
    expect((await db.channelOfferRead.findFirstOrThrow({ where: { ...SD, externalId: '40' } })).currency).toBe('PLN')
    waluta = null
    await pobierzOferty(db, SD, adapter, { ...opts, now: at(H) })
    expect((await db.channelOfferRead.findFirstOrThrow({ where: { ...SD, externalId: '40' } })).currency).toBe('PLN')
    waluta = 'EUR'
    await pobierzOferty(db, SD, adapter, { ...opts, now: at(2 * H) })
    expect((await db.channelOfferRead.findFirstOrThrow({ where: { ...SD, externalId: '40' } })).currency).toBe('EUR')
  })
})

describe('wynik importu cen (kanał z importem plikiem)', () => {
  const EM = ACC.EMPIK
  let statusy: Map<string, PriceImportStatus>

  async function przygotuj() {
    statusy = new Map()
    const base = fakeDefinition(state, 'EMPIK', 'fakeem.v1', { prices: true })
    const def = { manifest: base.manifest, create: (...a: Parameters<typeof base.create>) => Object.assign(base.create(...a), { getPriceImportStatus: async (ref: string) => statusy.get(ref) ?? { state: 'W_TOKU' as const } }) }
    registry = new AdapterRegistry([fakeDefinition(state, 'WOO', 'fake.v1', { prices: true }), def])
    await db.channelConfig.update({
      where: { organizationId_channel_channelAccountId: { organizationId: ORG_A, ...EM } },
      data: { adapterKey: 'fakeem.v1', active: true, config: { zapisWlaczony: true, cenyWlaczone: true }, stockMode: 'PRACA', statusMode: 'PRACA', trackingMode: 'PRACA' },
    })
    for (const [i, id] of ['e1', 'e2'].entries())
      await db.channelPriceSync.create({ data: { ...EM, offerExternalId: id, sentGr: 2000 + i, currency: 'PLN', sentAt: at(H), externalRef: `PRI01:imp1#${i + 2}#sku-${id}` } })
    const acc = (await loadChannelAccounts(db, { activeOnly: false })).find((a) => a.channel === 'EMPIK')!
    return acc
  }
  const wpisy = () => db.channelPriceSync.findMany({ where: EM, orderBy: { offerExternalId: 'asc' } })

  it('import w toku: bez zmian; gotowy z odrzuconą linią: ta oferta trwały błąd, druga odczytana, jeden alert', async () => {
    const acc = await przygotuj()
    await sprawdzImportyCen(db, ctx(at(2 * H)), acc, at(2 * H))
    expect((await wpisy()).map((w) => w.importCheckedAt)).toEqual([null, null])
    statusy.set('PRI01:imp1', { state: 'GOTOWE', odrzucone: 1, linie: new Map([[3, 'cena poniżej minimum']]), kody: new Map() })
    await sprawdzImportyCen(db, ctx(at(3 * H)), acc, at(3 * H))
    const [e1, e2] = await wpisy()
    expect(e1).toMatchObject({ failures: 0, sentGr: 2000, importCheckedAt: at(3 * H) })
    expect(e2).toMatchObject({ failures: 1, failedGr: 2001, sentGr: null, importCheckedAt: at(3 * H) })
    expect(e2!.lastError).toMatch(/cena poniżej minimum/)
    expect(await db.alert.count({ where: { kind: CENY_ZAPIS_ALERT, closedAt: null } })).toBe(1)
    // drugi raz nic: import już odczytany
    await sprawdzImportyCen(db, ctx(at(4 * H)), acc, at(4 * H))
    expect((await wpisy())[1]!.failures).toBe(1)
  })

  it('import w toku dłużej niż limit nie blokuje: jego oferty niepotwierdzone, późniejsze importy odczytane w tym samym przebiegu', async () => {
    const acc = await przygotuj()
    await db.channelPriceSync.create({ data: { ...EM, offerExternalId: 'e3', sentGr: 3000, currency: 'PLN', sentAt: at(2 * H), externalRef: 'PRI01:imp2#2#sku-e3' } })
    await db.channelPriceSync.create({ data: { ...EM, offerExternalId: 'e4', sentGr: 4000, currency: 'PLN', sentAt: at(3 * H), externalRef: 'PRI01:imp3#2#sku-e4' } })
    statusy.set('PRI01:imp2', { state: 'GOTOWE', odrzucone: 1, linie: new Map([[2, 'zła cena']]), kody: new Map() })
    statusy.set('PRI01:imp3', { state: 'GOTOWE', odrzucone: 0, linie: new Map(), kody: new Map() })
    // imp1 w toku od godziny: czeka, ale imp2 i imp3 odczytane mimo to
    await sprawdzImportyCen(db, ctx(at(4 * H)), acc, at(4 * H))
    let [e1, e2, e3, e4] = await wpisy()
    expect([e1!.importCheckedAt, e2!.importCheckedAt]).toEqual([null, null])
    expect(e3).toMatchObject({ failures: 1, importCheckedAt: at(4 * H) })
    expect(e4).toMatchObject({ failures: 0, importCheckedAt: at(4 * H) })
    // imp1 po 6 h od wysłania dalej w toku: niepotwierdzone (bez licznika trwałych błędów), przestaje blokować
    await sprawdzImportyCen(db, ctx(at(7 * H + 1)), acc, at(7 * H + 1))
    ;[e1, e2] = await wpisy()
    expect(e1).toMatchObject({ failures: 0, sentGr: 2000, importCheckedAt: at(7 * H + 1) })
    expect(e1!.lastError).toMatch(/nie zakończył importu/)
  })

  it('import odrzucony w całości: wszystkie oferty importu z trwałym błędem', async () => {
    const acc = await przygotuj()
    statusy.set('PRI01:imp1', { state: 'NIEUDANE', message: 'zły plik' })
    await sprawdzImportyCen(db, ctx(at(2 * H)), acc, at(2 * H))
    expect((await wpisy()).map((w) => [w.failures, w.sentGr])).toEqual([[1, null], [1, null]])
    expect(await db.alert.count({ where: { kind: CENY_ZAPIS_ALERT, closedAt: null } })).toBe(1)
  })
})
