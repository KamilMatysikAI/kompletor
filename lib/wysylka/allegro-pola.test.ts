// odmowa Allegro z nazwą pola i limity długości pól odbiorcy w podglądzie (bez wartości pól).
import { describe, expect, it } from 'vitest'
import { bledyPolAllegro } from '../zrodla/allegro-zapis'
import { dlugosciOdbiorcy, limityDlaMetody, LIMITY_POL_MAX, LIMITY_POL_RE, opisOdmowyPolAllegro, ostrzezeniaLimitowPol, parsujLimityPol, poleFormularzaZKomunikatu, POPRAW_ADRES, sciezkaDoPokazania } from './allegro-pola'

describe('bledyPolAllegro', () => {
  it('kod i ścieżka bez przedrostka input., bez message/userMessage/details', () => {
    const b = bledyPolAllegro({ errors: [{ code: 'FIELD_TOO_LONG', path: 'input.receiver.company', message: 'Firma Atrapa X', userMessage: 'Firma Atrapa X', details: 'Firma Atrapa X' }] })
    expect(b).toEqual([{ kod: 'FIELD_TOO_LONG', sciezka: 'receiver.company' }])
    expect(JSON.stringify(b)).not.toContain('Atrapa')
  })
  it('ścieżka w innym kształcie niż nazwa pola (spacje, wartości) = null; zły kod pominięty; najwyżej 10', () => {
    expect(bledyPolAllegro({ errors: [{ code: 'VALIDATION_ERROR', path: 'receiver.company = Jan Kowalski' }] })).toEqual([{ kod: 'VALIDATION_ERROR', sciezka: null }])
    expect(bledyPolAllegro({ errors: [{ code: 'zły kod!', path: 'receiver.name' }] })).toEqual([])
    expect(bledyPolAllegro({ errors: [{ code: 'X', path: 'packages[0].weight.value' }] })).toEqual([{ kod: 'X', sciezka: 'packages[0].weight.value' }])
    expect(bledyPolAllegro({ errors: Array.from({ length: 15 }, () => ({ code: 'X', path: 'a' })) })).toHaveLength(10)
    expect(bledyPolAllegro(null)).toEqual([])
  })
})

describe('opisOdmowyPolAllegro', () => {
  it('przypadek z produkcji: Firma za długa → nazwa pola, gdzie poprawić, kod w nawiasie', () => {
    const m = opisOdmowyPolAllegro([{ kod: 'FIELD_TOO_LONG', sciezka: 'receiver.company' }])!
    expect(m).toContain('Allegro nie przyjęło przesyłki: pole Firma jest za długie. Skróć je w „Popraw adres albo punkt odbioru przed nadaniem”')
    expect(m).toContain('Potem utwórz przesyłkę ponownie.')
    expect(m).toContain('(FIELD_TOO_LONG receiver.company)')
    expect(m).toContain('Konta przewoźników → Wysyłam z Allegro')
    expect(m).not.toMatch(/—/)
    expect(poleFormularzaZKomunikatu(`Przewoźnik nie utworzył przesyłki: Wysyłam z Allegro: ${m}`)).toBe('firma')
  })
  it('pola spoza formularza: waga paczki, opis z propozycji Allegro, nadawca; znany korzeń bez etykiety dosłownie', () => {
    expect(opisOdmowyPolAllegro([{ kod: 'INVALID_VALUE', sciezka: 'packages[0].weight.value' }])).toContain('pole Waga paczki ma wartość, której Allegro nie przyjmuje: gabaryt i wagę zmienisz w bloku „Przesyłka”')
    expect(opisOdmowyPolAllegro([{ kod: 'FIELD_TOO_LONG', sciezka: 'description' }])).toContain('pole Opis przesyłki jest za długie: to pole przychodzi z propozycji dostawy Allegro')
    expect(opisOdmowyPolAllegro([{ kod: 'FIELD_TOO_LONG', sciezka: 'sender.company' }])).toContain('pole Nadawca (company) jest za długie: adres nadawcy przychodzi z konta Allegro')
    expect(opisOdmowyPolAllegro([{ kod: 'FIELD_TOO_LONG', sciezka: 'sender.company' }], 'ODBIOR')).toContain('Allegro nie przyjęło zamówienia odbioru: pole Nadawca (company) jest za długie: adres odbioru paczek zmienisz w Ustawienia → Dokumenty i faktury → Dane firmy')
    expect(opisOdmowyPolAllegro([{ kod: 'MISSING', sciezka: 'referenceNumber' }])).toContain('pole referenceNumber jest puste, a Allegro go wymaga: sprawdź dane przesyłki')
    // bez limitu „wpisz limit”, gdy pole nie jest w formularzu odbiorcy
    expect(opisOdmowyPolAllegro([{ kod: 'FIELD_TOO_LONG', sciezka: 'description' }])).not.toContain('Konta przewoźników')
  })
  it('bez ścieżki = null (zostaje stary komunikat z kodami); powtórki jednego pola raz; najwyżej 3 pola', () => {
    expect(opisOdmowyPolAllegro([{ kod: 'FIELD_TOO_LONG', sciezka: null }])).toBeNull()
    expect(opisOdmowyPolAllegro([])).toBeNull()
    const m = opisOdmowyPolAllegro([
      { kod: 'FIELD_TOO_LONG', sciezka: 'receiver.company' },
      { kod: 'FIELD_TOO_LONG', sciezka: 'receiver.company' },
      { kod: 'FIELD_TOO_LONG', sciezka: 'receiver.name' },
      { kod: 'FIELD_TOO_LONG', sciezka: 'receiver.street' },
      { kod: 'FIELD_TOO_LONG', sciezka: 'receiver.city' },
    ])!
    expect(m.match(/pole Firma/g)).toHaveLength(1)
    expect(m).toContain('pole Imię i nazwisko jest za długie')
    expect(m).toContain('pole Ulica jest za długie')
    expect(m).not.toContain('pole Miasto')
  })
})

describe('limity długości pól odbiorcy', () => {
  it('format ustawienia: wpisy po średniku, z metodą i bez; zły format odrzucony', () => {
    expect(LIMITY_POL_RE.test('Allegro One: firma=30; InPost: firma=40, odbiorca=50')).toBe(true)
    expect(LIMITY_POL_RE.test('firma=30')).toBe(true)
    expect(LIMITY_POL_RE.test('firma=30;')).toBe(true)
    expect(LIMITY_POL_RE.test('firma=trzydzieści')).toBe(false)
    expect(LIMITY_POL_RE.test('Allegro One: nip=10')).toBe(false)
    expect(LIMITY_POL_RE.test('')).toBe(false)
    expect(parsujLimityPol('Allegro One: firma=30; InPost: firma=40, odbiorca=50')).toEqual([
      { metoda: 'Allegro One', pola: { firma: 30 } },
      { metoda: 'InPost', pola: { firma: 40, odbiorca: 50 } },
    ])
    expect(parsujLimityPol('zły')).toEqual([])
    expect(parsujLimityPol(null)).toEqual([])
  })
  it('limity dla metody: fragment nazwy bez wielkości liter, wpis ogólny dla każdej, przy kilku najmniejszy', () => {
    const w = parsujLimityPol('allegro one: firma=30; firma=35, miasto=40; InPost: firma=20')
    expect(limityDlaMetody(w, 'Allegro One Kurier')).toEqual({ firma: 30, miasto: 40 })
    expect(limityDlaMetody(w, 'Allegro Paczkomaty InPost')).toEqual({ firma: 20, miasto: 40 })
    expect(limityDlaMetody(w, 'DPD')).toEqual({ firma: 35, miasto: 40 })
    expect(limityDlaMetody(w, null)).toEqual({ firma: 35, miasto: 40 })
  })
  it('długości jak w komendzie (ulica z numerem domu i lokalu), w znakach, same liczby', () => {
    const d = dlugosciOdbiorcy({ imieNazwisko: 'Anna Nowak', firma: 'Żłobek Atrapka Fikcyjna w Testowie', ulica: 'Długa', numerDomu: '5', numerLokalu: '2', miasto: 'Łódź' })
    expect(d).toEqual({ odbiorca: 10, firma: 34, ulica: 9, miasto: 4 })
    expect(dlugosciOdbiorcy({ imieNazwisko: null, firma: null, ulica: null, numerDomu: null, numerLokalu: null, miasto: null })).toEqual({ odbiorca: 0, firma: 0, ulica: 0, miasto: 0 })
  })
  it('ostrzeżenie z długością i limitem, bez wartości; w limicie bez ostrzeżenia; przycisk prowadzi do pola', () => {
    const p = ostrzezeniaLimitowPol({ firma: 32, odbiorca: 10 }, { firma: 30, odbiorca: 40 })
    expect(p).toEqual([{ kod: 'pole_za_dlugie_firma', poziom: 'OSTRZEZENIE', tekst: `Pole Firma odbiorcy ma 32 znaki, a limit tej metody dostawy w ustawieniach to 30: Allegro może odrzucić przesyłkę. Skróć je w „${POPRAW_ADRES}”.` }])
    expect(ostrzezeniaLimitowPol({ firma: 30 }, { firma: 30 })).toEqual([])
    expect(ostrzezeniaLimitowPol({ firma: 35 }, { firma: 30 })[0]!.tekst).toContain('35 znaków')
    expect(poleFormularzaZKomunikatu(p[0]!.tekst)).toBe('firma')
    expect(poleFormularzaZKomunikatu(ostrzezeniaLimitowPol({ ulica: 41 }, { ulica: 40 })[0]!.tekst)).toBe('ulica')
    expect(poleFormularzaZKomunikatu('Allegro odrzuciło przesyłkę (FIELD_TOO_LONG)')).toBeNull()
  })
})

describe('przypadki brzegowe: ścieżka pola, długość przed wzorcem, przykład formatu', () => {
  it('ścieżka dosłownie tylko w znanym kształcie; jednowyrazowa wartość i klucz mapy nie wychodzą', () => {
    expect(sciezkaDoPokazania('receiver.company')).toBe('receiver.company')
    expect(sciezkaDoPokazania('packages[0].weight.value')).toBe('packages.weight.value')
    expect(sciezkaDoPokazania('Nowakowska')).toBeNull()
    expect(sciezkaDoPokazania('Testowo')).toBeNull()
    expect(sciezkaDoPokazania('receiver.Atrapka')).toBe('receiver')
    expect(sciezkaDoPokazania('additionalProperties.anna_fikcyjna_511222333')).toBe('additionalProperties')
    expect(sciezkaDoPokazania('packages[0].weight.Atrapka')).toBe('packages.weight')
    expect(sciezkaDoPokazania('constructor')).toBeNull()
    expect(sciezkaDoPokazania(null)).toBeNull()
    // w komunikacie: nieznany korzeń = sam stary komunikat z kodem (null), znany przedrostek bez reszty
    expect(opisOdmowyPolAllegro([{ kod: 'VALIDATION_ERROR', sciezka: 'Nowakowska' }])).toBeNull()
    const m1 = opisOdmowyPolAllegro([{ kod: 'VALIDATION_ERROR', sciezka: 'receiver.Atrapka' }])!
    expect(m1).toContain('(VALIDATION_ERROR receiver)')
    expect(m1).not.toContain('Atrapka')
    const m2 = opisOdmowyPolAllegro([{ kod: 'FIELD_TOO_LONG', sciezka: 'additionalProperties.anna_fikcyjna_511222333' }])!
    expect(m2).toContain('pole Dodatkowe dane przesyłki jest za długie')
    expect(m2).toContain('(FIELD_TOO_LONG additionalProperties)')
    expect(m2).not.toContain('fikcyjna')
  })
  it('adres odbioru (address.*) przy zamówieniu odbioru wskazuje Dane firmy', () => {
    expect(opisOdmowyPolAllegro([{ kod: 'FIELD_TOO_LONG', sciezka: 'address.street' }], 'ODBIOR')).toContain('pole Nadawca (street) jest za długie: adres odbioru paczek zmienisz w Ustawienia → Dokumenty i faktury → Dane firmy')
  })
  it('wzorzec liniowy na złośliwym wejściu (dziesiątki tysięcy spacji); długość ograniczona przed wzorcem', () => {
    const zle = `firma=30${' '.repeat(50_000)}x`
    const t0 = performance.now()
    expect(LIMITY_POL_RE.test(zle)).toBe(false)
    expect(LIMITY_POL_RE.test(`firma=30;${' '.repeat(50_000)};x`)).toBe(false)
    expect(LIMITY_POL_RE.test(`${' '.repeat(50_000)}firma=30${' '.repeat(50_000)}`)).toBe(true)
    expect(performance.now() - t0).toBeLessThan(200)
    expect(LIMITY_POL_MAX).toBe(500)
    expect(parsujLimityPol(`firma=30${' '.repeat(600)}`)).toEqual([])
    // zakończenia, które dalej przechodzą
    for (const ok of ['firma=30;', 'firma=30 ; ', ' firma=30 ', 'A: firma=30 ; B: miasto=40 ;']) expect(LIMITY_POL_RE.test(ok)).toBe(true)
    expect(LIMITY_POL_RE.test('firma=30;;')).toBe(false)
  })
  it('limit 0 (i z zerem na początku) to zły format', () => {
    expect(LIMITY_POL_RE.test('firma=0')).toBe(false)
    expect(LIMITY_POL_RE.test('firma=030')).toBe(false)
    expect(LIMITY_POL_RE.test('firma=1, miasto=999')).toBe(true)
    expect(LIMITY_POL_RE.test('firma=1000')).toBe(false)
  })
  it('przycisk prowadzi do pierwszego pola z tekstu, nie do najdłuższej etykiety', () => {
    const m = opisOdmowyPolAllegro([
      { kod: 'FIELD_TOO_LONG', sciezka: 'receiver.city' },
      { kod: 'FIELD_TOO_LONG', sciezka: 'receiver.name' },
    ])!
    expect(poleFormularzaZKomunikatu(m)).toBe('miasto')
    expect(poleFormularzaZKomunikatu(ostrzezeniaLimitowPol({ ulica: 41 }, { ulica: 40 })[0]!.tekst)).toBe('ulica')
  })
  it('długość liczona z wartości wysyłanej (spacje na końcu się liczą)', () => {
    expect(dlugosciOdbiorcy({ imieNazwisko: 'Anna ', firma: 'Atrapa  ', ulica: null, numerDomu: null, numerLokalu: null, miasto: null })).toMatchObject({ odbiorca: 5, firma: 8 })
  })
})
