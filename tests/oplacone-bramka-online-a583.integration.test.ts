// ręczne „Oznacz jako opłacone” przy zamówieniu z bramką online nieudaną albo niepotwierdzoną w sklepie
// (Woo `failed`/`pending`/`on-hold` z metodą online) wymaga wpłaty z formularza: kwota, data, metoda i potwierdzenie
// „Sprawdziłem wpłatę…”. Bez nich odmowa i zamówienie zostaje „Nowe, nieopłacone” (nie idzie do pakowania); z nimi
// opłacenie i jeden wpis wpłaty. Przelew tradycyjny dalej jednym kliknięciem, także w serii oznaczeń. Wszystko przez
// publiczne ścieżki: mapa adaptera Woo i odczyt kanału, akcja serwera karty (FormData), „Co dalej” (`stanCoDalej`,
// `wykonajPrzejscie`) i blok pulpitu. Dane fikcyjne, bez połączeń z zewnętrznymi usługami.
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PrismaClient } from '@prisma/client'
import type { ChannelOrder } from '@/lib/adaptery/kontrakt'
import { loadChannelAccounts, type ChannelAccountSettings } from '@/lib/adaptery/konta'
import { wooOrderFromApi } from '@/lib/adaptery/woo'
import { permissionsOf } from '@/lib/auth/uprawnienia'
import { handleChannelOrder } from '@/lib/cien/odczyt-zamowien'
import { BRAMKA_BEZ_POTWIERDZENIA, bramkaOnline, POWOD_BRAMKI_CO_DALEJ } from '@/lib/karta/bramka-online'
import { daneKarty } from '@/lib/karta/dane'
import { oplacZPrzywroceniem, oznaczOplacone } from '@/lib/karta/platnosci'
import { zmienPlatnosc } from '@/lib/karta/pobranie'
import { przedAnulowaniemPulpitu } from '@/lib/panel/dane'
import { stanCoDalej } from '@/lib/praca/dane'
import { wykonajPrzejscie } from '@/lib/praca/wykonaj'
import { toWarsaw } from '@/lib/rdzen/kalendarz'
import { flagsOf } from '@/lib/rdzen/rezerwacja'
import { zaplaconoDoFaktury } from '@/lib/dokumenty/platnosci'
import { testDb, truncateAll } from './db'
import { expectInvariants, offer, product, seedBase, T0 } from './rdzen-fixtures'

const sesja: { db: PrismaClient | null; uprawnienia: ReadonlySet<string>; userId: string } = { db: null, uprawnienia: new Set(), userId: 'u-test' }

vi.mock('server-only', () => ({}))
vi.mock('next/headers', () => ({ cookies: async () => ({ get: () => undefined, set: () => undefined }), headers: async () => new Headers() }))
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }))
vi.mock('next/navigation', () => ({
  redirect: (url: string) => {
    throw new Error(`PRZEKIEROWANIE ${url}`)
  },
}))
vi.mock('@/lib/panel/kontekst', () => ({
  requirePermission: async (p: string) => {
    if (!sesja.uprawnienia.has(p)) throw new Error(`brak uprawnienia ${p}`)
    return { db: sesja.db, permissions: sesja.uprawnienia, user: { id: sesja.userId }, organization: { organizationId: 'org' } }
  },
}))

const { oznaczOplaconeKarta } = await import('@/app/(panel)/zamowienia/[id]/akcje-platnosc')

const db = testDb()
afterAll(async () => {
  await db.$disconnect()
})

const ENV = { EKRANY_PRACA: '1' }
const WLASCICIEL = permissionsOf({ role: 'WLASCICIEL', permissions: [], deniedPermissions: [] })
const BIURO_WPLATY = permissionsOf({ role: 'BIURO', permissions: ['zamowienia.oznacz_oplacone'], deniedPermissions: [] })
const H = 3_600_000

let acc: ChannelAccountSettings
let a: string

beforeEach(async () => {
  await truncateAll(db)
  await seedBase(db)
  a = await product(db, 'A583-T1', 50)
  await offer(db, 'WOO_SD', '583', a)
  acc = (await loadChannelAccounts(db)).find((x) => x.channel === 'WOO' && x.channelAccountId === 'sd')!
  sesja.db = db
  sesja.uprawnienia = WLASCICIEL
  vi.stubEnv('EKRANY_PRACA', '1')
})
afterEach(() => {
  vi.unstubAllEnvs()
})

async function praca(): Promise<void> {
  await db.channelConfig.updateMany({ where: { channel: 'WOO', channelAccountId: 'sd' }, data: { statusMode: 'PRACA' } })
}

const iso19 = (d: Date) => d.toISOString().slice(0, 19)
const min = (n: number) => new Date(T0.getTime() + n * 60_000)

/** Zamówienie WC REST v3 (fikcyjne, bez danych odbiorcy): 2 szt. po 12,30 zł brutto = 24,60 zł. */
function woo(id: string, status: string, metoda: string): ChannelOrder {
  return wooOrderFromApi({
    id: Number(id),
    status,
    currency: 'PLN',
    date_created_gmt: iso19(T0),
    date_modified_gmt: iso19(min(1)),
    date_paid_gmt: null,
    total: '24.60',
    payment_method: metoda,
    payment_method_title: metoda === 'bacs' ? 'Przelew tradycyjny' : 'Płatność online',
    shipping_lines: [{ method_title: 'Paczkomaty InPost' }],
    line_items: [{ id: 1, product_id: 583, variation_id: 0, quantity: 2, total: '20.00', total_tax: '4.60', meta_data: [] }],
  })
}

/** Zamówienie przez prawdziwy odczyt kanału; konto przełączone na tryb pracy dopiero po przyjęciu. */
async function zKanalu(id: string, status: string, metoda: string): Promise<string> {
  await handleChannelOrder(db, acc, woo(id, status, metoda), min(2))
  return (await db.order.findFirstOrThrow({ where: { channel: 'WOO', channelAccountId: 'sd', externalId: id }, select: { id: true } })).id
}

const stan = (id: string) => db.order.findUniqueOrThrow({ where: { id }, select: { status: true, paymentState: true, flags: true } })
const wplaty = (id: string) => db.orderPayment.findMany({ where: { orderId: id } })
const dzis = () => toWarsaw(new Date()).day

const form = (o: Record<string, string>): FormData => {
  const f = new FormData()
  for (const [k, v] of Object.entries(o)) f.set(k, v)
  return f
}

/** Akcja serwera karty: zawsze kończy się przekierowaniem na kartę (z komunikatem albo bez). */
async function kliknij(o: Record<string, string>): Promise<void> {
  await expect(oznaczOplaconeKarta(form(o))).rejects.toThrow(/PRZEKIEROWANIE/)
}

describe('„Oznacz jako opłacone” przy bramce online', () => {
  it('Woo PayU `failed`: bez potwierdzenia odmowa, z potwierdzeniem PAID i jeden wpis wpłaty (oznaczOplacone)', async () => {
    const id = await zKanalu('5831', 'failed', 'payu')
    await praca()
    expect(flagsOf(await stan(id)).nieudanaPlatnoscOnline).toBe(true)

    // zwykłe kliknięcie (bez formularza): odmowa, zamówienie nie idzie do realizacji, żadnej wpłaty
    expect(await oznaczOplacone(db, { orderId: id, userId: 'u-test', uprawnienia: WLASCICIEL }, ENV)).toEqual({ blad: BRAMKA_BEZ_POTWIERDZENIA, zmiana: false })
    expect(await stan(id)).toMatchObject({ status: 'NOWE', paymentState: 'UNPAID' })
    expect(await wplaty(id)).toHaveLength(0)

    // kwota i metoda bez zaznaczonego potwierdzenia: odmowa
    const bezPola = await oznaczOplacone(db, { orderId: id, kwota: '24,60', data: dzis(), metoda: 'przelew', userId: 'u-test', uprawnienia: WLASCICIEL }, ENV)
    expect(bezPola.zmiana).toBe(false)
    expect(bezPola.blad).toMatch(/Zaznacz „Sprawdziłem wpłatę/)
    // kwota mniejsza niż do zapłaty: odmowa, bo „opłacone” znaczy pełną wpłatę
    const zaMalo = await oznaczOplacone(db, { orderId: id, kwota: '20', data: dzis(), metoda: 'przelew', potwierdzenie: 'tak', userId: 'u-test', uprawnienia: WLASCICIEL }, ENV)
    expect(zaMalo.zmiana).toBe(false)
    expect(zaMalo.blad).toMatch(/Kwota mniejsza niż do zapłaty \(24,60/)
    // zła metoda i data z przyszłości: odmowa przed zapisem
    expect((await oznaczOplacone(db, { orderId: id, kwota: '24,60', data: dzis(), metoda: 'bitcoin', potwierdzenie: 'tak', userId: 'u-test', uprawnienia: WLASCICIEL }, ENV)).blad).toMatch(/metodę/)
    expect((await oznaczOplacone(db, { orderId: id, kwota: '24,60', data: '2099-01-01', metoda: 'przelew', potwierdzenie: 'tak', userId: 'u-test', uprawnienia: WLASCICIEL }, ENV)).blad).toMatch(/Data/)
    expect(await stan(id)).toMatchObject({ status: 'NOWE', paymentState: 'UNPAID' })
    expect(await wplaty(id)).toHaveLength(0)

    // komplet z formularza: opłacone, do realizacji, jeden wpis WPLATA z kwotą i metodą osoby
    expect(await oznaczOplacone(db, { orderId: id, kwota: '24,60', data: dzis(), metoda: 'przelew', potwierdzenie: 'tak', userId: 'u-test', uprawnienia: WLASCICIEL }, ENV)).toEqual({ blad: null, zmiana: true })
    const po = await stan(id)
    expect(po).toMatchObject({ status: 'DO_REALIZACJI', paymentState: 'PAID' })
    const w = await wplaty(id)
    expect(w).toHaveLength(1)
    expect(w[0]).toMatchObject({ kind: 'WPLATA', method: 'przelew', actorId: 'user:u-test' })
    expect(w[0]!.amount.toFixed(2)).toBe('24.60')
    // rozliczenie i faktura: zapłacono tyle, ile wpisano, bez fałszywego „Do zwrotu”
    expect(flagsOf(po).kwotaZaplacona).toBe('0.00')
    const karta = (await daneKarty(db, id, { userId: 'u-test', uprawnienia: WLASCICIEL }, { env: ENV }))!.platnosc
    expect(karta).toMatchObject({ zamowienieGr: 2460, zaplaconoGr: 2460, roznicaGr: 0 })
    expect(await zaplaconoDoFaktury(await db.order.findUniqueOrThrow({ where: { id } }), w)).toBe(2460)
    // dziennik: kto i z czym oznaczył (bez danych klienta)
    const log = await db.auditLog.findFirstOrThrow({ where: { entity: 'ZAMOWIENIE_PLATNOSC', entityId: id } })
    expect(log.after).toMatchObject({ rodzaj: 'WPLATA', kwota: '24.60', metoda: 'przelew', sprawdzone: true, bramkaOnline: 'NIEUDANA' })
    // podwójne kliknięcie po opłaceniu nic nie dokłada
    expect(await oznaczOplacone(db, { orderId: id, kwota: '24,60', data: dzis(), metoda: 'przelew', potwierdzenie: 'tak', userId: 'u-test', uprawnienia: WLASCICIEL }, ENV)).toEqual({ blad: null, zmiana: false })
    expect(await wplaty(id)).toHaveLength(1)
    await expectInvariants(db)
  })

  it('nadpłata z formularza zostaje „Do zwrotu” (prawdziwa wpłata), nie znika w podstawie', async () => {
    const id = await zKanalu('5832', 'failed', 'payu')
    await praca()
    expect((await oznaczOplacone(db, { orderId: id, kwota: '30', data: dzis(), metoda: 'przelew', potwierdzenie: 'tak', userId: 'u-test', uprawnienia: WLASCICIEL }, ENV)).zmiana).toBe(true)
    const karta = (await daneKarty(db, id, { userId: 'u-test', uprawnienia: WLASCICIEL }, { env: ENV }))!.platnosc
    expect(karta).toMatchObject({ zaplaconoGr: 3000, roznicaGr: -540 })
  })

  it('częściowa wpłata ze sklepu (PARTIAL) i nadpłata z formularza: zapłacono = sklep + wpłata, nadwyżka „Do zwrotu”', async () => {
    const id = await zKanalu('5835', 'failed', 'payu')
    await praca()
    // fikcyjna wpłata częściowa ze sklepu 10 zł przy znaczniku bramki (stan jak po odczycie kanału z częściową płatnością)
    const o = await db.order.findUniqueOrThrow({ where: { id }, select: { flags: true } })
    await db.order.update({ where: { id }, data: { paymentState: 'PARTIAL', flags: { ...flagsOf(o), wplataKanalu: '10.00' } } })
    // do zapłaty 14,60 zł; mniej odmawia, 20 zł opłaca i zostawia 5,40 zł „Do zwrotu”
    expect((await oznaczOplacone(db, { orderId: id, kwota: '14', data: dzis(), metoda: 'przelew', potwierdzenie: 'tak', userId: 'u-test', uprawnienia: WLASCICIEL }, ENV)).blad).toMatch(/Kwota mniejsza niż do zapłaty \(14,60/)
    expect(await oznaczOplacone(db, { orderId: id, kwota: '20', data: dzis(), metoda: 'przelew', potwierdzenie: 'tak', userId: 'u-test', uprawnienia: WLASCICIEL }, ENV)).toEqual({ blad: null, zmiana: true })
    const po = await stan(id)
    expect(po).toMatchObject({ paymentState: 'PAID' })
    expect(flagsOf(po).kwotaZaplacona).toBe('10.00')
    const karta = (await daneKarty(db, id, { userId: 'u-test', uprawnienia: WLASCICIEL }, { env: ENV }))!.platnosc
    expect(karta).toMatchObject({ zamowienieGr: 2460, zaplaconoGr: 3000, roznicaGr: -540 })
  })

  it('„Zmień na pobranie”, potem „Zmień na nieopłacone”: bramka zostaje, jedno kliknięcie dalej odmawia', async () => {
    const id = await zKanalu('5836', 'failed', 'payu')
    await praca()
    expect((await zmienPlatnosc(db, { orderId: id, kierunek: 'NA_POBRANIE', userId: 'u-test', uprawnienia: WLASCICIEL }, ENV)).zmiana).toBe(true)
    expect((await stan(id)).paymentState).toBe('COD')
    expect((await zmienPlatnosc(db, { orderId: id, kierunek: 'NA_NIEOPLACONE', userId: 'u-test', uprawnienia: WLASCICIEL }, ENV)).zmiana).toBe(true)
    const wrocone = await stan(id)
    expect(wrocone).toMatchObject({ status: 'NOWE', paymentState: 'UNPAID' })
    expect(bramkaOnline(wrocone)).toBe('NIEUDANA')
    expect(await oznaczOplacone(db, { orderId: id, userId: 'u-test', uprawnienia: WLASCICIEL }, ENV)).toEqual({ blad: BRAMKA_BEZ_POTWIERDZENIA, zmiana: false })
    expect(await stan(id)).toMatchObject({ status: 'NOWE', paymentState: 'UNPAID' })
    expect(await wplaty(id)).toHaveLength(0)
    // „Co dalej” po powrocie: nieaktywne z powodem
    const p = (await stanCoDalej(db, id, WLASCICIEL, ENV))!.przyciski.find((x) => x.akcja === 'oplacone')!
    expect(p).toMatchObject({ powod: POWOD_BRAMKI_CO_DALEJ })
    // przelew tradycyjny przez pobranie i z powrotem: dalej jednym kliknięciem
    const przelew = await zKanalu('5837', 'on-hold', 'bacs')
    await zmienPlatnosc(db, { orderId: przelew, kierunek: 'NA_POBRANIE', userId: 'u-test', uprawnienia: WLASCICIEL }, ENV)
    await zmienPlatnosc(db, { orderId: przelew, kierunek: 'NA_NIEOPLACONE', userId: 'u-test', uprawnienia: WLASCICIEL }, ENV)
    expect(await oznaczOplacone(db, { orderId: przelew, userId: 'u-test', uprawnienia: WLASCICIEL }, ENV)).toEqual({ blad: null, zmiana: true })
    await expectInvariants(db)
  })

  it('Woo PayU `on-hold` (bramka potwierdza): ta sama bramka; Woo `bacs` on-hold: jednym kliknięciem jak dotąd, bez wpisu', async () => {
    const online = await zKanalu('5833', 'on-hold', 'payu')
    const przelew = await zKanalu('5834', 'on-hold', 'bacs')
    await praca()
    expect(typeof flagsOf(await stan(online)).potwierdzanieOnlineOd).toBe('string')
    expect((await oznaczOplacone(db, { orderId: online, userId: 'u-test', uprawnienia: WLASCICIEL }, ENV)).blad).toBe(BRAMKA_BEZ_POTWIERDZENIA)
    expect(await stan(online)).toMatchObject({ status: 'NOWE', paymentState: 'UNPAID' })

    expect(await oznaczOplacone(db, { orderId: przelew, userId: 'u-test', uprawnienia: WLASCICIEL }, ENV)).toEqual({ blad: null, zmiana: true })
    expect(await stan(przelew)).toMatchObject({ status: 'DO_REALIZACJI', paymentState: 'PAID' })
    expect(await wplaty(przelew)).toHaveLength(0)
  })

  it('akcja serwera karty (FormData): zwykły przycisk przy PayU odmawia, formularz wpłaty opłaca; przelew bez zmian', async () => {
    const online = await zKanalu('5835', 'failed', 'payu')
    const przelew = await zKanalu('5836', 'on-hold', 'bacs')
    await praca()
    sesja.uprawnienia = BIURO_WPLATY

    await kliknij({ zamowienie: online })
    expect(await stan(online)).toMatchObject({ status: 'NOWE', paymentState: 'UNPAID' })
    await kliknij({ zamowienie: online, kwota: '24,60', data: dzis(), metoda: 'karta', potwierdzenie: 'tak' })
    expect(await stan(online)).toMatchObject({ status: 'DO_REALIZACJI', paymentState: 'PAID' })
    expect((await wplaty(online)).map((w) => [w.kind, w.method])).toEqual([['WPLATA', 'karta']])

    await kliknij({ zamowienie: przelew })
    expect(await stan(przelew)).toMatchObject({ status: 'DO_REALIZACJI', paymentState: 'PAID' })
    expect(await wplaty(przelew)).toHaveLength(0)
  })

  it('seria oznaczeń (przelewy i jedno PayU, jak 7 kliknięć z rzędu w półtorej minuty): przelewy przechodzą, PayU zostaje nieopłacone', async () => {
    const ids = [await zKanalu('5841', 'on-hold', 'bacs'), await zKanalu('5842', 'on-hold', 'bacs'), await zKanalu('5843', 'failed', 'payu'), await zKanalu('5844', 'pending', 'bacs'), await zKanalu('5845', 'pending', 'payu')]
    await praca()
    sesja.uprawnienia = BIURO_WPLATY
    // ten sam przycisk po kolei (karta albo pulpit wysyłają samo id); jeden odmówiony nie zatrzymuje kolejnych
    for (const id of ids) await kliknij({ zamowienie: id })
    const po = await Promise.all(ids.map(stan))
    expect(po.map((o) => o.paymentState)).toEqual(['PAID', 'PAID', 'UNPAID', 'PAID', 'UNPAID'])
    expect(po.map((o) => o.status)).toEqual(['DO_REALIZACJI', 'DO_REALIZACJI', 'NOWE', 'DO_REALIZACJI', 'NOWE'])
    expect(await db.orderPayment.count()).toBe(0)
    expect(await db.orderEvent.count({ where: { orderId: { in: [ids[2]!, ids[4]!] }, kind: 'OPLACONE' } })).toBe(0)
    await expectInvariants(db)
  })

  it('„Co dalej”: przy PayU przycisk nie jest główny i ma powód, wykonanie odmawia; przelew jak dotąd (główny, wykonuje)', async () => {
    const online = await zKanalu('5851', 'failed', 'payu')
    const przelew = await zKanalu('5852', 'on-hold', 'bacs')
    await praca()

    const pOnline = (await stanCoDalej(db, online, WLASCICIEL, ENV))!.przyciski.find((p) => p.akcja === 'oplacone')!
    expect(pOnline).toMatchObject({ powod: POWOD_BRAMKI_CO_DALEJ })
    expect(pOnline.glowny).toBeUndefined()
    expect(await wykonajPrzejscie(db, { orderId: online, akcja: 'oplacone', userId: 'u-test', uprawnienia: WLASCICIEL }, ENV)).toEqual({ blad: POWOD_BRAMKI_CO_DALEJ, zmiana: false })
    expect(await stan(online)).toMatchObject({ status: 'NOWE', paymentState: 'UNPAID' })

    const pPrzelew = (await stanCoDalej(db, przelew, WLASCICIEL, ENV))!.przyciski.find((p) => p.akcja === 'oplacone')!
    expect(pPrzelew).toMatchObject({ powod: null, glowny: true })
    expect(await wykonajPrzejscie(db, { orderId: przelew, akcja: 'oplacone', userId: 'u-test', uprawnienia: WLASCICIEL }, ENV)).toEqual({ blad: null, zmiana: true })
    expect(await stan(przelew)).toMatchObject({ status: 'DO_REALIZACJI', paymentState: 'PAID' })
  })

  it('bramka pod blokadą: ręczne opłacenie bez wpłaty (droga list pracy) odmawia, gdy znacznik jest na świeżym wierszu', async () => {
    const id = await zKanalu('5861', 'failed', 'payu')
    const r = await db.order.findUniqueOrThrow({ where: { id }, select: { id: true, channel: true, channelAccountId: true, externalId: true, status: true, cancelReason: true } })
    expect(await oplacZPrzywroceniem(db, r, 'user:u-test')).toEqual({ blad: BRAMKA_BEZ_POTWIERDZENIA, zmiana: false })
    expect(await stan(id)).toMatchObject({ status: 'NOWE', paymentState: 'UNPAID' })
    expect(await wplaty(id)).toHaveLength(0)
  })

  it('pulpit „Nieopłacone, anulują się…”: wiersz PayU ma znacznik bramki (odnośnik do karty), przelew bez znacznika (przycisk)', async () => {
    const online = await zKanalu('5871', 'failed', 'payu')
    const przelew = await zKanalu('5872', 'on-hold', 'bacs')
    const now = new Date()
    // terminy w progu ostrzeżenia; towar po nieudanej płatności jeszcze niezwolniony (inaczej wiersza nie ma w bloku)
    await db.order.updateMany({ where: { id: { in: [online, przelew] } }, data: { reservationDeadline: new Date(now.getTime() + 2 * H), stockReleasedAt: null } })
    const blok = await przedAnulowaniemPulpitu(db, now)
    const wg = Object.fromEntries(blok.wiersze.map((w) => [w.id, w.bramkaOnline]))
    expect(wg).toEqual({ [online]: 'NIEUDANA', [przelew]: null })
  })
})
