-- Status oferty w kanale przy odczycie ofert (LOG-A-545): Allegro `publication.status`. `active` = false obejmuje
-- szkice i oferty zakończone, a lista „zakończone, choć mają stan” na ekranie konta ma pokazywać tylko zakończone.
-- Kolumna pusta do najbliższego odczytu ofert konta (wtedy lista działa jak przed zmianą).
ALTER TABLE "ChannelOfferRead" ADD COLUMN "channelStatus" TEXT;
