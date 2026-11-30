// waluta zamówienia jako kolumna `Order.currency`: uzupełnienie z migracji daje to samo co dawny odczyt z kopii
// zamówienia kanału (porównanie przed i po na danych z kilkoma walutami), zapis przy przyjęciu z kanału, kolejna
// rewizja, paczka dodatkowa, API ogólne i formularz. Dane fikcyjne.
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { afterAll, beforeEach, describe, expect, it } from 'vitest'
import { ApiInputError } from '@/lib/api/odpowiedzi'
import { parseGeneralOrder } from '@/lib/api/zapis-ogolny'
import { shipLater } from '@/lib/rdzen/brakuje'
import { walutaZamowienia } from '@/lib/rdzen/waluta'
import { ingestOrder } from '@/lib/rdzen/zamowienia'
import { przyjmijZamowienie } from '@/lib/zamowienia/ogolne'
import { testDb, truncateAll } from './db'
import { ACC, order, product, seedBase, T0, type TestChannel } from './rdzen-fixtures'

const db = testDb()
beforeEach(async () => {
  await truncateAll(db)
  await seedBase(db)
})
afterAll(() => db.$disconnect())

async function zam(id: string, konto: TestChannel, externalId: string, parentOrderId: string | null = null): Promise<void> {
  await db.order.create({ data: { id, ...ACC[konto], externalId, paymentState: 'PAID', paymentMethod: 'BLIK', totalGross: '10.00', createdAtChannel: T0, parentOrderId } })
}

async function kopia(konto: TestChannel, externalId: string, currency: string): Promise<void> {
  await db.channelOrderSnapshot.create({
    data: { ...ACC[konto], externalId, revision: '1', channelStatus: 'READY_FOR_PROCESSING', lifecycle: 'OPEN', paymentState: 'PAID', totalGross: 10, currency, lineCount: 1, warnings: [], createdAtChannel: T0, firstSeenAt: T0, lastSeenAt: T0 },
  })
}

/** Dawna reguła odczytu (raport sprzedaży sprzed kolumny): kopia po pełnym numerze, potem po numerze bez dopisku paczki. */
async function walutyDawnymOdczytem(): Promise<Record<string, string>> {
  const rows = await db.$queryRaw<{ id: string; waluta: string }[]>`
    SELECT o."id", coalesce(wk.waluta, 'PLN') AS waluta
    FROM "Order" o
    LEFT JOIN LATERAL (
      SELECT coalesce(nullif(upper(btrim(k."currency")), ''), 'PLN') AS waluta
      FROM "ChannelOrderSnapshot" k
      WHERE k."organizationId" = o."organizationId" AND k."channel" = o."channel" AND k."channelAccountId" = o."channelAccountId"
        AND k."externalId" IN (o."externalId", regexp_replace(o."externalId", '(#(dosle|paczka)-[0-9]+)+$', ''))
      ORDER BY (k."externalId" = o."externalId") DESC
      LIMIT 1
    ) wk ON true`
  return Object.fromEntries(rows.map((r) => [r.id, r.waluta]))
}

/** Polecenia uzupełnienia z pliku migracji (po dodaniu kolumny), wykonane jak przy wdrożeniu. */
async function uzupelnienieZMigracji(): Promise<void> {
  const sql = readFileSync(path.join(process.cwd(), 'prisma/migrations/20261201110000_waluta_zamowienia/migration.sql'), 'utf8')
  const poKolumnie = sql.slice(sql.indexOf('COMMIT;') + 'COMMIT;'.length)
  const polecenia = poKolumnie
    .split(';')
    .map((s) => s.replace(/^\s*--.*$/gm, '').trim())
    .filter(Boolean)
  expect(polecenia).toHaveLength(2)
  for (const p of polecenia) await db.$executeRawUnsafe(p)
}

describe('uzupełnienie kolumny z migracji = dawny odczyt z kopii kanału', () => {
  it('CZK, EUR małymi literami ze spacją, PLN, bez kopii, paczki (`#dosle`, `#paczka`, numer z `#`), inne konto, paczka z własną kopią', async () => {
    await zam('c1', 'ALLEGRO', 'TEST-C1')
    await kopia('ALLEGRO', 'TEST-C1', 'CZK')
    await zam('c1d', 'ALLEGRO', 'TEST-C1#dosle-2', 'c1')
    await zam('c1p', 'ALLEGRO', 'TEST-C1#paczka-2#dosle-1', 'c1')
    await zam('e1', 'EMPIK', 'TEST-E1')
    await kopia('EMPIK', 'TEST-E1', ' eur ')
    await zam('p1', 'ALLEGRO', 'TEST-P1')
    await kopia('ALLEGRO', 'TEST-P1', 'PLN')
    await zam('b1', 'WOO_SD', 'TEST-B1') // bez kopii
    await zam('h1', 'ALLEGRO', 'TEST-H#1')
    await kopia('ALLEGRO', 'TEST-H#1', 'CZK')
    await kopia('ALLEGRO', 'TEST-H', 'PLN') // inne zamówienie o numerze „TEST-H”
    await zam('h1d', 'ALLEGRO', 'TEST-H#1#dosle-2', 'h1')
    // ta sama liczba w innym koncie: kopia CZK nie należy do tego konta
    await zam('w1', 'WOO_LAMPY', 'TEST-C1#dosle-3')
    // paczka z własną kopią w PLN: wygrywa pełny numer, jak w dawnym odczycie
    await zam('c1w', 'ALLEGRO', 'TEST-C1#dosle-4', 'c1')
    await kopia('ALLEGRO', 'TEST-C1#dosle-4', 'PLN')
    // nieczytelny kod z kanału zostaje (≠ PLN, blokuje fakturę)
    await zam('x1', 'ALLEGRO', 'TEST-X1')
    await kopia('ALLEGRO', 'TEST-X1', 'korony')

    const przed = await walutyDawnymOdczytem()
    await db.order.updateMany({ data: { currency: 'PLN' } }) // stan zaraz po dodaniu kolumny
    await uzupelnienieZMigracji()
    const po = Object.fromEntries((await db.order.findMany({ select: { id: true, currency: true } })).map((o) => [o.id, o.currency]))

    expect(po).toEqual(przed)
    expect(po).toEqual({ c1: 'CZK', c1d: 'CZK', c1p: 'CZK', e1: 'EUR', p1: 'PLN', b1: 'PLN', h1: 'CZK', h1d: 'CZK', w1: 'PLN', c1w: 'PLN', x1: 'KORONY' })
    // powtórka migracji (np. po przerwanym wdrożeniu) nic nie zmienia
    await uzupelnienieZMigracji()
    expect(Object.fromEntries((await db.order.findMany({ select: { id: true, currency: true } })).map((o) => [o.id, o.currency]))).toEqual(po)
  })
})

describe('zapis waluty przy przyjęciu', () => {
  it('kanał: waluta z rewizji po normalizacji; kolejna rewizja z inną walutą zmienia zamówienie i jego dosyłkę', async () => {
    const b = await product(db, 'TEST-W1', 0)
    const wej = order([{ productId: b, qty: 1 }], { channel: 'ALLEGRO', currency: ' czk ' })
    const r = await ingestOrder(db, wej, { now: T0 })
    expect((await db.order.findUniqueOrThrow({ where: { id: r.orderId! } })).currency).toBe('CZK')
    const linia = await db.orderLine.findFirstOrThrow({ where: { orderId: r.orderId! } })
    const { childOrderId } = await shipLater(db, linia.id, { now: T0 })
    expect((await db.order.findUniqueOrThrow({ where: { id: childOrderId } })).currency).toBe('CZK')

    const r2 = await ingestOrder(db, { ...wej, externalRevision: '2', currency: 'EUR' }, { now: T0 })
    expect(r2.outcome).toBe('ZMIANA')
    expect(await walutaZamowienia(db, { id: r.orderId! })).toBe('EUR')
    expect(await walutaZamowienia(db, { id: childOrderId })).toBe('EUR')
  })

  it('bez pola waluty: waluta kopii kanału o tym samym kluczu, bez kopii PLN', async () => {
    const b = await product(db, 'TEST-W2', 5)
    const zKopia = order([{ productId: b, qty: 1 }], { channel: 'ALLEGRO' })
    await kopia('ALLEGRO', zKopia.externalId, 'CZK')
    const r1 = await ingestOrder(db, zKopia, { now: T0 })
    const r2 = await ingestOrder(db, order([{ productId: b, qty: 1 }], { channel: 'ALLEGRO' }), { now: T0 })
    expect(await walutaZamowienia(db, { id: r1.orderId! })).toBe('CZK')
    expect(await walutaZamowienia(db, { id: r2.orderId! })).toBe('PLN')
  })

  it('API ogólne: `waluta` opcjonalna (ISO 4217), domyślnie PLN; zły kod = 400; PLN ma ten sam klucz powtórki co bez pola', async () => {
    await product(db, 'TEST-W3', 5)
    const tresc = (numer: string, extra: Record<string, unknown> = {}) => ({
      kanal: 'RECZNE',
      numer,
      platnosc: 'PAID',
      dostawa: { sposob: 'Odbiór osobisty', przewoznik: 'OSOBISTY' },
      pozycje: [{ sku: 'TEST-W3', ilosc: 1, cenaBrutto: 20 }],
      ...extra,
    })
    const o = { source: 'api' as const, actorId: 'api:test', env: {}, now: T0 }
    const eur = await przyjmijZamowienie(db, parseGeneralOrder(tresc('TEST-API-1', { waluta: 'eur' })), o)
    expect(await walutaZamowienia(db, { id: eur.body.id })).toBe('EUR')
    const pln = await przyjmijZamowienie(db, parseGeneralOrder(tresc('TEST-API-2')), o)
    expect(await walutaZamowienia(db, { id: pln.body.id })).toBe('PLN')
    // ta sama treść z jawnym PLN = DUPLIKAT (klucz zdarzenia bez zmian)
    expect(await przyjmijZamowienie(db, parseGeneralOrder(tresc('TEST-API-2', { waluta: 'PLN' })), o)).toMatchObject({ status: 200, body: { id: pln.body.id, outcome: 'DUPLIKAT' } })
    // ten sam numer w innej walucie = inna treść, 409
    await expect(przyjmijZamowienie(db, parseGeneralOrder(tresc('TEST-API-2', { waluta: 'EUR' })), o)).rejects.toMatchObject({ status: 409 })
    for (const zla of ['XYZ', 'EURO', 12, ''])
      expect(() => parseGeneralOrder(tresc('TEST-API-3', { waluta: zla }))).toThrow(ApiInputError)
  })
})
