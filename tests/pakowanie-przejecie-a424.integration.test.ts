// „Przejmij zamówienie” na stanowisku pakowania zamiast czekania 30 minut na zwolnienie okna, które trzyma
// inna osoba. Sprawdzamy: uprawnienie `pakowanie.przejecie`, świadome potwierdzenie (id okna z pytania), wyścig dwóch
// przejmujących pod blokadą pakowania, stare okno bez zapisu (bez podwójnego rozchodu) z komunikatem „przejęte przez”,
// zgłoszony brak zostaje, ślad w historii zamówienia z imionami, ta sama osoba w drugiej karcie bez blokady, izolacja firm.
// Dane wyłącznie testowe (zmyślone osoby, produkty i numery zamówień).
import { afterAll, beforeEach, describe, expect, it } from 'vitest'
import type { PrismaClient } from '@prisma/client'
import { createUserWithHash, grantMembership } from '@/lib/auth/sesje'
import { historiaZamowienia } from '@/lib/karta/historia'
import { checkInvariants } from '@/lib/rdzen/niezmienniki'
import { ingestOrder } from '@/lib/rdzen/zamowienia'
import {
  BladStanowiska,
  komunikatStanowiska,
  naPolceNieBylo,
  otworzZSesji,
  rozpoznajSkan,
  ZDARZENIE_PRZEJECIA,
  zakonczCwiczenie,
  type KtoPakuje,
  type WynikSkanu,
} from '@/lib/stanowisko/cwiczenie'
import { drukujKarty } from '@/lib/stanowisko/karty'
import { gabarytyDla } from '@/lib/stanowisko/gabaryty'
import { ORG_A, ORG_B, testDb, testSystemDb, truncateAll } from './db'
import { order, product, seedBase } from './rdzen-fixtures'

const a = testDb()
const b = testDb({ organizationId: ORG_B })
const sys = testSystemDb
const MIN = 60_000

beforeEach(async () => {
  await truncateAll()
  await seedBase(a)
})
afterAll(async () => {
  await a.$disconnect()
  await b.$disconnect()
})

function ok(w: WynikSkanu): Extract<WynikSkanu, { typ: 'ok' }> {
  if (w.typ !== 'ok') throw new Error(`oczekiwane ok, jest: ${w.blokada.rodzaj}: ${w.blokada.komunikat}`)
  return w
}
function blokada(w: WynikSkanu) {
  if (w.typ !== 'blokada') throw new Error('oczekiwana blokada, jest ok')
  return w.blokada
}

async function osoba(email: string, name: string): Promise<string> {
  const u = await createUserWithHash(sys(), { email, name, passwordHash: 'x' })
  await grantMembership(sys(), { email, organizationId: ORG_A, role: 'MAGAZYN' })
  return u.id
}

/** Konto w PRACY, zamówienie HERB × 2 i KUBEK × 1 po druku karty; Anna otwiera je na stanowisku. */
async function otwartePrzezAnne() {
  await a.channelConfig.updateMany({ where: { channel: 'ALLEGRO' }, data: { statusMode: 'PRACA' } })
  const anna: KtoPakuje = { userId: await osoba('anna@przyklad.test', 'Anna Testowa'), mozePrzejac: true }
  const bartek: KtoPakuje = { userId: await osoba('bartek@przyklad.test', 'Bartek Testowy'), mozePrzejac: true }
  const celina: KtoPakuje = { userId: await osoba('celina@przyklad.test', 'Celina Testowa'), mozePrzejac: true }
  const p1 = await product(a, 'HERB-1', 5)
  const p2 = await product(a, 'KUBEK', 5)
  const id = (await ingestOrder(a, order([{ productId: p1, qty: 2 }, { productId: p2, qty: 1 }], { externalId: '9424', channel: 'ALLEGRO', createdAtChannel: new Date() }))).orderId!
  const { wydruki } = await drukujKarty(a, [id], { userId: anna.userId, nazwa: 'Anna Testowa' })
  const kod = wydruki[0]!.kod
  const w = ok(await rozpoznajSkan(a, kod, anna))
  const kl = (p: string) => w.zamowienie.pozycje.find((x) => x.productId === p)!.klucz
  return { id, p1, p2, kod, anna, bartek, celina, drillAnny: w.cwiczenie.drillId, kl1: kl(p1), kl2: kl(p2), printId: (await a.orderCardPrint.findFirstOrThrow({ where: { orderId: id }, select: { id: true } })).id }
}

describe('Przejmij zamówienie', () => {
  it('bez uprawnienia: blokada z imieniem i godziną, bez propozycji przejęcia; id okna nic nie daje', async () => {
    const t = await otwartePrzezAnne()
    const bez: KtoPakuje = { userId: t.bartek.userId, mozePrzejac: false }
    const b1 = blokada(await rozpoznajSkan(a, t.kod, bez))
    expect(b1.rodzaj).toBe('zajete')
    expect(b1.przejecie).toBeUndefined()
    expect(b1.komunikat).toMatch(/pakuje je inna osoba|pakuje je Anna Testowa/)
    // bez klienta systemowego w testach imię może nie być znane; z nim pełne imię
    const b2 = blokada(await otworzZSesji(a, t.id, null, bez, new Date(), { przejmij: t.drillAnny, sys }))
    expect(b2.komunikat).toContain('pakuje je Anna Testowa od ')
    expect(b2.komunikat).not.toContain('—')
    expect(b2.przejecie).toBeUndefined()
    expect((await a.packDrill.findUniqueOrThrow({ where: { id: t.drillAnny } })).outcome).toBeNull()
    expect(await a.orderEvent.count({ where: { orderId: t.id, kind: ZDARZENIE_PRZEJECIA } })).toBe(0)
  })

  it('z uprawnieniem: sam skan pyta (okno Anny zostaje), potwierdzenie przejmuje; brak zostaje, stare okno nic nie zapisze, jedno pakowanie', async () => {
    const t = await otwartePrzezAnne()
    // Anna zgłasza brak jednej sztuki HERB-1: zapis w rdzeniu, który musi przeżyć przejęcie
    await naPolceNieBylo(a, { drillId: t.drillAnny, klucz: t.kl1, ilosc: 1, userId: t.anna.userId })

    const pytanie = blokada(await otworzZSesji(a, t.id, t.printId, t.bartek, new Date(), { sys }))
    expect(pytanie.rodzaj).toBe('zajete')
    expect(pytanie.przejecie).toMatchObject({ kto: 'Anna Testowa', drillId: t.drillAnny })
    expect(pytanie.komunikat).toContain('przejmij zamówienie')
    expect((await a.packDrill.findUniqueOrThrow({ where: { id: t.drillAnny } })).outcome).toBeNull()

    const w = ok(await otworzZSesji(a, t.id, t.printId, t.bartek, new Date(), { przejmij: pytanie.przejecie!.drillId, sys }))
    expect(w.cwiczenie.drillId).not.toBe(t.drillAnny)
    expect(w.cwiczenie.braki).toEqual([]) // brak jest w rdzeniu: pozycje już po jego odjęciu, ramka „Brakuje” go pokazuje
    expect(w.zamowienie.pozycje.find((p) => p.productId === t.p1)?.ilosc).toBe(1)
    expect(w.zamowienie.brakujace.map((x) => [x.sku, x.ilosc])).toEqual([['HERB-1', 1]])
    expect((await a.packDrill.findUniqueOrThrow({ where: { id: t.drillAnny } })).outcome).toBe('NIE_SPAKOWANO')
    expect((await a.order.findUniqueOrThrow({ where: { id: t.id } })).status).toBe('ZBIERANIE')

    // ślad: kto przejął (autor), od kogo i od której (dane), w historii karty z imionami
    const ev = await a.orderEvent.findMany({ where: { orderId: t.id, kind: ZDARZENIE_PRZEJECIA } })
    expect(ev).toHaveLength(1)
    expect(ev[0]!.actorId).toBe(`user:${t.bartek.userId}`)
    expect(ev[0]!.data).toMatchObject({ od: t.anna.userId, porzucone: false, okna: [t.drillAnny] })
    const hist = await historiaZamowienia(a, t.id, { sys })
    const wpis = hist.find((h) => h.opis.startsWith('Pakowanie przejęte'))
    expect(wpis?.kto).toBe('Bartek Testowy')
    expect(wpis?.opis).toMatch(/^Pakowanie przejęte od: Anna Testowa \(pakowanie od \d{2}:\d{2}\)$/)

    // stare okno Anny: każdy zapis odmawia z komunikatem „przejęte przez”
    const odmowy = [
      () => naPolceNieBylo(a, { drillId: t.drillAnny, klucz: t.kl2, ilosc: 1, userId: t.anna.userId }),
      () => zakonczCwiczenie(a, { drillId: t.drillAnny, wynik: 'SPAKOWANE', gabaryt: gabarytyDla('ALLEGRO')[0]!, zebrane: { [t.kl1]: 1, [t.kl2]: 1 }, userId: t.anna.userId }),
      () => zakonczCwiczenie(a, { drillId: t.drillAnny, wynik: 'NIE_SPAKOWANO', zebrane: {}, userId: t.anna.userId }),
    ]
    for (const p of odmowy) {
      const e = await p().then(
        () => null,
        (x: unknown) => x,
      )
      expect(e).toBeInstanceOf(BladStanowiska)
      const tekst = await komunikatStanowiska(a, e as BladStanowiska, { sys })
      expect(tekst).toContain('przejęte przez Bartek Testowy o ')
      expect(tekst).toContain('nic się już nie zapisze')
    }
    // „Nie spakowano” starego okna nie cofnęło zbierania pod ręką Bartka
    expect((await a.order.findUniqueOrThrow({ where: { id: t.id } })).status).toBe('ZBIERANIE')

    // Bartek pakuje: jedno pakowanie, jeden rozchód
    await zakonczCwiczenie(a, { drillId: w.cwiczenie.drillId, wynik: 'SPAKOWANE', gabaryt: gabarytyDla(w.zamowienie.carrier)[0]!, zebrane: { [t.kl1]: 1, [t.kl2]: 1 }, userId: t.bartek.userId })
    expect(await a.packDrill.count({ where: { orderId: t.id, outcome: 'SPAKOWANE' } })).toBe(1)
    expect((await a.order.findUniqueOrThrow({ where: { id: t.id } })).status).not.toBe('ZBIERANIE')
    expect(await checkInvariants(a)).toEqual([])
  })

  it('wyścig dwóch przejmujących: przejmuje jedna osoba, druga dostaje nowe pytanie o nią; jedno otwarte okno i jeden wpis', async () => {
    const t = await otwartePrzezAnne()
    const [w1, w2] = await Promise.all([
      otworzZSesji(a, t.id, null, t.bartek, new Date(), { przejmij: t.drillAnny, sys }),
      otworzZSesji(a, t.id, null, t.celina, new Date(), { przejmij: t.drillAnny, sys }),
    ])
    const wyniki = [w1, w2]
    expect(wyniki.filter((w) => w.typ === 'ok')).toHaveLength(1)
    const wygrany = wyniki.find((w) => w.typ === 'ok') as Extract<WynikSkanu, { typ: 'ok' }>
    const przegrany = blokada(wyniki.find((w) => w.typ === 'blokada')!)
    expect(przegrany.rodzaj).toBe('zajete')
    expect(przegrany.komunikat).toMatch(/^W międzyczasie zamówienie przejęła inna osoba\./)
    expect(przegrany.przejecie?.drillId).toBe(wygrany.cwiczenie.drillId)
    expect(await a.packDrill.count({ where: { orderId: t.id, outcome: null } })).toBe(1)
    expect(await a.orderEvent.count({ where: { orderId: t.id, kind: ZDARZENIE_PRZEJECIA } })).toBe(1)
  })

  it('potwierdzenie starego okna nie przejmuje nowego bez pytania; ta sama osoba w drugiej karcie wraca do swojego okna', async () => {
    const t = await otwartePrzezAnne()
    // ta sama osoba, druga karta przeglądarki: to samo okno, bez blokady i bez wpisu
    const druga = ok(await rozpoznajSkan(a, t.kod, t.anna))
    expect(druga.cwiczenie.drillId).toBe(t.drillAnny)
    // Bartek przejmuje, Celina potwierdza pytanie o okno Anny (już zamknięte): pytanie od nowa, okno Bartka zostaje
    const wb = ok(await otworzZSesji(a, t.id, null, t.bartek, new Date(), { przejmij: t.drillAnny, sys }))
    const c = blokada(await otworzZSesji(a, t.id, null, t.celina, new Date(), { przejmij: t.drillAnny, sys }))
    expect(c.przejecie).toMatchObject({ kto: 'Bartek Testowy', drillId: wb.cwiczenie.drillId })
    expect((await a.packDrill.findUniqueOrThrow({ where: { id: wb.cwiczenie.drillId } })).outcome).toBeNull()
    // nieznane id okna: tylko pytanie
    const n = blokada(await otworzZSesji(a, t.id, null, t.celina, new Date(), { przejmij: 'nieistniejace', sys }))
    expect(n.rodzaj).toBe('zajete')
    expect(await a.orderEvent.count({ where: { orderId: t.id, kind: ZDARZENIE_PRZEJECIA } })).toBe(1)
  })

  it('okno porzucone (po 30 minutach) przejmuje się bez pytania i też zostawia ślad', async () => {
    const t = await otwartePrzezAnne()
    const w = ok(await rozpoznajSkan(a, t.kod, { userId: t.bartek.userId, mozePrzejac: false }, new Date(Date.now() + 31 * MIN)))
    expect(w.cwiczenie.drillId).not.toBe(t.drillAnny)
    const ev = await a.orderEvent.findFirstOrThrow({ where: { orderId: t.id, kind: ZDARZENIE_PRZEJECIA } })
    expect(ev.data).toMatchObject({ od: t.anna.userId, porzucone: true })
    const hist = await historiaZamowienia(a, t.id, { sys })
    expect(hist.some((h) => h.opis.startsWith('Pakowanie przejęte z porzuconego okna: Anna Testowa'))).toBe(true)
  })

  it('izolacja firm: druga firma nie widzi zamówienia ani okna i niczego nie przejmie', async () => {
    const t = await otwartePrzezAnne()
    const obca = blokada(await otworzZSesji(b as PrismaClient, t.id, null, t.bartek, new Date(), { przejmij: t.drillAnny, sys }))
    expect(obca.rodzaj).toBe('nieznany')
    expect((await a.packDrill.findUniqueOrThrow({ where: { id: t.drillAnny } })).outcome).toBeNull()
    expect(await a.orderEvent.count({ where: { orderId: t.id, kind: ZDARZENIE_PRZEJECIA } })).toBe(0)
  })
})
