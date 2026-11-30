// Wpłata klienta a automat wygaszania nieopłaconych. Zamówienie z częściową wpłatą (z kanału albo zapisaną
// ręcznie na karcie) po terminie płatności nie znika jako „Anulowane”, tylko idzie do „Do wyjaśnienia” z kwotą wpłaty
// i tym, co zrobić (dopłata albo anulowanie ze zwrotem). Częściowa wpłata zgłoszona przez kanał po przyjęciu
// zamówienia jest zapisywana (stan PARTIAL, kwota, zdarzenie w historii). Zamówienia bez żadnej wpłaty: anulowanie po
// terminie jak dotąd. Kanał Allegro przez prawdziwą mapę adaptera (`allegroOrderFromApi`) i odczyt kanału
// (`handleChannelOrder`), Woo przez `wooOrderFromApi`. Dane fikcyjne.
import { afterAll, beforeEach, describe, expect, it } from 'vitest'
import { loadChannelAccounts, type ChannelAccountSettings } from '@/lib/adaptery/konta'
import { allegroOrderFromApi } from '@/lib/adaptery/allegro'
import { wooOrderFromApi } from '@/lib/adaptery/woo'
import { handleChannelOrder } from '@/lib/cien/odczyt-zamowien'
import { permissionsOf } from '@/lib/auth/uprawnienia'
import { daneKarty } from '@/lib/karta/dane'
import { opisZdarzenia } from '@/lib/karta/historia'
import { zapiszPlatnosc } from '@/lib/karta/platnosci'
import { getPolicy, stockReleaseAtFor, termsFor } from '@/lib/rdzen/polityka'
import { failInvoice, issueInvoice, packOrder } from '@/lib/rdzen/rozchod'
import { runTx } from '@/lib/rdzen/stan'
import { cancelOrder, clarifyOrder, cofnijPobraniePodBlokada, ingestOrder, markPaid, resolveClarification, runReservationExpiry } from '@/lib/rdzen/zamowienia'
import { checkoutForm } from './allegro-atrapa'
import { testDb, truncateAll } from './db'
import { expectInvariants, FakeWfirma, offer, order, product, seedBase, stockOf, T0 } from './rdzen-fixtures'

const db = testDb()
afterAll(async () => {
  await db.$disconnect()
})

let a: string
let allegro: ChannelAccountSettings
let woo: ChannelAccountSettings

beforeEach(async () => {
  await truncateAll(db)
  await seedBase(db)
  a = await product(db, 'A', 5)
  await offer(db, 'ALLEGRO', '10', a)
  await offer(db, 'WOO_SD', '77', a)
  const konta = await loadChannelAccounts(db)
  allegro = konta.find((x) => x.channel === 'ALLEGRO' && x.channelAccountId === 'allegro')!
  woo = konta.find((x) => x.channel === 'WOO' && x.channelAccountId === 'sd')!
})

const ENV = { EKRANY_PRACA: '1' }
const WLASCICIEL = permissionsOf({ role: 'WLASCICIEL', permissions: [], deniedPermissions: [] })
async function praca(): Promise<void> {
  await db.channelConfig.updateMany({ where: { channel: 'WOO', channelAccountId: 'sd' }, data: { statusMode: 'PRACA' } })
}
const min = (n: number) => new Date(T0.getTime() + n * 60_000)
const iso = (d: Date) => d.toISOString()
/** Termin płatności z zasad firmy (zwykły tryb) + 1 minuta. */
async function poTerminie(): Promise<Date> {
  return new Date(termsFor(T0, await getPolicy(db)).reservationDeadline.getTime() + 60_000)
}
const flags = (o: { flags: unknown }) => o.flags as Record<string, unknown>
const zdarzenia = async (orderId: string, kind: string) => db.orderEvent.findMany({ where: { orderId, kind } })

/** Formularz Allegro: 2 sztuki po 10 zł (razem 20 zł), `paid` = kwota wpłaty (brak = bez wpłaty). */
function formAllegro(id: string, updatedAt: Date, paid?: number) {
  return allegroOrderFromApi(checkoutForm({ id, updatedAt: iso(updatedAt), boughtAt: iso(T0), lines: [{ id: `${id}-l1`, offerId: '10', qty: 2, price: 10 }], paid }))
}
async function przyjmijAllegro(id: string, updatedAt: Date, paid?: number) {
  await handleChannelOrder(db, allegro, formAllegro(id, updatedAt, paid), updatedAt)
  return db.order.findFirstOrThrow({ where: { channel: 'ALLEGRO', externalId: id } })
}

describe('punkt 1: częściowa wpłata a termin płatności', () => {
  it('PARTIAL z kanału po terminie: „Do wyjaśnienia” z kwotą wpłaty, towar dalej zarezerwowany, bez anulowania; drugi przebieg nic nie zmienia', async () => {
    const o = await przyjmijAllegro('ALG-A422-1', min(1), 8)
    expect(o.paymentState).toBe('PARTIAL')
    expect(flags(o).wplataKanalu).toBe('8.00')
    const now = await poTerminie()
    const st = await runReservationExpiry(db, { now })
    expect(st.released).toBe(0)
    expect(st.toClarify).toBe(1)
    const po = await db.order.findUniqueOrThrow({ where: { id: o.id } })
    expect(po.status).toBe('DO_WYJASNIENIA')
    expect(po.statusBeforeClarify).toBe('NOWE')
    expect(po.cancelReason).toBeNull()
    expect(po.paymentState).toBe('PARTIAL')
    const powod = String(flags(po).doWyjasnienia)
    expect(powod).toContain('niedopłata po terminie')
    expect(powod).toContain('8,00 zł z 20,00 zł')
    expect(powod).toContain('dopłata albo anulowanie i zwrot')
    expect(await db.reservation.count({ where: { orderId: o.id, state: 'ACTIVE' } })).toBe(1)
    expect((await stockOf(db, a)).reserved).toBe(2)
    expect(await zdarzenia(o.id, 'NIEDOPLATA_PO_TERMINIE')).toHaveLength(1)
    // drugi przebieg (worker co 5 min) i przebieg po wyjaśnieniu: bez anulowania i bez drugiego zdarzenia
    await runReservationExpiry(db, { now: new Date(now.getTime() + 5 * 60_000) })
    await resolveClarification(db, o.id, { actorId: 'user:test' })
    await runReservationExpiry(db, { now: new Date(now.getTime() + 10 * 60_000) })
    const potem = await db.order.findUniqueOrThrow({ where: { id: o.id } })
    expect(potem.status).not.toBe('ANULOWANE')
    expect(await zdarzenia(o.id, 'NIEDOPLATA_PO_TERMINIE')).toHaveLength(1)
    await expectInvariants(db)
  })

  it('UNPAID z wpłatą zapisaną ręcznie na karcie (dopłata): po terminie „Do wyjaśnienia” z kwotą z karty, nie anulowanie', async () => {
    const r = await ingestOrder(db, order([{ offerExternalId: '77', qty: 1 }], { paymentState: 'UNPAID', totalGross: 50 }))
    await db.orderPayment.create({ data: { orderId: r.orderId!, kind: 'DOPLATA', amount: '30.00', method: 'przelew', paidAt: min(30), actorId: 'user:test' } })
    await runReservationExpiry(db, { now: await poTerminie() })
    const po = await db.order.findUniqueOrThrow({ where: { id: r.orderId! } })
    expect(po.status).toBe('DO_WYJASNIENIA')
    expect(String(flags(po).doWyjasnienia)).toContain('30,00 zł z 50,00 zł')
    // wpis z karty bez zmian
    expect(await db.orderPayment.count({ where: { orderId: r.orderId! } })).toBe(1)
  })

  it('UNPAID bez żadnej wpłaty: po terminie anulowane jak dotąd (EXPIRED_UNPAID), towar wraca', async () => {
    const o = await przyjmijAllegro('ALG-A422-2', min(1))
    expect(o.paymentState).toBe('UNPAID')
    const st = await runReservationExpiry(db, { now: await poTerminie() })
    expect(st.released).toBe(1)
    const po = await db.order.findUniqueOrThrow({ where: { id: o.id } })
    expect(po.status).toBe('ANULOWANE')
    expect(po.cancelReason).toBe('EXPIRED_UNPAID')
    expect((await stockOf(db, a)).reserved).toBe(0)
    await expectInvariants(db)
  })

  it('wpłata zwrócona w całości na karcie (dopłata 30, zwrot 30) liczy się jak brak wpłaty: anulowanie po terminie', async () => {
    const r = await ingestOrder(db, order([{ offerExternalId: '77', qty: 1 }], { paymentState: 'UNPAID', totalGross: 50 }))
    await db.orderPayment.create({ data: { orderId: r.orderId!, kind: 'DOPLATA', amount: '30.00', method: 'przelew', paidAt: min(30), actorId: 'user:test' } })
    await db.orderPayment.create({ data: { orderId: r.orderId!, kind: 'ZWROT', amount: '30.00', method: 'przelew', paidAt: min(40), actorId: 'user:test' } })
    await runReservationExpiry(db, { now: await poTerminie() })
    expect((await db.order.findUniqueOrThrow({ where: { id: r.orderId! } })).status).toBe('ANULOWANE')
  })
})

describe('punkt 2: częściowa wpłata zgłoszona przez kanał po przyjęciu', () => {
  it('UNPAID → PARTIAL z Allegro: zapis stanu, kwoty i zdarzenia; po terminie „Do wyjaśnienia”, nie anulowanie', async () => {
    const o = await przyjmijAllegro('ALG-A422-3', min(1))
    expect(o.paymentState).toBe('UNPAID')
    await handleChannelOrder(db, allegro, formAllegro('ALG-A422-3', min(20), 5), min(20))
    const po = await db.order.findUniqueOrThrow({ where: { id: o.id } })
    expect(po.paymentState).toBe('PARTIAL')
    expect(flags(po).niedoplata).toBe(true)
    expect(flags(po).wplataKanalu).toBe('5.00')
    const ev = await zdarzenia(o.id, 'WPLATA_CZESCIOWA')
    expect(ev).toHaveLength(1)
    expect(ev[0]!.data).toMatchObject({ kwota: '5.00', zamowienie: '20.00' })
    // ten sam odczyt jeszcze raz: bez drugiego zdarzenia
    await handleChannelOrder(db, allegro, formAllegro('ALG-A422-3', min(21), 5), min(21))
    expect(await zdarzenia(o.id, 'WPLATA_CZESCIOWA')).toHaveLength(1)
    // kolejna wpłata w kanale (dalej niepełna): nowa kwota i zdarzenie
    await handleChannelOrder(db, allegro, formAllegro('ALG-A422-3', min(22), 12), min(22))
    expect(flags(await db.order.findUniqueOrThrow({ where: { id: o.id } })).wplataKanalu).toBe('12.00')
    expect(await zdarzenia(o.id, 'WPLATA_CZESCIOWA')).toHaveLength(2)
    await runReservationExpiry(db, { now: await poTerminie() })
    const potem = await db.order.findUniqueOrThrow({ where: { id: o.id } })
    expect(potem.status).toBe('DO_WYJASNIENIA')
    expect(String(flags(potem).doWyjasnienia)).toContain('12,00 zł z 20,00 zł')
    await expectInvariants(db)
  })

  it('opłacone (oznaczone ręcznie) nie wraca do PARTIAL po odczycie kanału z częściową wpłatą', async () => {
    const o = await przyjmijAllegro('ALG-A422-4', min(1))
    await markPaid(db, o.id, 'PAID', { actorId: 'user:test', now: min(5) })
    await handleChannelOrder(db, allegro, formAllegro('ALG-A422-4', min(20), 5), min(20))
    const po = await db.order.findUniqueOrThrow({ where: { id: o.id } })
    expect(po.paymentState).toBe('PAID')
    expect(await zdarzenia(o.id, 'WPLATA_CZESCIOWA')).toHaveLength(0)
  })

  it('częściowa wpłata do zamówienia anulowanego automatem: alert „płatność po anulowaniu” (zwrot), anulowane zostaje', async () => {
    const o = await przyjmijAllegro('ALG-A422-5', min(1))
    await runReservationExpiry(db, { now: await poTerminie() })
    expect((await db.order.findUniqueOrThrow({ where: { id: o.id } })).status).toBe('ANULOWANE')
    const pozniej = new Date((await poTerminie()).getTime() + 3_600_000)
    await handleChannelOrder(db, allegro, formAllegro('ALG-A422-5', pozniej, 5), pozniej)
    const po = await db.order.findUniqueOrThrow({ where: { id: o.id } })
    expect(po.status).toBe('ANULOWANE')
    expect(po.paymentState).toBe('PARTIAL')
    const al = await db.alert.findMany({ where: { kind: 'PLATNOSC_PO_ANULOWANIU', ref: o.id, closedAt: null } })
    expect(al).toHaveLength(1)
    expect(al[0]!.message).toContain('5,00 zł')
  })
})

describe('punkt 3: przelew tradycyjny (stan obecny, ochrona w osobnym zadaniu)', () => {
  it('Woo bacs bez zapisanej wpłaty: ten sam termin co płatność online i anulowanie po terminie bez ostrzeżenia dla zespołu', async () => {
    const wo = wooOrderFromApi({
      id: 4221,
      status: 'on-hold',
      currency: 'PLN',
      date_created_gmt: T0.toISOString().slice(0, 19),
      date_modified_gmt: min(1).toISOString().slice(0, 19),
      date_paid_gmt: null,
      total: '24.60',
      payment_method: 'bacs',
      payment_method_title: 'Przelew tradycyjny',
      shipping_lines: [{ method_title: 'Paczkomaty InPost' }],
      line_items: [{ id: 1, product_id: 77, variation_id: 0, quantity: 2, total: '20.00', total_tax: '4.60', meta_data: [] }],
    })
    expect(wo.paymentOffline).toBe(true)
    await handleChannelOrder(db, woo, wo, min(1))
    const o = await db.order.findFirstOrThrow({ where: { channel: 'WOO', externalId: '4221' } })
    expect(o.reservationDeadline?.getTime()).toBe(termsFor(T0, await getPolicy(db)).reservationDeadline.getTime())
    await runReservationExpiry(db, { now: await poTerminie() })
    expect((await db.order.findUniqueOrThrow({ where: { id: o.id } })).status).toBe('ANULOWANE')
    expect(await db.alert.count({ where: { ref: o.id } })).toBe(0)
  })
})

// ── Po przeglądzie: wyjście z „Do wyjaśnienia”, rezerwacja, nowy termin, alerty o zwrocie, karta ──────────────────────

const powody = (o: { flags: unknown }) => (flags(o).powodyWyjasnienia as string[] | undefined) ?? []
const otwarte = (ref: string, kind: string) => db.alert.findMany({ where: { ref, kind, closedAt: null } })

describe('pełna wpłata po niedopłacie po terminie', () => {
  it('pełna wpłata w sklepie: powód niedopłaty schodzi, zamówienie samo wychodzi z „Do wyjaśnienia” do realizacji', async () => {
    const o = await przyjmijAllegro('ALG-A422-10', min(1), 8)
    const now = await poTerminie()
    await runReservationExpiry(db, { now })
    expect((await db.order.findUniqueOrThrow({ where: { id: o.id } })).status).toBe('DO_WYJASNIENIA')
    await handleChannelOrder(db, allegro, formAllegro('ALG-A422-10', new Date(now.getTime() + 60_000), 20), new Date(now.getTime() + 60_000))
    const po = await db.order.findUniqueOrThrow({ where: { id: o.id } })
    expect(po.status).toBe('DO_REALIZACJI')
    expect(po.paymentState).toBe('PAID')
    expect(po.statusBeforeClarify).toBeNull()
    expect(flags(po).doWyjasnienia ?? null).toBeNull()
    expect(flags(po).niedoplataPoTerminie).toBeUndefined()
    const wyj = await zdarzenia(o.id, 'WYJASNIONE')
    expect(wyj).toHaveLength(1)
    expect(wyj[0]!.actorId).toMatch(/^system:/)
    expect(await db.reservation.count({ where: { orderId: o.id, state: 'ACTIVE' } })).toBe(1)
    await expectInvariants(db)
  })

  it('„Oznacz jako opłacone” przy innym powodzie wyjaśnienia: niedopłata schodzi, inny powód zostaje, etap po wyjaśnieniu = do realizacji', async () => {
    const r = await ingestOrder(db, order([{ offerExternalId: '77', qty: 1 }], { paymentState: 'UNPAID', totalGross: 50 }))
    await db.orderPayment.create({ data: { orderId: r.orderId!, kind: 'DOPLATA', amount: '30.00', method: 'przelew', paidAt: min(30), actorId: 'user:test' } })
    const now = await poTerminie()
    await runReservationExpiry(db, { now })
    await clarifyOrder(db, r.orderId!, 'inny powód testowy', { allowed: ['DO_WYJASNIENIA'], actorId: 'user:test', now })
    expect(await markPaid(db, r.orderId!, 'PAID', { actorId: 'user:test', now })).toBe('DO_WYJASNIENIA')
    const po = await db.order.findUniqueOrThrow({ where: { id: r.orderId! } })
    expect(powody(po)).toEqual(['inny powód testowy'])
    expect(po.statusBeforeClarify).toBe('DO_REALIZACJI')
    expect(await zdarzenia(r.orderId!, 'WYJASNIONE')).toHaveLength(0)
  })
})

describe('towar zwolniony po nieudanej płatności online, potem częściowa wpłata', () => {
  async function zwolnione() {
    const inc = order([{ offerExternalId: '77', qty: 2 }], { paymentState: 'UNPAID', totalGross: 20, paymentFailedOnline: true })
    const r = await ingestOrder(db, inc, { now: T0 })
    const policy = await getPolicy(db)
    await runReservationExpiry(db, { now: new Date(stockReleaseAtFor(T0, policy).getTime() + 60_000) })
    const o = await db.order.findUniqueOrThrow({ where: { id: r.orderId! } })
    expect(o.stockReleasedAt).not.toBeNull()
    expect(await db.reservation.count({ where: { orderId: o.id, state: 'ACTIVE' } })).toBe(0)
    return { inc, id: o.id, at: new Date(stockReleaseAtFor(T0, policy).getTime() + 120_000) }
  }

  it('częściowa wpłata przywraca rezerwację (jak pełna) i zdejmuje zwolnienie', async () => {
    const { inc, id, at } = await zwolnione()
    await ingestOrder(db, { ...inc, externalRevision: '2', paymentState: 'PARTIAL', paidAmount: 5 }, { now: at })
    const po = await db.order.findUniqueOrThrow({ where: { id } })
    expect(po.paymentState).toBe('PARTIAL')
    expect(po.stockReleasedAt).toBeNull()
    expect(po.stockReleaseAt).toBeNull()
    expect(await db.reservation.count({ where: { orderId: id, state: 'ACTIVE' } })).toBe(1)
    expect((await stockOf(db, a)).reserved).toBe(2)
    expect(await zdarzenia(id, 'TOWAR_ZAREZERWOWANY_PONOWNIE')).toHaveLength(1)
    await expectInvariants(db)
  })

  it('towaru już nie ma: braki zwykłą drogą, a powód po terminie mówi o braku (bez obietnicy rezerwacji)', async () => {
    const { inc, id, at } = await zwolnione()
    // ktoś inny kupił cały towar w międzyczasie
    await ingestOrder(db, order([{ offerExternalId: '77', qty: 5 }]), { now: at })
    await ingestOrder(db, { ...inc, externalRevision: '2', paymentState: 'PARTIAL', paidAmount: 5 }, { now: new Date(at.getTime() + 60_000) })
    const po = await db.order.findUniqueOrThrow({ where: { id } })
    expect(flags(po).brakuje).toBe(true)
    await runReservationExpiry(db, { now: await poTerminie() })
    const potem = await db.order.findUniqueOrThrow({ where: { id } })
    expect(potem.status).toBe('DO_WYJASNIENIA')
    expect(String(flags(potem).doWyjasnienia)).toContain('brak części towaru')
    await expectInvariants(db)
  })
})

describe('niedopłata po terminie: termin zdjęty, nowy termin po „Wyjaśnione”', () => {
  it('po przeniesieniu bez terminu; „Wyjaśnione” bez dopłaty daje nowy termin, po nim zamówienie wraca do obsługi', async () => {
    const o = await przyjmijAllegro('ALG-A422-11', min(1), 8)
    const now = await poTerminie()
    await runReservationExpiry(db, { now })
    const przen = await db.order.findUniqueOrThrow({ where: { id: o.id } })
    expect(przen.reservationDeadline).toBeNull()
    expect(przen.remindAt).toBeNull()
    expect(typeof flags(przen).niedoplataPoTerminie).toBe('string')
    await resolveClarification(db, o.id, { actorId: 'user:test', now })
    const wyj = await db.order.findUniqueOrThrow({ where: { id: o.id } })
    expect(wyj.status).toBe('NOWE')
    expect(wyj.reservationDeadline?.getTime()).toBe(termsFor(now, await getPolicy(db)).reservationDeadline.getTime())
    expect(flags(wyj).niedoplataPoTerminie).toBeUndefined()
    // przed nowym terminem nic się nie dzieje
    await runReservationExpiry(db, { now: new Date(now.getTime() + 60_000) })
    expect((await db.order.findUniqueOrThrow({ where: { id: o.id } })).status).toBe('NOWE')
    // po nowym terminie znów do obsługi (drugie zdarzenie), nadal bez anulowania
    await runReservationExpiry(db, { now: new Date(wyj.reservationDeadline!.getTime() + 60_000) })
    const drugi = await db.order.findUniqueOrThrow({ where: { id: o.id } })
    expect(drugi.status).toBe('DO_WYJASNIENIA')
    expect(await zdarzenia(o.id, 'NIEDOPLATA_PO_TERMINIE')).toHaveLength(2)
    expect(powody(drugi).filter((p) => p.startsWith('niedopłata po terminie'))).toHaveLength(1)
    await expectInvariants(db)
  })

  it('cofnięcie pobrania (nowy termin) zdejmuje znacznik niedopłaty po terminie', async () => {
    const r = await ingestOrder(db, order([{ offerExternalId: '77', qty: 1 }], { paymentState: 'COD', totalGross: 50 }))
    await db.order.update({ where: { id: r.orderId! }, data: { flags: { niedoplataPoTerminie: T0.toISOString() } } })
    await runTx(db, async (tx) => {
      const o = await tx.order.findUniqueOrThrow({ where: { id: r.orderId! } })
      await cofnijPobraniePodBlokada(tx, o, { now: min(10) })
    })
    const po = await db.order.findUniqueOrThrow({ where: { id: r.orderId! } })
    expect(po.paymentState).toBe('UNPAID')
    expect(flags(po).niedoplataPoTerminie).toBeUndefined()
  })
})

describe('wpłata do anulowanego i alerty o zwrocie', () => {
  async function anulowaneAutomatem(id: string) {
    const o = await przyjmijAllegro(id, min(1))
    await runReservationExpiry(db, { now: await poTerminie() })
    return o
  }
  const pozniej = async (h: number) => new Date((await poTerminie()).getTime() + h * 3_600_000)

  it('częściowa wpłata do anulowanego, potem dopłata do pełnej: zamówienie wraca do realizacji, alert zamknięty, powód zdjęty', async () => {
    const o = await anulowaneAutomatem('ALG-A422-12')
    await handleChannelOrder(db, allegro, formAllegro('ALG-A422-12', await pozniej(1), 5), await pozniej(1))
    expect(await otwarte(o.id, 'PLATNOSC_PO_ANULOWANIU')).toHaveLength(1)
    await handleChannelOrder(db, allegro, formAllegro('ALG-A422-12', await pozniej(2), 20), await pozniej(2))
    const po = await db.order.findUniqueOrThrow({ where: { id: o.id } })
    expect(po.status).toBe('DO_REALIZACJI')
    expect(po.paymentState).toBe('PAID')
    expect(await otwarte(o.id, 'PLATNOSC_PO_ANULOWANIU')).toHaveLength(0)
    expect(powody(po)).not.toContain('płatność po anulowaniu')
    expect(flags(po).doWyjasnienia ?? null).toBeNull()
    await expectInvariants(db)
  })

  it('ten sam odczyt dwa razy: jeden alert i jedno zdarzenie; nowa kwota po zamknięciu alertu daje nowy alert z tą kwotą', async () => {
    const o = await anulowaneAutomatem('ALG-A422-13')
    await handleChannelOrder(db, allegro, formAllegro('ALG-A422-13', await pozniej(1), 5), await pozniej(1))
    await handleChannelOrder(db, allegro, formAllegro('ALG-A422-13', await pozniej(2), 5), await pozniej(2))
    expect(await otwarte(o.id, 'PLATNOSC_PO_ANULOWANIU')).toHaveLength(1)
    expect(await zdarzenia(o.id, 'PLATNOSC_PO_ANULOWANIU')).toHaveLength(1)
    await db.alert.updateMany({ where: { ref: o.id }, data: { closedAt: await pozniej(3) } }) // obsługa zamknęła alert
    await handleChannelOrder(db, allegro, formAllegro('ALG-A422-13', await pozniej(4), 7), await pozniej(4))
    const al = await otwarte(o.id, 'PLATNOSC_PO_ANULOWANIU')
    expect(al).toHaveLength(1)
    expect(al[0]!.message).toContain('7,00 zł')
    expect(await zdarzenia(o.id, 'PLATNOSC_PO_ANULOWANIU')).toHaveLength(2)
  })

  it('ręczne anulowanie zamówienia z wpłatą na karcie: alert „zwrot wpłaty” z kwotą, zdarzenie z kwotą; zwrot na karcie zamyka alert', async () => {
    await praca()
    const r = await ingestOrder(db, order([{ offerExternalId: '77', qty: 1 }], { paymentState: 'UNPAID', totalGross: 50 }))
    const id = r.orderId!
    await db.orderPayment.create({ data: { orderId: id, kind: 'DOPLATA', amount: '30.00', method: 'przelew', paidAt: min(30), actorId: 'user:test' } })
    await cancelOrder(db, id, { actorId: 'user:test', now: min(40) })
    const al = await otwarte(id, 'ZWROT_WPLATY')
    expect(al).toHaveLength(1)
    expect(al[0]!.message).toContain('30,00 zł')
    const an = await zdarzenia(id, 'ANULOWANE')
    expect(an[0]!.data).toMatchObject({ wplataDoZwrotu: '30.00' })
    expect(opisZdarzenia('ANULOWANE', an[0]!.data)).toContain('wpłata klienta 30,00 zł do zwrotu')
    const z = { orderId: id, userId: 'u-test', uprawnienia: WLASCICIEL, metoda: 'przelew' }
    expect((await zapiszPlatnosc(db, { ...z, rodzaj: 'ZWROT', kwota: '31' }, ENV)).blad).toMatch(/większa niż wpłata/)
    expect(await zapiszPlatnosc(db, { ...z, rodzaj: 'ZWROT', kwota: '10' }, ENV)).toMatchObject({ blad: null, zmiana: true })
    expect(await otwarte(id, 'ZWROT_WPLATY')).toHaveLength(1) // część zwrócona
    expect(await zapiszPlatnosc(db, { ...z, rodzaj: 'ZWROT', kwota: '20' }, ENV)).toMatchObject({ blad: null, zmiana: true })
    expect(await otwarte(id, 'ZWROT_WPLATY')).toHaveLength(0)
    expect(await zdarzenia(id, 'ZWROT_WPLATY')).toHaveLength(2)
  })

  it('anulowanie w sklepie zamówienia z częściową wpłatą: alert „zwrot wpłaty” z kwotą ze sklepu', async () => {
    const o = await przyjmijAllegro('ALG-A422-14', min(1), 8)
    const form = checkoutForm({ id: 'ALG-A422-14', updatedAt: iso(min(30)), boughtAt: iso(T0), lines: [{ id: 'ALG-A422-14-l1', offerId: '10', qty: 2, price: 10 }], paid: 8, status: 'CANCELLED' })
    await handleChannelOrder(db, allegro, allegroOrderFromApi(form), min(30))
    const po = await db.order.findUniqueOrThrow({ where: { id: o.id } })
    expect(po.status).toBe('ANULOWANE')
    const al = await otwarte(o.id, 'ZWROT_WPLATY')
    expect(al).toHaveLength(1)
    expect(al[0]!.message).toContain('8,00 zł')
  })

  it('anulowanie bez wpłaty: bez alertu o zwrocie', async () => {
    const r = await ingestOrder(db, order([{ offerExternalId: '77', qty: 1 }], { paymentState: 'UNPAID', totalGross: 50 }))
    await cancelOrder(db, r.orderId!, { now: min(40) })
    expect(await db.alert.count({ where: { ref: r.orderId!, kind: { in: ['ZWROT_WPLATY', 'PLATNOSC_PO_ANULOWANIU'] } } })).toBe(0)
  })
})

describe('karta: rozliczenie z wpłatą ze sklepu', () => {
  it('„zapłacono X z Y” z kwotą ze sklepu, zgodnie z powodem; zwrot wpłaty przy nieopłaconym dozwolony do kwoty wpłaty', async () => {
    const o = await przyjmijAllegro('ALG-A422-15', min(1), 8)
    const d = await daneKarty(db, o.id, { userId: 'u-test', uprawnienia: WLASCICIEL }, { env: ENV })
    expect(d!.platnosc).toMatchObject({ zamowienieGr: 2000, zaplaconoGr: 800, roznicaGr: 1200, zwrotMaxGr: 800, zwrotWplaty: true })
  })
})

describe('kanał bez kwoty, waluta obca, odłożone anulowanie', () => {
  it('PARTIAL bez kwoty ze sklepu: powód „część kwoty (kwota w sklepie)”, jedno zdarzenie', async () => {
    const r = await ingestOrder(db, order([{ offerExternalId: '77', qty: 1 }], { paymentState: 'PARTIAL', totalGross: 50 }))
    const now = await poTerminie()
    await runReservationExpiry(db, { now })
    await runReservationExpiry(db, { now: new Date(now.getTime() + 5 * 60_000) })
    const po = await db.order.findUniqueOrThrow({ where: { id: r.orderId! } })
    expect(String(flags(po).doWyjasnienia)).toContain('klient wpłacił część kwoty (kwota w sklepie) z 50,00 zł')
    expect(String(flags(po).doWyjasnienia)).not.toContain('; ')
    expect(await zdarzenia(r.orderId!, 'NIEDOPLATA_PO_TERMINIE')).toHaveLength(1)
  })

  it('zamówienie w obcej walucie: powód i historia w walucie zamówienia', async () => {
    const o = await przyjmijAllegro('ALG-A422-16', min(1), 8)
    await db.channelOrderSnapshot.updateMany({ where: { channel: 'ALLEGRO', externalId: 'ALG-A422-16' }, data: { currency: 'CZK' } })
    await db.order.update({ where: { id: o.id }, data: { currency: 'CZK' } })
    await runReservationExpiry(db, { now: await poTerminie() })
    const po = await db.order.findUniqueOrThrow({ where: { id: o.id } })
    expect(String(flags(po).doWyjasnienia)).toContain('8,00 CZK z 20,00 CZK')
    const ev = await zdarzenia(o.id, 'NIEDOPLATA_PO_TERMINIE')
    expect(opisZdarzenia('NIEDOPLATA_PO_TERMINIE', ev[0]!.data)).toContain('wpłata 8,00 CZK z 20,00 CZK')
  })

  it('opisy zdarzeń w historii: częściowa wpłata ze sklepu i bez kwoty', async () => {
    const o = await przyjmijAllegro('ALG-A422-17', min(1))
    await handleChannelOrder(db, allegro, formAllegro('ALG-A422-17', min(20), 5), min(20))
    const ev = await zdarzenia(o.id, 'WPLATA_CZESCIOWA')
    expect(opisZdarzenia('WPLATA_CZESCIOWA', ev[0]!.data)).toBe('Częściowa wpłata w sklepie: wpłata 5,00 zł z 20,00 zł')
    expect(opisZdarzenia('WPLATA_CZESCIOWA', { kwota: null, zamowienie: '20.00' })).toBe('Częściowa wpłata w sklepie: wpłata bez kwoty w sklepie z 20,00 zł')
  })

  it('odłożone anulowanie po terminie (faktura w drodze), a klient coś wpłacił: nieudana faktura nie anuluje', async () => {
    const r = await ingestOrder(db, order([{ offerExternalId: '77', qty: 1 }], { paymentState: 'PAID', totalGross: 50 }), { now: T0 })
    const id = r.orderId!
    await packOrder(db, id, { now: T0 })
    const wf = new FakeWfirma()
    wf.next = ['TIMEOUT_NO_CREATE']
    expect(await issueInvoice(db, id, wf, { now: min(1) })).toBe('TIMEOUT')
    // stan jak po odłożonym anulowaniu nieopłaconego: płatność nieopłacona, wpłata na karcie, anulowanie czeka na fakturę
    await db.order.update({ where: { id }, data: { paymentState: 'UNPAID', pendingAction: 'CANCEL:EXPIRED_UNPAID' } })
    await db.orderPayment.create({ data: { orderId: id, kind: 'DOPLATA', amount: '20.00', method: 'przelew', paidAt: min(2), actorId: 'user:test' } })
    const at = await db.invoiceAttempt.findFirstOrThrow({ where: { orderId: id } })
    await failInvoice(db, at.id, 'odrzucona', { now: min(3) })
    const po = await db.order.findUniqueOrThrow({ where: { id } })
    expect(po.status).not.toBe('ANULOWANE')
    expect(po.pendingAction).toBeNull()
    expect(await zdarzenia(id, 'ANULOWANIE_ODLOZONE_ZDJETE')).toHaveLength(1)
  })
})
