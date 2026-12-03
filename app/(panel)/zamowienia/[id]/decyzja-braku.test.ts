// @vitest-environment jsdom
// Okno „Zamień produkt” na karcie zamówienia: wybrany zamiennik musi dojść do formularza pozycji (pole `sku_<id>`)
// także po kolejnym renderze komponentu. Prawdziwy render w DOM (jsdom), wybór z wyszukiwarki i odczyt FormData
// formularza tak, jak robi to zapis sekcji. Błąd z magazynu: zamiennik widoczny przy pozycji, a po „Zapisz”
// rdzeń odpowiadał „Podaj SKU zamiennika”, bo pole ukryte wracało do pustej wartości domyślnej.
import { createElement as h } from 'react'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('./akcje-szukaj', () => ({
  szukajZamiennikaKarta: vi.fn(async () => ({
    blad: null,
    produkty: [
      { sku: 'ZAM-001', nazwa: 'Produkt testowy zamiennik', ean: null, jednostka: 'SZT', dostepne: 10, powod: null },
      { sku: 'ZAM-002', nazwa: 'Produkt testowy w gramach', ean: null, jednostka: 'G', dostepne: 500, powod: 'inna jednostka' },
    ],
  })),
}))
vi.mock('./sposob-nowej-paczki', () => ({ SposobNowejPaczki: () => null }))

const { DecyzjaBraku } = await import('./decyzja-braku')

const OPCJE = [
  { akcja: 'ZAMIEN', etykieta: 'Zamień produkt', opis: '' },
  { akcja: 'DOSLIJ', etykieta: 'Dośle później', opis: '' },
]

let root: Root
let kontener: HTMLDivElement

beforeEach(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  // jsdom nie ma showModal/close okna dialogowego
  HTMLDialogElement.prototype.showModal = function (this: HTMLDialogElement) {
    this.setAttribute('open', '')
  }
  HTMLDialogElement.prototype.close = function (this: HTMLDialogElement) {
    this.removeAttribute('open')
  }
  kontener = document.createElement('div')
  document.body.appendChild(kontener)
  root = createRoot(kontener)
})

afterEach(() => {
  act(() => root.unmount())
  kontener.remove()
})

function drzewo(props: Partial<Parameters<typeof DecyzjaBraku>[0]> = {}) {
  return h(
    'form',
    { id: 'pozycje' },
    h(DecyzjaBraku, { lineId: 'l1', tytul: 'Produkt testowy brak', opcje: OPCJE, zapisana: null, zamiennik: null, pokazZamiane: true, naSucho: false, ...props }),
  )
}

function przycisk(tekst: string): HTMLButtonElement {
  const b = [...document.querySelectorAll('button')].find((x) => x.textContent?.trim() === tekst)
  if (!b) throw new Error(`brak przycisku „${tekst}”`)
  return b as HTMLButtonElement
}

async function wybierzZamiennik() {
  const select = document.querySelector('select[name="decyzja_l1"]') as HTMLSelectElement
  await act(async () => {
    select.value = 'ZAMIEN'
    select.dispatchEvent(new Event('change', { bubbles: true }))
  })
  const pole = document.getElementById('zp-fraza-l1') as HTMLInputElement
  await act(async () => {
    const ustaw = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
    ustaw.call(pole, 'produkt testowy')
    pole.dispatchEvent(new Event('input', { bubbles: true }))
  })
  await act(async () => {
    przycisk('Szukaj').click()
  })
  await act(async () => {
    przycisk('Wybierz').click()
  })
}

const formularz = () => document.getElementById('pozycje') as HTMLFormElement

describe('DecyzjaBraku: zamiennik w formularzu pozycji', () => {
  it('po wyborze z listy i kolejnym renderze FormData niesie SKU zamiennika i decyzję ZAMIEN', async () => {
    await act(async () => root.render(drzewo()))
    await wybierzZamiennik()
    // zamiennik widoczny przy pozycji (tak jak u magazynu)
    expect(kontener.textContent).toContain('SKU ZAM-001')
    // kolejny render rodzica (np. pasek zapisu, odświeżenie karty)
    await act(async () => root.render(drzewo()))
    const dane = new FormData(formularz())
    expect(dane.get('decyzja_l1')).toBe('ZAMIEN')
    expect(dane.get('sku_l1')).toBe('ZAM-001')
  })

  it('„Anuluj” paska (reset formularza) wraca do zapisanego zamiennika', async () => {
    const zapisany = { sku: 'ZAP-001', nazwa: 'Produkt testowy zapisany' }
    await act(async () => root.render(drzewo({ zapisana: 'ZAMIEN', zamiennik: zapisany })))
    expect(new FormData(formularz()).get('sku_l1')).toBe('ZAP-001')
    await act(async () => {
      przycisk('Zmień zamiennik…').click()
    })
    const pole = document.getElementById('zp-fraza-l1') as HTMLInputElement
    await act(async () => {
      const ustaw = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
      ustaw.call(pole, 'produkt testowy')
      pole.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await act(async () => przycisk('Szukaj').click())
    await act(async () => przycisk('Wybierz').click())
    expect(new FormData(formularz()).get('sku_l1')).toBe('ZAM-001')
    await act(async () => formularz().reset())
    expect(new FormData(formularz()).get('sku_l1')).toBe('ZAP-001')
    expect(kontener.textContent).toContain('SKU ZAP-001')
  })

  it('zmiana zamiennika przy zapisanej „Zamień produkt” wysyła zdarzenie change dla paska zapisu z nowym SKU', async () => {
    await act(async () => root.render(drzewo({ zapisana: 'ZAMIEN', zamiennik: { sku: 'ZAP-001', nazwa: 'Produkt testowy zapisany' } })))
    const widziane: (string | null)[] = []
    formularz().addEventListener('change', () => widziane.push(new FormData(formularz()).get('sku_l1') as string | null))
    await act(async () => przycisk('Zmień zamiennik…').click())
    const pole = document.getElementById('zp-fraza-l1') as HTMLInputElement
    await act(async () => {
      const ustaw = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
      ustaw.call(pole, 'produkt testowy')
      pole.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await act(async () => przycisk('Szukaj').click())
    await act(async () => przycisk('Wybierz').click())
    // pasek zapisu robi zrzut formularza przy zdarzeniu change: musi już widzieć nowe SKU
    expect(widziane.at(-1)).toBe('ZAM-001')
  })

  it('„Zamień produkt” bez wybranego zamiennika: formularz się nie wysyła, komunikat przy polu', async () => {
    await act(async () => root.render(drzewo()))
    const select = document.querySelector('select[name="decyzja_l1"]') as HTMLSelectElement
    await act(async () => {
      select.value = 'ZAMIEN'
      select.dispatchEvent(new Event('change', { bubbles: true }))
    })
    expect(formularz().checkValidity()).toBe(false)
    expect(select.validationMessage).toBe('Wybierz zamiennik z listy')
    expect(kontener.textContent).toContain('Wybierz zamiennik z listy')
    const wyslane = vi.fn((e: Event) => e.preventDefault())
    formularz().addEventListener('submit', wyslane)
    await act(async () => formularz().requestSubmit())
    expect(wyslane).not.toHaveBeenCalled()
    // po wyborze z okna (otwartego samą zmianą na „Zamień produkt”) formularz przechodzi
    const pole = document.getElementById('zp-fraza-l1') as HTMLInputElement
    await act(async () => {
      const ustaw = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
      ustaw.call(pole, 'produkt testowy')
      pole.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await act(async () => przycisk('Szukaj').click())
    await act(async () => przycisk('Wybierz').click())
    expect(formularz().checkValidity()).toBe(true)
    await act(async () => formularz().requestSubmit())
    expect(wyslane).toHaveBeenCalledTimes(1)
  })

  it('inna decyzja niż zamiana nie blokuje formularza', async () => {
    await act(async () => root.render(drzewo()))
    const select = document.querySelector('select[name="decyzja_l1"]') as HTMLSelectElement
    await act(async () => {
      select.value = 'DOSLIJ'
      select.dispatchEvent(new Event('change', { bubbles: true }))
    })
    expect(formularz().checkValidity()).toBe(true)
  })
})
