// Bramka online „potwierdza płatność” (Woo `on-hold` z metodą online), a wpłaty nie ma: przed progiem (2 h od początku
// potwierdzania) zamówienie czeka zwykły termin jak dotąd, po progu liczy się jak nieudana płatność online (towar wraca
// do sprzedaży, pytanie o płatność rano, zamówienie otwarte do zwykłego terminu). Próg sprawdza worker terminów bez
// nowego odczytu sklepu. Przelew tradycyjny w `on-hold` i wpłata przed progiem bez zmian. Do tego jednorazowe przeliczenie
// zamówień przyjętych przed tą zmianą (na sucho, zapis, powtórka). Przez prawdziwą mapę adaptera (`wooOrderFromApi`)
// i odczyt kanału (`handleChannelOrder`). Dane fikcyjne.
import { afterAll, beforeEach, describe, expect, it } from 'vitest'
import type { ChannelOrder } from '@/lib/adaptery/kontrakt'
import { loadChannelAccounts, type ChannelAccountSettings } from '@/lib/adaptery/konta'
import { wooOrderFromApi } from '@/lib/adaptery/woo'
import { handleChannelOrder } from '@/lib/cien/odczyt-zamowien'
import { opisPotwierdzaniaOnlineWoo, przeliczPotwierdzanieOnlineWoo, type CzytajZamowienieKanalu } from '@/lib/kanaly/potwierdzanie-online-woo'
import { getPolicy, onlineConfirmingExpiresAt, savePolicy, termsFor } from '@/lib/rdzen/polityka'
import { lockOrder } from '@/lib/rdzen/przejscia'
import { runTx } from '@/lib/rdzen/stan'
import { cofnijPobraniePodBlokada, platnoscPodBlokada, runReservationExpiry } from '@/lib/rdzen/zamowienia'
import { testDb, truncateAll } from './db'
import { expectInvariants, offer, product, seedBase, stockOf, T0, udanyOdczytKonta } from './rdzen-fixtures'

const db = testDb()
afterAll(async () => {
  await db.$disconnect()
})

let a: string
let acc: ChannelAccountSettings

beforeEach(async () => {
  await truncateAll(db)
  await seedBase(db)
  a = await product(db, 'A', 20)
  await offer(db, 'WOO_SD', '77', a)
  acc = (await loadChannelAccounts(db)).find((x) => x.channel === 'WOO' && x.channelAccountId === 'sd')!
})

const iso19 = (d: Date) => d.toISOString().slice(0, 19)
/** T0 = czwartek 10:00 w Warszawie: pytanie o płatność po nieudanej płatności online w piątek o 9:00 (czas letni). */
const NASTEPNY_DZIEN_9 = '2026-10-16T07:00:00.000Z'
const min = (n: number) => new Date(T0.getTime() + n * 60_000)

/** Zamówienie WC REST v3 (fikcyjne, bez danych odbiorcy); `metoda` = identyfikator metody płatności Woo. */
function woo(id: string, status: string, modified: Date, opts: { metoda?: string; paid?: Date } = {}): ChannelOrder {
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
    payment_method_title: metoda === 'bacs' ? 'Przelew tradycyjny' : 'Płatność online',
    shipping_lines: [{ method_title: 'Paczkomaty InPost' }],
    line_items: [{ id: 1, product_id: 77, variation_id: 0, quantity: 2, total: '20.00', total_tax: '4.60', meta_data: [] }],
  })
}

/** Przebieg workera terminów po udanym odczycie sklepu w tej chwili (worker oznacza tylko po odczycie po progu). */
async function wygas(now: Date) {
  await udanyOdczytKonta(db, 'WOO', 'sd', now)
  return runReservationExpiry(db, { now })
}

const zamowienie = (externalId: string) => db.order.findFirstOrThrow({ where: { channel: 'WOO', channelAccountId: 'sd', externalId } })
const flags = (o: { flags: unknown }) => o.flags as Record<string, unknown>

describe('on-hold przy bramce online: potwierdzanie płatności z progiem', () => {
  it('przed progiem bez zmian (zwykły termin, towar trzymany); po progu nieudana płatność online: towar w sprzedaży, pytanie o płatność rano, zamówienie otwarte', async () => {
    expect(await handleChannelOrder(db, acc, woo('401', 'on-hold', min(1)), min(2))).toBe('NOWE')
    const zwykle = termsFor(T0, await getPolicy(db))
    const o = await zamowienie('401')
    expect(o).toMatchObject({ status: 'NOWE', paymentState: 'UNPAID', stockReleaseAt: null, stockReleasedAt: null })
    expect(o.remindAt!.toISOString()).toBe(zwykle.remindAt.toISOString())
    expect(flags(o).nieudanaPlatnoscOnline).toBeUndefined()
    expect(flags(o).potwierdzanieOnlineOd).toBe(T0.toISOString())

    expect(await wygas(min(119))).toMatchObject({ confirmingExpired: 0, stockReleased: 0, reminders: 0 })
    expect((await stockOf(db, a)).reserved).toBe(2)
    expect(flags(await zamowienie('401')).nieudanaPlatnoscOnline).toBeUndefined()

    expect(await wygas(min(121))).toMatchObject({ confirmingExpired: 1, released: 0, errors: 0 })
    const po = await zamowienie('401')
    expect(po).toMatchObject({ status: 'NOWE', paymentState: 'UNPAID', cancelReason: null, stockReleaseAt: null, stockReleasedAt: min(121) })
    expect(po.reservationDeadline!.toISOString()).toBe(zwykle.reservationDeadline.toISOString())
    expect(po.remindAt!.toISOString()).toBe(NASTEPNY_DZIEN_9)
    expect(flags(po).nieudanaPlatnoscOnline).toBe(true)
    expect((await stockOf(db, a)).reserved).toBe(0)
    expect(await db.orderEvent.findFirstOrThrow({ where: { orderId: po.id, kind: 'NIEUDANA_PLATNOSC_ONLINE' } })).toMatchObject({ actorId: 'system:reservation-expiry', data: { potwierdzanieOd: T0.toISOString() } })
    expect(await db.orderEvent.count({ where: { orderId: po.id, kind: 'TOWAR_ZWOLNIONY' } })).toBe(1)

    // powtórka i kolejny odczyt sklepu (nowa rewizja, dalej on-hold) niczego nie cofają
    expect(await wygas(min(180))).toMatchObject({ confirmingExpired: 0, stockReleased: 0 })
    await handleChannelOrder(db, acc, woo('401', 'on-hold', min(200)), min(201))
    const dalej = await zamowienie('401')
    expect(flags(dalej).nieudanaPlatnoscOnline).toBe(true)
    expect(dalej.stockReleasedAt).toEqual(min(121))
    expect((await stockOf(db, a)).reserved).toBe(0)
    expect(await db.orderEvent.count({ where: { orderId: po.id, kind: { in: ['PLATNOSC_ONLINE_W_POTWIERDZENIU', 'TOWAR_ZAREZERWOWANY_PONOWNIE'] } } })).toBe(0)

    // pytanie o płatność zwykłą drogą przypomnień, rano następnego dnia
    expect(await wygas(new Date(NASTEPNY_DZIEN_9))).toMatchObject({ reminders: 1 })
    expect(await db.orderEvent.count({ where: { orderId: po.id, kind: 'PRZYPOMNIENIE_WYSLALBYM' } })).toBe(1)
    await expectInvariants(db)
  })

  it('bez udanego odczytu sklepu po progu worker czeka (wpłata mogła nie dojść), po odczycie oznacza', async () => {
    await handleChannelOrder(db, acc, woo('408', 'on-hold', min(1)), min(2))
    await udanyOdczytKonta(db, 'WOO', 'sd', min(119))
    expect(await runReservationExpiry(db, { now: min(180) })).toMatchObject({ confirmingExpired: 0, stockReleased: 0 })
    expect((await stockOf(db, a)).reserved).toBe(2)
    expect(await wygas(min(181))).toMatchObject({ confirmingExpired: 1 })
    expect((await stockOf(db, a)).reserved).toBe(0)
  })

  it('wpłata przed progiem: Do realizacji, początek potwierdzania schodzi, worker niczego nie zmienia', async () => {
    await handleChannelOrder(db, acc, woo('402', 'on-hold', min(1)), min(2))
    await handleChannelOrder(db, acc, woo('402', 'processing', min(60), { paid: min(59) }), min(61))
    const o = await zamowienie('402')
    expect(o).toMatchObject({ status: 'DO_REALIZACJI', paymentState: 'PAID', stockReleaseAt: null, stockReleasedAt: null })
    expect(flags(o).potwierdzanieOnlineOd).toBeUndefined()
    expect(await wygas(min(24 * 60))).toMatchObject({ confirmingExpired: 0, stockReleased: 0 })
    expect((await stockOf(db, a)).reserved).toBe(2)
    await expectInvariants(db)
  })

  it('on-hold przy przelewie tradycyjnym (bacs): bez początku potwierdzania, po dobie bez zmian', async () => {
    await handleChannelOrder(db, acc, woo('403', 'on-hold', min(1), { metoda: 'bacs' }), min(2))
    expect(flags(await zamowienie('403')).potwierdzanieOnlineOd).toBeUndefined()
    expect(await wygas(min(24 * 60))).toMatchObject({ confirmingExpired: 0, stockReleased: 0 })
    const o = await zamowienie('403')
    expect(o).toMatchObject({ stockReleaseAt: null, stockReleasedAt: null })
    expect(flags(o).nieudanaPlatnoscOnline).toBeUndefined()
    expect((await stockOf(db, a)).reserved).toBe(2)
  })

  it('pending → on-hold: próg od chwili odczytu zmiany, nie od złożenia', async () => {
    await handleChannelOrder(db, acc, woo('404', 'pending', min(1)), min(2))
    await handleChannelOrder(db, acc, woo('404', 'on-hold', min(30)), min(31))
    expect(flags(await zamowienie('404'))).toMatchObject({ potwierdzanieOnlineOd: min(31).toISOString() })
    expect(await wygas(min(150))).toMatchObject({ confirmingExpired: 0 })
    expect((await stockOf(db, a)).reserved).toBe(2)
    expect(await wygas(min(152))).toMatchObject({ confirmingExpired: 1 })
    expect(await zamowienie('404')).toMatchObject({ stockReleasedAt: min(152) })
    expect((await stockOf(db, a)).reserved).toBe(0)
    await expectInvariants(db)
  })

  it('on-hold odczytany pierwszy raz już po progu: nieudana płatność online od razu przy przyjęciu', async () => {
    await handleChannelOrder(db, acc, woo('405', 'on-hold', min(150)), min(200))
    const o = await zamowienie('405')
    expect(o).toMatchObject({ status: 'NOWE', paymentState: 'UNPAID', stockReleaseAt: null, stockReleasedAt: min(200) })
    expect(flags(o).nieudanaPlatnoscOnline).toBe(true)
    expect(o.remindAt!.toISOString()).toBe(NASTEPNY_DZIEN_9)
    expect((await stockOf(db, a)).reserved).toBe(0)
    await expectInvariants(db)
  })

  it('termin firmy dłuższy niż 2 h: próg potwierdzania = termin firmy', async () => {
    await savePolicy(db, { failedOnlinePaymentHoldHours: 3 }, 'test')
    expect(onlineConfirmingExpiresAt(T0, await getPolicy(db))).toEqual(min(180))
    await handleChannelOrder(db, acc, woo('406', 'on-hold', min(1)), min(2))
    expect(await wygas(min(179))).toMatchObject({ confirmingExpired: 0 })
    expect(await wygas(min(181))).toMatchObject({ confirmingExpired: 1 })
    expect(await zamowienie('406')).toMatchObject({ stockReleasedAt: min(181) })
  })

  it('termin firmy 0 h: próg potwierdzania i tak 2 h', async () => {
    await savePolicy(db, { failedOnlinePaymentHoldHours: 0 }, 'test')
    await handleChannelOrder(db, acc, woo('407', 'on-hold', min(1)), min(2))
    expect(await wygas(min(119))).toMatchObject({ confirmingExpired: 0, stockReleased: 0 })
    expect((await stockOf(db, a)).reserved).toBe(2)
    expect(await wygas(min(121))).toMatchObject({ confirmingExpired: 1 })
  })
})

describe('zmiana płatności z karty (pobranie, potem z powrotem nieopłacone)', () => {
  const naPobranie = (id: string, now: Date) => runTx(db, async (tx) => platnoscPodBlokada(tx, (await lockOrder(tx, id)).id, 'COD', { now, actorId: 'test' }))
  const cofnij = (id: string, now: Date) => runTx(db, async (tx) => cofnijPobraniePodBlokada(tx, await lockOrder(tx, id), { now, actorId: 'test' }))

  it('przed progiem: pobranie zdejmuje początek potwierdzania, po cofnięciu worker go nie oznacza (zwykły termin od cofnięcia)', async () => {
    await handleChannelOrder(db, acc, woo('601', 'on-hold', min(1)), min(2))
    const id = (await zamowienie('601')).id
    await naPobranie(id, min(10))
    expect(flags(await zamowienie('601')).potwierdzanieOnlineOd).toBeUndefined()
    await cofnij(id, min(20))
    expect(await wygas(min(300))).toMatchObject({ confirmingExpired: 0, stockReleased: 0 })
    const o = await zamowienie('601')
    expect(o).toMatchObject({ status: 'NOWE', paymentState: 'UNPAID', stockReleaseAt: null, stockReleasedAt: null })
    expect(flags(o).nieudanaPlatnoscOnline).toBeUndefined()
    expect((await stockOf(db, a)).reserved).toBe(2)
    await expectInvariants(db)
  })

  it('po oznaczeniu przez worker: pobranie i cofnięcie nie dają drugiego oznaczenia', async () => {
    await handleChannelOrder(db, acc, woo('602', 'on-hold', min(1)), min(2))
    expect(await wygas(min(121))).toMatchObject({ confirmingExpired: 1 })
    const id = (await zamowienie('602')).id
    await naPobranie(id, min(130))
    await cofnij(id, min(140))
    expect(await wygas(min(400))).toMatchObject({ confirmingExpired: 0, stockReleased: 0 })
    const o = await zamowienie('602')
    expect(flags(o).nieudanaPlatnoscOnline).toBeUndefined()
    expect(flags(o).potwierdzanieOnlineOd).toBeUndefined()
    expect(o).toMatchObject({ status: 'NOWE', paymentState: 'UNPAID', stockReleaseAt: null, stockReleasedAt: null })
    expect(await db.orderEvent.count({ where: { orderId: id, kind: 'NIEUDANA_PLATNOSC_ONLINE' } })).toBe(1)
    expect((await stockOf(db, a)).reserved).toBe(2)
    await expectInvariants(db)
  })
})

describe('przeliczenie zamówień on-hold przyjętych przed zmianą', () => {
  /** Zamówienie „sprzed zmiany”: przyjęte jako on-hold z bramką, bez zapisanego początku potwierdzania. */
  async function sprzedZmiany(id: string, metoda = 'payu') {
    await handleChannelOrder(db, acc, woo(id, 'on-hold', min(1), { metoda }), min(2))
    const o = await zamowienie(id)
    const f = { ...flags(o) }
    delete f['potwierdzanieOnlineOd']
    await db.order.update({ where: { id: o.id }, data: { flags: f as never } })
  }
  /** Sklep: zamówienia wg mapy (status, metoda); brak w mapie = sklep go nie zna. */
  const sklep = (m: Record<string, { status: string; metoda?: string; paid?: Date }>): CzytajZamowienieKanalu => async (_konto, externalId) => {
    const x = m[externalId]
    return x ? woo(externalId, x.status, min(5), { ...(x.metoda ? { metoda: x.metoda } : {}), ...(x.paid ? { paid: x.paid } : {}) }) : null
  }

  it('na sucho nic nie zapisuje; zapis oznacza po progu (towar od razu w sprzedaży, pytanie rano); przelew, inny status i brak w sklepie bez zmian; powtórka nic nie zmienia', async () => {
    await sprzedZmiany('501')
    await sprzedZmiany('502', 'bacs')
    await sprzedZmiany('503')
    await sprzedZmiany('504')
    const czytaj = sklep({ '501': { status: 'on-hold' }, '502': { status: 'on-hold', metoda: 'bacs' }, '503': { status: 'processing', paid: min(100) } })
    const teraz = min(24 * 60)

    const sucho = await przeliczPotwierdzanieOnlineWoo(db, czytaj, { now: teraz })
    expect(sucho).toMatchObject({ naSucho: true, kandydaci: 4, oznaczone: [], oznaczoneZwolnione: ['501'], innyStanWSklepie: ['502', '503'], brakWSklepie: ['504'], bledy: [] })
    expect(opisPotwierdzaniaOnlineWoo(sucho, teraz)).toContain('NA SUCHO')
    expect(flags(await zamowienie('501')).potwierdzanieOnlineOd).toBeUndefined()
    expect((await stockOf(db, a)).reserved).toBe(8)

    const zapis = await przeliczPotwierdzanieOnlineWoo(db, czytaj, { now: teraz, naSucho: false })
    expect(zapis).toMatchObject({ naSucho: false, oznaczoneZwolnione: ['501'], innyStanWSklepie: ['502', '503'], brakWSklepie: ['504'], bledy: [] })
    const o = await zamowienie('501')
    expect(o).toMatchObject({ status: 'NOWE', paymentState: 'UNPAID', stockReleasedAt: teraz })
    expect(flags(o)).toMatchObject({ nieudanaPlatnoscOnline: true, potwierdzanieOnlineOd: T0.toISOString() })
    // pytanie o płatność najbliższego ranka (9:00 następnego dnia po złożeniu już minęła), bez wysyłki ze skryptu
    expect(o.remindAt!.getTime()).toBeGreaterThan(teraz.getTime())
    expect(o.reminderSentAt).toBeNull()
    expect(await db.orderEvent.count({ where: { orderId: o.id, kind: 'PRZYPOMNIENIE_WYSLALBYM' } })).toBe(0)
    for (const id of ['502', '503', '504']) {
      const x = await zamowienie(id)
      expect(flags(x).nieudanaPlatnoscOnline).toBeUndefined()
      expect(x.stockReleasedAt).toBeNull()
    }
    expect((await stockOf(db, a)).reserved).toBe(6)

    const powtorka = await przeliczPotwierdzanieOnlineWoo(db, czytaj, { now: min(24 * 60 + 5), naSucho: false })
    expect(powtorka).toMatchObject({ kandydaci: 3, oznaczone: [], oznaczoneZwolnione: [], czeka: [] })
    expect(await db.orderEvent.count({ where: { orderId: o.id, kind: 'NIEUDANA_PLATNOSC_ONLINE' } })).toBe(1)
    await expectInvariants(db)
  })

  it('przed progiem: tylko początek potwierdzania, worker oznacza po progu', async () => {
    await sprzedZmiany('505')
    const w = await przeliczPotwierdzanieOnlineWoo(db, sklep({ '505': { status: 'on-hold' } }), { now: min(60), naSucho: false })
    expect(w).toMatchObject({ czeka: ['505'], oznaczone: [], oznaczoneZwolnione: [] })
    expect(flags(await zamowienie('505'))).toMatchObject({ potwierdzanieOnlineOd: T0.toISOString() })
    expect((await stockOf(db, a)).reserved).toBe(2)
    expect(await wygas(min(121))).toMatchObject({ confirmingExpired: 1 })
    expect(flags(await zamowienie('505')).nieudanaPlatnoscOnline).toBe(true)
  })

  it('konto w trybie pracy: bez zmian i bez odczytu sklepu, chyba że jawnie --takze-w-pracy', async () => {
    await sprzedZmiany('506')
    await db.channelConfig.updateMany({ where: { channel: 'WOO', channelAccountId: 'sd' }, data: { statusMode: 'PRACA' } })
    let odczytow = 0
    const czytaj: CzytajZamowienieKanalu = async (k, e) => {
      odczytow++
      return sklep({ '506': { status: 'on-hold' } })(k, e)
    }
    expect(await przeliczPotwierdzanieOnlineWoo(db, czytaj, { now: min(24 * 60), naSucho: false })).toMatchObject({ wPracy: ['506'], oznaczoneZwolnione: [] })
    expect(odczytow).toBe(0)
    expect(flags(await zamowienie('506')).nieudanaPlatnoscOnline).toBeUndefined()
    expect(await przeliczPotwierdzanieOnlineWoo(db, czytaj, { now: min(24 * 60), naSucho: false, takzeWPracy: true })).toMatchObject({ wPracy: [], oznaczoneZwolnione: ['506'], takzeWPracy: true })
  })

  it('błąd odczytu jednego zamówienia nie zatrzymuje reszty; --pomin zostawia wskazane', async () => {
    await sprzedZmiany('507')
    await sprzedZmiany('508')
    await sprzedZmiany('509')
    const czytaj: CzytajZamowienieKanalu = async (k, e) => {
      if (e === '507') throw new Error('sklep nie odpowiada')
      return sklep({ '508': { status: 'on-hold' }, '509': { status: 'on-hold' } })(k, e)
    }
    const w = await przeliczPotwierdzanieOnlineWoo(db, czytaj, { now: min(24 * 60), naSucho: false, pomin: ['509'] })
    expect(w.bledy).toEqual([{ numer: '507', blad: 'sklep nie odpowiada' }])
    expect(w).toMatchObject({ oznaczoneZwolnione: ['508'], pominieteRecznie: ['509'] })
    expect(flags(await zamowienie('509')).nieudanaPlatnoscOnline).toBeUndefined()
  })
})
