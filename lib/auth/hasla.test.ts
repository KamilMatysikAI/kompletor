import { describe, expect, it, vi } from 'vitest'
import { ARGON_MAX_QUEUE, ArgonBusyError, argonGate, hashPassword, MAX_PASSWORD_LENGTH, verifyPassword } from './hasla'

describe('długość hasła przed argon2', () => {
  it('hasło na granicy limitu działa, dłuższe zawsze false i nie trafia do argon2 w całości', async () => {
    const graniczne = 'a'.repeat(MAX_PASSWORD_LENGTH)
    const hash = await hashPassword(graniczne)
    expect(await verifyPassword(hash, graniczne)).toBe(true)
    expect(await verifyPassword(hash, graniczne + 'a')).toBe(false)
    await expect(hashPassword(graniczne + 'a')).rejects.toThrow(/najwyżej/)
    // bardzo długie hasło: porównanie na stałym krótkim tekście, czas jak przy zwykłej próbie
    const t0 = Date.now()
    expect(await verifyPassword(hash, 'b'.repeat(5_000_000))).toBe(false)
    expect(Date.now() - t0).toBeLessThan(5_000)
  })

  it('pełna kolejka argon2: ArgonBusyError zamiast false (przeciążenie nie liczy się jako złe hasło)', async () => {
    const hash = await hashPassword('haslo-testowe-0001')
    const releases: (() => void)[] = []
    const hold = () => argonGate.run(() => new Promise<void>((r) => releases.push(r)))
    const held = Array.from({ length: 4 + ARGON_MAX_QUEUE }, hold)
    // 4 zadania trwają, ARGON_MAX_QUEUE czeka: kolejne porównanie dostaje odmowę od razu
    await new Promise((r) => setTimeout(r, 0))
    await expect(verifyPassword(hash, 'haslo-testowe-0001')).rejects.toBeInstanceOf(ArgonBusyError)
    while (releases.length || argonGate.running) {
      releases.splice(0).forEach((r) => r())
      await new Promise((r) => setTimeout(r, 0))
    }
    await Promise.all(held)
    expect(await verifyPassword(hash, 'haslo-testowe-0001')).toBe(true)
  })
})

describe('skrót-wabik', () => {
  it('odmowa przy pełnej kolejce argon2 nie zostaje zapamiętana: następne wywołanie liczy skrót', async () => {
    vi.resetModules()
    const h = await import('./hasla')
    const releases: (() => void)[] = []
    const held = Array.from({ length: 4 + h.ARGON_MAX_QUEUE }, () => h.argonGate.run(() => new Promise<void>((r) => releases.push(r))))
    await new Promise((r) => setTimeout(r, 0))
    await expect(h.dummyHash()).rejects.toBeInstanceOf(h.ArgonBusyError)
    while (releases.length || h.argonGate.running) {
      releases.splice(0).forEach((r) => r())
      await new Promise((r) => setTimeout(r, 0))
    }
    await Promise.all(held)
    const skrot = await h.dummyHash()
    expect(skrot.startsWith('$argon2')).toBe(true)
    expect(await h.dummyHash()).toBe(skrot)
  })
})

