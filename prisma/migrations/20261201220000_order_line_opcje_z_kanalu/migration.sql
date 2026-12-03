-- wybory klienta przy pozycji z kanału (np. „Mielenie kawy” = „Zmielona do filiżanki”, „Pojemność” = „50g”).
-- Czysto addytywne: kolumna nullable bez wartości domyślnej, bez zmian danych i RLS (kolumna w istniejącej tabeli
-- z polityką firmy). Bez backfillu w migracji: otwarte zamówienia uzupełnia `scripts/uzupelnij-opcje-pozycji.ts`
-- albo „Odśwież z kanału” na karcie. Własna krótka transakcja (blokada wyłączna na `OrderLine` tylko na zmianę katalogu).

-- AlterTable
BEGIN;
ALTER TABLE "OrderLine" ADD COLUMN "channelOptions" JSONB;
COMMIT;
