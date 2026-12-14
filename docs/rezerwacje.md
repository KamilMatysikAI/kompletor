# Rezerwacje

Jak Kompletor liczy dostępny towar, kiedy rezerwuje go dla zamówienia, kiedy rezerwację zwalnia i co robi, gdy towaru brakuje.

## Wzór

**Fizycznie − zarezerwowane = dostępne.**

- **Fizycznie:** tyle sztuk (albo gramów) jest na półce według Kompletora.
- **Zarezerwowane:** tyle jest odłożone dla zamówień, które jeszcze nie wyszły.
- **Dostępne:** tyle możesz jeszcze sprzedać. Nigdy mniej niż 0.

Ten wzór widzisz na karcie produktu: Produkty → produkt.

Skąd bierze się stan fizyczny:

- na starcie z magazynu wFirmy przy imporcie katalogu albo, bez wFirmy, ze stanu w kanale przy pobraniu ofert,
- spada, gdy zamówienie dostaje fakturę (w trybie „Tylko podgląd”: fakturę wystawioną w BaseLinkerze),
- bez wFirmy zmieniasz go ręcznie: „Korekta stanu” na karcie produktu.

Z wFirmą stan fizyczny to lustro magazynu wFirmy: system czyta stany towarów co 2 minuty (po fakturze tego towaru) i cały magazyn co noc, tylko odczytem. Dostawa przyjęta w wFirmie podnosi stan w Kompletorze przy najbliższym odczycie.

## Kiedy powstaje rezerwacja

Od razu, gdy Kompletor odczyta zamówienie ze sklepu. Także gdy zamówienie jest **nieopłacone**.

- Każda pozycja rezerwuje tyle, ile jest dostępne. Czego brakuje, trafia na listę braków.
- Zestaw rezerwuje się tylko w całości: z każdego składnika tyle, ile potrzeba na pełne zestawy.
- Produkt bez stanu (na przykład e-book) niczego nie rezerwuje.
- Zamówienie, które przy pierwszym odczycie jest już anulowane, niczego nie rezerwuje.

## Kiedy rezerwacja gaśnie

- **Zużyta:** zamówienie dostało fakturę. Towar schodzi ze stanu fizycznego, a rezerwacja znika z zarezerwowanych.
- **Zwolniona:** zamówienie anulowano w sklepie albo minął termin płatności (niżej). Towar wraca do dostępnych.
- **Zmniejszona:** klient albo obsługa zmniejszyła ilość w sklepie. Najpierw zamyka się brak, potem zwalnia rezerwacja.

## Płatność

| Płatność | Status w Kompletorze | Terminy |
|---|---|---|
| Opłacone | Do realizacji | brak |
| Za pobraniem | Do realizacji (pobranie liczy się jak opłacone) | brak |
| Nieopłacone albo opłacone częściowo | Nowe | przypomnienie i zwolnienie rezerwacji |

Terminy dla nieopłaconego zamówienia liczą się od chwili złożenia zamówienia w sklepie, w dniach roboczych. Dni robocze to poniedziałek do piątku bez polskich świąt.

| Ustawienie | Domyślnie |
|---|---|
| Tryb normalny: przypomnienie | po 2 dniach roboczych |
| Tryb normalny: zwolnienie rezerwacji | po 5 dniach roboczych |
| Tryb sezonowy: przypomnienie | po 1 dniu roboczym |
| Tryb sezonowy: zwolnienie rezerwacji | po 3 dniach roboczych |
| „Brakuje wszystkiego”: oczekiwanie | 3 dni robocze |

Co się dzieje:

- **Przypomnienie:** w trybie „Tylko podgląd” Kompletor tylko zapisuje „wysłałbym mail »Brak płatności«”. Maila nie wysyła.
- **Zwolnienie:** po terminie Kompletor zwalnia rezerwację i oznacza zamówienie u siebie jako anulowane. W sklepie zamówienie zostaje bez zmian. Dotyczy to tylko zamówień, za które klient nic nie wpłacił.
- **Częściowa wpłata po terminie:** gdy klient zapłacił część kwoty (sklep zgłosił niedopłatę) albo na karcie zamówienia jest zapisana wpłata lub dopłata, Kompletor po terminie zamówienia nie anuluje. Zamówienie trafia do „Do wyjaśnienia” (widać je też w „Wymaga działania” i na Pulpicie) z powodem „niedopłata po terminie: klient wpłacił X z Y (dopłata albo anulowanie i zwrot wpłaty)”, a gdy części towaru brakuje, z dopiskiem „brak części towaru”. Rezerwacje zostają takie, jakie były (brakujące pozycje są na liście braków). Co zrobić:
  - klient dopłacił: po wpłacie w sklepie Kompletor sam zdejmuje ten powód; gdy był jedynym powodem, zamówienie wychodzi z „Do wyjaśnienia” i idzie do realizacji. Wpłatę spoza sklepu potwierdzasz na karcie zamówienia: sekcja „Płatność” → „Oznacz jako opłacone” (to samo dzieje się wtedy z powodem);
  - klient rezygnuje: anuluj zamówienie (karta zamówienia → „Więcej” → „Zmień status…” → „Anulowane”), zwróć mu pieniądze w banku i zapisz zwrot na karcie: sekcja „Płatność” → „Zwrot wpłaty”. Anulowanie zamówienia z wpłatą zakłada alert „Zwrot wpłaty klienta po anulowaniu” z kwotą (Pulpit, powiadomienia); zapis zwrotu całej wpłaty go zamyka;
  - czekasz dalej na dopłatę: „Wyjaśnione” daje zamówieniu nowy termin płatności liczony od tej chwili; gdy minie bez pełnej wpłaty, zamówienie znów trafi do „Do wyjaśnienia”.
  Sklep, który nie podaje kwoty wpłaty (np. Shoper), daje powód „klient wpłacił część kwoty (kwota w sklepie)”.
- **Częściowa wpłata po przyjęciu zamówienia:** gdy sklep zgłosi wpłatę części kwoty później, Kompletor zapisuje ją przy kolejnym odczycie: płatność „opłacone częściowo”, kwota (gdy sklep ją podaje: Allegro, PrestaShop, IdoSell, widać ją też na karcie w „Zapłacono X z Y”) i wpis „Częściowa wpłata w sklepie” w historii zamówienia. Częściowo opłacone trzyma towar do zwykłego terminu: jeśli towar wrócił już do sprzedaży po nieudanej płatności online, Kompletor rezerwuje go od nowa (czego nie ma, idzie na listę braków). Opłaconego zamówienia odczyt sklepu nie cofa, a wpłat zapisanych na karcie nie zmienia. Częściowa wpłata do zamówienia anulowanego daje alert „Płatność po anulowaniu” z kwotą (pieniądze do zwrotu albo przywrócenie zamówienia); kolejna wpłata daje nowy alert z nową kwotą. Gdy klient dopłaci do pełnej kwoty zamówienia anulowanego po terminie, zamówienie wraca do realizacji, a alert o zwrocie się zamyka.
- **Przelew tradycyjny:** ma te same terminy co płatność online. Wpłatę z wyciągu zapisuje człowiek („Oznacz jako opłacone” albo dopłata na karcie); zamówienie bez zapisanej wpłaty zostanie po terminie anulowane jak każde nieopłacone, więc przed terminem sprawdź wyciąg.
- Płatność i anulowanie zawsze wygrywają z terminem: opłacone zamówienie terminów już nie ma.
- Klient zapłacił po zwolnieniu? Kompletor rezerwuje towar od nowa. Jeśli go nie ma, zamówienie trafia do „Do wyjaśnienia” z powodem „opłacone po anulowaniu”.

**Nieudana albo nieukończona płatność online** (bramka odrzuciła BLIK albo kartę albo klient nie dokończył płatności w bramce, np. PayU, PayPo, BLIK; dziś rozpoznaje to sklep WooCommerce): towar czeka tylko tyle godzin, ile ustawisz w Ustawienia → Magazyn i strefy → Zasady rezerwacji, karta „Nieudana płatność online” (domyślnie 2 godziny od złożenia zamówienia, także w weekend). Potem towar wraca do sprzedaży, ale zamówienie zostaje „Nowe, nieopłacone” i nie jest anulowane ani w Kompletorze, ani w sklepie. Czeka na płatność do zwykłego terminu z tabeli wyżej, a dopiero po nim jest anulowane jak każde nieopłacone. Gdy klient zapłaci, zamówienie idzie do realizacji i rezerwuje to, co jest na stanie, a resztę wpisuje na listę braków. Gdy klient wybierze przelew tradycyjny, towar wraca do zamówienia od razu. Termin liczy się od złożenia zamówienia, nie od chwili, w której płatność się nie udała. Zamówienie, za które klient wciąż płaci w bramce („Oczekujące na płatność”), trzyma towar co najmniej 1 godzinę od złożenia, nawet gdy ustawisz krócej (także 0), żeby nikt nie kupił go w trakcie płacenia; płatność odrzucona przez bramkę tej granicy nie ma. Wyjątek: zamówienie anulowane w sklepie, a potem przywrócone, liczy termin od chwili przywrócenia. Zamówienie opłacone częściowo trzyma towar do zwykłego terminu. Na karcie zamówienia w sekcji „Płatność” widać, kiedy towar wróci (albo wrócił) do sprzedaży. Pozycji takiego zamówienia nie zmienisz z karty, dopóki nie przyjdzie wpłata.

Które zamówienia ze sklepu WooCommerce to dotyczy, Kompletor rozpoznaje po metodzie płatności, nie po jej nazwie: każda metoda poza przelewem tradycyjnym, czekiem i pobraniem to bramka online (także każda nowa wtyczka płatności). Krótki termin dostaje zamówienie z bramką online w statusie „Nieudane” (bramka odrzuciła płatność) albo „Oczekujące na płatność” (klient nie dokończył płatności). Zamówienie z bramką online w statusie „Wstrzymane” przez pierwsze 2 godziny czeka zwykły termin: tak sklep oznacza wpłatę, którą bramka dopiero potwierdza (pieniądze mogły już wyjść od klienta). Bramka, która przyjęła wpłatę, potwierdza ją zwykle w kilka minut, a wtyczki bramek (np. PayU) ustawiają „Wstrzymane” także przy płatności rozpoczętej i porzuconej. Dlatego zamówienie, które po 2 godzinach w „Wstrzymane” dalej nie ma wpłaty, Kompletor traktuje jak nieudaną płatność online: towar wraca do sprzedaży, zamówienie zostaje „Nowe, nieopłacone” do zwykłego terminu anulowania, a klient dostaje rano pytanie o płatność. Te 2 godziny liczą się od złożenia zamówienia (gdy było „Wstrzymane” od początku) albo od chwili, w której Kompletor zobaczył zmianę na ten status; gdy w karcie „Nieudana płatność online” ustawisz dłuższy termin trzymania towaru, obowiązuje ten dłuższy. Sprawdza to automat terminów co kilka minut, gdy po upływie tych 2 godzin udał się już odczyt zamówień ze sklepu (przy przerwie w odczycie sklepu zamówienie czeka, żeby klient, który zapłacił, nie dostał pytania o płatność); w historii zamówienia jest wpis „Nieudana płatność online w sklepie”. Wpłata przed tym czasem niczego nie zmienia. Gdy zamówienie przejdzie w ten status po zwolnieniu towaru, towar wraca do zamówienia jak przy przelewie tradycyjnym, a w historii jest wpis „Bramka płatności potwierdza wpłatę”. Zamówienie założone ręcznie w panelu sklepu bez metody płatności też czeka zwykły termin.

Co widać: na liście zamówień przy takim zamówieniu stoi „zwolni towar …” (do kiedy towar czeka), a po tym czasie „towar wrócił do sprzedaży, czeka na płatność do …”. Na karcie zamówienia sekcja „Płatność” pokazuje to samo, a w historii zamówienia jest wpis „Nieudana płatność online w sklepie” i „Towar zwolniony”.

**Pytanie o płatność następnego dnia.** Zamiast zwykłego przypomnienia po dniach roboczych klient dostaje rano (o 9:00) mail „Nieudana płatność online”: pytanie, czy był problem z płatnością, i dane do zwykłego przelewu (odbiorca, numer rachunku, kwota, tytuł „Zamówienie <numer ze sklepu>”). Liczbę dni ustawiasz w tej samej karcie „Nieudana płatność online”, pole „Zapytaj o płatność po … dni” (domyślnie 1, od 1 do 7; dni kalendarzowe od złożenia zamówienia). Gdy 9:00 tego dnia już minęła w chwili, w której Kompletor dowiaduje się o nieudanej płatności (bramka odrzuciła płatność dopiero po kilku dniach, przerwa w odczycie sklepu, polecenie przeliczenia starych zamówień), pytanie wychodzi najbliższego ranka o 9:00, nigdy od razu. Gdy to rano nie wypada przed terminem anulowania, zostaje zwykłe przypomnienie, a gdy i jego termin już minął, przypomnienia nie ma (do anulowania zostaje mniej niż do rana). Gdy towar już wrócił do sprzedaży, mail mówi, że towar nie jest zarezerwowany i zamówienie zostanie zrealizowane z tego, co będzie dostępne po wpłacie. Gdy klient zapłaci albo wybierze przelew tradycyjny przed tą godziną, pytanie nie wychodzi (przy przelewie tradycyjnym wraca zwykłe przypomnienie). Numer rachunku i pełna nazwa firmy biorą się z Ustawienia → Dokumenty i faktury → Dane firmy; bez któregokolwiek klient dostaje zamiast pytania zwykły „Brak płatności” w tym samym terminie, a biuro widzi informację w karcie „Nieudana płatność online” w Zasadach rezerwacji i w podglądzie akcji. Zamówienie opłacone częściowo dostaje zwykłe przypomnienie w zwykłym terminie. Treść maila zmienisz w Ustawienia → Komunikacja i poczta → Szablony maili, szablon „Nieudana płatność online”. Maile wychodzą tylko wtedy, gdy wysyłka poczty jest włączona ([Poczta](poczta.md)).

**Wpłata po zwolnieniu towaru.** Gdy klient zapłaci po tym, jak towar wrócił do sprzedaży (także po zwykłym terminie, gdy zamówienie było już anulowane jako nieopłacone), zamówienie idzie do realizacji i rezerwuje to, co jest na stanie; czego zabraknie, trafia na listę braków.

Zamówienia przyjęte przed wprowadzeniem tych zasad (otwarte, nieopłacone, w sklepie w statusie „Nieudane”) poprawia jednorazowo polecenie `cien nieudane-platnosci-woo --firma <firma>`: dostają krótki termin liczony od złożenia (gdy już minął, towar wraca do sprzedaży od razu) i pytanie o płatność. Bez `--wykonaj` niczego nie zapisuje, powtórzone niczego nie zmienia. Założenie polecenia: status „Nieudane” w sklepie WooCommerce nadaje tylko bramka płatności online (przelew tradycyjny czeka w statusie „Wstrzymane”). Kompletor nie przechowuje identyfikatora metody płatności, więc wynik podaje przy każdym numerze metodę według tytułu z zamówienia, datę złożenia i wiek w dniach: przelewy i pobrania z ręcznie ustawionym „Nieudane” odsiej przed `--wykonaj`. Zapis wymaga świeżego odczytu sklepu: gdy ostatni udany odczyt zamówień konta jest starszy niż 15 minut (`--maks-wiek-minuty`), wynik ostrzega, a `--wykonaj` niczego nie zapisuje. Uruchom je, gdy konto sklepu jest jeszcze w trybie „Tylko podgląd”, co najmniej dobę przed włączeniem wysyłki poczty: przypomnienia starych zamówień zapiszą się wtedy jako „wysłałbym” i nie wyjdą.

Zamówienia przyjęte jako „Oczekujące na płatność” z bramką online, zanim Kompletor dawał im krótki termin, poprawia jednorazowo polecenie `cien platnosci-w-toku-woo --firma <firma>`: dostają krótki termin od złożenia (gdy już minął, towar wraca do sprzedaży od razu) i pytanie o płatność najbliższego ranka o 9:00 (przy włączonej wysyłce poczty mail wychodzi naprawdę). Bez `--wykonaj` niczego nie zapisuje, powtórzone niczego nie zmienia. Zamówienia bez metody płatności pomija. Metodę podaje według tytułu z zamówienia, z datą złożenia i wiekiem: przelew tradycyjny z ręcznie ustawionym „Oczekujące na płatność” odsiej przed `--wykonaj`. Takie zamówienia wskaż w `--pomin <numer,numer>` (numery z raportu na sucho), a polecenie zostawi je bez zmian. Konta w trybie pracy polecenie domyślnie pomija i wypisuje osobno: tam zapis planuje prawdziwy mail do klienta, więc wymaga dodatkowo `--takze-w-pracy`. Zapis wymaga świeżego odczytu sklepu, jak wyżej (`--maks-wiek-minuty`, domyślnie 15).

Zamówienia z bramką online w statusie „Wstrzymane”, przyjęte, zanim Kompletor liczył te 2 godziny, poprawia jednorazowo polecenie `cien potwierdzanie-online-woo --firma <firma>` (w kontenerze: `kompletor cien potwierdzanie-online-woo --firma <firma>`). Kandydatów bierze z bazy (otwarte, nieopłacone, w sklepie „Wstrzymane”), a metodę płatności sprawdza świeżym odczytem każdego zamówienia ze sklepu (tylko odczyt), więc przelewu tradycyjnego w „Wstrzymane” nie rusza. Zamówienie starsze niż 2 godziny od złożenia od razu liczy się jak nieudana płatność online (towar wraca do sprzedaży, pytanie o płatność najbliższego ranka o 9:00 zwykłą drogą przypomnień); młodsze dostaje tylko początek liczenia i automat terminów oznaczy je po progu. Samo polecenie maili nie wysyła. Bez `--wykonaj` niczego nie zapisuje, powtórzone niczego nie zmienia. `--pomin <numer,numer>` zostawia wskazane zamówienia bez zmian. Konta w trybie pracy polecenie domyślnie pomija (bez odczytu sklepu) i wypisuje osobno: tam zapis planuje prawdziwy mail do klienta, więc wymaga dodatkowo `--takze-w-pracy`.

## Ostrzeżenie przed anulowaniem nieopłaconego

Wpłata przelewem tradycyjnym nie przychodzi sama ze sklepu: ktoś z biura musi ją oznaczyć. Żeby zamówienie, za które klient już zapłacił, nie anulowało się po cichu, Kompletor pokazuje biuru nieopłacone zamówienia, którym termin anulowania wypada wkrótce.

- **Co trafia na listę:** zamówienia „Nowe”, bez żadnej wpłaty, którym termin płatności mija w ciągu progu (domyślnie 1 dzień roboczy, czyli o tej samej godzinie następnego dnia roboczego; w piątek obejmuje to też zamówienia z terminem w sobotę, niedzielę i poniedziałek do tej godziny). Lista jest ułożona od najbliższego terminu i pokazuje numer zamówienia, kwotę, sposób płatności i termin.
- **Gdzie to widać:** na Pulpicie, w bloku „Nieopłacone, anulują się w ciągu …” pod kafelkami „Do zrobienia teraz” (najbliższe 10 zamówień, link do karty i przycisk „Oznacz jako opłacone”; blok znika, gdy lista jest pusta albo próg to 0), oraz w Zamówienia → „Wymaga działania”, gdzie przy takim zamówieniu stoi powód „anuluje się samo po terminie płatności”. Licznik „Wymaga działania” w menu je liczy.
- **Czego na liście nie ma:** zamówień opłaconych częściowo (mają swój powód w „Wymaga działania”), zamówień z nieudaną płatnością online, którym towar już wrócił do sprzedaży (klient dostał pytanie o płatność, to osobna ścieżka), i zamówień z terminem dalej niż próg.
- **Co zrobić:** sprawdź wpłatę na rachunku. Jeśli klient zapłacił, kliknij „Oznacz jako opłacone” w bloku na Pulpicie albo na karcie zamówienia w sekcji „Płatność” (to ta sama akcja; potrzebne uprawnienie „Ręczne «Oznacz jako opłacone»”, które rola Biuro dostaje od właściciela w ustawieniach zespołu; bez niego przycisk jest wyłączony z podpowiedzią). Po zapisie otwiera się karta zamówienia. Jeśli nie zapłacił, nic nie rób: po terminie zamówienie anuluje się samo.
- **Powiadomienie:** w dzień roboczy od 8:00 biuro dostaje jedno powiadomienie z numerami zamówień z listy (grupa „Inne” w Ustawienia → Komunikacja i poczta → Powiadomienia). Tego samego dnia nie przychodzi drugie, także gdy na liście pojawi się kolejne zamówienie; następnego dnia roboczego przychodzi nowe, a poprzednie się zamyka. Gdy lista jest pusta, powiadomienia nie ma, a otwarte się zamyka.
- **Próg:** Ustawienia → Magazyn i strefy → Zasady rezerwacji → karta „Ostrzeżenie przed anulowaniem”, pole „Ostrzeż biuro na … dni roboczych” (od 0 do 30). 0 wyłącza listę i powiadomienie.

## Tryb sezonowy

Krótsze terminy na czas dużego ruchu, na przykład przed świętami. Włączasz go w Ustawienia → Magazyn i strefy → Zasady rezerwacji.

Tryb obowiązuje zamówienia przyjęte **po** przełączeniu. Zamówienia przyjęte wcześniej zachowują swoje terminy, chyba że skrócisz je w bloku „Nieopłacone już złożone” (niżej). Po przełączeniu na tryb z krótszym zwolnieniem ta lista otwiera się sama.

Każde ustawienie przyjmuje od 0 do 30 dni roboczych. Przypomnienie nie może być później niż zwolnienie. Każda zmiana trafia do historii zmian na tym samym ekranie.

## Krótsze terminy dla nieopłaconych już złożonych

Zmiana zasad liczy nowe terminy tylko zamówieniom przyjętym po zapisie. Gdy skracasz zwolnienie rezerwacji, żeby towar szybciej wrócił do sprzedaży, starsze nieopłacone zamówienia dalej trzymałyby go do starego terminu. Dlatego pod formularzem zasad jest blok „Nieopłacone już złożone”.

- **Kiedy się pokazuje:** po zapisie, który skraca obowiązujące zwolnienie rezerwacji (mniej dni w bieżącym trybie albo przełączenie na tryb dużego ruchu z krótszym zwolnieniem), lista otwiera się sama. Możesz ją też otworzyć w każdej chwili przyciskiem „Sprawdź, które skrócą terminy”. Nic się nie zmienia, dopóki nie klikniesz „Skróć terminy”.
- **Co jest na liście:** zamówienia „Nowe”, nieopłacone, bez żadnej wpłaty, którym obecne zasady dają wcześniejszy termin anulowania. Przy każdym widać numer, datę złożenia, stary i nowy termin oraz ile sztuk trzyma. Każde zamówienie możesz odznaczyć, wtedy zachowa stary termin.
- **Klient dostał już termin na piśmie:** gdy przypomnienie o płatności już wyszło, klient ma w mailu datę, do której ma zapłacić. Skrócenie anulowałoby zamówienie przed tą datą, a drugiej wiadomości z nowym terminem nie wysyłamy. Takie zamówienia mają oznaczenie „klient dostał termin DD.MM” i są na liście domyślnie odznaczone. Zaznacz je tylko świadomie, na przykład gdy wiesz, że klient nie zapłaci.
- **Zamówienia bez towaru:** zamówienie, które nie trzyma żadnej sztuki (0 szt., na przykład po nieudanej płatności online towar już wrócił do sprzedaży), też jest domyślnie odznaczone: skrócenie nic nie zwolni, a klient straci czas na dopłatę.
- **Jak liczymy nowy termin:** od złożenia zamówienia w kanale, według obecnych zasad razem z obecnym trybem (zwykły albo dużego ruchu). Termin nigdy się nie wydłuża, więc wyłączenie trybu dużego ruchu niczego nie przedłuża. Skrócone zamówienie liczy się dalej w obecnym trybie. Przypomnienie o płatności przesuwa się tak samo (tylko wcześniej, nigdy po nowym terminie anulowania), a wysłane przypomnienie zostaje. Po nieudanej płatności online pytanie o płatność dalej wychodzi rano, nie o dowolnej porze.
- **Dzień zapasu:** zamówienie zawsze dostaje co najmniej jeden dzień roboczy od chwili skrócenia, żeby klient z przelewem w drodze zdążył. Zamówienia, które według nowych zasad są już po terminie, mają oznaczenie „po terminie”: bez wpłaty anulują się po tym dniu zapasu, u nas i w sklepie, tak jak każde nieopłacone po terminie. Przy progu ostrzeżenia co najmniej 1 dzień roboczy trafią też na listę „Ostrzeżenie przed anulowaniem” (wyżej).
- **Czego nie zmieniamy:** zamówień opłaconych częściowo, z wpłatą zapisaną na karcie, z fakturą w drodze i z terminem liczonym od innej chwili niż złożenie (przywrócone po anulowaniu, pobranie zmienione na nieopłacone, nowy termin po wyjaśnieniu). Ich liczbę widać w jednej linii pod listą.
- **Ślad:** każde skrócenie trafia do historii zamówienia (wpis „Terminy płatności skrócone do bieżących zasad rezerwacji”, ze starym i nowym terminem) i do dziennika zmian razem z osobą, która kliknęła. Ponowne kliknięcie niczego nie zmienia w zamówieniach już skróconych. Gdy ktoś zmieni zasady między podglądem a kliknięciem, Kompletor odmawia i prosi o ponowne sprawdzenie listy. Gdy zasady zmienią się w trakcie skracania, Kompletor przerywa: już skrócone zostają skrócone, reszta bez zmian, a komunikat prosi o ponowne sprawdzenie listy.
- **Kto może:** te same osoby, które mogą zmieniać zasady rezerwacji (uprawnienie do ustawień firmy).

## Brak towaru

Gdy pozycji nie da się zarezerwować w całości, brakująca część trafia na listę Braki towaru → „Brakuje”.

Lista „Brakuje” (menu → Braki towaru, adres `/braki`) pokazuje braki, o których da się jeszcze zdecydować, i domyślnie tylko przy zamówieniach otwartych (filtr „Zamówienia: także wysłane i anulowane” pokaże resztę). Braki paczek, które już wyszły, są na liście „Do zwrotu”. Domyślny widok to „po produkcie”: jeden wiersz na produkt z sumą braków, liczbą zamówień i podsumowaniem decyzji; kliknięcie wiersza otwiera ten produkt w widoku „po zamówieniu”. Wyszukiwarka szuka po nazwie produktu, SKU i numerze zamówienia; numer to ten ze sklepu albo marketplace'u (jak na liście zamówień), także na liście „Do zwrotu”. Osoba z uprawnieniem do decyzji o brakach zaznacza wiersze i wybiera decyzję („wyślij resztę”, „dośle później”, „poczekaj na towar”): w widoku po produkcie decyzja zapisuje się dla wszystkich zamówień z zaznaczonymi produktami, w widoku po zamówieniu dla zaznaczonych pozycji albo w samym wierszu. Każda pozycja zapisuje się osobno: gdy któraś odmówi (np. paczka już wyszła), reszta i tak się zapisze, a komunikat nad listą powie, ile się udało. „Zamień produkt” wymaga SKU zamiennika, więc jest tylko na karcie zamówienia. Licznik przy „Braki towaru” w menu liczy też braki „Do zwrotu”.

Zwolniony towar (na przykład po anulowaniu innego zamówienia) Kompletor sam przydziela czekającym brakom w tej kolejności:

1. pozycje oznaczone „dośle później”,
2. zamówienia opłacone i za pobraniem,
3. zamówienia nieopłacone.

W każdej grupie od najstarszego zamówienia. Przydział dotyczy zamówień przed zbieraniem (Nowe, Do realizacji).

Towar przyjęty na stan Kompletor przydziela sam po odczycie stanów. Gdy wiesz, że towar już jest, a nie chcesz czekać na następny odczyt, kliknij „Towar uzupełniony”:

- w ramce „Brakuje towaru” na karcie zamówienia ([Karta zamówienia](karta-zamowienia.md#towar-uzupelniony)): stan brakujących produktów tego zamówienia odczyta się od razu, a przydział pójdzie w tej samej kolejności co wyżej;
- przy produkcie na liście „Brakuje” (menu → Braki towaru, widok „po produkcie”, kolumna „Towar wrócił?”): stan tego produktu odczyta się od razu i trafi do wszystkich czekających zamówień w tej samej kolejności. Wynik przy produkcie mówi, ile zamówień dostało towar, ile nadal czeka i ile brakuje według wFirmy (albo Kompletora); zamówienia, które dostały towar, mają wpis „przydział dostawy” w historii. Zamówienia z tym brakiem, które są już w zbieraniu, przydziału nie dostają (wynik podaje ich liczbę): tam towar dokłada „Towar uzupełniony” albo „Jednak jest w paczce” na stanowisku pakowania ([Pakowanie](pakowanie.md));
- w ramce „Brakuje, nie pakuj” na stanowisku pakowania: stan i od razu dołożenie do pakowanej paczki, przed starszymi zamówieniami czekającymi na ten sam produkt (jak „Jednak jest w paczce”).

Nad listą „Brakuje” zielony komunikat pojawia się tylko wtedy, gdy co najmniej jedno zamówienie dostało towar; wynik bez przydziału ma żółty komunikat, a szczegóły stoją w wierszu produktu.

Przycisk nie tworzy stanu i stan czytany z wFirmy mniej niż minutę temu bierze bez ponownego pytania wFirmy (wspólny limit zapytań z fakturami). Na karcie i liście „Brakuje” przycisk widzi osoba z uprawnieniem „Braki: decyzje”.

**„Brakuje wszystkiego”:** gdy zamówienie nie ma żadnej rezerwacji, Kompletor czeka na dostawę tyle dni roboczych, ile ustawisz (domyślnie 3). Potem zamówienie trafia do „Do wyjaśnienia”. Wartość 0 oznacza „od razu”.

**Przedsprzedaż:** brak produktu sprzedanego w przedsprzedaży ma plakietkę „Przedsprzedaż”. Zamówienie z takim brakiem nie dostaje terminu „brakuje wszystkiego” i nie trafia samo do „Do wyjaśnienia”. Czy czeka w całości, czy dostępna część wychodzi od razu, zależy od ustawienia firmy (niżej, „Zamówienie z przedsprzedażą”). Gdy towar wejdzie na stan, zamówienia zwalniają się same, od najstarszego. Opis produktu w przedsprzedaży: [Produkty, „Przedsprzedaż”](produkty.md#przedsprzedaż).

Braki z przedsprzedaży nie wliczają się do licznika „Braki towaru” ani do widoku „Wymaga działania”, bo nikt nie musi o nich decydować: towar po prostu jeszcze nie przyszedł. Pulpit i lista Braki towaru pokazują wszystkie braki, także te z przedsprzedaży.

## Zamówienie z przedsprzedażą

Ustawienia → Magazyn i strefy → Zasady rezerwacji → karta „Zamówienie z przedsprzedażą”. Dotyczy produktów z włączoną przedsprzedażą (karta produktu). Do wyboru są dwa tryby:

- **„Czeka całe zamówienie.”** (domyślny) Paczka wychodzi dopiero, gdy towar z przedsprzedaży wejdzie na stan. Jedna paczka, jeden koszt wysyłki.
- **„Wyślij od razu to, co jest.”** Dostępne pozycje wychodzą od razu, a przedsprzedaż dośle się osobną paczką. Druga paczka to dodatkowy koszt wysyłki po stronie firmy. Nie dotyczy zamówień za pobraniem: te zawsze czekają w całości.

Zasada wspólna dla obu trybów: zamówienie z otwartym brakiem z przedsprzedaży nie idzie do zbierania ani pakowania, dopóki towar nie wejdzie na stan albo brak nie zostanie przeniesiony do osobnej paczki (dosyłki). Wyjątek: obsługa wybrała na tej pozycji decyzję „Wyślij resztę”. Wtedy reszta wychodzi, a za brakujący towar klient dostaje zwrot pieniędzy albo mniejsze pobranie, tak jak przy zwykłym braku.

**Jak działa „Wyślij od razu to, co jest”:** do ok. 30 sekund po przyjęciu albo opłaceniu zamówienia Kompletor sam wydziela dosyłkę. Wszystkie pozycje czekające na towar z przedsprzedaży trafiają do jednej dodatkowej paczki (numer zamówienia z dopiskiem „#dosle-2”), a reszta zamówienia idzie od razu do pakowania. Dosyłka czeka na towar i sama idzie do pakowania po dostawie. Dosyłka ma własną fakturę i własną etykietę.

**Kiedy Kompletor nie dzieli zamówienia**, mimo trybu „Wyślij od razu to, co jest”: zamówienie czeka wtedy w całości, a powód widać na karcie zamówienia w ramce „Czeka na towar z przedsprzedaży” („Dlaczego czeka: …”). Tak jest, gdy:

- konto sprzedaży jest w podglądzie, a nie w trybie pracy;
- zamówienie jest już w zbieraniu albo pakowaniu;
- zamówienie nie jest opłacone (po wpłacie podzieli się samo, do ok. 10 minut);
- zamówienie jest za pobraniem;
- zamówienie pochodzi z Empiku;
- zamówienie ma fakturę wystawioną poza Kompletorem (z BaseLinkera);
- w zamówieniu nie ma nic do wysłania od razu (wszystko czeka na towar);
- w zamówieniu jest też zwykły brak towaru (najpierw decyzja o tym braku);
- pozycja pochodzi z zamiany produktu;
- zamówienie ma rabat na całość liczony dopiero na fakturze (ceny pozycji są sprzed rabatu): po podziale fakturę zamówienia i dosyłki trzeba by wystawić ręcznie, a bez podziału faktura idzie sama.

**Anulowanie zamówienia z dosyłką:** dosyłka, która nie weszła jeszcze do zbierania, anuluje się razem z zamówieniem głównym. Dosyłka już w zbieraniu albo pakowaniu trafia do „Do wyjaśnienia” z powodem „Zamówienie główne anulowane: zdecyduj, co z dosyłką.” Tak samo, gdy anulowanie czekało na fakturę w drodze: dosyłka zmienia się w chwili, gdy anulowanie się wykona.

Tryb możesz zmienić dla jednego zamówienia na jego karcie ([Karta zamówienia](karta-zamowienia.md)). Ustawienie firmy obowiązuje pozostałe zamówienia.

**Sklep i numer przesyłki dosyłki:** status w sklepie ma tylko zamówienie główne. Numer nadania dosyłki trafia do kanału tak, jak opisano w [Przesyłkach](przesylki.md#dosyłka-przedsprzedaży). Osobnego maila do klienta o drugiej paczce jeszcze nie ma ([Co jeszcze nie działa](co-jeszcze-nie-dziala.md)).

## „Do wyjaśnienia”

Tu trafiają zamówienia, których Kompletor nie rozstrzyga sam. Każde ma zapisany powód, na przykład:

- oferta bez powiązania z produktem,
- nieznana metoda dostawy (żadna reguła przewoźnika jej nie rozpoznała),
- status w sklepie cofnął się (na przykład z wysłanego na nowe),
- brak wszystkich pozycji po terminie oczekiwania,
- opłacone po anulowaniu, a towaru już nie ma,
- sklep nie zna już zamówienia.

Rezerwacje zamówienia „Do wyjaśnienia” zostają bez zmian. W tej wersji panel nie ma przycisku zamknięcia sprawy.

## Stan wysyłany do sklepu

Do sklepu poszłoby: dostępne minus bufor bezpieczeństwa, podzielone przez liczbę sztuk w ofercie (na przykład oferta „2 sztuki”). Bufor widzisz w Ustawienia → Magazyn i strefy → Zasady rezerwacji. W tej wersji Kompletor ten stan tylko liczy i niczego do sklepu nie wysyła.

Produkt w przedsprzedaży dokłada do dostępnego swoją pulę (tryb puli: pula minus czekające zamówienia; tryb bez limitu: ustawiona liczba sztuk). Wzór: [Wysyłka stanów do sklepów](synchronizacja-stanow.md).

## Przykład

Dane fikcyjne. Sklep Przykładowy sprzedaje „Przyprawę Przykładową 100 g”. Tryb normalny, ustawienia domyślne. Na półce jest 10 sztuk.

| Krok | Fizycznie | Zarezerwowane | Dostępne | Braki |
|---|---|---|---|---|
| Start | 10 | 0 | 10 | 0 |
| Zamówienie A, opłacone, 3 szt. | 10 | 3 | 7 | 0 |
| Zamówienie B, nieopłacone, 5 szt., złożone w poniedziałek 16.11.2026 | 10 | 8 | 2 | 0 |
| Zamówienie C, opłacone, 4 szt.: rezerwuje 2, brakuje 2 | 10 | 10 | 0 | 2 |
| Środa 18.11: przypomnienie dla B („wysłałbym”) | 10 | 10 | 0 | 2 |
| Poniedziałek 23.11: B nadal nieopłacone, rezerwacja zwolniona | 10 | 5 | 5 | 2 |
| Przydział: brak C dostaje 2 szt. | 10 | 7 | 3 | 0 |
| Faktura dla A | 7 | 4 | 3 | 0 |

## Powrót do starszej wersji

Dotyczy tylko powrotu do wersji Kompletora sprzed zwalniania samego towaru przy nieudanej płatności online. Starsza wersja nie wie, że towar zamówienia był zwolniony: zamówienie „Nowe” bez rezerwacji poszłoby po wpłacie do realizacji bez towaru, a zmiana ilości w sklepie kończyłaby się błędem przy każdym odczycie. Dlatego przed powrotem przywróć rezerwacje poleceniem `przywroc-rezerwacje`. Polecenie działa dla jednej firmy, bez `--wykonaj` niczego nie zapisuje, a powtórzone niczego nie zmienia.

1. Na obecnej wersji zatrzymaj worker (wygasanie rezerwacji i odczyt zamówień ze sklepu). Jeśli to niemożliwe, zrób kroki 2–4 w jednym krótkim oknie.
2. Sprawdź listę: `npm run cien -- przywroc-rezerwacje --firma <slug>` (w obrazie Dockera: `node dist/cien.cjs przywroc-rezerwacje --firma <slug>`). Polecenie pokazuje numery zamówień, które dostaną rezerwację od nowa, zamówienia już zamknięte (zejdą im same znaczniki) i zamówienia, którym zejdzie tylko termin zwolnienia.
3. Wykonaj: to samo polecenie z `--wykonaj`. Każde zamówienie ze zwolnionym towarem w „Nowe” albo „Do wyjaśnienia” rezerwuje to, co jest na stanie, a resztę wpisuje na listę braków. Terminy zwolnienia znikają ze wszystkich zamówień. Błąd przy jednym zamówieniu nie zatrzymuje reszty; numer i powód zobaczysz w wyniku (kod wyjścia 1).
4. Sprawdź: ponowne polecenie bez `--wykonaj` pokazuje 0 zamówień, nocny audyt (niezmienniki) nie zgłasza naruszeń, a lista braków zawiera nowe pozycje.
5. Dopiero wtedy wdróż starszą wersję i włącz worker.
6. Jeśli wróciłeś do starszej wersji bez kroku 3: wdróż z powrotem obecną wersję, wykonaj krok 3 i wróć jeszcze raz.
7. Przed pierwszym takim powrotem sprawdź na stagingu, że starsza wersja startuje (`prisma migrate deploy`) przy bazie z migracją dodającą terminy zwolnienia, której starsza wersja nie ma w katalogu migracji. Kolumn i wpisu migracji nie usuwaj: starsza wersja ich nie czyta.
