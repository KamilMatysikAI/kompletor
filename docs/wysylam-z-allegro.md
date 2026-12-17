# Wysyłam z Allegro (`allegro.wysylam.v1`; nadawanie `allegro.wysylam.zapis.v1`)

> **:** obok trybu podglądu jest moduł z nadawaniem `allegro.wysylam.zapis.v1`
> (`lib/adaptery/allegro-wysylam-zapis.ts`, klient zapisu `lib/zrodla/allegro-zapis.ts`): `create-commands`
> asynchronicznie z odpytywaniem (`commandId` = `deriveReference([referencja, 'allegro-przesylka', n])`, n = 1…5; przed
> wysłaniem adapter czyta próby po kolei: SUCCESS = przesyłka już jest, IN_PROGRESS = czeka, ERROR = następne n,
> 404 = wolne n), `findByReference` po tych samych próbach, etykieta `POST /shipment-management/label`, numer z
> `GET shipments/{id}` (`packages[].waybill`), anulowanie `cancel-commands` (zdolność `shipment.cancel`). Host
> przesyłek (`lib/wysylka/nadanie.ts`, `adapterNadania`) tworzy go na koncie Allegro zamówienia (te same tokeny co
> `allegro.v1`) z ustawieniami reguły przewoźnika (`zapisWlaczony`, `formatEtykiety`). Opis dla sprzedawcy:
> [Allegro](integracje/allegro.md). Poniższy opis dotyczy trybu podglądu `allegro.wysylam.v1`, który działa bez zmian
> (strażnik odczytu nadal odrzuca ścieżki komend).
>
> **, śledzenie (`shipment.track`, `trackReportsDelivered`) w `allegro.wysylam.zapis.v1`:** przebieg
> śledzenia (`lib/pakowanie/wyslane-po-przyjezdzie.ts`, co 15 min) czyta `GET shipments/{id}` (`packages[].waybill`,
> `carrier`, `canceledDate`), a potem historię statusów `GET /order/carriers/{carrier}/tracking?waybill=<numer>`.
> `{carrierId}` = pole `carrier` przesyłki, tak każe poradnik Allegro („Jak pobrać historię statusów przesyłek”);
> `ALLEGRO` w dokumentacji to tylko przykład. Zasób nie wymaga osobnego zakresu OAuth (w specyfikacji
> `bearer-token-for-user: []`), więc autoryzacja konta się nie zmienia. Strażnik przepuszcza tę jedną ścieżkę
> z parametrem zapytania: wyłącznie `waybill`, 1–20 numerów (litery, cyfry, myślnik). Kody (`ParcelTrackingStatus`):
> PENDING → przed nadaniem; IN_TRANSIT, RELEASED_FOR_DELIVERY, AVAILABLE_FOR_PICKUP, NOTICE_LEFT → u przewoźnika
> (zamówienie z „Do wysłania” przechodzi do „Wysłane”); DELIVERED → doręczona (koniec śledzenia po „Wysłane”);
> ISSUE i RETURNED bez wcześniejszego „u przewoźnika” oraz kody spoza listy → nieznany (bez zmian). Pusta historia albo
> `trackingDetails: null` = przed nadaniem. Do historii zamówienia trafia sam kod i polski opis kodu; pola
> `description` z Allegro (wolny tekst) nie bierzemy. Śledzenie nie wymaga wyłącznika nadawania (sam odczyt paczek już
> nadanych). 403 przy historii to błąd tej paczki (przejściowy), nie konta: nie liczy się do wyłączenia konta Allegro.
> Przesyłka nieznana (404), anulowana w Allegro albo bez `carrier` = błąd w wyniku zadania śledzenia, bez zgadywania.

Moduł podglądu liczy przesyłkę zamówienia z Allegro i pokazuje ją w bloku „Przesyłka” na karcie zamówienia. Moduł z nadawaniem tworzy przesyłkę na koncie Allegro zamówienia.

**Reguła startowa nowej firmy** (`DEFAULT_CARRIER_RULES` w `lib/rdzen/przewoznicy.ts`): zamówienia z Allegro poza
InPost (te idą regułami ShipX) trafiają do modułu z nadawaniem `allegro.wysylam.zapis.v1`. Reguła nic nie nadaje sama:
nie ma konfiguracji, więc `zapisWlaczony` jest wyłączony (przełącznik „Nadawanie z Kompletora” na ekranie Konta
przewoźników), a host przesyłek wymaga jeszcze konta Allegro w trybie PRACA i funkcji „Nadawanie Wysyłam z Allegro”
w autoryzacji konta (zakres `shipments:write`). Firmy założone wcześniej mają w tej regule podgląd `allegro.wysylam.v1`
i Kompletor go nie podmienia: do nadawania zmień moduł reguły. Dawne zestawy startowe (`WCZESNIEJSZE_DEFAULT_CARRIER_RULES`,
`POPRZEDNIE_DEFAULT_CARRIER_RULES`) zostają w kodzie jako odciski, po których przeprowadzka z BaseLinkera i preset umów
rozpoznają nietknięte reguły startowe.

## Reguły usług Allegro

W **Ustawienia → Wysyłka i druk → Przewoźnicy → Konta przewoźników** otwórz kartę **Wysyłam z Allegro**. Dodaj regułę dla dokładnego ID metody lub pełnej nazwy usługi z Allegro, razem z przecinkami. ID ma pierwszeństwo przed nazwą. Każda para metody i waluty ma jeden wpis.

- **Ochrona.** Podaj potwierdzony limit bezpłatnej ochrony dla usługi i waluty zamówienia. Przełączniki „Przedpłata” i „Pobranie (COD)” włączają ochronę opcjonalną. Packeta i WEDO wymagają deklaracji `insurance` niezależnie od przełączników. Brak potwierdzonego limitu lub przekroczenie limitu blokuje nadanie wymagające ochrony. Limit 0 przy wyłączonych przełącznikach służy wyłącznie do ustawienia reguły wagi. [Wyjaśnienie zespołu Allegro API](https://github.com/allegro/allegro-api/issues/13010)
- **Waga.** Packeta i usługi z regułą „Rzeczywista” wymagają wagi paczki zamiast domyślnej wagi profilu. Waga produktów może pomijać karton i wypełnienie. Gdy brakuje wagi gotowej paczki albo suma wag produktów się z nią nie zgadza, wybierz „Nadaj ręcznie”, zważ gotową paczkę i wpisz jej wagę oraz wymiary.
- **Pobranie.** Kompletor sprawdza kwotę i walutę pobrania z zamówienia względem propozycji i limitu Allegro. Rachunek i właściciel są wymagani dla krajowych usług, które wymagają IBAN. Uzupełnij rachunek zgodny z ustawieniami Allegro oraz nazwę właściciela, jeśli nie ma jej w propozycji Allegro. [Poradnik Allegro REST API](https://developer.allegro.pl/tutorials/jak-zarzadzac-przesylkami-przez-wysylam-z-allegro-LRVjK7K21sY)

## Co robi

- **Podgląd na karcie zamówienia** (`lib/wysylka/podglad.ts` → `lib/wysylka/allegro.ts`): reguła przewoźnika
  z modułem `WYSYLAM_Z_ALLEGRO` (adapter `allegro.wysylam.v1`) liczy przesyłkę czystą funkcją, bez sieci, bez kluczy i
  bez nowego zakresu OAuth. Wynik trafia do `PreparedShipment` z `adapterKey = allegro.wysylam.v1`.
  - gabaryt Allegro A/B/C → 8×38×64, 19×38×64, 41×38×64 cm (wartości robocze przyjęte za paczkomatami, zawsze
    z ostrzeżeniem `wymiary_domyslne`, panel dopisuje „(robocze, do potwierdzenia)”); inny gabaryt = błąd `gabaryt`;
  - waga ze składu albo domyślna (`defaultWeightKg` w konfiguracji **reguły przewoźnika**), z uwzględnieniem wymagań konkretnej usługi;
  - kwota pobrania z zamówienia. Przy nadaniu adapter sprawdza propozycję pobrania i wymogi usługi Allegro;
  - kod kuriera i punkt odbioru puste bez problemu: metodę dostawy i punkt Allegro bierze z zamówienia. Dlatego
    poprawka adresu na karcie nie zmienia punktu przy tym module: pole jest tylko do odczytu, a `poprawDostawe`
    odmawia zmiany punktu (`punktWybieraKanal`, reguła jak przy nadaniu); wyjściem jest zmiana sposobu wysyłki.
- **Test zakresu przesyłek**: `npm run cien -- allegro-wysylam-test [--konto <id>]`: jedno
  `GET /shipment-management/shipments/00000000-0000-4000-8000-000000000000`; 404 albo 200 = zakres działa,
  403 = brak zakresu (komunikat podaje, którego). Wynik bez tokenów.
- **Odczyt propozycji dostawy** (`readDeliveryOptions`, `GET /shipment-management/delivery-proposals/{orderId}`):
  parser przepisuje polami tylko `deliveryType`, `packageType` i `limits` (kwoty, wymiary, waga); `suggestedInput`
  (nadawca i odbiorca, czyli dane osobowe) odrzuca w całości. Nic z tego nie idzie do bazy, logów ani alertów.
  Metoda **nie jest podpięta do panelu**: specyfikacja wymaga do niej zakresu `allegro:api:shipments:write`.
- **Treść komendy `create-commands`** (`lib/wysylka/zlecenie-allegro.ts`, `buildCreateCommandPayload`): nadpisuje
  w `suggestedInput` paczki, pobranie i ochronę według danych zamówienia oraz ustawień nadania. Pomija przestarzałe `deliveryMethodId` i `credentialsId`.
- **Wymiary do limitu metody dostawy** (`dopasujWymiaryDoLimitu`): przy nadaniu robocze wymiary gabarytu (tylko
  z ostrzeżeniem `wymiary_domyslne`) są przycinane do `limits.dimensions` opcji PACKAGE z `delivery-proposals`
  (metody zagraniczne mają mniejsze skrytki). Kilka opcji z różnymi skrytkami = bez przycięcia (opcja nie ma
  identyfikatora metody). Po przycięciu wynik nadania niesie informację „Wymiary przycięte … paczka musi się zmieścić
  w … cm”; potwierdzenia przed wysłaniem nie ma (ostrzeżenia zbiera host bez propozycji Allegro). Odmowa
  `DIMENSIONS_VALIDATION_ERROR` pokazuje wysłane wymiary i limit (albo: nie podało / nieczytelny / niejednoznaczny).
- **Telefon z prefiksem kraju** (wymóg Allegro od 01.10.2026): przed wysłaniem komendy
  `create-commands` (tryb nadawania, `allegro.wysylam.zapis.v1`) telefon nadawcy i odbiorcy przechodzi przez wspólny
  odczyt `lib/wysylka/telefon.ts` do postaci „+48600100200”. Numer polski bez prefiksu (np. „600 100 200”) dostaje
  +48 tylko wtedy, gdy kraj tej osoby to PL albo kraju brak; przy innym kraju (np. CZ, SK, HU, też 9 cyfr) numer bez
  „+” albo „00” to błąd „dodaj prefiks kraju”, nie cichy +48. Numer zagraniczny z „+” albo „00” zostaje ze swoim
  prefiksem. Pusty telefon zostaje bez zmian (rozstrzyga Allegro), ale telefon złożony z samych separatorów
  (np. „-”) to błąd „nieczytelny”. Numer nieczytelny albo zagraniczny bez prefiksu
  kończy się błędem „telefon odbiorcy (nadawcy) nieczytelny albo bez prefiksu kraju” bez wysyłki do Allegro: popraw
  telefon w karcie zamówienia (odbiorca) albo w danych nadawcy na koncie Allegro, z których Allegro buduje
  propozycję dostawy (nadawca), i kliknij ponownie. Zamówienie odbioru
  przez kuriera (`pickups/create-commands`) używa tego samego odczytu dla telefonu nadawcy.
- **Zamawianie kuriera** (`allegro.wysylam.zapis.v1`, zdolność `shipment.pickup`, włącznik „Zamawianie kuriera
  z Kompletora” na karcie „Wysyłam z Allegro”, domyślnie wyłączony): przycisk „Zamów kuriera” w kolejce pakowania
  zamawia odbiór przesyłek z numerem nadania na koncie Allegro tych przesyłek. Adapter czyta przewoźnika każdej
  przesyłki (`GET /shipment-management/shipments/{id}`) i bierze tylko przesyłki przewoźników z pola „Przewoźnik odbioru”
  (identyfikatory przewoźników w Allegro po przecinku, np. `ALLEGRO, INPOST`, albo `*` = paczki wszystkich przewoźników,
  także do automatów i punktów; puste albo z błędnym wpisem = `ALLEGRO`, Allegro One; odczyt i porównanie w jednym
  miejscu: `przewoznicyOdbioruZKonfiguracji` i `obejmujePrzewoznika` w `lib/adaptery/allegro-wysylam-zapis.ts`).
  Przy kilku przewoźnikach przesyłka bez danych o transporcie trafia do grupy swojego przewoźnika w Allegro (klucz
  `x_<przewoźnik>`), więc paczki różnych przewoźników idą w osobnych odbiorach. Potem terminy z `POST /shipment-management/pickup-proposals` (tylko podpowiedź),
  komendę `POST /shipment-management/pickups/create-commands` z deterministycznym `commandId` i odczyt wyniku
  `GET .../create-commands/{commandId}`. Brak wyniku po wysłaniu = „nie wiadomo, sprawdź w Allegro”, bez ponawiania.
  Adres odbioru z danych nadawcy firmy. Anulowania odbioru w API Allegro nie ma. Przesyłki na kilku kontach Allegro
  naraz: odmowa z powodem. Zakresy: te same co nadawanie (`shipments:read`, `shipments:write`). Przesyłki, które wg
  śledzenia przewoźnik już ma (chwila przekazania albo stan drogi dowodzący przekazania: przekazana, w drodze, w
  doręczeniu, w punkcie, doręczona, zwrot; także anulowana), nie idą do komendy ani do licznika przy pasku (tylko z
  włączonym „Śledź paczki aż do doręczenia”, [Pakowanie](pakowanie.md)); „problem” i „awizo” bez chwili przekazania
  idą. Allegro odrzuca odbiór przesyłki u przewoźnika (`OPENNET_ERROR` ze wskazaniem `shipmentIds`), a ekran tłumaczy
  tę odmowę jako „przesyłka jest już u przewoźnika, w innym zamówionym odbiorze albo została anulowana”.
- **Automat odbioru** (pole „Zamawiaj kuriera automatycznie” na karcie „Wysyłam z Allegro”, domyślnie wyłączone, obok
  limit zamówień dziennie, domyślnie 3): zadanie workera co 2 minuty zamawia odbiór tą samą drogą co przycisk, jako
  „automat Kompletora”. Reguła (`ocenAutomatuPoPrzesylkach` w `lib/wysylka/kurier-regula.ts`):
  1. dzień = pierwszy dzień odbioru z harmonogramu z oknem, które da się jeszcze zamówić; godzina graniczna dziś =
     `zamkniecieDnia` („wyślemy dziś do” albo koniec okna minus 60 minut, co wcześniej); „Przyjechał” zamyka dzień;
  2. przesyłki = te spoza przyjętych odbiorów od wczoraj, po liście przesyłek zlecenia (`CourierPickupOrder.shipmentRefs`;
     zlecenia sprzed tej kolumny po czasie utworzenia), czekające wg `czekaNaKuriera`; przesyłka sprzed dzisiejszej
     północy tylko z udanym odczytem śledzenia (`Shipment.trackOkAt`) z ostatnich 2 h. Wczorajsze zlecenia bierze tylko
     automat i tylko z bazy: identyfikator wczorajszego odbioru nie idzie do Allegro (bez `GET /pickups/{id}`). Ręczne
     „Zamów kuriera”, „Zamów drugi raz”, okno i licznik paska liczą jak dotąd odbiory od dziś. Przesyłka z odbioru z
     dnia D, której kurier nie zabrał, w dniu D+1 jest poza automatem (ręcznie można ją zamówić), a w D+2 wraca do
     automatu: od 07:00, o ile śledzenie z ostatnich 2 h potwierdza, że czeka (okno „wczoraj” to dzień kalendarzowy, więc
     po piątkowym odbiorze wraca już w poniedziałek);
  3. od 07:00, gdy najstarsza czeka godzinę, najpóźniej pół godziny przed godziną graniczną, najwcześniej 5 minut po
     przesyłce; kolejne zamówienie dnia obejmuje przesyłki spoza przyjętych odbiorów (jak „Zamów drugi raz”);
  4. limit przyjętych zamówień automatu na dzień (pole `zamawianieKurieraAutomatLimit`), ostatnie miejsce na ostatnie
     zamówienie dnia;
  5. błąd przejściowy (sieć, 429, 5xx, długa odpowiedź, także w trakcie podziału na odbiory) = ponowienie po 5/10/20/30
     minutach, bez liczenia do limitu odmów; stan dnia w zamkniętym wierszu `Alert` rodzaju `KURIER_AUTOMAT_STAN`;
  6. pewna odmowa przesyłki (wskazana w powodzie albo druga odmowa z jej udziałem) = przesyłka wyłączona z automatu do
     zmiany stanu drogi albo ręcznego zamówienia, jeden alert na przesyłkę; jedna odmowa kilku przesyłek bez wskazania =
     przy kolejnej próbie każda osobno;
  7. automat zatrzymany dziś z alertem: dwie odmowy dnia bez wyjaśnienia (także odmowy bez wysłania; ta sama lista nie
     wraca do Allegro bez nowej przesyłki), niewiadoma na koncie, ręczne „nie przyjął”.
  Grupy po przewoźniku transportu i podział po odmowie „osobne odbiory” bez zmian; odmowa jednej grupy nie zatrzymuje
  pozostałych. Przy „Przewoźnik odbioru” z kilkoma przewoźnikami (lista albo `*`): gdy zlecenia automatu z samymi
  paczkami jednego przewoźnika dostały pewną odmowę w dwóch kliknięciach dnia (`przewoznicyBezOdbioruNaDzien`), paczki
  tego przewoźnika wypadają z automatu do końca dnia, ich odmowy nie liczą się do punktu 7, a przychodzi jeden alert
  (i zdanie pod paskiem) „Allegro nie zamawia kuriera dla paczek X, nadaj je w punkcie albo automacie przewoźnika”.
  Paczki pozostałych przewoźników automat zamawia dalej; ręczny przycisk zostaje. Odmowa z kodem zaległości u
  przewoźnika (`*_DEBT_COLLECTION`, np. `PICKUP_INPOST_DEBT_COLLECTION`; `przewoznicyZZalegloscia`) wyłącza go tak samo
  już po pierwszej odmowie, także przy jednym przewoźniku w „Przewoźnik odbioru”, bez dzielenia na pojedyncze paczki;
  alert (od razu, jeden na dzień) i pasek mówią „InPost wstrzymał odbiory: zaległość na koncie u przewoźnika. Sprawdź
  płatności w InPost…”. Pozostałe grupy tego przewoźnika w tym samym kliknięciu nie wychodzą do Allegro, a taka odmowa
  nie liczy się do limitu odmów dnia ani do wyłączenia pojedynczej przesyłki. Odbiór zamówiony ręcznie po odmowie
  zdejmuje blokadę automatu. Następnego dnia automat próbuje znowu jedną zwykłą grupą.
- **Przesyłki bez odbioru** (przewoźnik w Allegro spoza „Przewoźnik odbioru”, np. paczka nadawana w automacie
  paczkowym albo w punkcie, gdy pole nie ma `*`): Kompletor zapisuje przy przesyłce sam fakt, czyli przewoźnika przesyłki w Allegro
  (`Shipment.pickupCarrierKey`), a o tym, czy przesyłka czeka na kuriera z Kompletora, decyduje przy każdym wyborze
  przesyłek (pasek, okno, zamówienie ręczne i automat) porównanie tego przewoźnika z bieżącym „Przewoźnik odbioru”
  (wielkość liter bez znaczenia). Przesyłka z innym przewoźnikiem nie liczy się na pasku, nie pokazuje w oknie i nie
  idzie do zamówienia odbioru; pod paskiem jest zdanie, ile takich przesyłek jest i u jakich przewoźników, więc
  zniknięcie z licznika nie jest ciche. Zmiana „Przewoźnik odbioru” od razu przywraca albo ukrywa te przesyłki, bez
  poprawiania danych. Przewoźnik trafia do przesyłki przy jej utworzeniu (z tego samego odczytu co numer nadania, bez
  dodatkowego żądania; adapter nadania dostaje „Przewoźnik odbioru” z karty, tak jak zamawianie) albo przy zamawianiu
  odbioru albo oknie, w którym Allegro podało przewoźnika przesyłki (po zapisie wyniku zlecenia, poza jego transakcją:
  błąd tego zapisu nie cofa wyniku). Przesyłka bez zapisanego przewoźnika (utworzona przed tą zmianą, albo gdy Allegro
  przy utworzeniu go nie podało) liczy się na pasku jak dotąd. Zamówienie, w którym wszystkie przesyłki z listy okazały
  się innego przewoźnika, kończy się bez żądania do Allegro i bez wiersza zlecenia; automat nie liczy go do odmów dnia
  i nie wysyła alertu, a kolejny przebieg już tych przesyłek nie widzi. Anulowana albo nieznana w Allegro przesyłka
  przewoźnika nie dostaje (to sprawa dla człowieka, zostaje zwykła odmowa). Każde kolejne zamówienie to kolejny odbiór
  w Allegro: czy przewoźnik liczy za nie opłaty, zależy od umowy firmy.

## Ograniczenia modułu podglądu

- nie tworzy, nie anuluje i nie odbiera przesyłek, nie pobiera etykiet ani protokołów: strażnik
  `assertAllegroWysylamReadOnly` (`lib/zrodla/allegro-wysylam.ts`) przepuszcza wyłącznie GET
  `/shipment-management/delivery-proposals/{uuid}`, `/shipment-management/shipments/{uuid}` i
  `/order/carriers/{carrier}/tracking` z samym parametrem `waybill`; `create-commands`,
  `cancel-commands`, `pickups`, `pickup-proposals`, `label`, `protocol`, `delivery-services` (przestarzałe, usunięcie
  w I kw. 2027), ścieżki z `..` albo z zapytaniem kończą się `ReadOnlyViolation` przed wysyłką;
- nie zna punktu odbioru ani adresu odbiorcy (system nie przechowuje adresów klientów);
- blok na karcie zamówienia nie czyta `delivery-proposals` i nie woła Allegro.

Śledzenie (wersja z nadawaniem, po włączeniu w Ustawienia → Wysyłka i druk → Przewoźnicy → „Automatyczne statusy wysyłki” → „Których
przewoźników pytać o paczki”): szczegóły przesyłki (`carrier`, `packages[].waybill`), potem
`GET /order/carriers/{carrierId}/tracking?waybill=…` (zakres odczytu zamówień). Statusy `IN_TRANSIT`,
`RELEASED_FOR_DELIVERY`, `AVAILABLE_FOR_PICKUP`, `NOTICE_LEFT`, `DELIVERED`, `RETURNED` = paczka u przewoźnika;
`PENDING` albo brak historii = przed nadaniem; przesyłki nie ma (404) = anulowana, koniec sprawdzania; historii nie ma
(404 przy śledzeniu, np. przewoźnik bez historii w Allegro) = stan nieznany, sprawdzanie trwa (niepotwierdzone na sandboksie).

## Tokeny i zakresy

Adapter używa **tej samej pary tokenów co `allegro.v1`** na tym samym koncie (refresh token Allegro jest jednorazowy,
druga para by się gryzła). Odświeżenie idzie przez `AllegroTokens` i rotację pod blokadą konta
(`rotateAccountSecrets`): dwa adaptery z wygasłym tokenem robią jedno odświeżenie. Integracja ma rodzaj `carrier`,
id `ALLEGRO/<konto>` (`lib/wysylka/allegro-konto.ts`, `createWysylamAdapter`).

| Zakres | Po co | Kto prosi |
|---|---|---|
| `allegro:api:orders:read` | dziennik zamówień (`allegro.v1`) | `allegro-autoryzuj` (bez zmian) |
| `allegro:api:shipments:read` | `GET shipments/{id}`, test zakresu przesyłek | `allegro-autoryzuj --z-przesylkami` |
| `allegro:api:shipments:write` | `delivery-proposals`, tworzenie i anulowanie przesyłek, etykieta (`allegro.wysylam.zapis.v1`) | funkcja „Nadawanie Wysyłam z Allegro” w autoryzacji konta (`lib/zrodla/allegro-zakresy.ts`) |

## Kroki właściciela konta

1. Podgląd przesyłek Allegro działa od razu, bez nowej autoryzacji: Zamówienia → zamówienie z Allegro → sekcja
   „Przesyłka” → „Policz przesyłkę” (uprawnienie `pakowanie.stanowisko`).
2. (Opcjonalnie) odczyt przesyłek: `npm run cien -- allegro-autoryzuj --z-przesylkami [--konto <id>]`, otworzyć link,
   zatwierdzić „odczyt zamówień i odczyt przesyłek”. Komenda zapisuje nową parę (zastępuje dotychczasową, ta sama
   para dla obu adapterów) i od razu robi oba testy połączenia.
3. Sprawdzenie: `npm run cien -- allegro-wysylam-test [--konto <id>]` → `OK: zakres przesyłek działa`.
4. Do nadawania włącz funkcję „Nadawanie Wysyłam z Allegro” w autoryzacji konta Allegro. Zakres `shipments:write` obejmuje odczyt propozycji dostawy i tworzenie przesyłek.

## Niepewne pola (do potwierdzenia na żywo po autoryzacji)

W kodzie oznaczone komentarzem „NIEPEWNE” albo „DO POTWIERDZENIA”.

- Czy `value` (wymiary, waga) i `amount` przychodzą liczbą czy tekstem: przykłady w specyfikacji są niespójne. Parser
  przyjmuje oba; komenda wysyła liczbę dla `value` i tekst `\d+.\d{2}` dla `cashOnDelivery.amount`.
- Dokładny kształt `additionalServices` (raz pole `sendingAtPoint`, raz tekst w tablicy; dotyczy InPost): parser go
  pomija, komenda przepisuje go z `suggestedInput` bez zmian.
- Czy `GET shipments/{id}` z nieistniejącym UUID daje 404 przy samym zakresie `shipments:read` (test zakłada 404 albo
  200 = zakres działa, 403 = brak zakresu).
- Wymiary gabarytów Allegro A/B/C dla naszych metod dostawy i limit wagi (dziś robocze 8/19/41×38×64 cm, do 30 kg):
  potwierdzić z `limits.dimensions` i `limits.weight` z `delivery-proposals`.
- Czy `allegro:api:orders:read` nadal otwiera któryś z tych zasobów (wpis Allegro z 23.08.2023 nazywa zakresy
  przesyłek alternatywą, obecna specyfikacja wymienia tylko zakresy przesyłek).
- Jednostki inne niż `CENTIMETER` i `KILOGRAMS` (parser zna też `MILLIMETER`, `METER`, `GRAMS`; inna = błąd odczytu).
