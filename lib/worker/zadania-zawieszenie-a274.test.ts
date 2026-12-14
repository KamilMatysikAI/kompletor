import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { PrismaClient } from '@prisma/client'

// r2: zawieszona albo zamknięta firma nie wysyła do KSeF (dokumenty czekają). Firma bez konta hostingu bez zmian.
// Ten fork nie ma wFirmy: jej zadania są wygaszone, więc test sprawdza tylko KSeF.
const stan = { v: null as string | null }
vi.mock('../hosting/konto', async (orig) => ({
  ...(await orig<typeof import('../hosting/konto')>()),
  stanHostinguFirmy: vi.fn(async () => stan.v),
}))
const ksef = vi.fn(async () => ({ wyslane: 0, przyjete: 0, bledy: 0, porzucone: 0, uzupelnione: 0, ponowione: 0, doRecznego: 0 }))
vi.mock('../ksef/wysylka', async (orig) => ({ ...(await orig<typeof import('../ksef/wysylka')>()), przebiegKsefZLimitem: ksef }))

const kurier = vi.fn(async () => [])
vi.mock('../wysylka/zamowienie-kuriera', async (orig) => ({ ...(await orig<typeof import('../wysylka/zamowienie-kuriera')>()), zamowKurieraAutomatycznie: kurier }))

// Kontynuacja ścieżek „po etykiecie” działa też przy zawieszeniu (same zapisy rdzenia w bazie: pakowanie,
// rozchód, statusy; faktury i WZ stoją w kolejce wFirmy). Wstrzymanie zostawiłoby etykietę bez rozchodu i zawyżony stan
// wysyłany do sklepów (zostaje, bez `dokumentyWstrzymane`).
const sciezki = vi.fn(async () => ({ przeprowadzone: 0, odmowy: 0, bledy: 0 }))
vi.mock('../wysylka/po-etykiecie', async (orig) => ({ ...(await orig<typeof import('../wysylka/po-etykiecie')>()), kontynuujSciezki: sciezki }))
const statusyFirmy = vi.fn(async () => ({ przypisane: 0, bledy: 0 }))
vi.mock('../praca/status-sciezka', async (orig) => ({ ...(await orig<typeof import('../praca/status-sciezka')>()), dokonczStatusyFirmySciezki: statusyFirmy }))

const { handlers } = await import('./zadania')
const { KONTYNUACJA_SCIEZEK_JOB } = await import('../wysylka/po-etykiecie')
const { KSEF_WYSYLKA_JOB } = await import('./harmonogram')
const { KURIER_AUTOMAT_JOB } = await import('../wysylka/kurier-regula')

const db = {
  organization: { findFirst: vi.fn(async () => ({ settings: {} })) },
} as unknown as PrismaClient
const ctx = { organizationId: 'org-test', secrets: { env: {}, envFallback: true } }

beforeEach(() => {
  ksef.mockClear()
  kurier.mockClear()
  sciezki.mockClear()
  statusyFirmy.mockClear()
})

describe('kontynuacja ścieżek po etykiecie a konto hostingu', () => {
  it.each([null, 'active', 'past_due', 'trial', 'suspended', 'closed'])('%s: kontynuacja i statusy firmy działają (bez bramki zawieszenia)', async (s) => {
    stan.v = s
    await handlers[KONTYNUACJA_SCIEZEK_JOB]!(db, null, ctx)
    expect(sciezki).toHaveBeenCalledTimes(1)
    expect(statusyFirmy).toHaveBeenCalledTimes(1)
  })
})

describe('wystawianie dokumentów a konto hostingu', () => {
  it.each(['suspended', 'closed'])('%s: KSeF nie rusza', async (s) => {
    stan.v = s
    await handlers[KSEF_WYSYLKA_JOB]!(db, null, ctx)
    expect(ksef).not.toHaveBeenCalled()
  })

  it.each([null, 'active', 'past_due', 'trial'])('%s: KSeF jak dotąd', async (s) => {
    stan.v = s
    await handlers[KSEF_WYSYLKA_JOB]!(db, null, ctx)
    expect(ksef).toHaveBeenCalledTimes(1)
  })
})

describe('automatyczne zamawianie kuriera a konto hostingu', () => {
  it.each(['suspended', 'closed'])('%s: automat nie zamawia podjazdu', async (s) => {
    stan.v = s
    await handlers[KURIER_AUTOMAT_JOB]!(db, null, ctx)
    expect(kurier).not.toHaveBeenCalled()
  })

  it.each([null, 'active', 'past_due', 'trial'])('%s: automat jak dotąd', async (s) => {
    stan.v = s
    await handlers[KURIER_AUTOMAT_JOB]!(db, null, ctx)
    expect(kurier).toHaveBeenCalledTimes(1)
  })
})
