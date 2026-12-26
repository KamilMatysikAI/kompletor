// Gabaryty jako ustawienie firmy: domyślne = dzisiejsze stałe, wpis ogólny i dla metody dostawy Allegro,
// walidacja przed zapisem, nałożenie na paczkę z modułu przewoźnika (czyste funkcje, bez bazy i przewoźnika).
import { describe, expect, it } from 'vitest'
import type { ShipmentInput } from '../adaptery/kontrakt'
import { GABARYTY, type Gabaryt } from '../stanowisko/gabaryty'
import { paczkaDodatkowej } from './dodatkowa'
import {
  czytajGabarytyFirmy,
  DOMYSLNE_WYMIARY,
  gabarytyWlaczone,
  nazwyGabarytow,
  wpisyZFormularza,
  szablonGabarytu,
  walidujGabarytyFirmy,
  zapiszGabarytyFirmy,
  zastosujSzablonGabarytu,
  type WpisGabarytu,
} from './gabaryty-firmy'
import { LICZENIE_PRZESYLKI } from './moduly'

const wejscie = (gabaryt: Gabaryt, carrier: ShipmentInput['carrier'], weightG = 1200): ShipmentInput => ({
  carrier,
  gabaryt,
  weightG,
  weightComplete: true,
  paymentState: 'PAID',
  paymentMethod: 'przelew',
  totalGross: 100,
  codAmountUncertain: null,
  pickupPoint: carrier === 'ORLEN_PACZKA' ? 'WS-116263-C3-01' : 'POZ08M',
})

describe('domyślne gabaryty = dzisiejsze stałe (istniejące firmy bez zmian)', () => {
  it('wymiary skrytek InPost, Allegro i Orlen jak w modułach', () => {
    expect(DOMYSLNE_WYMIARY.INPOST_A).toEqual([8, 38, 64])
    expect(DOMYSLNE_WYMIARY.ALLEGRO_C).toEqual([41, 38, 64])
    expect(DOMYSLNE_WYMIARY.ORLEN_M).toEqual([19, 38, 60])
    expect(DOMYSLNE_WYMIARY.DPD).toBeUndefined()
  })

  it('bez wpisów: szablon niezmieniony, paczka z modułu identyczna (każdy moduł, każdy gabaryt ze skrytką)', () => {
    const przypadki: [keyof typeof LICZENIE_PRZESYLKI, Gabaryt, ShipmentInput['carrier']][] = [
      ['basecourier.zapis.v1', 'INPOST_B', 'PACZKOMATY'],
      ['inpost.shipx.zapis.v1', 'INPOST_C', 'PACZKOMATY'],
      ['allegro.wysylam.zapis.v1', 'ALLEGRO_A', 'ALLEGRO'],
      ['orlenpaczka.zapis.v1', 'ORLEN_L', 'ORLEN_PACZKA'],
      ['dpd.services.zapis.v1', 'DPD', 'DPD'],
    ]
    for (const [klucz, g, carrier] of przypadki) {
      const parcel = LICZENIE_PRZESYLKI[klucz](wejscie(g, carrier), { defaultWeightKg: 1, defaultSideXCm: 40, defaultSideYCm: 30, defaultSideZCm: 20 })
      const s = szablonGabarytu([], g, 'Allegro One Box')
      expect(s.zmieniony, klucz).toBe(false)
      expect(s.nazwa).toBe(GABARYTY[g])
      expect(zastosujSzablonGabarytu(parcel, s), klucz).toBe(parcel)
    }
  })
})

describe('szablonGabarytu: wpis ogólny, potem metoda dostawy', () => {
  const wpisy: WpisGabarytu[] = [
    { gabaryt: 'ALLEGRO_A', metoda: null, nazwa: 'Gabaryt A / S' },
    { gabaryt: 'ALLEGRO_A', metoda: 'dpd', nazwa: 'DPD S', wymiaryCm: [10, 40, 60], wagaMaxKg: 20 },
    { gabaryt: 'ALLEGRO_A', metoda: 'One Box', wymiaryCm: [8, 38, 64], wagaMaxKg: 5 },
    { gabaryt: 'INPOST_B', metoda: null, wagaMaxKg: 25 },
  ]

  it('metoda pasująca fragmentem nazwy, bez wielkości liter, nadpisuje wpis ogólny per pole', () => {
    const s = szablonGabarytu(wpisy, 'ALLEGRO_A', 'Allegro DPD Pickup')
    expect(s).toMatchObject({ nazwa: 'DPD S', wymiaryCm: [10, 40, 60], wagaMaxG: 20_000, zmieniony: true, wymiaryFirmy: true })
    const box = szablonGabarytu(wpisy, 'ALLEGRO_A', 'Allegro Automat ONE BOX')
    expect(box).toMatchObject({ nazwa: 'Gabaryt A / S', wymiaryCm: [8, 38, 64], wagaMaxG: 5000 })
  })

  it('metoda bez wpisu albo nieznana: tylko wpis ogólny; inny gabaryt nietknięty', () => {
    expect(szablonGabarytu(wpisy, 'ALLEGRO_A', 'Allegro Kurier DHL')).toMatchObject({ nazwa: 'Gabaryt A / S', wymiaryCm: [8, 38, 64], wagaMaxG: null, wymiaryFirmy: false })
    expect(szablonGabarytu(wpisy, 'ALLEGRO_A', null)).toMatchObject({ nazwa: 'Gabaryt A / S', wymiaryFirmy: false })
    expect(szablonGabarytu(wpisy, 'ALLEGRO_B', 'Allegro DPD Pickup').zmieniony).toBe(false)
  })

  it('nazwyGabarytow: nazwy przycisków dla metody zamówienia', () => {
    expect(nazwyGabarytow(wpisy, ['ALLEGRO_A', 'ALLEGRO_B'], 'Allegro DPD Pickup')).toEqual({ ALLEGRO_A: 'DPD S', ALLEGRO_B: 'Allegro B' })
  })
})

describe('zastosujSzablonGabarytu na paczce z modułu', () => {
  it('Allegro: wymiary firmy zamiast roboczych, bez ostrzeżenia o wymiarach roboczych (zapis ich nie przytnie)', () => {
    const parcel = LICZENIE_PRZESYLKI['allegro.wysylam.zapis.v1'](wejscie('ALLEGRO_B', 'ALLEGRO'), {})
    expect(parcel.problems.some((p) => p.kod === 'wymiary_domyslne')).toBe(true)
    const s = szablonGabarytu([{ gabaryt: 'ALLEGRO_B', metoda: 'dhl', wymiaryCm: [20, 40, 60] }], 'ALLEGRO_B', 'Allegro DHL POP BOX')
    const p = zastosujSzablonGabarytu(parcel, s)
    expect([p.sideXCm, p.sideYCm, p.sideZCm]).toEqual([20, 40, 60])
    expect(p.problems.some((x) => x.kod === 'wymiary_domyslne')).toBe(false)
    expect(p.problems.find((x) => x.kod === 'wymiary_gabarytu')).toMatchObject({ poziom: 'INFO' })
    // paczka z modułu nie zmieniona w miejscu (podgląd liczy ją drugi raz z punktem z bazy)
    expect(parcel.problems.some((x) => x.kod === 'wymiary_domyslne')).toBe(true)
  })

  it('limit wagi firmy: ponad limit = BLAD, równo limit = bez błędu', () => {
    const s = szablonGabarytu([{ gabaryt: 'INPOST_A', metoda: null, wagaMaxKg: 1.2 }], 'INPOST_A', null)
    const rowno = zastosujSzablonGabarytu(LICZENIE_PRZESYLKI['inpost.shipx.zapis.v1'](wejscie('INPOST_A', 'PACZKOMATY', 1200), {}), s)
    expect(rowno.problems.some((x) => x.kod === 'waga_limit_gabarytu')).toBe(false)
    const ponad = zastosujSzablonGabarytu(LICZENIE_PRZESYLKI['inpost.shipx.zapis.v1'](wejscie('INPOST_A', 'PACZKOMATY', 1201), {}), s)
    expect(ponad.problems.find((x) => x.kod === 'waga_limit_gabarytu')).toMatchObject({ poziom: 'BLAD', tekst: expect.stringContaining('1,2 kg') })
  })

  it('Orlen: wymiary firmy, rozmiar (BoxSize) bez zmian', () => {
    const s = szablonGabarytu([{ gabaryt: 'ORLEN_S', metoda: null, wymiaryCm: [9, 38, 64] }], 'ORLEN_S', null)
    const p = zastosujSzablonGabarytu(LICZENIE_PRZESYLKI['orlenpaczka.zapis.v1'](wejscie('ORLEN_S', 'ORLEN_PACZKA'), {}), s)
    expect([p.sideXCm, p.sideYCm, p.sideZCm]).toEqual([9, 38, 64])
    expect(p.courierCode).toBe('S')
  })

  it('szablon innego gabarytu niż paczka = bez zmian', () => {
    const parcel = LICZENIE_PRZESYLKI['inpost.shipx.zapis.v1'](wejscie('INPOST_A', 'PACZKOMATY'), {})
    const s = szablonGabarytu([{ gabaryt: 'INPOST_B', metoda: null, wagaMaxKg: 0.1 }], 'INPOST_B', null)
    expect(zastosujSzablonGabarytu(parcel, s)).toBe(parcel)
  })

  it('dodatkowa przesyłka: ten sam szablon dla metody dostawy zamówienia', () => {
    const z = { carrier: 'ALLEGRO', metodaDostawy: 'Allegro DPD Pickup', pozycje: [{ ilosc: 1, jednostka: 'szt', wagaSztukiG: 3000 }] } as never
    const p = paczkaDodatkowej(z, 'allegro.wysylam.zapis.v1', {}, 'ALLEGRO_A', null, [{ gabaryt: 'ALLEGRO_A', metoda: 'dpd', wymiaryCm: [10, 40, 60], wagaMaxKg: 2 }])!
    expect([p.sideXCm, p.sideYCm, p.sideZCm]).toEqual([10, 40, 60])
    expect(p.problems.some((x) => x.kod === 'waga_limit_gabarytu' && x.poziom === 'BLAD')).toBe(true)
    // bez ustawień firmy: jak dotąd
    const bez = paczkaDodatkowej(z, 'allegro.wysylam.zapis.v1', {}, 'ALLEGRO_A', null)!
    expect([bez.sideXCm, bez.sideYCm, bez.sideZCm]).toEqual([8, 38, 64])
  })
})

describe('walidujGabarytyFirmy (zapis z panelu)', () => {
  it('poprawna lista: spacje przycięte, pusta metoda = ogólny wpis', () => {
    const v = walidujGabarytyFirmy([{ gabaryt: 'ALLEGRO_A', metoda: '  One   Box ', nazwa: ' Automat S ', wymiaryCm: [8, 38, 64], wagaMaxKg: 2.5 }, { gabaryt: 'DPD', metoda: '', wagaMaxKg: 31.5 }])
    expect(v).toEqual({ ok: true, wpisy: [{ gabaryt: 'ALLEGRO_A', metoda: 'One Box', nazwa: 'Automat S', wymiaryCm: [8, 38, 64], wagaMaxKg: 2.5 }, { gabaryt: 'DPD', metoda: null, wagaMaxKg: 31.5 }] })
  })

  it('limit wagi z setnymi kilograma przechodzi (1,1, 1,15, 2,2, 19,9, 0,01, 1000)', () => {
    for (const kg of [1.1, 1.15, 2.2, 2.3, 4.1, 19.9, 0.01, 1000]) expect(walidujGabarytyFirmy([{ gabaryt: 'INPOST_A', wagaMaxKg: kg }]), String(kg)).toEqual({ ok: true, wpisy: [{ gabaryt: 'INPOST_A', metoda: null, wagaMaxKg: kg }] })
    let odrzucone = 0
    for (let n = 1; n <= 100_000; n++) if (!walidujGabarytyFirmy([{ gabaryt: 'INPOST_A', wagaMaxKg: n / 100 }]).ok) odrzucone++
    expect(odrzucone).toBe(0)
  })

  it('ta sama nazwa dwóch gabarytów jednego przewoźnika odrzucona (także z domyślną); różni przewoźnicy i wpis metody przechodzą', () => {
    expect(walidujGabarytyFirmy([{ gabaryt: 'INPOST_A', nazwa: 'Paczka' }, { gabaryt: 'INPOST_B', nazwa: 'paczka' }])).toEqual({ ok: false, powod: 'InPost A i InPost B mają tę samą nazwę przycisku: nadaj im różne nazwy.' })
    expect(walidujGabarytyFirmy([{ gabaryt: 'ALLEGRO_A', nazwa: 'Allegro B' }]).ok).toBe(false)
    expect(walidujGabarytyFirmy([{ gabaryt: 'INPOST_A', nazwa: 'Paczka' }, { gabaryt: 'ALLEGRO_A', nazwa: 'Paczka' }]).ok).toBe(true)
    expect(walidujGabarytyFirmy([{ gabaryt: 'INPOST_A', nazwa: 'Paczka' }, { gabaryt: 'INPOST_B', metoda: 'Kurier', nazwa: 'Paczka' }]).ok).toBe(true)
  })

  it('śmieci odrzucone z powodem po polsku', () => {
    const zle: [unknown, RegExp][] = [
      ['x', /Nieczytelna/],
      [[{ gabaryt: 'toString', nazwa: 'x' }], /wybierz gabaryt/],
      [[{ gabaryt: 'INPOST_A' }], /wpisz nazwę, wymiary albo limit/],
      [[{ gabaryt: 'INPOST_A', wymiaryCm: [8, 38] }], /trzy liczby/],
      [[{ gabaryt: 'INPOST_A', wymiaryCm: [8, 38, 64.5] }], /trzy liczby/],
      [[{ gabaryt: 'INPOST_A', wymiaryCm: [0, 38, 64] }], /trzy liczby/],
      [[{ gabaryt: 'DPD', wymiaryCm: [10, 10, 10] }], /koncie przewoźnika/],
      [[{ gabaryt: 'INPOST_A', wagaMaxKg: -1 }], /limit wagi/],
      [[{ gabaryt: 'INPOST_A', wagaMaxKg: 1.234 }], /limit wagi/],
      [[{ gabaryt: 'INPOST_A', wagaMaxKg: '5' }], /limit wagi/],
      [[{ gabaryt: 'INPOST_A', nazwa: 'x'.repeat(41) }], /40 znaków/],
      [[{ gabaryt: 'INPOST_A', metoda: 7, nazwa: 'A' }], /metodę dostawy/],
      [[{ gabaryt: 'ALLEGRO_A', metoda: 'DPD', nazwa: 'a' }, { gabaryt: 'ALLEGRO_A', metoda: 'dpd', nazwa: 'b' }], /już na liście/],
      [Array.from({ length: 201 }, () => ({ gabaryt: 'INPOST_A', nazwa: 'a' })), /200/],
    ]
    for (const [v, re] of zle) {
      const r = walidujGabarytyFirmy(v)
      expect(r.ok, JSON.stringify(v).slice(0, 80)).toBe(false)
      if (!r.ok) expect(r.powod).toMatch(re)
    }
  })

  it('czytajGabarytyFirmy: zły wpis i powtórka pominięte, reszta działa', () => {
    const settings = { gabaryty: { wpisy: [{ gabaryt: 'INPOST_A', nazwa: 'Mała' }, { gabaryt: 'NIE_MA', nazwa: 'x' }, { gabaryt: 'INPOST_A', nazwa: 'Druga' }, { gabaryt: 'INPOST_B', wymiaryCm: 'zle' }] } }
    expect(czytajGabarytyFirmy(settings)).toEqual([{ gabaryt: 'INPOST_A', metoda: null, nazwa: 'Mała' }])
    expect(czytajGabarytyFirmy(null)).toEqual([])
    expect(czytajGabarytyFirmy({ gabaryty: 'x' })).toEqual([])
  })
})

describe('zapiszGabarytyFirmy', () => {
  const tx = (settings: unknown) => {
    const zapisy: unknown[] = []
    return {
      zapisy,
      tx: {
        $queryRaw: async () => [{ settings }],
        organization: { update: async (a: { data: { settings: unknown } }) => void zapisy.push(a.data.settings) },
      } as never,
    }
  }

  it('podmienia tylko sekcję gabarytów, reszta ustawień zostaje', async () => {
    const t = tx({ faktury: { program: 'wfirma' }, gabaryty: { wpisy: [], inne: 1 } })
    const r = await zapiszGabarytyFirmy(t.tx, 'org', [{ gabaryt: 'INPOST_A', nazwa: 'Mała' }])
    expect(r).toEqual({ zmieniono: true, przed: [], po: [{ gabaryt: 'INPOST_A', metoda: null, nazwa: 'Mała' }] })
    expect(t.zapisy).toEqual([{ faktury: { program: 'wfirma' }, gabaryty: { inne: 1, wpisy: [{ gabaryt: 'INPOST_A', metoda: null, nazwa: 'Mała' }] } }])
  })

  it('ta sama lista = bez zapisu (idempotentnie); zła lista = wyjątek bez zapisu', async () => {
    const t = tx({ gabaryty: { wpisy: [{ gabaryt: 'INPOST_A', metoda: null, nazwa: 'Mała' }] } })
    expect((await zapiszGabarytyFirmy(t.tx, 'org', [{ gabaryt: 'INPOST_A', nazwa: 'Mała' }])).zmieniono).toBe(false)
    await expect(zapiszGabarytyFirmy(t.tx, 'org', [{ gabaryt: 'INPOST_A' }])).rejects.toThrow(/wpisz nazwę/)
    expect(t.zapisy).toEqual([])
  })
})

describe('wyłączanie przycisku gabarytu (ogólnie i dla metody dostawy)', () => {
  const lista: Gabaryt[] = ['ALLEGRO_A', 'ALLEGRO_B', 'ALLEGRO_C']

  it('wpis ogólny wyłącza przycisk, wpis metody włącza go z powrotem; sam przełącznik nie zmienia paczki', () => {
    const v = walidujGabarytyFirmy([
      { gabaryt: 'ALLEGRO_C', wylaczony: true },
      { gabaryt: 'ALLEGRO_C', metoda: 'One Box', wylaczony: false },
    ])
    expect(v.ok).toBe(true)
    if (!v.ok) return
    expect(gabarytyWlaczone(v.wpisy, lista, 'Allegro DPD Pickup')).toEqual(['ALLEGRO_A', 'ALLEGRO_B'])
    expect(gabarytyWlaczone(v.wpisy, lista, 'Allegro One Box, UPS')).toEqual(lista)
    const s = szablonGabarytu(v.wpisy, 'ALLEGRO_C', null)
    expect(s).toMatchObject({ wylaczony: true, zmieniony: false })
  })

  it('wszystkie wyłączone = pełna lista (pakowanie nie może stanąć na ustawieniu)', () => {
    const wpisy = lista.map((g) => ({ gabaryt: g, metoda: null, wylaczony: true }))
    expect(gabarytyWlaczone(wpisy, lista, null)).toEqual(lista)
  })

  it('przełącznik nie-logiczny = powód, nie zapis', () => {
    const v = walidujGabarytyFirmy([{ gabaryt: 'INPOST_A', wylaczony: 'tak' }])
    expect(v).toMatchObject({ ok: false, powod: expect.stringMatching(/Włączony/) })
  })
})

describe('wiersze formularza „Gabaryty paczek” → wpisy', () => {
  it('nietknięty wiersz ogólny znika, liczby z przecinkiem, wiersz metody zawsze z jawnym przełącznikiem', () => {
    const w = wpisyZFormularza([
      { gabaryt: 'INPOST_A', nazwa: '', wymiary: ['', '', ''], waga: '', wylaczony: false },
      { gabaryt: 'INPOST_B', nazwa: ' Średnia ', wymiary: ['20', '38', '64'], waga: '12,5' },
      { gabaryt: 'ALLEGRO_A', metoda: 'One Box', wymiary: ['', '', ''], waga: '', wylaczony: false },
      { gabaryt: 'DPD', wylaczony: true },
    ])
    expect(w).toEqual([
      { gabaryt: 'INPOST_B', metoda: null, nazwa: ' Średnia ', wymiaryCm: [20, 38, 64], wagaMaxKg: 12.5 },
      { gabaryt: 'ALLEGRO_A', metoda: 'One Box', wylaczony: false },
      { gabaryt: 'DPD', metoda: null, wylaczony: true },
    ])
    const v = walidujGabarytyFirmy(w)
    expect(v.ok).toBe(true)
    if (v.ok) expect(v.wpisy[0]).toMatchObject({ nazwa: 'Średnia', wagaMaxKg: 12.5 })
  })

  it('śmieci w liczbach i niepełne wymiary trafiają do walidacji i dają powód po polsku', () => {
    expect(walidujGabarytyFirmy(wpisyZFormularza([{ gabaryt: 'INPOST_A', wymiary: ['8', '', '64'] }]))).toMatchObject({ ok: false, powod: expect.stringMatching(/trzy liczby całkowite/) })
    expect(walidujGabarytyFirmy(wpisyZFormularza([{ gabaryt: 'INPOST_A', waga: 'pięć' }]))).toMatchObject({ ok: false, powod: expect.stringMatching(/limit wagi/) })
    expect(walidujGabarytyFirmy(wpisyZFormularza([{ gabaryt: 'INPOST_A', waga: '-1' }]))).toMatchObject({ ok: false })
    expect(walidujGabarytyFirmy(wpisyZFormularza([{ gabaryt: 'DPD', wymiary: ['10', '10', '10'] }]))).toMatchObject({ ok: false, powod: expect.stringMatching(/koncie przewoźnika/) })
  })

  it('wiersz z karty metod bez metody = powód (nie cichy wpis ogólny)', () => {
    expect(walidujGabarytyFirmy(wpisyZFormularza([{ gabaryt: 'ALLEGRO_A', zMetoda: true, metoda: '  ', nazwa: 'A' }]))).toMatchObject({ ok: false, powod: expect.stringMatching(/wpisz metodę dostawy/) })
  })

  it('nie-lista albo za długa lista = null (odśwież stronę)', () => {
    expect(wpisyZFormularza('x')).toBeNull()
    expect(wpisyZFormularza(Array.from({ length: 401 }, () => ({ gabaryt: 'DPD' })))).toBeNull()
  })
})
