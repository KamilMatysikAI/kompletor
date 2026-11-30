// Szukanie zamówień po loginie albo numerze konta kupującego w kanale (Allegro `buyer.login`, `buyer.id`) przez
// skróty HMAC `OrderCustomer.buyerLoginHash`/`buyerIdHash`: zapis liczy skróty, pełna wartość bez wielkości liter
// i spacji, kupujący z kilkoma zamówieniami, izolacja firm, filtr nabywcy faktur, czyszczenie przy usunięciu danych,
// przeliczenie przy rotacji, uzupełnienie starszych rekordów (na sucho, zapis, powtórka), licznik w ustawieniach,
// migracja (kolumny i indeksy). Dane fikcyjne, bez sieci.
import { afterAll, beforeEach, describe, expect, it } from 'vitest'
import type { MemberRole, PrismaClient } from '@prisma/client'
import { createUserWithHash, grantMembership } from '@/lib/auth/sesje'
import { zamowieniaNabywcy } from '@/lib/dokumenty/lista-nabywca'
import { uzupelnijSkrotyKont } from '@/lib/klienci/konta-uzupelnij'
import { PODGLAD_AUDIT } from '@/lib/klienci/odczyt'
import type { RekordKlienta } from '@/lib/klienci/rekord'
import { usunDaneKlientow } from '@/lib/klienci/retencja'
import { zamowieniaKlienta } from '@/lib/klienci/szukaj-klienta'
import { reencryptCustomers } from '@/lib/klienci/szyfr'
import { licznikiKlientow } from '@/lib/klienci/ustawienia'
import { zapiszRekordKlienta } from '@/lib/klienci/zapis'
import { adresZamowienKupujacego, filtryZSzukaniem } from '@/lib/panel/szukaj-lista'
import { SORT_DOMYSLNY, stronaListy } from '@/lib/panel/zamowienia-lista'
import { ingestOrder } from '@/lib/rdzen/zamowienia'
import { ORG_A, ORG_B, testDb, testSystemDb, truncateAll } from './db'
import { order, product, seedBase } from './rdzen-fixtures'

const a = testDb()
const b = testDb({ organizationId: ORG_B })
const sys = testSystemDb()
afterAll(async () => {
  await a.$disconnect()
  await b.$disconnect()
})

const ENV = { CUSTOMER_DATA_KEYS: `1:${'7'.repeat(64)}`, CUSTOMER_LOOKUP_KEY: 'd'.repeat(64) }
const T = new Date('2026-11-20T12:00:00.000Z')

beforeEach(async () => {
  await truncateAll()
  await seedBase(a)
  await seedBase(b)
})

async function zamowienie(db: PrismaClient, kiedy = T, o: { productId?: string; externalId?: string } = {}): Promise<string> {
  const p = o.productId ?? (await product(db, `K-${Math.random().toString(36).slice(2, 8)}`, 10))
  return (await ingestOrder(db, order([{ productId: p, qty: 1 }], { createdAtChannel: kiedy, ...(o.externalId ? { externalId: o.externalId } : {}) }), { now: kiedy })).orderId!
}

async function osoba(email: string, role: MemberRole, org = ORG_A): Promise<string> {
  const u = await createUserWithHash(sys, { email, name: email, passwordHash: 'x' })
  await grantMembership(sys, { email, organizationId: org, role })
  return u.id
}

const rekord = (o: { login?: string; id?: string; kto?: string }): RekordKlienta => ({
  v: 1,
  nabywca: { imieNazwisko: o.kto ?? 'Zofia Przykładowa', firma: null },
  dostawa: null,
  punktOdbioru: null,
  faktura: null,
  telefon: null,
  email: 'a1b2c3+abc@allegromail.pl',
  uwagiKlienta: null,
  problemy: [],
  ...(o.login ? { login: o.login } : {}),
  ...(o.id ? { idKupujacego: o.id } : {}),
})

const zapisz = (db: PrismaClient, id: string, k: RekordKlienta) => zapiszRekordKlienta(db, id, k, { source: 'KANAL', fetchedAt: T, env: ENV })
const ids = async (db: PrismaClient, fraza: string, actorId: string) => {
  const w = await zamowieniaKlienta(db, fraza, { actorId, env: ENV })
  return w.stan === 'OK' ? [...w.orderIds].sort() : w.stan
}

describe('szukanie po loginie i numerze konta kupującego', () => {
  it('login i numer: pełna wartość, bez wielkości liter i spacji; kupujący z dwoma zamówieniami; skrót zamiast jawnej wartości', async () => {
    const z1 = await zamowienie(a)
    const z2 = await zamowienie(a)
    const inny = await zamowienie(a)
    await zapisz(a, z1, rekord({ login: 'Kupujacy_Testowy', id: '87654321' }))
    await zapisz(a, z2, rekord({ login: 'kupujacy_testowy', id: '87654321' }))
    await zapisz(a, inny, rekord({ login: 'ktos.inny', id: '11223344' }))
    const szef = await osoba('szef-k1@example.test', 'WLASCICIEL')
    const oba = [z1, z2].sort()
    expect(await ids(a, 'kupujacy_testowy', szef)).toEqual(oba)
    expect(await ids(a, ' KUPUJACY_Testowy ', szef)).toEqual(oba)
    expect(await ids(a, 'kupujacy _testowy', szef)).toEqual(oba) // spacja w środku (przepisane z ekranu)
    expect(await ids(a, '87654321', szef)).toEqual(oba)
    expect(await ids(a, '8765 4321', szef)).toEqual(oba)
    expect(await ids(a, 'KTOS.INNY', szef)).toEqual([inny])
    expect(await ids(a, 'kupujacy', szef)).toEqual([]) // fragment loginu nie trafia (skrót pełnej wartości)
    const r = await sys.orderCustomer.findUniqueOrThrow({ where: { orderId: z1 } })
    expect(r.buyerLoginHash).toMatch(/^[0-9a-f]{64}$/)
    expect(r.buyerIdHash).toMatch(/^[0-9a-f]{64}$/)
    expect(JSON.stringify({ ...r, ciphertext: null, iv: null, authTag: null })).not.toMatch(/kupujacy|87654321/i)
  })

  it('rekord bez loginu: skróty jako pusty tekst (policzone), pusta fraza nie trafia w takie rekordy', async () => {
    const z = await zamowienie(a)
    await zapisz(a, z, rekord({}))
    const r = await sys.orderCustomer.findUniqueOrThrow({ where: { orderId: z }, select: { buyerLoginHash: true, buyerIdHash: true } })
    expect(r).toEqual({ buyerLoginHash: '', buyerIdHash: '' })
    const szef = await osoba('szef-k2@example.test', 'WLASCICIEL')
    expect(await ids(a, 'ab', szef)).toBe('INNA_FRAZA')
    expect(await ids(a, 'xyz', szef)).toEqual([])
  })

  it('izolacja firm, uprawnienie klienci.dane, ślad w dzienniku tylko przy trafieniu i bez frazy', async () => {
    const zA = await zamowienie(a)
    const zB = await zamowienie(b)
    await zapisz(a, zA, rekord({ login: 'kupujacy_testowy', id: '87654321' }))
    await zapisz(b, zB, rekord({ login: 'kupujacy_testowy', id: '87654321' }))
    const szefA = await osoba('szef-k3@example.test', 'WLASCICIEL')
    const szefB = await osoba('szef-k3b@example.test', 'WLASCICIEL', ORG_B)
    const mag = await osoba('magazyn-k3@example.test', 'MAGAZYN')
    expect(await ids(a, 'kupujacy_testowy', szefA)).toEqual([zA])
    expect(await ids(b, 'kupujacy_testowy', szefB)).toEqual([zB])
    expect(await ids(a, 'kupujacy_testowy', mag)).toBe('BEZ_UPRAWNIEN')
    // skrót zależy od firmy: ten sam login w dwóch firmach ma różne skróty
    const [hA, hB] = await Promise.all([zA, zB].map((orderId) => sys.orderCustomer.findUniqueOrThrow({ where: { orderId }, select: { buyerLoginHash: true } })))
    expect(hA!.buyerLoginHash).not.toBe(hB!.buyerLoginHash)
    expect(await ids(a, 'nieznany_login', szefA)).toEqual([])
    const wpisy = await a.auditLog.findMany({ where: { entity: PODGLAD_AUDIT, actorId: szefA } })
    expect(wpisy).toHaveLength(1)
    expect(wpisy[0]).toMatchObject({ after: { cel: 'WYSZUKIWANIE', trafienia: 1 } })
    expect(JSON.stringify(wpisy[0])).not.toMatch(/kupujacy|nieznany/i)
  })

  it('filtr „Nabywca” listy faktur znajduje zamówienia po loginie', async () => {
    const z = await zamowienie(a)
    await zapisz(a, z, rekord({ login: 'kupujacy_testowy' }))
    const biuro = await osoba('szef-k4@example.test', 'WLASCICIEL')
    expect(await zamowieniaNabywcy(a, 'Kupujacy_Testowy', { actorId: biuro, env: ENV })).toEqual({ zamowienia: [z], komunikat: null })
    // same cyfry bez trafień (ani NIP, ani telefon, ani numer konta): podpowiedź, co wpisać
    expect(await zamowieniaNabywcy(a, '12345', { actorId: biuro, env: ENV })).toMatchObject({ zamowienia: [], komunikat: expect.stringMatching(/co najmniej 3 litery/) })
  })

  it('bez klucza skrótów: fraza jednym słowem szuka dalej po nazwie, login nie trafia', async () => {
    const z = await zamowienie(a)
    await zapisz(a, z, rekord({ login: 'kupujacy_testowy', kto: 'Zofia Przykładowa' }))
    const szef = await osoba('szef-k5@example.test', 'WLASCICIEL')
    const bezKlucza = { CUSTOMER_DATA_KEYS: ENV.CUSTOMER_DATA_KEYS }
    expect(await zamowieniaKlienta(a, 'przykładowa', { actorId: szef, env: bezKlucza })).toMatchObject({ stan: 'OK', orderIds: [z] })
    expect(await zamowieniaKlienta(a, '87654321', { actorId: szef, env: bezKlucza })).toEqual({ stan: 'INNA_FRAZA' })
  })
})

describe('link „Pokaż zamówienia tego klienta” z karty: tylko ten kupujący', () => {
  // adres z karty → filtry listy → strona listy, tak jak w panelu
  const lista = async (login: string, actorId: string, canKlient = true, tokenDla = actorId) => {
    const href = adresZamowienKupujacego(ENV, ORG_A, tokenDla, login)
    expect(href).not.toContain(login)
    const sp = Object.fromEntries(new URL(href, 'http://x').searchParams)
    const { f, szukanie } = await filtryZSzukaniem(sp, { db: a, actorId, organizationId: ORG_A, canKlient, env: ENV })
    const ids = (await stronaListy(a, f, { sort: SORT_DOMYSLNY, pomin: 0, ile: 50 })).wiersze.map((w) => w.id).sort()
    return { ids, szukanie }
  }

  it('login równy nazwie produktu: bez zamówień z tym produktem', async () => {
    const p = await product(a, 'SKU-ZIELONA', 10)
    await a.product.update({ where: { id: p }, data: { title: 'zielonapianka' } })
    const zProduktem = await zamowienie(a, T, { productId: p })
    const z1 = await zamowienie(a)
    const z2 = await zamowienie(a)
    await zapisz(a, z1, rekord({ login: 'ZielonaPianka' }))
    await zapisz(a, z2, rekord({ login: 'zielonapianka' }))
    await zapisz(a, zProduktem, rekord({ login: 'ktos.inny' }))
    const szef = await osoba('szef-k6@example.test', 'WLASCICIEL')
    const { ids, szukanie } = await lista('ZielonaPianka', szef)
    expect(ids).toEqual([z1, z2].sort())
    expect(szukanie).toMatchObject({ fraza: null, komunikat: null, stary: { rodzaj: 'konto', ile: 2, login: 'ZielonaPianka' } })
    const wpis = await a.auditLog.findFirstOrThrow({ where: { entity: PODGLAD_AUDIT, actorId: szef } })
    expect(wpis.after).toEqual({ cel: 'WYSZUKIWANIE', trafienia: 2, zakres: 'KONTO' })
  })

  it('login równy nazwisku innego klienta: bez zamówień tego klienta', async () => {
    const kupujacy = await zamowienie(a)
    const innyKlient = await zamowienie(a)
    await zapisz(a, kupujacy, rekord({ login: 'przykladowa', kto: 'Jan Testowy' }))
    await zapisz(a, innyKlient, rekord({ login: 'zupelnie.inny', kto: 'Zofia Przykładowa' }))
    const szef = await osoba('szef-k7@example.test', 'WLASCICIEL')
    expect((await lista('przykladowa', szef)).ids).toEqual([kupujacy])
  })

  it('login z samych znaków a–f i cyfr: bez zamówień z takim fragmentem numeru', async () => {
    const kupujacy = await zamowienie(a)
    const zNumerem = await zamowienie(a, T, { externalId: '0f1edada-0000-4000-8000-000000000001' })
    await zapisz(a, kupujacy, rekord({ login: 'dada' }))
    await zapisz(a, zNumerem, rekord({ login: 'ktos.inny' }))
    const szef = await osoba('szef-k8@example.test', 'WLASCICIEL')
    expect((await lista('dada', szef)).ids).toEqual([kupujacy])
  })

  it('bez uprawnienia do danych klientów albo z cudzym linkiem: filtr nie działa, komunikat zamiast listy kupującego', async () => {
    const kupujacy = await zamowienie(a)
    const inne = await zamowienie(a)
    await zapisz(a, kupujacy, rekord({ login: 'kupujacy_testowy' }))
    const szef = await osoba('szef-k9@example.test', 'WLASCICIEL')
    const mag = await osoba('magazyn-k9@example.test', 'MAGAZYN')
    const bez = await lista('kupujacy_testowy', mag, false)
    expect(bez.szukanie.stary).toBeNull()
    expect(bez.szukanie.komunikat).toMatch(/wymaga dostępu do danych klientów/)
    // link osoby z uprawnieniem otwarty przez inną osobę: token nie pasuje
    const cudzy = await lista('kupujacy_testowy', mag, true, szef)
    expect(cudzy.szukanie.stary).toBeNull()
    expect(cudzy.szukanie.komunikat).toMatch(/wygasło/)
    // osoba bez klienci.dane nawet przy canKlient (odebrany dostęp w trakcie): bez zamówień kupującego
    const odebrany = await lista('kupujacy_testowy', mag, true)
    expect(odebrany.ids).toEqual([])
    expect(odebrany.szukanie.stary).toBeNull()
    expect(await a.auditLog.count({ where: { entity: PODGLAD_AUDIT, actorId: mag } })).toBe(0)
    void inne
  })

  it('ręcznie wpisany login w polu szukania działa jak dotąd (suma z numerami i produktami)', async () => {
    const z = await zamowienie(a)
    await zapisz(a, z, rekord({ login: 'kupujacy_testowy' }))
    const szef = await osoba('szef-k10@example.test', 'WLASCICIEL')
    expect(await ids(a, 'Kupujacy_Testowy', szef)).toEqual([z])
  })
})

describe('skróty konta: usunięcie, rotacja, uzupełnienie', () => {
  it('usunięcie danych (retencja, RODO) czyści skróty; zamówienie nie wraca w wynikach', async () => {
    const z = await zamowienie(a)
    await zapisz(a, z, rekord({ login: 'kupujacy_testowy', id: '87654321' }))
    const szef = await osoba('szef-k6@example.test', 'WLASCICIEL')
    expect(await usunDaneKlientow(a, ENV, { where: { purgedAt: null, orderId: z }, now: T })).toEqual({ usuniete: 1, bledy: 0 })
    expect(await sys.orderCustomer.findUniqueOrThrow({ where: { orderId: z }, select: { buyerLoginHash: true, buyerIdHash: true } })).toEqual({ buyerLoginHash: null, buyerIdHash: null })
    expect(await ids(a, 'kupujacy_testowy', szef)).toEqual([])
    expect(await ids(a, '87654321', szef)).toEqual([])
    // usunięty rekord nie wraca do uzupełnienia
    expect(await uzupelnijSkrotyKont(a, ENV, { zapisz: true })).toMatchObject({ przejrzane: 0, uzupelnione: 0, pozostale: 0 })
  })

  it('rotacja z przeliczeniem skrótów liczy też skróty konta (rekord z danymi i usunięty)', async () => {
    const z = await zamowienie(a)
    const u = await zamowienie(a)
    await zapisz(a, z, rekord({ login: 'kupujacy_testowy' }))
    await zapisz(a, u, rekord({ login: 'ktos.inny' }))
    await usunDaneKlientow(a, ENV, { where: { purgedAt: null, orderId: u }, now: T })
    const poprawny = (await sys.orderCustomer.findUniqueOrThrow({ where: { orderId: z } })).buyerLoginHash
    await sys.orderCustomer.updateMany({ where: { orderId: z }, data: { buyerLoginHash: null, buyerIdHash: null } })
    expect((await reencryptCustomers(a, ORG_A, ENV, { skroty: true })).bledy).toBe(0)
    const po = await sys.orderCustomer.findMany({ where: { orderId: { in: [z, u] } }, select: { orderId: true, buyerLoginHash: true, buyerIdHash: true } })
    expect(Object.fromEntries(po.map((x) => [x.orderId, [x.buyerLoginHash, x.buyerIdHash]]))).toEqual({ [z]: [poprawny, ''], [u]: [null, null] })
  })

  it('uzupełnienie: na sucho nic nie zapisuje, zapis raz bez zmiany updatedAt, powtórka nic nie robi; licznik w ustawieniach', async () => {
    const zs: string[] = []
    for (let i = 0; i < 4; i++) zs.push(await zamowienie(a))
    await zapisz(a, zs[0]!, rekord({ login: 'kupujacy_testowy', id: '87654321' }))
    await zapisz(a, zs[1]!, rekord({ login: 'kupujacy_testowy' }))
    await zapisz(a, zs[2]!, rekord({ login: 'ktos.inny' }))
    await zapisz(a, zs[3]!, rekord({}))
    const zB = await zamowienie(b)
    await zapisz(b, zB, rekord({ login: 'kupujacy_testowy' }))
    // stan sprzed migracji: skróty konta niepoliczone
    await sys.orderCustomer.updateMany({ data: { buyerLoginHash: null, buyerIdHash: null } })
    const przed = await sys.orderCustomer.findMany({ where: { organizationId: ORG_A }, select: { orderId: true, updatedAt: true, revision: true }, orderBy: { orderId: 'asc' } })
    expect(await licznikiKlientow(a)).toMatchObject({ zDanymi: 4, bezKonta: 4 })
    const szef = await osoba('szef-k7@example.test', 'WLASCICIEL')
    expect(await ids(a, 'kupujacy_testowy', szef)).toEqual([])

    expect(await uzupelnijSkrotyKont(a, ENV)).toEqual({ zapis: false, przejrzane: 4, zLoginem: 3, zNumerem: 1, uzupelnione: 0, pominiete: 0, bledy: 0, pozostale: 4 })
    expect(await ids(a, 'kupujacy_testowy', szef)).toEqual([])
    expect(await uzupelnijSkrotyKont(a, ENV, { zapisz: true, partia: 3, limit: 3 })).toMatchObject({ zapis: true, przejrzane: 3, uzupelnione: 3, bledy: 0, pozostale: 1 })
    expect(await uzupelnijSkrotyKont(a, ENV, { zapisz: true })).toMatchObject({ przejrzane: 1, uzupelnione: 1, bledy: 0, pozostale: 0 })
    expect(await uzupelnijSkrotyKont(a, ENV, { zapisz: true })).toEqual({ zapis: true, przejrzane: 0, zLoginem: 0, zNumerem: 0, uzupelnione: 0, pominiete: 0, bledy: 0, pozostale: 0 })
    expect(await licznikiKlientow(a)).toMatchObject({ zDanymi: 4, bezKonta: 0 })
    expect(await ids(a, 'kupujacy_testowy', szef)).toEqual([zs[0]!, zs[1]!].sort())
    expect(await ids(a, '87654321', szef)).toEqual([zs[0]!])
    const po = await sys.orderCustomer.findMany({ where: { organizationId: ORG_A }, select: { orderId: true, updatedAt: true, revision: true }, orderBy: { orderId: 'asc' } })
    expect(po).toEqual(przed)
    // druga firma nietknięta przebiegiem pierwszej
    expect((await sys.orderCustomer.findUniqueOrThrow({ where: { orderId: zB } })).buyerLoginHash).toBeNull()
  })

  it('uszkodzony rekord: błąd liczony, przebieg idzie dalej', async () => {
    const dobry = await zamowienie(a)
    const zly = await zamowienie(a)
    await zapisz(a, dobry, rekord({ login: 'kupujacy_testowy' }))
    await zapisz(a, zly, rekord({ login: 'ktos.inny' }))
    await sys.orderCustomer.updateMany({ data: { buyerLoginHash: null, buyerIdHash: null } })
    await sys.orderCustomer.updateMany({ where: { orderId: zly }, data: { authTag: Buffer.alloc(16) } })
    expect(await uzupelnijSkrotyKont(a, ENV, { zapisz: true })).toMatchObject({ uzupelnione: 1, bledy: 1, pozostale: 1 })
  })
})

describe('migracja', () => {
  it('kolumny skrótów konta z indeksami (firma, skrót)', async () => {
    const idx = await sys.$queryRawUnsafe<{ indexname: string; indexdef: string }[]>(`SELECT indexname, indexdef FROM pg_indexes WHERE tablename = 'OrderCustomer' AND indexdef LIKE '%buyer%'`)
    expect(idx.map((i) => i.indexdef).sort()).toEqual([
      expect.stringMatching(/\("organizationId", "buyerIdHash"\)/),
      expect.stringMatching(/\("organizationId", "buyerLoginHash"\)/),
    ])
  })
})
