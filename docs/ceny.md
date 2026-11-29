# Ceny w kanałach: skąd cena i gdzie kanał ma inną

Ekran **Produkty → Ceny w kanałach** (adres `/produkty/ceny`) pokazuje, jaka cena powinna być w każdej ofercie
(sklep, Allegro, Empik), skąd Kompletor ją bierze i kiedy ostatnio ją odświeżył, a obok cenę, którą ma kanał.
Wiersze z różnicą są na czerwono. Ten sam widok pobierzesz jako plik Excela (XLSX).

**Kompletor na razie tylko pokazuje.** Nie wysyła cen do kanałów, nie zmienia cen w wFirmie i nie rusza promocji
w sklepie. Zmianę ceny w kanale robisz jak dotąd: w panelu kanału albo w sklepie.

## Gdzie to jest i kto widzi

Przycisk **„Ceny w kanałach”** nad listą produktów. Ekran i plik widzi każdy, kto widzi listę produktów. Ustawienia
(cenniki, źródło ceny konta, ceny ręczne, „Odśwież z wFirmy”) zmienia osoba z uprawnieniem do dodawania produktów
(domyślnie Właściciel i Biuro).

## Cenniki

Cennik to lista cen produktów. Firma może mieć kilka, np. **detaliczny** i **hurtowy**; każde konto kanału wskazuje
swój. Dzięki temu sklep hurtowy ma ceny niezależne od detalicznych.

Cennik bierze ceny z jednego źródła:

- **z wFirmy**: z grupy cen towaru w wFirmie (np. „detaliczna”, „hurtowa”; nazwa jak w wFirmie, wielkość liter bez
  znaczenia). Cenę zmieniasz w wFirmie. Grupa, w której towar ma cenę 0, liczy się jak brak ceny. Pod formularzem
  nowego cennika widać nazwy grup cen, które przyszły w ostatnim odczycie z wFirmy.
- **wpisane w Kompletorze**: cenę wpisujesz na tym ekranie (sekcja „Ceny wpisane ręcznie”, po SKU). Cena musi być
  większa od zera; pusta kwota usuwa cenę.

Cennik poprawisz albo usuniesz przyciskiem **„Zmień”** przy cenniku: nazwę, grupę cen w wFirmie (np. po literówce) albo
walutę cennika wpisanego w Kompletorze. Po zmianie grupy cen dotychczasowe ceny są nieaktualne do kolejnego odczytu
z wFirmy. Cennika, który wskazuje konto kanału, nie da się usunąć: najpierw zmień źródło ceny tego konta.

### Kiedy zmiana z wFirmy dojdzie do Kompletora

Ceny z wFirmy przychodzą przy pełnym odczycie stanów z wFirmy: co noc oraz po kliknięciu **„Odśwież z wFirmy”**
(albo „Synchronizuj stany” na liście produktów). Po kliknięciu nowe ceny są w Kompletorze po kilku minutach.
Odczyt cen nie wysyła do wFirmy żadnego dodatkowego zapytania: ceny są w tej samej odpowiedzi co stany.

Przy każdym cenniku z wFirmy widać datę ostatniego pełnego odczytu, a przy każdej ofercie: kiedy cena została
odświeżona. Towar, który w danej grupie cen nie ma już ceny albo nie wrócił w ostatnim odczycie, ma status
**„cena nieaktualna”**: Kompletor nie liczy z niej ceny oczekiwanej, dopóki wFirma znów jej nie poda.

Gdy ceny z odczytu nie zapiszą się w Kompletorze (np. błąd bazy), stany i tak się zapisują, firma dostaje
powiadomienie „wFirma: ceny do cenników nie zapisały się”, a cenniki z wFirmy nie dostają nowej daty odczytu. Pierwszy
odczyt bez błędów zamyka powiadomienie.

### Kiedy cennik z wFirmy nie działa

Cennik z wFirmy odświeża się **tylko** przy pełnym odczycie stanów z wFirmy, czyli w firmie, w której stany prowadzi
lustro wFirmy (**Ustawienia → Dokumenty i faktury → Dokumenty sprzedaży**, „Kto prowadzi stan magazynu”: „Lustro magazynu wFirmy”). Firma, w której stany prowadzi Kompletor, nie może
założyć cennika z wFirmy: Kompletor odmówi i wyjaśni dlaczego, bo takie ceny nigdy by się nie odczytały. Taka firma
zakłada cennik „wpisane w Kompletorze”.

Odczyt obejmuje tylko towary z magazynu wFirmy, który lustro czyta. Produkt bez stanu (np. e-book, usługa) albo towar
z innego magazynu wFirmy nie wraca w odczycie, więc w cenniku z wFirmy nie dostanie ceny (status „brak ceny
w cenniku”). Dla takich produktów ustaw cenę ręczną oferty albo osobny cennik wpisany w Kompletorze.

## Skąd cena w kanale (każde konto osobno)

- **nie ruszaj (własne ceny kanału)**: domyślnie. Kanał ma własne ceny, Kompletor ich nie porównuje; wiersz ma status
  „kanał ma własne ceny”.
- **cennik X**: cena oferty to cena produktu z cennika X.
- **cennik X + narzut**: np. Allegro +10% względem cennika detalicznego (narzut może być ujemny, wtedy to rabat).
  Wynik zaokrąglony do grosza.

Oferta, która sprzedaje kilka sztuk w paczce, dostaje cenę jednej sztuki × liczba sztuk; produkt na wagę: cena za
kilogram × waga w ofercie.

**Cena ręczna oferty** wygrywa z cennikiem konta: np. jedna oferta Allegro w innej cenie niż reszta. Ustawisz ją dla
każdej oferty: wpisz numer oferty (albo znajdź ją szukaniem nad tabelą i kliknij „cena ręczna” w wierszu).

## Waluta

Każdy cennik ma walutę: cennik z wFirmy jest w PLN, cennik wpisany w Kompletorze może mieć inną (np. EUR). Kompletor
nie przelicza kursów. Gdy kanał podaje cenę w innej walucie niż cennik konta (np. sklep w EUR), wiersz ma status
**„inna waluta”** zamiast różnicy, a ustawienie takiego cennika na koncie w innej walucie zostaje odrzucone. Waluta
oferty pochodzi z „Pobierz oferty” (sklep WooCommerce: waluta sklepu z jego ustawień, Allegro i Empik: waluta oferty).

## Cena w kanale i promocje

Cenę z kanału Kompletor zna z **„Pobierz oferty”** (Ustawienia → Sprzedaż i kanały → Kanały sprzedaży → konto).
Przy cenie widać datę tego odczytu.

Porównujemy zawsze **cenę regularną** kanału: w sklepie WooCommerce cenę zwykłą (nie promocyjną), w Empiku cenę sprzed
rabatu. Jeśli w kanale trwa promocja, wiersz ma pomarańczowe oznaczenie „promocja” z ceną promocyjną i datą końca.
Promocja nigdy nie jest różnicą do poprawienia: Kompletor promocji nie przechowuje i nie zmienia (ceny promocyjne
i kupony zostają w sklepie). Allegro podaje cenę oferty bez informacji o rabatach, więc przy Allegro oznaczenia
promocji nie ma. Rabat Empiku, którego Kompletor nie umie odczytać, daje „kanał nie podał ceny” zamiast różnicy.

## Statusy wiersza

| Status | Co znaczy |
|---|---|
| zgodna | cena regularna w kanale = cena wg Kompletora |
| różnica | kanał ma inną cenę; kolumna „Różnica” = cena w kanale − cena wg Kompletora (zł i %) |
| brak ceny w cenniku | produkt nie ma ceny w cenniku konta (np. nie ma jej w tej grupie cen w wFirmie albo cena to 0) |
| cena nieaktualna | cennik z wFirmy nie potwierdził tej ceny w ostatnim pełnym odczycie (towar stracił cenę w grupie, zniknął z odczytu albo odczyt miał błąd) |
| inna waluta | kanał podaje cenę w innej walucie niż cennik konta; kwot nie porównujemy |
| kanał nie podał ceny | ostatni odczyt ofert nie miał ceny (np. sklep z cenami netto bez stawki VAT) albo ofert jeszcze nie pobrano |
| kanał ma własne ceny | konto ustawione na „nie ruszaj” |

## Szukanie i plik Excela

Nad tabelą ofert: konto, status, szukanie po nazwie produktu, SKU albo numerze oferty; tabela ma strony po 100 ofert.
**„Pobierz XLSX”** zapisuje wszystkie wiersze z bieżącym filtrem. Kolumny: konto, oferta, SKU, produkt, cena w kanale
i data odczytu, cena wg Kompletora, różnica w zł i %, skąd cena, kiedy odświeżona i zmieniona, status, promocja
w kanale.

## Czego jeszcze nie ma

- Wysyłki cen do kanałów (Kompletor tylko pokazuje różnice).
- Odczytu cen z wFirmy dla firmy, w której stany prowadzi Kompletor, i dla produktów spoza magazynu lustra.
- Przeliczania walut.
- Importu cennika z pliku i historii zmian ceny na karcie produktu (zmiany ustawień są w dzienniku zmian).
