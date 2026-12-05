-- Treść cyfrowa produktów bez stanu (lib/cyfrowe/):
--  * "DigitalAsset": plik (w magazynie plików firmy, ścieżka `cyfrowe/<productId>/<id>`) albo link https przypięty
--    do produktu DIGITAL; „usuń” w panelu = "active" false + "archivedAt" (nic nie jest kasowane);
--  * "DigitalDelivery": dostarczenie jednej pozycji zamówienia — skrót tokenu linku do pobrania (SHA-256, sam token
--    tylko zaszyfrowany do wysyłki maila), termin, limit i licznik pobrań, wysłano, unieważniono. Unikalna pozycja
--    zamówienia = ponowne przygotowanie niczego nie dubluje.
-- Tylko addytywnie: jeden nowy typ i dwie nowe, puste tabele; żadna istniejąca kolumna ani wiersz się nie zmienia
-- (pozycja DIGITAL bez pliku działa jak dotąd).
BEGIN;

-- CreateEnum
CREATE TYPE "DigitalAssetKind" AS ENUM ('PLIK', 'LINK');

-- CreateTable
CREATE TABLE "DigitalAsset" (
    "organizationId" TEXT NOT NULL DEFAULT current_setting('app.org_id'::text),
    "id" TEXT NOT NULL,
    "productId" TEXT NOT NULL,
    "kind" "DigitalAssetKind" NOT NULL,
    "fileKey" TEXT,
    "fileName" TEXT NOT NULL,
    "mime" TEXT,
    "size" INTEGER,
    "url" TEXT,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "actorId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "archivedAt" TIMESTAMP(3),

    CONSTRAINT "DigitalAsset_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "DigitalDelivery" (
    "organizationId" TEXT NOT NULL DEFAULT current_setting('app.org_id'::text),
    "id" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "orderLineId" TEXT NOT NULL,
    "productId" TEXT NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "sealedToken" BYTEA,
    "sealedIv" BYTEA,
    "sealedTag" BYTEA,
    "keyVersion" INTEGER,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "maxDownloads" INTEGER NOT NULL,
    "downloads" INTEGER NOT NULL DEFAULT 0,
    "lastDownloadAt" TIMESTAMP(3),
    "sentAt" TIMESTAMP(3),
    "revokedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "DigitalDelivery_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "DigitalAsset_organizationId_productId_active_idx" ON "DigitalAsset"("organizationId", "productId", "active");

-- CreateIndex
CREATE UNIQUE INDEX "DigitalDelivery_orderLineId_key" ON "DigitalDelivery"("orderLineId");

-- CreateIndex
CREATE UNIQUE INDEX "DigitalDelivery_tokenHash_key" ON "DigitalDelivery"("tokenHash");

-- CreateIndex
CREATE INDEX "DigitalDelivery_organizationId_orderId_idx" ON "DigitalDelivery"("organizationId", "orderId");

-- CreateIndex
CREATE INDEX "DigitalDelivery_organizationId_sentAt_idx" ON "DigitalDelivery"("organizationId", "sentAt");

-- AddForeignKey
ALTER TABLE "DigitalAsset" ADD CONSTRAINT "DigitalAsset_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DigitalAsset" ADD CONSTRAINT "DigitalAsset_productId_fkey" FOREIGN KEY ("productId") REFERENCES "Product"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DigitalDelivery" ADD CONSTRAINT "DigitalDelivery_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DigitalDelivery" ADD CONSTRAINT "DigitalDelivery_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "Order"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DigitalDelivery" ADD CONSTRAINT "DigitalDelivery_orderLineId_fkey" FOREIGN KEY ("orderLineId") REFERENCES "OrderLine"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DigitalDelivery" ADD CONSTRAINT "DigitalDelivery_productId_fkey" FOREIGN KEY ("productId") REFERENCES "Product"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- Spójność: plik ma ścieżkę w magazynie, link ma adres https; rozsądne długości; licznik w granicach limitu.
ALTER TABLE "DigitalAsset" ADD CONSTRAINT "DigitalAsset_kind_check" CHECK (("kind" = 'PLIK' AND "fileKey" IS NOT NULL AND "url" IS NULL) OR ("kind" = 'LINK' AND "url" IS NOT NULL AND "fileKey" IS NULL));
ALTER TABLE "DigitalAsset" ADD CONSTRAINT "DigitalAsset_fileName_len" CHECK (char_length("fileName") BETWEEN 1 AND 200);
ALTER TABLE "DigitalAsset" ADD CONSTRAINT "DigitalAsset_url_check" CHECK ("url" IS NULL OR (char_length("url") <= 2000 AND "url" LIKE 'https://%'));
ALTER TABLE "DigitalAsset" ADD CONSTRAINT "DigitalAsset_size_check" CHECK ("size" IS NULL OR "size" >= 0);
ALTER TABLE "DigitalDelivery" ADD CONSTRAINT "DigitalDelivery_downloads_check" CHECK ("downloads" >= 0 AND "maxDownloads" >= 1 AND "downloads" <= "maxDownloads");

-- RLS jak w 00000000000000_baza: klient firmy widzi i zapisuje tylko swoje wiersze. Odnalezienie dostarczenia
-- po skrócie tokenu (osoba bez sesji, firma nieznana) robi wyłącznie klient systemowy w lib/cyfrowe/pobranie.ts.
ALTER TABLE "DigitalAsset" ENABLE ROW LEVEL SECURITY;
CREATE POLICY org_isolation ON "DigitalAsset" USING ("organizationId" = current_setting('app.org_id', true)) WITH CHECK ("organizationId" = current_setting('app.org_id', true));
GRANT SELECT, INSERT, UPDATE, DELETE ON "DigitalAsset" TO logistyka_app;
ALTER TABLE "DigitalDelivery" ENABLE ROW LEVEL SECURITY;
CREATE POLICY org_isolation ON "DigitalDelivery" USING ("organizationId" = current_setting('app.org_id', true)) WITH CHECK ("organizationId" = current_setting('app.org_id', true));
GRANT SELECT, INSERT, UPDATE, DELETE ON "DigitalDelivery" TO logistyka_app;

COMMIT;
