// Znak wodny na PDF-ach przy pobraniu z linku: ustawienie wyłączone = bajty bez zmian, włączone = stopka z adresem
// i numerem zamówienia na każdej stronie (oryginał w magazynie bez zmian), pliki inne niż PDF bez zmian, plik nie do
// oznaczenia = oryginał i jeden alert na plik (bez adresu w alercie i logu), izolacja firm, limit równoległych pobrań
// i osobny limit stemplowania (jedno naraz, krótka kolejka).
// Dane fikcyjne.
import { randomBytes } from 'node:crypto'
import type { PrismaClient } from '@prisma/client'
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs'
import { degrees, PDFDocument, PDFHexString, StandardFonts } from 'pdf-lib'
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ALERT_ZNAK_WODNY, przygotujDostarczenia } from '@/lib/cyfrowe/dostarczenia'
import { _duzeWTrakcie, _stemplowanieWTrakcie, pobierzPlik, resetujLimitPobran, ROWNOLEGLE_DUZE, type DepsPobrania, type WynikPobrania } from '@/lib/cyfrowe/pobranie'
import { archiwizuj, dodajPlik } from '@/lib/cyfrowe/zasoby'
import { BladZnaku, ostemplujPdf } from '@/lib/cyfrowe/znak-wodny'
import { czytajPlik } from '@/lib/files/magazyn'
import { PODGLAD_AUDIT } from '@/lib/klienci/odczyt'
import { rekordZOdbiorcy } from '@/lib/klienci/rekord'
import { zapiszRekordKlienta } from '@/lib/klienci/zapis'
import { numerZamowieniaKlienta } from '@/lib/poczta/wysylka'
import type { OrderRecipient } from '@/lib/adaptery/kontrakt'
import { ORG_A, ORG_B, testDb, testSystemDb, truncateAll } from './db'

const a = testDb()
const b = testDb({ organizationId: ORG_B })
const sys = testSystemDb()
const USER = 'uzytkownik-testowy-znak'
const ENV = {
  APP_ENCRYPTION_KEYS: `1:${randomBytes(32).toString('base64')}`,
  CUSTOMER_DATA_KEYS: `1:${'1'.repeat(64)}`,
  CUSTOMER_LOOKUP_KEY: 'a'.repeat(64),
  MAGAZYN_PLIKOW: 'baza',
}
const T = new Date('2026-12-04T10:00:00Z')
const EMAIL = 'anna.testowa@example.test'
const ODBIORCA: OrderRecipient = {
  dostawa: { imieNazwisko: 'Anna Testowa', firma: null, ulica: 'ul. Fikcyjna', numerDomu: '3', numerLokalu: null, kodPocztowy: '00-001', miasto: 'Testowo', kraj: 'PL', telefon: '+48 500 000 001', email: EMAIL },
  punktOdbioru: null,
  faktura: null,
  problemy: [],
}

afterAll(async () => {
  await a.$disconnect()
  await b.$disconnect()
})
beforeEach(async () => {
  await truncateAll()
  resetujLimitPobran()
  // otoczenie testów może mieć pojedynczy klucz szyfrowania: lista kluczy z ENV nie może się z nim kłócić
  vi.stubEnv('APP_ENCRYPTION_KEY', '')
})
afterEach(() => {
  vi.unstubAllEnvs()
})

/** Wpisy logu z jednego testu (sprawdzamy, że nie ma w nich adresu). */
let logi: string[] = []
const deps = (extra: Partial<DepsPobrania> = {}): DepsPobrania => {
  logi = []
  return { sys: () => sys, orgDb: (id) => (id === ORG_A ? a : id === ORG_B ? b : (null as unknown as PrismaClient)), now: T, env: ENV, log: (m) => void logi.push(m), ...extra }
}

/** PDF testowy: strony o różnych rozmiarach, jedna obrócona. */
async function pdfTestowy(): Promise<Buffer> {
  const d = await PDFDocument.create()
  const f = await d.embedFont(StandardFonts.Helvetica)
  for (const [i, r] of ([[595, 842], [842, 595], [300, 400]] as [number, number][]).entries()) {
    const p = d.addPage(r)
    p.drawText(`Rozdzial ${i + 1}`, { x: 40, y: r[1] / 2, size: 12, font: f })
    if (i === 1) p.setRotation(degrees(90))
  }
  return Buffer.from(await d.save())
}

/** PDF z wpisem szyfrowania w trailerze (czytniki pytają o hasło; my go nie oznaczamy). */
async function pdfZaszyfrowany(): Promise<Buffer> {
  const d = await PDFDocument.create()
  d.addPage([200, 200])
  d.context.trailerInfo.Encrypt = d.context.obj({ Filter: 'Standard', V: 1, R: 2, P: -4, O: PDFHexString.of('00'.repeat(32)), U: PDFHexString.of('00'.repeat(32)) })
  return Buffer.from(await d.save())
}

async function tekstStron(pdf: Buffer): Promise<string[]> {
  const z = getDocument({ data: new Uint8Array(pdf), useSystemFonts: false, verbosity: 0 })
  const dok = await z.promise
  const wynik: string[] = []
  for (let i = 1; i <= dok.numPages; i++) {
    const t = await (await dok.getPage(i)).getTextContent()
    wynik.push(t.items.map((x) => ('str' in x ? x.str : '')).join(' '))
  }
  await z.destroy()
  return wynik
}

async function ustaw(org: string, cyfrowe: Record<string, unknown>) {
  await sys.organization.update({ where: { id: org }, data: { settings: { cyfrowe: { wlaczone: true, wlaczoneOd: '2020-01-01T00:00:00.000Z', ...cyfrowe } } as object } })
}

let nr = 0
/** Produkt z plikiem, opłacone zamówienie (z adresem klienta albo bez) i jego link. */
async function przygotowane(db: PrismaClient, p: { bytes: Buffer; fileName?: string; mime?: string; klient?: OrderRecipient | null }) {
  nr++
  const produkt = await db.product.create({ data: { sku: `ZNAK-${nr}`, kind: 'DIGITAL', unit: 'SZT', nameAccounting: `Poradnik ${nr}`, title: `Poradnik ${nr}` } })
  const r = await dodajPlik(db, { productId: produkt.id, fileName: p.fileName ?? 'Poradnik.pdf', mime: p.mime ?? 'application/pdf', bytes: p.bytes, actorId: USER }, { env: ENV })
  if (!r.ok) throw new Error(r.message)
  const order = await db.order.create({
    data: { channel: 'RECZNE', channelAccountId: 'reczne', externalId: `Z-${nr}`, status: 'NOWE', paymentState: 'PAID', paymentMethod: 'przelew', totalGross: 10, createdAtChannel: T, lines: { create: [{ externalLineId: 'L1', productId: produkt.id, qty: 1, unitPriceGross: 10 }] } },
  })
  if (p.klient !== null) await zapiszRekordKlienta(db, order.id, rekordZOdbiorcy(p.klient ?? ODBIORCA), { source: 'KANAL', fetchedAt: new Date(), env: ENV })
  const d = await przygotujDostarczenia(db, order.id, T, { env: ENV })
  return { produkt, zasob: r.zasob, order, token: d.nowe[0]!.token, deliveryId: d.nowe[0]!.id }
}

const bajty = (w: WynikPobrania): Buffer => {
  if (!w.ok || w.rodzaj !== 'PLIK') throw new Error(`pobranie nieudane: ${JSON.stringify(w)}`)
  return w.bytes
}

describe('znak wodny przy pobraniu', () => {
  it('ustawienie wyłączone: bajty identyczne z oryginałem', async () => {
    const pdf = await pdfTestowy()
    await ustaw(ORG_A, {})
    const { token, zasob } = await przygotowane(a, { bytes: pdf })
    expect(bajty(await pobierzPlik(token, zasob.id, deps())).equals(pdf)).toBe(true)
  })

  it('włączone + PDF: adres i numer zamówienia na każdej stronie, oryginał w magazynie bez zmian, licznik +1', async () => {
    const pdf = await pdfTestowy()
    await ustaw(ORG_A, { znakWodny: true })
    const { token, zasob, order, deliveryId } = await przygotowane(a, { bytes: pdf })
    const numer = (await numerZamowieniaKlienta(a, order.id))!
    expect(numer).toContain(order.externalId)
    const w = await pobierzPlik(token, zasob.id, deps())
    expect(w).toMatchObject({ ok: true, rodzaj: 'PLIK', mime: 'application/pdf', nazwa: 'Poradnik.pdf' })
    const strony = await tekstStron(bajty(w))
    expect(strony).toHaveLength(3)
    strony.forEach((s, i) => {
      expect(s).toContain(`Rozdzial ${i + 1}`)
      expect(s).toContain(`Egzemplarz dla: ${EMAIL} · zamówienie ${numer}`)
    })
    const zMagazynu = await czytajPlik(a, { organizationId: ORG_A, sciezka: zasob.fileKey! }, ENV)
    expect(zMagazynu!.bytes.equals(pdf)).toBe(true)
    expect((await a.digitalDelivery.findUniqueOrThrow({ where: { id: deliveryId } })).downloads).toBe(1)
    expect(_duzeWTrakcie()).toBe(0) // mały plik oddał miejsce zaraz po stemplowaniu
    expect(logi.join('\n')).not.toContain(EMAIL)
  })

  it('włączone + plik inny niż PDF (także z typem PDF w bazie): bez zmian', async () => {
    await ustaw(ORG_A, { znakWodny: true })
    const epub = Buffer.from('PK\x03\x04mimetypeapplication/epub+zip reszta archiwum')
    const e = await przygotowane(a, { bytes: epub, fileName: 'Poradnik.epub', mime: 'application/epub+zip' })
    expect(bajty(await pobierzPlik(e.token, e.zasob.id, deps())).equals(epub)).toBe(true)
    const udajePdf = Buffer.from('tekst z rozszerzeniem pdf')
    const u = await przygotowane(a, { bytes: udajePdf })
    expect(bajty(await pobierzPlik(u.token, u.zasob.id, deps())).equals(udajePdf)).toBe(true)
  })

  it('PDF nie do oznaczenia: oryginał przy każdym pobraniu, jeden alert na plik bez adresu klienta, zamknięty archiwizacją', async () => {
    const zaszyfrowany = await pdfZaszyfrowany()
    await ustaw(ORG_A, { znakWodny: true })
    const { token, zasob, produkt, deliveryId } = await przygotowane(a, { bytes: zaszyfrowany, fileName: 'Chroniony.pdf' })
    const wpisy: string[] = []
    for (let i = 0; i < 2; i++) {
      expect(bajty(await pobierzPlik(token, zasob.id, deps())).equals(zaszyfrowany)).toBe(true)
      wpisy.push(...logi)
    }
    expect((await a.digitalDelivery.findUniqueOrThrow({ where: { id: deliveryId } })).downloads).toBe(2)
    const alerty = await a.alert.findMany({ where: { kind: ALERT_ZNAK_WODNY } })
    expect(alerty).toHaveLength(1)
    expect(alerty[0]).toMatchObject({ ref: produkt.id, closedAt: null })
    expect(alerty[0]!.message).toContain('Chroniony.pdf')
    expect(alerty[0]!.message).toContain(produkt.nameAccounting)
    expect(alerty[0]!.message).toContain('zaszyfrowany')
    expect(alerty[0]!.message).not.toContain(EMAIL)
    expect(wpisy).toHaveLength(2)
    expect(wpisy.join('\n')).toContain('zaszyfrowany')
    expect(wpisy.join('\n')).not.toContain(EMAIL)
    expect(await archiwizuj(a, zasob.id, USER)).toBe(true)
    // zamknięty i bez klucza deduplikacji: nowy plik o tym samym znaczeniu może założyć alert od nowa
    expect(await a.alert.findFirstOrThrow({ where: { kind: ALERT_ZNAK_WODNY } })).toMatchObject({ closedAt: expect.any(Date), dedupeKey: null })
  })

  it('odczyt adresu do stopki: w dzienniku podglądów automat produktów cyfrowych z celem ZNAK_WODNY, nie poczta', async () => {
    await ustaw(ORG_A, { znakWodny: true })
    const x = await przygotowane(a, { bytes: await pdfTestowy() })
    await a.auditLog.deleteMany({ where: { entity: PODGLAD_AUDIT } })
    expect((await tekstStron(bajty(await pobierzPlik(x.token, x.zasob.id, deps()))))[0]).toContain(EMAIL)
    const wpisy = await a.auditLog.findMany({ where: { entity: PODGLAD_AUDIT } })
    expect(wpisy).toHaveLength(1)
    expect(wpisy[0]).toMatchObject({ entityId: x.order.id, actorId: 'system:cyfrowe', after: expect.objectContaining({ cel: 'ZNAK_WODNY', zakres: 'PELNY' }) })
    expect(JSON.stringify(wpisy[0]!.after)).not.toContain(EMAIL)
  })

  it('uszkodzony i za duży: oryginał, osobny alert na każdy plik z powodem', async () => {
    await ustaw(ORG_A, { znakWodny: true })
    const uszkodzony = Buffer.from('%PDF-1.7\nto nie jest dokument\n%%EOF')
    const u = await przygotowane(a, { bytes: uszkodzony })
    expect(bajty(await pobierzPlik(u.token, u.zasob.id, deps())).equals(uszkodzony)).toBe(true)
    const pdf = await pdfTestowy()
    const d = await przygotowane(a, { bytes: pdf })
    const zaDuzy = async (): Promise<Buffer> => {
      throw new BladZnaku('za-duzy')
    }
    expect(bajty(await pobierzPlik(d.token, d.zasob.id, deps({ stempluj: zaDuzy }))).equals(pdf)).toBe(true)
    const alerty = await a.alert.findMany({ where: { kind: ALERT_ZNAK_WODNY }, orderBy: { createdAt: 'asc' } })
    expect(alerty.map((x) => x.ref).sort()).toEqual([u.produkt.id, d.produkt.id].sort())
    expect(alerty.find((x) => x.ref === u.produkt.id)!.message).toContain('uszkodzony')
    expect(alerty.find((x) => x.ref === d.produkt.id)!.message).toContain('za duży')
  })

  it('zamówienie bez adresu e-mail (albo bez danych klienta): stopka z samym numerem', async () => {
    await ustaw(ORG_A, { znakWodny: true })
    const bezAdresu: OrderRecipient = { ...ODBIORCA, dostawa: { ...ODBIORCA.dostawa!, email: null } }
    const x = await przygotowane(a, { bytes: await pdfTestowy(), klient: bezAdresu })
    const nrX = (await numerZamowieniaKlienta(a, x.order.id))!
    for (const s of await tekstStron(bajty(await pobierzPlik(x.token, x.zasob.id, deps())))) {
      expect(s).toContain(`Zamówienie ${nrX}`)
      expect(s).not.toContain('Egzemplarz dla')
    }
    const y = await przygotowane(a, { bytes: await pdfTestowy(), klient: null })
    const nrY = (await numerZamowieniaKlienta(a, y.order.id))!
    for (const s of await tekstStron(bajty(await pobierzPlik(y.token, y.zasob.id, deps())))) expect(s).toContain(`Zamówienie ${nrY}`)
    expect(await a.alert.count({ where: { kind: ALERT_ZNAK_WODNY } })).toBe(0)
  })

  it('firma A ze znakiem nie wpływa na firmę B', async () => {
    const pdf = await pdfTestowy()
    await ustaw(ORG_A, { znakWodny: true })
    await ustaw(ORG_B, {})
    const pa = await przygotowane(a, { bytes: pdf })
    const pb = await przygotowane(b, { bytes: pdf })
    expect(bajty(await pobierzPlik(pb.token, pb.zasob.id, deps())).equals(pdf)).toBe(true)
    expect(bajty(await pobierzPlik(pa.token, pa.zasob.id, deps())).equals(pdf)).toBe(false)
  })

  it('limit równoległych pobrań obejmuje mały PDF przy włączonym znaku; ponad limit „zajęte” bez zużycia pobrania', async () => {
    await ustaw(ORG_A, { znakWodny: true, limitPobran: 10 })
    const { token, zasob, deliveryId } = await przygotowane(a, { bytes: await pdfTestowy() })
    // stemplowanie wstrzymane do zwolnienia bramki: miejsca zostają zajęte jak przy długim stemplowaniu
    let otworz: () => void = () => {}
    const bramka = new Promise<void>((r) => (otworz = r))
    const wolne: typeof ostemplujPdf = async (bytes, tekst) => {
      await bramka
      return ostemplujPdf(bytes, tekst)
    }
    const d = deps({ stempluj: wolne })
    const trwajace = Array.from({ length: ROWNOLEGLE_DUZE }, () => pobierzPlik(token, zasob.id, d))
    await vi.waitFor(() => expect(_duzeWTrakcie()).toBe(ROWNOLEGLE_DUZE))
    expect(await pobierzPlik(token, zasob.id, d)).toEqual({ ok: false, zajete: true })
    otworz()
    const w = await Promise.all(trwajace)
    expect(w.every((x) => x.ok)).toBe(true)
    expect(_duzeWTrakcie()).toBe(0)
    expect(_stemplowanieWTrakcie()).toBe(0)
    expect((await a.digitalDelivery.findUniqueOrThrow({ where: { id: deliveryId } })).downloads).toBe(ROWNOLEGLE_DUZE)
    // wyłączony znak: mały plik nie zajmuje miejsca (zachowanie sprzed zmiany)
    await ustaw(ORG_A, { znakWodny: false, limitPobran: 10 })
    expect((await pobierzPlik(token, zasob.id, deps({ stempluj: async () => new Promise<Buffer>(() => {}) }))).ok).toBe(true)
    expect(_duzeWTrakcie()).toBe(0)
  })

  it('dwa równoległe pobrania PDF-a nie do oznaczenia: jeden alert', async () => {
    await ustaw(ORG_A, { znakWodny: true })
    const zaszyfrowany = await pdfZaszyfrowany()
    const { token, zasob } = await przygotowane(a, { bytes: zaszyfrowany, fileName: 'Chroniony.pdf' })
    const d = deps()
    const w = await Promise.all([pobierzPlik(token, zasob.id, d), pobierzPlik(token, zasob.id, d)])
    for (const x of w) expect(bajty(x).equals(zaszyfrowany)).toBe(true)
    expect(await a.alert.count({ where: { kind: ALERT_ZNAK_WODNY } })).toBe(1)
  })

  it('stemplowanie rzuca zwykły wyjątek z adresem w treści: oryginał, adresu nie ma w logu ani alercie, miejsca wolne', async () => {
    await ustaw(ORG_A, { znakWodny: true })
    const pdf = await pdfTestowy()
    const { token, zasob } = await przygotowane(a, { bytes: pdf })
    const awaria: typeof ostemplujPdf = async (_bytes, tekst) => {
      throw new Error(`nieoczekiwany błąd przy tekście: ${tekst}`)
    }
    expect(bajty(await pobierzPlik(token, zasob.id, deps({ stempluj: awaria }))).equals(pdf)).toBe(true)
    expect(logi.join(' | ')).toContain('uszkodzony')
    expect(logi.join(' | ')).not.toContain(EMAIL)
    const alerty = await a.alert.findMany({ where: { kind: ALERT_ZNAK_WODNY } })
    expect(alerty).toHaveLength(1)
    expect(alerty[0]!.message).not.toContain(EMAIL)
    expect(_duzeWTrakcie()).toBe(0)
    expect(_stemplowanieWTrakcie()).toBe(0)
  })

  it('drugie równoległe stemplowanie czeka w kolejce i dostaje plik; stemplowań naraz najwyżej jedno', async () => {
    await ustaw(ORG_A, { znakWodny: true, limitPobran: 10 })
    const { token, zasob, deliveryId } = await przygotowane(a, { bytes: await pdfTestowy() })
    let otworz: () => void = () => {}
    const bramka = new Promise<void>((r) => (otworz = r))
    let naraz = 0
    let najwiecej = 0
    const liczone: typeof ostemplujPdf = async (bytes, tekst) => {
      naraz++
      najwiecej = Math.max(najwiecej, naraz)
      try {
        await bramka
        return await ostemplujPdf(bytes, tekst)
      } finally {
        naraz--
      }
    }
    const d = deps({ stempluj: liczone })
    const trwajace = [pobierzPlik(token, zasob.id, d), pobierzPlik(token, zasob.id, d)]
    // oba mają miejsce pobrania, jedno stempluje, drugie czeka na miejsce stemplowania
    await vi.waitFor(() => {
      expect(_duzeWTrakcie()).toBe(2)
      expect(_stemplowanieWTrakcie()).toBe(1)
      expect(naraz).toBe(1)
    })
    otworz()
    const w = await Promise.all(trwajace)
    for (const x of w) expect((await tekstStron(bajty(x)))[0]).toContain(`Egzemplarz dla: ${EMAIL}`)
    expect(najwiecej).toBe(1)
    expect((await a.digitalDelivery.findUniqueOrThrow({ where: { id: deliveryId } })).downloads).toBe(2)
    expect(_duzeWTrakcie()).toBe(0)
    expect(_stemplowanieWTrakcie()).toBe(0)
  })

  it('miejsce stemplowania zajęte dłużej niż czas czekania: „zajęte” bez zużycia pobrania', async () => {
    await ustaw(ORG_A, { znakWodny: true, limitPobran: 10 })
    const { token, zasob, deliveryId } = await przygotowane(a, { bytes: await pdfTestowy() })
    let otworz: () => void = () => {}
    const bramka = new Promise<void>((r) => (otworz = r))
    const wolne: typeof ostemplujPdf = async (bytes, tekst) => {
      await bramka
      return ostemplujPdf(bytes, tekst)
    }
    // czas czekania wstrzyknięty: test nie czeka 10 s
    const d = deps({ stempluj: wolne, czekanieNaStemplowanie: 50 })
    const pierwsze = pobierzPlik(token, zasob.id, d)
    await vi.waitFor(() => expect(_stemplowanieWTrakcie()).toBe(1))
    expect(await pobierzPlik(token, zasob.id, d)).toEqual({ ok: false, zajete: true })
    // licznik ma tylko rezerwację pierwszego pobrania: drugie cofnęło swoją
    expect((await a.digitalDelivery.findUniqueOrThrow({ where: { id: deliveryId } })).downloads).toBe(1)
    expect(_duzeWTrakcie()).toBe(1)
    otworz()
    expect((await pierwsze).ok).toBe(true)
    expect((await a.digitalDelivery.findUniqueOrThrow({ where: { id: deliveryId } })).downloads).toBe(1)
    expect(_duzeWTrakcie()).toBe(0)
    expect(_stemplowanieWTrakcie()).toBe(0)
  })

  it('pozycja usunięta w trakcie stemplowania: klient dostaje oryginał, alert nie powstaje', async () => {
    await ustaw(ORG_A, { znakWodny: true })
    const pdf = await pdfTestowy()
    const { token, zasob } = await przygotowane(a, { bytes: pdf })
    const zUsunieciem: typeof ostemplujPdf = async () => {
      expect(await archiwizuj(a, zasob.id, USER)).toBe(true)
      throw new BladZnaku('uszkodzony')
    }
    expect(bajty(await pobierzPlik(token, zasob.id, deps({ stempluj: zUsunieciem }))).equals(pdf)).toBe(true)
    expect(await a.alert.count({ where: { kind: ALERT_ZNAK_WODNY } })).toBe(0)
    expect(_stemplowanieWTrakcie()).toBe(0)
  })
})
