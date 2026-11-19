-- which model judged each verdict ("-lite" = the weaker quota fallback)
ALTER TABLE "ContinuityResult" ADD COLUMN "judgeModel" TEXT;
