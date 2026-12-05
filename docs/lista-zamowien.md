# Lista zamówień: statusy, filtry i praca na wielu zamówieniach

Lista zamówień działa jak w BaseLinkerze: statusy z licznikami są w menu po lewej, pod pozycją „Zamówienia”, tabela
zajmuje całą szerokość ekranu, nad nią alerty, jedno pole szukania, jeden rząd filtrów i pasek akcji, który pojawia się po zaznaczeniu. Jeden klik w status, a potem w przewoźnika pod nim, daje
gotową kolejkę jednego kuriera, np. „Do realizacji → DPD”. Zaznaczone zamówienia zmieniasz naraz: status, przesyłki,
etykiety, karty, lista wysyłkowa, plik CSV albo Excel (XLSX). Układ jest taki sam jak w BaseLinkerze, więc biuro po przeprowadzce pracuje
jak dotąd.

## Gdzie to jest

Menu po lewej → grupa „Realizacja” → **Zamówienia**. Adres: `/zamowienia`. Listę widzi każdy, kto ma podgląd
panelu. Przyciski akcji zależą od
uprawnień osoby (Ustawienia → Zespół i dostęp → Użytkownicy i uprawnienia): zmiana statusu wymaga uprawnienia „Zmiana statusu na dowolny dozwolony”,
przesyłki, etykiety i karty dostępu do stanowiska pakowania. Szukanie po kliencie (e-mail, telefon, NIP, nazwisko)
działa dla osoby z pełnym podglądem danych klientów.

## Statusy w menu „Zamówienia”

Gdy jesteś na liście albo na karcie zamówienia, pozycja „Zamówienia” w menu po lewej rozwija się na statusy. Z innego
ekranu rozwiniesz je strzałką obok „Zamówienia”. Każdy status ma kolorową kropkę (kolor etapu: niebieski nowe,
bursztynowy w realizacji, zielony gotowe do wysyłki, ciemnozielony wysłane, fioletowy problemowe, szary anulowane)
i licznik. Pod wybranym statusem z kolejką magazynu widać przewoźników z liczbą zamówień.

| Pozycja | Co pokazuje |
|---|---|
| Wszystkie | wszystkie zamówienia firmy; ten widok otwiera się po kliknięciu „Zamówienia” |
| Wymaga działania | zamówienia, przy których ktoś musi coś zrobić: do wyjaśnienia, braki towaru, faktura, która się nie wystawiła, i nieopłacone wymagające decyzji (opis niżej, „Nieopłacone”); licznik w kolorze ostrzeżenia, gdy jest ich więcej niż zero |
| Czeka na towar | zamówienia z produktem sprzedanym w przedsprzedaży, który jeszcze nie przyszedł; pozycja pokazuje się tylko wtedy, gdy coś czeka. Przy takiej pozycji na liście stoi plakietka „Przedsprzedaż” (opis w [Produktach, „Przedsprzedaż”](produkty.md#przedsprzedaż)). Braki z przedsprzedaży nie liczą się do „Wymaga działania” ani do licznika „Braki towaru”; dosyłka wydzielona z przedsprzedaży ma numer z dopiskiem „#dosle-2” ([Rezerwacje, „Zamówienie z przedsprzedażą”](rezerwacje.md#zamówienie-z-przedsprzedażą)) |
| Po terminie | zamówienia, których planowany dzień wysyłki minął, a paczka jeszcze nie pojechała (opis niżej, „Termin wysyłki”); licznik czerwony, gdy jest ich więcej niż zero. Pozycja jest tylko u firmy z ustawionymi odbiorami przewoźników |
| Nowe | czekają na płatność albo przyjęcie |
| Do realizacji | opłacone, do zebrania z półek; pod spodem liczba per przewoźnik |
| Zbierane i zebrane | w trakcie zbierania i zebrane; per przewoźnik |
| Spakowane | spakowane, przed wydaniem kurierowi; per przewoźnik |
| Do wysłania | czekają na kuriera albo na odbiór osobisty; per przewoźnik |
| Wysłane | wysłane i odebrane |
| Problemowe | do wyjaśnienia i reklamacje |
| Anulowane | jak w nazwie |

**Firma z własnymi statusami** (Ustawienia → Sprzedaż i kanały → Statusy zamówień, opis w [Statusach zamówień](statusy.md)) widzi w menu
„Zamówienia” swoje grupy i statusy z kolorami i licznikami, jak w BaseLinkerze: np. grupa „Do realizacji” z „Do
realizacji Paczkomaty”, „Do realizacji DPD”. Pod grupą menu skraca nazwę statusu o nazwę grupy („Paczkomaty”, „DPD”);
pełna nazwa jest w podpowiedzi po najechaniu, w kolumnie „Status” i w tytule nad tabelą. Kropka ma kolor statusu
z ustawień, status bez zamówień jest wyszarzony (nie znika, żeby lista była taka sama jak w ustawieniach). Klik w nazwę
grupy pokazuje wszystkie jej zamówienia, klik w status jedną kolejkę; pod wybranym statusem z kolejki magazynu, który
obejmuje kilku przewoźników, widać przewoźników z liczbą zamówień (jeden przewoźnik z tą samą liczbą co status się nie
powtarza). Grupy są zwinięte do jednej linii z sumą: rozwija się grupa, w której jest wybrany status, a resztę
rozwiniesz strzałką obok grupy. Przeglądarka pamięta grupy rozwinięte strzałką, poza grupami oznaczonymi jako
„zawsze zwinięta” w ustawieniach: te przy każdym wejściu startują zwinięte. „Wszystkie” i „Wymaga działania” zostają na
górze. Zamówienia, do których nie pasuje żaden status firmy,
stoją pod nagłówkiem „Bez statusu firmy” pod nazwą etapu. Na dole listy statusów osoba z dostępem do ustawień ma link
„Ustaw statusy”. Ta sama nazwa i kolor są w kolumnie „Status” i na karcie zamówienia. Tabela wyżej opisuje menu firmy
bez własnych statusów.

Liczniki pokazują stan całej firmy, niezależnie od filtrów listy. Klik w status zachowuje wpisaną wyszukiwarkę
i filtry. Na telefonie statusy są w tym samym menu: przycisk „Menu” w górnym pasku, potem „Zamówienia” (na liście są
już rozwinięte, z innego ekranu strzałka obok). Tytuł nad tabelą mówi, który status oglądasz, np. „Do realizacji: 12”.

Nazwy, kolory i grupy statusów zmieniasz w Ustawienia → Sprzedaż i kanały → Statusy zamówień, nie w menu.

## Nieopłacone

Nieopłacone zamówienie w terminie płatności prowadzi Kompletor sam: po terminie zwalnia towar i anuluje zamówienie
u siebie ([Rezerwacje](rezerwacje.md), „Płatność”); anulowanie w sklepie albo kanale zależy od trybu konta. Przypomnienie
do klienta wychodzi tylko wtedy, gdy firma ma włączoną regułę przypomnień, a konto nie jest w trybie „Tylko podgląd”.
Takie zamówienie nie trafia do „Wymaga działania”, bo do terminu płatności zwykle nie ma przy nim nic do zrobienia.
Wyjątek: **przelew tradycyjny**. Wpłatę z wyciągu zapisuje człowiek na karcie zamówienia; bez zapisu zamówienie opłacone
przelewem zostanie po terminie anulowane, a towar wróci do sprzedaży. Zamówień czekających na przelew szukaj w widoku
„Nieopłacone z rezerwacją”. Wszystkie nieopłacone „Nowe” z terminem
w kolumnie „Status” („zwolni towar …”, „czeka na płatność do …”) są w widoku „Nieopłacone z rezerwacją”: kafel na Pulpicie
albo link nad listą „Wymaga działania” (adres `/zamowienia?widok=nieoplacone`). W menu są też w statusie „Nowe” (u firmy z własnymi statusami w statusie etapu „Nowe”, np. „Nowe zamówienia”), razem z innymi nowymi.

Do „Wymaga działania” nieopłacone trafia tylko z powodem w kolumnie „Status” (czerwonym):

| Powód | Dlaczego człowiek | Co zrobić |
|---|---|---|
| niedopłata | klient zapłacił część; Kompletor nie anuluje zamówienia z wpłatą, po terminie przenosi je do „Do wyjaśnienia” | poproś o dopłatę albo na karcie zamówienia „Oznacz jako opłacone”; gdy klient rezygnuje, anuluj i zapisz „Zwrot wpłaty” |
| termin płatności minął, a zamówienie nie anulowało się samo | anulowanie po terminie zatrzymała faktura w drodze albo błąd (Kompletor sprawdza terminy co 5 minut, więc zamówienie trafia tu godzinę po terminie) | sprawdź wpłatę i historię zamówienia na karcie |
| nieopłacone bez terminu płatności | bez terminu Kompletor nigdy go nie anuluje | sprawdź wpłatę albo anuluj zamówienie w sklepie |

## Termin wysyłki i „Po terminie”

Pod numerem zamówienia stoi termin wysyłki: „wysyłka: dziś” (bursztynem), „wysyłka: jutro”, „wysyłka: czw. 12.11”
albo „po terminie (od 06.11)” (czerwienią). Termin liczy się z odbiorów przewoźnika w Ustawienia → Wysyłka i druk → Przewoźnicy
(dni odbioru i godzina „wyślemy dziś do”): zamówienie złożone przed tą godziną w dniu odbioru jedzie tego dnia, złożone
później, w weekend albo w święto jedzie najbliższym kolejnym odbiorem. Gdy kurier już dziś przyjechał (przycisk
„Przyjechał” na ekranie pakowania), niewysłane dzisiejsze zamówienia są po terminie.

Termin mają tylko zamówienia przed wysyłką (od „Nowe” do „Do wysłania”), opłacone albo za pobraniem. Nieopłacone mają
w kolumnie „Status” termin zwolnienia towaru („zwolni towar …”). Przewoźnik bez ustawionych odbiorów i „bez wysyłki”
nie mają terminu: Kompletor nie zgaduje dat.

Konto w trybie „Tylko podgląd”: paczki pakuje i wysyła dotychczasowy system (BaseLinker albo sklep), a status
w Kompletorze zostaje na „Do realizacji”. Termin takiego zamówienia liczy się więc tylko wtedy, gdy w BaseLinkerze
nadal czeka na wysyłkę (status BL przed „Wysłane”, z ostatniego odczytu BL). Zamówienie, które BL już wysłał, i
zamówienie bez numeru z BaseLinkera nie mają terminu i nie wchodzą do „Po terminie”. Widok „Po terminie” mówi to
jednym zdaniem nad listą; firma bez BaseLinkera widzi zdanie bez niego („wysyłkę robi sklep, więc terminu nie liczymy”).

## Alerty nad listą

Nad listą stoją najwyżej trzy paski z tym, co wymaga uwagi, każdy z przyciskiem do rozwiązania i „Ignoruj”:

| Alert | Przycisk |
|---|---|
| N zamówień czeka na wysyłkę po terminie | „Pokaż” → lista „Po terminie” |
| N przesyłek jest w drodze dłużej niż 5 dni i nie ma odbioru (zamówienie „Wysłane”, przesyłka utworzona ponad 5 dni temu) | „Pokaż” → lista tych zamówień |
| N braków towaru czeka na decyzję | „Braki towaru” |
| N produktów sprzedanych ponad stan magazynu | „Sprawdź stany” → Braki towaru, zakładka stanów |

„Ignoruj” chowa alert tylko Tobie, w tej firmie, do czasu, aż zmieni się liczba: gdy dojdzie kolejne zamówienie po
terminie, alert wróci. Wybór zapisuje się na Twoim koncie (działa na każdym komputerze).

**Niedopłata po terminie.** Zamówienie, za które klient zapłacił część kwoty (albo z wpłatą zapisaną na karcie),
po terminie płatności nie jest anulowane, tylko trafia do „Do wyjaśnienia” (więc też do „Wymaga działania”) z powodem
„niedopłata po terminie: klient wpłacił X z Y (dopłata albo anulowanie i zwrot wpłaty)”. Pełna wpłata w sklepie albo
„Oznacz jako opłacone” na karcie (sekcja „Płatność”) zdejmuje ten powód i zamówienie idzie do realizacji. Gdy klient
rezygnuje: „Więcej” → „Zmień status…” → „Anulowane”, a po przelewie w banku „Zwrot wpłaty” w sekcji „Płatność”.
„Wyjaśnione” bez dopłaty daje nowy termin płatności. Szczegóły: [Rezerwacje i płatność](rezerwacje.md).

## Szukanie i filtry

- **Jedno pole szukania**: wpisz numer zamówienia (także fragment numeru Allegro), numer przesyłki (od 4 znaków), SKU,
  nazwę albo EAN produktu, a także klienta: fragment imienia, nazwiska albo nazwy firmy, pełny e-mail, telefon,
  NIP (z „PL”, kreskami albo bez) albo login lub numer konta kupującego Allegro. Rodzaj frazy
  rozpoznaje serwer i szuka naraz w zamówieniach i w klientach; wynik to suma, a nad tabelą widać, ile zamówień
  przyszło z klientów. Szukanie rusza po Enter albo „Szukaj”, „Wyczyść szukanie” wraca do listy bez frazy (filtry
  zostają).
- **Imię, nazwisko albo firma klienta** (od 3 liter): wpisz kawałek, jak w BaseLinkerze, bez zaznaczania czegokolwiek.
  Pasuje też środek słowa („walsk” znajdzie Kowalską), wielkość liter i polskie znaki nie mają znaczenia, a kilka słów
  może stać w dowolnej kolejności („nowak anna”), byle każde było w danych tego samego klienta. Szukamy w imieniu
  i nazwisku nabywcy i odbiorcy oraz w nazwie firmy (nabywca, dostawa, dane do faktury), we wszystkich zamówieniach.
- **Login albo numer konta kupującego Allegro**: wpisz cały login (np. z panelu Allegro albo z karty zamówienia,
  „Login w kanale”) albo numer konta. Wielkość liter i spacje nie mają znaczenia, fragment loginu nie wystarcza.
  Lista pokazuje wszystkie zamówienia tego kupującego. Na karcie zamówienia przy loginie jest link „Pokaż zamówienia
  tego klienta”: otwiera listę zawężoną wyłącznie do zamówień tego kupującego (bez zamówień, w których ten tekst
  występuje w numerze albo produkcie, i bez innych klientów o takim nazwisku); nad listą jest informacja o filtrze
  i link „Zdejmij filtr kupującego”. Wpisany ręcznie login w polu szukania łączy, jak każda fraza, wyniki po
  numerach, produktach i klientach. Numer konta mają zamówienia odczytane z Allegro po tej zmianie (starsze dostaną go po „Odśwież
  z kanału”); login mają także starsze, po uzupełnieniu przez administratora.
- 9 cyfr to najpierw numer zamówienia: gdy pasuje do numeru, lista pokazuje to zamówienie i nie szuka telefonu
  klienta. Telefon w innym zapisie („+48 511 222 333”, „511-222-333”) szuka klienta jak zwykle.
- Dane klientów są zaszyfrowane, więc fraza nie trafia do adresu strony jawnie: zapisuje się w zaszyfrowanym znaczniku
  ważnym 2 godziny tylko dla Ciebie (po tym czasie lista prosi o wpisanie frazy jeszcze raz). E-mail, telefon, NIP i login
  Allegro szukamy po skrótach, imię, nazwisko i firmę po jawnym polu wyszukiwania, w całej historii; z klientów najwyżej 500
  najnowszych zamówień (gdy jest więcej, nad tabelą stoi „tylko najnowsze”). Wyszukiwanie po klientach zostaje
  w dzienniku podglądów danych klientów (bez wpisanej frazy; po samej nazwie tylko wtedy, gdy coś znaleziono). Link z wyszukiwaniem działa tylko u osoby, która szukała: u kogoś innego
  (albo po odebraniu dostępu do danych klientów) lista pokazuje komunikat i prosi o wpisanie frazy jeszcze raz.
- Osoba bez dostępu do danych klientów szuka tylko w zamówieniach (numer, produkt, przesyłka); e-maila ani telefonu
  w zapisie telefonicznym („+48 …”, ze spacjami albo kreskami) w tym polu nie przyjmujemy, bo trafiłby do adresu
  strony. Same cyfry (numer zamówienia, EAN, numer przesyłki) działają.
- **Kwota** (np. z przelewu albo wyciągu): wpisz ją w pole szukania, z przecinkiem albo kropką, z „zł” albo bez
  („201,62”, „201.62”, „201,62 zł”, „1 201,62”). Kwota z groszami znajduje zamówienia o dokładnie tej kwocie, kwota
  bez groszy („201”) wszystkie od 201,00 do 201,99. To kwota z kolumny „Kwota” (do zapłaty, w walucie zamówienia).
  Liczba dalej szuka też w numerach i produktach, więc „201” pokaże również zamówienie z „201” w numerze.
- **Filtry** w jednym rzędzie pod polem szukania, działają od razu po zmianie: data złożenia od–do (czas polski, oba dni
  włącznie), wysyłka (przewoźnik), płatność i kanał. Pod „Więcej filtrów” są status, faktura („Klient chce fakturę”,
  „Chce fakturę, a nie wystawiona”, „Faktura wystawiona”, „Faktura się nie wystawiła”), „Kwota od – do” (kwota
  z kolumny „Kwota”, obie granice włącznie, „100” = 100,00; wpisana odwrotnie, np. od 300 do 100, działa jak od 100
  do 300; pole zatwierdza Enter albo przejście do następnego pola) i kraj dostawy; liczba w nawiasie
  mówi, ile z nich jest ustawionych. Na telefonie filtry są pod przyciskiem „Filtry (n)”, jeden pod drugim.
- Sortowanie: kliknij nagłówek „Numer”, „Kwota” albo „Data” (drugi klik odwraca kolejność). Liczba zamówień na stronie
  25, 50, 100 albo 250 pod tabelą. Sortowanie, strona i filtry są w adresie, więc odświeżenie i link dają ten sam widok.

## Czytnik kodów i wklejony numer

- **Czytnik kodów**: na liście zamówień zeskanuj kartę zamówienia albo etykietę przewoźnika (numer nadania), a otworzy się karta tego zamówienia. Nie trzeba klikać w pole: lista łapie skan sama, gdy kursor nie stoi w polu tekstowym i nie jest otwarte okienko. Skan do pola „Szukaj” też działa: Enter otwiera kartę, gdy kod pasuje do jednego zamówienia. Nieznany kod (także zamówienie innej firmy): komunikat „Nie znam kodu …” w rogu ekranu.
- **Po czym otwarto**: karta otwarta skanem, wklejeniem albo z pola „Szukaj” ma na górze krótką informację, np. „Otwarte po numerze 45210.” albo „Otwarte po numerze przesyłki …”. Sprawdź ją, zanim coś zmienisz na karcie (np. oznaczysz płatność z tytułu przelewu).
- **Etykiety przewoźników**: obsługiwane są trzy rodzaje kodu: (1) kod z samym numerem nadania (np. InPost, DPD, GLS), (2) kod, w którym numer nadania stoi w środku razem z dodatkami (np. kod pocztowy i usługa przed i za numerem), (3) kod QR z adresem śledzenia, w którym jest numer nadania. Ograniczenia: otwiera się tylko przesyłka utworzona w Kompletorze (etykieta zrobiona np. w BaseLinkerze, bez przesyłki w Kompletorze, się nie otworzy), a kod musi zawierać cały numer nadania zapisany przy przesyłce (kod krótszy niż ten numer albo z numerem pociętym na części nie trafi). Pierwszą etykietę każdego przewoźnika warto sprawdzić czytnikiem.
- **Wklejony numer** (Ctrl+V, gdy kursor nie stoi w polu, albo wklejenie w pole „Szukaj”): numer zamówienia z przedrostkiem sklepu albo bez („SD 48213”, „48213”), numer ze sklepu z maila do klienta, numer nadania, kod karty. Otoczka z maila i tytułu przelewu nie przeszkadza („#48213”, „Zamówienie nr 48213.”). Z dłuższego tekstu (cały tytuł przelewu) lista bierze tylko numer z opisem tuż przed nim: przedrostek sklepu („SD 48213”), „zamówienie”, „zam.”, „nr”, „numer” albo „#”, a także kod karty i numer nadania. Sama liczba w środku tekstu („Faktura 45210”) karty nie otwiera. Kartę otwiera tylko wtedy, gdy wklejony tekst wskazuje dokładnie jedno zamówienie. Kilka trafień (np. ten sam numer w dwóch sklepach, wtedy dopisz przedrostek) albo żadne: krótki tekst (do 40 znaków, jedna linia) filtruje listę jak po wpisaniu w „Szukaj”, a dłuższy daje komunikat „Nie znalazłem numeru zamówienia we wklejonym tekście” i nie trafia do wyszukiwarki.
- **Enter w „Szukaj”**: wpisany albo wklejony numer jednego zamówienia otwiera jego kartę. Sama liczba bez przedrostka sklepu otwiera kartę dopiero od 5 cyfr (krótsza, np. „1234”, filtruje listę: to może być końcówka numeru albo SKU). Chcesz zobaczyć listę zamiast karty: na karcie kliknij „Pokaż wyniki dla »…«” obok informacji, po czym otwarto; na tej liście kolejny Enter w „Szukaj” też filtruje.
- Wklejenie do innych pól (daty, notatki, okienka) niczego nie otwiera.
- Czytnik ma wysyłać Enter po kodzie (ustawienie fabryczne większości czytników). Zwykłe pisanie i skróty klawiszowe skanu nie uruchamiają: lista rozpoznaje czytnik po tempie wpisywania.

## Kolumny i gęstość

- „Kolumny” to ikona z kolumnami po prawej stronie ciemnego paska nad tabelą: włączasz i wyłączasz Produkty, Produkty
  (skrót), Wysyłkę, Stan, Datę i Kraj. Wybór zapisuje się na Twoim koncie i działa na każdym komputerze. Obok jest ikona
  pobierania „Eksport” (niżej). Na telefonie obie ikony stoją w tej samej linijce paska.
- **Produkty**: miniatura (główne zdjęcie produktu z karty produktu → Zdjęcia, bez zdjęcia inicjały nazwy) i pełna
  nazwa z ilością, do dwóch linii (całą nazwę widać po najechaniu). Widać dwie pozycje, „+N pozycji” rozwija resztę
  w miejscu. Pozycja, do której brakuje towaru, ma czerwoną odznakę „brak …”. W gęstości „Gęsto” miniatury są mniejsze.
  Gęstość (Gęsto / Wygodnie) przełączasz w menu konta (Twoje imię w prawym górnym rogu → „Widok”).
- **Produkty (skrót)**: dawny zwarty widok (miniatura i ilość w jednym rzędzie, nazwa po najechaniu), domyślnie
  wyłączony; włącz go w „Kolumny”, a „Produkty” wyłącz, jeśli wolisz krótszą listę.
- Numer zamówienia jest pokazany w całości, tak jak widzi go klient w kanale; „Kopiuj” obok kopiuje sam numer. Pod
  numerem kanał i termin wysyłki.
- Przy kwocie odznaka płatności.
- **Stan**: cztery ikony w stałej kolejności: płatność, przesyłka, dokument sprzedaży, zwrot. Zielona = zrobione
  (opłacone, przesyłka z etykietą albo wysłana, dokument wystawiony, zwrot rozliczony), szara = jeszcze nic albo nie
  dotyczy, czerwona = problem (niedopłata albo wysłane bez wpłaty, przesyłka się nie utworzyła, dokument się nie
  wystawił, klient chciał fakturę, a paczka pojechała bez niej, nieudana korekta zwrotu), bursztynowa = czeka na
  człowieka (klient chce fakturę, zwrot w toku), niebieska = w drodze (pobranie, etykieta, dokument albo korekta w
  przygotowaniu). Najedź na ikonę, żeby zobaczyć opis. Firma bez programu do faktur (Ustawienia → Dokumenty i faktury → Dokumenty sprzedaży:
  „bez programu”) ma ikonę dokumentu szarą z opisem „wystawiany poza Kompletorem”.

## Praca na wielu zamówieniach

Ciemny pasek akcji z licznikiem „Zaznaczone: N” pojawia się nad tabelą po zaznaczeniu pierwszego zamówienia. Bez
zaznaczenia w tym miejscu jest jedna linijka z podpowiedzią i ikonami eksportu i kolumn, tej samej wysokości co pasek,
więc tabela nie przesuwa się przy zaznaczaniu. Akcja, do której nie masz uprawnienia, jest na pasku wyszarzona
i po najechaniu mówi, jakiego uprawnienia brakuje. Zaznacz zamówienia (pole przy wierszu albo w nagłówku = cała strona). Gdy zaznaczona jest cała strona,
a pasujących zamówień jest więcej, przycisk „Zaznacz wszystkie pasujące: N” przenosi akcję na wszystkie strony (zmiana
statusu najwyżej 1 000 zamówień, przesyłki i etykiety najwyżej 200), także przy wyszukiwaniu: akcja i eksport liczą
te same zamówienia co ekran.

| Akcja | Co robi |
|---|---|
| Zmień status | nowy status z powodem; każde zamówienie przechodzi tylko wtedy, gdy ten status jest dla niego dozwolony (jak „Zmień status” na karcie), powód zostaje w historii każdego zamówienia; opcje „(z całą ścieżką)” (gdy firma na nie pozwala) przechodzą po kolei wszystkie kroki tak jak zwykła praca (spakowanie z fakturą i zdjęciem ze stanu), wymagają zaznaczenia „Rozumiem”, najwyżej 200 zamówień w zleceniu, od 10 w tle (szczegóły: karta zamówienia, „Zmiana statusu do przodu z całą ścieżką”) |
| Utwórz przesyłki | przesyłka u przewoźnika dla każdego zamówienia; rozmiar A/B/C dobiera gabaryt do przewoźnika (paczkomat, Allegro), przy DPD i kurierze InPost jest jeden gabaryt |
| Drukuj etykiety | etykiety zamówień z utworzoną przesyłką na wybranym stanowisku druku |
| Drukuj listę, lista wysyłkowa | jak w kolejce pakowania, najwyżej 200 zamówień |
| Karty zamówień | dla każdego zaznaczonego zamówienia, najwyżej 100 (szczegóły niżej: „Karty zamówień z listy”) |
| Eksport | jedna ikona pobierania po prawej stronie paska. Wybierasz, co wyeksportować: „Zaznaczone (N)” (najwyżej 250; bez zaznaczenia ta opcja jest wyłączona) albo „Cały widok z filtrami (N)”, czyli to, co widać na liście razem z filtrami i wyszukiwaniem (najwyżej 5 000), i format: „Pobierz CSV” (plik dla Excela, separator „;”) albo „Pobierz Excel (XLSX)” (kwota jest liczbą, data złożenia datą, polskie znaki bez ustawiania kodowania). Kolumny: numer, kanał, data, status, przewoźnik, płatność, kwota, faktura, numer nadania, kraj, pozycje; bez danych osobowych klientów. Raporty sprzedaży wg okresu, kanału i produktu: [Raporty](raporty.md) |

### Karty zamówień z listy

Gdzie: menu **Zamówienia** → zaznacz zamówienia (pole przy numerze) → pasek akcji → **Drukuj karty** (na stanowisku
druku) albo **Pobierz PDF: karty zamówień** / **Drukuj karty zamówień** (PDF w nowej karcie przeglądarki). Widzi to
osoba z uprawnieniem „Stanowisko pakowania” (domyślnie Magazyn i Właściciel). Ta sama zasada działa na karcie
zamówienia: **Wydruki → Drukuj kartę / Pobierz PDF karty**.

Gdy część zaznaczonych zamówień ma już wydrukowaną kartę, przed drukiem pojawia się pytanie: **Drukuj tylko nowe**
(stare karty zostają ważne), **Drukuj wszystkie** (stare karty przestają działać na stanowisku) albo **Anuluj**.
Na karcie zamówienia: potwierdzenie z datą i osobą ostatniego wydruku. Szczegóły: [Pakowanie](pakowanie.md#kolejka).

Każde zaznaczone zamówienie dostaje swoją stronę, w kolejności zaznaczenia, niezależnie od statusu i stanu towaru:

- **Karta do zbierania** (jak dotąd) dla zamówień, w których jest co zebrać: numer wydruku, kod do skanowania na
  stanowisku pakowania (w nagłówku numer z kanału, jak na liście, np. „EMP 40102452771670-A”; pod kodem kreskowym
  jego treść, która przy zamówieniu bez numeru liczbowego z kanału i bez numeru z BaseLinkera jest numerem karty
  nadanym przez Kompletor przy pierwszym wydruku, np. „EMP12/1”), a dla zamówienia „Do realizacji” wydruk zaczyna
  zbieranie. Karta ma wszystkie pozycje
  zamówienia: brakująca pozycja (albo jej brakująca część) stoi w tej samej tabeli, przy swojej lokalizacji, na szarym
  tle z czarnym oznaczeniem „BRAK NA STANIE, sprawdź na półce”, żeby magazyn mógł ją jeszcze poszukać albo potwierdzić
  brak. Suma „razem N szt.” liczy tylko towar do zebrania, a „z brakiem: N” mówi, ile wierszy ma brak. Ta sama lista
  braków jest też w polu „Uwagi dla magazynu” jako „BRAK, NIE PAKOWAĆ”.
- **Wydruk informacyjny** dla zamówień wysłanych, odebranych, anulowanych, z samymi produktami bez wysyłki (np.
  e-book) i z brakiem całego towaru. U góry ma szary pas „Wydruk
  informacyjny: <powód>”, pokazuje wszystkie pozycje zamówienia z lokalizacją i oznaczeniem „BRAK NA STANIE, sprawdź
  na półce” albo „BEZ STANU (bez wysyłki)”, nagłówek jak karta (numer, kanał, data, status, sposób wysyłki, odbiorca wg uprawnień). Nie ma kodu
  kreskowego ani numeru wydruku, więc stanowisko pakowania go nie przyjmie, i niczego nie zmienia w zamówieniu
  (status, flagi, historia zostają jak były). Służy jako dokument zamówienia: do teczki, reklamacji, rozmowy z klientem.

Zamówienie, w którym brakuje całego towaru, drukuje się tak samo z **Pakowanie → Drukuj karty**: dostaje wydruk
informacyjny „brakuje całego towaru” ze wszystkimi pozycjami i lokalizacjami (bez kodu, bo nie ma czego zbierać ani
pakować). Gdy towar się znajdzie, kliknij „Towar uzupełniony” w ramce „Brakuje towaru” na karcie zamówienia i wydrukuj
kartę do zbierania jeszcze raz.

Gdy wydruk się nie uda (np. zamówienie zniknęło z listy po połączeniu), nowa karta przeglądarki pokazuje stronę „Nie
udało się wydrukować kart” z opisem, co zrobić, i przyciskami „Wróć do zamówień” i „Zamknij kartę”. To samo dla
„Drukuj listę wysyłkową”.

Kolejka pakowania (**Pakowanie** → zaznacz → karty zamówień) drukuje karty do zbierania, a zamówienie z brakiem
całego towaru jako wydruk informacyjny (opis wyżej). Zamówienia wysłane, anulowane i z samymi produktami bez wysyłki
pomija i wymienia na ostatniej stronie „Pominięto”; ich wydruk informacyjny robisz z listy zamówień.

Mała akcja wykonuje się od razu, a wynik widzisz w komunikacie; zamówienia, przy których się nie udało, są wypisane pod
paskiem z powodem. Większa idzie w tle: zmiana statusu od 50 zamówień, przesyłki i etykiety już od 10 (każda przesyłka to
zapytanie do przewoźnika, więc nie czekasz na wszystkie w jednym oknie). Nad listą pojawia się pasek postępu, a po końcu
komunikat i lista błędów. Pasek zostaje widoczny przez 15 minut, także po odświeżeniu strony. Jedno nieudane zamówienie
nie zatrzymuje pozostałych, a powtórzenie akcji jest bezpieczne (zamówienie już w danym statusie albo z przesyłką nie
zmienia się drugi raz).

Gdy akcja w tle stoi (np. restart serwera), pasek po 10 minutach bez postępu przestaje się odświeżać i prosi o
sprawdzenie później. Akcja bez ruchu przez godzinę dostaje stan „przerwana” z informacją, dla ilu zamówień są wyniki;
pozostałe zaznacz i uruchom akcję jeszcze raz (zrobione wcześniej nie zmienią się drugi raz). Raporty akcji znikają po
30 dniach.

## Czego lista nie robi

- Nie wysyła wiadomości do klientów z listy (szablony maili: osobny moduł).
- Nie wystawia faktur masowo: fakturę prowadzi karta zamówienia i ustawienia dokumentów sprzedaży.
- Nie łączy ani nie dzieli zamówień: podział jest na karcie zamówienia.
- Filtr „Status” wybiera etap pracy Kompletora; status firmy wybierasz w menu „Zamówienia” po lewej.
- Nie szuka po ulicy, mieście ani fragmencie e-maila czy telefonu (e-mail i telefon tylko pełną wartością). Zamówienia
  zapisane przed wprowadzeniem szukania po nazwisku znajdzie po nazwisku dopiero po jednorazowym uzupełnieniu przez
  administratora ([Dane klienta](dane-klienta.md), „Uzupełnienie pola u starszych zamówień”).
- Nie śledzi przesyłek sama z siebie: alert „przesyłka bez ruchu” liczy dni od utworzenia przesyłki; postęp u przewoźnika
  widać na karcie zamówienia.
- Nie zmienia odbiorów przewoźników: dni i godziny, z których liczy się termin wysyłki, ustawiasz w Ustawienia →
  Wysyłka i druk → Przewoźnicy.
