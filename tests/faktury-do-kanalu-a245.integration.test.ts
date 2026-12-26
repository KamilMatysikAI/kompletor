// PDF wystawionej faktury wgrywany do zamówienia Allegro przez host `lib/kanaly/faktury-do-kanalu.ts` (ta sama
// funkcja, którą woła zadanie workera `kanaly-zapis`), na atrapie HTTP Allegro (tests/allegro-zapis-atrapa.ts) i atrapie
// pobrania PDF z wFirmy. Zero połączeń z prawdziwym Allegro ani wFirmą; dane fikcyjne. Sprawdzamy: wgranie, drugi
// przebieg bez drugiego pliku, wyłącznik wyłączony = zero żądań, błąd jednego zamówienia nie zatrzymuje drugiego,
// 5xx i zerwane połączenie rozstrzyga ponowny odczyt, brak ponowień w tym samym przebiegu, „Ponów wgranie”, podgląd
// (CIEN) i powrót do kolejki po przełączeniu na pracę, izolacja firm (RLS). Na końcu akcja karty „Ponów wgranie”
// przez publiczną ścieżkę (server action z sesją i uprawnieniem) i opis linii „Faktura w Allegro”.
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PrismaClient } from '@prisma/client'
import { ALLEGRO_SECRETS as S } from '@/lib/adaptery/allegro'
import { defaultRegistry } from '@/lib/adaptery/domyslne'
import { writeAccountSecrets } from '@/lib/adaptery/rotacja-sekretow'
import { ingestOrder } from '@/lib/rdzen/zamowienia'
import { setSecret } from '@/lib/sekrety'
import type { FetchLike } from '@/lib/zrodla/http'
import {
  ALERT_FAKTURA_KANAL,
  BLAD_WEWNETRZNY_FAKTURY,
  fakturyWKanaleZamowienia,
  MAX_PROB_FAKTURY,
  nazwaPlikuFaktury,
  opisFakturyWKanale,
  planujFakturyDoKanalu,
  ponowFaktureWKanale,
  powodZAllegro,
  przebiegFakturDoKanalu,
  ZDARZENIE_FAKTURA_KANAL_PONOWIONA,
} from '@/lib/kanaly/faktury-do-kanalu'
import { API, AUTH, FAKE_CLIENT_ID, FAKE_CLIENT_SECRET, FakeAllegroZapis, UA } from './allegro-zapis-atrapa'
import { ORG_A, ORG_B, testDb, testSystemDb, truncateAll } from './db'
import { order, product, seedBase } from './rdzen-fixtures'

// sesja panelu dla akcji karty: klient bazy firmy z sesji (RLS) i uprawnienia; requirePermission jak w panelu odmawia
const sesja: { db: PrismaClient | null; uprawnienia: Set<string>; userId: string } = { db: null, uprawnienia: new Set(), userId: '' }
vi.mock('server-only', () => ({}))
vi.mock('next/headers', () => ({ cookies: async () => ({ get: () => undefined, set: () => undefined }), headers: async () => new Headers() }))
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }))
vi.mock('@/lib/panel/kontekst', () => ({
  requirePermission: async (p: string) => {
    if (!sesja.uprawnienia.has(p)) throw new Error(`brak uprawnienia ${p}`)
    return { db: sesja.db, permissions: sesja.uprawnienia, user: { id: sesja.userId } }
  },
}))
const { ponowWgranieFaktury } = await import('@/app/(panel)/zamowienia/[id]/akcje-faktura')

const a = testDb()
const b = testDb({ organizationId: ORG_B })
afterAll(async () => {
  await a.$disconnect()
  await b.$disconnect()
})

const ENV = {
  APP_ENCRYPTION_KEY: 'c'.repeat(64),
  WFIRMA_ACCESS_KEY: 'atrapa-a',
  WFIRMA_SECRET_KEY: 'atrapa-s',
  WFIRMA_APP_KEY: 'atrapa-p',
  WFIRMA_COMPANY_ID: '999',
}
const SRC = { env: ENV, envFallback: true }
const ACC = { channel: 'ALLEGRO' as const, channelAccountId: 'allegro' }
const MIN = 60_000

let fake: FakeAllegroZapis
/** Pobrania PDF z atrapy wFirmy (identyfikatory dokumentów). */
let pobraniaPdf: string[]
/** Rozmiar PDF zwracanego przez atrapę wFirmy (domyślnie mały plik). */
let pdfBajty: Uint8Array

const fetchAtrap: FetchLike = async (url, init) => {
  const u = new URL(url)
  if (u.hostname === 'api2.wfirma.pl') {
    const m = /invoices\/download\/(\d+)/.exec(u.pathname)
    if (!m) return new Response('{}', { status: 404 })
    pobraniaPdf.push(m[1]!)
    return new Response(new Uint8Array(pdfBajty), { status: 200, headers: { 'content-type': 'application/pdf' } })
  }
  return fake.fetch(url, init)
}

const ctx = (now = new Date()) => ({ registry: defaultRegistry(), secrets: SRC, fetch: fetchAtrap, http: { minIntervalMs: 0 }, now })

async function kontoAllegro(config: Record<string, unknown> = {}, o: { statusMode?: 'PRACA' | 'CIEN' } = {}) {
  await a.channelConfig.update({
    where: { organizationId_channel_channelAccountId: { organizationId: ORG_A, ...ACC } },
    data: { adapterKey: 'allegro.zapis.v1', statusMode: o.statusMode ?? 'PRACA', config: { apiUrl: API, authUrl: AUTH, userAgent: UA, zapisWlaczony: true, fakturyDoKanaluWlaczone: true, ...config } },
  })
  await setSecret(a, S.clientId, FAKE_CLIENT_ID, ENV, ACC)
  await setSecret(a, S.clientSecret, FAKE_CLIENT_SECRET, ENV, ACC)
  const pair = fake.base.issuePair()
  await writeAccountSecrets(a, ACC, { [S.access]: pair.access, [S.refresh]: pair.refresh, [S.expiresAt]: new Date(Date.now() + 3_600_000).toISOString() }, ENV)
}

let docSeq = 5000
/** Zamówienie Allegro z prośbą o fakturę i wystawioną fakturą wFirmy (próba ISSUED z numerem). */
async function zamowienieZFaktura(o: { chceFaktury?: boolean; numer?: string } = {}) {
  const p = await product(a, `P-${Math.random().toString(36).slice(2, 7)}`, 10)
  const inc = order([{ productId: p, qty: 1 }], { channel: 'ALLEGRO', wantInvoiceNip: o.chceFaktury ?? true })
  const r = await ingestOrder(a, inc)
  fake.base.putForm({ id: inc.externalId, updatedAt: new Date().toISOString(), paid: 10 })
  const docId = String(++docSeq)
  const numer = o.numer ?? `FV ${docSeq}/12/2026`
  await a.invoiceAttempt.create({ data: { orderId: r.orderId!, packageNo: 1, attemptNo: 1, idExternal: `${r.orderId}/1/1`, state: 'ISSUED', wfirmaDocId: docId, number: numer } })
  return { id: r.orderId!, externalId: inc.externalId, docId, numer }
}

beforeEach(async () => {
  await truncateAll()
  await seedBase(a)
  await seedBase(b)
  await testSystemDb().organization.update({ where: { id: ORG_A }, data: { settings: { faktury: { program: 'wfirma' } } as never } })
  fake = new FakeAllegroZapis()
  pobraniaPdf = []
  pdfBajty = new TextEncoder().encode('%PDF-1.4 atrapa faktury')
})

describe('faktura do zamówienia Allegro (host + adapter na atrapie)', () => {
  it('wgrywa PDF raz: drugi przebieg nie wysyła drugiego pliku i nie dokłada wiersza', async () => {
    await kontoAllegro()
    const z = await zamowienieZFaktura({ numer: 'FV 7/12/2026' })
    const st = await przebiegFakturDoKanalu(a, ctx())
    expect(st).toMatchObject({ zaplanowane: 1, wgrane: 1, bledy: 0 })
    expect(fake.invoices.get(z.externalId)).toEqual([expect.objectContaining({ invoiceNumber: 'FV 7/12/2026', fileName: 'faktura-FV-7-12-2026.pdf' })])
    expect(pobraniaPdf).toEqual([z.docId])
    const w = await a.channelInvoiceUpload.findFirstOrThrow({ where: { orderId: z.id } })
    expect(w).toMatchObject({ state: 'WGRANA', attempts: 1, externalId: 'inv-1', lastError: null })
    expect(w.doneAt).not.toBeNull()
    const st2 = await przebiegFakturDoKanalu(a, ctx(new Date(Date.now() + 10 * MIN)))
    expect(st2).toMatchObject({ zaplanowane: 0, wgrane: 0 })
    expect(fake.wgraniaFaktur()).toHaveLength(1)
    expect(fake.invoices.get(z.externalId)).toHaveLength(1)
    expect(await a.channelInvoiceUpload.count()).toBe(1)
    expect(await fakturyWKanaleZamowienia(a, z.id)).toEqual([expect.objectContaining({ invoiceNumber: 'FV 7/12/2026', state: 'WGRANA' })])
  })

  it('faktura już wgrana w Allegro (ręcznie, ten sam numer): OK bez drugiego pliku', async () => {
    await kontoAllegro()
    const z = await zamowienieZFaktura({ numer: 'FV 8/12/2026' })
    fake.invoices.set(z.externalId, [{ id: 'reczna-1', invoiceNumber: 'fv 8/12/2026', fileName: 'skan.pdf', size: 10, skan: 'ACCEPTED' }])
    await przebiegFakturDoKanalu(a, ctx())
    expect(fake.wgraniaFaktur()).toHaveLength(0)
    expect(await a.channelInvoiceUpload.findFirstOrThrow({ where: { orderId: z.id } })).toMatchObject({ state: 'WGRANA', externalId: 'JUZ_WGRANA:reczna-1' })
  })

  it('wyłącznik konta wyłączony (domyślnie): zero żądań do Allegro i wFirmy, zero wierszy', async () => {
    await kontoAllegro({ fakturyDoKanaluWlaczone: undefined })
    await zamowienieZFaktura()
    const st = await przebiegFakturDoKanalu(a, ctx())
    expect(st).toMatchObject({ zaplanowane: 0, cien: 0, wgrane: 0 })
    expect(fake.requests.filter((r) => r.includes('/invoices') || r.includes('billing-documents'))).toEqual([])
    expect(pobraniaPdf).toEqual([])
    expect(await a.channelInvoiceUpload.count()).toBe(0)
  })

  it('zapis konta wyłączony przy włączonym wyłączniku faktur: zero żądań i zero wierszy', async () => {
    await kontoAllegro({ zapisWlaczony: false })
    await zamowienieZFaktura()
    await przebiegFakturDoKanalu(a, ctx())
    expect(fake.wgraniaFaktur()).toEqual([])
    expect(await a.channelInvoiceUpload.count()).toBe(0)
  })

  it('kupujący nie prosił o fakturę: zamówienie poza planem', async () => {
    await kontoAllegro()
    await zamowienieZFaktura({ chceFaktury: false })
    await przebiegFakturDoKanalu(a, ctx())
    expect(await a.channelInvoiceUpload.count()).toBe(0)
    expect(fake.wgraniaFaktur()).toEqual([])
  })

  it('paczka dodatkowa z podziału (`#paczka-2`) z własną fakturą: poza planem, wgrywa się tylko faktura zamówienia głównego', async () => {
    await kontoAllegro()
    const glowne = await zamowienieZFaktura({ numer: 'FV 30/12/2026' })
    // paczka z ręcznego podziału: osobne zamówienie z parentOrderId, packageNo 2 i fakturą tej paczki
    const paczka = await zamowienieZFaktura({ numer: 'FV 31/12/2026' })
    await a.order.update({ where: { id: paczka.id }, data: { parentOrderId: glowne.id, packageNo: 2, externalId: `${glowne.externalId}#paczka-2` } })
    await a.invoiceAttempt.updateMany({ where: { orderId: paczka.id }, data: { packageNo: 2, idExternal: `${glowne.id}/2/1` } })
    await przebiegFakturDoKanalu(a, ctx())
    expect((await a.channelInvoiceUpload.findMany({ select: { orderId: true, invoiceNumber: true } }))).toEqual([{ orderId: glowne.id, invoiceNumber: 'FV 30/12/2026' }])
    expect(fake.wgraniaFaktur()).toHaveLength(1)
    expect(await a.alert.count({ where: { kind: ALERT_FAKTURA_KANAL } })).toBe(0)
  })

  it('wyłącznik wyłączony po zaplanowaniu: wiersz w błędzie „nic nie wysłano”, bez żądania', async () => {
    await kontoAllegro()
    const z = await zamowienieZFaktura()
    expect(await planujFakturyDoKanalu(a, ctx())).toMatchObject({ zaplanowane: 1 })
    await kontoAllegro({ fakturyDoKanaluWlaczone: false })
    const przed = fake.requests.length
    await przebiegFakturDoKanalu(a, ctx(new Date(Date.now() + MIN)))
    expect(fake.requests.length).toBe(przed)
    const w = await a.channelInvoiceUpload.findFirstOrThrow({ where: { orderId: z.id } })
    expect(w.state).toBe('BLAD')
    expect(w.lastError).toMatch(/^nic nie wysłano: wgrywanie faktur do zamówień wyłączone/)
  })

  it('odmowa Allegro przy jednym zamówieniu (422) nie zatrzymuje drugiego; błąd w wierszu i alert', async () => {
    await kontoAllegro()
    const zly = await zamowienieZFaktura()
    const dobry = await zamowienieZFaktura()
    fake.bezFaktury.add(zly.externalId)
    const st = await przebiegFakturDoKanalu(a, ctx())
    expect(st).toMatchObject({ zaplanowane: 2, wgrane: 1, bledy: 1 })
    expect(await a.channelInvoiceUpload.findFirstOrThrow({ where: { orderId: dobry.id } })).toMatchObject({ state: 'WGRANA' })
    const w = await a.channelInvoiceUpload.findFirstOrThrow({ where: { orderId: zly.id } })
    expect(w.state).toBe('BLAD')
    expect(w.lastError).toMatch(/HTTP 422/)
    const al = await a.alert.findMany({ where: { kind: ALERT_FAKTURA_KANAL } })
    expect(al).toHaveLength(1)
    expect(al[0]!.message).toContain(zly.externalId)
    expect(al[0]!.message).toContain(zly.numer)
    // „Ponów wgranie” po poprawce po stronie Allegro: następny przebieg wgrywa
    fake.bezFaktury.delete(zly.externalId)
    expect(await ponowFaktureWKanale(a, zly.id)).toBe(1)
    expect(await a.channelInvoiceUpload.findFirstOrThrow({ where: { orderId: zly.id } })).toMatchObject({ state: 'OCZEKUJE', attempts: 0, lastError: null })
    await przebiegFakturDoKanalu(a, ctx(new Date(Date.now() + MIN)))
    expect(await a.channelInvoiceUpload.findFirstOrThrow({ where: { orderId: zly.id } })).toMatchObject({ state: 'WGRANA', attempts: 1 })
    expect(fake.invoices.get(zly.externalId)).toHaveLength(1)
    // „Ponów” na wierszu wgranym nic nie robi
    expect(await ponowFaktureWKanale(a, dobry.id)).toBe(0)
  })

  it('5xx po zapisie: ponowny odczyt widzi fakturę = wgrana, bez drugiego pliku', async () => {
    await kontoAllegro()
    const z = await zamowienieZFaktura()
    fake.invoiceFailures.push('po-zapisie:503')
    await przebiegFakturDoKanalu(a, ctx())
    expect(await a.channelInvoiceUpload.findFirstOrThrow({ where: { orderId: z.id } })).toMatchObject({ state: 'WGRANA' })
    expect(fake.invoices.get(z.externalId)).toHaveLength(1)
    expect(fake.wgraniaFaktur()).toHaveLength(1)
  })

  it('zerwane połączenie po zapisie: ponowny odczyt rozstrzyga = wgrana, jeden plik', async () => {
    await kontoAllegro()
    const z = await zamowienieZFaktura()
    fake.invoiceFailures.push('zerwane-po')
    await przebiegFakturDoKanalu(a, ctx())
    expect(await a.channelInvoiceUpload.findFirstOrThrow({ where: { orderId: z.id } })).toMatchObject({ state: 'WGRANA' })
    expect(fake.invoices.get(z.externalId)).toHaveLength(1)
  })

  it('brak odpowiedzi bez zapisu i 503 bez zapisu: odstęp, bez ponowienia w tym samym przebiegu, potem jeden plik', async () => {
    await kontoAllegro()
    const z = await zamowienieZFaktura()
    fake.invoiceFailures.push('zerwane-przed')
    const t0 = new Date()
    const st = await przebiegFakturDoKanalu(a, ctx(t0))
    expect(st).toMatchObject({ wgrane: 0, ponowienia: 1 })
    expect(fake.wgraniaFaktur()).toHaveLength(1)
    let w = await a.channelInvoiceUpload.findFirstOrThrow({ where: { orderId: z.id } })
    expect(w).toMatchObject({ state: 'OCZEKUJE', attempts: 1 })
    expect(w.nextAttemptAt.getTime()).toBeGreaterThan(t0.getTime())
    // przebieg przed upływem odstępu: nic nie wychodzi
    await przebiegFakturDoKanalu(a, ctx(new Date(t0.getTime() + 1_000)))
    expect(fake.wgraniaFaktur()).toHaveLength(1)
    fake.invoiceFailures.push(503)
    await przebiegFakturDoKanalu(a, ctx(new Date(t0.getTime() + 5 * MIN)))
    w = await a.channelInvoiceUpload.findFirstOrThrow({ where: { orderId: z.id } })
    expect(w).toMatchObject({ state: 'OCZEKUJE', attempts: 2 })
    await przebiegFakturDoKanalu(a, ctx(new Date(t0.getTime() + 60 * MIN)))
    expect(await a.channelInvoiceUpload.findFirstOrThrow({ where: { orderId: z.id } })).toMatchObject({ state: 'WGRANA', attempts: 3 })
    expect(fake.invoices.get(z.externalId)).toHaveLength(1)
  })

  it('przejściowe błędy do limitu prób: BLAD i alert, bez kolejnych żądań', async () => {
    await kontoAllegro()
    const z = await zamowienieZFaktura()
    await a.channelInvoiceUpload.create({
      data: { ...ACC, orderId: z.id, docId: z.docId, invoiceNumber: z.numer, reference: 'ref-a245-limit', attempts: MAX_PROB_FAKTURY - 1, nextAttemptAt: new Date(), createdAt: new Date() },
    })
    fake.invoiceFailures.push(503)
    await przebiegFakturDoKanalu(a, ctx())
    const w = await a.channelInvoiceUpload.findFirstOrThrow({ where: { orderId: z.id } })
    expect(w.state).toBe('BLAD')
    expect(w.lastError).toMatch(new RegExp(`po ${MAX_PROB_FAKTURY} próbach`))
    expect(await a.alert.count({ where: { kind: ALERT_FAKTURA_KANAL } })).toBe(1)
    const ile = fake.wgraniaFaktur().length
    await przebiegFakturDoKanalu(a, ctx(new Date(Date.now() + 120 * MIN)))
    expect(fake.wgraniaFaktur()).toHaveLength(ile)
  })

  it('PDF ponad 3 MB: błąd bez żądania zapisu do Allegro', async () => {
    await kontoAllegro()
    const z = await zamowienieZFaktura()
    const duzy = new Uint8Array(3_000_001)
    duzy.set(new TextEncoder().encode('%PDF-1.4'))
    pdfBajty = duzy
    await przebiegFakturDoKanalu(a, ctx())
    expect(fake.wgraniaFaktur()).toEqual([])
    const w = await a.channelInvoiceUpload.findFirstOrThrow({ where: { orderId: z.id } })
    expect(w.state).toBe('BLAD')
    expect(w.lastError).toMatch(/Allegro przyjmuje do 3000000 B/)
  })

  it('wiersz porzucony w trakcie wgrywania wraca do kolejki; odczyt przed zapisem nie dokłada drugiego pliku', async () => {
    await kontoAllegro()
    const z = await zamowienieZFaktura()
    // poprzedni przebieg wgrał plik i padł przed zapisaniem wyniku
    fake.invoices.set(z.externalId, [{ id: 'inv-stary', invoiceNumber: z.numer, fileName: nazwaPlikuFaktury(z.numer), size: 20, skan: 'WAITING' }])
    const t0 = new Date()
    await a.channelInvoiceUpload.create({
      data: { ...ACC, orderId: z.id, docId: z.docId, invoiceNumber: z.numer, reference: 'ref-a245-porzucony', state: 'WYSYLANIE', attempts: 1, lockedAt: new Date(t0.getTime() - 15 * MIN), nextAttemptAt: t0, createdAt: t0 },
    })
    const st = await przebiegFakturDoKanalu(a, ctx(t0))
    expect(st).toMatchObject({ porzucone: 1, wgrane: 1 })
    expect(fake.wgraniaFaktur()).toEqual([])
    expect(await a.channelInvoiceUpload.findFirstOrThrow({ where: { orderId: z.id } })).toMatchObject({ state: 'WGRANA', externalId: 'JUZ_WGRANA:inv-stary' })
  })

  it('konto w podglądzie: wiersz „wgrałbym” bez żądań; po przełączeniu na pracę wraca do kolejki i idzie', async () => {
    await kontoAllegro({}, { statusMode: 'CIEN' })
    const z = await zamowienieZFaktura()
    const st = await przebiegFakturDoKanalu(a, ctx())
    expect(st).toMatchObject({ zaplanowane: 0, cien: 1, wgrane: 0 })
    expect(fake.wgraniaFaktur()).toEqual([])
    expect(pobraniaPdf).toEqual([])
    expect(await a.channelInvoiceUpload.findFirstOrThrow({ where: { orderId: z.id } })).toMatchObject({ state: 'CIEN' })
    await kontoAllegro()
    const st2 = await przebiegFakturDoKanalu(a, ctx(new Date(Date.now() + MIN)))
    expect(st2).toMatchObject({ przywrocone: 1, wgrane: 1 })
    expect(fake.invoices.get(z.externalId)).toHaveLength(1)
  })

  it('izolacja firm: druga firma nie widzi ani nie ponawia wierszy pierwszej', async () => {
    await kontoAllegro()
    const z = await zamowienieZFaktura()
    fake.bezFaktury.add(z.externalId)
    await przebiegFakturDoKanalu(a, ctx())
    expect(await a.channelInvoiceUpload.count()).toBe(1)
    expect(await b.channelInvoiceUpload.count()).toBe(0)
    expect(await fakturyWKanaleZamowienia(b, z.id)).toEqual([])
    expect(await ponowFaktureWKanale(b, z.id)).toBe(0)
    const stB = await przebiegFakturDoKanalu(b, ctx(new Date(Date.now() + MIN)))
    expect(stB).toMatchObject({ zaplanowane: 0, wgrane: 0, porzucone: 0 })
    expect(await a.channelInvoiceUpload.findFirstOrThrow({ where: { orderId: z.id } })).toMatchObject({ state: 'BLAD' })
    // zapis z firmy B wiersza z identyfikatorem firmy A odrzuca polityka RLS
    await expect(
      b.channelInvoiceUpload.create({ data: { organizationId: ORG_A, ...ACC, orderId: z.id, docId: 'obcy', invoiceNumber: 'X', reference: 'ref-obcy', nextAttemptAt: new Date() } }),
    ).rejects.toThrow()
  })
})

describe('nazwa pliku faktury w kanale', () => {
  it('numer z polskimi literami i ukośnikami → bezpieczna nazwa ASCII', () => {
    expect(nazwaPlikuFaktury('FV 12/12/2026')).toBe('faktura-FV-12-12-2026.pdf')
    expect(nazwaPlikuFaktury('Żółć/Łódź 1')).toBe('faktura-Zolc-Lodz-1.pdf')
    expect(nazwaPlikuFaktury('///')).toBe('faktura-bez-numeru.pdf')
  })
})

describe('karta zamówienia: „Ponów wgranie” (akcja z sesją) i opis linii „Faktura w Allegro”', () => {
  /** Zamówienie z fakturą, której Allegro nie przyjęło (422): wiersz BLAD i alert. */
  async function bledneWgranie() {
    await kontoAllegro()
    const z = await zamowienieZFaktura()
    fake.bezFaktury.add(z.externalId)
    await przebiegFakturDoKanalu(a, ctx())
    expect(await a.channelInvoiceUpload.findFirstOrThrow({ where: { orderId: z.id } })).toMatchObject({ state: 'BLAD' })
    return z
  }
  const zaloguj = (db: PrismaClient, uprawnienia: string[]) => {
    sesja.db = db
    sesja.uprawnienia = new Set(uprawnienia)
    sesja.userId = 'u-biuro'
  }

  it('bez uprawnienia „zamowienia.faktury” serwer odmawia: wiersz zostaje w błędzie, bez wpisu w historii', async () => {
    const z = await bledneWgranie()
    zaloguj(a, ['zamowienia.podglad'])
    await expect(ponowWgranieFaktury(z.id)).rejects.toThrow(/brak uprawnienia zamowienia\.faktury/)
    expect(await a.channelInvoiceUpload.findFirstOrThrow({ where: { orderId: z.id } })).toMatchObject({ state: 'BLAD' })
    expect(await a.orderEvent.count({ where: { orderId: z.id, kind: ZDARZENIE_FAKTURA_KANAL_PONOWIONA } })).toBe(0)
  })

  it('przy błędzie: wiersz wraca do kolejki, alert zamknięty, wpis w historii z osobą; przebieg wgrywa jeden plik', async () => {
    const z = await bledneWgranie()
    fake.bezFaktury.delete(z.externalId)
    zaloguj(a, ['zamowienia.faktury'])
    expect(await ponowWgranieFaktury(z.id)).toEqual({ blad: null })
    expect(await a.channelInvoiceUpload.findFirstOrThrow({ where: { orderId: z.id } })).toMatchObject({ state: 'OCZEKUJE', attempts: 0, lastError: null })
    expect(await a.alert.count({ where: { kind: ALERT_FAKTURA_KANAL, closedAt: null } })).toBe(0)
    const ev = await a.orderEvent.findMany({ where: { orderId: z.id, kind: ZDARZENIE_FAKTURA_KANAL_PONOWIONA } })
    expect(ev).toHaveLength(1)
    expect(ev[0]).toMatchObject({ actorId: 'u-biuro', data: { faktury: [z.numer] } })
    // drugie kliknięcie, zanim worker zdąży: nic nie zmienia i nie dokłada wpisu
    expect(await ponowWgranieFaktury(z.id)).toEqual({ blad: expect.stringMatching(/nie ma czego ponawiać/) })
    expect(await a.orderEvent.count({ where: { orderId: z.id, kind: ZDARZENIE_FAKTURA_KANAL_PONOWIONA } })).toBe(1)
    await przebiegFakturDoKanalu(a, ctx(new Date(Date.now() + MIN)))
    expect(await a.channelInvoiceUpload.findFirstOrThrow({ where: { orderId: z.id } })).toMatchObject({ state: 'WGRANA' })
    expect(fake.invoices.get(z.externalId)).toHaveLength(1)
  })

  it('kolejny błąd po „Ponów wgranie” znowu daje alert dla biura', async () => {
    const z = await bledneWgranie()
    zaloguj(a, ['zamowienia.faktury'])
    expect(await ponowWgranieFaktury(z.id)).toEqual({ blad: null })
    await przebiegFakturDoKanalu(a, ctx(new Date(Date.now() + MIN)))
    expect(await a.channelInvoiceUpload.findFirstOrThrow({ where: { orderId: z.id } })).toMatchObject({ state: 'BLAD' })
    expect(await a.alert.count({ where: { kind: ALERT_FAKTURA_KANAL, closedAt: null } })).toBe(1)
  })

  it('faktura już wgrana: „Ponów wgranie” odmawia, nic nie wraca do kolejki i nie idzie drugi plik', async () => {
    await kontoAllegro()
    const z = await zamowienieZFaktura()
    await przebiegFakturDoKanalu(a, ctx())
    expect(fake.wgraniaFaktur()).toHaveLength(1)
    zaloguj(a, ['zamowienia.faktury'])
    expect(await ponowWgranieFaktury(z.id)).toEqual({ blad: expect.stringMatching(/nie ma czego ponawiać/) })
    expect(await a.channelInvoiceUpload.findFirstOrThrow({ where: { orderId: z.id } })).toMatchObject({ state: 'WGRANA' })
    expect(await a.orderEvent.count({ where: { orderId: z.id, kind: ZDARZENIE_FAKTURA_KANAL_PONOWIONA } })).toBe(0)
    await przebiegFakturDoKanalu(a, ctx(new Date(Date.now() + 10 * MIN)))
    expect(fake.wgraniaFaktur()).toHaveLength(1)
  })

  it('sesja innej firmy nie widzi ani nie ponawia wiersza: odmowa, wiersz pierwszej firmy bez zmian', async () => {
    const z = await bledneWgranie()
    zaloguj(b, ['zamowienia.faktury'])
    expect(await ponowWgranieFaktury(z.id)).toEqual({ blad: expect.stringMatching(/nie ma czego ponawiać/) })
    expect(await a.channelInvoiceUpload.findFirstOrThrow({ where: { orderId: z.id } })).toMatchObject({ state: 'BLAD' })
    expect(await a.alert.count({ where: { kind: ALERT_FAKTURA_KANAL, closedAt: null } })).toBe(1)
    expect(await a.orderEvent.count({ where: { orderId: z.id, kind: ZDARZENIE_FAKTURA_KANAL_PONOWIONA } })).toBe(0)
  })

  it('zły identyfikator zamówienia: odmowa bez zapytań do kolejki', async () => {
    zaloguj(a, ['zamowienia.faktury'])
    expect(await ponowWgranieFaktury('../x')).toEqual({ blad: 'Nie ma takiego zamówienia.' })
  })

  it('wpis faktury o tym numerze bez pliku w Allegro: błąd trwały „dograj plik”, nie „Wgrana”, bez żądania zapisu', async () => {
    await kontoAllegro()
    const z = await zamowienieZFaktura({ numer: 'FV 21/12/2026' })
    fake.invoices.set(z.externalId, [{ id: 'wpis-bez-pliku', invoiceNumber: 'FV 21/12/2026', fileName: null, size: 0, skan: '' }])
    const st = await przebiegFakturDoKanalu(a, ctx())
    expect(st).toMatchObject({ wgrane: 0, bledy: 1 })
    const w = await a.channelInvoiceUpload.findFirstOrThrow({ where: { orderId: z.id } })
    expect(w).toMatchObject({ state: 'BLAD', attempts: 1, externalId: null })
    expect(w.lastError).toMatch(/wpis faktury bez pliku, dograj plik ręcznie w Allegro/)
    expect(fake.wgraniaFaktur()).toHaveLength(0)
    // alert prowadzi na kartę zamówienia (ref = id zamówienia), gdzie jest „Ponów wgranie”
    expect(await a.alert.findMany({ where: { kind: ALERT_FAKTURA_KANAL, closedAt: null }, select: { ref: true } })).toEqual([{ ref: z.id }])
  })

  it('plik odrzucony w skanie, potem dobry plik wgrany ręcznie pod tym samym numerem: po „Ponów wgranie” OK bez drugiego pliku', async () => {
    await kontoAllegro()
    const z = await zamowienieZFaktura({ numer: 'FV 22/12/2026' })
    fake.invoices.set(z.externalId, [{ id: 'inv-odrzucony', invoiceNumber: 'FV 22/12/2026', fileName: nazwaPlikuFaktury('FV 22/12/2026'), size: 20, skan: 'REJECTED' }])
    await przebiegFakturDoKanalu(a, ctx())
    expect(await a.channelInvoiceUpload.findFirstOrThrow({ where: { orderId: z.id } })).toMatchObject({ state: 'BLAD', lastError: expect.stringMatching(/REJECTED/) })
    // biuro wgrywa poprawny PDF ręcznie w Allegro (ten sam numer, inna nazwa pliku) i klika „Ponów wgranie”
    fake.invoices.get(z.externalId)!.push({ id: 'reczna-dobra', invoiceNumber: 'FV 22/12/2026', fileName: 'skan-reczny.pdf', size: 30, skan: 'ACCEPTED' })
    zaloguj(a, ['zamowienia.faktury'])
    expect(await ponowWgranieFaktury(z.id)).toEqual({ blad: null })
    await przebiegFakturDoKanalu(a, ctx(new Date(Date.now() + MIN)))
    expect(await a.channelInvoiceUpload.findFirstOrThrow({ where: { orderId: z.id } })).toMatchObject({ state: 'WGRANA', externalId: 'JUZ_WGRANA:reczna-dobra', lastError: null })
    expect(fake.wgraniaFaktur()).toHaveLength(0)
    expect(fake.invoices.get(z.externalId)).toHaveLength(2)
    expect(await a.alert.count({ where: { kind: ALERT_FAKTURA_KANAL, closedAt: null } })).toBe(0)
  })

  it('same pliki odrzucone w skanie: błąd trwały, „Ponów wgranie” nie wysyła nowego pliku', async () => {
    await kontoAllegro()
    const z = await zamowienieZFaktura({ numer: 'FV 23/12/2026' })
    fake.invoices.set(z.externalId, [
      { id: 'odrz-1', invoiceNumber: 'FV 23/12/2026', fileName: nazwaPlikuFaktury('FV 23/12/2026'), size: 20, skan: 'REJECTED' },
      { id: 'odrz-2', invoiceNumber: 'FV 23/12/2026', fileName: 'drugi.pdf', size: 20, skan: 'REJECTED' },
    ])
    await przebiegFakturDoKanalu(a, ctx())
    expect(await a.channelInvoiceUpload.findFirstOrThrow({ where: { orderId: z.id } })).toMatchObject({ state: 'BLAD', attempts: 1, lastError: expect.stringMatching(/odrzuciło .*REJECTED/) })
    zaloguj(a, ['zamowienia.faktury'])
    expect(await ponowWgranieFaktury(z.id)).toEqual({ blad: null })
    await przebiegFakturDoKanalu(a, ctx(new Date(Date.now() + MIN)))
    expect(await a.channelInvoiceUpload.findFirstOrThrow({ where: { orderId: z.id } })).toMatchObject({ state: 'BLAD', attempts: 1 })
    expect(fake.wgraniaFaktur()).toHaveLength(0)
  })

  it('opis linii: wgrana z datą, błąd z powodem, czeka, podgląd', () => {
    const now = new Date('2026-12-13T12:00:00.000Z')
    expect(opisFakturyWKanale({ state: 'WGRANA', lastError: null, doneAt: new Date('2026-12-13T10:05:00.000Z') }, now)).toEqual({ ton: 'sukces', tekst: 'Wgrana dziś 11:05', dopisek: null, powod: null })
    expect(opisFakturyWKanale({ state: 'BLAD', lastError: 'HTTP 422: limit faktur', doneAt: null }, now)).toMatchObject({ ton: 'blad', powod: 'HTTP 422: limit faktur' })
    expect(opisFakturyWKanale({ state: 'BLAD', lastError: null, doneAt: null }, now).powod).toBeTruthy()
    expect(opisFakturyWKanale({ state: 'OCZEKUJE', lastError: null, doneAt: null }, now)).toMatchObject({ ton: 'info', tekst: expect.stringMatching(/^Czeka na wgranie/) })
    expect(opisFakturyWKanale({ state: 'WYSYLANIE', lastError: null, doneAt: null }, now).tekst).toMatch(/^Czeka na wgranie/)
    expect(opisFakturyWKanale({ state: 'CIEN', lastError: null, doneAt: null }, now)).toMatchObject({ ton: 'neutralny', tekst: 'Podgląd', dopisek: expect.stringMatching(/nic nie wysyła/), powod: null })
  })

  it('etykieta „Powód (Allegro)” tylko dla odpowiedzi Allegro; powody Kompletora i wFirmy jako zwykły „Powód”', () => {
    // odpowiedzi Allegro
    expect(powodZAllegro('faktura zamówienia f-1: Allegro odmówiło (HTTP 422 (ATRAPA)): zamówienie nie przyjmuje faktury')).toBe(true)
    expect(powodZAllegro('faktura zamówienia f-1: Allegro odrzuciło wgrany plik w skanowaniu antywirusowym (REJECTED)')).toBe(true)
    expect(powodZAllegro('faktura zamówienia f-1: w Allegro jest wpis faktury bez pliku, dograj plik ręcznie w Allegro')).toBe(true)
    expect(powodZAllegro('nie udało się po 8 próbach: faktura zamówienia f-1: HTTP 503')).toBe(true)
    // Kompletor i wFirma (także z kodem HTTP wFirmy w treści)
    expect(powodZAllegro('nie udało się pobrać PDF faktury: wFirma HTTP 500')).toBe(false)
    expect(powodZAllegro('nie udało się po 8 próbach: nie udało się pobrać PDF faktury: wFirma HTTP 500')).toBe(false)
    expect(powodZAllegro('nic nie wysłano: wgrywanie faktur do zamówień wyłączone na tym koncie')).toBe(false)
    expect(powodZAllegro('faktura zamówienia f-1: PDF ma 4000000 B, Allegro przyjmuje do 3000000 B; wgraj fakturę ręcznie')).toBe(false)
    expect(powodZAllegro(BLAD_WEWNETRZNY_FAKTURY)).toBe(false)
    expect(powodZAllegro(null)).toBe(false)
  })

  it('wyjątek bazy w trakcie wgrywania: na kartę idzie stałe zdanie, treść wyjątku tylko do logu serwera', async () => {
    await kontoAllegro()
    const z = await zamowienieZFaktura()
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    const spy = vi.spyOn(a.order, 'findUnique').mockRejectedValueOnce(new Error('Invalid `prisma.order.findUnique()` invocation: tajny szczegół bazy'))
    try {
      await przebiegFakturDoKanalu(a, ctx())
    } finally {
      spy.mockRestore()
    }
    const w = await a.channelInvoiceUpload.findFirstOrThrow({ where: { orderId: z.id } })
    expect(w.lastError).toBe(BLAD_WEWNETRZNY_FAKTURY)
    expect(w.lastError).not.toMatch(/prisma|tajny/)
    expect(log.mock.calls.flat().join(' ')).toMatch(/tajny szczegół bazy/)
    log.mockRestore()
  })
})
