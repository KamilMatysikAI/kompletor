// Waluta zamówienia wokół wdrożenia i nowych wejść: okno wdrożenia (krok uzupełnienia po wydaniu, zapytanie kontrolne, samonaprawa
// przy odczycie kanału „bez zmian”), zmiana waluty z rewizji z wpisem w historii i alertem po dokumencie albo wpłacie,
// pobranie w walucie obcej (podgląd przesyłki u każdego przewoźnika, API, formularz) oraz raporty i pulpit przed i po
// na dwóch firmach z tym samym numerem zamówienia. Dane fikcyjne, zero połączeń zewnętrznych.
import { afterAll, beforeEach, describe, expect, it } from 'vitest'
import { loadChannelAccounts } from '@/lib/adaptery/konta'
import { fakeOrder } from '@/lib/adaptery/falszywy'
import { ApiInputError } from '@/lib/api/odpowiedzi'
import { raportSprzedazy, zapytanieSprzedazy } from '@/lib/api/raporty-sprzedaz'
import { parseGeneralOrder } from '@/lib/api/zapis-ogolny'
import { handleChannelOrder } from '@/lib/cien/odczyt-zamowien'
import { dashboard } from '@/lib/panel/dane'
import { shipLater } from '@/lib/rdzen/brakuje'
import { fromWarsaw } from '@/lib/rdzen/kalendarz'
import { rozjazdyWaluty, uzupelnijWalute } from '@/lib/rdzen/waluta-uzupelnienie'
import { ingestOrder } from '@/lib/rdzen/zamowienia'
import { ALERT_WALUTA_PO_DOKUMENCIE, ZDARZENIE_ZMIANY_WALUTY } from '@/lib/rdzen/zmiana-waluty'
import { prepareForOrder } from '@/lib/wysylka/podglad'
import { BladNowegoZamowienia, zamowienieZFormularza } from '@/lib/zamowienia/formularz'
import { ORG_B, testDb, truncateAll } from './db'
import { ACC, order, product, seedBase, T0, type TestChannel } from './rdzen-fixtures'

const db = testDb()
const dbB = testDb({ organizationId: ORG_B })
afterAll(async () => {
  await db.$disconnect()
  await dbB.$disconnect()
})
beforeEach(async () => {
  await truncateAll(db)
  await seedBase(db)
  await seedBase(dbB)
})

async function kopia(klient: typeof db, konto: TestChannel, externalId: string, currency: string, totalGross = 10, createdAt = T0, orderId: string | null = null): Promise<void> {
  await klient.channelOrderSnapshot.create({
    data: { ...ACC[konto], externalId, orderId, revision: '1', channelStatus: 'READY_FOR_PROCESSING', lifecycle: 'OPEN', paymentState: 'PAID', totalGross, currency, lineCount: 1, warnings: [], createdAtChannel: createdAt, firstSeenAt: createdAt, lastSeenAt: createdAt },
  })
}

const waluta = async (id: string, klient = db) => (await klient.order.findUniqueOrThrow({ where: { id }, select: { currency: true } })).currency
const zdarzeniaWaluty = (id: string) => db.orderEvent.findMany({ where: { orderId: id, kind: ZDARZENIE_ZMIANY_WALUTY }, orderBy: { createdAt: 'asc' } })

/** Dawna reguła odczytu (przed kolumną): kopia po pełnym numerze, potem po numerze bez dopisku paczki; bez kopii PLN. */
async function dawnaRegula(klient = db): Promise<Record<string, string>> {
  const rows = await klient.$queryRaw<{ id: string; waluta: string }[]>`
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

describe('W1: okno wdrożenia — krok uzupełnienia po wydaniu', () => {
  it('zamówienie CZK przyjęte starym kodem (PLN) i jego dosyłka: na sucho lista bez zapisu, z zapisem poprawa z historią, powtórka nic nie zmienia; zamówienie ręczne EUR zostaje', async () => {
    const b = await product(db, 'TEST-OKNO', 0)
    const wej = order([{ productId: b, qty: 2 }], { channel: 'ALLEGRO' })
    await kopia(db, 'ALLEGRO', wej.externalId, 'CZK')
    const r = await ingestOrder(db, wej, { now: T0 })
    const linia = await db.orderLine.findFirstOrThrow({ where: { orderId: r.orderId! } })
    const { childOrderId } = await shipLater(db, linia.id, { now: T0 })
    // stary klient Prismy nie zna kolumny: wiersze dostają domyślne PLN
    await db.order.updateMany({ data: { currency: 'PLN' } })
    // zamówienie ręczne w EUR (bez kopii kanału): kolumna to jedyne źródło, krok go nie rusza
    await db.order.create({ data: { id: 'reczne-eur', ...ACC.RECZNE, externalId: 'R-20261130-EUR001', paymentState: 'PAID', paymentMethod: 'Przelew', totalGross: '10.00', currency: 'EUR', createdAtChannel: T0 } })

    expect((await rozjazdyWaluty(db)).map((x) => [x.id, x.obecna, x.regula]).sort()).toEqual([[r.orderId!, 'PLN', 'CZK'], [childOrderId, 'PLN', 'CZK']].sort())
    const sucho = await uzupelnijWalute(db, { naSucho: true })
    expect(sucho).toMatchObject({ poprawione: 0, alerty: 0, bledy: [] })
    expect(sucho.doPoprawy).toHaveLength(2)
    expect(await waluta(r.orderId!)).toBe('PLN')

    const zapis = await uzupelnijWalute(db, { naSucho: false })
    expect(zapis).toMatchObject({ poprawione: 2, alerty: 0, bledy: [] })
    expect(await waluta(r.orderId!)).toBe('CZK')
    expect(await waluta(childOrderId)).toBe('CZK')
    expect(await waluta('reczne-eur')).toBe('EUR')
    expect((await zdarzeniaWaluty(r.orderId!)).map((e) => e.data)).toEqual([{ z: 'PLN', na: 'CZK', zrodlo: 'uzupelnienie', wiersze: 1 }])
    // zapytanie kontrolne po kroku: 0 wierszy; kolumna = dawna reguła dla zamówień z kopią kanału
    expect(await rozjazdyWaluty(db)).toEqual([])
    const dawna = await dawnaRegula()
    expect({ [r.orderId!]: dawna[r.orderId!], [childOrderId]: dawna[childOrderId] }).toEqual({ [r.orderId!]: 'CZK', [childOrderId]: 'CZK' })
    // powtórka: nic do zrobienia, bez nowych wpisów
    expect(await uzupelnijWalute(db, { naSucho: false })).toMatchObject({ doPoprawy: [], poprawione: 0 })
    expect(await zdarzeniaWaluty(r.orderId!)).toHaveLength(1)
  })

  it('per firma: krok w firmie A nie widzi ani nie zmienia firmy B z tym samym numerem', async () => {
    await db.order.create({ data: { id: 'a-x', ...ACC.ALLEGRO, externalId: 'TEST-WSPOLNY', paymentState: 'PAID', paymentMethod: 'BLIK', totalGross: '10.00', createdAtChannel: T0 } })
    await kopia(db, 'ALLEGRO', 'TEST-WSPOLNY', 'PLN')
    await dbB.order.create({ data: { id: 'b-x', ...ACC.ALLEGRO, externalId: 'TEST-WSPOLNY', paymentState: 'PAID', paymentMethod: 'BLIK', totalGross: '10.00', createdAtChannel: T0 } })
    await kopia(dbB, 'ALLEGRO', 'TEST-WSPOLNY', 'CZK')
    expect(await rozjazdyWaluty(db)).toEqual([])
    expect(await uzupelnijWalute(db, { naSucho: false })).toMatchObject({ poprawione: 0 })
    expect(await waluta('b-x', dbB)).toBe('PLN')
    expect(await uzupelnijWalute(dbB, { naSucho: false })).toMatchObject({ poprawione: 1 })
    expect(await waluta('b-x', dbB)).toBe('CZK')
    expect(await waluta('a-x')).toBe('PLN')
  })

  it('samonaprawa: ta sama rewizja z kanału („bez zmian”) wyrównuje kolumnę do waluty kopii, z paczką i wpisem w historii', async () => {
    const acc = (await loadChannelAccounts(db)).find((a) => a.channel === 'ALLEGRO')!
    const ch = fakeOrder({ externalId: 'TEST-SAMO-1', currency: 'CZK' })
    expect(await handleChannelOrder(db, acc, ch, T0)).toBe('NOWE')
    const o = await db.order.findFirstOrThrow({ where: { externalId: 'TEST-SAMO-1' } })
    expect(o.currency).toBe('CZK')
    // okno wydania: stary kod zapisał zamówienie i dosyłkę jako PLN
    await db.order.create({ data: { id: 'samo-dosle', ...ACC.ALLEGRO, externalId: 'TEST-SAMO-1#dosle-1', paymentState: 'PAID', paymentMethod: 'BLIK', totalGross: '0.00', createdAtChannel: T0, parentOrderId: o.id, packageNo: 2 } })
    await db.order.update({ where: { id: o.id }, data: { currency: 'PLN' } })

    expect(await handleChannelOrder(db, acc, ch, new Date(T0.getTime() + 60_000))).toBe('BEZ_ZMIAN')
    expect(await waluta(o.id)).toBe('CZK')
    expect(await waluta('samo-dosle')).toBe('CZK')
    expect((await zdarzeniaWaluty(o.id)).map((e) => e.data)).toEqual([{ z: 'PLN', na: 'CZK', zrodlo: 'samonaprawa', wiersze: 2 }])
    // kolejny odczyt: nic do naprawy, bez nowego wpisu
    expect(await handleChannelOrder(db, acc, ch, new Date(T0.getTime() + 120_000))).toBe('BEZ_ZMIAN')
    expect(await zdarzeniaWaluty(o.id)).toHaveLength(1)
  })
})

describe('W2: zmiana waluty z rewizji kanału nie jest cicha', () => {
  async function przyjete(currency: string): Promise<{ id: string; wej: ReturnType<typeof order> }> {
    const b = await product(db, `TEST-REW-${currency}-${Math.random().toString(36).slice(2, 6)}`, 5)
    const wej = order([{ productId: b, qty: 1 }], { channel: 'ALLEGRO', currency })
    const r = await ingestOrder(db, wej, { now: T0 })
    return { id: r.orderId!, wej }
  }

  it('bez dokumentu i wpłaty: wpis w historii (było → jest), bez alertu', async () => {
    const { id, wej } = await przyjete('PLN')
    await ingestOrder(db, { ...wej, externalRevision: '2', currency: 'EUR' }, { now: T0 })
    expect(await waluta(id)).toBe('EUR')
    expect((await zdarzeniaWaluty(id)).map((e) => [e.data, e.actorId])).toEqual([[{ z: 'PLN', na: 'EUR', zrodlo: 'kanal', wiersze: 1 }, 'system:test']])
    expect(await db.alert.count({ where: { kind: ALERT_WALUTA_PO_DOKUMENCIE } })).toBe(0)
    // ta sama waluta w kolejnej rewizji: bez wpisu
    await ingestOrder(db, { ...wej, externalRevision: '3', currency: 'eur' }, { now: T0 })
    expect(await zdarzeniaWaluty(id)).toHaveLength(1)
  })

  it('po dokumencie sprzedaży w wFirmie: waluta się zmienia, alert dla biura z walutami i numerem dokumentu', async () => {
    const { id, wej } = await przyjete('PLN')
    await db.invoiceAttempt.create({ data: { orderId: id, packageNo: 1, attemptNo: 1, idExternal: `${id}/1/1`, state: 'ISSUED', number: 'FV 7/11/2026' } })
    await ingestOrder(db, { ...wej, externalRevision: '2', currency: 'EUR' }, { now: T0 })
    expect(await waluta(id)).toBe('EUR')
    const a = await db.alert.findMany({ where: { kind: ALERT_WALUTA_PO_DOKUMENCIE } })
    expect(a).toHaveLength(1)
    expect(a[0]!.ref).toBe(id)
    expect(a[0]!.message).toContain(`Zamówienie ${wej.externalId}: kanał zmienił walutę z PLN na EUR`)
    expect(a[0]!.message).toContain('dokument sprzedaży w wFirmie nr FV 7/11/2026')
    expect(a[0]!.message).toContain('Sprawdź w kanale')
  })

  it('zapisana wpłata na paczce dodatkowej: alert także bez dokumentu', async () => {
    const { id, wej } = await przyjete('CZK')
    await db.order.create({ data: { id: 'rew-paczka', ...ACC.ALLEGRO, externalId: `${wej.externalId}#dosle-1`, paymentState: 'PAID', paymentMethod: 'BLIK', totalGross: '0.00', currency: 'CZK', createdAtChannel: T0, parentOrderId: id, packageNo: 2 } })
    await db.orderPayment.create({ data: { orderId: 'rew-paczka', kind: 'WPLATA', amount: '5.00', paidAt: T0, actorId: 'test' } })
    await ingestOrder(db, { ...wej, externalRevision: '2', currency: 'PLN' }, { now: T0 })
    expect(await waluta('rew-paczka')).toBe('PLN')
    const a = await db.alert.findFirstOrThrow({ where: { kind: ALERT_WALUTA_PO_DOKUMENCIE } })
    expect(a.message).toContain('z CZK na PLN')
    expect(a.message).toContain('zapisaną wpłatę albo zwrot')
  })
})

describe('W3: pobranie w walucie obcej', () => {
  it('podgląd przesyłki zamówienia z kanału w CZK za pobraniem: BLAD pobranie_waluta, bez kwoty pobrania (osłona żyje, waluta z zamówienia)', async () => {
    await db.carrierRule.updateMany({ where: { carrier: { in: ['DPD', 'DPD_EMPIK'] } }, data: { shippingModule: 'DPD_BEZPOSREDNIO', adapterKey: null, config: { defaultSideXCm: 40, defaultSideYCm: 30, defaultSideZCm: 20, defaultWeightKg: 1 } } })
    const pid = await product(db, 'TEST-COD-CZK', 50)
    const r = await ingestOrder(db, order([{ productId: pid, qty: 1, unitPriceGross: 25 }], { deliveryMethod: 'Kurier DPD', paymentState: 'COD', paymentMethod: 'Za pobraniem', currency: 'CZK' }), { now: T0 })
    await prepareForOrder(db, r.orderId!)
    const w = await db.preparedShipment.findFirstOrThrow({ where: { orderId: r.orderId! } })
    expect(w.codAmount).toBeNull()
    expect((w.problems as { kod: string; poziom: string }[]).filter((p) => p.kod.startsWith('pobranie'))).toEqual([expect.objectContaining({ kod: 'pobranie_waluta', poziom: 'BLAD' })])
  })

  it('API ogólne: COD tylko w PLN (400), PAID w EUR przechodzi', () => {
    const tresc = (extra: Record<string, unknown>) => ({ kanal: 'RECZNE', numer: 'TEST-COD-1', dostawa: { sposob: 'Kurier', przewoznik: 'DPD' }, pozycje: [{ sku: 'X', ilosc: 1, cenaBrutto: 20 }], ...extra })
    expect(() => parseGeneralOrder(tresc({ platnosc: 'COD', waluta: 'EUR' }))).toThrow(ApiInputError)
    expect(() => parseGeneralOrder(tresc({ platnosc: 'COD', waluta: 'EUR' }))).toThrow(/za pobraniem tylko w PLN/)
    expect(parseGeneralOrder(tresc({ platnosc: 'COD', waluta: 'PLN' })).platnosc).toBe('COD')
    expect(parseGeneralOrder(tresc({ platnosc: 'PAID', waluta: 'EUR' })).waluta).toBe('EUR')
  })

  it('formularz „Dodaj zamówienie”: za pobraniem w EUR = komunikat po polsku', () => {
    const f = new FormData()
    f.set('numer', 'R-20261130-COD001')
    f.append('poz_id', 'prod1')
    f.append('poz_ilosc', '1')
    f.append('poz_cena', '10')
    f.set('platnosc', 'pobranie')
    f.set('przewoznik', 'DPD')
    f.set('waluta', 'EUR')
    expect(() => zamowienieZFormularza(f, ['DPD'])).toThrow(BladNowegoZamowienia)
    expect(() => zamowienieZFormularza(f, ['DPD'])).toThrow(/Za pobraniem tylko w złotych/)
    f.set('waluta', 'PLN')
    expect(zamowienieZFormularza(f, ['DPD']).platnosc).toBe('COD')
  })
})

describe('raporty i pulpit przed i po: dawna reguła przepisana w teście, dwie firmy z tym samym numerem', () => {
  const DZIEN = '2026-11-10'
  const NOW = new Date('2026-11-10T15:00:00Z')
  const godz = fromWarsaw(DZIEN, 9 * 3600_000)

  /** Ten sam numer TEST-WSP-1 w obu firmach: w A kopia w CZK, w B w PLN; do tego dosyłka w A i zamówienie EUR w B. */
  async function dane(): Promise<void> {
    for (const [klient, sku] of [[db, 'TEST-RAP-A'], [dbB, 'TEST-RAP-B']] as const) {
      const pid = await product(klient, sku, 100)
      const zam = async (id: string, externalId: string, kwota: number, parentOrderId: string | null = null) => {
        await klient.order.create({ data: { id, ...ACC.ALLEGRO, externalId, paymentState: 'PAID', paymentMethod: 'BLIK', totalGross: kwota.toFixed(2), createdAtChannel: godz, parentOrderId, packageNo: parentOrderId ? 2 : 1 } })
        await klient.orderLine.create({ data: { orderId: id, externalLineId: 'L1', productId: pid, qty: 1, unitPriceGross: kwota.toFixed(2), vatRate: '23' } })
      }
      const p = klient === db ? 'a' : 'b'
      await zam(`${p}-1`, 'TEST-WSP-1', 100)
      await zam(`${p}-2`, 'TEST-WSP-2', 40)
      await kopia(klient, 'ALLEGRO', 'TEST-WSP-1', klient === db ? 'CZK' : 'PLN', 100, godz, `${p}-1`)
      await kopia(klient, 'ALLEGRO', 'TEST-WSP-2', klient === db ? 'PLN' : ' eur ', 40, godz, `${p}-2`)
      if (klient === db) await zam('a-1d', 'TEST-WSP-1#dosle-1', 20, 'a-1')
    }
  }

  /** Oczekiwane sumy z dawnej reguły: zamówienia główne (bez paczek dodatkowych) po walucie, kwoty w groszach. */
  async function sumyDawne(klient: typeof db): Promise<{ zamowien: number; pln: number; obce: Record<string, number> }> {
    const reg = await dawnaRegula(klient)
    const zam = await klient.order.findMany({ where: { parentOrderId: null }, select: { id: true, totalGross: true } })
    const out = { zamowien: zam.length, pln: 0, obce: {} as Record<string, number> }
    for (const z of zam) {
      const gr = Math.round(Number(z.totalGross) * 100)
      const w = reg[z.id]!
      if (w === 'PLN') out.pln += gr
      else out.obce[w] = (out.obce[w] ?? 0) + gr
    }
    return out
  }

  it('po uzupełnieniu (migracja = krok po wydaniu) raport sprzedaży i pulpit każdej firmy dają sumy z dawnej reguły', async () => {
    await dane()
    const przedA = await sumyDawne(db)
    const przedB = await sumyDawne(dbB)
    expect(przedA).toEqual({ zamowien: 2, pln: 4000, obce: { CZK: 10000 } })
    expect(przedB).toEqual({ zamowien: 2, pln: 10000, obce: { EUR: 4000 } })
    // stan zaraz po dodaniu kolumny, potem krok uzupełnienia w każdej firmie
    await db.order.updateMany({ data: { currency: 'PLN' } })
    await dbB.order.updateMany({ data: { currency: 'PLN' } })
    await uzupelnijWalute(db, { naSucho: false })
    await uzupelnijWalute(dbB, { naSucho: false })

    for (const [klient, przed] of [[db, przedA], [dbB, przedB]] as const) {
      const r = await raportSprzedazy(klient, zapytanieSprzedazy({ od: DZIEN, do: DZIEN }, NOW), NOW)
      expect(r.razem.zamowien).toBe(przed.zamowien)
      expect(Math.round(r.razem.wartoscBrutto * 100)).toBe(przed.pln) // bez kursów: obce poza sumą, osobno
      expect(Object.fromEntries(r.razem.inneWaluty.map((w) => [w.waluta, Math.round(w.brutto * 100)]))).toEqual(przed.obce)
      const d = await dashboard(klient, NOW, { shadowEnabled: false })
      expect(Math.round(d.today.gross * 100)).toBe(przed.pln)
      expect(Object.fromEntries(d.today.foreign.map((w) => [w.waluta, w.grosze]))).toEqual(przed.obce)
    }
  })
})
