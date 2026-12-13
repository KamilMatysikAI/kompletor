import { describe, expect, it } from 'vitest'
import { opisWiadomosci } from '../karta/historia'
import { klientDoWiadomosci, LUKA_ADRESU_LINKU, rachunekDoWiadomosci, WARTOSCI_PRZYKLADOWE, wartoscTelefonu, zmienneLinku } from './dane'
import { doPodmiany, POPRZEDNIE_STARTOWE, STARTOWE } from './szablony'
import { sprawdzTresc } from './wysylka'
import { akapity, BRAK_LINKU_PLATNOSCI, maskujTelefon, sprawdzSzablonWiadomosci, wypelnijSzablon, ZNACZNIK_LUKI } from './zmienne'

const S = (temat: string, tresc: string, nazwa = 'Test') => ({ nazwa, temat, tresc })

describe('szablon wiadomości: sprawdzenie przy zapisie', () => {
  it('szablony startowe przechodzą sprawdzenie', () => {
    for (const s of STARTOWE) expect(sprawdzSzablonWiadomosci({ nazwa: s.nazwa, temat: s.temat, tresc: s.tresc })).toEqual([])
  })
  it('nieznana zmienna = błąd z nazwą zmiennej', () => {
    expect(sprawdzSzablonWiadomosci(S('Zamówienie {{numerZamowienia}}', 'Dzień dobry {{imie}}'))).toEqual(['Treść: nieznana zmienna {{imie}}'])
  })
  it('dane osobowe i listy niedozwolone w temacie', () => {
    const b = sprawdzSzablonWiadomosci(S('{{imieKlienta}}: {{pozycje}}', 'x'))
    expect(b).toHaveLength(2)
    expect(b.join(' ')).toMatch(/imieKlienta.*tylko w treści/)
  })
  it('zła składnia, puste pola, wiele linii tematu', () => {
    expect(sprawdzSzablonWiadomosci(S('ok', '{{#kwotaDoZwrotu}} bez zamknięcia')).join(' ')).toMatch(/niezamknięta sekcja/)
    expect(sprawdzSzablonWiadomosci(S('', '', '')).length).toBe(3)
    expect(sprawdzSzablonWiadomosci(S('a\nb', 'x'))).toEqual(['Temat: jedna linia'])
  })
})

describe('wypełnienie szablonu danymi zamówienia', () => {
  it('wszystkie wartości: bez luk i bez ostrzeżeń', () => {
    const w = wypelnijSzablon(STARTOWE[1]!, WARTOSCI_PRZYKLADOWE)
    expect(w.braki).toEqual([])
    expect(w.tresc).toContain('• Kubek ceramiczny: 1 szt.')
    expect(w.tresc).toContain('zwrócimy 39,90')
    expect(w.tresc).not.toContain('{{')
    expect(w.temat).toBe('Zamówienie SKL 10001: brak części towaru')
  })
  it('pusta wartość użyta wprost = widoczny znacznik i ostrzeżenie, nie cichy pusty tekst', () => {
    const w = wypelnijSzablon(S('Zamówienie {{numerZamowienia}}', 'Dzień dobry {{imieKlienta}},\n\n{{brakujacePozycje}}'), { numerZamowienia: 'X 1' })
    expect(w.tresc).toContain(`${ZNACZNIK_LUKI} imię klienta]`)
    expect(w.tresc).toContain(`${ZNACZNIK_LUKI} lista brakujących pozycji, które nie dojadą do klienta]`)
    expect(w.braki).toEqual(['imię klienta', 'lista brakujących pozycji, które nie dojadą do klienta'])
  })
  it('sekcje {{#x}} i {{^x}} działają na prawdziwej wartości, nie na znaczniku luki', () => {
    const t = STARTOWE[1]!
    const bez = wypelnijSzablon(t, { ...WARTOSCI_PRZYKLADOWE, kwotaDoZwrotu: null })
    expect(bez.tresc).toContain('Za brakujące pozycje zwrócimy pieniądze.')
    expect(bez.braki).toEqual([])
    const tel = wypelnijSzablon(STARTOWE[0]!, { ...WARTOSCI_PRZYKLADOWE, telefon: null })
    expect(tel.tresc).toContain('Numer telefonu podany w zamówieniu jest niepoprawny albo go brakuje, a bez poprawnego numeru')
    expect(tel.braki).toEqual([])
  })
  it('luka wymuszona przez dane: znacznik z opisem także w sekcji {{#x}}, sekcja {{^x}} pominięta, ostrzeżenie', () => {
    const w = wypelnijSzablon(STARTOWE[1]!, { ...WARTOSCI_PRZYKLADOWE, kwotaDoZwrotu: { luka: 'kwota do zwrotu: dla 2 pozycji nie ma jeszcze decyzji o braku] {{x}}' } })
    expect(w.tresc).toContain(`Za brakujące pozycje zwrócimy ${ZNACZNIK_LUKI} kwota do zwrotu: dla 2 pozycji nie ma jeszcze decyzji o braku {{x}}].`)
    expect(w.tresc).not.toContain('zwrócimy pieniądze')
    expect(w.braki).toEqual(['kwota do zwrotu: dla 2 pozycji nie ma jeszcze decyzji o braku {{x}}'])
    expect(sprawdzTresc(w.temat, w.tresc).ok).toBe(false)
  })
  it('lista „doślemy później” jako zmienna listy: tylko w treści', () => {
    expect(sprawdzSzablonWiadomosci(S('Zamówienie {{pozycjeDoslane}}', 'x'))).toEqual(['Temat: zmienna {{pozycjeDoslane}} tylko w treści (temat widać w historii zamówienia)'])
    expect(wypelnijSzablon(S('t', '{{#pozycjeDoslane}}Doślemy:\n{{pozycjeDoslane}}{{/pozycjeDoslane}}'), WARTOSCI_PRZYKLADOWE).tresc).toBe('Doślemy:\n• Notes w kratkę: 1 szt.')
  })
  it('wartość z nawiasami klamrowymi nie jest interpretowana', () => {
    const w = wypelnijSzablon(S('t', 'Dzień dobry {{imieKlienta}}'), { imieKlienta: '{{numerZamowienia}}' })
    expect(w.tresc).toBe('Dzień dobry {{numerZamowienia}}')
  })
})

describe('szablony startowe: telefon i braki', () => {
  const bledny = STARTOWE.find((s) => s.key === 'bledny-telefon')!
  const brak = STARTOWE.find((s) => s.key === 'brak-towaru')!
  it('„Błędny numer telefonu”: pełny numer w treści, nie w temacie, prośba o nowy', () => {
    const w = wypelnijSzablon(bledny, WARTOSCI_PRZYKLADOWE)
    expect(w.tresc).toContain('Numer telefonu podany w zamówieniu (+48 500 600 789) jest niepoprawny')
    expect(w.tresc).toContain('z nowym, poprawnym numerem telefonu')
    expect(w.temat).not.toContain('500')
    expect(w.braki).toEqual([])
    expect(sprawdzTresc(w.temat, w.tresc).ok).toBe(true)
    // telefon to dana osobowa: w temacie odmowa przy zapisie szablonu
    expect(sprawdzSzablonWiadomosci(S('Telefon {{telefon}}', 'x'))).toEqual(['Temat: zmienna {{telefon}} tylko w treści (temat widać w historii zamówienia)'])
  })
  it('„Brak towaru”: lista braków i „wysyłamy bez nich”; po decyzji o zwrocie kwota i prośba o konto', () => {
    const w = wypelnijSzablon(brak, WARTOSCI_PRZYKLADOWE)
    expect(w.tresc).toContain('zabrakło części towaru:\n\n• Kubek ceramiczny: 1 szt.\n\nResztę zamówienia wysyłamy już teraz, bez tych pozycji.')
    expect(w.tresc).toContain('Za brakujące pozycje zwrócimy 39,90')
    expect(w.tresc).toContain('numerem konta do zwrotu')
    expect(w.tresc).not.toContain('osobnej wiadomości')
  })
  it('„Brak towaru” przy brakach bez decyzji: bez kwoty, bez obietnicy zwrotu, bez luki, wiadomość może wyjść', () => {
    const dane = { ...WARTOSCI_PRZYKLADOWE, brakiBezDecyzji: '• Kubek ceramiczny: 1 szt.', kwotaDoZwrotu: { luka: 'kwota do zwrotu: dla 1 pozycji nie ma jeszcze decyzji o braku' } }
    const w = wypelnijSzablon(brak, dane)
    expect(w.braki).toEqual([])
    expect(w.tresc).toContain('• Kubek ceramiczny: 1 szt.')
    expect(w.tresc).toContain('Czy brakujące pozycje doślemy później, czy zwrócimy za nie pieniądze, napiszemy w osobnej wiadomości.')
    expect(w.tresc).not.toMatch(/zwrócimy (39|pieniądze\.)/)
    expect(w.tresc).not.toContain('numerem konta')
    expect(w.tresc).not.toContain(ZNACZNIK_LUKI)
    expect(sprawdzTresc(w.temat, w.tresc).ok).toBe(true)
  })
  it('„Brak towaru”, cztery kombinacje braków: kwota / bez kwoty / bez decyzji / same „dośle później”', () => {
    const lista = '• Kubek ceramiczny: 1 szt.'
    const baza = { ...WARTOSCI_PRZYKLADOWE, brakujacePozycje: null, pozycjeBezKtorychWysylamy: null, brakiBezDecyzji: null, kwotaDoZwrotu: null, pozycjeDoslane: null }
    // 1. każdy brak z decyzją o zwrocie, kwota policzona
    const kwota = wypelnijSzablon(brak, { ...baza, brakujacePozycje: lista, pozycjeBezKtorychWysylamy: lista, kwotaDoZwrotu: '39,90 zł' })
    expect(kwota.braki).toEqual([])
    expect(kwota.tresc).toContain(`zabrakło części towaru:\n\n${lista}\n\nResztę zamówienia`)
    expect(kwota.tresc).toContain('Za brakujące pozycje zwrócimy 39,90 zł.')
    expect(kwota.tresc).toContain('numerem konta do zwrotu')
    // 2. decyzja o zwrocie, ale kwoty nie da się policzyć (składnik zestawu)
    const bezKwoty = wypelnijSzablon(brak, { ...baza, brakujacePozycje: lista, pozycjeBezKtorychWysylamy: lista })
    expect(bezKwoty.braki).toEqual([])
    expect(bezKwoty.tresc).toContain('Za brakujące pozycje zwrócimy pieniądze.')
    expect(bezKwoty.tresc).toContain('numerem konta do zwrotu')
    // 3. brak bez decyzji: lista jest w treści (choć `brakujacePozycje` jest puste), bez kwoty, zwrotu i konta
    const bezDecyzji = wypelnijSzablon(brak, { ...baza, pozycjeBezKtorychWysylamy: lista, brakiBezDecyzji: lista, kwotaDoZwrotu: { luka: 'kwota do zwrotu: dla 1 pozycji nie ma jeszcze decyzji o braku' } })
    expect(bezDecyzji.braki).toEqual([])
    expect(bezDecyzji.tresc).toContain(lista)
    expect(bezDecyzji.tresc).toContain('napiszemy w osobnej wiadomości')
    expect(bezDecyzji.tresc).not.toMatch(/zwrócimy (39|pieniądze\.)|numerem konta/)
    expect(sprawdzTresc(bezDecyzji.temat, bezDecyzji.tresc).ok).toBe(true)
    // 4. same „dośle później”: nic nie jedzie bez dosłania, więc lista jest luką i wiadomość nie wyjdzie bez poprawki
    const doslane = wypelnijSzablon(brak, { ...baza, pozycjeDoslane: lista })
    expect(doslane.braki).toEqual(['lista brakujących pozycji, które nie jadą w tej paczce'])
    expect(doslane.tresc).not.toContain(lista)
    expect(sprawdzTresc(doslane.temat, doslane.tresc).ok).toBe(false)
  })
  it('szablon firmy na {{brakujacePozycje}} bez kwoty: przy samych brakach bez decyzji lista jest luką, jak przed zmianą', () => {
    const firmy = S('Zamówienie {{numerZamowienia}}', 'Brakuje:\n\n{{brakujacePozycje}}\n\nZwrócimy za nie pieniądze.')
    const w = wypelnijSzablon(firmy, { ...WARTOSCI_PRZYKLADOWE, brakujacePozycje: null, pozycjeBezKtorychWysylamy: '• Kubek ceramiczny: 1 szt.', brakiBezDecyzji: '• Kubek ceramiczny: 1 szt.' })
    expect(w.braki).toEqual(['lista brakujących pozycji, które nie dojadą do klienta'])
    expect(sprawdzTresc(w.temat, w.tresc).ok).toBe(false)
  })
  it('szablon użyty wprost z {{kwotaDoZwrotu}} przy brakach bez decyzji dalej blokuje wysyłkę (bez obietnicy kwoty)', () => {
    const w = wypelnijSzablon(S('t', 'Zwrócimy {{kwotaDoZwrotu}}.'), { kwotaDoZwrotu: { luka: 'kwota do zwrotu: dla 1 pozycji nie ma jeszcze decyzji o braku' }, brakiBezDecyzji: '• X: 1 szt.' })
    expect(sprawdzTresc(w.temat, w.tresc).ok).toBe(false)
  })
})

describe('podmiana niezmienionych szablonów startowych', () => {
  it('poprzednia wersja startowa = podmiana na bieżącą; bieżąca, zmieniona albo bez klucza = bez zmian', () => {
    // startowe z wcześniejszymi wersjami; nowy startowy (np. „prosba-o-doplate”) poprzednich wersji jeszcze nie ma
    expect(POPRZEDNIE_STARTOWE['bledny-telefon']!.length).toBeGreaterThan(0)
    expect(POPRZEDNIE_STARTOWE['brak-towaru']!.length).toBeGreaterThan(0)
    for (const s of STARTOWE) {
      const stare = POPRZEDNIE_STARTOWE[s.key] ?? []
      for (const p of stare) {
        expect(doPodmiany(s.key, p.temat, p.tresc)).toBe(s)
        expect(doPodmiany(s.key, p.temat, `${p.tresc} `)).toBeNull()
        expect(doPodmiany(s.key, `${p.temat}!`, p.tresc)).toBeNull()
        expect(doPodmiany(null, p.temat, p.tresc)).toBeNull()
      }
      expect(doPodmiany(s.key, s.temat, s.tresc)).toBeNull()
    }
    expect(doPodmiany('inny-klucz', STARTOWE[0]!.temat, STARTOWE[0]!.tresc)).toBeNull()
  })
  it('poprzednie wersje dalej przechodzą sprawdzenie (to treści, które firmy mogą mieć w bazie)', () => {
    for (const [, wersje] of Object.entries(POPRZEDNIE_STARTOWE)) for (const p of wersje) expect(sprawdzSzablonWiadomosci({ nazwa: 'x', temat: p.temat, tresc: p.tresc })).toEqual([])
  })
})

describe('treść przed wysyłką', () => {
  it('odmawia, gdy zostały luki albo nawiasy zmiennych', () => {
    expect(sprawdzTresc('Temat', `Dzień dobry ${ZNACZNIK_LUKI} imię klienta]`).ok).toBe(false)
    expect(sprawdzTresc('Temat', 'Dzień dobry {{imieKlienta}}').ok).toBe(false)
    expect(sprawdzTresc('', 'x').ok).toBe(false)
    expect(sprawdzTresc('Temat\r\nBcc: ktos@example.test', 'Treść')).toEqual({ ok: true, temat: 'Temat Bcc: ktos@example.test', tresc: 'Treść' })
  })
  it('akapity: pusta linia dzieli, pojedyncza zostaje w akapicie', () => {
    expect(akapity('a\nb\n\n\n\nc ')).toEqual(['a\nb', 'c'])
  })
})

describe('pomocnicze', () => {
  it('{{telefon}}: pełny numer tylko z wyraźnym pelnyTelefon, inaczej maska; pusty = brak', () => {
    expect(wartoscTelefonu({ imie: null, telefon: ' +48 500\n600 789 ', pelnyTelefon: true })).toBe('+48 500 600 789')
    expect(wartoscTelefonu({ imie: null, telefon: '+48 500 600 789' })).toBe('+48 ••• ••• 789')
    expect(wartoscTelefonu({ imie: null, telefon: '+48 500 600 789', pelnyTelefon: false })).toBe('+48 ••• ••• 789')
    expect(wartoscTelefonu({ imie: null, telefon: '  ', pelnyTelefon: true })).toBeNull()
    expect(wartoscTelefonu(null)).toBeNull()
  })
  it('bramka karty: pełny numer tylko z `klienci.dane` i pełnym odczytem; skrót bez telefonu', () => {
    const pelny = { stan: 'PELNY', rekord: { telefon: '+48 500 600 789', nabywca: { imieNazwisko: ' Anna Nowak ' } }, zrodlo: 'KANAL', odczytano: new Date(), rewizja: 1 } as unknown as Parameters<typeof klientDoWiadomosci>[0]
    const skrot = { stan: 'SKROT', skrot: { imie: 'Anna' }, zrodlo: 'KANAL', odczytano: new Date() } as unknown as Parameters<typeof klientDoWiadomosci>[0]
    expect(klientDoWiadomosci(pelny, true)).toEqual({ imie: 'Anna', telefon: '+48 500 600 789', pelnyTelefon: true })
    // pełny rekord bez `klienci.dane` (nie powinien się zdarzyć): numer zostaje zamaskowany
    expect(klientDoWiadomosci(pelny, false).pelnyTelefon).toBe(false)
    expect(wartoscTelefonu(klientDoWiadomosci(pelny, false))).toBe('+48 ••• ••• 789')
    expect(klientDoWiadomosci(skrot, true)).toEqual({ imie: 'Anna', telefon: null, pelnyTelefon: false })
    expect(wartoscTelefonu(klientDoWiadomosci(skrot, true))).toBeNull()
    expect(klientDoWiadomosci({ stan: 'BEZ_UPRAWNIEN' }, true)).toEqual({ imie: null, telefon: null, pelnyTelefon: false })
    expect(klientDoWiadomosci(null, true)).toEqual({ imie: null, telefon: null, pelnyTelefon: false })
  })
  it('maska telefonu', () => {
    expect(maskujTelefon('+48 500 600 789')).toBe('+48 ••• ••• 789')
    expect(maskujTelefon('500600789')).toBe('••• ••• 789')
    expect(maskujTelefon('12')).toBe('•••')
    expect(maskujTelefon(null)).toBeNull()
  })
  it('opis w historii: szablon albo własna treść, wynik, maska; po usunięciu bez tematu', () => {
    expect(opisWiadomosci({ kanal: 'EMAIL', szablon: 'Błędny numer telefonu', temat: 'Zamówienie X', stan: 'SENT', adresat: 'j***@example.test', usunieta: false })).toBe(
      'Wiadomość do klienta (e-mail, szablon „Błędny numer telefonu”): „Zamówienie X”; wysłana (j***@example.test)',
    )
    expect(opisWiadomosci({ kanal: 'EMAIL', szablon: null, temat: null, stan: 'FAILED', adresat: null, usunieta: true })).toMatch(/własna treść.*usunięty.*nie wyszła/)
  })
})

describe('link do płatności w wiadomości do klienta (A-572)', () => {
  const prosba = STARTOWE.find((x) => x.key === 'prosba-o-doplate')!
  const bezLinku = { ...WARTOSCI_PRZYKLADOWE, ...zmienneLinku(null) }
  it('startowy „Prośba o dopłatę” jest, przechodzi sprawdzenie, klucze startowych są unikalne', () => {
    expect(prosba.nazwa).toBe('Prośba o dopłatę')
    expect(sprawdzSzablonWiadomosci({ nazwa: prosba.nazwa, temat: prosba.temat, tresc: prosba.tresc })).toEqual([])
    expect(new Set(STARTOWE.map((x) => x.key)).size).toBe(STARTOWE.length)
  })
  it('z linkiem: kwota, powód, adres i przelew jako druga droga; bez luk', () => {
    const w = wypelnijSzablon(prosba, WARTOSCI_PRZYKLADOWE)
    expect(w.braki).toEqual([])
    expect(w.temat).toBe('Zamówienie SKL 10001: prośba o dopłatę')
    expect(w.tresc).toContain('prosimy o dopłatę 15,90\u00a0zł do zamówienia SKL 10001 ze sklepu Sklep Żółwik.\nPowód: Dopłata za ponowną wysyłkę')
    expect(w.tresc).toContain('przez PayU pod tym adresem:\nhttps://kompletor.example.com/zaplac/PRZYKLADOWYtoken')
    expect(w.tresc).toContain('Numer rachunku: 12 3456 7890 1234 5678 9012 3456\nKwota: 15,90\u00a0zł\nTytuł przelewu: Zamówienie SKL 10001')
    expect(w.tresc).not.toMatch(/\{\{|\}\}|—/)
    expect(sprawdzTresc(w.temat, w.tresc).ok).toBe(true)
  })
  it('bez rachunku firmy: bez akapitu o przelewie, link zostaje', () => {
    const w = wypelnijSzablon(prosba, { ...WARTOSCI_PRZYKLADOWE, rachunekFirmy: null })
    expect(w.braki).toEqual([])
    expect(w.tresc).not.toContain('przelewem')
    expect(w.tresc).toContain('/zaplac/')
  })
  it('bez linku: wysyłka wstrzymana czytelnym powodem tym samym mechanizmem co luki', () => {
    const w = wypelnijSzablon(prosba, bezLinku)
    expect(w.braki).toEqual([BRAK_LINKU_PLATNOSCI])
    expect(w.tresc).toContain(`${ZNACZNIK_LUKI} Najpierw utwórz link do płatności na karcie zamówienia]`)
    expect(w.tresc).toContain('prosimy o dopłatę do zamówienia SKL 10001')
    expect(sprawdzTresc(w.temat, w.tresc).ok).toBe(false)
  })
  it('szablon firmy z linkiem w sekcji {{#linkPlatnosci}}: bez linku sekcja znika i nic nie blokuje', () => {
    const t = S('Zamówienie {{numerZamowienia}}', 'Dzień dobry.{{#linkPlatnosci}}\n\nZapłać tutaj: {{linkPlatnosci}}{{/linkPlatnosci}}{{^linkPlatnosci}}\n\nNumer konta: {{rachunekFirmy}}{{/linkPlatnosci}}')
    const bez = wypelnijSzablon(t, bezLinku)
    expect(bez.braki).toEqual([])
    expect(bez.tresc).toBe('Dzień dobry.\n\nNumer konta: 12 3456 7890 1234 5678 9012 3456')
    expect(wypelnijSzablon(t, WARTOSCI_PRZYKLADOWE).tresc).toContain('Zapłać tutaj: https://kompletor.example.com/zaplac/')
  })
  it('link nie w temacie (adres z tokenem płatności, temat widać w historii)', () => {
    expect(sprawdzSzablonWiadomosci(S('Zapłać {{linkPlatnosci}}', 'x'))).toEqual(['Temat: zmienna {{linkPlatnosci}} tylko w treści (temat widać w historii zamówienia)'])
    expect(sprawdzSzablonWiadomosci(S('Dopłata {{kwotaLinku}}: {{tytulLinku}}', '{{rachunekFirmy}}'))).toEqual([])
  })
  it('zmienneLinku: kwota w walucie linku, tytuł; aktywny link bez adresu do odtworzenia = luka z drogą naprawy', () => {
    expect(zmienneLinku({ adres: 'https://x.example.com/zaplac/t', kwotaGr: 4990, waluta: 'PLN', tytul: ' Dopłata ' })).toEqual({ linkPlatnosci: 'https://x.example.com/zaplac/t', kwotaLinku: '49,90\u00a0zł', tytulLinku: 'Dopłata' })
    expect(zmienneLinku({ adres: 'https://x.example.com/zaplac/t', kwotaGr: 1000, waluta: 'EUR', tytul: 'x' }).kwotaLinku).toBe('10,00\u00a0EUR')
    const bezAdresu = zmienneLinku({ adres: null, kwotaGr: 1000, waluta: 'PLN', tytul: 'x' })
    expect(bezAdresu.linkPlatnosci).toEqual({ luka: LUKA_ADRESU_LINKU })
    const w = wypelnijSzablon(prosba, { ...WARTOSCI_PRZYKLADOWE, ...bezAdresu })
    expect(w.braki).toEqual([LUKA_ADRESU_LINKU])
    expect(sprawdzTresc(w.temat, w.tresc).ok).toBe(false)
  })
  it('rachunek firmy: grupy po 4, zły kształt albo brak = pusta zmienna', () => {
    expect(rachunekDoWiadomosci('12345678901234567890123456')).toBe('12 3456 7890 1234 5678 9012 3456')
    expect(rachunekDoWiadomosci('123')).toBeNull()
    expect(rachunekDoWiadomosci(null)).toBeNull()
  })
})
