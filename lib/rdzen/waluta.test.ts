// waluta zamówienia (`Order.currency`) i bezpiecznik faktury. Atrapa klienta bazy (bez bazy), dane fikcyjne.
import { describe, expect, it } from 'vitest'
import { blokadaFakturyWaluta, FAKTURA_OBCA_WALUTA, kodWalutyIso, normalizujWalute, numerGlowny, obcaWaluta, powodFakturyRecznej, walutaZamowieniaPoId, walutyZamowien, type ZamowienieDoWaluty } from './waluta'
import type { Db } from './stan'

type Wiersz = { id: string; currency: string }

function atrapa(zamowienia: Wiersz[] = []) {
  const zapytania: unknown[] = []
  const zdarzenia: { orderId: string; kind: string; data: unknown }[] = []
  const alerty: unknown[][] = []
  const c = {
    channelOrderSnapshot: {
      findMany: async () => {
        throw new Error('waluta zamówienia z kolumny Order.currency, nie z kopii kanału')
      },
    },
    order: {
      findMany: async ({ where }: { where: { id: { in: string[] } } }) => {
        zapytania.push(where)
        return zamowienia.filter((o) => where.id.in.includes(o.id))
      },
      findUnique: async ({ where }: { where: { id: string } }) => zamowienia.find((o) => o.id === where.id) ?? null,
    },
    orderEvent: {
      findFirst: async ({ where }: { where: { orderId: string; kind: string } }) => zdarzenia.find((e) => e.orderId === where.orderId && e.kind === where.kind) ?? null,
      create: async ({ data }: { data: { orderId: string; kind: string; data: unknown } }) => void zdarzenia.push(data),
      // najnowszy ślad blokady/ponowienia; kolejność w tablicy = kolejność w czasie
      findMany: async ({ where }: { where: { orderId: string; kind: { in: string[] } } }) =>
        zdarzenia.flatMap((e, i) => (e.orderId === where.orderId && where.kind.in.includes(e.kind) ? [{ kind: e.kind, createdAt: new Date(1_000 + i) }] : [])),
    },
    $executeRaw: async (...args: unknown[]) => {
      alerty.push(args)
      return alerty.length === 1 ? 1 : 0
    },
  }
  return { db: c as unknown as Db, zapytania, zdarzenia, alerty }
}

const POWOD_CZK = 'Zamówienie w CZK: wystaw fakturę ręcznie w programie do faktur. Jeśli Kompletor wystawił WZ przy wysyłce, wystaw fakturę do tego WZ, bez drugiego wydania towaru.'

const zam = (id: string, over: Partial<ZamowienieDoWaluty> = {}): ZamowienieDoWaluty => ({ id, ...over })
const wiersz = (id: string, currency: string): Wiersz => ({ id, currency })

describe('normalizacja waluty', () => {
  it('brak i puste = PLN, kod wielkimi literami, nieczytelny kod zostaje (≠ PLN)', () => {
    expect(normalizujWalute(null)).toBe('PLN')
    expect(normalizujWalute('  ')).toBe('PLN')
    expect(normalizujWalute(' czk ')).toBe('CZK')
    expect(obcaWaluta('pln')).toBe(false)
    expect(obcaWaluta('EUR')).toBe(true)
    expect(obcaWaluta('?')).toBe(true)
    expect(powodFakturyRecznej('czk')).toBe(POWOD_CZK)
  })

  it('kodWalutyIso: trzy litery z listy ISO 4217, wynik wielkimi literami; reszta = null', () => {
    expect(kodWalutyIso(' eur ')).toBe('EUR')
    expect(kodWalutyIso('CZK')).toBe('CZK')
    expect(kodWalutyIso('PLN')).toBe('PLN')
    expect(kodWalutyIso('XYZ')).toBeNull()
    expect(kodWalutyIso('zł')).toBeNull()
    expect(kodWalutyIso('EURO')).toBeNull()
    expect(kodWalutyIso('')).toBeNull()
  })
})

describe('walutyZamowien', () => {
  it('jedno zapytanie po id dla zamówień bez podanej waluty; brak zamówienia = PLN; pusta lista bez zapytania', async () => {
    const a = atrapa([wiersz('1', 'CZK'), wiersz('2', 'PLN'), wiersz('3', 'EUR')])
    const m = await walutyZamowien(a.db, [zam('1'), zam('2'), zam('3'), zam('nie-ma')])
    expect(Object.fromEntries(m)).toEqual({ '1': 'CZK', '2': 'PLN', '3': 'EUR', 'nie-ma': 'PLN' })
    expect(a.zapytania).toEqual([{ id: { in: ['1', '2', '3', 'nie-ma'] } }])
    expect(await walutyZamowien(a.db, [])).toEqual(new Map())
    expect(a.zapytania).toHaveLength(1)
  })

  it('to samo zamówienie dwa razy: jedno id w zapytaniu; kod z bazy po normalizacji', async () => {
    const a = atrapa([wiersz('1', 'czk')])
    const m = await walutyZamowien(a.db, [zam('1'), zam('1')])
    expect(Object.fromEntries(m)).toEqual({ '1': 'CZK' })
    expect(a.zapytania).toEqual([{ id: { in: ['1'] } }])
  })

  it('numerGlowny: ucina tylko końcowy dopisek paczki', () => {
    expect(numerGlowny('A#1#dosle-2')).toBe('A#1')
    expect(numerGlowny('ext-g#paczka-3')).toBe('ext-g')
    expect(numerGlowny('ext-g#paczka-2#dosle-1')).toBe('ext-g')
    expect(numerGlowny('A#1')).toBeNull()
    expect(numerGlowny('A#dosle')).toBeNull()
    expect(numerGlowny('#dosle-1')).toBeNull()
  })

  it('walutaZamowieniaPoId: z kolumny zamówienia; brak zamówienia = PLN', async () => {
    const a = atrapa([wiersz('1', 'CZK')])
    expect(await walutaZamowieniaPoId(a.db, '1')).toBe('CZK')
    expect(await walutaZamowieniaPoId(a.db, 'nie-ma')).toBe('PLN')
  })
})

describe('blokadaFakturyWaluta (bezpiecznik dla każdej drogi dokumentu)', () => {
  it('PLN: null, bez śladu i alertu', async () => {
    const a = atrapa([wiersz('1', 'PLN')])
    expect(await blokadaFakturyWaluta(a.db, zam('1'), { oznacz: { actorId: 'system:faktury' } })).toBeNull()
    expect(a.zdarzenia).toHaveLength(0)
    expect(a.alerty).toHaveLength(0)
  })

  it('CZK: powód dla człowieka; bez `oznacz` nic nie zapisuje', async () => {
    const a = atrapa([wiersz('1', 'CZK')])
    expect(await blokadaFakturyWaluta(a.db, zam('1'))).toEqual({ waluta: 'CZK', powod: POWOD_CZK })
    expect(a.zdarzenia).toHaveLength(0)
    expect(a.alerty).toHaveLength(0)
  })

  it('CZK z `oznacz`: ślad w historii raz (powtórka nie dubluje), alert z kluczem deduplikacji tej paczki', async () => {
    const a = atrapa([wiersz('d', 'CZK')])
    const d = zam('d', { externalId: 'ext-g#paczka-2', parentOrderId: 'g' })
    await blokadaFakturyWaluta(a.db, d, { oznacz: { actorId: 'system:faktury' } })
    await blokadaFakturyWaluta(a.db, d, { oznacz: { actorId: 'system:faktury' } })
    expect(a.zdarzenia).toEqual([{ orderId: 'd', kind: FAKTURA_OBCA_WALUTA, actorId: 'system:faktury', data: { waluta: 'CZK', powod: powodFakturyRecznej('CZK') } }])
    expect(a.alerty).toHaveLength(2) // INSERT … ON CONFLICT DO NOTHING: drugi raz baza nic nie dopisuje
    expect(a.alerty[0]).toContain('faktura-obca-waluta:d')
  })

  it('druga paczka tego samego zamówienia dostaje własny alert (klucz per paczka)', async () => {
    const a = atrapa([wiersz('g', 'CZK'), wiersz('d', 'CZK')])
    await blokadaFakturyWaluta(a.db, zam('g'), { oznacz: { actorId: 'system:faktury' } })
    await blokadaFakturyWaluta(a.db, zam('d', { parentOrderId: 'g' }), { oznacz: { actorId: 'system:faktury' } })
    expect(a.alerty.map((x) => x.find((v) => typeof v === 'string' && v.startsWith('faktura-obca-waluta:')))).toEqual(['faktura-obca-waluta:g', 'faktura-obca-waluta:d'])
  })
})
