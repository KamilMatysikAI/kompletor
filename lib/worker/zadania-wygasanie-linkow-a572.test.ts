import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { PrismaClient } from '@prisma/client'

// A-572: linki do płatności PayU po terminie wygasają w przebiegu `rdzen-wygasanie` (co 5 min). Błąd wygaszania nie
// psuje przebiegu (wygasanie rezerwacji to krok główny), a błąd wcześniejszego kroku pomocniczego nie zatrzymuje linków.
const krok = <T,>(v: T) => vi.fn(async (..._a: unknown[]) => v)
const rezerwacje = krok(undefined)
const faktury = krok(undefined)
const bezWysylki = krok(undefined)
const alertyBl = krok(0)
const ostrzezenie = krok(undefined)
const tokeny = krok(0)
const wygas = krok(0)
vi.mock('../rdzen/zamowienia', async (orig) => ({ ...(await orig<typeof import('../rdzen/zamowienia')>()), runReservationExpiry: rezerwacje }))
vi.mock('../rdzen/rozchod', async (orig) => ({ ...(await orig<typeof import('../rdzen/rozchod')>()), reapStaleInvoices: faktury }))
vi.mock('../rdzen/kolejka-wfirmy', async (orig) => ({ ...(await orig<typeof import('../rdzen/kolejka-wfirmy')>()), bezWysylkiPrzyStanieKompletora: bezWysylki }))
vi.mock('../rdzen/faktura-bl', async (orig) => ({ ...(await orig<typeof import('../rdzen/faktura-bl')>()), zamknijNieaktualneAlertyFakturyBl: alertyBl }))
vi.mock('../panel/ostrzezenie-nieoplacone', async (orig) => ({ ...(await orig<typeof import('../panel/ostrzezenie-nieoplacone')>()), ostrzezNieoplaconePrzedAnulowaniem: ostrzezenie }))
vi.mock('../cyfrowe/dostarczenia', async (orig) => ({ ...(await orig<typeof import('../cyfrowe/dostarczenia')>()), sprzatajTokeny: tokeny }))
vi.mock('../platnosci-online/link', async (orig) => ({ ...(await orig<typeof import('../platnosci-online/link')>()), wygasLinki: wygas }))

const { handlers } = await import('./zadania')
const db = {} as PrismaClient
const ctx = { organizationId: 'org-test', secrets: { env: {}, envFallback: false } }

describe('rdzen-wygasanie: linki do płatności po terminie (A-572)', () => {
  beforeEach(() => vi.clearAllMocks())

  it('przebieg woła wygaszanie linków z klientem firmy i bieżącą chwilą', async () => {
    const przed = Date.now()
    await handlers['rdzen-wygasanie']!(db, null, ctx)
    expect(wygas).toHaveBeenCalledTimes(1)
    const [klient, chwila] = wygas.mock.calls[0]!
    expect(klient).toBe(db)
    expect((chwila as Date).getTime()).toBeGreaterThanOrEqual(przed)
  })

  it('błąd wygaszania linków nie psuje przebiegu (tylko log)', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    wygas.mockRejectedValueOnce(new Error('baza nie odpowiada'))
    await expect(handlers['rdzen-wygasanie']!(db, null, ctx)).resolves.toBeUndefined()
    expect(log).toHaveBeenCalledWith(expect.stringContaining('wygaszanie linków do płatności'))
    log.mockRestore()
  })

  it('błąd sprzątania tokenów pobrania nie zatrzymuje wygaszania linków', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    tokeny.mockRejectedValueOnce(new Error('x'))
    await handlers['rdzen-wygasanie']!(db, null, ctx)
    expect(wygas).toHaveBeenCalledTimes(1)
    log.mockRestore()
  })
})
