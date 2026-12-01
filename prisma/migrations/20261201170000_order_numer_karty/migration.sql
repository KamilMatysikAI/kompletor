-- Numer karty zamówienia nadawany przez Kompletor dla zamówień bez numeru liczbowego z kanału i bez numeru z systemu
-- zewnętrznego (np. numer z literami, UUID). Czysto addytywne: kolumna nullable i indeks unikalny w firmie, bez zmian
-- danych i RLS (kolumna w istniejącej tabeli z polityką firmy). Wiele NULL nie łamie unikatu.
--
-- Blokady: dodanie kolumny nullable bez wartości domyślnej to sama zmiana katalogu, ale bierze blokadę wyłączną na
-- `Order`, więc idzie we własnej, krótkiej transakcji. Indeks idzie osobno (każde polecenie po COMMIT to osobna
-- transakcja): budowa blokuje tylko zapisy do `Order`, odczyty działają dalej.

-- AlterTable
BEGIN;
ALTER TABLE "Order" ADD COLUMN "cardNo" INTEGER;
COMMIT;

-- CreateIndex
CREATE UNIQUE INDEX "Order_organizationId_cardNo_key" ON "Order"("organizationId", "cardNo");
