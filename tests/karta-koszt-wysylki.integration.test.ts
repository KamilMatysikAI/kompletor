// Koszt dostawy zmieniany z karty zamówienia (sekcja „Pozycje”, ten sam zapis co ceny i ilości): kwota zamówienia
// o różnicę, rozliczenie płatności, historia i dziennik zmian, blokady jak przy edycji pozycji (dokument sprzedaży,
// uprawnienie do cen, cudza zmiana w międzyczasie), dokument sprzedaży bez pozycji wysyłki przy koszcie 0 i zamówienie
// z kanału, którego kolejny odczyt nie nadpisuje kosztu z karty. Dane fikcyjne, bez połączeń zewnętrznych.
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { createElement as h, type ReactElement } from 'react'
import { permissionsOf } from '@/lib/auth/uprawnienia'
import { daneKarty } from '@/lib/karta/dane'
import { zlozPozycjeDokumentu, pozycjeZamowienia, kosztWysylkiZamowienia } from '@/lib/dokumenty/pozycje'
import { historiaZamowienia } from '@/lib/karta/historia'
import { rozliczenie } from '@/lib/karta/platnosci'
import { zapiszPozycje } from '@/lib/karta/zapis-pozycji'
import { AUDIT_KOSZT_WYSYLKI, changeShippingCost, KOMUNIKAT_DOKUMENT_POZYCJE, KOMUNIKAT_KONFLIKT_POZYCJI } from '@/lib/rdzen/edycja'
import { flagsOf } from '@/lib/rdzen/rezerwacja'
import { ingestOrder } from '@/lib/rdzen/zamowienia'
import { testDb, truncateAll } from './db'
import { expectInvariants, order, product, seedBase, T0 } from './rdzen-fixtures'

vi.mock('server-only', () => ({}))
vi.mock('next/headers', () => ({ cookies: async () => ({ get: () => undefined, set: () => undefined }), headers: async () => new Headers() }))
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }))
vi.mock('@/lib/panel/kontekst', () => ({
  requireSession: async () => {
    throw new Error('sesja nie powinna być potrzebna w teście renderu pozycji')
  },
  requirePermission: async () => {
    throw new Error('akcja nie powinna się wykonać w teście renderu')
  },
}))

const db = testDb()
afterAll(async () => {
  await db.$disconnect()
})

const ENV = { EKRANY_PRACA: '1' }
const WLASCICIEL = permissionsOf({ role: 'WLASCICIEL', permissions: [], deniedPermissions: [] })
const BEZ_CEN = permissionsOf({ role: 'BIURO', permissions: ['zamowienia.edycja_pozycji'], deniedPermissions: ['zamowienia.ceny_pozycji'] })

async function praca(): Promise<void> {
  await db.channelConfig.updateMany({ data: { statusMode: 'PRACA' } })
}

const zamowienie = (id: string) => db.order.findUniqueOrThrow({ where: { id } })
const koszt = (k: string, bylo: string) => ({ koszt: k, bylo })
const zapisz = (orderId: string, k: { koszt: string; bylo: string }, uprawnienia = WLASCICIEL) => zapiszPozycje(db, { orderId, userId: 'u-test', uprawnienia, zmiany: [], koszt: k }, ENV)

async function dokument(orderId: string) {
  const o = await db.order.findUniqueOrThrow({ where: { id: orderId }, include: { lines: true } })
  const products = new Map((await db.product.findMany({ include: { bundleComponents: true } })).map((p) => [p.id, p]))
  return zlozPozycjeDokumentu({ totalGross: Number(o.totalGross), pozycje: pozycjeZamowienia(o, products, new Map()), wysylka: { nazwa: 'Wysyłka', stawkaVat: '23' }, kosztWysylki: kosztWysylkiZamowienia(o), towarBezPowiazania: true })
}

beforeEach(async () => {
  await truncateAll(db)
  await seedBase(db)
  await praca()
})

describe('koszt dostawy z karty: zamówienie ręczne', () => {
  it('obniżenie do 0: kwota zamówienia o różnicę, wpłata 201,62 rozliczona, historia i dziennik z kwotami i osobą', async () => {
    const a = await product(db, 'TEST-KUBEK', 10)
    const id = (await ingestOrder(db, order([{ productId: a, qty: 2, unitPriceGross: 100.81 }], { channel: 'RECZNE', paymentState: 'UNPAID', totalGross: 226.22, shippingCostGross: 24.6 }), { now: T0 })).orderId!
    await db.orderPayment.create({ data: { orderId: id, kind: 'DOPLATA', amount: '201.62', method: 'przelew', paidAt: T0, actorId: 'user:u-test' } })
    const wpisy = () => db.orderPayment.findMany({ where: { orderId: id }, select: { kind: true, amount: true } })
    expect(rozliczenie(await zamowienie(id), await wpisy())).toMatchObject({ roznicaGr: 2460 })

    const w = await zapisz(id, koszt('0', '24,60'))
    expect(w).toMatchObject({ blad: null, zmiana: true, zapisane: 1 })
    const o = await zamowienie(id)
    expect(o.shippingCostGross?.toString()).toBe('0')
    expect(o.totalGross.toString()).toBe('201.62')
    expect(flagsOf(o)).toMatchObject({ edytowaneLokalnie: true })
    expect(flagsOf(o).kwotaZaplacona).toBeUndefined() // nieopłacone: podstawą są wpisy, nie kwota sprzed edycji
    expect(rozliczenie(o, await wpisy())).toMatchObject({ zaplaconoGr: 20162, roznicaGr: 0 })

    const ev = await db.orderEvent.findFirstOrThrow({ where: { orderId: id, kind: 'ZMIANA_KOSZTU_WYSYLKI' } })
    expect(ev.actorId).toBe('user:u-test')
    expect(ev.data).toMatchObject({ kosztZ: '24.60', kosztNa: '0.00', sumaZ: '226.22', sumaNa: '201.62' })
    const audyt = await db.auditLog.findFirstOrThrow({ where: { entity: AUDIT_KOSZT_WYSYLKI, entityId: id } })
    expect(audyt.before).toMatchObject({ koszt: '24.60', suma: '226.22' })
    expect(audyt.after).toMatchObject({ koszt: '0.00', suma: '201.62', zamowienie: id })
    const h = await historiaZamowienia(db, id, {})
    expect(h.map((x) => x.opis).join('\n')).toMatch(/Zmiana kosztu dostawy w Kompletorze: 24,60 → 0,00 zł \(kwota zamówienia 226,22 → 201,62 zł\)/)

    // ten sam koszt drugi raz: bez zmian
    expect(await zapisz(id, koszt('0', '0,00'))).toMatchObject({ blad: null, zmiana: false, info: 'pozycje.brak' })
    await expectInvariants(db)
  })

  it('podwyższenie przy opłaconym: kwota sprzed pierwszej edycji zapamiętana, karta pokaże „Do dopłaty”', async () => {
    const a = await product(db, 'TEST-KUBEK', 10)
    const id = (await ingestOrder(db, order([{ productId: a, qty: 1, unitPriceGross: 50 }], { channel: 'RECZNE', paymentState: 'PAID', totalGross: 62, shippingCostGross: 12 }), { now: T0 })).orderId!
    expect(await zapisz(id, koszt('19,99', '12,00'))).toMatchObject({ blad: null, zmiana: true })
    const o = await zamowienie(id)
    expect(o.totalGross.toString()).toBe('69.99')
    expect(flagsOf(o)).toMatchObject({ kwotaZaplacona: '62.00' })
    expect(rozliczenie(o, [])).toMatchObject({ roznicaGr: 799 })
  })

  it('koszt nieustawiony przy zakładaniu (null): wpisany koszt dolicza się do kwoty', async () => {
    const a = await product(db, 'TEST-KUBEK', 10)
    const id = (await ingestOrder(db, order([{ productId: a, qty: 1, unitPriceGross: 50 }], { channel: 'RECZNE', paymentState: 'UNPAID', totalGross: 50, shippingCostGross: null }), { now: T0 })).orderId!
    expect(await zapisz(id, koszt('15', ''))).toMatchObject({ blad: null, zmiana: true })
    const o = await zamowienie(id)
    expect(o.shippingCostGross?.toString()).toBe('15')
    expect(o.totalGross.toString()).toBe('65')
  })

  it('dokument sprzedaży: przy koszcie 24,60 pozycja wysyłki, po zmianie na 0 bez niej, kwota dokumentu = kwota zamówienia', async () => {
    const a = await product(db, 'TEST-KUBEK', 10)
    const id = (await ingestOrder(db, order([{ productId: a, qty: 2, unitPriceGross: 100.81, vatRate: '23' }], { channel: 'RECZNE', paymentState: 'UNPAID', totalGross: 226.22, shippingCostGross: 24.6 }), { now: T0 })).orderId!
    const przed = await dokument(id)
    expect(przed.linie.filter((l) => l.wysylka).map((l) => l.bruttoGr)).toEqual([2460])
    await zapisz(id, koszt('0', '24,60'))
    const po = await dokument(id)
    expect(po.linie.some((l) => l.wysylka)).toBe(false)
    expect(po.problemy).toEqual([])
    expect(po.linie.reduce((s, l) => s + l.bruttoGr, 0)).toBe(20162)
  })

  it('blokady jak przy edycji pozycji: dokument wystawiony, brak uprawnienia do cen, cudza zmiana, zła kwota; nic się nie zmienia', async () => {
    const a = await product(db, 'TEST-KUBEK', 10)
    const id = (await ingestOrder(db, order([{ productId: a, qty: 1, unitPriceGross: 50 }], { channel: 'RECZNE', paymentState: 'UNPAID', totalGross: 62, shippingCostGross: 12 }), { now: T0 })).orderId!

    expect((await zapisz(id, koszt('0', '12,00'), BEZ_CEN)).blad).toMatch(/uprawnienia/)
    expect((await zapisz(id, koszt('0', '9,99'))).blad).toContain(KOMUNIKAT_KONFLIKT_POZYCJI)
    expect((await zapisz(id, koszt('-1', '12,00'))).blad).toMatch(/Koszt dostawy/)
    await expect(changeShippingCost(db, id, { kosztGr: 0, byloGr: 999 })).rejects.toThrow(KOMUNIKAT_KONFLIKT_POZYCJI)

    await db.invoiceAttempt.create({ data: { orderId: id, packageNo: 1, attemptNo: 1, idExternal: `${id}/1/1`, state: 'ISSUED' } })
    expect((await zapisz(id, koszt('0', '12,00'))).blad).toContain(KOMUNIKAT_DOKUMENT_POZYCJE)
    await expect(changeShippingCost(db, id, { kosztGr: 0 })).rejects.toThrow(KOMUNIKAT_DOKUMENT_POZYCJE)
    const o = await zamowienie(id)
    expect(o.shippingCostGross?.toString()).toBe('12')
    expect(o.totalGross.toString()).toBe('62')
    expect(await db.orderEvent.count({ where: { orderId: id, kind: 'ZMIANA_KOSZTU_WYSYLKI' } })).toBe(0)
  })

  it('koszt i cena pozycji jednym zapisem sekcji: obie zmiany w kwocie zamówienia', async () => {
    const a = await product(db, 'TEST-KUBEK', 10)
    const id = (await ingestOrder(db, order([{ productId: a, qty: 2, unitPriceGross: 50 }], { channel: 'RECZNE', paymentState: 'UNPAID', totalGross: 112, shippingCostGross: 12 }), { now: T0 })).orderId!
    const [l] = await db.orderLine.findMany({ where: { orderId: id } })
    const w = await zapiszPozycje(db, { orderId: id, userId: 'u-test', uprawnienia: WLASCICIEL, zmiany: [{ lineId: l!.id, cena: '45', cenaBylo: '50,00' }], koszt: koszt('0', '12,00') }, ENV)
    expect(w).toMatchObject({ blad: null, zmiana: true, zapisane: 2, info: 'pozycje.wiele' })
    expect((await zamowienie(id)).totalGross.toString()).toBe('90')
  })
})

describe('podsumowanie pod pozycjami', () => {
  const html = (el: ReactElement) => renderToStaticMarkup(el)
  const karta = async (id: string) => (await daneKarty(db, id, { userId: 'u-test', uprawnienia: WLASCICIEL }, { env: ENV }))!

  it('dostawa w spisie i „Razem do zapłaty” równe kwocie zamówienia; w edycji pole kosztu z kwotą z renderu', async () => {
    const { Pozycje } = await import('@/app/(panel)/zamowienia/[id]/pozycje')
    const a = await product(db, 'TEST-KUBEK', 10)
    const id = (await ingestOrder(db, order([{ productId: a, qty: 2, unitPriceGross: 100.81 }], { channel: 'RECZNE', paymentState: 'UNPAID', totalGross: 226.22, shippingCostGross: 24.6, deliveryMethod: 'Kurier testowy' }), { now: T0 })).orderId!
    const d = await karta(id)
    const s = html(h(Pozycje, { d, uprawnienia: WLASCICIEL }))
    expect(s).toMatch(/Towary brutto<\/dt><dd class="num">201,62/)
    expect(s).toMatch(/Dostawa.*Kurier testowy.*24,60/)
    expect(s).toMatch(/Razem do zapłaty<\/dt><dd class="num">226,22/)
    expect(s).not.toContain('Różnica do kwoty zamówienia')
    expect(s).not.toMatch(/name="koszt_wysylki/)

    const e = html(h(Pozycje, { d, uprawnienia: WLASCICIEL, edytuj: true }))
    expect(e).toMatch(/name="koszt_wysylki"[^>]*value="24,60"|value="24,60"[^>]*name="koszt_wysylki"/)
    expect(e).toMatch(/name="koszt_wysylki_bylo" value="24,60"/)
    expect(e).toContain('koszt dostawy albo zaznacz „usuń”')

    await zapisz(id, koszt('0', '24,60'))
    const po = html(h(Pozycje, { d: await karta(id), uprawnienia: WLASCICIEL }))
    expect(po).toMatch(/Razem do zapłaty<\/dt><dd class="num">201,62/)
  })

  it('kanał bez kosztu: „kanał nie podał”, reszta kwoty w wierszu bez rozbicia, w edycji bez pola kosztu', async () => {
    const { Pozycje } = await import('@/app/(panel)/zamowienia/[id]/pozycje')
    const a = await product(db, 'TEST-KUBEK', 10)
    const id = (await ingestOrder(db, order([{ productId: a, qty: 1, unitPriceGross: 50 }], { totalGross: 62, shippingCostGross: null }), { now: T0 })).orderId!
    const d = await karta(id)
    const s = html(h(Pozycje, { d, uprawnienia: WLASCICIEL }))
    expect(s).toContain('kanał nie podał')
    expect(s).toMatch(/Wysyłka i opłaty bez rozbicia<\/dt><dd class="num">\+12,00/)
    expect(s).toMatch(/Razem do zapłaty<\/dt><dd class="num">62,00/)
    expect(html(h(Pozycje, { d, uprawnienia: WLASCICIEL, edytuj: true }))).not.toMatch(/name="koszt_wysylki/)
  })
})

describe('koszt dostawy z karty: zamówienie z kanału', () => {
  it('zmiana przechodzi, a kolejny odczyt z kanału (nowa rewizja z kosztem i kwotą kanału) jej nie nadpisuje', async () => {
    const a = await product(db, 'TEST-KUBEK', 10)
    const wejscie = order([{ productId: a, qty: 1, unitPriceGross: 50 }], { paymentState: 'UNPAID', paymentMethod: 'przelew', totalGross: 62, shippingCostGross: 12 })
    const id = (await ingestOrder(db, wejscie, { now: T0 })).orderId!
    expect(await zapisz(id, koszt('0', '12,00'))).toMatchObject({ blad: null, zmiana: true })
    await ingestOrder(db, { ...wejscie, externalRevision: '2' }, { now: new Date(T0.getTime() + 60_000) })
    const o = await zamowienie(id)
    expect(o.shippingCostGross?.toString()).toBe('0')
    expect(o.totalGross.toString()).toBe('50')
  })

  it('kanał nie podał kosztu (null): odmowa, bo kwota kanału już zawiera wysyłkę bez rozbicia', async () => {
    const a = await product(db, 'TEST-KUBEK', 10)
    const id = (await ingestOrder(db, order([{ productId: a, qty: 1, unitPriceGross: 50 }], { totalGross: 62, shippingCostGross: null }), { now: T0 })).orderId!
    expect((await zapisz(id, koszt('0', ''))).blad).toMatch(/nie podał kosztu wysyłki/)
    expect((await zamowienie(id)).totalGross.toString()).toBe('62')
  })
})
