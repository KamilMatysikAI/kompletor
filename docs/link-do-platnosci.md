# Link do płatności

Link do płatności pozwala pobrać od klienta pieniądze po złożeniu zamówienia: koszt ponownej wysyłki zwróconej paczki,
różnicę po domówieniu towaru albo całą kwotę, gdy płatność w sklepie się nie udała. Klient płaci przez PayU, a wpłata sama
zapisuje się na zamówieniu. Nie trzeba podawać numeru konta ani sprawdzać wyciągu.

## Gdzie to jest

| Co | Droga z menu | Kto widzi |
| --- | --- | --- |
| Włączenie i klucze PayU | **Ustawienia** → **Integracje i agenci AI** → **Integracje** → **Płatności online (PayU)** | jak inne integracje (dostęp do ustawień) |
| Przycisk „Link do płatności” | **Zamówienia** → kliknij zamówienie → sekcja **Płatność** | uprawnienie „oznacz jako opłacone” |
| Wybór „Ponowna wysyłka” w oknie linku | jak wyżej | dodatkowo dodawanie zamówień i pełne dane klientów |
| Wysłanie linku mailem | przycisk **Wyślij mailem** przy linku albo **Napisz do klienta** → szablon „Prośba o dopłatę” | uprawnienie „wiadomość do klienta” |

Przycisk „Link do płatności” pojawia się, gdy płatności online są włączone i mają komplet kluczy. Nie ma go przy
zamówieniach anulowanych, z Allegro i w walucie innej niż złoty. Przy zamówieniu za pobraniem przycisk jest, ale działa
tylko **Ponowna wysyłka** (resztę klient płaci kurierowi). Bez uprawnienia przycisk jest wyszarzony, a po najechaniu
widać powód.

## Zanim zaczniesz

1. Wejdź w **Ustawienia** → **Integracje i agenci AI** → **Integracje** → **Płatności online (PayU)**.
2. Wpisz dane punktu płatności z panelu PayU: identyfikator punktu, drugi klucz, identyfikator i sekret OAuth.
3. Kliknij **Sprawdź połączenie**. Gdy jest dobrze, włącz płatności online i zapisz.
4. Ustaw, ile dni link ma być ważny (od 1 do 90, domyślnie 14).

Na początek możesz włączyć środowisko testowe PayU: płatności są wtedy na niby, a ścieżkę przejdziesz bez pieniędzy.

## Jak działa link

- Na karcie wybierasz kwotę, Kompletor tworzy adres `/zaplac/…` dla klienta.
- Klient otwiera adres, widzi nazwę sklepu, numer zamówienia, tytuł i kwotę oraz przycisk **Zapłać przez PayU**. Na
  stronie nie ma jego danych osobowych.
- Po wpłacie link ma stan „opłacony”, a na karcie pojawia się wpłata PayU. Gdy wpłaty pokrywają całe zamówienie,
  zamówienie przechodzi do realizacji tak samo jak po **Oznacz jako opłacone**.
- Zamówienie ma jeden aktywny link. Nowy link anuluje poprzedni.
- Sekcja **Płatność** pokazuje aktywny link: kwotę, kiedy powstał, do kiedy jest ważny i czy klient go otwierał.
  Gdy po utworzeniu linku zmienisz kwotę zamówienia, przy linku pojawia się ostrzeżenie, że kwota linku jest inna niż
  do dopłaty.

## Przypadek 1: paczka wróciła, klient płaci za ponowną wysyłkę

Ponowna wysyłka to osobne zamówienie na sam koszt wysyłki, z własną fakturą i własną przesyłką. Pierwotne zamówienie
zostaje bez zmian: ta sama kwota, ta sama faktura.

1. Otwórz zamówienie, którego paczka wróciła (wysłane, odebrane albo w reklamacji), i w sekcji **Płatność** kliknij
   **Link do płatności**.
2. Wybierz **Ponowna wysyłka**, wpisz **Koszt ponownej wysyłki (zł)** i sprawdź **Tytuł płatności** (podpowiedź:
   „Ponowna wysyłka zamówienia …”). Kliknij **Utwórz link**.
3. Kompletor zakłada zamówienie ręczne z numerem `PW-<numer zamówienia>-…`: bez towaru, z kosztem wysyłki z okna,
   z klientem, adresem (albo punktem odbioru), przewoźnikiem i sposobem dostawy z pierwotnego zamówienia. Zamówienie
   jest nieopłacone, nigdy za pobraniem, i nie rezerwuje towaru. Link do płatności powstaje na tym nowym zamówieniu.
4. Okno pokazuje numer nowego zamówienia i adres linku z **Kopiuj**. Na karcie pierwotnego zamówienia w sekcji
   **Płatność** zostaje wiersz „Ponowna wysyłka: zamówienie PW-…” z kwotą i stanem linku, przyciskami **Kopiuj** i
   **Wyślij mailem**. W historii pierwotnego zamówienia jest wpis „Założono ponowną wysyłkę”.
5. **Wyślij mailem** otwiera kartę zamówienia ponownej wysyłki z wiadomością do klienta. Wybierz szablon „Prośba o
   dopłatę”: kwota, powód, link i numer konta jako druga droga. Sprawdź treść i wyślij.
6. Po wpłacie zamówienie ponownej wysyłki idzie zwykłą drogą: do realizacji, zbieranie bez towaru, pakowanie,
   faktura z jedną pozycją (koszt dostawy), „Do wysłania” i przesyłka.

Kliknięcie **Utwórz link** dwa razy w tym samym oknie nie zakłada drugiego zamówienia ani drugiego linku. Gdy zamówienie
powstało, a link nie, okno mówi to wprost: link utworzysz na karcie zamówienia ponownej wysyłki przyciskiem **Link do
płatności** → **Cała kwota**. Gdy w tym samym oknie zmienisz koszt po założeniu zamówienia, okno poda numer i kwotę już
założonego zamówienia: zamknij okno i otwórz je jeszcze raz, żeby założyć nowe z inną kwotą.

### Co widzi pakujący

- Na stanowisku pakowania jest pasek „Ponowna wysyłka zamówienia …: nadaj ponownie zwróconą paczkę, bez zbierania
  towaru.”, lista **Pozycje (0)** i przycisk **Spakowano** (bez „Wszystko w koszyku”, bo nie ma czego odhaczać).
- Karta zamówienia ponownej wysyłki ma u góry sekcji **Płatność** baner z odnośnikiem do zamówienia źródłowego.
- Zamówienie nie ma karty do zbierania na wydruku: pakujący otwiera je z listy do pakowania.
- Przy przesyłce pojawia się ostrzeżenie „Paczka ponownej wysyłki: sprawdź wagę i wymiary zwróconej paczki”. Bez
  towaru paczka dostaje wagę domyślną z ustawień przewoźnika, więc gdy zwrócona paczka waży albo mierzy inaczej, popraw
  wagę i gabaryt przed nadaniem.

### Gdy klient nie zapłaci

- Zamówienie ponownej wysyłki czeka jak każde nieopłacone zamówienie ręczne. Automatyczny mail **Brak płatności**
  przypomina wtedy o koszcie ponownej wysyłki zamówienia źródłowego, z przyciskiem do tego samego linku (bez listy
  produktów, bo zamówienie ich nie ma).
- Bez wpłaty zamówienie anuluje się według zasad rezerwacji firmy. Jego link przestaje wtedy działać, a karta
  pierwotnego zamówienia pokazuje przy ponownej wysyłce „zamówienie anulowane”. Pierwotne zamówienie i jego faktura się
  nie zmieniają, a zwrócona paczka zostaje w magazynie do decyzji obsługi.
- Link po terminie ważności ma na karcie pierwotnego zamówienia stan „po terminie”. Nowy link utworzysz na karcie
  zamówienia ponownej wysyłki: **Link do płatności** → **Cała kwota**.

## Przypadek 2: klient domówił towar i dopłaca różnicę

1. Dodaj pozycje do zamówienia (opis w [Karcie zamówienia](karta-zamowienia.md)). Sekcja **Płatność** pokaże
   „Do dopłaty” z kwotą różnicy.
2. Kliknij **Link do płatności**. Przy opłaconym zamówieniu z różnicą od razu zaznaczone jest **Do dopłaty**.
3. Zatwierdź i kliknij **Kopiuj**, żeby wkleić link w rozmowę z klientem, albo **Wyślij mailem**.
4. Gdy klient zapłaci, wpłata zapisze się jako dopłata, a „Do dopłaty” zniknie.

## Przypadek 3: klient nie może zapłacić i dostaje link w mailu

Najczęściej nic nie musisz robić. Gdy płatności online są włączone, automatyczne maile **Brak płatności** i **Nieudana
płatność online** same mają przycisk **Zapłać za zamówienie**, a numer konta zostaje w treści obok przycisku.

- Mail bierze aktywny link zamówienia albo zakłada jeden link **Cała kwota** (kwota po odjęciu dotychczasowych wpłat).
  Ponowiona wysyłka maila nie tworzy kolejnego linku.
- Przycisku nie ma przy zamówieniu za pobraniem, z Allegro, w walucie innej niż złoty oraz gdy aktywny link na karcie
  jest na inną kwotę (ten link zostaje bez zmian).
- Gdy linku nie da się utworzyć (na przykład PayU nie odpowiada), mail i tak wychodzi, tylko bez przycisku.

Chcesz wysłać link sam:

1. Na karcie zamówienia kliknij **Link do płatności** i wybierz **Cała kwota** (przy nieopłaconym zamówieniu
   zaznaczone od razu).
2. Kliknij **Wyślij mailem** albo **Kopiuj**.

## Status zamówienia w sklepie po wpłacie

Zamówienie, którego płatność nie udała się w sklepie, czeka tam jako „oczekuje na płatność”, a sklep może je sam
anulować. Dlatego po pełnej wpłacie linkiem Kompletor wysyła do sklepu WooCommerce status **W trakcie realizacji**.
Dzieje się to tylko na koncie sklepu z włączonym zapisem statusów, tą samą kolejką co pozostałe statusy (ponowienia i
alerty jak przy innych zapisach). Kompletor nie cofa w sklepie statusu późniejszego (na przykład zrealizowanego) i
nie zmienia zamówienia zamkniętego.

Gdzie to zmienić: **Ustawienia** → **Sprzedaż i kanały** → **Kanały sprzedaży** → konto sklepu → sekcja „Zapis do
sklepu” → „Statusy w sklepie” → wiersz **Opłacone linkiem do płatności**. Wybierz inny status albo zostaw puste,
żeby niczego nie wysyłać. Wpłata zapisana przyciskiem **Oznacz jako opłacone** nie zmienia statusu w sklepie.

## Anulowanie linku

Kliknij **Anuluj link** przy aktywnym linku. Klient, który otworzy stary adres, zobaczy, że link jest nieaktualny i
ma napisać do sklepu. Link po terminie ważności działa tak samo.

Link anuluje się też sam, gdy anulujesz zamówienie albo zmienisz płatność na pobranie (wpis w historii zamówienia).
Po przywróceniu zamówienia albo zmianie pobrania z powrotem na nieopłacone stary link nie wraca: utwórz nowy.

## Gdy coś nie gra

- **Nie ma przycisku „Link do płatności”**: sprawdź, czy płatności online są włączone i mają komplet kluczy
  (**Ustawienia** → **Integracje i agenci AI** → **Integracje** → **Płatności online (PayU)**) i czy zamówienie nie
  jest anulowane, z Allegro albo w walucie innej niż złoty.
- **„Ponowna wysyłka” jest wyszarzona**: paczka jeszcze nie wyszła (zamówienie musi być wysłane, odebrane albo w
  reklamacji) albo zamówienie nie ma paczki do nadania (odbiór osobisty, sama usługa). Bez uprawnienia do dodawania
  zamówień albo do pełnych danych klientów okno odmówi z komunikatem.
- **Wiadomość „Prośba o dopłatę” nie chce się wysłać**: brakuje linku. Komunikat brzmi „Najpierw utwórz link do
  płatności na karcie zamówienia”. Utwórz link i wyślij wiadomość jeszcze raz.
- **Klient zapłacił dwa razy albo zapłacił z anulowanego linku**: wpłata i tak zapisuje się na zamówieniu, a lista
  alertów pokazuje ostrzeżenie o płatności online. Zwrot robisz w panelu PayU i zapisujesz na karcie jako zwrot.
- **Wpłata do anulowanego zamówienia**: zamówienie zostaje anulowane, alert mówi o zwrocie albo przywróceniu.
