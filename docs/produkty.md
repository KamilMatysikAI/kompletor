# Produkty: dodawanie, karta produktu, zdjęcia i zestawy

Kompletor prowadzi katalog produktów sam. Produkt zakładasz w panelu od zera albo pobierasz jego dane z miejsca,
w którym już jest: z wFirmy (po SKU), z oferty Twojego sklepu albo z kopii BaseLinkera. Żadna z tych integracji nie
jest potrzebna: firma bez wFirmy i bez BaseLinkera zakłada w panelu towar ze stanem, produkt bez stanu i zestaw.

## Gdzie to jest

| Ekran | Droga z menu | Adres | Kto widzi |
| --- | --- | --- | --- |
| Dodaj produkt | **Produkty** → przycisk **„Dodaj produkt”** (prawy górny róg) | `/produkty/nowy` | uprawnienie `produkty.dodawanie` |
| Karta produktu | **Produkty** → kliknięcie produktu na liście | `/produkty/<id>` | każdy zalogowany (podgląd); zmiany: `produkty.dodawanie` |
| Zdjęcia produktu | karta produktu → zakładka **„Zdjęcia”** | `/produkty/<id>#zdjecia` | jak karta produktu |
| Skład zestawu | karta zestawu → **„Składniki zestawu”** → przycisk **„Zmień skład”** | `/produkty/<id>#sklad` | `produkty.dodawanie` |
| Powiązania produktu (oferty, towar wFirmy) | karta produktu → zakładka **„Powiązania”** | `/produkty/<id>#powiazania` | podgląd: każdy zalogowany; zmiany: `produkty.dodawanie` (biuro) |
| Łączenie ofert z produktami (masowo) | **Ustawienia → Sprzedaż i kanały → Kanały sprzedaży** → konto → sekcja **„Łączenie ofert z produktami”** | `/ustawienia/kanaly/<konto>#laczenie` | `ustawienia` |
| Produkty bez stanu | **Produkty** → przycisk **„Produkty bez stanu”** (także w menu pod „Produkty”) | `/produkty/bez-stanu` | `produkty.dodawanie` |
| Sortowanie listy produktów | **Produkty** → kliknięcie nagłówka kolumny nad listą; na telefonie przyciski **„Sortuj:”** nad listą ([opis](#sortowanie-listy)) | `/produkty?sort=dostepne&kier=rosnaco` | każdy zalogowany |
| Ile sztuk brakuje do czekających zamówień | **Produkty** → kolumna **„Brakuje”**; tylko produkty z brakiem: zakładka **„Brakuje”** nad listą (od największego braku) ([opis](#kolumna-brakuje)) | `/produkty?filtr=brakuje&sort=brakuje&kier=malejaco` | każdy zalogowany |
| Kafle kompletności (braki danych) | **Produkty** → rząd kafli nad listą; kafel filtruje listę ([opis](#kafle-kompletnosci)) | `/produkty?filtr=bez_ean` (i `bez_wagi`, `bez_oferty`, `bez_strefy`) | każdy zalogowany |
| Import i eksport CSV | **Produkty** → przycisk **„Import i eksport CSV”** (prawy górny róg) | `/produkty/csv` | `produkty.dodawanie` (także sam plik eksportu `/api/produkty/eksport`, bo zawiera ceny zakupu) |
| Kategorie produktów | **Produkty** → przycisk **„Kategorie”** (prawy górny róg) | `/produkty/kategorie` | każdy zalogowany (podgląd); zmiany: `produkty.dodawanie` |
| Kategoria produktu | karta produktu → sekcja **„Kategoria”**; masowo: **Produkty** → pola wyboru przy produktach → **„Przypisz kategorię”** na pasku nad listą | `/produkty/<id>#kategoria`, `/produkty` | podgląd: każdy zalogowany; zmiany: `produkty.dodawanie` |
| Wyłączenie i włączenie produktu | karta produktu → przycisk **„Wyłącz produkt”** / **„Włącz produkt”** (prawy górny róg); masowo: **Produkty** → pola wyboru przy produktach → **„Wyłącz / włącz (N)”** na pasku nad listą; wyłączone: zakładka **„Wyłączone”** nad listą ([opis](#wylaczanie-i-wlaczanie-produktu)) | `/produkty/<id>`, `/produkty?filtr=nieaktywne` | `produkty.dodawanie` |
| Warianty | karta produktu → **Produkt** → pole **„Grupa wariantów”**; lista wariantów w sekcji **„Warianty”** | `/produkty/<id>#warianty` | jak karta produktu |
| Zdjęcia z feedu | **Produkty** → przycisk **„Zdjęcia z feedu”** (prawy górny róg) | `/produkty/zdjecia-z-feedu` | `produkty.dodawanie` (także lista bez dopasowania `/api/produkty/feed-bez-dopasowania`) |
| Publikacja: podgląd ofert i „Wystaw” | karta produktu → zakładka **„Publikacja”** ([Oferty](oferty.md)) | `/produkty/<id>/publikacja` | każdy zalogowany; „Wystaw”: `produkty.dodawanie` |
| Przygotuj oferty (wiele produktów) | **Produkty** → pola wyboru przy produktach → **„Przygotuj oferty (N)”** na pasku nad listą; raporty: przycisk **„Przygotowane oferty”** (prawy górny róg) | `/produkty`, `/produkty/przygotowanie-ofert` | `produkty.dodawanie` |
| Packshot (AI) | karta produktu → **Zdjęcia** → przycisk **„Packshot (AI)”** przy zdjęciu; włączenie: **Ustawienia → Integracje i agenci AI → Agenci AI → Dostawca AI** | `/produkty/<id>#zdjecia`, `/ustawienia/agenci-ai#dostawca-ai` | przycisk: `produkty.dodawanie`; włączenie: `ustawienia` |

Właściciel ma uprawnienie z roli. Biuru i magazynowi nadaje się je jako dodatkowe w **Ustawienia → Zespół i dostęp → Użytkownicy i uprawnienia**
(albo `npm run uzytkownik -- dodaj ... --uprawnienia produkty.dodawanie`). Bez uprawnienia przycisk „Dodaj produkt”
jest niewidoczny, adres daje 404, a karta produktu jest tylko do podglądu. W menu nie ma osobnych pozycji.

## Dodaj produkt

Ekran to jeden formularz, w kolejności jak karta produktu:

1. **Produkt**: rodzaj (**Towar ze stanem**, **Bez stanu (e-book, usługa)**, **Zestaw z innych produktów**), nazwa
   (z niej faktura i karta zbierania), SKU (unikalne w firmie), EAN (opcjonalnie, sprawdzana cyfra kontrolna).
2. **Ceny i podatek**: cena sprzedaży brutto, stawka VAT (23, 8, 5, 0, zw., np.), cena netto liczona sama, cena zakupu
   netto (opcjonalnie, do marży).
3. **Magazyn** (towar ze stanem): jednostka (sztuki albo kilogramy), stan początkowy.
4. **Skład zestawu** (zestaw): składniki z listy towarów ze stanem, ilość (sztuki, a przy towarze na wagę gramy)
   i opcjonalnie udział w cenie zestawu w procentach (wszystkie albo żaden, razem 100%; puste = podział
   proporcjonalnie do cen składników).
5. **Półka, wysyłka, opis i zdjęcia**: lokalizacja na półce, próg niskiego stanu, waga (g) i wymiary (cm), opis
   z przyciskiem **„Podpowiedz opis (AI)”**, zdjęcia (JPG, PNG, WEBP do 15 MB, najwyżej 16; pierwsze = główne).

Przycisk **„Utwórz produkt”** zapisuje produkt, stan startowy (ruch „stan startowy, produkt dodany w panelu”), skład,
zdjęcia i wpis w historii, potem otwiera kartę produktu. Ostrzeżenia (np. brak stawki VAT, ten sam EAN co inny
produkt) pokazuje baner na karcie. Zły plik zdjęcia (np. SVG albo dokument zamiast obrazu) zatrzymuje zapis, zanim
cokolwiek powstanie.

### Pobierz dane (opcjonalnie)

Nad formularzem jest pasek **„Pobierz dane”** z polem „SKU albo EAN”. Przyciski widać tylko wtedy, gdy firma ma daną
integrację, i tylko wypełniają pola; resztę wpisujesz sam. Błąd integracji nie blokuje formularza.

| Przycisk | Kiedy widoczny | Co robi |
| --- | --- | --- |
| **Pobierz z wFirmy** | firma prowadzi magazyn w wFirmie | dotychczasowa ścieżka: SKU → „Sprawdzam w wFirmie…” → dane z wFirmy (niżej) |
| **Pobierz z oferty sklepu** | firma ma pobrane oferty z co najmniej jednego sklepu | szuka oferty o tym SKU albo EAN w ostatnim pobraniu ofert; nazwa, SKU, EAN, cena, VAT (gdy sklep go podaje: WooCommerce ze stawki klasy podatkowej produktu), stan i zdjęcia (WooCommerce, Allegro, główne zdjęcie z PrestaShop) |
| **Pobierz z BaseLinkera** | firma ma kopię produktów BaseLinkera (import, przeprowadzka) | nazwa, SKU, EAN, cena, VAT, stan z magazynu BL |

Kilka dopasowań = lista do wyboru. Oferta albo produkt BL już powiązane z produktem prowadzą do jego karty. Zdjęcia
z oferty sklepu Kompletor pobiera w tle po zapisie (tylko adresy https, do 6 zdjęć). Produkty, które już są w katalogu (import
z wFirmy albo BaseLinkera) i nie mają żadnego zdjęcia, dostają zdjęcia z powiązanej oferty przy każdym „Pobierz oferty”
(dla wszystkich kont naraz może je pobrać administrator serwera). Jedno pobranie zleca najwyżej 200
produktów, reszta przy następnym. Pobieranie zdjęć (z ofert, z feedu i packshoty AI) ustępuje w kolejce fakturom, WZ,
etykietom i mailom: Kompletor bierze zdjęcie dopiero wtedy, gdy nic pilnego nie czeka, więc seria zdjęć
z wolnego sklepu nie opóźnia dokumentów.
Gdy ktoś wgra zdjęcie ręcznie, zanim Kompletor dojdzie do produktu, zdjęcia z oferty nie dochodzą. Produkt założony z oferty jest od
razu z nią powiązany (stan oferty schodzi z tego produktu), także gdy w formularzu poprawisz SKU: karta pokaże wtedy
uwagę, że SKU różni się od SKU w ofercie. Oferta już powiązana z innym produktem nie założy drugiego, tylko da link
do tamtego.

### Ścieżka wFirmy

Firma, która prowadzi stany w wFirmie, zakłada towar ze stanem najpierw w magazynie wFirmy, a w Kompletorze wpisuje
SKU i klika **„Pobierz z wFirmy”**:

1. Gdy towar jest w kopii towarów wFirmy (z ostatniego importu katalogu albo z wcześniejszego sprawdzenia), ekran od
   razu pokazuje dane z wFirmy. Gdy go nie ma, ekran zleca sprawdzenie i pokazuje „Sprawdzam w wFirmie…”; odświeża się
   sam co kilka sekund. Sprawdzenie idzie w tle (tylko odczyt z wFirmy), przycisk nie czeka na wFirmę.
2. Popraw ewentualnie nazwę w panelu i EAN, opcjonalnie uzupełnij półkę, wagę, wymiary, opis i zdjęcia, potem
   **„Dodaj produkt ze stanem”**.

Rodzaj produktu wynika z typu w wFirmie, nigdy z nazwy: **towar** albo **komplet** → produkt ze stanem (stan startowy
z wFirmy, dalej lustro magazynu wFirmy); **usługa** → produkt bez stanu. W firmie z wFirmą przycisk „Towar ze stanem”
w formularzu ręcznym jest wyłączony: towar bez kopii w wFirmie nie miałby stanu ani rozchodu w wFirmie. Bez stanu
i zestaw zakładasz ręcznie jak każda firma.

Komunikaty ścieżki wFirmy:

- **Produkt o tym SKU już jest**: link do karty; nic nie powstaje drugi raz (także przy dwóch kliknięciach naraz).
- **Kilka towarów o tym kodzie**: popraw kody w wFirmie, żeby SKU było jednoznaczne.
- **SKU jest w wFirmie towarem ze stanem** (przy dodawaniu bez stanu): dodaj go jako towar z magazynu.
- **wFirma chwilowo odmawia, spróbuj za kilka minut**: limit wFirmy; do końca blokady (zwykle 5 minut) ekran nie
  zleca kolejnego sprawdzenia. Ta sama pauza wstrzymuje lustro stanów wFirmy i odwrotnie.
- **Sprawdzenie w wFirmie nie ruszyło**: po minucie czekania ekran przestaje się odświeżać; spróbuj później.
- Towar w innym magazynie wFirmy niż magazyn firmy liczy się jak brak (tak samo robi import katalogu).

Kolejny import katalogu znajduje produkt po towarze wFirmy i nie dubluje produktu, stanu ani ruchu startowego.

## Karta produktu

Zakładki u góry: **Produkt**, **Zdjęcia**, **Stan i magazyn** (zestaw: **Skład zestawu**), **Powiązania**, **Historia zmian**.
Pod nazwą produktu widać jego źródło danych: „dodany w panelu”, „z oferty sklepu”, „z BaseLinkera”, „z wFirmy”.

**Dane produktu** to formularz z przyciskiem **„Zapisz zmiany”**: SKU, nazwa, EAN, cena brutto, VAT, cena zakupu,
lokalizacja na półce, próg niskiego stanu, waga, wymiary, opis.

**Cenę zakupu** (pole i jej zmiany w „Historii”) widzi tylko osoba z uprawnieniem „Dodawanie i edycja produktów” albo
„Raporty sprzedaży i marża”. Pozostali (np. rola Magazyn) nie dostają jej wcale: pola nie ma na karcie, a wpis
historii pokazuje samą „zmianę” bez kwoty. Zapis karty przez taką osobę ceny zakupu nie rusza.

- Produkt **z wFirmy**: cena, VAT, cena zakupu i nazwa na fakturze są tylko do odczytu z dopiskiem „z wFirmy,
  zmieniasz w wFirmie” (odświeża je import). Nazwę w panelu, EAN, półkę, wagę, wymiary i opis zmieniasz tutaj.
- Pozostałe produkty: wszystko edytowalne; nazwa na fakturze idzie za nazwą produktu.
- **SKU** poprawisz przy produkcie dodanym w panelu, z oferty sklepu albo z pliku CSV (literówka nie wymaga zakładania
  produktu od nowa). SKU zajęte przez inny produkt, także inną wielkością liter: „SKU zajęte” z linkiem do tamtego
  produktu. Zmiana trafia do historii. Przy produkcie z wFirmy albo z BaseLinkera SKU jest tylko do odczytu (zmieniasz
  je w tamtym programie). Oferty sklepów już powiązane z produktem zostają powiązane po zmianie SKU.
- Produkt założony z oferty sklepu bez stawki VAT: uzupełnij VAT tutaj, wtedy szkic faktury przestaje pokazywać
  „Produkt bez stawki VAT”.
- Jednostki (sztuki / kilogramy) i rodzaju produktu karta nie zmienia: przeliczyłoby to stan i rezerwacje.

Każdy zapis ze zmianą trafia do **Historii zmian danych** (pole: przed → po, kto, kiedy). Stan magazynowy zmienia
się osobno: „Korekta stanu” w sekcji Stan (firma bez wFirmy) albo w wFirmie.

### Zdjęcia

- **Wgraj**: kilka plików naraz (JPG, PNG, WEBP do 15 MB, do 16 zdjęć na produkt). System sprawdza typ po zawartości
  pliku, nie po nazwie, i odrzuca SVG, HTML, archiwa i dokumenty. Zdjęcie zapisuje się od nowa (do 1600 px, bez
  metadanych aparatu, np. położenia GPS).
- **Główne**, **←**, **→**: kolejność; pierwsze zdjęcie jest główne i widać je na liście produktów, karcie zamówienia,
  w kolejce pakowania, na stanowisku pakowania i na wydrukowanej karcie zbierania.
- **Usuń**: zdjęcie znika z produktu, a jego pliki zostają w archiwum (system niczego nie kasuje). Archiwum dalej
  zajmuje miejsce firmy, więc usunięcie zdjęcia nie zwalnia miejsca w pakiecie hostingu.

Zdjęcia leżą w magazynie plików instalacji: na własnym serwerze domyślnie w bazie danych (kopia bazy obejmuje też
zdjęcia), w hostingu zwykle w zasobniku plików (S3). Zdjęcia pobrane z ofert sklepu widać od razu w panelu.
W hostingu pakiet może mieć limit miejsca na pliki i liczby produktów. Wgranie zdjęcia ponad limit kończy się
komunikatem „Brak miejsca na pliki firmy: zajęte … z … w pakiecie” z podziałem na zdjęcia w użyciu i archiwum usuniętych
zdjęć: zmień pakiet na większy albo napisz do operatora instalacji. Dodanie produktu ponad limit (ręcznie, z pliku CSV
albo importem katalogu) kończy się komunikatem „Katalog ma już … produktów, tyle obejmuje pakiet”; w imporcie nowe
pozycje ponad limit trafiają do raportu importu, a produkty już w katalogu aktualizują się normalnie. Produkty
zakładane przez zamówienia ze sklepów dochodzą także ponad limit, żeby zamówienie z nowym produktem nie utknęło. Na własnym serwerze limitów nie ma. Zdjęcia dodane we wcześniejszych wersjach (pliki na dysku serwera) system przenosi do bazy sam przy starcie;
pliki zostają na dysku (README, „Zdjęcia produktów w bazie”). Jeśli zamiast zdjęcia widzisz komunikat „Plik zdjęcia nie
jest jeszcze w bazie”, zgłoś to administratorowi albo wgraj to zdjęcie jeszcze raz.

### Packshot (AI)

Packshot to zdjęcie produktu na białym tle, które AI robi z Twojego zdjęcia (np. z telefonu). Przycisk
**„Packshot (AI)”** stoi przy każdym zdjęciu na karcie produktu → **Zdjęcia**, gdy właściciel firmy go włączył:
**Ustawienia → Integracje i agenci AI → Agenci AI → Dostawca AI** → klucz Kie.ai i pole **„Packshot AI włączony”**. Bez tego karta mówi,
gdzie go włączyć.

- Robi się w tle i trwa do kilku minut; potem odśwież stronę. Gotowy packshot dochodzi jako **nowe** zdjęcie
  z dopiskiem „packshot AI”; Twoje zdjęcie zostaje. Ustaw go jako główne przyciskiem **„Główne”**.
- Z jednego zdjęcia powstaje jeden packshot (drugie kliknięcie nic nie dubluje). Nieudany packshot zostawia wpis
  w **Historii zmian** produktu z powodem (np. zły klucz, brak kredytów na koncie Kie.ai).
- Do dostawcy idzie tylko to jedno zdjęcie produktu, bez danych klientów. Koszt u Kie.ai: ok. 4 kredytów za packshot.
- Packshot nie robi zdjęć lifestyle i nie wysyła zdjęć do sklepu.

### Import i eksport CSV

**Produkty → „Import i eksport CSV”.** **„Pobierz plik CSV”** zapisuje cały katalog (SKU, nazwa, EAN, cena brutto, VAT,
cena zakupu, waga, wymiary, próg niskiego stanu, lokalizacja, grupa wariantów, kategoria, stan, opis, a na końcu rodzaj, źródło
danych i czy aktywny). Plik otworzysz w Excelu (separator „;”, polskie znaki, przecinek w liczbach).

**Import** przyjmuje ten sam układ kolumn (pierwsza linia: nagłówki; kolejność dowolna, wielkość liter i polskie znaki
w nagłówkach bez znaczenia):

- wiersz z SKU, które jest w katalogu, zmienia pola z wypełnionych komórek (te same zasady co karta produktu: pola
  z wFirmy zostają z wFirmy); wiersz z nowym SKU zakłada produkt ze stanem (wymagana nazwa; „Stan” = stan początkowy),
- pusta komórka niczego nie zmienia ani nie kasuje; ten sam plik wgrany drugi raz nic nie zmienia,
- zły wiersz (np. zły EAN, SKU drugi raz w pliku) jest pominięty i opisany w raporcie pod formularzem z numerem linii;
  reszta się zapisuje,
- plik: CSV w UTF-8 do 5 MB, najwyżej 5 000 produktów na raz; inne pliki (Excel .xlsx, HTML) są odrzucane.
- kolumna **„Aktywny”** (w eksporcie ostatnia: „tak” albo „nie”) wyłącza albo włącza produkt, z tymi samymi zasadami co
  przycisk na karcie ([Wyłączanie i włączanie](#wylaczanie-i-wlaczanie-produktu)); pusta komórka nic nie zmienia, inna
  wartość niż „tak” / „nie” (albo 1 / 0) to błąd wiersza; produkt, którego nie wolno teraz wyłączyć, zapisuje resztę
  pól, a w raporcie dostaje uwagę z powodem,
- kolumna **„Kategoria”** to ścieżka w drzewie kategorii, poziomy oddzielone znakiem „>” (np. `Napoje > Soki`);
  wielkość liter bez znaczenia, pusta komórka nic nie zmienia, `(brak)` usuwa kategorię produktu. Brakujące kategorie
  import zakłada sam, gdy zaznaczone jest **„Twórz brakujące kategorie”** (domyślnie tak); bez tego wiersz z nieznaną
  kategorią jest pominięty i opisany w raporcie. Nowe kategorie powstają tylko dla wierszy, które się zapisały: wiersz
  pominięty z innego powodu (np. nowy produkt bez nazwy) nie zostawia w drzewie pustej kategorii. Nazwy „brak” i „(brak)”
  są zajęte (filtr i plik CSV oznaczają nimi produkty bez kategorii).

Firma prowadząca stany w wFirmie zakłada nowe towary ze stanem w wFirmie; import zmienia u niej tylko pola, które
nie przychodzą z wFirmy.

### Kategorie

**Produkty → „Kategorie”.** Drzewo kategorii firmy, do 5 poziomów (np. `Napoje > Soki > Jabłkowe`). Nazwy, układ
i przypisania to dane firmy: Kompletor nie narzuca żadnej kategorii. Produkt ma **jedną** kategorię (albo żadnej);
filtr **„Kategoria”** nad listą produktów pokazuje kategorię razem z jej podkategoriami, a opcja „Bez kategorii” produkty
jeszcze nieprzypisane. Liczba przy kategorii to produkty całej gałęzi; kliknięcie otwiera przefiltrowaną listę.

Na ekranie (z uprawnieniem `produkty.dodawanie`):

- **„Dodaj kategorię”**: nazwa do 80 znaków bez znaku „>”, kategoria nadrzędna opcjonalna; na jednym poziomie nazwa nie może
  się powtórzyć,
- strzałki **↑ ↓** zmieniają kolejność kategorii na jednym poziomie,
- **„Zmień”** otwiera okno: nowa nazwa, przeniesienie pod inną kategorię (razem z podkategoriami; produkty zostają
  w swoich kategoriach) i usunięcie,
- usunąć można kategorię bez podkategorii; jej produkty przechodzą do kategorii nadrzędnej albo do wskazanej kategorii
  (albo zostają bez kategorii, gdy to wybierzesz) w jednym kroku, z wpisem w historii każdego produktu. Na karcie
  produktu widać wtedy źródło „przeniesiona przy usunięciu kategorii”.

Kategorię jednego produktu zmienia karta produktu (sekcja **„Kategoria”**, przy niej źródło: ręcznie, z pliku CSV),
wielu naraz pasek nad listą (**„Przypisz kategorię”**, do 1 000 produktów), a cały katalog kolumna „Kategoria” w pliku
CSV. Każda zmiana trafia do historii produktu.

### Wyłączanie i włączanie produktu

**Karta produktu → przycisk „Wyłącz produkt”** (prawy górny róg, po potwierdzeniu w oknie). Wyłączony produkt ma przycisk
**„Włącz produkt”**, który cofa zmianę. Masowo: **Produkty** → zaznacz produkty → **„Wyłącz / włącz (N)”** na pasku
nad listą → wybór i **„Zapisz”** (najwyżej 1 000 naraz; wyłączone znajdziesz w zakładce **„Wyłączone”**). Trzecia droga:
kolumna „Aktywny” w imporcie CSV. Każda zmiana trafia do historii produktu. Zmienia osoba z uprawnieniem
`produkty.dodawanie`.

Wyłączony produkt znika z domyślnej listy, z kafli kompletności, z raportu dziennego i alertów niskiego stanu; nie da się
go dodać do zamówienia ręcznie, wybrać jako zamiennika ani powiązać z ofertą. **Nic nie jest kasowane**: stan
magazynowy, historia, zdjęcia, kategoria i stare zamówienia zostają. Import ofert, BaseLinker i odczyt stanów z wFirmy
nie włączają produktu z powrotem.

Produktu **nie da się wyłączyć**, gdy:

- ma aktywną ofertę w kanale (stan dalej szedłby do sklepu, a zamówienia trafiałyby na wyłączony produkt): najpierw
  odłącz ofertę na karcie produktu (**Powiązania** → „Odłącz”) albo wyłącz ją w sklepie,
- ma rezerwację w toku albo jest w otwartym zamówieniu (nie wysłanym, nie odebranym, nie anulowanym): poczekaj na
  spakowanie albo anuluj zamówienie,
- jest składnikiem aktywnego zestawu: wyłącz zestaw (także razem ze składnikiem, w jednym zaznaczeniu) albo zmień skład.

Przycisk na karcie jest wtedy nieaktywny, a podpowiedź mówi dlaczego. Masowo produkty z przeszkodą zostają włączone,
a komunikat wymienia je z powodem; pozostałe się wyłączają. Stan na magazynie nie blokuje wyłączenia (okno
potwierdzenia o nim przypomina).

### Warianty

Warianty (rozmiary, kolory) to osobne produkty z tą samą **grupą wariantów**: wpisz ten sam tekst (np. „KUBEK-2026”)
w polu **„Grupa wariantów”** na karcie każdego z nich albo w kolumnie „Grupa wariantów” w pliku CSV. Karta produktu
pokazuje wtedy sekcję **„Warianty”** z linkami do pozostałych. Każdy wariant ma własne SKU, stan i oferty. Produkty
z BaseLinkera mają grupę z BaseLinkera (pole tylko do odczytu).

Na liście **Produkty** wariant z grupy ma pod nazwą znaczek **„wariant · N w grupie”**. Kliknięcie znaczka pokazuje na
liście tylko produkty tej grupy (adres `/produkty?grupa=…`); link **„Pokaż wszystkie produkty”** nad wyszukiwarką wraca
do pełnej listy. Zakładki i wyszukiwanie działają też w obrębie grupy.

### Waga i wymiary a przesyłka

Waga (g) i wymiary (cm) z karty produktu podpowiadają paczkę: waga przesyłki to suma wag sztuk z zamówienia (towar na
wagę liczy się gramaturą), a gabaryt na stanowisku pakowania wynika z wymiarów, gdy mają je wszystkie zebrane produkty
(najmniejsza skrytka A/B/C albo Orlen S/M/L, w której z zapasem 1 cm na karton mieści się każda sztuka, towar zajmuje
najwyżej 80% miejsca, a kilka sztuk da się ułożyć w stos najcieńszym bokiem albo zajmuje najwyżej połowę skrytki).
Sztuka większa niż największa skrytka przewoźnika nie dostaje podpowiedzi: stanowisko i podgląd przesyłki pokazują
ostrzeżenie (sprawdź wymiary na karcie albo wyślij kurierem).
Gdy choć jeden produkt nie ma wagi, przesyłka bierze domyślną wagę firmy z ostrzeżeniem; gdy brakuje wymiarów, gabaryt
podpowiada liczba rzeczy w paczce. To tylko podpowiedź: gabaryt wybiera pakujący.

Waga deklarowana to sam towar: karton i wypełnienie się nie doliczają, więc przy paczkach blisko limitu wagi
przewoźnika zostaw zapas. Zestaw liczy się wagami składników; waga wpisana na karcie samego zestawu jest pomijana.

### Podpowiedź opisu (AI)

Przycisk **„Podpowiedz opis (AI)”** (formularz „Dodaj produkt” i karta produktu) prosi dostawcę AI firmy o opis
z nazwy, SKU, EAN i dotychczasowego opisu. Propozycja wpada do pola opisu, zapisujesz ją sam. Do AI nie idą dane
klientów. Bez dostawcy AI przycisk jest wyłączony z dopiskiem, gdzie go ustawić: **Ustawienia → Integracje i agenci AI → Agenci AI → Dostawca AI**
(klucz API Anthropic i model); przy instalacji na własnym serwerze wystarczy też zmienna `AI_API_KEY`
([Konfiguracja](konfiguracja.md)). Zużycie zapisuje się jako funkcja „opis-produktu”.

### Zestawy

Zestaw rezerwuje składniki: na liście i karcie widać, ile zestawów da się teraz zrobić z dostępnego stanu
składników. Skład zmienisz przyciskiem **„Zmień skład”**. Nie da się go zmienić, gdy:

- zestaw przyszedł z BaseLinkera (skład zmieniasz w BaseLinkerze),
- zestaw jest w otwartym zamówieniu (rezerwacje liczone są ze starego składu; zmień po wysłaniu albo anulowaniu).

Składnikiem może być tylko towar ze stanem (bez zestawów w zestawie i bez e-booków).

## Powiązania

Powiązanie mówi Kompletorowi, który produkt sprzedaje dana oferta sklepu albo platformy: z niego idzie rezerwacja
przy zamówieniu i na nią wychodzi stan. To odpowiednik „Powiąż z produktami ze sklepu” z BaseLinkera, tylko od strony
produktu i z podglądem skutku. **Powiązanie to stan Kompletora: w sklepie ani w wFirmie nic się nie zmienia.**

Większość powiązań powstaje sama: przy „Pobierz oferty” po SKU (oferta o SKU produktu), przy imporcie z BaseLinkera
albo z karty zamówienia („Powiąż z produktem” przy pozycji bez produktu). Karta produktu → **„Powiązania”** pokazuje
wszystkie oferty produktu: konto, numer i nazwę oferty, stan powiązania (Powiązana, Propozycja do zatwierdzenia,
Wyłączona przez import, Odłączona), przelicznik (ile sztuk produktu sprzedaje jedna sztuka oferty, np. paczka 3 szt.),
ostatnio wysłany stan i źródło (po SKU, z BaseLinkera, ręcznie, reguła firmy). Zmiany wymagają uprawnienia
`produkty.dodawanie` („Dodawanie i edycja produktów”, ma je rola Biuro), tego samego co edycja karty; bez niego karta
pokazuje listę i zdanie, czyje to uprawnienie. „Pobierz oferty” i masowe łączenie na koncie kanału zostają przy
`ustawienia`: gdy listy ofert jeszcze nie ma, karta mówi, kto ją pobiera.

- **Powiąż z ofertą**: wpisz SKU, nazwę, EAN albo numer oferty (domyślnie SKU produktu), opcjonalnie wybierz konto,
  „Szukaj”. Szukamy w zapisanej liście ofert z ostatniego „Pobierz oferty” każdego konta (bez łączenia ze sklepem).
  Przy ofercie widać, z czym jest dziś powiązana. Ustaw przelicznik i **„Powiąż”**: powiązanie zapisuje się jako
  ręczne (import i kolejne pobrania go nie zmienią), a zamówienia czekające na tę ofertę („Do wyjaśnienia”) od razu
  dostają produkt i rezerwację. Oferta, która sprzedaje już inny produkt, ma przycisk wyłączony z wyjaśnieniem: przepnij
  ją z karty tamtego produktu. Nie ma listy ofert? Na koncie kanału kliknij „Pobierz oferty” (tylko odczyt ze sklepu).
  Inny przelicznik przy ofercie już powiązanej z tym produktem przelicza zamówienia przed zbieraniem (ilość z kanału ×
  nowy przelicznik, rezerwacja dobrana albo zwolniona). Odmowa z wyjaśnieniem, gdy jakieś otwarte zamówienie z tą ofertą
  jest już zbierane, spakowane, zmieniane z karty, bez wysyłki, ma dosłane sztuki albo pozycję (sprzed zapisu ilości
  z kanału), której ilość nie dzieli się przez obecny przelicznik: jego faktura liczy sztuki oferty z obecnego
  przelicznika. Wtedy zostaw przelicznik albo poczekaj, aż te zamówienia zostaną wysłane.
- **Odłącz** (z pytaniem): oferta przestaje sprzedawać ten produkt i wraca na listę „Do przypisania” konta. Zamówienia
  już przyjęte zostają z produktem i rezerwacją; kolejne z tej oferty przyjdą bez produktu („Do wyjaśnienia”). Kompletor
  przestaje wysyłać stan na tę ofertę, więc w sklepie zostaje ostatnio wysłany stan: jeśli oferta nie ma sprzedawać,
  wyłącz ją w sklepie. Odłączenia nie cofa ani import, ani „Pobierz oferty” (po pobraniu oferta dalej jest na liście
  „Do przypisania” z notatką „odłączona w panelu”); wróci tylko przez „Powiąż ponownie”.
- **Przepnij na inny produkt**: przycisk przy powiązanej ofercie otwiera wyszukiwarkę produktu (SKU, nazwa albo EAN,
  „Szukaj”). Lista pokazuje włączone produkty z nazwą, SKU, jednostką i dostępnym stanem; przy wybranym ustaw przelicznik
  (domyślnie ten z oferty, a dla produktu w innej jednostce 1 szt. albo 1000 g) i **„Przepnij na ten”**. Pytanie przed
  zapisem podaje nazwę i SKU produktu docelowego, przelicznik i liczbę zamówień, których to dotyczy. Oferta zaczyna
  sprzedawać tamten produkt. Zamówienia przed zbieraniem z tą ofertą przechodzą na nowy produkt: rezerwacja starego jest
  zwalniana, nowego zakładana (czego nie ma na stanie, trafia do „brakuje”), ilość = ilość z kanału × przelicznik. Bez
  zmian zostają zamówienia już zbierane, spakowane albo w wysyłce, zmieniane ręcznie z karty zamówienia, bez wysyłki,
  z fakturą i pozycje z dosłanymi sztukami; komunikat po przepięciu mówi, ile ich jest. Inny przelicznik niż obecny:
  ta sama odmowa co przy „Powiąż z ofertą”, gdy któreś z tych zamówień jest otwarte. W historii zamówienia zostaje wpis.
  Zamówienie przyjęte w trakcie przepinania dostaje nowy produkt w drugim przebiegu; co i tak zostanie przy starym
  produkcie, trafia do alertu „przepięcie oferty: reszta” z numerami zamówień. Przerwane przepinanie (restart) zostawia
  otwarty alert „przepięcie oferty w toku”.
- **Propozycja do zatwierdzenia** (firma z BaseLinkerem, oferta znaleziona po SKU): „Zatwierdź” albo „Odłącz”
  (odrzucenie). Zbiorczo: niżej, „Łączenie ofert z produktami”.
- **Towar w wFirmie** (tylko firma z wFirmą): produkt zwykle łączy się z towarem sam, gdy SKU = kod towaru. Gdy kod
  jest inny, wyszukaj towar (kod, nazwa, EAN) w kopii towarów z importu katalogu i **„Powiąż z towarem”**. Od tej chwili
  ceny, VAT i nazwa na fakturze są z tego towaru, a stan produktu weźmie najbliższy odczyt stanów z niego (może się
  zmienić, a z nim to, co dostępne na kanałach). SKU w Kompletorze zostaje. Odmowa, gdy towar ma już inny produkt,
  jest w innej jednostce (sztuki / kilogramy), gdy to usługa dla produktu ze stanem albo gdy produkt jest zestawem.

Każda zmiana trafia do **Historii zmian danych** produktu (oba produkty przy przepięciu) i do historii oferty.

### Łączenie ofert z produktami (masowo)

**Ustawienia → Sprzedaż i kanały → Kanały sprzedaży** → konto → sekcja **„Łączenie ofert z produktami”** (pod „Do przypisania”).
**„Podgląd: po SKU”** albo **„Podgląd: po EAN”** dzieli oferty konta bez powiązania (z ostatniego „Pobierz oferty”)
na: **połączy** (dokładnie jeden aktywny produkt o tym SKU albo EAN), **kolidują** (oferta ma zapisany inny produkt:
odłączona, wyłączona albo propozycja), **do decyzji** (kilka produktów pasuje, SKU różni się tylko wielkością liter
albo ta sama wartość jest na kilku ofertach bez powiązania) i **bez pasującego produktu** (lista z powodem przy każdej
ofercie: brak SKU i EAN w ofercie, jest SKU, ale nie ma produktu o tym SKU, albo jest EAN, ale nie ma produktu o tym EAN;
te przypiszesz ręcznie w „Do przypisania”). SKU różniące się od produktu tylko zerami na początku (oferta „1505”,
produkt „01505”) jest w „Do decyzji” z proponowanym produktem: automat go nie łączy.
W **„Do decyzji”** przy każdej ofercie są produkty, które do niej pasują (po EAN, SKU, SKU innej wielkości liter
albo bez zer na początku; najwyżej 5, przy większej liczbie ekran podaje, ile jeszcze), z nazwą, SKU i odnośnikiem
do karty. Przy właściwym klikasz **„Powiąż”** (pole obok to przelicznik: 1, a dla towaru na wagę 1000 g): to ta sama
akcja co „Powiąż z ofertą” na karcie produktu, po niej oferta znika z listy, a toast potwierdza. Kilka ofert konta
z tym samym EAN albo SKU to zwykle kilka aukcji tego samego towaru: powiąż każdą z tym samym produktem (po
powiązaniu pierwszej druga przy kolejnym podglądzie trafia do „Połączy”). Kilka produktów z tym samym EAN albo SKU:
wybierz właściwy, a na pozostałych popraw EAN albo SKU na karcie produktu. „Powiąż” widzi osoba, która ma też
uprawnienie do dodawania i edycji produktów; bez niego ekran pokazuje pasujące produkty bez przycisku. Kolizje
(oferta z zapisanym innym produktem) rozstrzygasz dalej na karcie produktu.
Oferta, której pasujący produkt czeka już w „Propozycjach do zatwierdzenia”, nie powtarza się w „Połączy”: podgląd
podaje tylko, ile ich czeka. Na koncie Allegro EAN oferty pochodzi z jej szczegółów w Allegro (opis:
[Allegro](integracje/allegro.md), „Skąd Kompletor bierze SKU i EAN oferty Allegro”). Podgląd niczego nie zapisuje.
Zaznacz oferty z „Połączy” i **„Połącz zaznaczone”**: łączy tylko te, które w chwili kliknięcia dalej są na liście
(co zmieniło się od podglądu, pomija i liczy), każdą osobno, z przeliczeniem zamówień czekających. Przelicznik 1
(towar na wagę: 1000 g); inny ustawisz potem na karcie produktu. **Propozycje do zatwierdzenia** to powiązania już
zapisane przy pobraniu ofert albo imporcie z BaseLinkera, wyłączone do czasu potwierdzenia (stan na te oferty nie
wychodzi): zaznacz i **„Zatwierdź zaznaczone”**.

## Sortowanie listy

Kliknięcie nagłówka kolumny na liście **Produkty** sortuje całą listę (wszystkie strony, nie tylko bieżącą) rosnąco,
drugie kliknięcie tej samej kolumny malejąco. Strzałka przy nagłówku pokazuje kierunek (▲ rosnąco, ▼ malejąco).
Na telefonie nagłówków nie widać, więc te same kolumny stoją nad listą jako przyciski po słowie „Sortuj:”.

- Sortować można po kolumnach: Produkt (nazwa), Kategoria (gdy firma ma kategorie), Lokalizacja, Fizycznie,
  Zarezerwowane, Dostępne, Brakuje i Oferty. Bez wybranej kolumny lista idzie po nazwie od A do Z.
- „Dostępne” sortuje dokładnie tę liczbę, którą widać w kolumnie: fizycznie minus zarezerwowane, zsumowane ze
  wszystkich magazynów, a gdy rezerwacji jest więcej niż towaru, 0. Tak samo „Fizycznie” i „Zarezerwowane” (suma magazynów).
- Zestawy, produkty bez stanu (e-booki, usługi) i produkty bez wiersza stanu nie mają liczby w tych kolumnach, więc
  stoją na końcu listy w obu kierunkach. Puste „Kategoria” i „Lokalizacja” też idą na koniec.
- Liczby są w jednostce produktu (sztuki albo gramy), sortowanie ich nie przelicza: rosnąco 1 kg (1 000 g) stoi za 900 szt.
- Przy równych wartościach kolejność ustala nazwa, więc produkt nie przeskakuje między stronami.
- Sortowanie zostaje przy przechodzeniu między stronami, zmianie zakładki, kategorii i wyszukiwania; zmiana sortowania
  wraca na pierwszą stronę. Kafel kompletności zaczyna listę od nowa, tak jak wcześniej czyścił wyszukiwanie.
  Kolejność jest w adresie strony (`?sort=dostepne&kier=malejaco`), więc link do posortowanej listy można zapisać.

## Kolumna „Brakuje”

Kolumna **„Brakuje”** na liście **Produkty** mówi, ile sztuk produktu trzeba jeszcze dorobić albo dokupić, żeby
wysłać zamówienia, które na niego czekają. To ta sama liczba co **„Brakuje razem”** na liście **Braki towaru**
(zakładka „Brakuje”, widok po produkcie): suma braków w zamówieniach jeszcze nie wysłanych, nie odebranych i nie
anulowanych, z przedsprzedażą i bez niej.

- Liczba stoi tylko przy produktach, których brakuje; przy pozostałych komórka jest pusta, a na telefonie wiersz
  „Brakuje” w ogóle się nie pokazuje.
- Produkt z włączoną przedsprzedażą ma przy liczbie plakietkę **„Przedsprzedaż”**.
- Zestaw nie ma własnej liczby: brak zestawu to brak jego składnika, więc liczba stoi przy składniku.
- Kliknięcie liczby otwiera listę **Braki towaru** zawężoną do tego produktu (zamówienia, decyzje, „Towar uzupełniony”).
- Zakładka **„Brakuje”** nad listą pokazuje tylko produkty z brakiem, od największego. Kolejność zmienisz nagłówkiem
  kolumny jak przy innych kolumnach; produkty bez braku stoją przy sortowaniu po „Brakuje” na końcu.
- Braki „do zwrotu” (paczka już wyszła bez towaru) i braki zamówień zamkniętych się nie liczą: tych sztuk nie ma już
  komu wysłać. Lista ich pozycji jest na karcie produktu (sekcja „Rezerwacje i braki”) i na liście Braki towaru →
  „Do zwrotu”.
- Wyłączone produkty są tylko w zakładce „Wyłączone”, także gdy czegoś z nich brakuje.

## Kafle kompletności

Nad listą produktów stoi rząd kafli z brakami danych w aktywnych produktach. Każdy kafel to link: lista pokazuje wtedy tylko te produkty, a liczba na kaflu i liczba wierszy listy liczą się z tego samego zbioru. Drugie kliknięcie w zaznaczony kafel wraca do pełnej listy; wyszukiwanie zawęża dalej w obrębie kafla.

| Kafel | Kiedy produkt tu trafia | Adres |
|---|---|---|
| bez SKU albo EAN | puste SKU albo brak kodu EAN | `/produkty?filtr=bez_ean` |
| bez wagi i wymiarów | brak wagi albo któregoś z wymiarów (długość, szerokość, wysokość); towar i zestaw | `/produkty?filtr=bez_wagi` |
| bez powiązania z ofertą | żadna aktywna oferta sklepu nie jest z nim połączona | `/produkty?filtr=bez_oferty` |
| bez strefy magazynu | towar bez strefy ustawionej ręcznie i bez reguły strefy, która do niego pasuje; tylko gdy firma ma strefy (inaczej kafel prowadzi do Ustawienia → Magazyn i strefy → Strefy magazynu) | `/produkty?filtr=bez_strefy` |
| bez stanu (e-booki, usługi) | produkty bez stanu; informacja, nie brak (przycisk prowadzi do ekranu „Produkty bez stanu”) | `/produkty/bez-stanu` |
| kompletnych kart produktów | towar i zestawy bez żadnego z braków powyżej, z paskiem postępu | `/produkty` |

Produkty bez stanu i wyłączone nie wliczają się do „kompletnych”. Kafle tylko liczą; braki poprawiasz na karcie produktu.

## Zdjęcia z feedu produktowego

Sklep, który wysyła produkty do Google (Merchant Center), ma feed produktowy: plik XML z listą produktów i adresami ich
zdjęć (w WooCommerce np. z wtyczki Product Feed PRO). Kompletor czyta ten plik i daje zdjęcia produktom, które nie mają
jeszcze ani jednego. Nic nie zapisuje w sklepie.

1. **Produkty** → **„Zdjęcia z feedu”** → wpisz adres feedu (zaczyna się od `https://`, kończy zwykle na `.xml`).
   Przy adresie wybierz sklep, z którego jest feed (opcjonalnie). Możesz podać do 5 feedów, np. po jednym na sklep.
2. **„Zapisz adresy”**, potem **„Pobierz zdjęcia z feedu”**. Przebieg robi się w tle; odśwież stronę po chwili.
3. Dalej automat sam sprawdza feed raz na dobę w nocy (między 2:00 a 6:00) i daje zdjęcia nowym produktom bez zdjęcia.

Jak pozycja feedu trafia do produktu (reguły, które wskazują jeden produkt, muszą wskazać ten sam):

| Kolejność | Pole feedu | Produkt w Kompletorze |
| --- | --- | --- |
| 1 | `g:mpn` (kod producenta, we wtyczkach sklepów zwykle SKU) | SKU |
| 2 | `g:id` (tylko pozycja bez `g:mpn`) | SKU |
| 3 | `g:gtin` | EAN |
| 4 | `g:id` (także `g:item_group_id`/`g:id` wariantu) | oferta wybranego sklepu powiązana z produktem |

- Zdjęcie główne z `g:image_link`, kolejne z `g:additional_image_link` (razem najwyżej 6). Wariant ma własne pozycje
  w feedzie, więc dostaje zdjęcie swojego wariantu.
- Produkt, który ma już choć jedno zdjęcie, zostaje bez zmian (także gdy zdjęcie wgrano, zanim Kompletor do niego doszedł).
- Gdy reguły wskazują różne produkty (np. `g:mpn` pasuje do SKU jednego, a oferta sklepu jest powiązana z innym),
  kilka produktów pasuje do jednej pozycji (np. ten sam EAN) albo dwie pozycje z różnymi zdjęciami wskazują jeden
  produkt, pomijamy je jako **niejednoznaczne**. Pozycje bez dopasowania i niejednoznaczne są na liście
  **„Pobierz listę bez dopasowania (CSV)”**: po niej poprawisz SKU albo EAN w sklepie lub w Kompletorze.
- Jeden przebieg zleca najwyżej 200 produktów (reszta przy następnym), tak jak zdjęcia z ofert sklepu; zdjęcia
  dochodzą przez kilkanaście minut i zawsze przepuszczają w kolejce faktury, WZ, etykiety i maile.
- Feed z błędem (zły adres, serwer nie odpowiada, strona sklepu zamiast pliku XML, adres z przekierowaniem, plik ponad 20 MB) nie zatrzymuje pracy:
  ekran pokaże komunikat przy ostatnim przebiegu, a inne feedy firmy i tak się przeczytają.
- Firma bez feedu działa jak dotąd: zdjęcia dodaje się na karcie produktu albo przychodzą z ofert sklepu.
- Adres feedu: tylko `https`, bez adresów IP i sieci wewnętrznej; plik czytamy bez rozwijania encji XML (deklaracja
  DOCTYPE w pliku = odmowa). Każda zmiana adresów zostaje w historii zmian.

## Oferty na kanały

Z karty produktu, zakładka **„Publikacja”**, widzisz gotową ofertę na Allegro, w Empiku i w sklepie internetowym: tytuł, kategorię, parametry, opis, zdjęcia, cenę, stan i listę braków. Przycisk „Wystaw” działa tylko na koncie z włączonym wystawianiem ofert. Wiele produktów naraz sprawdzisz z listy: zaznacz je i kliknij **„Przygotuj oferty”**; raport pokaże, które są gotowe, a które mają braki. Nic nie wystawia się samo. Pełny opis: [Oferty](oferty.md).

## Produkty bez stanu

Lista SKU i kategorii sklepu (`<konto sklepu>:<id kategorii>`, np. `sklep1:117`), po jednej pozycji w wierszu. Oferta
z takim SKU albo z produktem sklepu z takiej kategorii łączy się przy imporcie z produktem bez stanu zamiast z magazynem.
Produkt bez stanu dodany ekranem „Dodaj produkt” trafia na tę listę sam.

- Lista zapisana tutaj obowiązuje zawsze, także pusta: konfiguracja startowa firmy (preset) jej już nie uzupełnia.
- SKU, które w katalogu jest produktem ze stanem albo zestawem, zostanie odrzucone z wyjaśnieniem: zmiana rodzaju
  produktu to osobna decyzja.
- Usunięcie SKU z listy nie kasuje produktu i nie zmienia jego rodzaju.
- Każda zmiana zostaje w historii zmian.

### Plik albo link dla klienta

Produkt bez stanu (e-book, pakiet cyfrowy) może mieć przypięty plik albo link. Gdy firma ma włączoną wysyłkę plików
(**Ustawienia → Komunikacja i poczta → Produkty cyfrowe**, adres `/ustawienia/produkty-cyfrowe`), klient opłaconego
zamówienia z takim produktem dostaje mail „Pliki do pobrania” z linkiem do strony pobierania ([Poczta](poczta.md),
„Pliki do pobrania”).

**Gdzie**: karta produktu bez stanu, sekcja **„Pliki dla klienta”** (zakładka o tej nazwie w pasku karty). Sekcję
zmienia osoba z uprawnieniem do dodawania i edycji produktów (to samo co przy zdjęciach).

- **Dodaj plik**: PDF, EPUB, MOBI (także AZW3) albo ZIP, do 40 MB, a do 100 MB, gdy instalacja trzyma pliki
  w zasobniku S3 (`MAGAZYN_PLIKOW=s3`, opis w [instalacji, sekcja „Magazyn plików”](instalacja.md#magazyn-plików)).
  Obowiązujący limit karta podaje przy przycisku. Rodzaj pliku Kompletor sprawdza po jego treści,
  nie po nazwie: plik udający PDF zostanie odrzucony. ZIP i EPUB nie są rozpakowywane, klient dostaje je w całości.
  Plik zajmuje miejsce w pakiecie firmy jak zdjęcia.
- **Dodaj link**: nazwa widoczna dla klienta i adres zaczynający się od `https://` (np. nagranie). Klient otwiera link
  ze strony pobierania; każde otwarcie liczy się jak jedno pobranie.
- **Usuń** (z potwierdzeniem): plik albo link przestaje trafiać do klientów, także w linkach już wysłanych. Kopia
  zostaje w archiwum i dalej liczy się do miejsca firmy.
- Lista pokazuje nazwę, rodzaj (plik albo link), rozmiar i datę dodania. Gdy wysyłka plików jest wyłączona, sekcja
  pokazuje to wprost z odnośnikiem do ustawień; pliki możesz dodać wcześniej.

Zasady linku:

- Linki idą do zamówień złożonych po włączeniu wysyłki plików i po dodaniu pliku do produktu. Zamówieniom
  wcześniejszym (obsłużonym przed włączeniem modułu albo sprzed dopięcia pliku) nic nie wychodzi samo. Podmiana
  pliku (nowy dodany, stary usunięty) nie odcina zamówień złożonych przed nią: link dostaje zamówienie, w chwili
  którego produkt miał plik, a klient pobiera aktualne pliki.
- Link działa przez ustaloną liczbę dni (domyślnie 30) i pozwala pobrać pliki ustaloną liczbę razy (domyślnie 5;
  każdy pobrany plik to jedno pobranie). Obie wartości ustawiasz w
  Ustawienia → Komunikacja i poczta → Produkty cyfrowe; zmiana nie przestawia linków już wysłanych.
- Duże pliki (ponad 5 MB) pobierają się najwyżej po trzy naraz na serwer. Kolejna osoba dostaje wtedy „spróbuj ponownie
  za chwilę” (kod 503), a to pobranie nie zużywa limitu. Nieudany odczyt pliku z magazynu też nie zużywa pobrania.
- Pobieranie nie obsługuje wznawiania (`Range`, odpowiedź mówi `Accept-Ranges: none`): przerwane pobranie trzeba
  zacząć od nowa i zużywa ono kolejne pobranie z limitu. Zapytanie samych nagłówków (`HEAD`) pobrania nie zużywa.
- Stan linku (wysłany, pobrany ile razy, do kiedy ważny, czeka na wysyłkę z powodem) i przyciski „Wyślij ponownie”
  oraz „Przedłuż” są na karcie zamówienia ([Karta zamówienia](karta-zamowienia.md), „Pliki dla klienta”).
- Zamówienie mieszane (książka i e-book): plik idzie od razu po wpłacie, paczka idzie swoim torem przez pakowanie.
- Produkt bez stanu bez pliku i bez linku zachowuje się jak dotąd: nic nie wychodzi.
- Anulowanie zamówienia gasi link, także już wysłany. Gdy opłacone zamówienie wróci po anulowaniu, dostaje nowy link
  i nowy mail; przy nieopłaconym biuro wysyła link przyciskiem „Wyślij ponownie” po wpłacie.
- Usunięcie pozycji z zamówienia albo odrzucenie jej w całości (np. przy akceptacji zamówienia) gasi jej link; mail
  dla niej nie wychodzi, a „Wyślij ponownie” i „Przedłuż” odmawiają.
- Czego nie ma: zwrotu i korekty pozycji cyfrowej (robisz je ręcznie). Przy programie do faktur, który wystawia
  fakturę po spakowaniu, faktura za zamówienie mieszane powstaje dopiero po spakowaniu paczki (sam plik idzie wcześniej).

Znak wodny na PDF-ach:

- **Co robi**: przy każdym pobraniu PDF-a z linku Kompletor dokłada na dole każdej strony drobną szarą stopkę
  z adresem e-mail kupującego i numerem zamówienia. Oznaczona jest kopia wysyłana klientowi, oryginał pliku zostaje
  bez zmian. Klient bez adresu e-mail dostaje stopkę z samym numerem zamówienia.
- **Gdzie się włącza**: Ustawienia → Komunikacja i poczta → Produkty cyfrowe, przełącznik „Oznaczaj pliki PDF danymi
  kupującego” w sekcji „Wysyłka plików”. Domyślnie wyłączony. Dotyczy pobrań z linków, także już wysłanych: gdy wyłączysz wysyłkę nowych
  plików, wcześniej wysłane linki dalej dają oznaczone PDF-y. Gdy znak jest włączony,
  sekcja „Pliki dla klienta” na karcie produktu mówi to jedną linią.
- **Czego dotyczy**: tylko plików PDF. EPUB, MOBI, ZIP i linki idą bez zmian.
- **Plik, którego nie da się oznaczyć** (zaszyfrowany albo chroniony hasłem, uszkodzony, bez stron, za duży: ponad
  30 MB albo bardzo złożony, czyli wiele stron lub grafik): klient i tak dostaje plik, tyle że oryginał bez stopki, a biuro dostaje
  alert „Plik do pobrania bez znaku wodnego” z nazwą pliku, produktem i powodem (jeden alert na plik). Plik ponad limit rozmiaru karta produktu
  oznacza od razu przy pozycji; złożoność pliku sprawdza dopiero pobranie. Alert zamykasz, wgrywając poprawiony plik
  (np. bez hasła albo mniejszy) i usuwając obecny (trafia do archiwum). Wyłączenie znaku wodnego też zamyka te
  powiadomienia; po ponownym włączeniu plik bez znaku znowu da alert.
- **Wiele pobrań naraz**: pliki są oznaczane po kolei, więc gdy kilku klientów pobiera w tej samej chwili, ktoś może
  chwilę poczekać albo zobaczyć prośbę o ponowienie. Pobranie się nie traci: ponowienie nie zużywa limitu.
- **Czego nie robi**: znak zniechęca do puszczania pliku dalej i pozwala wskazać, czyj egzemplarz wyciekł, ale nie
  blokuje kopiowania: kto się uprze, wytnie stopkę. Oznaczenie unieważnia podpis cyfrowy PDF-a, jeśli plik go ma.
- Pobranie dużego pliku trwa przez oznaczanie kilka sekund dłużej.
- Prywatność: adres e-mail kupującego jest tylko w pobranym pliku (nie trafia do logów ani do alertu biura).

## Przedsprzedaż

Przedsprzedaż pozwala sprzedawać towar, którego jeszcze nie ma na półce. Włączasz ją na karcie produktu, w edycji,
sekcja **„Magazyn”**. Działa tylko dla zwykłego towaru ze stanem (nie dla zestawu i nie dla usługi). Domyślnie jest
wyłączona: firma, która jej nie włączy, nie widzi żadnej zmiany.

Stan fizyczny produktu nigdy nie jest zawyżany. Pula przedsprzedaży jest liczona obok stanu.

### Dwa tryby

**Jednorazowa pula.** Podajesz, ile sztuk wolno sprzedać, zanim towar przyjedzie (liczba większa od zera, pole
wymagane). Ten tryb włączysz tylko wtedy, gdy stan fizyczny wynosi 0. Sklepy i kanały widzą: wolny stan plus pula
minus sztuki już zamówione, które czekają na towar.

Przykład: pula 100, stan 0, czeka 30 zamówionych sztuk. Kanały widzą 70.

- Gdy pula się wyczerpie, kanały widzą 0 i oferta zachowuje się jak przy zwykłym braku stanu.
- Gdy towar wejdzie na stan (dostawa, korekta stanu, odczyt z programu magazynowego), przedsprzedaż wyłącza się sama.
  Dzieje się tak także przy dostawie częściowej. W historii produktu zostaje wpis, a przychodzi powiadomienie
  „Przedsprzedaż zakończona”. Zamówienia, których dostawa nie pokryła, czekają dalej.

**Bez limitu.** Sprzedaż ciągła, a produkcja nadgania. Liczba oznacza, ile sztuk pokazywać w sklepach ponad stan.
Nie maleje o czekające zamówienia: kanały widzą wolny stan plus tę liczbę. Ten tryb włączysz także przy stanie
większym od zera. Nie wyłącza się po dostawie, wyłącza go człowiek. Każda dostawa idzie najpierw do najstarszych
czekających zamówień.
Sklep Woo, Allegro i Empik same zmniejszają stan przy zamówieniu (Woo dopiero przy wpłacie albo wstrzymaniu zamówienia).
Kompletor po przyjęciu zamówienia z takiego kanału i po każdej jego nowej wersji odczytanej z kanału wysyła ponownie
wolny stan plus tę liczbę, więc oferta nie znika ze sprzedaży, dopóki tryb jest włączony.

Który tryb wybrać:

- nakład z drukarni (np. książka przed premierą) albo jedna partia w produkcji: **jednorazowa pula**;
- towar, który stale się wyprzedaje, a produkcja nadgania (np. sezonowy produkt robiony na bieżąco): **bez limitu**.

### Data „wysyłka od”

Pole nieobowiązkowe, tylko informacyjne. Datę widać na karcie produktu, na karcie zamówienia przy pozycji i na
stanowisku pakowania.

### Co widać na karcie produktu

- plakietka „Przedsprzedaż” przy rodzaju produktu;
- kafelek „Pula przedsprzedaży: zostało X z Y” (tryb puli) albo „Sklepy widzą stan + Y” (tryb bez limitu).

### Zestawy

Składnik w przedsprzedaży wnosi do dostępności zestawu swój stan powiększony o pulę. Zestaw ma tyle, ile najmniej
dostępny składnik.

### Zamówienia z przedsprzedaży

- Zamówienie przyjmuje się normalnie. Pozycja ma brak oznaczony plakietką „Przedsprzedaż”.
- Takie zamówienie nie dostaje terminu „brakuje wszystkiego” i nie trafia samo do „Do wyjaśnienia”
  ([Rezerwacje](rezerwacje.md)).
- Domyślnie czeka całe zamówienie, także pozycje, które są na stanie (ich rezerwacja zostaje). Zamówienia nie ma w
  kolejce pakowania i nie da się go spakować ([Pakowanie](pakowanie.md)). Firma może zamiast tego wysyłać dostępną
  część od razu, a przedsprzedaż dosyłać osobną paczką ([Rezerwacje, „Zamówienie z przedsprzedażą”](rezerwacje.md#zamówienie-z-przedsprzedażą)).
- Gdy towar wejdzie na stan, zamówienia zwalniają się same, od najstarszego.
- Na liście zamówień jest widok „Czeka na towar” ([Lista zamówień](lista-zamowien.md)).

### Wyłączenie ręczne

Gdy wyłączasz przedsprzedaż, a zamówienia czekają na towar, zapis przejdzie z ostrzeżeniem, ile zamówień czeka. Te
zamówienia dalej czekają na towar.

### Powiadomienia

W grupie Magazyn ([Powiadomienia](powiadomienia.md)):

- „Przedsprzedaż: kończy się pula”: zostało 10% puli albo mniej, albo pula wynosi 0. Tylko w trybie puli.
- „Przedsprzedaż po terminie wysyłki”: data „wysyłka od” minęła, a przedsprzedaż dalej jest włączona. W trybie bez
  limitu tylko wtedy, gdy jakieś zamówienie czeka. Bez daty to powiadomienie nie przychodzi.
- „Przedsprzedaż zakończona”: towar wszedł na stan i przedsprzedaż wyłączyła się sama.

Czego jeszcze nie ma: osobnego maila do klienta o drugiej paczce z przedsprzedażą
([Co jeszcze nie działa](co-jeszcze-nie-dziala.md)).

## Ceny w kanałach

Przycisk **„Ceny w kanałach”** nad listą: jaka cena powinna być w każdej ofercie (z cennika detalicznego, hurtowego
albo ceny ręcznej), skąd jest i kiedy odświeżona, oraz gdzie kanał ma inną. Opis w [Cenach w kanałach](ceny.md).

## Czego te ekrany nie robią

- nie publikują produktu na kanałach same: ofertę wystawia tylko przycisk „Wystaw” na zakładce „Publikacja”, na koncie z włączonym wystawianiem ([Oferty](oferty.md)),
- nie zmieniają rodzaju ani jednostki istniejącego produktu,
- nie łączą wariantów w jedną ofertę w sklepie (warianty to grupa produktów w Kompletorze),
- niczego nie zapisują w wFirmie (towar ze stanem w firmie z wFirmą dodaje się w wFirmie ręcznie),
- nie usuwają produktu (produkt można tylko wyłączyć: przycisk „Wyłącz produkt” na karcie, lista albo kolumna „Aktywny” w CSV),
- nie wyłączają oferty w sklepie (oferta zostaje w sklepie; odłączenie oferty od produktu: karta produktu → **Powiązania**),
- nie pobierają kategorii ze sklepu ani nie zapisują ich w sklepie (kategorie ustawia się w Kompletorze: ekran „Kategorie”, karta, lista albo CSV),
- nie dają produktowi kilku kategorii naraz (jedna kategoria na produkt),
- nie zapamiętują sortowania listy na koncie: kolejność żyje w adresie strony, wejście z menu pokazuje listę po nazwie,
- nie zapisują niczego w feedzie ani w sklepie i nie wymieniają zdjęć produktom, które już je mają („Zdjęcia z feedu”;
  zdjęcie zmienia się na karcie produktu → **Zdjęcia**),
- nie robią zdjęć lifestyle (packshot tak, za wyłącznikiem, sekcja „Packshot (AI)”),
- nie zmieniają powiązań w sklepie, w BaseLinkerze ani w wFirmie: powiązanie oferty i towaru jest tylko w Kompletorze.

Stan zmienia się korektą na karcie produktu (firma bez wFirmy) albo w wFirmie; zestawy BaseLinkera zmienia się w BL.
