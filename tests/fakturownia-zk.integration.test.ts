import { allocate } from '@/lib/rdzen/przydzial'
import { markMissingOnShelf, cofnijBrakNaPolceInTx } from '@/lib/rdzen/brakuje'
import { afterAll, beforeEach, describe, expect, it } from 'vitest'
import { defaultRegistry } from '@/lib/adaptery/domyslne'
import { dokumentyZFormularza, programyDoWyboru, zapiszDokumentySprzedazy } from '@/lib/dokumenty/zapis'
import { zapiszOczekiwanieNaDokument } from '@/lib/fakturownia/etap-dokumentu'
import { stanObieguZk } from '@/lib/fakturownia/obieg-zk'
import { przebiegFakturowni } from '@/lib/fakturownia/zadanie'
import { fakturowniaZFormularza } from '@/lib/fakturownia/zapis'
import { finishPicking, startPicking } from '@/lib/rdzen/przejscia'
import { officeConfirmManual, packOrder } from '@/lib/rdzen/rozchod'
import { runTx } from '@/lib/rdzen/stan'
import { cancelOrder, ingestOrder } from '@/lib/rdzen/zamowienia'
import { bramkaNadania, pobierzEtykiete } from '@/lib/wysylka/nadanie'
import { bramkaRecznej, zapiszReczna } from '@/lib/wysylka/reczna'
import { wczytajZamowienia } from '@/lib/stanowisko/zamowienia'
import { ORG_A, testDb, truncateAll } from './db'
import { AtrapaFakturowni } from './fakturownia-atrapa'
import { ACC, bundle, order, product, seedBase, T0 } from './rdzen-fixtures'

const db = testDb()
const env = { APP_ENCRYPTION_KEY: 'aa'.repeat(32), CUSTOMER_DATA_KEYS: '1:' + 'b'.repeat(64), EKRANY_PRACA: '1' }
const przedZk = new Date(T0.getTime() - 1000)
const stan = (id: string) => stanObieguZk(db, id)
afterAll(() => db.$disconnect())

async function przygotuj(pelny = false) {
  await truncateAll(db)
  await seedBase(db)
  await db.warehouse.updateMany({ data: { stockSource: 'KOMPLETOR', wfirmaWarehouseId: null } })
  await db.channelConfig.updateMany({ where: { OR: [ACC.WOO_SD, ACC.EMPIK] }, data: { statusMode: 'PRACA' } })
  const form = new FormData()
  for (const [k, v] of Object.entries({
    program: 'fakturownia.v1', wystawiajPrzy: 'SPAKOWANE', rodzaj: 'faktura', fakturyWlaczonePole: 'tak', fakturowniaPole: 'tak',
    'fakturownia.magazynId': '30115', 'fakturownia.dzialId': '7', 'fakturownia.subdomena': 'test', 'fakturownia.token': 'test',
    'fakturownia.rezerwacje': 'tak', 'fakturownia.obiegZk': 'tak', 'fakturownia.tryb': 'zapis',
    'fakturownia.produkty': 'SKU-A',
    ...(pelny ? { 'fakturownia.zakres': 'pelny', 'fakturownia.stany': 'tak' } : {}),
  })) form.set(k, v)
  await zapiszDokumentySprzedazy(db, { zrodlo: null, dokumenty: dokumentyZFormularza(form) }, 'test', programyDoWyboru(defaultRegistry().list()),
    { env, now: T0, fakturownia: fakturowniaZFormularza(form)! })
}

const przebieg = (api: AtrapaFakturowni) => przebiegFakturowni(db, { organizationId: ORG_A, now: T0, secrets: { env, envFallback: false }, fetch: api.fetch.bind(api), minIntervalMs: 0 })

describe('ZK i kompletność RES', () => {
  beforeEach(() => przygotuj())
  it('rezerwuje po SKU kanału bez katalogu, sumuje powtórki i sprawdza migawkę', async () => {
    await db.orderStatusDef.create({ data: { key: 'ZK', name: 'ZK', baseStatus: 'DO_REALIZACJI' } })
    const api = new AtrapaFakturowni()
    const id = (await ingestOrder(db, order([
      { offerExternalId: '1', sku: 'LEDC4', qty: 1 },
      { offerExternalId: '2', sku: 'ledc4', qty: 2 },
    ]), { now: T0 })).orderId!
    expect(await db.reservation.count({ where: { orderId: id } })).toBe(0)
    expect(await przebieg(api)).toMatchObject({ rezerwacje: { BLAD: 1 } })
    expect(await stan(id)).toMatchObject({ stan: 'OCZEKUJE', powod: expect.stringContaining('ledc4') })
    expect(api.dokumenty).toHaveLength(0)

    api.towary.push({ id: 101, code: 'LEDC4' })
    expect(await przebieg(api)).toMatchObject({ rezerwacje: { UTWORZONA: 1 }, bledy: [] })
    expect(api.dokumenty).toMatchObject([{ warehouse_actions: [{ product_id: 101, quantity: 3 }] }])
    expect(await stan(id)).toMatchObject({ stan: 'POTWIERDZONA', pelne: { lokalnyMagazynId: 'glowny' } })
    expect(await startPicking(db, id)).toBe('ZBIERANIE')
    expect(await packOrder(db, id)).toMatchObject({ status: 'SPAKOWANE' })
    await db.orderLine.updateMany({ where: { orderId: id, offerId: '1' }, data: { channelSku: 'INNY' } })
    expect(await stan(id)).toMatchObject({ stan: 'OCZEKUJE', powod: expect.stringContaining('różnią się') })
  })

  it('łączy lokalne rezerwacje Allegro z towarem dostępnym tylko w Fakturowni', async () => {
    await db.orderStatusDef.create({ data: { key: 'ZK', name: 'ZK', baseStatus: 'DO_REALIZACJI' } })
    const api = new AtrapaFakturowni()
    api.towary.push({ id: 101, code: 'SKU-A' }, { id: 102, code: 'LEDC4' })
    await db.channelConfig.updateMany({ where: ACC.ALLEGRO, data: { statusMode: 'PRACA' } })
    const a = await product(db, 'SKU-A', 10)
    const id = (await ingestOrder(db, order([
      { productId: a, qty: 2 },
      { offerExternalId: '18168737529', name: 'Lampki', sku: 'LEDC4', qty: 1 },
    ], { channel: 'ALLEGRO' }), { now: T0 })).orderId!
    expect(await przebieg(api)).toMatchObject({ rezerwacje: { UTWORZONA: 1 }, bledy: [] })
    expect(api.dokumenty).toMatchObject([{ warehouse_actions: [{ product_id: 101, quantity: 2 }, { product_id: 102, quantity: 1 }] }])
    expect(await stan(id)).toMatchObject({ stan: 'POTWIERDZONA' })
    expect(await db.reservation.count({ where: { orderId: id } })).toBe(1)
    const [paczka] = await wczytajZamowienia(db, [id])
    expect(paczka?.pozycje).toContainEqual(expect.objectContaining({ nazwa: 'Lampki', sku: 'LEDC4', ilosc: 1 }))
  })

  it('wznawia brakujące SKU spoza listy synchronizacji, rezerwuje cały zestaw i zwalnia RES po anulowaniu', async () => {
    const api = new AtrapaFakturowni()
    api.towary.push({ id: 101, code: 'SKU-A' })
    const a = await product(db, 'SKU-A', 10)
    const b = await product(db, 'SKU-B', 6000, { unit: 'KG' })
    const zestaw = await bundle(db, 'ZESTAW', [{ id: a, qty: 1 }, { id: b, qty: 750 }])
    const id = (await ingestOrder(db, order([{ productId: zestaw, qty: 2 }]), { now: T0 })).orderId!

    await expect(startPicking(db, id)).rejects.toThrow('Czeka na potwierdzenie')
    await expect(packOrder(db, id)).rejects.toThrow('Czeka na potwierdzenie')
    expect(await przebieg(api)).toMatchObject({ rezerwacje: { BLAD: 1 } })
    expect(await stan(id)).toMatchObject({ stan: 'OCZEKUJE', powod: expect.stringContaining('sku-b') })
    expect(api.zadania.filter((z) => z.metoda === 'POST')).toHaveLength(0)

    api.towary.push({ id: 102, code: 'SKU-B' })
    expect(await przebieg(api)).toMatchObject({ rezerwacje: { UTWORZONA: 1 }, bledy: [] })
    expect(api.dokumenty).toMatchObject([{ warehouse_actions: [{ product_id: 101, quantity: 2 }, { product_id: 102, quantity: 1.5 }] }])
    expect(await stan(id)).toMatchObject({ stan: 'POTWIERDZONA' })
    expect(await startPicking(db, id)).toBe('ZBIERANIE')

    await db.product.update({ where: { id: b }, data: { sku: 'SKU-ZMIENIONE' } })
    await expect(finishPicking(db, id)).rejects.toThrow('różnią się od potwierdzonego RES')
    await cancelOrder(db, id)
    expect(await przebieg(api)).toMatchObject({ zwolnienia: { ZWOLNIONA: 1 }, bledy: [] })
    expect(await stan(id)).toEqual({ stan: 'ANULOWANA', powod: null })
    expect(api.zadania.filter((z) => z.metoda === 'DELETE')).toHaveLength(1)
  })

  it('nie zakłada częściowej rezerwacji i ignoruje stare oraz podglądowe zamówienia', async () => {
    const api = new AtrapaFakturowni()
    api.towary.push({ id: 101, code: 'SKU-A' })
    const a = await product(db, 'SKU-A', 3)
    const brak = (await ingestOrder(db, order([{ productId: a, qty: 5 }]), { now: T0 })).orderId!
    const b = await product(db, 'SKU-B', 10)
    const stare = (await ingestOrder(db, order([{ productId: b, qty: 1 }]), { now: przedZk })).orderId!
    await db.orderEvent.updateMany({ where: { orderId: stare, kind: 'PRZYJETE' }, data: { createdAt: przedZk } })
    const cien = (await ingestOrder(db, order([{ productId: b, qty: 1 }], { channel: 'WOO_LAMPY' }), { now: T0 })).orderId!
    const innyKanal = (await ingestOrder(db, order([{ productId: b, qty: 1 }], { channel: 'EMPIK' }), { now: T0 })).orderId!
    expect(await stan(stare)).toBeNull()
    expect(await stan(cien)).toBeNull()
    expect(await stan(innyKanal)).toBeNull()
    expect(await stan(brak)).toMatchObject({ stan: 'OCZEKUJE', powod: expect.stringContaining('całego towaru') })
    await przebieg(api)
    expect(api.zadania.filter((z) => z.metoda === 'POST')).toHaveLength(0)
  })

  it('pozwala nadać po spakowaniu, blokuje ręczny numer i czeka na późniejsze pobranie etykiety', async () => {
    const api = new AtrapaFakturowni()
    api.towary.push({ id: 101, code: 'SKU-A' })
    const kluczAdaptera = 'inpost.shipx.zapis.v1'
    await db.carrierRule.updateMany({
      where: { carrier: 'PACZKOMATY' },
      data: { shippingModule: 'INPOST_SHIPX', adapterKey: kluczAdaptera, config: { zapisWlaczony: true } },
    })
    const produkt = await product(db, 'SKU-A', 10)
    const id = (await ingestOrder(db, order([{ productId: produkt, qty: 1 }]), { now: T0 })).orderId!
    expect(await bramkaNadania(db, id, { env })).toMatchObject({ powod: expect.stringContaining('potwierdzenie pełnej rezerwacji') })
    await przebieg(api)
    expect(await bramkaNadania(db, id, { env })).toMatchObject({ powod: expect.stringContaining('spakuj zamówienie') })
    await packOrder(db, id)
    expect(await bramkaNadania(db, id, { env })).toMatchObject({ powod: null })
    expect(await bramkaRecznej(db, id, { env })).toMatchObject({ powod: expect.stringContaining('pobierz etykietę') })
    expect(await runTx(db, (tx) => zapiszReczna(tx, { orderId: id, numer: '9876543210', carrier: 'PACZKOMATY', userId: 'test' })))
      .toMatchObject({ wynik: 'ODMOWA', powod: expect.stringContaining('pobierz etykietę') })

    const { id: shipmentId } = await db.shipment.create({ data: {
      orderId: id, packageNo: 1, reference: 'ZGLOSZENIE', adapterKey: kluczAdaptera, carrier: 'PACZKOMATY', state: 'UTWORZONA', externalRef: '42',
    } })
    const zapiszEtap = () => zapiszOczekiwanieNaDokument(db, api.klient(), id, 30115, [], new Map([['sku-a', 101]]))
    expect(await zapiszEtap()).toBe(false)
    expect(await pobierzEtykiete(db, shipmentId, { env, adapter: {
      manifest: defaultRegistry().get(kluczAdaptera)!.manifest,
      getLabel: async () => ({ contentType: 'application/pdf', base64: Buffer.from('%PDF-atrpa').toString('base64') }),
      getTrackingNumber: async () => '9876543210',
      testConnection: async () => ({ ok: true, message: 'Atrapa' }),
      createShipment: async () => { throw new Error('Przesyłka już istnieje') },
    } })).toEqual({ blad: null })
    expect(await db.order.findUnique({ where: { id }, select: { status: true } })).toEqual({ status: 'SPAKOWANE' })
    expect(await zapiszEtap()).toBe(true)
    expect(await db.fakturowniaDokument.findFirst({ where: { orderId: id }, select: { state: true } })).toEqual({ state: 'OCZEKUJE_NA_WZ' })
  })
})

it('pełny katalog ZK pobiera dostępność po RES i anulowaniu bez lokalnego odejmowania', async () => {
  await przygotuj(true)
  const api = new AtrapaFakturowni()
  const a = await product(db, 'SKU-A', 10)
  const stock = () => db.stock.findFirstOrThrow({ where: { productId: a } })
  const id = (await ingestOrder(db, order([{ productId: a, qty: 2 }]), { now: T0 })).orderId!
  expect(await stock()).toMatchObject({ physical: 10, reserved: 0 })
  api.towary = [{ id: 101, code: 'SKU-A', warehouse_quantity: '8' }]
  expect(await przebieg(api)).toMatchObject({ rezerwacje: { UTWORZONA: 1 }, bledy: [] })
  expect(await stock()).toMatchObject({ physical: 8, reserved: 0 })
  expect(await stan(id)).toMatchObject({ stan: 'POTWIERDZONA' })
  await cancelOrder(db, id)
  expect(await stock()).toMatchObject({ physical: 8, reserved: 0 })
  api.towary[0]!.warehouse_quantity = '10'
  expect(await przebieg(api)).toMatchObject({ zwolnienia: { ZWOLNIONA: 1 }, bledy: [] })
  expect(await stock()).toMatchObject({ physical: 10, reserved: 0 })
})

it('nie przydziela drugi raz tej samej sztuki do częściowo pokrytego zamówienia', async () => {
  await przygotuj(true)
  const a = await product(db, 'SKU-A', 1)
  const id = (await ingestOrder(db, order([{ productId: a, qty: 2 }]), { now: T0 })).orderId!
  expect((await allocate(db, a)).allocatedUnits).toBe(0)
  expect(await db.shortage.findFirst({ where: { orderId: id, state: 'OPEN' } })).toMatchObject({ qtyBase: 1 })
})

it('brak na półce i cofnięcie nie zmieniają dostępności ani nie blokują odczytu stanu', async () => {
  await przygotuj(true)
  const api = new AtrapaFakturowni()
  const a = await product(db, 'SKU-A', 1)
  const id = (await ingestOrder(db, order([{ productId: a, qty: 1 }]), { now: T0 })).orderId!
  const line = await db.orderLine.findFirstOrThrow({ where: { orderId: id } })
  const stock = () => db.stock.findFirstOrThrow({ where: { productId: a } })
  await markMissingOnShelf(db, line.id, a, 1)
  expect(await stock()).toMatchObject({ physical: 1, reserved: 0 })
  expect((await allocate(db, a)).allocatedUnits).toBe(0)
  api.towary = [{ id: 101, code: 'SKU-A', warehouse_quantity: '0' }]
  await przebiegFakturowni(db, { organizationId: ORG_A, now: new Date(+T0 + 3600000), secrets: { env, envFallback: false }, fetch: api.fetch.bind(api), minIntervalMs: 0 })
  expect(await stock()).toMatchObject({ physical: 0, reserved: 0 })
  expect(await runTx(db, tx => cofnijBrakNaPolceInTx(tx, line.id, a))).toMatchObject({ units: 1 })
  expect(await stock()).toMatchObject({ physical: 0, reserved: 0, pendingDelta: 0 })
})

it('przejmuje wcześniejszy przydział bez zmiany dostępności i rozlicza zgłoszenie braku bez ruchu w wFirmie', async () => {
  await przygotuj(true)
  const a = await product(db, 'SKU-A', 10)
  const id = (await ingestOrder(db, order([{ productId: a, qty: 2 }]), { now: T0 })).orderId!
  await db.stock.updateMany({ where: { productId: a }, data: { reserved: 2 } })
  const api = new AtrapaFakturowni()
  api.towary = [{ id: 101, code: 'SKU-A', warehouse_quantity: '8' }]
  expect(await przebieg(api)).toMatchObject({ katalog: { zapisane: { stany: 1 } }, bledy: [] })
  const stock = () => db.stock.findFirstOrThrow({ where: { productId: a } })
  expect(await stock()).toMatchObject({ physical: 8, reserved: 0 })
  expect(await startPicking(db, id)).toBe('ZBIERANIE')
  const line = await db.orderLine.findFirstOrThrow({ where: { orderId: id } })
  await markMissingOnShelf(db, line.id, a, 1)
  const ruch = await db.pendingMovement.findFirstOrThrow({ where: { orderId: id, type: 'STOCK_MISSING' } })
  await officeConfirmManual(db, ruch.id)
  expect(await stock()).toMatchObject({ physical: 8, reserved: 0, pendingDelta: 0 })
  expect(await db.pendingMovement.findUnique({ where: { id: ruch.id } })).toMatchObject({ state: 'CONFIRMED' })
})
