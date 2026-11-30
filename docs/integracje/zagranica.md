# Przesyłki za granicę

Który moduł wysyłki nadaje paczkę do odbiorcy spoza Polski (stan 30.11.2026). Kraj pochodzi z adresu dostawy zamówienia;
brak kraju = Polska. Gdy moduł z reguły przewoźnika nie nada paczki, blok „Przesyłka” na karcie zamówienia i na
stanowisku pakowania pokazuje powód z podpowiedzią przed „Utwórz przesyłkę”, a samo nadanie odmawia bez wywołania
przewoźnika ([Przesyłki](../przesylki.md), „Paczka za granicę”).

| Moduł | Pod adres w Unii | Punkt odbioru za granicą | Pobranie za granicą | Poza Unią |
|---|---|---|---|---|
| DPD Polska (bezpośrednio, zapis) | tak | nie | nie (DPD: osobna umowa) | nie (cło) |
| Wysyłam z Allegro | rozstrzyga Allegro | rozstrzyga Allegro | rozstrzyga Allegro | rozstrzyga Allegro |
| Base Courier | nie | nie | nie | nie |
| InPost ShipX, GLS, Orlen Paczka, Poczta Polska | nie | nie | nie | nie |

## Co sprawdza Kompletor przed nadaniem DPD

- Kraj: dwuliterowy kod ISO z adresu dostawy, państwo Unii Europejskiej.
- Kod pocztowy: litery i cyfry (spacje i myślniki znikają), od 4 do 10 znaków; format kraju sprawdza DPD (odmowa
  `INCORRECT_RECEIVER_POSTAL_CODE` z kodem błędu w komunikacie, bez przesyłki).
- Telefon: opcjonalny w API. Numer zagraniczny idzie jako cyfry z prefiksem kraju bez „+”. Pusty telefon przechodzi;
  numer podany bez „+” i prefiksu kraju to błąd do poprawy przed nadaniem (karta, stanowisko), bez żądania do DPD.
- Terytoria państw Unii poza jej obszarem celnym albo podatkowym (Wyspy Kanaryjskie, Ceuta, Melilla, francuskie
  departamenty i terytoria zamorskie, Wyspy Alandzkie, Livigno, Campione d'Italia, Helgoland, Büsingen, Góra Athos,
  Grenlandia, Wyspy Owcze): odmowa jak poza Unią, po prefiksie kodu pocztowego (`TERYTORIA_POZA_OBSZAREM_UE` w
  `lib/wysylka/kraj.ts`). Źródło: dyrektywa 2006/112/WE art. 6, kodeks celny Unii art. 4, zestawienie Komisji
  Europejskiej https://taxation-customs.ec.europa.eu/taxation/vat/vat-directive/how-does-vat-work/territorial-scope_en
- Ulica, miasto, nazwa odbiorcy: jak w kraju.

## Paczka nadana poza Kompletorem

Karta zamówienia → „Do wysyłki” → „Wysłane” z polem „Numer nadania”. Numer trafia do sklepu i do maila do klienta
(link do śledzenia tylko po przewoźniku wybranym pod numerem, „Przewoźnik paczki”; bez wyboru sam numer), zamówienie przechodzi do „Wysłane”, w historii zostaje wpis z numerem.
Etykiety w Kompletorze nie ma.

## Do sprawdzenia przy pierwszej prawdziwej paczce

- DPD: czy umowa firmy obejmuje eksport drogowy (DPD Classic); czy DPD przyjmuje telefon zagraniczny w postaci cyfr z
  prefiksem; czy etykieta i śledzenie (DPDInfoServices) działają dla paczki zagranicznej; cena w fakturze DPD.
- Base Courier: czy `courier_code: dpd` z `foreign: foreign`, `country_code` i `foreign_type: export` tworzy zamówienie
  (dziś Kompletor tego nie wysyła).

## Źródła

- DPDServices OpenAPI 5.31.0: `https://dpdservices.dpd.com.pl/api-docs` (sekcja „Services”, tabela usług krajowych i
  międzynarodowych, uwagi o COD międzynarodowym).
- Base Courier OpenAPI: `https://api.blpaczka.com/output.json` (`CourierSearchDto.foreign`, `country_code`, `foreign_type`,
  `ProductDto` dla dokumentów celnych).
