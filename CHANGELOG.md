# Dziennik zmian

Każde publiczne wydanie Kompletora: co się zmieniło i co zrobić przy aktualizacji. Wersje mają postać RRRR.MM.DD (data wydania).

## 2026.12.27

Zmiany od wydania 2026.12.13. Pliki do druku przy produktach, etykiety z datą rysowane z danych produktu, faktura wgrywana do zamówienia Allegro, własne gabaryty paczek, dokładniejsze śledzenie przesyłek i pilnowanie wpłat z linku PayU. Wydanie zawiera też poprawki bezpieczeństwa, zalecana aktualizacja.

### Aktualizacja

- **Poprawki bezpieczeństwa, zalecana aktualizacja.**
- 9 nowych migracji bazy (faktury do kanału, data wpłaty ze sklepu, pliki do druku, etykiety z szablonu i ich wygląd kolorowy). Kontener wykonuje je sam przy starcie (`prisma migrate deploy`).
- **Działa od razu po aktualizacji:** śledzenie przesyłek, pilnowanie wpłat z linku PayU (gdy płatności online masz już włączone), przyjmowanie e-booków zamkniętych przez WooCommerce i zamówień opłaconych po dacie startu konta.
- **Włączasz albo ustawiasz sam:** pliki do druku i etykiety z szablonu, wgrywanie faktur do Allegro, gabaryty paczek. Bez ustawień gabaryty działają jak dotąd.
- **Program druku 0.3.0** jest potrzebny tylko na komputerach, które mają drukować pliki produktów. Najpierw zaktualizuj serwer, potem program druku: starszy serwer nie przyjmie stanu drukarek ze stanowiska, które ma drukarkę etykiet kolorowych. Opis w [Druku](docs/druk.md).
- **Instalacje z wieloma firmami:** zaproszenia do firmy wychodzą teraz pocztą serwera (`RESET_SMTP_*`, przy `POCZTA_WYSYLKA=1`), tą samą co reset hasła, a nie pocztą firmy. Jeśli jej nie masz, ustaw ją przy tej aktualizacji. Opis w [Poczcie](docs/poczta.md). Na własnym serwerze jednej firmy nic tu nie zmieniasz.
- Do działania programu nie ma nowych zmiennych. Jedyna nowa w `.env.example`, `TEST_DB_SUFIKS`, służy do testów kodu: zostaw ją pustą.

### Pliki do druku przy produktach

Do włączenia: Ustawienia → Wysyłka i druk → Pliki do druku, gdzie zakładasz rodzaje plików (np. „Etykieta przednia”, „Instrukcja”). Druk na drukarce etykiet kolorowych sprawdziliśmy w testach, jeszcze nie na prawdziwej drukarce: zacznij od jednej sztuki.

- **PDF przypięty do produktu:** etykieta, instrukcja albo ulotka na karcie produktu, z podglądem, liczbą stron i wymiarem. Podmieniony albo usunięty plik trafia do archiwum. Gdy strona ma inny wymiar niż wpisany w rodzaju, karta ostrzega.
- **Wgrywanie wielu plików naraz:** nazwij pliki numerem SKU albo kodem EAN, a Kompletor przypnie je do produktów. Raport pokazuje, czego nie dopasowano; plików niejednoznacznych Kompletor nie przypina.
- **Druk z karty i z listy:** od 1 do 500 sztuk z karty produktu albo „Drukuj pliki” dla zaznaczonych na liście. Ponowienie po zerwanym połączeniu nie drukuje drugi raz tego, co już doszło do serwera.
- **Drukarka etykiet kolorowych** jako nowy rodzaj w programie druku. Drukuje tylko pliki produktów, w skali 1:1. Etykiety kurierskie nigdy na nią nie trafiają, a przy dużym druku mają pierwszeństwo w kolejce.

### Etykiety z szablonu

Do włączenia: rodzaj pliku „Z szablonu (z datą)” na tym samym ekranie.

- **Etykieta z danych produktu:** Kompletor rysuje PDF z tytułem, składem, sposobem przygotowania, masą netto, datą (dzień albo sam miesiąc) i numerem partii. Treść wpisujesz na karcie produktu albo wgrywasz plikiem CSV.
- **Nowa data na wielu etykietach naraz** („Etykiety z szablonu” na ekranie Produkty): dla wszystkich z etykietą, zaznaczonych, wpisanych numerów SKU albo tylko nieaktualnych. Własne PDF-y są przy generowaniu dla wszystkich domyślnie pomijane.
- **Tekst, który się nie mieści, nie jest ucinany po cichu:** nowa etykieta wtedy nie powstaje, produkt zostaje z poprzednią, a raport pokazuje go na górze.
- **Ostrzeżenia:** gdy skład albo szablon zmienił się po wygenerowaniu etykiety, gdy data minęła albo gdy zaznaczone produkty mają różne daty. Ostrzeżenie nie blokuje druku.
- **Wygląd kolorowy** z logo, tłem, kolorami i ponumerowanymi krokami przygotowania.
- **Etykieta zestawu ze składników:** zestaw bez własnego składu dostaje etykietę złożoną ze składów swoich produktów. Gdy któryś składnik nie ma składu, etykieta nie powstaje, a panel podaje jego SKU.
- Układu i czcionki szablonu nie da się zmienić. Za treść etykiety odpowiada sprzedawca: sprawdź podgląd przed drukiem serii. Opis w [Produktach](docs/produkty.md).

### Kanały sprzedaży

- **Faktura w zamówieniu Allegro** (do włączenia na koncie Allegro: Ustawienia i klucze → Zaawansowane → „Wgrywaj faktury do zamówień”): PDF faktury wystawionej w Kompletorze trafia do zamówienia, gdzie widzi go kupujący. Dotyczy zamówień, w których kupujący poprosił o fakturę, i faktur z ostatnich 2 dób. Korekt oraz faktur dosyłek i paczek z podziału nie wgrywa. Stan i „Ponów wgranie” są na karcie zamówienia. Sprawdzone tylko na symulowanym koncie. Opis w [Allegro](docs/integracje/allegro.md).
- **WooCommerce, e-booki:** gdy sklep sam oznaczy opłacone online zamówienie z samymi e-bookami jako „Zrealizowane”, zanim Kompletor je odczyta, zamówienie wchodzi do obiegu i dostaje fakturę oraz plik. Warunki: konto w trybie pracy, produkty powiązane i zamówienie z ostatnich 48 godzin.
- **WooCommerce, alert o wpłacie:** gdy sklep zamknie zamówienie płatne online bez daty wpłaty, dostajesz prośbę o sprawdzenie wpłaty w panelu bramki. Taki e-book, zamknięty przed pierwszym odczytem, nie dostaje faktury ani pliku.
- **Data startu konta („zamówienia od”):** zamówienie złożone przed tą datą, które Kompletor po niej widział jako nieopłacone, wchodzi do obiegu po wpłacie. Gdy nie wiadomo, czy wpłata przyszła przed datą startu, zamówienie zostaje pominięte, a Ty dostajesz alert.
- **InPost Buy:** przy odrzuconych kluczach wysyłka stanów zatrzymuje się z błędem logowania, zamiast ponawiać próby bez końca. Kanał sprawdzony tylko na symulowanym koncie.

### Płatności

- **Link na całą kwotę przestaje działać**, gdy zamówienie zostanie opłacone inną drogą albo zmieni się jego kwota. Z nieaktualnego linku klient nie rozpocznie nowej płatności, a wpłata rozpoczęta wcześniej zapisze się z alertem. Po zmianie kwoty utwórz nowy link. Link „Dopłata” działa dalej przy opłaconym zamówieniu.
- **Alert o nadpłacie i niedopłacie** z linku, z kwotą do zwrotu albo do dopłaty. Przy niedopłacie klient widzi na stronie płatności, ile zostało.
- **Wpłata nie ginie, gdy powiadomienie z PayU nie dojdzie:** Kompletor co kilka minut sam pyta PayU o niezakończone płatności z ostatnich 3 dni. Gdy PayU potwierdza wpłatę, a zapis się nie uda, dostajesz alert.
- **„Oznacz jako opłacone” i „Przywróć i oznacz jako opłacone”** nie proszą ponownie o kwotę, gdy zapisane wpłaty już pokrywają zamówienie.

### Wysyłka i pakowanie

- **Gabaryty paczek** (do ustawienia: Ustawienia → Wysyłka i druk → Przewoźnicy → „Konta przewoźników” → „Gabaryty paczek”): własne nazwy przycisków, wymiary skrytek i limity wagi, także osobno dla wybranej metody dostawy. Niepotrzebne przyciski możesz schować. Gdy pasujący większy gabaryt jest wyłączony, stanowisko ostrzega, że paczka może się nie zmieścić. Opis w [Konfiguracji](docs/konfiguracja.md).
- **Śledzenie DPD** rozpoznaje paczki w punktach i automatach Pickup, a po przeadresowaniu idzie za nowym numerem listu.
- **Śledzenie InPost przy nadaniu przez Base Courier:** Kompletor pyta o paczkę bezpośrednio w publicznym śledzeniu InPost, bez dodatkowych kluczy. Paczka odebrana albo zwrócona nie wisi już „w drodze”, gdy Base Courier nie odświeża stanu.
- **Zwroty i punkty odbioru z Base Courier:** gdy InPost albo DPD nie poda stanu, Kompletor rozpoznaje ich kody w odpowiedzi Base Courier. Sam ogólny kod zwrotu, bez kodu przewoźnika, nie zmienia stanu paczki ani zamówienia.
- **Szukanie zamówień:** numer z przedrostkiem konta jest rozpoznawany, a szukanie nazwy z liczbą nie dokłada już przypadkowych trafień po numerze.

## 2026.12.13

Zmiany od wydania 2026.12.05. Link do płatności PayU z karty zamówienia, nowy kanał InPost Buy, wysyłka cen do kanałów, ostrzeżenie przed anulowaniem nieopłaconych zamówień, „Wznów teraz” dla ofert Allegro oraz API operatora i rejestracja firm dla instalacji z wieloma firmami.

### Aktualizacja

- 10 nowych migracji bazy (konto hostingu, zaproszenia i akceptacja dokumentów, rejestracja firm, ostrzeżenie o nieopłaconych, status oferty w kanale, ręczne wznowienie oferty, link do płatności, kanał InPost Buy, zapis cen). Kontener wykonuje je sam przy starcie (`prisma migrate deploy`).
- Płatności online, kanał InPost Buy, wysyłkę cen, automatyczne wznawianie ofert, API operatora i rejestrację włączasz sam. Od razu po aktualizacji działają: ostrzeżenie przed anulowaniem nieopłaconych (próg 1 dzień roboczy, 0 wyłącza), kolumna „Brakuje” na liście produktów i potwierdzenie wpłaty przy „Oznacz jako opłacone” po nieudanej płatności online.
- Nowe zmienne w `.env.example` (`OPERATOR_API_TOKEN`, `POCZTA_INSTANCJI_*`, `DOKUMENT*`, `REJESTRACJA_*`) dotyczą tylko instalacji z wieloma firmami. Na własnym serwerze jednej firmy zostaw je puste.
- Przy rotacji klucza szyfrowania: adresy aktywnych linków do płatności nie są przeszyfrowywane. Trzymaj stary klucz w env do wygaśnięcia linków sprzed rotacji (opis w README, „Rotacja klucza głównego”).

### Płatności

- **Link do płatności przez PayU** (do włączenia: Ustawienia → Integracje i agenci AI → Integracje → Płatności online (PayU), z kluczami punktu płatności; jest środowisko testowe). Z karty zamówienia tworzysz link na całą kwotę, na różnicę po domówieniu towaru albo na koszt ponownej wysyłki. Klient płaci na stronie `/zaplac/…` bez swoich danych osobowych, a wpłata sama zapisuje się na zamówieniu. Opis w [Linku do płatności](docs/link-do-platnosci.md).
- **Ponowna wysyłka zwróconej paczki** jako osobne, powiązane zamówienie na sam koszt wysyłki, z własną fakturą i przesyłką; pierwotne zamówienie zostaje bez zmian.
- Maile „Brak płatności” i „Nieudana płatność online” mają przycisk „Zapłać za zamówienie”, gdy płatności online są włączone. Nowa wiadomość startowa „Prośba o dopłatę” ze zmienną linku.
- Po pełnej wpłacie linkiem Kompletor może wysłać do sklepu WooCommerce status „W trakcie realizacji” (konto z włączonym zapisem statusów, wiersz „Opłacone linkiem do płatności”).
- **„Przywróć i oznacz jako opłacone”** na karcie: zamówienie anulowane za brak wpłaty w terminie, a opłacone później, wraca do realizacji z nową rezerwacją; przy koncie z zapisem statusów Kompletor otwiera je też w sklepie.
- **„Oznacz jako opłacone” przy nieudanej albo niepotwierdzonej płatności online** wymaga podania kwoty, daty i metody wpłaty oraz potwierdzenia, że wpłata jest na wyciągu albo w panelu płatności. Przelew tradycyjny i pobranie działają jak dotąd jednym kliknięciem.
- Okno zwrotu ostrzega, gdy „Do zwrotu” może wynikać z dopłaty zapisanej na karcie i opłacenia w sklepie liczonych razem; zwrot zapisze się dopiero po sprawdzeniu wyciągu.

### Rezerwacje i nieopłacone

- **Ostrzeżenie przed anulowaniem nieopłaconego:** blok na pulpicie i powód w „Wymaga działania” dla zamówień bez wpłaty, którym termin płatności mija w ciągu progu (domyślnie 1 dzień roboczy), oraz jedno powiadomienie dziennie dla biura. Próg: Ustawienia → Magazyn i strefy → Zasady rezerwacji, 0 wyłącza.
- **Krótsze terminy dla nieopłaconych już złożonych:** po skróceniu zasad rezerwacji blok „Nieopłacone już złożone” pokazuje stary i nowy termin każdego zamówienia i skraca je dopiero po kliknięciu, z dniem zapasu i wpisem w historii.
- Przedsprzedaż: w zestawie, któremu brakuje tylko składników z przedsprzedaży, składnik ze stanu czeka razem z nimi; przy trybie bez limitu Kompletor ponownie wysyła stan po zamówieniu z Woo, Allegro i Empiku, żeby oferta nie spadała do zera do nocnej synchronizacji.
- Anulowanie zamówienia z dosyłką: dosyłka już w zbieraniu albo pakowaniu trafia do „Do wyjaśnienia”. Zamówienie z rabatem na całość liczonym na fakturze nie jest dzielone.

### Kanały sprzedaży

- **Nowy kanał InPost Buy** (do podłączenia: Ustawienia → Sprzedaż i kanały → Kanały sprzedaży → „Dodaj sklep” → „InPost Buy”, z kluczami aplikacji z Portalu Sprzedawcy): odczyt zamówień z łączeniem linii po sztuce w pozycje, odbiorca z punktem paczkomatu, oferty i punkt cięcia „zamówienia od”. Zapis stanów ofert stoi za wyłącznikiem konta i jest domyślnie wyłączony. Sprawdzone tylko na symulowanym koncie. Opis w [InPost Buy](docs/integracje/inpost-buy.md).
- **Wysyłka cen do kanałów** (do włączenia na koncie: „Zapis do sklepu” → „Wysyłaj ceny z Kompletora”, domyślnie wyłączone): cena regularna do Allegro, Empiku i WooCommerce, z podglądem, progiem zmiany, dolną granicą obniżki i potwierdzaniem dużych zmian; promocji nie zmienia. Niesprawdzone jeszcze na prawdziwych kontach. Opis w [Cenach](docs/ceny.md).
- **Allegro: automatyczne wznawianie** ofert zakończonych z braku stanu ustawisz teraz w panelu dla konta i dla pojedynczej oferty (karta produktu → Powiązania), z dobowym limitem. Nowa lista „Zakończone w sklepie, choć mają stan” z przyciskiem **„Wznów teraz”**, także dla ofert zakończonych ręcznie.
- Allegro: oferta, której Allegro już nie zna, jest od razu odstawiona z instrukcją, a „Odłącz” zdejmuje jej zaległy zapis stanu. E-mail z karty na adres zastępczy Allegro odmawia przed wysyłką i kieruje do wiadomości Allegro.
- Empik: odmowa zmiany statusu bez kodu błędu rozstrzyga odczyt stanu zamówienia (już wysłane = w porządku).

### Produkty i karta zamówienia

- **Kolumna „Brakuje”** na liście Produkty: ile sztuk trzeba dorobić albo dokupić do czekających zamówień, z sortowaniem i zakładką „Brakuje”.
- Karta zamówienia pokazuje powód nieudanej poprzedniej próby z godziną.
- Automat zamawiania kuriera DPD odróżnia limit zapytań po stronie Kompletora od odmowy DPD: czeka i ponawia, a po 5 próbach staje z alertem.

### Instalacje z wieloma firmami (hosting)

Dotyczy tylko `APP_MODE=hosted`. Na własnym serwerze jednej firmy nic z tego się nie pojawia.

- **API operatora** `/api/operator/v1/` (włącza je `OPERATOR_API_TOKEN`): lista firm, zużycie za okres, moduły firmy, konto hostingu (okres próbny, zaległa płatność, zawieszenie, zamknięcie), założenie firmy z zaproszeniem pierwszego właściciela. Odpowiedzi nie zawierają danych klientów sklepu. Opis w [API operatora](docs/api-operatora.md).
- **Zawieszone konto działa w trybie tylko do odczytu:** zamówienia dalej wpadają, stany dalej idą do sklepów, a zmiany, druk i etykiety czekają do odwieszenia. Baner stanu konta w panelu i na stanowisku pakowania.
- **Rejestracja firmy przez formularz** `/rejestracja` z miesiącem próbnym (włącza ją `REJESTRACJA_OTWARTA=1`, wymaga poczty instalacji i akceptacji dokumentów): potwierdzenie mailem, hasło ustawiane po kliknięciu linku, okres próbny raz na NIP. Opis w [Okresie próbnym](docs/okres-probny.md).
- Akceptacja regulaminu i umowy powierzenia przez właściciela firmy przy wejściu do panelu i przy nowej wersji (z datą wejścia w życie jako pasek). Ekran Ustawienia → Dokumenty i faktury → Rozliczenia z pakietem, zużyciem i zaakceptowanymi dokumentami.
- Worker raz na dobę sprząta wygasłe sesje, zaproszenia i linki resetu hasła, w hostingu także niepotwierdzone rejestracje starsze niż 30 dni.

## 2026.12.05

Zmiany od wydania 2026.12.03. Przedsprzedaż z dzieleniem zamówienia, produkty cyfrowe z linkiem do pobrania, automatyczne wznawianie ofert Allegro i faktury Kompletora dla osób prywatnych poza KSeF.

### Aktualizacja

- 5 nowych migracji bazy (faktury z zamrożoną treścią, wznawianie ofert, treść cyfrowa, przedsprzedaż, przedsprzedaż bez limitu). Kontener wykonuje je sam przy starcie (`prisma migrate deploy`).
- Domyślnie nic się nie zmienia: przedsprzedaż, produkty cyfrowe, znak wodny i tryb dzielenia zamówienia włączasz sam w ustawieniach.
- Przy `MAGAZYN_PLIKOW=s3` i plikach produktów do 100 MB ustaw na serwerze przed panelem limit 101 MB dla `/api/wgraj/produkt-plik-cyfrowy` (przykład Caddy i Traefika w [Instalacji](docs/instalacja.md)). Przy magazynie w bazie (domyślnie) limit pliku to 40 MB i nic nie trzeba zmieniać.

### Przedsprzedaż

- **Przedsprzedaż na karcie produktu** w dwóch trybach: jednorazowa pula (sklepy widzą wolny stan plus pulę minus sztuki już zamówione, przedsprzedaż kończy się sama po dostawie) albo bez limitu (sklepy widzą wolny stan plus stałą liczbę sztuk). Pula liczy się też do dostępności zestawów, a kończąca się pula daje alert.
- **Zamówienie z brakiem z przedsprzedaży nie idzie do zbierania ani pakowania**, dopóki towar nie wejdzie na stan. Stanowisko pakowania i kolejka pakowania je pomijają, lista „Czeka na towar” pokazuje je osobno, a plakietka „Przedsprzedaż” z datą wysyłki jest na liście i karcie zamówienia. Braki z przedsprzedaży nie wliczają się do „Braki towaru” do decyzji.
- **Tryb „Wyślij od razu to, co jest”** (Ustawienia → Magazyn i strefy → Zasady rezerwacji, albo dla jednego zamówienia na jego karcie): dostępne pozycje wychodzą od razu, a przedsprzedaż dośle się osobną paczką (dosyłka z dopiskiem „#dosle-2”), którą Kompletor wydziela sam po przyjęciu albo opłaceniu zamówienia. Karta zamówienia mówi, dlaczego zamówienie nie zostało podzielone (pobranie, nieopłacone, już w pakowaniu i inne). Domyślny tryb to „Czeka całe zamówienie”.
- Numer nadania dosyłki trafia do kanału sprzedaży jako kolejny numer przesyłki zamówienia. Anulowanie zamówienia głównego anuluje też jego dosyłki. Mail „Druga paczka w drodze” jest gotowy, domyślnie wyłączony.

### Produkty cyfrowe

- **Pliki i linki dla klienta przy produkcie bez stanu** (e-book, paczka materiałów): po opłaceniu klient dostaje mail z linkiem do pobrania z terminem ważności i limitem pobrań. Na karcie zamówienia widać stan linku z „Wyślij ponownie” i „Przedłuż”, a niedostarczony plik daje alert.
- **Znak wodny na PDF-ach** (domyślnie wyłączony): przy pobraniu z linku PDF dostaje stopkę z adresem kupującego i numerem zamówienia.
- Ustawienia: Komunikacja i poczta → Produkty cyfrowe. Limit pliku 40 MB przy magazynie w bazie, 100 MB przy S3.

### Allegro

- **Automatyczne wznawianie ofert Allegro** zakończonych z braku stanu, gdy towar wróci na stan. Odłożone wznowienie nie liczy się jako awaria kanału.

### Faktury i raporty

- **Faktury Kompletora + KSeF** (dawniej „KSeF bezpośrednio”): osobom prywatnym bez NIP-u Kompletor wystawia fakturę imienną poza KSeF, z tej samej serii. Nowy moment wystawienia „po opłaceniu (od razu)” dla przedsprzedaży i produktów cyfrowych. Mail „Faktura” z PDF, przyciski faktury na kartach, filtr stanu na liście faktur, PDF za filtr i CSV dla księgowej.
- Faktura także dla zamówień opłaconych z formą płatności „przelew” przy domyślnej metodzie „Opłacone”.
- **Raporty: nowe źródło zamówień nie wyłącza porównania.** Zmiany w procentach liczą się z kont, które mają pełne dane za okres porównania, z dopiskiem, które konto pominięto. Sumy obejmują wszystkie konta.
- Karta zamówienia: numer nadania pod przyciskiem „Wysłane”.

## 2026.12.03

Zmiany od wydania 2026.12.01. Dwa dni pracy z magazynem: wybory klienta przy pozycji zamówienia, kilka miejsc, w których panel niepotrzebnie zatrzymywał pakowanie, i poprawki przy przewoźnikach.

### Aktualizacja

- 1 nowa migracja bazy (opcje pozycji z kanału sprzedaży). Kontener wykonuje ją sam przy starcie (`prisma migrate deploy`).
- Po aktualizacji warto raz uzupełnić opcje w otwartych zamówieniach: `kompletor uzupelnij-opcje-pozycji --firma <firma>` pokazuje, ilu zamówień to dotyczy, a z `--zapisz` odczytuje je ze sklepu i zapisuje. Nowe zamówienia dostają opcje same.

### Opcje pozycji z kanału sprzedaży

- **Kompletor czyta wybory klienta przy pozycji** i pokazuje je magazynowi: wariant, rozmiar, pola z wtyczek sklepu (sposób mielenia, grawer, dedykacja). Nie trzeba niczego konfigurować, panel bierze to, co sklep pokazał klientowi przy pozycji.
- Skąd przychodzą: WooCommerce, PrestaShop (od wersji 1.7.7) i IdoSell. Shoper, Allegro i Empik na razie ich nie podają.
- Gdzie je widać: karta zamówienia, kolejka pakowania, stanowisko pakowania (wyróżnione pod nazwą pozycji), wydruk karty, karta informacyjna i lista zbierania. Na liście zbierania ten sam produkt z innym wyborem to osobny wiersz.
- API obsługi zwraca je przy pozycji jako `opcje: [{nazwa, wartosc}]`.
- Opcje są opisowe: panel niczego na nich nie liczy (stany, ceny, mapowanie bez zmian). Usunięcie danych klienta czyści je razem z resztą zamówienia, bo może w nich być tekst wpisany przez kupującego.
- Odczyt z PrestaShop i IdoSell powstał na podstawie dokumentacji i kodu tych platform, bez próby na działającym sklepie. Jeśli coś u Ciebie wygląda inaczej, zgłoś to z przykładem pozycji.

### Zamówienia i pakowanie

- **Zmiana zamówienia po wydruku karty nie blokuje już pakowania.** Stanowisko pokazuje ostrzeżenie o zmianie i pozwala pakować dalej. To samo przy starszej karcie.
- **Podgląd zablokowanego zamówienia** z listy pakowania, tylko do odczytu. Po pominiętych zamówieniach stanowisko pokazuje pasek z informacją, co zostało pominięte i dlaczego.
- Skan przy otwartym podglądzie otwiera zamówienie, zamiast kończyć się komunikatem o trwającym zapisie.
- **„Zamień produkt” na karcie:** zamiennik wybrany w oknie dochodzi do zapisu, formularz bez zamiennika się nie wysyła, a zamiana nie jest oferowana po spakowaniu ani przy rozliczonym braku. Wyszukiwarki na karcie szukają po słowach w nazwie, a produkty nadające się na zamiennik są na górze.
- Numer zamówienia ze sklepu jest na etykiecie, liście braków i przy zwrotach.

### Przewoźnicy

- **Stan przesyłki w API obsługi** bierze się z osi zdarzeń przesyłki, z osobnym stanem „w punkcie odbioru”. Zamówienie przechodzi na „Odebrane” dopiero po doręczeniu wszystkich jego przesyłek.
- **DPD:** stan liczony ze zdarzeń, także przy zdarzeniach o tym samym czasie.
- **Base Courier:** odmowa z powodu braku ubezpieczenia przy pobraniu jest pokazana jako pewna odmowa ze wskazówką, gdzie ustawić ubezpieczenie. „Rozstrzygnij ręcznie” przy przesyłce do sprawdzenia jest rozwinięte od razu.
- **Karta konta przewoźnika:** zapis sprawdza tylko zmienione pola i pokazuje błąd przy polu, a pole nie jest nadpisywane wartością pierwszej reguły.

### Testy i narzędzia

- Osłona limitu tempa w testach nie liczy realnego zegara przed pierwszym czekaniem.

## 2026.12.01

Zmiany od wydania 2026.11.30.2. Dzień pracy na produkcji po poprzednim wydaniu: wgrywanie plików osobną trasą, kilka poprawek kolejki zadań i parę rzeczy, o które prosił magazyn.

### Aktualizacja

- 1 nowa migracja bazy (numer karty zamówienia). Kontener wykonuje ją sam przy starcie (`prisma migrate deploy`).
- **Limity wielkości żądań zmieniły się.** Pliki (zdjęcia produktów, CSV, logo, zdjęcie zwrotu) idą teraz osobną trasą `/api/wgraj/` z limitem 64 MB, a reszta panelu przyjmuje najwyżej 2 MB. Jeśli masz własny serwer przed panelem, przenieś limity z przykładu w `docs/instalacja.md` (Caddy, nginx, Traefik). Przy starym ustawieniu „64 MB dla wszystkiego” panel działa dalej, tylko za duże żądania odrzuca dopiero sam.
- **Traefik 3 i duże pliki z wolnego łącza:** domyślny czas odczytu żądania to 60 s na całość razem z treścią, po czym połączenie jest zrywane bez odpowiedzi. Na łączu 2 Mb/s to ok. 15 MB. Jeśli wgrywasz większe pliki, dopisz `--entrypoints.https.transport.respondingTimeouts.readTimeout=300s` w konfiguracji Traefika. Ustawienie dotyczy wszystkich aplikacji za tym Traefikiem. Opis w `docs/instalacja.md`.
- Zależności: `cross-spawn` 7.1.2 (zgłoszenie GHSA-ghv9-86vm-4v8m), w aplikacji i w obrazie migracji.

### Wgrywanie plików

- Trasa `/api/wgraj/` sprawdza sesję, zanim zacznie czytać plik. Przyjmuje najwyżej dwa duże wgrywania (ponad 2 MB) naraz i jedno na firmę, małe pliki nie czekają w kolejce.
- Cały odczyt treści ma limit 290 s, więc komplet 64 MB przechodzi także przy 2 Mb/s.
- Tryb hostowany: formularz z plikiem wysyłany dalej przez `fetch` szedł bez granicy części i sklep po drugiej stronie odpowiadał błędem 415. Naprawione, a test pilnuje, żeby żadne nowe wgrywanie nie ominęło wspólnej drogi.

### Kolejka zadań

- **Import katalogu** nie bierze już firmy na wyłączność na czas czytania źródeł. Wyłączność trwa tylko przez zapis katalogu (sekundy), więc faktury i stany idą w tym czasie normalnie. Wcześniej długi import potrafił zatrzymać kolejkę firmy na kilkanaście minut.
- Okres importu liczy się od ostatniego udanego importu w bazie, więc restart workera nie zaczyna importu od nowa.
- Zadanie okresowe porzucone przez wykonawcę wraca po 5 minutach. Klucz na zakończonym wierszu nie blokuje już kolejnego planu.
- Wstrzymanie po błędzie trwałym: po naprawie zadanie wznawia się samo, nowa sprawa daje nowy alert, a seria tych samych błędów nie zalewa listy alertów.
- `kompletor --help` nie uruchamia już pracy, a nieznana opcja kończy się odmową. Import katalogu ma `--na-sucho`, a raport przebiegu podaje treść problemów pobierania.

### Zamówienia i pakowanie

- **Lista zamówień: szukanie po kwocie i filtr „Kwota od – do”.** Wpisanie kwoty w wyszukiwarkę (np. `169,50`) znajduje zamówienia o tej wartości. Pola zakresu zatwierdza Enter albo wyjście z pary pól.
- **Karta zamówienia bez numeru z kanału:** kod na karcie bierze się z numeru karty Kompletora, a na wydruku zostaje numer z kanału sprzedaży. Dotyczy zamówień z kanałów, które nie mają numeru z poprzedniego systemu.
- **Koszt dostawy** zmienia się na karcie tą samą drogą co cena pozycji. Dostawa i kwota do zapłaty są w spisie pozycji.
- **Pytanie przed ponownym wydrukiem karty**, żeby to samo zamówienie nie trafiło do pakowania dwa razy.
- **Paczkomaty:** kod z czterema literami przed cyframi jest rozpoznawany jako kod paczkomatu.

### Allegro

- **Odbiór przesyłek:** gdy przewoźnik odmawia odbioru z powodu zaległości po swojej stronie, automat wyłącza go do końca dnia po pierwszej odmowie i zgłasza to jednym alertem. Pozostałe paczki idą bez zmian.
- **Zwroty:** zapytania z nagłówkiem wersji beta, którego wymaga Allegro. Błąd trwały wstrzymuje zadanie zamiast ponawiać je w kółko.

### Raporty

- Porównanie z wcześniejszym okresem pomija okres niepełny także wtedy, gdy są w nim tylko zamówienia dodane ręcznie.

### Testy

- Testy faktur KSeF biorą miesiąc listy z bieżącej daty. Poprzednio miały listopad na sztywno i od 1 grudnia były czerwone.
- Testy nie mają już limitu 5 s na przypadek, który pod obciążeniem dawał fałszywe czerwone.

## 2026.11.30.2

Zmiany od wydania 2026.11.30. To wydanie zbiera poprawki po niezależnym przeglądzie kodu i po uwagach z komentarzy pod poprzednim wydaniem. Zalecam aktualizację.

### Historia repozytorium została przepisana

W poprzednich commitach tego repozytorium był test, który pilnuje, żeby do publicznego kodu nie trafiły nazwy z mojej firmy. Żeby to sprawdzać, test trzymał pełną listę tych nazw: nazwy sklepów, imiona i nazwiska oraz numery kont. Lista nie powinna była być publiczna. Od tego wydania leży poza repozytorium, a test dostaje ją tylko w moim środowisku.

Samo usunięcie pliku nie wystarczy, bo lista zostałaby w starych commitach. Dlatego przepisałem historię: gałąź `main` zaczyna się od nowa od tego wydania, stare tagi i wydania zniknęły, a poprzednie wersje opisuje dalej ten dziennik zmian. Kod wydań 2026.11.25 i 2026.11.30 jest w całości zawarty w tym wydaniu.

Jeśli masz klon albo fork sprzed przepisania:

- najprościej zrób nowy klon,
- albo w istniejącym klonie: `git fetch origin` i `git reset --hard origin/main` (lokalne zmiany zapisz wcześniej w osobnej gałęzi). Starych tagów nie da się pobrać na nowo; usuń je u siebie poleceniem `git tag -d v2026.11.25 v2026.11.30`.

Jeśli w forku masz własne zmiany na starej historii, przenieś je na nową poleceniem `git rebase --onto origin/main <stary-commit-wydania> <twoja-gałąź>` albo zgłoś się przez Issues, pomogę.

### Aktualizacja

- 3 nowe migracje bazy (waluta zamówienia, magazyn plików, konto kupującego w kanale). Kontener wykonuje je sam przy starcie (`prisma migrate deploy`).
- Po aktualizacji sprawdź walutę zamówień przyjętych w trakcie restartu: `docker compose exec web kompletor uzupelnij-walute --wszystkie-firmy` pokazuje listę, z `--zapisz` poprawia. Szczegóły w `docs/instalacja.md`.
- Nowa zmienna `TRUST_PROXY`: liczba serwerów przed panelem, które dopisują adres klienta do `X-Forwarded-For`. Puste oznacza 1 (Traefik albo Caddy z instalacji). Ustaw `0`, gdy panel stoi bez serwera przed nim, i `2`, gdy przed Traefikiem jest np. Cloudflare.
- Jeśli aktualizujesz z wydania 2026.11.30: po aktualizacji sprawdź, że kolejka zadań pracuje (w panelu albo w logu workera). Worker z tamtego wydania mógł przy zatrzymaniu przechwycić import katalogu i zatrzymać kolejkę firmy nawet na godzinę; nowy worker już tego nie robi.
- Worker potrzebuje teraz co najmniej 60 s na zatrzymanie. `compose.yaml` ma `stop_grace_period: 60s`; przy instalacji poza compose daj kontenerowi workera co najmniej 60 s (przy samym Dockerze `docker stop -t 60`, na innych platformach odpowiednie ustawienie aplikacji).
- Nowe, opcjonalne zmienne: `MAGAZYN_PLIKOW` i `S3_*` (zdjęcia produktów w zasobniku S3 zamiast w bazie, domyślnie dalej baza), `WORKER_CONCURRENCY`, `WORKER_HEARTBEAT_S`, `WORKER_STALE_MIN`, `WORKER_STOP_LIMIT_S`, `JOB_RETENCJA_DNI`, `DB_ORG_CLIENTS_MAX`, `DB_ORG_CLIENT_IDLE_MS`. Opis w `.env.example` i `docs/instalacja.md`.
- Nowa migracja bazy w Twoim forku: `CONTRIBUTING.md` opisuje teraz, jak ją dodać bezpiecznie (`--create-only`, przegląd pliku, blok RLS dla nowej tabeli).

### Poprawki po przeglądzie kodu

- **Korekty KSeF ze stawką 0%** miały zaniżone netto, bo kwoty były czytane z gotowego XML-a wyrażeniem, które nie łapało pól tej stawki. Kwoty biorą się teraz wprost z sum dokumentu.
- **Wysyłka stanów do sklepów**: wzrosty stanu czekające na nowszy odczyt zamówień nie blokują już partii, więc spadek do zera wychodzi od razu.
- **Stany przy kilku magazynach**: każde zapytanie o stan podaje magazyn jawnie, a test pilnuje, żeby nowe zapytanie bez magazynu nie przeszło.
- **Flagi zamówienia** zapisują się pod blokadą zamówienia (koniec ryzyka zakleszczenia i nadpisania). Dwa zwroty do tej samej faktury nie kończą się już oba błędem, drugi czeka w kolejce.
- **Adres sklepu w hostingu** jest przypięty do połączenia, więc druga odpowiedź DNS nie przekieruje żądania do sieci wewnętrznej.
- **Odpowiedzi przewoźników (SOAP)** czyta jeden parser XML zamiast kilku ręcznych, z obsługą encji i sekcji CDATA. Feed produktowy i dokumenty PrestaShop korzystają z tego samego modułu.
- **Poczta**: odbicia dekodują polskie znaki poprawnie, a szukanie nieprzeczytanych idzie oknami zamiast pobierania całej listy.
- **Limit czasu zapytań HTTP** obejmuje teraz czytanie treści odpowiedzi; treść ma górny limit rozmiaru (domyślnie 32 MB).
- **Nadanie GLS i Poczty Polskiej** dzieje się w tle zamiast w żądaniu panelu.
- **Obraz Dockera**: etap migracji instaluje zależności z zamrożonego drzewa, bez skryptów instalacyjnych. CI ma audyt zależności produkcyjnych.
- **Agent druku na Windows**: instalacja przerywa się, gdy nie da się zawęzić uprawnień do katalogu; pomocnik druku kompiluje się raz, nie przy każdej etykiecie.
- **Zdjęcia produktów i logo firmy** znów korzystają z pamięci podręcznej przeglądarki: nagłówek trasy nie jest już nadpisywany przez `no-store` z konfiguracji.
- Arkusz XLSX zachowuje poprawny XML przy nietypowych znakach w nazwach. Ustawienia firmy zapisują się pod blokadą i są sprawdzane schematem.

### Wydajność i hosting wielu firm

- **Worker** wykonuje kilka zadań naraz, z torami na firmę i sprawiedliwą kolejką; długi import jednej firmy nie zatrzymuje faktur i stanów pozostałych. Zadania mają sygnał życia, a stare wpisy kolejki są sprzątane.
- **Zatrzymanie workera**: po sygnale zatrzymania worker nie pobiera już nowych zadań, na zadania w toku czeka najwyżej `WORKER_STOP_LIMIT_S` (domyślnie 45 s) i oddaje je kolejce, więc nowy worker bierze je od razu. Zadanie wykonawcy, który przestał dawać sygnał życia, blokuje kolejkę firmy najwyżej 3 minuty. Import katalogu i zdjęcia z feedu startują 5 minut po uruchomieniu workera, żeby przy wdrożeniu nie wziął ich kontener, który właśnie odchodzi.
- **Połączenia z bazą**: proces trzyma ograniczoną liczbę klientów firm i zamyka nieaktywnych.
- **Magazyn plików**: zdjęcia produktów w bazie albo w zasobniku S3, z limitem miejsca na firmę w hostingu.
- **Waluta zamówienia** jest kolumną zamówienia, a nie wartością wyliczaną przy każdym raporcie.
- Import katalogu, pobieranie ofert, reguły automatów i ścieżki kategorii robią odczyty i zapisy zbiorczo zamiast zapytania na wiersz.

### Nowe

- **README: tabela stanu integracji**, która mówi wprost, co pracuje na produkcji, a co sprawdziłem tylko na atrapach. Test pilnuje, żeby tabela obejmowała każdą integrację. Statusy i numery nadania do Allegro i Empiku są w kolumnie „na produkcji”.
- **Przesyłka nadana poza Kompletorem**: numer nadania zapisuje się jako przesyłka zamówienia i trafia do kanału sprzedaży; mail do klienta linkuje do wybranego przewoźnika.
- **Klienci Allegro**: szukanie zamówień po loginie kupującego i link „zamówienia tego kupującego” na karcie.
- **DPD za granicę**: nadanie do krajów Unii pod adres, z kontrolą terytoriów poza obszarem celnym i telefonu bez prefiksu kraju.
- **Wysyłam z Allegro**: pobranie w walucie zamówienia i czytelna treść odmowy.
- **Płatności WooCommerce**: zamówienie „Wstrzymane” z płatnością online bez wpłaty po 2 godzinach liczy się jako nieudana płatność (zwalnia towar, przypomnienie dla klienta).
- Dosyłka i paczka z podziału: wybór przewoźnika przy tworzeniu.

## 2026.11.30

Zmiany od wydania 2026.11.25. Wydanie zawiera poprawki bezpieczeństwa zgłoszone w zewnętrznym przeglądzie kodu, zalecamy aktualizację.

### Aktualizacja

- 4 nowe migracje bazy. Kontener wykonuje je sam przy starcie (`prisma migrate deploy`), bez ręcznych kroków.
- Nowa zmienna `KOMPLETOR_TRUST_X_REAL_IP` (domyślnie pusta). Ustaw `1` tylko wtedy, gdy serwer przed panelem podaje adres klienta w `X-Real-IP`, a nie w `X-Forwarded-For`. Bez tego panel nie ufa już nagłówkowi `X-Real-IP`.
- Panel wystawiony po HTTPS: ustaw `KOMPLETOR_COOKIE_SECURE=true`. Bez tego ciasteczko sesji nie ma atrybutu `Secure`; panel wypisuje teraz ostrzeżenie w logu, gdy to wykryje.
- Zalecany limit rozmiaru żądań na serwerze przed panelem: 64 KB dla stron logowania, zaproszenia, resetu hasła i pierwszego uruchomienia, 64 MB dla reszty. Przykłady dla Caddy, nginx i Traefika są w `docs/instalacja.md`.

### Bezpieczeństwo

- **Blokada konta nie odcina właściciela.** Dotąd każdy, kto znał adres e-mail użytkownika, mógł złymi hasłami utrzymywać jego konto zablokowane. Teraz w czasie blokady adres, z którego nie padło złe hasło, ma jedną próbę i z poprawnym hasłem się loguje. Liczba haseł, które można sprawdzić na jednym koncie, ma górną granicę niezależną od liczby adresów.
- **Limit treści żądań na stronach publicznych.** Formularze logowania, zaproszenia, resetu hasła i pierwszego uruchomienia odrzucają treść powyżej 64 KB. Hasło dłuższe niż 1024 znaki nie trafia do liczenia skrótu, a kolejka liczenia skrótów ma limit długości.
- **Klucz API nie szerszy niż uprawnienia twórcy.** Klucz z danym zakresem założy tylko osoba, która ma w panelu uprawnienia do tych samych danych (np. raport sprzedaży, dodawanie zamówień, dane klienta). Lista kluczy pokazuje, kto utworzył klucz. Istniejące klucze działają bez zmian.
- **Cena zakupu na karcie produktu** jest widoczna tylko dla osób z uprawnieniem do edycji produktów albo do raportów sprzedaży, razem z jej historią zmian.
- **Zapis do sklepu**: „Wypchnij teraz”, „Wyślij stany ponownie” i przełączenie konta na wersję z zapisem wymagają także uprawnienia do zmiany trybu kanału.
- **Token stanowiska druku** założy tylko osoba z uprawnieniem do stanowiska pakowania.
- Zdjęcie zwrotu nie zostaje w pamięci przeglądarki. Eksport CSV zamówień lepiej chroni przed formułami arkusza. Nazwa pliku faktury z polskimi znakami pobiera się poprawnie.

### Nowe

- **Ceny w kanałach**: cenniki, źródło ceny dla konta sprzedaży, cena ręczna dla oferty i raport różnic między ceną w Kompletorze a ceną w sklepie.
- **Wiadomość do klienta z karty zamówienia**: e-mail z szablonu albo z własną treścią, szablony z polami, które same się uzupełniają (m.in. telefon, braki), oraz wiadomość Allegro do kupującego, także z karty paczki dodatkowej i dosyłki.
- **Zmiana statusu do przodu z całą ścieżką**: jedno kliknięcie wykonuje kroki pośrednie (spakowanie, faktura, zdjęcie ze stanu). Na karcie i jako akcja masowa, z osobnym uprawnieniem i ustawieniem firmy.
- **Po utworzeniu etykiety**: ustawienie firmy, które domyka pakowanie po wydrukowaniu etykiety, z listą zamówień do dokończenia.
- **Pakowanie**: „Przejmij zamówienie”, które pakuje inna osoba (osobne uprawnienie), uwagi klienta i biura w oknie pakowania, błąd zamówienia kuriera i terminy przewoźnika do wyboru w oknie.
- **Braki**: przycisk „Towar uzupełniony” na karcie, na stanowisku i na liście Braki. Faktura paczki z brakiem obejmuje tylko to, co wyszło. Lista „Do zwrotu” ma sumę na zamówienie, „Zwrócone” dla całego zamówienia i „Wyszedł komplet” po fakturze. Wydruk zamówienia z brakami pokazuje całe zamówienie.
- **Raporty**: podpowiedzi sprzedażowe rok do roku (ekran Raporty, API v1 i MCP), kafle sprzedaży na Pulpicie z porównaniem okresów, okres porównania zaznaczony na wykresie.
- **Klienci**: szukanie po imieniu, nazwisku i firmie na listach zamówień i faktur. Lista faktur ma filtry, strony i szukanie nabywcy po NIP-ie.
- **Automat kuriera dla Wysyłam z Allegro**: okno zbierania, godzina graniczna, start dnia, limit zamówień, ponowienia po błędzie przejściowym. „Przewoźnik odbioru” przyjmuje listę przewoźników albo wszystkich.
- **Płatności**: krótka rezerwacja towaru dla nieukończonej płatności online, wpłata po terminie nie ginie przy automacie wygaszania.
- **Karta zamówienia**: druk i pobranie etykiety przesyłki dodatkowej, „Pobierz etykietę od przewoźnika”, „Powiąż z produktem” dla pozycji bez produktu.
- Liczniki menu odświeżają się w otwartej karcie bez przeładowania strony.

### Poprawki

- Telefon wymagany przez przewoźnika jest sprawdzany przed nadaniem, z czytelnym komunikatem zamiast ogólnej odmowy walidacji.
- Wysyłam z Allegro: punkt odbioru tylko do odczytu, odmowa z nazwą pola i limity długości pól odbiorcy, czytelny opis odmowy przy niedostępnym punkcie.
- Zmiana sposobu wysyłki: punkt tej samej sieci przechodzi bez ponownego wyboru.
- Odbiór kuriera nie liczy paczek, które przewoźnik już ma; paczki z problemem doręczenia bez przekazania zostają w odbiorze.
- Pakowanie: „Spakowano” odmawia, gdy zamówienie zmieniło się w trakcie pakowania.
- „Oznacz jako opłacone” po dopłacie z karty nie dubluje dopłaty. „Wymaga działania” nie pokazuje nieopłaconych zamówień czekających na wpłatę.
- Raport sprzedaży: rozbicie walut bez pustych wierszy, braki po spakowaniu odejmowane tak jak na fakturze. Podgląd KSeF pokazuje fakturę z numerem także przy obcej walucie. Waluta w mailach i na wydrukach.

## 2026.11.25

Zmiany od pierwszego publicznego wydania (2026.11.20).

### Aktualizacja

- 6 nowych migracji bazy. Kontener wykonuje je sam przy starcie (`prisma migrate deploy`), bez ręcznych kroków.
- Bez nowych zmiennych środowiskowych i bez zmian w `compose.yaml`.
- Next.js 16.4.3 → 16.4.5 (poprawki bezpieczeństwa).

### Nowe

- **Zamów kuriera** w Pakowaniu: okno z dniem, godzinami, liczbą paczek i wagą. Działa dla DPD (bezpośrednio i przez Base Courier) oraz Wysyłam z Allegro, z numerem zlecenia przy pasku przewoźnika. Opcjonalny automat zamawia podjazd sam, liczy tylko paczki czekające na odbiór i zatrzymuje się z alertem, gdy czegoś nie jest pewien.
- **Wysyłam z Allegro**: osobne odbiory dla przesyłek, których Allegro nie łączy (podział, wynik częściowy, ponowienie nieudanej części), śledzenie przesyłek i link do Allegro przy numerze nadania, wymiary paczki dopasowane do limitu metody dostawy, wyłącznik nadawania na karcie konta.
- **Śledzenie paczek DPD** bezpośrednio z DPD, także dla paczek nadanych przez Base Courier.
- **Raporty**: wybór okresu porównania (rok do roku, miesiąc, tydzień, własny albo bez porównania). Do raportu sprzedaży można zaimportować archiwum zamówień ze sklepu WooCommerce i z faktur BaseLinkera (`npm run archiwum`, opis w `docs/raporty.md`).
- **Obce waluty**: sumy sprzedaży liczą złotówki osobno, a obce waluty przeliczają średnim kursem NBP (odświeżanym co 6 godzin). Waluta jest widoczna na karcie, na liście i w Pakowaniu. Wyłącznik firmy pozwala wystawiać faktury w wFirmie w walucie zamówienia.
- **Kategorie produktów**: drzewo kategorii, ekran Kategorie, pole na karcie i na liście, kolumna w CSV, filtr w API v1 i w MCP.
- **Produkty**: wyłączanie i włączanie produktu (przycisk na karcie, akcja masowa, kolumna „Aktywny” w CSV) oraz sortowanie listy kliknięciem w nagłówek kolumny.
- **API obsługi klienta** (zakres `obsluga:odczyt`): zamówienia klienta po e-mailu albo telefonie, zamówienie po numerze ze stanem przesyłek, dziennik podglądów.
- **Asystent AI adresu**: „Podpowiedz podział adresu” dla niejednoznacznej linii adresu, na karcie i na stanowisku.
- **Karta zamówienia**: zmiana płatności na pobranie i z powrotem, etykieta odbioru osobistego do naklejenia na paczkę, „Odśwież z kanału”, gdy brakuje sposobu dostawy.
- **Empik**: punkt odbioru, odbiorca i dane do faktury przy dostawie do paczkomatu i salonu.
- **Allegro**: stan 0 kończy ofertę, a stan dodatni wznawia ofertę zakończoną przez Kompletor.
- **BaseLinker**: status „Kompletor” dla zamówień wysłanych w Kompletorze.
- **Konto tylko przez API** (bez sklepu do odczytu stanów): praca bez testu połączenia, Pulpit włącza pracę bez stanów.

### Poprawki

- DPD: czytelny powód odmowy (pole, kod, opis) zamiast samego kodu HTTP, bez danych odbiorcy w powodzie. Środowisko konta (demo albo produkcja) do wyboru w panelu. Waga paczki zaokrąglana w górę do 10 g.
- Punkt odbioru (paczkomat, punkt DPD) nie wymaga adresu domowego.
- Faktura opłaconego zamówienia trafia do wFirmy jako opłacona.
- Ceny pozycji aktualizują się po zmianie w sklepie. Zamówienie już wysłane nie wraca do „Do wyjaśnienia”.
- Konta przewoźników: ustawienia zapisują się bez reguły, a po zapisie pola pokazują zapisane wartości. Przeniesienie reguły nie gubi wymiarów.
- Pakowanie: zwijane sekcje kurierów i zaznaczanie per kurier. Lista zamówień ma numer z kanału i kolumnę Klient.
- Menu statusów bez licznika przy „Wszystkie”. Blok Przesyłka nie pokazuje mylących komunikatów przed nadaniem.
- Limit tempa zapytań: zapis z panelu czeka krótko na wolne miejsce, a odczyty w tle zostawiają rezerwę konta.
