// GET /api/panel/menu — menu boczne z licznikami dla karty otwartej od dawna (odświeżanie bez przeładowania).
// Sprawdza: odpowiedź = to samo menu co layout (`menuPanelu`, wspólna funkcja) dla firmy i uprawnień z sesji; liczniki
// świeże przy każdym zapytaniu (zmiana statusu widać od razu, bez pamięci podręcznej); izolacja firm (zamówienia firmy B
// nie wchodzą do menu firmy A, `firma` w odpowiedzi = firma z sesji); bramki: 401 bez sesji, 403 przy haśle startowym,
// 404 bez `panel.podglad`; menu wg roli (Magazyn bez „Ustaw statusy”); nagłówek `no-store`. Bez kanałów i danych klientów.
// odpytywanie trasy nie przedłuża sesji, a po 12 h bezczynności trasa daje 401 (prawdziwa sesja
// z bazy przez `resolveSession`); awaria liczników = 503 bez menu zamiast okrojonego menu z kodem 200.
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { MemberRole, OrderStatus } from '@prisma/client'
import { permissionsOf } from '@/lib/auth/uprawnienia'
import { createUserWithHash, grantMembership, IDLE_MS, resolveSession, startSession, TOUCH_EVERY_MS, type SessionContext } from '@/lib/auth/sesje'
import type { PozycjaMenu, SekcjaMenu } from '@/lib/panel/nawigacja'
import { ingestOrder } from '@/lib/rdzen/zamowienia'
import { ORG_A, ORG_B, testDb, testSystemDb, truncateAll } from './db'
import { testAppDbUrl, testDbUrl } from './global-setup'
import { order, product, seedBase, T0 } from './rdzen-fixtures'

vi.mock('server-only', () => ({}))
// `token`: prawdziwa sesja z bazy; bez niego sesja podstawiona (`zaloguj`). `wywolania`: którym wariantem trasa
// pytała o sesję (zwykłym, który przedłuża, czy bez dotyku).
const sesja: { s: SessionContext | null; token: string | null; teraz: Date; wywolania: string[] } = { s: null, token: null, teraz: new Date(), wywolania: [] }
vi.mock('@/lib/panel/kontekst', async (orig) => ({
  ...(await orig<typeof import('@/lib/panel/kontekst')>()),
  currentSession: async () => {
    sesja.wywolania.push('zwykla')
    return sesja.token ? resolveSession(testSystemDb(), sesja.token, { now: sesja.teraz }) : sesja.s
  },
  currentSessionBezDotyku: async () => {
    sesja.wywolania.push('bez-dotyku')
    return sesja.token ? resolveSession(testSystemDb(), sesja.token, { now: sesja.teraz, touch: false }) : sesja.s
  },
}))
// awaria liczników na żądanie testu (np. przekroczony czas zapytania)
const awaria = { liczniki: false }
vi.mock('@/lib/panel/zamowienia-lista', async (orig) => {
  const m = await orig<typeof import('@/lib/panel/zamowienia-lista')>()
  return {
    ...m,
    licznikiPanelu: (async (...args: Parameters<typeof m.licznikiPanelu>) => {
      if (awaria.liczniki) throw new Error('canceling statement due to statement timeout')
      return m.licznikiPanelu(...args)
    }) as typeof m.licznikiPanelu,
  }
})
function zaloguj(o: { org?: string; role?: MemberRole; denied?: string[]; haslo?: boolean } = {}): void {
  const organizationId = o.org ?? ORG_A
  const organization = { organizationId, slug: organizationId, name: organizationId, role: o.role ?? 'WLASCICIEL', permissions: [], deniedPermissions: o.denied ?? [] }
  sesja.s = { sessionId: 's', user: { id: 'u', email: 'u@firma.test', name: 'U' }, organization, memberships: [organization], permissions: permissionsOf(organization), mustChangePassword: o.haslo ?? false }
}
process.env.DATABASE_URL = testDbUrl()
process.env.APP_DATABASE_URL = testAppDbUrl()

const trasa = await import('@/app/api/panel/menu/route')
const { menuPanelu } = await import('@/lib/panel/menu-panelu')

testSystemDb()
const a = testDb()
const b = testDb({ organizationId: ORG_B })

beforeEach(async () => {
  sesja.s = null
  sesja.token = null
  sesja.wywolania = []
  awaria.liczniki = false
  await truncateAll()
  for (const db of [a, b]) await seedBase(db)
})
afterAll(async () => {
  await a.$disconnect()
  await b.$disconnect()
})

let nr = 0
async function zam(db: typeof a, status: OrderStatus): Promise<string> {
  const p = await product(db, `M18-${++nr}`, 5)
  const r = await ingestOrder(db, order([{ productId: p, qty: 1 }]), { now: T0 })
  await db.order.update({ where: { id: r.orderId! }, data: { status } })
  return r.orderId!
}

const plaskie = (x: PozycjaMenu): PozycjaMenu[] => [x, ...x.dzieci.flatMap(plaskie)]
const pozycje = (m: SekcjaMenu[]) => m.flatMap((s) => s.pozycje.flatMap(plaskie))
/** Liczniki pozycji-statusów menu (href → licznik): to, co widać przy „Zamówieniach”. */
const liczniki = (m: SekcjaMenu[]) => Object.fromEntries(pozycje(m).filter((p) => p.widok && p.licznik !== undefined).map((p) => [p.href, p.licznik ?? 0]))

async function pobierz(): Promise<{ status: number; cache: string | null; j: { firma?: string; menu?: SekcjaMenu[]; error?: string } }> {
  const r = await trasa.GET()
  return { status: r.status, cache: r.headers.get('cache-control'), j: (await r.json()) as never }
}

describe('GET /api/panel/menu', () => {
  it('menu firmy z sesji = menu layoutu; zmiana statusu widać w następnym zapytaniu; firma B nie wchodzi do liczników A', async () => {
    const z1 = await zam(a, 'NOWE')
    await zam(a, 'NOWE')
    await zam(a, 'DO_WYSLANIA')
    for (let i = 0; i < 5; i++) await zam(b, 'NOWE')
    zaloguj()
    const r1 = await pobierz()
    expect(r1.status).toBe(200)
    expect(r1.cache).toContain('no-store')
    expect(r1.j.firma).toBe(ORG_A)
    const permA = sesja.s!.permissions
    expect(r1.j.menu).toEqual(await menuPanelu({ db: a, permissions: permA }))
    const l1 = liczniki(r1.j.menu!)
    expect(Object.keys(l1).length).toBeGreaterThan(0)
    // suma liczników statusów A nie może zawierać 5 zamówień firmy B (A ma 3 zamówienia)
    expect(Math.max(...Object.values(l1))).toBeLessThanOrEqual(3)
    expect(r1.j.menu).not.toEqual(await menuPanelu({ db: b, permissions: permA }))

    // zmiana statusu (inna karta, stanowisko, worker): następne zapytanie ma nowe liczniki
    await a.order.update({ where: { id: z1 }, data: { status: 'DO_WYSLANIA' } })
    const r2 = await pobierz()
    expect(r2.j.menu).toEqual(await menuPanelu({ db: a, permissions: permA }))
    expect(liczniki(r2.j.menu!)).not.toEqual(l1)
  })

  it('firma B z sesji widzi swoje liczniki i swoją firmę w odpowiedzi', async () => {
    await zam(a, 'NOWE')
    for (let i = 0; i < 4; i++) await zam(b, 'NOWE')
    zaloguj({ org: ORG_B })
    const r = await pobierz()
    expect(r.status).toBe(200)
    expect(r.j.firma).toBe(ORG_B)
    expect(r.j.menu).toEqual(await menuPanelu({ db: b, permissions: sesja.s!.permissions }))
    expect(Math.max(...Object.values(liczniki(r.j.menu!)))).toBe(4)
  })

  it('menu wg uprawnień osoby: Magazyn bez „Ustaw statusy” (uprawnienie `ustawienia`), właściciel z nim', async () => {
    zaloguj()
    const wl = pozycje((await pobierz()).j.menu!).map((p) => p.href)
    expect(wl).toContain('/ustawienia/statusy')
    zaloguj({ role: 'MAGAZYN' })
    expect(sesja.s!.permissions.has('ustawienia')).toBe(false)
    const r = await pobierz()
    expect(r.status).toBe(200)
    expect(r.j.menu).toEqual(await menuPanelu({ db: a, permissions: sesja.s!.permissions }))
    const mg = pozycje(r.j.menu!).map((p) => p.href)
    expect(mg).not.toContain('/ustawienia/statusy')
    expect(mg.length).toBeLessThan(wl.length)
  })

  it('bramki: bez sesji 401, hasło startowe 403, bez podglądu panelu 404 — zawsze bez menu i z no-store', async () => {
    await zam(a, 'NOWE')
    const bez = await pobierz()
    expect(bez.status).toBe(401)
    expect(bez.j.menu).toBeUndefined()
    expect(bez.cache).toContain('no-store')
    zaloguj({ haslo: true })
    const haslo = await pobierz()
    expect(haslo.status).toBe(403)
    expect(haslo.j.menu).toBeUndefined()
    zaloguj({ role: 'MAGAZYN', denied: ['panel.podglad'] })
    const bezPodgladu = await pobierz()
    expect(bezPodgladu.status).toBe(404)
    expect(bezPodgladu.j.menu).toBeUndefined()
    expect(bezPodgladu.cache).toContain('no-store')
  })
})

describe('GET /api/panel/menu: sesja i awaria liczników', () => {
  const T = new Date('2026-11-25T08:00:00Z')
  const po = (ms: number) => new Date(T.getTime() + ms)
  const sys = testSystemDb()
  const EMAIL = 'menu-a418@firma-a.test'

  async function nowaSesja(userId: string, now: Date): Promise<string> {
    const { token } = await startSession(sys, { userId, organizationId: ORG_A, now })
    sesja.token = token
    return (await sys.session.findFirstOrThrow({ where: { userId }, orderBy: { createdAt: 'desc' } })).id
  }
  async function prawdziwaSesja(): Promise<{ id: string; userId: string }> {
    const u = await createUserWithHash(sys, { email: EMAIL, name: 'Menu A418', passwordHash: 'nieuzywany' })
    await grantMembership(sys, { email: EMAIL, organizationId: ORG_A, role: 'MAGAZYN' })
    return { id: await nowaSesja(u.id, T), userId: u.id }
  }
  const ostatnio = async (id: string) => (await sys.session.findUniqueOrThrow({ where: { id } })).lastSeenAt.getTime()
  const wFirmie = async (userId: string) => (await sys.membership.findFirstOrThrow({ where: { userId, organizationId: ORG_A } })).lastSeenAt?.getTime() ?? null

  it('odpytywanie przez 11 h nie przesuwa lastSeenAt sesji ani aktywności w firmie; po 12 h od ostatniej aktywności 401', async () => {
    await zam(a, 'NOWE')
    const { id, userId } = await prawdziwaSesja()
    const czlonek = await wFirmie(userId)
    for (const m of [6, 30, 90, 4 * 60, 8 * 60, 11 * 60, 11 * 60 + 59]) {
      sesja.teraz = po(m * 60_000)
      const r = await pobierz()
      expect(r.status).toBe(200)
      expect(r.j.firma).toBe(ORG_A)
    }
    expect(await ostatnio(id)).toBe(T.getTime())
    expect(await wFirmie(userId)).toBe(czlonek)
    expect(sesja.wywolania.length).toBeGreaterThan(0)
    expect(sesja.wywolania.every((w) => w === 'bez-dotyku')).toBe(true)
    sesja.teraz = po(IDLE_MS + 60_000)
    const r = await pobierz()
    expect(r.status).toBe(401)
    expect(r.j.menu).toBeUndefined()
    expect(r.cache).toContain('no-store')
    // wygasła sesja skasowana jak przy zwykłym sprawdzeniu
    expect(await sys.session.findUnique({ where: { id } })).toBeNull()
  })

  it('zwykłe żądanie (osoba) dalej przedłuża sesję; tryb bez dotyku dotyczy tylko trasy odpytywanej', async () => {
    const { id } = await prawdziwaSesja()
    expect(await resolveSession(sys, sesja.token, { now: po(TOUCH_EVERY_MS + 1_000) })).not.toBeNull()
    expect(await ostatnio(id)).toBe(po(TOUCH_EVERY_MS + 1_000).getTime())
  })

  it('kontrole bez zmian w trybie bez dotyku: hasło startowe, brak firmy, konto wyłączone, limit 7 dni', async () => {
    const { id, userId } = await prawdziwaSesja()
    sesja.teraz = po(60_000)
    await sys.user.update({ where: { id: userId }, data: { mustChangePassword: true } })
    expect((await pobierz()).status).toBe(403)
    await sys.user.update({ where: { id: userId }, data: { mustChangePassword: false } })
    // bez żadnej aktywnej firmy: koniec sesji
    await sys.membership.updateMany({ where: { userId }, data: { active: false } })
    expect((await pobierz()).status).toBe(401)
    expect(await sys.session.findUnique({ where: { id } })).toBeNull()
    // konto wyłączone
    await sys.membership.updateMany({ where: { userId }, data: { active: true } })
    await nowaSesja(userId, sesja.teraz)
    await sys.user.update({ where: { id: userId }, data: { active: false } })
    expect((await pobierz()).status).toBe(401)
    // limit bezwzględny 7 dni (osoba aktywna przed chwilą, ale sesja stara)
    await sys.user.update({ where: { id: userId }, data: { active: true } })
    const s3 = await nowaSesja(userId, T)
    await sys.session.update({ where: { id: s3 }, data: { lastSeenAt: po(7 * 24 * 3600_000) } })
    sesja.teraz = po(7 * 24 * 3600_000 + 1_000)
    expect((await pobierz()).status).toBe(401)
  })

  it('firma sesji odebrana, osoba ma inną: sesja przechodzi na nią bez przesunięcia lastSeenAt', async () => {
    const { id, userId } = await prawdziwaSesja()
    await grantMembership(sys, { email: EMAIL, organizationId: ORG_B, role: 'MAGAZYN' })
    await sys.membership.updateMany({ where: { userId, organizationId: ORG_A }, data: { active: false } })
    sesja.teraz = po(30 * 60_000)
    const r = await pobierz()
    expect(r.status).toBe(200)
    expect(r.j.firma).toBe(ORG_B)
    const row = await sys.session.findUniqueOrThrow({ where: { id } })
    expect(row.organizationId).toBe(ORG_B)
    expect(row.lastSeenAt.getTime()).toBe(T.getTime())
  })

  it('awaria liczników = 503 bez menu (karta zostaje na ostatnim stanie); layout dalej dostaje okrojone menu', async () => {
    await zam(a, 'NOWE')
    zaloguj()
    awaria.liczniki = true
    const r = await pobierz()
    expect(r.status).toBe(503)
    expect(r.j.menu).toBeUndefined()
    expect(r.cache).toContain('no-store')
    // layout: menu bez statusów zamiast błędu panelu
    expect((await menuPanelu({ db: a, permissions: sesja.s!.permissions })).length).toBeGreaterThan(0)
    awaria.liczniki = false
    expect((await pobierz()).status).toBe(200)
  })
})
