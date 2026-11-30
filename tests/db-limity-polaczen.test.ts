// Limity pamięci klientów firm z env: zła wartość nie wyłącza bazy, tylko daje wartość domyślną.
import { describe, expect, it, vi } from 'vitest'
import { ORG_CLIENT_DEFAULTS, orgClientLimitsOf } from '@/lib/db'

describe('orgClientLimitsOf', () => {
  it('bez zmiennych: wartości domyślne i pula wywołującego', () => {
    expect(orgClientLimitsOf({}, 5)).toEqual({ ...ORG_CLIENT_DEFAULTS, poolMax: 5 })
    expect(orgClientLimitsOf({ DB_ORG_CLIENTS_MAX: '', DB_ORG_CLIENT_IDLE_MS: '  ' }, 3)).toEqual({ ...ORG_CLIENT_DEFAULTS, poolMax: 3 })
  })

  it('poprawne wartości z env', () => {
    expect(orgClientLimitsOf({ DB_ORG_CLIENTS_MAX: '20', DB_ORG_CLIENT_IDLE_MS: ' 30000 ' }, 3)).toEqual({ maxClients: 20, idleMs: 30_000, poolMax: 3 })
  })

  it('niepoprawne wartości: domyślne z ostrzeżeniem', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    for (const bad of ['0', '-1', '1.5', 'dużo', '1e3x'])
      expect(orgClientLimitsOf({ DB_ORG_CLIENTS_MAX: bad, DB_ORG_CLIENT_IDLE_MS: bad }, 5)).toEqual({ ...ORG_CLIENT_DEFAULTS, poolMax: 5 })
    expect(warn).toHaveBeenCalled()
    warn.mockRestore()
  })
})
