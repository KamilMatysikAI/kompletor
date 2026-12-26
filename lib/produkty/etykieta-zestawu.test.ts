import { describe, expect, it } from 'vitest'
import {
  akapitPozycji,
  kolejnoscSkladnikow,
  MSG_SKLADNIKI_BEZ_SKLADU,
  MSG_ZESTAW_BEZ_SKLADNIKOW,
  nazwaPozycji,
  skladBezNaglowka,
  skladZestawu,
  temperaturaPozycji,
  temperaturyZPrzygotowania,
  type SkladnikZestawu,
} from './etykieta-zestawu'

let nr = 0
function skladnik(p: Partial<SkladnikZestawu['component']> & { sku: string }, qtyBase = 1): SkladnikZestawu {
  nr++
  const id = p.id ?? `id${String(nr).padStart(3, '0')}`
  return {
    qtyBase,
    componentId: id,
    component: { id, title: `Produkt ${p.sku}`, labelTitle: null, labelShortName: null, labelText: null, labelBrewing: null, labelDotColor: null, ...p },
  }
}

describe('temperatura z „Sposób przygotowania”', () => {
  it('zapisy pojedyncze i zakresy, z odstępami i półpauzą', () => {
    expect(temperaturyZPrzygotowania('Zalać wodą 80°C, parzyć 3 min.')).toEqual(['80°C'])
    expect(temperaturyZPrzygotowania('woda 80 °C')).toEqual(['80°C'])
    expect(temperaturyZPrzygotowania('woda 80-95°C')).toEqual(['80-95°C'])
    expect(temperaturyZPrzygotowania('woda 80 – 95 °C')).toEqual(['80-95°C'])
    expect(temperaturyZPrzygotowania('woda 95° C')).toEqual(['95°C'])
  })
  it('ten sam zapis dwa razy = jeden; dwa różne = dwa; brak = pusto', () => {
    expect(temperaturyZPrzygotowania('80°C … potem znów 80°C')).toEqual(['80°C'])
    expect(temperaturyZPrzygotowania('zielona 80°C, czarna 95°C')).toEqual(['80°C', '95°C'])
    expect(temperaturyZPrzygotowania('Zalać wrzątkiem.')).toEqual([])
    expect(temperaturyZPrzygotowania(null)).toEqual([])
    expect(temperaturyZPrzygotowania('1,5°C')).toEqual([])
  })
})

describe('skład i nazwa pozycji', () => {
  it('skład bez „Składniki:” w jednej linii', () => {
    expect(skladBezNaglowka('Składniki: woda,\ncukier')).toBe('woda, cukier')
    expect(skladBezNaglowka('SKŁADNIKI:woda')).toBe('woda')
    expect(skladBezNaglowka('woda, cukier')).toBe('woda, cukier')
    expect(skladBezNaglowka('Składniki:   ')).toBe('')
  })
  it('nazwa: krótka, potem tytuł etykiety, potem nazwa produktu', () => {
    expect(nazwaPozycji({ labelShortName: 'Krótka', labelTitle: 'Tytuł', title: 'Nazwa' })).toBe('Krótka')
    expect(nazwaPozycji({ labelShortName: '  ', labelTitle: 'Tytuł\ndrugi', title: 'Nazwa' })).toBe('Tytuł drugi')
    expect(nazwaPozycji({ labelShortName: null, labelTitle: null, title: 'Nazwa' })).toBe('Nazwa')
  })
})

describe('skład zestawu ze składników', () => {
  it('pozycje w kolejności po SKU, ilość > 1 = „2 × nazwa”, kolor wielkimi literami, temperatura z przygotowania', () => {
    const w = skladZestawu([
      skladnik({ sku: 'B-2', labelShortName: 'Produkt B', labelText: 'Składniki: cukier, aromat', labelBrewing: 'Zalać wodą 95°C', labelDotColor: '#aabbcc' }, 2),
      skladnik({ sku: 'A-1', labelTitle: 'Produkt A', labelText: 'woda, sól', labelBrewing: 'Zalać wodą 80-90°C' }),
    ])
    expect(w).toEqual({
      ok: true,
      ostrzezenia: [],
      pozycje: [
        { sku: 'A-1', nazwa: 'Produkt A', sklad: 'woda, sól', temperatura: '80-90°C', kolor: null },
        { sku: 'B-2', nazwa: '2 × Produkt B', sklad: 'cukier, aromat', temperatura: '95°C', kolor: '#AABBCC' },
      ],
    })
  })
  it('kolejność nie zależy od kolejności wejścia; równe SKU rozstrzyga identyfikator', () => {
    const s = [skladnik({ sku: 'C', labelText: 'x', id: 'b' }), skladnik({ sku: 'a', labelText: 'y' }), skladnik({ sku: 'C', labelText: 'z', id: 'a' })]
    const raz = skladZestawu(s)
    const dwa = skladZestawu([...s].reverse())
    expect(raz).toEqual(dwa)
    expect([...s].sort(kolejnoscSkladnikow).map((x) => x.componentId)).toEqual([s[1]!.componentId, 'a', 'b'])
  })
  it('brak temperatury albo kilka różnych = bez pigułki i ostrzeżenie z SKU', () => {
    const w = skladZestawu([
      skladnik({ sku: 'T-1', labelText: 'x', labelBrewing: 'Zalać wrzątkiem.' }),
      skladnik({ sku: 'T-2', labelText: 'y', labelBrewing: 'zielona 80°C, czarna 95°C' }),
      skladnik({ sku: 'T-3', labelText: 'z' }),
    ])
    expect(w.ok).toBe(true)
    if (!w.ok) return
    expect(w.pozycje.map((p) => p.temperatura)).toEqual([null, null, null])
    expect(w.ostrzezenia).toHaveLength(3)
    expect(w.ostrzezenia[0]).toMatch(/^T-1: brak temperatury/)
    expect(w.ostrzezenia[1]).toContain('T-2: kilka temperatur')
    expect(w.ostrzezenia[1]).toContain('80°C, 95°C')
    expect(w.ostrzezenia[2]).toMatch(/^T-3: brak temperatury/)
  })
  it('składnik bez składu (też pudełko, zestaw bez własnego składu, sam „Składniki:”) = pominięcie z SKU wszystkich takich', () => {
    const w = skladZestawu([
      skladnik({ sku: 'OK-1', labelText: 'woda' }),
      skladnik({ sku: 'PUDELKO', labelText: null }),
      skladnik({ sku: 'ZESTAW-W', labelText: '  ' }),
      skladnik({ sku: 'NAGL', labelText: 'Składniki:' }),
    ])
    expect(w.ok).toBe(false)
    if (w.ok) return
    expect(w.skuBezSkladu).toEqual(['NAGL', 'PUDELKO', 'ZESTAW-W'])
    expect(w.powod.startsWith(MSG_SKLADNIKI_BEZ_SKLADU)).toBe(true)
    expect(w.powod).toContain('NAGL, PUDELKO, ZESTAW-W')
  })
  it('zestaw bez składników = pominięcie', () => {
    expect(skladZestawu([])).toEqual({ ok: false, powod: MSG_ZESTAW_BEZ_SKLADNIKOW, skuBezSkladu: [] })
  })
  it('zły kolor składnika = bez kropki', () => {
    const w = skladZestawu([skladnik({ sku: 'K', labelText: 'x', labelDotColor: 'czerwony' })])
    expect(w.ok && w.pozycje[0]!.kolor).toBeNull()
  })
  it('akapit dla wyglądu prostego', () => {
    expect(akapitPozycji({ nazwa: '2 × Produkt A', sklad: 'woda', temperatura: '80°C' })).toBe('2 × Produkt A: woda (80°C)')
    expect(akapitPozycji({ nazwa: 'Produkt B', sklad: 'cukier', temperatura: null })).toBe('Produkt B: cukier')
  })
})

describe('temperatura: zapisy zakresu i stopnia, niejednoznaczne = bez pigułki i ostrzeżenie (przegląd r1, B1)', () => {
  const przez = (przygotowanie: string) => {
    const w = skladZestawu([skladnik({ sku: 'T', labelText: 'x', labelBrewing: przygotowanie })])
    if (!w.ok) throw new Error('zestaw pominięty')
    return { temperatura: w.pozycje[0]!.temperatura, ostrzezenie: w.ostrzezenia[0] ?? null }
  }
  it.each([
    ['80°-95°C', '80-95°C'],
    ['80° - 95° C', '80-95°C'],
    ['80°C - 95°C', '80-95°C'],
    ['80 do 95°C', '80-95°C'],
    ['Zalej wodą od 80 do 95 °C', '80-95°C'],
    ['80—95°C', '80-95°C'],
    ['80/95°C', '80-95°C'],
    ['80-95°C', '80-95°C'],
    ['80 – 95 °C', '80-95°C'],
    ['woda 80 ºC', '80°C'],
    ['woda 80˚C', '80°C'],
    ['woda 80 ℃', '80°C'],
    ['woda 80 st. C', '80°C'],
    ['woda 80st.C', '80°C'],
    ['80 ºC - 95 ºC', '80-95°C'],
    ['1 - 80°C: zalej', '80°C'],
    ['Parzyć 3 min.\n2 - 95°C: zalej ponownie', '95°C'],
    ['Zalej 250 ml wody 80°C', '80°C'],
    ['Krok 2: 80°C', '80°C'],
    ['1. 80°C, 3 min', '80°C'],
    ['80\u201195°C', '80-95°C'],
    ['80\u221295°C', '80-95°C'],
    ['80\u201095°C', '80-95°C'],
    ['80 DO 95°C', '80-95°C'],
    ['80 C - 95°C', '80-95°C'],
    ['80C do 95°C', '80-95°C'],
    ['80°C do 95 C', '80-95°C'],
    ['woda 80 C', '80°C'],
    ['80°C - 3 min', '80°C'],
    ['80°C / 3-5 min', '80°C'],
    ['Parzyć 3 min, 80°C', '80°C'],
    ['0,5 l - 80°C', '80°C'],
    ['1 szt. (80°C)', '80°C'],
  ])('„%s” → %s, bez ostrzeżenia', (wejscie, oczekiwana) => {
    expect(przez(wejscie)).toEqual({ temperatura: oczekiwana, ostrzezenie: null })
  })
  it.each([
    ['180°C'],
    ['woda 0°C'],
    ['95-80°C'],
    ['80-80°C'],
    ['80-180°C'],
    ['zalej 1 - 80°C'],
    ['1 - 30°C: zalej'],
    ['70-80-95°C'],
    ['80 lub 95°C'],
    ['80 95°C'],
    ['80~95°C'],
    ['1,5°C'],
    ['80,5°C'],
    ['woda 80°F'],
    ['woda 80 stopni'],
    ['woda 80°'],
    ['woda 80°C, ok. 90 stopni'],
    ['80…95°C'],
    ['80 ... 95°C'],
    ['80 – do 95°C'],
    ['80 (do 95°C)'],
    ['80 -- 95°C'],
    ['80°C-95'],
    ['80°C do 95'],
    ['80°C (do 95)'],
    ['100 °C lub 95'],
    ['80±5°C'],
    ['80 LUB 95°C'],
    ['15 - 60°C'],
  ])('„%s” = bez pigułki i ostrzeżenie „niejasny zapis”', (wejscie) => {
    const w = przez(wejscie)
    expect(w.temperatura).toBeNull()
    expect(w.ostrzezenie).toMatch(/^T: niejasny zapis temperatury/)
  })
  it('produkt pojedynczy: brak temperatury bez ostrzeżenia, niejasny zapis z ostrzeżeniem', () => {
    expect(temperaturaPozycji('P', 'Zalej wrzątkiem.', false)).toEqual({ temperatura: null, ostrzezenie: null })
    expect(temperaturaPozycji('P', 'Zalej wodą 80 st. C', false)).toEqual({ temperatura: '80°C', ostrzezenie: null })
    const w = temperaturaPozycji('P', 'Zalej wodą 80 stopni', false)
    expect(w.temperatura).toBeNull()
    expect(w.ostrzezenie).toContain('P: niejasny zapis temperatury')
    expect(w.ostrzezenie).toContain('„80 stopni”')
  })
})
