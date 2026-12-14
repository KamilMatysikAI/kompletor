// blok nadania przesyłki. Ostrzeżenia do potwierdzenia mają być zwykłym krokiem przed pierwszym kliknięciem
// („Sprawdź przed nadaniem” + pole wyboru na ostrzeżenie + „Potwierdzam i tworzę przesyłkę”), a nie odmową po kliknięciu;
// po utworzeniu przesyłki krok znika. Środowisko testów bez DOM: render statyczny stanu początkowego (bez efektów).
import { createElement as h } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import type { StanNadania } from '../zamowienia/[id]/akcje-przesylka'

vi.mock('../zamowienia/[id]/akcje-przesylka', () => ({
  anulujPrzesylkeAkcja: vi.fn(),
  pobierzEtykieteAkcja: vi.fn(),
  rozstrzygnijPrzesylkeAkcja: vi.fn(),
  sprawdzPrzesylkeAkcja: vi.fn(),
  stanNadania: vi.fn(),
  utworzPrzesylkeAkcja: vi.fn(),
}))
vi.mock('./druk', () => ({ useStanowiskaDruku: () => null, DrukujNaStanowisku: () => null }))
vi.mock('./podzial-adresu-ai', () => ({ PodzialAdresuAi: () => null }))

const { NadaniePrzesylki, poleDoPrzycisku, polaczPotwierdzenia, potwierdzeniaDoWyslania, zaznaczeniaPoOdmowie } = await import('./nadanie-przesylki')
const { naPrzeliczeniePrzesylki, ogloszPrzeliczeniePrzesylki } = await import('./przeliczenie-przesylki-zdarzenie')

const WAGA = { kod: 'waga_domyslna', tekst: 'Paczka pójdzie z wagą 1 kg: produkty nie mają wpisanej wagi, a firma nie ustawiła wagi domyślnej.' }
const stan = (o: Partial<StanNadania> = {}): StanNadania => ({
  powod: null,
  nieDotyczy: false,
  gabaryty: [],
  modul: 'DPD',
  przesylka: null,
  moznaPoprawic: false,
  mozeRozstrzygnac: false,
  poprzednia: null,
  podzialAdresu: null,
  doPotwierdzenia: [],
  ...o,
})
const render = (s: StanNadania) => renderToStaticMarkup(h(NadaniePrzesylki, { orderId: 'z1', poczatkowy: s }))

describe('NadaniePrzesylki: krok potwierdzeń', () => {
  it('ostrzeżenia z podglądu widać przed pierwszym kliknięciem: pole wyboru i przycisk „Potwierdzam…” nieaktywny do zaznaczenia', () => {
    const t = render(stan({ doPotwierdzenia: [WAGA] }))
    expect(t).toContain('Sprawdź przed nadaniem')
    expect(t).toMatch(/<input type="checkbox" id="np-potw-z1-waga_domyslna"/)
    expect(t).toContain(WAGA.tekst)
    expect(t).toContain('Potwierdzam i tworzę przesyłkę: DPD')
    expect(t).toMatch(/aria-disabled="true"[^>]*data-powod="Najpierw zaznacz pola w „Sprawdź przed nadaniem”\."/)
    expect(t).not.toContain('role="switch"')
    expect(t).not.toContain('banner red')
  })

  it('bez ostrzeżeń: zwykłe „Utwórz przesyłkę”, aktywne, bez kroku', () => {
    const t = render(stan())
    expect(t).toContain('Utwórz przesyłkę: DPD')
    expect(t).not.toContain('Sprawdź przed nadaniem')
    expect(t).not.toContain('aria-disabled')
  })

  it('nadawanie wyłączone (powód bramki): bez kroku potwierdzeń, przycisk z powodem bramki', () => {
    const t = render(stan({ powod: 'Nadawanie wyłączone.', doPotwierdzenia: [WAGA] }))
    expect(t).not.toContain('Sprawdź przed nadaniem')
    expect(t).toContain('data-powod="Nadawanie wyłączone."')
  })

  it('po utworzeniu przesyłki: stan, numer i akcje, bez kroku potwierdzeń i bez przycisku tworzenia', () => {
    const przesylka = { id: 's1', stan: 'UTWORZONA', przewoznik: 'DPD_EMPIK', gabaryt: null, numer: '0000123456789A', etykieta: true, etykietaBlad: null, blad: null, uwaga: null, moznaAnulowac: false, doSprawdzenia: false, referencja: 'r', rozstrzygniecie: { etykietaNumeru: 'n', wskazowka: 'w' }, utworzono: new Date(), proba: 1, uKuriera: null } as const
    const t = render(stan({ przesylka: przesylka as unknown as StanNadania['przesylka'], doPotwierdzenia: [WAGA] }))
    expect(t).toContain('Utworzona')
    expect(t).toContain('0000123456789A')
    expect(t).not.toContain('Sprawdź przed nadaniem')
    expect(t).not.toContain('Utwórz przesyłkę')
    expect(t).not.toContain('Potwierdzam')
  })

  it('polaczPotwierdzenia: bez powtórzeń po kodzie, nowszy tekst wygrywa', () => {
    expect(polaczPotwierdzenia([WAGA, { kod: 'nieoplacone', tekst: 'a' }], [{ kod: 'waga_domyslna', tekst: 'nowy' }])).toEqual([
      { kod: 'waga_domyslna', tekst: 'nowy' },
      { kod: 'nieoplacone', tekst: 'a' },
    ])
  })
})

describe(',', () => {
  it('potwierdzeniaDoWyslania: tylko kody widoczne w kroku, każdy z tekstem, który człowiek widział', () => {
    const COD = { kod: 'pobranie_kilka_paczek', tekst: 'Ta paczka pobiera 120,00 zł.' }
    expect(potwierdzeniaDoWyslania([WAGA, COD], ['waga_domyslna', 'stary_kod'])).toEqual([WAGA])
    expect(potwierdzeniaDoWyslania([], ['waga_domyslna'])).toEqual([])
  })

  it('zaznaczeniaPoOdmowie: kody zwrócone przez nadanie tracą zaznaczenie, reszta zostaje', () => {
    expect(zaznaczeniaPoOdmowie(['waga_domyslna', 'wymiary_domyslne'], [{ kod: 'waga_domyslna' }])).toEqual(['wymiary_domyslne'])
    expect(zaznaczeniaPoOdmowie(['waga_domyslna'], undefined)).toEqual(['waga_domyslna'])
  })

  it('zdarzenie przeliczenia dochodzi tylko do bloku tego zamówienia, z tekstami z odmowy', () => {
    const okno = new EventTarget()
    vi.stubGlobal('window', okno)
    try {
      const z1: unknown[] = []
      const z2: unknown[] = []
      const wypisz1 = naPrzeliczeniePrzesylki('z1', (p) => z1.push(p))
      const wypisz2 = naPrzeliczeniePrzesylki('z2', (p) => z2.push(p))
      ogloszPrzeliczeniePrzesylki({ orderId: 'z1' })
      ogloszPrzeliczeniePrzesylki({ orderId: 'z1', doPotwierdzenia: [WAGA] })
      expect(z1).toEqual([{ orderId: 'z1' }, { orderId: 'z1', doPotwierdzenia: [WAGA] }])
      expect(z2).toEqual([])
      wypisz1()
      wypisz2()
      ogloszPrzeliczeniePrzesylki({ orderId: 'z1' })
      expect(z1).toHaveLength(2)
    } finally {
      vi.unstubAllGlobals()
    }
  })
})

describe('przycisk „Popraw pole …” przy odmowie i ostrzeżeniu z polem odbiorcy', () => {
  const ODMOWA = 'Wysyłam z Allegro: Allegro nie przyjęło przesyłki: pole Firma jest za długie. Skróć je w „Popraw adres albo punkt odbioru przed nadaniem”. Potem utwórz przesyłkę ponownie. (FIELD_TOO_LONG receiver.company)'
  it('pole z tekstu tylko, gdy formularz poprawki jest na stronie', () => {
    expect(poleDoPrzycisku(ODMOWA, true)).toBe('firma')
    expect(poleDoPrzycisku(ODMOWA, false)).toBeNull()
    expect(poleDoPrzycisku('Wysyłam z Allegro: Allegro odrzuciło przesyłkę (FIELD_TOO_LONG)', true)).toBeNull()
    expect(poleDoPrzycisku(null, true)).toBeNull()
  })
  it('render statyczny (bez DOM, formularz nieznany): powód widać, przycisku nie ma', () => {
    const html = render(stan({ przesylka: { stan: 'BLAD', blad: ODMOWA } as unknown as StanNadania['przesylka'] }))
    expect(html).toContain('pole Firma jest za długie')
    expect(html).not.toContain('Popraw pole Firma')
  })
})

describe('powód nieudanej próby z godziną, oznaczony jako poprzednia próba', () => {
  it('BLAD z chwilą odmowy: etykieta „Powód poprzedniej próby” i godzina (czas polski)', () => {
    const html = render(stan({ przesylka: { stan: 'BLAD', blad: 'HTTP 400 weight', bladKiedy: new Date('2026-11-23T08:16:00Z') } as unknown as StanNadania['przesylka'] }))
    expect(html).toContain('Powód poprzedniej próby')
    expect(html).toContain('23.11, 09:16')
    expect(html).toContain('HTTP 400 weight')
  })
  it('BLAD bez znanej chwili: etykieta „poprzedniej próby” bez daty', () => {
    const html = render(stan({ przesylka: { stan: 'BLAD', blad: 'HTTP 400 weight' } as unknown as StanNadania['przesylka'] }))
    expect(html).toContain('Powód poprzedniej próby')
    expect(html).toContain('HTTP 400 weight')
  })
  it('przesyłka do sprawdzenia: powód bieżący, bez „poprzedniej próby”', () => {
    const html = render(stan({ przesylka: { stan: 'NIEJEDNOZNACZNA', blad: 'timeout', bladKiedy: new Date('2026-11-23T08:16:00Z') } as unknown as StanNadania['przesylka'] }))
    expect(html).toContain('timeout')
    expect(html).not.toContain('poprzedniej próby')
  })
})

describe('przesyłka do sprawdzenia: „Rozstrzygnij ręcznie” widoczne jako akcja', () => {
  const przesylka = { id: 's2', stan: 'DO_SPRAWDZENIA', przewoznik: 'BASECOURIER', gabaryt: null, numer: null, etykieta: false, etykietaBlad: null, blad: 'HTTP 400', uwaga: null, moznaAnulowac: false, doSprawdzenia: true, referencja: 'r', rozstrzygniecie: { etykietaNumeru: 'Numer przesyłki', wskazowka: 'w' }, utworzono: new Date(), proba: 1, uKuriera: null } as const

  it('sekcja jest rozwinięta od razu: wybór wariantu i przycisk zapisu widać bez klikania', () => {
    const t = render(stan({ przesylka: przesylka as unknown as StanNadania['przesylka'], mozeRozstrzygnac: true }))
    expect(t).toMatch(/<details class="ui-zaawansowane" open="">\s*<summary>Rozstrzygnij ręcznie/)
    expect(t).toContain('Zapisz rozstrzygnięcie')
    expect(t).toContain('Sprawdź u przewoźnika')
  })

  it('bez uprawnienia do rozstrzygania sekcji nie ma', () => {
    const t = render(stan({ przesylka: przesylka as unknown as StanNadania['przesylka'], mozeRozstrzygnac: false }))
    expect(t).not.toContain('Rozstrzygnij ręcznie')
  })
})

it('pokazuje kartony jako główne przyciski, a zwykłe gabaryty w rozwijanej sekcji', () => {
  const html = render(stan({ gabaryty: [{ kod: 'INPOST_A', nazwa: 'InPost A' }, { kod: 'profil_a', nazwa: 'Kart. paczkomat A' }, { kod: 'profil_maly', nazwa: '35×25×8' }] }))
  expect(html).toMatch(/Kart\. paczkomat A.*35×25×8.*<details[^>]*><summary>Inne gabaryty<\/summary>.*Utwórz przesyłkę: InPost A/s)
})

it('pozwala wybrać kilka kartonów tylko dla obsługiwanej usługi z profilami', () => {
  const gabaryty = [{ kod: 'profil_a', nazwa: '35×25×8' }]
  expect(render(stan({ gabaryty, wielopaczka: true }))).toContain('Nadaj kilka kartonów')
  expect(render(stan({ gabaryty, wielopaczka: false }))).not.toContain('Nadaj kilka kartonów')
  expect(render(stan({ wielopaczka: true }))).not.toContain('Nadaj kilka kartonów')
})

it('wyróżnia wyłącznie karton z historii, bez zaznaczenia i zmiany pozostałych przycisków', () => {
  const html = render(stan({
    gabaryty: [{ kod: 'INPOST_A', nazwa: 'InPost A' }, { kod: 'profil_maly', nazwa: 'Mały karton' }, { kod: 'profil_duzy', nazwa: 'Duży karton' }],
    gabarytZHistorii: 'profil_maly',
  }))
  expect(html).toMatch(/<button[^>]*class="[^"]*np-z-historii[^>]*>Mały karton<span[^>]*>Z historii<\/span><\/button>/)
  expect(html.match(/Z historii/g)).toHaveLength(1)
  expect(html).toContain('Duży karton')
  expect(html).not.toContain('aria-pressed')
  expect(html).not.toContain('checked')
  expect(html).not.toMatch(/<details[^>]*open=/)
})

it('rozwija inne gabaryty, jeśli to tam jest podpowiedź z historii', () => {
  const html = render(stan({
    gabaryty: [{ kod: 'INPOST_B', nazwa: 'InPost B' }, { kod: 'profil_maly', nazwa: 'Mały karton' }],
    gabarytZHistorii: 'INPOST_B',
  }))
  expect(html).toMatch(/<details class="ui-zaawansowane" open=""><summary>Inne gabaryty<\/summary>/)
  expect(html).toMatch(/np-z-historii[^>]*>Utwórz przesyłkę: InPost B<span[^>]*>Z historii<\/span>/)
})

it('nie pokazuje oznaczenia, jeśli podpowiedziany gabaryt nie jest dostępny', () => {
  const html = render(stan({ gabaryty: [{ kod: 'INPOST_A', nazwa: 'InPost A' }], gabarytZHistorii: 'profil_usuniety' }))
  expect(html).not.toContain('Z historii')
  expect(html).not.toContain('np-z-historii')
})

describe('Nadanie ręczne', () => {
  it('udostępnia formularz tylko przed nadaniem', () => {
    expect(render(stan())).toContain('Nadaj ręcznie')
    expect(render(stan({ nieDotyczy: true }))).not.toContain('Nadaj ręcznie')
  })

  it('przelicza wagę z przecinkiem na gramy i odrzuca zbyt dużą dokładność', async () => {
    const { paczkaZFormularza } = await import('./reczne-nadanie')
    const form = new FormData()
    for (const [k, v] of Object.entries({ waga: '1,205', dlugosc: '60', szerokosc: '40', wysokosc: '8' })) form.set(k, v)
    expect(paczkaZFormularza(form)).toEqual({ weightG: 1205, lengthCm: 60, widthCm: 40, heightCm: 8 })
    for (const waga of ['0', '1.0001', 'abc', '-2', '100.1']) {
      form.set('waga', waga)
      expect(paczkaZFormularza(form)).toBeNull()
    }
  })
})
