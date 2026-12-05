# Pakowanie: kolejka, lista zbierania, koszyki i stanowisko

Magazyn pracuje w trzech krokach: z kolejki wybiera zamówienia, zbiera towar po półkach (każde zamówienie do swojego koszyka), a na stanowisku pakuje je po kolei. To odpowiednik asystenta zbierania i pakowania z BaseLinkera: lokalizacje przy pozycjach, zbieranie po kolei według półek, koszyki A–J z kodami i okno pakowania nad panelem.

## Gdzie to jest

- **Kolejka**: menu **Pakowanie** (adres `/pakowanie`). Zamówienia przed wysyłką pogrupowane po kurierach, od najbliższego odbioru. Widzi każdy z dostępem do panelu; przyciski pakowania widzą osoby z uprawnieniem do stanowiska pakowania (rola Magazyn i Właściciel).
- **Pakuj przy zamówieniu**: przycisk „Pakuj” w wierszu zamówienia otwiera okno pakowania nad kolejką. **Pakuj przy kurierze**: przycisk „Pakuj DPD (5)” w pasku kuriera otwiera wszystkie jego niespakowane zamówienia z tej strony, jedno po drugim. Krzyżyk w oknie wraca do kolejki.
- **Lista zbierania**: zaznacz zamówienia w kolejce i kliknij „Lista zbierania” w pasku nad listą (adres `/pakowanie/zbieranie`). Najwyżej 100 zamówień naraz.
- **Koszyki**: przycisk „Koszyki” w nagłówku Pakowania (adres `/pakowanie/koszyki`). Dodawanie, usuwanie i ustawienie skanu: osoba z uprawnieniem do ustawień firmy. Zwalnianie koszyka: każdy z uprawnieniem do stanowiska.
- **Stanowisko**: przycisk „Otwórz stanowisko” w nagłówku Pakowania (adres `/stanowisko`): osobny ekran bez menu, pod ekran dotykowy i czytnik kodów.

## Kolejka

- Zakładka **Do spakowania**: zamówienia z kont sprzedaży, w których Kompletor zapisuje statusy i stany.
- Zakładka **Pakowanie próbne** pokazuje się w czasie przejścia, gdy firma ma konto „Tylko podgląd”, a także wtedy, gdy w tej zakładce zostały jeszcze stare zamówienia z takiego konta (znika, gdy ich nie będzie). Pakowanie próbne nie zmienia statusu, stanu ani faktury: magazyn ćwiczy na prawdziwych zamówieniach, zanim konto stanie się aktywne.
- Przy każdym produkcie: zdjęcie, półka (np. C-4-2) i ilość. Przy zamówieniu: strefa magazynu i koszyk, jeśli zamówienie już w nim leży, oraz „karta wydrukowana wczoraj 08:59”, gdy karta zbierania była już drukowana.
- **Drukuj karty** przy zaznaczonych zamówieniach, z których część ma już kartę (np. zebrane wczoraj, jeszcze niespakowane), najpierw pyta: **Drukuj tylko nowe** (domyślne; karty przy zebranym towarze zostają ważne), **Drukuj wszystkie** (stare karty przestają działać na stanowisku, używaj nowych) albo **Anuluj**. Zamówienia bez karty drukują się od razu, bez pytania.
- „Przyjechał DPD” zamyka odbiór dnia: spakowane paczki znikają z kolejki, a spakowane zamówienia DPD z numerem nadania przechodzą do „Wysłane” (niżej).
- Gęstość widoku (Gęsto / Wygodnie) zmieniasz raz, w menu konta (Twoje imię w prawym górnym rogu). „Wygodnie” daje większe pola wyboru i przyciski (ekran dotykowy w magazynie).

## Czytnik kodów na kolejce i liście zbierania

Na kolejce (`/pakowanie`) i na liście zbierania nie trzeba klikać „Pakuj”: zeskanuj kartę zamówienia, a otworzy się okno pakowania tego zamówienia (to samo co po „Pakuj”). Skan koszyka otwiera zamówienie, które w nim leży. Numer zamówienia i numer nadania z etykiety też otwierają okno pakowania, gdy wskazują jedno zamówienie. Nie trzeba klikać w żadne pole: ekran łapie skan sam, gdy kursor nie stoi w polu tekstowym i nie jest otwarte inne okienko.

- Zamówienie spakowane, wysłane, anulowane, w „Do wyjaśnienia” albo z nieaktualną kartą się nie otwiera: w rogu ekranu pojawia się ten sam komunikat co na stanowisku. Nieznany kod (także karta innej firmy): „Nie znam kodu …”.
- Skan działa u osób z uprawnieniem do stanowiska pakowania (rola Magazyn i Właściciel).
- Gdy okno pakowania jest już otwarte, skan obsługuje samo okno (opis w części „Stanowisko”).
- Czytnik ma wysyłać Enter po kodzie. Tak jest ustawiona większość czytników fabrycznie; jeśli Twój tego nie robi, włącz w jego instrukcji „Enter” (CR) jako znak po kodzie. Ekran odróżnia czytnik od pisania na klawiaturze po tempie: czytnik wpisuje cały kod w ułamku sekundy, a zwykłe pisanie i skróty klawiszowe skanu nie uruchamiają.

## Zamów kuriera

Gdzie: menu **Pakowanie** → pasek kuriera DPD → przycisk **„Zamów kuriera DPD”** (po prawej, w grupie przycisków
paska). Pasek każdego przewoźnika ma ten sam układ: u góry nazwa z „Rozwiń”, odbiór i liczniki, a po prawej przyciski
zawsze w tej samej kolejności: „Zamów kuriera”, „Pakuj”, „Przyjechał”. Pod spodem, za cienką linią, stoją komunikaty,
każdy w osobnej linii: zamówiony podjazd (zielona kreska), odmowa przewoźnika (czerwona), niewiadoma do rozstrzygnięcia
(pomarańczowa), zdanie automatu i informacje (szara), przyjazd kuriera z raportem wysyłki. Na telefonie przyciski
stoją pod nagłówkiem na całą szerokość, po dwa w rzędzie. Przycisk „Zamów kuriera” pokazuje się tylko,
gdy konto przewoźnika ma włączone „Zamawianie kuriera z Kompletora” (Ustawienia → Wysyłka i druk → Przewoźnicy →
„Konta przewoźników” → konto → „Zaawansowane”), i tylko osobom z uprawnieniem „kurier”. Dziś umie to DPD bezpośrednio
i Wysyłam z Allegro (karta „Wysyłam z Allegro” → „Zaawansowane”, opis niżej); Base Courier zamawia podjazd razem z każdą
przesyłką (ustawienie „Zamawiaj podjazd kuriera”), więc przycisku nie ma.

- Okno: dzień odbioru, godziny od–do, liczba paczek i waga łączna. Podpowiedź z harmonogramu odbiorów i paczek z
  numerem nadania, które czekają na kuriera.
- Paczka „czeka na kuriera”, dopóki przewoźnik jej nie ma. Działa to tylko z włączonym „Śledź paczki aż do doręczenia”
  (karta „Automatyczne statusy wysyłki”, domyślnie wyłączone); bez niego Kompletor nie zapisuje stanu drogi paczki ani
  daty przekazania i liczą się wszystkie spakowane paczki z numerem nadania, jak dotąd (samo „Sprawdzaj u przewoźnika,
  czy paczka pojechała” nie wystarcza). Z włączonym przełącznikiem paczka nie liczy się na pasku kuriera, w podpowiedzi
  okna ani w automacie i nie wchodzi do zamówienia odbioru, gdy przewoźnik podał datę przekazania albo stan: przekazana
  przewoźnikowi, w drodze, wydana do doręczenia, czeka w punkcie, doręczona, zwrot do nadawcy albo anulowana u
  przewoźnika; także wtedy, gdy jej zamówienie stoi jeszcze na „Spakowane”. Paczka ze stanem „problem z przesyłką” albo
  „nieudane doręczenie” bez daty przekazania (np. przewoźnik odmówił przyjęcia, paczka stoi w magazynie) dalej czeka na
  kuriera i wchodzi do odbioru; z datą przekazania nie. Utworzona i nieznany stan też czekają. Dotyczy każdego
  przewoźnika (DPD, Wysyłam z Allegro i kolejnych).
- Po zamówieniu pod paskiem: „DPD zamówiony na 2026-11-23 13:00–15:00, zlecenie nr …”. Drugie kliknięcie tego dnia nic
  nie zamawia; drugi podjazd tylko przez „Zamów drugi raz” z ostrzeżeniem.
- Odmowa przewoźnika pokazuje powód i nic nie zamawia. Powód stoi w otwartym oknie, nad przyciskami (czytnik ekranu
  dostaje go od razu), a okno zostaje z wpisanymi wartościami, żeby poprawić i kliknąć jeszcze raz. Najpierw treść po
  ludzku, kod przewoźnika na końcu („Kod przewoźnika: …”). Gdy przewoźnik w odmowie podał wolne terminy (np. Allegro:
  „pon. 30.11 08:00–16:00”), są w oknie przyciskami: kliknięcie wpisuje dzień i godziny, potem „Zamów kuriera”. Nic
  nie zamawia się samo ani nie ponawia bez kliknięcia. Ta sama odmowa zostaje linią pod paskiem (z terminami w zdaniu,
  kod w „szczegóły”). Gdy przewoźnik nie odpowie, pasek mówi „nie wiadomo, czy zamówienie dotarło”: sprawdź w panelu
  przewoźnika albo telefonicznie, zanim zamówisz drugi raz.
- Godziny wpisujesz w pola „od” i „do”; przedziały od przewoźnika to tylko podpowiedź (kliknięcie wpisuje godziny).
  Gdy na wybrany dzień przewoźnik nie podał przedziałów, a zna inny dzień, okno pisze, który dzień jest najbliższy, i ma
  przycisk „Wybierz <dzień>” (wpisuje dzień i godziny z jego przedziałów).
  Okno nie podpowiada dziś, gdy kurier już był („Przyjechał”) albo dziś nie ma odbiorów w harmonogramie.
- Kurier DPD może zamawiać się sam: w koncie przewoźnika „Zaawansowane” → „Zamawiaj kuriera automatycznie”. Wtedy
  Kompletor zamawia jeden podjazd na dzień odbioru kilka minut po pierwszej paczce, która czeka na kuriera, a pod
  paskiem pisze, co zrobił albo dlaczego nie. Nigdy nie zamawia drugiego podjazdu na ten sam dzień; przy odmowie albo
  niejasnym wyniku daje alert i trzeba zamówić przyciskiem. Automat ma sens, gdy podjazdy zamawia Kompletor albo
  magazyn klika „Przyjechał”: bez takiego śladu paczek sprzed dzisiejszego dnia nie liczy. Szczegóły:
  `docs/integracje/dpd.md`, „Kurier zamawia się sam”.
- Czego okno nie robi: nie odwołuje zamówionego kuriera (panel przewoźnika albo telefon; Allegro nie ma odwołania
  odbioru w API). Automat „Zamawiaj kuriera automatycznie” działa dla DPD (podjazd na dzień) i Wysyłam z Allegro
  (odbiór przesyłek, opis niżej); pozostali przewoźnicy zamawiają kuriera razem z przesyłką albo przyciskiem.

### Wysyłam z Allegro (Allegro One Kurier)

Gdzie: menu **Pakowanie** → pasek kuriera Allegro → przycisk **„Zamów kuriera Allegro”**. Włącznik: Ustawienia →
Wysyłka i druk → Przewoźnicy → „Konta przewoźników” → karta „Wysyłam z Allegro” → „Zaawansowane” → „Zamawianie kuriera
z Kompletora” (domyślnie wyłączone).

- Okno ma tylko dzień i godziny. Liczby paczek i wagi nie ma: Allegro zamawia odbiór konkretnych przesyłek, więc okno
  pisze, ile przesyłek z numerem nadania zabierze kurier (także paczki do automatów Allegro One Box, bo jadą tym samym
  przewoźnikiem). Paczki innych przewoźników (InPost, DPD przez Allegro) zostają poza zamówieniem.
- Terminy proponowane przez Allegro są podpowiedzią przy polach godzin (kliknięcie wpisuje godziny), nie blokadą. Gdy termin Allegro obejmuje wpisane
  godziny, Kompletor zamawia termin Allegro i zapisuje przy pasku godziny, które Allegro przyjęło.
- Jedno zamówienie na dzień i konto Allegro. Przesyłki z już zamówionego odbioru nie wchodzą do kolejnego: „Zamów drugi
  raz” obejmuje tylko przesyłki nadane po pierwszym zamówieniu.
- Osobne odbiory: Allegro bywa, że odbiera przesyłki różnych przewoźników (np. One Kurier i Orlen Paczka) osobnymi
  podjazdami. Okno pisze wtedy jednym zdaniem, ile będzie odbiorów i ilu przesyłek dotyczy każdy. Gdy przewoźnicy
  przyjęli choć jeden odbiór, okno się zamyka, a nad przyciskiem zostaje jedno podsumowanie (do kliknięcia „Zamknij”):
  co zamówione (przewoźnik, termin, liczba przesyłek, numer zlecenia) i co się nie udało, z tym, co zrobić. Gdy nie
  przyjęli żadnego, okno zostaje otwarte z błędem nad przyciskami i terminami, które podali (jak przy każdej odmowie). Pod paskiem Allegro jest jedna linia na
  przewoźnika; przesyłki, które przewoźnik dopiął do tego samego zlecenia, są w jednej linii z sumą.
- Kurier Allegro może zamawiać się sam: karta „Wysyłam z Allegro” → „Zaawansowane” → „Zamawiaj kuriera automatycznie”
  (domyślnie wyłączone, działa razem z „Zamawianie kuriera z Kompletora” i harmonogramem odbiorów Allegro). Kompletor
  zbiera przesyłki, które nie są w żadnym przyjętym odbiorze (także wczorajszym; ręczne „Zamów kuriera” i licznik na
  pasku liczą tylko odbiory od dziś), i od 07:00 w dniu odbioru zamawia
  odbiór, gdy najstarsza z nich czeka godzinę, a najpóźniej pół godziny przed godziną graniczną dnia: „wyślemy dziś do”
  albo koniec okna odbioru minus godzina, co wcześniej (ta sama zasada, co harmonogram; po „Przyjechał” dzień jest
  zamknięty). Przesyłki z wieczora poprzedniego dnia idą w pierwszym zamówieniu dnia o 07:00, o ile śledzenie Allegro w
  ostatnich 2 godzinach potwierdziło, że dalej czekają. Najwyżej 3 zamówienia automatu dziennie na konto (pole „limit” obok
  włącznika); ostatnie miejsce czeka na ostatnie zamówienie dnia. Pod paskiem jest zdanie, co automat zrobi: „N przesyłek
  powstało po zamówieniu odbioru: automat zamówi je o 13:30”, „automat zamówi odbiór w dniu odbioru od 07:00”, „limit
  konta” albo „Automat zatrzymany dziś: <powód>; zamów ręcznie”. Chwilowy błąd Allegro (sieć, limit zapytań, awaria)
  automat ponawia po 5, 10, 20, potem co 30 minut; po trzech z rzędu przychodzi alert. Odmowa Allegro = alert; automat
  ponawia te przesyłki (kilka odrzuconych razem wysyła potem osobno), a przesyłkę odrzuconą drugi raz albo wskazaną w
  powodzie wyłącza z automatu z jednym alertem (numer zamówienia) i linią „wymaga ręcznej decyzji”; reszta jedzie dalej.
  Dwie odmowy dnia bez takiego wyjaśnienia, niejasny wynik albo ręczne „nie przyjął” zatrzymują automat do końca dnia z
  alertem. Przycisk ręczny zostaje. Z wyłączonym automatem pasek pisze, ile przesyłek powstało po zamówieniu odbioru i
  czeka na „Zamów drugi raz”.
- Po które paczki Wysyłam z Allegro przyjeżdża kurier, ustawiasz polem „Przewoźnik odbioru” w karcie Wysyłam z Allegro
  (Ustawienia → Wysyłka i druk → Przewoźnicy): puste = tylko Allegro One (także automaty Allegro One Box), lista
  przewoźników po przecinku (np. „ALLEGRO, INPOST”) albo „*” = paczki wszystkich przewoźników, także te do automatów
  paczkowych i punktów. Paczki każdego przewoźnika idą w osobnym odbiorze. Gdy Allegro nie zamawia kuriera dla paczek
  jednego przewoźnika (dwie odmowy dnia), automat przestaje je zamawiać do końca dnia i pisze „Allegro nie zamawia
  kuriera dla paczek X, nadaj je w punkcie albo automacie przewoźnika”; paczki pozostałych przewoźników jadą dalej.
- Paczki Wysyłam z Allegro przewoźnika spoza „Przewoźnik odbioru” (np. nadawane w automacie paczkowym albo w punkcie)
  nie czekają na kuriera z Kompletora: nie liczą się na pasku, nie trafiają do zamówienia odbioru i nie zatrzymują
  automatu; pod paskiem jest zdanie, ile ich jest i u jakiego przewoźnika. Kompletor zapamiętuje przewoźnika przesyłki
  przy jej utworzeniu albo przy pierwszym zamawianiu odbioru (przesyłki sprzed tej zmiany do tego czasu liczą się na
  pasku jak wcześniej), a porównuje go z bieżącym ustawieniem „Przewoźnik odbioru” w karcie Wysyłam z Allegro: zmiana
  ustawienia od razu przywraca albo ukrywa te paczki.
- Gdy Allegro odrzuci połączony odbiór przesyłek jednego przewoźnika („osobne odbiory”), Kompletor w tym samym kliknięciu
  dzieli je drobniej (tak, jak podaje Allegro przy terminach) i zamawia każdą część osobno. Inna odmowa niczego nie dzieli.
- Część odbiorów przyjęta, część odrzucona: przy pasku są dwa przyciski. „Ponów nieudany odbiór (N przesyłek)” zamawia
  tylko przesyłki z odrzuconego odbioru; przyjęte odbiory zostają bez zmian i nie są zamawiane drugi raz. Obok jest
  cichszy „Zamów drugi raz”: obejmuje nieudany odbiór i przesyłki nadane po ostatnim zamówieniu (okno ostrzega, że każdy
  nowy odbiór to osobny podjazd). Przesyłki nadane między odmową a udanym ponowieniem nie przepadają: po ponowieniu
  dalej liczą się na pasku jako czekające i wchodzą do „Zamów drugi raz”.
- „Ponów” działa na dzień nieudanego odbioru. Gdy w oknie wybierzesz inny dzień, okno zmienia się w zwykłe zamówienie
  na ten dzień (obejmie nieudaną przesyłkę i wszystkie inne czekające, każdego przewoźnika osobnym odbiorem).
  Powód odmowy jest w linii pod paskiem, kod przewoźnika w „szczegóły”. Przy odrzuceniu zapisany jest termin, który
  faktycznie poszedł do Allegro (nie godziny wpisane w oknie). „Nie zostało wysłane do przewoźnika” znaczy, że Kompletor
  nie wysłał zamówienia (przewoźnik nic nie dostał), a nie że przewoźnik je odrzucił.
- Odmowa, w której Allegro wskazuje przesyłkę (kod w „szczegóły” z `shipmentIds`), znaczy zwykle, że przesyłka jest już
  u przewoźnika albo została anulowana: linia pod paskiem mówi „Allegro nie przyjęło przesyłki do odbioru, najczęściej
  dlatego, że jest już u przewoźnika albo została anulowana. Sprawdź stan paczki na karcie zamówienia.” Rada „Zamów
  odbiór tej paczki w Allegro” zostaje tylko przy odmowie bez wskazania przesyłki.
- Przesyłki na kilku kontach Allegro naraz: przycisk jest wyłączony z powodem (Kompletor zamawia odbiór dla jednego konta,
  a okno nie ma wyboru konta); zamów wtedy odbiór w Allegro.

## Przyjechał kurier = „Wysłane”

Gdzie: menu **Pakowanie** → pasek kuriera (np. „DPD · odbiór dziś 13:00”) → przycisk **„Przyjechał DPD”**. Widzi go osoba z uprawnieniem „kurier” (domyślnie role Właściciel, Biuro i Magazyn). Przełącznik: Ustawienia → Wysyłka i druk → Przewoźnicy → karta „Automatyczne statusy wysyłki” → „Po przyjeździe kuriera oznaczaj jako wysłane” (domyślnie włączony).

- Po kliknięciu Kompletor w tle przenosi do „Wysłane” wszystkie zamówienia tego przewoźnika spakowane przed przyjazdem, które mają przesyłkę z numerem nadania. Skutki są takie jak przy ręcznym „Wysłane” na karcie zamówienia: klient dostaje mail (z fakturą, gdy jest), a sklep z włączonym zapisem dostaje status i numer przesyłki.
- Przy pasku kuriera pojawia się raport: „Do „Wysłane”: 5 · pominięte: 2”. Kliknięcie w pominięte rozwija listę: numer zamówienia i powód. Gdy operacja nie skończy się (np. awaria serwera), raport mówi „Nie udało się przenieść spakowanych do „Wysłane”: oznacz je na karcie zamówienia”.
- Zostają (z powodem w raporcie): zamówienie bez numeru nadania (przesyłka nie powstała w Kompletorze; „Wysłane” klikasz na karcie), przesyłka do rozstrzygnięcia ręcznie, przesyłka, która właśnie powstaje u przewoźnika (przejdzie przy następnym odbiorze), przewoźnik bez numeru i zamówienie bez faktury, gdy firma wymaga faktury przed wysyłką.
- Zamówienia ze sklepów w trybie podglądu (statusy prowadzi tam BaseLinker) nie trafiają na listę pominiętych: raport pokazuje tylko ich liczbę jedną linią, np. „3 zamówienia ze sklepów w trybie podglądu pominięto”.
- Drugie kliknięcie tego dnia nic nie zmienia. Paczki spakowane po przyjeździe kuriera czekają na następny odbiór.
- Firma bez sklepów internetowych (zamówienia ręczne, przez API) działa tak samo, tylko bez zapisu do sklepu.

**Siatka bezpieczeństwa:** gdy nikt nie kliknie „Przyjechał”, Kompletor co 15 minut pyta przewoźnika o paczki spakowane ponad 30 minut temu. Paczka odebrana przez kuriera przechodzi do „Wysłane” sama. Umieją to InPost (paczkomaty i kurier InPost), Base Courier, DPD i Wysyłam z Allegro (historia statusów Allegro: „w drodze”, „wydana do doręczenia”, „czeka w punkcie” albo „awizo” = paczka u przewoźnika; samo „przygotowana, czeka na nadanie” nic nie zmienia). Paczki DPD (także nadane przez Base Courier) Kompletor sprawdza prosto w DPD, gdy firma ma konto DPD z loginem, hasłem i FID w środowisku produkcyjnym (Ustawienia → Wysyłka i druk → Przewoźnicy → „Konta przewoźników” → DPD Polska): Base Courier podaje stan paczek DPD z opóźnieniem nawet kilku godzin. Bez konta DPD albo gdy DPD nie odpowie, pyta jak dotąd Base Courier ([DPD](integracje/dpd.md), „Śledzenie paczek”). Przełącznik: „Sprawdzaj u przewoźnika, czy paczka pojechała” w tej samej karcie. Pod przełącznikiem lista „Których przewoźników pytać o paczki”: InPost, Poczta Polska, Base Courier i Wysyłam z Allegro są włączone od początku, przewoźnik dodany później (także moduł DPD z osobnym śledzeniem DPDInfoServices) jest wyłączony, dopóki go nie zaznaczysz; paczki DPD przy koncie DPD firmy Kompletor pyta niezależnie od listy.

**Śledzenie aż do doręczenia (domyślnie wyłączone):** przełącznik „Śledź paczki aż do doręczenia” w tej samej karcie (działa razem z „Sprawdzaj u przewoźnika, czy paczka pojechała” i listą przewoźników). Po „Wysłane” Kompletor dalej pyta przewoźnika o paczkę, aż dojdzie do stanu końcowego (doręczona, zwrot do nadawcy, anulowana), najdłużej 30 dni od utworzenia przesyłki. Pyta rzadziej niż przed odbiorem: wydana do doręczenia co godzinę, w drodze i po nieudanym doręczeniu co 3 godziny, w punkcie odbioru i przy problemie co 6 godzin, nieznany stan co 2 godziny. Każdy przewoźnik ma swoje kody, Kompletor sprowadza je do jednej osi: utworzona, przekazana przewoźnikowi, w drodze, wydana do doręczenia, czeka w punkcie, doręczona, nieudane doręczenie (awizo), zwrot do nadawcy, problem z przesyłką (zaginięcie, reklamacja), anulowana, nieznany. Każda zmiana trafia do historii przesyłki (kiedy u przewoźnika, kod przewoźnika, stan na osi; opis stanu po polsku Kompletor dopisuje przy wyświetlaniu). Kilka zasad chroni oś przed fałszywym stanem: nieznany kod przewoźnika nie zmienia znanego stanu (zmienia się tylko kod w historii); zwrot do nadawcy zostaje zwrotem, także gdy przewoźnik pokaże potem doręczenie (to doręczenie do nas); InPost „minął czas odbioru” i „odmowa odbiorcy” to już zwrot; po odbiorze przez kuriera paczka nie wraca do „utworzona” ani „anulowana”; doręczenie albo zwrot ze zdarzeń sprzed utworzenia przesyłki (numer listu użyty drugi raz) Kompletor pomija i zapisuje ostrzeżenie w dzienniku zadania. Data przekazania przewoźnikowi to pierwsze zdarzenie po odbiorze u przewoźnika (DPD, Wysyłam z Allegro, Poczta Polska), a u InPostu chwila pierwszego odczytu po odbiorze. Po „Wysłane” nieznany stan nie kończy śledzenia po 5 dniach (granicą jest 30 dni). Paczka, której odczyt się nie udaje (błąd tej paczki, nie konta), jest pytana coraz rzadziej: po pół godzinie, godzinie, dwóch, czterech, ośmiu, potem co 12 godzin, a po 20 nieudanych odczytach z rzędu śledzenie tej paczki się kończy; udany odczyt zeruje licznik. Pierwszy przebieg po włączeniu bierze tylko przesyłki utworzone w ostatnich 30 dniach, ale wszystkie naraz są zaległe, więc schodzą partiami po 100 na przebieg (co 15 minut, przy kilku tysiącach paczek to kilka godzin); paczki przed „Wysłane” mają w każdym przebiegu pierwszeństwo (do 50), więc przeniesienie do „Wysłane” nie czeka na zaległości. Sam ten przełącznik statusu zamówienia po „Wysłane” nie zmienia („Odebrane” i powiadomienia o zwrocie mają własne przełączniki, niżej), a automatyczne akcje „Zmieniono status przesyłki u kuriera” widzą paczkę jak dotąd, tylko do „Wysłane”. Poczta Polska: znane są tylko nadanie, doręczenie i awizo, reszta kodów to nieznany stan.

**Historia drogi paczki na karcie zamówienia:** przy włączonym „Śledź paczki aż do doręczenia” każda zmiana stanu paczki po „Wysłane” daje wpis w „Historii zmian” karty, np. „Przesyłka: Wydana do doręczenia (kod przewoźnika: out_for_delivery)”, autor „system”. Jeden wpis na zmianę stanu, sama zmiana kodu w tym samym stanie wpisu nie daje. Wpis nie uruchamia automatycznych akcji firmy (nie jest to zdarzenie „Zmieniono status przesyłki u kuriera”, które dalej działa tylko do „Wysłane”); podpięcie automatów pod stany przesyłki po „Wysłane” to osobna zmiana. Wpis powstaje też dla sklepów w trybie podglądu.

**Statusy zamówień z drogi paczki (domyślnie wyłączone):** dwa przełączniki w tej samej karcie „Automatyczne statusy wysyłki”. Działają tylko z włączonym „Śledź paczki aż do doręczenia”, tylko dla sklepów w trybie pracy (w trybie podglądu nic nie zmieniają, jak „Wysłane” ze śledzenia) i tylko dla przewoźników zaznaczonych na liście „Dla których przewoźników doręczenie i zwrot zmieniają status albo dają powiadomienie”.
- „Doręczona paczka = Odebrane”: gdy każda paczka zamówienia jest doręczona, zamówienie w statusie „Wysłane” przechodzi w „Odebrane” tak samo jak po ręcznym kliknięciu „Odebrane” na karcie: sklep dostaje status „Odebrane” (ta sama droga zapisu co przy ręcznym kliknięciu), automatyczne akcje firmy reagujące na status „Odebrane” działają jak zwykle. Mail „Faktura” nie wychodzi drugi raz: plan maili Kompletora wysyła go raz na fakturę, a krok „wyślij e-mail Faktura” w regule firmy (np. „Wysłane, Odebrane → e-mail Faktura”) pomija fakturę, która ma już mail w planie albo wysłany, także po ręcznym „Odebrane”. Zamówienie w innym statusie (reklamacja, anulowane, cofnięte do pakowania) zostaje bez zmian.
- „Powiadamiaj o zwrocie i problemie z paczką”: paczka wraca do nadawcy albo przewoźnik zgłasza problem (zaginięcie, reklamacja u przewoźnika, w Wysyłam z Allegro także odmowa odbioru) = powiadomienie dla biura (Powiadomienia; zwrot w grupie „Magazyn”, problem w grupie „Inne”), jedno na paczkę. Status zamówienia się nie zmienia, Kompletor nie zakłada zwrotu, nie robi korekty faktury ani ruchu w magazynie: decyzję podejmuje człowiek. Powiadomienie o zwrocie zamyka się, gdy przyjmiesz paczkę zwrotu tego zamówienia w „Zwroty i reklamacje”; powiadomienie o problemie zamyka się, gdy przewoźnik poda doręczenie. InPost „minął czas odbioru” i „odbiorca odmówił”: powiadomienie mówi, że paczka może jeszcze zostać odebrana przez klienta, zanim wyruszy w drogę powrotną.
- Lista przewoźników: domyślnie zaznaczone tylko InPost, Poczta Polska i Wysyłam z Allegro. DPD i każdy moduł przewoźnika dodany później są domyślnie odznaczone. Kody DPD oznaczające doręczenie, zwrot i czekanie w punkcie odbioru (także w salonie Empik) nie są jeszcze potwierdzone u DPD, więc DPD nie zmienia statusu zamówienia ani nie daje powiadomień, dopóki firma sama go nie zaznaczy; drogę paczki DPD widać w historii zamówienia także bez zaznaczenia.
- Zaległe: reguły działają dla zmian stanu zapisanych w historii przesyłki, gdy śledzenie aż do doręczenia jest włączone. Pierwsze włączenie śledzenia aż do doręczenia sięga po paczki z ostatnich 30 dni (partiami przy kolejnych przebiegach), więc jeśli „Doręczona paczka = Odebrane” i powiadomienia są już włączone, zamówienia „Wysłane” z paczką doręczoną w tych 30 dniach przejdą w „Odebrane” (z zapisem statusu do sklepu i automatami firmy na „Odebrane”), a zwroty z tego okresu dadzą powiadomienia. Gdy reguła się nie wykona (awaria w trakcie), następny przebieg śledzenia ją ponawia, raz na wpis historii przesyłki; po 8 nieudanych próbach z rzędu (ok. 2 godziny) reguły tej paczki czekają na jej następną zmianę stanu, a w wyniku przebiegu zostaje jedna linia „pominięte”. Zamówienie przeniesione do „Wysłane” po tym, jak paczka była już doręczona (np. ręcznie, gdy wcześniej „Wysłane” nie przeszło), dostaje reguły przy najbliższym przebiegu.
- Zalecana kolejność włączania: najpierw samo „Śledź paczki aż do doręczenia”; gdy zaległe paczki z 30 dni zostaną odczytane (po ok. 100 paczek na 15 minut; historia zamówień dostaje wpisy „Przesyłka: …”), włącz „Doręczona paczka = Odebrane” i „Powiadamiaj o zwrocie i problemie z paczką”. Wtedy reguły zadziałają tylko dla nowych zmian stanu, bez przenoszenia starych zamówień do „Odebrane” i bez powiadomień o dawno załatwionych zwrotach.
- Powiadomienie o zwrocie nie powstaje, gdy zwrot tego zamówienia jest już przyjęty w magazynie.

## Po utworzeniu etykiety: czy to znaczy „spakowane”

Gdzie: Ustawienia → Wysyłka i druk → Przewoźnicy → karta **„Po utworzeniu etykiety”** (adres `/ustawienia/przewoznicy`, uprawnienie „Ustawienia firmy”). Firma sama wybiera, co oznacza utworzenie etykiety (przyciskiem na karcie zamówienia, na stanowisku albo automatyczną akcją):

- **Nic nie zmieniaj** (ustawienie domyślne, tak działało dotąd): etykieta nie zmienia statusu. Spakowanie zapisuje stanowisko pakowania albo przycisk „Spakuj” na karcie. Zamówienie już spakowane przechodzi do „Do wysłania”, gdy ma fakturę.
- **Oznacz jako spakowane** („domknij pakowanie, dalej jak dotąd”): etykieta na zamówieniu przed „Spakowane” pakuje je dokładnie tak jak „Spakuj”. Kompletor wystawia fakturę według ustawień dokumentów (Ustawienia → Dokumenty i faktury → Dokumenty sprzedaży) i zdejmuje towar ze stanu. Dalej wszystko jak przy „Nic nie zmieniaj”: zamówienie z fakturą przechodzi do „Do wysłania” samo, a etykieta na zamówieniu, które było już spakowane, przenosi je do „Do wysłania” tak jak dotąd. W firmie bez faktur zamówienie spakowane przez etykietę zostaje w „Spakowane”.
- **Spakowane i od razu „Do wysłania”** („domknij pakowanie i doprowadź do Do wysłania”): jak wyżej, a potem „Do wysłania” (odbiór osobisty: „Do odbioru”), także w firmie bez faktur. Gdy firma wymaga faktury przed wysyłką, zamówienie czeka w „Spakowane” i przechodzi do „Do wysłania” samo, zwykle w ciągu kilku minut po wystawieniu faktury.

Co zatrzymuje pakowanie po etykiecie. Etykieta zostaje. Gdy potrzebny jest człowiek, zamówienie dostaje powód w historii na karcie i powiadomienie dla zespołu (grupa Magazyn) z prośbą o otwarcie karty zamówienia. Gdy wystarczy poczekać (faktura w drodze, ktoś pakuje na stanowisku), osoba tworząca etykietę widzi komunikat, a w historii nie ma dodatkowego wpisu: automat dokończy zamówienie sam (sprawdza co kilka minut). Automat czeka najwyżej dobę: gdy w tym czasie faktura nie powstanie (np. faktury tylko na prośbę klienta, obca waluta, faktura z innego programu) albo zamówienie nie zejdzie ze stanowiska, przestaje czekać i zgłasza powiadomienie z powodem. Gdy z góry wiadomo, że faktura sama nie powstanie (faktura z BaseLinkera, obca waluta), powiadomienie przychodzi od razu. Powiadomienie zamyka się samo, gdy zamówienie zostanie spakowane albo przejdzie dalej, niezależnie od tego, kto to zrobił (przycisk „Spakuj”, stanowisko, automat).

- brak towaru (pozycja „brakuje” albo „dośle później”): spakuj ręcznie przyciskiem „Spakuj” albo na stanowisku i zdecyduj o brakach; paczka wychodzi wtedy bez brakujących pozycji (zwrot pieniędzy albo mniejsze pobranie),
- zamówienie otwarte na stanowisku pakowania (ktoś je właśnie pakuje): spakowanie zapisze stanowisko. Gdy osoba porzuci okno (po 30 minutach bez wyniku), automat domknie zamówienie według ustawienia (przy brakach zatrzyma się i poprosi człowieka). Gdy osoba kliknie „Nie spakowano” albo przerwie zbieranie, decyzja osoby ma pierwszeństwo: automat tego zamówienia już sam nie spakuje, dopóki nie powstanie nowa etykieta (wpis „Automat wstrzymany” w historii karty; nowa etykieta utworzona później pakuje jak każda inna), a spakować można ręcznie („Spakuj” na karcie, stanowisko) albo przyciskiem „Domknij” na liście niżej,
- „Do wyjaśnienia”, nieopłacone, anulowanie w toku, faktura z BaseLinkera,
- błąd faktury: popraw ją na karcie („Ponów fakturę”), potem status pójdzie dalej.

Druga etykieta, „Sprawdź” przy przesyłce, paczka dodatkowa czy ponowienie nie pakują drugi raz: zamówienie już spakowane zostaje, jak było. Gdy dwie osoby (albo automat i człowiek) zrobią to naraz, spakowanie zapisuje się raz.

**Lista „Etykieta jest, pakowanie niedomknięte”** na tej samej karcie: zamówienia z utworzoną przesyłką, które są jeszcze przed „Spakowane” (np. etykieta zrobiona przed włączeniem ustawienia albo zatrzymana brakiem), najstarsza przesyłka pierwsza. Przy ustawieniu innym niż „Nic nie zmieniaj” automat próbuje sam domknąć te z etykietą z ostatnich 3 dni (bez tych, przy których po utworzeniu etykiety osoba wybrała „Nie spakowano” albo przerwała zbieranie); na liście zostają starsze i te, przy których coś stoi. **Włączenie ustawienia** (z „Nic nie zmieniaj” na inne) najpierw pokazuje, ile zamówień automat domknie od razu (także te z etykietą sprzed chwili) (faktura i zdjęcie ze stanu), i zapisuje dopiero po zaznaczeniu „Rozumiem, domknij N zam. od razu”. Powrót do „Nic nie zmieniaj” wyłącza też czekające dokończenia z etykiety (wpis w historii karty); zmiany statusu z całą ścieżką zlecone ręcznie zostają. Przycisk **„Domknij”** przy zamówieniu przeprowadza je według ustawienia (przy „Nic nie zmieniaj”: do „Spakowane”), z tymi samymi warunkami co wyżej; przed wykonaniem pyta, bo wystawia fakturę i zdejmuje towar ze stanu. Działa pojedynczo, dla sklepów w trybie pracy, i wymaga oprócz dostępu do ustawień tego samego uprawnienia co „Spakuj” na karcie zamówienia („Karta zamówienia: zmiana statusu”). Osoby z magazynu bez dostępu do ustawień domykają zamówienie z karty zamówienia przyciskiem „Spakuj”.

Automat dokończenia przestaje działać przy zamówieniu, gdy ktoś je anuluje, da „Do wyjaśnienia”, reklamację, cofnie status albo przerwie zbieranie: zmiana i zatrzymanie automatu zapisują się razem (gdy zmiana się nie uda, automat zostaje).

Czego tu nie ma: zmiany statusu „do przodu” dowolnego zamówienia (bez etykiety) i cofania statusów: to karta zamówienia, „Zmień status”.

## Lista zbierania

Jedna trasa po magazynie dla wielu zamówień: każdy produkt raz, z sumą sztuk, ułożony według półek (C-4-2 przed C-4-10, produkty bez półki na końcu). Przy produkcie zdjęcie, a obok rozpisanie: „Koszyk A × 2, Koszyk B × 1” (zamówienia bez koszyka pokazują numer). Ilości są te same co na stanowisku: bez braków, zestaw rozbity na składniki, bez e-booków.

- „Przypisz wolne koszyki” daje każdemu zamówieniu z listy bez koszyka kolejny wolny koszyk (A, B, C…), w kolejności listy. Gdy koszyków zabraknie, reszta zostaje bez koszyka.
- „Drukuj listę” drukuje z przeglądarki (bez menu i przycisków).
- „Pakuj te zamówienia” otwiera okno pakowania dla całej listy.

Półkę produktu ustawiasz na karcie produktu (Produkty → produkt → pole „Lokalizacja na półce”). Przy przejściu z BaseLinkera półki przychodzą z jego magazynu.

## Koszyki

Jedno zamówienie = jeden koszyk. Firma sama nazywa koszyki: „Dodaj koszyki” z liczbą (kolejne litery A, B, C…) albo własne nazwy (litery i cyfry, do 8 znaków, np. W1 W2). Kod koszyka do skanera to `KOSZ-` i nazwa (np. `KOSZ-B`). „Drukuj kody koszyków” daje PDF A4 z naklejkami: duża litera, kod kreskowy i kod do wpisania ręcznie.

- **Do koszyka**: przy otwartym zamówieniu na stanowisku zeskanuj pusty koszyk. Zamówienie z innego koszyka przechodzi do nowego. Koszyk zajęty przez inne zamówienie nie przyjmuje otwartego, tylko przełącza okno na zamówienie z tego koszyka (otwarte zostaje w swoim koszyku, niespakowane).
- **Z koszyka**: skan koszyka w polu skanu stanowiska otwiera jego zamówienie, jak skan karty.
- **Zwolnienie**: koszyk zwalnia się sam, gdy zamówienie kończy pobyt w koszyku: „Spakowano” na stanowisku, „Spakuj” na karcie zamówienia, wysłane albo odebrane, anulowane (przez biuro albo w sklepie), reklamacja. „Nie spakowano” i „Do wyjaśnienia” zostawiają zamówienie w koszyku. Ręcznie: Koszyki → „Zwolnij”.
- **Dwa stanowiska naraz**: gdy to samo zamówienie trafi w tej samej chwili do dwóch koszyków, zostaje w pierwszym, a drugie stanowisko widzi komunikat, w którym koszyku jest.
- **Czytnik kodów** nie potrzebuje żadnej konfiguracji (przedrostka ani przyrostka): Kompletor sam rozpoznaje, czy zeskanowano kartę zamówienia (`SH48083/1`), koszyk (`KOSZ-A`) czy kod produktu (EAN).
- **Nazwy koszyków**: litery i cyfry bez spacji, do 8 znaków (np. `A`, `W12`).
- **Wymagaj skanu koszyka przed „Spakowano”** (Koszyki → „Na stanowisku”): przycisk „Spakowano” czeka, aż pakujący zeskanuje koszyk zamówienia. Bez koszyków to ustawienie nic nie zmienia.

## Stanowisko

Pole skanu przyjmuje kod z karty zamówienia (np. `SH48083/1`, przykład w polu ma przedrostek Twojego sklepu) albo kod koszyka. „Otwórz” jest zawsze aktywne: puste pole podpowiada, co wpisać. Bez czytnika lista **Następne do spakowania** pod polem pokazuje pierwsze zamówienia z kolejki; dotknięcie otwiera zamówienie.

Skan karty innego zamówienia (albo jego koszyka) przy otwartym oknie przełącza okno na to zamówienie, także w oknie pakowania nad kolejką; poprzednie zostaje niespakowane na liście z lewej, jego odhaczenia się zerują (jak po zamknięciu okna ✕), a zapisane braki „Na półce nie było” zostają. Po zapisaniu przełączonego okno wraca do odłożonego, potem dalej po kolei; skan tej samej karty nic nie zmienia.

W oknie zamówienia przy każdej pozycji: zdjęcie, półka, nazwa i SKU, przyciski −, +, ✓ i „Nie ma w koszyku”. Pod nazwą, na bursztynowym tle, stoi to, co klient wybrał przy produkcie w sklepie (np. „Mielenie kawy: Zmielona do filiżanki”, „Pojemność: 50g”); te same wybory są w kolejce Pakowanie, na liście zbierania, na karcie zamówienia i na wydrukach (linia „Wariant”). Wybory pochodzą ze sklepów WooCommerce, PrestaShop (wybrana kombinacja, np. rozmiar i kolor) i IdoSell (wariant, rozmiar, parametry z konfiguratora) i zapisują się przy przyjęciu zamówienia; Shoper, Allegro i Empik ich nie podają; w starszym zamówieniu uzupełnia je „Odśwież z kanału” na karcie. W nagłówku numer zamówienia, koszyk (jeśli jest) i plakietka „PRÓBNE” przy pakowaniu próbnym.

**Komentarz klienta i uwagi biura.** Nad przyciskami okno pokazuje to, co klient napisał do zamówienia (Allegro: wiadomość do sprzedającego, WooCommerce: uwagi do zamówienia), i notatki biura oznaczone na karcie zamówienia „Pokaż przy pakowaniu”. Gdy jest którekolwiek z nich, „Spakowano” odblokowuje się dopiero po zaznaczeniu „Przeczytane i zrobione”; zamówienia bez uwag pakujesz jak dotąd. Te same uwagi są na karcie pakowania do druku („Uwagi klienta”, „Uwagi dla magazynu”). Komentarz klienta widzi każdy z dostępem do stanowiska, także rola Magazyn, ale tylko sam tekst uwag: imienia, adresu i kontaktu ten odczyt nie pokazuje. Każde otwarcie okna, wydruk karty i zapis „Spakowano” zostawia wpis w dzienniku podglądów danych klienta (cel „pakowanie (tylko uwagi klienta)”, bez treści uwag; [Dane klienta](dane-klienta.md)). Uwagi pochodzą z danych klienta zapisanych w Kompletorze: gdy zamówienie nie ma jeszcze zapisanych danych (np. kanał ich nie podaje), komentarza nie ma. Jeśli uwagi doszły po otwarciu okna, „Spakowano” o tym powie: zamknij okno i otwórz zamówienie jeszcze raz.

„Na półce nie było” na koncie w trybie PRACA zapisuje brak w zamówieniu od razu. Przycisk „Jednak jest” przy tej pozycji cofa go, dopóki okno jest otwarte: towar wraca do paczki i trzeba go zebrać. „Cofnij” i „Wyczyść” braku nie cofają. Brak z wcześniejszego okna cofa biuro na karcie zamówienia (Pozycje → „Jednak jest na półce”).

**Stanowisko mówi „biuro czeka na towar”**: biuro wybrało przy braku decyzję „Poczekaj na towar”, więc stanowisko nie pozwala spakować zamówienia. Odłóż koszyk i daj znać biuru. Decyzję zmienia biuro na karcie zamówienia: Zamówienia → to zamówienie → sekcja „Pozycje” → kolumna „Decyzja o braku” (np. „Wyślij resztę”) i „Zapisz decyzje”. Po zmianie zeskanuj kartę jeszcze raz: ta sama karta zostaje ważna.

**Stanowisko mówi „NIE PAKUJ: czeka na towar z przedsprzedaży”**: w zamówieniu jest produkt sprzedany w przedsprzedaży, którego jeszcze nie ma na stanie. Czeka całe zamówienie, także pozycje, które są na półce. Takiego zamówienia nie ma w kolejce i nie da się go spakować. Gdy produkt ma datę „wysyłka od”, komunikat ją podaje. Odłóż koszyk. Gdy towar wejdzie na stan, zamówienie zwolni się samo i wróci do kolejki (od najstarszego). Opis: [Produkty, „Przedsprzedaż”](produkty.md#przedsprzedaż).

**Zamówienia z przedsprzedażą nie ma w kolejce, a część towaru jest na półce**: tak jest w trybie „Czeka całe zamówienie” albo gdy Kompletor nie mógł wydzielić dosyłki (powód stoi na karcie zamówienia w ramce „Czeka na towar z przedsprzedaży”, „Dlaczego czeka: …”). Biuro może wysłać dostępną część od razu przyciskiem „Wyślij od razu to, co jest” na karcie zamówienia ([Rezerwacje, „Zamówienie z przedsprzedażą”](rezerwacje.md#zamówienie-z-przedsprzedażą)).

**Dosyłka z przedsprzedaży w kolejce** (numer zamówienia z dopiskiem „#dosle-2”): to osobna paczka z pozycjami, które czekały na towar z przedsprzedaży; zamówienie główne wyszło wcześniej. Trafia do kolejki sama, gdy towar wejdzie na stan. Pakujesz ją jak zwykłe zamówienie: ma własną etykietę i własną fakturę.

**Pozycja bez produktu na karcie** („Pozycja bez powiązania z produktem”): oferta kanału nie była powiązana z produktem, gdy zamówienie przyszło. Gdy biuro powiąże ją z produktem już w trakcie zbierania (karta zamówienia → „Powiąż z produktem”), pozycja przechodzi do ramki „Brakuje”: nie zbierasz jej, reszta wychodzi, a ta sama karta zostaje ważna.

**Towar w ręku, a ramka mówi „Brakuje, nie pakuj”** (konto w trybie PRACA): tak bywa, gdy towar leży na półce, ale nie jest jeszcze przyjęty na stan (np. bieżąca produkcja) albo przyjęto go, gdy zamówienie było już w zbieraniu. Przy pozycji w ramce kliknij „Jednak jest w paczce”. Gdy stan w systemie na to pozwala, towar wraca do listy do zebrania (pełna ilość), zbierasz go i klikasz „Spakowano” jak zwykle. Gdy system odpowie, że towaru nie ma na stanie, najpierw przyjmij go w programie magazynowym i kliknij „Towar uzupełniony” pod listą w ramce (niżej). Nie pakuj całości bez tego kliknięcia: paczka zapisze się z brakiem, a biuro będzie musiało to prostować („Wyszedł komplet” na karcie zamówienia).

**„Towar uzupełniony” w ramce „Brakuje, nie pakuj”** (konto w trybie PRACA): towar przyszedł albo został zrobiony i jest już przyjęty w programie magazynowym, a ramka dalej każe nie pakować? Kliknij duży przycisk „Towar uzupełniony” pod listą brakujących pozycji. System od razu odczytuje stan brakujących pozycji tego zamówienia (przy stanie z wFirmy: prosto z wFirmy, zwykle kilka sekund, przycisk pokazuje „Sprawdzam…”) i robi to samo co „Jednak jest w paczce” przy każdej pozycji, na którą stan pozwala: towar wraca do listy do zebrania w pełnej ilości. Gdy stanu nadal brakuje, pozycja zostaje w ramce, a pod przyciskiem widać, ile brakuje i ile jest według wFirmy (albo Kompletora). Przycisk nie tworzy stanu: towaru nieprzyjętego w programie magazynowym nie dołoży. Stan odczytany z wFirmy mniej niż minutę temu nie jest czytany drugi raz (wynik podaje godzinę odczytu). Pełny odczyt wszystkich stanów to dalej Produkty → „Synchronizuj stany”. Na stanowisku przycisk dokłada towar do pakowanego zamówienia od razu, przed starszymi zamówieniami czekającymi na ten sam produkt (tak samo jak „Jednak jest w paczce”): paczka leży otwarta na stole, a towar jest w ręku. Kolejkę zachowuje przycisk „Towar uzupełniony” na karcie zamówienia i na liście Braki towaru. Przy zajętej kolejce wFirmy „Sprawdzam…” może potrwać do kilku minut; w tym czasie zablokowany jest tylko ten przycisk, a „Nie spakowano”, „Spakowano” i skan kolejnej karty działają normalnie. Wynik, który przyjdzie po przejściu do innego zamówienia, nie pokazuje się przy nim; po ponownym otwarciu zamówienia widać już odświeżony stan. Przycisk widzi każdy z dostępem do stanowiska pakowania, jak „Jednak jest w paczce”; wynik trafia do historii zamówienia.

**„Zamówienie zmieniło się w trakcie pakowania: sprawdź pozycje i potwierdź jeszcze raz”** po kliknięciu „Spakowano”: w chwili zapisu zamówienie było już inne niż na Twoim ekranie. Najczęściej w tle zadziałał „Towar uzupełniony” albo biuro cofnęło brak i do paczki doszła pozycja (albo większa ilość), rzadziej pozycja zniknęła (brak zgłoszony w drugiej karcie, zmiana z biura). Nic się nie zapisało: bez rozchodu, faktury i zmiany statusu. Okno od razu pokazuje aktualne pozycje i ramkę „Brakuje”, a pozycje, które się zmieniły, mają wyzerowane odhaczenia. Sprawdź je w paczce (dołóż albo wyjmij towar), odhacz jeszcze raz i kliknij „Spakowano”. Pozycje bez zmian zostają odhaczone. „Nie spakowano” w tej samej sytuacji zapisuje się normalnie, bo niczego nie wydaje ani nie fakturuje.

**Zamówienie zmienione po wydruku karty.** Wydruk karty pomaga zebrać towar, ale nie jest warunkiem spakowania. Gdy zamówienie zmieniło się po wydruku (zmiana w sklepie albo edycja pozycji w panelu) albo skanujesz starszą kartę, okno otwiera się normalnie i pokazuje bursztynowy pasek „Zamówienie zmieniło się po wydruku karty: pakuj według ekranu, nie według kartki.” Pozycje, które różnią się od wydruku, mają odznakę „zmienione po wydruku”. „Wszystko w koszyku” je pomija, żebyś sprawdził je w paczce według ekranu (możesz je odhaczyć osobno albo zgłosić brak). To tylko ostrzeżenie: „Spakowano” działa także bez ich odhaczania, a na przycisku widać wtedy „Sprawdź zmienione pozycje”. Kartę możesz wydrukować ponownie, gdy wolisz zbierać z kartki, ale nie musisz.

**Zamówienia „NIE PAKUJ” w sesji.** Gdy sesja przechodzi przez zamówienie, którego nie wolno pakować (czerwone „NIE PAKUJ” albo żółte „uwaga” na liście po lewej), pomija je i otwiera następne. Nad otwartym zamówieniem pojawia się wtedy bursztynowy pasek „Pominięte: … Teraz otwarte: …, pakuj normalnie.”: wymienia pominięte zamówienia z powodem (odłóż ich koszyki) i mówi, które zamówienie masz teraz przed sobą. Pasek nie dotyczy otwartego zamówienia. Żeby zobaczyć, co jest w pominiętym, kliknij je na liście: otworzy się podgląd z pozycjami, ramką „Brakuje, nie pakuj” i powodem blokady u góry. W podglądzie przyciski pakowania są wyłączone i nie ma nadania przesyłki; decyzję o braku podejmuje biuro na karcie zamówienia (link „Karta zamówienia” w nagłówku). Przy otwartym podglądzie (także już spakowanego zamówienia) możesz od razu zeskanować kartę albo koszyk kolejnego zamówienia: otworzy się ono tak, jak przy pustym stanowisku, bez zamykania podglądu ✕.

### Zamówienie pakuje inna osoba: „Przejmij zamówienie”

Na koncie w trybie PRACA jedno zamówienie pakuje naraz jedna osoba. Gdy otwierasz zamówienie, które ktoś inny ma otwarte w oknie pakowania, zobaczysz komunikat „SD 48213: pakuje je Anna od 15:28” (imię osoby i godzina otwarcia jej okna) i przycisk **„Przejmij zamówienie”** przy komunikacie i przy tym zamówieniu na liście z lewej. Nie trzeba czekać 30 minut.

1. Kliknij „Przejmij zamówienie”. Kompletor zapyta: „Pakuje je Anna od 15:28. Przejąć?”.
2. Przejmij tylko wtedy, gdy ta osoba już go nie pakuje (zostawiła okno otwarte, poszła do innej paczki, zmieniła stanowisko). Jeśli pakuje, kliknij „Nie, zostaw” i odłóż kartę.
3. Po „Tak, przejmij” zamówienie otwiera się u Ciebie. Odhaczenia pozycji i gabaryt zaczynasz od nowa (były tylko na ekranie tamtej osoby), a braki „Na półce nie było” zgłoszone wcześniej zostają w zamówieniu, w ramce „Brakuje”.

Okno osoby, od której przejęto zamówienie, nic już nie zapisze: „Spakowano”, „Nie spakowano” i „Na półce nie było” pokażą komunikat „przejęte przez Bartek o 15:41 … Zamknij okno”. Dzięki temu zamówienie nie spakuje się dwa razy (jeden rozchód, jedna faktura). Gdy dwie osoby klikną „Przejmij” w tej samej chwili, przejmuje jedna, a druga dostaje nowe pytanie o tę osobę.

Przejęcie zostaje w historii zamówienia (karta zamówienia → Historia): „Pakowanie przejęte od: Anna (pakowanie od 15:28)”, autor wpisu to osoba, która przejęła, a czas wpisu to godzina przejęcia. Okno otwarte ponad 30 minut przejmuje się nadal samo, bez pytania; w historii jest wtedy „Pakowanie przejęte z porzuconego okna”.

Ta sama osoba w drugiej karcie przeglądarki albo na drugim komputerze nie jest blokowana: wraca do swojego okna. Komunikat „pakuje je” oznacza więc zawsze inne konto. Na koncie w trybie podglądu (pakowanie próbne) blokady nie ma wcale.

**Kto może przejąć:** osoba z uprawnieniem „Stanowisko pakowania: »Przejmij zamówienie«, które pakuje inna osoba” (`pakowanie.przejecie`). Mają je role Magazyn i Właściciel. Właściciel zmienia to w Ustawienia → Zespół i dostęp → Użytkownicy i uprawnienia → „Szczegóły” przy osobie, grupa „Magazyn i pakowanie”. Osoba bez tego uprawnienia widzi sam komunikat („Przejąć je może osoba z uprawnieniem do przejmowania zamówień”) i czeka, aż okno zwolni się po 30 minutach od otwarcia. Osobie, której dokładasz „Stanowisko pakowania” poza rolą Magazyn, zaznacz też przejmowanie, jeśli ma je mieć.

## Czego ten ekran nie robi

- Nie przypisuje półek: półka jest polem produktu (Produkty → karta produktu).
- Nie pilnuje kartonów ani zdjęcia paczki po spakowaniu (w BaseLinkerze są w ustawieniach asystenta pakowania).
- Produkty nie mają kodów kreskowych do skanowania pozycji: pozycje potwierdzasz dotykiem.
- Nie ustawia „Wysłane” zamówieniom kont w trybie podglądu (status prowadzi tam BaseLinker albo sklep).
- Nie zmienia statusu zamówienia po zwrocie ani po nieudanym doręczeniu (tylko powiadomienie przy włączonym przełączniku); nie powiadamia o paczce, która długo czeka w punkcie albo po awizo (stan widać w historii zamówienia).
- Zakładka „Czekają na etykietę” nie ma jeszcze listy; etykietę tworzy „Utwórz przesyłkę” po spakowaniu (zobacz [Przesyłki](przesylki.md)).
