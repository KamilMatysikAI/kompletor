// Blokada konta po błędnych hasłach a adres klienta: blokada chroni przed zgadywaniem z jednego adresu albo małej
// puli, ale nie może dawać obcemu, który zna sam e-mail, sposobu na trzymanie konta zablokowanego bez końca.
// Dane fikcyjne (domena .test), baza testowa z tests/db.ts.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createUser, grantMembership, LOCK_MS, login, MAX_FAILED } from '@/lib/auth/sesje'
import { LOCKED_FRESH_IP_MAX, resetLoginFailureMemory } from '@/lib/auth/blokada'
import { attemptLogin, MSG_INVALID } from '@/lib/auth/logowanie'
import { SlidingLimiter } from '@/lib/auth/limiter'
import { ARGON_MAX_QUEUE, argonGate } from '@/lib/auth/hasla'

// licznik porównań z prawdziwym skrótem hasła konta (porównania ze skrótem-wabikiem się nie liczą)
const sprawdzenia = vi.hoisted(() => ({ skrot: '', n: 0 }))
vi.mock('@/lib/auth/hasla', async (importOriginal) => {
  const org = await importOriginal<typeof import('@/lib/auth/hasla')>()
  return {
    ...org,
    verifyPassword: async (stored: string, password: string) => {
      if (stored === sprawdzenia.skrot) sprawdzenia.n++
      return org.verifyPassword(stored, password)
    },
  }
})
import { ORG_A, testSystemDb, truncateAll } from './db'

const sys = testSystemDb()
const EMAIL = 'osoba@firma-a.test'
const DOBRE = 'Dobre-haslo-testowe-1'
const ZLE = 'zle-haslo-testowe-00'
const T = new Date('2026-11-02T10:00:00Z')
const at = (ms: number) => new Date(T.getTime() + ms)
const NAPASTNIK = '203.0.113.7'
const WLASCICIEL = '198.51.100.20'

beforeEach(async () => {
  resetLoginFailureMemory()
  await truncateAll()
  await createUser(sys, { email: EMAIL, name: 'Osoba testowa', password: DOBRE })
  await grantMembership(sys, { email: EMAIL, organizationId: ORG_A, role: 'BIURO' })
})

async function zablokuj(ip: string, now: Date): Promise<void> {
  for (let i = 0; i < MAX_FAILED; i++) expect((await login(sys, EMAIL, ZLE, { now, ip })).ok).toBe(false)
  const u = await sys.user.findUniqueOrThrow({ where: { email: EMAIL } })
  expect(u.lockedUntil?.getTime()).toBe(now.getTime() + LOCK_MS)
}

describe('blokada konta a adres klienta', () => {
  it('blokada z jednego adresu nie zatrzymuje dobrego hasła z innego adresu; blokada się nie przedłuża', async () => {
    await zablokuj(NAPASTNIK, T)
    // ten sam adres, także z dobrym hasłem: dalej blokada
    expect(await login(sys, EMAIL, DOBRE, { now: at(1000), ip: NAPASTNIK })).toEqual({ ok: false, reason: 'locked' })
    // właściciel z innego adresu wchodzi mimo blokady
    const r = await login(sys, EMAIL, DOBRE, { now: at(2000), ip: WLASCICIEL })
    expect(r.ok).toBe(true)
    // blokada dla napastnika trwa dalej (dobre logowanie z innego adresu jej nie zdejmuje) i nie urosła
    const u = await sys.user.findUniqueOrThrow({ where: { email: EMAIL } })
    expect(u.lockedUntil?.getTime()).toBe(T.getTime() + LOCK_MS)
    expect(u.lastLoginAt?.getTime()).toBe(at(2000).getTime())
  })

  it('cykl podtrzymywany co 15 minut nie odcina właściciela', async () => {
    for (let cykl = 0; cykl < 3; cykl++) {
      const start = at(cykl * (LOCK_MS + 1000))
      await zablokuj(NAPASTNIK, start)
      expect((await login(sys, EMAIL, DOBRE, { now: new Date(start.getTime() + 1000), ip: WLASCICIEL })).ok).toBe(true)
    }
  })

  it('w czasie blokady obcy adres ma jedną próbę: złe hasło zapamiętuje adres, nie przedłuża blokady', async () => {
    await zablokuj(NAPASTNIK, T)
    const drugi = '203.0.113.8'
    expect(await login(sys, EMAIL, ZLE, { now: at(1000), ip: drugi })).toEqual({ ok: false, reason: 'locked' })
    // po złej próbie ten adres nie dostaje już sprawdzenia hasła, nawet dobrego
    expect(await login(sys, EMAIL, DOBRE, { now: at(2000), ip: drugi })).toEqual({ ok: false, reason: 'locked' })
    const u = await sys.user.findUniqueOrThrow({ where: { email: EMAIL } })
    expect(u.lockedUntil?.getTime()).toBe(T.getTime() + LOCK_MS)
    expect(u.failedLogins).toBe(0)
  })

  it(`po ${LOCKED_FRESH_IP_MAX} złych próbach z nowych adresów w czasie blokady przepustek już nie ma (do końca blokady)`, async () => {
    await zablokuj(NAPASTNIK, T)
    for (let i = 0; i < LOCKED_FRESH_IP_MAX; i++) {
      expect(await login(sys, EMAIL, ZLE, { now: at(1000 + i), ip: `203.0.113.${100 + i}` })).toEqual({ ok: false, reason: 'locked' })
    }
    expect(await login(sys, EMAIL, DOBRE, { now: at(5000), ip: WLASCICIEL })).toEqual({ ok: false, reason: 'locked' })
    // po wygaśnięciu blokady zwykłe logowanie wraca
    expect((await login(sys, EMAIL, DOBRE, { now: at(LOCK_MS + 1000), ip: WLASCICIEL })).ok).toBe(true)
  })

  it('adres nieznany (brak nagłówków proxy) nigdy nie dostaje przepustki', async () => {
    await zablokuj(NAPASTNIK, T)
    expect(await login(sys, EMAIL, DOBRE, { now: at(1000), ip: 'nieznany' })).toEqual({ ok: false, reason: 'locked' })
    expect(await login(sys, EMAIL, DOBRE, { now: at(1000) })).toEqual({ ok: false, reason: 'locked' })
  })

  it('adres, który miał złą próbę przed blokadą, nie dostaje przepustki w tym oknie', async () => {
    expect((await login(sys, EMAIL, ZLE, { now: T, ip: WLASCICIEL })).ok).toBe(false)
    await zablokuj(NAPASTNIK, at(1000))
    expect(await login(sys, EMAIL, DOBRE, { now: at(2000), ip: WLASCICIEL })).toEqual({ ok: false, reason: 'locked' })
  })

  it('formularz: ten sam komunikat dla blokady i złego hasła, dobre hasło z innego adresu loguje', async () => {
    const limiter = new SlidingLimiter(100, 60_000)
    for (let i = 0; i < MAX_FAILED; i++) {
      const r = await attemptLogin(sys, { email: EMAIL, password: ZLE, ip: NAPASTNIK }, { limiter, now: T })
      expect(r).toEqual({ ok: false, message: MSG_INVALID })
    }
    expect(await attemptLogin(sys, { email: EMAIL, password: DOBRE, ip: NAPASTNIK }, { limiter, now: at(1000) })).toEqual({ ok: false, message: MSG_INVALID })
    expect((await attemptLogin(sys, { email: EMAIL, password: DOBRE, ip: WLASCICIEL }, { limiter, now: at(2000) })).ok).toBe(true)
  })
  it('równoległe złe próby z jednego adresu w czasie blokady: najwyżej jedno sprawdzenie hasła, potem dobre z niego = blokada', async () => {
    await zablokuj(NAPASTNIK, T)
    const drugi = '203.0.113.9'
    sprawdzenia.skrot = (await sys.user.findUniqueOrThrow({ where: { email: EMAIL } })).passwordHash
    sprawdzenia.n = 0
    const wyniki = await Promise.all(Array.from({ length: 5 }, () => login(sys, EMAIL, ZLE, { now: at(1000), ip: drugi })))
    for (const r of wyniki) expect(r).toEqual({ ok: false, reason: 'locked' })
    expect(sprawdzenia.n).toBe(1)
    expect(await login(sys, EMAIL, DOBRE, { now: at(2000), ip: drugi })).toEqual({ ok: false, reason: 'locked' })
    // licznik nowych adresów wzrósł tylko o jeden: właściciel z innego adresu dalej wchodzi
    expect((await login(sys, EMAIL, DOBRE, { now: at(3000), ip: WLASCICIEL })).ok).toBe(true)
  })

  it(`seria równoległa z ${LOCKED_FRESH_IP_MAX + 10} adresów w czasie blokady nie przekracza limitu ${LOCKED_FRESH_IP_MAX} przepustek`, async () => {
    await zablokuj(NAPASTNIK, T)
    const n = LOCKED_FRESH_IP_MAX + 10
    sprawdzenia.skrot = (await sys.user.findUniqueOrThrow({ where: { email: EMAIL } })).passwordHash
    sprawdzenia.n = 0
    const zle = Array.from({ length: n }, (_, i) => login(sys, EMAIL, ZLE, { now: at(1000), ip: `203.0.113.${50 + i}` }))
    const wyniki = await Promise.all(zle)
    for (const r of wyniki) expect(r).toEqual({ ok: false, reason: 'locked' })
    expect(sprawdzenia.n).toBe(LOCKED_FRESH_IP_MAX)
    // limit wyczerpany: nawet właściciel z czystego adresu dostaje blokadę do końca okna
    expect(await login(sys, EMAIL, DOBRE, { now: at(2000), ip: WLASCICIEL })).toEqual({ ok: false, reason: 'locked' })
  })

  it(`równoległe dobre hasła z ${LOCKED_FRESH_IP_MAX + 10} czystych adresów w czasie blokady: dobre hasło oddaje przepustkę`, async () => {
    await zablokuj(NAPASTNIK, T)
    const n = LOCKED_FRESH_IP_MAX + 10
    const wyniki = await Promise.all(Array.from({ length: n }, (_, i) => login(sys, EMAIL, DOBRE, { now: at(1000), ip: `198.51.100.${50 + i}` })))
    const ok = wyniki.filter((r) => r.ok).length
    expect(ok).toBeGreaterThanOrEqual(1)
    // dobre hasło oddało rezerwacje: kolejne dobre logowania z tych adresów przechodzą
    for (let i = 0; i < n; i++) expect((await login(sys, EMAIL, DOBRE, { now: at(2000 + i), ip: `198.51.100.${50 + i}` })).ok).toBe(true)
  })

  it('dobre hasło z przepustką dwa razy z tego samego adresu: oba logowania przechodzą', async () => {
    await zablokuj(NAPASTNIK, T)
    expect((await login(sys, EMAIL, DOBRE, { now: at(1000), ip: WLASCICIEL })).ok).toBe(true)
    expect((await login(sys, EMAIL, DOBRE, { now: at(2000), ip: WLASCICIEL })).ok).toBe(true)
  })

  it('pełna kolejka argon2 w czasie blokady oddaje rezerwację: adres właściciela nie zostaje oznaczony', async () => {
    await zablokuj(NAPASTNIK, T)
    const releases: (() => void)[] = []
    const held = Array.from({ length: 4 + ARGON_MAX_QUEUE }, () => argonGate.run(() => new Promise<void>((r) => releases.push(r))))
    await new Promise((r) => setTimeout(r, 0))
    expect(await login(sys, EMAIL, DOBRE, { now: at(1000), ip: WLASCICIEL })).toEqual({ ok: false, reason: 'invalid' })
    while (releases.length || argonGate.running) {
      releases.splice(0).forEach((r) => r())
      await new Promise((r) => setTimeout(r, 0))
    }
    await Promise.all(held)
    expect((await login(sys, EMAIL, DOBRE, { now: at(2000), ip: WLASCICIEL })).ok).toBe(true)
  })

  it(`przed blokadą: seria równoległych złych prób porównuje prawdziwy skrót najwyżej ${MAX_FAILED} razy, potem blokada`, async () => {
    sprawdzenia.skrot = (await sys.user.findUniqueOrThrow({ where: { email: EMAIL } })).passwordHash
    sprawdzenia.n = 0
    const wyniki = await Promise.all(Array.from({ length: 20 }, (_, i) => login(sys, EMAIL, ZLE, { now: T, ip: `203.0.113.${150 + i}` })))
    for (const r of wyniki) expect(r.ok).toBe(false)
    expect(sprawdzenia.n).toBe(MAX_FAILED)
    const u = await sys.user.findUniqueOrThrow({ where: { email: EMAIL } })
    expect(u.lockedUntil?.getTime()).toBe(T.getTime() + LOCK_MS)
  })
})
