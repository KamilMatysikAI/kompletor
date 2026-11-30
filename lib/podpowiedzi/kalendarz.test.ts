// dopasowanie okna rok temu (364 dni, kotwice świąt ruchomych i stałych dat) i okna podpowiedzi.
import { describe, expect, it } from 'vitest'
import { blackFriday, dopasujOkno, kotwiceRoku, PRZESUNIECIE_TYGODNIOWE } from './kalendarz'
import { oknaPodpowiedzi } from './dane'

const dzienTygodnia = (d: string) => new Date(`${d}T00:00:00Z`).getUTCDay()

describe('kalendarz podpowiedzi', () => {
  it('Black Friday: piątek po czwartym czwartku listopada', () => {
    expect(blackFriday(2025)).toBe('2025-11-28')
    expect(blackFriday(2026)).toBe('2026-11-27')
    expect(blackFriday(2024)).toBe('2024-11-29')
    expect(dzienTygodnia(blackFriday(2030))).toBe(5)
  })

  it('okno bez kotwic: 364 dni wcześniej, ten sam dzień tygodnia', () => {
    const w = dopasujOkno('2026-09-07', '2026-09-20')
    expect(w).toMatchObject({ przesuniecie: PRZESUNIECIE_TYGODNIOWE, od: '2025-09-08', do: '2025-09-21', przyblizony: false, kotwice: [] })
    expect(dzienTygodnia(w.od)).toBe(dzienTygodnia('2026-09-07'))
  })

  it('Wielkanoc: okno przesuwa się o różnicę dat świąt (2026 ↔ 2025 = 350 dni)', () => {
    const w = dopasujOkno('2026-03-30', '2026-04-08')
    expect(w.kotwice.map((k) => k.nazwa)).toEqual(['Wielkanoc'])
    expect(w.przesuniecie).toBe(350)
    expect(w).toMatchObject({ od: '2025-04-14', do: '2025-04-23', przyblizony: false })
    // Wielkanoc 2025 = 20.04 leży w oknie rok temu na tej samej pozycji
    expect(w.od <= '2025-04-20' && '2025-04-20' <= w.do).toBe(true)
  })

  it('stała data: Walentynki trafiają na Walentynki (365 dni, a przez 29 lutego 366)', () => {
    expect(dopasujOkno('2027-02-08', '2027-02-14')).toMatchObject({ przesuniecie: 365, od: '2026-02-08', do: '2026-02-14' })
    // 2026: Tłusty Czwartek (12.02, 350 dni) i Walentynki (365) w jednym oknie = przybliżony, 364
    expect(dopasujOkno('2026-02-08', '2026-02-14')).toMatchObject({ przesuniecie: 364, przyblizony: true })
    // 14.02.2028 → 14.02.2029 obejmuje 29.02.2028
    expect(dopasujOkno('2029-02-10', '2029-02-16').przesuniecie).toBe(366)
    expect(dopasujOkno('2028-03-02', '2028-03-08')).toMatchObject({ przesuniecie: 366, od: '2027-03-02', do: '2027-03-08' })
  })

  it('koniec listopada: Black Friday, Cyber Monday i Mikołajki w obu oknach (różnica 1 dnia) = 364, nie przybliżony', () => {
    expect(dopasujOkno('2026-11-23', '2026-12-01')).toMatchObject({ przesuniecie: 364, przyblizony: false })
    const w = dopasujOkno('2026-11-25', '2026-12-08')
    expect(w.kotwice.map((k) => k.nazwa)).toEqual(['Black Friday', 'Cyber Monday', 'Mikołajki'])
    expect(w.kotwiceRokTemu).toEqual(['Black Friday', 'Cyber Monday', 'Mikołajki'])
    expect(w).toMatchObject({ przesuniecie: 364, przyblizony: false, uwaga: null, od: '2025-11-26', do: '2025-12-09' })
  })

  it('święto ruchome tylko w oknie rok temu = przybliżony z nazwą (07.04.2026, 04.05.2026, 01.04.2027)', () => {
    // szczyt 7–20.04.2026: Wielkanoc 2026 (5.04) już minęła, rok temu 8–21.04.2025 obejmuje Wielkanoc 2025 (20.04)
    const a = dopasujOkno('2026-04-07', '2026-04-20')
    expect(a).toMatchObject({ przesuniecie: 364, od: '2025-04-08', do: '2025-04-21', przyblizony: true, kotwiceRokTemu: ['Wielkanoc'] })
    expect(a.uwaga).toBe('rok temu porównywane okno obejmowało: Wielkanoc, a tegoroczne nie')
    // okno bieżące 6.04–3.05.2026 (dzień po Wielkanocy) wobec 7.04–4.05.2025 (cały szczyt przed Wielkanocą 2025)
    expect(dopasujOkno('2026-04-06', '2026-05-03')).toMatchObject({ przesuniecie: 364, przyblizony: true, kotwiceRokTemu: ['Wielkanoc'] })
    // szczyt 1–14.04.2027: Wielkanoc 2027 (28.03) poza oknem, 2–15.04.2026 obejmuje Wielkanoc 2026
    expect(dopasujOkno('2027-04-01', '2027-04-14')).toMatchObject({ przyblizony: true, kotwiceRokTemu: ['Wielkanoc'] })
    // odwrotnie: święto tylko w tegorocznym oknie
    const b = dopasujOkno('2026-02-08', '2026-02-14')
    expect(b.uwaga).toContain('tegoroczne okno obejmuje: Tłusty Czwartek')
  })

  it('okno bez kotwic po obu stronach = 364, nie przybliżony', () => {
    expect(dopasujOkno('2026-09-07', '2026-09-20')).toMatchObject({ przyblizony: false, uwaga: null, kotwiceRokTemu: [] })
  })

  it('okno przez Nowy Rok bierze kotwice z obu lat', () => {
    const w = dopasujOkno('2026-12-28', '2027-01-03')
    expect(w.kotwice.map((k) => k.nazwa)).toEqual(['Sylwester'])
    expect(w.przesuniecie).toBe(365)
  })

  it('kotwice roku posortowane, bez nazw firmowych', () => {
    const k = kotwiceRoku(2026)
    expect(k.map((x) => x.dzien)).toEqual([...k.map((x) => x.dzien)].sort())
    expect(k.find((x) => x.nazwa === 'Boże Ciało')!.dzien).toBe('2026-06-04')
  })

  it('okna podpowiedzi: dzień odniesienia = wczoraj (czas polski), 28 dni teraz, 14 dni szczytu od dziś', () => {
    // 25.11.2026 00:30 w Warszawie (23:30 UTC dnia poprzedniego)
    const o = oknaPodpowiedzi(new Date('2026-11-24T23:30:00Z'))
    expect(o.dzien).toBe('2026-11-24')
    expect(o.teraz).toEqual({ od: '2026-10-28', do: '2026-11-24' })
    // w oknie Wszystkich Świętych (stała data): 365 dni
    expect(o.kalendarzTeraz.kotwice.map((k) => k.nazwa)).toEqual(['Wszystkich Świętych'])
    expect(o.rokTemu).toEqual({ od: '2025-10-28', do: '2025-11-24' })
    expect(o.szczyt).toEqual({ od: '2026-11-25', do: '2026-12-08' })
    expect(o.szczytRokTemu).toEqual({ od: '2025-11-26', do: '2025-12-09' })
    expect(o.przedSzczytemRokTemu).toEqual({ od: '2025-11-12', do: '2025-11-25' })
    expect(o.kalendarzSzczytu.przyblizony).toBe(false)
  })
})
