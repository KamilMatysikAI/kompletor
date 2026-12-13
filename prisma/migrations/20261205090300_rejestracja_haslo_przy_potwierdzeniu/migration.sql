-- Rejestracja firmy po przeglądzie: hasło ustawiane dopiero na stronie potwierdzenia (przed potwierdzeniem żadnego
-- skrótu hasła), każda próba kończąca się mailem zapisana jako wiersz (licznik niezależny od wyniku) i data zgody
-- na maile o nowościach. Tabela jeszcze nie była na produkcji (pusta), więc usunięcie kolumny niczego nie gubi.
BEGIN;
ALTER TABLE "Registration" DROP COLUMN "passwordHash";
ALTER TABLE "Registration" ADD COLUMN "rodzaj" TEXT NOT NULL DEFAULT 'link';
ALTER TABLE "Registration" ADD COLUMN "zgodaMarketingAt" TIMESTAMP(3);
CREATE INDEX "Registration_createdAt_idx" ON "Registration"("createdAt");
COMMIT;
