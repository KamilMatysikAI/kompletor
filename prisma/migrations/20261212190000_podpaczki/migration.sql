ALTER TABLE "Shipment"
  ADD COLUMN "parcelProfiles" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  ADD COLUMN "parcelTrackingNumbers" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];
