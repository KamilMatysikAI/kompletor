// na bazie: zmiana kodu, wzoru albo resetu serii numeracji w okresie, który już ma numery (issue #22).
// Zapis ustawień ma odmówić (bez zmiany ustawień), a licznik ma dalej działać; zmiana w okresie bez numerów przechodzi.
// Dane fikcyjne, zero połączeń z siecią (atrapa KSeF TEST jak w tests/faktury-ksef.integration.test.ts).
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { defaultRegistry } from '@/lib/adaptery/domyslne'
import { dokumentyZFormularza, programyDoWyboru, UstawieniaDokumentowError, zapiszDokumentySprzedazy, zapiszUstawieniaDokumentow } from '@/lib/dokumenty/zapis'
import { zapiszRekordKlienta } from '@/lib/klienci/zapis'
import { rekordZOdbiorcy } from '@/lib/klienci/rekord'
import { wyslijDoKsef, wyslijFaktureKsef, type ZaleznosciWysylki } from '@/lib/ksef/wysylka'
import { prepareKsefForOrder } from '@/lib/ksef/szkice'
import { ingestOrder } from '@/lib/rdzen/zamowienia'
import type { OrderRecipient } from '@/lib/adaptery/kontrakt'
import { atrapaKsef } from './ksef-atrapa'
import { ORG_A, testDb, testSystemDb, truncateAll } from './db'
import { order, product, seedBase } from './rdzen-fixtures'

vi.mock('server-only', () => ({}))

const db = testDb()
const sys = testSystemDb()
afterAll(async () => {
  await db.$disconnect()
})

const T = new Date('2026-11-09T09:00:00.000Z')
const GRUDZIEN = new Date('2026-12-10T09:00:00.000Z')
const NIP_NABYWCY = '5260001246' // fikcyjny NIP z poprawną sumą kontrolną
const ENV = { DANE_KLIENTA_ZAPIS: '1', CUSTOMER_DATA_KEYS: `1:${'1'.repeat(64)}`, CUSTOMER_LOOKUP_KEY: 'a'.repeat(64) }
const NABYWCA: OrderRecipient = {
  dostawa: { imieNazwisko: 'Jan Testowy', firma: null, ulica: 'ul. Fikcyjna 9', numerDomu: '1', numerLokalu: null, kodPocztowy: '60-001', miasto: 'Poznań', kraj: 'PL', telefon: '+48500000001', email: 'jan@example.test' },
  punktOdbioru: null,
  faktura: { nazwa: 'Nabywca Testowy sp. z o.o.', nip: NIP_NABYWCY, ulica: 'ul. Fikcyjna 9', kodPocztowy: '60-001', miasto: 'Poznań', kraj: 'PL' },
  problemy: [],
}
const USTAWIENIA = {
  faktury: { program: 'ksef', fakturyWlaczone: true, fakturyWlaczoneOd: '2026-11-01T00:00:00.000Z', wystawiajPrzy: 'SPAKOWANE' },
  ksef: {
    sprzedawca: { nip: '1111111111', nazwa: 'Sprzedawca Testowy sp. z o.o.', adres: { linia1: 'ul. Testowa 1', linia2: '00-001 Warszawa' } },
    seriaKod: 'FV',
    seriaWzor: '%N/%M/%Y',
    seriaReset: 'MIESIAC',
    seriaKorektKod: 'KOR',
    seriaKorektWzor: '%N/%M/%Y/K',
    seriaKorektReset: 'MIESIAC',
    srodowisko: 'TEST',
  },
}
const programy = programyDoWyboru(defaultRegistry().list())

beforeEach(async () => {
  await truncateAll(db)
  await seedBase(db)
  await db.warehouse.updateMany({ data: { stockSource: 'KOMPLETOR', wfirmaWarehouseId: null } })
  await db.channelConfig.updateMany({ where: { channel: 'WOO', channelAccountId: 'sd' }, data: { statusMode: 'PRACA' } })
  await sys.organization.update({ where: { id: ORG_A }, data: { settings: USTAWIENIA } })
  vi.stubEnv('CUSTOMER_DATA_KEYS', ENV.CUSTOMER_DATA_KEYS)
  vi.stubEnv('CUSTOMER_LOOKUP_KEY', ENV.CUSTOMER_LOOKUP_KEY)
})

const deps = (a: ReturnType<typeof atrapaKsef>, now = T): ZaleznosciWysylki => ({
  secrets: { env: { KSEF_TOKEN: 'token-testowy-atrapy' }, envFallback: true },
  env: {},
  fetch: a.fetch,
  sleep: async () => {},
  zegar: () => now.getTime(),
  now,
})

async function zamowienie(): Promise<string> {
  const pid = await product(db, `SER-${Math.random().toString(36).slice(2, 8)}`, 50)
  const { orderId } = await ingestOrder(db, order([{ productId: pid, qty: 2, unitPriceGross: 10 }], { totalGross: 32, createdAtChannel: T, wantInvoiceNip: true }), { now: T })
  await zapiszRekordKlienta(db, orderId!, rekordZOdbiorcy(NABYWCA), { source: 'RECZNE', fetchedAt: T, env: ENV })
  return orderId!
}

const formularz = (pola: Record<string, string>) => {
  const f = new FormData()
  for (const [k, v] of Object.entries({ program: 'ksef', wystawiajPrzy: 'SPAKOWANE', rodzaj: 'faktura', wysylkaStawka: '23', fakturyWlaczonePole: 'tak', fakturyWlaczone: 'tak', seriaKod: 'FV', seriaWzor: '%N/%M/%Y', seriaReset: 'MIESIAC', ...pola })) f.set(k, v)
  return dokumentyZFormularza(f)
}
// ścieżka panelu (ekran „Dokumenty sprzedaży”)
const zapiszPanel = (pola: Record<string, string>, now = T) => zapiszDokumentySprzedazy(db, { zrodlo: null, dokumenty: formularz(pola) }, 'u1', programy, { now })

const ustawieniaKsef = async () => ((await sys.organization.findUniqueOrThrow({ where: { id: ORG_A } })).settings as { ksef: Record<string, string> }).ksef

describe('zmiana serii w okresie z numerami', () => {
  for (const [nazwa, pola, fragment] of [
    ['reset MIESIAC -> ROK', { seriaReset: 'ROK' }, 'Seria FV ma już numery w tym okresie (ostatni nr 2)'],
    ['reset MIESIAC -> NIGDY', { seriaReset: 'NIGDY' }, 'Seria FV ma już numery w tym okresie (ostatni nr 2)'],
    ['kod FV -> FAKT z tym samym wzorem', { seriaKod: 'FAKT' }, 'wystawiony już w serii FV'],
    ['wzór', { seriaWzor: 'F/%N/%M/%Y' }, 'od 1 grudnia 2026'],
  ] as const) {
    it(`${nazwa}: odmowa, licznik działa dalej`, async () => {
      const a = atrapaKsef()
      expect(await wyslijFaktureKsef(db, await zamowienie(), deps(a))).toMatchObject({ wynik: 'przyjeta', numer: '1/11/2026' })
      expect(await wyslijFaktureKsef(db, await zamowienie(), deps(a))).toMatchObject({ wynik: 'przyjeta', numer: '2/11/2026' })
      await expect(zapiszPanel(pola)).rejects.toThrow(UstawieniaDokumentowError)
      await expect(zapiszPanel(pola)).rejects.toThrow(fragment)
      await expect(zapiszUstawieniaDokumentow(db, formularz(pola), 'u1', programy, { now: T })).rejects.toThrow(UstawieniaDokumentowError)
      expect(await ustawieniaKsef()).toMatchObject({ seriaKod: 'FV', seriaWzor: '%N/%M/%Y', seriaReset: 'MIESIAC' })
      expect(await wyslijFaktureKsef(db, await zamowienie(), deps(a))).toMatchObject({ wynik: 'przyjeta', numer: '3/11/2026' })
    })
  }

  it('te same wartości (także zapis {NR}) przechodzą w obu ścieżkach', async () => {
    const a = atrapaKsef()
    await wyslijFaktureKsef(db, await zamowienie(), deps(a))
    await expect(zapiszPanel({})).resolves.not.toThrow()
    await expect(zapiszPanel({ seriaWzor: '{NR}/{MM}/{RRRR}' })).resolves.not.toThrow()
    await expect(zapiszUstawieniaDokumentow(db, formularz({ seriaWzor: '{NR}/{MM}/{RRRR}' }), 'u1', programy, { now: T })).resolves.not.toThrow()
  })

  it('w okresie bez numerów zmiana przechodzi i następna faktura ma nowy format', async () => {
    const a = atrapaKsef()
    await wyslijFaktureKsef(db, await zamowienie(), deps(a))
    await zapiszPanel({ seriaReset: 'ROK', seriaWzor: '%N/%Y' }, GRUDZIEN)
    expect(await wyslijFaktureKsef(db, await zamowienie(), deps(a, GRUDZIEN))).toMatchObject({ wynik: 'przyjeta', numer: '1/2026' })
  })

  it('seria bez resetu z numerami: zmiana wzoru odrzucona', async () => {
    await sys.organization.update({ where: { id: ORG_A }, data: { settings: { ...USTAWIENIA, ksef: { ...USTAWIENIA.ksef, seriaWzor: 'FV/%N', seriaReset: 'NIGDY' } } } })
    const a = atrapaKsef()
    expect(await wyslijFaktureKsef(db, await zamowienie(), deps(a))).toMatchObject({ wynik: 'przyjeta', numer: 'FV/1' })
    await expect(zapiszPanel({ seriaWzor: 'F/%N', seriaReset: 'NIGDY' })).rejects.toThrow('Seria FV bez resetu ma już wystawione dokumenty')
    // nowy kod z innymi numerami od razu, bez usuwania serii
    await zapiszPanel({ seriaKod: 'F2', seriaWzor: 'F2/%N', seriaReset: 'NIGDY' })
    expect(await wyslijFaktureKsef(db, await zamowienie(), deps(a))).toMatchObject({ wynik: 'przyjeta', numer: 'F2/1' })
  })

  it('seria korekt z numerem: zmiana resetu odrzucona', async () => {
    await sys.invoiceNumberSeries.create({ data: { organizationId: ORG_A, code: 'KOR', pattern: '%N/%M/%Y/K', resetPeriod: 'MIESIAC', periodKey: '2026-11', lastNo: 1, updatedAt: T } })
    await expect(zapiszPanel({ seriaKorektKod: 'KOR', seriaKorektWzor: '%N/%M/%Y/K', seriaKorektReset: 'ROK' })).rejects.toThrow('Seria KOR ma już numery w tym okresie (ostatni nr 1)')
    await zapiszPanel({ seriaKorektKod: 'KOR', seriaKorektWzor: '%N/%M/%Y/K', seriaKorektReset: 'MIESIAC' })
  })

  it('powrót na kod, który ma już numery w tym okresie: odmowa', async () => {
    await sys.invoiceNumberSeries.create({ data: { organizationId: ORG_A, code: 'FAKT', pattern: 'F/%N/%M/%Y', resetPeriod: 'MIESIAC', periodKey: '2026-11', lastNo: 5, updatedAt: T } })
    await expect(zapiszPanel({ seriaKod: 'FAKT' })).rejects.toThrow('Seria FAKT ma już numery w tym okresie (ostatni nr 5)')
  })
  const usunSerie = { seriaKod: '', fakturyWlaczone: 'nie' }

  it('usunięcie serii zapisuje się, ale ponowne dodanie z innym resetem w okresie z numerami: odmowa', async () => {
    const a = atrapaKsef()
    await wyslijFaktureKsef(db, await zamowienie(), deps(a))
    await zapiszPanel(usunSerie)
    expect((await ustawieniaKsef())['seriaKod']).toBeUndefined()
    await expect(zapiszPanel({ seriaReset: 'ROK', seriaWzor: '%N/%Y' })).rejects.toThrow('Seria FV ma już numery w tym okresie (ostatni nr 1). Jej wzór i reset zmienisz od 1 grudnia 2026')
  })

  it('usunięcie i ponowne dodanie identycznej serii: kontynuacja numeracji', async () => {
    const a = atrapaKsef()
    await wyslijFaktureKsef(db, await zamowienie(), deps(a))
    await zapiszPanel(usunSerie)
    await zapiszPanel({})
    expect(await wyslijFaktureKsef(db, await zamowienie(), deps(a))).toMatchObject({ wynik: 'przyjeta', numer: '2/11/2026' })
  })

  it('daty w komunikacie: reset roczny od 1 stycznia, miesięczny w grudniu też od 1 stycznia', async () => {
    await sys.organization.update({ where: { id: ORG_A }, data: { settings: { ...USTAWIENIA, ksef: { ...USTAWIENIA.ksef, seriaWzor: '%N/%Y', seriaReset: 'ROK' } } } })
    await sys.invoiceNumberSeries.create({ data: { organizationId: ORG_A, code: 'FV', pattern: '%N/%Y', resetPeriod: 'ROK', periodKey: '2026', lastNo: 3, updatedAt: T } })
    await expect(zapiszPanel({ seriaWzor: 'F/%N/%Y', seriaReset: 'ROK' })).rejects.toThrow('Jej wzór i reset zmienisz od 1 stycznia 2027')
    await sys.organization.update({ where: { id: ORG_A }, data: { settings: USTAWIENIA } })
    await sys.invoiceNumberSeries.create({ data: { organizationId: ORG_A, code: 'FV', pattern: '%N/%M/%Y', resetPeriod: 'MIESIAC', periodKey: '2026-12', lastNo: 4, updatedAt: GRUDZIEN } })
    await expect(zapiszPanel({ seriaWzor: 'F/%N/%M/%Y' }, GRUDZIEN)).rejects.toThrow('Jej wzór i reset zmienisz od 1 stycznia 2027')
  })

  it('zmiana programu na wFirmę z polami serii nadal się zapisuje', async () => {
    const a = atrapaKsef()
    await wyslijFaktureKsef(db, await zamowienie(), deps(a))
    await zapiszPanel({ program: 'wfirma' })
    expect(((await sys.organization.findUniqueOrThrow({ where: { id: ORG_A } })).settings as { faktury: { program: string } }).faktury.program).toBe('wfirma')
  })

  it('usunięcie serii i nowy kod z tym samym wzorem w okresie z numerami: odmowa', async () => {
    const a = atrapaKsef()
    await wyslijFaktureKsef(db, await zamowienie(), deps(a))
    await zapiszPanel(usunSerie)
    await expect(zapiszPanel({ seriaKod: 'FAKT' })).rejects.toThrow('Wzór numeru %N/%M/%Y powtórzyłby numer 1/11/2026 wystawiony już w serii FV')
    // inny zapis wzoru, ten sam numer
    await expect(zapiszPanel({ seriaKod: 'FAKT', seriaWzor: '%N/%M/20%y' })).rejects.toThrow('wystawiony już w serii FV')
  })

  it('cyfra przed numerem (1%N): zapis przechodzi, ale powrót na FV po numerze 11/11/2026 to odmowa', async () => {
    const a = atrapaKsef()
    await wyslijFaktureKsef(db, await zamowienie(), deps(a))
    await zapiszPanel({ seriaKod: 'FAKT', seriaWzor: '1%N/%M/%Y' })
    expect(await wyslijFaktureKsef(db, await zamowienie(), deps(a))).toMatchObject({ wynik: 'przyjeta', numer: '11/11/2026' })
    await expect(zapiszPanel({ seriaKod: 'FV', seriaWzor: '%N/%M/%Y' })).rejects.toThrow('powtórzyłby numer 11/11/2026 wystawiony już w serii FAKT')
  })

  it('dzień w numerze: numer z 9 listopada blokuje dzień wpisany na stałe w nowym wzorze 10 listopada', async () => {
    await sys.organization.update({ where: { id: ORG_A }, data: { settings: { ...USTAWIENIA, ksef: { ...USTAWIENIA.ksef, seriaWzor: '%N/%D/%M/%Y' } } } })
    const a = atrapaKsef()
    expect(await wyslijFaktureKsef(db, await zamowienie(), deps(a))).toMatchObject({ wynik: 'przyjeta', numer: '1/09/11/2026' })
    const nazajutrz = new Date('2026-11-10T09:00:00.000Z')
    await expect(zapiszPanel({ seriaKod: 'F2', seriaWzor: '%N/09/%M/%Y' }, nazajutrz)).rejects.toThrow('powtórzyłby numer 1/09/11/2026 wystawiony już w serii FV')
    await expect(zapiszPanel({ seriaKod: 'F2', seriaWzor: '%N/10/%M/%Y' }, nazajutrz)).resolves.not.toThrow()
  })

  it('numer zajęty daleko za początkiem licznika (12345) też blokuje nowy wzór', async () => {
    // numer 12345 serii F1 o wzorze 1%N12345
    const id = await zamowienie()
    await db.ksefInvoiceDraft.create({ data: { id: `ksef-${id}`, orderId: id, packageNo: 1, status: 'PRZYJETA', numer: '11234512345', seriaKod: 'F1', wersjaSchemy: 'FA(3)', bruttoGr: 3000, nettoGr: 2439 } })
    await expect(zapiszPanel({ seriaKod: 'F2', seriaWzor: '112345%N', seriaReset: 'NIGDY' })).rejects.toThrow('powtórzyłby numer 11234512345 wystawiony już w serii F1')
  })

  it('ten sam kod z nowym licznikiem: numer z grudnia blokuje w styczniu wzór %N/12/2026 bez resetu', async () => {
    const a = atrapaKsef()
    expect(await wyslijFaktureKsef(db, await zamowienie(), deps(a, GRUDZIEN))).toMatchObject({ wynik: 'przyjeta', numer: '1/12/2026' })
    const styczen = new Date('2027-01-05T09:00:00.000Z')
    await expect(zapiszPanel({ seriaWzor: '%N/12/2026', seriaReset: 'NIGDY' }, styczen)).rejects.toThrow('powtórzyłby numer 1/12/2026 wystawiony już w serii FV')
  })

  it('faktury %N/%D/%M/%Y i korekty %N/%M/%D/%Y zderzą się 11 listopada (1/11/11/2026): odmowa', async () => {
    await expect(zapiszPanel({ seriaWzor: '%N/%D/%M/%Y', seriaKorektKod: 'KOR', seriaKorektWzor: '%N/%M/%D/%Y', seriaKorektReset: 'MIESIAC' })).rejects.toThrow('Seria korekt musi mieć inny wzór numeru niż seria faktur')
  })

  it('rok dwucyfrowy (%y): numery z 2026 nie blokują w 2027 nowego kodu z tym samym wzorem', async () => {
    await sys.organization.update({ where: { id: ORG_A }, data: { settings: { ...USTAWIENIA, ksef: { ...USTAWIENIA.ksef, seriaWzor: '%N/%M/%y' } } } })
    const a = atrapaKsef()
    expect(await wyslijFaktureKsef(db, await zamowienie(), deps(a))).toMatchObject({ wynik: 'przyjeta', numer: '1/11/26' })
    await expect(zapiszPanel({ seriaKod: 'F2', seriaWzor: '%N/%M/%y' }, new Date('2027-01-05T09:00:00.000Z'))).resolves.not.toThrow()
  })

  it('znaki specjalne we wzorze to zwykłe znaki: (%N).%M+%Y koliduje sam ze sobą, a kropka nie zastępuje ukośnika', async () => {
    await sys.organization.update({ where: { id: ORG_A }, data: { settings: { ...USTAWIENIA, ksef: { ...USTAWIENIA.ksef, seriaWzor: '(%N).%M+%Y' } } } })
    const a = atrapaKsef()
    expect(await wyslijFaktureKsef(db, await zamowienie(), deps(a))).toMatchObject({ wynik: 'przyjeta', numer: '(1).11+2026' })
    await expect(zapiszPanel({ seriaKod: 'F2', seriaWzor: '(%N).%M+%Y' })).rejects.toThrow('powtórzyłby numer (1).11+2026 wystawiony już w serii FV')
    await expect(zapiszPanel({ seriaKod: 'F3', seriaWzor: '(%N)/%M+%Y' })).resolves.not.toThrow()
  })

  it('rok czterocyfrowy i dwucyfrowy muszą się zgadzać: 1/2026/27 nie blokuje wzoru %N/%Y/%y', async () => {
    const id = await zamowienie()
    await db.ksefInvoiceDraft.create({ data: { id: `ksef-${id}`, orderId: id, packageNo: 1, status: 'PRZYJETA', numer: '1/2026/27', seriaKod: 'F1', wersjaSchemy: 'FA(3)', bruttoGr: 3000, nettoGr: 2439 } })
    await expect(zapiszPanel({ seriaKod: 'F2', seriaWzor: '%N/%Y/%y', seriaReset: 'ROK' })).resolves.not.toThrow()
  })

  it('faktury %N1234 i korekty 1234%N zderzą się dopiero przy numerze 1234 (12341234): odmowa', async () => {
    await expect(zapiszPanel({ seriaWzor: '%N1234', seriaReset: 'NIGDY', seriaKorektKod: 'KOR', seriaKorektWzor: '1234%N', seriaKorektReset: 'NIGDY' })).rejects.toThrow('Seria korekt musi mieć inny wzór numeru niż seria faktur')
  })

  it('korekty K%N/%M/%Y obok faktur %N/%M/%Y: zapis przechodzi', async () => {
    await expect(zapiszPanel({ seriaKorektKod: 'KOR2', seriaKorektWzor: 'K%N/%M/%Y', seriaKorektReset: 'MIESIAC' })).resolves.not.toThrow()
  })

  it('szkic przygotowany przed zmianą kodu dostaje przy wysyłce numer i kod nowej serii', async () => {
    const id = await zamowienie()
    await prepareKsefForOrder(db, id, { now: T })
    const szkic = await db.ksefInvoiceDraft.findFirstOrThrow({ where: { orderId: id }, select: { id: true, seriaKod: true } })
    expect(szkic.seriaKod).toBe('FV')
    await zapiszPanel({ seriaKod: 'FAKT', seriaWzor: 'FAKT/%N/%M/%Y' })
    expect(await wyslijDoKsef(db, szkic.id, deps(atrapaKsef()))).toMatchObject({ wynik: 'przyjeta', numer: 'FAKT/1/11/2026' })
    expect((await db.ksefInvoiceDraft.findUniqueOrThrow({ where: { id: szkic.id } })).seriaKod).toBe('FAKT')
  })

  it('rok dwucyfrowy za dwa lata: numer 1/28 blokuje w 2026 nowy wzór %N/%y', async () => {
    const id = await zamowienie()
    await db.ksefInvoiceDraft.create({ data: { id: `ksef-${id}`, orderId: id, packageNo: 1, status: 'PRZYJETA', numer: '1/28', seriaKod: 'F1', wersjaSchemy: 'FA(3)', bruttoGr: 3000, nettoGr: 2439 } })
    await expect(zapiszPanel({ seriaKod: 'F2', seriaWzor: '%N/%y', seriaReset: 'ROK' })).rejects.toThrow('powtórzyłby numer 1/28 wystawiony już w serii F1')
  })

  it('powrót na kod z licznikiem 5 w listopadzie: numer 1/12/2026 innej serii blokuje (w grudniu licznik zacznie od 1)', async () => {
    await sys.invoiceNumberSeries.create({ data: { organizationId: ORG_A, code: 'FAKT', pattern: '%N/%M/%Y', resetPeriod: 'MIESIAC', periodKey: '2026-11', lastNo: 5, updatedAt: T } })
    const id = await zamowienie()
    await db.ksefInvoiceDraft.create({ data: { id: `ksef-${id}`, orderId: id, packageNo: 1, status: 'PRZYJETA', numer: '1/12/2026', seriaKod: 'F1', wersjaSchemy: 'FA(3)', bruttoGr: 3000, nettoGr: 2439 } })
    await expect(zapiszPanel({ seriaKod: 'FAKT', seriaWzor: '%N/%M/%Y' })).rejects.toThrow('powtórzyłby numer 1/12/2026 wystawiony już w serii F1')
  })

  it('faktury %N%N1 i korekty 1%N%N11 dają ten sam numer 11111: odmowa', async () => {
    await expect(zapiszPanel({ seriaWzor: '%N%N1', seriaReset: 'NIGDY', seriaKorektKod: 'KOR', seriaKorektWzor: '1%N%N11', seriaKorektReset: 'NIGDY' })).rejects.toThrow('Seria korekt musi mieć inny wzór numeru niż seria faktur')
  })

  it('usunięcie serii i nowy kod z innym wzorem: zapis przechodzi i faktura się wystawia', async () => {
    const a = atrapaKsef()
    await wyslijFaktureKsef(db, await zamowienie(), deps(a))
    await zapiszPanel(usunSerie)
    await zapiszPanel({ seriaKod: 'FAKT', seriaWzor: 'FAKT/%N/%M/%Y' })
    expect(await wyslijFaktureKsef(db, await zamowienie(), deps(a))).toMatchObject({ wynik: 'przyjeta', numer: 'FAKT/1/11/2026' })
  })

  it('przejście od razu na nowy kod z innym wzorem: zapis przechodzi, stara seria się kończy', async () => {
    const a = atrapaKsef()
    await wyslijFaktureKsef(db, await zamowienie(), deps(a))
    await zapiszPanel({ seriaKod: 'FAKT', seriaWzor: 'FAKT/%N/%M/%Y' })
    expect(await wyslijFaktureKsef(db, await zamowienie(), deps(a))).toMatchObject({ wynik: 'przyjeta', numer: 'FAKT/1/11/2026' })
  })

  it('wzór z numerem dwa razy (%N-%N) i nowy kod %N-1%N: numery różne, zapis przechodzi', async () => {
    await sys.organization.update({ where: { id: ORG_A }, data: { settings: { ...USTAWIENIA, ksef: { ...USTAWIENIA.ksef, seriaWzor: '%N-%N', seriaReset: 'NIGDY' } } } })
    const a = atrapaKsef()
    expect(await wyslijFaktureKsef(db, await zamowienie(), deps(a))).toMatchObject({ wynik: 'przyjeta', numer: '1-1' })
    await zapiszPanel({ seriaKod: 'F2', seriaWzor: '%N-1%N', seriaReset: 'NIGDY' })
    expect(await wyslijFaktureKsef(db, await zamowienie(), deps(a))).toMatchObject({ wynik: 'przyjeta', numer: '1-11' })
  })

  it('korekty z wzorem dającym te same numery co faktury (%Y i 20%y): odmowa', async () => {
    await expect(zapiszPanel({ seriaKorektKod: 'KOR', seriaKorektWzor: '%N/%M/20%y', seriaKorektReset: 'MIESIAC' })).rejects.toThrow('Seria korekt musi mieć inny wzór numeru niż seria faktur')
  })

  it('kod faktur równy kodowi korekt (pola korekt pominięte w formularzu): odmowa', async () => {
    await expect(zapiszPanel({ seriaKod: 'KOR' })).rejects.toThrow('Seria korekt musi mieć inny kod niż seria faktur')
  })

  it('przełączenie na użyty kod z identycznym wzorem i resetem: dalszy ciąg licznika', async () => {
    await sys.invoiceNumberSeries.create({ data: { organizationId: ORG_A, code: 'FAKT', pattern: 'F/%N/%M/%Y', resetPeriod: 'MIESIAC', periodKey: '2026-11', lastNo: 5, updatedAt: T } })
    await zapiszPanel({ seriaKod: 'FAKT', seriaWzor: 'F/%N/%M/%Y' })
    const a = atrapaKsef()
    expect(await wyslijFaktureKsef(db, await zamowienie(), deps(a))).toMatchObject({ wynik: 'przyjeta', numer: 'F/6/11/2026' })
  })
})
