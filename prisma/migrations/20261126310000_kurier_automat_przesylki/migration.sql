-- Automat zamawiania odbioru dla modułów po przesyłkach (Wysyłam z Allegro):
--  * "Shipment"."trackOkAt": chwila ostatniego udanego odczytu śledzenia (trackedAt jest też podbijany po błędzie),
--    dowód, że przesyłka z poprzedniego dnia dalej czeka na kuriera;
--  * "CourierPickupOrder"."shipmentRefs": numery przesyłek wysłane w komendzie zlecenia (granica „już w odbiorze”
--    po przesyłkach, nie po czasie utworzenia przesyłki);
--  * "Shipment"."pickupCarrierKey": przewoźnik przesyłki u pośrednika (fakt, np. ALLEGRO, INPOST); czy przesyłka czeka
--    na kuriera z Kompletora, liczy wybór przesyłek z bieżącym ustawieniem „Przewoźnik odbioru” konta.
-- Tylko addytywnie: kolumny NULL i kolumna z pustą tablicą domyślną, istniejące wiersze bez zmian. Bez zmian RLS.
ALTER TABLE "Shipment" ADD COLUMN "trackOkAt" TIMESTAMP(3);
ALTER TABLE "Shipment" ADD COLUMN "pickupCarrierKey" TEXT;
ALTER TABLE "CourierPickupOrder" ADD COLUMN "shipmentRefs" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];
