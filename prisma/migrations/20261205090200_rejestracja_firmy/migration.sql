-- Publiczna rejestracja firmy (hosting) i adres IP przy akceptacji dokumentów.
-- Obie zmiany addytywne: nowa, pusta tabela systemowa i kolumna dopuszczająca NULL (dotychczasowe akceptacje bez IP).
BEGIN;
-- AlterTable
ALTER TABLE "DocumentAcceptance" ADD COLUMN     "ip" TEXT;

-- CreateTable
CREATE TABLE "Registration" (
    "id" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "nip" TEXT NOT NULL,
    "nazwa" TEXT NOT NULL,
    "passwordHash" TEXT NOT NULL,
    "zgodaMarketing" BOOLEAN NOT NULL DEFAULT false,
    "dokumenty" JSONB NOT NULL,
    "ip" TEXT NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "revokedAt" TIMESTAMP(3),
    "confirmedAt" TIMESTAMP(3),
    "organizationId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Registration_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "Registration_tokenHash_key" ON "Registration"("tokenHash");

-- CreateIndex
CREATE UNIQUE INDEX "Registration_organizationId_key" ON "Registration"("organizationId");

-- CreateIndex
CREATE INDEX "Registration_email_createdAt_idx" ON "Registration"("email", "createdAt");

-- CreateIndex
CREATE INDEX "Registration_nip_createdAt_idx" ON "Registration"("nip", "createdAt");

-- CreateIndex
CREATE INDEX "Registration_expiresAt_idx" ON "Registration"("expiresAt");

-- AddForeignKey
ALTER TABLE "Registration" ADD CONSTRAINT "Registration_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- ─── RLS: rejestracja to dane osoby bez firmy (jak PasswordReset): rola aplikacji nie ma tu żadnych praw ───
ALTER TABLE "Registration" ENABLE ROW LEVEL SECURITY;
CREATE POLICY no_app_access ON "Registration" USING (false) WITH CHECK (false);
REVOKE ALL ON "Registration" FROM logistyka_app;

COMMIT;
