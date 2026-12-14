-- ostrzeżenie dla biura przed automatycznym anulowaniem nieopłaconego zamówienia. Próg w dniach roboczych
-- przed terminem anulowania (domyślnie 1, 0 = bez ostrzeżenia). Zmiana tylko addytywna: kolumna z wartością domyślną,
-- stara wersja aplikacji jej nie czyta.
ALTER TABLE "ReservationPolicy" ADD COLUMN "unpaidWarningBusinessDays" INTEGER NOT NULL DEFAULT 1;
