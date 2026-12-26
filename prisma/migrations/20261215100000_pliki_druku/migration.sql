-- Pliki do druku przy produkcie (lib/produkty/pliki-druku.ts):
--  * "PrintFileKind": słownik firmy „rodzaje plików do druku” (nazwa, kolejność, domyślna liczba sztuk, jawna rola
--    drukarki, wymiary informacyjnie); rodzaju nie kasujemy, tylko archiwizujemy ("archivedAt");
--  * "ProductPrintFile": plik PDF przypięty do produktu dowolnego rodzaju, bajty w magazynie plików firmy pod
--    `druk/<productId>/<id>`; jeden aktywny plik na (produkt, rodzaj), wgranie nowego archiwizuje poprzedni.
-- Tylko addytywnie: dwie nowe, puste tabele; żadna istniejąca kolumna ani wiersz się nie zmienia.
BEGIN;

-- CreateTable
CREATE TABLE "PrintFileKind" (
    "organizationId" TEXT NOT NULL DEFAULT current_setting('app.org_id'::text),
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "defaultCopies" INTEGER NOT NULL DEFAULT 1,
    "role" TEXT,
    "widthMm" DECIMAL(7,1),
    "heightMm" DECIMAL(7,1),
    "archivedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PrintFileKind_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ProductPrintFile" (
    "organizationId" TEXT NOT NULL DEFAULT current_setting('app.org_id'::text),
    "id" TEXT NOT NULL,
    "productId" TEXT NOT NULL,
    "kindId" TEXT NOT NULL,
    "fileKey" TEXT NOT NULL,
    "fileName" TEXT NOT NULL,
    "size" INTEGER NOT NULL,
    "pages" INTEGER,
    "pageWidthMm" DECIMAL(7,1),
    "pageHeightMm" DECIMAL(7,1),
    "active" BOOLEAN NOT NULL DEFAULT true,
    "actorId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "archivedAt" TIMESTAMP(3),

    CONSTRAINT "ProductPrintFile_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "PrintFileKind_organizationId_sortOrder_idx" ON "PrintFileKind"("organizationId", "sortOrder");

-- CreateIndex
CREATE UNIQUE INDEX "PrintFileKind_organizationId_id_key" ON "PrintFileKind"("organizationId", "id");

-- CreateIndex
CREATE INDEX "ProductPrintFile_organizationId_productId_active_idx" ON "ProductPrintFile"("organizationId", "productId", "active");

-- CreateIndex
CREATE INDEX "ProductPrintFile_organizationId_kindId_idx" ON "ProductPrintFile"("organizationId", "kindId");

-- AddForeignKey
ALTER TABLE "PrintFileKind" ADD CONSTRAINT "PrintFileKind_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProductPrintFile" ADD CONSTRAINT "ProductPrintFile_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProductPrintFile" ADD CONSTRAINT "ProductPrintFile_productId_fkey" FOREIGN KEY ("productId") REFERENCES "Product"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProductPrintFile" ADD CONSTRAINT "ProductPrintFile_organizationId_kindId_fkey" FOREIGN KEY ("organizationId", "kindId") REFERENCES "PrintFileKind"("organizationId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Nazwa rodzaju unikalna w firmie wśród aktywnych (bez względu na wielkość liter); zarchiwizowany rodzaj zwalnia nazwę.
CREATE UNIQUE INDEX "PrintFileKind_aktywna_nazwa" ON "PrintFileKind"("organizationId", lower("name")) WHERE "archivedAt" IS NULL;
-- Jeden aktywny plik na produkt i rodzaj (podmiana = archiwizacja poprzedniego w tej samej transakcji).
CREATE UNIQUE INDEX "ProductPrintFile_aktywny_plik" ON "ProductPrintFile"("organizationId", "productId", "kindId") WHERE "active";

-- Spójność: rozsądne długości, liczba sztuk 1–500, rola drukarki we wzorze ról stanowiska, wymiary dodatnie.
ALTER TABLE "PrintFileKind" ADD CONSTRAINT "PrintFileKind_name_len" CHECK (char_length("name") BETWEEN 1 AND 100);
ALTER TABLE "PrintFileKind" ADD CONSTRAINT "PrintFileKind_defaultCopies_check" CHECK ("defaultCopies" BETWEEN 1 AND 500);
ALTER TABLE "PrintFileKind" ADD CONSTRAINT "PrintFileKind_role_check" CHECK ("role" IS NULL OR "role" ~ '^(A4(_[0-9]{1,2})?|TERMICZNA_[0-9]{1,2}|ETYKIETY_[0-9]{1,2})$');
ALTER TABLE "PrintFileKind" ADD CONSTRAINT "PrintFileKind_wymiary_check" CHECK (("widthMm" IS NULL OR "widthMm" > 0) AND ("heightMm" IS NULL OR "heightMm" > 0));
ALTER TABLE "ProductPrintFile" ADD CONSTRAINT "ProductPrintFile_fileName_len" CHECK (char_length("fileName") BETWEEN 1 AND 200);
ALTER TABLE "ProductPrintFile" ADD CONSTRAINT "ProductPrintFile_size_check" CHECK ("size" >= 0);
ALTER TABLE "ProductPrintFile" ADD CONSTRAINT "ProductPrintFile_pages_check" CHECK ("pages" IS NULL OR "pages" >= 1);
ALTER TABLE "ProductPrintFile" ADD CONSTRAINT "ProductPrintFile_active_check" CHECK ("active" = ("archivedAt" IS NULL));

-- RLS jak pozostałe tabele firmy: klient firmy widzi i zapisuje tylko swoje wiersze.
ALTER TABLE "PrintFileKind" ENABLE ROW LEVEL SECURITY;
CREATE POLICY org_isolation ON "PrintFileKind" USING ("organizationId" = current_setting('app.org_id', true)) WITH CHECK ("organizationId" = current_setting('app.org_id', true));
GRANT SELECT, INSERT, UPDATE, DELETE ON "PrintFileKind" TO logistyka_app;
ALTER TABLE "ProductPrintFile" ENABLE ROW LEVEL SECURITY;
CREATE POLICY org_isolation ON "ProductPrintFile" USING ("organizationId" = current_setting('app.org_id', true)) WITH CHECK ("organizationId" = current_setting('app.org_id', true));
GRANT SELECT, INSERT, UPDATE, DELETE ON "ProductPrintFile" TO logistyka_app;

COMMIT;
