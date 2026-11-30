// tempo podpowiedzi przy towarze wytwarzanym na bieżąco: stan na początku i końcu dnia zerowy, a produkt się sprzedaje.
// Dni stanu (stan-dni.ts) z dniami sprzedaży, potem silnik; dane fikcyjne.
import { describe, expect, it } from 'vitest'
import { addDays } from '@/lib/rdzen/kalendarz'
import { dniStanu, type RuchDnia } from './stan-dni'
import { wyliczPodpowiedzi, type ProduktWejscie, type WejsciePodpowiedzi, type ZnacznikiOkna } from './silnik'

const OD = '2026-10-28'
const DNI = Array.from({ length: 28 }, (_, i) => addDays(OD, i))
const ZN: ZnacznikiOkna = { kontaNiepelne: [], bezDanych: false, kalendarzPrzyblizony: false, kanalOdtworzony: false }
const s = (ilosc: number) => ({ ilosc, brutto: ilosc * 10, zamowien: ilosc })

/** Produkt ze stanem odtworzonym z ruchów: `stanTeraz` (dziś, po oknie), ruchy i dni sprzedaży w oknie. */
function produkt(o: { teraz: number; rokTemu: number; stanTeraz: number; ruchy: RuchDnia[]; dniSprzedazy: string[] }): ProduktWejscie {
  const d = dniStanu(DNI, [{ ilosc: 1, stanTeraz: o.stanTeraz, ruchy: o.ruchy }], '2026-10-01', new Set(o.dniSprzedazy))
  return {
    sku: 'TEST-1',
    nazwa: 'Produkt testowy',
    jednostka: 'SZT',
    rodzaj: 'STOCKED',
    aktywny: true,
    kategoria: null,
    teraz: s(o.teraz),
    rokTemu: s(o.rokTemu),
    szczytRokTemu: null,
    przedSzczytemRokTemu: null,
    dostepny: o.stanTeraz,
    dniBezTowaru: d.bezTowaru,
    dniNieznane: d.nieznane,
  }
}

function wej(p: ProduktWejscie): WejsciePodpowiedzi {
  return {
    dzien: '2026-11-24',
    teraz: { od: OD, do: '2026-11-24' },
    rokTemu: { od: '2025-10-28', do: '2025-11-24' },
    szczyt: { od: '2026-11-25', do: '2026-12-08' },
    szczytRokTemu: { od: '2025-11-26', do: '2025-12-09' },
    przedSzczytemRokTemu: { od: '2025-11-12', do: '2025-11-25' },
    znacznikiTeraz: ZN,
    znacznikiSzczytu: ZN,
    dwaLataHistorii: false,
    produkty: [p],
  }
}

// dostawa 122 szt. dziś (po oknie): w oknie stan na granicach dni zerowy, a przyjęcia i wydania dnia się znoszą
const DOSTAWA_DZIS: RuchDnia[] = [{ dzien: '2026-11-25', delta: 122 }]

describe('dni ze sprzedażą a dni bez towaru', () => {
  it('stan zerowy na granicach każdego dnia i sprzedaż codziennie: tempo z całego okna, bez korekty', () => {
    // 2 800 szt. w 28 dni (100 dziennie) wobec 280 szt. rok temu (10 dziennie)
    const przed = wyliczPodpowiedzi(wej(produkt({ teraz: 2800, rokTemu: 280, stanTeraz: 122, ruchy: DOSTAWA_DZIS, dniSprzedazy: [] })))[0]!
    // bez dni sprzedaży (poprzednia reguła): 28 dni „bez towaru”, mianownik 14, tempo ×2
    expect(przed.liczby).toMatchObject({ dniBezTowaru: 28, dniTempa: 14, tempoDzienne: 200, zmianaProcent: 1900 })
    expect(przed.zdanie).toContain('ok. 20 razy więcej; liczone z 14 z 28 dni okna (dni bez towaru: 28)')

    const p = wyliczPodpowiedzi(wej(produkt({ teraz: 2800, rokTemu: 280, stanTeraz: 122, ruchy: DOSTAWA_DZIS, dniSprzedazy: DNI })))[0]!
    expect(p.rodzaj).toBe('wzrost')
    expect(p.liczby).toMatchObject({ dniBezTowaru: 0, dniZTowarem: 28, dniTempa: 28, tempoDzienne: 100, zmianaProcent: 900, zapasDni: 1.2 })
    expect(p.zdanie).toContain('ok. 10 razy więcej)')
    expect(p.zdanie).not.toContain('liczone z')
    expect(p.zdanie).toContain('na ok. 1 dzień')
    expect(p.pewnosc).toMatchObject({ poziom: 'wysoka', znaczniki: [] })
  })

  it('prawdziwa przerwa w dostępności (zero i bez sprzedaży przez 14 dni): korekta o dni bez towaru zostaje', () => {
    // towar skończył się przed oknem; dostawa 500 szt. 11.11, potem 10 szt. dziennie przez 14 dni
    const ruchy: RuchDnia[] = [{ dzien: DNI[14]!, delta: 500 }, ...DNI.slice(14).map((d) => ({ dzien: d, delta: -10 }))]
    const p = wyliczPodpowiedzi(wej(produkt({ teraz: 140, rokTemu: 500, stanTeraz: 360, ruchy, dniSprzedazy: DNI.slice(14) })))[0]!
    // tempo 140 / 14 = 10 dziennie wobec 500 / 28 ≈ 17,9: −44%; bez korekty byłoby −72%
    expect(p.rodzaj).toBe('spadek')
    expect(p.liczby).toMatchObject({ dniBezTowaru: 14, dniZTowarem: 14, dniTempa: 14, tempoDzienne: 10, zmianaProcent: -44 })
    expect(p.zdanie).toContain('liczone z 14 z 28 dni okna (dni bez towaru: 14)')
  })

  it('mieszany: 14 dni wytwarzania na bieżąco ze sprzedażą, 7 dni przerwy bez sprzedaży, 7 dni ze stanem', () => {
    // dni 1–14: stan 0 na granicach, sprzedaż codziennie; dni 15–21: stan 0, bez sprzedaży; 22.: dostawa 300, potem 10 dziennie
    const ruchy: RuchDnia[] = [{ dzien: DNI[21]!, delta: 300 }, ...DNI.slice(21).map((d) => ({ dzien: d, delta: -10 }))]
    const sprzedaz = [...DNI.slice(0, 14), ...DNI.slice(21)]
    const p = wyliczPodpowiedzi(wej(produkt({ teraz: 210, rokTemu: 560, stanTeraz: 230, ruchy, dniSprzedazy: sprzedaz })))[0]!
    // mianownik 28 − 7 = 21: tempo 10 dziennie wobec 20 rok temu, −50%
    expect(p.liczby).toMatchObject({ dniBezTowaru: 7, dniZTowarem: 21, dniTempa: 21, tempoDzienne: 10, zmianaProcent: -50 })
    expect(p.zdanie).toContain('liczone z 21 z 28 dni okna (dni bez towaru: 7)')
  })

  it('okno rok temu: tempo zawsze z całych 28 dni (stanów sprzed roku nie ma), niezależnie od dni bieżących', () => {
    const pelne = wyliczPodpowiedzi(wej(produkt({ teraz: 2800, rokTemu: 280, stanTeraz: 122, ruchy: DOSTAWA_DZIS, dniSprzedazy: DNI })))[0]!
    const przerwa = wyliczPodpowiedzi(wej(produkt({ teraz: 1400, rokTemu: 280, stanTeraz: 122, ruchy: DOSTAWA_DZIS, dniSprzedazy: DNI.slice(14) })))[0]!
    // rok temu 280 / 28 = 10 dziennie w obu; teraz 100 dziennie (pełne okno) i 1 400 / 14 = 100 dziennie (przerwa)
    expect(pelne.liczby.zmianaProcent).toBe(900)
    expect(przerwa.liczby).toMatchObject({ dniBezTowaru: 14, dniTempa: 14, zmianaProcent: 900 })
  })
})
