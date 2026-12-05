// Komunikaty po akcjach karty zamówienia w adresie (dokończenie). Akcje serwera kończą
// się przekierowaniem na kartę; w adresie jedzie wyłącznie KOD, nigdy dowolny tekst, więc spreparowany link nie pokaże
// fałszywego komunikatu:
//   - sukces i informacja: klucz słownika `KOMUNIKATY_KARTY` (`?ok=pozycje.wiele&n=3`); akcje w lib/karta zwracają klucz
//     od razu, bez dopasowywania tekstu;
//   - błąd stały: kod słownika `BLEDY_KARTY` (`?blad=tryb-podgladu`);
//   - błąd z treścią z zapisu (lista odrzuconych pozycji, komunikat rdzenia): `?blad=szczegoly&k=<losowy id>`, a treść
//     leży w krótkotrwałym ciasteczku httpOnly ustawionym przez akcję serwera (lib/karta/komunikaty-serwer.ts). Strona
//     karty czyta je po stronie serwera i pokazuje tylko przy zgodnym id; obcy link pokaże najwyżej ogólne „nie udało się”.
// Moduł bez zależności serwera, czyta go też komponent klienta (toast-z-adresu.tsx).

function zmian(n: number): string {
  if (n === 1) return 'zmianę'
  const d = n % 10
  const s = n % 100
  return d >= 2 && d <= 4 && (s < 12 || s > 14) ? 'zmiany' : 'zmian'
}

/** Słownik: klucz → tekst (bez liczby) albo funkcja liczby `n`. */
export const KOMUNIKATY_KARTY = {
  zapisano: 'Zapisano.',
  'pozycje.jedna': 'Zapisano zmianę pozycji.',
  'pozycje.wiele': (n: number) => `Zapisano ${n} ${zmian(n)} pozycji.`,
  'pozycje.brak': 'Brak zmian do zapisania.',
  'pozycje.paczka': (n: number) => `Utworzono paczkę ${n}.`,
  'powiaz.dopieto': 'Oferta była już powiązana z tym produktem: dopięto produkt i rezerwację w tym zamówieniu.',
  'powiaz.bez-przeliczenia': 'Powiązanie oferty zapisane. To zamówienie nie przeliczyło się samo (np. jest już po zbieraniu): sprawdź je w historii.',
  'powiaz.przeliczone': (n: number) => `Powiązano. Przeliczone zamówienia z tą ofertą: ${n}.`,
  'powiaz.ok': 'Powiązano z produktem.',
  'powiaz.po-zbieraniu': 'Dopięto produkt bez rezerwacji: zamówienie było już zbierane, więc pozycja jest teraz brakiem. Wybierz decyzję o braku w tabeli pozycji (domyślnie „Wyślij resztę”: po spakowaniu kwota trafi na listę Braki towaru → „Do zwrotu”, a faktura wyjdzie bez tej pozycji).',
  'powiaz.po-zbieraniu-bez-stanu': 'Dopięto produkt bez stanu (np. e-book): nie ma czego zbierać, faktura obejmie go jak dotąd.',
  'opis.odswiezono': 'Odświeżono opis z kanału.',
  'opis.bez-zmian': 'Opis z kanału bez zmian.',
  notatka: 'Zapisano notatkę.',
  // „Napisz do klienta” (lib/wiadomosci/wysylka.ts)
  'wiadomosc.wyslana': 'Wiadomość wysłana do klienta. Odpowiedź przyjdzie na skrzynkę firmy, nie do Kompletora.',
  'wiadomosc.juz': 'Ta wiadomość już wyszła (drugie kliknięcie nic nie wysłało).',
  'klient.zapisano': 'Zapisano dane klienta.',
  'klient.usunieto': 'Usunięto dane klienta.',
  // edycja danych zamówienia z kanału (lib/klienci/edycja-danych.ts)
  'klient.kupujacy': 'Zapisano dane kupującego. Kolejny odczyt z kanału ich nie nadpisze.',
  'klient.faktura': 'Zapisano dane do faktury. Kolejny odczyt z kanału ich nie nadpisze.',
  'klient.faktura-ponow': 'Zapisano dane do faktury. Faktura KSeF czeka na ponowienie: kliknij „Ponów” w bloku „Faktura KSeF”, wyjdzie z poprawionymi danymi i tym samym numerem.',
  'klient.faktura-szkic': 'Zapisano dane do faktury. Szkic faktury KSeF złożono przed zmianą: kliknij „Przygotuj szkic ponownie” w bloku „Faktura KSeF”.',
  'klient.bez-zmian': 'Bez zmian: dane są takie same jak w formularzu.',
  'status.zmieniony': 'Zmieniono status.',
  // zmiana do przodu z całą ścieżką
  'status.sciezka': 'Zamówienie przeszło całą ścieżkę: wykonane kroki są w historii.',
  'status.sciezka-czeka': 'Zamówienie jest spakowane i czeka na fakturę: gdy faktura powstanie, status przejdzie sam dalej (kroki są w historii). Jeśli nie stanie się to w ciągu doby, automat przestanie czekać i zobaczysz alert.',
  'status.sciezka-przerwana': 'Ścieżkę zatrzymała w międzyczasie inna zmiana tego zamówienia: sprawdź historię i stan karty.',
  'status.sciezka-stanowisko': 'Ktoś ma to zamówienie otwarte na stanowisku pakowania. Gdy stanowisko je spakuje (a gdy nikt nie spakuje, automat po zamknięciu okna, najpóźniej po 30 minutach), status przejdzie sam dalej. „Nie spakowano” albo przerwane zbieranie wyłącza to dokończenie; jeśli nic się nie stanie w ciągu doby, zobaczysz alert.',
  'automat.wykonany': 'Wykonano automatyczną akcję (szczegóły w historii zamówienia).',
  // „Jednak jest na półce” z karty
  'brak.cofniety': 'Brak cofnięty: towar wrócił do paczki.',
  'brak.cofniety-bez-paczki': 'Brak cofnięty i stan poprawiony, ale towar nie wrócił do tej paczki (brak był już przeniesiony, np. „Dośle później”, albo stanu nie starczyło): sztuki dostaje najpierw przydział zamówień czekających na towar, a to, czego tu brakuje, zostaje brakiem do decyzji.',
  // „Wyszedł komplet” z karty i z listy Braki towaru → „Do zwrotu”
  'brak.komplet': 'Zapisane: paczka wyszła w komplecie, zwrotu nie robisz. Gdy faktura stoi z błędem, kliknij „Ponów fakturę”: wyjdzie na całość.',
  'brak.komplet-juz': 'Nic do zmiany: ten brak jest już zamknięty.',
  'brak.komplet-faktura': 'Zapisane: paczka wyszła w komplecie, zwrotu nie robisz, towar zszedł ze stanu. Faktura była już wystawiona bez tego towaru: dofakturuj go w wFirmie dokumentem z WZ i kliknij „Poprawione w wFirmie” (Braki towaru → Do poprawy w wFirmie). Co dokładnie dofakturować, jest w alercie i w historii zamówienia.',
  // „Towar uzupełniony” w ramce braków (lib/karta/towar-uzupelniony.ts): tylko wyniki, po których ramki już nie ma;
  // resztę (sprawdzanie, wynik bez zmian, częściowy, błąd) pokazuje sama ramka
  'towar.bez-brakow': 'Nic do sprawdzenia: zamówienie nie ma już otwartych braków.',
  'towar.zamkniety': 'Braki zamknięte: towar zarezerwowany, zamówienie wraca do zwykłej realizacji.',
  // linki do pobrania pozycji bez stanu (akcje-cyfrowe.ts)
  'cyfrowe.nowy-link': 'Nowy link pójdzie do klienta mailem w ciągu kilku minut. Poprzedni link już nie działa.',
  'cyfrowe.przedluzone': 'Link przedłużony: klient pobierze pliki tym samym linkiem do nowego terminu.',
  // nowy link w miejsce niedziałającego przy zamkniętej bramce maila (moduł, poczta firmy, konto sklepu): powód przy linku
  'cyfrowe.nowy-link-czeka': 'Nowy link gotowy, ale mail jeszcze nie wyjdzie: powód widać przy linku. Wyjdzie sam po włączeniu tego, czego brakuje.',
  // tryb przedsprzedaży zamówienia z ramki „Przedsprzedaż” (akcje-przedsprzedaz.ts); powód czekania pokazuje sama ramka
  'przedsprzedaz.podzielone': 'Wydzielono dosyłkę: reszta zamówienia idzie do pakowania.',
  'przedsprzedaz.czeka': 'Zamówienie czeka w całości: powód widać w ramce przedsprzedaży.',
  'przedsprzedaz.split': 'Tryb zmieniony: dostępny towar pójdzie od razu, przedsprzedaż osobną paczką.',
  'przedsprzedaz.czeka-calosc': 'Zamówienie czeka w całości na towar.',
  'przedsprzedaz.bez-zmian': 'Nic do zmiany: zamówienie ma już ten tryb.',
} as const satisfies Record<string, string | ((n: number) => string)>

export type KluczKomunikatu = keyof typeof KOMUNIKATY_KARTY

/** Błędy stałe karty: kod w adresie → tekst. Teksty tu są jedynym źródłem (bramka.ts i pozycje.ts je importują). */
export const BLEDY_KARTY = {
  'brak-zamowienia': 'Nie ma takiego zamówienia.',
  'tryb-podgladu': 'Zmiany z karty działają tylko dla kont w trybie PRACA na instancji z włączonymi ekranami trybu PRACA.',
  'bez-uprawnienia': 'Nie masz uprawnienia do tej akcji (Ustawienia → Zespół i dostęp → Użytkownicy i uprawnienia).',
  'tylko-reczne': 'Firma zmienia pozycje tylko w zamówieniach ręcznych: zamówienia z kanałów zostają bez zmian.',
  'kanal-nie-zna': 'Kanał nie zna już tego zamówienia.',
  /** Komunikat, gdy w adresie jest kod spoza słownika albo treść szczegółów już wygasła. */
  // ten sam tekst po odmowie przejścia statusu, gdzie nic nie miało się zapisać
  nieznany: 'Nie udało się wykonać akcji. Odśwież kartę i sprawdź pozycje oraz historię zamówienia.',
} as const

export type KodBledu = keyof typeof BLEDY_KARTY

/** Kod błędu z treścią w ciasteczku (lib/karta/komunikaty-serwer.ts). */
export const KOD_SZCZEGOLY = 'szczegoly'
const ID_SZCZEGOLOW = /^[a-f0-9]{12}$/

/** Kod stałego błędu dla tekstu (dokładnie ten sam tekst) albo `null`, gdy tekst niesie treść z zapisu. */
export function kodBledu(tekst: string): KodBledu | null {
  for (const [kod, t] of Object.entries(BLEDY_KARTY) as [KodBledu, string][]) if (t === tekst) return kod
  return null
}

/** Tekst dla klucza z adresu; `null` dla nieznanego klucza albo brakującej/niepoprawnej liczby. */
export function tekstKomunikatu(klucz: string | null | undefined, n?: string | null): string | null {
  if (!klucz || !Object.hasOwn(KOMUNIKATY_KARTY, klucz)) return null
  const k = KOMUNIKATY_KARTY[klucz as KluczKomunikatu]
  if (typeof k === 'string') return k
  if (!n || !/^\d{1,6}$/.test(n)) return null
  return k(Number(n))
}

export interface KomunikatAkcji {
  /** Tekst błędu dla osoby (w adresie zamieniony na kod). */
  blad?: string | null
  /** Id szczegółów błędu w ciasteczku (gdy tekst nie jest błędem stałym); nadaje komunikaty-serwer.ts. */
  k?: string
  ok?: KluczKomunikatu | null
  info?: KluczKomunikatu | null
  n?: number
}

/** Adres karty z komunikatem: zawsze kod, nigdy tekst. Błąd ma pierwszeństwo przed sukcesem i informacją. */
export function adresKarty(id: string, w: KomunikatAkcji, kotwica = ''): string {
  const q = new URLSearchParams()
  if (w.blad) {
    const kod = kodBledu(w.blad)
    if (kod) q.set('blad', kod)
    else {
      q.set('blad', KOD_SZCZEGOLY)
      if (w.k && ID_SZCZEGOLOW.test(w.k)) q.set('k', w.k)
    }
  } else if (w.ok || w.info) {
    q.set(w.ok ? 'ok' : 'info', (w.ok ?? w.info)!)
    if (w.n !== undefined && typeof KOMUNIKATY_KARTY[(w.ok ?? w.info)!] === 'function') q.set('n', String(w.n))
  }
  const s = q.toString()
  return `/zamowienia/${id}${s ? `?${s}` : ''}${kotwica}`
}

/** Szczegóły błędu z ciasteczka (czyta strona karty po stronie serwera). */
export interface SzczegolyBledu {
  k: string
  tresc: string
}

/**
 * Komunikat z parametrów adresu karty (toast i baner bez JavaScriptu). `szczegoly` = treść z ciasteczka; pokazuje się
 * tylko przy zgodnym id z adresu.
 */
export function komunikatZAdresu(p: { get(k: string): string | null }, szczegoly?: SzczegolyBledu | null): { rodzaj: 'blad' | 'sukces' | 'info'; tresc: string } | null {
  const blad = p.get('blad')
  if (blad) {
    if (blad === KOD_SZCZEGOLY) {
      const k = p.get('k')
      if (k && szczegoly && szczegoly.k === k) return { rodzaj: 'blad', tresc: szczegoly.tresc.slice(0, 400) }
      return { rodzaj: 'blad', tresc: BLEDY_KARTY.nieznany }
    }
    return { rodzaj: 'blad', tresc: Object.hasOwn(BLEDY_KARTY, blad) ? BLEDY_KARTY[blad as KodBledu] : BLEDY_KARTY.nieznany }
  }
  const ok = tekstKomunikatu(p.get('ok'), p.get('n'))
  if (ok) return { rodzaj: 'sukces', tresc: ok }
  const info = tekstKomunikatu(p.get('info'), p.get('n'))
  if (info) return { rodzaj: 'info', tresc: info }
  return null
}

/** Parametry komunikatu, które karta zdejmuje z adresu po pokazaniu. */
export const PARAMETRY_KOMUNIKATU = ['ok', 'blad', 'info', 'n', 'k'] as const

/** Adres bez parametrów komunikatu (reszta zapytania i kotwica zostają), do `history.replaceState`. */
export function adresBezKomunikatu(sciezka: string, zapytanie: string, kotwica: string): string {
  const q = new URLSearchParams(zapytanie)
  for (const k of PARAMETRY_KOMUNIKATU) q.delete(k)
  const s = q.toString()
  return `${sciezka}${s ? `?${s}` : ''}${kotwica}`
}
