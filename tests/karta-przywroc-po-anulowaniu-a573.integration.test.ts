// A-573 część 1: zamówienie anulowane przez Kompletor za brak wpłaty w terminie (EXPIRED_UNPAID), a pieniądze przyszły
// później. Karta „Przywróć i oznacz jako opłacone” idzie tą samą drogą co „Oznacz jako opłacone” (`markPaid`): rdzeń
// rezerwuje towar od nowa i oddaje zamówienie do realizacji (braki → „Do wyjaśnienia”). Anulowane w kanale albo przez
// obsługę zostaje zablokowane z komunikatem, który nie odsyła do nieistniejącej akcji. Dane fikcyjne.
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { createElement as h } from 'react'
import { permissionsOf } from '@/lib/auth/uprawnienia'
import { BEZ_UPRAWNIENIA } from '@/lib/karta/pozycje'
import { daneKarty } from '@/lib/karta/dane'
import { ANULOWANE_NIE_Z_KARTY, oznaczOplacone, POWOD_POBRANIA_PRZY_PRZYWROCENIU, PRZYWROCENIE_OPIS } from '@/lib/karta/platnosci'
import { POWODY_ZMIANY_PLATNOSCI } from '@/lib/karta/pobranie'
import { getPolicy, termsFor } from '@/lib/rdzen/polityka'
import { cancelOrder, ingestOrder, runReservationExpiry } from '@/lib/rdzen/zamowienia'
import { testDb, truncateAll } from './db'
import { expectInvariants, order, product, seedBase, stockOf, T0 } from './rdzen-fixtures'

vi.mock('server-only', () => ({}))
vi.mock('next/headers', () => ({ cookies: async () => ({ get: () => undefined, set: () => undefined }), headers: async () => new Headers() }))
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }))
vi.mock('@/lib/panel/kontekst', () => ({
  requireSession: async () => {
    throw new Error('akcja nie powinna się wykonać w teście renderu')
  },
  requirePermission: async () => {
    throw new Error('akcja nie powinna się wykonać w teście renderu')
  },
}))

const { Platnosc } = await import('@/app/(panel)/zamowienia/[id]/platnosc')

const db = testDb()
afterAll(async () => {
  await db.$disconnect()
})

const ENV = { EKRANY_PRACA: '1' }
const WLASCICIEL = permissionsOf({ role: 'WLASCICIEL', permissions: [], deniedPermissions: [] })
const BIURO = permissionsOf({ role: 'BIURO', permissions: [], deniedPermissions: [] })
const w = (orderId: string, uprawnienia = WLASCICIEL) => ({ orderId, userId: 'u-a573', uprawnienia })

beforeEach(async () => {
  await truncateAll(db)
  await seedBase(db)
  await db.channelConfig.updateMany({ where: { channel: 'WOO', channelAccountId: 'sd' }, data: { statusMode: 'PRACA' } })
})

/** Nieopłacone zamówienie na 1 sztukę, anulowane automatem po terminie płatności (EXPIRED_UNPAID). */
async function anulowanePoTerminie(stan = 3): Promise<{ id: string; a: string }> {
  const a = await product(db, `A573-${Math.random().toString(36).slice(2, 7)}`, stan)
  const id = (await ingestOrder(db, order([{ productId: a, qty: 1 }], { paymentState: 'UNPAID', totalGross: 10 }), { now: T0 })).orderId!
  const po = new Date(termsFor(T0, await getPolicy(db)).reservationDeadline.getTime() + 60_000)
  await runReservationExpiry(db, { now: po })
  const o = await db.order.findUniqueOrThrow({ where: { id } })
  expect(o).toMatchObject({ status: 'ANULOWANE', cancelReason: 'EXPIRED_UNPAID', paymentState: 'UNPAID' })
  expect(await db.reservation.count({ where: { orderId: id, state: 'ACTIVE' } })).toBe(0)
  return { id, a }
}

const render = async (id: string, uprawnienia = WLASCICIEL) => renderToStaticMarkup(h(Platnosc, { d: (await daneKarty(db, id, { userId: 'u-a573', uprawnienia }, { env: ENV }))!, uprawnienia }))

describe('karta: przywrócenie anulowanego za brak wpłaty', () => {
  it('EXPIRED_UNPAID: „Przywróć i oznacz jako opłacone” → Do realizacji, opłacone, rezerwacja, zdarzenie z aktorem; drugie kliknięcie nic nie zmienia', async () => {
    const { id, a } = await anulowanePoTerminie()
    expect(await oznaczOplacone(db, w(id), ENV)).toEqual({ blad: null, zmiana: true })
    const o = await db.order.findUniqueOrThrow({ where: { id } })
    expect(o).toMatchObject({ status: 'DO_REALIZACJI', paymentState: 'PAID', cancelReason: null })
    expect(await db.reservation.count({ where: { orderId: id, state: 'ACTIVE' } })).toBe(1)
    expect((await stockOf(db, a)).reserved).toBe(1)
    const ev = await db.orderEvent.findMany({ where: { orderId: id, kind: 'OPLACONE_PO_ANULOWANIU' } })
    expect(ev).toHaveLength(1)
    expect(ev[0]!.actorId).toBe('user:u-a573')
    // drugie kliknięcie (podwójny submit): bez zmian, bez drugiej rezerwacji i zdarzenia
    expect(await oznaczOplacone(db, w(id), ENV)).toEqual({ blad: null, zmiana: false })
    expect(await db.reservation.count({ where: { orderId: id, state: 'ACTIVE' } })).toBe(1)
    expect((await stockOf(db, a)).reserved).toBe(1)
    expect(await db.orderEvent.count({ where: { orderId: id, kind: 'OPLACONE_PO_ANULOWANIU' } })).toBe(1)
    expect(await db.order.findUniqueOrThrow({ where: { id } })).toMatchObject({ status: 'DO_REALIZACJI', paymentState: 'PAID' })
    await expectInvariants(db)
  })

  it('brak towaru po anulowaniu: przywrócone do „Do wyjaśnienia” z powodem', async () => {
    const { id, a } = await anulowanePoTerminie(1)
    // jedyna sztuka poszła do innego, opłaconego zamówienia
    await ingestOrder(db, order([{ productId: a, qty: 1 }]), { now: T0 })
    expect(await oznaczOplacone(db, w(id), ENV)).toEqual({ blad: null, zmiana: true })
    const o = await db.order.findUniqueOrThrow({ where: { id } })
    expect(o).toMatchObject({ status: 'DO_WYJASNIENIA', statusBeforeClarify: 'DO_REALIZACJI', paymentState: 'PAID', cancelReason: null })
    expect(String((o.flags as Record<string, unknown>).doWyjasnienia)).toContain('opłacone po anulowaniu')
    expect(await db.orderEvent.count({ where: { orderId: id, kind: 'OPLACONE_PO_ANULOWANIU' } })).toBe(1)
    await expectInvariants(db)
  })

  it('anulowane przez obsługę (CANCELLED): odmowa z nowym komunikatem, baza bez zmian', async () => {
    const a = await product(db, 'A573-OBS', 3)
    const id = (await ingestOrder(db, order([{ productId: a, qty: 1 }], { paymentState: 'UNPAID', totalGross: 10 }), { now: T0 })).orderId!
    await cancelOrder(db, id, { actorId: 'user:u-a573', now: T0 })
    const przed = await db.order.findUniqueOrThrow({ where: { id } })
    expect(przed).toMatchObject({ status: 'ANULOWANE', cancelReason: 'CANCELLED' })
    const zdarzen = await db.orderEvent.count({ where: { orderId: id } })
    const r = await oznaczOplacone(db, w(id), ENV)
    expect(r).toEqual({ blad: ANULOWANE_NIE_Z_KARTY, zmiana: false })
    expect(r.blad).not.toContain('najpierw je przywróć')
    const po = await db.order.findUniqueOrThrow({ where: { id } })
    expect(po).toMatchObject({ status: 'ANULOWANE', cancelReason: 'CANCELLED', paymentState: 'UNPAID' })
    expect(po.updatedAt).toEqual(przed.updatedAt)
    expect(await db.orderEvent.count({ where: { orderId: id } })).toBe(zdarzen)
    expect(await db.reservation.count({ where: { orderId: id, state: 'ACTIVE' } })).toBe(0)
    // karta: bez przycisku przywrócenia
    const s = await render(id)
    expect(s).not.toContain('Przywróć i oznacz jako opłacone')
    expect(s).not.toContain('>Oznacz jako opłacone<')
  })

  it('bez uprawnienia „Ręczne «Oznacz jako opłacone»”: odmowa, baza bez zmian; przycisk widoczny, nieaktywny z powodem', async () => {
    const { id } = await anulowanePoTerminie()
    expect(BIURO.has('zamowienia.oznacz_oplacone')).toBe(false)
    expect(await oznaczOplacone(db, w(id, BIURO), ENV)).toEqual({ blad: BEZ_UPRAWNIENIA, zmiana: false })
    expect(await db.order.findUniqueOrThrow({ where: { id } })).toMatchObject({ status: 'ANULOWANE', cancelReason: 'EXPIRED_UNPAID', paymentState: 'UNPAID' })
    const s = await render(id, BIURO)
    expect(s).toContain('Przywróć i oznacz jako opłacone')
    expect(s).toContain('aria-describedby="plat-powod"')
    expect(s).toContain('Nie masz uprawnienia „Ręczne «Oznacz jako opłacone»”')
  })

  it('karta właściciela: przycisk „Przywróć i oznacz jako opłacone” w formularzu akcji i zdanie, co się stanie', async () => {
    const { id } = await anulowanePoTerminie()
    const s = await render(id)
    expect(s).toContain('Przywróć i oznacz jako opłacone')
    expect(s).toContain(PRZYWROCENIE_OPIS.slice(0, 40))
    expect(s).not.toContain('>Oznacz jako opłacone<')
    // obok aktywnego przywrócenia powód „Zmień na pobranie” nie mówi, że płatności nie da się zmienić
    expect(s).not.toContain(POWODY_ZMIANY_PLATNOSCI.anulowane)
    expect(s).toContain(POWOD_POBRANIA_PRZY_PRZYWROCENIU)
    // po przywróceniu: zwykła karta opłaconego, bez przycisku i bez zdania
    await oznaczOplacone(db, w(id), ENV)
    const po = await render(id)
    expect(po).not.toContain('Przywróć i oznacz jako opłacone')
    expect(po).not.toContain(PRZYWROCENIE_OPIS.slice(0, 40))
  })
})
