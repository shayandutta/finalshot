-- CreateTable
CREATE TABLE "CraftRule" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "useCase" TEXT,
    "text" TEXT NOT NULL,
    "source" TEXT NOT NULL DEFAULT '',
    "status" TEXT NOT NULL DEFAULT 'proposed',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CraftRule_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "CraftRule_userId_kind_status_idx" ON "CraftRule"("userId", "kind", "status");

