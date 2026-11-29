# Podpowiedzi sprzedażowe rok do roku

Kompletor porównuje sprzedaż firmy z tym samym okresem rok wcześniej i zamienia różnice w krótkie podpowiedzi:
co sprzedaje się gorzej niż rok temu, jaki szczyt sprzedaży nadchodzi (z szacunkiem ilości), co rośnie szybciej,
niż starczy zapasu. Podpowiedź podaje fakty i szacunek, nie polecenie; decyzję podejmuje człowiek. Liczy kod, nie model językowy: każda liczba pochodzi z tego samego liczenia co ekran
[Raporty](raporty.md) (`porownanieSprzedazy`), a podpowiedź ma odnośnik do raportu z dokładnie tymi datami.

Gdzie: sekcja „Podpowiedzi rok do roku” na ekranie Raporty (opis dla użytkownika w [raporty.md](raporty.md)),
`GET /api/v1/raporty/podpowiedzi` (`docs/api.md`) i narzędzie MCP `podpowiedzi_sprzedazowe` (`docs/mcp.md`); wszystkie
trzy wołają `podpowiedziApi` (`lib/api/podpowiedzi.ts`). Progi per firma i cotygodniowy skrót mailowy: osobny etap;
dziś progi są wspólne (`PROGI_DOMYSLNE`).

## Ukrywanie („Nie pokazuj”)

Ukrycie jest per firma, w `Organization.settings.podpowiedzi.ukryte` (id podpowiedzi → dzień ukrycia i kto ukrył; bez
migracji, zapis z blokadą wiersza firmy i wpisem `Organization.podpowiedzi` w dzienniku zmian, `lib/podpowiedzi/ukryte.ts`).
Trwa 30 dni od dnia ukrycia, potem podpowiedź wraca, jeśli dalej jest prawdziwa; „Przywróć” zdejmuje je od razu.
Id nie zawiera dat (`rodzaj:SKU`, `spadek:kategoria:<id>`), więc ukrycie przeżywa przesunięcie okna o dzień. API i MCP
zwracają też ukryte, z `ukryta: true` (parametr `ukryte=bez` je pomija). Ukrywa każdy, kto widzi Raporty
(uprawnienie `raporty.sprzedaz`), i ukrycie działa dla wszystkich w firmie. SKU może mieć spację w środku; id ma
najwyżej 160 znaków po rodzaju (SKU produktu: najwyżej 64).

## Okna i kalendarz

- **Dzień odniesienia** = wczoraj w czasie polskim (ostatni pełny dzień).
- **Teraz** = 28 dni do dnia odniesienia. **Szczyt** = 14 dni od dziś.
- **Rok temu** = to samo okno przesunięte o **364 dni** (52 tygodnie): ten sam dzień tygodnia, tyle samo sobót
  i niedziel. Przy innym przesunięciu (365, 366, święto ruchome) okna 28 i 14 dni dalej mają po tyle samo każdego
  dnia tygodnia, ale daty nie leżą na tych samych dniach tygodnia; zdanie mówi wtedy „w tym samym okresie rok temu”,
  a „w tych samych dniach tygodnia” tylko przy 364. Tryb „rok wcześniej” w Raportach przesuwa o datę; podpowiedź podaje więc w odnośniku własny zakres
  porównania (`porownaj=wlasny`), żeby liczby były identyczne.
- **Kotwice handlowe** przesuwają okno tak, żeby święto trafiło na święto: Tłusty Czwartek, Wielkanoc, Boże Ciało,
  Black Friday (piątek po czwartym czwartku listopada), Cyber Monday oraz stałe daty: 21.01, 22.01, 14.02, 08.03,
  26.05, 01.06, 23.06, 14.10, 01.11, 06.12, 24.12, 31.12. Jeśli w oknie są kotwice o tym samym przesunięciu
  (np. Wielkanoc 2026 wobec 2025: 350 dni), okno przesuwa się o nie. Jeśli kotwice w oknie mają różne przesunięcia
  (np. Black Friday i Mikołajki w jednym oknie), zostaje 364 dni.
- **Kalendarz przybliżony.** Po wyborze przesunięcia Kompletor porównuje kotwice w obu oknach (`dopasujOkno`,
  `lib/podpowiedzi/kalendarz.ts`). Kalendarz jest przybliżony, gdy któreś święto jest tylko w jednym z okien
  (np. okno szczytu 7–20.04.2026: Wielkanoc 2026 już minęła, a okno rok temu 8–21.04.2025 kończy się w Wielkanoc 2025)
  albo wspólne święto leży w oknie rok temu przesunięte o więcej niż 3 dni. Sama różnica przesunięć o dzień przy
  tych samych świętach w obu oknach (Black Friday, Cyber Monday i Mikołajki pod koniec listopada) przybliżeniem nie
  jest. Przy kalendarzu przybliżonym **sygnału szczytu nie ma**; spadek, wzrost, brak towaru i spadek kategorii
  dostają dopisek w zdaniu (które święto i w którym oknie) i pewność „niska”. API i MCP podają kotwice obu okien
  (`kotwice.teraz`, `kotwice.rokTemu`, `kotwice.szczyt`, `kotwice.szczytRokTemu`).
- Okno przed szczytem rok temu (14 dni przed nadchodzącym oknem) przesuwa się tak samo jak okno szczytu.

## Sygnały i progi domyślne

| Sygnał | Kiedy powstaje |
|--------|----------------|
| Spadek | tempo dzienne teraz (bez dni bez towaru, patrz niżej; przy niepełnej historii stanów zdanie mówi, że spadek może wynikać też z braku towaru) co najmniej 30% niższe niż rok temu; rok temu ≥ 20 szt. (na wagę: 2 kg) i ≥ 5 zamówień; w oknie co najmniej 14 dni z towarem |
| Brak towaru | jak spadek, ale dni o znanym stanie zerowym było ponad 14 (dni o nieznanym stanie się nie liczą), a towaru nadal nie ma: to brak towaru, nie spadek popytu |
| Szczyt | w nadchodzących 14 dniach rok temu sprzedano ≥ 20 szt., co najmniej 1,5 × więcej niż w 14 dniach przed nimi i co najmniej 2 × więcej niż obecne tempo na 14 dni |
| Wzrost | tempo teraz co najmniej 30% wyższe niż rok temu, teraz ≥ 20 szt. i ≥ 5 zamówień, a dostępny stan przy tym tempie wystarczy na mniej niż 21 dni; nie powstaje dla produktu, który ma już podpowiedź „brak towaru”. Zdanie podaje zapas w pełnych dniach w dół, poniżej dnia „na mniej niż dzień”, przy stanie 0 „towaru już nie ma”; `liczby.zapasDni` z jednym miejscem po przecinku, dodatni najmniej 0,1, przy stanie 0 równe 0; przy zmianie tempa ponad 500% zdanie podaje krotność („ok. 10 razy więcej”), procent zostaje w `liczby.zmianaProcent` |
| Spadek kategorii | sprzedaż kategorii w zł co najmniej 30% niższa niż rok temu; rok temu ≥ 500 zł i ≥ 10 zamówień; produkty z mniej niż 14 dniami z towarem są poza sumą |

**Szacunek na szczyt** (`liczby.prognoza`): sprzedaż w oknie szczytu rok temu × trend, gdzie trend = tempo teraz /
tempo rok temu przycięte do 0,5–1,5; bez minimalnej sprzedaży w obu oknach trend = 1 i zdanie mówi „bez korekty
trendu: za mała sprzedaż do porównania”. Trend liczony jest z okien 28 dni, więc gdy te okna mają kalendarz
przybliżony albo niepełne dane kont rok temu, trend też = 1, zdanie mówi „bez korekty trendu: okna do porównania
trendu nie pasują kalendarzowo” (albo „…dane rok temu w oknie do porównania trendu są niepełne”), a pewność szczytu
jest niska. **Brakuje** = szacunek − dostępny stan. Zdanie: „szacunek na <okno>: ok. N szt. (rok temu × obecny trend
×T)”, bez trybu rozkazującego. Szczyt sprawdza też początek danych kont względem **początku 14 dni przed szczytem
rok temu**: konto z danymi od późniejszego dnia obniża pewność (porównanie z oknem „przed” byłoby ucięte), a gdy
dane wszystkich kont zaczynają się po końcu tych 14 dni, sygnału szczytu nie ma.

## Pewność

Trzy poziomy, liczone z wad danych tej jednej podpowiedzi:

| Poziom | Kiedy | Znaczniki |
|--------|-------|-----------|
| niska | dane konta zaczynają się w trakcie okna rok temu; kalendarz przybliżony; stan zerowy przez ponad 7 z 28 dni (`liczby.dniTempa` poniżej 21, przy historii niepełnej zamiast tego jej znacznik) albo historia stanów niepełna, czyli ponad 7 z 28 dni o nieznanym stanie (przy spadku i wzroście, przy szczycie tylko gdy szacunek korzysta z trendu) | `niepelne_dane_rok_temu`, `kalendarz_przyblizony`, `historia_stanow_niepelna`, `malo_dni_z_towarem` |
| średnia | bez wad z wiersza wyżej, ale: do 7 dni sprzed prowadzenia stanów; część sprzedaży rok temu z kanałem odtworzonym z faktur; stan dzielony z zestawami albo innymi kanałami | `stan_nieznany_dni`, `kanal_odtworzony_z_faktur`, `stan_wspolny` |
| wysoka | bez znaczników | |

Rzeczy wspólne dla wszystkich podpowiedzi (tylko jeden rok historii do porównania, brak stanów magazynu sprzed roku,
filtr jednego konta przy stanie wspólnym) nie obniżają poziomu pozycji: idą raz, w polu `uwagi` (panel: przycisk
„Zastrzeżenia”).

Progi są parametrem silnika (`PROGI_DOMYSLNE` w `lib/podpowiedzi/silnik.ts`).

## Brak towaru a spadek popytu

- **Teraz**: Kompletor zna historię stanu. Każda zmiana stanu fizycznego zapisuje ruch, więc stan na koniec każdego
  dnia da się odtworzyć wstecz od stanu bieżącego. Dzień bez towaru = stan fizyczny (suma magazynów) zero na
  początku i na końcu dnia (dzień, w którym towar skończył się w trakcie, jest dniem z towarem); zestaw = brakuje
  któregoś składnika w ilości z zestawu. Dzień, w którym produkt się sprzedał, nie jest dniem bez towaru, nawet przy
  zerowym stanie na granicach dnia: towar wytwarzany na bieżąco bywa w lustrze programu do faktur przyjęty i wydany
  tego samego dnia. Dzień sprzedaży liczy się tak jak sprzedaż w Raportach (data złożenia zamówienia w kanale, czas
  polski, bez anulowanych, z archiwum), ale ze wszystkich kanałów także przy filtrze konta (stan jest wspólny) i bez
  względu na późniejszy zwrot; sprzedaż zestawu daje dzień zestawowi i każdemu jego składnikowi. Dzień o nieznanym
  stanie zostaje nieznany mimo sprzedaży. Tempo „teraz” = sprzedaż z 28 dni podzielona przez dni okna bez dni bez
  towaru, ale najmniej przez 14 dni (`liczby.dniTempa`). Korekta o dni bez towaru jest najwyżej ×2 (sprzedaż
  mogła przyjść także z dnia bez towaru, gdy przyjęcie wpisano później); zdanie
  spadku i wzrostu podaje wtedy „liczone z N z 28 dni okna (dni bez towaru: M)”. Zdanie brak towaru podaje
  sprzedaż z okna osobno: gdy towaru nie było przez wszystkie 28 dni, jako „mimo to przyjęto zamówienia na N szt.
  (sprzedaż przy zerowym stanie)”; gdy towar był przez część okna, neutralnie: „w dniach z towarem sprzedano N szt.”,
  a gdy część dni ma stan nieznany: „w pozostałych dniach okna sprzedano N szt.”.
- Dni o **nieznanym** stanie: sprzed pierwszego ruchu stanu w firmie (zanim Kompletor zaczął prowadzić stany) i sprzed
  pierwszego ruchu stanu produktu albo któregoś składnika zestawu (stan wchodzi do Kompletora ruchem importu, a
  odtworzony wstecz stan sprzed importu wynosiłby 0, choć towar był poza Kompletorem). Produkt bez żadnego ruchu
  i bez wiersza stanu ma wszystkie dni nieznane. Dzień nieznany nie jest ani dniem z towarem, ani bez towaru
  (`liczby.dniZTowarem` + `dniBezTowaru` + `dniNieznane` = 28; przy kategorii `dniBezTowaru` = 0, a `dniNieznane`
  to najwięcej z produktów w sumie; gdy to ponad 7 dni, spadek kategorii ma znacznik `historia_stanow_niepelna`
  i dopisek, że może wynikać też z braku towaru).
- Dni nieznane zawsze zostają w mianowniku tempa (sprzedaż z nich jest w liczniku), więc tempo jest raczej zaniżone
  niż zawyżone. Wzór tempa nie zależy od liczby dni nieznanych,
  zmienia się tylko pewność: do 7 dni nieznanych znacznik „stan nieznany” (pewność średnia), ponad 7 historia stanów
  niepełna (`liczby.historiaStanowNiepelna`, znacznik `historia_stanow_niepelna`, pewność niska), a zdanie mówi,
  z ilu dni stan jest znany. Brak towaru nie powstaje z dni nieznanych.
- **Rok temu**: historii stanów sprzed startu Kompletora nie ma (archiwum to same zamówienia). Brak towaru rok temu
  zaniżałby „rok temu”, więc spadek jest wtedy raczej przemilczany, a szacunek szczytu może być zaniżony. Mówi to
  zastrzeżenie w `uwagi`.
- **Dostępny** = fizyczny − zarezerwowany (suma magazynów); zestaw = najmniejsza liczba kompletów ze składników.
- **Stan wspólny.** Składnik i zestaw dzielą ten sam stan, a stan jest wspólny dla wszystkich kanałów. Zapas przy
  wzroście liczy się z tempa produktu powiększonego o zużycie w zestawach sprzedanych w tych 28 dniach (sprzedaż
  zestawu × ilość składnika w zestawie). Zestaw i filtr jednego konta dostają `stan_wspolny` i zastrzeżenie w zdaniu
  („a krócej, jeśli towar schodzi też osobno albo w innych zestawach” / „w innych kanałach”); szczyt składnika:
  „dostępne X pokrywa szacunek, jeśli towar nie zejdzie w zestawach”.

## Produkty bez historii, zestawy, wyłączone

- Produkt bez sprzedaży w oknie rok temu (nowy) nie dostaje sygnałów produktu, ale jego sprzedaż teraz wchodzi do
  sumy kategorii (spadek kategorii liczy wszystkie aktywne produkty kategorii z obu okien).
- Produkt wyłączony i pozycje bez produktu w katalogu są pomijane.
- Zestaw: sprzedaż zestawu (jak w Raportach), stan i dni bez towaru ze składników.
- Popyt, nie wydanie: sprzedaż w podpowiedziach to zamówione ilości. Towar, którego zabrakło przy pakowaniu (zwrot
  pieniędzy albo mniejsze pobranie), liczy się tu jako sprzedany, bo klient go chciał; Raporty go odejmują, tak jak
  faktura paczki, więc w tych pozycjach liczby podpowiedzi i Raportów mogą się różnić.
- Produkt cyfrowy: spadek i szczyt bez stanu („brakuje” puste), bez sygnału wzrostu zapasu.
- Konto kanału, którego dane w Kompletorze zaczynają się po początku okna rok temu, obniża pewność („dane rok temu
  niepełne”, z dopiskiem w zdaniu); całe okno rok temu przed początkiem danych = brak sygnałów.
- Lista produktów z raportu ucięta limitem (ponad 1000 sprzedawanych produktów w oknie): sumy kategorii byłyby
  niepełne, więc sygnału kategorii nie ma.

## Kształt podpowiedzi

Każda podpowiedź ma: `id` (rodzaj i SKU albo kategoria), `rodzaj`, `obiekt` (produkt z SKU i jednostką albo
kategoria), `okres` i `okresRokTemu`, `liczby` (sprzedaż teraz i rok temu: ilość w jednostce bazowej, czyli sztuki
albo gramy, kwota brutto po zwrotach, zamówienia; zmiana tempa w %, dni z towarem, bez towaru i nieznane, dostępny
stan, tempo dzienne; przy szczycie prognoza, trend i brakująca liczba; przy wzroście zapas w dniach), `zdanie` po
polsku, `raport` (odnośnik do Raportów z tymi datami; przy szczycie liczby okna szczytu rok temu i 14 dni przed nim są w `szczytRokTemu` i `przedSzczytemRokTemu`) i `pewnosc` (poziom i znaczniki, sekcja „Pewność”).
Odpowiedź ma też `uwagi` (zastrzeżenia wspólne dla listy). Sprawdzenie w raporcie sprzedaży: `produktow=1000`
(domyślnie 50); produktu bez sprzedaży w okresie `od`–`do` (zwykle brak towaru) nie ma w tabeli produktów, wtedy
okresy zamienia się miejscami.

## Koszt

Trzy liczenia sprzedaży na krótkich zakresach (28 dni rok temu z porównaniem do teraz, 14 dni szczytu z porównaniem
do 14 dni przed nim, 28 dni teraz) i zapytania o produkty, stan i ruchy stanu z 28 dni, zsumowane w SQL na produkt
i dzień (najwyżej 29 wierszy na produkt). Pierwszy ruch stanu firmy (początek historii stanów) jest w pamięci
procesu: dziennik ruchów jest tylko dopisywany. Wynik całej listy jest w pamięci procesu per firma i konto przez
30 minut (`PODPOWIEDZI_PAMIEC_TTL_MS`, `lib/podpowiedzi/dane.ts`); klucz to firma klienta z sesji albo klucza API,
klient bez firmy liczy zawsze od nowa. Pamięć jest w procesie, więc nowe wydanie (nowy proces) liczy od nowa; stare
liczby nie przeżywają wydania poprawki dłużej niż do restartu, a w procesie najwyżej 30 minut. Ukrycia czyta się przy każdym wywołaniu, więc „Nie pokazuj” działa od razu.
Odpowiedź ma `stanNa`: moment liczenia (stan magazynu może być do 30 minut starszy).
