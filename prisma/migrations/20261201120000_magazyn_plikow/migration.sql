-- Magazyn plików (lib/files/magazyn.ts, docs/instalacja.md „Magazyn plików”):
--  * "StoredFile": rejestr plików firmy (ścieżka w firmie, gdzie leżą bajty: baza albo zasobnik S3, rozmiar, typ)
--    i licznik zajętości firmy; bajty w kolumnie "data" tylko przy magazynie w bazie; "archivedAt" = plik usuniętego
--    zdjęcia w archiwum (zostaje i liczy się do miejsca firmy).
-- Tylko addytywnie: jedna nowa, pusta tabela; żadna istniejąca kolumna ani wiersz się nie zmienia (zdjęcia zapisane
-- wcześniej zostają w "ProductImageData" i są czytane jak dotąd).
BEGIN;

-- CreateTable
CREATE TABLE "StoredFile" (
    "organizationId" TEXT NOT NULL DEFAULT current_setting('app.org_id'::text),
    "key" TEXT NOT NULL,
    "backend" TEXT NOT NULL,
    "size" INTEGER NOT NULL,
    "mime" TEXT NOT NULL,
    "data" BYTEA,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "archivedAt" TIMESTAMP(3),

    CONSTRAINT "StoredFile_pkey" PRIMARY KEY ("organizationId","key")
);

-- AddForeignKey
ALTER TABLE "StoredFile" ADD CONSTRAINT "StoredFile_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Spójność rejestru: znany magazyn, bajty w bazie tylko przy magazynie „baza”, rozsądna ścieżka.
ALTER TABLE "StoredFile" ADD CONSTRAINT "StoredFile_backend_check" CHECK ("backend" IN ('baza', 's3'));
ALTER TABLE "StoredFile" ADD CONSTRAINT "StoredFile_data_check" CHECK (("backend" = 'baza') = ("data" IS NOT NULL));
ALTER TABLE "StoredFile" ADD CONSTRAINT "StoredFile_size_check" CHECK ("size" >= 0);
ALTER TABLE "StoredFile" ADD CONSTRAINT "StoredFile_key_len" CHECK (char_length("key") BETWEEN 1 AND 200);

-- RLS jak w 00000000000000_baza: klient firmy widzi i zapisuje tylko swoje wiersze.
ALTER TABLE "StoredFile" ENABLE ROW LEVEL SECURITY;
CREATE POLICY org_isolation ON "StoredFile" USING ("organizationId" = current_setting('app.org_id', true)) WITH CHECK ("organizationId" = current_setting('app.org_id', true));
GRANT SELECT, INSERT, UPDATE, DELETE ON "StoredFile" TO logistyka_app;

COMMIT;
