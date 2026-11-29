// Lista faktur i korekt na bazie: strony liczone w bazie (bez limitu 100), liczba wszystkich, porządek najnowsze
// pierwsze bez dziur i dubli między stronami, filtry (okres, seria, numer faktury/zamówienia/KSeF, błąd) razem ze
// stronami, ostatnia próba paczki wFirmy jako jeden wiersz, zakładka Korekty, izolacja firm (RLS) oraz filtr
// „Nabywca” po pełnym NIP-ie, e-mailu i telefonie (skróty) oraz po fragmencie imienia, nazwiska i firmy (jawne pole
// z indeksem), bez odszyfrowania, z uprawnieniem i śladem w dzienniku.
// Dane fikcyjne, bez sieci.
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createUserWithHash, grantMembership } from '@/lib/auth/sesje'
import { listaFaktur, NA_STRONE_MAX } from '@/lib/dokumenty/lista'
import { NABYWCA_BEZ_UPRAWNIEN, NABYWCA_INNA_FRAZA, zamowieniaNabywcy } from '@/lib/dokumenty/lista-nabywca'
import { PODGLAD_AUDIT } from '@/lib/klienci/odczyt'
import type { RekordKlienta } from '@/lib/klienci/rekord'
import { zapiszRekordKlienta } from '@/lib/klienci/zapis'
import { ingestOrder } from '@/lib/rdzen/zamowienia'
import type { MemberRole, PrismaClient } from '@prisma/client'
import { ORG_A, ORG_B, testDb, testSystemDb, truncateAll } from './db'
import { order, product, seedBase } from './rdzen-fixtures'

vi.mock('server-only', () => ({}))

const a = testDb()
const b = testDb({ organizationId: ORG_B })
const sys = testSystemDb()
afterAll(async () => {
  await a.$disconnect()
  await b.$disconnect()
})

const ENV = { CUSTOMER_DATA_KEYS: `1:${'1'.repeat(64)}`, CUSTOMER_LOOKUP_KEY: 'a'.repeat(64) }
const T = new Date('2026-11-20T12:00:00.000Z')
const NIP = '5260001246' // fikcyjny NIP z poprawną sumą kontrolną

beforeEach(async () => {
  await truncateAll()
  await seedBase(a)
  await seedBase(b)
})

async function zamowienie(db: PrismaClient, channelNumber?: string): Promise<string> {
  const p = await product(db, `F-${Math.random().toString(36).slice(2, 8)}`, 10)
  const r = await ingestOrder(db, order([{ productId: p, qty: 1 }], { createdAtChannel: T, ...(channelNumber ? { channelNumber } : {}) }), { now: T })
  return r.orderId!
}

/** `n` faktur KSeF jednego zamówienia (paczki 1..n), co godzinę wstecz od `od`. */
async function fakturyKsef(db: PrismaClient, orderId: string, n: number, od = T, over: { status?: string; prefiks?: string } = {}) {
  for (let i = 0; i < n; i++) {
    await db.ksefInvoiceDraft.create({
      data: {
        id: `ks-${orderId}-${i}`,
        orderId,
        packageNo: i + 1,
        status: over.status ?? 'PRZYJETA',
        numer: `${over.prefiks ?? 'KS'} ${i + 1}/11/2026 ${orderId.slice(-4)}`,
        wersjaSchemy: 'FA(3)',
        bruttoGr: 1000 + i,
        nettoGr: 813,
        ksefNumer: `KSEF-${orderId.slice(-4)}-${i}`,
        createdAt: new Date(od.getTime() - i * 3600_000),
      },
    })
  }
}

async function osoba(email: string, role: MemberRole, org = ORG_A): Promise<string> {
  const u = await createUserWithHash(sys, { email, name: email, passwordHash: 'x' })
  await grantMembership(sys, { email, organizationId: org, role })
  return u.id
}

const rekord = (o: { nip?: string; email?: string; telefon?: string; firma?: string }): RekordKlienta => ({
  v: 1,
  nabywca: { imieNazwisko: 'Anna Fikcyjna', firma: o.firma ?? null },
  dostawa: null,
  punktOdbioru: null,
  faktura: o.nip ? { nazwa: o.firma ?? 'Firma Fikcyjna', nip: o.nip, ulica: 'ul. Testowa 1', kodPocztowy: '00-001', miasto: 'Warszawa', kraj: 'PL' } : null,
  telefon: o.telefon ?? null,
  email: o.email ?? null,
  uwagiKlienta: null,
  problemy: [],
})

describe('lista faktur: strony w bazie', () => {
  it('130 faktur: strony po 50 bez dziur i dubli, liczba wszystkich, najnowsze pierwsze, bez limitu 100', async () => {
    const id = await zamowienie(a)
    await fakturyKsef(a, id, 130)
    const s1 = await listaFaktur(a, { zakladka: 'faktury', ile: 50, pomin: 0 })
    const s2 = await listaFaktur(a, { zakladka: 'faktury', ile: 50, pomin: 50 })
    const s3 = await listaFaktur(a, { zakladka: 'faktury', ile: 50, pomin: 100 })
    expect([s1.razem, s2.razem, s3.razem]).toEqual([130, 130, 130])
    expect([s1.wiersze.length, s2.wiersze.length, s3.wiersze.length]).toEqual([50, 50, 30])
    const wszystkie = [...s1.wiersze, ...s2.wiersze, ...s3.wiersze]
    expect(new Set(wszystkie.map((w) => w.klucz)).size).toBe(130)
    const czasy = wszystkie.map((w) => w.data.getTime())
    expect(czasy).toEqual([...czasy].sort((x, y) => y - x))
    // dalej niż ostatnia strona: pusto, ale liczba wszystkich zostaje
    expect(await listaFaktur(a, { zakladka: 'faktury', ile: 50, pomin: 150 })).toMatchObject({ wiersze: [], razem: 130 })
    // rozmiar strony ma górną granicę
    expect((await listaFaktur(a, { zakladka: 'faktury', ile: 10_000 })).wiersze).toHaveLength(NA_STRONE_MAX > 130 ? 130 : NA_STRONE_MAX)
    // wiersz z pełnymi danymi jak dotąd (zamówienie, nabywca, brutto, stan)
    expect(s1.wiersze[0]).toMatchObject({ program: 'ksef', rodzaj: 'faktura', stan: 'WYSTAWIONA', nabywca: 'osoba prywatna', bruttoGr: 1000, pdf: null })
  })

  it('filtry razem ze stronami: okres, seria, numer (faktura, zamówienie, KSeF), błąd', async () => {
    const id1 = await zamowienie(a, 'ALG-777001')
    const id2 = await zamowienie(a)
    await fakturyKsef(a, id1, 30) // 20.11 i wstecz o godziny
    await fakturyKsef(a, id2, 5, new Date('2026-10-10T12:00:00.000Z'), { prefiks: 'FV' })
    await a.ksefInvoiceDraft.update({ where: { id: `ks-${id1}-3` }, data: { status: 'ODRZUCONA', lastError: 'KSeF odrzucił dokument' } })

    expect((await listaFaktur(a, { zakladka: 'faktury', rok: 2026, miesiac: 11, ile: 25 })).razem).toBe(30)
    expect((await listaFaktur(a, { zakladka: 'faktury', rok: 2026, miesiac: 10 })).razem).toBe(5)
    expect((await listaFaktur(a, { zakladka: 'faktury', rok: 2026 })).razem).toBe(35)
    const seria = await listaFaktur(a, { zakladka: 'faktury', seria: ' fv ', ile: 25, pomin: 0 })
    expect(seria.razem).toBe(5)
    expect(seria.wiersze.every((w) => w.numer?.startsWith('FV'))).toBe(true)
    // numer zamówienia z kanału, fragment numeru faktury, numer KSeF; bez rozróżniania wielkości liter
    expect((await listaFaktur(a, { zakladka: 'faktury', numer: 'alg-777' })).razem).toBe(30)
    expect((await listaFaktur(a, { zakladka: 'faktury', numer: `ksef-${id2.slice(-4)}-4` })).razem).toBe(1)
    expect((await listaFaktur(a, { zakladka: 'faktury', numer: '%' })).razem).toBe(0) // znak specjalny dosłownie
    const bledy = await listaFaktur(a, { zakladka: 'faktury', tylkoBledy: true })
    expect(bledy.razem).toBe(1)
    expect(bledy.wiersze[0]).toMatchObject({ stan: 'BLAD', ponow: 'ksef', blad: 'KSeF odrzucił dokument' })
    // filtr okresu + druga strona
    const st2 = await listaFaktur(a, { zakladka: 'faktury', rok: 2026, miesiac: 11, ile: 25, pomin: 25 })
    expect(st2.wiersze).toHaveLength(5)
  })

  it('wFirma: ostatnia próba paczki jako jeden wiersz, błąd z „Ponów”; zakładka Korekty osobno', async () => {
    const id = await zamowienie(a)
    const proba = (n: number, state: 'FAILED' | 'ISSUED', minut: number) =>
      a.invoiceAttempt.create({ data: { orderId: id, packageNo: 1, attemptNo: n, idExternal: `${id}/1/${n}`, state, number: state === 'ISSUED' ? 'FV 9/11/2026' : null, wfirmaDocId: state === 'ISSUED' ? '901' : null, lastError: state === 'FAILED' ? 'Brak kodu VAT' : null, createdAt: new Date(T.getTime() + minut * 60_000) } })
    await proba(1, 'FAILED', 0)
    await proba(2, 'ISSUED', 5)
    await a.invoiceAttempt.create({ data: { orderId: id, packageNo: 2, attemptNo: 1, idExternal: `${id}/2/1`, state: 'FAILED', lastError: 'Brak kodu VAT', createdAt: T } })
    await fakturyKsef(a, id, 1)
    const l = await listaFaktur(a, { zakladka: 'faktury' })
    expect(l.razem).toBe(3)
    expect(l.wiersze.filter((w) => w.program === 'wfirma').map((w) => [w.nasz, w.stan])).toEqual(
      expect.arrayContaining([
        [`${id}/1/2`, 'WYSTAWIONA'],
        [`${id}/2/1`, 'BLAD'],
      ]),
    )
    expect((await listaFaktur(a, { zakladka: 'faktury', tylkoBledy: true })).wiersze.map((w) => w.ponow)).toEqual(['wfirma'])

    // korekty: zwrot z korektą wFirmy i korekta KSeF
    await a.return.create({ data: { orderId: id, invoiceDocId: '901', correctionState: 'FAILED', lastError: 'wFirma: brak pozycji' } })
    await a.ksefInvoiceDraft.create({ data: { id: 'kor-1', orderId: id, packageNo: 1, returnId: 'zw-1', rodzaj: 'KOR', korygowanaId: `ks-${id}-0`, status: 'PRZYJETA', numer: 'KOR 1/11/2026', wersjaSchemy: 'FA(3)', bruttoGr: -1000, nettoGr: -813, createdAt: T } })
    const k = await listaFaktur(a, { zakladka: 'korekty' })
    expect(k.razem).toBe(2)
    expect(k.wiersze.map((w) => w.rodzaj)).toEqual(['korekta', 'korekta'])
    expect(k.wiersze.find((w) => w.program === 'ksef')).toMatchObject({ numer: 'KOR 1/11/2026', korygowana: `KS 1/11/2026 ${id.slice(-4)}` })
    expect(k.wiersze.find((w) => w.program === 'wfirma')).toMatchObject({ stan: 'BLAD', ponow: 'korekta-wfirma', korygowana: '901' })
    expect((await listaFaktur(a, { zakladka: 'korekty', tylkoBledy: true })).razem).toBe(1)
  })

  it('izolacja firm: druga firma nie widzi ani nie liczy cudzych dokumentów', async () => {
    const idA = await zamowienie(a)
    const idB = await zamowienie(b)
    await fakturyKsef(a, idA, 7)
    await fakturyKsef(b, idB, 3)
    expect((await listaFaktur(a, { zakladka: 'faktury' })).razem).toBe(7)
    const lb = await listaFaktur(b, { zakladka: 'faktury' })
    expect(lb.razem).toBe(3)
    expect(lb.wiersze.every((w) => w.orderId === idB)).toBe(true)
    // identyfikatory zamówień innej firmy w filtrze nic nie dają
    expect((await listaFaktur(b, { zakladka: 'faktury', zamowieniaNabywcy: [idA] })).razem).toBe(0)
  })
})

describe('lista faktur: filtr „Nabywca” (NIP, e-mail, telefon)', () => {
  it('pełny NIP, e-mail i telefon po skrótach; jeden wpis w dzienniku na wyszukanie, bez frazy', async () => {
    const zNip = await zamowienie(a)
    const zMail = await zamowienie(a)
    const inne = await zamowienie(a)
    await zapiszRekordKlienta(a, zNip, rekord({ nip: NIP, firma: 'Przykładowa Spółka Testowa' }), { source: 'RECZNE', fetchedAt: T, env: ENV })
    await zapiszRekordKlienta(a, zMail, rekord({ email: 'anna@example.test', telefon: '+48 500 000 001' }), { source: 'RECZNE', fetchedAt: T, env: ENV })
    for (const id of [zNip, zMail, inne]) await fakturyKsef(a, id, 1)
    const biuro = await osoba('biuro@example.test', 'BIURO')

    for (const [fraza, oczekiwane] of [
      [`PL ${NIP.slice(0, 3)}-${NIP.slice(3, 6)}-${NIP.slice(6, 8)}-${NIP.slice(8)}`, [zNip]],
      ['Anna@Example.test', [zMail]],
      ['500 000 001', [zMail]],
    ] as const) {
      const przed = await a.auditLog.count({ where: { entity: PODGLAD_AUDIT } })
      const w = await zamowieniaNabywcy(a, fraza, { actorId: biuro, env: ENV })
      expect(w).toEqual({ zamowienia: [...oczekiwane], komunikat: null })
      const l = await listaFaktur(a, { zakladka: 'faktury', zamowieniaNabywcy: w.zamowienia })
      expect(l.wiersze.map((x) => x.orderId)).toEqual([...oczekiwane])
      const wpisy = await a.auditLog.findMany({ where: { entity: PODGLAD_AUDIT }, orderBy: { createdAt: 'asc' } })
      expect(wpisy.length).toBe(przed + 1)
      expect(wpisy.at(-1)).toMatchObject({ entityId: 'wyszukiwanie', actorId: biuro, after: { cel: 'WYSZUKIWANIE', trafienia: 1 } })
      expect(JSON.stringify(wpisy.at(-1))).not.toContain(fraza.trim())
    }
    // fragment nazwy firmy (także środek słowa, bez wielkości liter i polskich znaków) i nazwiska: jawne pole z indeksem
    for (const [fraza, oczekiwane] of [
      ['Przykładowa', [zNip]],
      ['PRZYKLADOWA spółka', [zNip]],
      ['kładowa', [zNip]],
      ['fikcyjna', [zNip, zMail]],
    ] as const) {
      const przed = await a.auditLog.count({ where: { entity: PODGLAD_AUDIT } })
      const w = await zamowieniaNabywcy(a, fraza, { actorId: biuro, env: ENV })
      expect([...w.zamowienia].sort()).toEqual([...oczekiwane].sort())
      expect(w.komunikat).toBeNull()
      const wpisy = await a.auditLog.findMany({ where: { entity: PODGLAD_AUDIT }, orderBy: { createdAt: 'asc' } })
      expect(wpisy.length).toBe(przed + 1)
      expect(JSON.stringify(wpisy.at(-1))).not.toMatch(/przyk|kladow|fikcyj/i)
    }
    // za krótka fraza: komunikat bez szukania i bez wpisu
    const przed = await a.auditLog.count({ where: { entity: PODGLAD_AUDIT } })
    expect(await zamowieniaNabywcy(a, 'ab', { actorId: biuro, env: ENV })).toEqual({ zamowienia: [], komunikat: NABYWCA_INNA_FRAZA })
    // nazwa bez trafień: pusta lista, bez wpisu (nic nie pokazano)
    expect(await zamowieniaNabywcy(a, 'Nieistniejąca', { actorId: biuro, env: ENV })).toEqual({ zamowienia: [], komunikat: null })
    expect(await a.auditLog.count({ where: { entity: PODGLAD_AUDIT } })).toBe(przed)
  })

  it('bez dostępu do danych klientów: odmowa; NIP innej firmy nie trafia', async () => {
    const zNip = await zamowienie(a)
    await zapiszRekordKlienta(a, zNip, rekord({ nip: NIP }), { source: 'RECZNE', fetchedAt: T, env: ENV })
    const magazyn = await osoba('magazyn@example.test', 'MAGAZYN')
    expect(await zamowieniaNabywcy(a, NIP, { actorId: magazyn, env: ENV })).toEqual({ zamowienia: [], komunikat: NABYWCA_BEZ_UPRAWNIEN })
    const wlascicielB = await osoba('wlasciciel-b@example.test', 'WLASCICIEL', ORG_B)
    expect(await zamowieniaNabywcy(b, NIP, { actorId: wlascicielB, env: ENV })).toEqual({ zamowienia: [], komunikat: null })
  })
})
