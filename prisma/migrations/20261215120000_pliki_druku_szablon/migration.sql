-- Etykiety z szablonu z datą (lib/produkty/pliki-druku-szablon.ts):
--  * "PrintFileKind"."source": PLIK (gotowy PDF wgrywany ręcznie, dotychczasowe zachowanie) albo SZABLON (PDF
--    generowany hurtem z danych produktu z datą przydatności); ustawienia szablonu: stopka, podpis daty, numer partii;
--  * "Product"."labelText" / "labelNetWeight": skład / opis i masa netto na etykietę;
--  * "ProductPrintFile"."generated" / "labelDate" / "labelBatch": plik wygenerowany z szablonu i dane na nim wydrukowane.
-- Tylko addytywnie: nowy typ i nowe kolumny z wartościami domyślnymi; istniejące wiersze bez zmian treści, RLS bez zmian.
BEGIN;

-- CreateEnum
CREATE TYPE "PrintFileSource" AS ENUM ('PLIK', 'SZABLON');

-- AlterTable
ALTER TABLE "PrintFileKind" ADD COLUMN     "source" "PrintFileSource" NOT NULL DEFAULT 'PLIK',
ADD COLUMN     "templateDateLabel" TEXT,
ADD COLUMN     "templateFooter" TEXT,
ADD COLUMN     "templateShowBatch" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "Product" ADD COLUMN     "labelNetWeight" TEXT,
ADD COLUMN     "labelText" TEXT;

-- AlterTable
ALTER TABLE "ProductPrintFile" ADD COLUMN     "generated" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "labelBatch" TEXT,
ADD COLUMN     "labelDate" TEXT;

-- Spójność zgodna z walidacją w kodzie (lib/produkty/pliki-druku.ts, lib/produkty/karta.ts).
ALTER TABLE "PrintFileKind" ADD CONSTRAINT "PrintFileKind_templateFooter_len" CHECK ("templateFooter" IS NULL OR char_length("templateFooter") <= 500);
ALTER TABLE "PrintFileKind" ADD CONSTRAINT "PrintFileKind_templateDateLabel_len" CHECK ("templateDateLabel" IS NULL OR char_length("templateDateLabel") <= 60);
-- szablon wymaga wymiaru etykiety co najmniej 20 × 15 mm
ALTER TABLE "PrintFileKind" ADD CONSTRAINT "PrintFileKind_szablon_wymiar" CHECK ("source" <> 'SZABLON' OR ("widthMm" >= 20 AND "heightMm" >= 15));
ALTER TABLE "Product" ADD CONSTRAINT "Product_labelText_len" CHECK ("labelText" IS NULL OR char_length("labelText") <= 2000);
ALTER TABLE "Product" ADD CONSTRAINT "Product_labelNetWeight_len" CHECK ("labelNetWeight" IS NULL OR char_length("labelNetWeight") <= 40);
ALTER TABLE "ProductPrintFile" ADD CONSTRAINT "ProductPrintFile_labelDate_format" CHECK ("labelDate" IS NULL OR "labelDate" ~ '^[0-9]{2}\.[0-9]{2}\.[0-9]{4}$');
ALTER TABLE "ProductPrintFile" ADD CONSTRAINT "ProductPrintFile_labelBatch_len" CHECK ("labelBatch" IS NULL OR char_length("labelBatch") BETWEEN 1 AND 40);

COMMIT;
