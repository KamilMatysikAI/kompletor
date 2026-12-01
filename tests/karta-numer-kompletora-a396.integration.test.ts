// Karta zamówienia bez numeru z BaseLinkera. Zamówienie bez numeru liczbowego z kanału i bez BL (Empik
// „…-A”, UUID Allegro po rezygnacji z BL) dostaje przy pierwszym wydruku numer karty Kompletora (Order.cardNo, kolejny
// w firmie) do kodu kreskowego; skan kodu otwiera to zamówienie, nagłówek karty i ekran pokazują numer z kanału, a stare
// karty z kodem z numeru BL dalej się skanują. Dane wyłącznie testowe (zmyślone produkty i numery).
import { afterAll, beforeEach, describe, expect, it } from 'vitest'
import type { PrismaClient } from '@prisma/client'
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs'
import { ingestOrder } from '@/lib/rdzen/zamowienia'
import { rozpoznajSkan } from '@/lib/stanowisko/cwiczenie'
import { drukujKarty } from '@/lib/stanowisko/karty'
import { nadajNumeryKart } from '@/lib/stanowisko/numer-karty'
import { rozpoznajKod } from '@/lib/stanowisko/rozpoznaj-kod'
import { wczytajZamowienia } from '@/lib/stanowisko/zamowienia'
import { ORG_B, testDb, truncateAll } from './db'
import { order, product, seedBase, type TestChannel } from './rdzen-fixtures'

const a = testDb()
const b = testDb({ organizationId: ORG_B })
const KTO = { userId: 'uzytkownik-testowy', nazwa: 'Osoba testowa' }
const KOD = { tryb: 'kod', numery: true, koszyk: true, fragmenty: true } as const
const EMPIK = '40102452771670-A'

beforeEach(async () => {
  await truncateAll()
  await seedBase(a)
  await seedBase(b)
})
afterAll(async () => {
  await a.$disconnect()
  await b.$disconnect()
})

let nr = 0
async function zamowienie(db: PrismaClient, externalId: string, o: { kanal?: TestChannel; blOrderId?: number } = {}): Promise<string> {
  const p = await product(db, `SKU-A396-${++nr}`, 10)
  const r = await ingestOrder(db, order([{ productId: p, qty: 1 }], { externalId, createdAtChannel: new Date(Date.UTC(2026, 10, 29, 8, nr)), channel: o.kanal ?? 'EMPIK', eventKey: `a396-${nr}` }))
  const id = r.orderId!
  if (o.blOrderId) await db.order.update({ where: { id }, data: { blOrderId: o.blOrderId } })
  return id
}

async function tekstStron(pdf: Buffer): Promise<string[]> {
  const zadanie = getDocument({ data: new Uint8Array(pdf), useSystemFonts: false })
  const dokument = await zadanie.promise
  const strony: string[] = []
  for (let i = 1; i <= dokument.numPages; i++) {
    const tresc = await (await dokument.getPage(i)).getTextContent()
    strony.push(tresc.items.map((x) => ('str' in x ? x.str : '')).join(' ').replace(/\s+/g, ' '))
  }
  await zadanie.destroy()
  return strony
}

describe('karta zamówienia bez numeru BL', () => {
  it('Empik „…-A” bez BL: karta z kodem z numeru Kompletora, skan otwiera zamówienie, na karcie i ekranie numer z kanału', async () => {
    const id = await zamowienie(a, EMPIK)
    expect((await wczytajZamowienia(a, [id]))[0]!.numerKarty).toBeNull()
    const w = await drukujKarty(a, [id], KTO)
    const kod = w.wydruki[0]!.kod
    expect(kod).toMatch(/^[A-Z]+1\/1$/)
    expect((await a.order.findUniqueOrThrow({ where: { id } })).cardNo).toBe(1)
    const [s] = await tekstStron(w.pdf)
    expect(s).toContain(`EMP ${EMPIK}`)
    expect(s).toContain(kod)
    const z = (await wczytajZamowienia(a, [id]))[0]!
    expect(z.numer).toBe(`EMP ${EMPIK}`)
    expect(z.kodZamowienia).toBe(kod.replace(/\/1$/, ''))
    expect(await rozpoznajKod(a, `]C1${kod}\r\n`, KOD)).toMatchObject({ typ: 'zamowienie', orderId: id, przez: 'karta', karta: { printNo: 1 } })
    const skan = await rozpoznajSkan(a, kod, KTO)
    expect(skan.typ).toBe('ok')
    // numer z kanału wpisany ręcznie dalej znajduje zamówienie
    expect(await rozpoznajKod(a, EMPIK, KOD)).toMatchObject({ typ: 'zamowienie', orderId: id, przez: 'numer' })
  })

  it('stara karta z kodem z numeru BL dalej się skanuje; zamówienie z BL nie dostaje numeru Kompletora', async () => {
    const id = await zamowienie(a, EMPIK, { blOrderId: 165103969 })
    const w = await drukujKarty(a, [id], KTO)
    expect(w.wydruki[0]!.kod).toMatch(/^[A-Z]+165103969\/1$/)
    expect((await a.order.findUniqueOrThrow({ where: { id } })).cardNo).toBeNull()
    // nagłówek karty: numer z kanału, numer BL tylko w kodzie
    expect((await tekstStron(w.pdf))[0]).toContain(`EMP ${EMPIK}`)
    expect(await rozpoznajKod(a, w.wydruki[0]!.kod, KOD)).toMatchObject({ typ: 'zamowienie', orderId: id, przez: 'karta' })
    expect((await rozpoznajSkan(a, w.wydruki[0]!.kod, KTO)).typ).toBe('ok')
  })

  it('numer karty nadany raz: kolejny wydruk i późniejszy numer BL nie zmieniają kodu; ponowne nadanie nic nie robi', async () => {
    const id = await zamowienie(a, EMPIK)
    const k1 = (await drukujKarty(a, [id], KTO)).wydruki[0]!.kod
    await a.order.update({ where: { id }, data: { blOrderId: 165103970 } })
    const k2 = (await drukujKarty(a, [id], KTO)).wydruki[0]!.kod
    expect(k2).toBe(k1.replace(/\/1$/, '/2'))
    expect(await nadajNumeryKart(a, [id])).toBe(0)
    expect((await a.order.findUniqueOrThrow({ where: { id } })).cardNo).toBe(1)
    // stara karta jest w rejestrze (rozpoznana), a stanowisko przyjmuje tylko najnowszy wydruk
    expect(await rozpoznajKod(a, k1, KOD)).toMatchObject({ orderId: id, karta: { printNo: 1 } })
    expect(await rozpoznajKod(a, k2, KOD)).toMatchObject({ orderId: id, karta: { printNo: 2 } })
  })

  it('numery kolejne w firmie, osobno w każdej firmie; Allegro UUID też; równoległe wydruki bez duplikatu', async () => {
    const e1 = await zamowienie(a, EMPIK)
    const e2 = await zamowienie(a, '40102452771671-A')
    const al = await zamowienie(a, '3f2c1a9e-7b4d-4e1a-9c0b-1d2e3f4a5b6c', { kanal: 'ALLEGRO' })
    const zB = await zamowienie(b, EMPIK)
    await Promise.all([drukujKarty(a, [e1], KTO), drukujKarty(a, [e2], KTO), drukujKarty(a, [al], KTO), drukujKarty(b, [zB], KTO)])
    const numery = (await a.order.findMany({ where: { id: { in: [e1, e2, al] } }, select: { cardNo: true } })).map((o) => o.cardNo).sort()
    expect(numery).toEqual([1, 2, 3])
    expect((await b.order.findUniqueOrThrow({ where: { id: zB } })).cardNo).toBe(1)
    // Woo z numerem liczbowym nie dostaje numeru Kompletora
    const woo = await zamowienie(a, '48213', { kanal: 'WOO_SD' })
    expect((await drukujKarty(a, [woo], KTO)).wydruki[0]!.kod).toMatch(/48213\/1$/)
    expect((await a.order.findUniqueOrThrow({ where: { id: woo } })).cardNo).toBeNull()
  })

  it('dwa równoległe wydruki TEGO SAMEGO zamówienia bez numeru: oba dają kartę z tym samym kodem, numer nadany raz', async () => {
    // kilka rund, bo o tym, które wywołanie nada numer, decyduje kolejność w bazie; przegrany ma też dostać kartę
    for (let runda = 0; runda < 5; runda++) {
      const id = await zamowienie(a, `4010245277${1700 + runda}-A`)
      const [w1, w2] = await Promise.all([drukujKarty(a, [id], KTO), drukujKarty(a, [id], KTO, new Date(), { informacyjne: runda % 2 === 1 })])
      expect(w1.informacyjne).toEqual([])
      expect(w2.informacyjne).toEqual([])
      const kody = [w1.wydruki[0]!.kod, w2.wydruki[0]!.kod]
      expect(kody.map((k) => k.replace(/\/\d+$/, ''))).toEqual([kody[0]!.replace(/\/\d+$/, ''), kody[0]!.replace(/\/\d+$/, '')])
      expect(kody.map((k) => k.split('/')[1]).sort()).toEqual(['1', '2'])
      expect((await a.order.findUniqueOrThrow({ where: { id } })).cardNo).toBe(runda + 1)
    }
  })

  it('dosyłka zamówienia bez BL: numer karty na zamówieniu głównym, kod z numerem paczki, skan otwiera dosyłkę', async () => {
    const glowne = await zamowienie(a, EMPIK)
    const g = await a.order.findUniqueOrThrow({ where: { id: glowne } })
    const p = await product(a, 'SKU-A396-DOS', 5)
    const dos = await a.order.create({
      data: { channel: g.channel, channelAccountId: g.channelAccountId, externalId: `${EMPIK}#dosle-2`, parentOrderId: glowne, packageNo: 2, status: 'DO_REALIZACJI', paymentState: 'PAID', paymentMethod: 'BLIK', totalGross: 0, createdAtChannel: new Date(), carrier: g.carrier },
    })
    await a.orderLine.create({ data: { orderId: dos.id, externalLineId: 'L1', productId: p, qty: 1, unitPriceGross: 10 } })
    const w = await drukujKarty(a, [dos.id], KTO)
    expect(w.wydruki[0]!.kod).toMatch(/^[A-Z]+1-2\/1$/)
    expect((await a.order.findUniqueOrThrow({ where: { id: glowne } })).cardNo).toBe(1)
    expect((await a.order.findUniqueOrThrow({ where: { id: dos.id } })).cardNo).toBeNull()
    expect((await tekstStron(w.pdf))[0]).toContain(`EMP ${EMPIK}-2`)
    expect(await rozpoznajKod(a, w.wydruki[0]!.kod, KOD)).toMatchObject({ orderId: dos.id, przez: 'karta' })
  })

  it('kod bez numeru wydruku (etykieta odbioru): przedrostek + numer karty znajduje zamówienie, sam numer karty nie', async () => {
    const id = await zamowienie(a, EMPIK)
    const kod = (await drukujKarty(a, [id], KTO)).wydruki[0]!.kod
    const bezWydruku = kod.replace(/\/1$/, '')
    expect(await rozpoznajKod(a, bezWydruku, KOD)).toMatchObject({ typ: 'zamowienie', orderId: id, przez: 'numer' })
    expect(await rozpoznajKod(a, '1', KOD)).toEqual({ typ: 'nieznany' })
    // cudza firma: ten sam kod w firmie B nieznany (RLS)
    expect(await rozpoznajKod(b, kod, KOD)).toEqual({ typ: 'nieznany' })
  })
})
