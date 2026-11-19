/*
  Warnings:

  - Added the required column `inputHash` to the `Job` table without a default value. This is not possible if the table is not empty.

*/
-- AlterEnum
ALTER TYPE "JobStatus" ADD VALUE 'waiting_quota';

-- AlterEnum
ALTER TYPE "NodeStatus" ADD VALUE 'waiting_quota';

-- AlterTable
ALTER TABLE "Job" ADD COLUMN     "inputHash" TEXT NOT NULL,
ADD COLUMN     "outputKey" TEXT;
