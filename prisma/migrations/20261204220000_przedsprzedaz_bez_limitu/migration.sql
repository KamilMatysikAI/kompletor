-- LOG-A-549: przedsprzedaż w trybie bez limitu (sprzedaż ciągła, produkcja nadgania). Produkt dostaje znacznik
-- "presaleUnlimited": przy włączonej przedsprzedaży na kanał idzie stan dostępny + "presaleLimit" sztuk ponad stan
-- (bez odejmowania czekających braków), bez alertu o puli, a znacznik "presale" nie gaśnie po dostawie.
-- Zmiana tylko addytywna: jedna nowa kolumna (DEFAULT stałą, bez przepisywania tabeli); istniejące dane bez zmian.
--
-- Cofnięcie (ręcznie): ALTER TABLE "Product" DROP COLUMN "presaleUnlimited";
BEGIN;

ALTER TABLE "Product" ADD COLUMN "presaleUnlimited" BOOLEAN NOT NULL DEFAULT false;

COMMIT;
