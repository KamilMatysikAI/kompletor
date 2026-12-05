-- automatyczne wznawianie oferty zakończonej przez kanał z braku stanu (Allegro: publication.endedBy =
-- EMPTY_STOCK), gdy stan wraca powyżej 0. Pole oferty: true = wznawiaj, false = nie wznawiaj, NULL = jak ustawienie konta
-- („wznawiajPoBrakuStanu” w konfiguracji konta). Drugie pole: zapamiętany werdykt „nie wznawiać” razem z chwilą
-- zakończenia oferty (dopóki się nie zmieni, Kompletor nie pyta kanału drugi raz). Tylko nowe kolumny bez wartości
-- domyślnej (bez przepisywania tabeli), istniejące dane bez zmian.
--
-- Cofnięcie (ręcznie, w tej kolejności, bo warunek WHEN wyzwalacza zależy od "autoResume"): najpierw odtworzyć wyzwalacz
-- "ChannelOffer_rejestr_zmiana" bez "autoResume" (treść z migracji 20261109116700), dopiero potem usunąć obie kolumny.
BEGIN;

ALTER TABLE "ChannelOffer" ADD COLUMN "autoResume" BOOLEAN;
ALTER TABLE "ChannelOffer" ADD COLUMN "autoResumeSkipEndedAt" TIMESTAMP(3);

-- Zmiana "autoResume" kasuje skrót rejestru synchronizacji tej oferty (jak zmiana active, produktu, przelicznika): następny
-- zapis stanu idzie do kanału bez pomijania, więc adapter sprawdzi publikację oferty. "autoResumeSkipEndedAt" celowo poza
-- warunkiem (zapis werdyktu nie zmienia treści zapisu stanu). Wyzwalacz założony od nowa z pełną listą kolumn (funkcja
-- `rejestr_synchronizacji_uniewaznij` z migracji 20261109116700 bez zmian); DROP i CREATE w jednej transakcji, żeby błąd
-- w środku nie zostawił tabeli bez wyzwalacza.
DROP TRIGGER IF EXISTS "ChannelOffer_rejestr_zmiana" ON "ChannelOffer";
CREATE TRIGGER "ChannelOffer_rejestr_zmiana" AFTER UPDATE ON "ChannelOffer" FOR EACH ROW
  WHEN (OLD."active" IS DISTINCT FROM NEW."active" OR OLD."productId" IS DISTINCT FROM NEW."productId"
    OR OLD."qtyBasePerOffer" IS DISTINCT FROM NEW."qtyBasePerOffer" OR OLD."externalId" IS DISTINCT FROM NEW."externalId"
    OR OLD."channel" IS DISTINCT FROM NEW."channel" OR OLD."channelAccountId" IS DISTINCT FROM NEW."channelAccountId"
    OR OLD."autoResume" IS DISTINCT FROM NEW."autoResume")
  EXECUTE FUNCTION "rejestr_synchronizacji_uniewaznij"();

COMMIT;
