-- Wysyłka cen do kanałów (docs/ceny.md, „Wysyłka cen do kanałów”):
--  * "ChannelPriceSync": rejestr wysłanych cen regularnych per oferta konta kanału (ostatnia cena przyjęta przez kanał,
--    trwały błąd ostatniej próby z ceną, przy której wystąpił, potwierdzenie dużej zmiany na ekranie; identyfikator
--    zapisu w kanale i odczyt wyniku importu; ślad próby zapisany przed żądaniem; licznik cen niepokazanych przez kanał);
--  * "WfirmaQueueState"."fullReadPricesPendingAt": ostatnia strona pełnego odczytu wFirmy przesunęła kursor, a ceny tej
--    strony i data odczytu cenników jeszcze nie są zapisane. Dopóki pole jest ustawione, wysyłka cen stoi.
-- Tylko addytywnie: nowa tabela i kolumna NULL, żadna istniejąca kolumna ani wiersz się nie zmienia.
BEGIN;

-- AlterTable
ALTER TABLE "WfirmaQueueState" ADD COLUMN     "fullReadPricesPendingAt" TIMESTAMP(3);

-- CreateTable
CREATE TABLE "ChannelPriceSync" (
    "organizationId" TEXT NOT NULL DEFAULT current_setting('app.org_id'::text),
    "channel" "Channel" NOT NULL,
    "channelAccountId" TEXT NOT NULL,
    "offerExternalId" TEXT NOT NULL,
    "sentGr" INTEGER,
    "currency" TEXT,
    "sentAt" TIMESTAMP(3),
    "reference" TEXT,
    "failures" INTEGER NOT NULL DEFAULT 0,
    "lastError" TEXT,
    "failedGr" INTEGER,
    "failedAt" TIMESTAMP(3),
    "confirmedGr" INTEGER,
    "confirmedBy" TEXT,
    "confirmedAt" TIMESTAMP(3),
    "externalRef" TEXT,
    "importCheckedAt" TIMESTAMP(3),
    "pendingGr" INTEGER,
    "pendingAt" TIMESTAMP(3),
    "unconfirmed" INTEGER NOT NULL DEFAULT 0,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ChannelPriceSync_pkey" PRIMARY KEY ("organizationId","channel","channelAccountId","offerExternalId")
);

-- AddForeignKey
ALTER TABLE "ChannelPriceSync" ADD CONSTRAINT "ChannelPriceSync_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- RLS jak pozostałe tabele firmy: klient firmy widzi i zapisuje tylko swoje wiersze.
ALTER TABLE "ChannelPriceSync" ENABLE ROW LEVEL SECURITY;
CREATE POLICY org_isolation ON "ChannelPriceSync" USING ("organizationId" = current_setting('app.org_id', true)) WITH CHECK ("organizationId" = current_setting('app.org_id', true));
GRANT SELECT, INSERT, UPDATE, DELETE ON "ChannelPriceSync" TO logistyka_app;

COMMIT;
