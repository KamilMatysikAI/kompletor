// Etykieta dodatkowej przesyłki (dosyłki) z karty zamówienia: blok „Przesyłki” ma przy każdej przesyłce z etykietą
// „Drukuj etykietę” i „Pobierz etykietę” (po id przesyłki), druk tworzy zlecenie z plikiem tej przesyłki (nie
// głównej) i opisem „Etykieta dodatkowej przesyłki…”, zamówienie Odebrane nie blokuje. Klient firmy (RLS), dane
// fikcyjne, zero połączeń z przewoźnikami (przesyłki i pliki wprost w bazie).
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { PDFDocument } from 'pdf-lib'
import type { PrismaClient, ShipmentState } from '@prisma/client'
import { permissionsOf } from '@/lib/auth/uprawnienia'
import { zapiszStan } from '@/lib/druk/zlecenia'
import { zaszyfrujEtykiete } from '@/lib/klienci/etykieta'
import type { PanelContext } from '@/lib/panel/kontekst'
import { ingestOrder } from '@/lib/rdzen/zamowienia'
import { wykonajPrzesylkiOdRazu } from '@/lib/wysylka/masowo'
import { POWOD_BEZ_ETYKIETY_DODATKOWEJ } from '@/lib/wysylka/masowo-progi'
import { ORG_A, ORG_B, testDb, testSystemDb, truncateAll } from './db'
import { drukarka, stanowiskoZTokenem } from './druk-pomocnicze'
import { DPD_FID, DPD_DEMO, NADAWCA_TESTOWY } from './dpd-atrapa'
import { order, product, seedBase, T0 } from './rdzen-fixtures'

vi.mock('server-only', () => ({}))
vi.mock('next/headers', () => ({ cookies: async () => ({ get: () => undefined, set: () => undefined }), headers: async () => new Headers() }))
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }))
// sesja akcji: domyślnie brak (render nie woła akcji); test akcji ustawia osobę z jej uprawnieniami
const sesja = vi.hoisted(() => ({ ctx: null as null | { db: unknown; permissions: ReadonlySet<string>; user: { id: string } } }))
vi.mock('@/lib/panel/kontekst', () => ({
  requireSession: async () => {
    throw new Error('akcja nie powinna się wykonać w teście renderu')
  },
  requirePermission: async (p: string) => {
    if (!sesja.ctx) throw new Error('akcja nie powinna się wykonać w teście renderu')
    if (!sesja.ctx.permissions.has(p)) throw new Error(`brak uprawnienia ${p}`)
    return sesja.ctx
  },
}))

const { BlokDrogiPaczek } = await import('@/app/(panel)/zamowienia/[id]/droga-paczki')
const { pobierzEtykieteAkcja } = await import('@/app/(panel)/zamowienia/[id]/akcje-przesylka')
const { POWOD_DOSYLKI_DO_POBRANIA } = await import('@/app/(panel)/zamowienia/[id]/etykieta-przesylki')
const { pobierzEtykiete } = await import('@/lib/wysylka/nadanie')

const a = testDb()
const b = testDb({ organizationId: ORG_B })
const sys = testSystemDb()
afterAll(async () => {
  await a.$disconnect()
  await b.$disconnect()
})

const KLUCZE = `1:${'4'.repeat(64)}`
const ENV = { CUSTOMER_DATA_KEYS: KLUCZE }
const DPD_ZAPIS = 'dpd.services.zapis.v1'

beforeEach(async () => {
  vi.stubEnv('CUSTOMER_DATA_KEYS', KLUCZE)
  await truncateAll()
  await seedBase(a)
  await seedBase(b)
  await sys.organization.update({ where: { id: ORG_A }, data: { settings: { nadawca: NADAWCA_TESTOWY } } })
})
afterEach(() => {
  vi.unstubAllEnvs()
  sesja.ctx = null
})

/** DPD bezpośrednio z zapisem; `nadawanie` = wyłącznik konta (bez sieci: przesyłki powstają wprost w bazie). */
async function dpd(db: PrismaClient = a, nadawanie = true): Promise<void> {
  await db.carrierRule.updateMany({ where: { carrier: 'DPD' }, data: { shippingModule: 'DPD_BEZPOSREDNIO', adapterKey: DPD_ZAPIS, config: { baseUrl: DPD_DEMO, payerFid: DPD_FID, zapisWlaczony: nadawanie } } })
}

let seq = 0
async function zamowienie(db: PrismaClient = a): Promise<string> {
  const pid = await product(db, `HERB-${++seq}-${Math.random().toString(36).slice(2, 6)}`, 50)
  const id = (await ingestOrder(db, order([{ productId: pid, qty: 1, unitPriceGross: 30 }], { deliveryMethod: 'Kurier DPD', paymentState: 'PAID', paymentMethod: 'Przelew' }), { now: T0 })).orderId!
  // dosyłka po reklamacji: zamówienie dawno odebrane
  await db.order.update({ where: { id }, data: { status: 'ODEBRANE' } })
  return id
}

async function pdf(tytul: string): Promise<Buffer> {
  const d = await PDFDocument.create()
  d.setTitle(tytul)
  d.addPage([283, 425])
  return Buffer.from(await d.save())
}

/** Przesyłka wprost w bazie; `extraNo` > 0 = dodatkowa (dosyłka); etykieta zaszyfrowana jak przy nadaniu. */
async function przesylka(orderId: string, o: { org?: string; extraNo?: number; state?: ShipmentState; etykieta?: boolean } = {}): Promise<{ id: string; numer: string }> {
  const org = o.org ?? ORG_A
  const numer = `0000${String(++seq).padStart(10, '0')}U`
  const extraNo = o.extraNo ?? 0
  const s = await sys.shipment.create({
    data: {
      organizationId: org,
      orderId,
      packageNo: 1,
      extraNo,
      ...(extraNo > 0 ? { extraKind: 'DOSYLKA', extraReason: 'reklamacja: brak jednego produktu' } : {}),
      reference: `ref-dosylka-${seq}-${Math.random().toString(36).slice(2, 8)}`,
      adapterKey: DPD_ZAPIS,
      carrier: 'DPD',
      state: o.state ?? 'UTWORZONA',
      trackingNumber: numer,
      externalRef: numer,
      createdAt: T0,
    },
  })
  if (o.etykieta !== false) {
    const plik = await pdf(`etykieta ${numer}`)
    await sys.shipment.update({ where: { id: s.id }, data: { ...zaszyfrujEtykiete(ENV, org, s.id, plik), labelFormat: 'PDF', labelFetchedAt: T0 } })
  }
  return { id: s.id, numer }
}

async function stanowisko(): Promise<string> {
  const s = await stanowiskoZTokenem(a)
  await zapiszStan(a, s.id, { drukarki: [drukarka('TERMICZNA_1'), drukarka('A4')], wersjaAgenta: '0.2.0' }, new Date())
  return s.id
}

const WLASCICIEL = permissionsOf({ role: 'WLASCICIEL', permissions: [], deniedPermissions: [] })
const MAGAZYN = permissionsOf({ role: 'MAGAZYN', permissions: [], deniedPermissions: [] })
const ctx = (permissions: ReadonlySet<string> = WLASCICIEL) => ({ db: a, permissions, user: { id: 'u-test' } }) as unknown as PanelContext
const blok = async (id: string, c: PanelContext = ctx()) => renderToStaticMarkup((await BlokDrogiPaczek({ ctx: c, orderId: id }))!)
const plikEtykiety = (id: string) => `/api/przesylki/etykiety?z=${id}`

describe('etykieta dodatkowej przesyłki z karty zamówienia', () => {
  it('blok „Przesyłki”: druk i pobranie przy głównej i przy dosyłce (zamówienie Odebrane), także dla roli Magazyn', async () => {
    await dpd()
    const oid = await zamowienie()
    const glowna = await przesylka(oid)
    const dos = await przesylka(oid, { extraNo: 1 })
    for (const c of [ctx(), ctx(MAGAZYN)]) {
      const s = await blok(oid, c)
      expect(s).toContain('Dosyłka nr 1 (dodatkowa przesyłka)')
      expect(s.match(/Drukuj etykietę/g)?.length).toBe(2)
      expect(s).toContain(plikEtykiety(glowna.id))
      expect(s).toContain(plikEtykiety(dos.id))
      // przycisk druku wysyła id tej przesyłki (ta sama akcja co wiersz listy Przesyłki)
      expect(s).toContain(`name="zaznaczone" value="${dos.id}"`)
    }
  })

  it('bez dostępu do stanowiska pakowania: bez przycisków etykiety; bez etykiety: nieaktywny druk z powodem, bez pobrania', async () => {
    await dpd()
    const oid = await zamowienie()
    await przesylka(oid)
    const dos = await przesylka(oid, { extraNo: 1, etykieta: false })
    const podglad = await blok(oid, ctx(new Set(['panel.podglad'])))
    expect(podglad).not.toContain('Drukuj etykietę')
    expect(podglad).not.toContain('/api/przesylki/etykiety')
    const s = await blok(oid)
    // jedynym brakiem jest etykieta: aktywne pobranie od przewoźnika zamiast odsyłania do panelu przewoźnika
    expect(s).toContain('Pobierz etykietę od przewoźnika')
    expect(s).toContain(POWOD_DOSYLKI_DO_POBRANIA)
    expect(s).not.toContain('panelu przewoźnika')
    expect(s).toContain(`ety-powod-${dos.id}`)
    expect(s).not.toContain(plikEtykiety(dos.id))
    // jeden formularz druku (główna przesyłka); zdanie powodu przy dosyłce też zawiera nazwę przycisku, więc liczymy formularze
    expect(s.match(/name="zaznaczone"/g)?.length).toBe(1)
    // lista Przesyłki (bez przycisku pobrania) odsyła do tego przycisku na karcie
    expect(POWOD_BEZ_ETYKIETY_DODATKOWEJ).toMatch(/Pobierz etykietę od przewoźnika/)
  })

  it('dosyłka bez etykiety: pobranie od przewoźnika (atrapa) daje „Drukuj etykietę” i „Pobierz etykietę” przy dosyłce', async () => {
    await dpd()
    const oid = await zamowienie()
    await przesylka(oid)
    const dos = await przesylka(oid, { extraNo: 1, etykieta: false })
    const plik = await pdf('etykieta dosyłki z atrapy')
    const wolania: string[] = []
    const adapter = { getLabel: async (ref: string) => (wolania.push(ref), { base64: plik.toString('base64'), contentType: 'application/pdf' }) } as unknown as NonNullable<Parameters<typeof pobierzEtykiete>[2]>['adapter']
    expect(await pobierzEtykiete(a, dos.id, { adapter, env: ENV, actorId: 'user:u-magazyn' })).toEqual({ blad: null })
    expect(wolania).toEqual([dos.numer])
    const s = await blok(oid, ctx(MAGAZYN))
    expect(s).not.toContain('Pobierz etykietę od przewoźnika')
    expect(s).toContain(plikEtykiety(dos.id))
    expect(s.match(/Drukuj etykietę/g)?.length).toBe(2)
    expect(s).toContain(`name="zaznaczone" value="${dos.id}"`)
  })

  it('akcja pobrania etykiety: bez stanowiska pakowania odmowa, przesyłka innego zamówienia albo innej firmy: nie ma takiej przesyłki', async () => {
    await dpd()
    await dpd(b)
    const oid = await zamowienie()
    await przesylka(oid)
    const dos = await przesylka(oid, { extraNo: 1, etykieta: false })
    const oid2 = await zamowienie()
    const oidB = await zamowienie(b)
    const obca = await przesylka(oidB, { org: ORG_B, extraNo: 1, etykieta: false })
    sesja.ctx = { db: a, permissions: new Set(['panel.podglad']), user: { id: 'u-podglad' } }
    await expect(pobierzEtykieteAkcja(oid, dos.id)).rejects.toThrow(/brak uprawnienia pakowanie.stanowisko/)
    sesja.ctx = { db: a, permissions: MAGAZYN, user: { id: 'u-magazyn' } }
    expect(await pobierzEtykieteAkcja(oid2, dos.id)).toEqual({ blad: 'Nie ma takiej przesyłki.', info: null })
    expect(await pobierzEtykieteAkcja(oidB, obca.id)).toEqual({ blad: 'Nie ma takiej przesyłki.', info: null })
    expect(await pobierzEtykieteAkcja(oid, 'zle id!')).toEqual({ blad: 'Nie ma takiej przesyłki.', info: null })
    // żadna odmowa nie zapisała etykiety ani błędu etykiety
    expect(await sys.shipment.findMany({ where: { id: { in: [dos.id, obca.id] } }, select: { labelFetchedAt: true, labelError: true } })).toEqual([
      { labelFetchedAt: null, labelError: null },
      { labelFetchedAt: null, labelError: null },
    ])
  })

  it('konto z wyłączonym nadawaniem: druk nieaktywny z powodem; anulowana dosyłka bez przycisków', async () => {
    await dpd(a, false)
    const oid = await zamowienie()
    await przesylka(oid)
    const s = await blok(oid)
    expect(s).toMatch(/Nadawanie z Kompletora jest wyłączone na koncie/)
    expect(s).not.toContain('/api/przesylki/etykiety')
    await dpd()
    const oid2 = await zamowienie()
    await przesylka(oid2)
    const anul = await przesylka(oid2, { extraNo: 1, state: 'ANULOWANA' })
    const s2 = await blok(oid2)
    expect(s2).toContain('(anulowana)')
    expect(s2).not.toContain(plikEtykiety(anul.id))
    expect(s2).not.toContain(`ety-powod-${anul.id}`)
  })

  it('druk dosyłki tworzy zlecenie z plikiem dosyłki (nie głównej) i opisem dodatkowej przesyłki; zamówienie Odebrane nie blokuje', async () => {
    await dpd()
    const st = await stanowisko()
    const oid = await zamowienie()
    const glowna = await przesylka(oid)
    const dos = await przesylka(oid, { extraNo: 1 })
    const osoba = { id: 'u-magazyn', uprawnienia: MAGAZYN }
    const w = await wykonajPrzesylkiOdRazu(a, 'PRZESYLKI_DRUK', { stanowisko: st, klucz: 'klik-dosylka-0001' }, [dos.id], osoba)
    expect(w).toMatchObject({ ok: 1, bledy: 0 })
    const job = await a.printJob.findFirstOrThrow({ include: { files: true } })
    expect(job.orderIds).toEqual([oid])
    expect(job.summary).toBe(`Etykieta dodatkowej przesyłki: Dosyłka nr 1, DPD ${dos.numer}`)
    expect(job.summary).not.toContain(glowna.numer)
    const tytuly = await Promise.all(job.files.filter((f) => f.format === 'pdf').map(async (f) => (await PDFDocument.load(f.data)).getTitle()))
    expect(tytuly).toEqual([`etykieta ${dos.numer}`])
    // główna z tej samej akcji: opis bez „dodatkowej”
    await wykonajPrzesylkiOdRazu(a, 'PRZESYLKI_DRUK', { stanowisko: st, klucz: 'klik-glowna-00001' }, [glowna.id], osoba)
    const glownaJob = await a.printJob.findFirstOrThrow({ where: { id: { not: job.id } } })
    expect(glownaJob.summary).toBe(`Etykieta DPD ${glowna.numer}`)
  })

  it('dosyłka bez etykiety: powód, bez zlecenia; przesyłka innej firmy (RLS): nie ma takiej przesyłki, bez zlecenia', async () => {
    await dpd()
    await dpd(b)
    const st = await stanowisko()
    const oid = await zamowienie()
    await przesylka(oid)
    const bez = await przesylka(oid, { extraNo: 1, etykieta: false })
    const oidB = await zamowienie(b)
    const obca = await przesylka(oidB, { org: ORG_B, extraNo: 1 })
    const osoba = { id: 'u-magazyn', uprawnienia: MAGAZYN }
    const w = await wykonajPrzesylkiOdRazu(a, 'PRZESYLKI_DRUK', { stanowisko: st, klucz: 'klik-bez-etykiety1' }, [bez.id, obca.id], osoba)
    expect(w.pozycje[0]).toMatchObject({ ok: false, komunikat: expect.stringMatching(/Etykieta nie została jeszcze pobrana/) })
    expect(w.pozycje[1]).toMatchObject({ ok: false, komunikat: 'Nie ma takiej przesyłki.' })
    expect(await a.printJob.count()).toBe(0)
    expect(await sys.printJob.count()).toBe(0)
  })
})
