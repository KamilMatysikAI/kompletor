// Zasady rezerwacji → „Zastosuj także do nieopłaconych już złożonych”.
//  1. podgląd: tylko „Nowe” nieopłacone (UNPAID) bez wpłaty na karcie i z terminem przed nami, z liczbą trzymanych sztuk,
//     oznaczeniem „po terminie” i zapasem jednego dnia roboczego; pominięte z powodem (wpłata, termin od innej chwili);
//  2. wykonanie: skrócone terminy, wpis w historii zamówienia i w AuditLog z id osoby; ponowne wykonanie nic nie
//     zmienia; zamówienie opłacone między podglądem a wykonaniem zostaje bez zmian, a reszta przechodzi;
//  3. izolacja firm (RLS): podgląd firmy A nie widzi zamówień B, id zamówienia B w wykonaniu A = błąd tego jednego,
//     B bez zmian;
//  4. zasady zmienione od podglądu = odmowa całości;
//  5. akcje panelu: te same uprawnienia co zapis zasad (rola bez `ustawienia` = 404);
//  6. inna podstawa terminu ze zdarzeń w historii (prawdziwe ścieżki: przywrócenie w kanale, także w weekend, cofnięte
//     pobranie, wyjaśnienie z nowym terminem); otwarcie po nieudanej płatności zostaje kandydatem;
//  7. faktura w drodze, wpłata zwrócona w całości, „Do wyjaśnienia”, nieudana płatność online (0 szt., poranne
//     przypomnienie), przypomnienie już wysłane, bieżący tryb dużego ruchu;
//  8. zmiana zasad w trakcie pętli przerywa ją; skutek końcowy z `runReservationExpiry` i ostrzeżenie „anulują się
//     wkrótce”.
// Dane wyłącznie testowe (zmyślone SKU, numery zamówień i adresy e-mail w domenie .test).
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createUser, grantMembership, login } from '@/lib/auth/sesje'
import { granicaOstrzezenia, warunekAnulujaSieWkrotce } from '@/lib/panel/nieoplacone-wymaga'
import { lockOrderById } from '@/lib/rdzen/brakuje'
import { savePolicy } from '@/lib/rdzen/polityka'
import { runTx, type Db } from '@/lib/rdzen/stan'
import { podgladSkrocenia, zastosujSkrocenie, ZASADY_ZMIENIONE, ZDARZENIE_TERMINY_SKROCONE, AUDIT_TERMINY_SKROCONE } from '@/lib/rdzen/skrocenie-terminow-zlozonych'
import { addBusinessDays } from '@/lib/rdzen/kalendarz'
import { cofnijPobraniePodBlokada, ingestOrder, resolveClarification, runReservationExpiry, type IncomingOrder } from '@/lib/rdzen/zamowienia'
import { ORG_A, ORG_B, testDb, testSystemDb, truncateAll } from './db'
import { testAppDbUrl, testDbUrl } from './global-setup'
import { order, product, seedBase, T0 } from './rdzen-fixtures'

let ciasteczko: string | undefined
vi.mock('server-only', () => ({}))
vi.mock('next/headers', () => ({
  cookies: async () => ({ get: (_n: string) => (ciasteczko ? { value: ciasteczko } : undefined) }),
  headers: async () => new Headers(),
}))
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }))
process.env.DATABASE_URL = testDbUrl()
process.env.APP_DATABASE_URL = testAppDbUrl()

const { pokazTerminyZlozonych, zastosujTerminyZlozonych } = await import('@/app/(panel)/ustawienia/rezerwacje/akcje')

const sys = testSystemDb()
const a = testDb()
const b = testDb({ organizationId: ORG_B })
const HASLO = ['test', 'a536', 'haslo', 'lokalne'].join('-')

const H = 3_600_000
// T0 = czwartek 15.10.2026 10:00; „teraz” = piątek 16.10 12:00
const TERAZ = new Date(T0.getTime() + 26 * H)
const WTOREK = new Date('2026-10-13T08:00:00Z') // wtorek 13.10 10:00

beforeEach(async () => {
  await truncateAll()
  await seedBase(a)
  await seedBase(b)
  await createUser(sys, { email: 'wlasciciel@firma-a.test', name: 'Właściciel Testowy A', password: HASLO })
  await grantMembership(sys, { email: 'wlasciciel@firma-a.test', organizationId: ORG_A, role: 'WLASCICIEL' })
  await createUser(sys, { email: 'magazyn@firma-a.test', name: 'Magazyn Testowy A', password: HASLO })
  await grantMembership(sys, { email: 'magazyn@firma-a.test', organizationId: ORG_A, role: 'MAGAZYN' })
  ciasteczko = undefined
})
afterAll(async () => {
  await Promise.all([a.$disconnect(), b.$disconnect(), sys.$disconnect()])
})

async function zaloguj(email: string) {
  const r = await login(sys, email, HASLO)
  if (!r.ok) throw new Error('logowanie testowe nie przeszło')
  ciasteczko = r.token
}

/** Zamówienia firmy przyjęte przy zasadach domyślnych (zwolnienie po 5 dniach roboczych). */
async function zestaw(db = a, przedrostek = 'A536') {
  const p = await product(db, `SKU-${przedrostek}`, 100)
  const zam = async (externalId: string, over: Parameters<typeof order>[1] = {}, qty = 2) =>
    (await ingestOrder(db, order([{ productId: p, qty }], { externalId, createdAtChannel: T0, paymentState: 'UNPAID', paymentMethod: 'przelew', ...over }))).orderId!
  const zwykle = await zam(`${przedrostek}-1`, {}, 3)
  const poTerminie = await zam(`${przedrostek}-2`, { createdAtChannel: WTOREK })
  const zWplata = await zam(`${przedrostek}-3`)
  await db.orderPayment.create({ data: { orderId: zWplata, kind: 'WPLATA', amount: '10.00', method: 'przelew', paidAt: T0, actorId: 'user:u-test' } })
  const czesciowo = await zam(`${przedrostek}-4`, { paymentState: 'PARTIAL' })
  const oplacone = await zam(`${przedrostek}-5`, { paymentState: 'PAID' })
  // anulowane w kanale i przywrócone w kanale (prawdziwa ścieżka): termin liczony od chwili przywrócenia
  const przywrocone = await przywroconeWKanale(db, p, `${przedrostek}-6`, T0, new Date(T0.getTime() + H), new Date(T0.getTime() + 3 * H + 17 * 60_000))
  return { zwykle, poTerminie, zWplata, czesciowo, oplacone, przywrocone }
}

const ZRODLO_KANALU = 'poll:WOO:sd'

/** Zamówienie z kanału: przyjęte, anulowane w kanale (`anulowane`) i przywrócone w kanale (`przywrocone`). */
async function przywroconeWKanale(db: Db, productId: string, externalId: string, zlozone: Date, anulowane: Date, przywrocone: Date): Promise<string> {
  const base = order([{ productId, qty: 1 }], { externalId, source: ZRODLO_KANALU, createdAtChannel: zlozone, paymentState: 'UNPAID', paymentMethod: 'przelew' })
  const rev = (n: number, over: Partial<IncomingOrder>): IncomingOrder => ({ ...base, externalRevision: String(n), eventKey: undefined, ...over })
  const { orderId } = await ingestOrder(db, rev(1, { cancelled: false }), { now: zlozone })
  await ingestOrder(db, rev(2, { cancelled: true }), { now: anulowane })
  await ingestOrder(db, rev(3, { cancelled: false }), { now: przywrocone })
  const o = await db.order.findUniqueOrThrow({ where: { id: orderId! } })
  if (o.status !== 'NOWE') throw new Error(`przywrócone: oczekiwane Nowe, jest ${o.status}`)
  expect(await db.orderEvent.count({ where: { orderId: orderId!, kind: 'PRZYWROCONE_W_KANALE' } })).toBe(1)
  return orderId!
}

async function skrocDoTrzech(db = a) {
  await savePolicy(db, { normalReminderBusinessDays: 1, normalReleaseBusinessDays: 3 }, 'user:u-test')
}

describe('podgląd', () => {
  it('lista nieopłaconych do skrócenia z sztukami, „po terminie” z zapasem; pominięte z powodem', async () => {
    const z = await zestaw()
    await skrocDoTrzech()
    const p = await podgladSkrocenia(a, TERAZ)
    expect(p.pozycje.map((o) => o.id)).toEqual([z.poTerminie, z.zwykle])
    expect(p.pozycje[1]).toMatchObject({
      externalId: 'A536-1',
      staryTermin: new Date('2026-10-22T08:00:00Z'), // czwartek + 5 dni roboczych
      nowyTermin: new Date('2026-10-20T08:00:00Z'), // czwartek + 3 dni robocze
      sztuk: 3,
      poTerminie: false,
      zapas: false,
    })
    // wtorek + 3 = piątek 10:00, już minął: zapas do poniedziałku 12:00 (przed starym terminem we wtorek 10:00)
    expect(p.pozycje[0]).toMatchObject({ nowyTermin: new Date('2026-10-19T10:00:00Z'), poTerminie: true, zapas: true, sztuk: 2 })
    expect(p.pominiete).toEqual({ wplata: 1, innaPodstawa: 1, fakturaWDrodze: 0 })
  })

  it('bez krótszych zasad lista jest pusta', async () => {
    await zestaw()
    expect((await podgladSkrocenia(a, TERAZ)).pozycje).toEqual([])
  })
})

describe('wykonanie', () => {
  it('skraca zaznaczone, zapisuje historię i AuditLog; ponowne wykonanie nic nie zmienia', async () => {
    const z = await zestaw()
    await skrocDoTrzech()
    const p = await podgladSkrocenia(a, TERAZ)
    const w = await zastosujSkrocenie(a, [z.zwykle], 'user:u-test', p.wersja, TERAZ)
    expect(w).toEqual({ skrocone: [z.zwykle], pominiete: [], bledy: [] })

    const o = await a.order.findUniqueOrThrow({ where: { id: z.zwykle } })
    expect(o.reservationDeadline).toEqual(new Date('2026-10-20T08:00:00Z'))
    expect(o.remindAt).toEqual(new Date('2026-10-16T08:00:00Z')) // czwartek + 1 dzień roboczy
    // odznaczone zostaje
    expect((await a.order.findUniqueOrThrow({ where: { id: z.poTerminie } })).reservationDeadline).toEqual(addBusinessDays(WTOREK, 5))

    const ev = await a.orderEvent.findFirstOrThrow({ where: { orderId: z.zwykle, kind: ZDARZENIE_TERMINY_SKROCONE } })
    expect(ev.actorId).toBe('user:u-test')
    expect(ev.data).toMatchObject({ zTerminu: '2026-10-22T08:00:00.000Z', naTermin: '2026-10-20T08:00:00.000Z' })
    const audit = await a.auditLog.findFirstOrThrow({ where: { entity: AUDIT_TERMINY_SKROCONE, entityId: z.zwykle } })
    expect(audit).toMatchObject({ actorId: 'user:u-test', before: { reservationDeadline: '2026-10-22T08:00:00.000Z' }, after: { reservationDeadline: '2026-10-20T08:00:00.000Z' } })

    const drugi = await zastosujSkrocenie(a, [z.zwykle], 'user:u-test', p.wersja, TERAZ)
    expect(drugi).toEqual({ skrocone: [], pominiete: [{ id: z.zwykle, powod: 'nie-krotszy' }], bledy: [] })
    expect(await a.orderEvent.count({ where: { orderId: z.zwykle, kind: ZDARZENIE_TERMINY_SKROCONE } })).toBe(1)
  })

  it('zamówienie opłacone albo z wpłatą po podglądzie zostaje, wpłacone i częściowe pomijane; reszta przechodzi', async () => {
    const z = await zestaw()
    await skrocDoTrzech()
    const p = await podgladSkrocenia(a, TERAZ)
    await a.orderPayment.create({ data: { orderId: z.poTerminie, kind: 'WPLATA', amount: '5.00', method: 'przelew', paidAt: TERAZ, actorId: 'user:u-test' } })
    const w = await zastosujSkrocenie(a, [z.zwykle, z.poTerminie, z.zWplata, z.czesciowo, z.oplacone, z.przywrocone], 'user:u-test', p.wersja, TERAZ)
    expect(w.skrocone).toEqual([z.zwykle])
    expect(w.pominiete).toEqual([
      { id: z.poTerminie, powod: 'wplata' },
      { id: z.zWplata, powod: 'wplata' },
      { id: z.czesciowo, powod: 'nie-nowe-nieoplacone' },
      { id: z.oplacone, powod: 'nie-nowe-nieoplacone' },
      { id: z.przywrocone, powod: 'inna-podstawa' },
    ])
    expect(w.bledy).toEqual([])
    expect((await a.order.findUniqueOrThrow({ where: { id: z.poTerminie } })).reservationDeadline).toEqual(addBusinessDays(WTOREK, 5))
  })

  it('po terminie z zasad: dzień roboczy zapasu od zastosowania', async () => {
    const z = await zestaw()
    await skrocDoTrzech()
    const p = await podgladSkrocenia(a, TERAZ)
    await zastosujSkrocenie(a, [z.poTerminie], 'user:u-test', p.wersja, TERAZ)
    const o = await a.order.findUniqueOrThrow({ where: { id: z.poTerminie } })
    expect(o.reservationDeadline).toEqual(new Date('2026-10-19T10:00:00Z'))
    // przypomnienie z zasad (środa 10:00) już minęło i nie zostało wysłane: idzie przy najbliższym przebiegu
    expect(o.remindAt).toEqual(new Date('2026-10-14T08:00:00Z'))
  })

  it('zasady zmienione od podglądu: odmowa całości', async () => {
    const z = await zestaw()
    await skrocDoTrzech()
    const p = await podgladSkrocenia(a, TERAZ)
    await savePolicy(a, { normalReleaseBusinessDays: 4 }, 'user:u-inny')
    await expect(zastosujSkrocenie(a, [z.zwykle], 'user:u-test', p.wersja, TERAZ)).rejects.toThrow(ZASADY_ZMIENIONE)
    expect(await a.orderEvent.count({ where: { kind: ZDARZENIE_TERMINY_SKROCONE } })).toBe(0)
  })
})

describe('izolacja firm', () => {
  it('podgląd i wykonanie A nie widzą i nie zmieniają zamówień B', async () => {
    const za = await zestaw(a, 'A536A')
    const zb = await zestaw(b, 'A536B')
    await skrocDoTrzech(a)
    await skrocDoTrzech(b)
    const p = await podgladSkrocenia(a, TERAZ)
    expect(p.pozycje.map((o) => o.id).sort()).toEqual([za.zwykle, za.poTerminie].sort())
    const w = await zastosujSkrocenie(a, [za.zwykle, zb.zwykle], 'user:u-test', p.wersja, TERAZ)
    expect(w.skrocone).toEqual([za.zwykle])
    expect(w.bledy.map((e) => e.id)).toEqual([zb.zwykle])
    const ob = await b.order.findUniqueOrThrow({ where: { id: zb.zwykle } })
    expect(ob.reservationDeadline).toEqual(new Date('2026-10-22T08:00:00Z'))
    expect(await sys.orderEvent.count({ where: { orderId: zb.zwykle, kind: ZDARZENIE_TERMINY_SKROCONE } })).toBe(0)
  })
})

describe('akcje panelu', () => {
  it('właściciel: podgląd i skrócenie; rola bez `ustawienia`: 404', async () => {
    // akcje liczą od zegara, więc zamówienie złożone przed chwilą (zwolnienie po 5 dniach roboczych)
    const p = await product(a, 'SKU-A536-AKCJA', 10)
    const id = (await ingestOrder(a, order([{ productId: p, qty: 1 }], { externalId: 'A536-AKCJA', createdAtChannel: new Date(Date.now() - 60_000), paymentState: 'UNPAID', paymentMethod: 'przelew' }))).orderId!
    await skrocDoTrzech()
    await zaloguj('wlasciciel@firma-a.test')
    const stan = await pokazTerminyZlozonych()
    if (stan.etap !== 'podglad') throw new Error(`oczekiwany podgląd, jest ${stan.etap}`)
    expect(stan.podglad.pozycje).toEqual([expect.objectContaining({ id, numer: 'A536-AKCJA', sztuk: 1, poTerminie: false })])
    expect(stan.podglad.pozycje[0]!.nowyTermin).toMatch(/^\d{2}\.\d{2} \d{2}:\d{2}$/)
    const form = new FormData()
    form.append('wersja', stan.podglad.wersja)
    expect(await zastosujTerminyZlozonych({ etap: 'zamkniety' }, form)).toEqual({ etap: 'blad', komunikat: 'Zaznacz co najmniej jedno zamówienie.' })
    form.append('zamowienie', id)
    expect(await zastosujTerminyZlozonych({ etap: 'zamkniety' }, form)).toEqual({ etap: 'wynik', ok: true, komunikat: 'Skrócono terminy: 1 zamówienie.' })
    expect(await a.orderEvent.count({ where: { orderId: id, kind: ZDARZENIE_TERMINY_SKROCONE } })).toBe(1)

    await zaloguj('magazyn@firma-a.test')
    const notFound = { digest: expect.stringMatching(/NEXT_HTTP_ERROR_FALLBACK;404/) }
    await expect(pokazTerminyZlozonych()).rejects.toMatchObject(notFound)
    await expect(zastosujTerminyZlozonych({ etap: 'zamkniety' }, form)).rejects.toMatchObject(notFound)
  })
})

describe('inna podstawa terminu ze zdarzeń w historii', () => {
  it('złożone w sobotę i przywrócone w sobotę: pominięte, choć termin wygląda jak „złożenie + 10 dni roboczych”', async () => {
    const p = await product(a, 'SKU-A536-WEEKEND', 10)
    const sobotaZlozenia = new Date('2026-10-10T08:00:00Z') // sobota 10.10 10:00
    const sobotaPrzywrocenia = new Date('2026-10-17T10:00:00Z') // sobota 17.10 12:00
    const id = await przywroconeWKanale(a, p, 'A536-WEEKEND', sobotaZlozenia, new Date('2026-10-10T09:00:00Z'), sobotaPrzywrocenia)
    const o = await a.order.findUniqueOrThrow({ where: { id } })
    // od poniedziałku 0:00 po przywróceniu + 5 dni = poniedziałek 26.10 0:00 = sobota złożenia + 10 dni roboczych
    expect(o.reservationDeadline).toEqual(addBusinessDays(sobotaPrzywrocenia, 5))
    expect(o.reservationDeadline).toEqual(addBusinessDays(sobotaZlozenia, 10))
    await skrocDoTrzech()
    const wtorek = new Date('2026-10-20T10:00:00Z')
    const podglad = await podgladSkrocenia(a, wtorek)
    expect(podglad.pozycje).toEqual([])
    expect(podglad.pominiete.innaPodstawa).toBe(1)
    expect(await zastosujSkrocenie(a, [id], 'user:u-test', podglad.wersja, wtorek)).toEqual({ skrocone: [], pominiete: [{ id, powod: 'inna-podstawa' }], bledy: [] })
    expect((await a.order.findUniqueOrThrow({ where: { id } })).reservationDeadline).toEqual(o.reservationDeadline)
  })

  it('pobranie zmienione na nieopłacone i wyjaśnienie z nowym terminem: pominięte; otwarcie po nieudanej płatności zostaje kandydatem', async () => {
    const p = await product(a, 'SKU-A536-PODST', 20)
    const piatek10 = new Date(T0.getTime() + 24 * H) // piątek 10:00: termin od tej chwili = złożenie + 6 dni roboczych
    // pobranie → nieopłacone
    const pobranie = (await ingestOrder(a, order([{ productId: p, qty: 1 }], { externalId: 'A536-COD', createdAtChannel: T0, paymentState: 'COD', paymentMethod: 'pobranie' }), { now: T0 })).orderId!
    await runTx(a, async (tx) => cofnijPobraniePodBlokada(tx, await lockOrderById(tx, pobranie), { now: piatek10, actorId: 'user:u-test' }))
    // wyjaśnione po terminie płatności przy wpłacie klienta: nowy termin od chwili wyjaśnienia
    const wyjasnione = (await ingestOrder(a, order([{ productId: p, qty: 1 }], { externalId: 'A536-WYJ', createdAtChannel: T0, paymentState: 'UNPAID', paymentMethod: 'przelew' }), { now: T0 })).orderId!
    await a.order.update({ where: { id: wyjasnione }, data: { status: 'DO_WYJASNIENIA', statusBeforeClarify: 'NOWE', reservationDeadline: null, flags: { niedoplataPoTerminie: true } } })
    await resolveClarification(a, wyjasnione, { now: piatek10, actorId: 'user:u-test' })
    // otwarte po nieudanej płatności online liczy od złożenia
    const otwarte = (await ingestOrder(a, order([{ productId: p, qty: 1 }], { externalId: 'A536-OTW', createdAtChannel: T0, paymentState: 'UNPAID', paymentMethod: 'przelew' }), { now: T0 })).orderId!
    await a.orderEvent.create({ data: { orderId: otwarte, kind: 'NIEUDANA_PLATNOSC_OTWARTE', actorId: 'system:test', data: {} } })
    for (const id of [pobranie, wyjasnione]) {
      const o = await a.order.findUniqueOrThrow({ where: { id } })
      expect(o.status).toBe('NOWE')
      expect(o.reservationDeadline).toEqual(addBusinessDays(T0, 6)) // bez znacznika z historii wyglądałoby na „od złożenia”
    }
    await skrocDoTrzech()
    const podglad = await podgladSkrocenia(a, TERAZ)
    expect(podglad.pozycje.map((o) => o.id)).toEqual([otwarte])
    expect(podglad.pominiete.innaPodstawa).toBe(2)
    const w = await zastosujSkrocenie(a, [pobranie, wyjasnione, otwarte], 'user:u-test', podglad.wersja, TERAZ)
    expect(w).toEqual({ skrocone: [otwarte], pominiete: [{ id: pobranie, powod: 'inna-podstawa' }, { id: wyjasnione, powod: 'inna-podstawa' }], bledy: [] })
  })
})

describe('pozostałe ścieżki', () => {
  it('faktura w drodze i „Do wyjaśnienia” pominięte, wpłata zwrócona w całości = kandydat', async () => {
    const p = await product(a, 'SKU-A536-INNE', 20)
    const zam = async (externalId: string) =>
      (await ingestOrder(a, order([{ productId: p, qty: 1 }], { externalId, createdAtChannel: T0, paymentState: 'UNPAID', paymentMethod: 'przelew' }), { now: T0 })).orderId!
    const wDrodze = await zam('A536-FV')
    await a.reservation.updateMany({ where: { orderId: wDrodze }, data: { state: 'CONSUMING' } })
    const zwrot = await zam('A536-ZWROT')
    await a.orderPayment.create({ data: { orderId: zwrot, kind: 'WPLATA', amount: '10.00', method: 'przelew', paidAt: T0, actorId: 'user:u-test' } })
    await a.orderPayment.create({ data: { orderId: zwrot, kind: 'ZWROT', amount: '10.00', method: 'przelew', paidAt: T0, actorId: 'user:u-test' } })
    // niezmapowana oferta: od razu „Do wyjaśnienia”
    const brak = (await ingestOrder(a, order([{ offerExternalId: 'A536-NIEZNANA', qty: 1 }], { externalId: 'A536-BRAK', createdAtChannel: T0, paymentState: 'UNPAID', paymentMethod: 'przelew' }), { now: T0 })).orderId!
    expect((await a.order.findUniqueOrThrow({ where: { id: brak } })).status).toBe('DO_WYJASNIENIA')
    await skrocDoTrzech()
    const podglad = await podgladSkrocenia(a, TERAZ)
    expect(podglad.pozycje.map((o) => o.id)).toEqual([zwrot])
    expect(podglad.pominiete).toEqual({ wplata: 0, innaPodstawa: 0, fakturaWDrodze: 1 })
    const w = await zastosujSkrocenie(a, [wDrodze, zwrot, brak], 'user:u-test', podglad.wersja, TERAZ)
    expect(w).toEqual({ skrocone: [zwrot], pominiete: [{ id: wDrodze, powod: 'faktura-w-drodze' }, { id: brak, powod: 'nie-nowe-nieoplacone' }], bledy: [] })
  })

  it('nieudana płatność online: 0 szt. po zwolnieniu towaru, poranne przypomnienie nie przyspiesza się', async () => {
    const p = await product(a, 'SKU-A536-ONLINE', 10)
    const id = (await ingestOrder(a, order([{ productId: p, qty: 2 }], { externalId: 'A536-ONLINE', createdAtChannel: T0, paymentState: 'UNPAID', paymentMethod: 'BLIK', paymentFailedOnline: true }), { now: T0 })).orderId!
    await runReservationExpiry(a, { now: new Date(T0.getTime() + 3 * H) }) // po 2 h trzymania towar wraca do sprzedaży
    const przed = await a.order.findUniqueOrThrow({ where: { id } })
    expect(przed.stockReleasedAt).not.toBeNull()
    await savePolicy(a, { normalReminderBusinessDays: 0, normalReleaseBusinessDays: 3 }, 'user:u-test')
    const teraz = new Date(T0.getTime() + 4 * H) // czwartek 14:00, przed porannym przypomnieniem
    const podglad = await podgladSkrocenia(a, teraz)
    expect(podglad.pozycje).toEqual([expect.objectContaining({ id, sztuk: 0, przypomnienieWyslane: false })])
    await zastosujSkrocenie(a, [id], 'user:u-test', podglad.wersja, teraz)
    const po = await a.order.findUniqueOrThrow({ where: { id } })
    expect(po.reservationDeadline).toEqual(addBusinessDays(T0, 3))
    expect(po.remindAt).toEqual(przed.remindAt) // zasady mówią „od razu”, ale pytanie o płatność dalej rano
  })

  it('przypomnienie już wysłane: zamówienie na liście ze znacznikiem', async () => {
    const z = await zestaw()
    const poniedzialek = new Date('2026-10-19T08:01:00Z') // poniedziałek 10:01, przypomnienie (złożenie + 2) wyszło
    await runReservationExpiry(a, { now: poniedzialek })
    expect((await a.order.findUniqueOrThrow({ where: { id: z.zwykle } })).reminderSentAt).toEqual(poniedzialek)
    await skrocDoTrzech()
    const podglad = await podgladSkrocenia(a, new Date('2026-10-19T10:00:00Z'))
    expect(podglad.pozycje.find((o) => o.id === z.zwykle)).toMatchObject({ przypomnienieWyslane: true, staryTermin: new Date('2026-10-22T08:00:00Z') })
  })

  it('bieżący tryb: po włączeniu trybu dużego ruchu (3 dni) starsze zamówienia dostają krótszy termin i tryb', async () => {
    const z = await zestaw()
    await savePolicy(a, { seasonMode: true }, 'user:u-test')
    const podglad = await podgladSkrocenia(a, TERAZ)
    expect(podglad.pozycje.find((o) => o.id === z.zwykle)).toMatchObject({ nowyTermin: new Date('2026-10-20T08:00:00Z') })
    await zastosujSkrocenie(a, [z.zwykle], 'user:u-test', podglad.wersja, TERAZ)
    expect(await a.order.findUniqueOrThrow({ where: { id: z.zwykle } })).toMatchObject({ reservationDeadline: new Date('2026-10-20T08:00:00Z'), termsSeasonMode: true })
    const audit = await a.auditLog.findFirstOrThrow({ where: { entity: AUDIT_TERMINY_SKROCONE, entityId: z.zwykle } })
    expect(audit).toMatchObject({ before: { termsSeasonMode: false }, after: { termsSeasonMode: true } })
  })

  it('zasady zmienione w trakcie pętli: przerwanie, skrócone zostają, reszta bez zmian', async () => {
    const z = await zestaw()
    await skrocDoTrzech()
    const podglad = await podgladSkrocenia(a, TERAZ)
    let transakcje = 0
    // po pierwszej transakcji ktoś inny zapisuje zasady
    const zPrzerwa = new Proxy(a, {
      get(t, k, r) {
        if (k !== '$transaction') return Reflect.get(t, k, r)
        return async (...args: unknown[]) => {
          const wynik = await (t.$transaction as (...x: unknown[]) => Promise<unknown>).apply(t, args)
          if (++transakcje === 1) await savePolicy(a, { normalReleaseBusinessDays: 4 }, 'user:u-inny')
          return wynik
        }
      },
    }) as typeof a
    const w = await zastosujSkrocenie(zPrzerwa, [z.poTerminie, z.zwykle], 'user:u-test', podglad.wersja, TERAZ)
    expect(w).toEqual({ skrocone: [z.poTerminie], pominiete: [], bledy: [], przerwaneZmianaZasad: true })
    expect((await a.order.findUniqueOrThrow({ where: { id: z.zwykle } })).reservationDeadline).toEqual(new Date('2026-10-22T08:00:00Z'))
  })

  it('skutek końcowy: automat anuluje po nowym terminie, nie przed; skrócone trafia do „anulują się wkrótce”', async () => {
    const z = await zestaw()
    await skrocDoTrzech()
    const podglad = await podgladSkrocenia(a, TERAZ)
    await zastosujSkrocenie(a, [z.poTerminie], 'user:u-test', podglad.wersja, TERAZ)
    const termin = (await a.order.findUniqueOrThrow({ where: { id: z.poTerminie } })).reservationDeadline!
    expect(termin).toEqual(new Date('2026-10-19T10:00:00Z')) // poniedziałek 12:00 (dzień roboczy zapasu)
    const granica = granicaOstrzezenia(TERAZ, 1)!
    const wkrotce = await a.order.findMany({ where: warunekAnulujaSieWkrotce(TERAZ, granica), select: { id: true } })
    expect(wkrotce.map((o) => o.id)).toContain(z.poTerminie)
    await runReservationExpiry(a, { now: new Date(termin.getTime() - 60_000) })
    expect((await a.order.findUniqueOrThrow({ where: { id: z.poTerminie } })).status).toBe('NOWE')
    await runReservationExpiry(a, { now: new Date(termin.getTime() + 60_000) })
    expect(await a.order.findUniqueOrThrow({ where: { id: z.poTerminie } })).toMatchObject({ status: 'ANULOWANE', cancelReason: 'EXPIRED_UNPAID' })
  })
})
