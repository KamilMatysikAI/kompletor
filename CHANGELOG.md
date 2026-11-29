# Dziennik zmian

Każde publiczne wydanie Kompletora: co się zmieniło i co zrobić przy aktualizacji. Wersje mają postać RRRR.MM.DD (data wydania).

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
