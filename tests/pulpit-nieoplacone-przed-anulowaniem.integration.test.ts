// Pulpit i „Wymaga działania”: nieopłacone, które automat anuluje w ciągu progu z zasad rezerwacji. Dane fikcyjne,
// sesja z atrapy kontekstu panelu (bez przeglądarki), zero połączeń z zewnętrznymi usługami.
//  - blok pulpitu: najbliższe terminy (najwyżej NIEOPLACONE_NA_PULPICIE) i liczba wszystkich, tylko zamówienia firmy
//    z sesji (RLS); próg 0 = pusto (blok się nie pokazuje);
//  - licznik „Wymaga działania” w menu i lista (także akcje masowe, `warunekListy`) biorą próg z zasad firmy;
//  - „Oznacz jako opłacone” z bloku = akcja karty: wymaga uprawnienia, zamówienie innej firmy jest nieosiągalne,
//    po zapisie zamówienie znika z bloku.
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PrismaClient } from '@prisma/client'
import { permissionsOf } from '@/lib/auth/uprawnienia'
import { accounts, dashboard, NIEOPLACONE_NA_PULPICIE, przedAnulowaniemPulpitu } from '@/lib/panel/dane'
import { licznikiPanelu, warunekListy } from '@/lib/panel/zamowienia-lista'
import { savePolicy } from '@/lib/rdzen/polityka'
import { ingestOrder } from '@/lib/rdzen/zamowienia'
import { ORG_B, testDb, truncateAll } from './db'
import { order, product, seedBase } from './rdzen-fixtures'

const sesja: { db: PrismaClient | null; uprawnienia: ReadonlySet<string>; userId: string } = { db: null, uprawnienia: new Set(), userId: 'u-test' }

vi.mock('server-only', () => ({}))
vi.mock('next/headers', () => ({ cookies: async () => ({ get: () => undefined, set: () => undefined }), headers: async () => new Headers() }))
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }))
vi.mock('next/navigation', () => ({
  redirect: (url: string) => {
    throw new Error(`PRZEKIEROWANIE ${url}`)
  },
}))
vi.mock('@/lib/panel/kontekst', () => ({
  requirePermission: async (p: string) => {
    if (!sesja.uprawnienia.has(p)) throw new Error(`brak uprawnienia ${p}`)
    return { db: sesja.db, permissions: sesja.uprawnienia, user: { id: sesja.userId }, organization: { organizationId: 'org' } }
  },
}))

const { oznaczOplaconeKarta } = await import('@/app/(panel)/zamowienia/[id]/akcje-platnosc')

const a = testDb()
const b = testDb({ organizationId: ORG_B })
// biuro z domyślnym zestawem nie ma „Ręczne »Oznacz jako opłacone«” (przycisk w bloku jest wtedy wyłączony z powodem);
// właściciel nadaje je osobie w Ustawienia → Zespół
const BIURO = permissionsOf({ role: 'BIURO', permissions: [], deniedPermissions: [] })
const BIURO_WPLATY = permissionsOf({ role: 'BIURO', permissions: ['zamowienia.oznacz_oplacone'], deniedPermissions: [] })
const H = 3_600_000

beforeEach(async () => {
  await truncateAll()
  await seedBase(a)
  await seedBase(b)
  // akcje karty zapisują tylko w trybie pracy kanału
  await a.channelConfig.updateMany({ where: { channel: 'WOO', channelAccountId: 'sd' }, data: { statusMode: 'PRACA' } })
  vi.stubEnv('EKRANY_PRACA', '1')
})
afterEach(() => {
  vi.unstubAllEnvs()
})
afterAll(async () => {
  await a.$disconnect()
  await b.$disconnect()
})

let n = 0
/** Nieopłacone „Nowe” z terminem anulowania `termin` (fikcyjny numer i kwota). */
async function nieoplacone(db: PrismaClient, termin: Date, over: Parameters<typeof order>[1] = {}): Promise<string> {
  n += 1
  const p = await product(db, `PN-SKU-${n}`, 100)
  const id = (await ingestOrder(db, order([{ productId: p, qty: 1 }], { externalId: `PN-${n}`, paymentState: 'UNPAID', paymentMethod: 'przelew', totalGross: 50 + n, ...over }))).orderId!
  await db.order.update({ where: { id }, data: { reservationDeadline: termin } })
  return id
}

const form = (o: Record<string, string>): FormData => {
  const f = new FormData()
  for (const [k, v] of Object.entries(o)) f.set(k, v)
  return f
}

describe('pulpit: nieopłacone, anulują się w ciągu progu', () => {
  it('blok: najbliższe terminy z liczbą wszystkich, tylko firma z sesji; próg 0 = pusto', async () => {
    const now = new Date()
    const zaChwile = await nieoplacone(a, new Date(now.getTime() + 2 * H))
    const zaGodzine = await nieoplacone(a, new Date(now.getTime() + H))
    await nieoplacone(a, new Date(now.getTime() + 10 * 24 * H)) // za progiem
    await nieoplacone(a, new Date(now.getTime() + 2 * H), { paymentState: 'PARTIAL' }) // niedopłata: inny powód
    const obca = await nieoplacone(b, new Date(now.getTime() + 2 * H))

    const blok = await przedAnulowaniemPulpitu(a, now)
    expect(blok).toMatchObject({ dni: 1, razem: 2 })
    expect(blok.wiersze.map((w) => w.id)).toEqual([zaGodzine, zaChwile])
    expect(blok.wiersze[0]).toMatchObject({ kanal: 'WOO', channelAccountId: 'sd', sposobPlatnosci: 'przelew', waluta: 'PLN' })
    // ten sam blok w danych pulpitu
    expect((await dashboard(a, now)).przedAnulowaniem).toEqual(blok)
    // RLS: druga firma widzi tylko swoje
    expect((await przedAnulowaniemPulpitu(b, now)).wiersze.map((w) => w.id)).toEqual([obca])

    await savePolicy(a, { unpaidWarningBusinessDays: 0 }, 'test')
    expect(await przedAnulowaniemPulpitu(a, now)).toEqual({ dni: 0, wiersze: [], razem: 0 })
  })

  it('więcej niż mieści blok: wiersze do limitu, `razem` liczy wszystkie', async () => {
    const now = new Date()
    for (let i = 0; i < NIEOPLACONE_NA_PULPICIE + 2; i++) await nieoplacone(a, new Date(now.getTime() + (i + 1) * 60_000))
    const blok = await przedAnulowaniemPulpitu(a, now)
    expect(blok.wiersze).toHaveLength(NIEOPLACONE_NA_PULPICIE)
    expect(blok.razem).toBe(NIEOPLACONE_NA_PULPICIE + 2)
  })

  it('„Wymaga działania”: licznik w menu i lista biorą próg z zasad firmy', async () => {
    const now = new Date()
    const wkrotce = await nieoplacone(a, new Date(now.getTime() + 2 * H))
    await nieoplacone(a, new Date(now.getTime() + 10 * 24 * H))
    const lista = async () => (await a.order.findMany({ where: await warunekListy(a, { widok: 'wymaga' }, await accounts(a)), select: { id: true } })).map((o) => o.id)

    expect((await licznikiPanelu(a)).grupy.wymaga).toBe(1)
    expect(await lista()).toEqual([wkrotce])

    await savePolicy(a, { unpaidWarningBusinessDays: 0 }, 'test')
    expect((await licznikiPanelu(a)).grupy.wymaga).toBe(0)
    expect(await lista()).toEqual([])
  })

  it('„Oznacz jako opłacone” z bloku: akcja karty z uprawnieniem; obca firma nie ruszy zamówienia', async () => {
    const now = new Date()
    const id = await nieoplacone(a, new Date(now.getTime() + 2 * H))

    // bez uprawnienia (biuro z domyślnym zestawem): odmowa przed zapisem
    expect(BIURO.has('zamowienia.oznacz_oplacone')).toBe(false)
    sesja.db = a
    sesja.uprawnienia = BIURO
    await expect(oznaczOplaconeKarta(form({ zamowienie: id }))).rejects.toThrow(/brak uprawnienia zamowienia.oznacz_oplacone/)
    expect((await a.order.findUniqueOrThrow({ where: { id } })).paymentState).toBe('UNPAID')

    // sesja innej firmy: zamówienia nie widać (RLS), nic się nie zapisuje
    sesja.db = b
    sesja.uprawnienia = BIURO_WPLATY
    await expect(oznaczOplaconeKarta(form({ zamowienie: id }))).rejects.toThrow(/PRZEKIEROWANIE/)
    expect((await a.order.findUniqueOrThrow({ where: { id } })).paymentState).toBe('UNPAID')

    // biuro tej firmy z uprawnieniem: zapis, powrót na kartę, zamówienie znika z bloku
    sesja.db = a
    await expect(oznaczOplaconeKarta(form({ zamowienie: id }))).rejects.toThrow(new RegExp(`PRZEKIEROWANIE /zamowienia/${id}`))
    expect((await a.order.findUniqueOrThrow({ where: { id } })).paymentState).toBe('PAID')
    expect((await przedAnulowaniemPulpitu(a, now)).razem).toBe(0)
  })
})
