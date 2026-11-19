-- AlterTable
ALTER TABLE "Job" ADD COLUMN     "costUsd" DECIMAL(10,4),
ADD COLUMN     "estimateUsd" DECIMAL(10,4) NOT NULL DEFAULT 0,
ADD COLUMN     "request" JSONB;

-- AlterTable
ALTER TABLE "Node" ADD COLUMN     "approved" BOOLEAN;

-- AlterTable
ALTER TABLE "Project" ADD COLUMN     "imageProvider" TEXT NOT NULL DEFAULT 'gpt-image-2',
ADD COLUMN     "videoTier" TEXT NOT NULL DEFAULT 'draft';
