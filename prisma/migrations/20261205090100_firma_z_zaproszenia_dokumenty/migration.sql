-- Firma zakładana przez API operatora z zaproszeniem właściciela oraz akceptacja dokumentów hostingu.
-- Obie zmiany addytywne: istniejące zaproszenia mają zapraszającego i odOperatora = false, nowa tabela jest pusta.
BEGIN;
-- AlterTable
ALTER TABLE "Invitation" ADD COLUMN     "odOperatora" BOOLEAN NOT NULL DEFAULT false,
ALTER COLUMN "invitedById" DROP NOT NULL;

-- CreateTable
CREATE TABLE "DocumentAcceptance" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL DEFAULT current_setting('app.org_id'::text),
    "dokument" TEXT NOT NULL,
    "wersja" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "imie" TEXT NOT NULL,
    "acceptedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "DocumentAcceptance_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "DocumentAcceptance_organizationId_acceptedAt_idx" ON "DocumentAcceptance"("organizationId", "acceptedAt");

-- CreateIndex
CREATE UNIQUE INDEX "DocumentAcceptance_organizationId_dokument_wersja_key" ON "DocumentAcceptance"("organizationId", "dokument", "wersja");

-- AddForeignKey
ALTER TABLE "DocumentAcceptance" ADD CONSTRAINT "DocumentAcceptance_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- Zaproszenie bez zapraszającego tylko od operatora i tylko na właściciela
ALTER TABLE "Invitation" ADD CONSTRAINT "Invitation_operator_check" CHECK (("invitedById" IS NOT NULL AND NOT "odOperatora") OR ("invitedById" IS NULL AND "odOperatora" AND "role" = 'WLASCICIEL'));

-- ─── RLS: firma czyta i dopisuje własne akceptacje; bez zmiany i usuwania ───
ALTER TABLE "DocumentAcceptance" ENABLE ROW LEVEL SECURITY;
CREATE POLICY org_isolation ON "DocumentAcceptance" USING ("organizationId" = current_setting('app.org_id', true)) WITH CHECK ("organizationId" = current_setting('app.org_id', true));
REVOKE ALL ON "DocumentAcceptance" FROM logistyka_app;
GRANT SELECT, INSERT ON "DocumentAcceptance" TO logistyka_app;

COMMIT;
