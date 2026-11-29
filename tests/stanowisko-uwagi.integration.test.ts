// Uwagi klienta i uwagi biura przy pakowaniu (okno pakowania, karta pakowania, „Spakowano”):
//  1. uwagi klienta z zapisanych danych klienta przez bramkę: osoba z `pakowanie.stanowisko` (także rola Magazyn ze
//     skrótem) dostaje wyłącznie tekst uwag, bez imienia, adresu i kontaktu; ślad KLIENT_PODGLAD cel PAKOWANIE bez treści;
//  2. „Spakowano” wymaga odhaczenia, gdy uwagi są; zamówienie bez uwag bez zmian;
//  3. karta pakowania ma te same uwagi; uszkodzony rekord jednego zamówienia nie wywraca wydruku ani okna;
//  4. uwagi biura = notatki zamówienia z „Pokaż przy pakowaniu”;
//  5. bez `pakowanie.stanowisko` odmowa ze śladem; `daneKlienta` z celem PAKOWANIE zawsze odmawia.
// Dane wyłącznie fikcyjne, bez połączeń z kanałami.
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { MemberRole, PrismaClient } from '@prisma/client'
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs'
import type { OrderRecipient } from '@/lib/adaptery/kontrakt'
import { createUserWithHash, grantMembership } from '@/lib/auth/sesje'
import { daneKlienta, PODGLAD_AUDIT, uwagiKlientaDoPakowania } from '@/lib/klienci/odczyt'
import { rekordZOdbiorcy } from '@/lib/klienci/rekord'
import { zapiszRekordKlienta } from '@/lib/klienci/zapis'
import { ingestOrder } from '@/lib/rdzen/zamowienia'
import { BladStanowiska, rozpoznajSkan, zakonczCwiczenie, type WynikSkanu } from '@/lib/stanowisko/cwiczenie'
import { gabarytyDla } from '@/lib/stanowisko/gabaryty'
import { drukujKarty } from '@/lib/stanowisko/karty'
import { ORG_A, testDb, testSystemDb, truncateAll } from './db'
import { order, product, seedBase } from './rdzen-fixtures'

vi.mock('server-only', () => ({}))

const db = testDb()
const sys = testSystemDb()
afterAll(async () => {
  await db.$disconnect()
})

const NAZWISKO = 'Jan Testowy'
const ULICA = 'ul. Fikcyjna 17'
const EMAIL = 'jan@example.test'
const TELEFON = '+48 500 000 000'
const UWAGI = 'Prezent, proszę bez paragonu i bez cen'
const ODBIORCA: OrderRecipient = {
  dostawa: { imieNazwisko: NAZWISKO, firma: null, ulica: ULICA, numerDomu: '17', numerLokalu: null, kodPocztowy: '60-001', miasto: 'Poznań', kraj: 'PL', telefon: TELEFON, email: EMAIL },
  punktOdbioru: null,
  faktura: null,
  problemy: [],
}
const ENV = { DANE_KLIENTA_ZAPIS: '1', CUSTOMER_DATA_KEYS: `1:${'1'.repeat(64)}`, CUSTOMER_LOOKUP_KEY: 'a'.repeat(64) }
const ids: Record<string, string> = {}

async function osoba(email: string, role: MemberRole, extra: { permissions?: string[]; deniedPermissions?: string[] } = {}): Promise<string> {
  const u = await createUserWithHash(sys, { email, name: email, passwordHash: 'x' })
  await grantMembership(sys, { email, organizationId: ORG_A, role, ...extra })
  return u.id
}

async function zamowienie(c: PrismaClient, externalId: string, uwagi: string | null): Promise<string> {
  const pid = await product(c, `HERB-${externalId}`, 20)
  const id = (await ingestOrder(c, order([{ productId: pid, qty: 1 }], { externalId, createdAtChannel: new Date() }))).orderId!
  await zapiszRekordKlienta(c, id, rekordZOdbiorcy(ODBIORCA, uwagi), { source: 'KANAL', fetchedAt: new Date(), env: ENV })
  return id
}

function ok(w: WynikSkanu): Extract<WynikSkanu, { typ: 'ok' }> {
  if (w.typ !== 'ok') throw new Error(`oczekiwane ok, jest: ${w.blokada.rodzaj} — ${w.blokada.komunikat}`)
  return w
}

async function tekstPdf(pdf: Buffer): Promise<string> {
  const zadanie = getDocument({ data: new Uint8Array(pdf), useSystemFonts: false })
  const d = await zadanie.promise
  let out = ''
  for (let i = 1; i <= d.numPages; i++) out += (await (await d.getPage(i)).getTextContent()).items.map((x) => ('str' in x ? x.str : '')).join(' ')
  await zadanie.destroy()
  return out.replace(/\s+/g, ' ')
}

/** Karta i otwarcie okna przez skan, jak na stanowisku. */
async function otworz(id: string, userId: string) {
  const { wydruki } = await drukujKarty(db, [id], { userId, nazwa: 'Magazyn' })
  return ok(await rozpoznajSkan(db, `]C1${wydruki[0]!.kod}\r\n`, { userId }))
}

const wpisy = async (orderId: string) =>
  (await db.auditLog.findMany({ where: { entity: PODGLAD_AUDIT, entityId: orderId }, orderBy: { createdAt: 'asc' } })).map((w) => w.after as Record<string, string>).filter((a) => a.cel === 'PAKOWANIE')

beforeEach(async () => {
  await truncateAll()
  await seedBase(db)
  vi.stubEnv('CUSTOMER_DATA_KEYS', ENV.CUSTOMER_DATA_KEYS) // okno i karta czytają klucz z env procesu (jak panel)
  ids.magazyn = await osoba('magazyn@firma-a.test', 'MAGAZYN')
  ids.biuro = await osoba('biuro@firma-a.test', 'BIURO')
  ids.wlasciciel = await osoba('wlasciciel@firma-a.test', 'WLASCICIEL')
})
afterEach(() => {
  vi.unstubAllEnvs()
})

describe('uwagi klienta w oknie pakowania', () => {
  it('Magazyn widzi sam tekst uwag, bez innych danych klienta; ślad PAKOWANIE bez treści; „Spakowano” wymaga odhaczenia', async () => {
    const id = await zamowienie(db, '48213', UWAGI)
    const w = await otworz(id, ids.magazyn!)
    expect(w.zamowienie.komentarzKlienta).toBe(UWAGI)
    expect(w.zamowienie.uwagiBiura).toBeNull()
    const ekran = JSON.stringify(w.zamowienie)
    for (const s of [NAZWISKO, 'Testowy', ULICA, EMAIL, TELEFON]) expect(ekran).not.toContain(s)

    const slady = await wpisy(id)
    expect(slady.map((s) => [s.zakres, s.miejsce, s.wynik])).toEqual([
      ['UWAGI', 'KARTA', undefined],
      ['UWAGI', 'OKNO', undefined],
    ])
    expect(JSON.stringify(await db.auditLog.findMany())).not.toContain('paragonu')

    const zebrane = Object.fromEntries(w.zamowienie.pozycje.map((p) => [p.klucz, p.ilosc]))
    const gabaryt = gabarytyDla(w.zamowienie.carrier)[0]!
    await expect(zakonczCwiczenie(db, { drillId: w.cwiczenie.drillId, wynik: 'SPAKOWANE', gabaryt, zebrane, uwagiOdhaczone: false, userId: ids.magazyn! })).rejects.toThrow(BladStanowiska)
    await expect(zakonczCwiczenie(db, { drillId: w.cwiczenie.drillId, wynik: 'SPAKOWANE', gabaryt, zebrane, uwagiOdhaczone: true, userId: ids.magazyn! })).resolves.toEqual({ wynik: 'SPAKOWANE' })
    expect((await wpisy(id)).map((s) => s.miejsce)).toEqual(['KARTA', 'OKNO', 'ZAPIS', 'ZAPIS'])
  })

  it('zamówienie bez uwag: bez komentarza i bez wymogu odhaczenia', async () => {
    const id = await zamowienie(db, '48214', null)
    const w = await otworz(id, ids.magazyn!)
    expect(w.zamowienie.komentarzKlienta).toBeNull()
    const zebrane = Object.fromEntries(w.zamowienie.pozycje.map((p) => [p.klucz, p.ilosc]))
    await expect(
      zakonczCwiczenie(db, { drillId: w.cwiczenie.drillId, wynik: 'SPAKOWANE', gabaryt: gabarytyDla(w.zamowienie.carrier)[0]!, zebrane, uwagiOdhaczone: false, userId: ids.magazyn! }),
    ).resolves.toEqual({ wynik: 'SPAKOWANE' })
  })

  it('karta pakowania ma uwagi klienta (Magazyn: bez adresu); uszkodzony rekord jednego zamówienia pomija tylko jego', async () => {
    const zle = await zamowienie(db, '48215', 'Uwaga z uszkodzonego rekordu')
    const dobre = await zamowienie(db, '48216', UWAGI)
    const r = await db.orderCustomer.findUniqueOrThrow({ where: { orderId: zle } })
    await db.orderCustomer.update({ where: { orderId: zle }, data: { authTag: Buffer.alloc(r.authTag.length, 7) } })

    const { pdf, wydruki } = await drukujKarty(db, [zle, dobre], { userId: ids.magazyn!, nazwa: 'Magazyn' })
    const tekst = await tekstPdf(pdf)
    expect(tekst).toContain('bez paragonu')
    expect(tekst).not.toContain('uszkodzonego')
    expect(tekst).not.toContain(ULICA)
    expect((await wpisy(zle)).map((s) => s.wynik)).toEqual(['BLAD_SZYFRU'])

    // okno zamówienia z uszkodzonym rekordem otwiera się bez uwag
    const w = ok(await rozpoznajSkan(db, `]C1${wydruki[0]!.kod}\r\n`, { userId: ids.magazyn! }))
    expect(w.zamowienie.komentarzKlienta).toBeNull()
  })

  it('uwagi biura: tylko notatki z „Pokaż przy pakowaniu”, od najstarszej', async () => {
    const id = await zamowienie(db, '48217', null)
    await db.orderNote.create({ data: { orderId: id, body: 'Dołożyć próbkę gratis', actorId: `user:${ids.biuro}`, showOnCard: true, createdAt: new Date(Date.now() - 60_000) } })
    await db.orderNote.create({ data: { orderId: id, body: 'Notatka tylko dla biura', actorId: `user:${ids.biuro}`, showOnCard: false } })
    await db.orderNote.create({ data: { orderId: id, body: 'Szkło: owinąć folią', actorId: `user:${ids.biuro}`, showOnCard: true } })
    const w = await otworz(id, ids.magazyn!)
    expect(w.zamowienie.uwagiBiura).toBe('Dołożyć próbkę gratis\nSzkło: owinąć folią')
    const zebrane = Object.fromEntries(w.zamowienie.pozycje.map((p) => [p.klucz, p.ilosc]))
    const gabaryt = gabarytyDla(w.zamowienie.carrier)[0]!
    await expect(zakonczCwiczenie(db, { drillId: w.cwiczenie.drillId, wynik: 'SPAKOWANE', gabaryt, zebrane, uwagiOdhaczone: false, userId: ids.magazyn! })).rejects.toThrow(/odhacz/)
  })
})

describe('bramka uwag', () => {
  it('bez pakowanie.stanowisko odmowa ze śladem; daneKlienta z celem PAKOWANIE zawsze odmawia', async () => {
    const id = await zamowienie(db, '48218', UWAGI)
    expect((await uwagiKlientaDoPakowania(db, [{ id }], { actorId: ids.biuro!, miejsce: 'OKNO' })).size).toBe(0)
    expect((await wpisy(id)).map((s) => s.wynik)).toEqual(['ODMOWA'])
    const odebrane = await osoba('magazyn2@firma-a.test', 'MAGAZYN', { deniedPermissions: ['pakowanie.stanowisko', 'pakowanie.przejecie'] })
    expect((await uwagiKlientaDoPakowania(db, [{ id }], { actorId: odebrane, miejsce: 'OKNO' })).size).toBe(0)
    expect((await uwagiKlientaDoPakowania(db, [{ id }], { actorId: 'system:test', miejsce: 'OKNO' })).size).toBe(0)
    expect(await daneKlienta(db, id, { actorId: ids.wlasciciel!, zakres: 'PELNY', cel: 'PAKOWANIE' })).toEqual({ stan: 'BEZ_UPRAWNIEN' })
    expect(await daneKlienta(db, id, { actorId: ids.magazyn!, zakres: 'SKROT', cel: 'PAKOWANIE' })).toEqual({ stan: 'BEZ_UPRAWNIEN' })
  })

  it('paczka dodatkowa bez własnych danych bierze uwagi zamówienia głównego; brak klucza = bez uwag, bez wyjątku', async () => {
    const glowne = await zamowienie(db, '48219', UWAGI)
    const pid = await product(db, 'HERB-dod', 5)
    const dodatkowa = (await ingestOrder(db, order([{ productId: pid, qty: 1 }], { externalId: '48220', createdAtChannel: new Date() }))).orderId!
    const m = await uwagiKlientaDoPakowania(db, [{ id: dodatkowa, parentOrderId: glowne }], { actorId: ids.magazyn!, miejsce: 'OKNO' })
    expect(m.get(dodatkowa)).toBe(UWAGI)
    const bezKlucza = await uwagiKlientaDoPakowania(db, [{ id: glowne }], { actorId: ids.magazyn!, miejsce: 'OKNO', env: {} })
    expect(bezKlucza.size).toBe(0)
    expect((await wpisy(glowne)).map((s) => s.wynik)).toEqual([undefined, 'BRAK_KLUCZA'])
  })
})
