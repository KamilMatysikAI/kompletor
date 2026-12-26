-- Etykiety z szablonu, poprawki po przeglądzie r1 (lib/produkty/pliki-druku-szablon.ts):
--  * "ProductPrintFile"."labelInputHash": skrót (sha256 hex) danych wejściowych etykiety bez daty i partii, zapisany przy
--    generowaniu; inny skrót dziś = plik nieaktualny (ostrzeżenie, nie blokada). NULL = nie wiadomo (pliki sprzed tej
--    zmiany i wgrane ręcznie), bez ostrzeżenia.
--  * CHECK "PrintFileKind_szablon_wymiar": dotąd przepuszczał SZABLON z wymiarem NULL (wynik NULL = spełniony).
--    Aplikacja nigdy takiego wiersza nie zapisała (zapiszRodzaje wymaga wymiaru), więc nowy CHECK nie trafi na dane.
-- Tylko addytywnie: nowa kolumna nullable bez wartości domyślnej (bez przepisywania tabeli), RLS bez zmian.
BEGIN;
SET LOCAL lock_timeout = '5s';

-- AlterTable
ALTER TABLE "ProductPrintFile" ADD COLUMN     "labelInputHash" TEXT;

ALTER TABLE "ProductPrintFile" ADD CONSTRAINT "ProductPrintFile_labelInputHash_format" CHECK ("labelInputHash" IS NULL OR "labelInputHash" ~ '^[0-9a-f]{64}$');
ALTER TABLE "PrintFileKind" DROP CONSTRAINT "PrintFileKind_szablon_wymiar";
ALTER TABLE "PrintFileKind" ADD CONSTRAINT "PrintFileKind_szablon_wymiar" CHECK ("source" <> 'SZABLON' OR ("widthMm" IS NOT NULL AND "heightMm" IS NOT NULL AND "widthMm" >= 20 AND "heightMm" >= 15));

COMMIT;
