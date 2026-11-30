import { describe, expect, it } from 'vitest'
import { clientIp, Semaphore, SemaphoreFullError, SlidingLimiter } from './limiter'

describe('limit prób logowania per IP', () => {
  it('20 prób w 60 s przechodzi, 21. nie; po oknie znowu wolno; inne IP osobno', () => {
    const l = new SlidingLimiter(20, 60_000)
    for (let i = 0; i < 20; i++) expect(l.hit('1.1.1.1', 1000 + i)).toBe(true)
    expect(l.hit('1.1.1.1', 2000)).toBe(false)
    expect(l.hit('2.2.2.2', 2000)).toBe(true)
    expect(l.hit('1.1.1.1', 1000 + 60_001)).toBe(true)
  })

  it('liczba kluczy ograniczona (atak z wielu adresów nie zjada pamięci)', () => {
    const l = new SlidingLimiter(5, 60_000, 100)
    for (let i = 0; i < 1000; i++) l.hit(`ip-${i}`, 1000)
    expect((l as unknown as { hits: Map<string, number[]> }).hits.size).toBeLessThanOrEqual(100)
  })

  it('IP klienta: ostatni wpis X-Forwarded-For (dopisany przez nasze proxy), potem X-Real-IP', () => {
    const h = (o: Record<string, string>) => ({ get: (k: string) => o[k] ?? null })
    expect(clientIp(h({ 'x-forwarded-for': '6.6.6.6, 10.0.0.1, 203.0.113.7' }))).toBe('203.0.113.7')
    // X-Real-IP tylko przy jawnie zaufanym proxy; bez tego klient wybierałby sobie kubełek limitu
    expect(clientIp(h({ 'x-real-ip': ' 198.51.100.2 ' }), {})).toBe('nieznany')
    expect(clientIp(h({ 'x-real-ip': ' 198.51.100.2 ' }), { TRUST_X_REAL_IP: '1' })).toBe('198.51.100.2')
    expect(clientIp(h({ 'x-forwarded-for': '203.0.113.7', 'x-real-ip': '198.51.100.2' }), { TRUST_X_REAL_IP: '1' })).toBe('203.0.113.7')
    expect(clientIp(h({}))).toBe('nieznany')
  })

  it('TRUST_PROXY: liczba zaufanych serwerów przed panelem (domyślnie 1, jak dziś; 0 = nagłówkom nie ufamy)', () => {
    const h = (o: Record<string, string>) => ({ get: (k: string) => o[k] ?? null })
    const xff = { 'x-forwarded-for': '6.6.6.6, 198.51.100.9, 203.0.113.7' }
    expect(clientIp(h(xff), {})).toBe('203.0.113.7')
    expect(clientIp(h(xff), { TRUST_PROXY: '' })).toBe('203.0.113.7')
    expect(clientIp(h(xff), { TRUST_PROXY: '1' })).toBe('203.0.113.7')
    // dwa serwery (np. CDN, potem Traefik): adres klienta dopisał pierwszy z nich
    expect(clientIp(h(xff), { TRUST_PROXY: '2' })).toBe('198.51.100.9')
    // za mało wpisów na zadeklarowaną liczbę serwerów = żądanie ominęło proxy, wpisy podał klient
    expect(clientIp(h({ 'x-forwarded-for': '6.6.6.6' }), { TRUST_PROXY: '2' })).toBe('nieznany')
    // bez serwera przed panelem nagłówki podaje sam klient (podrobiony adres nie wybiera kubełka limitu)
    expect(clientIp(h(xff), { TRUST_PROXY: '0' })).toBe('nieznany')
    expect(clientIp(h({ 'x-real-ip': '198.51.100.2' }), { TRUST_PROXY: '0', TRUST_X_REAL_IP: '1' })).toBe('nieznany')
    // wartość nieczytelna = domyślna (instalacja się nie psuje)
    expect(clientIp(h(xff), { TRUST_PROXY: 'tak' })).toBe('203.0.113.7')
  })
})

describe('semafor argon2', () => {
  it('najwyżej 4 zadania naraz, reszta czeka i wszystkie się kończą', async () => {
    const s = new Semaphore(4)
    let now = 0
    let peak = 0
    const job = () =>
      s.run(async () => {
        now++
        peak = Math.max(peak, now)
        await new Promise((r) => setTimeout(r, 5))
        now--
        return 1
      })
    const out = await Promise.all(Array.from({ length: 20 }, job))
    expect(out).toHaveLength(20)
    expect(peak).toBe(4)
    expect(s.running).toBe(0)
  })

  it('zwalniający przekazuje miejsce czekającemu bez zejścia poniżej limitu (nikt nie wciśnie się w lukę)', async () => {
    const s = new Semaphore(1)
    let seen = -1
    let release!: () => void
    const held = s.run(() => new Promise<void>((r) => (release = r)))
    // czekający wpisany ręcznie: zostaje wybudzony synchronicznie w finally, więc widzi licznik w chwili przekazania
    ;(s as unknown as { queue: (() => void)[] }).queue.push(() => (seen = s.running))
    release()
    await held
    expect(seen).toBe(1)
  })

  it('błąd w zadaniu zwalnia miejsce', async () => {
    const s = new Semaphore(1)
    await expect(s.run(async () => { throw new Error('x') })).rejects.toThrow('x')
    await expect(s.run(async () => 2)).resolves.toBe(2)
  })
})

describe('semafor z limitem kolejki', () => {
  it('ponad limit czekających odmawia od razu (SemaphoreFullError), po zwolnieniu znowu przyjmuje', async () => {
    const s = new Semaphore(1, 2)
    let release!: () => void
    const held = s.run(() => new Promise<void>((r) => (release = r)))
    const w1 = s.run(async () => 1)
    const w2 = s.run(async () => 2)
    expect(s.waiting).toBe(2)
    await expect(s.run(async () => 3)).rejects.toBeInstanceOf(SemaphoreFullError)
    release()
    await held
    await expect(Promise.all([w1, w2])).resolves.toEqual([1, 2])
    await expect(s.run(async () => 4)).resolves.toBe(4)
    expect(s.running).toBe(0)
  })
})

describe('licznik zdarzeń w oknie', () => {
  it('record bez limitu, count bez zapisu, po oknie zero; nadmiar kluczy wypada od najdawniej używanych', () => {
    const l = new SlidingLimiter(1, 1000, 2)
    l.record('a', 0)
    l.record('a', 10)
    expect(l.count('a', 20)).toBe(2)
    expect(l.count('a', 1011)).toBe(0)
    l.record('b', 30)
    l.record('a', 40) // „a” świeżo użyty
    l.record('c', 50) // przepełnienie: wypada „b”
    expect(l.count('b', 60)).toBe(0)
    expect(l.count('a', 60)).toBeGreaterThan(0)
    l.clear()
    expect(l.count('a', 60)).toBe(0)
  })
})

describe('zwrot zapisu (undo)', () => {
  it('cofa jeden zapis o danym czasie, inne zostają; brak zapisu = bez zmian', () => {
    const l = new SlidingLimiter(Number.MAX_SAFE_INTEGER, 60_000)
    l.record('k', 1000)
    l.record('k', 1000)
    l.record('k', 2000)
    l.undo('k', 1000)
    expect(l.count('k', 2500)).toBe(2)
    l.undo('k', 3000)
    l.undo('inny', 1000)
    expect(l.count('k', 2500)).toBe(2)
    l.undo('k', 1000)
    l.undo('k', 2000)
    expect(l.count('k', 2500)).toBe(0)
  })
})
