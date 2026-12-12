// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import type { KontoPrzewoznika } from '@/lib/wysylka/konta'
import { FormularzKont } from './formularz'
import { zapiszKonta } from './akcje'

vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh() {} }) }))
vi.mock('./akcje', () => ({ zapiszKonta: vi.fn(async () => ({ ok: true })), dodajKonto: vi.fn() }))

it('dodaje regułę, po zapisie anuluje zmiany do nowej wartości i pozwala usunąć ostatni wpis', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  const id = 'k-allegro-p-regulyAllegro'
  const metoda = 'Allegro kurier, Czechy'
  const konto = (wartosc: string): KontoPrzewoznika => ({
    id: 'allegro', nazwa: 'Wysyłam z Allegro', bezKluczy: true, sufiks: null, test: null, glowne: 'allegro',
    adapterKey: 'allegro.wysylam.v1', moduly: [], sekrety: [], reguly: [],
    pola: [{ key: 'regulyAllegro', opis: 'Reguły usług', typ: 'string', wymagane: false, wartosc }],
  })
  const pokaz = async (wartosc: string) => {
    await act(() => root.render(createElement(FormularzKont, { konta: [konto(wartosc)], przewoznicy: {}, priorytety: [] })))
    await act(() => new Promise<void>((done) => requestAnimationFrame(() => done())))
  }
  const przycisk = (tekst: string) => [...host.querySelectorAll('button')].find((b) => b.textContent === tekst)!
  const pole = (key: string) => host.querySelector<HTMLInputElement>(`input[name="${id}-0-${key}"]`)!
  const wpisz = (key: string, value: string) => act(() => {
    const input = pole(key)
    input.value = value
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })

  try {
    await pokaz('')
    expect(przycisk('Zapisz zmiany').disabled).toBe(true)
    await act(() => przycisk('Dodaj regułę').click())
    expect(przycisk('Zapisz zmiany').disabled).toBe(false)
    await wpisz('metoda', metoda)
    await wpisz('limit', '10,50')
    await act(async () => przycisk('Zapisz zmiany').click())
    const zapis = vi.mocked(zapiszKonta).mock.calls.at(-1)?.[1]
    expect(zapis?.get(`${id}-0-metoda`)).toBe(metoda)
    expect(zapis?.get(`${id}-0-limit`)).toBe('10,50')

    await pokaz(JSON.stringify([{ metoda, limit: 10.5, waluta: 'PLN', przedplata: false, pobranie: false, waga: 'profil' }]))
    expect(przycisk('Zapisz zmiany').disabled).toBe(true)
    await wpisz('limit', '12')
    expect(przycisk('Zapisz zmiany').disabled).toBe(false)
    await act(() => przycisk('Anuluj').click())
    await act(() => new Promise<void>((done) => requestAnimationFrame(() => done())))
    expect(pole('limit').value).toBe('10.5')
    expect(przycisk('Zapisz zmiany').disabled).toBe(true)

    await act(() => przycisk('Usuń').click())
    expect(przycisk('Zapisz zmiany').disabled).toBe(false)
    await act(async () => przycisk('Zapisz zmiany').click())
    const usuniecie = vi.mocked(zapiszKonta).mock.calls.at(-1)?.[1]
    expect(usuniecie?.get(id)).toBe('tak')
    expect(usuniecie?.getAll(`${id}-wiersz`)).toEqual([])
  } finally {
    await act(() => root.unmount())
    vi.unstubAllGlobals()
    host.remove()
  }
})
