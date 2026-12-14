-- „Wznów teraz” na ekranie konta kanału: chwila zlecenia ręcznego wznowienia oferty zakończonej w kanale.
-- Worker przy najbliższym zapisie stanu wznawia ofertę i kasuje pole. Tylko nowa kolumna bez wartości domyślnej (bez
-- przepisywania tabeli), istniejące dane bez zmian, stary kod jej nie używa. Celowo poza wyzwalaczem rejestru
-- synchronizacji "ChannelOffer_rejestr_zmiana" (zlecenie idzie wymuszonym jobem stanu, który rejestru nie pyta).
--
-- Cofnięcie: ALTER TABLE "ChannelOffer" DROP COLUMN "manualResumeAt";
ALTER TABLE "ChannelOffer" ADD COLUMN "manualResumeAt" TIMESTAMP(3);
