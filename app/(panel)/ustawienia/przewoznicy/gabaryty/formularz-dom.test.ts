// @vitest-environment jsdom
// „Gabaryty paczek” w prawdziwym DOM (jsdom): pasek zapisu porównuje FormData formularza, a pola wierszy nie mają
// `name`. Błąd z przeglądu: „Zapisz zmiany” nigdy się nie włączał. Test: zmiana pola, „Dodaj” i „Usuń” włączają zapis,
// „Anuluj” cofa wartości i wyłącza zapis, a wysłany formularz niesie zmieniony wpis.
import { createElement as h } from 'react'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { WpisGabarytu } from '@/lib/wysylka/gabaryty-firmy'

const wyslane = vi.hoisted(() => [] as FormData[])
vi.mock('./akcje', () => ({
  zapiszGabaryty: async (_s: unknown, f: FormData) => {
    wyslane.push(f)
    return {}
  },
  przywrocDomyslneGabaryty: async () => ({}),
}))

const { FormularzGabarytow } = await import('./formularz')

const GRUPY = [
  { tytul: 'InPost Paczkomaty', opis: '', gabaryty: [{ gabaryt: 'INPOST_A' as const, nazwa: 'InPost A', wymiary: [8, 38, 64] as [number, number, number], limitPrzewoznikaKg: 25 }] },
  { tytul: 'Kurierzy', opis: '', gabaryty: [{ gabaryt: 'DPD' as const, nazwa: 'DPD', wymiary: null, limitPrzewoznikaKg: null }] },
]
const WPISY: WpisGabarytu[] = [{ gabaryt: 'INPOST_A', metoda: null, nazwa: 'Mała' }]

let root: Root
let kontener: HTMLDivElement

beforeEach(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  wyslane.length = 0
  kontener = document.createElement('div')
  document.body.appendChild(kontener)
  root = createRoot(kontener)
  act(() => root.render(h(FormularzGabarytow, { grupy: GRUPY, wpisy: WPISY })))
})

afterEach(() => {
  act(() => root.unmount())
  kontener.remove()
})

const klatka = () => act(async () => void (await new Promise((r) => requestAnimationFrame(() => r(null)))))
const przycisk = (tekst: string) => {
  const b = [...kontener.querySelectorAll('button')].find((x) => x.textContent?.trim() === tekst)
  if (!b) throw new Error(`brak przycisku ${tekst}`)
  return b as HTMLButtonElement
}
const pole = (id: string) => kontener.querySelector<HTMLInputElement>(`#${id}`)!

function wpisz(el: HTMLInputElement, wartosc: string) {
  const ustaw = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
  act(() => {
    ustaw.call(el, wartosc)
    el.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

describe('„Gabaryty paczek”: pasek zapisu', () => {
  it('na starcie zapis wyłączony; zmiana wagi włącza „Zapisz zmiany”, a wysłany formularz niesie wpis', async () => {
    expect(przycisk('Zapisz zmiany').disabled).toBe(true)
    wpisz(pole('o-INPOST_A-waga'), '3,5')
    expect(przycisk('Zapisz zmiany').disabled).toBe(false)
    await act(async () => {
      kontener.querySelector<HTMLFormElement>('form[aria-label="Gabaryty paczek"]')!.requestSubmit()
    })
    expect(wyslane).toHaveLength(1)
    const wiersze = JSON.parse(String(wyslane[0]!.get('wiersze'))) as { gabaryt: string; waga: string; nazwa: string }[]
    expect(wiersze.find((w) => w.gabaryt === 'INPOST_A')).toMatchObject({ nazwa: 'Mała', waga: '3,5' })
  })

  it('przełącznik „Włączony” też włącza zapis', () => {
    act(() => pole('o-DPD-wl').click())
    expect(przycisk('Zapisz zmiany').disabled).toBe(false)
  })

  it('„Anuluj” cofa wpisane wartości i wyłącza zapis', async () => {
    wpisz(pole('o-INPOST_A-nazwa'), 'Duża')
    expect(przycisk('Zapisz zmiany').disabled).toBe(false)
    act(() => przycisk('Anuluj').click())
    await klatka()
    expect(pole('o-INPOST_A-nazwa').value).toBe('Mała')
    expect(przycisk('Zapisz zmiany').disabled).toBe(true)
  })

  it('„Dodaj format” włącza zapis, „Usuń” tego formatu wraca do stanu bez zmian', () => {
    act(() => przycisk('Dodaj format dla metody dostawy').click())
    expect(przycisk('Zapisz zmiany').disabled).toBe(false)
    act(() => przycisk('Usuń').click())
    expect(przycisk('Zapisz zmiany').disabled).toBe(true)
  })
})
