-- Szukanie zamówień po loginie albo numerze konta kupującego w kanale (Allegro `buyer.login`, `buyer.id`), jak
-- w BaseLinkerze. Identyfikator konta to dana osobowa, więc jak e-mail: tylko skrót HMAC pełnej, znormalizowanej
-- wartości (lib/klienci/skroty.ts), sama wartość zostaje w szyfrogramie rekordu klienta.
--  * pusty tekst = policzone, rekord bez tej wartości; NULL = jeszcze nie policzone: istniejące rekordy uzupełnia
--    polecenie `npm run klienci -- konta` (partiami, domyślnie na sucho), nowe i poprawione liczy zapis
--    (lib/klienci/zapis.ts), usunięcie danych (retencja, RODO) ustawia NULL.
-- Tylko addytywnie: kolumny NULL bez wartości domyślnej (bez przepisywania tabeli), indeksy na samych NULL budują się
-- od razu. Bez zmian RLS.
ALTER TABLE "OrderCustomer" ADD COLUMN "buyerLoginHash" TEXT,
ADD COLUMN "buyerIdHash" TEXT;

CREATE INDEX "OrderCustomer_organizationId_buyerLoginHash_idx" ON "OrderCustomer"("organizationId", "buyerLoginHash");

CREATE INDEX "OrderCustomer_organizationId_buyerIdHash_idx" ON "OrderCustomer"("organizationId", "buyerIdHash");
