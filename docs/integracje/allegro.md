# Allegro: połączenie, stany, statusy, numery nadania i Wysyłam z Allegro

> **Stan na 06.11.2026: przygotowane, sprawdzone na symulowanym koncie Allegro.** Nowe konto Allegro jest nieaktywne i nie pobiera zamówień. Po włączeniu konta aktywne reguły będą działać na zamówieniach Allegro zgodnie z ich warunkami. Tryb „Tylko podgląd” i zapis do Allegro pozostają osobnymi ustawieniami.

Ten opis jest dla osoby, która sprzedaje na Allegro i chce podłączyć konto do Kompletora bez terminala, a potem, gdy będzie gotowa, pozwolić Kompletorowi aktualizować stany ofert, status realizacji, numery nadania i nadawać paczki Wysyłam z Allegro (to samo, co robi BaseLinker albo inny system do zamówień).

## Gdzie to jest

| Co | Droga z menu | Adres | Kto widzi |
| --- | --- | --- | --- |
| Dodanie konta Allegro | **Ustawienia** → **Sprzedaż i kanały** → **Kanały sprzedaży** → przycisk **Dodaj sklep** → kafel **Allegro** | `/ustawienia/kanaly/nowy?platforma=allegro` | uprawnienie „Ustawienia” (rola właściciel) |
| „Połącz z Allegro”, stan połączenia | **Ustawienia** → **Sprzedaż i kanały** → **Kanały sprzedaży** → kliknij konto Allegro → sekcja **Połączenie z Allegro** | `/ustawienia/kanaly/ALLEGRO.<identyfikator>#allegro` | jak wyżej |
| Tryb konta (Tylko podgląd / Aktywny) | to samo konto → sekcja **Stan konta** | `/ustawienia/kanaly/ALLEGRO.<identyfikator>#stan` | jak wyżej |
| Wyłącznik zapisu i tabela „Statusy w sklepie” | to samo konto → sekcja **Zapis do sklepu** | `/ustawienia/kanaly/ALLEGRO.<identyfikator>#zapis` | jak wyżej |
| Utwórz przesyłkę Wysyłam z Allegro | **Zamówienia** → zamówienie z Allegro → sekcja **Przesyłka** → „Utwórz przesyłkę: Allegro A”, „…B”, „…C”; albo **Stanowisko** → „Spakowane” → gabaryt → „Utwórz przesyłkę” | karta zamówienia, stanowisko pakowania | uprawnienie do stanowiska pakowania |
| Anuluj przesyłkę, etykieta | ta sama sekcja **Przesyłka** (karta zamówienia i stanowisko): „Anuluj przesyłkę”, „Pobierz etykietę”, „Drukuj etykietę ponownie” | jak wyżej | jak wyżej |

## Połączenie konta krok po kroku

1. Na [stronie aplikacji Allegro](https://apps.developer.allegro.pl) otwórz istniejącą aplikację i skopiuj Client ID oraz Client Secret. Obsługujemy aplikacje z dostępem do przeglądarki i bez niego. Nie współdziel pary tokenów z innym programem, bo odświeżenie zużywa refresh token.
2. W Kompletorze: **Dodaj sklep** → **Allegro**, wklej klucze i kliknij **Zapisz konto**. Na ekranie konta w sekcji **Połączenie z Allegro** zaznacz komplet potrzebnych funkcji. Do etykiet wybierz **Nadawanie Wysyłam z Allegro**, a do numerów nadania **Status i numer nadania w zamówieniu**. Nowe konto jest nieaktywne, zapis pozostaje wyłączony.
3. Wybierz przycisk zgodny z typem aplikacji:
   - **Połącz w przeglądarce** dla aplikacji z dostępem do przeglądarki. W ustawieniach aplikacji Allegro dodaj dokładny adres przekierowania pokazany na ekranie konta: `https://<adres-panelu>/api/kanaly/allegro/callback`. Kliknij przycisk i zatwierdź konto sprzedawcy oraz zgody w Allegro. Wrócisz do Kompletora. Użyj tej samej przeglądarki i sesji użytkownika. Link jest ważny 15 minut.
   - **Połącz z Allegro** dla aplikacji bez przeglądarki. Otwórz otrzymany link, porównaj kod i kliknij „Zezwól”. Możesz też wpisać kod na innym urządzeniu. Ekran sam sprawdza wynik co kilka sekund.
4. Po zatwierdzeniu pojawi się „Połączone”. Dostęp zależy od funkcji zatwierdzonych w Allegro i trybu konta w Kompletorze. Tokeny odnawiają się automatycznie. Odmowa lub wygaśnięcie zachowuje dotychczasowe połączenie. Nowe rozpoczęcie zastępuje wcześniejsze czekanie, a „Anuluj” je przerywa. Tryby pracy i zgody na zapis ustawiasz osobno.

### Adres panelu dla połączenia w przeglądarce

Administrator ustawia w `.env` adres HTTPS panelu z nazwą domeny, np. `APP_PUBLIC_URL=https://kompletor.firma.pl`, zapasowo `PANEL_URL`. Bez ścieżki, parametrów i kotwicy. `APP_PUBLIC_URL` ma pierwszeństwo. `compose.yaml` przekazuje oba ustawienia do usługi `web`. Po zmianie odtwórz kontener `web` zgodnie z procedurą wdrożenia. Bez adresu połączenie w przeglądarce jest wyłączone z podanym powodem, a Device Flow nadal działa.

Adres przekierowania w Allegro musi być identyczny z pokazanym w Kompletorze. Dla sandboxa użyj aplikacji i adresów API/autoryzacji sandbox. [Oficjalny opis Allegro](https://developer.allegro.pl/tutorials/uwierzytelnianie-i-autoryzacja-zlq9e75GdIR) potwierdza typy aplikacji, edytowalny adres przekierowania i PKCE.

Administrator może uruchomić Device Flow także poleceniem na serwerze (wymaga aplikacji bez dostępu do przeglądarki):

```
docker compose exec web kompletor cien allegro-autoryzuj --konto <identyfikator konta> [--z-przesylkami] [--z-ofertami]
```

### Odnowienie dostępu

Dostęp (token) jest ważny ok. 12 godzin; Kompletor odnawia go sam przed końcem. Ekran konta pokazuje, kiedy ostatnio. Po wylogowaniu konta w Allegro albo po ok. 3 miesiącach bez użycia Allegro odrzuca dostęp: stan konta zmienia się na „Błąd”, sekcja Allegro pisze „Wymaga ponownego połączenia”, a Ty klikasz **Połącz ponownie z Allegro**.

## Zakresy uprawnień: do czego Kompletor ma dostęp

Przy „Połącz z Allegro” zaznaczasz funkcje. Kompletor prosi Allegro tylko o zakresy tych funkcji:

| Funkcja | Zakres Allegro | Domyślnie |
| --- | --- | --- |
| Odczyt zamówień | `allegro:api:orders:read` | zawsze |
| Odczyt przesyłek (Wysyłam z Allegro, podgląd) | `allegro:api:shipments:read` | tak |
| Odczyt ofert („Pobierz oferty”, przypisanie po SKU, EAN ze szczegółów oferty) | `allegro:api:sale:offers:read` | tak |
| Status i numer nadania w zamówieniu | `allegro:api:orders:write` | nie |
| Stany ofert | `allegro:api:sale:offers:read` + `allegro:api:sale:offers:write` | nie |
| Nadawanie Wysyłam z Allegro | `allegro:api:shipments:read` + `allegro:api:shipments:write` | nie |
| Wiadomości do kupujących (Centrum wiadomości) | `allegro:api:messaging` | nie |

Funkcje zapisu zaznaczasz świadomie. Nawet z takim zakresem Kompletor niczego w Allegro nie zmienia, dopóki konto ma tryb „Tylko podgląd” albo wyłączony zapis. Nowe połączenie **zastępuje** poprzednie, więc zaznacz komplet funkcji naraz; dotychczasowe połączenie działa, dopóki nie zatwierdzisz nowego. Ekran konta pokazuje, na co pozwala obecne połączenie („Kompletor może: …”). Zakres bierzemy z odpowiedzi Allegro, nie z prośby: przy połączeniu i przy każdym odświeżeniu tokena zapisujemy `scope`, który Allegro faktycznie przyznało (`ALLEGRO_TOKEN_SCOPE`, w tej samej rotacji co para tokenów), więc ekran pokazuje stan po stronie Allegro. Gdy Allegro nie zwróci zakresu, zostaje poprzedni.

Brak którejś zgody nie psuje reszty: przy tej jednej czynności Kompletor pokaże „konto nie ma zgody na funkcję …: połącz konto z Allegro ponownie z zaznaczoną funkcją”.

## Co Kompletor czyta i co zapisuje

Czyta zawsze (także w trybie „Tylko podgląd”): zamówienia z dziennika zdarzeń Allegro z danymi odbiorcy, oferty (gdy jest zgoda „Odczyt ofert”) i stan przesyłek Wysyłam z Allegro (gdy jest zgoda „Odczyt przesyłek”).

### Skąd Kompletor bierze SKU i EAN oferty Allegro

- **SKU** to **sygnatura oferty** (w Allegro: „Sygnatura” przy edycji oferty, w API pole `external.id`). Wpisuje ją sprzedawca. Oferty wystawione bez sygnatury (np. powiązane z towarem tylko w BaseLinkerze) przychodzą bez SKU.
- **EAN** to kod GTIN produktu, do którego oferta jest przypisana w katalogu Allegro (parametr „EAN (GTIN)”). Lista ofert Allegro go nie podaje, więc „Pobierz oferty” czyta szczegóły każdej oferty bez powiązania (jedno zapytanie na ofertę, tylko odczyt, ta sama zgoda „Odczyt ofert”). Na jedno pobranie najwyżej 200 ofert; resztę sprawdzi kolejne „Pobierz oferty”. Oferta, która ma już zapisany EAN albo powiązanie, nie jest odpytywana drugi raz. Gdy Allegro odpowie „za dużo zapytań”, sprawdzanie staje i wraca przy kolejnym pobraniu. Błąd jednej oferty jest w „Błędy pobrania” (sekcja „Oferty”).
- Oferta będąca zestawem kilku produktów albo z kilkoma różnymi EAN zostaje bez EAN: który towar to który, rozstrzygasz ręcznie.

**Oferta bez sygnatury:** po „Pobierz oferty” idź do **Łączenie ofert z produktami** → **„Podgląd: po EAN”**. Oferty z EAN-em, który ma dokładnie jeden aktywny produkt, są w „Połączy”. Oferty bez SKU i bez EAN są na liście „Bez pasującego produktu” z powodem; te przypisujesz ręcznie w „Do przypisania” albo z karty produktu (Powiązania → „Powiąż z ofertą”). Trwale pomaga też wpisanie sygnatury (SKU produktu) w ofercie w Allegro: przy kolejnym pobraniu oferta połączy się po SKU.

Zapisuje tylko przy włączonym zapisie, trybie „Aktywny” i zgodzie na daną funkcję:

| Co | Kiedy | Jak wygląda w Allegro |
|---|---|---|
| Stan oferty | Gdy zmieni się stan dostępny produktu. Spadek idzie od razu, wzrost po najbliższym odczycie zamówień (Allegro samo zdejmuje stan przy zakupie). Raz na dobę, w nocy, wszystkie oferty jeszcze raz. | Liczba sztuk w ofercie. Kompletor zmienia tylko liczbę sztuk i publikację: nie zmienia cen, opisów ani parametrów. Przy stanie 0 kończy ofertę, a gdy towar wróci, wznawia ofertę, którą sam zakończył (sekcja „Stan 0” niżej). |
| Status realizacji | Po zmianie statusu w Kompletorze, według tabeli „Statusy w sklepie” na ekranie konta. | Status w „Moja sprzedaż”: na przykład „W realizacji”, „Wysłane”, „Odebrane”. |
| Anulowanie nieopłaconego | Gdy rezerwacja nieopłaconego zamówienia wygaśnie po terminie. | Status realizacji „Anulowane”, ale tylko wtedy, gdy Allegro nadal nie widzi płatności. Opłacone w międzyczasie zamówienie zostaje bez zmian. |
| Numer nadania | Gdy przesyłka dostanie numer nadania albo gdy ktoś wpisze numer przy „Wysłane”. | Numer przesyłki w zamówieniu (kupujący widzi go w Allegro). Ten sam numer nie trafia do zamówienia dwa razy. Paczki Wysyłam z Allegro Allegro dopisuje samo, Kompletor tylko to sprawdza. |
| Przesyłka Wysyłam z Allegro | Po kliknięciu „Utwórz przesyłkę: Allegro A/B/C” (patrz niżej). | Przesyłka w „Wysyłam z Allegro” z etykietą. |

Domyślna tabela statusów: „Zbieranie” → W realizacji, „Do wysłania” → Do wysłania, „Do odbioru” → Do odbioru, „Wysłane” → Wysłane, „Odebrane” → Odebrane, „Anulowane” i „Anulowane: brak płatności w terminie” → Anulowane. Puste pole = tego przejścia nie wysyłamy.

### Stan 0: zakończenie i wznowienie oferty

Allegro nie przyjmuje liczby 0 na aktywnej ofercie (odrzuca ją kodem `INVALID_OFFER_QUANTITY`). Dlatego przy stanie 0 Kompletor robi to samo, co BaseLinker z ustawieniem „Stan zerowy: Zakończ ofertę”:

- **Stan 0 na aktywnej ofercie:** Kompletor kończy ofertę. Liczba sztuk w zakończonej ofercie zostaje stara, ale oferty nikt nie kupi.
- **Stan 0 na ofercie już zakończonej:** nic nie wysyła, wynik bez błędu.
- **Stan większy niż 0 na ofercie, którą zakończył Kompletor:** najpierw ustawia nową liczbę sztuk, potem wznawia ofertę pod tym samym numerem (Allegro wznawia oferty „Kup teraz”).
- **Oferty zakończonej przez Allegro z braku stanu** (ostatnia sztuka sprzedana) Kompletor wznawia tylko przy włączonym **automatycznym wznawianiu** (opis niżej). Bez niego zmienia w niej tylko liczbę sztuk.
- **Oferty zakończonej ręcznie Kompletor sam nie wznawia nigdy**, także przy włączonym wznawianiu (możesz to zrobić przyciskiem „Wznów teraz”, opis niżej). Zmienia w niej tylko liczbę sztuk. Gdy ofertę zakończoną przez Kompletor ktoś wznowi i zakończy sam, Kompletor też jej nie wznawia i zapisuje to w dzienniku („oferta zakończona poza Kompletorem: nie wznawiam”).
- **Bezpiecznik:** najwyżej 100 zakończonych ofert w ciągu 24 h na konto. Kolejne oferty ze stanem 0 zostają aktywne, Kompletor ich nie ponawia i wysyła alert. Chroni to przed masowym zamknięciem ofert po złym odczycie stanów z magazynu. Po sprawdzeniu stanów podnieś limit (albo poczekaj dobę) i kliknij „Wyślij stany ponownie”.
- **Odmowa Allegro** przy kończeniu albo wznawianiu (np. oferta w formacie licytacji) to błąd tej jednej oferty z treścią od Allegro, bez ponawiania co kilka minut i z jednym alertem dziennie. Po wyjaśnieniu: „Wypchnij teraz”.

| Funkcja | Gdzie | Kto widzi |
|---|---|---|
| Ile ofert Kompletor zakończył i wznowił, limity, ostatnie zakończenia i wznowienia, oferty zakończone mimo stanu | **Ustawienia** → **Sprzedaż i kanały** → **Kanały sprzedaży** → konto Allegro → sekcja **Zapis do sklepu** → **Stany** → „Stan 0: zakończenia i wznowienia ofert” | uprawnienie „Ustawienia” |
| Zachowanie przy stanie 0 („Zakończ ofertę” albo „Wyślij liczbę 0”), wznawianie i limity na dobę | to samo konto → karta **Ustawienia i klucze** → **Zaawansowane** → pola „Przy stanie 0”, „Limit zakończeń ofert na dobę”, „Wznawiaj oferty zakończone z braku stanu”, „Limit automatycznych wznowień na dobę” | jak wyżej |
| „Wznów teraz” przy ofercie zakończonej w sklepie | to samo konto → sekcja **Zapis do sklepu** → „Stan 0: zakończenia i wznowienia ofert” → rozwiń „Zakończone w sklepie, choć mają stan” → przycisk „Wznów teraz” przy ofercie | uprawnienia „Ustawienia” i „Zmiana trybu kanału” (jak „Wyślij stany ponownie”) |
| Wznawianie jednej oferty (jak konto / tak / nie) | **Produkty** → karta produktu → **Powiązania** → kolumna „Wznawianie po powrocie stanu” | zmiana: uprawnienie „Dodawanie i edycja produktów”; podgląd: każdy, kto widzi kartę produktu |

Dziennik „Ostatnie zakończenia i wznowienia” pokazuje 10 ostatnich wpisów z numerami ofert. Każde wznowienie ma wpis, także wtedy, gdy Allegro kończy wznawianie po kilkunastu sekundach: od razu po przyjęciu polecenia powstaje wpis „polecenie wznowienia przyjęte przez sklep, wynik za chwilę”. Gdy Allegro po chwili odmówi, dochodzi wpis „sklep odmówił wznowienia” z powodem od Allegro i alert stanu. To samo wznowienie nie dostaje drugiego wpisu przez 15 minut, nawet gdy Kompletor ponawia zapis w innej paczce. Zakończenie i wznowienie używa tej samej zgody co stany („Stany ofert”), więc po wdrożeniu nie trzeba łączyć konta ponownie.

### Automatyczne wznawianie ofert zakończonych z braku stanu

Allegro samo kończy ofertę, gdy sprzeda się ostatnia sztuka. Kompletor może ją wznowić, kiedy towar wróci na stan:

- **Włączenie dla konta:** karta **Ustawienia i klucze** → **Zaawansowane** → „Wznawiaj oferty zakończone z braku stanu” = tak. Domyślnie wyłączone. Przed włączeniem sekcja „Stan 0” podaje, ile ofert najwyżej wróci.
- **Włączenie albo wyłączenie dla jednej oferty:** karta produktu → **Powiązania** → „Wznawianie po powrocie stanu”: „jak konto” (pod listą widać, czy konto ma włączone), „tak” albo „nie”. Zmiana zapisuje się od razu po wybraniu, wynik pokazuje komunikat. Ustawienie oferty wygrywa z ustawieniem konta. Kolumna jest tylko przy ofertach kont, które to potrafią (dziś Allegro), i tylko przy powiązaniach aktywnych; przy odłączonej ofercie kolumna jest pusta (widać tylko kreskę).
- **Co wznawia:** tylko oferty, które Allegro zakończyło z braku stanu (Allegro podaje, kto zakończył ofertę). Oferty zakończonej ręcznie nie wznawia nigdy. Gdy nie wiadomo, kto ją zakończył, też nie wznawia i zapisuje to w dzienniku.
- **Kiedy:** przy najbliższym zapisie stanów z liczbą większą niż 0, ale dopiero gdy Kompletor pobrał zamówienia złożone przed zakończeniem oferty (żeby nie sprzedać ponad stan). Po włączeniu Kompletor sam wysyła stany ofert, których to dotyczy, nie trzeba czekać do nocy.
- **Bezpiecznik:** najwyżej 100 automatycznych wznowień w ciągu 24 h na konto (pole „Limit automatycznych wznowień na dobę”). Ponad limit oferta dostaje samą liczbę sztuk, zostaje zakończona, a Kompletor wysyła alert.
- **Dziennik:** w sekcji „Stan 0” wpisy „wznowiona automatycznie po powrocie stanu”, „oferta zakończona, nie wiadomo, kto ją zakończył: nie wznawiam” i „dobowy limit automatycznych wznowień wyczerpany”. Gdy Allegro przyjmie polecenie, a wynik poda kilkanaście sekund później, wpis brzmi „wznowienie automatyczne po powrocie stanu: polecenie przyjęte przez sklep, wynik za chwilę”; odmowa po czasie daje wpis „sklep odmówił wznowienia oferty” z powodem. Takie wznowienie liczy się do limitu raz.
- **Licznik „wznowione w 24 h” z limitu** jest widoczny, gdy wznawianie konta jest włączone albo któraś oferta ma własne „tak” (te wznowienia zużywają ten sam limit konta).
- **Lista „Zakończone w sklepie, choć mają stan”** w tej samej sekcji: oferty, które według ostatniego pobrania ofert stoją zakończone (status Allegro „ENDED”; szkice się nie liczą), choć Kompletor wysłał na nie stan większy niż 0, od największego stanu, najwyżej 20 pozycji (nad listą liczba wszystkich), z powodem i odnośnikiem do produktu. Powód: „zakończył Kompletor przy stanie 0” (wznowi przy najbliższym zapisie stanów), „zakończył Kompletor, a potem ktoś inny” albo „zakończona ręcznie” (nie wznowi), „powód nieznany” (powód zna dopiero Allegro; wznowi tylko przy włączonym wznawianiu i tylko ofertę zakończoną z braku stanu). Oferta ustawiona na „nie” ma to napisane. Przy każdej ofercie jest przycisk „Wznów teraz” (opis niżej).

### „Wznów teraz”: wznowienie jednej oferty z Kompletora

Na liście „Zakończone w sklepie, choć mają stan” przy każdej ofercie jest przycisk **„Wznów teraz”**. Wznawia ofertę bez wchodzenia do panelu Allegro, także ofertę zakończoną ręcznie. Kompletor sam nigdy nie wznawia oferty zakończonej ręcznie; tym kliknięciem wznawiasz ją mimo to. Od tej chwili Kompletor traktuje ją jak każdą aktywną ofertę: przy stanie 0 zakończy, a po powrocie stanu wznowi (ofertę uznaje za swoją dopiero, gdy sam ją zakończy).

- **Co się dzieje:** po potwierdzeniu Kompletor zapisuje zlecenie i przy najbliższym zapisie stanów (zwykle do minuty) ustawia w ofercie liczbę sztuk ze stanu, a potem ją wznawia. Przy ofercie pojawia się „wznowienie zlecone”, dopóki zapis nie pójdzie. Gdy Allegro przyjmie polecenie, a wynik poda po chwili (zwykle tak jest), w dzienniku jest najpierw „polecenie wznowienia przyjęte przez sklep, wynik za chwilę”; Kompletor sprawdza wynik przy ponowieniu (zwykle po 30 s) i zlecenie znika dopiero wtedy.
- **Ważność:** zlecenie czeka najwyżej 30 minut. Gdy w tym czasie stan oferty nie pójdzie do sklepu, zlecenie wygasa: nic się nie zmienia, przycisk wraca, a przy najbliższym zapisie stanu tej oferty w dzienniku pojawia się „„Wznów teraz” wygasło, nic nie zmieniono”.
- **Kiedy nie wznowi:** gdy oferta w Allegro nie jest już zakończona (ktoś ją wznowił, to szkic albo zniknęła z konta) albo stan spadł do 0. Wtedy nic nie zmienia i zapisuje to w dzienniku. Gdy Allegro samo zakończyło ofertę po sprzedaży ostatniej sztuki, Kompletor czeka z wznowieniem, aż pobierze zamówienia z tej chwili (żeby nie sprzedać ponad stan); gdy Allegro nie poda chwili zakończenia, wystarczy dowolne udane pobranie zamówień. Przycisk działa tylko dla oferty, która według ostatniego pobrania ofert jest zakończona.
- **Odmowa Allegro** (np. oferta w formacie licytacji), także po wpisie „polecenie przyjęte”: wpis „sklep odmówił wznowienia” z powodem od Allegro w dzienniku i alert stanu. Zlecenie znika, po wyjaśnieniu możesz kliknąć jeszcze raz.
- **Podwójne kliknięcie:** drugie kliknięcie przy czekającym zleceniu nic nie zmienia i nie zużywa limitu.
- **Limit:** najwyżej tyle kliknięć „Wznów teraz” w ciągu 24 h na konto, ile wynosi „Limit automatycznych wznowień na dobę” (domyślnie 100). Ręczne wznowienia liczą się osobno i nie zabierają miejsca automatycznym. Nad listą widać, ile ich było w ostatnich 24 h. Limit liczy kliknięcia, także te, przy których nic się nie zmieniło albo Allegro odmówiło.
- **Kiedy przycisk jest nieaktywny:** konto w trybie podglądu, zapis do sklepu wyłączony albo konto wyłączone (podpowiedź przy przycisku mówi dlaczego). Bez uprawnienia „Zmiana trybu kanału” przycisku nie widać.
- **Dziennik:** „„Wznów teraz”: zlecone” (z osobą, która kliknęła), potem „polecenie wznowienia przyjęte przez sklep, wynik za chwilę” albo od razu „wznowiona ręcznie z Kompletora („Wznów teraz”)”, albo odmowa z powodem, albo powód, dla którego nic nie zmieniono.

### Jedna zmiana, nawet przy podwójnym kliknięciu

- Stany idą do Allegro „komendą” z numerem wyliczonym z treści paczki i z tożsamości próby (chwila wyliczenia stanu oferty, przy „Wznów teraz” także chwila kliknięcia, przy wznowieniu chwila zakończenia oferty). Ponowienie tej samej próby (np. po zerwanym połączeniu) nie tworzy drugiej komendy: Kompletor czyta wynik tej pierwszej. Nowa zmiana stanu, nowe kliknięcie albo nowe zakończenie oferty to zawsze nowa komenda, nawet gdy liczby są takie same jak kiedyś. Oferta, której Allegro nie podało w wyniku komendy zakończenia albo wznowienia, wraca do ponowienia, nigdy nie jest liczona jako zrobiona. Oferta, którą Allegro odrzuci (np. zakończona), trafia do błędów tej jednej oferty, reszta paczki jest zapisana.
- Status i numer nadania Kompletor najpierw odczytuje z zamówienia. „Już ustawione” = gotowe, bez drugiego zapisu.

## Wyłącznik zapisu: jak włączyć zapis

1. **Połącz konto z potrzebnymi funkcjami** (sekcja „Zakresy uprawnień” wyżej): do zapisu „Stany ofert”, „Status i numer nadania” i, do nadawania, „Nadawanie Wysyłam z Allegro”.
2. **Włącz zapis** w sekcji **Zapis do sklepu** przełącznikiem „Zapis do sklepu” i sprawdź tabelę „Statusy w sklepie”. Przełącznik pokazuje warunki i pyta o potwierdzenie; wyłączyć wolno zawsze. Konto dodane przed kreatorem, które ma jeszcze wersję tylko do odczytu, dostaje w tej sekcji przycisk **Przełącz na wersję z zapisem**: odczyt działa jak dotąd, a zapis zostaje wyłączony, dopóki go nie włączysz.
3. **Przełącz konto na „Aktywny”** w sekcji **Stan konta** (opis: [Tryb praca](../tryb-praca.md)). W trybie „Tylko podgląd” Kompletor liczy, co by wysłał, ale nic nie wychodzi.

Przed pierwszym prawdziwym kontem: test na koncie sandbox Allegro (adres `https://api.allegro.pl.allegrosandbox.pl` w ustawieniach konta).

## Wysyłam z Allegro

- **Włączenie nadawania:** w regule przewoźnika Allegro moduł „Wysyłam z Allegro (nadawanie, etykieta i anulowanie za wyłącznikiem)” (`allegro.wysylam.zapis.v1`) i wyłącznik nadawania (`zapisWlaczony`). Do czasu ekranu edycji reguł ustawia to administrator instancji. Bez tego blok „Przesyłka” dalej tylko liczy paczkę i mówi, czego brakuje. Format etykiety (`formatEtykiety`: PDF albo ZPL dla drukarki termicznej) ustala się w tej samej regule, bo Allegro wybiera go przy tworzeniu przesyłki. Potrzebna jest też zgoda „Nadawanie Wysyłam z Allegro” na połączeniu konta.
- **Tworzenie:** metodę dostawy, punkt odbioru i nadawcę Allegro bierze z zamówienia, Kompletor podaje gabaryt, wagę, pobranie i adres z karty zamówienia. Przesyłka powstaje komendą, którą Allegro przetwarza chwilę; Kompletor czeka na wynik (kilkanaście sekund). Zgubiona odpowiedź albo podwójne kliknięcie nie tworzą drugiej płatnej etykiety: Kompletor pyta Allegro o tę samą komendę. Gdy Allegro wciąż tworzy przesyłkę, karta pokazuje „Do sprawdzenia u przewoźnika” i przycisk „Sprawdź u przewoźnika”.
- **Odrzucenie:** gdy Allegro odrzuci przesyłkę (np. złe wymiary), przesyłka ma stan „Nie utworzono” z kodem błędu Allegro. Po poprawce można kliknąć ponownie.
- **Odrzucenie z powodu pola:** gdy Allegro wskaże pole (np. `FIELD_TOO_LONG` dla `receiver.company`), powód mówi, które pole poprawić i gdzie: „Allegro nie przyjęło przesyłki: pole Firma jest za długie. Skróć je w „Popraw adres albo punkt odbioru przed nadaniem”. Potem utwórz przesyłkę ponownie.”, a kod i nazwa pola Allegro stoją w nawiasie na końcu. Na karcie zamówienia pod powodem jest przycisk „Popraw pole Firma”: otwiera formularz poprawki z kursorem w tym polu (widzą go osoby z prawem do pełnych danych klientów, poza trybem podglądu; stanowisko pakowania pokazuje sam tekst). Pola spoza formularza mają swoje miejsce w tekście (waga i wymiary: blok „Przesyłka”; nadawca: dane nadawcy w Allegro; opis i dodatkowe dane: przychodzą z propozycji dostawy Allegro, Kompletor ich nie wypełnia). Nazwa pola nigdy nie niesie jego wartości: treści błędu Allegro (`message`, `userMessage`) nie trafiają do komunikatów ani historii, bo mogą powtarzać dane odbiorcy. Nazwę pola Allegro (`path`) Kompletor pokazuje tylko wtedy, gdy zna jej kształt (np. `receiver.company`, `packages.weight`); klucze dodatkowych danych przesyłki skraca do `additionalProperties`, a nieznaną ścieżkę pomija i zostaje sam kod. Odmowa zamówienia odbioru z błędem adresu (`address.*`) wskazuje Dane firmy. Przy `REQUIRES_SEPARATE_PICKUPS` (osobne odbiory) zostaje komunikat o podziale, bez opisu pola. Kompletor niczego sam nie skraca.
- **Limity długości pól odbiorcy:** Allegro nie publikuje limitów (specyfikacja adresu odbiorcy ich nie podaje), zależą od przewoźnika metody dostawy. Firma wpisuje je w Ustawienia → Wysyłka i druk → Przewoźnicy → przycisk „Konta przewoźników” → karta „Wysyłam z Allegro”, pole „Limity długości pól odbiorcy”, np. `Allegro One: firma=30; InPost: firma=40` (fragment nazwy metody dostawy zamówienia, dwukropek, pola: `firma`, `odbiorca`, `ulica` z numerem domu i lokalu, `miasto`; wpis bez nazwy metody dotyczy każdej). Pole jest puste, dopóki firma czegoś nie wpisze. Gdy pole odbiorcy jest dłuższe, podgląd i krok „Sprawdź przed nadaniem” pokazują pomarańczowe ostrzeżenie z długością i limitem (bez wartości) i przycisk „Popraw pole Firma”. Po zapisie poprawki ostrzeżenie znika samo. Pakujący może je też świadomie zaznaczyć i nadać z pełną nazwą (limit wpisany przez firmę bywa nieścisły). Ostrzeżenie trzeba potwierdzić człowiekiem, więc automat „utwórz przesyłkę” pomija takie zamówienie (krok „pominięty” z powodem „Przed utworzeniem przesyłki zaznacz…”, bez nazwy pola), a nadanie masowe odsyła je na kartę („Otwórz zamówienie i potwierdź na karcie”); nazwę pola widać dopiero na karcie zamówienia. Świadoma decyzja: ostrzeżenie widzi każdy, kto widzi blok „Przesyłka” (także bez prawa do pełnych danych klientów i na stanowisku), bo niesie tylko nazwę pola, liczbę znaków i limit, nie wartość; pakujący i tak widzi dane odbiorcy na etykiecie. Wpis dłuższy niż 500 znaków albo w złym formacie (np. `firma=0`) karta odrzuca z przykładem poprawnego wpisu. Obserwacja z 25.11.2026: Allegro One Kurier odrzucił nazwę firmy o 32 znakach, przyjął 22.
- **Odbiory przy zaległości u przewoźnika:** gdy Allegro odrzuci zamówienie kuriera z kodem `*_DEBT_COLLECTION` (np. `PICKUP_INPOST_DEBT_COLLECTION`, zaległość firmy u przewoźnika), automat od razu przestaje tego dnia zamawiać odbiory u tego przewoźnika, a alert i pasek mówią, że trzeba sprawdzić płatności u przewoźnika; pozostali przewoźnicy jadą dalej (szczegóły w opisie modułu Wysyłam z Allegro).
- **Anulowanie:** „Anuluj przesyłkę” z pytaniem przed wykonaniem. Działa tylko, gdy konto Allegro jest w trybie „Aktywny” (jak tworzenie przesyłki). Po anulowaniu zamówienie nie ma numeru nadania, numer anulowanej przesyłki nie idzie już do Allegro (zostaje w historii zamówienia), a nową przesyłkę można utworzyć od razu.
- **Etykieta:** drukuje się sama na stanowisku po utworzeniu; „Pobierz etykietę” i „Drukuj etykietę ponownie” w sekcji „Przesyłka”.
- **Śledzenie:** co 15 minut Kompletor czyta w Allegro historię statusów paczki (sam odczyt, bez nowej zgody przy połączeniu konta). Gdy Allegro pokazuje paczkę „w drodze”, „wydaną do doręczenia”, „czekającą w punkcie” albo „awizo”, zamówienie z „Do wysłania” przechodzi samo do „Wysłane” (bez kliknięcia „Przyjechał”). Doręczenie zapisuje się w historii zamówienia. Status u przewoźnika widać pod stanem przesyłki na liście przesyłek ([Przesyłki](../przesylki.md)) i w historii zamówienia. Szczegóły techniczne: „Wysyłam z Allegro” (`docs/wysylam-z-allegro.md`).
- **Link do śledzenia:** numer nadania paczki Wysyłam z Allegro jest linkiem do strony śledzenia Allegro (`allegro.pl/allegrodelivery/sledzenie-paczki`, nowa karta) na liście przesyłek (menu → „Przesyłki”), na liście zamówień i na karcie zamówienia w sekcji „Przesyłka”; ten sam link dostaje klient w mailu „Faktura”, gdy zamówienie ma jedną paczkę.

## Wiadomości do kupujących

Z karty zamówienia z Allegro można napisać do kupującego w Centrum wiadomości Allegro („Napisz do klienta” →
„Wyślij jako: wiadomość Allegro”, [Karta zamówienia](../karta-zamowienia.md#wiadomości-do-klienta)). Kompletor wysyła
jedną wiadomość na kliknięcie: `POST /messaging/messages` z loginem kupującego i numerem zamówienia, sam tekst do
2000 znaków, bez załączników, bez ponowień. Login kupującego bierze z zapisanych danych klienta. Gdy danych klienta jeszcze nie ma, a zapis
danych klientów na instancji jest włączony, Kompletor najpierw zapisuje dane kupującego z Allegro (tak jak przy
nadaniu przesyłki, ze śladem odczytu) i bierze login z nich. Przy wyłączonym zapisie danych albo gdy w zapisanych
danych nie ma loginu wysyłka odmawia bez żądania do Allegro; login uzupełnisz przyciskiem „Odśwież z kanału” na
karcie. Allegro przyjmuje najwyżej jedną wiadomość na sekundę: kolejna wysyłka z tego konta czeka na swoją kolej
(do 10 s), a wynik wiadomości (także odmowa) nie zmienia licznika błędów połączenia konta. Z karty paczki dodatkowej albo dosyłki (numer z dopiskiem `#paczka-n`,
`#dosle-n`) wiadomość idzie w wątku zamówienia głównego: Allegro zna tylko numer zamówienia, więc Kompletor podaje go
bez dopisku, a login bierze z danych klienta zamówienia głównego. W historii wiadomość zostaje na karcie, z której ją
wysłano.

Włączenie (właściciel konta Allegro, raz):

1. Na [apps.developer.allegro.pl](https://apps.developer.allegro.pl), w aplikacji, której Client ID jest zapisany
   w Kompletorze, zaznacz uprawnienie **„Zarządzanie Centrum wiadomości”** (`allegro:api:messaging`) i zapisz.
   Allegro nie dodaje nowych uprawnień samo; aplikacje założone przed 17.01.2022 mają wszystkie.
2. W Kompletorze na koncie Allegro kliknij **„Połącz ponownie z Allegro”** i zaznacz **„Wiadomości do kupujących”** obok
   dotychczasowych funkcji (nowe połączenie zastępuje poprzednie), potem zatwierdź w oknie Allegro.
3. Na tym samym koncie, przy włączonym zapisie, zaznacz **„Wiadomości do kupujących z Kompletora”** i zapisz.

Bez któregoś kroku kanał „wiadomość Allegro” jest na karcie niedostępny z powodem; odmowa Allegro przy braku zgody
(HTTP 403) nie wyłącza konta, odczyt zamówień działa dalej. Przełączenie konta na wersję tylko do odczytu i z powrotem
zostawia wiadomości wyłączone. Zasady treści Allegro: bez faktur, statusu wysyłki, przypomnień o płatności, próśb
o ocenę, kopii powiadomień Allegro i kierowania poza Allegro. Zwrot przedpłaty idzie tylko przez Allegro Finanse, więc
szablon „Brak towaru” przy takim zamówieniu nie prosi o numer konta.

## Czego Kompletor nie robi w Allegro

- Nie zakłada aplikacji w Allegro i nie wypełnia Client ID za Ciebie (krok 1 połączenia robisz na stronie Allegro).
- Nie przełącza trybu konta przy połączeniu ani przy włączeniu zapisu: tryb to osobna sekcja **Stan konta**.
- Nie pokazuje tokenów ani kodu urządzenia: są tylko zaszyfrowane w bazie.
- Nie zmienia cen, opisów, zdjęć i nie wystawia nowych ofert.
- Kuriera po paczki zamawia tylko w module Wysyłam z Allegro (przycisk „Zamów kuriera” albo automat). Protokołu odbioru z Allegro jeszcze nie pobiera: lista przesyłek (menu → „Przesyłki”) drukuje własną listę przekazanych paczek z miejscem na podpis kuriera ([Przesyłki](../przesylki.md)).
- Nie anuluje paczki, którą kurier już odebrał: wtedy tylko w Allegro.
- Nie zmienia statusu zamówienia w Kompletorze po anulowaniu przesyłki. Numer nadania, który już zdążył pójść do Allegro, zostaje tam do czasu nowej przesyłki (jej numer go zastępuje); numer jeszcze niewysłany do Allegro Kompletor wstrzymuje.
- Gdy Allegro długo tworzy przesyłkę (ponad 30 s), przycisk wraca z komunikatem „Allegro jeszcze tworzy przesyłkę”; przesyłka ma wtedy od razu stan „Do sprawdzenia u przewoźnika” i wynik pobiera przycisk „Sprawdź u przewoźnika”. Dopiero przesyłka, która utknęła w tworzeniu po awarii serwera, czeka na ten przycisk ok. 13,5 minuty (najgorszy czas żywego wywołania Wysyłam z Allegro z minutą zapasu; wcześniej mogłoby się z nim ścigać).
- Nie wysyła niczego, gdy konto jest w trybie „Tylko podgląd”, ma wyłączony zapis albo nie ma zgody na daną funkcję.
- Nie czyta jeszcze odpowiedzi kupujących z Centrum wiadomości i nie wysyła załączników ani odpowiedzi w istniejących wątkach.

## Do potwierdzenia na koncie sandbox

- Pełne połączenie Authorization Code + PKCE z rzeczywistym kontem sandbox, w tym powrót na skonfigurowany adres panelu; testy automatyczne korzystają z atrapy.
- Treść odpowiedzi Allegro przy zakończeniu i wznowieniu oferty (komenda publikacji END / ACTIVATE): droga sprawdzona na prawdziwym koncie 04.12.2026 (komenda kończy się po ok. 10 s, czyli zwykle jako „w toku”), komunikaty odmów tylko na atrapie według dokumentacji Allegro.
- Odpowiedź Allegro na powtórne wysłanie tej samej komendy stanów (Kompletor przyjmuje „komenda istnieje”, a przy innej odmowie sprawdza, czy Allegro zna komendę, i czyta jej wynik).
- Jak długo Allegro pamięta komendy utworzenia przesyłki (Kompletor przy każdym tworzeniu czyta wszystkie pięć prób tej samej przesyłki, więc zapomniana stara próba nie prowadzi do drugiej płatnej etykiety).
- Wymiary gabarytów Allegro A/B/C i limit wagi (dziś wartości robocze jak paczkomat, z ostrzeżeniem do potwierdzenia).
- Lista kodów przewoźników Allegro dla numerów nadania (InPost, DPD; inny przewoźnik idzie jako „inny” z nazwą, własne kody w ustawieniu `kodyPrzewoznikow` konta).
