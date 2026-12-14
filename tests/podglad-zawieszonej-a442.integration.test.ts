// Firma z zawieszonym kontem hostingu („tylko odczyt i eksport”) czyta dane klienta na karcie zamówienia,
// w szukaniu po kliencie, w kolumnie „Klient” listy i w treści wiadomości do klienta, a wpis dziennika podglądów powstaje (klient systemowy, firma
// z klienta firmy). Zamknięte konto: brak danych. Firma bez konta hostingu: bez zmian. Dane fikcyjne.
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { MemberRole, PrismaClient } from '@prisma/client'
import type { OrderRecipient } from '@/lib/adaptery/kontrakt'
import { createUserWithHash, grantMembership } from '@/lib/auth/sesje'
import { createOrgClient, ZapisWstrzymanyError } from '@/lib/db'
import { zapiszWpisPodgladu } from '@/lib/klienci/dziennik'
import { daneKlienta, klienciNaLiscie, PODGLAD_AUDIT } from '@/lib/klienci/odczyt'
import { zamowieniaKlienta } from '@/lib/klienci/szukaj-klienta'
import { rekordZOdbiorcy } from '@/lib/klienci/rekord'
import { szukajKlientaFragmentem } from '@/lib/klienci/szukaj-fragment'
import { trescWiadomosci, zaszyfrujWiadomosc } from '@/lib/klienci/wiadomosc'
import { zapiszRekordKlienta } from '@/lib/klienci/zapis'
import { ingestOrder } from '@/lib/rdzen/zamowienia'
import { ORG_A, ORG_B, testDb, testSystemDb, truncateAll } from './db'
import { testAppDbUrl, testDbUrl } from './global-setup'
import { order, product, seedBase } from './rdzen-fixtures'
import { daneDoWiadomosci } from '@/lib/wiadomosci/dane'
import { KANAL } from '@/lib/wiadomosci/kanaly'
import { wiadomosciZamowienia } from '@/lib/wiadomosci/lista'
import { STARTOWE, szablonyWiadomosci } from '@/lib/wiadomosci/szablony'

vi.mock('server-only', () => ({}))
// klient systemowy wpisu przy zawieszeniu (`systemPrisma`) łączy się z bazą testów
const poprzedniUrl = process.env.DATABASE_URL
process.env.DATABASE_URL = testDbUrl()

const sys = testSystemDb()
const a = testDb()
const b = testDb({ organizationId: ORG_B })
const aRo = createOrgClient(ORG_A, { appConnectionString: testAppDbUrl(), readOnly: true })
afterAll(async () => {
  for (const d of [a, b, aRo]) await d.$disconnect()
  if (poprzedniUrl === undefined) delete process.env.DATABASE_URL
  else process.env.DATABASE_URL = poprzedniUrl
})

const T = new Date('2026-11-04T10:00:00.000Z')
const ENV = { DANE_KLIENTA_ZAPIS: '1', CUSTOMER_DATA_KEYS: `1:${'1'.repeat(64)}`, CUSTOMER_LOOKUP_KEY: 'a'.repeat(64) }
const ODBIORCA: OrderRecipient = {
  dostawa: { imieNazwisko: 'Jan Testowy', firma: null, ulica: 'ul. Fikcyjna 17', numerDomu: '17', numerLokalu: null, kodPocztowy: '60-001', miasto: 'Poznań', kraj: 'PL', telefon: '+48 500 000 000', email: 'jan@example.test' },
  punktOdbioru: null,
  faktura: null,
  problemy: [],
}

const stan = (org: string, s: 'suspended' | 'closed' | 'active') =>
  sys.hostingAccount.upsert({ where: { organizationId: org }, create: { organizationId: org, stan: s }, update: { stan: s } })

async function osoba(email: string, role: MemberRole, org = ORG_A): Promise<string> {
  const u = await createUserWithHash(sys, { email, name: email, passwordHash: 'x' })
  await grantMembership(sys, { email, organizationId: org, role })
  return u.id
}

async function zamowienieZKlientem(c: PrismaClient): Promise<string> {
  const pid = await product(c, `HERB-${Math.random().toString(36).slice(2, 8)}`, 50)
  const r = await ingestOrder(c, { ...order([{ productId: pid, qty: 1 }], { createdAtChannel: T }), externalId: `Z-${Math.random().toString(36).slice(2, 8)}` }, { now: T })
  await zapiszRekordKlienta(c, r.orderId!, rekordZOdbiorcy(ODBIORCA), { source: 'RECZNE', fetchedAt: T, env: ENV })
  return r.orderId!
}

const wpisy = (org: string) => sys.auditLog.findMany({ where: { organizationId: org, entity: PODGLAD_AUDIT }, orderBy: { createdAt: 'asc' }, select: { entityId: true, actorId: true, after: true } })

let owner: string
let id: string
beforeEach(async () => {
  await truncateAll()
  for (const db of [a, b]) await seedBase(db)
  owner = await osoba('wlasciciel@example.com', 'WLASCICIEL')
  id = await zamowienieZKlientem(a)
})

describe('zawieszone konto hostingu: dane klienta z wpisem w dzienniku podglądów', () => {
  it('karta zamówienia, szukanie po kliencie i lista: dane wychodzą, wpisy powstają w firmie z sesji', async () => {
    await stan(ORG_A, 'suspended')
    const przed = (await wpisy(ORG_A)).length
    const d = await daneKlienta(aRo, id, { actorId: owner, zakres: 'PELNY', cel: 'PODGLAD', env: ENV })
    expect(d.stan).toBe('PELNY')
    expect(await zamowieniaKlienta(aRo, 'jan@example.test', { actorId: owner, env: ENV })).toMatchObject({ stan: 'OK', orderIds: [id] })
    expect(await szukajKlientaFragmentem(aRo, 'Testowy', { actorId: owner, env: ENV })).toMatchObject({ stan: 'OK' })
    const lista = await klienciNaLiscie(aRo, [{ id }], { actorId: owner, env: ENV })
    expect(lista.get(id)).toBe('Jan Testowy')
    const w = (await wpisy(ORG_A)).slice(przed)
    expect(w.map((x) => x.entityId)).toEqual([id, 'wyszukiwanie', 'wyszukiwanie', 'lista'])
    expect(w.every((x) => x.actorId === owner)).toBe(true)
    // nic w firmie B i bez danych osobowych w dzienniku
    expect(await wpisy(ORG_B)).toHaveLength(0)
    expect(JSON.stringify(w)).not.toMatch(/Jan|Testowy|example\.test/)
    // reszta firmy dalej tylko do odczytu
    await expect(aRo.order.update({ where: { id }, data: { cancelReason: 'x' } })).rejects.toBeInstanceOf(ZapisWstrzymanyError)
  })

  it('treść wiadomości do klienta: przy zawieszeniu czytelna z wpisem w firmie z sesji, przy zamknięciu brak treści', async () => {
    const mid = 'wiadomosc-zawieszona-1'
    const szyfr = zaszyfrujWiadomosc(ENV, ORG_A, mid, 'Dzień dobry, paczka wyjdzie jutro.')
    await a.orderMessage.create({ data: { id: mid, orderId: id, channel: 'MAIL', formKey: 'k-zawieszona-1', subject: 'Paczka', ...szyfr, state: 'SENT', actorId: `user:${owner}` } })
    await stan(ORG_A, 'suspended')
    const przed = (await wpisy(ORG_A)).length
    expect(await trescWiadomosci(aRo, { orderId: id, messageId: mid, userId: owner, env: ENV })).toEqual({ stan: 'OK', tresc: 'Dzień dobry, paczka wyjdzie jutro.' })
    const w = (await wpisy(ORG_A)).slice(przed)
    expect(w).toEqual([{ entityId: id, actorId: owner, after: { cel: 'PODGLAD', zakres: 'WIADOMOSC' } }])
    expect(await wpisy(ORG_B)).toHaveLength(0)
    await stan(ORG_A, 'closed')
    await expect(trescWiadomosci(aRo, { orderId: id, messageId: mid, userId: owner, env: ENV })).rejects.toBeInstanceOf(ZapisWstrzymanyError)
    expect((await wpisy(ORG_A)).length).toBe(przed + 1)
  })

  it('osoba z firmy B nie zapisze wpisu w firmie A, klucz API też nie (dane nie wychodzą)', async () => {
    await stan(ORG_A, 'suspended')
    const obca = await osoba('obca@example.com', 'WLASCICIEL', ORG_B)
    const przed = (await wpisy(ORG_A)).length
    await expect(zapiszWpisPodgladu(aRo, { entityId: id, actorId: obca, after: { cel: 'PODGLAD' } })).rejects.toBeInstanceOf(ZapisWstrzymanyError)
    await expect(zapiszWpisPodgladu(aRo, { entityId: id, actorId: 'api:klucz', after: { cel: 'PODGLAD' } })).rejects.toBeInstanceOf(ZapisWstrzymanyError)
    expect((await wpisy(ORG_A)).length).toBe(przed)
    expect(await wpisy(ORG_B)).toHaveLength(0)
  })

  it('zamknięte konto (klient tylko do odczytu): brak wpisu, więc brak danych', async () => {
    await stan(ORG_A, 'closed')
    const przed = (await wpisy(ORG_A)).length
    await expect(daneKlienta(aRo, id, { actorId: owner, zakres: 'PELNY', cel: 'PODGLAD', env: ENV })).rejects.toBeInstanceOf(ZapisWstrzymanyError)
    await expect(klienciNaLiscie(aRo, [{ id }], { actorId: owner, env: ENV })).rejects.toBeInstanceOf(ZapisWstrzymanyError)
    expect((await wpisy(ORG_A)).length).toBe(przed)
  })

  it('firma bez szablonów startowych przy zawieszeniu: karta zamówienia i ekran szablonów czytają bez zapisu', async () => {
    expect(await a.orderMessageTemplate.count()).toBe(0)
    await stan(ORG_A, 'suspended')
    // ekran Ustawienia → Poczta → Wiadomości do klienta (page.tsx) i sekcja „Wiadomości do klienta” karty zamówienia
    // (wiadomosci.tsx): te same odczyty co render, klientem tylko do odczytu
    expect(await szablonyWiadomosci(aRo)).toEqual([])
    const [lista, dane, szablony, dostepnosc] = await Promise.all([
      wiadomosciZamowienia(aRo, id),
      daneDoWiadomosci(aRo, id, { imie: 'Jan', telefon: null }),
      szablonyWiadomosci(aRo, { tylkoWlaczone: true }),
      KANAL.EMAIL.dostepnosc(aRo, ENV, await aRo.order.findUniqueOrThrow({ where: { id }, select: { channel: true, channelAccountId: true } })),
    ])
    expect(lista).toEqual([])
    expect(dane).not.toBeNull()
    expect(szablony).toEqual([])
    expect(typeof dostepnosc === 'string' || dostepnosc === null).toBe(true)
    expect(await a.orderMessageTemplate.count()).toBe(0)
    // po odwieszeniu pierwszy odczyt zwykłym klientem dokłada startowe (raz)
    await stan(ORG_A, 'active')
    expect((await szablonyWiadomosci(a)).map((s) => s.key)).toEqual(STARTOWE.map((s) => s.key))
    expect(await szablonyWiadomosci(aRo)).toHaveLength(STARTOWE.length)
    expect(await a.orderMessageTemplate.count()).toBe(STARTOWE.length)
  })

  it('firma bez konta hostingu: wpis zwykłym klientem firmy, jak dotąd', async () => {
    expect(await sys.hostingAccount.count({ where: { organizationId: ORG_A } })).toBe(0)
    const d = await daneKlienta(a, id, { actorId: owner, zakres: 'PELNY', cel: 'PODGLAD', env: ENV })
    expect(d.stan).toBe('PELNY')
    expect((await wpisy(ORG_A)).at(-1)).toMatchObject({ entityId: id, actorId: owner })
  })
})
