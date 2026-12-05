-- zamrożona treść faktury i korekty wystawionej poza KSeF (osoba prywatna): kopia `WejscieFa3` z chwili wystawienia,
-- zaszyfrowana pierścieniem danych klientów (CUSTOMER_DATA_KEYS, AES-256-GCM, AAD „<firma>:faktura:<id wiersza>”), nigdy
-- jawnym tekstem. PDF, CSV i hash czytają ją zamiast składać treść od nowa z bieżących danych. Retencja danych klienta
-- zeruje te kolumny razem z danymi zamówienia. Czysto addytywne: kolumny nullable bez wartości domyślnej, bez zmian
-- danych i RLS (kolumny w istniejącej tabeli z polityką firmy). Wiersze sprzed migracji zostają bez kopii (PDF składa
-- treść z bazy jak dotąd).

-- AlterTable
BEGIN;
ALTER TABLE "KsefInvoiceDraft" ADD COLUMN "trescCiphertext" BYTEA,
ADD COLUMN "trescIv" BYTEA,
ADD COLUMN "trescAuthTag" BYTEA,
ADD COLUMN "trescKeyVersion" INTEGER;
COMMIT;
