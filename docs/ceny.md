# Ceny w kanałach: skąd cena i gdzie kanał ma inną

Ekran **Produkty → Ceny w kanałach** (adres `/produkty/ceny`) pokazuje, jaka cena powinna być w każdej ofercie
(sklep, Allegro, Empik), skąd Kompletor ją bierze i kiedy ostatnio ją odświeżył, a obok cenę, którą ma kanał.
Wiersze z różnicą są na czerwono. Ten sam widok pobierzesz jako plik Excela (XLSX).

Domyślnie Kompletor tylko pokazuje. Cenę regularną wysyła do kanału dopiero konto z włączonym wyłącznikiem
„Wysyłaj ceny z Kompletora” (sekcja „Wysyłka cen do kanałów” niżej). Cen w wFirmie Kompletor
nie zmienia i nie rusza promocji w sklepie.

## Gdzie to jest i kto widzi

Przycisk **„Ceny w kanałach”** nad listą produktów. Ekran i plik widzi każdy, kto widzi listę produktów. Ustawienia
(cenniki, źródło ceny konta, ceny ręczne, „Odśwież z wFirmy”) zmienia osoba z uprawnieniem do dodawania produktów
(domyślnie Właściciel i Biuro).

## Cenniki

Cennik to lista cen produktów. Firma może mieć kilka, np. **detaliczny** i **hurtowy**; każde konto kanału wskazuje
swój. Dzięki temu sklep hurtowy ma ceny niezależne od detalicznych.

Cennik bierze ceny z jednego źródła:

- **z wFirmy**: z grupy cen towaru w wFirmie (np. „detaliczna”, „hurtowa”; nazwa jak w wFirmie, wielkość liter bez
  znaczenia). Cenę zmieniasz w wFirmie. Grupa, w której towar ma cenę 0, liczy się jak brak ceny. Pod formularzem
  nowego cennika widać nazwy grup cen, które przyszły w ostatnim odczycie z wFirmy.
- **wpisane w Kompletorze**: cenę wpisujesz na tym ekranie (sekcja „Ceny wpisane ręcznie”, po SKU). Cena musi być
  większa od zera; pusta kwota usuwa cenę.

Cennik poprawisz albo usuniesz przyciskiem **„Zmień”** przy cenniku: nazwę, grupę cen w wFirmie (np. po literówce) albo
walutę cennika wpisanego w Kompletorze. Po zmianie grupy cen dotychczasowe ceny są nieaktualne do kolejnego odczytu
z wFirmy. Cennika, który wskazuje konto kanału, nie da się usunąć: najpierw zmień źródło ceny tego konta.

### Kiedy zmiana z wFirmy dojdzie do Kompletora

Ceny z wFirmy przychodzą przy pełnym odczycie stanów z wFirmy: co noc oraz po kliknięciu **„Odśwież z wFirmy”**
(albo „Synchronizuj stany” na liście produktów). Po kliknięciu nowe ceny są w Kompletorze po kilku minutach.
Odczyt cen nie wysyła do wFirmy żadnego dodatkowego zapytania: ceny są w tej samej odpowiedzi co stany.

Przy każdym cenniku z wFirmy widać datę ostatniego pełnego odczytu, a przy każdej ofercie: kiedy cena została
odświeżona. Towar, który w danej grupie cen nie ma już ceny albo nie wrócił w ostatnim odczycie, ma status
**„cena nieaktualna”**: Kompletor nie liczy z niej ceny oczekiwanej, dopóki wFirma znów jej nie poda.

Gdy ceny z odczytu nie zapiszą się w Kompletorze (np. błąd bazy), stany i tak się zapisują, firma dostaje
powiadomienie „wFirma: ceny do cenników nie zapisały się”, a cenniki z wFirmy nie dostają nowej daty odczytu. Pierwszy
odczyt bez błędów zamyka powiadomienie.

### Kiedy cennik z wFirmy nie działa

Cennik z wFirmy odświeża się **tylko** przy pełnym odczycie stanów z wFirmy, czyli w firmie, w której stany prowadzi
lustro wFirmy (**Ustawienia → Dokumenty i faktury → Dokumenty sprzedaży**, „Kto prowadzi stan magazynu”: „Lustro magazynu wFirmy”). Firma, w której stany prowadzi Kompletor, nie może
założyć cennika z wFirmy: Kompletor odmówi i wyjaśni dlaczego, bo takie ceny nigdy by się nie odczytały. Taka firma
zakłada cennik „wpisane w Kompletorze”.

Odczyt obejmuje tylko towary z magazynu wFirmy, który lustro czyta. Produkt bez stanu (np. e-book, usługa) albo towar
z innego magazynu wFirmy nie wraca w odczycie, więc w cenniku z wFirmy nie dostanie ceny (status „brak ceny
w cenniku”). Dla takich produktów ustaw cenę ręczną oferty albo osobny cennik wpisany w Kompletorze.

## Skąd cena w kanale (każde konto osobno)

- **nie ruszaj (własne ceny kanału)**: domyślnie. Kanał ma własne ceny, Kompletor ich nie porównuje; wiersz ma status
  „kanał ma własne ceny”.
- **cennik X**: cena oferty to cena produktu z cennika X.
- **cennik X + narzut**: np. Allegro +10% względem cennika detalicznego (narzut może być ujemny, wtedy to rabat).
  Wynik zaokrąglony do grosza.

Oferta, która sprzedaje kilka sztuk w paczce, dostaje cenę jednej sztuki × liczba sztuk; produkt na wagę: cena za
kilogram × waga w ofercie.

**Cena ręczna oferty** wygrywa z cennikiem konta: np. jedna oferta Allegro w innej cenie niż reszta. Ustawisz ją dla
każdej oferty: wpisz numer oferty (albo znajdź ją szukaniem nad tabelą i kliknij „cena ręczna” w wierszu).

## Waluta

Każdy cennik ma walutę: cennik z wFirmy jest w PLN, cennik wpisany w Kompletorze może mieć inną (np. EUR). Kompletor
nie przelicza kursów. Gdy kanał podaje cenę w innej walucie niż cennik konta (np. sklep w EUR), wiersz ma status
**„inna waluta”** zamiast różnicy, a ustawienie takiego cennika na koncie w innej walucie zostaje odrzucone. Waluta
oferty pochodzi z „Pobierz oferty” (sklep WooCommerce: waluta sklepu z jego ustawień, Allegro i Empik: waluta oferty).

## Cena w kanale i promocje

Cenę z kanału Kompletor zna z **„Pobierz oferty”** (Ustawienia → Sprzedaż i kanały → Kanały sprzedaży → konto).
Przy cenie widać datę tego odczytu.

Porównujemy zawsze **cenę regularną** kanału: w sklepie WooCommerce cenę zwykłą (nie promocyjną), w Empiku cenę sprzed
rabatu. Jeśli w kanale trwa promocja, wiersz ma pomarańczowe oznaczenie „promocja” z ceną promocyjną i datą końca.
Promocja nigdy nie jest różnicą do poprawienia: Kompletor promocji nie przechowuje i nie zmienia (ceny promocyjne
i kupony zostają w sklepie). Allegro podaje cenę oferty bez informacji o rabatach, więc przy Allegro oznaczenia
promocji nie ma. Rabat Empiku, którego Kompletor nie umie odczytać, daje „kanał nie podał ceny” zamiast różnicy.

## Wysyłka cen do kanałów

Karta **„Wysyłka cen do kanałów”** na tym samym ekranie (Produkty → Ceny w kanałach, adres `/produkty/ceny#wysylka`)
pokazuje, które konta wysyłają ceny, a które nie i dlaczego.

**Wyłącznik jest na koncie**, domyślnie wyłączony: Ustawienia → Sprzedaż i kanały → Kanały sprzedaży → konto → sekcja
„Zapis do sklepu” → **„Wysyłaj ceny z Kompletora”**. Włącza go osoba z uprawnieniem do zmiany trybu kanału. Konto
wysyła ceny tylko wtedy, gdy ma włączony „Zapis do sklepu”, wersję integracji z zapisem i źródło ceny inne niż
„nie ruszaj”. Wyłączenie „Zapisu do sklepu” wyłącza też wysyłkę cen.

**Kiedy ceny wychodzą.** Same, po pełnym odczycie cen z wFirmy i po „Pobierz oferty” na koncie, które wysyła ceny.
Przycisk **„Wyślij ceny teraz”** robi to od razu (osoba z uprawnieniem do dodawania produktów). Idą tylko oferty ze
statusem „różnica”, najwyżej 2000 na konto w jednym przebiegu; na Allegro najwyżej 100 różnych cen w jednym przebiegu
(każda różna cena to osobne polecenie zmiany w Allegro), reszta idzie w następnym.

**Konto w podglądzie nic nie wysyła.** Konto w trybie „Tylko podgląd” liczy, co by wysłało, ale nie wysyła niczego,
także cen; „Wysyłaj ceny z Kompletora” da się włączyć dopiero w trybie pracy. To samo, gdy instancja nie pozwala tej
firmie na tryb pracy (firma przechodząca z BaseLinkera, wyłącznik ustawia administrator serwera).

**Podgląd.** **„Podgląd wysyłki cen”** pokazuje, co by wyszło: liczbę ofert, sumę zmian, ceny czekające na
potwierdzenie i pominięte z powodem. Podgląd niczego nie wysyła.

**Próg i dolna granica.** Zmiana ceny o więcej niż próg (domyślnie 30% ceny w kanale; pole „Próg zmiany ceny (%)”,
od 1 do 100) nie wychodzi sama. Obniżka poniżej dolnej granicy (domyślnie 50% ceny w kanale; pole „Dolna granica
obniżki (%)”, od 1 do 99) i oferta, dla której kanał nie podał ceny, czekają zawsze, przy każdym progu. Taka cena
czeka w podglądzie na **„Potwierdź”**; potwierdzenie dotyczy tej jednej kwoty i jest ważne 7 dni, inna kwota znowu
czeka. Próg liczymy dokładnie, bez zaokrąglania (30,04% przy progu 30% czeka).

**Co jest pomijane i dlaczego:**

| Sytuacja | Dlaczego |
|---|---|
| status inny niż „różnica” (inna waluta, cena nieaktualna, brak ceny w cenniku, kanał nie podał ceny) | nie wiadomo na pewno, jaka cena jest dobra |
| **„odczyt nieaktualny”**: ostatni „Pobierz oferty” na koncie starszy niż 24 h | cena w kanale mogła się zmienić; najpierw „Pobierz oferty” |
| w kanale trwa promocja z ceną równą albo wyższą od nowej ceny regularnej | nowa cena regularna zrobiłaby z promocji podwyżkę |
| cena wysłana, a kolejny „Pobierz oferty” jeszcze jej nie widział | czekamy na odczyt po wysyłce; dopiero gdy odczyt PO wysyłce dalej pokazuje inną cenę, ta sama cena idzie drugi raz, najwcześniej po oknie pełnego zapisu konta (domyślnie 24 h) |
| kanał 3 razy nie pokazał wysłanej ceny | koniec ponowień i powiadomienie z listą takich ofert konta; kolejna oferta na liście daje nowe powiadomienie (poprzednie się zamyka), ta sama lista nie powtarza go; cena wraca po zmianie ceny |
| kanał odrzucił tę samą cenę | nie ponawiamy w pętli; wraca po oknie pełnego zapisu konta albo po zmianie ceny; błąd trafia do powiadomień |
| Empik: oferta z rabatem (trwającym albo zaplanowanym), z kilkoma cenami, z cenami progowymi albo odczyt oferty bez kompletu cen | import cen Empiku zastępuje wszystkie ceny oferty, więc wysłanie samej ceny skasowałoby rabat; gdy odczyt nie pokazuje wszystkich cen, Kompletor odmawia |
| WooCommerce: sklep z cenami netto albo w innej walucie | Kompletor wysyła cenę brutto; wysyłamy tylko cenę regularną, nigdy promocyjną |
| WooCommerce: promocja w sklepie (trwająca albo zaplanowana) z ceną równą albo wyższą od nowej | tuż przed wysyłką Kompletor czyta promocje oferty ze sklepu; gdy odczyt się nie uda, nic nie wychodzi i próba wraca w następnym przebiegu |

**Wstrzymanie.** Gdy ostatni odczyt cen z wFirmy skończył się błędem (otwarte powiadomienie o niezapisanych cenach)
albo pełny odczyt nie doszedł do zapisu cen, nic nie wychodzi do żadnego kanału, dopóki kolejny pełny odczyt nie
zapisze cen bez błędu.

**Przerwana wysyłka.** Przed każdym żądaniem do kanału Kompletor zapisuje ślad próby. Gdy przebieg przerwie się
w połowie albo kanał chwilowo nie odpowie, następny przebieg kończy tę samą próbę (to samo polecenie w kanale), bez
drugiej zmiany. Każda przerwana próba jest kończona osobno swoim poleceniem, a pozostałe zmiany cen konta wychodzą w tym
samym przebiegu nowym poleceniem (najwyżej 5 poleceń na konto i przebieg; nadmiar przerwanych prób czeka na następny).
Nowa próba tej samej ceny po oknie pełnego zapisu to nowe polecenie.

**Po wysłaniu.** Odrzucenie przez kanał trafia do powiadomień (jedno na konto i przebieg). Nową cenę w kolumnie
„Cena w kanale” pokazuje kolejny „Pobierz oferty”. Empik przetwarza plik cen u siebie: wynik importu (także wiersze
odrzucone) Kompletor odczytuje w następnym przebiegu (do 5 importów konta naraz, od najstarszego) i odrzuconą cenę
oznacza błędem z powiadomieniem. Import, którego Empik nie skończył w 6 h od wysłania, nieznany status importu albo
wynik w nieznanym kształcie nie liczą się jako przyjęte: ceny są „niepotwierdzone” i sprawdza je kolejny
„Pobierz oferty” (zwykły licznik 3 prób), a import w toku nie wstrzymuje odczytu późniejszych.

## Statusy wiersza

| Status | Co znaczy |
|---|---|
| zgodna | cena regularna w kanale = cena wg Kompletora |
| różnica | kanał ma inną cenę; kolumna „Różnica” = cena w kanale − cena wg Kompletora (zł i %) |
| brak ceny w cenniku | produkt nie ma ceny w cenniku konta (np. nie ma jej w tej grupie cen w wFirmie albo cena to 0) |
| cena nieaktualna | cennik z wFirmy nie potwierdził tej ceny w ostatnim pełnym odczycie (towar stracił cenę w grupie, zniknął z odczytu albo odczyt miał błąd) |
| inna waluta | kanał podaje cenę w innej walucie niż cennik konta; kwot nie porównujemy |
| kanał nie podał ceny | ostatni odczyt ofert nie miał ceny (np. sklep z cenami netto bez stawki VAT) albo ofert jeszcze nie pobrano |
| kanał ma własne ceny | konto ustawione na „nie ruszaj” |

## Szukanie i plik Excela

Nad tabelą ofert: konto, status, szukanie po nazwie produktu, SKU albo numerze oferty; tabela ma strony po 100 ofert.
**„Pobierz XLSX”** zapisuje wszystkie wiersze z bieżącym filtrem. Kolumny: konto, oferta, SKU, produkt, cena w kanale
i data odczytu, cena wg Kompletora, różnica w zł i %, skąd cena, kiedy odświeżona i zmieniona, status, promocja
w kanale.

## Czego jeszcze nie ma

- Zmiany ceny w ofercie Empiku z rabatem i w sklepie WooCommerce z cenami netto (takie oferty są pomijane).
- Odczytu cen z wFirmy dla firmy, w której stany prowadzi Kompletor, i dla produktów spoza magazynu lustra.
- Przeliczania walut.
- Importu cennika z pliku i historii zmian ceny na karcie produktu (zmiany ustawień są w dzienniku zmian).
