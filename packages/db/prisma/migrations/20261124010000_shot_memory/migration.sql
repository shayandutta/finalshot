-- CreateTable
CREATE TABLE "ShotMemory" (
    "jobId" TEXT NOT NULL,
    "nodeId" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "planKey" TEXT,
    "takenAt" TIMESTAMP(3) NOT NULL,
    "spec" JSONB NOT NULL,
    "look" JSONB NOT NULL,
    "prompt" TEXT NOT NULL,
    "model" TEXT NOT NULL,
    "refCount" INTEGER NOT NULL DEFAULT 0,
    "judge" JSONB NOT NULL,
    "isCurrent" BOOLEAN NOT NULL,
    "approved" BOOLEAN,
    "superseded" BOOLEAN NOT NULL,
    "complaint" TEXT,
    "label" TEXT NOT NULL,
    "strength" TEXT NOT NULL,
    "why" TEXT NOT NULL,
    "outputKey" TEXT,
    "embedding" JSONB,
    "embedModel" TEXT,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ShotMemory_pkey" PRIMARY KEY ("jobId")
);

-- CreateTable
CREATE TABLE "ShotRating" (
    "jobId" TEXT NOT NULL,
    "rating" INTEGER NOT NULL,
    "note" TEXT NOT NULL DEFAULT '',
    "by" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ShotRating_pkey" PRIMARY KEY ("jobId")
);

-- CreateIndex
CREATE INDEX "ShotMemory_userId_kind_label_idx" ON "ShotMemory"("userId", "kind", "label");

-- CreateIndex
CREATE INDEX "ShotMemory_nodeId_idx" ON "ShotMemory"("nodeId");

