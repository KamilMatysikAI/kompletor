-- Etykiety z szablonu zgodne z prawdziwymi etykietami (lib/produkty/pliki-druku-szablon.ts, lib/wydruki/etykieta-szablon.ts):
--  * "PrintFileKind"."templateDateFormat": data na etykiecie jako dd.mm.rrrr (DZIEN) albo mm.rrrr (MIESIAC);
--  * "Product"."labelTitle" / "labelBrewing": własny tytuł etykiety (puste = nazwa produktu) i sposób przygotowania;
--  * "ProductPrintFile"."labelDate": CHECK przyjmuje oba formaty daty.
-- Tylko addytywnie: nowy typ i nowe kolumny (domyślnie DZIEN = dotychczasowe zachowanie); CHECK daty poszerzony,
-- istniejące wiersze (dd.mm.rrrr) dalej go spełniają; RLS bez zmian.
BEGIN;

-- CreateEnum
CREATE TYPE "PrintLabelDateFormat" AS ENUM ('DZIEN', 'MIESIAC');

-- AlterTable
ALTER TABLE "PrintFileKind" ADD COLUMN     "templateDateFormat" "PrintLabelDateFormat" NOT NULL DEFAULT 'DZIEN';

-- AlterTable
ALTER TABLE "Product" ADD COLUMN     "labelBrewing" TEXT,
ADD COLUMN     "labelTitle" TEXT;

-- Spójność zgodna z walidacją w kodzie (lib/produkty/karta.ts, lib/produkty/pliki-druku.ts).
ALTER TABLE "Product" ADD CONSTRAINT "Product_labelTitle_len" CHECK ("labelTitle" IS NULL OR char_length("labelTitle") <= 120);
ALTER TABLE "Product" ADD CONSTRAINT "Product_labelBrewing_len" CHECK ("labelBrewing" IS NULL OR char_length("labelBrewing") <= 600);
ALTER TABLE "ProductPrintFile" DROP CONSTRAINT "ProductPrintFile_labelDate_format";
ALTER TABLE "ProductPrintFile" ADD CONSTRAINT "ProductPrintFile_labelDate_format" CHECK ("labelDate" IS NULL OR "labelDate" ~ '^([0-9]{2}\.)?[0-9]{2}\.[0-9]{4}$');

COMMIT;
