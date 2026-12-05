-- LOG-A-549: przedsprzedaż (sprzedaż bez stanu do limitu sztuk, pakowanie po dostawie). Produkt dostaje znacznik
-- "presale", limit puli "presaleLimit" (NULL = bez limitu w tej kolumnie; CHECK >= 0) i datę "wysyłka od"
-- "presaleShipFrom". Brak ("Shortage") dostaje "presale" ustawiane przy tworzeniu braku dla produktu, który w tej chwili
-- jest w przedsprzedaży (zwykłe braki sprzed włączenia nie zjadają puli). Polityka rezerwacji firmy dostaje tryb
-- "presaleSplitMode" (WAIT_ALL | SPLIT, tekst). Zmiana tylko addytywna: nowe kolumny (DEFAULT stałą, bez przepisywania
-- tabeli), jeden więz CHECK i jeden indeks częściowy; istniejące dane bez zmian.
--
-- Cofnięcie (ręcznie): DROP INDEX "Shortage_presale_otwarte_idx"; ALTER TABLE "Product" DROP CONSTRAINT
-- "Product_presaleLimit_check"; potem DROP COLUMN dla "Product"."presale", "Product"."presaleLimit",
-- "Product"."presaleShipFrom", "Shortage"."presale" i "ReservationPolicy"."presaleSplitMode".
BEGIN;

ALTER TABLE "Product" ADD COLUMN "presale" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "Product" ADD COLUMN "presaleLimit" INTEGER;
ALTER TABLE "Product" ADD COLUMN "presaleShipFrom" DATE;
ALTER TABLE "Product" ADD CONSTRAINT "Product_presaleLimit_check" CHECK ("presaleLimit" IS NULL OR "presaleLimit" >= 0);

ALTER TABLE "Shortage" ADD COLUMN "presale" BOOLEAN NOT NULL DEFAULT false;

ALTER TABLE "ReservationPolicy" ADD COLUMN "presaleSplitMode" TEXT NOT NULL DEFAULT 'WAIT_ALL';

-- Suma otwartych braków przedsprzedaży per produkt (pula na kanały, LOG-A-549 część B); poza schematem Prisma.
CREATE INDEX "Shortage_presale_otwarte_idx" ON "Shortage"("productId")
  WHERE "presale" AND "state" IN ('OPEN', 'SHIP_LATER');

COMMIT;
