// konto hostingu firmy — walidacja zapisu operatora, baner i skutki stanów (bez bazy).
import { describe, expect, it } from 'vitest'
import { banerHostingu, HostingInputError, type KontoHostinguDane, miesiacPierwszegoOkresu, parseKontoHostingu, PO_PROBIE_TRESC, PO_PROBIE_TYTUL, przekroczenia, tylkoOdczyt } from './konto'

const konto = (over: Partial<KontoHostinguDane> = {}): KontoHostinguDane => ({
  stan: 'active',
  pakiet: null,
  limity: { zamowieniaNaMiesiac: null, uzytkownicy: null, kontaKanalow: null },
  koniecProby: null,
  terminPlatnosci: null,
  komunikat: null,
  ...over,
})

const blad = (body: unknown) => {
  try {
    parseKontoHostingu(body)
  } catch (e) {
    expect(e).toBeInstanceOf(HostingInputError)
    return (e as HostingInputError).pole
  }
  throw new Error('oczekiwano błędu')
}

describe('parseKontoHostingu (PUT konta)', () => {
  it('pełny obiekt: pola pominięte = null, daty do ISO UTC, tekst przycięty', () => {
    expect(parseKontoHostingu({ stan: 'trial', pakiet: '  Start ', koniecProby: '2026-12-01', limity: { zamowieniaNaMiesiac: 500 } })).toEqual({
      stan: 'trial',
      pakiet: 'Start',
      limity: { zamowieniaNaMiesiac: 500, uzytkownicy: null, kontaKanalow: null },
      koniecProby: '2026-12-01T00:00:00.000Z',
      terminPlatnosci: null,
      komunikat: null,
    })
  })
  it('błędy wejścia wskazują pole', () => {
    expect(blad(null)).toBe('')
    expect(blad({})).toBe('stan')
    expect(blad({ stan: 'zawieszone' })).toBe('stan')
    expect(blad({ stan: 'active', inne: 1 })).toBe('inne')
    expect(blad({ stan: 'active', limity: { zamowienia: 1 } })).toBe('limity.zamowienia')
    expect(blad({ stan: 'active', limity: { uzytkownicy: -1 } })).toBe('limity.uzytkownicy')
    expect(blad({ stan: 'active', limity: { kontaKanalow: 1.5 } })).toBe('limity.kontaKanalow')
    expect(blad({ stan: 'active', limity: [] })).toBe('limity')
    expect(blad({ stan: 'active', koniecProby: 'jutro' })).toBe('koniecProby')
    expect(blad({ stan: 'active', terminPlatnosci: 12 })).toBe('terminPlatnosci')
    expect(blad({ stan: 'active', pakiet: 'x'.repeat(61) })).toBe('pakiet')
    expect(blad({ stan: 'active', komunikat: 'x'.repeat(501) })).toBe('komunikat')
  })
  it('znaki sterujące w komunikacie zamienione na spacje', () => {
    expect(parseKontoHostingu({ stan: 'active', komunikat: 'a\u0007b\nc' }).komunikat).toBe('a b c')
  })
})

describe('skutki stanów', () => {
  it('tylko odczyt: suspended i closed; brak konta i pozostałe stany bez zmian', () => {
    expect(tylkoOdczyt(null)).toBe(false)
    expect(tylkoOdczyt(undefined)).toBe(false)
    for (const s of ['trial', 'active', 'past_due'] as const) expect(tylkoOdczyt(s)).toBe(false)
    expect(tylkoOdczyt('suspended')).toBe(true)
    expect(tylkoOdczyt('closed')).toBe(true)
  })
})

describe('banerHostingu', () => {
  const z = { zamowieniaWMiesiacu: 10, uzytkownicy: 2, kontaKanalow: 1 }
  it('firma bez konta hostingu: brak banera (regresja „bez wpisu = bez zmian”)', () => {
    expect(banerHostingu(null, z)).toBeNull()
    expect(banerHostingu(null, null)).toBeNull()
  })
  it('active bez limitów i komunikatu: brak banera', () => {
    expect(banerHostingu(konto(), z)).toBeNull()
  })
  it('trial i past_due: termin w tytule (strefa Polski)', () => {
    expect(banerHostingu(konto({ stan: 'trial', koniecProby: '2026-11-30T23:30:00.000Z' }), null, new Date('2026-11-01T10:00:00Z'))).toMatchObject({ rodzaj: 'info', tytul: 'Okres próbny do 1 grudnia 2026' })
    expect(banerHostingu(konto({ stan: 'past_due', terminPlatnosci: '2026-11-20T10:00:00.000Z' }), null)).toMatchObject({ rodzaj: 'ostrzezenie', tytul: 'Zaległa płatność, termin 20 listopada 2026' })
  })
  it('koniec próby: 7 dni przed ostrzeżenie z datą, po dacie informacja o pierwszej fakturze (bez zaległości)', () => {
    const k = konto({ stan: 'trial', koniecProby: '2026-12-10T10:00:00.000Z' })
    expect(banerHostingu(k, null, new Date('2026-12-02T09:00:00Z'))).toMatchObject({ rodzaj: 'info', tytul: 'Okres próbny do 10 grudnia 2026' })
    const przed = banerHostingu(k, null, new Date('2026-12-03T11:00:00Z'))!
    expect(przed).toMatchObject({ rodzaj: 'ostrzezenie', tytul: 'Okres próbny kończy się 10 grudnia 2026' })
    expect(przed.tresc.join(' ')).toMatch(/fakturą z terminem 7 dni/)
    // po dacie, zanim worker przestawi stan: już informacja, nie ostrzeżenie
    expect(banerHostingu(k, null, new Date('2026-12-10T10:00:01Z'))).toEqual({ rodzaj: 'info', tytul: PO_PROBIE_TYTUL, tresc: PO_PROBIE_TRESC })
    // stare past_due bez terminu (worker sprzed zmiany) w oknie po próbie: ta sama informacja, komunikat operatora na końcu
    const stare = konto({ stan: 'past_due', koniecProby: '2026-12-10T10:00:00.000Z', komunikat: 'Faktura wyjdzie 05.01.' })
    expect(banerHostingu(stare, null, new Date('2026-12-11T09:00:00Z'))).toEqual({ rodzaj: 'info', tytul: PO_PROBIE_TYTUL, tresc: [...PO_PROBIE_TRESC, 'Faktura wyjdzie 05.01.'] })
  })
  it('past_due bez terminu poza oknem po próbie: ostrzeżenie „Zaległa płatność” bez daty (W-2)', () => {
    const OSTRZEZENIE = { rodzaj: 'ostrzezenie', tytul: 'Zaległa płatność', tresc: ['Po terminie konto może zostać zawieszone (panel tylko do odczytu).'] }
    // zaległość ustawiona ręcznie firmie bez okresu próbnego (od operatora, działa od miesięcy)
    expect(banerHostingu(konto({ stan: 'past_due' }), null, new Date('2026-12-11T09:00:00Z'))).toEqual(OSTRZEZENIE)
    // próba skończona dawno: po miesiącu pierwszego okresu (koniec 10.12 → okres grudzień, 01.01 w Polsce już poza oknem)
    const dawna = konto({ stan: 'past_due', koniecProby: '2026-12-10T10:00:00.000Z' })
    expect(banerHostingu(dawna, null, new Date('2026-12-31T22:59:00Z'))).toMatchObject({ rodzaj: 'info', tytul: PO_PROBIE_TYTUL })
    expect(banerHostingu(dawna, null, new Date('2026-12-31T23:00:00Z'))).toEqual(OSTRZEZENIE)
    expect(banerHostingu(konto({ stan: 'past_due', koniecProby: '2026-03-01T10:00:00.000Z' }), null, new Date('2026-11-20T10:00:00Z'))).toEqual(OSTRZEZENIE)
    // past_due z koniecProby w przyszłości (operator ustawił zaległość w trakcie próby): też ostrzeżenie, nie „po próbie”
    expect(banerHostingu(konto({ stan: 'past_due', koniecProby: '2026-12-20T10:00:00.000Z' }), null, new Date('2026-12-11T09:00:00Z'))).toEqual(OSTRZEZENIE)
    // komunikat operatora dopisany na końcu
    expect(banerHostingu(konto({ stan: 'past_due', komunikat: 'Prosimy o kontakt.' }), null, new Date('2026-12-11T09:00:00Z'))!.tresc.at(-1)).toBe('Prosimy o kontakt.')
  })
  it('active po próbie: pasek „Okres próbny zakończony” do końca miesiąca pierwszego okresu, potem znika', () => {
    expect(PO_PROBIE_TRESC[0]).toBe('Pierwszą fakturę wystawimy po zakończeniu miesiąca, z terminem płatności 7 dni.')
    const k = konto({ stan: 'active', koniecProby: '2026-12-06T09:00:00.000Z' })
    expect(banerHostingu(k, null, new Date('2026-12-06T08:59:59Z'))).toBeNull() // active przed datą (operator przestawił wcześniej): bez paska
    expect(banerHostingu(k, null, new Date('2026-12-07T10:00:00Z'))).toEqual({ rodzaj: 'info', tytul: PO_PROBIE_TYTUL, tresc: PO_PROBIE_TRESC })
    expect(banerHostingu(k, null, new Date('2026-12-31T22:59:00Z'))).toMatchObject({ tytul: PO_PROBIE_TYTUL }) // 31.12 23:59 w Polsce
    expect(banerHostingu(k, null, new Date('2026-12-31T23:00:00Z'))).toBeNull() // 01.01 00:00 w Polsce: pierwsza faktura
    // koniec próby ostatniego dnia miesiąca (w Polsce): pierwszy okres to cały następny miesiąc
    const k2 = konto({ stan: 'active', koniecProby: '2026-11-30T20:00:00.000Z' })
    expect(miesiacPierwszegoOkresu('2026-11-30T20:00:00.000Z')).toBe('2026-12')
    expect(miesiacPierwszegoOkresu('2026-11-30T23:30:00.000Z')).toBe('2026-12') // 01.12 00:30 w Polsce → okres od 02.12
    expect(miesiacPierwszegoOkresu('nie-data')).toBeNull()
    expect(banerHostingu(k2, null, new Date('2026-12-15T10:00:00Z'))).toMatchObject({ tytul: PO_PROBIE_TYTUL })
    // konto active bez końca próby albo dawno po: bez paska; komunikat operatora dalej działa
    expect(banerHostingu(konto({ stan: 'active', koniecProby: '2026-09-01T10:00:00.000Z' }), null, new Date('2026-12-07T10:00:00Z'))).toBeNull()
    expect(banerHostingu(konto({ stan: 'active', koniecProby: '2026-12-06T09:00:00.000Z', komunikat: 'Rabat 10%.' }), null, new Date('2026-12-07T10:00:00Z'))?.tresc).toEqual([...PO_PROBIE_TRESC, 'Rabat 10%.'])
  })
  it('suspended: blokada z komunikatem zawieszenia i wiadomością operatora', () => {
    const b = banerHostingu(konto({ stan: 'suspended', komunikat: 'Prosimy o kontakt.' }), null)!
    expect(b.rodzaj).toBe('blokada')
    expect(b.tresc.join(' ')).toMatch(/tylko do odczytu i eksportu.*zamówienia ze sklepów dalej wpadają.*Prosimy o kontakt\./)
  })
  it('przekroczony limit: ostrzeżenie bez blokady; limit null nigdy nie jest przekroczony', () => {
    const k = konto({ pakiet: 'Start', limity: { zamowieniaNaMiesiac: 5, uzytkownicy: 2, kontaKanalow: null } })
    expect(przekroczenia(k.limity, z)).toEqual({ zamowienia: true, uzytkownicy: false, kontaKanalow: false })
    const b = banerHostingu(k, z)!
    expect(b).toMatchObject({ rodzaj: 'ostrzezenie', tytul: 'Przekroczony limit pakietu' })
    expect(b.tresc[0]).toContain('zamówienia w tym miesiącu: 10 z 5')
    expect(b.tresc[0]).toContain('działa dalej bez przerw')
    expect(przekroczenia(null, z)).toEqual({ zamowienia: false, uzytkownicy: false, kontaKanalow: false })
  })
  it('sam komunikat operatora przy active: baner informacyjny', () => {
    expect(banerHostingu(konto({ komunikat: 'Przerwa techniczna w nocy.' }), null)).toEqual({ rodzaj: 'info', tytul: 'Wiadomość od dostawcy', tresc: ['Przerwa techniczna w nocy.'] })
  })
})
