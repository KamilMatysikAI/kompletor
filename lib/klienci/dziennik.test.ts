// Wpis dziennika podglądów danych klienta. Zwykła droga (firma bez konta hostingu) = jeden zapis klientem
// firmy, bez dodatkowych zapytań; klient tylko do odczytu (zawieszone konto) = zapis klientem systemowym w firmie
// z klienta firmy, tylko dla członka firmy i tylko w stanie `suspended`. Atrapy, bez bazy.
import { describe, expect, it, vi } from 'vitest'

vi.mock('../db', () => ({
  organizationIdOf: (db: { org?: string }) => db.org ?? 'org-a',
  klientTylkoDoOdczytu: (db: { ro?: boolean }) => db.ro === true,
  systemPrisma: () => {
    throw new Error('test podaje klienta systemowego w deps')
  },
  ZapisWstrzymanyError: class ZapisWstrzymanyError extends Error {},
}))

import { ZapisWstrzymanyError } from '../db'
import { PODGLAD_AUDIT, zapiszWpisPodgladu } from './dziennik'

function baza(o: { ro?: boolean; org?: string; czlonek?: boolean; stan?: string | null }) {
  const create = vi.fn(async (_a: unknown) => ({}))
  const membership = vi.fn(async () => (o.czlonek === false ? null : { userId: 'u1' }))
  const hosting = vi.fn(async () => (o.stan === undefined ? { stan: 'suspended' } : o.stan === null ? null : { stan: o.stan }))
  const db = { ro: o.ro, org: o.org, auditLog: { create }, membership: { findFirst: membership }, hostingAccount: { findFirst: hosting } }
  const sysCreate = vi.fn(async (_a: unknown) => ({}))
  return { db: db as never, create, membership, hosting, sysCreate, system: () => ({ auditLog: { create: sysCreate } }) as never }
}

const WPIS = { entityId: 'zam-1', actorId: 'u1', after: { cel: 'PODGLAD', zakres: 'PELNY' } }

describe('zapiszWpisPodgladu', () => {
  it('firma bez konta hostingu: jeden zapis klientem firmy, bez zapytań o członkostwo i konto', async () => {
    const t = baza({})
    await zapiszWpisPodgladu(t.db, WPIS, { system: t.system })
    expect(t.create).toHaveBeenCalledWith({ data: { entity: PODGLAD_AUDIT, entityId: 'zam-1', actorId: 'u1', after: WPIS.after } })
    expect(t.membership).not.toHaveBeenCalled()
    expect(t.hosting).not.toHaveBeenCalled()
    expect(t.sysCreate).not.toHaveBeenCalled()
  })

  it('zawieszone konto: zapis klientem systemowym z firmą z klienta firmy (nie z parametru)', async () => {
    const t = baza({ ro: true, org: 'org-a' })
    await zapiszWpisPodgladu(t.db, { ...WPIS, organizationId: 'org-b' } as never, { system: t.system })
    expect(t.create).not.toHaveBeenCalled()
    expect(t.sysCreate).toHaveBeenCalledWith({ data: { organizationId: 'org-a', entity: PODGLAD_AUDIT, entityId: 'zam-1', actorId: 'u1', after: WPIS.after } })
  })

  it('zawieszone konto: moduł systemu w żądaniu panelu (nabywca do PDF KSeF) zapisuje bez sprawdzania członkostwa', async () => {
    const t = baza({ ro: true })
    await zapiszWpisPodgladu(t.db, { ...WPIS, actorId: 'system:ksef' }, { system: t.system })
    expect(t.membership).not.toHaveBeenCalled()
    expect(t.sysCreate).toHaveBeenCalledTimes(1)
  })

  it('zawieszone konto: osoba spoza firmy, klucz API, obcy prefiks, pusty autor = odmowa bez zapisu', async () => {
    for (const [o, actorId] of [
      [{ czlonek: false }, 'u-obcy'],
      [{}, 'api:klucz'],
      [{}, 'system:'],
      [{}, 'operator:x'],
      [{}, ' '],
    ] as const) {
      const t = baza({ ro: true, ...o })
      await expect(zapiszWpisPodgladu(t.db, { ...WPIS, actorId }, { system: t.system })).rejects.toBeInstanceOf(ZapisWstrzymanyError)
      expect(t.sysCreate).not.toHaveBeenCalled()
    }
  })

  it('klient tylko do odczytu przy koncie zamkniętym, aktywnym albo bez konta = odmowa (tylko `suspended`)', async () => {
    for (const stan of ['closed', 'active', null]) {
      const t = baza({ ro: true, stan })
      await expect(zapiszWpisPodgladu(t.db, WPIS, { system: t.system })).rejects.toBeInstanceOf(ZapisWstrzymanyError)
      expect(t.sysCreate).not.toHaveBeenCalled()
    }
  })
})
