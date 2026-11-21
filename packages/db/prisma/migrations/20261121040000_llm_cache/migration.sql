-- LLM response cache (retries re-run only the failed step) + a createdAt index for the daily quota guard
CREATE TABLE "LlmCache" (
    "key" TEXT NOT NULL,
    "purpose" TEXT NOT NULL,
    "text" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "LlmCache_pkey" PRIMARY KEY ("key")
);
CREATE INDEX "LlmCache_purpose_idx" ON "LlmCache"("purpose");
CREATE INDEX "LlmCall_createdAt_idx" ON "LlmCall"("createdAt");
