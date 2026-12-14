# API operatora: wiele firm na jednej instalacji

API pod `/api/operator/v1/` jest dla administratora instalacji, który prowadzi na jednym serwerze Kompletora kilka firm
(`APP_MODE=hosted`, [Instalacja](instalacja.md), „Hosting wielu firm”). Pozwala z własnego narzędzia (panel
administracyjny, arkusz, skrypt rozliczeń) założyć firmę z zaproszeniem właściciela, zobaczyć listę firm, ich zużycie za okres, przełączyć istniejące moduły firmy
i prowadzić konto hostingu firmy: okres próbny, zaległą płatność, zawieszenie i zamknięcie.

To nie jest API dla systemów jednej firmy. Systemy sklepu (stany, zamówienia) łączą się kluczem firmy przez
[API Kompletora](api.md), które widzi wyłącznie dane tej jednej firmy.

**Odpowiedzi nie zawierają danych klientów sklepu** (zamówień, adresów, nabywców). Tylko dane firmy (profil, osoby
z kontami w panelu) i liczniki.

Przykłady niżej mają fikcyjne dane: adres `https://kompletor.example.invalid`, firmy `firma-a` i `firma-b`.

## Włączenie

API jest domyślnie wyłączone. Włącza je zmienna środowiskowa panelu:

```
OPERATOR_API_TOKEN=<min. 32 znaki, np. wynik: openssl rand -hex 32>
```

Bez tej zmiennej (albo z krótszą wartością) **każda** trasa pod `/api/operator/` odpowiada `404 {"error":"Nie znaleziono"}`,
niezależnie od nagłówków (wyjątek: metoda, której trasa nie obsługuje, dostaje 405, patrz „Kody błędów”). Token trzymaj jak hasło administratora serwera; po
wycieku zmień wartość i zrestartuj panel.

Uwierzytelnienie:

```
Authorization: Bearer <OPERATOR_API_TOKEN>
```

Token porównywany jest w stałym czasie. Brak albo zły token = `401 {"error":"Brak albo zły token operatora"}`.

Panel zamknięty bramką Basic Auth (`BASIC_AUTH_USER` i `BASIC_AUTH_PASSWORD`) nie wymaga jej dla `/api/operator/`:
nagłówek `Authorization` niesie token operatora, więc bramką tych tras jest sam token (tak samo jak dla `/api/v1`,
MCP i agenta druku).

Opcjonalny nagłówek `Kompletor-Operator-Osoba: <tekst>` (np. e-mail osoby, która kliknęła w Twoim narzędziu; do 64
znaków `[A-Za-z0-9@._+-]`, inne znaki są usuwane) trafia do historii firmy jako `operator:<osoba>`. Bez nagłówka wpis ma
autora `operator`.

## Ogólne

- Bazowy adres: `<adres instalacji>/api/operator/v1`. JSON, UTF-8, każda odpowiedź z `Cache-Control: no-store`.
- `{firma}` w ścieżce = `id` firmy (`[a-z0-9_-]{1,64}`) albo jej `slug`. Nieistniejąca firma = `404 {"error":"Nie ma takiej firmy"}`.
- Daty: ISO 8601 UTC (`2026-11-12T13:55:00.000Z`). Koszt AI w groszach (liczby całkowite).
- Nowe pola mogą dojść w kolejnych wersjach; Twój klient ma ignorować pola, których nie zna.

## Limity zapytań

- 120 żądań na minutę na instalację (okno przesuwne w pamięci procesu; przy kilku instancjach panelu: na instancję).
- 30 nieudanych uwierzytelnień na 10 minut z jednego adresu IP; po przekroczeniu kolejne złe próby z tego adresu dostają 429 do końca okna. Poprawny token przechodzi zawsze, także z zablokowanego adresu (wspólny adres pośrednika nie odetnie operatora). Żądania, w których panel nie zna adresu klienta (brak nagłówka pośrednika), nie są liczone do tego limitu.
- Przekroczenie: `429 {"error":"Za dużo żądań, spróbuj później","ponowZaSekund":N}` i nagłówek `Retry-After: N`.
- Treść żądania najwyżej 16 KB (`413 {"error":"Za duża treść żądania"}`).

## Kody błędów

Każdy błąd ma postać `{"error":"<tekst po polsku>", ...szczegóły}`, z wyjątkiem 405.

| Kod | Kiedy | Dodatkowe pola |
|---|---|---|
| 400 | złe dane wejściowe (pole, format, wartość spoza listy), zły JSON | `pole` (np. `limity.uzytkownicy`) |
| 401 | brak albo zły token | — |
| 404 | API wyłączone, brak firmy, brak modułu, nieznana trasa | — |
| 405 | metoda nieobsługiwana przez trasę (np. `DELETE /firmy`). Odpowiedź daje sam serwer aplikacji, zanim sprawdzi token: bez treści JSON, także przy wyłączonym API | — |
| 409 | operacja niemożliwa w tym stanie instalacji albo firmy: zakładanie firmy i zaproszenie poza trybem hostingu albo bez `PANEL_URL`, zajęty slug (także przy ponowieniu żądania), zaproszenie do firmy, która ma już właściciela, firma wyłączona albo zawieszona, osoba już w firmie | `pole` (np. `slug`) |
| 413 | treść większa niż 16 KB, także bez nagłówka `Content-Length` (treść liczona w trakcie czytania) | — |
| 429 | limit zapytań | `ponowZaSekund` |
| 500 | błąd serwera (bez szczegółów) | — |

## Lista firm: `GET /firmy`

Firmy instalacji po `id` rosnąco, stronami.

Parametry: `limit` (1–500, domyślnie 200), `po` (id ostatniej firmy z poprzedniej strony), `aktywne` (`tak` | `nie` |
`wszystkie`, domyślnie `wszystkie`), `moduly` (`tak` | `nie`, domyślnie `nie`).

```bash
curl -s -H "Authorization: Bearer $OPERATOR_API_TOKEN" "https://kompletor.example.invalid/api/operator/v1/firmy?limit=50"
```

```json
{
  "firmy": [
    {
      "id": "firma-a",
      "slug": "firma-a",
      "nazwa": "Firma A",
      "aktywna": true,
      "zalozona": "2026-11-01T10:00:00.000Z",
      "ostatniaAktywnosc": "2026-11-12T09:12:00.000Z",
      "hosting": { "stan": "trial", "pakiet": "Start" },
      "osoby": 3
    }
  ],
  "nastepna": "firma-b"
}
```

- `ostatniaAktywnosc` = najpóźniejsze wejście dowolnej osoby do panelu tej firmy (null, gdy nikt).
- `hosting` = null dla firmy bez konta hostingu.
- `osoby` = aktywne konta z dostępem do firmy (przynależność i konto osoby aktywne), stan na teraz.
- `moduly=tak` dodaje każdej firmie pole `moduly` w kształcie jak w „Moduły firmy” niżej: stan przełączników wielu firm jednym zapytaniem.
- `nastepna` = wartość do `po` na kolejną stronę albo null.

## Szczegóły firmy: `GET /firmy/{firma}`

```json
{
  "id": "firma-a",
  "slug": "firma-a",
  "nazwa": "Firma A",
  "aktywna": true,
  "zalozona": "2026-11-01T10:00:00.000Z",
  "ostatniaAktywnosc": "2026-11-12T09:12:00.000Z",
  "daneDoFaktury": {
    "nazwa": "Firma A sp. z o.o.", "nip": "1234563218", "ulica": "Przykładowa 1", "kodPocztowy": "00-001",
    "miasto": "Warszawa", "kodKraju": "PL", "email": "biuro@example.com", "telefon": "+48 600 000 000"
  },
  "osoby": [
    { "email": "wlasciciel@example.com", "imie": "Jan Przykładowy", "rola": "WLASCICIEL", "aktywna": true, "ostatniaAktywnosc": "2026-11-12T09:12:00.000Z", "dolaczyla": "2026-11-01T10:00:00.000Z" }
  ],
  "hosting": null
}
```

- `daneDoFaktury` = profil z **Ustawienia → Dokumenty i faktury → Dane firmy**; null, gdy firma go nie uzupełniła. Pola niewypełnione = null.
- `osoby` = konta panelu z dostępem do firmy (rola `WLASCICIEL` | `BIURO` | `MAGAZYN`), najpierw właściciele. Bez haseł, sesji i uprawnień szczegółowych.
- `hosting` = obiekt jak w „Konto hostingu” albo null.

## Zużycie: `GET /firmy/{firma}/zuzycie`

Liczniki za okres. Parametry: `miesiac=RRRR-MM` (miesiąc kalendarzowy w strefie Europe/Warsaw) **albo** para `od` +
`do` (ISO, `od` włącznie, `do` wyłącznie, okres do 366 dni). Bez parametrów: bieżący miesiąc.

```json
{
  "okres": { "od": "2026-10-31T23:00:00.000Z", "do": "2026-11-30T23:00:00.000Z" },
  "zamowienia": { "razem": 412, "wgKanalu": { "ALLEGRO": 300, "WOO": 112 } },
  "ai": { "wywolania": 25, "tokenyWejscie": 120000, "tokenyWyjscie": 30000, "kosztGrosze": 412 },
  "uzytkownicy": 3,
  "kontaKanalow": 2,
  "limity": { "zamowieniaNaMiesiac": 500, "uzytkownicy": 5, "kontaKanalow": null },
  "przekroczenia": { "zamowienia": false, "uzytkownicy": false, "kontaKanalow": false }
}
```

- `zamowienia` = zamówienia przyjęte do Kompletora w okresie (chwila przyjęcia, nie złożenia w sklepie), bez podzamówień „dośle później”. Klucze `wgKanalu` = rodzina kanału (`WOO`, `ALLEGRO`, `EMPIK`, `EASYTOOLS`, `BL_INNE`, `RECZNE`, `SHOPER`, `PRESTASHOP`, `IDOSELL`, kolejne mogą dojść), tylko niezerowe.
- `ai` = suma zapisów zużycia AI w okresie.
- `uzytkownicy` = aktywne konta z dostępem do firmy, `kontaKanalow` = aktywne konta kanałów sprzedaży (bez dostawców AI); oba stan na teraz, nie za okres. Różnica z ekranem „Rozliczenia” i banerem w panelu: panel liczy osoby po aktywnym dostępie do firmy, a API dodatkowo pomija konta wyłączone dla całej instalacji (rzadkie, poleceniem administratora), więc przy takim koncie panel pokaże o jedną osobę więcej.
- `limity` = z konta hostingu (null = bez limitu; całe pole null, gdy firma nie ma konta hostingu). `przekroczenia.zamowienia` liczone tylko przy pełnym miesiącu (`miesiac` albo domyślnie), inaczej false. Przekroczenie niczego nie blokuje.

## Konto hostingu: `GET | PUT | DELETE /firmy/{firma}/hosting`

Obiekt konta:

```json
{
  "stan": "active",
  "pakiet": "Firma",
  "limity": { "zamowieniaNaMiesiac": 1500, "uzytkownicy": 10, "kontaKanalow": null },
  "koniecProby": null,
  "terminPlatnosci": null,
  "komunikat": null,
  "utworzone": "2026-11-12T10:00:00.000Z",
  "zmienione": "2026-11-12T10:00:00.000Z"
}
```

| Pole | Typ | Znaczenie |
|---|---|---|
| `stan` | `trial` \| `active` \| `past_due` \| `suspended` \| `closed` | wymagane przy zapisie |
| `pakiet` | tekst do 60 znaków albo null | nazwa do pokazania firmie, bez wpływu na działanie |
| `limity.*` | liczba całkowita 0–10 000 000 albo null | null = bez limitu; całe `limity` można pominąć (= wszystkie null) |
| `koniecProby` | data ISO albo null | termin na banerze okresu próbnego. Przy `active` z minioną datą firma do końca miesiąca pierwszego płatnego okresu widzi pasek „Okres próbny zakończony”: gdy przestawiasz konto na `active` **przed** końcem próby (klient zapłacił wcześniej), wyślij `koniecProby: null`, inaczej w dniu dawnego końca próby pasek się pojawi |
| `terminPlatnosci` | data ISO albo null | termin na banerze zaległej płatności |
| `komunikat` | tekst do 500 znaków albo null | dodatkowe zdanie od administratora na banerze |

- `GET` → `200 {"hosting": <obiekt> | null}`.
- `PUT` (treść = obiekt bez `utworzone` i `zmienione`; pominięte pola = null) zakłada albo zastępuje konto w całości → `200 {"hosting": <obiekt>, "zmienione": true|false}`; `false` = identyczne z zapisanym, bez wpisu w historii. Nieznane pola = 400.
- `DELETE` usuwa konto (firma działa jak bez hostingu) → `200 {"hosting": null, "zmienione": true|false}`.
- Każdy zapis zmieniający stan zostawia wpis w historii firmy: `entity = "Organization.hosting"`, autor `operator` albo `operator:<osoba>`, stan przed i po.

```bash
curl -s -X PUT -H "Authorization: Bearer $OPERATOR_API_TOKEN" -H "Content-Type: application/json" \
  -H "Kompletor-Operator-Osoba: admin@example.com" \
  -d '{"stan":"past_due","pakiet":"Firma","terminPlatnosci":"2026-11-20T23:00:00.000Z"}' \
  "https://kompletor.example.invalid/api/operator/v1/firmy/firma-a/hosting"
```

### Co widzi firma w każdym stanie

| Stan | Logowanie | Panel | Sklepy (wejście zamówień, stany) | Baner |
|---|---|---|---|---|
| brak konta | jak dotąd | jak dotąd | jak dotąd | brak |
| `trial` | tak | pełny | działa | „Okres próbny do …” i komunikat |
| `active` | tak | pełny | działa | brak (chyba że przekroczony limit albo komunikat); po okresie próbnym do końca miesiąca pierwszego płatnego okresu pasek informacyjny „Okres próbny zakończony” |
| `past_due` | tak | pełny | działa | „Zaległa płatność, termin …” i komunikat; bez `terminPlatnosci` „Zaległa płatność” bez daty (wyjątek: konto, które stare wydanie ustawiło na `past_due` po okresie próbnym, do końca miesiąca pierwszego płatnego okresu widzi „Okres próbny zakończony”) |
| `suspended` | tak | **tylko odczyt i eksport**; zapisy, druk i nadawanie etykiet są wstrzymane z komunikatem | **działa**: zamówienia dalej wpadają, stany idą do sklepów | „Konto zawieszone: tylko odczyt” i komunikat, także na stanowisku pakowania |
| `closed` | **nie**: komunikat na ekranie logowania, otwarte sesje kończą się przy następnym kliknięciu | — | działa jak przy `suspended`, dane zostają | — |

Szczegóły zawieszenia (`suspended`):

- Panel zawieszonej firmy łączy się z bazą w trybie tylko do odczytu, więc każdy zapis odrzuca sama baza. Akcja, która próbuje zapisać, pokazuje komunikat o zawieszonym koncie.
- Zespół: dodanie osoby, zmiana roli, wyłączenie osoby, wysłanie i cofnięcie zaproszenia są wstrzymane z tym samym komunikatem. Przyjęcie zaproszenia też jest wstrzymane; zaproszenie zostaje ważne do swojego terminu i da się je przyjąć po odwieszeniu.
- Przesyłki: utworzenie przesyłki i pobranie etykiety są wstrzymane, nic nie idzie do przewoźnika. Przesyłka dostaje komunikat „Konto firmy jest zawieszone…” i **nie ponawia się sama**: po odwieszeniu kliknij „Utwórz przesyłkę” ponownie (ta sama referencja, nie powstanie druga paczka). Anulowanie przesyłki z panelu też jest wstrzymane (komunikat „Konto firmy jest zawieszone: anulowanie przesyłki z panelu jest wstrzymane”); paczkę nadaną przed zawieszeniem anuluj w panelu przewoźnika. Anulowanie zlecone workerowi przed zawieszeniem kończy się normalnie.
- Kurier: ustawienie „Zamawiaj kuriera automatycznie” (konto przewoźnika) nie zamawia podjazdu, dopóki konto jest zawieszone; po odwieszeniu następny przebieg zamawia jak zwykle. Zamówienie kuriera przyciskiem w panelu też jest wstrzymane (jak każdy zapis).
- Lista zamówień działa, ale bez kolumny z nazwą klienta: podgląd danych klienta wymaga wpisu w dzienniku podglądów, którego panel tylko do odczytu nie zapisze.
- Dokumenty: faktury, korekty i dokumenty WZ (wFirma) oraz wysyłka do KSeF są wstrzymane. Czekają w kolejce i wychodzą po odwieszeniu, bez klikania. Lustro stanów z programu do faktur (sam odczyt) działa dalej.
- Zapis ofert w sklepach jest wstrzymany.
- Klucze API (`/api/v1`) i MCP działają dalej (odczyt danych i przyjmowanie zamówień); nadawanie przesyłek, dokumenty i zapis ofert są przez nie wstrzymane tak samo jak w panelu. Agent druku dostaje pustą listę zleceń (nic się nie drukuje, agent nie zgłasza błędu), pobranie pliku zlecenia = `423`; raport stanu drukarek i wyników działa. Po odwieszeniu zlecenia wracają na listę, o ile nie minęło 8 h ważności zlecenia druku. Zlecenie, które agent pobrał na listę tuż przed zawieszeniem, kończy się błędem pobrania pliku (agent zgłasza „Nie udało się pobrać pliku”) i po odwieszeniu trzeba je zlecić ponownie.
- Działa dalej: pobieranie zamówień ze sklepów, wysyłka stanów do sklepów (żeby nie sprzedać towaru, którego nie ma), zmiany statusów i numerów nadania w sklepach dla przesyłek nadanych wcześniej, śledzenie przesyłek, eksporty, logowanie i zmiana hasła.
- Dokończenie ścieżki „po etykiecie” działa dalej w tle: zamówienie, któremu osoba utworzyła etykietę przed zawieszeniem (z ostatnich 3 dni), przechodzi jak zwykle do spakowania, rozchodu ze stanu i kolejnych statusów. To same zapisy w bazie Kompletora, bez przewoźnika i sklepów; bez tego etykieta byłaby, a rozchodu nie, i stan wysyłany do sklepów byłby zawyżony. Dwie różnice przy zawieszeniu: osoba nie kliknie „Nie spakowano” (panel tylko do odczytu), a cel ścieżki czekający na fakturę po dobie wygasa z alertem, bo faktury stoją. Po odwieszeniu faktura wychodzi z kolejki, a status przechodzi dalej. To samo przy `closed`.
- Szablony wiadomości do klienta: firma, która przed zawieszeniem nie otworzyła ekranu szablonów ani karty zamówienia z „Napisz do klienta”, widzi przy zawieszeniu pustą listę szablonów; startowe dochodzą przy pierwszym odczycie po odwieszeniu. Wysłanie wiadomości do klienta jest wstrzymane z komunikatem (mail nie wychodzi).

Zamknięcie (`closed`): wszystko wstrzymane jak przy `suspended`, a ponadto klucze API, MCP i stanowiska druku dostają
`403` z komunikatem o zamkniętym koncie. Zamknięcie nie wyłącza firmy ani nie kasuje danych. Wyłączenie firmy to osobna
czynność administratora instalacji.

Przekroczony limit (zamówienia w bieżącym miesiącu, użytkownicy, konta kanałów) daje ostrzeżenie na banerze w panelu,
bez blokady; widzisz je też w `przekroczenia` w „Zużyciu”.

## Moduły firmy: `GET /firmy/{firma}/moduly`, `PUT /firmy/{firma}/moduly/{klucz}`

Istniejące przełączniki firmy, te same co w Ustawieniach panelu. Przełączenie przez API działa dokładnie jak kliknięcie
w panelu (ten sam zapis i ten sam wpis w historii firmy).

`GET` →

```json
{
  "moduly": [
    { "klucz": "maile-do-zamowien", "nazwa": "Wbudowany plan maili do zamówień", "opis": "…", "wlaczony": true }
  ]
}
```

Klucze: `maile-do-zamowien` (Ustawienia → Sprzedaż i kanały → Automatyczne akcje, plan wbudowany),
`wyslane-po-przyjezdzie`, `sledzenie-przesylek`, `anulowanie-w-sklepie` (Ustawienia → Wysyłka i druk → Przewoźnicy).
Lista może się wydłużyć; ignoruj klucze, których nie znasz.

`PUT /firmy/{firma}/moduly/{klucz}` z treścią `{"wlaczony": true|false}` → `200 {"modul": <obiekt>, "zmienione": true|false}`.
Nieznany klucz = 404.

## Założenie firmy: `POST /firmy`

Tylko przy `APP_MODE=hosted` i ustawionym `PANEL_URL`. Poza trybem hostingu (self-host) i bez `PANEL_URL` odpowiedź to
`409` z komunikatem, bez żadnej zmiany w bazie. W self-hoście jedną firmę zakłada kreator `/start`.

```json
{ "nazwa": "Sklep Przykładowy", "slug": "sklep-przykladowy", "wlasciciel": { "email": "wlasciciel@firma-a.example.invalid" }, "hosting": { "stan": "trial", "pakiet": "Start", "koniecProby": "2026-12-01T00:00:00Z" } }
```

- `nazwa` wymagana (do 120 znaków). `slug` wymagany (małe litery, cyfry, myślniki, 1–40 znaków; `demo` zarezerwowany);
  panel operatora proponuje go z nazwy. Brak sluga = `400` z `pole: "slug"`, zajęty slug = `409` z `pole: "slug"`.
- Ponowienie żądania jest bezpieczne: to samo `POST /firmy` wysłane drugi raz (np. po przerwanym połączeniu, gdy
  pierwsze się zapisało) i dwa równoległe żądania z tym samym slugiem kończą się `409` na slugu, bez drugiej firmy.
  Droga naprawy po `409` na slugu: `GET /firmy/{slug}` pokaże, czy to Twoja firma; jeśli właściciel nie dostał
  zaproszenia albo link zginął, wyślij nowe przez `POST /firmy/{slug}/zaproszenie`.
- `wlasciciel.email` wymagany. Zaproszenie jest zawsze na rolę właściciela; innej roli ani uprawnień nie da się podać
  (nieznane pole = `400`).
- `hosting` opcjonalny, te same pola co w `PUT /firmy/{firma}/hosting`.

Firma powstaje z tego samego ustawienia początkowego co w kreatorze (magazyn „Główny”, domyślne reguły, program do faktur
„brak”). Firma, konto hostingu, zaproszenie i wpisy w historii firmy zapisują się razem albo wcale. Odpowiedź `201`:

```json
{
  "firma": { "id": "sklep-przykladowy", "slug": "sklep-przykladowy", "nazwa": "Sklep Przykładowy" },
  "hosting": { "stan": "trial", "pakiet": "Start", "...": "jak w GET /firmy/{firma}/hosting" },
  "zaproszenie": { "email": "wlasciciel@firma-a.example.invalid", "wazneDo": "2026-11-20T10:00:00.000Z", "wyslane": false, "link": "https://kompletor.example.invalid/zaproszenie?t=..." }
}
```

- `wyslane: true` = mail z linkiem przyjął serwer poczty instancji (`POCZTA_INSTANCJI_*`, niżej); `link` jest wtedy `null`.
- `wyslane: false` = poczty instancji nie ma albo serwer odmówił. `link` wraca **tylko w tej odpowiedzi**: przekaż go
  właścicielowi sam i nie zapisuj w logach. Konto założone z takiego linku ma hasło do zmiany przy pierwszym logowaniu.
- Link jest jednorazowy i ważny 7 dni. Właściciel ustawia na nim hasło (albo loguje się kontem, które już ma, także
  kontem z innej firmy: dostaje wtedy dostęp tylko do nowej firmy) i trafia na pulpit z powitaniem i listą uruchomienia.
- Historia firmy dostaje wpisy o założeniu, koncie hostingu i zaproszeniu (bez linku i bez tokenu).

Poczta instancji (zmienne panelu, tylko w trybie hostingu, do tego `POCZTA_WYSYLKA=1`):
`POCZTA_INSTANCJI_HOST`, `POCZTA_INSTANCJI_PORT` (domyślnie 587), `POCZTA_INSTANCJI_BEZPIECZENSTWO` (`STARTTLS`
domyślnie, `TLS`, `BRAK`), `POCZTA_INSTANCJI_LOGIN`, `POCZTA_INSTANCJI_HASLO`, `POCZTA_INSTANCJI_NADAWCA` (adres),
`POCZTA_INSTANCJI_NAZWA_NADAWCY` (domyślnie „Kompletor”). Jedna próba wysyłki; błąd poczty nie przerywa założenia firmy.

## Ponowne zaproszenie właściciela: `POST /firmy/{firma}/zaproszenie`

Tylko dla firmy **bez aktywnego właściciela**: świeżo założonej, w której nikt jeszcze nie przyjął zaproszenia (mail
nie doszedł, link wygasł albo zginął), albo takiej, w której właściciel ma wyłączony dostęp. Operator nie dopisuje osób
do działającej firmy: kolejne osoby zaprasza właściciel w panelu (Ustawienia → Zespół i dostęp). Treść:
`{"wlasciciel": {"email": "..."}}`. Te same warunki co przy zakładaniu (tylko hosting, `PANEL_URL`). Otwarte zaproszenie
na ten adres przestaje działać, nowe dostaje nowy link. Odpowiedź `201 {"zaproszenie": {...}}` jak wyżej.

`409`, gdy: firma ma już aktywnego właściciela („Firma ma już właściciela: kolejne osoby zaprasza właściciel w panelu”,
dotyczy każdej firmy, także założonej przed włączeniem hostingu i bez konta hostingu), firma jest wyłączona, konto
hostingu jest `suspended` albo `closed`, osoba już jest właścicielem, ma dostęp z inną rolą (rolę zmienia właściciel
w panelu) albo ma dostęp wyłączony (włącza go właściciel w panelu). W trzech ostatnich przypadkach pole `pole` wskazuje
`wlasciciel.email`.

Ten sam warunek obowiązuje przy przyjęciu: jeśli do firmy bez właściciela poszło kilka zaproszeń (np. na dwa adresy),
właścicielem zostaje tylko pierwsza osoba, która przyjmie swoje. Pozostałe zaproszenia przestają działać, a strona
zaproszenia mówi, że firma ma już właściciela.

## Czego API operatora nie robi

- Nie zaprasza osób innych niż właściciel i nie zmienia ról: zespół prowadzi właściciel w panelu (Ustawienia → Zespół i dostęp).
- Nie zwraca historii firmy; prowadź własny dziennik po swojej stronie.
- Nie czyta zamówień, klientów ani produktów.
- Nie wyłącza firmy i nie kasuje danych.
- Nie pobiera płatności: stan konta hostingu ustawiasz sam, na podstawie swoich rozliczeń.
