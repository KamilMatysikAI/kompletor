# Stan magazynu i dokumenty sprzedaży

Kompletor działa z programem do faktur i bez niego. Firma bez programu do faktur przyjmuje zamówienie, pakuje je, wysyła i zamyka, a towar schodzi ze stanu sam.

## Gdzie to jest

- **Ustawienia → Dokumenty i faktury → Dane firmy** (`/ustawienia/firma`): nazwa, NIP, adres, e-mail kontaktowy, e-mail biura, telefon, rachunek bankowy. Widzi osoba z uprawnieniem „Ustawienia”.
- **Ustawienia → Dokumenty i faktury → Dokumenty sprzedaży** (`/ustawienia/dokumenty`): kto prowadzi stan magazynu, program do faktur, wyłącznik „Wystawiaj faktury z Kompletora”, kiedy wystawiać dokument, seria numeracji dla KSeF, pozycja wysyłki. Ta sama rola.
- **Finanse → Faktury** (`/faktury`, menu boczne, grupa „Finanse”): lista faktur i korekt ze wszystkich programów (opis niżej, „Lista faktur i korekt”). Widzi osoba z uprawnieniem „Faktura na karcie zamówienia” (rola Biuro i Właściciel); PDF dodatkowo wymaga uprawnienia do danych klienta.
- **Zamówienia → karta zamówienia → sekcja „Dokument sprzedaży”** (`/zamowienia/<id>`): status i numer dokumentu, a dla dokumentów Fakturowni i Faktur Kompletora także PDF. PDF wymaga uprawnienia do danych klienta.

## Kto prowadzi stan magazynu

Nowa firma prowadzi stan w Kompletorze. Stan możesz poprawić na karcie produktu. W obiegu Fakturowni kompletny towar jest rezerwowany lokalnie oraz jako RES w Fakturowni, a po nadaniu sprzedaż i WZ rozlicza Fakturownia. [Obieg ZK](integracje/fakturownia.md).

## Archiwum wFirmy i zmiana programu

Dotychczasowe numery dokumentów, dane zamówień i powiązania produktów nadal można odczytać w Kompletorze. Oryginały PDF pobierzesz w archiwum wFirmy. Zadania odczytu i wystawiania w wFirmie zostały wycofane.

Przed aktualizacją firmy korzystającej z lustra wFirmy rozlicz dokumenty w toku, zwroty i ruchy oczekujące na potwierdzenie stanu. Jeżeli po aktualizacji takie pozycje blokują zmianę źródła, zgłoś je administratorowi. Gdy stan jest uzgodniony, w ustawieniach dokumentów sprzedaży zaznacz **„Przełącz prowadzenie stanu na Kompletor”**, wskaż nowy program do faktur i zapisz formularz. Zmiana źródła i programu zapisuje się w jednej transakcji.

## Program do faktur

| Program | Co dziś robi |
|---|---|
| Bez programu do faktur | Kompletor nie wystawia dokumentów. Zamówienie zamyka się po wysyłce bez faktury, bez alertu „wydane bez dokumentu” i bez wpisu do ręcznego zamknięcia. E-book kończy się przyciskiem „Odebrane”. Fakturę, jeśli klient o nią prosi, wystawiasz poza systemem. |
| [Fakturownia](integracje/fakturownia.md) | Synchronizuje stany i ceny całego katalogu albo wskazanych SKU. W obiegu ZK rezerwuje towar, po nadaniu wystawia paragon lub fakturę i rozlicza WZ. Zapisuje PDF przy zamówieniu, a dokument Allegro przekazuje do kanału. Korektę VAT przy zwrocie zlecasz na karcie zwrotu. |
| Faktury Kompletora + KSeF (dawniej „KSeF bezpośrednio”) | Kompletor nadaje numer z serii, wysyła fakturę FA(3) firm do KSeF i zapisuje numer KSeF i UPO, a osobom prywatnym wystawia fakturę imienną poza KSeF, gdy włączysz „Wystawiaj faktury z Kompletora”. PDF z naszego generatora, mail „Faktura” z PDF. Domyślnie środowisko testowe KSeF. Opis niżej („Faktury Kompletora + KSeF”) i w [KSeF bez wFirmy](integracje/ksef.md). |

Nowa firma zaczyna z programem „Bez programu do faktur”.

## Kiedy wystawiać

- **Dokument powstaje**: po spakowaniu, przy „Do wysyłki / Do odbioru” albo po nadaniu. Z programem „Faktury Kompletora + KSeF” także **„po opłaceniu (od razu)”**: faktura powstaje zaraz po zaksięgowaniu płatności (przedsprzedaż, produkty cyfrowe), bez pobrania i bez zamówień nieopłaconych, a mail „Faktura” wychodzi do klienta zaraz po jej wystawieniu, bez czekania na wysyłkę. Po wystawieniu faktury pozycji zamówienia nie zmienisz i zamówienia nie podzielisz na paczki (faktura obejmuje całość). Gdy przy pakowaniu wyjdzie brak rozliczony zwrotem pieniędzy albo mniejszym pobraniem, albo zamówienie zostanie anulowane, faktura dostaje znacznik **„Do korekty”** na liście faktur i na karcie zamówienia, a w Alertach pojawia się „Faktura do korekty”: korektę wystawiasz ręcznie.
- **Tylko gdy klient prosi o fakturę**: dokument tylko dla zamówień z prośbą o fakturę (np. z NIP).
- **Dokument przed wysyłką**: towar nie wyjdzie z magazynu, dopóki dokument nie jest wystawiony. Wymaga programu do faktur.
- **Rodzaj dokumentu**: Faktury Kompletora wystawiają fakturę. W obiegu ZK Fakturownia wybiera fakturę albo paragon według danych zamówienia. Warunkiem wystawienia jest komplet towaru i nadanie z etykietą oraz numerem przesyłki.

W Fakturowni ustawienia wystawiania są w sekcji obiegu ZK. Dokument może być wystawiony w walucie zamówienia. [Ustawienia Fakturowni](integracje/fakturownia.md).

## Lista faktur i korekt

**Finanse → Faktury** (`/faktury`), jak „Faktury i paragony” w BaseLinkerze.

- **Zakładki** „Faktury” i „Korekty”. Domyślnie bieżący miesiąc; „Rok: Wszystkie” pokazuje całość.
- **Strony:** pod listą „1–50 z 312”, „Na stronie: 25 / 50 / 100 / 250” i „‹ Poprzednia / Następna ›”, jak na liście zamówień. Bez górnego limitu: każdą fakturę i korektę znajdziesz, przewijając strony. Strona, liczba na stronie i filtry są w adresie, więc link i odświeżenie dają ten sam widok; zmiana filtra albo zakładki wraca na pierwszą stronę.
- **Filtry** widać od razu pod wyszukiwarką (bez przycisku „Filtry”; na telefonie po dwa w rzędzie): seria (początek numeru, np. `FV`), numer (faktury, zamówienia albo numer KSeF; pole szukania nad filtrami), miesiąc, rok, nabywca, stan: „Wystawione (wszystkie)”, „Wysłane do KSeF”, „Wystawione poza KSeF (osoby prywatne)”, „Do wystawienia albo w drodze”, „Błąd wystawienia”. Wybór z listy działa od razu, pola tekstowe (seria, nabywca) po Enter. „Wyczyść filtry (n)” pokazuje, ile filtrów jest ustawionych.
- **Nabywca:** fragment imienia, nazwiska albo nazwy firmy (od 3 liter, także środek słowa, bez względu na wielkość liter i polskie znaki), albo pełny NIP (z „PL”, myślnikami albo spacjami albo bez), e-mail lub telefon nabywcy. Imię, nazwisko i firmę szukamy po jawnym polu wyszukiwania, NIP, e-mail i telefon po skrótach pełnej wartości, w obu przypadkach bez odszyfrowywania danych klientów i we wszystkich latach (rok i miesiąc zawężasz osobno). Wpisana fraza nie trafia do adresu strony jawnie, tylko jako zaszyfrowany znacznik ważny 2 godziny dla Ciebie. Pole widzi osoba z uprawnieniem do danych klientów, a wyszukanie zostaje w dzienniku podglądów danych klienta (cel „Wyszukiwanie”, liczba trafień, bez wpisanej frazy). Jeden nabywca: najwyżej 500 najnowszych zamówień; gdy ma ich więcej, lista o tym mówi. Więcej: [Dane klienta](dane-klienta.md), „Co jest jawne, a co zaszyfrowane”.
- **Kolumny:** numer z programu (pod spodem identyfikator w Kompletorze), zamówienie (link do karty), nabywca (firma albo osoba prywatna), brutto, data, stan (wystawiona, w kolejce, błąd, wysłana do KSeF z numerem KSeF) z programem („Fakturownia”, „KSeF”, „Kompletor” lub archiwalna „wFirma”) i powodem błędu. Przy dokumentach Faktur Kompletora z numerem data to **data wystawienia** i po niej działa filtr miesiąca i roku (tak samo jak w CSV); szkic bez numeru pokazuje chwilę przygotowania. Znacznik „Do korekty” oznacza fakturę, po której wystawieniu doszedł brak z rozliczeniem albo anulowanie.
- **Akcje w wierszu:** PDF dokumentu Fakturowni lub Faktur Kompletora, „Wyślij do KSeF” dla szkicu, „Ponów” po błędzie KSeF, „Wystaw fakturę” dla szkicu osoby prywatnej poza KSeF i „Korekta” otwierająca formularz zwrotu. W zakładce Korekty link „Zwrot” prowadzi do powiązanej sprawy.
- **PDF z tej strony** (przycisk nad listą): jeden plik z dokumentami z bieżącej strony, najwyżej 50 naraz. Dokument bez PDF-u (np. szkic) jest pomijany.
- **PDF za filtr** (przycisk nad listą, gdy wybrany jest rok albo miesiąc): jeden plik z fakturami i korektami z bieżącego filtra, bez względu na otwartą zakładkę, ze wszystkich stron (najwyżej 200), także dokumenty wystawione poza KSeF, od najstarszego. Dokumenty Faktur Kompletora liczą się po dacie wystawienia, więc za ten sam miesiąc PDF i CSV dla księgowej mają te same dokumenty.
- **CSV dla księgowej** (przycisk nad listą przy programie „Faktury Kompletora + KSeF”): zestawienie wystawionych faktur i korekt, w KSeF i poza KSeF, z **datą wystawienia** w wybranym miesiącu albo roku (filtry seria, nabywca i stan też działają). Kolumny: numer, data wystawienia, rodzaj (VAT/KOR), status (KSeF / poza KSeF), numer KSeF, nabywca, NIP (puste dla osoby prywatnej), netto, VAT, brutto, stawka, waluta, uwagi. Dokument z kilkoma stawkami VAT ma kilka wierszy z tym samym numerem. Plik otwiera się w Excelu (średnik, przecinek dziesiętny); tekst zaczynający się od =, +, - albo @ dostaje apostrof, żeby arkusz nie potraktował go jak formuły. Faktura i korekta poza KSeF mają treść zapisaną (zaszyfrowaną) w chwili wystawienia, więc PDF i CSV pokazują zawsze to, co wystawiono, także po zmianie zamówienia, produktu albo ustawień. Przy starszych dokumentach, gdy dane zamówienia zmieniły się po wystawieniu, wiersz ma kwoty z chwili wystawienia z uwagą. Wymaga uprawnienia do danych klientów; każde pobranie zostaje w dzienniku podglądów danych klienta (liczba dokumentów, bez danych nabywców).
- Przy wyłączonym „Wystawiaj faktury z Kompletora” lista działa, a „Ponów” i „Wyślij do KSeF” są widoczne i nieaktywne z powodem.

## Faktury Kompletora + KSeF

Ustawienia → Dokumenty i faktury → Dokumenty sprzedaży → program „Faktury Kompletora + KSeF” (dawniej „KSeF bezpośrednio”), karta „Numeracja i KSeF”:

- **Seria faktur:** kod (np. `FV`), wzór numeru, numeracja od nowa co miesiąc, co rok albo nigdy. Wzór jak w BaseLinkerze: `%N` numer, `%M` miesiąc, `%Y` rok, `%D` dzień (np. `%N/%M/%Y` daje `7/11/2026`); działa też zapis `{NR}/{MM}/{RRRR}`.
- **Seria korekt:** osobny kod i wzór (domyślnie `%N/%M/%Y/K`), własny licznik. Wzór musi różnić się od wzoru faktur.
- **Numer nadaje się raz,** przy pierwszej wysyłce, w jednej transakcji z licznikiem serii: dwie faktury wysyłane w tej samej chwili dostają kolejne numery bez dziur i dubli. Ponowienie wysyła ten sam numer.
- **Środowisko KSeF:** testowe (domyślne, bez skutków podatkowych), przedprodukcyjne albo produkcyjne. Produkcyjne działa dopiero, gdy operator serwera je otworzy (zmienne `KSEF_PROD_ENABLED=1` i NIP firmy w `KSEF_PROD_NIPS`); bez tego ekran pisze, dlaczego nic nie wyjdzie.
- **Token KSeF firmy:** wklejasz go raz (generujesz w Aplikacji Podatnika KSeF dla NIP-u firmy). Zapisujemy go zaszyfrowany i nigdy nie pokazujemy.
- **Kiedy wysyła:** w momencie z „Kiedy wystawiać” (np. po spakowaniu), dla zamówień, które doszły do niego po włączeniu wystawiania; automat sprawdza co 2 minuty. Z karty zamówienia (sekcja „Dokument sprzedaży” → „Faktura KSeF”) i z listy faktur wyślesz ją od razu przyciskiem „Wyślij do KSeF”.
- **Po wysyłce:** KSeF przetwarza fakturę chwilę; numer KSeF i UPO zapisują się same (lista pokazuje „Wysłana do KSeF: <numer KSeF>”). Odrzucenie przez KSeF albo brak odpowiedzi = „Błąd” z powodem i „Ponów”. Gdy odpowiedź zginęła, a KSeF fakturę przyjął, ponowienie nie robi drugiej faktury: KSeF rozpoznaje ten sam numer i podaje numer KSeF pierwszej wysyłki.
- **Wysłana, stan do sprawdzenia:** gdy KSeF przyjął fakturę do przetwarzania, a odczyt jej stanu się nie udał (przerwa w sieci, limit żądań KSeF), faktura nie dostaje „Błędu”: lista pokazuje „W kolejce” z opisem, a automat co 2 minuty pyta KSeF o jej stan, bez drugiej wysyłki. Po około godzinie nieudanych prób pojawia się „Błąd” z „Ponów”, które też najpierw pyta KSeF o stan. Brakujący numer KSeF albo UPO przyjętej faktury automat dociąga sam przez 7 dni.
- **Bez schematów FA(3) na serwerze** faktury nie wychodzą do KSeF (powód widać przy „Wyślij do KSeF”) i nie zużywają numeru z serii.
- **Automatyczne ponowienie:** gdy faktura nie wyszła z przyczyny technicznej (przerwa w sieci, KSeF chwilowo niedostępny albo ograniczył liczbę żądań, nieudane logowanie, przerwana wysyłka), system ponawia ją sam do 6 razy w rosnących odstępach (od 2 minut do 2 godzin), zawsze z tym samym numerem; lista pokazuje, o której będzie kolejna próba. Odrzucenie przez KSeF i błędy danych czekają na „Ponów” po poprawce. Po zapisaniu nowego tokenu KSeF (Ustawienia → Dokumenty i faktury → Dokumenty sprzedaży → Numeracja i KSeF) faktury, które nie wyszły przez nieudane logowanie albo brak tokenu, wracają do automatu same, z pełną pulą ponowień: nie trzeba klikać „Ponów” przy każdej. Gdy KSeF odrzuci już samo otwarcie sesji, lista pokazuje „KSeF odrzucił otwarcie sesji”: faktura nie została wysłana i czeka na „Ponów”.
- **Numer KSeF albo UPO do sprawdzenia:** gdy po przyjęciu faktury system przez 10 prób nie zdoła pobrać numeru KSeF albo UPO, lista pokazuje komunikat, żeby sprawdzić je ręcznie w Aplikacji Podatnika KSeF.
- **Wydruk po zmianie danych:** PDF faktury KSeF powstaje z danych w Kompletorze. Gdy ktoś zmienił dane zamówienia albo nabywcy po wysyłce, PDF ma czerwone ostrzeżenie, że wiążąca jest faktura w KSeF.
- **Seria tylko dla Kompletora:** numerów z serii KSeF nie używaj w innym programie do faktur na tym samym NIP-ie.
- **Data wystawienia przy ponowieniu:** faktura zachowuje datę wystawienia i numer z pierwszej próby, także gdy „Ponów” po odrzuceniu idzie następnego dnia albo w następnym miesiącu. [do ustalenia z księgową: czy przy ponowieniu po odrzuceniu w innym dniu albo miesiącu datą wystawienia ma być data przesłania do KSeF, art. 106na] Drugi wariant (data przesłania, numer bez zmian) jest gotowy i włącza go operator serwera ustawieniem firmy `ksef.dataPrzyPonowieniu = DZIEN_WYSYLKI`.
- **Korekta:** na karcie zwrotu („Korekta faktury” → „Wyślij korektę do KSeF”), gdy faktura jest przyjęta w KSeF. Korekta dostaje numer z serii korekt i wskazuje numer KSeF faktury korygowanej.
- **Osoba prywatna (bez NIP-u) poza KSeF** (domyślnie, „Faktury dla osób prywatnych (bez NIP) też do KSeF” wyłączone): Kompletor wystawia fakturę imienną z numerem z tej samej serii, z datą wystawienia i sumami zamrożonymi przy wystawieniu, bez wysyłki do KSeF i bez tokenu KSeF. Na fakturze musi być imię i nazwisko oraz adres nabywcy (z danych do faktury, a bez nich z adresu dostawy); paczkomat bez adresu nabywcy = jasny komunikat, czego brakuje, i numer nie jest zużyty. Na karcie zamówienia („Faktura poza KSeF”) są przyciski **„Wystaw fakturę”** i po wystawieniu **„Pobierz PDF”**; PDF nie ma numeru KSeF ani stopki o KSeF. Mail „Faktura” do klienta zawiera ten PDF. Korekta przy zwrocie: na karcie zwrotu **„Wystaw korektę”** (numer z serii korekt, PDF korekty, bez KSeF).
- Zaznaczone „Faktury dla osób prywatnych (bez NIP) też do KSeF”: faktura osoby prywatnej idzie do KSeF jak faktura firmy (bez NIP-u nabywcy).
- **Po opłaceniu (od razu):** w „Kiedy wystawiać” (tylko z tym programem) faktura powstaje zaraz po zaksięgowaniu płatności, bez czekania na pakowanie: przedsprzedaż i produkty cyfrowe. Nie dotyczy pobrania ani zamówień nieopłaconych, a spakowanie nie robi drugiej faktury. Zmiana zamówienia po wystawieniu (np. brak towaru przy pakowaniu) wymaga korekty.
- Pierwszą fakturę po włączeniu produkcji sprawdź w Aplikacji Podatnika KSeF.

## Zwrot towaru przy stanie prowadzonym przez Kompletor

Przy zwrocie paczki wybierz „Na stan” albo „Uszkodzone”. Towar przyjęty na stan wraca do sprzedaży. Uszkodzony produkt pozostaje poza stanem.

Jeżeli do zamówienia wystawiono dokument, rozlicz korektę na karcie zwrotu. Przy Fakturach Kompletora możesz wystawić korektę poza KSeF albo wysłać ją do KSeF, zależnie od dokumentu pierwotnego. W obiegu ZK możesz zlecić korektę obsługiwanej faktury VAT w Fakturowni. Zwrot paragonu rozlicz w ewidencji zwrotów Fakturowni. [Zwroty i reklamacje](zwroty-i-reklamacje.md), [Fakturownia](integracje/fakturownia.md#zwroty-i-korekty-faktur).

## Dane firmy

Profil firmy czytają: szkic faktury KSeF (sprzedawca), dane nadawcy przesyłek, stopki maili (nazwa, adres, NIP, telefon, e-mail kontaktowy) i wydruki. Jeśli konfiguracja firmy ma już osobne dane sprzedawcy dla KSeF albo osobny adres nadania przesyłek, te wartości wygrywają z profilem. NIP i numer rachunku są sprawdzane sumą kontrolną. Strefa czasowa (Europe/Warsaw) i waluta (PLN) są na razie stałe.

Każda zmiana w obu ekranach trafia do dziennika zmian firmy (kto, kiedy, wartość przed i po).

### Logo firmy

**Gdzie to jest:** Ustawienia → Dokumenty i faktury → Dane firmy → sekcja **„Logo”** (adres `/ustawienia/firma`), widzą osoby z uprawnieniem „Ustawienia” (domyślnie właściciel). Pole pliku „Wgraj logo” i przycisk „Zapisz logo”; przy wgranym logo podgląd, „Zmień logo” i „Usuń logo”.

- Plik: PNG albo JPG, do 2 MB. SVG, PDF, GIF i pliki udające obraz są odrzucane (Kompletor sprawdza zawartość pliku, nie nazwę). Kompletor zmniejsza logo sam i zapisuje je od nowa, bez danych z aparatu.
- Gdzie się pokazuje: karta zamówienia (kompletacja) i lista wysyłkowa (wydruki), maile do klientów. W mailach logo sklepu z Ustawienia → Komunikacja i poczta → Poczta (jeśli je podano) ma pierwszeństwo przed logo firmy; logo firmy idzie w samym mailu, bez linku do panelu.
- Logo jest zapisane w bazie, więc panel, wydruki i wysyłka maili widzą to samo logo także wtedy, gdy panel i zadania w tle działają w osobnych kontenerach z osobnymi wolumenami. Logo wgrane przed tą zmianą (plik w wolumenie zdjęć panelu) przenosi się do bazy samo przy pierwszym wyświetleniu w panelu.
- Zmiana i usunięcie nie kasują plików: poprzednie logo trafia do archiwum firmy (katalog `old/` z datą w wolumenie zdjęć).

## Czego te ekrany nie robią

- Same nie wystawiają dokumentów: robi to worker wybranego programu po włączeniu „Wystawiaj faktury z Kompletora”. Listę faktur i korekt masz w Obsługa zamówień → Faktury; anulowania faktury w Kompletorze nie ma (w wFirmie anulujesz w wFirmie, w KSeF faktury się nie anuluje, tylko koryguje).
- Kompletor nie wystawia paragonów w Fakturowni ani nie obsługuje fiskalizacji paragonów.
- Zapis ustawień nie zmienia stanu towarów. Stan poprawiasz korektą na karcie produktu lub osobno włączasz synchronizację wybranych produktów z Fakturowni.
- Logo wgrywasz w Ustawienia → Dokumenty i faktury → Dane firmy (sekcja „Logo”), nie na ekranie Dokumenty sprzedaży.
- Nie przyjmują zwrotów: zwrot po anulowaniu przyjmujesz przyciskiem „Przyjmij zwrot na stan” na karcie zamówienia (opis wyżej).
- Nie pokazują listy dokumentów WZ z wFirmy. Zamówienie rozliczone dokumentem WZ ma wpis w historii na karcie zamówienia, a niepołączone WZ widać w raporcie rozjazdów.
