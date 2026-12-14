-- Link do płatności online z karty zamówienia (PayU): PaymentLink (stały adres /zaplac/<token>) i PaymentLinkAttempt
-- (każde kliknięcie „Zapłać” = nowa próba u operatora). Tylko nowe tabele i typy, istniejące dane bez zmian, stary kod
-- ich nie używa.
--
-- Cofnięcie: DROP TABLE "PaymentLinkAttempt"; DROP TABLE "PaymentLink"; DROP TYPE "PaymentLinkStatus"; DROP TYPE "PaymentLinkReason";

-- CreateEnum
CREATE TYPE "PaymentLinkReason" AS ENUM ('DOPLATA', 'CALOSC', 'WYSYLKA');

-- CreateEnum
CREATE TYPE "PaymentLinkStatus" AS ENUM ('AKTYWNY', 'OPLACONY', 'ANULOWANY', 'WYGASL');

-- CreateTable
CREATE TABLE "PaymentLink" (
    "organizationId" TEXT NOT NULL DEFAULT current_setting('app.org_id'::text),
    "id" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "amount" DECIMAL(12,2) NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'PLN',
    "title" TEXT NOT NULL,
    "reason" "PaymentLinkReason" NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "sealedToken" BYTEA,
    "sealedIv" BYTEA,
    "sealedTag" BYTEA,
    "keyVersion" INTEGER,
    "status" "PaymentLinkStatus" NOT NULL DEFAULT 'AKTYWNY',
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "actorId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "openedAt" TIMESTAMP(3),
    "lastOpenedAt" TIMESTAMP(3),
    "paidAt" TIMESTAMP(3),
    "closedAt" TIMESTAMP(3),
    "closedById" TEXT,

    CONSTRAINT "PaymentLink_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PaymentLinkAttempt" (
    "organizationId" TEXT NOT NULL DEFAULT current_setting('app.org_id'::text),
    "id" TEXT NOT NULL,
    "linkId" TEXT NOT NULL,
    "extOrderId" TEXT NOT NULL,
    "payuOrderId" TEXT,
    "status" TEXT NOT NULL DEFAULT 'NOWA',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "settledAt" TIMESTAMP(3),

    CONSTRAINT "PaymentLinkAttempt_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "PaymentLink_tokenHash_key" ON "PaymentLink"("tokenHash");

-- CreateIndex
CREATE INDEX "PaymentLink_orderId_createdAt_idx" ON "PaymentLink"("orderId", "createdAt");

-- CreateIndex
CREATE INDEX "PaymentLink_organizationId_status_expiresAt_idx" ON "PaymentLink"("organizationId", "status", "expiresAt");

-- CreateIndex
CREATE UNIQUE INDEX "PaymentLinkAttempt_extOrderId_key" ON "PaymentLinkAttempt"("extOrderId");

-- CreateIndex
CREATE UNIQUE INDEX "PaymentLinkAttempt_organizationId_payuOrderId_key" ON "PaymentLinkAttempt"("organizationId", "payuOrderId");

-- CreateIndex
CREATE INDEX "PaymentLinkAttempt_linkId_createdAt_idx" ON "PaymentLinkAttempt"("linkId", "createdAt");

-- AddForeignKey
ALTER TABLE "PaymentLink" ADD CONSTRAINT "PaymentLink_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PaymentLink" ADD CONSTRAINT "PaymentLink_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "Order"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PaymentLinkAttempt" ADD CONSTRAINT "PaymentLinkAttempt_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PaymentLinkAttempt" ADD CONSTRAINT "PaymentLinkAttempt_linkId_fkey" FOREIGN KEY ("linkId") REFERENCES "PaymentLink"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- Najwyżej jeden aktywny link na zamówienie (nowy link anuluje poprzedni w tej samej transakcji).
CREATE UNIQUE INDEX "PaymentLink_aktywny_na_zamowienie" ON "PaymentLink"("organizationId", "orderId") WHERE "status" = 'AKTYWNY';

-- Granice wartości po stronie bazy: kwota dodatnia, tytuł 1–200 znaków, waluta jako kod ISO.
ALTER TABLE "PaymentLink" ADD CONSTRAINT "PaymentLink_amount_positive" CHECK ("amount" > 0);
ALTER TABLE "PaymentLink" ADD CONSTRAINT "PaymentLink_title_len" CHECK (char_length("title") BETWEEN 1 AND 200);
ALTER TABLE "PaymentLink" ADD CONSTRAINT "PaymentLink_currency_iso" CHECK ("currency" ~ '^[A-Z]{3}$');

-- RLS jak OrderPayment (00000000000000_baza): klient firmy widzi i zapisuje tylko swoje wiersze.
ALTER TABLE "PaymentLink" ENABLE ROW LEVEL SECURITY;
CREATE POLICY org_isolation ON "PaymentLink" USING ("organizationId" = current_setting('app.org_id', true)) WITH CHECK ("organizationId" = current_setting('app.org_id', true));
GRANT SELECT, INSERT, UPDATE, DELETE ON "PaymentLink" TO logistyka_app;

ALTER TABLE "PaymentLinkAttempt" ENABLE ROW LEVEL SECURITY;
CREATE POLICY org_isolation ON "PaymentLinkAttempt" USING ("organizationId" = current_setting('app.org_id', true)) WITH CHECK ("organizationId" = current_setting('app.org_id', true));
GRANT SELECT, INSERT, UPDATE, DELETE ON "PaymentLinkAttempt" TO logistyka_app;
