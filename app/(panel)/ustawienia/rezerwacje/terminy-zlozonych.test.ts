// blok „Nieopłacone już złożone” w Zasadach rezerwacji. Środowisko testów bez DOM: render każdego etapu
// (zamknięty, podgląd z odznaczaniem, wynik, błąd) i obecność bloku pod formularzem zasad. Dane zmyślone.
import { createElement as h } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { DEFAULT_POLICY } from '@/lib/rdzen/polityka'
import { formValuesOf, type PolicyFormState } from '@/lib/panel/ustawienia-rezerwacji-opis'
import type { StanSkrocenia } from '@/lib/panel/skrocenie-terminow-opis'

vi.mock('./akcje', () => ({ zapiszZasady: async () => ({}), pokazTerminyZlozonych: async () => ({}), zastosujTerminyZlozonych: async () => ({}) }))

const { TerminyZlozonych } = await import('./terminy-zlozonych')
const { FormularzZasad } = await import('./formularz')

const render = (poczatek: StanSkrocenia) => renderToStaticMarkup(h(TerminyZlozonych, { poczatek }))

const PODGLAD: StanSkrocenia = {
  etap: 'podglad',
  podglad: {
    wersja: '2026-12-01T10:00:00.000Z',
    pominiete: 'Bez zmian zostają: 1 zamówienie z zapisaną wpłatą.',
    pozycje: [
      { id: 'z1', numer: 'T-1001', zlozone: '30.11 10:00', staryTermin: '07.12 10:00', nowyTermin: '04.12 15:00', sztuk: 2, poTerminie: true, klientDostalTermin: null, domyslnieOdznaczone: false },
      { id: 'z2', numer: 'T-1002', zlozone: '01.12 09:15', staryTermin: '08.12 09:15', nowyTermin: '04.12 09:15', sztuk: 5, poTerminie: false, klientDostalTermin: null, domyslnieOdznaczone: false },
    ],
  },
}

describe('blok „Nieopłacone już złożone”', () => {
  it('zamknięty: opis i przycisk podglądu, bez formularza', () => {
    const html = render({ etap: 'zamkniety' })
    expect(html).toContain('Nieopłacone już złożone')
    expect(html).toContain('Sprawdź, które skrócą terminy')
    expect(html).not.toContain('<form')
  })

  it('podgląd: wiersze z terminami i sztukami, wszystkie zaznaczone, oznaczenie „po terminie”, pominięte, licznik', () => {
    const html = render(PODGLAD)
    expect(html).toContain('<form')
    expect(html).toContain('name="wersja" value="2026-12-01T10:00:00.000Z"')
    expect(html.match(/name="zamowienie"/g)).toHaveLength(2)
    expect(html.match(/<input type="checkbox"[^>]*name="zamowienie" checked=""/g)).toHaveLength(2)
    expect(html).toContain('T-1001')
    expect(html).toContain('07.12 10:00')
    expect(html).toContain('04.12 15:00')
    expect(html).toContain('5 szt.')
    expect(html.match(/chip amber">po terminie/g)).toHaveLength(1)
    expect(html).toContain('Po terminie według nowych zasad: 1 zamówienie.')
    expect(html).toContain('Bez zmian zostają: 1 zamówienie z zapisaną wpłatą.')
    expect(html).toContain('Skróć terminy (2)')
    expect(html).toContain('href="/zamowienia/z2"')
  })

  it('podgląd: „klient dostał termin” i 0 szt. domyślnie odznaczone, z wyjaśnieniem nad tabelą', () => {
    const html = render({
      etap: 'podglad',
      podglad: {
        wersja: 'v',
        pominiete: null,
        pozycje: [
          { id: 'z1', numer: 'T-2001', zlozone: '30.11 10:00', staryTermin: '07.12 10:00', nowyTermin: '04.12 10:00', sztuk: 2, poTerminie: false, klientDostalTermin: '07.12', domyslnieOdznaczone: true },
          { id: 'z2', numer: 'T-2002', zlozone: '30.11 11:00', staryTermin: '07.12 11:00', nowyTermin: '04.12 11:00', sztuk: 0, poTerminie: false, klientDostalTermin: null, domyslnieOdznaczone: true },
          { id: 'z3', numer: 'T-2003', zlozone: '30.11 12:00', staryTermin: '07.12 12:00', nowyTermin: '04.12 12:00', sztuk: 1, poTerminie: false, klientDostalTermin: null, domyslnieOdznaczone: false },
        ],
      },
    })
    expect(html).toContain('chip blue">klient dostał termin 07.12')
    expect(html).toContain('klient ma w mailu z przypomnieniem starą datę anulowania')
    expect(html).toContain('(nie trzyma towaru)')
    expect(html).toContain('Zamówienia, które nie trzymają towaru (0 szt.), też są odznaczone')
    expect(html.match(/<input type="checkbox"[^>]*name="zamowienie" checked=""/g)).toHaveLength(1)
    expect(html).toMatch(/name="zamowienie" checked="" value="z3"|value="z3" checked=""/)
    expect(html).toContain('Skróć terminy (1)')
    expect(html).not.toContain('aria-label="Zaznacz wszystkie" checked=""')
  })

  it('podgląd bez zamówień: komunikat zamiast tabeli', () => {
    const html = render({ etap: 'podglad', podglad: { wersja: 'v', pominiete: null, pozycje: [] } })
    expect(html).toContain('Żadne nieopłacone zamówienie nie dostanie krótszego terminu')
    expect(html).not.toContain('<table')
  })

  it('wynik i błąd: komunikat i ponowne sprawdzenie', () => {
    expect(render({ etap: 'wynik', ok: true, komunikat: 'Skrócono terminy: 2 zamówienia.' })).toContain('pol-ok')
    expect(render({ etap: 'wynik', ok: false, komunikat: 'Nie udało się: 1 zamówienie.' })).toContain('pol-pending')
    const blad = render({ etap: 'blad', komunikat: 'Zasady rezerwacji zmieniły się od podglądu.' })
    expect(blad).toContain('role="alert"')
    expect(blad).toContain('Sprawdź jeszcze raz')
  })

  it('formularz zasad pokazuje blok pod sobą (poza formularzem zasad), a opis sezonu wskazuje na niego', () => {
    const initial: PolicyFormState = { values: formValuesOf(DEFAULT_POLICY), current: DEFAULT_POLICY, version: '', error: null, field: null, savedAt: null }
    const html = renderToStaticMarkup(h(FormularzZasad, { initial }))
    const koniecFormularza = html.indexOf('</form>')
    expect(koniecFormularza).toBeGreaterThan(0)
    expect(html.indexOf('id="h-zlozone"')).toBeGreaterThan(koniecFormularza)
    expect(html).toContain('chyba że skrócisz je niżej w „Nieopłacone już złożone”: po przełączeniu na krótsze terminy lista otworzy się sama')
  })
})
