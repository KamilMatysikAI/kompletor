// Koszt dostawy na karcie zamówienia: podsumowanie pod pozycjami (towary, dostawa, różnica, razem do zapłaty),
// pole kosztu z formularza sekcji „Pozycje” i rozliczenie płatności po zmianie kosztu. Logika czysta, bez bazy.
import { describe, expect, it, vi } from 'vitest'

vi.mock('server-only', () => ({}))

const { kwotyZamowienia } = await import('./uklad')
const { kosztDoZapisu, kosztZFormularza } = await import('./zapis-pozycji')
const { rozliczenie } = await import('./platnosci')

describe('kwotyZamowienia (podsumowanie pod pozycjami)', () => {
  it('towary + dostawa = kwota zamówienia: bez wiersza różnicy, razem do zapłaty jak w nagłówku', () => {
    expect(kwotyZamowienia({ towaryGr: 20162, kosztWysylkiGr: 2460, zamowienieGr: 22622, paczkaDodatkowa: false })).toEqual({
      towaryGr: 20162,
      dostawa: { gr: 2460 },
      roznicaGr: 0,
      razemGr: 22622,
      paczkaDodatkowa: false,
    })
  })

  it('dostawa 0: razem = towary', () => {
    expect(kwotyZamowienia({ towaryGr: 20162, kosztWysylkiGr: 0, zamowienieGr: 20162, paczkaDodatkowa: false })).toMatchObject({ dostawa: { gr: 0 }, roznicaGr: 0, razemGr: 20162 })
  })

  it('rabat na całe zamówienie: ujemna różnica, razem = kwota zamówienia (nie suma wierszy wyżej)', () => {
    expect(kwotyZamowienia({ towaryGr: 10000, kosztWysylkiGr: 1500, zamowienieGr: 10500, paczkaDodatkowa: false })).toMatchObject({ roznicaGr: -1000, razemGr: 10500 })
  })

  it('opłata z kanału: dodatnia różnica', () => {
    expect(kwotyZamowienia({ towaryGr: 10000, kosztWysylkiGr: 1500, zamowienieGr: 12000, paczkaDodatkowa: false })).toMatchObject({ roznicaGr: 500, razemGr: 12000 })
  })

  it('kanał nie podał kosztu: dostawa nieznana, cała reszta kwoty w różnicy (bez zgadywania składników)', () => {
    expect(kwotyZamowienia({ towaryGr: 10000, kosztWysylkiGr: null, zamowienieGr: 11299, paczkaDodatkowa: false })).toMatchObject({ dostawa: null, roznicaGr: 1299, razemGr: 11299 })
  })

  it('paczka dodatkowa: bez dostawy i bez różnicy (wysyłka i płatność na pierwszej paczce)', () => {
    expect(kwotyZamowienia({ towaryGr: 5000, kosztWysylkiGr: 1500, zamowienieGr: 0, paczkaDodatkowa: true })).toEqual({ towaryGr: 5000, dostawa: null, roznicaGr: 0, razemGr: 5000, paczkaDodatkowa: true })
  })
})

describe('kosztZFormularza', () => {
  it('czyta pole kosztu i wartość z chwili renderu; bez pola = brak zmiany', () => {
    const f = new FormData()
    f.set('koszt_wysylki', ' 0 ')
    f.set('koszt_wysylki_bylo', '24,60')
    f.set('ilosc_l1', '2')
    expect(kosztZFormularza(f)).toEqual({ koszt: '0', bylo: '24,60' })
    expect(kosztZFormularza(new FormData())).toBeUndefined()
  })
})

describe('kosztDoZapisu', () => {
  const zapisany = (v: string | null) => ({ shippingCostGross: v === null ? null : { toString: () => v } })

  it('ta sama kwota co widziana: bez zmiany; wyczyszczone pole przy ustawionym koszcie: odmowa, nie ciche zero', () => {
    expect(kosztDoZapisu({ koszt: '24,60', bylo: '24,60' }, zapisany('24.6'))).toBe('bez')
    expect(kosztDoZapisu({ koszt: '', bylo: '24,60' }, zapisany('24.6'))).toBe('pusty')
    expect(kosztDoZapisu({ koszt: '' }, zapisany('24.6'))).toBe('bez')
    expect(kosztDoZapisu(undefined, zapisany('24.6'))).toBe('bez')
  })

  it('zmiana względem widzianej: kwota w groszach i to, co osoba widziała', () => {
    expect(kosztDoZapisu({ koszt: '0', bylo: '24,60' }, zapisany('24.60'))).toEqual({ kosztGr: 0, byloGr: 2460 })
    expect(kosztDoZapisu({ koszt: '30', bylo: '24,60' }, zapisany('24.60'))).toEqual({ kosztGr: 3000, byloGr: 2460 })
  })

  it('pusty koszt przy nieznanym (null) to bez zmiany; wpisana kwota przy null to zmiana', () => {
    expect(kosztDoZapisu({ koszt: '', bylo: '' }, zapisany(null))).toBe('bez')
    expect(kosztDoZapisu({ koszt: '12', bylo: '' }, zapisany(null))).toEqual({ kosztGr: 1200, byloGr: null })
  })

  it('ktoś zmienił koszt w międzyczasie: konflikt zamiast cichego nadpisania', () => {
    expect(kosztDoZapisu({ koszt: '0', bylo: '24,60' }, zapisany('19.99'))).toBe('konflikt')
  })

  it('zła kwota idzie do rdzenia jako tekst (rdzeń odpowie komunikatem)', () => {
    expect(kosztDoZapisu({ koszt: '-5', bylo: '24,60' }, zapisany('24.60'))).toEqual({ kosztGr: null, byloGr: 2460 })
  })
})

describe('rozliczenie po zmianie kosztu dostawy (podstawa jak po edycji pozycji)', () => {
  const wplata = (kwota: string) => ({ kind: 'DOPLATA' as const, amount: kwota })

  it('nieopłacone z dopłatą 201,62: przy kwocie 226,22 do dopłaty 24,60, po zerowym koszcie rozliczone', () => {
    expect(rozliczenie({ totalGross: '226.22', paymentState: 'UNPAID', flags: {} }, [wplata('201.62')])).toMatchObject({ roznicaGr: 2460 })
    expect(rozliczenie({ totalGross: '201.62', paymentState: 'UNPAID', flags: { edytowaneLokalnie: true } }, [wplata('201.62')])).toMatchObject({ zaplaconoGr: 20162, roznicaGr: 0 })
  })

  it('częściowo opłacone kwotą z kanału 201,62: po obniżeniu dostawy rozliczone', () => {
    const flags = { wplataKanalu: '201.62', edytowaneLokalnie: true }
    expect(rozliczenie({ totalGross: '201.62', paymentState: 'PARTIAL', flags }, [])).toMatchObject({ zaplaconoGr: 20162, roznicaGr: 0 })
  })

  it('opłacone w całości przed zmianą: zapłacono = kwota sprzed pierwszej edycji, obniżenie daje „Do zwrotu”, podwyższenie „Do dopłaty”', () => {
    const flags = { kwotaZaplacona: '226.22', edytowaneLokalnie: true }
    expect(rozliczenie({ totalGross: '201.62', paymentState: 'PAID', flags }, [])).toMatchObject({ zaplaconoGr: 22622, roznicaGr: -2460, zwrotMaxGr: 2460 })
    expect(rozliczenie({ totalGross: '236.22', paymentState: 'PAID', flags }, [])).toMatchObject({ roznicaGr: 1000 })
  })
})

describe('historia: zmiana kosztu dostawy', () => {
  it('kwota zamówienia z kluczy sumaZ/sumaNa albo krótkich z/na; bez obu sam koszt', async () => {
    const { opisZdarzenia } = await import('./historia')
    const pelne = opisZdarzenia('ZMIANA_KOSZTU_WYSYLKI', { kosztZ: '24.60', kosztNa: '0.00', sumaZ: '226.22', sumaNa: '201.62' })
    const krotkie = opisZdarzenia('ZMIANA_KOSZTU_WYSYLKI', { kosztZ: '24.60', kosztNa: '0.00', z: '226.22', na: '201.62' })
    expect(pelne).toContain('24,60 → 0,00 zł (kwota zamówienia 226,22 → 201,62 zł)')
    expect(krotkie).toBe(pelne)
    const samKoszt = opisZdarzenia('ZMIANA_KOSZTU_WYSYLKI', { kosztZ: '24.60', kosztNa: '0.00' })
    expect(samKoszt).toContain('24,60 → 0,00 zł')
    expect(samKoszt).not.toContain('kwota zamówienia')
  })
})
