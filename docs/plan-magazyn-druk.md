# Priorytet 2. Magazyn i drukowanie

Operator wybiera karton raz. Dla poprawnego zamówienia Kompletor tworzy jedną przesyłkę i drukuje jedną etykietę na wybranej termicznej. Po błędzie druku zachowuje numer nadania.

## Przygotowanie lokalne, 12.12.2026

P2-1 i P2-2 są niezależne. P2-3 wymaga obu. To oznaczenia etapów, bez otwartych PR. Baza lokalna kodu `0113f9f`. Nie zmieniano konfiguracji serwera.

### P2-1. Instalator i blokada drugiej kopii

- [x] Odtworzyć błąd w `agent-druku/test/narzedzia.test.ts`. Na macOS polecenie `ps -o comm=` zwróciło `node (vitest 1)`. Test oczekiwał `node`, funkcja zwróciła `inny`. Test uruchamia teraz zwykły proces Node i sprawdza jego PID. Kod blokady Windows pozostał bez zmian.
- [x] W katalogu `agent-druku` uruchomić `npm run typecheck`, `npm test` i `npm run paczka`. Przeszło 139 testów. Test kompilacji pomocnika RAW wymaga Windows.
- [x] Sprawdzić ZIP przez `unzip -t` i sumę przez `shasum -a 256 -c`. Plik lokalny `agent-druku/wydanie/Kompletor-Druk-0.2.0-win-x64.zip` zawiera Node i SumatraPDF. SHA-256 `fadebaefc6bd225fede878cffb0da35c1eeaf1e135c0a7a16215f8e7a7cc919a`.
- [ ] Po zgodzie na publikację sprawdzić `AGENT_DRUKU_URL` i `AGENT_DRUKU_KATALOG`. URL ma pierwszeństwo. Dla katalogu wgrać ZIP obok poprzedniej wersji, bez nadpisywania. Pobrać z zalogowanego panelu przez Ustawienia → Wysyłka i druk → Druk. Porównać SHA-256. Do prób wystarczy lokalny ZIP.

### P2-2. Sześć przycisków i obieg wydruku

- [x] Na osobnym PostgreSQL uruchomić testy nadania, przypisań, pobierania paczki i obiegu druku. Przeszły 164 testy w 11 plikach. Po dodaniu sześciu przypadków ponownie przeszedł cały plik `tests/profil-paczki.integration.test.ts`, 12/12.
- [x] Sprawdzić dla każdego przycisku jeden POST do atrapy ShipX, wymiary w mm, wagę w kg i gabaryt. Waga to objętość w cm³ podzielona przez 4000 i zaokrąglona w górę do pełnego kg.
- [ ] Porównać poniższe dane z Ustawienia → Wysyłka i druk → Przewoźnicy → Przyciski paczek. Dane pochodzą z wcześniejszego zapisu konfiguracji. Nie dodawać drugi raz tych samych profili.

| Przycisk | Wymiary w cm | kg | Skrytka ShipX | Próba na stanowisku |
|---|---|---:|:---:|---|
| Kart. paczkomat A | 64×38×8 | 5 | A | ☐ |
| Kart. paczkomat B | 64×38×15 | 10 | B | ☐ |
| Kart. paczkomat C | 64×38×31 | 19 | C | ☐ |
| 35×25×8 | 35×25×8 | 2 | A | ☐ |
| 45×25×8 | 45×25×8 | 3 | A | ☐ |
| 45×35×15 | 45×35×15 | 6 | B | ☐ |

### P2-3. Odbiór na Windows x64, 13.12.2026

1. [ ] Podłączyć drukarkę, zainstalować sterownik producenta i ustawić rzeczywisty rozmiar etykiety. Wydrukować stronę testową Windows. Zapisać model, nazwę kolejki i rozmiar nośnika.
2. [ ] Rozpakować ZIP i uruchomić `Zainstaluj.cmd`. W panelu Druk wybrać istniejące stanowisko magazynu lub dodać je raz. Dla nowego stanowiska utworzyć kod instalacyjny i wkleić lokalnie w „Sprawdź i podłącz”. Nie zapisywać kodu w protokole.
3. [ ] Wybrać „Etykiety” i „Główna”, wykonać „Wydruk próbny”, zapisać ustawienia. W panelu poczekać na zgłoszenie drukarki i wykonać „Wydruk testowy”. Sprawdzić ramkę, polskie znaki i brak obcięcia. Po ponownym logowaniu sprawdzić autostart i jedną kopię agenta.
4. [ ] W „Co na jakiej drukarce” przypisać etykiety do tej termicznej i zapisać. Wybrać stanowisko również w przeglądarce pakowania. Sprawdzić cel istniejących akcji „Drukuj etykietę”. Nie włączać dodatkowej reguły druku. Przy sześciu kartonach pozostawić wybór operatorowi. Automat po spakowaniu wymaga jednego profilu dla przewoźnika.
5. [ ] Na zamówieniach testowych ze sprawdzonym środowiskiem przewoźnika kliknąć każdy karton raz. Bez środowiska testowego użyć wyłącznie zatwierdzonych rzeczywistych zamówień do wysłania. Nie tworzyć płatnych nadań na próbę. Ostrzeżeń o kosztach i brakach danych nie pomijać.
6. [ ] Dla każdego wiersza sprawdzić jeden numer nadania, jedną etykietę bez okna PDF i zgodność skanu z numerem przesyłki. Zapisać czas od kliknięcia do wydruku. Osobno sprawdzić zlecenie kończone w tle. Dla używanych umów BL Paczka i Wysyłam z Allegro potwierdzić właściwą usługę i etykietę.
7. [ ] Na wydruku testowym odłączyć drukarkę. Sprawdzić komunikat w panelu i kolejkę Windows. Jeśli jest skonfigurowany zapas, przy jednoznacznej awarii sprawdzić pojedynczy wydruk na zapasie. Przy niepewnym wyniku sprawdzić kolejkę i papier przed ponowieniem. Po podłączeniu upewnić się, że nie wyszła druga kopia.
8. [ ] Przy błędzie etykiety odłożyć paczkę. Po potwierdzeniu braku wydruku ponowić ten sam plik albo pobrać PDF. Nie nadawać ponownie. Przy duplikacie, błędnym numerze lub złej drukarce wstrzymać automatyczny druk i przywrócić poprzednie przypisanie.
9. [ ] Operator zatwierdza pracę po przejściu sześciu wierszy i próby awarii. Status z kolejki Windows sam nie potwierdza wyjścia papieru.

Szczegóły zawierają [instrukcja druku](druk.md) i [reguły nadawania](przesylki.md).
