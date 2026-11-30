-- Ceny w kanałach, etap bez zapisu do kanałów (docs/ceny.md):
--  * "PriceList" / "PriceListEntry": cenniki firmy (grupa cen wFirmy albo ceny wpisane w Kompletorze) i ceny produktów;
--  * "ChannelPriceRule": źródło ceny konta kanału (nie ruszaj / cennik) i reguła (bez zmiany / narzut);
--  * "ChannelOfferPrice": cena ręczna jednej oferty;
--  * "ChannelOfferRead"."promoPriceGross" / "promoUntil": cena promocyjna widziana w kanale, tylko do raportu;
--    "currency": waluta ceny oferty, gdy kanał ją podaje (raport nie porównuje kwot w różnych walutach);
--  * "WfirmaQueueState"."fullReadPriceErrorAt" / "wfirmaPriceGroups": błąd zapisu cen w bieżącym pełnym odczycie
--    i nazwy grup cen widziane w odczycie wFirmy (podpowiedź przy zakładaniu cennika).
-- Tylko addytywnie: nowe tabele i kolumny NULL, żadna istniejąca kolumna ani wiersz się nie zmienia.
BEGIN;

-- CreateEnum
CREATE TYPE "PriceListSource" AS ENUM ('WFIRMA', 'KOMPLETOR');

-- CreateEnum
CREATE TYPE "ChannelPriceMode" AS ENUM ('NIE_RUSZAJ', 'CENNIK');

-- CreateEnum
CREATE TYPE "ChannelPriceRuleKind" AS ENUM ('BEZ_ZMIANY', 'NARZUT');

-- AlterTable
ALTER TABLE "ChannelOfferRead" ADD COLUMN     "promoPriceGross" DECIMAL(12,2),
ADD COLUMN     "promoUntil" TIMESTAMP(3),
ADD COLUMN     "currency" TEXT;

-- AlterTable
ALTER TABLE "WfirmaQueueState" ADD COLUMN     "fullReadPriceErrorAt" TIMESTAMP(3),
ADD COLUMN     "wfirmaPriceGroups" TEXT[] DEFAULT ARRAY[]::TEXT[];

-- CreateTable
CREATE TABLE "PriceList" (
    "organizationId" TEXT NOT NULL DEFAULT current_setting('app.org_id'::text),
    "id" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "source" "PriceListSource" NOT NULL,
    "wfirmaPriceName" TEXT,
    "currency" TEXT NOT NULL DEFAULT 'PLN',
    "lastReadAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PriceList_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PriceListEntry" (
    "organizationId" TEXT NOT NULL DEFAULT current_setting('app.org_id'::text),
    "priceListId" TEXT NOT NULL,
    "productId" TEXT NOT NULL,
    "priceGross" DECIMAL(12,2) NOT NULL,
    "priceNet" DECIMAL(12,2),
    "source" TEXT NOT NULL,
    "readAt" TIMESTAMP(3) NOT NULL,
    "changedAt" TIMESTAMP(3) NOT NULL,
    "changedBy" TEXT,

    CONSTRAINT "PriceListEntry_pkey" PRIMARY KEY ("organizationId","priceListId","productId")
);

-- CreateTable
CREATE TABLE "ChannelPriceRule" (
    "organizationId" TEXT NOT NULL DEFAULT current_setting('app.org_id'::text),
    "channel" "Channel" NOT NULL,
    "channelAccountId" TEXT NOT NULL,
    "mode" "ChannelPriceMode" NOT NULL DEFAULT 'NIE_RUSZAJ',
    "priceListId" TEXT,
    "rule" "ChannelPriceRuleKind" NOT NULL DEFAULT 'BEZ_ZMIANY',
    "markupPct" DECIMAL(6,2),
    "updatedBy" TEXT,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ChannelPriceRule_pkey" PRIMARY KEY ("organizationId","channel","channelAccountId")
);

-- CreateTable
CREATE TABLE "ChannelOfferPrice" (
    "organizationId" TEXT NOT NULL DEFAULT current_setting('app.org_id'::text),
    "channelOfferId" TEXT NOT NULL,
    "priceGross" DECIMAL(12,2) NOT NULL,
    "setBy" TEXT,
    "setAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ChannelOfferPrice_pkey" PRIMARY KEY ("channelOfferId")
);

-- CreateIndex
CREATE UNIQUE INDEX "PriceList_organizationId_key_key" ON "PriceList"("organizationId", "key");

-- CreateIndex
CREATE UNIQUE INDEX "PriceList_organizationId_id_key" ON "PriceList"("organizationId", "id");

-- CreateIndex
CREATE INDEX "PriceListEntry_organizationId_productId_idx" ON "PriceListEntry"("organizationId", "productId");

-- AddForeignKey
ALTER TABLE "PriceList" ADD CONSTRAINT "PriceList_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PriceListEntry" ADD CONSTRAINT "PriceListEntry_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PriceListEntry" ADD CONSTRAINT "PriceListEntry_organizationId_priceListId_fkey" FOREIGN KEY ("organizationId", "priceListId") REFERENCES "PriceList"("organizationId", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PriceListEntry" ADD CONSTRAINT "PriceListEntry_productId_fkey" FOREIGN KEY ("productId") REFERENCES "Product"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ChannelPriceRule" ADD CONSTRAINT "ChannelPriceRule_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ChannelPriceRule" ADD CONSTRAINT "ChannelPriceRule_organizationId_priceListId_fkey" FOREIGN KEY ("organizationId", "priceListId") REFERENCES "PriceList"("organizationId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ChannelOfferPrice" ADD CONSTRAINT "ChannelOfferPrice_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ChannelOfferPrice" ADD CONSTRAINT "ChannelOfferPrice_channelOfferId_fkey" FOREIGN KEY ("channelOfferId") REFERENCES "ChannelOffer"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- RLS jak w 00000000000000_baza: klient firmy widzi i zapisuje tylko swoje wiersze.
ALTER TABLE "PriceList" ENABLE ROW LEVEL SECURITY;
CREATE POLICY org_isolation ON "PriceList" USING ("organizationId" = current_setting('app.org_id', true)) WITH CHECK ("organizationId" = current_setting('app.org_id', true));
GRANT SELECT, INSERT, UPDATE, DELETE ON "PriceList" TO logistyka_app;
ALTER TABLE "PriceListEntry" ENABLE ROW LEVEL SECURITY;
CREATE POLICY org_isolation ON "PriceListEntry" USING ("organizationId" = current_setting('app.org_id', true)) WITH CHECK ("organizationId" = current_setting('app.org_id', true));
GRANT SELECT, INSERT, UPDATE, DELETE ON "PriceListEntry" TO logistyka_app;
ALTER TABLE "ChannelPriceRule" ENABLE ROW LEVEL SECURITY;
CREATE POLICY org_isolation ON "ChannelPriceRule" USING ("organizationId" = current_setting('app.org_id', true)) WITH CHECK ("organizationId" = current_setting('app.org_id', true));
GRANT SELECT, INSERT, UPDATE, DELETE ON "ChannelPriceRule" TO logistyka_app;
ALTER TABLE "ChannelOfferPrice" ENABLE ROW LEVEL SECURITY;
CREATE POLICY org_isolation ON "ChannelOfferPrice" USING ("organizationId" = current_setting('app.org_id', true)) WITH CHECK ("organizationId" = current_setting('app.org_id', true));
GRANT SELECT, INSERT, UPDATE, DELETE ON "ChannelOfferPrice" TO logistyka_app;

COMMIT;
