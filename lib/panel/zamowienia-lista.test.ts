// czyste części listy zamówień v2 — liczniki panelu statusów i filtry z adresu.
import { describe, expect, it } from 'vitest'
import { filtryZ, ileFiltrow, nazwaWidoku, przedrostkiKont, warunekListy, warunkiNumeru, widokZ, zlozLiczniki } from './zamowienia-lista'

describe('zlozLiczniki', () => {
  it('grupy etapu dostają liczniki per przewoźnik, null liczy się jako „bez przewoźnika”', () => {
    const l = zlozLiczniki(
      [
        { status: 'DO_REALIZACJI', carrier: 'DPD', n: 3 },
        { status: 'DO_REALIZACJI', carrier: 'PACZKOMATY', n: 5 },
        { status: 'DO_REALIZACJI', carrier: null, n: 1 },
        { status: 'ZBIERANIE', carrier: 'DPD', n: 2 },
        { status: 'ZEBRANE', carrier: 'DPD', n: 1 },
        { status: 'WYSLANE', carrier: 'DPD', n: 40 },
        { status: 'ODEBRANE', carrier: 'OSOBISTY', n: 2 },
        { status: 'REKLAMACJA', carrier: 'DPD', n: 1 },
        { status: 'DO_WYJASNIENIA', carrier: null, n: 2 },
      ],
      7,
    )
    expect(l.grupy).toMatchObject({ do_realizacji: 9, zebrane: 3, wyslane: 42, problemowe: 3, wszystkie: 57, wymaga: 7, nowe: 0, anulowane: 0 })
    expect(l.przewoznicy.do_realizacji).toEqual({ DPD: 3, PACZKOMATY: 5, BRAK: 1 })
    expect(l.przewoznicy.zebrane).toEqual({ DPD: 3 })
    expect(l.przewoznicy.wyslane).toBeUndefined() // grupa zakończonych bez podziału na kurierów
  })
})

describe('filtryZ', () => {
  it('śmieci z adresu odrzucone, poprawne wartości przechodzą', () => {
    const f = filtryZ({ widok: 'zebrane', status: 'WYSLANE', przewoznik: 'DPD', platnosc: 'PAID', od: '2026-11-01', do: '2026-11-30', faktura: 'chce_bez', kraj: 'de', q: '  48c7 ' })
    expect(f).toMatchObject({ widok: 'zebrane', status: 'WYSLANE', przewoznik: 'DPD', platnosc: 'PAID', od: '2026-11-01', do: '2026-11-30', faktura: 'chce_bez', kraj: 'DE', q: '48c7' })
    expect(ileFiltrow(f)).toBe(7)
    const z = filtryZ({ widok: 'x', status: 'DROP TABLE', przewoznik: 'UPS', platnosc: 'tak', od: '1.11.2026', faktura: 'zawsze', kraj: 'POL' })
    expect(z).toMatchObject({ widok: 'wszystkie', status: undefined, przewoznik: undefined, platnosc: undefined, od: undefined, faktura: undefined, kraj: undefined })
    expect(ileFiltrow(z)).toBe(0)
  })
  it('„Kwota od – do” z adresu: normalizacja, śmieci odrzucone, liczy się do „Filtry (n)”', () => {
    const f = filtryZ({ kwota_od: '100', kwota_do: '201,62 zł' })
    expect(f).toMatchObject({ kwotaOd: '100.00', kwotaDo: '201.62' })
    expect(ileFiltrow(f)).toBe(2)
    expect(filtryZ({ kwota_od: '-5', kwota_do: 'abc' })).toMatchObject({ kwotaOd: undefined, kwotaDo: undefined })
  })
  it('stare widoki z pulpitu dalej działają', () => {
    expect(widokZ('do_spakowania')).toBe('do_spakowania')
    expect(nazwaWidoku('nieoplacone')).toBe('Nieopłacone z rezerwacją')
    expect(nazwaWidoku('do_realizacji')).toBe('Do realizacji')
  })
  it('widok „Czeka na towar” z menu', () => {
    expect(widokZ('czeka_na_towar')).toBe('czeka_na_towar')
    expect(nazwaWidoku('czeka_na_towar')).toBe('Czeka na towar')
  })
})

describe('szukanie po obu numerach (numer na liście i na karcie oraz numer w kanale)', () => {
  it('numer z kanału i numer zamówienia BL', () => {
    expect(warunkiNumeru('165103969')).toEqual([
      { externalId: { contains: '165103969', mode: 'insensitive' } },
      { channelNumber: { contains: '165103969', mode: 'insensitive' } },
      { blOrderId: 165103969 },
    ])
    // numer Empiku (z literą) nie jest numerem BL
    expect(warunkiNumeru(' 40102452771670-A ')).toEqual([
      { externalId: { contains: '40102452771670-A', mode: 'insensitive' } },
      { channelNumber: { contains: '40102452771670-A', mode: 'insensitive' } },
    ])
  })

  it('numer z przedrostkiem kanału przepisany z listy', () => {
    expect(warunkiNumeru('EMP 165103969')).toContainEqual({ blOrderId: 165103969 })
    expect(warunkiNumeru('EMP 165103969')).toContainEqual({ externalId: { contains: 'EMP 165103969', mode: 'insensitive' } })
  })

  it('przedrostek zdejmowany tylko, gdy jest przedrostkiem konta (przegląd D-1)', () => {
    // słowo z nazwy produktu nie jest przedrostkiem: „Kawa 250” nie szuka numeru 250
    expect(warunkiNumeru('Kawa 250')).toEqual([
      { externalId: { contains: 'Kawa 250', mode: 'insensitive' } },
      { channelNumber: { contains: 'Kawa 250', mode: 'insensitive' } },
    ])
    // sklep o nazwie z cyfrą („K2”) i jednoliterowej („X”): numer przepisany z listy jest rozpoznany
    const p = przedrostkiKont([
      { channel: 'WOO', name: 'K2' },
      { channel: 'WOO', name: 'X' },
    ])
    expect(p).toEqual(expect.arrayContaining(['EMP', 'ALG', 'SKL', 'K2', 'X']))
    expect(warunkiNumeru('K2 10457', p)).toContainEqual({ externalId: { contains: '10457', mode: 'insensitive' } })
    expect(warunkiNumeru('x 10457', p)).toContainEqual({ channelNumber: { contains: '10457', mode: 'insensitive' } })
    // ten sam zapis bez konta K2 w firmie: bez zdejmowania
    expect(warunkiNumeru('K2 10457')).toHaveLength(2)
  })

  it('wyszukiwarka listy (warunekListy) zdejmuje przedrostek kont firmy, a nie słowo z frazy', async () => {
    const db = {
      product: { findMany: async () => [] },
      shipment: { findMany: async () => [] },
    } as unknown as Parameters<typeof warunekListy>[0]
    const accs = [{ channel: 'WOO', channelAccountId: '1', name: 'K2', stockMode: 'PRACA', statusMode: 'PRACA', active: true }] as Parameters<typeof warunekListy>[2]
    const numery = async (q: string) => {
      const w = await warunekListy(db, filtryZ({ widok: 'wszystkie', q }), accs)
      return JSON.stringify(w)
    }
    expect(await numery('K2 10457')).toContain('{"externalId":{"contains":"10457","mode":"insensitive"}}')
    expect(await numery('EMP 165103969')).toContain('{"blOrderId":165103969}')
    const kawa = await numery('Kawa 250')
    expect(kawa).not.toContain('"contains":"250"')
    expect(kawa).not.toContain('blOrderId')
  })

  it('liczba spoza zakresu Int, zero i pusta fraza nie trafiają w numer BL', () => {
    expect(warunkiNumeru('9999999999').some((w) => 'blOrderId' in w)).toBe(false)
    expect(warunkiNumeru('0').some((w) => 'blOrderId' in w)).toBe(false)
    expect(warunkiNumeru('   ')).toEqual([])
  })
})
