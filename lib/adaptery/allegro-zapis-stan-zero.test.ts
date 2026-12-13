// Allegro nie przyjmuje ilości 0 na aktywnej ofercie (INVALID_OFFER_QUANTITY): stan 0 kończy ofertę komendą
// publikacji END, stan dodatni wznawia (ilość, potem ACTIVATE) tylko ofertę zakończoną przez Kompletor. Atrapa HTTP
// (tests/allegro-zapis-atrapa.ts), dane fikcyjne, zero połączeń z prawdziwym Allegro.
import { describe, expect, it } from 'vitest'
import { API, AUTH, FAKE_CLIENT_ID, FAKE_CLIENT_SECRET, FakeAllegroZapis, UA } from '@/tests/allegro-zapis-atrapa'
import { ALLEGRO_SECRETS as S } from './allegro'
import { ALLEGRO_ZAPIS_KEY, ALLEGRO_ZAPIS_MANIFEST, AllegroZapisAdapter, LIMIT_ZAKONCZEN_WYCZERPANY, ODCZYTY_SZCZEGOLU_LIMIT, odczytPoZakonczeniu, WZNOWIENIE_PO_ODCZYCIE_ZAMOWIEN, ZAPIS_WYLACZONY, zakonczonaPozniej } from './allegro-zapis'
import { defaultRegistry } from './domyslne'
import type { WriteOutcome } from './kontrakt'
import { deriveReference } from './rejestr'
import { KLUCZ_LIMIT_WZNOWIEN, KLUCZ_LIMIT_ZAKONCZEN, KLUCZ_STAN_ZEROWY, KLUCZ_WZNAWIANIE, konczyPrzyZerze, limitWznowien, limitZakonczen, STAN_ZEROWY_WYSLIJ_ZERO, wznawiaPoBrakuStanu, wznawianieOferty } from './stan-zerowy'

const NOW = new Date('2026-11-06T10:00:00.000Z')
const iso = (minutes: number) => new Date(NOW.getTime() + minutes * 60_000).toISOString()
const integration = { organizationId: 'org', kind: 'channel' as const, id: 'ALLEGRO/71045', name: 'Allegro', channel: 'ALLEGRO' as const, channelAccountId: '71045' }

function make(fake: FakeAllegroZapis, config: Record<string, unknown> = { zapisWlaczony: true }): AllegroZapisAdapter {
  const pair = fake.base.issuePair()
  const a = defaultRegistry().create(ALLEGRO_ZAPIS_KEY, {
    integration,
    rawConfig: { apiUrl: API, authUrl: AUTH, userAgent: UA, ...config },
    rawSecrets: { [S.clientId]: FAKE_CLIENT_ID, [S.clientSecret]: FAKE_CLIENT_SECRET, [S.access]: pair.access, [S.refresh]: pair.refresh, [S.expiresAt]: iso(600) },
    fetch: fake.fetch,
    now: () => NOW,
    http: { retry: { attempts: 1, baseDelayMs: 0 }, minIntervalMs: 0, pollDelayMs: 0 },
    persistSecrets: async () => {},
  })
  if (!(a instanceof AllegroZapisAdapter)) throw new Error('zły adapter')
  return a
}

function fakeNow(): FakeAllegroZapis {
  const f = new FakeAllegroZapis()
  f.base.clock = () => NOW.getTime()
  return f
}

const pub = (out: WriteOutcome) => (out.publikacja ?? []).map((z) => [z.offerExternalId, z.zmiana])

describe('ustawienia konta (stan 0)', () => {
  it('manifest ma pola „stanZerowy” (z listą) i „limitZakonczenDoba”; domyślnie: kończ, limit 100', () => {
    const pola = ALLEGRO_ZAPIS_MANIFEST.config.map((f) => f.key)
    expect(pola).toEqual(expect.arrayContaining([KLUCZ_STAN_ZEROWY, KLUCZ_LIMIT_ZAKONCZEN]))
    expect(konczyPrzyZerze({})).toBe(true)
    expect(konczyPrzyZerze({ [KLUCZ_STAN_ZEROWY]: STAN_ZEROWY_WYSLIJ_ZERO })).toBe(false)
    expect(limitZakonczen({})).toBe(100)
    expect(limitZakonczen({ [KLUCZ_LIMIT_ZAKONCZEN]: '25' })).toBe(25)
    expect(limitZakonczen({ [KLUCZ_LIMIT_ZAKONCZEN]: 0 })).toBe(0)
    expect(limitZakonczen({ [KLUCZ_LIMIT_ZAKONCZEN]: -3 })).toBe(100)
  })
})

describe('stan 0: zakończenie i wznowienie oferty', () => {
  it('stan 0 na aktywnej ofercie: END, bez komendy ilości 0; reszta paczki ilością', async () => {
    const fake = fakeNow()
    fake.putOffer('20', 'ACTIVE', 241)
    fake.putOffer('21', 'ACTIVE', 5)
    const out = await make(fake).pushStock(
      [
        { offerExternalId: '20', qty: 0 },
        { offerExternalId: '21', qty: 7 },
      ],
      'z-1',
    )
    expect(out.kind).toBe('OK')
    expect(pub(out)).toEqual([['20', 'ZAKONCZONA']])
    expect(fake.pubActions('END')).toEqual(['20'])
    expect(fake.publicationOf('20')).toBe('ENDED')
    expect([...fake.qtyCommands.values()].map((c) => [c.qty, c.offers])).toEqual([[7, ['21']]])
    expect(fake.requests).toContain('GET /sale/offers')
  })

  it('ponowienie TEJ SAMEJ próby (ten sam job): ta sama komenda END (409), wynik pierwszej, bez drugiej komendy', async () => {
    const fake = fakeNow()
    fake.putOffer('20', 'ACTIVE', 241)
    const a = make(fake)
    await a.pushStock([{ offerExternalId: '20', qty: 0, probaAt: iso(-5) }], 'z-1b')
    fake.putOffer('20', 'ACTIVE', 241) // np. Allegro jeszcze nie pokazało zakończenia
    expect((await a.pushStock([{ offerExternalId: '20', qty: 0, probaAt: iso(-5) }], 'z-1b')).kind).toBe('OK')
    expect(fake.pubCommands.size).toBe(1)
  })

  it('NOWA próba po czasie (stan 0, uzupełnienie i wznowienie, znowu 0): nowa komenda END, oferta naprawdę zakończona', async () => {
    const fake = fakeNow()
    fake.putOffer('20', 'ACTIVE', 241)
    const a = make(fake)
    expect(pub(await a.pushStock([{ offerExternalId: '20', qty: 0, probaAt: iso(-60) }], 'z-1c'))).toEqual([['20', 'ZAKONCZONA']])
    // towar wrócił, oferta znów aktywna z liczbą sztuk; potem znowu wyprzedana w innym kanale: ta sama treść paczki
    fake.putOffer('20', 'ACTIVE', 5)
    const out = await a.pushStock([{ offerExternalId: '20', qty: 0, probaAt: iso(-1) }], 'z-1c')
    expect(pub(out)).toEqual([['20', 'ZAKONCZONA']])
    expect(fake.pubActions('END')).toEqual(['20', '20'])
    expect(fake.publicationOf('20')).toBe('ENDED')
  })

  it('stan 0 na ofercie już zakończonej: bez żadnego zapisu, OK', async () => {
    const fake = fakeNow()
    fake.putOffer('20', 'ENDED', 0, iso(-60))
    const out = await make(fake).pushStock([{ offerExternalId: '20', qty: 0 }], 'z-2')
    expect(out.kind).toBe('OK')
    expect(pub(out)).toEqual([['20', 'JUZ_ZAKONCZONA']])
    expect(fake.writes()).toEqual([])
  })

  it('stan dodatni na ofercie zakończonej przez Kompletor: ilość, potem ACTIVATE', async () => {
    const fake = fakeNow()
    fake.putOffer('20', 'ENDED', 0, iso(-30))
    const out = await make(fake).pushStock([{ offerExternalId: '20', qty: 4, zakonczonaPrzezNasAt: iso(-29) }], 'z-3')
    expect(out.kind).toBe('OK')
    expect(pub(out)).toEqual([['20', 'WZNOWIONA']])
    expect(fake.stock.get('20')).toBe(4)
    expect(fake.publicationOf('20')).toBe('ACTIVE')
    const w = fake.writes()
    const q = w.findIndex((r) => r.includes('offer-quantity-change-commands'))
    expect(q).toBeGreaterThanOrEqual(0)
    expect(q).toBeLessThan(w.findIndex((r) => r.includes('offer-publication-commands')))
  })

  it('stan dodatni na ofercie zakończonej później przez kogoś innego: bez wznowienia i bez zapisu, ZAKONCZONA_POZA', async () => {
    const fake = fakeNow()
    fake.putOffer('20', 'ENDED', 3, iso(-10))
    const out = await make(fake).pushStock([{ offerExternalId: '20', qty: 4, zakonczonaPrzezNasAt: iso(-130) }], 'z-4')
    expect(out.kind).toBe('OK')
    expect(pub(out)).toEqual([['20', 'ZAKONCZONA_POZA']])
    expect(fake.writes()).toEqual([])
    expect(fake.publicationOf('20')).toBe('ENDED')
  })

  it('oferta bez znacznika, zakończona ręcznie: stan dodatni tylko ilością, bez ACTIVATE', async () => {
    const fake = fakeNow()
    fake.putOffer('20', 'ENDED', 0, iso(-10))
    const out = await make(fake).pushStock([{ offerExternalId: '20', qty: 4 }], 'z-5')
    expect(out.kind).toBe('OK')
    expect(fake.pubActions('ACTIVATE')).toEqual([])
    expect(fake.publicationOf('20')).toBe('ENDED')
    expect(fake.requests).not.toContain('GET /sale/offers')
  })

  it('znacznik, a oferta znowu aktywna (wznowił ktoś inny): zwykła ilość i AKTYWNA (host czyści znacznik)', async () => {
    const fake = fakeNow()
    fake.putOffer('20', 'ACTIVE', 1)
    const out = await make(fake).pushStock([{ offerExternalId: '20', qty: 4, zakonczonaPrzezNasAt: iso(-300) }], 'z-6')
    expect(out.kind).toBe('OK')
    expect(pub(out)).toEqual([['20', 'AKTYWNA']])
    expect(fake.pubCommands.size).toBe(0)
    expect(fake.stock.get('20')).toBe(4)
  })

  it('bezpiecznik: bezKonczenia na aktywnej ofercie = TRWALY z odstaw, bez END i bez zapisu', async () => {
    const fake = fakeNow()
    fake.putOffer('20', 'ACTIVE', 9)
    const out = await make(fake).pushStock([{ offerExternalId: '20', qty: 0, bezKonczenia: true }], 'z-7')
    expect(out.kind).toBe('TRWALY')
    if (out.kind === 'OK') throw new Error()
    expect(out.failedItems).toEqual([{ offerExternalId: '20', kind: 'TRWALY', message: LIMIT_ZAKONCZEN_WYCZERPANY, odstaw: true }])
    expect(fake.writes()).toEqual([])
  })

  it('odmowa Allegro przy END i ACTIVATE: TRWALY z treścią i odstaw (bez pętli ponowień)', async () => {
    const fake = fakeNow()
    fake.putOffer('20', 'ACTIVE', 9)
    fake.putOffer('21', 'ENDED', 0, iso(-5))
    fake.rejectPublication.add('20').add('21')
    const out = await make(fake).pushStock(
      [
        { offerExternalId: '20', qty: 0 },
        { offerExternalId: '21', qty: 2, zakonczonaPrzezNasAt: iso(-5) },
      ],
      'z-8',
    )
    expect(out.kind).toBe('TRWALY')
    if (out.kind === 'OK') throw new Error()
    expect(out.failedItems?.map((f) => [f.offerExternalId, f.odstaw, f.message])).toEqual([
      ['20', true, 'Allegro nie zakończyło oferty: Odmowa zmiany publikacji (atrapa)'],
      ['21', true, 'Allegro nie wznowiło oferty: Odmowa zmiany publikacji (atrapa)'],
    ])
    // odmowa wznowienia ma wpis z powodem (odmowa zakończenia: tylko alert stanu, jak dawniej)
    expect(out.publikacja).toEqual([{ offerExternalId: '21', zmiana: 'WZNOWIENIE_ODMOWA', powod: 'Allegro nie wznowiło oferty: Odmowa zmiany publikacji (atrapa)' }])
  })

  it('ustawienie WYSLIJ_ZERO: jak dawniej ilość 0; Allegro odrzuca na aktywnej (INVALID_OFFER_QUANTITY), bez odczytu statusu', async () => {
    const fake = fakeNow()
    fake.putOffer('20', 'ACTIVE', 9)
    const out = await make(fake, { zapisWlaczony: true, [KLUCZ_STAN_ZEROWY]: STAN_ZEROWY_WYSLIJ_ZERO }).pushStock([{ offerExternalId: '20', qty: 0 }], 'z-9')
    expect(out.kind).toBe('TRWALY')
    if (out.kind === 'OK') throw new Error()
    expect(out.failedItems?.[0]?.message).toBe('Allegro odrzuciło stan oferty: INVALID_OFFER_QUANTITY')
    expect(fake.requests).not.toContain('GET /sale/offers')
  })

  it('błąd odczytu statusu: oferty ze stanem 0 PRZEJSCIOWY, reszta paczki zapisana', async () => {
    const fake = fakeNow()
    fake.putOffer('20', 'ACTIVE', 9)
    fake.base.apiFailures.push({ status: 503 })
    const out = await make(fake).pushStock(
      [
        { offerExternalId: '20', qty: 0 },
        { offerExternalId: '21', qty: 3 },
      ],
      'z-10',
    )
    expect(out.kind).toBe('PRZEJSCIOWY')
    if (out.kind === 'OK') throw new Error()
    expect(out.failedItems?.map((f) => f.offerExternalId)).toEqual(['20'])
    expect(fake.stock.get('21')).toBe(3)
    expect(fake.pubCommands.size).toBe(0)
  })

  it('zakonczonaPozniej: tolerancja 10 min', () => {
    expect(zakonczonaPozniej(iso(5), iso(0))).toBe(false)
    expect(zakonczonaPozniej(iso(11), iso(0))).toBe(true)
    expect(zakonczonaPozniej(null, iso(0))).toBe(false)
  })
})

describe('automatyczne wznawianie ofert zakończonych z braku stanu', () => {
  // odczyt zamówień zaczął się teraz, po zakończeniu ofert w testach (osobne testy na odczyt sprzed zakończenia)
  const W = { wznawiajPoBrakuStanu: true, odczytZamowienAt: iso(0) } as const
  const odczytySzczegolu = (fake: FakeAllegroZapis) => fake.requests.filter((r) => r.startsWith('GET /sale/product-offers/'))

  it('ustawienie konta: pole w manifeście, domyślnie wyłączone; pole oferty wygrywa z kontem', () => {
    expect(ALLEGRO_ZAPIS_MANIFEST.config.find((f) => f.key === KLUCZ_WZNAWIANIE)?.type).toBe('boolean')
    expect(wznawiaPoBrakuStanu({})).toBe(false)
    expect(wznawiaPoBrakuStanu({ [KLUCZ_WZNAWIANIE]: 'true' })).toBe(false)
    expect(wznawiaPoBrakuStanu({ [KLUCZ_WZNAWIANIE]: true })).toBe(true)
    expect(wznawianieOferty(null, { [KLUCZ_WZNAWIANIE]: true })).toBe(true)
    expect(wznawianieOferty(false, { [KLUCZ_WZNAWIANIE]: true })).toBe(false)
    expect(wznawianieOferty(true, {})).toBe(true)
    expect(wznawianieOferty(undefined, {})).toBe(false)
  })

  it('EMPTY_STOCK + flaga: odczyt szczegółu, ilość, potem ACTIVATE, WZNOWIONA_AUTO', async () => {
    const fake = fakeNow()
    fake.putOffer('30', 'ENDED', 0, iso(-600), { endedBy: 'EMPTY_STOCK' })
    const out = await make(fake).pushStock([{ offerExternalId: '30', qty: 72, ...W }], 'a-1')
    expect(out.kind).toBe('OK')
    expect(pub(out)).toEqual([['30', 'WZNOWIONA_AUTO']])
    expect(fake.stock.get('30')).toBe(72)
    expect(fake.publicationOf('30')).toBe('ACTIVE')
    expect(odczytySzczegolu(fake)).toEqual(['GET /sale/product-offers/30'])
    const w = fake.writes()
    const q = w.findIndex((r) => r.includes('offer-quantity-change-commands'))
    expect(q).toBeGreaterThanOrEqual(0)
    expect(q).toBeLessThan(w.findIndex((r) => r.includes('offer-publication-commands')))
    expect(fake.pubActions('ACTIVATE')).toEqual(['30'])
  })

  it('endedBy podany w liście: bez dodatkowego odczytu szczegółu', async () => {
    const fake = fakeNow()
    fake.putOffer('30', 'ENDED', 0, iso(-600), { endedBy: 'EMPTY_STOCK', endedByWLiscie: true })
    const out = await make(fake).pushStock([{ offerExternalId: '30', qty: 5, ...W }], 'a-1b')
    expect(pub(out)).toEqual([['30', 'WZNOWIONA_AUTO']])
    expect(odczytySzczegolu(fake)).toEqual([])
  })

  it('USER + flaga: bez wznowienia nigdy, ilość jak dawniej, ZAKONCZONA_POZA', async () => {
    const fake = fakeNow()
    fake.putOffer('31', 'ENDED', 0, iso(-600), { endedBy: 'USER' })
    const out = await make(fake).pushStock([{ offerExternalId: '31', qty: 9, ...W }], 'a-2')
    expect(out.kind).toBe('OK')
    expect(pub(out)).toEqual([['31', 'ZAKONCZONA_POZA']])
    expect(fake.pubActions('ACTIVATE')).toEqual([])
    expect(fake.publicationOf('31')).toBe('ENDED')
    expect(fake.stock.get('31')).toBe(9)
  })

  it('inne powody zakończenia (ADMIN, EXPIRATION, ERROR, …) + flaga: bez wznowienia', async () => {
    const fake = fakeNow()
    const powody = ['ADMIN', 'EXPIRATION', 'PRODUCT_DETACHMENT', 'ERROR', 'VISIBILITY']
    powody.forEach((p, i) => fake.putOffer(String(40 + i), 'ENDED', 0, iso(-60), { endedBy: p }))
    const out = await make(fake).pushStock(
      powody.map((_, i) => ({ offerExternalId: String(40 + i), qty: 3, ...W })),
      'a-2b',
    )
    expect(out.kind).toBe('OK')
    expect(pub(out).map(([, z]) => z)).toEqual(powody.map(() => 'ZAKONCZONA_POZA'))
    expect(fake.pubCommands.size).toBe(0)
  })

  it('źródło nie podaje endedBy: bez wznowienia, ilość, ZAKONCZONA_NIEZNANE', async () => {
    const fake = fakeNow()
    fake.putOffer('32', 'ENDED', 0, iso(-600))
    const out = await make(fake).pushStock([{ offerExternalId: '32', qty: 4, ...W }], 'a-3')
    expect(out.kind).toBe('OK')
    expect(pub(out)).toEqual([['32', 'ZAKONCZONA_NIEZNANE']])
    expect(fake.pubCommands.size).toBe(0)
    expect(fake.stock.get('32')).toBe(4)
  })

  it('szczegółu oferty nie ma (404): bez wznowienia, ZAKONCZONA_NIEZNANE', async () => {
    const fake = fakeNow()
    fake.putOffer('33', 'ENDED', 0, iso(-600), { endedBy: 'EMPTY_STOCK' })
    fake.base.productOffers.delete('33')
    const out = await make(fake).pushStock([{ offerExternalId: '33', qty: 4, ...W }], 'a-3b')
    expect(pub(out)).toEqual([['33', 'ZAKONCZONA_NIEZNANE']])
    expect(fake.pubCommands.size).toBe(0)
  })

  it('błąd odczytu szczegółu: pozycja PRZEJSCIOWY z zapisaną ilością (bez wznowienia), reszta paczki zapisana', async () => {
    const fake = fakeNow()
    fake.putOffer('34', 'ENDED', 0, iso(-600), { endedBy: 'EMPTY_STOCK' })
    fake.base.productOffers.set('34', 503)
    const out = await make(fake).pushStock(
      [
        { offerExternalId: '34', qty: 4, ...W },
        { offerExternalId: '35', qty: 6 },
      ],
      'a-3c',
    )
    expect(out.kind).toBe('PRZEJSCIOWY')
    if (out.kind === 'OK') throw new Error()
    expect(out.failedItems?.map((f) => f.offerExternalId)).toEqual(['34'])
    expect(out.failedItems?.[0]?.message).toContain('nie wiadomo, kto zakończył')
    expect(fake.stock.get('35')).toBe(6)
    // oferta zakończona: ilość jak przed wznawianiem (nie sprzedaje), wznowienie przy ponowieniu
    expect(fake.stock.get('34')).toBe(4)
    expect(fake.pubCommands.size).toBe(0)
  })

  it('EMPTY_STOCK bez flagi: jak dawniej, sama ilość, bez odczytu publikacji', async () => {
    const fake = fakeNow()
    fake.putOffer('36', 'ENDED', 0, iso(-600), { endedBy: 'EMPTY_STOCK' })
    const out = await make(fake).pushStock([{ offerExternalId: '36', qty: 4 }], 'a-4')
    expect(out.kind).toBe('OK')
    expect(out.publikacja).toBeUndefined()
    expect(fake.publicationOf('36')).toBe('ENDED')
    expect(fake.requests).not.toContain('GET /sale/offers')
    expect(odczytySzczegolu(fake)).toEqual([])
  })

  it('stan 0 z flagą: bez wznowienia (oferta zakończona zostaje, aktywna kończy się jak dawniej)', async () => {
    const fake = fakeNow()
    fake.putOffer('37', 'ENDED', 0, iso(-600), { endedBy: 'EMPTY_STOCK' })
    fake.putOffer('38', 'ACTIVE', 2)
    const out = await make(fake).pushStock(
      [
        { offerExternalId: '37', qty: 0, ...W },
        { offerExternalId: '38', qty: 0, ...W },
      ],
      'a-5',
    )
    expect(out.kind).toBe('OK')
    expect(pub(out)).toEqual([
      ['37', 'JUZ_ZAKONCZONA'],
      ['38', 'ZAKONCZONA'],
    ])
    expect(fake.pubActions('ACTIVATE')).toEqual([])
    expect(odczytySzczegolu(fake)).toEqual([])
  })

  it('oferta aktywna albo szkic z flagą: sama ilość, szkicu nie publikujemy', async () => {
    const fake = fakeNow()
    fake.putOffer('50', 'ACTIVE', 1)
    fake.putOffer('51', 'INACTIVE', 0)
    const out = await make(fake).pushStock(
      [
        { offerExternalId: '50', qty: 3, ...W },
        { offerExternalId: '51', qty: 3, ...W },
      ],
      'a-6',
    )
    expect(out.kind).toBe('OK')
    expect(out.publikacja).toBeUndefined()
    expect(fake.pubCommands.size).toBe(0)
    expect(fake.publicationOf('51')).toBe('INACTIVE')
    expect(fake.stock.get('50')).toBe(3)
    expect(odczytySzczegolu(fake)).toEqual([])
  })

  it('konto z WYSLIJ_ZERO: flaga działa także bez kończenia przy stanie 0', async () => {
    const fake = fakeNow()
    fake.putOffer('30', 'ENDED', 0, iso(-600), { endedBy: 'EMPTY_STOCK' })
    const out = await make(fake, { zapisWlaczony: true, [KLUCZ_STAN_ZEROWY]: STAN_ZEROWY_WYSLIJ_ZERO }).pushStock([{ offerExternalId: '30', qty: 2, ...W }], 'a-7')
    expect(pub(out)).toEqual([['30', 'WZNOWIONA_AUTO']])
    expect(fake.publicationOf('30')).toBe('ACTIVE')
  })

  it('oferta zakończona przez nas, potem wznowiona i zakończona przez Allegro z braku stanu: z flagą wznawia, bez flagi nie', async () => {
    const zFlaga = fakeNow()
    zFlaga.putOffer('60', 'ENDED', 0, iso(-10), { endedBy: 'EMPTY_STOCK' })
    const a = await make(zFlaga).pushStock([{ offerExternalId: '60', qty: 4, zakonczonaPrzezNasAt: iso(-130), ...W }], 'a-8')
    expect(pub(a)).toEqual([['60', 'WZNOWIONA_AUTO']])
    const bezFlagi = fakeNow()
    bezFlagi.putOffer('60', 'ENDED', 0, iso(-10), { endedBy: 'EMPTY_STOCK' })
    const b = await make(bezFlagi).pushStock([{ offerExternalId: '60', qty: 4, zakonczonaPrzezNasAt: iso(-130) }], 'a-8')
    expect(pub(b)).toEqual([['60', 'ZAKONCZONA_POZA']])
    expect(bezFlagi.writes()).toEqual([])
  })

  it('oferta zakończona przez nas z flagą: zwykłe wznowienie (WZNOWIONA), bez odczytu szczegółu', async () => {
    const fake = fakeNow()
    fake.putOffer('61', 'ENDED', 0, iso(-30), { endedBy: 'USER' })
    const out = await make(fake).pushStock([{ offerExternalId: '61', qty: 4, zakonczonaPrzezNasAt: iso(-29), ...W }], 'a-9')
    expect(pub(out)).toEqual([['61', 'WZNOWIONA']])
    expect(odczytySzczegolu(fake)).toEqual([])
  })

  it('odmowa Allegro przy automatycznym wznowieniu: TRWALY z odstaw (rdzeń wysyła alert z numerem oferty)', async () => {
    const fake = fakeNow()
    fake.putOffer('62', 'ENDED', 0, iso(-600), { endedBy: 'EMPTY_STOCK' })
    fake.rejectPublication.add('62')
    const out = await make(fake).pushStock([{ offerExternalId: '62', qty: 4, ...W }], 'a-10')
    expect(out.kind).toBe('TRWALY')
    if (out.kind === 'OK') throw new Error()
    expect(out.failedItems).toEqual([{ offerExternalId: '62', kind: 'TRWALY', message: 'Allegro nie wznowiło oferty: Odmowa zmiany publikacji (atrapa)', odstaw: true }])
    expect(pub(out)).toEqual([['62', 'WZNOWIENIE_ODMOWA']])
  })

  it('nieudana ilość: bez ACTIVATE w tym przebiegu', async () => {
    const fake = fakeNow()
    fake.putOffer('63', 'ENDED', 0, iso(-600), { endedBy: 'EMPTY_STOCK' })
    fake.rejectOffers.add('63')
    const out = await make(fake).pushStock([{ offerExternalId: '63', qty: 4, ...W }], 'a-11')
    expect(out.kind).toBe('TRWALY')
    expect(fake.pubCommands.size).toBe(0)
  })

  it('zapis wyłączony na koncie (wyłącznik): nic nie wychodzi, także odczyty publikacji', async () => {
    const fake = fakeNow()
    fake.putOffer('30', 'ENDED', 0, iso(-600), { endedBy: 'EMPTY_STOCK' })
    const out = await make(fake, {}).pushStock([{ offerExternalId: '30', qty: 4, ...W }], 'a-12')
    expect(out).toEqual({ kind: 'TRWALY', reference: 'a-12', message: ZAPIS_WYLACZONY })
    expect(fake.requests.filter((r) => !r.startsWith('POST /auth'))).toEqual([])
  })
})

describe('osłony automatycznego wznawiania', () => {
  const W = { wznawiajPoBrakuStanu: true, odczytZamowienAt: iso(0) } as const
  const odczytySzczegolu = (fake: FakeAllegroZapis) => fake.requests.filter((r) => r.startsWith('GET /sale/product-offers/'))
  const bledy = (out: WriteOutcome) => (out.kind === 'OK' ? [] : (out.failedItems ?? []).map((f) => [f.offerExternalId, f.kind]))

  it('odczytPoZakonczeniu: tylko odczyt zamówień, który zaczął się po zakończeniu; brak daty = nie', () => {
    expect(odczytPoZakonczeniu(iso(-5), iso(-1))).toBe(true)
    expect(odczytPoZakonczeniu(iso(-1), iso(-5))).toBe(false)
    expect(odczytPoZakonczeniu(iso(-1), iso(-1))).toBe(false)
    expect(odczytPoZakonczeniu(null, iso(0))).toBe(false)
    expect(odczytPoZakonczeniu(iso(-5), undefined)).toBe(false)
    expect(odczytPoZakonczeniu('zła data', iso(0))).toBe(false)
  })

  it('spadek stanu tuż po zakończeniu przez Allegro, przed odczytem zamówień: ilość bez ACTIVATE, PRZEJSCIOWY; po odczycie wznowienie', async () => {
    // Allegro sprzedało ostatnie sztuki o -1 min i zakończyło ofertę; ostatni odczyt zamówień zaczął się o -3 min, więc
    // stan 2 nie uwzględnia tej sprzedaży (zapis spadku idzie od razu, bez czekania na odczyt)
    const fake = fakeNow()
    fake.putOffer('70', 'ENDED', 0, iso(-1), { endedBy: 'EMPTY_STOCK' })
    const a = make(fake)
    const przed = await a.pushStock([{ offerExternalId: '70', qty: 2, wznawiajPoBrakuStanu: true, odczytZamowienAt: iso(-3) }], 'o-1')
    expect(przed.kind).toBe('PRZEJSCIOWY')
    if (przed.kind === 'OK') throw new Error()
    // odłożone, nie nieudane: host ponawia bez liczenia próby i bez wpływu na zdrowie kanału
    expect(przed.failedItems).toEqual([{ offerExternalId: '70', kind: 'PRZEJSCIOWY', message: WZNOWIENIE_PO_ODCZYCIE_ZAMOWIEN, odlozone: true }])
    expect(przed.publikacja ?? []).toEqual([])
    expect(fake.pubCommands.size).toBe(0)
    expect(fake.publicationOf('70')).toBe('ENDED')
    expect(fake.stock.get('70')).toBe(2)
    // bez czasu odczytu zamówień (konto bez udanego odczytu) też bez wznowienia, także w zapisie wymuszonym
    const bez = await a.pushStock([{ offerExternalId: '70', qty: 2, wznawiajPoBrakuStanu: true }], 'o-1b')
    expect(bez.kind).toBe('PRZEJSCIOWY')
    expect(fake.pubCommands.size).toBe(0)
    // ponowienie po odczycie zamówień, który zaczął się po zakończeniu: wznowienie
    const po = await a.pushStock([{ offerExternalId: '70', qty: 1, wznawiajPoBrakuStanu: true, odczytZamowienAt: iso(1) }], 'o-2')
    expect(po.kind).toBe('OK')
    expect(pub(po)).toEqual([['70', 'WZNOWIONA_AUTO']])
    expect(fake.publicationOf('70')).toBe('ACTIVE')
  })

  it('nieodczytana lista ofert (503): pozycje z samą flagą dostają ilość (PRZEJSCIOWY, bez ACTIVATE), stan 0 bez zapisu jak dawniej', async () => {
    const fake = fakeNow()
    fake.putOffer('71', 'ENDED', 0, iso(-600), { endedBy: 'EMPTY_STOCK' })
    fake.putOffer('72', 'ACTIVE', 9)
    fake.putOffer('73', 'ACTIVE', 4)
    fake.base.apiFailures.push({ status: 503 })
    const out = await make(fake).pushStock(
      [
        { offerExternalId: '71', qty: 5, ...W },
        { offerExternalId: '72', qty: 3, ...W },
        { offerExternalId: '73', qty: 0, ...W },
      ],
      'l-1',
    )
    expect(out.kind).toBe('PRZEJSCIOWY')
    expect(bledy(out).sort()).toEqual([
      ['71', 'PRZEJSCIOWY'],
      ['72', 'PRZEJSCIOWY'],
      ['73', 'PRZEJSCIOWY'],
    ])
    if (out.kind === 'OK') throw new Error()
    expect(out.failedItems?.find((f) => f.offerExternalId === '72')?.message).toContain('liczba sztuk zapisana, status oferty Allegro nieodczytany')
    // spadek stanu aktywnej oferty wyszedł mimo błędu odczytu listy; oferta ze stanem 0 bez zapisu (bez statusu nie wiadomo, czy kończyć)
    expect(fake.stock.get('72')).toBe(3)
    expect(fake.stock.get('71')).toBe(5)
    expect(fake.stock.get('73')).toBe(4)
    expect(fake.pubCommands.size).toBe(0)
  })

  it('429 na liście ofert: czas ponowienia z Allegro przechodzi do pozycji', async () => {
    const fake = fakeNow()
    fake.putOffer('74', 'ACTIVE', 9)
    fake.base.apiFailures.push({ status: 429, retryAfter: '120' })
    const out = await make(fake).pushStock([{ offerExternalId: '74', qty: 3, ...W }], 'l-2')
    if (out.kind === 'OK') throw new Error('oczekiwany błąd')
    expect(out.failedItems?.[0]).toMatchObject({ offerExternalId: '74', kind: 'PRZEJSCIOWY', retryAfterMs: 120_000 })
    expect(fake.stock.get('74')).toBe(3)
  })

  it('429 na szczególe oferty: seria przerwana po pierwszym, reszta bez pytania; ilości zapisane, bez ACTIVATE', async () => {
    const fake = fakeNow()
    for (const id of ['80', '81', '82']) fake.putOffer(id, 'ENDED', 0, iso(-600), { endedBy: 'EMPTY_STOCK' })
    fake.base.productOffers.set('80', 429)
    const out = await make(fake).pushStock(
      ['80', '81', '82'].map((id) => ({ offerExternalId: id, qty: 4, ...W })),
      's-1',
    )
    expect(out.kind).toBe('PRZEJSCIOWY')
    expect(odczytySzczegolu(fake)).toEqual(['GET /sale/product-offers/80'])
    expect(bledy(out)).toEqual([
      ['80', 'PRZEJSCIOWY'],
      ['81', 'PRZEJSCIOWY'],
      ['82', 'PRZEJSCIOWY'],
    ])
    if (out.kind === 'OK') throw new Error()
    expect(out.failedItems?.[1]?.message).toContain('odczyty przerwane po błędzie')
    expect(out.failedItems?.every((f) => f.retryAfterMs === 60_000)).toBe(true)
    expect(['80', '81', '82'].map((id) => fake.stock.get(id))).toEqual([4, 4, 4])
    expect(fake.pubCommands.size).toBe(0)
  })

  it(`limit ${ODCZYTY_SZCZEGOLU_LIMIT} odczytów szczegółu na paczkę: reszta PRZEJSCIOWY (następny przebieg)`, async () => {
    const fake = fakeNow()
    const ids = Array.from({ length: ODCZYTY_SZCZEGOLU_LIMIT + 2 }, (_, i) => String(1000 + i))
    for (const id of ids) fake.putOffer(id, 'ENDED', 0, iso(-600), { endedBy: 'USER' })
    const out = await make(fake).pushStock(
      ids.map((id) => ({ offerExternalId: id, qty: 2, ...W })),
      's-2',
    )
    expect(odczytySzczegolu(fake)).toHaveLength(ODCZYTY_SZCZEGOLU_LIMIT)
    expect(bledy(out)).toEqual(ids.slice(ODCZYTY_SZCZEGOLU_LIMIT).map((id) => [id, 'PRZEJSCIOWY']))
    expect(pub(out)).toHaveLength(ODCZYTY_SZCZEGOLU_LIMIT)
  })

  it('werdykt „nie wznawiać” zapamiętany przy tym samym endedAt: bez odczytu szczegółu i bez wpisu; inne endedAt = odczyt', async () => {
    const fake = fakeNow()
    fake.putOffer('83', 'ENDED', 0, iso(-600), { endedBy: 'USER' })
    const a = make(fake)
    const pierwszy = await a.pushStock([{ offerExternalId: '83', qty: 3, ...W }], 'v-1')
    expect(pierwszy.publikacja).toEqual([{ offerExternalId: '83', zmiana: 'ZAKONCZONA_POZA', endedAt: iso(-600) }])
    const zPamieci = await a.pushStock([{ offerExternalId: '83', qty: 2, ...W, bezWznowieniaEndedAt: iso(-600) }], 'v-2')
    expect(zPamieci.kind).toBe('OK')
    expect(zPamieci.publikacja).toBeUndefined()
    expect(fake.stock.get('83')).toBe(2)
    expect(odczytySzczegolu(fake)).toHaveLength(1)
    // oferta zakończona ponownie (inne endedAt): werdykt nieaktualny, odczyt szczegółu
    fake.putOffer('83', 'ENDED', 0, iso(-5), { endedBy: 'EMPTY_STOCK' })
    const nowe = await a.pushStock([{ offerExternalId: '83', qty: 2, ...W, bezWznowieniaEndedAt: iso(-600) }], 'v-3')
    expect(pub(nowe)).toEqual([['83', 'WZNOWIONA_AUTO']])
    expect(odczytySzczegolu(fake)).toHaveLength(2)
  })

  it('znacznik „zakończona przez nas” + oferta zakończona później ręcznie (USER) + flaga: bez ilości i bez wznowienia', async () => {
    const fake = fakeNow()
    fake.putOffer('84', 'ENDED', 0, iso(-10), { endedBy: 'USER' })
    const out = await make(fake).pushStock([{ offerExternalId: '84', qty: 4, zakonczonaPrzezNasAt: iso(-130), ...W }], 'u-1')
    expect(out.kind).toBe('OK')
    expect(pub(out)).toEqual([['84', 'ZAKONCZONA_POZA']])
    expect(odczytySzczegolu(fake)).toEqual(['GET /sale/product-offers/84'])
    expect(fake.writes()).toEqual([])
    expect(fake.publicationOf('84')).toBe('ENDED')
  })

  it('ACTIVATE w toku (Allegro przetwarza asynchronicznie): WZNOWIONA_AUTO od razu, PRZEJSCIOWY; ponowienie bez drugiej komendy', async () => {
    const fake = fakeNow()
    fake.aktywacjaZOpoznieniem = true
    fake.pendingPollsPublikacji = 10
    fake.putOffer('85', 'ENDED', 0, iso(-600), { endedBy: 'EMPTY_STOCK' })
    const a = make(fake)
    const out = await a.pushStock([{ offerExternalId: '85', qty: 6, ...W }], 'w-1')
    expect(out.kind).toBe('PRZEJSCIOWY')
    expect(pub(out)).toEqual([['85', 'WZNOWIONA_AUTO']])
    if (out.kind === 'OK') throw new Error()
    expect(out.failedItems?.[0]?.message).toContain('jeszcze przetwarza komendę publikacji (ACTIVATE)')
    expect(fake.publicationOf('85')).toBe('ACTIVATING')
    // ponowienie tej samej paczki: oferta ACTIVATING = sama ilość, bez nowej komendy i bez drugiego wpisu
    const znowu = await a.pushStock([{ offerExternalId: '85', qty: 6, ...W }], 'w-1')
    expect(znowu.kind).toBe('OK')
    expect(znowu.publikacja).toBeUndefined()
    expect(fake.pubActions('ACTIVATE')).toEqual(['85'])
  })

  it('dobowy limit wznowień: ponad limit WZNOWIENIE_LIMIT (sama ilość), w limicie wznowienie; bez opcji bez limitu', async () => {
    const fake = fakeNow()
    for (const id of ['86', '87']) fake.putOffer(id, 'ENDED', 0, iso(-600), { endedBy: 'EMPTY_STOCK' })
    const out = await make(fake).pushStock(
      ['87', '86'].map((id) => ({ offerExternalId: id, qty: 3, ...W })),
      'x-1',
      { wznowienZostalo: 1 },
    )
    expect(out.kind).toBe('OK')
    expect(pub(out).sort()).toEqual([
      ['86', 'WZNOWIONA_AUTO'],
      ['87', 'WZNOWIENIE_LIMIT'],
    ])
    expect(fake.pubActions('ACTIVATE')).toEqual(['86'])
    expect(fake.stock.get('87')).toBe(3)
    expect(fake.publicationOf('87')).toBe('ENDED')
    const zero = fakeNow()
    zero.putOffer('88', 'ENDED', 0, iso(-600), { endedBy: 'EMPTY_STOCK' })
    const z = await make(zero).pushStock([{ offerExternalId: '88', qty: 3, ...W }], 'x-2', { wznowienZostalo: 0 })
    expect(pub(z)).toEqual([['88', 'WZNOWIENIE_LIMIT']])
    expect(zero.pubCommands.size).toBe(0)
  })

  it('ustawienie konta „limitWznowienDoba”: pole w manifeście, domyślnie jak limit zakończeń', () => {
    expect(ALLEGRO_ZAPIS_MANIFEST.config.find((f) => f.key === KLUCZ_LIMIT_WZNOWIEN)?.type).toBe('number')
    expect(limitWznowien({})).toBe(limitZakonczen({}))
    expect(limitWznowien({ [KLUCZ_LIMIT_WZNOWIEN]: '7' })).toBe(7)
    expect(limitWznowien({ [KLUCZ_LIMIT_WZNOWIEN]: 0 })).toBe(0)
    expect(limitWznowien({ [KLUCZ_LIMIT_WZNOWIEN]: 'dużo' })).toBe(100)
  })
})

describe('wpis przy wznowieniu w toku i „Wznów teraz”', () => {
  const R = { wznowRecznie: true, odczytZamowienAt: iso(0) }

  it('wznowienie oferty zakończonej przez Kompletor w toku: WZNOWIONA z wToku (wpis od razu), ponowienie AKTYWNA', async () => {
    const fake = fakeNow()
    fake.aktywacjaZOpoznieniem = true
    fake.pendingPollsPublikacji = 10
    fake.putOffer('90', 'ENDED', 0, iso(-30))
    const a = make(fake)
    const out = await a.pushStock([{ offerExternalId: '90', qty: 3, zakonczonaPrzezNasAt: iso(-29) }], 'n-1')
    expect(out.kind).toBe('PRZEJSCIOWY')
    expect(out.publikacja).toEqual([{ offerExternalId: '90', zmiana: 'WZNOWIONA', wToku: true }])
    const znowu = await a.pushStock([{ offerExternalId: '90', qty: 3, zakonczonaPrzezNasAt: iso(-29) }], 'n-1')
    expect(pub(znowu)).toEqual([['90', 'AKTYWNA']])
    expect(fake.pubActions('ACTIVATE')).toEqual(['90'])
  })

  it('„Wznów teraz” na ofercie zakończonej ręcznie (USER): ilość, potem ACTIVATE, bez odczytu szczegółu, WZNOWIONA_RECZNIE', async () => {
    const fake = fakeNow()
    fake.putOffer('91', 'ENDED', 5, iso(-600), { endedBy: 'USER' })
    const out = await make(fake).pushStock([{ offerExternalId: '91', qty: 5, ...R }], 'r-1')
    expect(out.kind).toBe('OK')
    expect(pub(out)).toEqual([['91', 'WZNOWIONA_RECZNIE']])
    expect(fake.publicationOf('91')).toBe('ACTIVE')
    expect(fake.stock.get('91')).toBe(5)
    expect(fake.requests.filter((r) => r.includes('/sale/product-offers/'))).toEqual([])
  })

  it('„Wznów teraz” nie liczy się do dobowego limitu automatycznych wznowień', async () => {
    const fake = fakeNow()
    fake.putOffer('92', 'ENDED', 0, iso(-600), { endedBy: 'USER' })
    const out = await make(fake).pushStock([{ offerExternalId: '92', qty: 2, ...R }], 'r-2', { wznowienZostalo: 0 })
    expect(pub(out)).toEqual([['92', 'WZNOWIONA_RECZNIE']])
    expect(fake.publicationOf('92')).toBe('ACTIVE')
  })

  it('„Wznów teraz” na ofercie aktywnej, szkicu, spoza listy i przy stanie 0: WZNOWIENIE_RECZNE_ZBEDNE, bez ACTIVATE', async () => {
    const fake = fakeNow()
    fake.putOffer('93', 'ACTIVE', 1)
    fake.putOffer('94', 'INACTIVE', 1)
    fake.putOffer('95', 'ENDED', 0, iso(-600), { endedBy: 'USER' })
    const out = await make(fake).pushStock(
      [
        { offerExternalId: '93', qty: 4, ...R },
        { offerExternalId: '94', qty: 4, ...R },
        { offerExternalId: '96', qty: 4, ...R },
        { offerExternalId: '95', qty: 0, ...R },
      ],
      'r-3',
    )
    expect(pub(out).filter(([, z]) => z === 'WZNOWIENIE_RECZNE_ZBEDNE').map(([id]) => id).sort()).toEqual(['93', '94', '95', '96'])
    expect(fake.pubActions('ACTIVATE')).toEqual([])
    expect(fake.publicationOf('94')).toBe('INACTIVE')
  })

  it('„Wznów teraz” przed odczytem zamówień po zakończeniu: ilość bez ACTIVATE, PRZEJSCIOWY (zlecenie czeka)', async () => {
    const fake = fakeNow()
    fake.putOffer('97', 'ENDED', 0, iso(-5), { endedBy: 'EMPTY_STOCK' })
    const out = await make(fake).pushStock([{ offerExternalId: '97', qty: 2, wznowRecznie: true, odczytZamowienAt: iso(-10) }], 'r-4')
    expect(out.kind).toBe('PRZEJSCIOWY')
    expect(out.publikacja).toBeUndefined()
    expect(fake.pubActions('ACTIVATE')).toEqual([])
    expect(fake.stock.get('97')).toBe(2)
  })

  it('„Wznów teraz” w toku: WZNOWIONA_RECZNIE z wToku; odmowa Allegro: TRWALY z odstaw', async () => {
    const fake = fakeNow()
    fake.aktywacjaZOpoznieniem = true
    fake.pendingPollsPublikacji = 10
    fake.putOffer('98', 'ENDED', 0, iso(-600), { endedBy: 'USER' })
    const out = await make(fake).pushStock([{ offerExternalId: '98', qty: 1, ...R }], 'r-5')
    expect(out.publikacja).toEqual([{ offerExternalId: '98', zmiana: 'WZNOWIONA_RECZNIE', wToku: true }])
    const f2 = fakeNow()
    f2.putOffer('99', 'ENDED', 0, iso(-600), { endedBy: 'USER' })
    f2.rejectOffers.add('99')
    const odm = await make(f2).pushStock([{ offerExternalId: '99', qty: 1, ...R }], 'r-6')
    expect(odm.kind).toBe('TRWALY')
    if (odm.kind === 'OK') throw new Error()
    expect(odm.failedItems?.[0]).toMatchObject({ offerExternalId: '99', kind: 'TRWALY' })
  })
})

describe('poprawki r1: odmowa po czasie, brak chwili zakończenia, kształt odpowiedzi Allegro', () => {
  it('„Wznów teraz” bez `endedAt` na liście: bez żadnego odczytu zamówień PRZEJSCIOWY (bez ACTIVATE), z odczytem wznawia', async () => {
    const fake = fakeNow()
    fake.putOffer('70', 'ENDED', 0, undefined, { endedBy: 'USER' })
    const bez = await make(fake).pushStock([{ offerExternalId: '70', qty: 2, wznowRecznie: true }], 'b-1')
    expect(bez.kind).toBe('PRZEJSCIOWY')
    expect(fake.pubActions('ACTIVATE')).toEqual([])
    const z = await make(fake).pushStock([{ offerExternalId: '70', qty: 2, wznowRecznie: true, odczytZamowienAt: iso(-60) }], 'b-2')
    expect(pub(z)).toEqual([['70', 'WZNOWIONA_RECZNIE']])
  })

  it('zwykłe i automatyczne wznowienie: odmowa Allegro daje WZNOWIENIE_ODMOWA z powodem; „Wznów teraz” bez niej (host rozpoznaje sam)', async () => {
    const fake = fakeNow()
    fake.putOffer('71', 'ENDED', 0, iso(-30))
    fake.putOffer('72', 'ENDED', 0, iso(-600), { endedBy: 'USER' })
    fake.rejectPublication.add('71').add('72')
    const out = await make(fake).pushStock(
      [
        { offerExternalId: '71', qty: 3, zakonczonaPrzezNasAt: iso(-29) },
        { offerExternalId: '72', qty: 3, wznowRecznie: true, odczytZamowienAt: iso(0) },
      ],
      'o-1',
    )
    expect(out.kind).toBe('TRWALY')
    const odm = (out.publikacja ?? []).filter((z) => z.zmiana === 'WZNOWIENIE_ODMOWA')
    expect(odm.map((z) => z.offerExternalId)).toEqual(['71'])
    expect(odm[0]?.powod).toContain('Odmowa zmiany publikacji')
  })

  it('kształt Allegro: GET komendy z `taskCount.total = 0` tuż po PUT = w toku, potem wynik; powtórny PUT 422 = odczyt wyniku, nie odmowa', async () => {
    const fake = fakeNow()
    fake.pubZeroTotalReads = 2
    fake.pendingPollsPublikacji = 0
    fake.putOffer('73', 'ENDED', 0, iso(-30))
    const out = await make(fake).pushStock([{ offerExternalId: '73', qty: 1, zakonczonaPrzezNasAt: iso(-29) }], 'k-1')
    expect(pub(out)).toEqual([['73', 'WZNOWIONA']])
    const f2 = fakeNow()
    f2.aktywacjaZOpoznieniem = true
    f2.pendingPollsPublikacji = 10
    f2.repeatPutStatusPublikacji = 422
    f2.putOffer('74', 'ENDED', 0, iso(-30))
    const a = make(f2)
    const w = await a.pushStock([{ offerExternalId: '74', qty: 1, zakonczonaPrzezNasAt: iso(-29) }], 'k-2')
    expect(w.publikacja).toEqual([{ offerExternalId: '74', zmiana: 'WZNOWIONA', wToku: true }])
    f2.dokonczPublikacje()
    // ten sam commandId (ta sama referencja): Allegro odpowiada 422, komendę zna, więc wynik zamiast odstawienia
    f2.putOffer('74', 'ENDED', 1, iso(-30))
    const p = await a.pushStock([{ offerExternalId: '74', qty: 1, zakonczonaPrzezNasAt: iso(-29) }], 'k-2')
    expect(p.kind).toBe('OK')
    expect(pub(p)).toEqual([['74', 'WZNOWIONA']])
  })
})

describe('W4: identyfikator komendy z tożsamości próby, nie z samej treści paczki', () => {
  const R = { wznowRecznie: true, odczytZamowienAt: iso(0) }

  it('A: „Wznów teraz” po odmowie i poprawce oferty: drugie kliknięcie wysyła NOWĄ komendę i wznawia', async () => {
    const fake = fakeNow()
    fake.putOffer('41', 'ENDED', 0, iso(-600), { endedBy: 'USER' })
    fake.rejectPublication.add('41')
    const a = make(fake)
    // job odstawiony po odmowie zostaje ten sam (ta sama `probaAt`), nowe jest tylko zlecenie
    const odm = await a.pushStock([{ offerExternalId: '41', qty: 4, probaAt: iso(-30), wznowRecznieAt: iso(-20), ...R }], 'a-1')
    expect(odm.kind).toBe('TRWALY')
    fake.rejectPublication.delete('41') // sprzedawca poprawił ofertę w Allegro
    const out = await a.pushStock([{ offerExternalId: '41', qty: 4, probaAt: iso(-30), wznowRecznieAt: iso(-1), ...R }], 'a-1')
    expect(out.kind).toBe('OK')
    expect(pub(out)).toEqual([['41', 'WZNOWIONA_RECZNIE']])
    expect(fake.pubActions('ACTIVATE')).toEqual(['41', '41'])
    expect(fake.publicationOf('41')).toBe('ACTIVE')
  })

  it('B: wznowiona, zakończona ręcznie, ponowne „Wznów teraz” przy tym samym stanie: nowa komenda, nie stary sukces', async () => {
    const fake = fakeNow()
    fake.putOffer('42', 'ENDED', 0, iso(-600), { endedBy: 'USER' })
    const a = make(fake)
    expect(pub(await a.pushStock([{ offerExternalId: '42', qty: 4, wznowRecznieAt: iso(-30), ...R }], 'b-1'))).toEqual([['42', 'WZNOWIONA_RECZNIE']])
    fake.putOffer('42', 'ENDED', 4, iso(-10), { endedBy: 'USER' })
    const out = await a.pushStock([{ offerExternalId: '42', qty: 4, wznowRecznieAt: iso(-1), ...R }], 'b-1')
    expect(pub(out)).toEqual([['42', 'WZNOWIONA_RECZNIE']])
    expect(fake.pubActions('ACTIVATE')).toEqual(['42', '42'])
    expect(fake.publicationOf('42')).toBe('ACTIVE')
  })

  it('B (automat): nowe zakończenie z braku stanu (nowszy endedAt) przy tej samej treści paczki = nowa komenda ACTIVATE', async () => {
    const fake = fakeNow()
    const W = { wznawiajPoBrakuStanu: true, odczytZamowienAt: iso(0) }
    fake.putOffer('43', 'ENDED', 0, iso(-600), { endedBy: 'EMPTY_STOCK' })
    const a = make(fake)
    expect(pub(await a.pushStock([{ offerExternalId: '43', qty: 2, ...W }], 'b-2'))).toEqual([['43', 'WZNOWIONA_AUTO']])
    fake.putOffer('43', 'ENDED', 2, iso(-5), { endedBy: 'EMPTY_STOCK' }) // liczba sztuk z poprzedniej ilości zostaje na ofercie
    const out = await a.pushStock([{ offerExternalId: '43', qty: 2, ...W }], 'b-2')
    expect(pub(out)).toEqual([['43', 'WZNOWIONA_AUTO']])
    expect(fake.pubActions('ACTIVATE')).toEqual(['43', '43'])
    expect(fake.publicationOf('43')).toBe('ACTIVE')
  })

  it('C: ta sama paczka, inna lista ofert w ACTIVATE: osobna komenda; oferta spoza zadań skończonej komendy nigdy nie jest sukcesem', async () => {
    const fake = fakeNow()
    fake.putOffer('44', 'ENDED', 0, iso(-30), { endedBy: 'EMPTY_STOCK' })
    fake.putOffer('45', 'ENDED', 0, iso(-30))
    const a = make(fake)
    // przebieg 1: 44 czeka na odczyt zamówień po zakończeniu (bez ACTIVATE), 45 (nasza) idzie w ACTIVATE
    const p1 = [
      { offerExternalId: '44', qty: 2, wznawiajPoBrakuStanu: true, odczytZamowienAt: iso(-60) },
      { offerExternalId: '45', qty: 3, zakonczonaPrzezNasAt: iso(-29) },
    ]
    await a.pushStock(p1, 'c-1')
    expect(fake.publicationOf('45')).toBe('ACTIVE')
    expect(fake.publicationOf('44')).toBe('ENDED')
    // przebieg 2: ta sama treść paczki, 44 przechodzi osłonę: ACTIVATE [44] to inna komenda niż ACTIVATE [45]
    const p2 = [
      { offerExternalId: '44', qty: 2, wznawiajPoBrakuStanu: true, odczytZamowienAt: iso(0) },
      { offerExternalId: '45', qty: 3, zakonczonaPrzezNasAt: iso(-29) },
    ]
    const out = await a.pushStock(p2, 'c-1')
    expect(pub(out)).toEqual(expect.arrayContaining([['44', 'WZNOWIONA_AUTO']]))
    expect(fake.publicationOf('44')).toBe('ACTIVE')
    expect(fake.pubCommands.size).toBe(2)
    // skończona komenda pod identyfikatorem, w której zadaniach oferty nie ma: PRZEJSCIOWY, bez wpisu „wznowiona”
    const f2 = fakeNow()
    f2.putOffer('46', 'ENDED', 0, iso(-30))
    f2.pubCommands.set(deriveReference(['c-2', 'allegro-publikacja', 'ACTIVATE', 0, `46@@@${iso(-30)}`]), { action: 'ACTIVATE', offers: ['47'], polls: 0, failed: new Map() })
    const obca = await make(f2).pushStock([{ offerExternalId: '46', qty: 1, zakonczonaPrzezNasAt: iso(-29) }], 'c-2')
    expect(obca.kind).toBe('PRZEJSCIOWY')
    if (obca.kind === 'OK') throw new Error()
    expect(obca.failedItems?.[0]?.message).toContain('nie podało wyniku oferty')
    expect(pub(obca)).toEqual([])
    expect(f2.publicationOf('46')).toBe('ENDED')
  })

  it('ilość 5, 3, 5, 3 jako osobne próby (te same treści paczek): cztery różne komendy, Allegro ma zawsze ostatnią wartość', async () => {
    const fake = fakeNow()
    fake.putOffer('48', 'ACTIVE', 1)
    const a = make(fake, { zapisWlaczony: true, [KLUCZ_STAN_ZEROWY]: STAN_ZEROWY_WYSLIJ_ZERO })
    const kolejne: [number, number][] = [
      [5, -40],
      [3, -30],
      [5, -20],
      [3, -10],
    ]
    for (const [qty, m] of kolejne) {
      expect((await a.pushStock([{ offerExternalId: '48', qty, probaAt: iso(m) }], `q-${qty}`)).kind).toBe('OK')
      expect(fake.stock.get('48')).toBe(qty)
    }
    expect(fake.qtyCommands.size).toBe(4)
  })
})
