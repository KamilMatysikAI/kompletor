// Host stanu 0 i automatycznego wznawiania bez bazy: atrapa klienta Prisma z samymi wywołaniami, których
// host używa (channelOffer.findMany/update/updateMany, auditLog.count/findMany/create, alert przez $executeRaw). Dane fikcyjne.
import { describe, expect, it } from 'vitest'
import type { WriteOutcome } from '../adaptery/kontrakt'
import { KLUCZ_WZNAWIANIE } from '../adaptery/stan-zerowy'
import type { PushItem } from '../rdzen/propagacja'
import { kontoObslugujeWznawianie, OPIS_AKCJI, opisWpisu, pozycjeDlaAdaptera, zapiszPublikacje } from './stan-zerowy-host'

const NOW = new Date('2026-12-04T10:00:00.000Z')
const acc = { channel: 'ALLEGRO' as const, channelAccountId: 'a1' }

interface Oferta {
  id: string
  endedByZeroStockAt: Date | null
  autoResume: boolean | null
  autoResumeSkipEndedAt?: Date | null
}

function fakeDb(oferty: Oferta[], o: { zepsuty?: boolean; wpisyDzis?: number; dziennikDoby?: Record<string, unknown>[] } = {}) {
  const audyt: Record<string, unknown>[] = []
  const alerty: unknown[][] = []
  const zmiany: { id: string; data: Record<string, unknown> }[] = []
  const db = {
    channelOffer: {
      findMany: async (q: { where: { id: { in: string[] } } }) => {
        if (o.zepsuty) throw new Error('baza niedostępna')
        return oferty.filter((x) => q.where.id.in.includes(x.id)).map((x) => ({ autoResumeSkipEndedAt: null, ...x }))
      },
      update: async (q: { where: { id: string }; data: Record<string, unknown> }) => zmiany.push({ id: q.where.id, data: q.data }),
      updateMany: async (q: { where: { id: string }; data: Record<string, unknown> }) => zmiany.push({ id: q.where.id, data: q.data }),
    },
    auditLog: {
      count: async () => o.wpisyDzis ?? 0,
      // `_min`: ile minut temu powstał wpis (domyślnie 60)
      findMany: async () => (o.dziennikDoby ?? []).map(({ _min, ...after }) => ({ after, createdAt: new Date(NOW.getTime() - (typeof _min === 'number' ? _min : 60) * 60_000) })),
      create: async (q: { data: Record<string, unknown> }) => audyt.push(q.data),
    },
    $executeRaw: async (...args: unknown[]) => {
      alerty.push(args)
      return 1
    },
  }
  return { db: db as never, audyt, zmiany, alerty }
}

const item = (n: number, qty: number): PushItem => ({ offerId: `o${n}`, externalId: String(1000 + n), channelAccountId: 'a1', targetQty: qty })

describe('pozycjeDlaAdaptera: flaga automatycznego wznawiania', () => {
  const oferty: Oferta[] = [
    { id: 'o1', endedByZeroStockAt: null, autoResume: null },
    { id: 'o2', endedByZeroStockAt: null, autoResume: true },
    { id: 'o3', endedByZeroStockAt: null, autoResume: false },
  ]

  it('konto z włączonym wznawianiem: null = konto, false wygrywa; stan 0 bez flagi', async () => {
    const { db } = fakeDb(oferty)
    const p = await pozycjeDlaAdaptera(db, acc, [item(1, 5), item(2, 5), item(3, 5), item(1, 0)], { konczy: false, wznawianie: true, config: { [KLUCZ_WZNAWIANIE]: true }, now: NOW })
    expect(p.wi.map((w) => !!w.wznawiajPoBrakuStanu)).toEqual([true, true, false, false])
    expect(p.wi.some((w) => w.bezKonczenia)).toBe(false)
  })

  it('konto bez ustawienia: tylko oferta z polem true', async () => {
    const { db } = fakeDb(oferty)
    const p = await pozycjeDlaAdaptera(db, acc, [item(1, 5), item(2, 5), item(3, 5)], { konczy: true, wznawianie: true, config: {}, now: NOW })
    expect(p.wi.map((w) => !!w.wznawiajPoBrakuStanu)).toEqual([false, true, false])
  })

  it('adapter bez tego ustawienia w manifeście: bez flag, nawet gdy pole oferty true', async () => {
    const { db } = fakeDb(oferty)
    const p = await pozycjeDlaAdaptera(db, acc, [item(2, 5)], { konczy: false, wznawianie: false, config: { [KLUCZ_WZNAWIANIE]: true }, now: NOW })
    expect(p.wi).toEqual([{ offerExternalId: '1002', qty: 5 }])
  })

  it('błąd odczytu ofert: bezpiecznie, bez wznowień i bez zakończeń', async () => {
    const { db } = fakeDb(oferty, { zepsuty: true })
    const p = await pozycjeDlaAdaptera(db, acc, [item(2, 5), item(1, 0)], { konczy: true, wznawianie: true, config: { [KLUCZ_WZNAWIANIE]: true }, now: NOW })
    expect(p.wi[0]?.wznawiajPoBrakuStanu).toBeUndefined()
    expect(p.wi[1]?.bezKonczenia).toBe(true)
  })

  it('manifest Allegro z zapisem ma pole wznawiania, inny manifest nie', () => {
    expect(kontoObslugujeWznawianie([{ key: KLUCZ_WZNAWIANIE }])).toBe(true)
    expect(kontoObslugujeWznawianie([{ key: 'stanZerowy' }])).toBe(false)
    expect(kontoObslugujeWznawianie(undefined)).toBe(false)
  })
})

describe('zapiszPublikacje: dziennik wznowień', () => {
  const p = { wi: [], zablokowane: [], limit: 100 }

  it('WZNOWIONA_AUTO: czyści znacznik i wpis „wznowiona automatycznie po powrocie stanu”', async () => {
    const { db, audyt, zmiany } = fakeDb([])
    const out: WriteOutcome = { kind: 'OK', reference: 'r', publikacja: [{ offerExternalId: '1001', zmiana: 'WZNOWIONA_AUTO' }] }
    await zapiszPublikacje(db, acc, [item(1, 72)], out, p, NOW)
    expect(zmiany).toEqual([{ id: 'o1', data: { endedByZeroStockAt: null } }])
    expect(audyt).toEqual([{ entity: 'OfertaStanZero', entityId: 'ALLEGRO/a1', actorId: 'system', after: { akcja: 'wznowiona-auto', oferta: '1001', offerId: 'o1', ilosc: 72, ref: 'r' } }])
    expect(OPIS_AKCJI['wznowiona-auto']).toBe('wznowiona automatycznie po powrocie stanu')
  })

  it('ZAKONCZONA_NIEZNANE: wpis „nie wiadomo, kto zakończył”, bez zmiany znacznika', async () => {
    const { db, audyt, zmiany } = fakeDb([])
    await zapiszPublikacje(db, acc, [item(1, 3)], { kind: 'OK', reference: 'r', publikacja: [{ offerExternalId: '1001', zmiana: 'ZAKONCZONA_NIEZNANE' }] }, p, NOW)
    expect(zmiany).toEqual([])
    expect(audyt.map((a) => (a['after'] as { akcja: string }).akcja)).toEqual(['zakonczona-nieznane'])
  })

  it('wpis informacyjny tej samej oferty już z ostatniej doby: bez drugiego wiersza', async () => {
    const { db, audyt } = fakeDb([], { dziennikDoby: [{ akcja: 'zakonczona-poza', oferta: '1001' }] })
    await zapiszPublikacje(
      db,
      acc,
      [item(1, 3), item(2, 3)],
      {
        kind: 'OK',
        reference: 'r',
        publikacja: [
          { offerExternalId: '1001', zmiana: 'ZAKONCZONA_POZA' },
          { offerExternalId: '1002', zmiana: 'WZNOWIONA_AUTO' },
        ],
      },
      p,
      NOW,
    )
    // wznowienie wpisuje się zawsze; informacja o zakończonej ofercie raz na dobę
    expect(audyt.map((a) => (a['after'] as { akcja: string }).akcja)).toEqual(['wznowiona-auto'])
  })
})

describe('host: osłony automatycznego wznawiania', () => {
  const p = { wi: [], zablokowane: [], limit: 100, wznowienZostalo: 0, limitWznowien: 5 }

  it('pozycje z flagą niosą czas odczytu zamówień i zapamiętany werdykt; limit wznowień = limit konta minus wznowienia z doby', async () => {
    const skip = new Date('2026-10-07T08:00:00.000Z')
    const { db } = fakeDb([{ id: 'o1', endedByZeroStockAt: null, autoResume: true, autoResumeSkipEndedAt: skip }], { wpisyDzis: 2 })
    const it1: PushItem = { ...item(1, 5), odczytZamowienAt: '2026-12-04T09:58:00.000Z' }
    const r = await pozycjeDlaAdaptera(db, acc, [it1], { konczy: false, wznawianie: true, config: { limitWznowienDoba: 3 }, now: NOW })
    expect(r.wi).toEqual([{ offerExternalId: '1001', qty: 5, wznawiajPoBrakuStanu: true, odczytZamowienAt: '2026-12-04T09:58:00.000Z', bezWznowieniaEndedAt: skip.toISOString() }])
    expect(r.wznowienZostalo).toBe(1)
    expect(r.limitWznowien).toBe(3)
  })

  it('bez pozycji z flagą: bez liczenia limitu wznowień (opcje paczki puste)', async () => {
    const { db } = fakeDb([{ id: 'o1', endedByZeroStockAt: null, autoResume: false }])
    const r = await pozycjeDlaAdaptera(db, acc, [item(1, 5)], { konczy: false, wznawianie: true, config: {}, now: NOW })
    expect(r.wznowienZostalo).toBeUndefined()
    expect(r.wi).toEqual([{ offerExternalId: '1001', qty: 5 }])
  })

  it('„nie wiadomo, kto zakończył”: zakończenie sprzed godziny nie jest pamiętane, sprzed dwóch dni jest', async () => {
    const zmiana = (endedAt: string) => ({ kind: 'OK' as const, reference: 'r', publikacja: [{ offerExternalId: '1001', zmiana: 'ZAKONCZONA_NIEZNANE' as const, endedAt }] })
    const swieze = fakeDb([])
    await zapiszPublikacje(swieze.db, acc, [item(1, 3)], zmiana(new Date(NOW.getTime() - 3600_000).toISOString()), p, NOW)
    expect(swieze.zmiany).toEqual([])
    expect(swieze.audyt.map((a) => (a['after'] as { akcja: string }).akcja)).toEqual(['zakonczona-nieznane'])
    const stare = fakeDb([])
    const dwaDni = new Date(NOW.getTime() - 2 * 24 * 3600_000)
    await zapiszPublikacje(stare.db, acc, [item(1, 3)], zmiana(dwaDni.toISOString()), p, NOW)
    expect(stare.zmiany).toEqual([{ id: 'o1', data: { autoResumeSkipEndedAt: dwaDni } }])
  })

  it('werdykt „nie wznawiać” z endedAt: zapisany na powiązaniu oferty', async () => {
    const { db, zmiany } = fakeDb([])
    await zapiszPublikacje(db, acc, [item(1, 3)], { kind: 'OK', reference: 'r', publikacja: [{ offerExternalId: '1001', zmiana: 'ZAKONCZONA_POZA', endedAt: '2026-10-07T08:00:00.000Z' }] }, p, NOW)
    expect(zmiany).toEqual([{ id: 'o1', data: { autoResumeSkipEndedAt: new Date('2026-10-07T08:00:00.000Z') } }])
  })

  it('wznowienie w toku i potwierdzenie przy ponowieniu: jeden wpis w oknie 15 min także przy innej paczce; starszy wpis nie blokuje', async () => {
    const out = (ref: string): WriteOutcome => ({ kind: 'OK', reference: ref, publikacja: [{ offerExternalId: '1001', zmiana: 'WZNOWIONA_AUTO' }] })
    const swiezy = fakeDb([], { dziennikDoby: [{ akcja: 'wznowiona-auto', oferta: '1001', ref: 'r', wToku: true, _min: 5 }] })
    await zapiszPublikacje(swiezy.db, acc, [item(1, 3)], out('r'), p, NOW)
    await zapiszPublikacje(swiezy.db, acc, [item(1, 3)], out('r2'), p, NOW)
    expect(swiezy.audyt).toEqual([])
    const stary = fakeDb([], { dziennikDoby: [{ akcja: 'wznowiona-auto', oferta: '1001', ref: 'r', _min: 20 }] })
    await zapiszPublikacje(stary.db, acc, [item(1, 3)], out('r2'), p, NOW)
    expect(stary.audyt.map((a) => (a['after'] as { ref?: string }).ref)).toEqual(['r2'])
  })

  it('w toku: wpis z \'wToku\' i uczciwą treścią, znacznik zostaje; odmowa po czasie: wpis z powodem', async () => {
    const { db, audyt, zmiany } = fakeDb([])
    await zapiszPublikacje(db, acc, [item(1, 3)], { kind: 'PRZEJSCIOWY', reference: 'r', message: 'w toku', publikacja: [{ offerExternalId: '1001', zmiana: 'WZNOWIONA', wToku: true }] }, p, NOW)
    expect(zmiany).toEqual([])
    const a = audyt[0]?.['after'] as Record<string, unknown>
    expect(a).toMatchObject({ akcja: 'wznowiona', wToku: true })
    expect(opisWpisu(a)).toBe('polecenie wznowienia przyjęte przez sklep, wynik za chwilę')
    await zapiszPublikacje(db, acc, [item(1, 3)], { kind: 'TRWALY', reference: 'r', message: 'x', publikacja: [{ offerExternalId: '1001', zmiana: 'WZNOWIENIE_ODMOWA', powod: 'Allegro nie wznowiło oferty: licytacja' }] }, p, NOW)
    expect(opisWpisu(audyt[1]?.['after'] as Record<string, unknown>)).toBe('sklep odmówił wznowienia oferty, zostaje zakończona: Allegro nie wznowiło oferty: licytacja')
  })

  it('limit wznowień wyczerpany: wpis w dzienniku i alert KANAL_LIMIT_WZNOWIEN raz na dobę konta', async () => {
    const { db, audyt, alerty } = fakeDb([])
    await zapiszPublikacje(
      db,
      acc,
      [item(1, 3), item(2, 4)],
      {
        kind: 'OK',
        reference: 'r',
        publikacja: [
          { offerExternalId: '1001', zmiana: 'WZNOWIENIE_LIMIT' },
          { offerExternalId: '1002', zmiana: 'WZNOWIENIE_LIMIT' },
        ],
      },
      p,
      NOW,
    )
    expect(audyt.map((a) => (a['after'] as { akcja: string }).akcja)).toEqual(['wznowienie-limit', 'wznowienie-limit'])
    expect(alerty).toHaveLength(1)
    const wartosci = (alerty[0] ?? []).slice(1)
    expect(wartosci).toContain('KANAL_LIMIT_WZNOWIEN')
    expect(wartosci).toContain('limit-wznowien:ALLEGRO/a1:2026-12-04')
    expect(String(wartosci.find((v) => typeof v === 'string' && v.startsWith('Kanał')))).toContain('(5) wyczerpany. 2 ofert')
    expect(OPIS_AKCJI['wznowienie-limit']).toContain('limit')
  })
})
