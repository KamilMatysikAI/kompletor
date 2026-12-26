// Formularz „Gabaryty paczek” bez DOM: wiersze startowe z zapisanych wpisów, wysyłka (wiersz ogólny bez metody,
// wiersz z karty metod z `zMetoda`), render: podpowiedzi = wartości domyślne, kurierzy bez pól wymiarów.
import { createElement as h } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { walidujGabarytyFirmy, wpisyZFormularza, type WpisGabarytu } from '@/lib/wysylka/gabaryty-firmy'

vi.mock('./akcje', () => ({ zapiszGabaryty: async () => ({}), przywrocDomyslneGabaryty: async () => ({}) }))

const { FormularzGabarytow, doWyslania, wierszeStartowe } = await import('./formularz')

const GRUPY = [
  { tytul: 'InPost Paczkomaty', opis: '', gabaryty: [{ gabaryt: 'INPOST_A' as const, nazwa: 'InPost A', wymiary: [8, 38, 64] as [number, number, number], limitPrzewoznikaKg: 25 }] },
  { tytul: 'Kurierzy', opis: '', gabaryty: [{ gabaryt: 'DPD' as const, nazwa: 'DPD', wymiary: null, limitPrzewoznikaKg: null }] },
]
const WPISY: WpisGabarytu[] = [
  { gabaryt: 'INPOST_A', metoda: null, nazwa: 'Mała', wagaMaxKg: 2.5 },
  { gabaryt: 'INPOST_A', metoda: 'Weekend', wymiaryCm: [9, 38, 64], wylaczony: true },
]

describe('formularz „Gabaryty paczek”', () => {
  it('zapisane wpisy → wiersze → wysyłka → te same wpisy (bez zmian w formularzu nic się nie zmienia)', () => {
    const { ogolne, metody } = wierszeStartowe(GRUPY, WPISY)
    expect(ogolne.map((w) => [w.gabaryt, w.nazwa, w.waga])).toEqual([
      ['INPOST_A', 'Mała', '2,5'],
      ['DPD', '', ''],
    ])
    expect(metody).toHaveLength(1)
    const v = walidujGabarytyFirmy(wpisyZFormularza(doWyslania(ogolne, metody)))
    expect(v).toEqual({ ok: true, wpisy: WPISY })
  })

  it('render: wartości domyślne jako podpowiedzi, kurier bez pól wymiarów, przyciski zapisu i przywracania', () => {
    const html = renderToStaticMarkup(h(FormularzGabarytow, { grupy: GRUPY, wpisy: WPISY }))
    expect(html).toContain('placeholder="InPost A"')
    expect(html).toContain('placeholder="64"')
    expect(html).toContain('placeholder="25"')
    expect(html).toContain('placeholder="bez limitu"')
    expect(html).toContain('value="Weekend"')
    expect((html.match(/bok 1 w cm/g) ?? []).length).toBe(2) // wiersz ogólny InPost A + format metody; DPD bez wymiarów
    expect(html).toContain('Dodaj format dla metody dostawy')
    expect(html).toContain('Przywróć domyślne')
  })
})
