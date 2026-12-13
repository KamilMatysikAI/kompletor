-- LOG-A-274: konto hostingu firmy (API operatora). Tabela nowa i pusta: firma bez wiersza zachowuje się jak dotąd.
-- RLS jak pozostałe tabele firmy, ale rola aplikacji dostaje wyłącznie SELECT (panel firmy czyta swój stan, zmienia go
-- tylko API operatora klientem systemowym).
BEGIN;
-- CreateTable
CREATE TABLE "HostingAccount" (
    "organizationId" TEXT NOT NULL DEFAULT current_setting('app.org_id'::text),
    "stan" TEXT NOT NULL,
    "pakiet" TEXT,
    "limitZamowienMiesiac" INTEGER,
    "limitUzytkownikow" INTEGER,
    "limitKontKanalow" INTEGER,
    "koniecProby" TIMESTAMP(3),
    "terminPlatnosci" TIMESTAMP(3),
    "komunikat" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "HostingAccount_pkey" PRIMARY KEY ("organizationId")
);

-- AddForeignKey
ALTER TABLE "HostingAccount" ADD CONSTRAINT "HostingAccount_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Stan tylko z listy (obrona przed literówką w kodzie albo ręcznym SQL)
ALTER TABLE "HostingAccount" ADD CONSTRAINT "HostingAccount_stan_check" CHECK ("stan" IN ('trial', 'active', 'past_due', 'suspended', 'closed'));

-- ─── RLS i uprawnienia roli aplikacji: tylko odczyt własnego wiersza ───
ALTER TABLE "HostingAccount" ENABLE ROW LEVEL SECURITY;
-- Polityka tylko dla SELECT (przegląd D-7): gdyby przyszły GRANT przywrócił roli zapis, RLS i tak go nie przepuści
CREATE POLICY org_isolation ON "HostingAccount" FOR SELECT USING ("organizationId" = current_setting('app.org_id', true));
REVOKE ALL ON "HostingAccount" FROM logistyka_app;
GRANT SELECT ON "HostingAccount" TO logistyka_app;

COMMIT;
