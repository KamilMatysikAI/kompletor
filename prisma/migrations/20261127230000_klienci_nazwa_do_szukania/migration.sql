-- Szukanie klienta fragmentem imienia, nazwiska albo nazwy firmy na listach zamówień i faktur (jak w BaseLinkerze):
--  * "OrderCustomer"."searchName": jawne, znormalizowane imię i nazwisko (nabywca, odbiorca) i nazwy firmy (nabywca,
--    dostawa, faktura); reszta rekordu klienta zostaje w szyfrogramie. NULL = jeszcze nie policzone: istniejące
--    rekordy uzupełnia polecenie `npm run klienci -- nazwy` (partiami, każdy rekord odszyfrowany raz), nowe i
--    poprawione liczy zapis (lib/klienci/zapis.ts), usunięcie danych (retencja, RODO) ustawia NULL;
--  * indeks GIN z klasą gin_trgm_ops: LIKE '%fragment%' (także środek słowa) przez indeks przy dziesiątkach tysięcy
--    zamówień. pg_trgm jest w contrib każdego obrazu postgres (CI i compose: postgres:16-alpine) i od Postgresa 13
--    jest rozszerzeniem zaufanym: zakłada je właściciel bazy bez uprawnień superużytkownika.
-- Tylko addytywnie: kolumna NULL, istniejące wiersze bez zmian (indeks na samych NULL buduje się od razu). Bez zmian RLS.
CREATE EXTENSION IF NOT EXISTS pg_trgm;

ALTER TABLE "OrderCustomer" ADD COLUMN "searchName" TEXT;

CREATE INDEX "OrderCustomer_searchName_idx" ON "OrderCustomer" USING GIN ("searchName" gin_trgm_ops);
