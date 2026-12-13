// „Napisz do klienta” przy zawieszonym koncie hostingu: klient tylko do odczytu odrzuca zapis wiadomości
// (`ZapisWstrzymanyError`), a akcja wraca na kartę z komunikatem zamiast błędu 500 (w `app/` nie ma `error.tsx`).
// Inny błąd leci dalej bez zmian. Bez bazy: wysyłka i nawigacja z atrap.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { KOMUNIKAT_ZAPISU_WSTRZYMANEGO, ZapisWstrzymanyError } from '@/lib/db'

const stan = vi.hoisted(() => ({
  odswiezone: [] as string[],
  naKarte: [] as unknown[],
  blad: null as Error | null,
}))

vi.mock('server-only', () => ({}))
vi.mock('next/cache', () => ({ revalidatePath: (p: string) => stan.odswiezone.push(p) }))
vi.mock('next/navigation', () => ({
  redirect: (adres: string) => {
    throw Object.assign(new Error('NEXT_REDIRECT'), { adres })
  },
}))
vi.mock('@/lib/panel/kontekst', () => ({
  requirePermission: async () => ({ db: {}, user: { id: 'u-1', name: 'Biuro' }, organization: { organizationId: 'org-1' }, permissions: new Set(['zamowienia.wiadomosci']) }),
}))
vi.mock('@/lib/karta/komunikaty-serwer', () => ({
  naKarte: async (id: string, w: unknown, kotwica: string) => {
    stan.naKarte.push(w)
    return `/zamowienia/${id}${kotwica}`
  },
}))
vi.mock('@/lib/wiadomosci/wysylka', () => ({
  wyslijWiadomosc: async () => {
    if (stan.blad) throw stan.blad
    return { ok: true, stan: 'SENT', maska: 'j***@example.test' }
  },
  podgladWiadomosci: async () => ({ ok: false, blad: 'nie dotyczy' }),
}))

const { wyslijWiadomoscKarta } = await import('./akcje-wiadomosci')

const ID = 'cmzamowienie00000000001'
function form(): FormData {
  const f = new FormData()
  f.set('zamowienie', ID)
  f.set('klucz', 'k'.repeat(32))
  f.set('temat', 'Paczka')
  f.set('tresc', 'Dzień dobry')
  return f
}
async function adresPoAkcji(): Promise<string> {
  try {
    await wyslijWiadomoscKarta(form())
  } catch (e) {
    const adres = (e as { adres?: string }).adres
    if (adres) return adres
    throw e
  }
  throw new Error('oczekiwano przekierowania')
}

describe('wyslijWiadomoscKarta przy zawieszonym koncie', () => {
  beforeEach(() => {
    stan.odswiezone = []
    stan.naKarte = []
    stan.blad = null
  })

  it('ZapisWstrzymanyError: powrót na kartę z komunikatem zawieszenia, bez błędu 500', async () => {
    stan.blad = new ZapisWstrzymanyError()
    expect(await adresPoAkcji()).toBe(`/zamowienia/${ID}#wiadomosci`)
    expect(stan.naKarte).toEqual([{ blad: KOMUNIKAT_ZAPISU_WSTRZYMANEGO }])
    expect(stan.odswiezone).toEqual([`/zamowienia/${ID}`])
  })

  it('wysłane: komunikat sukcesu jak dotąd', async () => {
    expect(await adresPoAkcji()).toBe(`/zamowienia/${ID}#wiadomosci`)
    expect(stan.naKarte).toEqual([{ ok: 'wiadomosc.wyslana' }])
  })

  it('inny błąd leci dalej (bez zamiany na komunikat)', async () => {
    stan.blad = new Error('awaria bazy')
    await expect(wyslijWiadomoscKarta(form())).rejects.toThrow('awaria bazy')
    expect(stan.naKarte).toEqual([])
  })
})
