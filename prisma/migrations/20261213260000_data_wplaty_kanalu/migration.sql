-- Data wpłaty podana przez kanał (Woo `date_paid_gmt`) w kopii zamówienia.
-- Tylko dodanie kolumny opcjonalnej bez wartości domyślnej: bez przepisywania wierszy i bez długiej blokady tabeli.
-- Stare kopie zostają z NULL i działają jak dotąd.
ALTER TABLE "ChannelOrderSnapshot" ADD COLUMN "paidAtChannel" TIMESTAMP(3);
