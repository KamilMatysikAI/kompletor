-- Wiadomości do klienta z karty zamówienia (docs/wiadomosci-do-klienta.md):
--  * "OrderMessageTemplate": szablony wiadomości firmy (nazwa, temat, treść ze zmiennymi, włączony, kolejność);
--    `key` = szablon startowy dokładany firmie raz przy pierwszym odczycie listy (unikalny w firmie);
--  * "OrderMessage": wysłana wiadomość (kanał, szablon albo własna treść, temat, treść zaszyfrowana kluczem danych
--    klientów, maska adresata, stan, autor, czas); `formKey` unikalny w firmie = blokada podwójnej wysyłki.
-- Tylko addytywnie: dwie nowe tabele, żadna istniejąca kolumna ani wiersz się nie zmienia.
BEGIN;

-- CreateTable
CREATE TABLE "OrderMessageTemplate" (
    "organizationId" TEXT NOT NULL DEFAULT current_setting('app.org_id'::text),
    "id" TEXT NOT NULL,
    "key" TEXT,
    "name" TEXT NOT NULL,
    "subject" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "updatedById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "OrderMessageTemplate_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "OrderMessage" (
    "organizationId" TEXT NOT NULL DEFAULT current_setting('app.org_id'::text),
    "id" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "channel" TEXT NOT NULL,
    "formKey" TEXT NOT NULL,
    "templateId" TEXT,
    "templateName" TEXT,
    "subject" TEXT,
    "bodyCiphertext" BYTEA,
    "bodyIv" BYTEA,
    "bodyAuthTag" BYTEA,
    "bodyKeyVersion" INTEGER,
    "recipient" TEXT,
    "state" TEXT NOT NULL,
    "error" TEXT,
    "mailDeliveryId" TEXT,
    "actorId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "sentAt" TIMESTAMP(3),
    "purgedAt" TIMESTAMP(3),

    CONSTRAINT "OrderMessage_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "OrderMessageTemplate_organizationId_sortOrder_idx" ON "OrderMessageTemplate"("organizationId", "sortOrder");

-- CreateIndex
CREATE UNIQUE INDEX "OrderMessageTemplate_organizationId_key_key" ON "OrderMessageTemplate"("organizationId", "key");

-- CreateIndex
CREATE INDEX "OrderMessage_orderId_createdAt_idx" ON "OrderMessage"("orderId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "OrderMessage_organizationId_formKey_key" ON "OrderMessage"("organizationId", "formKey");

-- AddForeignKey
ALTER TABLE "OrderMessageTemplate" ADD CONSTRAINT "OrderMessageTemplate_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OrderMessage" ADD CONSTRAINT "OrderMessage_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OrderMessage" ADD CONSTRAINT "OrderMessage_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "Order"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- Długości jak w formularzach (lib/wiadomosci/szablony.ts, lib/wiadomosci/wysylka.ts).
ALTER TABLE "OrderMessageTemplate" ADD CONSTRAINT "OrderMessageTemplate_name_len" CHECK (char_length("name") BETWEEN 1 AND 80);
ALTER TABLE "OrderMessageTemplate" ADD CONSTRAINT "OrderMessageTemplate_subject_len" CHECK (char_length("subject") BETWEEN 1 AND 200);
ALTER TABLE "OrderMessageTemplate" ADD CONSTRAINT "OrderMessageTemplate_body_len" CHECK (char_length("body") BETWEEN 1 AND 5000);
ALTER TABLE "OrderMessage" ADD CONSTRAINT "OrderMessage_subject_len" CHECK ("subject" IS NULL OR char_length("subject") <= 200);

-- RLS jak w 00000000000000_baza: klient firmy widzi i zapisuje tylko swoje wiersze.
ALTER TABLE "OrderMessageTemplate" ENABLE ROW LEVEL SECURITY;
CREATE POLICY org_isolation ON "OrderMessageTemplate" USING ("organizationId" = current_setting('app.org_id', true)) WITH CHECK ("organizationId" = current_setting('app.org_id', true));
GRANT SELECT, INSERT, UPDATE, DELETE ON "OrderMessageTemplate" TO logistyka_app;
ALTER TABLE "OrderMessage" ENABLE ROW LEVEL SECURITY;
CREATE POLICY org_isolation ON "OrderMessage" USING ("organizationId" = current_setting('app.org_id', true)) WITH CHECK ("organizationId" = current_setting('app.org_id', true));
GRANT SELECT, INSERT, UPDATE, DELETE ON "OrderMessage" TO logistyka_app;

COMMIT;
