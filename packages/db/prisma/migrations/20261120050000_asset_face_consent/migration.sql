-- photos with a face need the user's confirmation (it is them, or they have permission)
ALTER TABLE "UserAsset" ADD COLUMN "hasFace" BOOLEAN;
ALTER TABLE "UserAsset" ADD COLUMN "consentAt" TIMESTAMP(3);
