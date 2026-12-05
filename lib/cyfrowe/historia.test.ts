import { describe, expect, it } from 'vitest'
import { opisWpisuTresci, WPIS_LINK_DODANY, WPIS_PLIK_DODANY, WPIS_USUNIETY } from './historia'

describe('historia produktu: pliki i linki dla klienta słowami', () => {
  it('dodany plik, dodany link, usunięty: nazwa zamiast surowych kluczy wpisu', () => {
    expect(opisWpisuTresci({ trescCyfrowa: WPIS_PLIK_DODANY, zasob: 'id-zasobu', nazwa: 'Poradnik próbny.pdf', rozmiar: 12345 })).toBe('dodany plik dla klienta: Poradnik próbny.pdf')
    expect(opisWpisuTresci({ trescCyfrowa: WPIS_LINK_DODANY, zasob: 'id-zasobu', nazwa: 'Wideo do poradnika' })).toBe('dodany link dla klienta: Wideo do poradnika')
    expect(opisWpisuTresci({ trescCyfrowa: WPIS_USUNIETY, zasob: 'id-zasobu', nazwa: 'Poradnik próbny.pdf' })).toBe('usunięty plik albo link dla klienta: Poradnik próbny.pdf')
  })

  it('wpis spoza plików dla klienta: null (opis zwykłych pól zostaje bez zmian)', () => {
    expect(opisWpisuTresci({ cena: 10 })).toBeNull()
  })
})
