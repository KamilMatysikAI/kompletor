import type { Prisma } from '@prisma/client'
import { describe, expect, it, vi } from 'vitest'
import { katalogNalezny, parseUstawieniaFakturowni, SEKRET_DOMENA, SEKRET_TOKEN } from '@/lib/fakturownia/ustawienia'
import { fakturowniaZFormularza, zapiszFakturownieTx } from '@/lib/fakturownia/zapis'

const start = new Date('2026-12-08T10:00:00Z')
const stare = { magazynId: 1, produkty: ['a'], rezerwacje: true, rezerwacjeOd: start.toISOString(), suchyPrzebieg: false }

function zapisz(zakres: 'pelny' | 'wybrane', stan: { pelnyKatalog?: boolean; otwarte?: boolean; produkty?: string } = {}) {
  const form = new FormData()
  form.set('fakturowniaPole', 'tak')
  form.set('fakturownia.zakres', zakres)
  form.set('fakturownia.magazynId', '1')
  form.set('fakturownia.produkty', stan.produkty ?? ' A ')
  form.set('fakturownia.rezerwacje', 'tak')
  form.set('fakturownia.tryb', 'zapis')
  const tx = {
    fakturowniaRezerwacja: { count: vi.fn().mockResolvedValue(stan.otwarte ? 1 : 0) },
    fakturowniaDokument: { count: vi.fn().mockResolvedValue(0) },
    integrationSecret: { findMany: vi.fn().mockResolvedValue([{ name: SEKRET_DOMENA }, { name: SEKRET_TOKEN }]) },
    auditLog: { create: vi.fn().mockResolvedValue({}) },
  } as unknown as Prisma.TransactionClient
  return zapiszFakturownieTx(tx, fakturowniaZFormularza(form)!, {
    dotychczasowe: { fakturownia: { ...stare, pelnyKatalog: stan.pelnyKatalog ?? false } },
    organizationId: 'test', actorId: 'test', env: {}, tenSamProgram: true,
    teraz: async () => new Date('2026-12-12T10:00:00Z'),
  })
}

describe('zakres katalogu Fakturowni', () => {
  it('uruchamia synchronizację pełnego katalogu z pustą listą SKU', () => {
    const fakturownia = { magazynId: 1, stany: true, ceny: true, cennikId: 2, cennikKlucz: 'detal' }
    expect(katalogNalezny(parseUstawieniaFakturowni({ fakturownia }), {}, start)).toEqual({ stany: false, ceny: false })
    expect(katalogNalezny(parseUstawieniaFakturowni({ fakturownia: { ...fakturownia, pelnyKatalog: true } }), {}, start)).toEqual({ stany: true, ceny: true })
  })

  it('zachowuje listę wybranych SKU i datę włączenia rezerwacji po zmianie zakresu', async () => {
    await expect(zapisz('pelny')).resolves.toMatchObject({
      zmiana: true,
      ustawienia: { produkty: ['a'], pelnyKatalog: true, rezerwacjeOd: start.toISOString() },
    })
    await expect(zapisz('wybrane', { pelnyKatalog: true })).resolves.toMatchObject({
      zmiana: true,
      ustawienia: { produkty: ['a'], rezerwacjeOd: start.toISOString() },
    })
    expect((await zapisz('wybrane', { pelnyKatalog: true })).ustawienia.pelnyKatalog).toBeUndefined()
    await expect(zapisz('pelny', { produkty: '' })).resolves.toMatchObject({ ustawienia: { produkty: [] } })
    await expect(zapisz('wybrane', { produkty: '' })).rejects.toThrow('Podaj kody SKU')
  })

  it('chroni otwarte rezerwacje przy każdej zmianie zakresu i usunięciu wybranego SKU', async () => {
    await expect(zapisz('pelny', { otwarte: true })).rejects.toThrow('Rozlicz otwarte rezerwacje')
    await expect(zapisz('wybrane', { pelnyKatalog: true, otwarte: true })).rejects.toThrow('Rozlicz otwarte rezerwacje')
    await expect(zapisz('wybrane', { otwarte: true, produkty: 'B' })).rejects.toThrow('Rozlicz otwarte rezerwacje')
  })
})
