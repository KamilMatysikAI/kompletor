# Instalacja

Jak postawić Kompletora na własnym komputerze albo serwerze, zrobić kopię zapasową i wystawić panel przez HTTPS.

## Zanim zaczniesz

Przeczytaj [Co jeszcze nie działa](co-jeszcze-nie-dziala.md). W skrócie:

- Kompletor czyta zamówienia i liczy rezerwacje. Niczego nie zmienia w Twoich sklepach.
- Twój obecny system (na przykład BaseLinker) dalej musi wysyłać stany, zmieniać statusy, tworzyć przesyłki i wystawiać faktury.
- Dane odbiorców (adresy, telefony, e-maile) system zapisuje dopiero po włączeniu `DANE_KLIENTA_ZAPIS=1` i dopisaniu kluczy, zaszyfrowane osobnym kluczem (`docs/dane-klienta.md`).

Twarde wymagania:

- Komputer albo serwer włączony cały czas. Zamówienia czyta proces w tle. Gdy maszyna śpi, odczyt stoi.
- Docker z poleceniem `docker compose` (Docker Compose w wersji 2).
- Pamięć: działający system zajmuje ok. 0,3–0,5 GB (pomiar: jedna mała firma, niżej), więc dla jednej małej firmy wystarczy 1 GB RAM z trybem lekkim, zalecamy 2 GB.
  Budowanie obrazu na miejscu potrzebuje więcej: do 4 GB pamięci dla Node. Szczegóły w „Wymagania sprzętowe”.
- Miejsce na dysku na bazę danych i kopie zapasowe.
- Dostęp do internetu do API Twoich sklepów.
- Do pracy z innego komputera: własna domena i HTTPS (opis niżej).

## Pierwsze uruchomienie

1. Pobierz kod do katalogu, na przykład `kompletor`:

   ```
   git clone <adres repozytorium> kompletor
   cd kompletor
   ```

2. Uruchom system. Plik `.env` nie jest potrzebny:

   ```
   docker compose up -d
   ```

3. Poczekaj, aż kontenery wstaną. Przy starcie system sam zakłada i aktualizuje bazę. Potem wyświetl log panelu:

   ```
   docker compose logs web
   ```

   W logu znajdziesz adres z jednorazowym kodem. Otwórz go w przeglądarce na tym samym komputerze.

4. Kreator `/start` pyta o nazwę firmy, Twoje imię, e-mail i hasło. To konto właściciela firmy.

Panel działa pod adresem `http://127.0.0.1:3000`. Port jest otwarty tylko na tym komputerze. Inny port ustawisz zmienną `KOMPLETOR_PORT`.

Stan systemu sprawdzisz tak:

```
curl http://127.0.0.1:3000/api/health
```

Pole `status` ma wartość `ok`, `degraded` (działa, ale coś wymaga uwagi, na przykład konto sklepu nie czyta zamówień) albo `error` (brak bazy albo zła konfiguracja kluczy).

## Demo

Chcesz najpierw obejrzeć panel na zmyślonych danych? W kreatorze kliknij „Najpierw zobacz demo”. Ze zmienną `KOMPLETOR_SEED=demo` przy starcie demo powstaje bez kreatora: konto `demo@kompletor.test`, hasło raz w `docker compose logs web`, przy pierwszym logowaniu panel poprosi o nowe. Dane demo są fikcyjne i nie łączą się z żadnym sklepem. Hasło zostaje w logu kontenera, więc demo nie wystawiaj na świat.

Gdy obejrzysz demo, załóż własną firmę bez terminala: **Pulpit** firmy demo → karta „To jest firma demo z danymi
fikcyjnymi” → wpisz nazwę firmy → **Utwórz własną firmę**. Widzi to właściciel firmy demo, dopóki na instalacji nie
ma innej firmy. Twoje konto zostaje to samo, a panel przechodzi do nowej firmy. Firma demo domyślnie znika
z przełącznika firm (dane fikcyjne zostają w bazie); przełącznik „Zostaw firmę demo do podglądu” ją zostawia, ale
wtedy klucze z pliku `.env` nie działają dla nowej firmy (działają tylko przy jednej aktywnej firmie), więc klucze
wpisuj w panelu. Kolejne firmy na tej samej instalacji zakłada administrator poleceniem `org:create`. W hostingu
też `org:create`: publicznej rejestracji jeszcze nie ma ([Co jeszcze nie działa](co-jeszcze-nie-dziala.md)).

## Własny preset firmy

Firma, która przenosi się z innego systemu, może zamiast klikania w kreatorze podać gotowy plik ustawień (preset):
konta sklepów, magazyn, reguły przewoźników, strefy, statusy zamówień i automatyczne akcje. Wzór z opisem pól leży
w repo: `seed/presety/przyklad.json`. Plik firmy nie trafia do repozytorium ani do obrazu Dockera: trzymasz go
u siebie i podajesz przy starcie. Klucze API nie idą do presetu, tylko do sekretów firmy.

1. Skopiuj `seed/presety/przyklad.json` do katalogu `prywatne/presety/` w klonie (np. `prywatne/presety/moja-firma.json`)
   i uzupełnij. Katalog `prywatne/` jest pominięty przez git i przez budowę obrazu.
2. Zamontuj plik do kontenera i wskaż go zmienną. Najprościej plikiem `compose.override.yaml` obok `compose.yaml`:

   ```yaml
   services:
     web:
       volumes:
         - ./prywatne/presety/moja-firma.json:/app/prywatne/presety/moja-firma.json:ro
       environment:
         KOMPLETOR_SEED: moja-firma
   ```

   Zamiast nazwy możesz podać pełną ścieżkę pliku w kontenerze: `KOMPLETOR_PRESET_PLIK=/konfiguracja/firma.json`
   (wygrywa z nazwą). Bez Dockera: `npm run org:seed -- moja-firma` czyta `prywatne/presety/moja-firma.json`.
3. `docker compose up -d`. Seed jest idempotentny: przy kolejnych startach niczego nie nadpisuje, a ustawienia
   kont uzupełnia tylko w pustych polach. Zmiany robisz potem w panelu.

Tabela nadpisań powiązań ofert (oferty powiązane w starym systemie po fakcie, plik `<id firmy>.csv` w formacie
`kanal;konto;id_oferty;sku;uwagi`) działa tak samo: plik w `prywatne/nadpisania-ofert/<id firmy>.csv`, w kontenerze
montowany do `/app/prywatne/nadpisania-ofert/` (web i worker) albo do dowolnego katalogu wskazanego zmienną
`KOMPLETOR_NADPISANIA_KATALOG`. Bez pliku import katalogu działa, po prostu bez nadpisań.

## Zatrzymanie

```
docker compose stop
```

Ponowny start: `docker compose start`. Dane zostają w wolumenach Dockera.

`docker compose down` usuwa kontenery, ale zostawia dane. Nie używaj `docker compose down -v`: ta opcja kasuje wolumeny, czyli bazę i klucze.

## Aktualizacja

Jedno polecenie w katalogu z Kompletorem:

```
sh scripts/aktualizuj.sh
```

Skrypt robi po kolei i zatrzymuje się na pierwszym błędzie:

1. **Kopia bazy** do katalogu `kopie/` (plik `kompletor-RRRRMMDD-GGMMSS.dump`). System pracuje w tym czasie. Kopia jest od razu sprawdzana, czy daje się odczytać. Brak miejsca na dysku albo nieudana kopia = stop, nic nie zostaje zmienione.
2. **Nowy kod** (`git pull`). Gdy nie ma nowej wersji, skrypt kończy na kopii. Gdy masz lokalne zmiany w plikach repozytorium, skrypt prosi, żeby je najpierw zapisać albo cofnąć.
3. **Budowa obrazu**. Stara wersja działa do końca budowy, więc przerwa w pracy trwa tylko tyle, co restart.
4. **Restart**. Przy starcie system sam aktualizuje bazę. Gdy aktualizacja bazy się nie uda, kontener nie wstaje i nie pracuje na niezgodnej bazie.
5. **Sprawdzenie**: skrypt czeka do 5 minut, aż `/api/health` pokaże działający panel bez zaległych migracji, a kolejka (`worker`) będzie zdrowa.

Po aktualizacji, która dodaje walutę do zamówień: zamówienie w walucie obcej przyjęte w trakcie restartu przez starą wersję może mieć walutę PLN. Sprawdź to poleceniem `docker compose exec web kompletor uzupelnij-walute --wszystkie-firmy` (tylko lista) i popraw tym samym poleceniem z `--zapisz`; powtórka nic nie zmienia. Każda poprawka zostaje w historii zamówienia, a zamówienie z fakturą albo wpłatą w starej walucie dostaje alert dla biura.

Gdy coś pójdzie nie tak, skrypt wypisze, co dalej: gdzie szukać przyczyny, co zrobić po nieudanej aktualizacji bazy i jak wrócić do poprzedniej wersji (kod i baza z kopii zrobionej w kroku 1). Bazy sam nie cofa: to Twoja decyzja.

Powrót do poprzedniej wersji (ręcznie, także po udanej aktualizacji; NADPISUJE bazę kopią, zmiany od aktualizacji przepadają). Plik kopii i poprzedni commit są w `kopie/` (`wersje-przed-aktualizacja.txt`):

```
docker compose stop web worker
docker compose exec -T db pg_restore -U kompletor -d postgres --clean --if-exists --create < "kopie/kompletor-RRRRMMDD-GGMMSS.dump"
git reset --hard <poprzedni commit>
docker compose up -d --build
```

Baza powstaje od nowa z kopii, więc znikają też tabele dodane przez nową wersję. Inna nazwa projektu albo tryb lekki: dodaj `-p <projekt>` albo ustaw `COMPOSE_FILE` jak przy aktualizacji.

Opcje: `--tylko-kopia` (sama kopia bazy, na przykład przed ręczną zmianą), `--bez-pobierania` (kod podmieniony inaczej niż `git pull`). Inny port panelu: `KOMPLETOR_PORT=3001 sh scripts/aktualizuj.sh`. Katalog `kopie/` nie trafia do repozytorium ani do obrazu i jest dostępny tylko dla Twojego konta na serwerze (kopie mają dane klientów). Stare kopie skrypt zostawia: przenieś je w inne miejsce, gdy zajmują za dużo (przy braku miejsca skrypt pokaże, ile ich jest). Nieudana kopia zostaje jako `*.dump.niepelny`.

Ręcznie, bez skryptu: zrób kopię zapasową (niżej), `git pull`, potem `docker compose up -d --build`. Obraz zawsze powstaje z repozytorium (`docker compose pull` nie ma czego pobrać).

Na Windows uruchom skrypt w Git Bash albo WSL.

## Diagnostyka

Coś nie działa albo chcesz wysłać zgłoszenie? Uruchom:

```
sh scripts/diagnostyka.sh > diagnostyka.txt
```

Raport pokazuje: wersję kodu, odpowiedź `/api/health`, stan kontenerów, zużycie pamięci i procesora, migracje bazy, miejsce na dysku (dysk, baza, wolumen), kolejkę zadań (ile czeka, ile się nie udało, najstarsze czekające), ostatnie nieudane zadania i błędy z logów panelu i workera z ostatniej doby (`KOMPLETOR_LOGI_OD=7d` zmienia okres).

Skrypt tylko czyta i nie zbiera sekretów: nie zagląda do wolumenu sekretów ani do zmiennych środowiska kontenerów. Treść błędów przechodzi przez filtr, który zakrywa adresy e-mail, hasła w adresach baz, tokeny, klucze API i numery telefonów. Mimo to przejrzyj plik przed wysłaniem (raport przypomina o tym w pierwszej linii): filtr zakrywa typowe zapisy, także JSON i wielkie litery, ale nie zna nazw Twoich klientów ani nietypowych formatów.

## Wymagania sprzętowe

Pomiar z 9 listopada 2026 na czystej instalacji z firmą demo (Docker na WSL 2, procesor 4 rdzenie, `docker stats`):

| Sytuacja | Panel (`web`) | Kolejka (`worker`) | Baza (`db`) | Razem |
|---|---|---|---|---|
| Pierwszy start w trybie lekkim (migracje bazy, firma demo) | do 100 MB, procesor do 1,7 rdzenia | 120 MB | do 50 MB | ok. 0,27 GB |
| Spoczynek po starcie | 100–170 MB | 120–145 MB | 30–50 MB | ok. 0,3 GB |
| Import 8 000 zamówień (8 naraz) | 105 MB | 125 MB | do 80 MB, procesor ok. 1 rdzeń | ok. 0,3 GB |
| Tryb lekki: import 8 000 zamówień i 4 000 odsłon panelu (20 naraz) | do 145 MB, procesor do 1,7 rdzenia | do 120 MB | do 90 MB | ok. 0,35 GB, bez restartów |
| Budowanie obrazu (`docker compose build`) | sterta Node do 4 GB (ustawienie w `Dockerfile`, nie mierzone) | | | do ok. 4 GB |

Wnioski:

- **Dla jednej małej firmy wystarczy 1 GB RAM** z trybem lekkim (niżej), wygodnie 2 GB. To wniosek z pomiaru wyżej: jedna firma demo, import 8 000 zamówień, odsłony panelu. Nie mierzyliśmy wysyłki do KSeF, generowania PDF (etykiety, faktury) ani importu dużego katalogu produktów; te prace mogą potrzebować więcej. Limity trybu lekkiego sumują się do ok. 1,4 GB (baza 384 MB, panel i worker po 512 MB), więc przy 1 GB system zwykle mieści się w pamięci tylko dlatego, że faktycznie zużywa mniej. Najwięcej pamięci zajmuje Node panelu i workera (po ok. 100–150 MB), sama baza mało.
- **Budowanie obrazu jest najcięższe.** Na serwerze z 1–2 GB RAM zbuduj obraz na innym komputerze albo dodaj plik wymiany (swap) na czas budowy.
- Procesor: 1 rdzeń wystarcza, import korzysta z drugiego.
- Dla porównania: programy z jednym procesem Node i bazą SQLite w pliku (na przykład TwojOMS) nie mają osobnej bazy ani drugiego procesu, więc potrzebują mniej pamięci (ich zużycia nie mierzyliśmy). Kompletor ma osobny proces kolejki (praca w tle nie spowalnia panelu) i Postgresa (wiele firm, wiele osób naraz, kopie bez zatrzymywania systemu). Połączenie workera z panelem w jednym kontenerze nie zmniejsza pamięci, bo to nadal dwa procesy Node, więc tego nie robimy.

### Tryb lekki

Na małym serwerze (1–2 GB RAM) uruchom system z nakładką `compose.lekki.yaml`:

```
docker compose -f compose.yaml -f compose.lekki.yaml up -d
```

Nakładka zmniejsza bufor bazy (64 MB zamiast 128 MB) i liczbę połączeń (50 zamiast 100), ogranicza pamięć Node panelu i workera (256 MB) i ustawia limity kontenerów: baza 384 MB, panel i worker po 512 MB. Niczego nie zmienia w danych: start bez nakładki wraca do ustawień domyślnych. Używasz trybu lekkiego, to `aktualizuj.sh` też uruchamiaj z nim: `COMPOSE_FILE=compose.yaml:compose.lekki.yaml sh scripts/aktualizuj.sh` (na Windows separator `;`).

Nie używaj trybu lekkiego przy kilku firmach na jednej instalacji i przy bardzo dużych katalogach (dziesiątki tysięcy produktów). Gdy w `docker compose ps` widzisz kod wyjścia 137, kontener przekroczył limit: uruchom bez nakładki albo zwiększ limity we własnej kopii pliku.

## Kopie zapasowe

Dane są w dwóch wolumenach Dockera:

- `pg_data`: baza danych (zamówienia, produkty, stany, ustawienia, zaszyfrowane klucze sklepów),
- `sekrety`: klucz, którym zaszyfrowane są klucze sklepów w bazie.

Nazwa wolumenu na dysku ma przedrostek z nazwy katalogu projektu, na przykład `kompletor_pg_data`. Sprawdzisz ją poleceniem `docker volume ls`.

Kopia (system stoi kilkanaście sekund):

```
docker compose stop
docker run --rm -v kompletor_pg_data:/dane:ro -v "$PWD":/kopia alpine tar czf /kopia/pg_data-$(date +%F).tgz -C /dane .
docker run --rm -v kompletor_sekrety:/dane:ro -v "$PWD":/kopia alpine tar czf /kopia/sekrety-$(date +%F).tgz -C /dane .
docker compose start
```

Trzymaj obie kopie w **różnych** miejscach. Kto ma kopię bazy i kopię sekretów, ma klucze do Twoich sklepów. Bez kopii sekretów klucze sklepów z kopii bazy są nie do odczytania i trzeba je wpisać od nowa.

Przywrócenie (przykład dla kopii z 2 listopada 2026):

```
docker compose down
docker run --rm -v kompletor_pg_data:/dane -v "$PWD":/kopia alpine sh -c "rm -rf /dane/* && tar xzf /kopia/pg_data-2026-11-02.tgz -C /dane"
docker run --rm -v kompletor_sekrety:/dane -v "$PWD":/kopia alpine sh -c "rm -rf /dane/* && tar xzf /kopia/sekrety-2026-11-02.tgz -C /dane"
docker compose up -d
```

Przywracaj zawsze parę z tego samego dnia.

Gdy zdjęcia leżą w zasobniku S3 (sekcja niżej), kopia bazy ich nie obejmuje: kopię zasobnika robi usługa, w której
go masz (wersjonowanie obiektów albo replikacja).

## Magazyn plików

Zdjęcia produktów (trzy wersje każdego: do 1600 px, miniatura, do wydruku) zapisują się w magazynie plików. Do wyboru:

- **`MAGAZYN_PLIKOW=baza`** (domyślnie, nic nie trzeba ustawiać): pliki w bazie, w tabeli `StoredFile`. Jedna baza
  i jedna kopia zapasowa, dobre dla jednej firmy na własnym serwerze.
- **`MAGAZYN_PLIKOW=s3`**: pliki w zasobniku zgodnym z S3 (AWS S3, Cloudflare R2, MinIO, Backblaze B2 i podobne),
  w bazie zostaje tylko rejestr plików. Dla hostingu wielu firm: baza i jej kopie nie rosną o zdjęcia.

Od magazynu zależy też największy plik produktu bez stanu (e-book, paczka materiałów do pobrania): **40 MB** przy
`MAGAZYN_PLIKOW=baza` i **100 MB** przy `MAGAZYN_PLIKOW=s3`. Przy magazynie w bazie plik przechodzi przez bazę i pamięć
panelu przy wgraniu i przy każdym pobraniu, więc większy limit wymagałby dużo więcej pamięci serwera. Karta produktu
pokazuje limit obowiązujący na tej instalacji.

Zmienne dla S3 (te same w panelu i workerze):

| Zmienna | Znaczenie |
|---|---|
| `S3_ENDPOINT` | adres usługi bez ścieżki, np. `https://s3.eu-central-1.amazonaws.com` albo `http://minio:9000` |
| `S3_BUCKET` | nazwa zasobnika (załóż go wcześniej, prywatny, bez publicznego odczytu) |
| `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY` | klucz z prawem odczytu, zapisu i usuwania obiektów w tym zasobniku |
| `S3_REGION` | region podpisu, domyślnie `us-east-1` (R2: `auto`) |
| `S3_STYLE` | `path` (domyślnie: adres/zasobnik/plik, MinIO i R2) albo `virtual` (zasobnik.adres/plik, AWS) |
| `S3_PREFIX` | opcjonalny przedrostek kluczy, np. `kompletor/` |

Plik firmy ma w zasobniku klucz `<przedrostek><id firmy>/<ścieżka>`, np. `kompletor/firma_x/zdjecia/<id>/o`. Panel
czyta plik dopiero po znalezieniu jego wiersza w bazie, a wiersz widzi tylko firma, do której należy (RLS).

Przełączenie istniejącej instalacji na S3: ustaw zmienne i uruchom ponownie panel i worker. Nowe zdjęcia idą do
zasobnika, stare dalej czytają się z bazy. Przeniesienie starych:

```
docker compose exec web node dist/org.cjs pliki-do-magazynu            # na sucho: ile zdjęć i MB, nic nie zmienia
docker compose exec web node dist/org.cjs pliki-do-magazynu --wykonaj  # przenosi porcjami (--partia 50)
```

Każde zdjęcie osobno: trzy pliki do zasobnika, odczyt kontrolny, dopiero wtedy bajty znikają z bazy. Przerwane
przeniesienie można uruchomić jeszcze raz (`--firma <slug>` zawęża do jednej firmy, `--limit-s 600` przerywa po
czasie). Zdjęcia w archiwum (usunięte z produktów przed magazynem plików) zostają w bazie.

Pliki zdjęć bez zdjęcia: wgranie do zasobnika przerwane restartem kontenera między zapisem plików a zapisem zdjęcia
zostawia pliki, których nikt nie widzi, a które liczą się do miejsca firmy. Szuka ich (starszych niż godzina, bez
archiwum usuniętych zdjęć):

```
docker compose exec web node dist/org.cjs pliki-sieroty            # na sucho: ile plików, nic nie zmienia
docker compose exec web node dist/org.cjs pliki-sieroty --wykonaj  # usuwa je z rejestru i zasobnika
```

Przy magazynie w bazie takie pliki nie powstają (pliki i zdjęcie zapisują się w jednej transakcji). Miejsce w bazie Postgres
zwalnia dopiero `VACUUM FULL "ProductImageData"` (blokuje tabelę, rób w oknie serwisowym) albo zwykły `VACUUM` z czasem.

## Wystawienie za HTTPS

Panel słucha tylko na `127.0.0.1`. Żeby pracować z innego komputera, postaw przed nim serwer z HTTPS. Przykład z Caddy, który sam pobiera certyfikat:

```
kompletor.twojafirma.pl {
    # limity w jednostkach binarnych (KiB, MiB) jak w panelu: Caddy czyta „MB” dziesiętnie (101MB = 101 000 000 bajtów),
    # więc „101MB” ucinałby plik 100 MiB
    # formularze bez logowania (logowanie, reset hasła, zaproszenie, kreator): najwyżej 64 KB
    @formularze path /logowanie /logowanie/* /start /start/* /zaproszenie /zaproszenie/* /nie-pamietam-hasla /nie-pamietam-hasla/* /nowe-haslo /nowe-haslo/*
    request_body @formularze {
        max_size 64KiB
    }
    # wgrywanie plików (zdjęcia produktów do 60 MB w jednym żądaniu, CSV, logo, zdjęcie zwrotu)
    @wgrywanie {
        path /api/wgraj/*
        not path /api/wgraj/produkt-plik-cyfrowy
    }
    request_body @wgrywanie {
        max_size 64MiB
    }
    # plik produktu bez stanu (e-book do 100 MB): jedyny cel z wyższym limitem. Potrzebny tylko przy MAGAZYN_PLIKOW=s3.
    # Przy magazynie w bazie (domyślnie) plik ma najwyżej 40 MB i mieści się w regule wgrywania wyżej (64 MiB):
    # wtedy usuń ten blok i linię „not path /api/wgraj/produkt-plik-cyfrowy” w @wgrywanie
    @plik-cyfrowy path /api/wgraj/produkt-plik-cyfrowy
    request_body @plik-cyfrowy {
        max_size 101MiB
    }
    # reszta panelu: formularze bez plików (z wyłączeniem wgrywania: limity Caddy nakładają się, wygrywa mniejszy)
    @panel not path /api/wgraj/*
    request_body @panel {
        max_size 2MiB
    }
    reverse_proxy 127.0.0.1:3000
}
```

Potem w pliku `.env` obok `compose.yaml` ustaw:

```
KOMPLETOR_COOKIE_SECURE=true
```

i uruchom panel ponownie (`docker compose up -d`). Bez tego ciasteczko sesji nie ma atrybutu `Secure` (domyślne `false` jest po to, żeby panel otwierany lokalnie po `http://localhost:3000` w ogóle się logował). Gdy panel dostaje żądania po HTTPS, a ta zmienna nie jest ustawiona, log kontenera `web` pokazuje raz ostrzeżenie „Panel działa za HTTPS, a ciasteczko sesji nie ma atrybutu Secure”.

Zasady:

- Panel otwieraj z innego komputera wyłącznie po HTTPS, z `KOMPLETOR_COOKIE_SECURE=true`. Po ustawieniu tej zmiennej logowanie przez samo `http://` przestaje działać (przeglądarka nie zapisze sesji), i tak ma być.
- Serwer przed panelem musi dopisywać nagłówek `X-Forwarded-For`. Caddy robi to sam; w nginx dodaj `proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;`. Na tej podstawie system liczy próby logowania z jednego adresu i rozpoznaje, z jakiego adresu przyszły złe hasła (blokada konta niżej). Nagłówek `X-Real-IP` jest brany pod uwagę tylko przy `TRUST_X_REAL_IP=1` (w `compose.yaml`: `KOMPLETOR_TRUST_X_REAL_IP=1`), czyli gdy serwer przed panelem ustawia `X-Real-IP`, a `X-Forwarded-For` nie. Bez serwera przed panelem ten nagłówek mógłby podać każdy klient. Gdy przed panelem są dwa serwery dopisujące `X-Forwarded-For` (np. Cloudflare z pomarańczową chmurką, potem Caddy), ustaw `KOMPLETOR_TRUST_PROXY=2` (poza compose: `TRUST_PROXY=2`). Panel wystawiony bez serwera przed nim: `KOMPLETOR_TRUST_PROXY=0`; wtedy nagłówkom adresu nie ufamy, a limity prób z jednego adresu liczą się wspólnie dla wszystkich (blokada konta działa bez zmian).
- **Limit wielkości żądań** ustaw na serwerze przed panelem, jak w przykładzie Caddy: 64 KB dla `/logowanie`, `/start`, `/zaproszenie`, `/nie-pamietam-hasla` i `/nowe-haslo` (razem z podścieżkami), 64 MB dla wgrywania plików (`/api/wgraj/`), 2 MB dla reszty, a przy `MAGAZYN_PLIKOW=s3` dodatkowo 101 MB dla plików produktów bez stanu (`/api/wgraj/produkt-plik-cyfrowy`, e-book do 100 MB). Przy magazynie plików w bazie (domyślnie) plik produktu bez stanu ma najwyżej 40 MB i mieści się w ogólnym limicie 64 MB dla `/api/wgraj/`, więc osobnej reguły dla `/api/wgraj/produkt-plik-cyfrowy` nie trzeba (sekcja „Magazyn plików”). Sam panel ma te same limity: formularze bez logowania dostają odpowiedź 413 „Żądanie jest za duże.”, reszta panelu przyjmuje najwyżej 2 MB, a pliki idą osobną trasą `/api/wgraj/`, która sprawdza sesję, zanim zacznie czytać plik, przyjmuje najwyżej dwa duże wgrywania (ponad 2 MB) naraz i jedno na firmę, a odczyt przerywa po przekroczeniu limitu, po 30 s bez nowych danych albo po 290 s (komplet 64 MB mieści się w tym czasie od ok. 2 Mb/s; dłużej nie da się, bo serwer Node zrywa każde żądanie po 300 s). Limit na serwerze przed panelem odcina za duże żądania, zanim dojdą do procesu panelu. W nginx: `client_max_body_size 2m;` w bloku `server`, `client_max_body_size 64m;` w `location /api/wgraj/`, `client_max_body_size 101m;` w `location = /api/wgraj/produkt-plik-cyfrowy` (tylko przy S3; przy magazynie w bazie tego bloku nie dodawaj) i `client_max_body_size 64k;` w `location ~ ^/(logowanie|start|zaproszenie|nie-pamietam-hasla|nowe-haslo)(/|$)`. W Traefiku (Coolify): middleware `buffering` z `maxRequestBodyBytes=65536` na routerze dla formularzy bez logowania, `maxRequestBodyBytes=67108864` na routerze `PathPrefix(`/api/wgraj/`)`, `maxRequestBodyBytes=105906176` na routerze `Path(`/api/wgraj/produkt-plik-cyfrowy`)` (tylko przy S3, z priorytetem wyższym niż router wgrywania; bez niego plik większy niż 64 MB odrzuci już Traefik; przy magazynie w bazie tego routera nie trzeba) (oba z wyższym priorytetem niż router panelu) i `maxRequestBodyBytes=2097152` na routerze panelu. Uwaga: `buffering` w Traefiku trzyma całą treść żądania w pamięci albo na dysku Traefika, zanim przekaże ją dalej. Na `/api/wgraj/` to świadomy wybór: panel dostaje plik w całości naraz, więc wolny klient nie trzyma miejsca na wgrywanie, za to Traefik przyjmuje na swój dysk do 64 MB na żądanie także od osób bez sesji, zanim panel odpowie 401. Zostaw na serwerze zapas miejsca na kilka takich żądań naraz.
- **Blokada konta.** 5 złych haseł z rzędu blokuje konto na 15 minut dla adresów, z których przyszły złe hasła. Osoba, która z innego adresu nie wpisała w tym czasie złego hasła, loguje się dobrym hasłem także w czasie blokady; każdy taki adres ma jedną próbę, a po 10 złych próbach z różnych adresów w czasie jednej blokady konto jest zamknięte dla wszystkich do jej końca. Komunikat na ekranie logowania jest zawsze ten sam. Liczniki adresów są w pamięci procesu panelu (restart je zeruje, blokada zapisana w bazie zostaje).
- Nie otwieraj portu 3000 na świat bez HTTPS.
- Panel przyjmuje zapisy (przyciski, formularze, wydruki) tylko z własnych ekranów. Przeglądarka sama podaje, skąd przychodzi żądanie; żądanie z innej strony dostaje odmowę „Żądanie spoza panelu zostało odrzucone”. Za serwerem przed panelem system porównuje adres z nagłówkiem `X-Forwarded-Host` (Caddy, nginx i Traefik w Coolify przekazują go albo zostawiają oryginalny `Host`) i z adresem w `PANEL_URL`. Jeśli po wystawieniu za HTTPS każdy zapis kończy się tą odmową, a przeglądarka jest stara, ustaw `PANEL_URL` na adres, pod którym otwierasz panel. Programy z kluczem API, agent druku, serwer MCP i łączenie sklepu WooCommerce tej odmowy nie dostają, bo logują się kluczem albo podpisem, nie sesją przeglądarki.

### Hosting wielu firm (`APP_MODE=hosted`)

Instalacja dla wielu firm (np. w Coolify) używa tego samego obrazu co self-host, ale różni się w kilku miejscach:

- **Dwie aplikacje z jednego obrazu:** panel (`KOMPLETOR_ROLA=web`, domena i sprawdzanie zdrowia `/api/health`) i worker (`KOMPLETOR_ROLA=worker`, bez domeny). Przy wdrożeniu najpierw panel, potem worker: panel ustawia hasło roli aplikacji, worker je tylko sprawdza.
- **Zatrzymanie workera:** od sygnału zatrzymania (SIGTERM, Ctrl+C) worker nie pobiera już żadnego zadania. Na zadania w toku czeka najwyżej `WORKER_STOP_LIMIT_S` (domyślnie 45 s), potem jednym zapytaniem oddaje je kolejce (bez zużycia próby), a nowy worker bierze je od razu. Drugi sygnał = oddanie i wyjście bez czekania. Nie oddaje tylko nadania przesyłki w tle i packshotu AI: tam drugi wykonawca mógłby zamówić drugą etykietę albo drugi raz zapłacić za zlecenie, więc te zadania zostają przy odchodzącym procesie i wracają po limicie porzucenia (`WORKER_STALE_MIN`, domyślnie 5 min).
  **Czas na zatrzymanie kontenera workera musi być dłuższy niż `WORKER_STOP_LIMIT_S`** (zapas co najmniej 10 s na oddanie zadań i zamknięcie połączeń): w `compose.yaml` `stop_grace_period: 60s`, przy samym Dockerze `docker stop -t 60`, na innych platformach odpowiednik w ustawieniach aplikacji (np. czas oczekiwania na zatrzymanie kontenera). Domyślne 10 s Dockera zabija proces przed oddaniem i zadania w toku wracają dopiero po limicie porzucenia. Zadania długie z harmonogramu (import katalogu, zdjęcia z feedu) nowy worker zakłada dopiero 5 min po starcie, żeby przy wdrożeniu nie wziął ich kontener, który właśnie odchodzi; krótkie (stany, faktury, poczta) idą od razu.
- **`APP_DATABASE_URL` jest obowiązkowa.** Rola `logistyka_app` dostaje własne, losowe hasło (`openssl rand -hex 32`), ta sama wartość w panelu i workerze. Bez niej kontener nie startuje.
- **Klucze od pierwszego startu w formacie pierścienia:** `APP_ENCRYPTION_KEYS=<wersja>:<klucz>`, `CUSTOMER_DATA_KEYS=<wersja>:<klucz>` i `CUSTOMER_LOOKUP_KEY` (po 32 bajty). Kopię kluczy trzymaj poza bazą i poza kopiami bazy ([Dane klienta](dane-klienta.md)). Klucze firm (sklepy, kurierzy, program do faktur) wpisuje się w panelu, bo hosting nie czyta ich z env.
- **Bez Basic Auth, ale jawnie:** `BASIC_AUTH_DISABLED=1`. Bez tej zmiennej panel w trybie produkcyjnym odpowiada 503, żeby nikt przez pomyłkę nie wystawił go bez żadnej bramki. Logowanie chronią konta, limit prób i blokada konta.
- **`PANEL_URL` i `APP_PUBLIC_URL`** = publiczny adres panelu. Bez nich nie działają linki zaproszeń, reset hasła i „Połącz z WooCommerce”.
- **Poczta serwera do resetu hasła (`RESET_SMTP_*`)**: linki „Nie pamiętam hasła” idą tylko tym serwerem, nigdy pocztą firmy (opis w [Poczcie](poczta.md), „Reset hasła”). Bez tych zmiennych reset mailem nie działa: hasło startowe nadaje właściciel firmy albo administrator poleceniem niżej.
- **Nie ustawiaj `KOMPLETOR_SEED`.** W hostingu firmy zakłada administrator poleceniem `org:create`. Start panelu uruchamia seed w każdym trybie, gdy ta zmienna jest ustawiona, więc założyłby firmę z presetu (przy `demo` z hasłem konta demo w logu kontenera).
- **Stan instalacji pod `/api/health`:** bez autoryzacji tylko `ok`, `status`, `sha`, `appMode`, `db`, `appRole`, `secretsKey`, liczby migracji (`pending`, `failed`) i `time`. Pełną odpowiedź (wersja, kolejka zadań, liczniki kanałów) daje nagłówek `Authorization: Bearer <HEALTH_TOKEN>`; token ustaw w panelu jako zmienną `HEALTH_TOKEN` (np. `openssl rand -hex 32`). Bez tej zmiennej pełnej odpowiedzi nie ma. Sprawdzanie zdrowia kontenera patrzy na kod HTTP, więc działa bez tokenu.
- **API operatora (opcjonalnie):** zmienna `OPERATOR_API_TOKEN` (min. 32 znaki, np. `openssl rand -hex 32`) w panelu włącza `/api/operator/v1/`: listę firm, zużycie za okres, przełączniki modułów i konto hostingu firmy (okres próbny, zaległa płatność, zawieszenie, zamknięcie). Bez tej zmiennej API nie istnieje (404). Opis w `docs/api-operatora.md`.
- **HSTS:** obraz wysyła `Strict-Transport-Security: max-age=31536000` (bez subdomen). Przeglądarka po pierwszym wejściu przez https przez rok otwiera panel tylko po https.
- **Limit wielkości żądań w Traefiku:** ustaw go w Coolify jak w sekcji „Wystawienie za HTTPS” (64 KB dla formularzy bez logowania, 64 MB dla `/api/wgraj/`, 2 MB dla reszty; 101 MB dla `/api/wgraj/produkt-plik-cyfrowy` tylko przy `MAGAZYN_PLIKOW=s3`). Bez niego za duże żądania odrzuca dopiero proces panelu.
- **Czas odczytu żądania w Traefiku:** Traefik 3 ma na wejściu domyślnie `readTimeout` 60 s na całe żądanie razem z treścią i po tym czasie zrywa połączenie bez odpowiedzi. Na łączu 2 Mb/s to ok. 15 MB, więc większe wgrywanie z wolnego łącza nie dojdzie do panelu. Komplet 64 MB przy 2 Mb/s trwa ok. 4,5 minuty (plik produktu bez stanu do 100 MB przy magazynie S3 zmieści się w 300 s od ok. 3 Mb/s), dlatego w konfiguracji serwera pośredniczącego (w Coolify: Serwer → Proxy) dopisz `--entrypoints.https.transport.respondingTimeouts.readTimeout=300s` i uruchom serwer pośredniczący ponownie. To ustawienie dotyczy wszystkich aplikacji na tym serwerze.
- **DNS bez proxy CDN.** Limit prób logowania liczy adres z ostatniego wpisu `X-Forwarded-For`. Za dodatkowym proxy (np. Cloudflare z pomarańczową chmurką) wszyscy użytkownicy mieliby adres krawędzi proxy i wspólny limit, więc rekord domeny panelu wskazuje wprost na serwer.
- **Połączenia z bazą przy wielu firmach:** każda firma ma własną pulę połączeń i własną sesję bazy (izolacja firm), panel do 5 połączeń na firmę, worker do 3. Każdy proces pamięta najwyżej `DB_ORG_CLIENTS_MAX` firm (domyślnie 8) i zamyka połączenia firmy po `DB_ORG_CLIENT_IDLE_MS` ms bez zapytań (domyślnie 60 000), nigdy w trakcie zapytania ani transakcji. Przy domyślnych wartościach firmy zajmują do ok. 64 połączeń (8 × 5 + 8 × 3), czyli mieszczą się w `max_connections = 100` Postgresa razem z klientami systemowymi. Gdy naraz pracuje więcej firm niż limit, limit jest chwilowo przekroczony i wraca, gdy firmy skończą. Większy limit ustawiaj razem z `max_connections`.
- **Pliki w zasobniku S3 i limity pakietu:** `MAGAZYN_PLIKOW=s3` ze zmiennymi `S3_*` (sekcja „Magazyn plików”).
  `LIMIT_MIEJSCA_FIRMY_MB` (miejsce na zdjęcia firmy) i `LIMIT_PRODUKTOW_FIRMY` (produkty dodawane ręcznie, z CSV
  i importem katalogu; zamówienia ze sklepów bez limitu) działają tylko przy `APP_MODE=hosted`; puste = bez limitu.
  Licznik zajętości firmy to suma plików z jej rejestru razem z archiwum usuniętych zdjęć (usunięcie nie zwalnia
  miejsca, więc limitu nie obchodzi wgrywanie i usuwanie). Trwałego czyszczenia archiwum nie ma.
- **Wydania z osobnej gałęzi** (np. `produkcja`, przesuwanej tylko do przodu po zielonych testach), z wyłączonym automatycznym wdrożeniem po każdym pushu.

## Częste błędy

### Zajęty port

Komunikat `port is already allocated` znaczy, że port 3000 zajmuje inny program. Uruchom panel na innym porcie:

```
KOMPLETOR_PORT=3001 docker compose up -d
```

### Za mało pamięci

Kontener znika albo restartuje się, a w `docker compose ps` widzisz kod wyjścia 137. To brak pamięci. Sprawdź zużycie: `docker stats`. Dodaj pamięci albo zamknij inne programy. Budowanie obrazu potrzebuje więcej pamięci niż sama praca.

### Baza nie wstaje

Zobacz log bazy: `docker compose logs db`. Najczęstsze przyczyny:

- brak miejsca na dysku (sprawdź `df -h`),
- uszkodzony wolumen po twardym wyłączeniu maszyny: przywróć kopię zapasową.

Panel bez bazy odpowiada w `/api/health` statusem `error`.

### Start zatrzymany: brak migracji bazowej

W logu kontenera: „baza ma schemat ze starszej historii migracji, a migracja bazowa 00000000000000_baza nie jest oznaczona jako wykonana”. Dotyczy bazy założonej obrazem sprzed publicznego wydania, który miał pełną historię migracji. Publiczne repozytorium zaczyna od jednej migracji bazowej z tym samym schematem, więc bez tego sprawdzenia `prisma migrate deploy` próbowałby założyć cały schemat drugi raz na istniejących tabelach.

Kontrola działa przed aktualizacją bazy i niczego nie zmienia. Naprawa jednorazowa, na tej bazie (najpierw kopia zapasowa):

```
docker compose run --rm --entrypoint kompletor web migracja-bazowa-wykonana
docker compose up -d
```

Polecenie `kompletor migracja-bazowa-wykonana` buduje adres bazy z wolumenu sekretów tak jak start kontenera i wykonuje `prisma migrate resolve --applied 00000000000000_baza`. Instalacja z własnymi zmiennymi (`DATABASE_URL` w env, np. Coolify) uruchamia to samo polecenie w kontenerze z obrazu Kompletora: `kompletor migracja-bazowa-wykonana`.

Warunek: kod, z którego zbudowano nowy obraz, ma ten sam schemat co baza (ta sama wersja albo nowsza o migracje dodane po migracji bazowej). Pusta baza i baza założona już na migracji bazowej przechodzą bez zatrzymania. Repozytorium z pełną historią migracji (bez katalogu `prisma/migrations/00000000000000_baza`) tej kontroli nie wykonuje wcale, więc jego bazy działają jak wcześniej.

### Zapomniane hasło właściciela

Nowe hasło ustawisz poleceniem w kontenerze panelu. Wpisz e-mail swojego konta:

```
docker compose exec web kompletor uzytkownik haslo --email jan@example.com
```

Polecenie wypisze nowe hasło tylko na ekran. Wszystkie sesje tej osoby zostają wylogowane. Po zalogowaniu zmień hasło w Ustawienia → Zespół i dostęp → Zmiana hasła.

Hasło innej osoby w firmie zmienisz tym samym poleceniem. Listę kont pokaże `docker compose exec web kompletor uzytkownik lista`.

## Co dalej

Po instalacji na **Pulpicie** czeka lista **Uruchomienie firmy**: dane firmy, magazyn, kanał sprzedaży, produkty,
przewoźnik, dokumenty sprzedaży, poczta i pierwsze zamówienie testowe. Każdy krok ma link do ekranu, stan liczony
z danych firmy i „Pomiń”. Listę widzi osoba z uprawnieniem „Ustawienia firmy”; „Ukryj listę” chowa ją, a „Pokaż listę
uruchomienia” przywraca. Szczegóły kroków: [Konfiguracja pierwszego dnia](konfiguracja.md).

Nowa firma korzysta z magazynu Kompletora. Program do faktur ustawisz w **Ustawienia → Dokumenty i faktury → Dokumenty sprzedaży**. Fakturownia wymaga subdomeny i tokenu zapisanych w panelu. Przed włączeniem zapisu ustaw synchronizację, magazyn i obieg ZK zgodnie z [instrukcją Fakturowni](integracje/fakturownia.md).

Przy aktualizacji starszej firmy wpisy wFirmy pozostają w archiwum. Zmianę źródła magazynu i programu do faktur zatwierdzasz w panelu po rozliczeniu ruchów i dokumentów w toku. [Stan magazynu i dokumenty sprzedaży](dokumenty-sprzedazy.md).

## Dla programistów: baza do developmentu i testów

`compose.yaml` to produkt (baza, panel, worker). Sama baza do pracy nad kodem i do testów jest w osobnym pliku
`docker-compose.dev.yml`, więc goły `docker compose up` jej nie uruchamia:

```
npm run db:up      # Postgres na 127.0.0.1:55433 (bazy: logistyka, _shadow, _test)
npm run db:down    # zatrzymanie
```

Kilka baz testowych obok siebie (na przykład osobna na każdą gałąź) postawisz własną nazwą projektu i plikiem
nadpisującym port:

```
docker compose -p moja-galaz -f docker-compose.dev.yml -f moj-port.yml up -d --wait db
docker compose -p moja-galaz -f docker-compose.dev.yml -f moj-port.yml down -v
```

Przy `down` podaj te same pliki co przy `up`. Bez `-f` Compose sięgnie po `compose.yaml`, czyli produkt.
Więcej w pliku `CONTRIBUTING.md` w katalogu głównym repozytorium.
