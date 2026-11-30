-- Waluta zamówienia jako kolumna `Order` (dotąd czytana przy każdym odczycie z kopii zamówienia kanału). Bez danych
-- klientów.
--
-- Blokady: dodanie kolumny ze stałą wartością domyślną nie przepisuje tabeli (sama zmiana katalogu), ale bierze blokadę
-- wyłączną na `Order`, więc idzie we własnej, krótkiej transakcji. Uzupełnienie idzie osobno (każde polecenie po
-- COMMIT to osobna transakcja) i dotyka tylko zamówień w walucie innej niż PLN, czyli zwykle drobnej części tabeli;
-- blokuje wyłącznie te wiersze, odczyty i nowe zamówienia działają dalej.

BEGIN;
ALTER TABLE "Order" ADD COLUMN "currency" TEXT NOT NULL DEFAULT 'PLN';
COMMIT;

-- Zamówienie z własną kopią kanału (ten sam klucz: firma, kanał, konto, numer): waluta z kopii, ta sama normalizacja co
-- przy odczycie (wielkie litery bez spacji, pusty kod = PLN).
UPDATE "Order" o SET "currency" = k.waluta
FROM (
  SELECT "organizationId", "channel", "channelAccountId", "externalId", coalesce(nullif(upper(btrim("currency")), ''), 'PLN') AS waluta
  FROM "ChannelOrderSnapshot"
) k
WHERE k.waluta <> 'PLN'
  AND k."organizationId" = o."organizationId" AND k."channel" = o."channel" AND k."channelAccountId" = o."channelAccountId"
  AND k."externalId" = o."externalId";

-- Paczka dodatkowa („…#dosle-n”, „…#paczka-n”, także kilka dopisków z rzędu) bez własnej kopii: waluta kopii
-- zamówienia głównego, czyli numeru bez końcowego dopisku paczki („A#1#dosle-2” → „A#1”).
UPDATE "Order" o SET "currency" = k.waluta
FROM (
  SELECT "organizationId", "channel", "channelAccountId", "externalId", coalesce(nullif(upper(btrim("currency")), ''), 'PLN') AS waluta
  FROM "ChannelOrderSnapshot"
) k
WHERE k.waluta <> 'PLN'
  AND o."externalId" ~ '(#(dosle|paczka)-[0-9]+)+$'
  AND k."organizationId" = o."organizationId" AND k."channel" = o."channel" AND k."channelAccountId" = o."channelAccountId"
  AND k."externalId" = regexp_replace(o."externalId", '(#(dosle|paczka)-[0-9]+)+$', '')
  AND NOT EXISTS (
    SELECT 1 FROM "ChannelOrderSnapshot" w
    WHERE w."organizationId" = o."organizationId" AND w."channel" = o."channel" AND w."channelAccountId" = o."channelAccountId" AND w."externalId" = o."externalId"
  );
