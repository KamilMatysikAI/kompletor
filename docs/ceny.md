# Ceny w kanałach: skąd cena i gdzie kanał ma inną

Ekran **Produkty → Ceny w kanałach** (adres `/produkty/ceny`) pokazuje, jaka cena powinna być w każdej ofercie
(sklep, Allegro, Empik), skąd Kompletor ją bierze i kiedy ostatnio ją odświeżył, a obok cenę, którą ma kanał.
Wiersze z różnicą są na czerwono. Ten sam widok pobierzesz jako plik Excela (XLSX).

**Kompletor na razie tylko pokazuje.** Nie wysyła cen do kanałów ani nie rusza promocji
w sklepie. Zmianę ceny w kanale robisz jak dotąd: w panelu kanału albo w sklepie.

## Gdzie to jest i kto widzi

Przycisk **„Ceny w kanałach”** nad listą produktów. Ekran i plik widzi każdy, kto widzi listę produktów. Ustawienia
(cenniki, źródło ceny konta, ceny ręczne) zmienia osoba z uprawnieniem do dodawania produktów
(domyślnie Właściciel i Biuro).

## Cenniki

Cennik to lista cen produktów. Firma może mieć kilka, np. **detaliczny** i **hurtowy**; każde konto kanału wskazuje
swój. Dzięki temu sklep hurtowy ma ceny niezależne od detalicznych.

Nowe cenniki zakładasz w Kompletorze. Cenę wpisujesz po SKU w sekcji „Ceny wpisane ręcznie”. Cena musi być większa od zera, a pusta kwota ją usuwa. [Fakturownia](integracje/fakturownia.md) może zasilać wskazany cennik w PLN po włączeniu synchronizacji cen.

Przyciskiem **„Zmień”** poprawisz nazwę, walutę albo usuniesz cennik. Przed usunięciem cennika używanego na koncie zmień źródło ceny tego konta. Dawne ceny z wFirmy pozostają w podglądzie, a źródło ceny na koncie możesz przełączyć na cennik Kompletora.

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

Każdy cennik ma walutę: cennik może mieć walutę inną niż PLN (np. EUR). Kompletor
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
| brak ceny w cenniku | produkt nie ma ceny w cenniku konta |
| cena nieaktualna | historyczna cena z wFirmy nie została potwierdzona przed wycofaniem odczytów |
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
