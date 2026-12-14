# InPost Buy

Jak podłączyć konto InPost Buy (w Portalu Sprzedawcy InPost kanał może nazywać się inaczej), co Kompletor z nim robi
i jak włączyć wysyłkę stanów ofert.

> **Stan na 10.12.2026: przygotowane, sprawdzone wyłącznie na symulowanym koncie InPost Buy.** Zapis stanów stoi za
> wyłącznikiem konta i domyślnie jest wyłączony. Zanim go włączysz, przeczytaj [„Zapis stanów ofert”](#zapis-stanow-ofert-wylacznik).

## Skąd wziąć klucze

Potrzebujesz trzech wartości: **identyfikatora organizacji**, **Client ID** i **Client Secret**.

1. Zaloguj się do Portalu Sprzedawcy InPost i otwórz **Integracje → API**.
2. Kliknij **„Utwórz aplikację”** i zaznacz pięć zakresów:
   - **Kategorie**: odczyt,
   - **Oferty**: odczyt i zapis,
   - **Zamówienia**: odczyt i zapis.
3. Skopiuj **Client ID** i **Client Secret** aplikacji. Sekret przechowuj jak hasło: Kompletor zapisuje go zaszyfrowany i
   nigdzie go nie pokazuje.
4. Na tej samej stronie jest **identyfikator organizacji** (długi identyfikator w postaci
   `123e4567-e89b-42d3-a456-426614174000`) `[do potwierdzenia: dokładne miejsce na stronie]`.

Zakres zapisu ofert jest potrzebny dopiero do wysyłki stanów, ale zaznacz go od razu: zmiana zakresów to nowa aplikacja
i nowe klucze. Bez zakresów test połączenia skończy się komunikatem „brak uprawnienia do odczytu”.

## Podłączenie konta

**Ustawienia → Sprzedaż i kanały → Kanały sprzedaży → „Dodaj sklep” → kafel „InPost Buy”.** Formularz pyta o
identyfikator organizacji, Client ID i Client Secret. Po zapisie Kompletor sprawdza połączenie (token, po jednym
zamówieniu i ofercie) i pokazuje wynik na ekranie konta. Konto startuje w trybie podglądu i bez zapisu.

W „Zaawansowane” są: środowisko (produkcja albo testowe konto InPost), odstęp odczytu zamówień (najczęściej co minutę),
zakładka czasowa odczytu i **„zamówienia od (punkt cięcia)”** (niżej).

## Co Kompletor robi z kontem InPost Buy

- **Czyta zamówienia** co minutę (po dacie zmiany, z zakładką czasową), także nieopłacone i anulowane. Rezerwuje towar
  od chwili opłacenia; zamówienie odrzucone albo anulowane w kanale zdejmuje rezerwację.
- **Składa pozycje.** InPost Buy podaje każdą kupioną sztukę jako osobną linię (20 sztuk = 20 linii). Kompletor łączy je
  w pozycję po ofercie i cenie: 20 linii dwóch ofert to dwie pozycje po 10 sztuk.
- **Czyta odbiorcę i punkt:** kod paczkomatu, telefon, adres i dane do faktury (firma z NIP-em albo osoba prywatna).
- **Pobiera oferty** przyciskiem „Pobierz oferty” na ekranie konta i łączy je z produktami po SKU (identyfikator
  zewnętrzny oferty w kanale). Oferty w weryfikacji kanału liczą się jako aktywne: kanał opublikuje je bez Twojego
  działania, więc stan ma być aktualny już teraz. Oferty odrzucone i zamknięte są nieaktywne.
- **Wysyła stany ofert** (z wyłącznikiem, niżej). Stan 0 przestawia ofertę na „wyprzedana”, stan większy od zera ją
  przywraca do sprzedaży. Ceny, opisy i zdjęcia ofert zostają nietknięte.
- **Sprawdza wynik zapisu.** InPost Buy przyjmuje stany od razu, a wykonuje je w ciągu kilku minut. Kompletor czyta
  wynik każdej paczki stanów (sekcja „Zapis do sklepu” → „Stany” → „Wynik importów stanów w sklepie” na ekranie konta);
  odrzucone oferty dają alert w grupie „Kanał nie przyjmuje stanów”.
- **Pilnuje limitu zapytań** InPost Buy: jedno żądanie na sekundę na konto. Gdy kanał odpowie „za dużo zapytań”,
  Kompletor czeka tyle, ile kanał każe.

## Adres e-mail odbiorcy: nie zmieniaj go

W zamówieniu InPost Buy e-mail odbiorcy to **adres zastępczy kanału**, a nie prawdziwy adres klienta. InPost po tym
adresie wiąże przesyłkę z zamówieniem: przesyłka z innym adresem nie połączy się z zamówieniem w kanale, a klient nie
zobaczy jej w aplikacji. Kompletor przenosi ten adres bez zmian aż na etykietę. **Nie poprawiaj go ręcznie** w
„Popraw adres albo punkt odbioru” na karcie zamówienia.

## Przewoźnik

Zamówienie do paczkomatu trafia w domyślną regułę „paczkomat” (Paczkomaty InPost) bez ustawiania czegokolwiek.
**Zamówienie do kuriera** („Kurier InPost”) wymaga reguły przewoźnika: bez niej trafia do „Do wyjaśnienia”. Regułę
dodajesz w **Ustawienia → Wysyłka i druk → Przewoźnicy** (sposób dostawy zawiera „Kurier InPost” → przewoźnik).

## Punkt cięcia: „zamówienia od”

Pole **„zamówienia od (punkt cięcia)”** mówi, od której chwili zamówienia z tego konta wchodzą do Kompletora. Zamówienie
złożone wcześniej zostaje tylko w kopii kanału: bez rezerwacji, faktury i paczki, także gdy kanał zmieni je już po
podłączeniu konta (np. dopisze paczkę). Na pulpicie liczy się do sprzedaży dnia razem z zamówieniami „zrealizowanymi,
zanim system zaczął czytać konto”.

**Kiedy ustawić:** gdy przed podłączeniem konta obsługiwałeś zamówienia InPost Buy inaczej (ręcznie, w innym systemie,
przepisane do Kompletora jako zamówienie ręczne). Bez punktu cięcia takie zamówienie, zmienione w kanale po starcie
odczytu, weszłoby drugi raz i zarezerwowało towar.

**Jak:** ekran konta → „Ustawienia i klucze” → „Zaawansowane” → „zamówienia od (punkt cięcia)”. Wpisz datę z godziną i
strefą, np. `2026-12-11T08:00:00+01:00` (sama data bez godziny i strefy nie przejdzie). Ustaw zaraz po dodaniu konta,
przed pierwszym odczytem zamówień. Puste pole = bez punktu cięcia.

## Zapis stanów ofert (wyłącznik)

Nowe konto zawsze startuje **bez zapisu**: Kompletor tylko czyta. Stany idą do InPost Buy, gdy jednocześnie:

1. konto ma **wersję z zapisem** („InPost Buy (stany ofert za wyłącznikiem)”; kreator zakłada ją od razu),
2. na ekranie konta włączysz **„Zapis do sklepu”**,
3. konto jest w **trybie pracy** dla stanów (nie w podglądzie).

Bez tego Kompletor nie wysyła do InPost Buy żadnego żądania zapisu; w podglądzie zapisuje tylko, co *wysłałby*. Pierwsza
wysyłka po „Pobierz oferty” czeka na jeden odczyt zamówień (najwyżej minutę), żeby sprzedaż w kanale z tej chwili nie
zginęła. Stan oferty, który kanał już ma z ostatniego udanego zapisu, nie idzie drugi raz.

Zanim włączysz zapis, wyłącz aktualizację stanów w innym systemie, który dziś prowadzi te oferty, żeby dwa systemy nie
nadpisywały sobie stanów.

## Gdzie to jest

- Konto: **Ustawienia → Sprzedaż i kanały → Kanały sprzedaży → konto InPost Buy** (osoba z uprawnieniem do ustawień).
  Tam: wynik testu połączenia, tryb, „Pobierz oferty”, „Ustawienia i klucze” (z „Zaawansowane”) i sekcja „Zapis do
  sklepu” z wyłącznikiem i wynikiem zapisu stanów.
- Nowe konto: **Ustawienia → Sprzedaż i kanały → Kanały sprzedaży → „Dodaj sklep” → „InPost Buy”**.
- Alerty: zamówienia w grupie „Kanał nie czyta zamówień”, stany w grupie „Kanał nie przyjmuje stanów”
  (Ustawienia → Komunikacja i poczta → Powiadomienia).

## Czego Kompletor nie robi

- Nie wystawia ani nie edytuje ofert, nie zmienia cen, opisów, zdjęć ani kategorii. Nowe oferty zakładasz w Portalu
  Sprzedawcy (albo plikiem importu).
- Nie zamyka ani nie wznawia ofert: produkt bez towaru dostaje stan 0 (oferta „wyprzedana”), a oferta odłączona od
  produktu przestaje dostawać stany.
- Nie wysyła do kanału numeru nadania ani statusu „wysłane”: InPost Buy nie ma na to miejsca w API, przesyłkę wiąże sam
  po adresie e-mail odbiorcy (wyżej).
- Nie anuluje zamówień i nie zwraca pieniędzy: opłaconego zamówienia nie da się w kanale zmienić, a brak towaru
  rozliczasz zwrotem w Portalu Sprzedawcy.
- Nie obsługuje zwrotów ani reklamacji z kanału.
