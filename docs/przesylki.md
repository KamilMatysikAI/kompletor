# Przesyłki: utworzenie, numer nadania i etykieta

Kompletor tworzy przesyłkę u przewoźnika jednym kliknięciem, zapisuje numer nadania, pobiera etykietę od przewoźnika i drukuje ją na stanowisku. To odpowiednik przycisków gabarytów z BaseLinkera („InPost Gabaryt A”, „Kurier DPD”) i automatu „utworzono przesyłkę: drukuj etykietę”.

## Kilka kartonów w jednym nadaniu

Na karcie zamówienia lub stanowisku pakowania dla kuriera InPost przez ShipX lub BL Paczkę wybierz **Nadaj kilka kartonów**. Dodaj każdy karton osobno. Ten sam rozmiar można wybrać kilka razy. Sprawdź listę, a następnie kliknij **Nadaj razem**. Zwykły przycisk kartonu poza tym trybem nadal tworzy pojedynczą przesyłkę.

- Jedno nadanie ma jedną kwotę pobrania. Dla całego zamówienia jest to należność brutto z dostawą. Podział zamówienia na osobne wysyłki zachowuje dotychczasowe rozliczenie.
- Pierwszy numer służy do śledzenia zamówienia. Pozostałe numery widać przy kolejnych kartonach. Gdy numeru brakuje, wybierz **Odśwież numery podpaczek**. [BL Paczka](https://api.basecourier.com/output.json) może zwrócić brak osobnego numeru. Nie twórz ponownego nadania.
- Paczkomaty oraz [Wysyłam z Allegro z Polski](https://developer.allegro.pl/tutorials/jak-zarzadzac-przesylkami-przez-wysylam-z-allegro-LRVjK7K21sY) nie mają tu opcji wspólnego nadania kilku kartonów.
- W ustawieniach kont przewoźników wpisz rachunek do pobrań oddzielnie dla BL Paczki i Wysyłam z Allegro. Dla ShipX podaj limit pobrania w zł z umowy.

Kompletor przekazuje numer wewnętrzny i numer źródłowy w komentarzu [ShipX](https://dokumentacja-inpost.atlassian.net/wiki/spaces/PL/pages/11731061/Tworzenie+przesylki+w+trybie+uproszczonym), w zawartości i polu referencyjnym BL Paczki oraz w tekście etykiety i referencji Allegro. ShipX zachowuje osobną referencję techniczną do odnalezienia przesyłki. Dla Allegro oba pola są skracane do 20 znaków, etykieta ma rozmiar A6, a karton może ważyć maksymalnie 30 kg lub mniej, jeśli wymaga tego usługa.

## Jak nadawać według wymiarów kartonu

1. W **Ustawienia → Wysyłka i druk → Przewoźnicy → Przyciski paczek** wybierz **Dodaj przycisk paczki**. Wpisz nazwę, np. „25×25×8”, trzy wymiary w cm i pozostaw wagę pustą, aby obliczać wagę gabarytową (długość × szerokość × wysokość / 4000 w kg, zaokrąglenie w górę do pełnego kilograma). Możesz też wpisać wagę w gramach. Wybierz **Wszystkie obsługiwane moduły**, aby używać tego samego kartonu dla trzech umów.
2. Sprawdź kolejność reguł. Pierwsza pasująca reguła wybiera umowę przy przyjęciu zamówienia. Dla wcześniejszych zamówień sprawdź sposób wysyłki na karcie.

| Źródło | Metoda | Umowa |
|---|---|---|
| Allegro | Paczkomat lub kurier InPost | Własna umowa ShipX |
| Allegro | Nazwa zawiera „Allegro” i nie zawiera „InPost” | Wysyłam z Allegro, usługa z zamówienia |
| WooCommerce | Paczkomat InPost | BL Paczka, kod `paczkomaty` |
| WooCommerce | Kurier InPost lub „Kurier” | BL Paczka, kod `inpost` |

3. Na ekranie **Konta przewoźników** sprawdź połączenie, rachunek do pobrań BL Paczki i limit pobrania ShipX. Włącz nadawanie dla odpowiednich reguł. Konto sprzedaży musi pracować w trybie PRACA.
4. Wpisuj tylko potwierdzone limity bezpłatnej ochrony. Dla Allegro użyj tabeli **Reguły usług Allegro** i podaj dokładne ID lub pełną nazwę metody z zamówienia. Dla ShipX i BL Paczki użyj pola `bezplatneUbezpieczenie` w formacie `usługa:waluta:limit`, z wpisami oddzielonymi przecinkiem. Dla ShipX wpisz `inpost_locker_standard` lub `inpost_courier_standard`, a dla BL Paczki użyj kodu z tabeli. Dla Packety i WEDO brak potwierdzonego limitu lub przekroczenie go blokuje nadanie. W innych usługach Allegro Kompletor pomija wtedy opcjonalne ubezpieczenie. [Opłaty DHL za granicę](https://help.allegro.com/pl/sell/a/allegro-kurier-dhl-z-wysylka-z-polski-za-granice-informacje-dla-sprzedajacych-E7kb0G1lnf7)
5. Na karcie zamówienia lub po spakowaniu kliknij przycisk kartonu. Sprawdź numer nadania i etykietę. Dla paczkomatu karton 25×25×8 cm mieści się w gabarycie A. Jeśli przewoźnik wymaga płatnej ochrony przy pobraniu, sprawdź koszt przed potwierdzeniem.

[Allegro](https://developer.allegro.pl/tutorials/jak-zarzadzac-przesylkami-przez-wysylam-z-allegro-LRVjK7K21sY) proponuje wartość towarów bez dostawy. Przy pobraniu Kompletor bierze całą należność z dostawą. Waluta musi zgadzać się z usługą. ShipX i BL Paczka obsługują tu pobranie tylko w PLN.

### Podpowiedź „Z historii”

Jeśli ostatnio w paczkomacie A nadano 2 × `g-nob` i 1 × `g-sosny`, przy kolejnym takim zamówieniu Kompletor wyróżni A na stanowisku pakowania i użyty karton przy nadaniu. Możesz wybrać inny karton. Samo wyróżnienie nie tworzy etykiety.

Liczy się ostatnie udane nadanie jednej paczki z tego samego kanału sprzedaży i z taką samą metodą dostawy. Kolejność pozycji jest dowolna. Kompletor sumuje ilości według produktu z katalogu, a dla niepowiązanych pozycji według SKU z kanału. Jeśli brakuje obu identyfikatorów, pomija podpowiedź z historii.

### Dodanie reguł przez administratora

Uruchom `node dist/org.cjs przewoznicy --firma SLUG` po zbudowaniu CLI. Polecenie wyświetli plan. Dla firmy z własnymi regułami opcja `--przed-wlasnymi` przyznaje pierwszeństwo nowym regułom. Sprawdź plan przed zapisem.

Aby dodać reguły, dopisz `--wykonaj --srodowisko sandbox` dla firmy testowej albo `--wykonaj --srodowisko produkcja` dla firmy produkcyjnej. Środowisko dotyczy nowych reguł ShipX i BL Paczki. Allegro używa konta zamówienia. Polecenie pozostawia nadawanie wyłączone w nowych regułach i nie zmienia istniejących reguł.

## Gdzie to jest

- **Karta zamówienia** (Zamówienia → numer zamówienia), sekcja „Przesyłka”: przyciski „Utwórz przesyłkę: InPost A”, „…B”, „…C”, „Utwórz przesyłkę: Allegro A”, „…B”, „…C” (Wysyłam z Allegro) albo „Utwórz przesyłkę: Kurier DPD”, zależnie od przewoźnika zamówienia. Widzą je osoby z uprawnieniem do stanowiska pakowania.
- **Stanowisko pakowania** (Stanowisko), po kliknięciu „Spakowane” i wyborze gabarytu: przycisk „Utwórz przesyłkę” z tym gabarytem. Etykieta drukuje się od razu na stanowisku druku wybranym w tej przeglądarce. Kliknięcie dowolnego przycisku przesyłki zatrzymuje odliczanie powrotu do skanu, więc okno nie zamknie się w trakcie tworzenia przesyłki.
- **Zamówienia ręczne** (Zamówienia → „Dodaj zamówienie” albo API `POST /api/v1/zamowienia` z `kanal: RECZNE`): przesyłkę nadaje się tak samo, z karty zamówienia albo ze stanowiska. Przewoźnik to ten wybrany w formularzu; moduł wysyłki bierze się z reguły tego przewoźnika (Ustawienia → Wysyłka i druk → Przewoźnicy), także gdy wpisany sposób dostawy (np. „Wysyłka do klienta”) nie pasuje do żadnej reguły. Firma bez sklepów i bez BaseLinkera nadaje w ten sposób paczki od pierwszego dnia.
- **Droga paczki** (karta zamówienia, sekcja „Przesyłka”, blok „Przesyłki” pod przyciskami nadania): każda przesyłka utworzona u przewoźnika z numerem nadania, linkiem „Śledź na stronie …”, stanem paczki, datą, od kiedy paczka jest w tym stanie, i zwijaną „Historią paczki”. Widzi go każdy z dostępem do karty. Opis niżej, „Droga paczki na karcie”.
- **Lista przesyłek** (menu → „Przesyłki”, adres `/przesylki`): wszystkie przesyłki ze wszystkich przewoźników i kont na jednej liście, z filtrami, drukiem wielu etykiet, protokołem odbioru i anulowaniem. Listę widzi każdy z dostępem do panelu, akcje osoby z uprawnieniem do stanowiska pakowania. Opis niżej, „Lista przesyłek”.
- **Poprawka adresu**: karta zamówienia, sekcja „Przesyłka”, „Popraw adres albo punkt odbioru przed nadaniem”. Widzą ją osoby z dostępem do pełnych danych klientów. Na koncie w trybie „Tylko podgląd” przycisk jest nieaktywny z powodem (zmiany robisz tam, gdzie prowadzisz zamówienia dziś). Dane kupującego (imię i nazwisko, firma, telefon, e-mail) i dane do faktury zmienia się w kartach „Wysyłka” i „Dane do faktury” (opis w Pomocy „Karta zamówienia”). Pod polami jest wyszukiwarka paczkomatów InPost (opis niżej, „Wyszukiwarka punktów odbioru”).
- **Zmiana sposobu wysyłki** (np. Paczkomat → kurier DPD): karta zamówienia, sekcja „Przesyłka”, „Zmień sposób wysyłki przed nadaniem”. Widzą ją osoby z dostępem do pełnych danych klientów i do stanowiska pakowania (opis niżej, „Zmiana sposobu wysyłki”).
- **Anuluj przesyłkę** (Wysyłam z Allegro i Base Courier): karta zamówienia i stanowisko, sekcja „Przesyłka”, przy utworzonej przesyłce; system pyta przed anulowaniem. Widzą osoby z uprawnieniem do stanowiska pakowania. InPost i DPD bezpośrednio nie mają tego przycisku: anulowanie w ich panelu.
- **Rozstrzygnij ręcznie**: karta zamówienia, sekcja „Przesyłka”, przy przesyłce w stanie „Do sprawdzenia u przewoźnika”, pod przyciskiem „Sprawdź u przewoźnika”. Widzą ją osoby z uprawnieniem „Przesyłka niejasna u przewoźnika: ręczne rozstrzygnięcie” (domyślnie właściciel; innym nadaje się je w Ustawienia → Zespół i dostęp → Użytkownicy i uprawnienia).

## Kiedy przycisk jest aktywny

Przycisk widać zawsze, gdy zamówienie ma przesyłkę. Jest nieaktywny, a pod nim stoi powód, gdy:

1. konto sklepu jest w trybie „Tylko podgląd” (przesyłki nadaje wtedy BaseLinker, a druga przesyłka z Kompletora byłaby podwójną, płatną etykietą). Firma przechodząca z BaseLinkera potrzebuje też włączonej pracy na serwerze Kompletora (robi to administrator); do tego czasu powód mówi o serwerze, także przy zamówieniach ręcznych;
2. moduł przewoźnika w Ustawienia → Wysyłka i druk → Przewoźnicy tylko liczy przesyłkę (wersja „podgląd”), a nie ją tworzy;
3. nadawanie u przewoźnika jest wyłączone w ustawieniach przewoźnika (`zapisWlaczony`). Włącza je właściciel firmy po teście na koncie testowym przewoźnika;
4. zamówienie czeka na płatność, jest anulowane, wysłane albo do wyjaśnienia;
5. firma nie ma reguły dla przewoźnika i modułu wysyłki zamówienia (np. reguła DPD przestawiona na inny moduł po przyjęciu zamówienia): powód każe sprawdzić Ustawienia → Wysyłka i druk → Przewoźnicy.

## Co się dzieje po kliknięciu

1. System liczy przesyłkę od nowa (gabaryt, wymiary, waga, pobranie, punkt odbioru z danych klienta).
2. Błąd (np. brak kodu paczkomatu, waga ponad limit) zatrzymuje nadanie z opisem. Wartości robocze (wymiary wbudowane, waga wbudowana, gdy firma nie ustawiła własnej, waga niepełna) trzeba świadomie potwierdzić. Gdy przesyłka jest policzona („Policz przesyłkę”) i zamówienie nie zmieniło się od tej chwili, blok pokazuje je od razu jako krok „Sprawdź przed nadaniem” z polem wyboru przy każdej pozycji, a przycisk zmienia się na „Potwierdzam i tworzę przesyłkę” i działa po zaznaczeniu wszystkich pól (jedno kliknięcie, bez odmowy po drodze); po ponownym policzeniu krok odświeża się sam, z pustymi polami. Bez policzonej przesyłki albo przy podglądzie nieaktualnym pierwsze kliknięcie „Utwórz przesyłkę” liczy przesyłkę od nowa, niczego nie wysyła i dopiero wtedy pokazuje krok z aktualnymi tekstami. Zaznaczenie dotyczy dokładnie tego tekstu: jeśli przy tworzeniu wyjdzie inna waga, inne wymiary albo inna kwota pobrania, nadanie nic nie wysyła, a pole wraca niezaznaczone z nowym tekstem. Po utworzeniu albo anulowaniu przesyłki zaznaczenia się czyszczą. Na stanowisku pakowania automat po „Spakowane” sam potwierdza wymiary wbudowane i wagę domyślną; inne ostrzeżenia zostawia do zaznaczenia w zamówieniu (pasek mówi wtedy „przesyłka czeka na potwierdzenie (nic nie nadano)”). Waga paczki to suma wag sztuk z kart produktów (Produkty → karta → „Waga”), bez kartonu i wypełnienia; zestaw liczy się wagami składników, a waga z karty zestawu jest pomijana. Szczegóły w dokumencie „Produkty”, sekcja „Waga i wymiary a przesyłka”.
3. Przesyłka powstaje u przewoźnika. Zapisuje się numer nadania i etykieta.
4. Gdy zamówienie jest spakowane i ma fakturę, status zmienia się na „Do wysłania”. Bez faktury status zostaje i ekran to mówi.
5. Numer nadania trafia do historii zamówienia. Po wdrożeniu zapisu na kanały trafia też do sklepu (status i numer w kanale); do tego czasu numer w sklepie wpisuje się jak dziś.

**GLS i Poczta Polska: nadanie w tle.** Ci przewoźnicy przy ponowieniu albo niepewnej odpowiedzi przeglądają konto u siebie (setki zapytań, w najgorszym razie kilkanaście minut), więc kliknięcie „Utwórz przesyłkę” nie czeka na nich w oknie przeglądarki. Kompletor zapisuje przesyłkę jako „Tworzy się u przewoźnika”, zleca nadanie w tle i czeka na wynik najwyżej 15 sekund. Zwykle nadanie mieści się w tym czasie i wygląda jak u innych przewoźników (numer, etykieta, druk na stanowisku). Gdy trwa dłużej, blok „Przesyłka” pokazuje „Tworzę przesyłkę i sprawdzam u przewoźnika. Wynik pojawi się tu sam.” i co kilka sekund odświeża stan, a komunikat po kliknięciu mówi, że możesz zająć się innym zamówieniem. Etykietę takiej przesyłki drukujesz potem przyciskiem „Drukuj etykietę ponownie” na karcie (automatyczny druk na stanowisku dotyczy tylko wyniku, który przyszedł w ciągu tych 15 sekund). Akcja „Utwórz przesyłki” na liście zamówień dla mniej niż 10 zamówień też zleca GLS i Pocztę Polską w tle i od razu wraca z wynikiem „Przesyłka powstaje w tle”. Gdy między kliknięciem a nadaniem w tle zmieni się przesyłka (waga, gabaryt, pobranie, moduł), nadanie nic nie wysyła, a przesyłka ma stan „Nie utworzono” z powodem „Dane przesyłki zmieniły się…”: kliknij ponownie. Pozostali przewoźnicy nadają w trakcie kliknięcia, jak dotąd.

## Co znaczą komunikaty w bloku „Przesyłka”

Czerwony komunikat znaczy, że przesyłki nie da się utworzyć, i mówi, co poprawić. Pomarańczowy trzeba zaznaczyć przed nadaniem. Niebieski jest tylko informacją: niczego nie blokuje i nie wymaga potwierdzenia.

- **Punkt odbioru** (paczkomat, punkt DPD Pickup, salon Empik): podgląd bierze kod punktu z zapisanych danych klienta. Gdy danych klienta nie ma jeszcze w Kompletorze, usunięto je po okresie przechowywania albo nie udało się ich odczytać, podgląd pisze, że punkt zostanie sprawdzony przy tworzeniu przesyłki, i podaje ten powód w nawiasie (niebieski). Przy danych usuniętych albo nieodczytanych tworzenie przesyłki zwykle odmówi z powodem „Brak danych odbiorcy”. Czerwony „Brak punktu odbioru” albo „Brak kodu salonu Empik” znaczy, że dane klienta są zapisane, ale kodu punktu w nich nie ma: popraw go przyciskiem „Popraw adres albo punkt odbioru”.
- **„Brak numeru telefonu klienta (wymagany dla …)”** (czerwony): przewoźnik nie przyjmie przesyłki bez telefonu odbiorcy (kod odbioru z paczkomatu i awizo idą SMS-em), a w danych klienta telefonu nie ma albo jest sam prefiks „+48” (tak zapisuje go część sklepów, gdy kupujący zostawi pole puste). Wariant „niepełny albo nieczytelny” znaczy za mało cyfr albo litery w numerze, a „nie jest polskim numerem” znaczy numer zagraniczny przy przewoźniku, który przyjmuje tylko polskie numery. Komunikat stoi w bloku „Przesyłka” od razu po otwarciu karty (u osób z dostępem do pełnych danych klienta) i jest powodem odmowy „Utwórz przesyłkę” oraz automatu etykiet na stanowisku pakowania: przesyłka nie powstaje, nic nie idzie do przewoźnika, więc ponowienie niczego nie kosztuje. Popraw telefon w „Popraw adres albo punkt odbioru przed nadaniem” (pole „Telefon”, np. 600 100 200 albo +48 600 100 200; numer zagraniczny z „+” i prefiksem kraju), zapisz i kliknij „Utwórz przesyłkę” ponownie. Kogo to dotyczy: Base Courier (paczkomaty InPost i kurier DPD, numer polski albo zagraniczny z „+”), InPost, Orlen Paczka i Poczta Polska (tylko polski numer, 9 cyfr). DPD i GLS bezpośrednio przyjmują paczkę bez telefonu, a przy Wysyłam z Allegro telefon rozstrzyga Allegro.
- **Waga z ustawień przewoźnika** (niebieski): produkty nie mają wpisanej wagi, więc paczka pójdzie z wagą domyślną, którą firma ustawiła na koncie przewoźnika (Ustawienia → Wysyłka i druk → Przewoźnicy → przycisk „Konta przewoźników”, pole „Waga paczki w kg, gdy produkty nie mają wagi”). Ustawienie jest zgodą firmy, więc nie trzeba go potwierdzać przy każdej paczce. Dokładniejszą wagę daje wpisanie wagi na kartach produktów (Produkty → karta produktu, pole „Waga (g)”).
- **Waga wbudowana albo niepełna** (pomarańczowy, do zaznaczenia): firma nie ustawiła wagi domyślnej (paczka pójdzie z 1 kg) albo część produktów ma wagę, a część nie.
- **Pole odbiorcy dłuższe niż limit** (pomarańczowy, Wysyłam z Allegro): firma wpisała limit długości pola w karcie „Wysyłam z Allegro” na ekranie „Konta przewoźników”, a np. Firma odbiorcy go przekracza. Tekst podaje długość i limit, przycisk „Popraw pole Firma” otwiera „Popraw adres albo punkt odbioru przed nadaniem” na tym polu. Szczegóły: [Allegro](integracje/allegro.md), „Wysyłam z Allegro”.
- **„Allegro nie przyjęło przesyłki: pole … ”** (czerwony, w „Powód”): Allegro odrzuciło przesyłkę i wskazało pole; tekst mówi, gdzie je poprawić, a przy polu odbiorcy na karcie jest przycisk do formularza poprawki.
- **„Allegro odrzuciło przesyłkę (…_TRANSACTION_ERROR). To błąd po stronie przewoźnika”** (czerwony, w „Powód”, np. `INPOST_TRANSACTION_ERROR`): przewoźnik nie przyjął przesyłki od Allegro i przesyłka nie powstała. Spróbuj „Utwórz przesyłkę” ponownie za kilka minut (każda próba idzie nową komendą; najwyżej 5 prób na paczkę, potem komunikat „5 prób odrzuconych przez Allegro” i przesyłkę trzeba sprawdzić w Allegro). Jeśli błąd się powtarza, zmień sposób wysyłki na karcie (np. na Paczkomaty z umowy firmy: paczkomat kupującego zostaje) albo zgłoś to do biura. Komunikat nie cytuje treści błędu z Allegro. Przy przesyłce do punktu albo paczkomatu komunikat dopisuje, że częsta przyczyna to niedostępny punkt (wyłączony, pełny albo nie przyjmuje tego gabarytu), choć Allegro jej nie podaje, i dwie drogi: poproś kupującego przez Allegro o wybranie innego punktu albo zmień sposób wysyłki na własnego przewoźnika z kodem innego punktu. Samego punktu przy Wysyłam z Allegro nie zmienisz w „Popraw adres albo punkt odbioru” (opis niżej, „Poprawka adresu i punktu odbioru”). Gdy kupujący wybrał punkt obsługi InPost (kod `POP-…`), a nie paczkomat, karta nie przeniesie go na Paczkomaty z umowy firmy (nadania do takiego punktu Kompletor jeszcze nie obsługuje): nadaj paczkę przez Wysyłam z Allegro albo ustal z kupującym inny punkt albo adres.
- Ile kosztuje paczka o danej wadze, zależy od umowy z przewoźnikiem; Kompletor nie liczy kosztu przesyłki.
- Po utworzeniu przesyłki blok pokazuje już tylko stan, numer nadania, etykietę i akcje (bez podglądu i jego ostrzeżeń).

## Podwójne kliknięcie i zgubiona odpowiedź

- Jedno zamówienie (paczka) ma najwyżej jedną aktywną przesyłkę. Drugie kliknięcie, także w tej samej sekundzie, pokazuje istniejącą przesyłkę i nic nie wysyła drugi raz. To samo przy nadaniu w tle (GLS, Poczta Polska): drugie kliknięcie w trakcie nie zleca drugiego nadania.
- Gdy przewoźnik nie odpowie (przerwane połączenie, błąd serwera), system pyta go o przesyłkę po referencji. Jeśli nie da się tego rozstrzygnąć, przesyłka ma stan „Do sprawdzenia u przewoźnika”, powstaje alert, a na karcie jest przycisk „Sprawdź u przewoźnika”. Systemu nie da się wtedy namówić na drugą przesyłkę, bo mogłaby to być druga płatna etykieta i drugie pobranie.
- Gdy przewoźnik odmówi (np. zły kod pocztowy), przesyłka ma stan „Nie utworzono” z powodem i można spróbować ponownie po poprawce.

## Rozstrzygnij ręcznie

Gdy „Sprawdź u przewoźnika” nie daje odpowiedzi (DPD nie pozwala pewnie odszukać przesyłki po referencji, więc u DPD to zwykła droga), przesyłkę rozstrzyga człowiek po sprawdzeniu w panelu przewoźnika. Szukaj po referencji z alertu albo po odbiorcy i dacie. Sekcja stoi na karcie rozwinięta od razu pod „Sprawdź u przewoźnika”, z wyborem „istnieje / nie powstała” i przyciskiem „Zapisz rozstrzygnięcie”.

- **Przesyłka istnieje u przewoźnika**: wpisz numer listu przewozowego (DPD), id przesyłki (InPost, same cyfry) albo numer przesyłki z panelu Allegro (Wysyłam z Allegro). Base Courier: numer zamówienia albo numer listu z panelu Base Courier ([Base Courier](integracje/basecourier.md)). Zanim cokolwiek się zapisze, Kompletor sprawdza wpisany numer u przewoźnika:
  - InPost musi znać przesyłkę o tym id, z referencją tej przesyłki i z numerem nadania (bez numeru: „spróbuj za kilka minut”). Przesyłka bez referencji Kompletora (założona np. w Managerze Paczek) daje odmowę: Kompletor zawsze wysyła referencję, więc to nie jest ta paczka.
  - DPD musi wydać etykietę tego numeru listu, a odpowiedź nie może mieć błędu na żadnym poziomie (sesja, paczka, list). Potem Kompletor pyta DPD o paczkę po referencji tej przesyłki: inny numer listu pod tą referencją daje odmowę (numery DPD idą kolejno, więc pomyłka w ostatniej cyfrze trafia w sąsiednią paczkę tej samej firmy). Gdy DPD nie odpowie na to pytanie jednoznacznie, numer zostaje przyjęty z dopiskiem „nie dało się porównać numeru z referencją”.
  - Wysyłam z Allegro: przesyłka utworzona przez Kompletor dla tej referencji musi być dokładnie tą wpisaną. Inna przesyłka (np. numer z sąsiedniego wiersza panelu) albo brak przesyłki Kompletora dla tej referencji daje odmowę; przesyłka jeszcze w tworzeniu: „spróbuj za chwilę”.
  - Base Courier musi mieć przesyłkę z referencją tego zamówienia w „Zawartości przesyłki”.
  - U każdego przewoźnika: numer, który w Kompletorze ma już inna przesyłka tej firmy i tego przewoźnika (np. główna przesyłka z tej samej karty, przesyłka innego zamówienia, także anulowana), daje odmowę „Ten numer ma już w Kompletorze inna paczka” z podpowiedzią, której przesyłki i zamówienia dotyczy. Nic się nie zapisuje i Kompletor nie pyta przewoźnika. To ważne zwłaszcza przy DPD, który potwierdza tylko, że etykieta numeru istnieje.

  Literówka albo numer innej paczki dają odmowę i nic się nie zmienia, przesyłka zostaje „Do sprawdzenia u przewoźnika”. Gdy przewoźnik nie odpowiada, komunikat prosi o ponowienie za chwilę. Po potwierdzeniu system zapisuje przesyłkę jako utworzoną, numer nadania, historię zamówienia, ustawia „Do wysłania” (gdy jest faktura) i pobiera etykietę. Do przewoźnika nie idzie nowe zlecenie.
- **Przesyłka nie powstała**: system oznacza ją jako anulowaną. Następne „Utwórz przesyłkę” wysyła nowe zlecenie z nową referencją. Zaznacz to tylko po sprawdzeniu w panelu przewoźnika: jeśli przesyłka jednak istnieje, zamówienie będzie miało dwie płatne paczki. Gdyby przewoźnik później potwierdził tę pierwszą, system podniesie alert.

Każde rozstrzygnięcie zapisuje się w dzienniku zmian (kto, kiedy, który wariant, numer) i zamyka alert przesyłki. Dwie osoby naraz nie rozstrzygną jednej przesyłki dwa razy: druga dostanie komunikat, że stan się zmienił.

Po „nie powstała” (albo po anulowaniu u przewoźnika) karta i stanowisko pokazują nad przyciskiem „Utwórz przesyłkę” jedną linię: „Poprzednią przesyłkę tej paczki oznaczono ręcznie jako niepowstałą (kto, kiedy)”. Linia znika, gdy powstanie nowa przesyłka. Dzięki niej następna zmiana wie, że przed nadaniem warto zajrzeć do panelu przewoźnika.

## Etykieta i ponowny druk

- Etykieta przychodzi od przewoźnika (PDF albo ZPL, ustawienie `formatEtykiety` w regule przewoźnika). Ma adres odbiorcy, więc w bazie leży zaszyfrowana kluczem danych klientów, a plik wysłany do drukarki znika zaraz po wydruku.
- „Drukuj etykietę ponownie” drukuje zapisany plik głównej przesyłki. Przewoźnik nie dostaje drugiego zlecenia.
- Blok „Przesyłki” na karcie ma przy każdej utworzonej przesyłce (główna i dodatkowe) przyciski etykiety. Gdy etykieta jest pobrana: „Drukuj etykietę” i „Pobierz etykietę” (ten drugi otwiera zapisany plik PDF, nie pyta przewoźnika). To te same akcje co „Drukuj” i „Etykieta” w wierszu listy „Przesyłki”, z tymi samymi warunkami: dostęp do stanowiska pakowania (bez niego przycisków nie ma), etykieta pobrana od przewoźnika i konto przewoźnika z włączonym nadawaniem. Gdy czegoś brakuje, zamiast nich stoi nieaktywne „Drukuj etykietę” z powodem pod spodem. Anulowana przesyłka nie ma przycisków.
- Dodatkowa przesyłka bez pobranej etykiety (np. InPost, który daje etykietę chwilę po utworzeniu) ma w bloku „Przesyłki” przycisk „Pobierz etykietę od przewoźnika”: to samo pobranie co przy głównej, z tymi samymi warunkami (dostęp do stanowiska pakowania, konto z włączonym nadawaniem). Po udanym pobraniu w tym miejscu pojawiają się „Drukuj etykietę” i „Pobierz etykietę”. Gdy przewoźnik jeszcze jej nie ma, komunikat mówi dlaczego; kliknij ponownie za chwilę.
- Etykieta „PRÓBA, NIE NADAWAĆ” (bez kodu kreskowego) zostaje tylko do ćwiczeń, dopóki zamówienie nie ma prawdziwej przesyłki.
- InPost nadaje numer i etykietę chwilę po utworzeniu przesyłki. Gdy ich jeszcze nie ma, kliknij „Pobierz etykietę” w bloku nadania (główna przesyłka) albo „Pobierz etykietę od przewoźnika” przy dodatkowej przesyłce w bloku „Przesyłki”.

## Etykieta odbioru osobistego

Odbiór osobisty nie ma przesyłki, więc paczka na półce odbiorów dostaje własną etykietę do naklejenia (100 × 150 mm, ta sama drukarka etykiet co etykiety kurierskie).

- **Gdzie:** sama po „Spakowane” na stanowisku pakowania (Pakowanie → przycisk „Otwórz stanowisko”, adres `/stanowisko`), na stanowisku druku wybranym w tej przeglądarce, gdy konto sklepu jest w trybie pracy; stan widać w pasku etykiet na dole ekranu. Ponowny druk: karta zamówienia (Zamówienia → numer zamówienia), sekcja „Przesyłka”, przycisk „Drukuj etykietę odbioru” pod napisem „Nie dotyczy. Odbiór osobisty…”. Widzi go osoba z uprawnieniem do stanowiska pakowania, gdy firma ma stanowisko druku.
- **Na etykiecie:** „ODBIÓR OSOBISTY”, nazwa sklepu (nazwa konta sklepu z ustawień kanałów), numer zamówienia dużymi cyframi i jako kod kreskowy (kod najnowszej karty zamówienia, więc skan czytnikiem otwiera zamówienie jak skan karty), odbiorca i telefon, „PACZKA 1 z 2” przy zamówieniu w kilku paczkach, „OPŁACONE” albo „DO ZAPŁATY: kwota” (pobranie i niedopłata; przy kilku paczkach kwota jest na karcie zamówienia), data spakowania.
- **Dane odbiorcy** zależą od uprawnień osoby, która drukuje: z pełnym dostępem do danych klientów imię, nazwisko i telefon, ze skrótem samo imię i pierwsza litera nazwiska, bez telefonu. Każdy wydruk to wpis w dzienniku podglądów danych klientów. Plik etykiety znika z serwera zaraz po wydruku.
- **Reguła automatu** z krokiem „Wydrukuj etykietę” drukuje etykietę odbioru także przy odbiorze osobistym (bez przesyłki), tylko na koncie sklepu w trybie pracy.
- **Czego nie robi:** nie zmienia statusu (na „Do odbioru” i „Odebrane” są przyciski na karcie zamówienia) i nie wysyła maila do klienta.

## Poprawka adresu i punktu odbioru

Przed utworzeniem przesyłki osoba z dostępem do pełnych danych klientów poprawia imię, adres, telefon i kod punktu odbioru (paczkomat, punkt DPD, salon Empik). Otwarcie formularza i zapis są w dzienniku podglądów (Ustawienia → Zespół i dostęp → Dane klientów) z nazwami zmienionych pól, bez wartości. Poprawki ze sklepu już jej nie nadpiszą. Dane do faktury, e-mail i kupujący (np. przy prezencie, gdy kupuje ktoś inny niż odbiera) zostają bez zmian: poprawka zmienia odbiorcę paczki. Po utworzeniu przesyłki adres zmienia się w panelu przewoźnika. Gdy poprawka i „Utwórz przesyłkę” zbiegną się w czasie, przesyłka nie powstanie na stary adres: system poprosi o ponowne kliknięcie.

**Wysyłam z Allegro: punktu nie zmienisz na karcie.** Punkt odbioru wybrał kupujący w Allegro i Allegro nadaje przesyłkę do tego punktu, niezależnie od tego, co jest w Kompletorze. Dlatego przy zamówieniu nadawanym przez Wysyłam z Allegro pole „Punkt odbioru” jest tylko do odczytu, wyszukiwarki paczkomatów nie ma, a zapis innego (albo pustego) punktu kończy się odmową. Zmienić punkt może tylko kupujący (napisz do niego przez Allegro) albo zmień sposób wysyłki na własnego przewoźnika („Zmień sposób wysyłki przed nadaniem”), gdzie podajesz kod punktu sam. Imię i nazwisko, firmę, adres i telefon poprawiasz dalej jak przy innych zamówieniach.

**Kod punktu wklejony z nazwą albo adresem.** Do pola „Punkt odbioru” wpisuje się sam kod (np. POZ08M). Gdy wkleisz go razem z nazwą albo adresem („Paczkomat POZ08M”, „POZ08M, ul. …”), Kompletor zapisze sam kod, jeśli w tekście jest jeden. Gdy kodów jest kilka albo nie widać żadnego (sam adres), formularz poprosi o wklejenie samego kodu.

**Numer domu.** Sklepy i marketplace'y podają ulicę z numerem w jednej linii. Kompletor sam rozdziela tylko jednoznaczny zapis „ulica numer” albo „ulica numer/lokal”; numeru nigdy nie zgaduje. Przy dostawie do punktu odbioru (paczkomat, punkt DPD, salon) numer domu nie jest potrzebny i jego brak nie blokuje przesyłki: InPost ShipX dostaje wtedy samo imię, e-mail i telefon odbiorcy, Base Courier linię adresu tak, jak przyszła ze sklepu, z pustym numerem domu, DPD (moduł bezpośredni) i Wysyłam z Allegro adresu przy punkcie w ogóle nie wymagają. Kod pocztowy i miasto Base Courier wymaga także przy punkcie. Przy kurierze do drzwi ulica i numer domu dalej są wymagane: gdy ich brak, popraw adres w tym formularzu.

**Podział adresu przez asystenta AI.** Gdy przy kurierze do drzwi numer domu jest w jednej linii z ulicą, a Kompletor nie rozdzieli jej sam (np. „Lipowa 7-9 m 3”, „Os. Lecha 12 kl. B”), nad formularzem poprawki stoi przycisk „Podpowiedz podział adresu (asystent AI)”. Gdzie: karta zamówienia (Zamówienia → numer zamówienia), sekcja „Przesyłka”, oraz stanowisko pakowania (Pakowanie → przycisk „Otwórz stanowisko”, adres `/stanowisko`) pod nieudaną próbą „Utwórz przesyłkę” po „Spakowane”. Widzi go osoba z dostępem do pełnych danych klientów, tak jak formularz poprawki.

- Po kliknięciu asystent AI firmy dostaje **samą linię ulicy z numerem** (bez imienia, telefonu, e-maila, kodu pocztowego i miasta) i zwraca ulicę, numer domu, numer lokalu i pewność. Ekran pokazuje to obok oryginalnej linii.
- Kompletor sprawdza odpowiedź sam, niezależnie od asystenta: każda część musi być dosłownym fragmentem linii, w tej samej kolejności, nic nie może być dopisane ani pominięte (poza spacjami, przecinkami, „/” i słowem lokalu, np. „m.”), a numer domu i lokalu musi zaczynać się cyfrą. Odpowiedź, która tego nie spełnia, jest odrzucana z komunikatem.
- „Zatwierdź podział” jest tylko przy wysokiej pewności. Zapis idzie jak zwykła poprawka adresu (dziennik podglądów, poprawki ze sklepu jej nie nadpiszą) i dodaje wpis w historii zamówienia „Adres rozdzielony przez asystenta AI i zatwierdzony” (kto, kiedy, bez treści adresu). Przy niskiej pewności albo odrzuceniu popraw adres ręcznie w formularzu.
- Propozycja liczy się raz na zamówienie i linię adresu: ponowne kliknięcie albo odświeżenie strony nie pyta asystenta drugi raz. W zamówieniu zostaje tylko skrót linii i pozycje znaków podziału, bez treści adresu. Zmiana linii adresu unieważnia starą propozycję.
- Przycisk jest nieaktywny z powodem, gdy firma nie ma asystenta AI (Ustawienia → Integracje i agenci AI → Agenci AI → Dostawca AI), gdy wyczerpał się dobowy limit AI z konta Kompletora albo gdy konto sklepu jest w trybie „Tylko podgląd”. Błąd dostawcy AI = komunikat i nic nie zapisane; poprawka ręczna działa jak dotąd.
- Każde zapytanie to pozycja zużycia AI firmy (funkcja „adres-podzial”), jak podpowiedź opisu produktu.

## Zmiana sposobu wysyłki

Przed utworzeniem przesyłki biuro zmienia przewoźnika i usługę na inną z reguł przewoźników firmy, np. z Paczkomatu na kuriera DPD. Przy usłudze z punktem trzeba podać punkt nowego przewoźnika (punkt tej samej sieci zostaje, np. paczkomat z „Allegro Paczkomaty InPost” przy zmianie na Paczkomaty), przy kurierze pełny adres (punkt odbioru znika), a zamówienie za pobraniem przechodzi tylko na usługę z pobraniem. Potem „Utwórz przesyłkę” nadaje nową usługą. Zmiana zostaje w Kompletorze: metoda dostawy w kanale się nie zmienia, kolejny odczyt z kanału jej nie cofa, koszt wysyłki zapłacony przez klienta też nie. Zamówienie z Allegro z dostawą Allegro przejdzie na przewoźnika z umowy firmy (koszt poza Allegro); samą usługę Allegro zmienia się w Allegro. Po utworzeniu przesyłki zmiana wymaga jej anulowania. Zmiana dotyczy jednej paczki: paczki wydzielone wcześniej zostają przy swoim przewoźniku, a anulowana przesyłka sprzed zmiany zostaje w historii ze starym przewoźnikiem. Przewoźnika dosyłki („Dośle później”) i paczki z „Podziel zamówienie” wybierasz od razu przy jej tworzeniu (domyślnie jak w zamówieniu); paczka dodatkowa z zamówienia z Wysyłam z Allegro idzie przewoźnikiem z umowy firmy, bo Allegro nadaje tylko zamówienie główne. Pełny opis: [Karta zamówienia](karta-zamowienia.md), „Zmień sposób wysyłki”.

## Paczka nadana poza Kompletorem

Paczkę nadaną w panelu przewoźnika, w punkcie nadania albo u kuriera zamówionego telefonicznie wpisujesz do Kompletora numerem nadania z etykiety. Kompletor zapisuje ją jako przesyłkę zamówienia: blok „Przesyłka” ją pokazuje, numer idzie do sklepu i do maila do klienta tak samo jak numer przesyłki utworzonej w Kompletorze.

**Gdy paczka czeka na kuriera** (status „Spakowane” albo „Do wysłania”): w bloku „Przesyłka” rozwiń „Paczka nadana poza Kompletorem: wpisz numer nadania”, wpisz numer (litery, cyfry i myślnik, od 4 do 40 znaków, spacje są usuwane) i wybierz „Przewoźnik paczki” z listy przewoźników firmy albo „inny przewoźnik”. „Allegro” nie jest na tej liście: przesyłkę Allegro tworzy samo Allegro i samo dopisuje jej numer. Przy zamówieniu z wysyłką „Wysyłam z Allegro”, którego paczka wyszła poza Allegro, wybór przewoźnika jest wymagany (DPD, InPost itd. albo „inny przewoźnik”), inaczej Allegro nie przyjęłoby numeru. Po „Zapisz numer nadania”:

- zamówienie nie przechodzi do „Wysłane”: czeka na kuriera w „Do wysłania”. Ze „Spakowane” przechodzi tam samo, tak jak z przesyłką utworzoną w Kompletorze, gdy ma wystawiony dokument sprzedaży (status w sklepie według mapy statusów konta); „Wysłane” klikasz, gdy kurier ją zabierze (albo „Przyjechał kurier” na stanowisku, gdy firma ma włączone „Wysłane po przyjeździe kuriera”);
- numer idzie do sklepu przy najbliższym zapisie na kanały (jak numer z modułu przewoźnika, który też idzie przy utworzeniu przesyłki), z wybranym przewoźnikiem; przy „inny przewoźnik” sklep dostaje przewoźnika zamówienia, jak przy numerze wpisanym przy „Wysłane”;
- klient dostaje numer w mailu „Wysłane”, raz, z linkiem do śledzenia tylko dla przewoźnika ze znaną stroną śledzenia (InPost, DPD, Allegro); przy „inny przewoźnik” sam numer;
- blok „Przesyłka” pokazuje „Nadana poza Kompletorem”, przewoźnika, numer (z linkiem śledzenia dla znanego przewoźnika), kto i kiedy wpisał numer. Przycisków tworzenia przesyłki już nie ma. Wcześniejsza nieudana próba nadania modułem zostaje w historii zamówienia.

**Pomyłka w numerze:** do „Wysłane” w tym samym bloku są „Popraw numer albo przewoźnika” i „Wycofaj numer (pomyłka)”. Poprawka zapisuje nowy numer, stary zostaje w historii zamówienia; jeśli stary poszedł już do sklepu, poprawiony dochodzi obok starego (stary usuń w sklepie). Poprawka samego przewoźnika przy tym samym numerze zmienia przewoźnika w zapisie, który czeka na wysłanie do sklepu; gdy numer już poszedł, nie idzie drugi raz, a nowy przewoźnik dochodzi tylko tam, gdzie sklep przyjmuje zmianę (Empik tak; Allegro i sklep internetowy zostawiają przewoźnika z pierwszego zapisu). Wycofany i wpisany ponownie ten sam numer też pójdzie do sklepu. Wycofanie zdejmuje przesyłkę z bloku; numer, który jeszcze nie poszedł do sklepu, już nie pójdzie. Po „Wysłane” numer jest już u klienta: poprawiasz go w sklepie i piszesz do klienta z karty.

**Numer przy „Wysłane”:** pole „Numer nadania” obok przycisku „Wysłane” robi to samo: zapisuje przesyłkę nadaną poza Kompletorem i od razu zmienia status na „Wysłane” (jedno albo drugie się nie zapisze, gdy przejście jest niemożliwe). Gdy paczka ma już przesyłkę (utworzoną w Kompletorze albo wpisaną ręcznie), w miejscu pola stoi jej numer: drugiego numeru nie wpiszesz, dopóki pierwszej przesyłki nie wycofasz albo nie anulujesz. Bez wyboru przewoźnika („nie wiem albo inny”) sklep dostaje przewoźnika zamówienia, a mail sam numer; przy „Wysyłam z Allegro” przewoźnika z numerem trzeba wybrać.

**Ten sam numer przy dwóch zamówieniach:** gdy dwa zamówienia wyszły w jednej paczce, oba mają ten sam numer nadania. Numer, który ma już inne zamówienie, Kompletor zapisuje dopiero po potwierdzeniu: w bloku „Przesyłka” pokazuje numer tamtego zamówienia i pole „Tak, to wspólna paczka z tamtym zamówieniem”, przy „Wysłane” zaznacz „Wspólna paczka z innym zamówieniem”. Bez potwierdzenia nic się nie zapisuje (to też ochrona przed literówką i pomyloną kartą). Numer idzie wtedy do sklepu przy obu zamówieniach.

**Kto może:** wpisać, poprawić i wycofać numer w bloku „Przesyłka” może osoba z uprawnieniem do tworzenia przesyłek (stanowisko pakowania). Numer przy „Wysłane” wpisuje osoba, która może zmieniać status zamówienia. Konto sklepu w trybie „Tylko podgląd” nie przyjmuje numeru, jak przy tworzeniu przesyłki.

**Czego Kompletor przy takiej paczce nie robi:** nie drukuje etykiety (jest u przewoźnika), nie zamawia kuriera, nie anuluje paczki u przewoźnika i nie śledzi jej u przewoźnika (nie zna jej identyfikatora w systemie przewoźnika). Dlatego po „Wysłane” sama nie przejdzie do „Odebrane”, a po kilku dniach pokaże się w alercie „Przesyłki bez ruchu” nad listą zamówień: „Odebrane” klikasz na karcie, gdy klient potwierdzi odbiór. Na liście „Przesyłki” paczka ma konto „Nadane poza Kompletorem”, a na liście przekazanych paczek (protokół odbioru) jest razem z pozostałymi. Automatyczne akcje firmy z „Utworzono przesyłkę” jej nie dotyczą (ta akcja ustawia „Do wysłania” i drukuje etykietę).

**Zamówienia sprzed tej zmiany:** numer wpisany wcześniej przy „Wysłane” (zapisany tylko w historii) blok „Przesyłka” pokazuje jako przesyłkę nadaną poza Kompletorem, z dopiskiem „przy „Wysłane”” zamiast starej nieudanej próby. Nic nie trzeba uzupełniać.

## Paczka za granicę

Kompletor nadaje za granicę tylko modułem „DPD Polska (bezpośrednio, zapis za wyłącznikiem)”: państwa Unii Europejskiej, kurier pod adres, bez pobrania. Kraj bierze z adresu dostawy zamówienia, kod pocztowy przyjmuje w formacie kraju odbiorcy (litery i cyfry, od 4 do 10 znaków), a telefon wysyła z prefiksem kraju. Telefon za granicą jest opcjonalny: pusty nie blokuje paczki, ale numer wpisany bez „+” i prefiksu kraju (np. „151 2345 6789” przy adresie w Niemczech) zatrzymuje przesyłkę czerwonym komunikatem na karcie i na stanowisku, zanim cokolwiek pójdzie do DPD. Popraw go w „Popraw adres albo punkt odbioru przed nadaniem” na postać z prefiksem (np. +49 151 2345 6789) albo usuń. Pozostałe moduły (Base Courier, InPost, GLS, Orlen Paczka, Poczta Polska) nadają tylko w Polsce; Wysyłam z Allegro przekazuje kraj do Allegro.

- **Przed kliknięciem:** gdy kraj dostawy jest inny niż Polska, a moduł z reguły przewoźnika go nie nada, blok „Przesyłka” na karcie zamówienia i na stanowisku pakowania pokazuje błąd „Odbiorca za granicą (DE): … nadaje tylko w Polsce” z podpowiedzią, co zrobić. „Utwórz przesyłkę” nic wtedy nie wysyła.
- **DPD odmawia z powodem:** punktu odbioru za granicą (tylko pod adres), pobrania za granicą (DPD wymaga osobnej umowy z opiekunem) i kraju spoza Unii (zgłoszenie celne, którego Kompletor nie przygotowuje). Tak samo traktuje terytoria państw Unii leżące poza jej obszarem celnym albo podatkowym, rozpoznane po kodzie pocztowym: Wyspy Kanaryjskie, Ceutę i Melillę, francuskie departamenty i terytoria zamorskie, Wyspy Alandzkie, Livigno, Campione d'Italia, Helgoland, Büsingen, Górę Athos, Grenlandię i Wyspy Owcze.
- **Paczka nadana poza Kompletorem** (np. w panelu Base Courier albo przewoźnika z dokumentami celnymi): wpisz jej numer nadania na karcie zamówienia, opis w „Paczka nadana poza Kompletorem” wyżej. Przewoźnik w sklepie to przewoźnik wybrany przy numerze, a przy „inny przewoźnik” przewoźnik zamówienia.

Tabela zasięgu modułów: [Przesyłki za granicę](integracje/zagranica.md).

## Droga paczki na karcie

Karta zamówienia → sekcja „Przesyłka” → blok „Przesyłki” (pod przyciskami nadania i etykiety). Blok pojawia się, gdy zamówienie ma przesyłkę utworzoną u przewoźnika; przy kilku przesyłkach (np. po anulowaniu i nadaniu nowej) każda ma swój opis „Przesyłka 1 z 2”, od najstarszej, a anulowana ma dopisek „(anulowana)”.

- **Przewoźnik i numer nadania** z linkiem „Śledź na stronie InPost / DPD / GLS”, który otwiera stronę śledzenia przewoźnika w nowej karcie. Link jest tylko przy paczce nadanej modułem samego przewoźnika (InPost, DPD, GLS). Paczka nadana przez Wysyłam z Allegro albo Base Courier nie ma linku, nawet gdy przewoźnik zamówienia to InPost albo DPD: pośrednik sam dobiera przewoźnika, więc numer nie musi pasować do strony InPost ani DPD (link dodamy, gdy potwierdzimy to na prawdziwych paczkach). Dla Poczty Polskiej, Orlen Paczki i przesyłek Allegro linku też nie ma (ich strony nie przyjmują numeru w adresie albo adresu nie potwierdziliśmy). Bez linku numer wpisujesz na stronie przewoźnika.
- **Stan paczki** słowami: „Przekazana przewoźnikowi”, „W drodze”, „Wydana do doręczenia”, „Czeka na odbiór w punkcie”, „Doręczona”, „Nieudane doręczenie (awizo)”, „Zwrot do nadawcy”, „Problem z przesyłką”, „Anulowana u przewoźnika”, „Stan nieznany”. Obok data „W tym stanie od”: kiedy paczka weszła w obecny stan (kilka zdarzeń z tym samym stanem nie przesuwa tej daty). Przy „Stan nieznany” karta mówi, że przewoźnik podał stan, którego Kompletor nie rozpoznaje, i że paczkę sprawdzisz u przewoźnika.
- **Historia paczki** (rozwijana): każda zmiana stanu z datą od najnowszej, w nawiasie kod albo opis zdarzenia u przewoźnika, do porównania z jego panelem. Karta pokazuje 30 ostatnich zdarzeń, pełną historię ma strona przewoźnika.
- Stan i historia pojawiają się, gdy firma włączy „Śledź paczki aż do doręczenia” (Ustawienia → Wysyłka i druk → Przewoźnicy → „Automatyczne statusy wysyłki”) i moduł, który nadał paczkę, jest zaznaczony w „Których przewoźników pytać o paczki” ([Pakowanie](pakowanie.md)). Bez tego blok pokazuje numer, link i stan „Utworzona u przewoźnika” ze zdaniem, że drogę paczki sprawdzisz u przewoźnika. Gdy przełącznik jest włączony, ale Kompletor nie pyta o paczki danego modułu (nie jest zaznaczony albo, jak Base Courier, nie umie podać stanu), karta mówi wprost, że Kompletor nie sprawdza drogi paczek tego przewoźnika i stan się tu nie zmieni. To nie jest błąd.
- Gdy śledzenie paczki wyłączono, a zapisany stan nie jest końcowy (np. „W drodze”), karta dopisuje, że Kompletor nie odświeża już stanu tej paczki.
- Blok tylko czyta zapis w Kompletorze, nie pyta przewoźnika przy otwarciu karty. Stan odświeża sprawdzanie przesyłek w tle.
- **Link śledzenia w sklepie (domyślnie wyłączone):** przełącznik „Wysyłaj do sklepu link do śledzenia paczki” w Ustawienia → Wysyłka i druk → Przewoźnicy → „Automatyczne statusy wysyłki”. Włączony: zapis numeru nadania do sklepu niesie też ten sam link co karta (WooCommerce: w notatce zamówienia „Numer nadania: … (przewoźnik) <link>”, widocznej dla klienta, gdy konto sklepu ma włączone „Notatka z numerem widoczna dla klienta” (Woo wysyła mu wtedy e-mail); Empik: adres przewoźnika przy numerze, o ile przewoźnik nie ma kodu Empik w ustawieniach konta, bo wtedy Empik dostaje sam kod przewoźnika i numer; Allegro linku nie przyjmuje i dostaje sam numer). Dotyczy numerów zapisanych do sklepu po włączeniu i tylko paczek z linkiem (moduł samego przewoźnika); numer już wysłany nie jest wysyłany drugi raz. Wyłączony: sklep dostaje sam numer, jak dotąd. Sklep dostaje cokolwiek tylko przy koncie z włączonym zapisem do sklepu.
- **API i asystent:** to samo (przewoźnik, numer, stan, od kiedy, link) widać w polu `przesylki` odpowiedzi `GET /api/v1/zamowienia` i w narzędziach MCP (opis pól: dokumentacja API, `docs/api.md`).

## Dodatkowa przesyłka (dosyłka, paczka zastępcza, druga paczka)

Karta zamówienia → sekcja „Przesyłka” → blok „Przesyłki” → przycisk „Dodaj przesyłkę” pod opisem przesyłek. Przycisk widzi osoba z uprawnieniem do stanowiska pakowania (to samo co „Utwórz przesyłkę”), gdy zamówienie ma utworzoną główną przesyłkę.

Funkcja jest domyślnie wyłączona. Włącza ją osoba z dostępem do ustawień firmy: Ustawienia → Wysyłka i druk → Przewoźnicy → karta „Automatyczne statusy wysyłki” → przełącznik „Pozwalaj dodać kolejną przesyłkę do zamówienia” → „Zapisz”. Wyłączona = przycisku na karcie nie ma, a próba dodania (np. ze starej, otwartej karty) kończy się odmową bez wywołania przewoźnika. Już dodane przesyłki zostają na karcie i na liście „Przesyłki” także po wyłączeniu. Wyjątek: gdy dodatkowa przesyłka jeszcze powstaje albo nie wiadomo, czy powstała, przycisk „Dodaj przesyłkę” zostaje na karcie także po wyłączeniu, a okno pokazuje tylko „Sprawdź u przewoźnika” i „Rozstrzygnij ręcznie” dla tej przesyłki (nowej nie doda). Po wyjaśnieniu przycisk znika.

1. Kliknij „Dodaj przesyłkę”. Okno ma tytuł „Dodatkowa przesyłka nr 1” (kolejne: nr 2, nr 3).
2. Wybierz rodzaj: „Dosyłka (reklamacja, brakujący towar)”, „Paczka zastępcza (zgubiona albo uszkodzona)” albo „Druga paczka (towar nie zmieścił się w jednej)”.
3. Wybierz moduł przewoźnika (domyślnie ten sam co w zamówieniu; na liście są tylko moduły tego samego przewoźnika z włączonym nadawaniem, np. drugie konto) i gabaryt.
4. Wpisz powód (co najmniej 5 znaków, np. „reklamacja: brak jednego produktu”) i, jeśli znasz, koszt etykiety netto w złotych.
5. Zaznacz „Potwierdzam: ta przesyłka ma powstać” i kliknij „Utwórz przesyłkę”.

Kiedy wolno: zamówienie spakowane, do wysłania, wysłane, odebrane albo w reklamacji, z główną przesyłką utworzoną u przewoźnika, na koncie w trybie „praca”. Przy innym statusie okno mówi, czego brakuje.

Co się dzieje: przesyłka powstaje u przewoźnika i pojawia się w bloku „Przesyłki” pod główną, z tytułem np. „Dosyłka nr 1 (dodatkowa przesyłka)”, powodem i kosztem. Etykietę wydrukujesz od razu z tej samej karty: gdy przewoźnik dał ją od razu, pod komunikatem z numerem są przyciski „Drukuj etykietę” (na stanowisko druku wybrane na tym urządzeniu) i „Pobierz etykietę” (plik), a te same przyciski stoją przy dodatkowej przesyłce w bloku „Przesyłki”. Gdy etykiety jeszcze nie ma, komunikat odsyła do bloku „Przesyłki”, gdzie przy tej przesyłce jest „Pobierz etykietę od przewoźnika”. Drukują etykietę tej dodatkowej przesyłki, nie głównej, a zlecenie druku ma opis „Etykieta dodatkowej przesyłki: Dosyłka nr 1, DPD <numer>”, żeby na stanowisku nie pomylić jej z główną. Status zamówienia (np. Wysłane, Odebrane) nie blokuje druku. To samo zrobisz z listy „Przesyłki” (wiersz ma dopisek „· Dosyłka nr 1” przy numerze zamówienia). Historia zamówienia dostaje wpis „Dodatkowa przesyłka utworzona”.

Czego dodatkowa przesyłka NIE robi:

- nie zmienia statusu zamówienia i nie wraca go do pakowania ani do „Do wysłania”; jej odbiór przez kuriera nie daje „Wysłane”;
- nie tworzy faktury, korekty, rozchodu ani rezerwacji i nie zmienia stanu magazynu (towar do dosyłki wydajesz poza Kompletorem albo dokumentem ręcznym);
- nic nie idzie do sklepu ani kanału: numer nadania zamówienia (karta, API, sklep) zostaje numerem głównej przesyłki, także po anulowaniu dosyłki; klient nie dostaje maila, automatyczne akcje nie ruszają;
- nie pobiera pieniędzy (zawsze bez pobrania);
- do punktu DPD Pickup i salonu Empik idzie jako osobna przesyłka jednopaczkowa do tego samego punktu (jak każda pojedyncza paczka), więc ograniczenie „DPD Pickup przyjmuje tylko przesyłkę jednopaczkową” jej nie blokuje; przy salonie Empik zostaje to samo ostrzeżenie do potwierdzenia co przy głównej;
- „Doręczona paczka = Odebrane” liczy się tylko od głównej przesyłki: doręczona dosyłka nie daje „Odebrane”, a niedoręczona nie wstrzymuje go. Zwrot albo problem z dosyłką daje alert jak przy głównej, bez zmiany statusu.

Zabezpieczenie przed dublem: każda dodatkowa przesyłka wymaga powodu i potwierdzenia, a okno pamięta swój numer. Drugie kliknięcie „Utwórz przesyłkę” w tym samym oknie nie tworzy drugiej etykiety, tylko pokazuje tę, która już powstała. Po błędzie przewoźnika okno wraca do tego samego numeru i ponawia tę samą przesyłkę (bez drugiej paczki). Gdy poprzednia dodatkowa przesyłka jeszcze powstaje albo nie wiadomo, czy powstała, okno nie pozwala dodać kolejnej i pokazuje jej referencję oraz „Sprawdź u przewoźnika”, a osobie z uprawnieniem do rozstrzygania przesyłek także „Rozstrzygnij ręcznie” (istnieje z numerem z panelu przewoźnika albo nie powstała). Przyciski nadania (sprawdzenie, rozstrzygnięcie) karta pokazuje tylko przy przesyłce głównej, więc niejasną dodatkową przesyłkę wyjaśnia się w tym oknie; alert na pulpicie odsyła właśnie tutaj. Po każdej odmowie okno czyta stan od nowa, a gdy nie uda się połączyć z Kompletorem, pokazuje komunikat zamiast cichego braku reakcji.

Koszt: Raporty → karta „Dodatkowe przesyłki” (ten sam zakres dni co raport sprzedaży, po dacie utworzenia przesyłki) pokazuje liczbę dosyłek, paczek zastępczych i drugich paczek, sumę wpisanego kosztu netto i ile z nich nie ma wpisanego kosztu. Kosztu głównych przesyłek Kompletor nie zna (przewoźnicy go nie podają).

API: w `przesylki[]` pole `rodzaj` (`GLOWNA`, `DOSYLKA`, `ZASTEPCZA`, `DODATKOWA`); powód i koszt nie wychodzą przez API.

Ograniczenia tego etapu: tylko ten sam przewoźnik co w zamówieniu (inny przewoźnik potrzebuje innego odbiorcy, np. adresu zamiast paczkomatu); bez dosyłanych pozycji (dosyłka nie ma własnej listy towarów ani rozchodu); waga liczona ze składu całego zamówienia; przycisku anulowania dosyłki na karcie jeszcze nie ma (lista „Przesyłki” → „Anuluj przesyłki” dla Wysyłam z Allegro i Base Courier, pozostałe w panelu przewoźnika).

Pobranie i zmiany zamówienia: dodatkowa przesyłka jest zawsze bez pobrania, więc nie liczy się jako etykieta paczki. Lista zamówień pokazuje stan i numer głównej przesyłki; kwota pobrania paczek zamówienia podzielonego, zmiana pozycji i podział zamówienia za pobraniem patrzą tylko na główne przesyłki paczek (sama dosyłka, np. po anulowaniu głównej, ich nie blokuje).

## Dosyłka przedsprzedaży

To coś innego niż dodatkowa przesyłka opisana wyżej. Gdy firma ma tryb „Wyślij od razu to, co jest” ([Rezerwacje, „Zamówienie z przedsprzedażą”](rezerwacje.md#zamówienie-z-przedsprzedażą)), Kompletor sam wydziela pozycje czekające na towar z przedsprzedaży do osobnej paczki z numerem zamówienia z dopiskiem „#dosle-2”. Ta paczka ma własne pozycje, własną fakturę i własną etykietę, a do pakowania idzie sama, gdy towar wejdzie na stan.

Co dostaje sklep:

- status w sklepie ma tylko zamówienie główne;
- Allegro dostaje numer nadania dosyłki jako kolejny numer przesyłki tego zamówienia;
- WooCommerce dostaje notatkę do zamówienia „Druga paczka (dosyłka) w drodze: przewoźnik numer”; pole z numerem pierwszej paczki zostaje bez zmian;
- Empik przyjmuje jeden numer na zamówienie, więc numeru dosyłki nie dostaje (zamówienia z Empiku i tak nie dzielą się same).

Klient dostaje numer przesyłki dosyłki w mailu z fakturą, jeśli firma wystawia faktury w Kompletorze. Osobnego maila o drugiej paczce jeszcze nie ma ([Co jeszcze nie działa](co-jeszcze-nie-dziala.md)).

### Powrót do starszej wersji

Wersje Kompletora sprzed dodatkowej przesyłki biorą każdą aktywną przesyłkę zamówienia za główną (numer do sklepu, „Wysłane”, „Odebrane”, karta, etykieta). Przed cofnięciem wersji sprawdź w bazie:

```sql
SELECT count(*) FROM "Shipment" WHERE "extraNo" > 0;
```

Wynik 0: cofnięcie jest bezpieczne. Wynik większy od 0: nie cofaj poniżej wersji z dodatkową przesyłką, tylko napraw błąd do przodu (nowa wersja z poprawką). Do tego czasu możesz wyłączyć przełącznik „Pozwalaj dodać kolejną przesyłkę do zamówienia”, żeby nie przybywało nowych.

## Lista przesyłek

Menu → „Przesyłki” (pod „Pakowanie”). BaseLinker ma osobną stronę dla każdego kuriera, w Kompletorze jest jedna lista.

- **Kolumny:** data utworzenia, przewoźnik i konto przewoźnika (np. „DPD Polska: Salony Empik” przy drugim koncie), zamówienie (kliknięcie otwiera kartę), numer nadania (przy utworzonej przesyłce InPost, DPD i Wysyłam z Allegro to link do strony śledzenia przewoźnika w nowej karcie; ten sam link jest przy numerze na liście zamówień i na karcie zamówienia w sekcji „Przesyłka”), stan przesyłki i akcje w wierszu. Stan to „Utworzona”, „Powstaje u przewoźnika”, „Do sprawdzenia u przewoźnika”, „Nie powstała” albo „Anulowana”; pod nim ostatni status u przewoźnika, gdy przewoźnik go podaje (InPost, Base Courier, DPD i Wysyłam z Allegro, sprawdzany co 15 minut, [Pakowanie](pakowanie.md)). Paczki DPD przy firmie z kontem DPD mają status prosto z DPD (opis zdarzenia, np. „Przesyłka odebrana przez Kuriera”), także te nadane przez Base Courier ([DPD](integracje/dpd.md), „Śledzenie paczek”). Gdy firma śledzi paczki do doręczenia (przełącznik „Śledź paczki aż do doręczenia”, domyślnie wyłączony), przy utworzonej przesyłce zamiast „Utworzona” stoi stan drogi paczki z datą, od kiedy paczka jest w tym stanie (np. „W drodze”, „Doręczona”).
- **Szukanie i filtry:** pole „Szukaj po numerze nadania” (cały numer albo fragment), a pod przyciskiem „Filtry”: przewoźnik, konto przewoźnika, stan, droga paczki (stan u przewoźnika albo „Bez odczytu drogi paczki”, czyli utworzone przesyłki bez odczytu), numer zamówienia, data utworzenia od–do. Sortowanie po kliknięciu nagłówka (data, przewoźnik, numer nadania, stan), strony po 25, 50, 100 albo 250 przesyłek.
- **W wierszu:** „Etykieta” otwiera zapisaną etykietę (PDF; etykieta ZPL pobiera się jako plik dla drukarki termicznej), „Drukuj” wysyła ją na stanowisko druku. Przycisk jest szary z powodem, gdy przesyłka nie ma etykiety, nie jest utworzona albo konto przewoźnika ma wyłączone nadawanie.
- **Na zaznaczonych** (pole wyboru przy wierszach; „Zaznacz wszystkie pasujące” przenosi druk i anulowanie na wszystkie strony, najwyżej 500 przesyłek):
  - „Pobierz etykiety”: jeden plik PDF z etykietami w kolejności listy (najwyżej 200). Przesyłki bez etykiety, anulowane, z etykietą ZPL albo na koncie z wyłączonym nadawaniem są na ostatniej stronie pliku „Pominięte przesyłki” z powodem.
  - „Drukuj etykiety”: każda etykieta to osobne zlecenie na wybranym stanowisku druku, w kolejności listy. Od 10 przesyłek druk idzie w tle: nad listą jest pasek postępu, a po końcu raport „wydrukowano N, pominięto M” z powodem przy każdej pominiętej. Ponowienie tej samej akcji (np. po awarii serwera) nie drukuje drugi raz, nowe kliknięcie „Drukuj etykiety” drukuje ponownie.
  - „Pobierz protokół”: protokół odbioru dla kuriera (opis niżej).
  - „Anuluj przesyłki”: po potwierdzeniu Kompletor anuluje każdą przesyłkę u przewoźnika, który to umie (Wysyłam z Allegro, Base Courier). Pozostałe są pominięte z powodem. Od 10 przesyłek w tle, jak druk.
- Druk i anulowanie działają tylko na kontach przewoźników z włączonym nadawaniem (Ustawienia → Wysyłka i druk → Przewoźnicy → „Konta przewoźników”). Przy wyłączonym koncie przycisk jest widoczny, ale nieaktywny, z powodem.

## Protokół odbioru

„Pobierz protokół” na liście przesyłek daje dokument, który kurier podpisuje przy odbiorze paczek:

- Dla wszystkich przewoźników (DPD, InPost, Base Courier, Wysyłam z Allegro, kilku przewoźników naraz, firma bez integracji przewoźnika) Kompletor drukuje własną „Listę przekazanych paczek” (A4): zamówienie, przewoźnik, liczba paczek, numery nadania, podsumowanie na przewoźnika i pola „Data i godzina odbioru”, „Wydał (magazyn)”, „Podpis kuriera”.
- Do protokołu idą tylko przesyłki utworzone u przewoźnika. Anulowane i nieutworzone są pominięte.
- Pobranie listy niczego nie wysyła do przewoźnika: nie tworzy przesyłek, nie zamawia kuriera i nie zamyka dnia nadania. Można ją pobrać dowolnie wiele razy.
- Protokołu z systemu przewoźnika (DPD, Wysyłam z Allegro) jeszcze nie ma. Wejdzie w kolejnej wersji, z oknem potwierdzenia i zapisem pliku, po sprawdzeniu na kontach testowych przewoźników.

## Wyszukiwarka punktów odbioru

Karta zamówienia → „Przesyłka” → „Popraw adres albo punkt odbioru przed nadaniem” → „Znajdź paczkomat InPost”. Wpisz kod paczkomatu (np. POZ08M), kod pocztowy albo miasto i kliknij „Szukaj” (albo Enter). Lista pokazuje do 20 punktów z adresem, opisem miejsca, informacją „nie działa” i „bez pobrania”. „Wybierz” wpisuje kod do pola „Punkt odbioru”; zmiana zapisuje się dopiero po „Zapisz poprawkę”. Historia zamówienia dostaje wpis „Punkt odbioru zmieniony przed nadaniem” (kto i kiedy, bez kodów punktu: te zostają w zaszyfrowanych danych klienta).

Wyszukiwarka czyta publiczną listę punktów InPost (ta sama, z której korzysta mapa „Znajdź paczkomat”), bez kluczy firmy. Nic nie tworzy i nic nie kosztuje. Gdy InPost nie odpowiada, wpisz kod punktu ręcznie. Punkty DPD Pickup i salony Empik wpisuje się ręcznie (wyszukiwarka tylko InPost).

## Czego to nie robi

- Asystent AI nie zapisuje adresu sam: podział zatwierdza człowiek. Automatyczne użycie przy wysokiej pewności (bez kliknięcia) nie jest włączone.
- Nie anuluje przesyłek InPost i DPD bezpośrednio u przewoźnika (anuluje Wysyłam z Allegro i Base Courier). Kuriera zamawia Base Courier, razem z każdą przesyłką, gdy konto ma włączone „Zamawiaj podjazd kuriera” ([Base Courier](integracje/basecourier.md), „Podjazd kuriera”), i DPD bezpośrednio przyciskiem „Zamów kuriera DPD” przy pasku kuriera w kolejce pakowania, gdy konto ma włączone „Zamawianie kuriera z Kompletora” ([Pakowanie](pakowanie.md), „Zamów kuriera”; [DPD](integracje/dpd.md), „Zamawianie kuriera”); u pozostałych przewoźników kuriera zamawia się w ich panelu. Zamówionego kuriera DPD odwołuje się w panelu DPD. Protokołu z systemu przewoźnika jeszcze nie ma: „Pobierz protokół” daje dla każdego przewoźnika własną listę przekazanych paczek (protokół od DPD i Wysyłam z Allegro: w kolejnej wersji). „Rozstrzygnij ręcznie → nie powstała” zmienia tylko zapis w Kompletorze, u przewoźnika nic nie anuluje.
- Base Courier i Wysyłam z Allegro tworzą przesyłki tylko z modułem „z tworzeniem przesyłek” / „nadawanie” (`basecourier.zapis.v1`, `allegro.wysylam.zapis.v1`); moduły „podgląd” tylko liczą. Wysyłam z Allegro tworzy przesyłki tylko z modułem „nadawanie” (`allegro.wysylam.zapis.v1`) i dla zamówień z Allegro ([Allegro](integracje/allegro.md)).
- Anulowanie przesyłki nie zmienia statusu zamówienia. Zamówienie traci numer nadania (stary zostaje w historii), numer jeszcze niewysłany do sklepu jest wstrzymany, a numer, który już poszedł do sklepu, zastąpi numer nowej przesyłki. Anulowanie działa tylko na koncie w trybie „praca”.
- „Sprawdź u przewoźnika” przy przesyłce, która utknęła w tworzeniu (np. serwer padł w połowie kliknięcia), pojawia się po czasie zależnym od przewoźnika: InPost, DPD i Base Courier po 4 minutach, Wysyłam z Allegro po ok. 13,5 minuty (najdłuższy możliwy czas jego żywego wywołania i minuta zapasu), GLS po ok. 25 minutach, Poczta Polska po ok. 27 minutach. Dotyczy to też nadania w tle, które nie ruszyło albo przerwało się (nadanie w tle nie ponawia się samo, żeby nie wysłać przesyłki drugi raz). Wcześniej przycisk mógłby ścigać się z kliknięciem, które jeszcze trwa. Przy zwykłym braku odpowiedzi przewoźnika przesyłka od razu ma stan „Do sprawdzenia u przewoźnika” z tym przyciskiem.
- Samo utworzenie przesyłki nie ustawia „Wysłane”. Robi to przycisk „Przyjechał kurier” w kolejce pakowania (wszystkie spakowane z numerem nadania tego przewoźnika naraz), „Wysłane” na karcie albo, dla InPost, sprawdzenie u przewoźnika co 15 minut, gdy paczka pojechała bez kliknięcia ([Pakowanie](pakowanie.md)). Przesyłka do rozstrzygnięcia ręcznie albo bez numeru nadania zostaje w „Do wysłania”.

## Przewoźnicy

| Przewoźnik | Tworzenie przesyłki | Odszukanie po referencji |
|---|---|---|
| InPost ShipX (moduł „z tworzeniem przesyłek”) | tak, za wyłącznikiem | tak; pusta odpowiedź nie wyklucza przesyłki, wtedy rozstrzyga człowiek |
| DPD Polska bezpośrednio (moduł „zapis za wyłącznikiem”) | tak, za wyłącznikiem | tylko potwierdza przesyłkę (i tylko przy statusie paczki „OK”); brak potwierdzenia rozstrzyga człowiek („Rozstrzygnij ręcznie”) |
| Wysyłam z Allegro (moduł „nadawanie, etykieta i anulowanie”) | tak, za wyłącznikiem; anulowanie z karty | tak; Kompletor czyta wszystkie pięć prób przesyłki, a brak udanej i trwającej jest dowodem, że przesyłki nie ma |
| Base Courier (moduł „z tworzeniem przesyłek”) | tak, za wyłącznikiem; anulowanie z karty | nie (API go nie ma): referencja w polu „Zawartość przesyłki”, zgubioną odpowiedź rozstrzyga człowiek, a Kompletor sprawdza wpisany numer w Base Courier |
| Base Courier, Wysyłam z Allegro (moduł „podgląd”) | nie (podgląd) | nie |

Drugie konto DPD (np. osobna umowa na dostawy do salonów Empik) to osobna reguła przewoźnika z ustawieniem `sekretyKonta` (np. `EMPIK`): wtedy system bierze klucze `DPD_LOGIN_EMPIK` i `DPD_PASSWORD_EMPIK` zamiast `DPD_LOGIN` i `DPD_PASSWORD`. W instalacji na własnym serwerze to samo daje `envPrefix` reguły (np. `DPD_EMPIK`).
