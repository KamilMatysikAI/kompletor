// Dobowe sprzątanie kont instalacji. Atrapa klienta systemowego, bez bazy.
import { describe, expect, it, vi } from 'vitest'
import { poraSprzatania, SPRZATANIE_KONT_CO_MS, sprzatajKonta } from './sprzatanie-kont'

function atrapa(o: { sesjeBlad?: boolean } = {}) {
  const session = { deleteMany: vi.fn(async () => (o.sesjeBlad ? Promise.reject(new Error('baza nie odpowiada')) : { count: 2 })) }
  const invitation = { deleteMany: vi.fn(async () => ({ count: 1 })) }
  const passwordReset = { updateMany: vi.fn(async () => ({ count: 0 })), deleteMany: vi.fn(async () => ({ count: 3 })) }
  const registration = { deleteMany: vi.fn(async () => ({ count: 4 })) }
  return { sys: { session, invitation, passwordReset, registration } as never, session, invitation, passwordReset, registration }
}

describe('sprzatajKonta', () => {
  const now = new Date('2026-11-26T03:00:00Z')

  it('sesje, zaproszenia, linki resetu i niepotwierdzone rejestracje całej instalacji (bez filtra firmy)', async () => {
    const a = atrapa()
    expect(await sprzatajKonta(a.sys, now)).toEqual({ sesje: 2, zaproszenia: 1, resety: 3, rejestracje: 4, bledy: [] })
    // rejestracje: tylko niepotwierdzone, starsze niż 30 dni (potwierdzone zostają: ślad założenia firmy)
    expect(a.registration.deleteMany).toHaveBeenCalledWith({ where: { confirmedAt: null, createdAt: { lt: new Date(now.getTime() - 30 * 24 * 3600_000) } } })
    expect(a.session.deleteMany).toHaveBeenCalledWith({ where: { OR: [{ expiresAt: { lte: now } }, { lastSeenAt: { lt: expect.any(Date) } }] } })
    expect(a.invitation.deleteMany).toHaveBeenCalledWith({ where: { OR: [{ expiresAt: { lte: now } }, { revokedAt: { not: null } }] } })
    expect(JSON.stringify(a.passwordReset.deleteMany.mock.calls)).not.toContain('organizationId')
  })

  it('błąd jednego kroku nie zatrzymuje pozostałych i trafia do wyniku', async () => {
    const a = atrapa({ sesjeBlad: true })
    const w = await sprzatajKonta(a.sys, now)
    expect(w).toMatchObject({ sesje: null, zaproszenia: 1, resety: 3, rejestracje: 4 })
    expect(w.bledy).toEqual(['sesje: baza nie odpowiada'])
  })

  it('pora: od razu po starcie, potem co dobę', () => {
    const t = Date.parse('2026-11-26T03:00:00Z')
    expect(poraSprzatania(t, 0)).toBe(true)
    expect(poraSprzatania(t + SPRZATANIE_KONT_CO_MS - 1, t)).toBe(false)
    expect(poraSprzatania(t + SPRZATANIE_KONT_CO_MS, t)).toBe(true)
  })
})
