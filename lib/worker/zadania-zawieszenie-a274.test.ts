import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { PrismaClient } from '@prisma/client'

// r2: zawieszona albo zamknięta firma nie wystawia faktur, korekt ani WZ w wFirmie i nie wysyła
// do KSeF (dokumenty czekają); lustro stanów (odczyt) działa dalej. Firma bez konta hostingu bez zmian.
const stan = { v: null as string | null }
vi.mock('../hosting/konto', async (orig) => ({
  ...(await orig<typeof import('../hosting/konto')>()),
  stanHostinguFirmy: vi.fn(async () => stan.v),
}))
const ksef = vi.fn(async () => ({ wyslane: 0, przyjete: 0, bledy: 0, porzucone: 0, uzupelnione: 0, ponowione: 0, doRecznego: 0 }))
vi.mock('../ksef/wysylka', async (orig) => ({ ...(await orig<typeof import('../ksef/wysylka')>()), przebiegKsefZLimitem: ksef }))
vi.mock('../dokumenty/firma', async (orig) => ({ ...(await orig<typeof import('../dokumenty/firma')>()), ustawieniaDokumentowFirmy: vi.fn(async () => ({ program: 'wfirma', fakturyWlaczone: true })) }))
vi.mock('../sekrety', async (orig) => ({
  ...(await orig<typeof import('../sekrety')>()),
  resolveSecrets: vi.fn(async () => ({ WFIRMA_ACCESS_KEY: 'a', WFIRMA_SECRET_KEY: 'b', WFIRMA_APP_KEY: 'c', WFIRMA_COMPANY_ID: 'd' })),
}))
const kolejka = vi.fn(async (_db: unknown, _deps: { faktury: unknown; korekty: unknown; odczyt: unknown }) => ({ paused: true }))
vi.mock('../rdzen/kolejka-wfirmy', async (orig) => ({ ...(await orig<typeof import('../rdzen/kolejka-wfirmy')>()), runWfirmaQueueExclusive: kolejka }))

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
const { KSEF_WYSYLKA_JOB, LUSTRO_WFIRMY_JOB } = await import('./harmonogram')
const { KURIER_AUTOMAT_JOB } = await import('../wysylka/kurier-regula')

const db = {
  wfirmaQueueState: { findFirst: vi.fn(async () => ({ lastFullReadAt: new Date(), fullReadDueSince: null })) },
  organization: { findFirst: vi.fn(async () => ({ settings: {} })) },
} as unknown as PrismaClient
const ctx = { organizationId: 'org-test', secrets: { env: {}, envFallback: true } }

beforeEach(() => {
  ksef.mockClear()
  kolejka.mockClear()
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
  it.each(['suspended', 'closed'])('%s: KSeF nie rusza, wFirma tylko lustro (faktury i korekty null)', async (s) => {
    stan.v = s
    await handlers[KSEF_WYSYLKA_JOB]!(db, null, ctx)
    expect(ksef).not.toHaveBeenCalled()
    await handlers[LUSTRO_WFIRMY_JOB]!(db, null, ctx)
    expect(kolejka).toHaveBeenCalledTimes(1)
    expect(kolejka.mock.calls[0]![1]).toMatchObject({ faktury: null, korekty: null })
    expect(kolejka.mock.calls[0]![1].odczyt).not.toBeNull()
  })

  it.each([null, 'active', 'past_due', 'trial'])('%s: KSeF i faktury wFirmy jak dotąd', async (s) => {
    stan.v = s
    await handlers[KSEF_WYSYLKA_JOB]!(db, null, ctx)
    expect(ksef).toHaveBeenCalledTimes(1)
    await handlers[LUSTRO_WFIRMY_JOB]!(db, null, ctx)
    expect(kolejka.mock.calls[0]![1].faktury).not.toBeNull()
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
