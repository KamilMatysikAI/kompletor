// Treść cyfrowa: pliki i linki przy produkcie bez stanu, dostarczenia z tokenem (przygotowanie po opłaceniu,
// idempotencja, ponowne wysłanie, przedłużenie, unieważnienie) i pobieranie z linku (termin, limit, licznik przy
// równoległych pobraniach, izolacja firm). Dane fikcyjne.
import { randomBytes } from 'node:crypto'
import type { PrismaClient } from '@prisma/client'
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  dostarczeniaZamowienia,
  oznaczWyslane,
  pozycjaDoMaila,
  przedluz,
  przygotujDostarczenia,
  sprzatajTokeny,
  tokenDoWysylki,
  uniewaznij,
  ustawieniaFirmy,
  wyslijPonownie,
  ZDARZENIE_POBRANE,
  ZDARZENIE_WYSLANE,
} from '@/lib/cyfrowe/dostarczenia'
import { _duzeWTrakcie, pobierzPlik, resetujLimitPobran, ROWNOLEGLE_DUZE, sprawdzToken, strumienPliku, type DepsPobrania, type WynikPobrania } from '@/lib/cyfrowe/pobranie'
import { zapiszUstawieniaCyfrowe } from '@/lib/cyfrowe/ustawienia'
import { archiwizuj, dodajLink, dodajPlik, listaProduktu, MSG_NIE_DIGITAL } from '@/lib/cyfrowe/zasoby'
import { czytajPlik, ustawObiektyS3DoTestow } from '@/lib/files/magazyn'
import { zajeteMiejsce } from '@/lib/files/miejsce'
import type { ObiektyS3 } from '@/lib/files/s3'
import { ORG_A, ORG_B, testDb, testSystemDb, truncateAll } from './db'

const a = testDb()
const b = testDb({ organizationId: ORG_B })
const sys = testSystemDb()
const USER = 'uzytkownik-testowy-cyfrowe'
const ENV = { APP_ENCRYPTION_KEYS: `1:${randomBytes(32).toString('base64')}`, MAGAZYN_PLIKOW: 'baza' }
const T = new Date('2026-12-04T10:00:00Z')
const DZIEN = 24 * 3600_000
const PDF = Buffer.from('%PDF-1.4 plik testowy')

afterAll(async () => {
  await a.$disconnect()
  await b.$disconnect()
})
beforeEach(async () => {
  await truncateAll()
})

const deps = (now = T): DepsPobrania => ({ sys: () => sys, orgDb: (id) => (id === ORG_A ? a : id === ORG_B ? b : (null as unknown as PrismaClient)), now, env: ENV, log: () => {} })

/** Ustawienia modułu; włączony bez podanej daty = włączony dawno (zamówienia i pliki z testu są późniejsze). */
async function ustaw(org: string, cyfrowe: Record<string, unknown>) {
  const z = cyfrowe['wlaczone'] === true && !('wlaczoneOd' in cyfrowe) ? { ...cyfrowe, wlaczoneOd: '2020-01-01T00:00:00.000Z' } : cyfrowe
  await sys.organization.update({ where: { id: org }, data: { settings: { cyfrowe: z } as object } })
}

let nr = 0
async function produkt(db: PrismaClient, kind: 'DIGITAL' | 'STOCKED' = 'DIGITAL') {
  nr++
  return db.product.create({ data: { sku: `CYF-${nr}`, kind, unit: 'SZT', nameAccounting: `Produkt ${nr}`, title: `Produkt ${nr}` } })
}

async function zamowienie(db: PrismaClient, productIds: string[], p: { paymentState?: 'PAID' | 'UNPAID' | 'COD'; status?: 'NOWE' | 'ANULOWANE' } = {}) {
  nr++
  return db.order.create({
    data: {
      channel: 'RECZNE',
      channelAccountId: 'reczne',
      externalId: `Z-${nr}`,
      status: p.status ?? 'NOWE',
      paymentState: p.paymentState ?? 'PAID',
      paymentMethod: 'przelew',
      totalGross: 10,
      createdAtChannel: T,
      lines: { create: productIds.map((productId, i) => ({ externalLineId: `L${i + 1}`, productId, qty: 1, unitPriceGross: 10 })) },
    },
    include: { lines: true },
  })
}

/** Produkt DIGITAL z plikiem PDF w firmie `db`. */
async function ebook(db: PrismaClient) {
  const p = await produkt(db)
  const r = await dodajPlik(db, { productId: p.id, fileName: 'Poradnik.pdf', mime: 'application/pdf', bytes: PDF, actorId: USER }, { env: ENV })
  if (!r.ok) throw new Error(r.message)
  return { produkt: p, zasob: r.zasob }
}

/** Włączony moduł, produkt z plikiem, opłacone zamówienie i jego link (jawny token z przygotowania). */
async function przygotowane(db: PrismaClient, ustawienia: Record<string, unknown> = {}, org = ORG_A) {
  await ustaw(org, { wlaczone: true, ...ustawienia })
  const e = await ebook(db)
  const o = await zamowienie(db, [e.produkt.id])
  const r = await przygotujDostarczenia(db, o.id, T, { env: ENV })
  return { ...e, order: o, token: r.nowe[0]!.token, deliveryId: r.nowe[0]!.id }
}

describe('pliki i linki przy produkcie', () => {
  it('plik tylko przy produkcie DIGITAL; usunięcie = archiwum, miejsce firmy bez zmian', async () => {
    const zwykly = await produkt(a, 'STOCKED')
    expect(await dodajPlik(a, { productId: zwykly.id, fileName: 'x.pdf', mime: 'application/pdf', bytes: PDF, actorId: USER }, { env: ENV })).toEqual({ ok: false, message: MSG_NIE_DIGITAL })
    const { produkt: p, zasob } = await ebook(a)
    expect(zasob.fileKey).toBe(`cyfrowe/${p.id}/${zasob.id}`)
    expect(await a.storedFile.count({ where: { key: zasob.fileKey! } })).toBe(1)
    const przed = await zajeteMiejsce(a)
    expect(await archiwizuj(a, zasob.id, USER, T)).toBe(true)
    expect(await archiwizuj(a, zasob.id, USER, T)).toBe(false)
    expect(await listaProduktu(a, p.id)).toEqual([])
    expect(await listaProduktu(a, p.id, { zArchiwum: true })).toHaveLength(1)
    expect((await a.storedFile.findFirst({ where: { key: zasob.fileKey! } }))?.archivedAt).toEqual(T)
    expect(await zajeteMiejsce(a)).toBe(przed)
    // link: tylko https
    expect((await dodajLink(a, { productId: p.id, url: 'http://przyklad.test/x', nazwa: 'Wideo', actorId: USER })).ok).toBe(false)
    expect((await dodajLink(a, { productId: p.id, url: 'https://przyklad.test/x', nazwa: 'Wideo', actorId: USER })).ok).toBe(true)
  })

  it('firma B nie widzi pozycji firmy A ani nie przypnie pliku do jej produktu', async () => {
    const { produkt: p } = await ebook(a)
    expect(await listaProduktu(b, p.id)).toEqual([])
    expect((await dodajPlik(b, { productId: p.id, fileName: 'x.pdf', mime: 'application/pdf', bytes: PDF, actorId: USER }, { env: ENV })).ok).toBe(false)
  })
})

describe('przygotowanie dostarczeń', () => {
  it('moduł wyłączony = nic', async () => {
    const { produkt: p } = await ebook(a)
    const o = await zamowienie(a, [p.id])
    expect(await przygotujDostarczenia(a, o.id, T, { env: ENV })).toMatchObject({ nowe: [], pominiete: 'modul-wylaczony' })
    expect(await a.digitalDelivery.count()).toBe(0)
  })

  it('tylko opłacone (PAID); nieopłacone, pobranie i anulowane = nic', async () => {
    await ustaw(ORG_A, { wlaczone: true })
    const { produkt: p } = await ebook(a)
    expect((await przygotujDostarczenia(a, (await zamowienie(a, [p.id], { paymentState: 'UNPAID' })).id, T, { env: ENV })).pominiete).toBe('nieoplacone')
    expect((await przygotujDostarczenia(a, (await zamowienie(a, [p.id], { paymentState: 'COD' })).id, T, { env: ENV })).pominiete).toBe('nieoplacone')
    expect((await przygotujDostarczenia(a, (await zamowienie(a, [p.id], { status: 'ANULOWANE' })).id, T, { env: ENV })).pominiete).toBe('anulowane')
    expect((await przygotujDostarczenia(a, 'nie-ma-takiego', T, { env: ENV })).pominiete).toBe('brak-zamowienia')
    expect(await a.digitalDelivery.count()).toBe(0)
  })

  it('idempotentnie: jedna pozycja = jedno dostarczenie; termin i limit z ustawień; pozycja bez pliku i towar fizyczny bez dostarczenia', async () => {
    await ustaw(ORG_A, { wlaczone: true, waznoscDni: 7, limitPobran: 3 })
    const { produkt: p } = await ebook(a)
    const bezPliku = await produkt(a)
    const fizyczny = await produkt(a, 'STOCKED')
    const o = await zamowienie(a, [p.id, bezPliku.id, fizyczny.id])
    const r1 = await przygotujDostarczenia(a, o.id, T, { env: ENV })
    expect(r1.nowe).toHaveLength(1)
    expect(r1.nowe[0]).toMatchObject({ productId: p.id, orderLineId: o.lines[0]!.id, maxDownloads: 3, expiresAt: new Date(T.getTime() + 7 * DZIEN) })
    expect(r1.bledy).toEqual([])
    const r2 = await przygotujDostarczenia(a, o.id, T, { env: ENV })
    expect(r2).toMatchObject({ nowe: [], istniejace: 1, bledy: [] })
    // dwa równoległe przebiegi na nowym zamówieniu: dalej jeden wiersz na pozycję
    const o2 = await zamowienie(a, [p.id])
    const rr = await Promise.all([przygotujDostarczenia(a, o2.id, T, { env: ENV }), przygotujDostarczenia(a, o2.id, T, { env: ENV })])
    expect(rr.flatMap((r) => r.nowe)).toHaveLength(1)
    expect(rr.flatMap((r) => r.bledy)).toEqual([])
    expect(await a.digitalDelivery.count()).toBe(2)
    // w bazie tylko skrót, jawny token nigdzie
    const w = await a.digitalDelivery.findFirstOrThrow({ where: { orderId: o.id } })
    expect(w.tokenHash).not.toBe(r1.nowe[0]!.token)
    expect(JSON.stringify(await dostarczeniaZamowienia(a, o.id))).not.toContain(r1.nowe[0]!.token)
  })
})

describe('pobieranie z linku', () => {
  beforeEach(() => resetujLimitPobran())

  it('miejsca dużych pobrań zajęte (pliki w drodze): kolejne żądanie dostaje „zajęte” i pobrania nie zużywa', async () => {
    const { token, zasob, deliveryId } = await przygotowane(a, { limitPobran: 5 })
    const d = { ...deps(), progDuzego: 0 }
    const w = await Promise.all(Array.from({ length: ROWNOLEGLE_DUZE }, () => pobierzPlik(token, zasob.id, d)))
    expect(w.every((x) => x.ok)).toBe(true)
    expect(await pobierzPlik(token, zasob.id, d)).toEqual({ ok: false, zajete: true })
    expect((await a.digitalDelivery.findUniqueOrThrow({ where: { id: deliveryId } })).downloads).toBe(ROWNOLEGLE_DUZE)
    for (const x of w) if (x.ok && x.rodzaj === 'PLIK') x.zwolnij()
    // mały plik (poniżej progu) nie zajmuje miejsca
    expect((await pobierzPlik(token, zasob.id, deps())).ok).toBe(true)
    expect(_duzeWTrakcie()).toBe(0)
  })
  it('strona: sklep, termin, pozostałe pobrania, lista plików; pobranie zwraca bajty i zapisuje pierwsze pobranie w historii', async () => {
    const { token, zasob, order } = await przygotowane(a, { limitPobran: 2 })
    const s = await sprawdzToken(token, deps())
    expect(s).toMatchObject({ ok: true, sklep: 'Firma testowa A', pozostalo: 2, pliki: [{ id: zasob.id, nazwa: 'Poradnik.pdf', rodzaj: 'PLIK', rozmiar: PDF.length }] })
    const p = await pobierzPlik(token, zasob.id, deps())
    expect(p).toMatchObject({ ok: true, rodzaj: 'PLIK', mime: 'application/pdf', nazwa: 'Poradnik.pdf' })
    if (p.ok && p.rodzaj === 'PLIK') expect(p.bytes.equals(PDF)).toBe(true)
    expect(await sprawdzToken(token, deps())).toMatchObject({ ok: true, pozostalo: 1 })
    expect((await pobierzPlik(token, zasob.id, deps())).ok).toBe(true)
    // limit wyczerpany: strona i plik = link nie działa
    expect(await sprawdzToken(token, deps())).toEqual({ ok: false })
    expect(await pobierzPlik(token, zasob.id, deps())).toEqual({ ok: false })
    expect(await a.orderEvent.count({ where: { orderId: order.id, kind: ZDARZENIE_POBRANE } })).toBe(1)
  })

  it('termin: po wygaśnięciu link nie działa; przedłużenie przywraca ten sam link', async () => {
    const { token, zasob, deliveryId } = await przygotowane(a, { waznoscDni: 1 })
    const po = new Date(T.getTime() + DZIEN + 1)
    // link, którego mail nie wyszedł: przedłużenie go nie wyśle, odmowa bez zmian (pomaga „Wyślij ponownie”)
    expect(await przedluz(a, deliveryId, { actorId: USER, now: po, dni: 3 })).toEqual({ ok: false, powod: 'niewyslany' })
    await oznaczWyslane(a, deliveryId, T)
    expect(await sprawdzToken(token, deps(po))).toEqual({ ok: false })
    expect(await pobierzPlik(token, zasob.id, deps(po))).toEqual({ ok: false })
    expect(await przedluz(a, deliveryId, { actorId: USER, now: po, dni: 3 })).toMatchObject({ ok: true, expiresAt: new Date(po.getTime() + 3 * DZIEN) })
    expect((await pobierzPlik(token, zasob.id, deps(po))).ok).toBe(true)
  })

  it('równoległe pobrania nie przekraczają limitu, a „pierwsze pobranie” zapisuje się raz', async () => {
    const { token, zasob, order, deliveryId } = await przygotowane(a, { limitPobran: 3 })
    const wyniki = await Promise.all(Array.from({ length: 10 }, () => pobierzPlik(token, zasob.id, deps())))
    expect(wyniki.filter((w) => w.ok)).toHaveLength(3)
    expect((await a.digitalDelivery.findUniqueOrThrow({ where: { id: deliveryId } })).downloads).toBe(3)
    expect(await a.orderEvent.count({ where: { orderId: order.id, kind: ZDARZENIE_POBRANE } })).toBe(1)
  })

  it('duży plik: 10 równoległych żądań jednym linkiem przy limicie 3 pobrań = dokładnie 3 pliki, odczyt z magazynu najwyżej tyle naraz, ile miejsc; ponad limit miejsc „zajęte” bez zużycia pobrania', async () => {
    const { token, zasob, order, deliveryId } = await przygotowane(a, { limitPobran: 3 })
    let naraz = 0
    let najwiecej = 0
    let odczyty = 0
    const czekaj = (ms: number) => new Promise((r) => setTimeout(r, ms))
    const czytaj: typeof czytajPlik = async (...args) => {
      odczyty++
      naraz++
      najwiecej = Math.max(najwiecej, naraz)
      await czekaj(50)
      try {
        return await czytajPlik(...args)
      } finally {
        naraz--
      }
    }
    const d = { ...deps(), czytaj, progDuzego: 0 }
    const wyniki = await Promise.all(Array.from({ length: 10 }, () => pobierzPlik(token, zasob.id, d)))
    const pliki = wyniki.filter((w): w is Extract<WynikPobrania, { rodzaj: 'PLIK' }> => w.ok && w.rodzaj === 'PLIK')
    expect(pliki).toHaveLength(3)
    expect(wyniki.filter((w) => !w.ok && w.zajete)).toHaveLength(10 - ROWNOLEGLE_DUZE)
    expect(najwiecej).toBeLessThanOrEqual(ROWNOLEGLE_DUZE)
    expect(odczyty).toBe(3)
    expect((await a.digitalDelivery.findUniqueOrThrow({ where: { id: deliveryId } })).downloads).toBe(3)
    // miejsca trzyma wysyłka odpowiedzi (trzy pliki w drodze do klienta)
    expect(_duzeWTrakcie()).toBe(ROWNOLEGLE_DUZE)
    // strumień odpowiedzi oddaje bajty pliku i zwalnia miejsce po ostatnim kawałku
    const tresc = Buffer.from(await new Response(strumienPliku(pliki[0]!.bytes, pliki[0]!.zwolnij)).arrayBuffer())
    expect(tresc.equals(PDF)).toBe(true)
    expect(_duzeWTrakcie()).toBe(ROWNOLEGLE_DUZE - 1)
    // przerwane pobieranie (klient zerwał połączenie) też zwalnia miejsce
    await strumienPliku(pliki[1]!.bytes, pliki[1]!.zwolnij).cancel()
    pliki[2]!.zwolnij()
    pliki[2]!.zwolnij() // drugie zwolnienie nic nie robi
    expect(_duzeWTrakcie()).toBe(0)
    expect(await pobierzPlik(token, zasob.id, d)).toEqual({ ok: false }) // limit pobrań wykorzystany
    expect(await a.orderEvent.count({ where: { orderId: order.id, kind: ZDARZENIE_POBRANE } })).toBe(1)
  })

  it('limit 1 pobrania i 3 wolne miejsca: rezerwacja przed odczytem, więc plik czytany raz, a nadmiar odpada bez czytania', async () => {
    const { token, zasob, deliveryId } = await przygotowane(a, { limitPobran: 1 })
    let odczyty = 0
    const czytaj: typeof czytajPlik = async (...args) => {
      odczyty++
      return czytajPlik(...args)
    }
    const wyniki = await Promise.all(Array.from({ length: 3 }, () => pobierzPlik(token, zasob.id, { ...deps(), czytaj, progDuzego: 0 })))
    expect(wyniki.filter((w) => w.ok)).toHaveLength(1)
    expect(odczyty).toBe(1)
    for (const w of wyniki) if (w.ok && w.rodzaj === 'PLIK') w.zwolnij()
    expect(_duzeWTrakcie()).toBe(0)
    expect((await a.digitalDelivery.findUniqueOrThrow({ where: { id: deliveryId } })).downloads).toBe(1)
  })

  it('awaria magazynu (błąd albo brak bajtów): rezerwacja cofnięta, bez wpisu w historii, miejsce zwolnione; potem pobranie działa', async () => {
    const { token, zasob, order, deliveryId } = await przygotowane(a, { limitPobran: 2 })
    const awaria: typeof czytajPlik = async () => {
      throw new Error('magazyn nie odpowiada')
    }
    await expect(pobierzPlik(token, zasob.id, { ...deps(), czytaj: awaria, progDuzego: 0 })).rejects.toThrow('magazyn nie odpowiada')
    expect(await pobierzPlik(token, zasob.id, { ...deps(), czytaj: async () => null, progDuzego: 0 })).toEqual({ ok: false })
    expect(_duzeWTrakcie()).toBe(0)
    const w = await a.digitalDelivery.findUniqueOrThrow({ where: { id: deliveryId } })
    expect(w).toMatchObject({ downloads: 0, lastDownloadAt: null })
    expect(await a.orderEvent.count({ where: { orderId: order.id, kind: ZDARZENIE_POBRANE } })).toBe(0)
    const ok = await pobierzPlik(token, zasob.id, deps())
    expect(ok).toMatchObject({ ok: true, rodzaj: 'PLIK' })
    expect(await a.digitalDelivery.findUniqueOrThrow({ where: { id: deliveryId } })).toMatchObject({ downloads: 1, lastDownloadAt: T })
    expect(await a.orderEvent.count({ where: { orderId: order.id, kind: ZDARZENIE_POBRANE } })).toBe(1)
  })

  it('zły kształt, nieznany token, obca pozycja i zarchiwizowany plik = ten sam wynik', async () => {
    const { token, zasob, produkt: p } = await przygotowane(a)
    // zgadywanie (zły kształt, nieznany token) liczy się do limitu prób z adresu; odpowiedź dla klienta ta sama
    expect(await sprawdzToken('krotki', deps())).toEqual({ ok: false, zgadywanie: true })
    expect(await sprawdzToken('a'.repeat(43), deps())).toEqual({ ok: false, zgadywanie: true })
    expect(await pobierzPlik(token, 'inny-zasob', deps())).toEqual({ ok: false })
    expect(await pobierzPlik(token, '../../x', deps())).toEqual({ ok: false })
    await archiwizuj(a, zasob.id, USER, T)
    expect(await pobierzPlik(token, zasob.id, deps())).toEqual({ ok: false })
    expect(await sprawdzToken(token, deps())).toEqual({ ok: false }) // produkt bez aktywnych pozycji
    // nowy plik produktu: ten sam link daje już nową wersję
    const nowy = await dodajPlik(a, { productId: p.id, fileName: 'Poradnik-v2.pdf', mime: 'application/pdf', bytes: PDF, actorId: USER }, { env: ENV })
    if (!nowy.ok) throw new Error(nowy.message)
    expect((await pobierzPlik(token, nowy.zasob.id, deps())).ok).toBe(true)
  })

  it('link zewnętrzny: adres do przekierowania, licznik rośnie', async () => {
    const { token, produkt: p, deliveryId } = await przygotowane(a)
    const l = await dodajLink(a, { productId: p.id, url: 'https://przyklad.test/wideo', nazwa: 'Wideo', actorId: USER })
    if (!l.ok) throw new Error(l.message)
    expect(await pobierzPlik(token, l.zasob.id, deps())).toEqual({ ok: true, rodzaj: 'LINK', url: 'https://przyklad.test/wideo' })
    expect((await a.digitalDelivery.findUniqueOrThrow({ where: { id: deliveryId } })).downloads).toBe(1)
  })

  it('ponowne wysłanie: nowy token działa, stary przestaje; licznik od zera', async () => {
    const { token, zasob, deliveryId, order } = await przygotowane(a, { limitPobran: 1 })
    expect((await pobierzPlik(token, zasob.id, deps())).ok).toBe(true)
    const r = await wyslijPonownie(a, deliveryId, { actorId: USER, now: T, env: ENV })
    expect(r.ok).toBe(true)
    // wynik akcji nie niesie jawnego tokenu: nowy link zna tylko poczta (szyfrogram) i klient z maila
    expect(Object.keys(r)).not.toContain('token')
    expect(JSON.stringify(r)).not.toMatch(/[A-Za-z0-9_-]{43}/)
    // nowy link wraca do wysyłki: worker poczty dostaje nowy token
    const t = await tokenDoWysylki(a, deliveryId, T, { env: ENV })
    if (!t.ok) throw new Error('brak nowego tokenu')
    expect(t.token).not.toBe(token)
    expect(await sprawdzToken(token, deps())).toMatchObject({ ok: false }) // skrótu starego tokenu już nie ma w bazie
    expect(await pobierzPlik(token, zasob.id, deps())).toMatchObject({ ok: false })
    expect(await sprawdzToken(t.token, deps())).toMatchObject({ ok: true, pozostalo: 1 })
    expect((await pobierzPlik(t.token, zasob.id, deps())).ok).toBe(true)
    expect(await a.orderEvent.count({ where: { orderId: order.id, kind: 'CYFROWE_NOWY_LINK' } })).toBe(1)
  })

  it('unieważnienie (anulowanie) gasi link; ponowne wysłanie przy anulowanym zamówieniu odmawia', async () => {
    const { token, zasob, deliveryId, order } = await przygotowane(a)
    await a.order.update({ where: { id: order.id }, data: { status: 'ANULOWANE' } })
    expect(await uniewaznij(a, order.id, T)).toBe(1)
    expect(await uniewaznij(a, order.id, T)).toBe(0)
    expect(await pobierzPlik(token, zasob.id, deps())).toEqual({ ok: false })
    expect(await wyslijPonownie(a, deliveryId, { actorId: USER, now: T, env: ENV })).toEqual({ ok: false, powod: 'anulowane' })
    expect(await tokenDoWysylki(a, deliveryId, T, { env: ENV })).toEqual({ ok: false, powod: 'anulowane' })
    // anulowane zamówienie bez unieważnienia (np. przed częścią z pocztą) też nie wydaje pliku
    const drugie = await przygotowane(a)
    await a.order.update({ where: { id: drugie.order.id }, data: { status: 'ANULOWANE' } })
    expect(await pobierzPlik(drugie.token, drugie.zasob.id, deps())).toEqual({ ok: false })
  })

  it('wysyłka: token do maila, po oznaczeniu szyfrogram znika i wpis w historii; sprzątanie wygasłych', async () => {
    const { token, deliveryId, order } = await przygotowane(a, { waznoscDni: 1 })
    expect(await tokenDoWysylki(a, deliveryId, T, { env: ENV })).toMatchObject({ ok: true, token, orderId: order.id })
    expect(await oznaczWyslane(a, deliveryId, T)).toBe(true)
    expect(await oznaczWyslane(a, deliveryId, T)).toBe(false)
    expect(await tokenDoWysylki(a, deliveryId, T, { env: ENV })).toEqual({ ok: false, powod: 'wyslany' })
    expect(await a.orderEvent.count({ where: { orderId: order.id, kind: ZDARZENIE_WYSLANE } })).toBe(1)
    expect((await a.digitalDelivery.findUniqueOrThrow({ where: { id: deliveryId } })).sealedToken).toBeNull()
    // link po wysłaniu dalej działa (sprawdzany po skrócie)
    expect((await sprawdzToken(token, deps())).ok).toBe(true)
    const inny = await przygotowane(a, { waznoscDni: 1 })
    expect(await sprzatajTokeny(a, new Date(T.getTime() + 2 * DZIEN))).toBe(1)
    expect((await a.digitalDelivery.findUniqueOrThrow({ where: { id: inny.deliveryId } })).sealedToken).toBeNull()
  })

  it('izolacja: firma A nie pobierze pliku firmy B, nie widzi jej dostarczeń; firma B z wyłączonym modułem nic nie tworzy', async () => {
    const pa = await przygotowane(a)
    const pb = await przygotowane(b, {}, ORG_B)
    // token A z identyfikatorem pliku B: pozycja spoza produktu dostarczenia
    expect(await pobierzPlik(pa.token, pb.zasob.id, deps())).toEqual({ ok: false })
    expect(await a.digitalDelivery.findUnique({ where: { id: pb.deliveryId } })).toBeNull()
    expect(await a.digitalAsset.findUnique({ where: { id: pb.zasob.id } })).toBeNull()
    // token B działa wyłącznie przez klienta firmy B
    expect((await pobierzPlik(pb.token, pb.zasob.id, deps())).ok).toBe(true)
    expect(await pobierzPlik(pb.token, pb.zasob.id, { ...deps(), orgDb: () => a })).toEqual({ ok: false })
    // B wyłącza moduł: nowe zamówienie bez dostarczeń, stary link działa do terminu
    await ustaw(ORG_B, { wlaczone: false })
    const o = await zamowienie(b, [pb.produkt.id])
    expect((await przygotujDostarczenia(b, o.id, T, { env: ENV })).pominiete).toBe('modul-wylaczony')
    expect((await sprawdzToken(pb.token, deps())).ok).toBe(true)
  })
})

describe('granice, przywrócenie i stany linku', () => {
  const D = (s: string) => new Date(s)

  it('granica „od kiedy”: zamówienie sprzed włączenia modułu i sprzed dodania pliku bez linku, późniejsze z linkiem', async () => {
    await ustaw(ORG_A, { wlaczone: true, wlaczoneOd: '2026-11-01T00:00:00.000Z' })
    const { produkt: p, zasob } = await ebook(a)
    await a.digitalAsset.update({ where: { id: zasob.id }, data: { createdAt: D('2026-11-10T00:00:00Z') } })
    const przedModulem = await zamowienie(a, [p.id])
    const przedPlikiem = await zamowienie(a, [p.id])
    const po = await zamowienie(a, [p.id])
    await a.order.update({ where: { id: przedModulem.id }, data: { createdAt: D('2026-10-15T00:00:00Z') } })
    await a.order.update({ where: { id: przedPlikiem.id }, data: { createdAt: D('2026-11-05T00:00:00Z') } })
    await a.order.update({ where: { id: po.id }, data: { createdAt: D('2026-11-12T00:00:00Z') } })
    expect(await przygotujDostarczenia(a, przedModulem.id, T, { env: ENV })).toMatchObject({ nowe: [], pominiete: 'sprzed-wlaczenia' })
    expect(await przygotujDostarczenia(a, przedPlikiem.id, T, { env: ENV })).toMatchObject({ nowe: [], pominiete: null, istniejace: 0 })
    expect((await przygotujDostarczenia(a, po.id, T, { env: ENV })).nowe).toHaveLength(1)
    expect(await a.digitalDelivery.count()).toBe(1)
    // flaga bez daty (stary zapis) = moduł wyłączony, nic nie idzie wstecz
    await ustaw(ORG_A, { wlaczone: true, wlaczoneOd: 'zla-data' })
    expect((await przygotujDostarczenia(a, (await zamowienie(a, [p.id])).id, T, { env: ENV })).pominiete).toBe('modul-wylaczony')
  })

  it('granica „od kiedy” przy podmianie pliku: zamówienie złożone przed podmianą i opłacone po niej dostaje link do nowego pliku', async () => {
    await ustaw(ORG_A, { wlaczone: true, wlaczoneOd: '2026-11-01T00:00:00.000Z' })
    const { produkt: p, zasob: stary } = await ebook(a)
    await a.digitalAsset.update({ where: { id: stary.id }, data: { createdAt: D('2026-11-10T00:00:00Z') } })
    const przedPodmiana = await zamowienie(a, [p.id], { paymentState: 'UNPAID' })
    const przedPierwszym = await zamowienie(a, [p.id])
    await a.order.update({ where: { id: przedPodmiana.id }, data: { createdAt: D('2026-11-12T00:00:00Z') } })
    await a.order.update({ where: { id: przedPierwszym.id }, data: { createdAt: D('2026-11-05T00:00:00Z') } })
    // podmiana: nowy plik dodany, stary zarchiwizowany (oba po złożeniu zamówienia)
    const nowy = await dodajPlik(a, { productId: p.id, fileName: 'Poradnik poprawiony.pdf', mime: 'application/pdf', bytes: PDF, actorId: USER }, { env: ENV })
    if (!nowy.ok) throw new Error(nowy.message)
    await a.digitalAsset.update({ where: { id: nowy.zasob.id }, data: { createdAt: D('2026-11-14T00:00:00Z') } })
    expect(await archiwizuj(a, stary.id, USER, D('2026-11-14T00:00:01Z'))).toBe(true)
    expect(await a.digitalAsset.findUniqueOrThrow({ where: { id: stary.id } })).toMatchObject({ active: false, archivedAt: D('2026-11-14T00:00:01Z') })
    // wpłata po podmianie: link powstaje i daje nowy plik, starego nie
    await a.order.update({ where: { id: przedPodmiana.id }, data: { paymentState: 'PAID' } })
    const w = await przygotujDostarczenia(a, przedPodmiana.id, T, { env: ENV })
    expect(w.nowe).toHaveLength(1)
    expect(await sprawdzToken(w.nowe[0]!.token, deps())).toMatchObject({ ok: true, pliki: [{ id: nowy.zasob.id, nazwa: 'Poradnik poprawiony.pdf' }] })
    expect((await pobierzPlik(w.nowe[0]!.token, nowy.zasob.id, deps())).ok).toBe(true)
    expect(await pobierzPlik(w.nowe[0]!.token, stary.id, deps())).toEqual({ ok: false })
    // zamówienie sprzed pierwszego dopięcia pliku dalej bez linku
    expect(await przygotujDostarczenia(a, przedPierwszym.id, T, { env: ENV })).toMatchObject({ nowe: [], pominiete: null, istniejace: 0 })
  })

  it('granica „od kiedy”: plik zarchiwizowany przed zamówieniem, a następny dodany po nim = bez linku', async () => {
    await ustaw(ORG_A, { wlaczone: true, wlaczoneOd: '2026-11-01T00:00:00.000Z' })
    const { produkt: p, zasob: stary } = await ebook(a)
    await a.digitalAsset.update({ where: { id: stary.id }, data: { createdAt: D('2026-11-02T00:00:00Z') } })
    expect(await archiwizuj(a, stary.id, USER, D('2026-11-03T00:00:00Z'))).toBe(true)
    const o = await zamowienie(a, [p.id])
    await a.order.update({ where: { id: o.id }, data: { createdAt: D('2026-11-05T00:00:00Z') } })
    const nowy = await dodajPlik(a, { productId: p.id, fileName: 'Poradnik poprawiony.pdf', mime: 'application/pdf', bytes: PDF, actorId: USER }, { env: ENV })
    if (!nowy.ok) throw new Error(nowy.message)
    await a.digitalAsset.update({ where: { id: nowy.zasob.id }, data: { createdAt: D('2026-11-10T00:00:00Z') } })
    expect(await przygotujDostarczenia(a, o.id, T, { env: ENV })).toMatchObject({ nowe: [], pominiete: null, istniejace: 0 })
    // produkt bez żadnego aktywnego pliku dziś: też bez linku, choć w chwili zamówienia plik był
    const inny = await ebook(a)
    await a.digitalAsset.update({ where: { id: inny.zasob.id }, data: { createdAt: D('2026-11-02T00:00:00Z') } })
    const o2 = await zamowienie(a, [inny.produkt.id])
    await a.order.update({ where: { id: o2.id }, data: { createdAt: D('2026-11-05T00:00:00Z') } })
    expect(await archiwizuj(a, inny.zasob.id, USER, D('2026-11-06T00:00:00Z'))).toBe(true)
    expect((await przygotujDostarczenia(a, o2.id, T, { env: ENV })).nowe).toEqual([])
    expect(await a.digitalDelivery.count()).toBe(0)
  })

  it('data włączenia: ustawiana przy włączeniu, ponowny zapis jej nie przesuwa, wyłączenie i ponowne włączenie daje nową', async () => {
    const zapisz = (wlaczone: boolean, now: Date) => a.$transaction((tx) => zapiszUstawieniaCyfrowe(tx, ORG_A, { wlaczone, waznoscDni: 30, limitPobran: 5, znakWodny: false }, { now }))
    expect((await zapisz(true, D('2026-11-01T10:00:00Z'))).wlaczoneOd).toEqual(D('2026-11-01T10:00:00Z'))
    expect((await zapisz(true, D('2026-11-20T10:00:00Z'))).wlaczoneOd).toEqual(D('2026-11-01T10:00:00Z'))
    expect(await ustawieniaFirmy(a)).toMatchObject({ wlaczone: true, wlaczoneOd: D('2026-11-01T10:00:00Z') })
    expect((await zapisz(false, D('2026-11-21T10:00:00Z'))).wlaczoneOd).toBeNull()
    expect(await ustawieniaFirmy(a)).toMatchObject({ wlaczone: false, wlaczoneOd: null })
    expect((await zapisz(true, D('2026-11-22T10:00:00Z'))).wlaczoneOd).toEqual(D('2026-11-22T10:00:00Z'))
    // stary zapis bez daty: ekran widzi moduł wyłączony, zapis włączonego ustawia datę od teraz
    await ustaw(ORG_A, { wlaczone: true, wlaczoneOd: 'zla-data', waznoscDni: 30, limitPobran: 5 })
    expect((await ustawieniaFirmy(a)).wlaczone).toBe(false)
    expect((await zapisz(true, D('2026-11-23T10:00:00Z'))).wlaczoneOd).toEqual(D('2026-11-23T10:00:00Z'))
  })

  it('link unieważniony przy zamówieniu, które nie jest anulowane: „Wyślij ponownie” daje nowy działający link, stary nie działa', async () => {
    const { token, zasob, deliveryId, order } = await przygotowane(a)
    await oznaczWyslane(a, deliveryId, T)
    expect((await pobierzPlik(token, zasob.id, deps())).ok).toBe(true)
    expect(await uniewaznij(a, order.id, T)).toBe(1)
    const r = await wyslijPonownie(a, deliveryId, { actorId: USER, now: T, env: ENV })
    expect(r).toMatchObject({ ok: true })
    expect(await a.digitalDelivery.findUniqueOrThrow({ where: { id: deliveryId } })).toMatchObject({ revokedAt: null, sentAt: null, downloads: 0 })
    const t = await tokenDoWysylki(a, deliveryId, T, { env: ENV })
    if (!t.ok) throw new Error(`brak tokenu: ${t.powod}`)
    expect(await sprawdzToken(token, deps())).toMatchObject({ ok: false })
    expect((await pobierzPlik(t.token, zasob.id, deps())).ok).toBe(true)
    // przedłużyć unieważnionego nie można (nie ma czego przedłużać), pomaga tylko nowy link
    await uniewaznij(a, order.id, T)
    expect(await przedluz(a, deliveryId, { actorId: USER, now: T })).toEqual({ ok: false, powod: 'uniewaznione' })
  })

  it('wyścig: mail ze starym tokenem nie oznacza jako wysłanego linku podmienionego przez „Wyślij ponownie”', async () => {
    const { deliveryId, order } = await przygotowane(a)
    const stary = await tokenDoWysylki(a, deliveryId, T, { env: ENV })
    if (!stary.ok) throw new Error('brak tokenu')
    // w trakcie wysyłki starego maila biuro klika „Wyślij ponownie”
    expect((await wyslijPonownie(a, deliveryId, { actorId: USER, now: T, env: ENV })).ok).toBe(true)
    expect(await oznaczWyslane(a, deliveryId, T, undefined, stary.tokenHash)).toBe(false)
    const w = await a.digitalDelivery.findUniqueOrThrow({ where: { id: deliveryId } })
    expect(w.sentAt).toBeNull()
    expect(w.sealedToken).not.toBeNull()
    expect(await a.orderEvent.count({ where: { orderId: order.id, kind: ZDARZENIE_WYSLANE } })).toBe(0)
    const nowy = await tokenDoWysylki(a, deliveryId, T, { env: ENV })
    if (!nowy.ok) throw new Error('brak nowego tokenu')
    expect(nowy.token).not.toBe(stary.token)
    expect(await oznaczWyslane(a, deliveryId, T, undefined, nowy.tokenHash)).toBe(true)
  })

  it('pozycja usunięta z zamówienia: link nie działa, mail nie wychodzi, nowego linku nie ma', async () => {
    const { token, zasob, deliveryId, order } = await przygotowane(a)
    await a.orderLine.update({ where: { id: order.lines[0]!.id }, data: { removed: true } })
    expect(await sprawdzToken(token, deps())).toEqual({ ok: false })
    expect(await pobierzPlik(token, zasob.id, deps())).toEqual({ ok: false })
    expect(await tokenDoWysylki(a, deliveryId, T, { env: ENV })).toEqual({ ok: false, powod: 'pozycja-usunieta' })
    expect(await wyslijPonownie(a, deliveryId, { actorId: USER, now: T, env: ENV })).toEqual({ ok: false, powod: 'pozycja-usunieta' })
    expect((await a.digitalDelivery.findUniqueOrThrow({ where: { id: deliveryId } })).downloads).toBe(0)
  })

  it('pozycja w całości odrzucona po wysłaniu linku: link nie działa, mail nie wychodzi, „Wyślij ponownie” i „Przedłuż” odmawiają', async () => {
    const { token, zasob, deliveryId, order } = await przygotowane(a)
    expect((await sprawdzToken(token, deps())).ok).toBe(true)
    await a.orderLine.update({ where: { id: order.lines[0]!.id }, data: { qtyRejected: 1 } })
    expect(await sprawdzToken(token, deps())).toEqual({ ok: false })
    expect(await pobierzPlik(token, zasob.id, deps())).toEqual({ ok: false })
    expect(await tokenDoWysylki(a, deliveryId, T, { env: ENV })).toEqual({ ok: false, powod: 'pozycja-usunieta' })
    expect(await wyslijPonownie(a, deliveryId, { actorId: USER, now: T, env: ENV })).toEqual({ ok: false, powod: 'pozycja-usunieta' })
    expect(await przedluz(a, deliveryId, { actorId: USER, now: T })).toEqual({ ok: false, powod: 'pozycja-usunieta' })
    expect(await pozycjaDoMaila(a, order.id, order.lines[0]!.id)).toBeNull()
    expect((await a.digitalDelivery.findUniqueOrThrow({ where: { id: deliveryId } })).downloads).toBe(0)
    // częściowe odrzucenie (zostaje sprzedana sztuka): link dalej działa
    await a.orderLine.update({ where: { id: order.lines[0]!.id }, data: { qty: 2, qtyRejected: 1 } })
    expect((await sprawdzToken(token, deps())).ok).toBe(true)
  })

  it('dane pozycji do maila: nazwa i ilość z pozycji, zdanie o paczce liczy tylko sprzedane pozycje fizyczne; usunięta pozycja = null', async () => {
    await ustaw(ORG_A, { wlaczone: true })
    const e = await ebook(a)
    const towar = await produkt(a, 'STOCKED')
    const o = await zamowienie(a, [e.produkt.id, towar.id])
    const [cyfrowa, fizyczna] = o.lines
    expect(await pozycjaDoMaila(a, o.id, cyfrowa!.id)).toEqual({ produkt: { nazwa: e.produkt.nameAccounting, ilosc: 1 }, zPaczka: true })
    await a.orderLine.update({ where: { id: fizyczna!.id }, data: { qtyRejected: 1 } })
    expect(await pozycjaDoMaila(a, o.id, cyfrowa!.id)).toEqual({ produkt: { nazwa: e.produkt.nameAccounting, ilosc: 1 }, zPaczka: false })
    await a.orderLine.update({ where: { id: cyfrowa!.id }, data: { removed: true } })
    expect(await pozycjaDoMaila(a, o.id, cyfrowa!.id)).toBeNull()
  })

  it('link zewnętrzny, który nie przechodzi walidacji zapisu (zapisany w bazie poza panelem): wspólna odmowa, bez przekierowania i bez zużycia pobrania', async () => {
    const { token, produkt: p, deliveryId } = await przygotowane(a)
    const l = await dodajLink(a, { productId: p.id, url: 'https://przyklad.test/wideo', nazwa: 'Wideo', actorId: USER })
    if (!l.ok) throw new Error(l.message)
    // ograniczenie w bazie przepuszcza każdy adres https://, walidacja zapisu odrzuca dane logowania w adresie
    await a.digitalAsset.update({ where: { id: l.zasob.id }, data: { url: 'https://login:haslo@przyklad.test/wideo' } })
    expect(await pobierzPlik(token, l.zasob.id, deps())).toEqual({ ok: false })
    expect((await a.digitalDelivery.findUniqueOrThrow({ where: { id: deliveryId } })).downloads).toBe(0)
    // adres poprawny, ale nie w postaci kanonicznej: przekierowanie na adres po walidacji
    await a.digitalAsset.update({ where: { id: l.zasob.id }, data: { url: 'https://PRZYKLAD.test/wideo' } })
    expect(await pobierzPlik(token, l.zasob.id, deps())).toEqual({ ok: true, rodzaj: 'LINK', url: 'https://przyklad.test/wideo' })
  })

  it('produkt bez aktywnego pliku przy wysyłce: mail czeka (bez martwego linku); wygasły przed wysyłką = powód „wygasly”', async () => {
    const { deliveryId, zasob } = await przygotowane(a, { waznoscDni: 1 })
    await archiwizuj(a, zasob.id, USER, T)
    expect(await tokenDoWysylki(a, deliveryId, T, { env: ENV })).toEqual({ ok: false, powod: 'bez-pliku' })
    expect(await tokenDoWysylki(a, deliveryId, new Date(T.getTime() + 2 * DZIEN), { env: ENV })).toEqual({ ok: false, powod: 'wygasly' })
  })

  it('klient systemowy czyta tylko id wiersza, firmę i jej aktywność; nazwa sklepu z klienta firmy', async () => {
    const { token } = await przygotowane(a)
    const zapytania: unknown[] = []
    const szpieg = { digitalDelivery: { findUnique: (args: unknown) => (zapytania.push(args), sys.digitalDelivery.findUnique(args as never)) } } as unknown as PrismaClient
    expect(await sprawdzToken(token, { ...deps(), sys: () => szpieg })).toMatchObject({ ok: true, sklep: 'Firma testowa A' })
    expect(zapytania).toHaveLength(1)
    expect((zapytania[0] as { select: unknown }).select).toEqual({ id: true, organizationId: true, organization: { select: { active: true } } })
  })

  it('HEAD na trasę pliku: 405 bez treści, licznik pobrań bez zmian', async () => {
    const { token, zasob, deliveryId } = await przygotowane(a)
    const { HEAD } = await import('@/app/api/pobierz/[token]/[assetId]/route')
    const r = HEAD()
    expect(r.status).toBe(405)
    expect(r.headers.get('Allow')).toBe('GET')
    expect(r.headers.get('Cache-Control')).toBe('no-store')
    expect(await r.text()).toBe('')
    expect((await a.digitalDelivery.findUniqueOrThrow({ where: { id: deliveryId } })).downloads).toBe(0)
    expect((await sprawdzToken(token, deps())).ok).toBe(true)
    expect((await pobierzPlik(token, zasob.id, deps())).ok).toBe(true)
  })
})

describe('zapis pliku przy magazynie S3', () => {
  class Zasobnik implements ObiektyS3 {
    readonly obiekty = new Map<string, Buffer>()
    opoznienieMs = 0
    async put(k: string, b: Buffer) {
      if (this.opoznienieMs) await new Promise((r) => setTimeout(r, this.opoznienieMs))
      this.obiekty.set(k, b)
    }
    get = async (k: string): Promise<Buffer | null> => this.obiekty.get(k) ?? null
    async delete(k: string) {
      this.obiekty.delete(k)
    }
  }
  const S3 = { ...ENV, MAGAZYN_PLIKOW: 's3', S3_ENDPOINT: 'http://zasobnik.test:9000', S3_BUCKET: 'pliki-test', S3_ACCESS_KEY_ID: 'k', S3_SECRET_ACCESS_KEY: 's' }
  let zasobnik = new Zasobnik()
  beforeEach(() => {
    zasobnik = new Zasobnik()
    ustawObiektyS3DoTestow(zasobnik)
  })
  afterEach(() => {
    ustawObiektyS3DoTestow(null)
    vi.restoreAllMocks()
  })

  it('wysyłka do zasobnika dłuższa niż domyślne 5 s transakcji: plik zapisany, bo obiekt idzie przed transakcją; miejsce firmy z rozmiaru', { timeout: 30_000 }, async () => {
    const p = await produkt(a)
    zasobnik.opoznienieMs = 5_500
    const przed = await zajeteMiejsce(a)
    const r = await dodajPlik(a, { productId: p.id, fileName: 'Poradnik.pdf', mime: 'application/pdf', bytes: PDF, actorId: USER }, { env: S3 })
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(zasobnik.obiekty.has(`${ORG_A}/${r.zasob.fileKey}`)).toBe(true)
    expect(await a.storedFile.findFirstOrThrow({ where: { key: r.zasob.fileKey! } })).toMatchObject({ backend: 's3', size: PDF.length, data: null })
    expect(await zajeteMiejsce(a)).toBe(przed + PDF.length)
  })

  it('nieudana transakcja po wysłaniu obiektu: obiekt usunięty z zasobnika, bez wiersza i bez pozycji produktu', async () => {
    const p = await produkt(a)
    vi.spyOn(a, '$transaction').mockRejectedValueOnce(new Error('baza przerwała transakcję'))
    await expect(dodajPlik(a, { productId: p.id, fileName: 'Poradnik.pdf', mime: 'application/pdf', bytes: PDF, actorId: USER }, { env: S3 })).rejects.toThrow('baza przerwała transakcję')
    expect(zasobnik.obiekty.size).toBe(0)
    expect(await a.storedFile.count()).toBe(0)
    expect(await a.digitalAsset.count()).toBe(0)
  })
})
