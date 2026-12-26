// „Gabaryty paczek”: akcje zapisu i „Przywróć domyślne”. Uprawnienie `ustawienia` (jak inne ustawienia przewoźników)
// sprawdzane przed odczytem formularza, zła lista nie dotyka bazy, zapis zostawia ślad w historii zmian (AuditLog) z
// wpisami przed i po, brak zmian = bez zapisu i bez wpisu w historii. Baza: atrapa transakcji (bez Postgresa).
import { beforeEach, describe, expect, it, vi } from 'vitest'

const stan = vi.hoisted(() => ({
  uprawnienia: ['ustawienia'] as string[],
  wymagane: [] as string[],
  settings: {} as Record<string, unknown>,
  zapisy: [] as unknown[],
  idFirmy: [] as unknown[],
  historia: [] as { entity: string; entityId: string; actorId: string; before: unknown; after: unknown }[],
  odswiezone: [] as string[],
  padnij: false,
}))

vi.mock('server-only', () => ({}))
vi.mock('next/cache', () => ({ revalidatePath: (p: string) => stan.odswiezone.push(p) }))
vi.mock('@/lib/panel/kontekst', () => ({
  requirePermission: async (u: string) => {
    stan.wymagane.push(u)
    if (!stan.uprawnienia.includes(u)) throw new Error('NEXT_NOT_FOUND')
    const tx = {
      $queryRaw: async (_s: TemplateStringsArray, ...w: unknown[]) => {
        stan.idFirmy.push(...w)
        return [{ settings: stan.settings }]
      },
      organization: {
        update: async (a: { where: { id: string }; data: { settings: Record<string, unknown> } }) => {
          stan.idFirmy.push(a.where.id)
          stan.zapisy.push(a.data.settings)
          stan.settings = a.data.settings
        },
      },
      auditLog: { create: async (a: { data: (typeof stan.historia)[number] }) => void stan.historia.push(a.data) },
    }
    return {
      db: {
        $transaction: async <T,>(fn: (t: typeof tx) => Promise<T>) => {
          if (stan.padnij) throw new Error('baza')
          return fn(tx)
        },
      },
      user: { id: 'u-1', name: 'Biuro' },
      organization: { organizationId: 'org-1' },
      permissions: new Set(stan.uprawnienia),
    }
  },
}))

const { zapiszGabaryty, przywrocDomyslneGabaryty } = await import('./akcje')

const form = (wiersze: unknown) => {
  const f = new FormData()
  f.set('wiersze', typeof wiersze === 'string' ? wiersze : JSON.stringify(wiersze))
  return f
}

describe('akcje ekranu „Gabaryty paczek”', () => {
  beforeEach(() => {
    stan.uprawnienia = ['ustawienia']
    stan.wymagane = []
    stan.settings = { faktury: { program: 'x' } }
    stan.zapisy = []
    stan.idFirmy = []
    stan.historia = []
    stan.odswiezone = []
    stan.padnij = false
  })

  it('zapis: wpisy w ustawieniach firmy (reszta nietknięta), historia zmian przed/po, odświeżenie ekranu', async () => {
    const w = await zapiszGabaryty({}, form([
      { gabaryt: 'INPOST_A', metoda: '', nazwa: 'Mała', wymiary: ['', '', ''], waga: '2,5', wylaczony: false },
      { gabaryt: 'ALLEGRO_A', metoda: 'One Box', zMetoda: true, nazwa: '', wymiary: ['10', '38', '64'], waga: '', wylaczony: false },
    ]))
    expect(w).toMatchObject({ ok: true, komunikat: expect.stringMatching(/^Zapisano gabaryty/) })
    const po = [
      { gabaryt: 'INPOST_A', metoda: null, nazwa: 'Mała', wagaMaxKg: 2.5 },
      { gabaryt: 'ALLEGRO_A', metoda: 'One Box', wymiaryCm: [10, 38, 64], wylaczony: false },
    ]
    expect(w.wpisy).toEqual(po)
    expect(stan.zapisy).toEqual([{ faktury: { program: 'x' }, gabaryty: { wpisy: po } }])
    expect(stan.historia).toEqual([{ entity: 'Organization.gabaryty', entityId: 'org-1', actorId: 'u-1', before: { wpisy: [] }, after: { wpisy: po } }])
    expect(stan.odswiezone).toEqual(['/ustawienia/przewoznicy/gabaryty'])
    expect(stan.wymagane).toEqual(['ustawienia'])
    expect(stan.idFirmy).toEqual(['org-1', 'org-1']) // blokada wiersza i zapis na firmie z kontekstu
  })

  it('cudze id firmy w formularzu nic nie zmienia: odczyt, zapis i historia zostają przy firmie z kontekstu', async () => {
    const f = form([{ gabaryt: 'INPOST_A', metoda: '', nazwa: 'Mała', wymiary: ['', '', ''], waga: '', wylaczony: false }])
    f.set('organizationId', 'org-obca')
    f.set('organization', 'org-obca')
    const w = await zapiszGabaryty({}, f)
    expect(w).toMatchObject({ ok: true })
    expect(stan.idFirmy).toEqual(['org-1', 'org-1'])
    expect(stan.historia.map((x) => x.entityId)).toEqual(['org-1'])
  })

  it('bez uprawnienia `ustawienia`: odmowa przed czymkolwiek, baza nietknięta (obie akcje)', async () => {
    stan.uprawnienia = ['pakowanie.stanowisko']
    await expect(zapiszGabaryty({}, form([{ gabaryt: 'INPOST_A', nazwa: 'X' }]))).rejects.toThrow('NEXT_NOT_FOUND')
    await expect(przywrocDomyslneGabaryty({}, new FormData())).rejects.toThrow('NEXT_NOT_FOUND')
    expect(stan.zapisy).toEqual([])
    expect(stan.historia).toEqual([])
  })

  it('zła lista: powód po polsku, bez zapisu i bez historii', async () => {
    for (const [wiersze, re] of [
      [[{ gabaryt: 'INPOST_A', wymiary: ['8', '', '64'] }], /trzy liczby całkowite/],
      [[{ gabaryt: 'INPOST_A', waga: '-2' }], /limit wagi/],
      [[{ gabaryt: 'INPOST_A', waga: '30' }], /przewoźnik przyjmuje najwyżej 25 kg/],
      [[{ gabaryt: 'ALLEGRO_A', zMetoda: true, metoda: '', nazwa: 'A' }], /wpisz metodę dostawy/],
      [[{ gabaryt: 'NIE_MA', nazwa: 'X' }], /wybierz gabaryt/],
      ['{nie json', /odśwież stronę/],
      [{ wiersze: 1 }, /odśwież stronę/],
      ['x'.repeat(200_001), /odśwież stronę/],
    ] as const) {
      const w = await zapiszGabaryty({}, form(wiersze))
      expect(w, String(re)).toMatchObject({ ok: false, komunikat: expect.stringMatching(re) })
    }
    expect(stan.zapisy).toEqual([])
    expect(stan.historia).toEqual([])
  })

  it('bez zmian: „Nic się nie zmieniło”, bez zapisu i bez wpisu w historii', async () => {
    stan.settings = { gabaryty: { wpisy: [{ gabaryt: 'DPD', metoda: null, wylaczony: true }] } }
    const w = await zapiszGabaryty({}, form([{ gabaryt: 'DPD', metoda: '', nazwa: '', waga: '', wylaczony: true }]))
    expect(w).toMatchObject({ ok: true, komunikat: 'Nic się nie zmieniło.' })
    expect(stan.zapisy).toEqual([])
    expect(stan.historia).toEqual([])
  })

  it('„Przywróć domyślne”: pusta lista, historia z wpisami sprzed przywrócenia', async () => {
    const przed = [{ gabaryt: 'INPOST_B', metoda: null, nazwa: 'Średnia' }]
    stan.settings = { gabaryty: { wpisy: przed } }
    const w = await przywrocDomyslneGabaryty({}, new FormData())
    expect(w).toMatchObject({ ok: true, komunikat: expect.stringMatching(/^Przywrócono/), wpisy: [] })
    expect(stan.historia).toEqual([{ entity: 'Organization.gabaryty', entityId: 'org-1', actorId: 'u-1', before: { wpisy: przed }, after: { wpisy: [] } }])
  })

  it('błąd bazy: komunikat „spróbuj ponownie”, bez szczegółów błędu', async () => {
    stan.padnij = true
    const err = vi.spyOn(console, 'error').mockImplementation(() => {})
    const w = await zapiszGabaryty({}, form([{ gabaryt: 'INPOST_A', nazwa: 'Mała' }]))
    expect(w).toEqual({ ok: false, komunikat: 'Nie udało się zapisać, spróbuj ponownie' })
    expect(err).toHaveBeenCalledWith('[gabaryty] zapis ustawień:', 'Error')
    err.mockRestore()
  })
})
