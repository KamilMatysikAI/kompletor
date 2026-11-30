// Ograniczenia logowania w pamięci procesu: limit prób per IP w oknie czasu i semafor na
// równoległe liczenie argon2 (19 MiB na próbę — bez semafora seria POST-ów zjada pamięć serwera). Jeden proces
// panelu = jeden licznik; przy kilku instancjach limit liczy się per instancja (wystarcza na start).

export class SlidingLimiter {
  private hits = new Map<string, number[]>()
  constructor(
    private readonly max: number,
    private readonly windowMs: number,
    private readonly maxKeys = 10_000,
  ) {}

  /** Rejestruje próbę; false = przekroczony limit (próba nie powinna iść dalej). */
  hit(key: string, now = Date.now()): boolean {
    const from = now - this.windowMs
    const list = (this.hits.get(key) ?? []).filter((t) => t > from)
    if (list.length >= this.max) {
      this.hits.set(key, list)
      return false
    }
    list.push(now)
    this.hits.set(key, list)
    if (this.hits.size > this.maxKeys) this.prune(now)
    return true
  }

  /** Zapis zdarzenia bez sprawdzania limitu (licznik zdarzeń w oknie, np. złe próby per konto i adres). */
  record(key: string, now = Date.now()): void {
    const from = now - this.windowMs
    const list = (this.hits.get(key) ?? []).filter((t) => t > from)
    list.push(now)
    // ostatnie użycie na końcu kolejności Map: przy przepełnieniu wypadają najdawniej używane klucze
    this.hits.delete(key)
    this.hits.set(key, list)
    if (this.hits.size > this.maxKeys) this.prune(now)
  }

  /** Cofa jeden zapis klucza o czasie `at` (zwrot rezerwacji); brak takiego zapisu = bez zmian. */
  undo(key: string, at: number): void {
    const list = this.hits.get(key)
    if (!list) return
    const i = list.lastIndexOf(at)
    if (i < 0) return
    list.splice(i, 1)
    if (list.length === 0) this.hits.delete(key)
  }

  /** Liczba zdarzeń klucza w oknie (bez zapisu). */
  count(key: string, now = Date.now()): number {
    const from = now - this.windowMs
    return (this.hits.get(key) ?? []).filter((t) => t > from).length
  }

  clear(): void {
    this.hits.clear()
  }

  prune(now = Date.now()): void {
    const from = now - this.windowMs
    for (const [k, v] of this.hits) if (!v.some((t) => t > from)) this.hits.delete(k)
    // nadal za dużo kluczy (atak z wielu adresów): najstarsze wypadają
    while (this.hits.size > this.maxKeys) this.hits.delete(this.hits.keys().next().value as string)
  }
}

/** Kolejka semafora pełna: zadanie nie zostało uruchomione. */
export class SemaphoreFullError extends Error {
  constructor() {
    super('Kolejka pełna')
    this.name = 'SemaphoreFullError'
  }
}

export class Semaphore {
  private active = 0
  private queue: (() => void)[] = []
  /** `maxQueue`: najwięcej czekających; kolejny wywołujący dostaje od razu `SemaphoreFullError` (bez limitu = Infinity). */
  constructor(
    private readonly max: number,
    private readonly maxQueue = Number.POSITIVE_INFINITY,
  ) {}

  async run<T>(fn: () => Promise<T>): Promise<T> {
    // Zwalniający przekazuje miejsce czekającemu bez zmniejszania licznika, więc nowy wywołujący nie wciśnie się
    // między dekrementację a wybudzenie (drugi przegląd, drobne 3: inaczej chwilowo max+1).
    if (this.active >= this.max) {
      if (this.queue.length >= this.maxQueue) throw new SemaphoreFullError()
      await new Promise<void>((r) => this.queue.push(r))
    } else this.active++
    try {
      return await fn()
    } finally {
      const next = this.queue.shift()
      if (next) next()
      else this.active--
    }
  }

  get running(): number {
    return this.active
  }

  get waiting(): number {
    return this.queue.length
  }
}

/**
 * IP klienta za odwrotnym proxy (Traefik w Coolify, Caddy i nginx dopisują adres na KOŃCU X-Forwarded-For; pierwsze
 * wpisy może podać sam klient, więc ich nie ufamy). `X-Real-IP` tylko przy jawnym `TRUST_X_REAL_IP=1` (proxy, które
 * ten nagłówek ustawia, a X-Forwarded-For nie): bez proxy podaje go sam klient i wybierałby sobie kubełek limitu.
 * Bez nagłówków: „nieznany” (wspólny kubełek).
 *
 * `TRUST_PROXY` = liczba serwerów przed panelem, które dopisują adres do X-Forwarded-For (domyślnie 1: Traefik w
 * Coolify, Caddy z instalacji). Adres klienta to wpis dopisany przez pierwszy z nich, czyli N-ty od końca; mniej
 * wpisów niż N = żądanie ominęło proxy. `0` = panel wystawiony bez proxy: Next wpisuje adres gniazda do
 * X-Forwarded-For tylko wtedy, gdy klient sam go nie podał, więc nagłówka nie da się odróżnić od podrobionego i limity
 * per adres liczą się we wspólnym kubełku (blokada konta w bazie działa bez zmian). To jedyne miejsce, które czyta
 * adres klienta z nagłówków.
 */
export function clientIp(h: { get(name: string): string | null }, env: Record<string, string | undefined> = process.env): string {
  const raw = (env.TRUST_PROXY ?? '').trim()
  const hops = /^\d{1,2}$/.test(raw) ? Number(raw) : 1
  if (hops === 0) return 'nieznany'
  const list = (h.get('x-forwarded-for') ?? '').split(',').map((s) => s.trim()).filter(Boolean)
  const fromXff = list.length >= hops ? list[list.length - hops] : undefined
  if (list.length && !fromXff) return 'nieznany'
  const realIp = env.TRUST_X_REAL_IP === '1' ? h.get('x-real-ip')?.trim() : undefined
  return (fromXff || realIp || 'nieznany').slice(0, 64)
}
