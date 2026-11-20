-- Golden gate (ROADMAP.md §3): ratings and private gallery comparison uploads
CREATE TABLE "GoldenRating" (
    "id" TEXT NOT NULL,
    "runId" TEXT NOT NULL,
    "ideaId" TEXT NOT NULL,
    "rating" INTEGER NOT NULL,
    "notes" TEXT NOT NULL DEFAULT '',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "GoldenRating_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "GoldenRating_runId_ideaId_key" ON "GoldenRating"("runId", "ideaId");

CREATE TABLE "GoldenGallery" (
    "id" TEXT NOT NULL,
    "storageKey" TEXT NOT NULL,
    "mimeType" TEXT NOT NULL,
    "sizeBytes" INTEGER NOT NULL,
    "source" TEXT NOT NULL,
    "description" TEXT NOT NULL DEFAULT '',
    "ideaId" TEXT,
    "status" TEXT NOT NULL DEFAULT 'uploading',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "GoldenGallery_pkey" PRIMARY KEY ("id")
);
