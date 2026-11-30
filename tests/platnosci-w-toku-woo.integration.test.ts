// Jednorazowe przeliczenie zamówień Woo przyjętych jako `pending` z bramką online, zanim dostawały krótki termin:
// na sucho niczego nie zapisuje, zapis daje krótki termin od złożenia (minął → towar od razu w sprzedaży), pomija
// zamówienia bez metody, z innym statusem w sklepie, opłacone i już oznaczone; zapis tylko przy świeżym odczycie sklepu.
// Zamówienia „sprzed zmiany” powstają przez odczyt sklepu z pustą metodą (ten sam stan w bazie: otwarte, bez znacznika,
// tytuł metody z kanału). Dane fikcyjne.
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ChannelOrder } from '@/lib/adaptery/kontrakt'
import { loadChannelAccounts, type ChannelAccountSettings } from '@/lib/adaptery/konta'
import { wooOrderFromApi } from '@/lib/adaptery/woo'
import { handleChannelOrder } from '@/lib/cien/odczyt-zamowien'
import { opisPlatnosciWTokuWoo, przeliczPlatnosciWTokuWoo } from '@/lib/kanaly/platnosci-w-toku-woo'
import { ORG_B, testDb, truncateAll } from './db'

// zamówienia, których oznaczenie ma się nie udać (błąd jednego zamówienia nie zatrzymuje reszty); reszta bez zmian
const psujace = vi.hoisted(() => new Set<string>())
vi.mock('@/lib/rdzen/zamowienia', async (importOriginal) => {
  const orig = await importOriginal<typeof import('@/lib/rdzen/zamowienia')>()
  return {
    ...orig,
    oznaczNieudanaPlatnoscOtwartego: (...args: Parameters<typeof orig.oznaczNieudanaPlatnoscOtwartego>) => {
      if (psujace.has(args[1])) return Promise.reject(new Error('awaria testowa zapisu'))
      return orig.oznaczNieudanaPlatnoscOtwartego(...args)
    },
  }
})
import { expectInvariants, offer, product, seedBase, stockOf, T0, udanyOdczytKonta } from './rdzen-fixtures'

const db = testDb()
const dbB = testDb({ organizationId: ORG_B })
afterAll(async () => {
  await db.$disconnect()
  await dbB.$disconnect()
})

let a: string
let acc: ChannelAccountSettings

beforeEach(async () => {
  psujace.clear()
  await truncateAll(db)
  await seedBase(db)
  a = await product(db, 'A', 20)
  await offer(db, 'WOO_SD', '77', a)
  acc = (await loadChannelAccounts(db)).find((x) => x.channel === 'WOO' && x.channelAccountId === 'sd')!
})

const iso19 = (d: Date) => d.toISOString().slice(0, 19)
const min = (n: number) => new Date(T0.getTime() + n * 60_000)

function woo(id: string, status: string, modified: Date, opts: { metoda?: string; tytul?: string | null; paid?: Date } = {}): ChannelOrder {
  const { metoda = 'payu', paid } = opts
  return wooOrderFromApi({
    id: Number(id),
    status,
    currency: 'PLN',
    date_created_gmt: iso19(T0),
    date_modified_gmt: iso19(modified),
    date_paid_gmt: paid ? iso19(paid) : null,
    total: '24.60',
    payment_method: metoda,
    payment_method_title: opts.tytul === undefined ? 'Płatność online' : opts.tytul,
    shipping_lines: [{ method_title: 'Paczkomaty InPost' }],
    line_items: [{ id: 1, product_id: 77, variation_id: 0, quantity: 2, total: '20.00', total_tax: '4.60', meta_data: [] }],
  })
}

const zamowienie = (externalId: string) => db.order.findFirstOrThrow({ where: { channel: 'WOO', channelAccountId: 'sd', externalId } })
const flagi = (o: { flags: unknown }) => (o.flags ?? {}) as Record<string, unknown>

/** zamówienie `pending` przyjęte tak, jak przed rozpoznawaniem płatności w toku: otwarte, bez znacznika */
async function sprzedZmiany(id: string, opts: { tytul?: string | null } = {}): Promise<void> {
  await handleChannelOrder(db, acc, woo(id, 'pending', min(1), { metoda: '', tytul: opts.tytul }), min(2))
  expect(flagi(await zamowienie(id)).nieudanaPlatnoscOnline).not.toBe(true)
}

describe('przeliczenie zamówień Woo z płatnością online w toku', () => {
  it('na sucho: lista z metodą wg tytułu, nic nie zapisane; zapis: krótki termin od złożenia, minął → towar od razu w sprzedaży; powtórka bez zmian', async () => {
    await sprzedZmiany('401')
    const teraz = min(200)
    await udanyOdczytKonta(db, 'WOO', 'sd', teraz)
    const sucho = await przeliczPlatnosciWTokuWoo(db, { now: teraz })
    expect(sucho).toMatchObject({ naSucho: true, kandydaci: 1, oznaczone: [], oznaczoneZwolnione: ['401'], bezMetody: [], pominiete: [], bledy: [], odmowa: null })
    const opis = opisPlatnosciWTokuWoo(sucho, teraz)
    expect(opis).toContain('NA SUCHO')
    expect(opis).toContain('401 (metoda wg tytułu: „Płatność online”; złożone 15.10.2026, 10:00, 0 dn.)')
    expect(await zamowienie('401')).toMatchObject({ stockReleaseAt: null, stockReleasedAt: null })
    expect((await stockOf(db, a)).reserved).toBe(2)

    const r = await przeliczPlatnosciWTokuWoo(db, { now: teraz, naSucho: false })
    expect(r).toMatchObject({ naSucho: false, oznaczoneZwolnione: ['401'], bledy: [] })
    const o = await zamowienie('401')
    expect(o).toMatchObject({ status: 'NOWE', paymentState: 'UNPAID', stockReleasedAt: teraz })
    expect(flagi(o).nieudanaPlatnoscOnline).toBe(true)
    expect((await stockOf(db, a)).reserved).toBe(0)
    expect(await db.orderEvent.findFirstOrThrow({ where: { orderId: o.id, kind: 'NIEUDANA_PLATNOSC_ONLINE' } })).toMatchObject({ actorId: 'system:platnosc-w-toku' })

    expect(await przeliczPlatnosciWTokuWoo(db, { now: min(201), naSucho: false })).toMatchObject({ kandydaci: 0, oznaczone: [], oznaczoneZwolnione: [] })
    await expectInvariants(db)
  })

  it('termin jeszcze trwa: znacznik i termin zwolnienia od złożenia, towar trzymany', async () => {
    await sprzedZmiany('402')
    const teraz = min(30)
    await udanyOdczytKonta(db, 'WOO', 'sd', teraz)
    expect(await przeliczPlatnosciWTokuWoo(db, { now: teraz, naSucho: false })).toMatchObject({ oznaczone: ['402'], oznaczoneZwolnione: [] })
    const o = await zamowienie('402')
    expect(o.stockReleaseAt!.toISOString()).toBe(min(120).toISOString())
    expect((await stockOf(db, a)).reserved).toBe(2)
  })

  it('pomija: bez metody, inny status w sklepie (on-hold), opłacone, inna firma', async () => {
    await sprzedZmiany('403', { tytul: null })
    await handleChannelOrder(db, acc, woo('404', 'on-hold', min(1)), min(2))
    await handleChannelOrder(db, acc, woo('405', 'processing', min(1), { paid: min(1) }), min(2))
    const teraz = min(200)
    await udanyOdczytKonta(db, 'WOO', 'sd', teraz)
    const w = await przeliczPlatnosciWTokuWoo(db, { now: teraz, naSucho: false })
    expect(w).toMatchObject({ kandydaci: 1, bezMetody: ['403'], oznaczone: [], oznaczoneZwolnione: [], pominiete: [] })
    for (const id of ['403', '404', '405']) expect((await zamowienie(id)).stockReleasedAt).toBeNull()
    expect((await stockOf(db, a)).reserved).toBe(6)
    expect(await przeliczPlatnosciWTokuWoo(dbB, { now: teraz })).toMatchObject({ kandydaci: 0 })
  })

  it('po przyjęciu sklep przestawił zamówienie na on-hold z bramką: nie jest kandydatem, towar trzymany', async () => {
    await sprzedZmiany('406')
    const teraz = min(200)
    await udanyOdczytKonta(db, 'WOO', 'sd', teraz)
    await handleChannelOrder(db, acc, woo('406', 'on-hold', min(150)), min(151))
    expect(await przeliczPlatnosciWTokuWoo(db, { now: teraz, naSucho: false })).toMatchObject({ kandydaci: 0 })
    expect((await stockOf(db, a)).reserved).toBe(2)
  })

  it('odczyt sklepu starszy niż 15 min: zapis odmówiony, wynik jak na sucho, nic nie zmienione', async () => {
    await sprzedZmiany('407')
    const teraz = min(200)
    await udanyOdczytKonta(db, 'WOO', 'sd', new Date(teraz.getTime() - 16 * 60_000))
    const r = await przeliczPlatnosciWTokuWoo(db, { now: teraz, naSucho: false })
    expect(r).toMatchObject({ naSucho: true, oznaczoneZwolnione: ['407'] })
    expect(r.odmowa).toContain('starszy niż 15 min')
    expect(opisPlatnosciWTokuWoo(r, teraz)).toContain('ODMOWA ZAPISU')
    expect((await zamowienie('407')).stockReleasedAt).toBeNull()
    expect((await stockOf(db, a)).reserved).toBe(2)
  })

  it('błąd jednego zamówienia nie zatrzymuje reszty: błąd w wyniku z numerem, pozostałe oznaczone', async () => {
    await sprzedZmiany('408')
    await sprzedZmiany('409')
    psujace.add((await zamowienie('408')).id)
    const teraz = min(30)
    await udanyOdczytKonta(db, 'WOO', 'sd', teraz)
    const r = await przeliczPlatnosciWTokuWoo(db, { now: teraz, naSucho: false })
    expect(r).toMatchObject({ kandydaci: 2, oznaczone: ['409'], bledy: [{ numer: '408', blad: 'awaria testowa zapisu' }] })
    expect(opisPlatnosciWTokuWoo(r, teraz)).toContain('błąd 408: awaria testowa zapisu')
    expect(flagi(await zamowienie('408')).nieudanaPlatnoscOnline).not.toBe(true)
    expect(flagi(await zamowienie('409')).nieudanaPlatnoscOnline).toBe(true)
  })

  it('--pomin: wskazane numery bez zmian i na osobnej liście, reszta przeliczona', async () => {
    await sprzedZmiany('410')
    await sprzedZmiany('411')
    const teraz = min(30)
    await udanyOdczytKonta(db, 'WOO', 'sd', teraz)
    const r = await przeliczPlatnosciWTokuWoo(db, { now: teraz, naSucho: false, pomin: ['410', ' '] })
    expect(r).toMatchObject({ kandydaci: 2, pominieteRecznie: ['410'], oznaczone: ['411'] })
    expect(opisPlatnosciWTokuWoo(r, teraz)).toContain('pominięte na życzenie (--pomin), bez zmian (1)')
    expect(flagi(await zamowienie('410')).nieudanaPlatnoscOnline).not.toBe(true)
    expect((await zamowienie('410')).stockReleaseAt).toBeNull()
  })

  it('konto w trybie pracy: bez zmian bez --takze-w-pracy; z nią przeliczone i raport ostrzega o prawdziwych mailach', async () => {
    await sprzedZmiany('412')
    await db.channelConfig.updateMany({ where: { channel: 'WOO', channelAccountId: 'sd' }, data: { statusMode: 'PRACA' } })
    const teraz = min(30)
    await udanyOdczytKonta(db, 'WOO', 'sd', teraz)
    const bez = await przeliczPlatnosciWTokuWoo(db, { now: teraz, naSucho: false })
    expect(bez).toMatchObject({ kandydaci: 1, wPracy: ['412'], oznaczone: [], takzeWPracy: false })
    expect(opisPlatnosciWTokuWoo(bez, teraz)).toContain('konto w trybie pracy, bez zmian (przeliczenie: --takze-w-pracy')
    expect(flagi(await zamowienie('412')).nieudanaPlatnoscOnline).not.toBe(true)
    const z = await przeliczPlatnosciWTokuWoo(db, { now: teraz, naSucho: false, takzeWPracy: true })
    expect(z).toMatchObject({ wPracy: [], oznaczone: ['412'], takzeWPracy: true })
    expect(opisPlatnosciWTokuWoo(z, teraz)).toContain('wyjdzie do klientów naprawdę')
    expect(flagi(await zamowienie('412')).nieudanaPlatnoscOnline).toBe(true)
  })

  it('termin firmy 0 h: przeliczenie świeżego zamówienia w toku trzyma towar do 1 h od złożenia', async () => {
    const { savePolicy } = await import('@/lib/rdzen/polityka')
    await savePolicy(db, { failedOnlinePaymentHoldHours: 0 }, 'test')
    await sprzedZmiany('413')
    const teraz = min(10)
    await udanyOdczytKonta(db, 'WOO', 'sd', teraz)
    expect(await przeliczPlatnosciWTokuWoo(db, { now: teraz })).toMatchObject({ oznaczone: ['413'], oznaczoneZwolnione: [] })
    expect(await przeliczPlatnosciWTokuWoo(db, { now: teraz, naSucho: false })).toMatchObject({ oznaczone: ['413'] })
    expect((await zamowienie('413')).stockReleaseAt!.toISOString()).toBe(min(60).toISOString())
    expect((await stockOf(db, a)).reserved).toBe(2)
  })
})
