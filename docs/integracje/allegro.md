# Allegro: połączenie, stany, statusy, numery nadania i Wysyłam z Allegro

> **Stan na 06.11.2026: przygotowane, sprawdzone na symulowanym koncie Allegro.** Zapis do prawdziwego konta włącza się dopiero po decyzji właściciela firmy. Nowe konto Allegro startuje w trybie „Tylko podgląd” i z wyłączonym zapisem: czyta zamówienia i niczego w Allegro nie zmienia.

Ten opis jest dla osoby, która sprzedaje na Allegro i chce podłączyć konto do Kompletora bez terminala, a potem, gdy będzie gotowa, pozwolić Kompletorowi aktualizować stany ofert, status realizacji, numery nadania i nadawać paczki Wysyłam z Allegro (to samo, co robi BaseLinker albo inny system do zamówień).

## Gdzie to jest

| Co | Droga z menu | Adres | Kto widzi |
| --- | --- | --- | --- |
| Dodanie konta Allegro | **Ustawienia** → **Sprzedaż i kanały** → **Kanały sprzedaży** → przycisk **Dodaj sklep** → kafel **Allegro** | `/ustawienia/kanaly/nowy?platforma=allegro` | uprawnienie „Ustawienia” (rola właściciel) |
| „Połącz z Allegro”, stan połączenia | **Ustawienia** → **Sprzedaż i kanały** → **Kanały sprzedaży** → kliknij konto Allegro → sekcja **Połączenie z Allegro** | `/ustawienia/kanaly/ALLEGRO.<identyfikator>#allegro` | jak wyżej |
| Tryb konta (Tylko podgląd / Aktywny) | to samo konto → sekcja **Stan konta** | `/ustawienia/kanaly/ALLEGRO.<identyfikator>#stan` | jak wyżej |
| Wyłącznik zapisu i tabela „Statusy w sklepie” | to samo konto → sekcja **Zapis do sklepu** | `/ustawienia/kanaly/ALLEGRO.<identyfikator>#zapis` | jak wyżej |
| Wyłącznik „Wgrywaj faktury do zamówień” | to samo konto → sekcja **Ustawienia i klucze** → **Zaawansowane** | `/ustawienia/kanaly/ALLEGRO.<identyfikator>#ustawienia` | jak wyżej |
| Stan faktury w Allegro i „Ponów wgranie” | **Zamówienia** → zamówienie z Allegro → sekcja **Dokument sprzedaży** → linia „Faktura w Allegro” | karta zamówienia `#dokument` | podgląd: każdy z dostępem do karty; „Ponów wgranie”: uprawnienie „Faktura na karcie zamówienia” |
| Utwórz przesyłkę Wysyłam z Allegro | **Zamówienia** → zamówienie z Allegro → sekcja **Przesyłka** → „Utwórz przesyłkę: Allegro A”, „…B”, „…C”; albo **Stanowisko** → „Spakowane” → gabaryt → „Utwórz przesyłkę” | karta zamówienia, stanowisko pakowania | uprawnienie do stanowiska pakowania |
| Anuluj przesyłkę, etykieta | ta sama sekcja **Przesyłka** (karta zamówienia i stanowisko): „Anuluj przesyłkę”, „Pobierz etykietę”, „Drukuj etykietę ponownie” | jak wyżej | jak wyżej |

## Połączenie konta krok po kroku

1. Na stronie Allegro dla programistów (`apps.developer.allegro.pl`) zarejestruj aplikację **bez dostępu do przeglądarki** (logowanie kodem z urządzenia, „device flow”) `[do potwierdzenia]`. Skopiuj Client ID i Client Secret. Użyj **osobnej** aplikacji dla Kompletora, nie tej, z której korzysta BaseLinker albo inny program: Allegro unieważnia stary token po odświeżeniu, więc dwa programy na jednej parze tokenów psują sobie dostęp.
2. W Kompletorze: **Dodaj sklep** → **Allegro**, wklej Client ID i Client Secret, kliknij **Zapisz i połącz z Allegro**. Pola „Nazwa aplikacji (User-Agent)”, adresy API i autoryzacji są w „Zaawansowane” i mają wartości domyślne; sandbox Allegro wpisujesz tam (`https://api.allegro.pl.allegrosandbox.pl`, `https://allegro.pl.allegrosandbox.pl`). Kreator zakłada od razu wersję konta z zapisem, ale z **wyłączonym** zapisem i w trybie „Tylko podgląd”, więc później nie trzeba niczego przełączać, a do tego czasu nic nie wychodzi.
3. Ekran konta pokaże przycisk **Otwórz Allegro i zatwierdź** i kod (np. `ABC-123`). Właściciel konta Allegro loguje się, sprawdza, że kod się zgadza, i klika „Zezwól”. Na innym urządzeniu można wejść na podany adres i wpisać kod ręcznie. Link jest ważny ok. godziny.
4. Ekran sam sprawdza wynik co kilka sekund. Po zatwierdzeniu pokazuje „Połączone” i od razu zleca „Sprawdź połączenie”. Odmowa w Allegro albo wygaśnięcie linku niczego nie zapisuje; wtedy klikasz „Połącz z Allegro” jeszcze raz. „Anuluj” przerywa czekanie.

Administrator może połączyć konto także poleceniem na serwerze (to samo co przycisk, przydatne bez dostępu do panelu):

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

## Faktura w zamówieniu Allegro

Kompletor może wgrać PDF faktury do zamówienia w Allegro. Kupujący widzi ją w szczegółach zakupu na Allegro, a biuro nie
wgrywa pliku ręcznie.

**Gdzie włączasz:** Ustawienia → Sprzedaż i kanały → Kanały sprzedaży → konto Allegro → sekcja **Ustawienia i klucze** →
**Zaawansowane** → pole **„Wgrywaj faktury do zamówień”** = „tak” → „Zapisz” (adres
`/ustawienia/kanaly/ALLEGRO.<identyfikator>#ustawienia`, uprawnienie „Ustawienia”). Domyślnie wyłączone: puste pole albo
„nie” znaczy, że nic nie wychodzi.

**Kiedy faktura idzie do Allegro** (wszystkie warunki naraz):

1. Konto Allegro jest w trybie „Aktywny” i ma włączony „Zapis do sklepu” (sekcja wyżej).
2. Połączenie z Allegro ma funkcję **„Status i numer nadania”** (ta sama zgoda co numery nadania, osobne połączenie nie
   jest potrzebne).
3. Kupujący zaznaczył w Allegro, że chce fakturę (na karcie: „Faktura na firmę: tak”).
4. Faktura powstała w Kompletorze (wFirma albo KSeF) w ciągu ostatnich 2 dób. Starszych faktur Kompletor sam nie
   dosyła.

Wgrywanie chodzi w tle co kilka minut, razem ze statusami i numerami nadania. Przed każdym wgraniem Kompletor sprawdza
faktury, które zamówienie już ma w Allegro: plik z tym samym numerem faktury (także wgrany ręcznie) albo o tej samej nazwie
zalicza jako wgrany i nie wysyła drugiego. Plik musi być PDF-em do 3 MB (limit Allegro), inaczej błąd bez wysyłki.

**Na karcie zamówienia** (sekcja **Dokument sprzedaży**, linia **„Faktura w Allegro”** z numerem faktury):

- „Czeka na wgranie”: faktura jest w kolejce, pójdzie w ciągu kilku minut.
- „Wgrana <data>”: Allegro przyjęło plik.
- „Podgląd” (z dopiskiem, że w trybie „Aktywny” faktura poszłaby do Allegro): konto jest w trybie „Tylko podgląd”, więc nic nie wychodzi; Kompletor pokazuje tylko, którą
  fakturę by wgrał. Po przełączeniu konta na „Aktywny” faktury z ostatnich 2 dób wracają do kolejki same.
- „Błąd wgrania” z linią **„Powód (Allegro)”** i czerwoną ramką: Allegro odrzuciło plik albo próby się skończyły. Gdy
  przyczyna leży po stronie Kompletora albo programu do faktur (np. PDF się nie pobrał), linia nazywa się „Powód”.

**Przy błędzie:** przeczytaj powód (np. zamówienie nie przyjmuje faktury, zły plik, brak zgody na funkcję), popraw
przyczynę i kliknij **„Ponów wgranie”** w nagłówku sekcji. Przycisk widzą wszyscy z dostępem do karty, działa z
uprawnieniem „Faktura na karcie zamówienia”; bez niego jest nieaktywny z powodem. Ponowienie wraca do kolejki, a
kolejna próba znowu najpierw sprawdza Allegro, więc nie powstaje drugi plik. Możesz też wgrać PDF ręcznie w Allegro;
potem też kliknij „Ponów wgranie”: Kompletor zobaczy plik po numerze faktury, zamknie błąd i nie wgra drugiego. Gdy w
zamówieniu jest sam wpis faktury bez pliku albo tylko pliki odrzucone w skanie antywirusowym Allegro, Kompletor pokazuje
błąd zamiast „Wgrana”: dograj plik ręcznie i kliknij „Ponów wgranie”. Błąd zostawia też alert dla biura (grupa
„Faktury”) z numerem zamówienia i faktury i odnośnikiem do karty zamówienia. Przejściowe kłopoty (brak odpowiedzi, przeciążenie Allegro) Kompletor ponawia sam z rosnącym odstępem, do 8 prób.

**Czego to nie robi:** nie wgrywa korekt faktur ani faktur dosyłek i paczek z podziału zamówienia (wgrywa tylko fakturę
zamówienia głównego), nie dosyła faktur starszych niż 2 doby od wystawienia, nie wgrywa faktur do zamówień, w których
kupujący nie prosił o fakturę, nie usuwa i nie podmienia pliku już wgranego w Allegro. Gdy faktura zostanie usunięta w
programie do faktur i wystawiona ponownie pod tym samym numerem, Kompletor uzna plik w Allegro za wgrany i nowego PDF-u
nie wyśle: podmień go ręcznie w szczegółach zamówienia w Allegro.

## Czego Kompletor nie robi w Allegro

- Nie zakłada aplikacji w Allegro i nie wypełnia Client ID za Ciebie (krok 1 połączenia robisz na stronie Allegro).
- Nie przełącza trybu konta przy połączeniu ani przy włączeniu zapisu: tryb to osobna sekcja **Stan konta**.
- Nie pokazuje tokenów ani kodu urządzenia: są tylko zaszyfrowane w bazie.
- Nie używa logowania z przekierowaniem na adres panelu (authorization code): device flow działa także, gdy panel nie ma publicznego adresu.
- Nie zmienia cen, opisów, zdjęć i nie wystawia nowych ofert.
- Kuriera po paczki zamawia tylko w module Wysyłam z Allegro (przycisk „Zamów kuriera” albo automat). Protokołu odbioru z Allegro jeszcze nie pobiera: lista przesyłek (menu → „Przesyłki”) drukuje własną listę przekazanych paczek z miejscem na podpis kuriera ([Przesyłki](../przesylki.md)).
- Nie anuluje paczki, którą kurier już odebrał: wtedy tylko w Allegro.
- Nie zmienia statusu zamówienia w Kompletorze po anulowaniu przesyłki. Numer nadania, który już zdążył pójść do Allegro, zostaje tam do czasu nowej przesyłki (jej numer go zastępuje); numer jeszcze niewysłany do Allegro Kompletor wstrzymuje.
- Gdy Allegro długo tworzy przesyłkę (ponad 30 s), przycisk wraca z komunikatem „Allegro jeszcze tworzy przesyłkę”; przesyłka ma wtedy od razu stan „Do sprawdzenia u przewoźnika” i wynik pobiera przycisk „Sprawdź u przewoźnika”. Dopiero przesyłka, która utknęła w tworzeniu po awarii serwera, czeka na ten przycisk ok. 13,5 minuty (najgorszy czas żywego wywołania Wysyłam z Allegro z minutą zapasu; wcześniej mogłoby się z nim ścigać).
- Nie wysyła niczego, gdy konto jest w trybie „Tylko podgląd”, ma wyłączony zapis albo nie ma zgody na daną funkcję.
- Nie czyta jeszcze odpowiedzi kupujących z Centrum wiadomości i nie wysyła załączników ani odpowiedzi w istniejących wątkach.

## Do potwierdzenia na koncie sandbox

- Rodzaj aplikacji w Allegro dla device flow (krok 1 połączenia).
- Treść odpowiedzi Allegro przy zakończeniu i wznowieniu oferty (komenda publikacji END / ACTIVATE): droga sprawdzona na prawdziwym koncie 04.12.2026 (komenda kończy się po ok. 10 s, czyli zwykle jako „w toku”), komunikaty odmów tylko na atrapie według dokumentacji Allegro.
- Odpowiedź Allegro na powtórne wysłanie tej samej komendy stanów (Kompletor przyjmuje „komenda istnieje”, a przy innej odmowie sprawdza, czy Allegro zna komendę, i czyta jej wynik).
- Jak długo Allegro pamięta komendy utworzenia przesyłki (Kompletor przy każdym tworzeniu czyta wszystkie pięć prób tej samej przesyłki, więc zapomniana stara próba nie prowadzi do drugiej płatnej etykiety).
- Wymiary gabarytów Allegro A/B/C i limit wagi (dziś wartości robocze jak paczkomat, z ostrzeżeniem do potwierdzenia).
- Faktura w zamówieniu: sprawdzona na atrapie według specyfikacji Allegro (`POST /order/{id}/billing-documents/files`). Na żywym koncie do potwierdzenia: plik widoczny u kupującego, weryfikacja pliku po stronie Allegro (`ACCEPTED`) i drugi przebieg bez drugiego pliku.
- Lista kodów przewoźników Allegro dla numerów nadania (InPost, DPD; inny przewoźnik idzie jako „inny” z nazwą, własne kody w ustawieniu `kodyPrzewoznikow` konta).
