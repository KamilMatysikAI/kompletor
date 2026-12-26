-- PDF faktury wgrywany do zamówienia w kanale sprzedaży (Allegro). Migracja tylko dodająca: nowy typ i nowa tabela,
-- bez zmian istniejących kolumn. Jeden wiersz na zamówienie i dokument. Bez danych nabywcy.
BEGIN;

-- CreateEnum
CREATE TYPE "ChannelInvoiceState" AS ENUM ('OCZEKUJE', 'WYSYLANIE', 'WGRANA', 'CIEN', 'BLAD');

-- CreateTable
CREATE TABLE "ChannelInvoiceUpload" (
    "organizationId" TEXT NOT NULL DEFAULT current_setting('app.org_id'::text),
    "id" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "channel" "Channel" NOT NULL,
    "channelAccountId" TEXT NOT NULL,
    "docId" TEXT NOT NULL,
    "invoiceNumber" TEXT NOT NULL,
    "state" "ChannelInvoiceState" NOT NULL DEFAULT 'OCZEKUJE',
    "reference" TEXT NOT NULL,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "nextAttemptAt" TIMESTAMP(3) NOT NULL,
    "lockedAt" TIMESTAMP(3),
    "lastError" TEXT,
    "externalId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "doneAt" TIMESTAMP(3),

    CONSTRAINT "ChannelInvoiceUpload_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ChannelInvoiceUpload_organizationId_state_nextAttemptAt_idx" ON "ChannelInvoiceUpload"("organizationId", "state", "nextAttemptAt");

-- CreateIndex
CREATE UNIQUE INDEX "ChannelInvoiceUpload_organizationId_orderId_docId_key" ON "ChannelInvoiceUpload"("organizationId", "orderId", "docId");

-- AddForeignKey
ALTER TABLE "ChannelInvoiceUpload" ADD CONSTRAINT "ChannelInvoiceUpload_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ChannelInvoiceUpload" ADD CONSTRAINT "ChannelInvoiceUpload_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "Order"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- RLS jak pozostałe tabele firmy: klient firmy widzi i zapisuje tylko swoje wiersze.
ALTER TABLE "ChannelInvoiceUpload" ENABLE ROW LEVEL SECURITY;
CREATE POLICY org_isolation ON "ChannelInvoiceUpload" USING ("organizationId" = current_setting('app.org_id', true)) WITH CHECK ("organizationId" = current_setting('app.org_id', true));
GRANT SELECT, INSERT, UPDATE, DELETE ON "ChannelInvoiceUpload" TO logistyka_app;

COMMIT;
