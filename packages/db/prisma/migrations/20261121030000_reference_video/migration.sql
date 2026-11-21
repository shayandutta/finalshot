-- A2.5: reference videos (structure / style / motion) and their analysis
ALTER TABLE "UserAsset" ADD COLUMN "kind" TEXT NOT NULL DEFAULT 'image';
ALTER TABLE "UserAsset" ADD COLUMN "analysisStatus" TEXT;
ALTER TABLE "UserAsset" ADD COLUMN "analysis" JSONB;
