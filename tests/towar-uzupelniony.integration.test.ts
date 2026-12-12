// „Towar uzupełniony” na zamówieniu z brakami: odczyt stanu brakujących produktów ze źródła (atrapa wFirmy), zwykły
// przydział w kolejności kolejki, wynik w historii; firma ze stanem w Kompletorze bez odczytu; błędy źródła bez zmian.
import { afterAll, beforeEach, describe, expect, it } from 'vitest'
import { korektaStanu } from '@/lib/kanaly/korekta-stanu'
import { stanSprawdzenia, stanSprawdzeniaProduktow, wynikNaStanowisku, zadanieTowarUzupelniony, zlecTowarDlaProduktu, zlecTowarNaStanowisku, zlecTowarUzupelniony } from '@/lib/karta/towar-uzupelniony'
import { opisZdarzenia } from '@/lib/karta/historia'
import { odczytStanowNaZadanie, type OdczytStanowWfirma } from '@/lib/rdzen/kolejka-wfirmy'
import { DEFAULT_WAREHOUSE } from '@/lib/rdzen/stan'
import { KolejkaZajetaError, TOWAR_UZUPELNIONY, TOWAR_UZUPELNIONY_JOB, TOWAR_UZUPELNIONY_PRODUKT, wnioskiProduktu, wnioskiTowaru, type WynikSprawdzenia } from '@/lib/rdzen/towar-uzupelniony'
import { rozpoznajSkan } from '@/lib/stanowisko/cwiczenie'
import { drukujKarty } from '@/lib/stanowisko/karty'
import { ingestOrder } from '@/lib/rdzen/zamowienia'
import { ORG_B, testDb, truncateAll } from './db'
import { ACC, expectInvariants, FakeWfirma, order, product, seedBase, stockOf, T0 } from './rdzen-fixtures'

const db = testDb({ poolMax: 10 })
const dbB = testDb({ organizationId: ORG_B })
beforeEach(async () => {
  await truncateAll(db)
  await seedBase(db)
})
afterAll(async () => {
  await db.$disconnect()
  await dbB.$disconnect()
})

const M = 60_000
const at = (ms: number) => new Date(T0.getTime() + ms)
const WH = '999001' // Warehouse.wfirmaWarehouseId z seedBase
const USER = 'uzytkownik1'
const secrets = { env: {}, envFallback: false }

const braki = async (orderId: string) => (await db.shortage.findMany({ where: { orderId }, orderBy: { createdAt: 'asc' } })).map((s) => `${s.state}:${s.qtyBase}`)
const wyniki = async (orderId: string) =>
  (await db.orderEvent.findMany({ where: { orderId, kind: TOWAR_UZUPELNIONY }, orderBy: { createdAt: 'asc' } })).map((e) => e.data as Record<string, unknown>)

/** Zlecenie z karty + wykonanie zadania workera z atrapą wFirmy (jak worker po kilku sekundach). */
async function kliknijIWykonaj(orderId: string, wf: OdczytStanowWfirma, now: Date) {
  const z = await zlecTowarUzupelniony(db, { orderId, userId: USER, now })
  expect(z.typ).toBe('zlecone')
  const job = await db.job.findFirstOrThrow({ where: { kind: TOWAR_UZUPELNIONY_JOB, status: 'PENDING' } })
  await zadanieTowarUzupelniony(db, job.payload, { secrets, job: { attempts: 1, maxAttempts: 4 }, czytnik: async () => wf, now })
  await db.job.update({ where: { id: job.id }, data: { status: 'DONE', dedupeKey: null } })
  return (await wyniki(orderId)).at(-1)!
}

describe('Towar uzupełniony', () => {
  it('lustro wFirmy: towar przyjęty w wFirmie → odczyt tylko brakującego produktu, brak zamknięty, flaga zdjęta, wpis kto i wynik', async () => {
    const a = await product(db, 'A', 1, { wfirmaGoodId: 'g-a' })
    const b = await product(db, 'B', 5, { wfirmaGoodId: 'g-b' })
    const r = await ingestOrder(db, order([{ productId: a, qty: 3 }, { productId: b, qty: 1 }], { createdAtChannel: at(0) }), { now: at(0) })
    expect(await braki(r.orderId!)).toEqual(['OPEN:2'])
    const wf = new FakeWfirma()
    wf.counts.set(`${WH}:g-a`, 4) // PZ w wFirmie: +3
    wf.counts.set(`${WH}:g-b`, 100) // nie brakuje: nie może zostać odczytany
    const w = await kliknijIWykonaj(r.orderId!, wf, at(10 * M))
    expect(w).toMatchObject({ etap: 'WYNIK', wynik: 'ZAMKNIETY', zrodlo: 'WFIRMA' })
    expect(wf.log).toEqual(['readGoods'])
    expect(await braki(r.orderId!)).toEqual(['RESOLVED:2'])
    expect(await stockOf(db, a)).toMatchObject({ physical: 4, reserved: 3 })
    expect((await stockOf(db, b)).physical).toBe(5) // odczyt nie objął produktu bez braku
    const o = await db.order.findUniqueOrThrow({ where: { id: r.orderId! } })
    expect((o.flags as Record<string, unknown> | null)?.['brakuje']).toBeFalsy()
    const zdarzenia = await db.orderEvent.findMany({ where: { orderId: r.orderId!, kind: TOWAR_UZUPELNIONY }, orderBy: { createdAt: 'asc' } })
    expect(zdarzenia.map((e) => [e.actorId, (e.data as { etap: string }).etap])).toEqual([
      [`user:${USER}`, 'ZLECONE'],
      [`user:${USER}`, 'WYNIK'],
    ])
    expect(opisZdarzenia(TOWAR_UZUPELNIONY, zdarzenia[1]!.data)).toContain('braki zamknięte')
    expect(await db.wfirmaQueueState.findFirstOrThrow()).toMatchObject({ runLockId: null, runLockUntil: null })
    await expectInvariants(db)
  })

  it('źródło nadal bez towaru → brak zostaje, komunikat: ile brakuje wg wFirmy i co zrobić; stanu nie tworzy', async () => {
    const a = await product(db, 'A', 0, { wfirmaGoodId: 'g-a' })
    const r = await ingestOrder(db, order([{ productId: a, qty: 2 }]), { now: at(0) })
    const wf = new FakeWfirma()
    wf.counts.set(`${WH}:g-a`, 0)
    const w = await kliknijIWykonaj(r.orderId!, wf, at(M))
    expect(w).toMatchObject({ wynik: 'BEZ_ZMIAN' })
    expect(await braki(r.orderId!)).toEqual(['OPEN:2'])
    expect(await stockOf(db, a)).toMatchObject({ physical: 0, reserved: 0 })
    const tekst = wnioskiTowaru(w).join(' ')
    expect(tekst).toContain('brakuje 2 szt.')
    expect(tekst).toContain('w wFirmie jest 0 szt.')
    expect(tekst).toContain('przyjmij go dokumentem w wFirmie')
    const s = await stanSprawdzenia(db, r.orderId!, new Date())
    expect(s).toMatchObject({ trwa: false, wynik: 'BEZ_ZMIAN' })
  })

  it('częściowe pokrycie → część braku zamknięta, reszta czeka; zestaw liczy się składnikami', async () => {
    const a = await product(db, 'A', 0, { wfirmaGoodId: 'g-a' })
    const r = await ingestOrder(db, order([{ productId: a, qty: 5 }]), { now: at(0) })
    const wf = new FakeWfirma()
    wf.counts.set(`${WH}:g-a`, 2)
    const w = await kliknijIWykonaj(r.orderId!, wf, at(M))
    expect(w).toMatchObject({ wynik: 'CZESCIOWO' })
    expect((await braki(r.orderId!)).sort()).toEqual(['OPEN:3', 'RESOLVED:2'])
    expect(wnioskiTowaru(w).join(' ')).toContain('brakuje 3 szt.')
    await expectInvariants(db)
  })

  it('dwa zamówienia na ten sam produkt: kliknięte nowsze nie omija starszego; komunikat mówi, że towar dostało starsze', async () => {
    const a = await product(db, 'A', 0, { wfirmaGoodId: 'g-a' })
    const starsze = await ingestOrder(db, order([{ productId: a, qty: 1 }], { createdAtChannel: at(0) }), { now: at(0) })
    const nowsze = await ingestOrder(db, order([{ productId: a, qty: 1 }], { createdAtChannel: at(M) }), { now: at(M) })
    const wf = new FakeWfirma()
    wf.counts.set(`${WH}:g-a`, 1)
    const w = await kliknijIWykonaj(nowsze.orderId!, wf, at(5 * M))
    expect(await braki(starsze.orderId!)).toEqual(['RESOLVED:1'])
    expect(await braki(nowsze.orderId!)).toEqual(['OPEN:1'])
    expect(w).toMatchObject({ wynik: 'BEZ_ZMIAN' })
    expect((w['pozycje'] as { przedWKolejce: number; dostaliInni: number }[])[0]).toMatchObject({ przedWKolejce: 1, dostaliInni: 1 })
    expect(wnioskiTowaru(w).join(' ')).toContain('Towar dostały najpierw starsze zamówienia z kolejki (1)')
    await expectInvariants(db)
  })

  it('podwójne kliknięcie: jedno zadanie, drugie „trwa”; karta czeka na wynik; po wyniku można kliknąć znowu', async () => {
    const a = await product(db, 'A', 0, { wfirmaGoodId: 'g-a' })
    const r = await ingestOrder(db, order([{ productId: a, qty: 2 }]), { now: at(0) })
    expect((await zlecTowarUzupelniony(db, { orderId: r.orderId!, userId: USER })).typ).toBe('zlecone')
    expect((await zlecTowarUzupelniony(db, { orderId: r.orderId!, userId: USER })).typ).toBe('trwa')
    expect(await db.job.count({ where: { kind: TOWAR_UZUPELNIONY_JOB } })).toBe(1)
    expect((await stanSprawdzenia(db, r.orderId!))?.trwa).toBe(true)
    const job = await db.job.findFirstOrThrow({ where: { kind: TOWAR_UZUPELNIONY_JOB } })
    const wf = new FakeWfirma()
    wf.counts.set(`${WH}:g-a`, 0)
    await zadanieTowarUzupelniony(db, job.payload, { secrets, job: { attempts: 1, maxAttempts: 4 }, czytnik: async () => wf })
    await db.job.update({ where: { id: job.id }, data: { status: 'DONE', dedupeKey: null } })
    expect((await stanSprawdzenia(db, r.orderId!))?.trwa).toBe(false)
    // od razu po wyniku: stan czytany przed chwilą, więc hamulec (wynik w akcji, bez nowego zadania); po minucie zadanie
    expect((await zlecTowarUzupelniony(db, { orderId: r.orderId!, userId: USER })).typ).toBe('wynik')
    expect((await zlecTowarUzupelniony(db, { orderId: r.orderId!, userId: USER, now: new Date(Date.now() + 2 * M) })).typ).toBe('zlecone')
    // zamówienie bez braków: nic do sprawdzenia
    const bez = await ingestOrder(db, order([{ productId: await product(db, 'B', 5), qty: 1 }]), { now: at(0) })
    expect((await zlecTowarUzupelniony(db, { orderId: bez.orderId!, userId: USER })).typ).toBe('bez-brakow')
  })

  it('firma ze stanem w Kompletorze: bez odczytu i bez zadania — przydział od razu z bazy; drugi klik = nic do sprawdzenia', async () => {
    await db.warehouse.updateMany({ where: { id: DEFAULT_WAREHOUSE }, data: { stockSource: 'KOMPLETOR', wfirmaWarehouseId: null } })
    const a = await product(db, 'A', 0)
    const r = await ingestOrder(db, order([{ productId: a, qty: 2 }]), { now: at(0) })
    await korektaStanu(db, { productId: a, physicalAfter: 2, reason: 'przyjęcie z produkcji' }, { actorId: `user:${USER}`, now: at(M) })
    await db.outboxEvent.deleteMany({ where: { kind: 'ALLOCATE' } }) // przydział w tle jeszcze nie przeszedł
    const z = await zlecTowarUzupelniony(db, { orderId: r.orderId!, userId: USER, now: at(2 * M) })
    expect(z).toMatchObject({ typ: 'wynik', wynik: { wynik: 'ZAMKNIETY', zrodlo: 'KOMPLETOR' } })
    expect(await db.job.count({ where: { kind: TOWAR_UZUPELNIONY_JOB } })).toBe(0)
    expect(await braki(r.orderId!)).toEqual(['RESOLVED:2'])
    expect((await zlecTowarUzupelniony(db, { orderId: r.orderId!, userId: USER })).typ).toBe('bez-brakow')
    await expectInvariants(db)
  })

  it('błąd odczytu źródła: komunikat, nic nie zmienione, dzierżawa zwolniona; limit wFirmy wstrzymuje kolejkę firmy', async () => {
    const a = await product(db, 'A', 0, { wfirmaGoodId: 'g-a' })
    const r = await ingestOrder(db, order([{ productId: a, qty: 2 }]), { now: at(0) })
    const zepsuty: OdczytStanowWfirma = {
      readGoods: async () => {
        throw new Error('atrapa: wFirma nie odpowiada')
      },
      readGoodsPage: async () => ({ items: [], last: true }),
    }
    const w = await kliknijIWykonaj(r.orderId!, zepsuty, at(M))
    expect(w).toMatchObject({ wynik: 'BLAD' })
    expect(String(w['komunikat'])).toContain('Nie udało się odczytać stanu z wFirmy')
    expect(await braki(r.orderId!)).toEqual(['OPEN:2'])
    expect(await stockOf(db, a)).toMatchObject({ physical: 0, reserved: 0 })
    expect(await db.wfirmaQueueState.findFirstOrThrow()).toMatchObject({ runLockId: null, pausedUntil: null })
    // limit: pauza całej kolejki firmy, kolejne kliknięcie nie woła wFirmy
    const wf = new FakeWfirma()
    wf.readNext = ['LIMIT']
    const w2 = await kliknijIWykonaj(r.orderId!, wf, at(2 * M))
    expect(w2).toMatchObject({ wynik: 'BLAD' })
    expect((await db.wfirmaQueueState.findFirstOrThrow()).pausedUntil?.getTime()).toBe(at(7 * M).getTime())
    const w3 = await kliknijIWykonaj(r.orderId!, wf, at(3 * M))
    expect(w3).toMatchObject({ wynik: 'BLAD' })
    expect(wf.log).toEqual(['readGoods']) // w pauzie bez wywołania
    expect(await braki(r.orderId!)).toEqual(['OPEN:2'])
  })

  it('kolejka wFirmy zajęta: ponowienie zadania, przy ostatniej próbie wynik BLAD zamiast cichego końca', async () => {
    const a = await product(db, 'A', 0, { wfirmaGoodId: 'g-a' })
    const r = await ingestOrder(db, order([{ productId: a, qty: 1 }]), { now: at(0) })
    const s = await db.wfirmaQueueState.upsert({ where: { organizationId: 'test_a' }, create: { organizationId: 'test_a' }, update: {} })
    await db.wfirmaQueueState.update({ where: { organizationId: s.organizationId }, data: { runLockId: 'inny-przebieg', runLockUntil: at(60 * M) } })
    const wf = new FakeWfirma()
    expect(await odczytStanowNaZadanie(db, wf, [a], { now: at(M) })).toMatchObject({ ok: false, powod: 'ZAJETE' })
    expect((await zlecTowarUzupelniony(db, { orderId: r.orderId!, userId: USER })).typ).toBe('zlecone')
    const job = await db.job.findFirstOrThrow({ where: { kind: TOWAR_UZUPELNIONY_JOB } })
    await expect(zadanieTowarUzupelniony(db, job.payload, { secrets, job: { attempts: 1, maxAttempts: 4 }, czytnik: async () => wf, now: at(M) })).rejects.toBeInstanceOf(KolejkaZajetaError)
    await zadanieTowarUzupelniony(db, job.payload, { secrets, job: { attempts: 4, maxAttempts: 4 }, czytnik: async () => wf, now: at(M) })
    expect((await wyniki(r.orderId!)).at(-1)).toMatchObject({ etap: 'WYNIK', wynik: 'BLAD' })
    expect(wf.log).toEqual([])
    expect((await db.wfirmaQueueState.findFirstOrThrow()).runLockId).toBe('inny-przebieg') // cudza dzierżawa nietknięta
  })

  it('zamówienie po zebraniu: stan odświeżony bez przydziału; bez czytnika komunikat o wycofaniu wFirmy', async () => {
    const a = await product(db, 'A', 0, { wfirmaGoodId: 'g-a' })
    const r = await ingestOrder(db, order([{ productId: a, qty: 1 }]), { now: at(0) })
    await db.order.update({ where: { id: r.orderId! }, data: { status: 'ZEBRANE' } })
    const wf = new FakeWfirma()
    wf.counts.set(`${WH}:g-a`, 1)
    const w = await kliknijIWykonaj(r.orderId!, wf, at(M))
    expect(w).toMatchObject({ wynik: 'PO_ZBIERANIU' })
    expect((await stockOf(db, a)).physical).toBe(1)
    expect(await braki(r.orderId!)).toEqual(['OPEN:1'])
    expect(wnioskiTowaru(w).join(' ')).toContain('Jednak jest w paczce')
    // Zadanie bez czytnika informuje o zmianie źródła stanów.
    await db.order.update({ where: { id: r.orderId! }, data: { status: 'DO_REALIZACJI' } })
    await zlecTowarUzupelniony(db, { orderId: r.orderId!, userId: USER })
    const job = await db.job.findFirstOrThrow({ where: { kind: TOWAR_UZUPELNIONY_JOB, status: 'PENDING' } })
    await zadanieTowarUzupelniony(db, job.payload, { secrets, czytnik: async () => null })
    expect((await wyniki(r.orderId!)).at(-1)).toMatchObject({ wynik: 'BLAD', komunikat: expect.stringContaining('Odczyt stanów z wFirmy został wycofany. Przejdź na magazyn Kompletora') })
  })

  it('RLS: zamówienie innej firmy = „nie ma takiego zamówienia”, bez zadania i wpisu', async () => {
    const a = await product(db, 'A', 0, { wfirmaGoodId: 'g-a' })
    const r = await ingestOrder(db, order([{ productId: a, qty: 1 }]), { now: at(0) })
    expect(await zlecTowarUzupelniony(dbB, { orderId: r.orderId!, userId: USER })).toEqual({ typ: 'blad', komunikat: 'Nie ma takiego zamówienia.' })
    expect(await db.job.count({ where: { kind: TOWAR_UZUPELNIONY_JOB } })).toBe(0)
    expect(await dbB.job.count({ where: { kind: TOWAR_UZUPELNIONY_JOB } })).toBe(0)
  })
})

/** Wykonanie oczekującego zadania „Towar uzupełniony” z atrapą wFirmy (jak worker). */
async function wykonajZadanie(wf: OdczytStanowWfirma, now?: Date) {
  const job = await db.job.findFirstOrThrow({ where: { kind: TOWAR_UZUPELNIONY_JOB, status: 'PENDING' } })
  await zadanieTowarUzupelniony(db, job.payload, { secrets, job: { attempts: 1, maxAttempts: 4 }, czytnik: async () => wf, ...(now ? { now } : {}) })
  await db.job.update({ where: { id: job.id }, data: { status: 'DONE', dedupeKey: null } })
}

describe('Towar uzupełniony: odporność odczytu i hamulec', () => {
  it('błąd zapisu jednego produktu (stan ujemny w wFirmie) nie przerywa reszty: drugi produkt odczytany i przydzielony', async () => {
    const a = await product(db, 'A', 0, { wfirmaGoodId: 'g-a' })
    const b = await product(db, 'B', 0, { wfirmaGoodId: 'g-b' })
    const r = await ingestOrder(db, order([{ productId: a, qty: 1 }, { productId: b, qty: 1 }]), { now: at(0) })
    const wf = new FakeWfirma()
    wf.counts.set(`${WH}:g-a`, -2)
    wf.counts.set(`${WH}:g-b`, 1)
    const w = await kliknijIWykonaj(r.orderId!, wf, at(M))
    expect(w).toMatchObject({ wynik: 'CZESCIOWO' })
    const poz = w['pozycje'] as { productId: string; nieOdczytano: boolean; powod?: string; brakPo: number }[]
    expect(poz.find((p) => p.productId === a)).toMatchObject({ nieOdczytano: true, brakPo: 1, powod: expect.stringContaining('stan ujemny') })
    expect(poz.find((p) => p.productId === b)).toMatchObject({ nieOdczytano: false, brakPo: 0 })
    expect(wnioskiTowaru(w).join(' ')).toContain('stan ujemny')
    expect(await db.wfirmaQueueState.findFirstOrThrow()).toMatchObject({ runLockId: null })
    await expectInvariants(db)
  })

  it('hamulec: stan czytany mniej niż minutę temu = bez wywołania wFirmy i bez zadania, sam przydział; wynik mówi to wprost', async () => {
    const a = await product(db, 'A', 0, { wfirmaGoodId: 'g-a' })
    const b = await product(db, 'B', 0, { wfirmaGoodId: 'g-b' })
    const r = await ingestOrder(db, order([{ productId: a, qty: 1 }]), { now: at(0) })
    const wf = new FakeWfirma()
    wf.counts.set(`${WH}:g-a`, 0)
    wf.counts.set(`${WH}:g-b`, 0)
    await kliknijIWykonaj(r.orderId!, wf, at(M))
    expect(wf.log).toEqual(['readGoods'])
    // 30 s później: od razu w akcji, bez zadania i bez wFirmy
    const z = await zlecTowarUzupelniony(db, { orderId: r.orderId!, userId: USER, now: at(M + 30_000) })
    expect(z).toMatchObject({ typ: 'wynik', wynik: { wynik: 'BEZ_ZMIAN', czytanoO: at(M).toISOString() } })
    expect(await db.job.count({ where: { kind: TOWAR_UZUPELNIONY_JOB, status: 'PENDING' } })).toBe(0)
    expect(wf.log).toEqual(['readGoods'])
    expect(wnioskiTowaru((z as { wynik: WynikSprawdzenia }).wynik).join(' ')).toContain('mniej niż minutę temu')
    // część świeża, część nie: czytany tylko nieświeży produkt
    const o = await odczytStanowNaZadanie(db, wf, [a, b], { now: at(M + 40_000) })
    expect(o).toMatchObject({ ok: true, zPamieci: [a] })
    expect(wf.log).toEqual(['readGoods', 'readGoods'])
    // po minucie znowu zwykłe zadanie z odczytem
    expect((await zlecTowarUzupelniony(db, { orderId: r.orderId!, userId: USER, now: at(3 * M) })).typ).toBe('zlecone')
  })

  it('błąd w drugiej partii: wynik nie twierdzi, że nic nie zmieniono', () => {
    const tekst = wnioskiTowaru({ wynik: 'BLAD', zrodlo: 'WFIRMA', pozycje: [], zapisane: 20, komunikat: 'wFirma chwilowo odmawia. Stan 20 produktów zdążył się zapisać.' }).join(' ')
    expect(tekst).not.toContain('nic nie zmieniono')
    expect(wnioskiTowaru({ wynik: 'BLAD', zrodlo: 'WFIRMA', pozycje: [], komunikat: 'x' }).join(' ')).toContain('nic nie zmieniono')
  })
})

describe('Towar uzupełniony na stanowisku pakowania', () => {
  const KTO = { userId: 'magazyn-testowy', nazwa: 'Magazyn Testowy' }
  /** Zamówienie z brakiem (stan 4 z 6), karta zeskanowana: okno w „Zbieranie” z ramką „Brakuje, nie pakuj”. */
  async function okno() {
    await db.channelConfig.updateMany({ where: ACC.ALLEGRO, data: { statusMode: 'PRACA' } })
    const lizak = await product(db, 'LIZAK-T', 4, { wfirmaGoodId: 'g-l' })
    const r = await ingestOrder(db, order([{ productId: lizak, qty: 6 }], { channel: 'ALLEGRO', externalId: '7435', createdAtChannel: new Date() }))
    const { wydruki } = await drukujKarty(db, [r.orderId!], KTO)
    const w = await rozpoznajSkan(db, wydruki[0]!.kod, KTO)
    if (w.typ !== 'ok') throw new Error(`oczekiwane ok: ${w.typ}`)
    expect(w.zamowienie.brakujace.map((b) => b.ilosc)).toEqual([2])
    return { id: r.orderId!, lizak, drillId: w.cwiczenie.drillId }
  }

  it('stan jest (przyjęty w wFirmie): jedno kliknięcie odczytuje stan i dokłada do paczki jak „Jednak jest w paczce”', async () => {
    const { id, lizak, drillId } = await okno()
    const wf = new FakeWfirma()
    wf.counts.set(`${WH}:g-l`, 6) // PZ +2
    const z = await zlecTowarNaStanowisku(db, { drillId, userId: KTO.userId })
    expect(z.typ).toBe('zlecone')
    expect((await zlecTowarNaStanowisku(db, { drillId, userId: KTO.userId })).typ).toBe('trwa') // podwójne kliknięcie
    expect((await wynikNaStanowisku(db, { drillId, od: (z as { od: string }).od })).wynik).toBeNull()
    await wykonajZadanie(wf)
    const w = await wynikNaStanowisku(db, { drillId, od: (z as { od: string }).od })
    expect(w.wynik).toMatchObject({ wynik: 'ZAMKNIETY', miejsce: 'STANOWISKO' })
    expect(wnioskiTowaru(w.wynik).join(' ')).toContain('dołożony do paczki')
    expect(await db.shortage.count({ where: { orderId: id, state: 'OPEN' } })).toBe(0)
    expect((await db.reservation.findMany({ where: { orderId: id, state: 'ACTIVE' } })).reduce((s, x) => s + x.qtyBase, 0)).toBe(6)
    expect(await stockOf(db, lizak)).toMatchObject({ physical: 6, reserved: 6 })
    await expectInvariants(db)
  })

  it('stanu nie ma: komunikat ile brakuje wg wFirmy, ramka zostaje; drugie kliknięcie od razu (hamulec), bez wFirmy', async () => {
    const { id, drillId } = await okno()
    const wf = new FakeWfirma()
    wf.counts.set(`${WH}:g-l`, 4)
    const z = await zlecTowarNaStanowisku(db, { drillId, userId: KTO.userId })
    await wykonajZadanie(wf)
    const w = await wynikNaStanowisku(db, { drillId, od: (z as { od: string }).od })
    expect(w.wynik).toMatchObject({ wynik: 'BEZ_ZMIAN' })
    const tekst = wnioskiTowaru(w.wynik).join(' ')
    expect(tekst).toContain('brakuje 2 szt.')
    expect(tekst).toContain('w wFirmie jest 4 szt.')
    expect(tekst).not.toContain('Synchronizuj stany')
    expect(await db.shortage.findMany({ where: { orderId: id, state: 'OPEN' }, select: { qtyBase: true } })).toEqual([{ qtyBase: 2 }])
    const z2 = await zlecTowarNaStanowisku(db, { drillId, userId: KTO.userId })
    expect(z2).toMatchObject({ typ: 'wynik', wynik: { wynik: 'BEZ_ZMIAN', miejsce: 'STANOWISKO' } })
    expect(wf.log).toEqual(['readGoods'])
    await expectInvariants(db)
  })
})

describe('Towar uzupełniony przy produkcie na liście Braki towaru', () => {
  it('dwa zamówienia na ten sam produkt, przyszła 1 szt.: dostaje starsze, nowsze czeka; wynik: ile dostało, czeka, brakuje wg źródła', async () => {
    const a = await product(db, 'A', 0, { wfirmaGoodId: 'g-a' })
    const starsze = await ingestOrder(db, order([{ productId: a, qty: 1 }], { createdAtChannel: at(0) }), { now: at(0) })
    const nowsze = await ingestOrder(db, order([{ productId: a, qty: 1 }], { createdAtChannel: at(M) }), { now: at(M) })
    const wf = new FakeWfirma()
    wf.counts.set(`${WH}:g-a`, 1)
    expect((await zlecTowarDlaProduktu(db, { productId: a, userId: USER, now: at(5 * M) })).typ).toBe('zlecone')
    expect((await zlecTowarDlaProduktu(db, { productId: a, userId: USER, now: at(5 * M) })).typ).toBe('trwa')
    expect((await stanSprawdzeniaProduktow(db, [a], at(5 * M))).get(a)?.trwa).toBe(true)
    await wykonajZadanie(wf, at(5 * M))
    expect(await braki(starsze.orderId!)).toEqual(['RESOLVED:1'])
    expect(await braki(nowsze.orderId!)).toEqual(['OPEN:1'])
    const log = await db.auditLog.findFirstOrThrow({ where: { entity: TOWAR_UZUPELNIONY_PRODUKT, entityId: a }, orderBy: { createdAt: 'desc' } })
    expect(log.after).toMatchObject({ etap: 'WYNIK', wynik: 'PRZYDZIELONO', czekalo: 2, dostalo: 1, czeka: 1, brakuje: 1, wgZrodla: 1 })
    expect(log.actorId).toBe(`user:${USER}`)
    const st = (await stanSprawdzeniaProduktow(db, [a], at(6 * M))).get(a)!
    expect(st.trwa).toBe(false)
    expect(st.wnioski.join(' ')).toContain('Towar dostało 1 zamówienie, nadal czeka 1')
    expect(st.wnioski.join(' ')).toContain('Brakuje 1 szt. wg wFirmy')
    // ten sam hamulec: drugie kliknięcie po 20 s bez wywołania wFirmy
    const z = await zlecTowarDlaProduktu(db, { productId: a, userId: USER, now: at(5 * M + 20_000) })
    expect(z).toMatchObject({ typ: 'wynik', wynik: { wynik: 'BEZ_ZMIAN' } })
    expect(wnioskiProduktu((z as { wynik: unknown }).wynik).join(' ')).toContain('mniej niż minutę temu')
    expect(wf.log).toEqual(['readGoods'])
    await expectInvariants(db)
  })

  it('firma ze stanem w Kompletorze: przydział od razu; RLS: produkt innej firmy = nie ma takiego produktu', async () => {
    await db.warehouse.updateMany({ where: { id: DEFAULT_WAREHOUSE }, data: { stockSource: 'KOMPLETOR', wfirmaWarehouseId: null } })
    const a = await product(db, 'A', 0)
    const r = await ingestOrder(db, order([{ productId: a, qty: 2 }]), { now: at(0) })
    await korektaStanu(db, { productId: a, physicalAfter: 2, reason: 'przyjęcie z produkcji' }, { actorId: `user:${USER}`, now: at(M) })
    await db.outboxEvent.deleteMany({ where: { kind: 'ALLOCATE' } })
    const z = await zlecTowarDlaProduktu(db, { productId: a, userId: USER, now: at(2 * M) })
    expect(z).toMatchObject({ typ: 'wynik', wynik: { wynik: 'PRZYDZIELONO', dostalo: 1, czeka: 0, zrodlo: 'KOMPLETOR' } })
    expect(await braki(r.orderId!)).toEqual(['RESOLVED:2'])
    expect(await zlecTowarDlaProduktu(dbB, { productId: a, userId: USER })).toEqual({ typ: 'blad', komunikat: 'Nie ma takiego produktu.' })
    await expectInvariants(db)
  })
})
