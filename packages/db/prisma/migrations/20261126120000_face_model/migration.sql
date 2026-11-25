-- Trained face model (2026-11-26): a LoRA of one actor's face, used to repaint the face in that actor's keyframes. Additive.
CREATE TABLE "FaceModel" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "libraryItemId" TEXT NOT NULL,
    "mainAssetKey" TEXT NOT NULL,
    "triggerWord" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'training',
    "providerJobId" TEXT,
    "loraUrl" TEXT,
    "photoAssetIds" JSONB NOT NULL DEFAULT '[]',
    "request" JSONB,
    "costUsd" DECIMAL(10,4) NOT NULL DEFAULT 0,
    "error" TEXT,
    "consentAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "FaceModel_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "FaceModel_userId_libraryItemId_idx" ON "FaceModel"("userId", "libraryItemId");
CREATE INDEX "FaceModel_mainAssetKey_status_idx" ON "FaceModel"("mainAssetKey", "status");
