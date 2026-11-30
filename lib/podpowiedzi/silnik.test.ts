// progi sygnałów (spadek, szczyt, wzrost, brak towaru), minimalny wolumen, produkty bez historii,
// wyłączone, zestawy i cyfrowe, kategorie, znaczniki pewności i kształt podpowiedzi. Dane fikcyjne.
import { describe, expect, it } from 'vitest'
import { PROGI_DOMYSLNE, uwagiOgolne, wyliczPodpowiedzi, type ProduktWejscie, type WejsciePodpowiedzi, type ZnacznikiOkna } from './silnik'

const ZN: ZnacznikiOkna = { kontaNiepelne: [], bezDanych: false, kalendarzPrzyblizony: false, kanalOdtworzony: false }
const s = (ilosc: number, brutto = ilosc * 10, zamowien = ilosc) => ({ ilosc, brutto, zamowien })

function wej(produkty: ProduktWejscie[], over: Partial<WejsciePodpowiedzi> = {}): WejsciePodpowiedzi {
  return {
    dzien: '2026-11-24',
    teraz: { od: '2026-10-28', do: '2026-11-24' },
    rokTemu: { od: '2025-10-28', do: '2025-11-24' },
    szczyt: { od: '2026-11-25', do: '2026-12-08' },
    szczytRokTemu: { od: '2025-11-26', do: '2025-12-09' },
    przedSzczytemRokTemu: { od: '2025-11-12', do: '2025-11-25' },
    znacznikiTeraz: ZN,
    znacznikiSzczytu: ZN,
    dwaLataHistorii: false,
    produkty,
    ...over,
  }
}

function prod(over: Partial<ProduktWejscie> = {}): ProduktWejscie {
  return {
    sku: 'TEST-1',
    nazwa: 'Produkt testowy',
    jednostka: 'SZT',
    rodzaj: 'STOCKED',
    aktywny: true,
    kategoria: null,
    teraz: s(100),
    rokTemu: s(100),
    szczytRokTemu: null,
    przedSzczytemRokTemu: null,
    dostepny: 500,
    dniBezTowaru: 0,
    dniNieznane: 0,
    ...over,
  }
}

const pierwsza = (...a: Parameters<typeof wyliczPodpowiedzi>) => wyliczPodpowiedzi(...a)[0]!
const rodzaje = (w: WejsciePodpowiedzi) => wyliczPodpowiedzi(w).map((p) => p.id)

describe('silnik podpowiedzi', () => {
  it('spadek: próg 30% tempa; 71 szt. wobec 100 = brak sygnału, 70 = sygnał z liczbami, zdaniem i odnośnikiem', () => {
    expect(rodzaje(wej([prod({ teraz: s(71) })]))).toEqual([])
    const p = pierwsza(wej([prod({ teraz: s(70) })]))
    expect(p).toMatchObject({
      id: 'spadek:TEST-1',
      rodzaj: 'spadek',
      obiekt: { typ: 'produkt', sku: 'TEST-1', jednostka: 'SZT' },
      okres: { od: '2026-10-28', do: '2026-11-24' },
      okresRokTemu: { od: '2025-10-28', do: '2025-11-24' },
      liczby: { teraz: { ilosc: 70 }, rokTemu: { ilosc: 100 }, zmianaProcent: -30, dniZTowarem: 28 },
      raport: '/raporty?od=2026-10-28&do=2026-11-24&grupuj=dzien&porownaj=wlasny&porownaj_od=2025-10-28&porownaj_do=2025-11-24',
      waga: 300,
    })
    expect(p.zdanie).toContain('70 szt.')
    expect(p.zdanie).toContain('100 szt.')
    // bez przesunięcia 364 nie ma „tych samych dni tygodnia”
    expect(p.zdanie).toContain('w tym samym okresie rok temu (28.10–24.11.2025)')
    // rzeczy wspólne dla wszystkich (jeden rok, brak stanów sprzed roku) nie obniżają pozycji
    expect(p.pewnosc).toEqual({ poziom: 'wysoka', znaczniki: [], kontaNiepelne: [] })
  })

  it('minimalny wolumen: 19 szt. albo 4 zamówienia rok temu = brak sygnału; produkt na wagę: próg 2 kg', () => {
    expect(rodzaje(wej([prod({ rokTemu: s(19), teraz: s(0) })]))).toEqual([])
    expect(rodzaje(wej([prod({ rokTemu: s(100, 1000, 4), teraz: s(0) })]))).toEqual([])
    expect(rodzaje(wej([prod({ jednostka: 'KG', rokTemu: s(1999, 100, 10), teraz: s(0) })]))).toEqual([])
    const p = pierwsza(wej([prod({ jednostka: 'KG', rokTemu: s(5000, 500, 10), teraz: s(1000, 100, 3) })]))
    expect(p.id).toBe('spadek:TEST-1')
    expect(p.zdanie).toContain('5 kg')
  })

  it('dni bez towaru nie liczą się jako spadek popytu: tempo z dni z towarem', () => {
    // 50 szt. w 14 dniach z towarem = tempo 100/28 dni, czyli bez spadku
    expect(rodzaje(wej([prod({ teraz: s(50), dniBezTowaru: 14 })]))).toEqual([])
    // ta sama sprzedaż bez dni bez towaru = spadek 50%
    expect(rodzaje(wej([prod({ teraz: s(50) })]))).toEqual(['spadek:TEST-1'])
  })

  it('za mało dni z towarem: zamiast spadku „brak towaru”, gdy towaru nadal nie ma; z dostawą = cisza', () => {
    const p = pierwsza(wej([prod({ teraz: s(10), dniBezTowaru: 20, dostepny: 0 })]))
    expect(p).toMatchObject({ id: 'brak_towaru:TEST-1', rodzaj: 'brak_towaru', liczby: { dniBezTowaru: 20, dniZTowarem: 8 } })
    expect(p.zdanie).toContain('to brak towaru, nie spadek popytu')
    expect(rodzaje(wej([prod({ teraz: s(10), dniBezTowaru: 20, dostepny: 40 })]))).toEqual([])
  })

  it('do 7 dni ze stanem nieznanym: tempo z całego okna minus dni bez towaru, pewność obniżona; dni nieznane nie są „z towarem”', () => {
    const p = pierwsza(wej([prod({ teraz: s(50), dniNieznane: 5 })]))
    expect(p.pewnosc.znaczniki).toContain('stan_nieznany_dni')
    expect(p.liczby).toMatchObject({ dniTempa: 28, dniZTowarem: 23, historiaStanowNiepelna: false })
  })

  it('szczyt: ≥ 1,5× okna przed nim rok temu i ≥ 2× obecnego tempa; prognoza z trendem, brakująca liczba', () => {
    // teraz 28 szt. / 28 dni = 1/dzień, czyli 14 na okno szczytu; rok temu przed szczytem 40, szczyt 100
    const base = { teraz: s(28), rokTemu: s(28), szczytRokTemu: s(100, 2000, 60), przedSzczytemRokTemu: s(40), dostepny: 30 }
    const p = pierwsza(wej([prod(base)]))
    expect(p).toMatchObject({
      id: 'szczyt:TEST-1',
      okres: { od: '2026-11-25', do: '2026-12-08' },
      okresRokTemu: { od: '2025-11-26', do: '2025-12-09' },
      liczby: { trend: 1, prognoza: 100, brakuje: 70, przedSzczytemRokTemu: { ilosc: 40 } },
      raport: '/raporty?od=2025-11-26&do=2025-12-09&grupuj=dzien&porownaj=wlasny&porownaj_od=2025-11-12&porownaj_do=2025-11-25',
    })
    // szacunek, nie polecenie
    expect(p.zdanie).toContain('szacunek na 25.11–8.12: ok. 100 szt. (rok temu × obecny trend ×1); dostępne 30 szt., ok. 70 szt. mniej niż szacunek.')
    expect(p.zdanie).not.toMatch(/przygotuj/i)
    // trend nieznany (za mała sprzedaż teraz): wprost „bez korekty trendu”
    expect(pierwsza(wej([prod({ ...base, teraz: s(5), rokTemu: s(5) })])).zdanie).toContain('(bez korekty trendu: za mała sprzedaż do porównania)')
    // kalendarz przybliżony (np. Wielkanoc tylko w oknie rok temu) = brak sygnału szczytu
    expect(rodzaje(wej([prod(base)], { znacznikiSzczytu: { ...ZN, kalendarzPrzyblizony: true, kalendarzUwaga: 'rok temu porównywane okno obejmowało: Wielkanoc, a tegoroczne nie' } }))).toEqual([])
    // 1,5×: 67 szt. przed szczytem = za mało wzrostu
    expect(rodzaje(wej([prod({ ...base, przedSzczytemRokTemu: s(67) })]))).toEqual([])
    // 2× tempa: teraz 98 szt. (49 na okno szczytu × 2 = 98 ≤ 100) jest, 102 szt. (102 > 100) nie
    expect(rodzaje(wej([prod({ ...base, teraz: s(98), rokTemu: s(98) })]))).toContain('szczyt:TEST-1')
    expect(rodzaje(wej([prod({ ...base, teraz: s(102), rokTemu: s(102) })]))).not.toContain('szczyt:TEST-1')
  })

  it('szczyt: trend przycięty do 0,5–1,5; produkt cyfrowy bez „brakuje”; bez danych sprzed roku = cisza', () => {
    const base = { teraz: s(20), rokTemu: s(100), szczytRokTemu: s(200), przedSzczytemRokTemu: s(20), dostepny: 0 }
    const sz = wyliczPodpowiedzi(wej([prod(base)])).find((x) => x.rodzaj === 'szczyt')!
    expect(sz.liczby).toMatchObject({ trend: 0.5, prognoza: 100, brakuje: 100 })
    const cyfr = wyliczPodpowiedzi(wej([prod({ ...base, rodzaj: 'DIGITAL', dostepny: null })])).find((x) => x.rodzaj === 'szczyt')!
    expect(cyfr.liczby.brakuje).toBeNull()
    expect(rodzaje(wej([prod(base)], { znacznikiSzczytu: { ...ZN, bezDanych: true } })).filter((x) => x.startsWith('szczyt'))).toEqual([])
  })

  it('wzrost: ≥ 30% i zapas < 21 dni; z dużym zapasem cisza', () => {
    // 140 szt. / 28 dni = 5/dzień; dostępne 50 = 10 dni
    const p = pierwsza(wej([prod({ teraz: s(140), rokTemu: s(100), dostepny: 50 })]))
    expect(p).toMatchObject({ id: 'wzrost:TEST-1', liczby: { zmianaProcent: 40, zapasDni: 10 } })
    expect(p.zdanie).toContain('na ok. 10 dni')
    expect(rodzaje(wej([prod({ teraz: s(140), rokTemu: s(100), dostepny: 105 })]))).toEqual([])
    expect(rodzaje(wej([prod({ teraz: s(129), rokTemu: s(100), dostepny: 10 })]))).toEqual([])
  })

  it('niepełna historia stanów: tempo z całego okna, krotność zamiast procentu ponad 500%, zapas w dniach bez „0 dni”', () => {
    // 2 952 szt. w 28 dni wobec 295 szt. rok temu, stan znany tylko z ostatnich 5 dni, dostępne 122 szt.
    const p = pierwsza(wej([prod({ teraz: s(2952, 29520, 300), rokTemu: s(295, 2950, 40), dostepny: 122, dniNieznane: 23 })]))
    expect(p).toMatchObject({ id: 'wzrost:TEST-1', liczby: { zmianaProcent: 900.7, dniTempa: 28, dniZTowarem: 5, dniNieznane: 23, tempoDzienne: 105.4, zapasDni: 1.2, historiaStanowNiepelna: true } })
    expect(p.zdanie).toContain('ok. 10 razy więcej')
    expect(p.zdanie).not.toContain('%')
    expect(p.zdanie).toContain('na ok. 1 dzień')
    expect(p.zdanie).toContain('stan magazynu znany tylko z 5 z 28 dni')
    expect(p.pewnosc.znaczniki).toContain('historia_stanow_niepelna')
    expect(p.pewnosc.znaczniki).not.toContain('malo_dni_z_towarem')
    expect(p.pewnosc.poziom).toBe('niska')
    // zapas poniżej dnia: „na mniej niż dzień”
    const m = pierwsza(wej([prod({ teraz: s(2952, 29520, 300), rokTemu: s(295, 2950, 40), dostepny: 50, dniNieznane: 23 })]))
    expect(m.zdanie).toContain('na mniej niż dzień')
    expect(m.zdanie).not.toMatch(/0 dni/)
    // wzrost do 500%: procent zostaje w zdaniu; 2–4 dni zapasu: „dni”
    const w = pierwsza(wej([prod({ teraz: s(400), rokTemu: s(100), dostepny: 40 })]))
    expect(w.zdanie).toContain('tempo +300%')
    expect(w.zdanie).toContain('na ok. 2 dni')
  })

  it('niepełna historia stanów: dni nieznane nie dają „brak towaru”; spadek mówi, że może wynikać z braku towaru', () => {
    // stan znany z 5 dni i przez nie zerowy: za mało, żeby nazwać to brakiem towaru w całym oknie
    const p = pierwsza(wej([prod({ teraz: s(10), dostepny: 0, dniNieznane: 23, dniBezTowaru: 5 })]))
    expect(p.rodzaj).toBe('spadek')
    expect(p.liczby).toMatchObject({ dniTempa: 23, dniZTowarem: 0, dniBezTowaru: 5, historiaStanowNiepelna: true })
    expect(p.zdanie).toContain('liczone z 23 z 28 dni okna (dni bez towaru: 5)')
    expect(p.zdanie).toContain('może wynikać też z braku towaru')
    expect(p.pewnosc.znaczniki).toContain('historia_stanow_niepelna')
    // do 7 dni nieznanych: korekta o dni bez towaru zostaje, znacznik średni
    const k = pierwsza(wej([prod({ teraz: s(50), dniNieznane: 7, dniBezTowaru: 7 })]))
    expect(k.liczby).toMatchObject({ dniTempa: 21, dniZTowarem: 14, historiaStanowNiepelna: false })
    expect(k.pewnosc.znaczniki).toContain('stan_nieznany_dni')
    expect(k.pewnosc.znaczniki).not.toContain('historia_stanow_niepelna')
  })

  it('mianownik tempa najmniej 14 dni: pełna historia i 27 dni bez towaru nie dają absurdalnej krotności', () => {
    const p = pierwsza(wej([prod({ teraz: s(2952, 29520, 300), rokTemu: s(295, 2950, 40), dostepny: 122, dniBezTowaru: 27 })]))
    expect(p).toMatchObject({ id: 'wzrost:TEST-1', liczby: { dniTempa: 14, dniZTowarem: 1, dniNieznane: 0, tempoDzienne: 210.9, zmianaProcent: 1901.4, zapasDni: 0.6, historiaStanowNiepelna: false } })
    expect(p.liczby.zmianaProcent!).toBeLessThan(10_000)
    expect(p.zdanie).toContain('ok. 20 razy więcej; liczone z 14 z 28 dni okna (dni bez towaru: 27)')
    expect(p.zdanie).toContain('na mniej niż dzień')
    expect(p.zdanie).not.toContain('280 razy')
    expect(p.zdanie).not.toMatch(/\d{5}/)
  })

  it('próg dni nieznanych nie zmienia liczb: 7 i 8 dni nieznanych przy 20 bez towaru dają to samo tempo', () => {
    const base = { teraz: s(2952, 29520, 300), rokTemu: s(295, 2950, 40), dostepny: 122, dniBezTowaru: 20 }
    const a = pierwsza(wej([prod({ ...base, dniNieznane: 7 })]))
    const b = pierwsza(wej([prod({ ...base, dniNieznane: 8 })]))
    expect(a.id).toBe('wzrost:TEST-1')
    expect(b.id).toBe('wzrost:TEST-1')
    for (const k of ['dniTempa', 'tempoDzienne', 'zmianaProcent', 'zapasDni'] as const) expect(b.liczby[k], k).toBe(a.liczby[k])
    expect(a.liczby).toMatchObject({ dniTempa: 14, zmianaProcent: 1901.4, historiaStanowNiepelna: false })
    expect(b.liczby.historiaStanowNiepelna).toBe(true)
    expect(a.waga).toBe(b.waga)
    expect(a.pewnosc.znaczniki).toContain('stan_nieznany_dni')
    expect(b.pewnosc.znaczniki).toContain('historia_stanow_niepelna')
    expect(b.zdanie).toContain('Uwaga: stan magazynu znany tylko z 20 z 28 dni; dni o nieznanym stanie liczone jak dni z towarem.')
    expect(b.zdanie).not.toContain('z całego okna')
  })

  it('spadek przy 7 i 8 dniach nieznanych i 14 bez towaru: ten sam wynik po obu stronach progu', () => {
    // 150 szt. / 14 dni = 300 szt. / 28 dni: brak spadku niezależnie od liczby dni nieznanych
    expect(rodzaje(wej([prod({ teraz: s(150), rokTemu: s(300), dniBezTowaru: 14, dniNieznane: 7 })]))).toEqual([])
    expect(rodzaje(wej([prod({ teraz: s(150), rokTemu: s(300), dniBezTowaru: 14, dniNieznane: 8 })]))).toEqual([])
    // 100 szt. / 14 dni: spadek −33,3% po obu stronach progu
    const a = pierwsza(wej([prod({ teraz: s(100), rokTemu: s(300), dniBezTowaru: 14, dniNieznane: 7 })]))
    const b = pierwsza(wej([prod({ teraz: s(100), rokTemu: s(300), dniBezTowaru: 14, dniNieznane: 8 })]))
    expect(a.liczby).toMatchObject({ dniTempa: 14, zmianaProcent: -33.3 })
    expect(b.liczby).toMatchObject({ dniTempa: 14, zmianaProcent: -33.3 })
    expect(a.waga).toBe(b.waga)
  })

  it('brak towaru z dniami nieznanymi: „w pozostałych dniach okna”, znacznik i pewność spójne z historiaStanowNiepelna', () => {
    const p = pierwsza(wej([prod({ teraz: s(30), rokTemu: s(100), dostepny: 0, dniNieznane: 10, dniBezTowaru: 18 })]))
    expect(p).toMatchObject({ rodzaj: 'brak_towaru', liczby: { dniZTowarem: 0, historiaStanowNiepelna: true } })
    expect(p.zdanie).toContain('; w pozostałych dniach okna sprzedano 30 szt.; to brak towaru')
    expect(p.zdanie).not.toContain('w dniach z towarem')
    expect(p.pewnosc).toMatchObject({ poziom: 'niska', znaczniki: ['historia_stanow_niepelna'] })
    // do 7 dni nieznanych: ten sam opis, znacznik średni
    const q = pierwsza(wej([prod({ teraz: s(30), rokTemu: s(100), dostepny: 0, dniNieznane: 5, dniBezTowaru: 18 })]))
    expect(q.zdanie).toContain('w pozostałych dniach okna sprzedano 30 szt.')
    expect(q.pewnosc).toMatchObject({ poziom: 'srednia', znaczniki: ['stan_nieznany_dni'] })
  })

  it('stan 0: brak towaru bez drugiej pozycji o wzroście; wzrost przy stanie 0 mówi „towaru już nie ma”', () => {
    // 7 nieznanych + 21 bez towaru, stan 0, sprzedaż rośnie: tylko „brak towaru”
    expect(rodzaje(wej([prod({ teraz: s(400), rokTemu: s(100), dostepny: 0, dniNieznane: 7, dniBezTowaru: 21 })]))).toEqual(['brak_towaru:TEST-1'])
    // towar był przez całe okno i właśnie się skończył: wzrost bez „dostępne 0 szt. wystarczy”
    const w = pierwsza(wej([prod({ teraz: s(140), rokTemu: s(100), dostepny: 0 })]))
    expect(w).toMatchObject({ rodzaj: 'wzrost', liczby: { zapasDni: 0 } })
    expect(w.zdanie).toContain('tempo +40%); towaru już nie ma.')
    expect(w.zdanie).not.toContain('wystarczy')
  })

  it('zapasDni: dodatni zapas poniżej 0,05 dnia nie znika w zaokrągleniu (najmniej 0,1)', () => {
    // 2 800 szt. / 28 dni = 100 dziennie; dostępne 1 szt. = 0,01 dnia
    const p = pierwsza(wej([prod({ teraz: s(2800), rokTemu: s(100), dostepny: 1 })]))
    expect(p).toMatchObject({ rodzaj: 'wzrost', liczby: { zapasDni: 0.1 } })
    expect(p.zdanie).toContain('na mniej niż dzień')
  })

  it('kategoria: dniZTowarem + dniBezTowaru + dniNieznane = dniOkna', () => {
    const kat = { id: 'k1', nazwa: 'Kategoria testowa' }
    const lista = wyliczPodpowiedzi(wej([prod({ kategoria: kat, teraz: s(10, 100, 10), rokTemu: s(100, 1000, 20), dniNieznane: 5 })]))
    const k = lista.find((x) => x.obiekt.typ === 'kategoria')!
    expect(k.liczby).toMatchObject({ dniZTowarem: 23, dniBezTowaru: 0, dniNieznane: 5, dniOkna: 28 })
    expect(k.pewnosc.znaczniki).toContain('stan_nieznany_dni')
    expect(k.zdanie).not.toContain('Uwaga: stan magazynu')
  })

  it('kategoria z produktem o niepełnej historii stanów (ponad 7 dni nieznanych): znacznik, pewność niska i dopisek', () => {
    const kat = { id: 'k1', nazwa: 'Kategoria testowa' }
    const lista = wyliczPodpowiedzi(wej([prod({ kategoria: kat, teraz: s(10, 100, 10), rokTemu: s(100, 1000, 20), dniNieznane: 8 })]))
    const k = lista.find((x) => x.obiekt.typ === 'kategoria')!
    expect(k.liczby).toMatchObject({ dniNieznane: 8, historiaStanowNiepelna: true })
    expect(k.pewnosc).toMatchObject({ poziom: 'niska', znaczniki: ['historia_stanow_niepelna'] })
    expect(k.zdanie).toContain('Uwaga: stan magazynu części produktów znany tylko z 20 z 28 dni, więc spadek może wynikać też z braku towaru.')
  })

  it('produkt bez historii (zero rok temu), wyłączony i bez danych okna rok temu: bez sygnałów', () => {
    expect(rodzaje(wej([prod({ rokTemu: s(0), teraz: s(500), dostepny: 1 })]))).toEqual([])
    expect(rodzaje(wej([prod({ aktywny: false, teraz: s(0) })]))).toEqual([])
    expect(rodzaje(wej([prod({ teraz: s(0) })], { znacznikiTeraz: { ...ZN, bezDanych: true } }))).toEqual([])
  })

  it('pewność: niska przy niepełnych danych kont, kalendarzu przybliżonym i < 21 dniach z towarem; średnia przy innych znacznikach; wysoka bez znaczników', () => {
    const p = pierwsza(wej([prod({ teraz: s(10) })], { znacznikiTeraz: { ...ZN, kontaNiepelne: ['Sklep testowy'], kanalOdtworzony: true } }))
    expect(p.pewnosc).toEqual({ poziom: 'niska', znaczniki: ['niepelne_dane_rok_temu', 'kanal_odtworzony_z_faktur'], kontaNiepelne: ['Sklep testowy'] })
    expect(p.zdanie).toContain('Uwaga: dane konta Sklep testowy zaczynają się w trakcie porównywanego okna rok temu')
    const kal = pierwsza(wej([prod({ teraz: s(10) })], { znacznikiTeraz: { ...ZN, kalendarzPrzyblizony: true, kalendarzUwaga: 'rok temu porównywane okno obejmowało: Wielkanoc, a tegoroczne nie', przesuniecie: 364 } }))
    expect(kal.pewnosc.poziom).toBe('niska')
    expect(kal.zdanie).toContain('rok temu w tych samych dniach tygodnia')
    expect(kal.zdanie).toContain('Uwaga, kalendarz: rok temu porównywane okno obejmowało: Wielkanoc, a tegoroczne nie, więc porównanie jest przybliżone.')
    // 20 dni z towarem (8 bez): niska; 21: wysoka
    expect(pierwsza(wej([prod({ teraz: s(10), dniBezTowaru: 8 })])).pewnosc).toMatchObject({ poziom: 'niska', znaczniki: ['malo_dni_z_towarem'] })
    expect(pierwsza(wej([prod({ teraz: s(10), dniBezTowaru: 7 })])).pewnosc).toMatchObject({ poziom: 'wysoka', znaczniki: [] })
    expect(pierwsza(wej([prod({ teraz: s(10), dniNieznane: 3 })])).pewnosc).toMatchObject({ poziom: 'srednia', znaczniki: ['stan_nieznany_dni'] })
    // uwagi ogólne: raz na całą listę
    expect(uwagiOgolne({ dwaLataHistorii: false })).toHaveLength(2)
    expect(uwagiOgolne({ dwaLataHistorii: true })).toHaveLength(1)
    expect(uwagiOgolne({ dwaLataHistorii: true, konto: 'SKLEP:demo' })[1]).toContain('stan magazynu jest wspólny dla wszystkich kanałów')
  })

  it('brak towaru: sprzedaż przy zerowym stanie podana wprost obok dni bez towaru', () => {
    const p = pierwsza(wej([prod({ teraz: s(22), rokTemu: s(100), dniBezTowaru: 28, dostepny: 0 })]))
    expect(p.rodzaj).toBe('brak_towaru')
    expect(p.zdanie).toContain('przez 28 z 28 dni stan był zerowy przez cały dzień')
    expect(p.zdanie).toContain('mimo to przyjęto zamówienia na 22 szt. (sprzedaż przy zerowym stanie)')
    expect(pierwsza(wej([prod({ teraz: s(0, 0, 0), rokTemu: s(100), dniBezTowaru: 28, dostepny: 0 })])).zdanie).not.toContain('mimo to')
  })

  it('brak towaru: towar przez część okna = sprzedaż w dniach z towarem, bez „sprzedaży przy zerowym stanie”', () => {
    // 12 dni z towarem i 40 szt. sprzedaży, potem 16 dni bez towaru, dostępne 0
    const p = pierwsza(wej([prod({ teraz: s(40), rokTemu: s(100), dniBezTowaru: 16, dostepny: 0 })]))
    expect(p.rodzaj).toBe('brak_towaru')
    expect(p.zdanie).toContain('teraz przez 16 z 28 dni stan był zerowy przez cały dzień i nadal towaru nie ma; w dniach z towarem sprzedano 40 szt.; to brak towaru, nie spadek popytu.')
    expect(p.zdanie).not.toContain('mimo to')
    expect(p.zdanie).not.toContain('przy zerowym stanie')
  })

  it('szczyt: okno trendu z kalendarzem przybliżonym albo niepełnymi danymi = bez korekty trendu, pewność niska', () => {
    // 04.05.2026: okno 6.04–3.05.2026 (po Wielkanocy) wobec 7.04–4.05.2025 (z Wielkanocą); szczyt 4–17.05 bez świąt
    const w = {
      dzien: '2026-05-03',
      teraz: { od: '2026-04-06', do: '2026-05-03' },
      rokTemu: { od: '2025-04-07', do: '2025-05-04' },
      szczyt: { od: '2026-05-04', do: '2026-05-17' },
      szczytRokTemu: { od: '2025-05-05', do: '2025-05-18' },
      przedSzczytemRokTemu: { od: '2025-04-21', do: '2025-05-04' },
    }
    const base = { teraz: s(50), rokTemu: s(100), szczytRokTemu: s(200), przedSzczytemRokTemu: s(100), dostepny: 120 }
    const kal = { ...ZN, kalendarzPrzyblizony: true, kalendarzUwaga: 'rok temu porównywane okno obejmowało: Wielkanoc, a tegoroczne nie', przesuniecie: 364 }
    // bez wady okna trendu: trend ×0,5, szacunek 100, pewność wysoka
    const czysty = wyliczPodpowiedzi(wej([prod(base)], w)).find((x) => x.rodzaj === 'szczyt')!
    expect(czysty.liczby).toMatchObject({ trend: 0.5, prognoza: 100, brakuje: 0 })
    expect(czysty.pewnosc.poziom).toBe('wysoka')
    // kalendarz przybliżony w oknie trendu: trend 1, szacunek 200, brakuje 80, pewność niska
    const sz = wyliczPodpowiedzi(wej([prod(base)], { ...w, znacznikiTeraz: kal })).find((x) => x.rodzaj === 'szczyt')!
    expect(sz.liczby).toMatchObject({ trend: 1, prognoza: 200, brakuje: 80 })
    expect(sz.zdanie).toContain('szacunek na 4–17.05: ok. 200 szt. (bez korekty trendu: okna do porównania trendu nie pasują kalendarzowo); dostępne 120 szt., ok. 80 szt. mniej niż szacunek.')
    expect(sz.pewnosc).toMatchObject({ poziom: 'niska', znaczniki: ['kalendarz_przyblizony'] })
    // niepełne dane kont rok temu w oknie trendu: to samo, z nazwą konta w pewności
    const kon = wyliczPodpowiedzi(wej([prod(base)], { ...w, znacznikiTeraz: { ...ZN, kontaNiepelne: ['Sklep testowy'] } })).find((x) => x.rodzaj === 'szczyt')!
    expect(kon.liczby).toMatchObject({ trend: 1, prognoza: 200 })
    expect(kon.zdanie).toContain('(bez korekty trendu: dane rok temu w oknie do porównania trendu są niepełne)')
    expect(kon.pewnosc).toMatchObject({ poziom: 'niska', znaczniki: ['niepelne_dane_rok_temu'], kontaNiepelne: ['Sklep testowy'] })
  })

  it('te same dni tygodnia: każde przesunięcie o pełne tygodnie, inne = „w tym samym okresie”', () => {
    for (const przesuniecie of [357, 364, 371]) {
      expect(pierwsza(wej([prod({ teraz: s(10) })], { znacznikiTeraz: { ...ZN, przesuniecie } })).zdanie).toContain('rok temu w tych samych dniach tygodnia')
    }
    expect(pierwsza(wej([prod({ teraz: s(10) })], { znacznikiTeraz: { ...ZN, przesuniecie: 365 } })).zdanie).toContain('w tym samym okresie rok temu')
  })

  it('wspólny stan: składnik liczy zużycie w zestawach, zestaw i filtr konta mówią o wspólnym stanie', () => {
    // 40 szt. własnej sprzedaży + 40 w zestawach w 28 dniach, rok temu 20; dostępne 40 = 14 dni (bez zestawów byłoby 28)
    const skl = pierwsza(wej([prod({ teraz: s(40), rokTemu: s(20), dostepny: 40, wZestawachTeraz: 40, stanWspolny: 'skladnik' })]))
    expect(skl).toMatchObject({ rodzaj: 'wzrost', liczby: { zapasDni: 14 } })
    expect(skl.zdanie).toContain('wystarczy przy obecnym tempie (z 40 szt. zużytymi w zestawach) na ok. 14 dni.')
    expect(skl.pewnosc.znaczniki).not.toContain('stan_wspolny')
    const zes = pierwsza(wej([prod({ rodzaj: 'BUNDLE', teraz: s(40), rokTemu: s(20), dostepny: 20, stanWspolny: 'zestaw' })]))
    expect(zes.zdanie).toContain('a krócej, jeśli towar schodzi też osobno albo w innych zestawach')
    expect(zes.pewnosc).toMatchObject({ poziom: 'srednia', znaczniki: ['stan_wspolny'] })
    const kon = pierwsza(wej([prod({ teraz: s(40), rokTemu: s(20), dostepny: 20 })], { konto: 'SKLEP:demo' }))
    expect(kon.zdanie).toContain('w innych kanałach (stan jest wspólny dla wszystkich kanałów)')
    // szczyt składnika: „pokrywa szacunek” tylko z zastrzeżeniem o zestawach
    const sz = pierwsza(wej([prod({ teraz: s(28), rokTemu: s(28), szczytRokTemu: s(100, 2000, 60), przedSzczytemRokTemu: s(40), dostepny: 500, stanWspolny: 'skladnik' })]))
    expect(sz.zdanie).toContain('dostępne 500 szt. pokrywa szacunek, jeśli towar nie zejdzie w zestawach.')
    expect(sz.zdanie).not.toContain('wystarcza')
  })

  it('kategoria: spadek kwoty ≥ 30% przy ≥ 500 zł i 10 zamówieniach; produkty bez towaru poza sumą', () => {
    const kat = { id: 'kat-1', nazwa: 'Kategoria testowa' }
    const w = wej([
      prod({ sku: 'K-1', kategoria: kat, teraz: s(15, 150, 15), rokTemu: s(19, 400, 19) }),
      prod({ sku: 'K-2', kategoria: kat, teraz: s(10, 100, 10), rokTemu: s(19, 400, 19) }),
      prod({ sku: 'K-3', kategoria: kat, teraz: s(0, 0, 0), rokTemu: s(19, 1000, 19), dniBezTowaru: 28, dostepny: 5 }),
    ])
    const k = wyliczPodpowiedzi(w).find((x) => x.obiekt.typ === 'kategoria')!
    expect(k).toMatchObject({ id: 'spadek:kategoria:kat-1', liczby: { teraz: { brutto: 250 }, rokTemu: { brutto: 800 }, zmianaProcent: -68.7, pominieteBezTowaru: 1 } })
    expect(k.zdanie).toContain('pominięte produkty bez towaru: 1')
    // poniżej 500 zł rok temu: cisza
    const w2 = wej([prod({ sku: 'K-1', kategoria: kat, teraz: s(0, 0, 0), rokTemu: s(19, 499, 19) })])
    expect(wyliczPodpowiedzi(w2).filter((x) => x.obiekt.typ === 'kategoria')).toEqual([])
  })

  it('kategoria: nowe produkty bez sprzedaży rok temu wchodzą do sumy, więc wzrost kategorii nie wygląda jak spadek', () => {
    const kat = { id: 'kat-1', nazwa: 'Kategoria testowa' }
    const stare = [
      prod({ sku: 'K-A', kategoria: kat, teraz: s(10, 1000, 10), rokTemu: s(25, 2500, 25) }),
      prod({ sku: 'K-B', kategoria: kat, teraz: s(10, 1000, 10), rokTemu: s(25, 2500, 25) }),
    ]
    const nowe = [prod({ sku: 'K-D', kategoria: kat, teraz: s(40, 4000, 40), rokTemu: s(0, 0, 0) })]
    expect(wyliczPodpowiedzi(wej(stare)).some((x) => x.id === 'spadek:kategoria:kat-1')).toBe(true)
    expect(wyliczPodpowiedzi(wej([...stare, ...nowe])).some((x) => x.id === 'spadek:kategoria:kat-1')).toBe(false)
    // lista produktów ucięta limitem raportu: sumy niepewne, bez sygnału kategorii
    expect(wyliczPodpowiedzi(wej(stare, { produktyNiepelne: true })).some((x) => x.obiekt.typ === 'kategoria')).toBe(false)
  })

  it('kolejność: waga malejąco, potem id; progi z parametru', () => {
    const w = wej([prod({ sku: 'A', teraz: s(10), rokTemu: s(100) }), prod({ sku: 'B', teraz: s(0, 0, 0), rokTemu: s(100, 5000, 100) })])
    expect(wyliczPodpowiedzi(w).map((p) => p.id)).toEqual(['spadek:B', 'spadek:A'])
    expect(wyliczPodpowiedzi(wej([prod({ teraz: s(80) })]), { ...PROGI_DOMYSLNE, spadek: 0.1 }).map((p) => p.id)).toEqual(['spadek:TEST-1'])
  })
})
