-- Etykiety kolorowe z szablonu (lib/wydruki/etykieta-kolorowa.ts, lib/produkty/pliki-druku.ts, lib/produkty/pliki-druku-obrazy.ts):
--  * "PrintFileKind"."templateLook": wygląd PROSTY (dotychczasowy, domyślny) albo KOLOROWY;
--  * ustawienia wyglądu kolorowego: napis nad tytułem, kolor akcentu, kolor tła, wolne miejsce z prawej (mm),
--    kolory kroków (do 4), logo i tło jako klucz pliku w magazynie firmy + sha256 jego bajtów;
--  * "Product"."labelDotColor" / "labelShortName": kolor kropki przy pozycji i krótka nazwa w składzie zestawu.
-- Tylko addytywnie: nowy typ i nowe kolumny (nullable albo z wartością domyślną, bez przepisywania tabeli); istniejące
-- wiersze bez zmian (wszystkie nowe pola puste albo PROSTY, więc CHECK-i są spełnione); RLS bez zmian.
BEGIN;
SET LOCAL lock_timeout = '5s';

-- CreateEnum
CREATE TYPE "PrintTemplateLook" AS ENUM ('PROSTY', 'KOLOROWY');

-- AlterTable
ALTER TABLE "PrintFileKind" ADD COLUMN     "templateAccentColor" TEXT,
ADD COLUMN     "templateBackgroundColor" TEXT,
ADD COLUMN     "templateBackgroundHash" TEXT,
ADD COLUMN     "templateBackgroundKey" TEXT,
ADD COLUMN     "templateLogoHash" TEXT,
ADD COLUMN     "templateLogoKey" TEXT,
ADD COLUMN     "templateLook" "PrintTemplateLook" NOT NULL DEFAULT 'PROSTY',
ADD COLUMN     "templateOverline" TEXT,
ADD COLUMN     "templateRightFreeMm" DECIMAL(7,1),
ADD COLUMN     "templateStepColors" TEXT[] DEFAULT ARRAY[]::TEXT[];

-- AlterTable
ALTER TABLE "Product" ADD COLUMN     "labelDotColor" TEXT,
ADD COLUMN     "labelShortName" TEXT;

-- Spójność zgodna z walidacją w kodzie (lib/produkty/pliki-druku.ts, lib/produkty/pliki-druku-obrazy.ts, lib/produkty/karta.ts).
ALTER TABLE "PrintFileKind" ADD CONSTRAINT "PrintFileKind_templateOverline_len" CHECK ("templateOverline" IS NULL OR char_length("templateOverline") <= 60);
ALTER TABLE "PrintFileKind" ADD CONSTRAINT "PrintFileKind_templateAccentColor_format" CHECK ("templateAccentColor" IS NULL OR "templateAccentColor" ~ '^#[0-9A-F]{6}$');
ALTER TABLE "PrintFileKind" ADD CONSTRAINT "PrintFileKind_templateBackgroundColor_format" CHECK ("templateBackgroundColor" IS NULL OR "templateBackgroundColor" ~ '^#[0-9A-F]{6}$');
ALTER TABLE "PrintFileKind" ADD CONSTRAINT "PrintFileKind_templateRightFreeMm_zakres" CHECK ("templateRightFreeMm" IS NULL OR ("templateRightFreeMm" >= 0 AND "templateRightFreeMm" <= 200));
-- do 4 kolorów #RRGGBB, bez NULL w tablicy (NULL całej kolumny = brak kolorów, jak pusta tablica)
ALTER TABLE "PrintFileKind" ADD CONSTRAINT "PrintFileKind_templateStepColors_format" CHECK ("templateStepColors" IS NULL OR (cardinality("templateStepColors") <= 4 AND array_position("templateStepColors", NULL) IS NULL AND array_to_string("templateStepColors", ',') ~ '^(#[0-9A-F]{6}(,#[0-9A-F]{6}){0,3})?$'));
-- klucz pliku i skrót ustawione razem albo oba puste; skrót = sha256 hex
ALTER TABLE "PrintFileKind" ADD CONSTRAINT "PrintFileKind_templateLogo_para" CHECK (("templateLogoKey" IS NULL) = ("templateLogoHash" IS NULL));
ALTER TABLE "PrintFileKind" ADD CONSTRAINT "PrintFileKind_templateLogoHash_format" CHECK ("templateLogoHash" IS NULL OR "templateLogoHash" ~ '^[0-9a-f]{64}$');
ALTER TABLE "PrintFileKind" ADD CONSTRAINT "PrintFileKind_templateLogoKey_len" CHECK ("templateLogoKey" IS NULL OR char_length("templateLogoKey") BETWEEN 1 AND 200);
ALTER TABLE "PrintFileKind" ADD CONSTRAINT "PrintFileKind_templateBackground_para" CHECK (("templateBackgroundKey" IS NULL) = ("templateBackgroundHash" IS NULL));
ALTER TABLE "PrintFileKind" ADD CONSTRAINT "PrintFileKind_templateBackgroundHash_format" CHECK ("templateBackgroundHash" IS NULL OR "templateBackgroundHash" ~ '^[0-9a-f]{64}$');
ALTER TABLE "PrintFileKind" ADD CONSTRAINT "PrintFileKind_templateBackgroundKey_len" CHECK ("templateBackgroundKey" IS NULL OR char_length("templateBackgroundKey") BETWEEN 1 AND 200);
ALTER TABLE "Product" ADD CONSTRAINT "Product_labelDotColor_format" CHECK ("labelDotColor" IS NULL OR "labelDotColor" ~ '^#[0-9A-F]{6}$');
ALTER TABLE "Product" ADD CONSTRAINT "Product_labelShortName_len" CHECK ("labelShortName" IS NULL OR char_length("labelShortName") <= 60);

COMMIT;
