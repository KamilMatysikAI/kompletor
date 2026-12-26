-- Kolory kroków etykiety kolorowej z zachowaniem pozycji (przegląd r1 LOG-A-600, W4): pusty element ('') = odcień
-- koloru akcentu dla tego kroku, np. {'','','#AABBCC'} = kolor tylko dla kroku 3. Poprzedni CHECK
-- (20261215220000_etykiety_kolorowe) przyjmował tylko kolory bez przerw; nowy przyjmuje też puste elementy, nadal do 4,
-- bez NULL i bez pustego elementu na końcu. Każdy wiersz spełniający stary CHECK spełnia nowy (warunek luźniejszy),
-- więc bez przepisywania tabeli i bez zmiany danych; kolumna, typ i RLS bez zmian.
BEGIN;
SET LOCAL lock_timeout = '5s';

ALTER TABLE "PrintFileKind" DROP CONSTRAINT "PrintFileKind_templateStepColors_format";
ALTER TABLE "PrintFileKind" ADD CONSTRAINT "PrintFileKind_templateStepColors_format" CHECK (
  "templateStepColors" IS NULL OR (
    cardinality("templateStepColors") <= 4
    AND array_position("templateStepColors", NULL) IS NULL
    AND array_to_string("templateStepColors", ',') ~ '^(#[0-9A-F]{6})?(,(#[0-9A-F]{6})?){0,3}$'
    AND (cardinality("templateStepColors") = 0 OR "templateStepColors"[cardinality("templateStepColors")] <> '')
  )
);

COMMIT;
