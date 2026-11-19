-- AlterTable
ALTER TABLE "Project" ADD COLUMN     "aspect" TEXT NOT NULL DEFAULT '16:9';

-- CreateTable
CREATE TABLE "QuickstartSession" (
    "id" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "messages" JSONB NOT NULL,
    "plan" JSONB,
    "aspect" TEXT NOT NULL DEFAULT '16:9',
    "durationSec" INTEGER NOT NULL DEFAULT 20,
    "status" TEXT NOT NULL DEFAULT 'planning',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "QuickstartSession_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "UserAsset" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "storageKey" TEXT NOT NULL,
    "mimeType" TEXT NOT NULL,
    "sizeBytes" INTEGER NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'uploading',
    "description" TEXT NOT NULL DEFAULT '',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "UserAsset_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "QuickstartSession_projectId_createdAt_idx" ON "QuickstartSession"("projectId", "createdAt");

-- CreateIndex
CREATE INDEX "UserAsset_userId_createdAt_idx" ON "UserAsset"("userId", "createdAt");

-- AddForeignKey
ALTER TABLE "QuickstartSession" ADD CONSTRAINT "QuickstartSession_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE CASCADE ON UPDATE CASCADE;
