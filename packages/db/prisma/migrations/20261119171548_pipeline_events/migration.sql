-- AlterTable
ALTER TABLE "Project" ADD COLUMN     "activeRunId" TEXT,
ADD COLUMN     "showcase" BOOLEAN NOT NULL DEFAULT false;

-- CreateTable
CREATE TABLE "PipelineEvent" (
    "id" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "runId" TEXT NOT NULL,
    "ts" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "stage" TEXT NOT NULL,
    "nodeId" TEXT,
    "status" TEXT NOT NULL,
    "payload" JSONB NOT NULL,

    CONSTRAINT "PipelineEvent_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "PipelineEvent_projectId_runId_ts_idx" ON "PipelineEvent"("projectId", "runId", "ts");

-- CreateIndex
CREATE INDEX "PipelineEvent_runId_ts_idx" ON "PipelineEvent"("runId", "ts");

-- AddForeignKey
ALTER TABLE "PipelineEvent" ADD CONSTRAINT "PipelineEvent_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE CASCADE ON UPDATE CASCADE;
