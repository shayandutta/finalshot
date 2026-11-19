-- Judge v2 (QUICKSTART_MASTERPLAN D6): medium, per-criterion scores and the judge version per verdict
ALTER TABLE "ContinuityResult" ADD COLUMN "medium" TEXT;
ALTER TABLE "ContinuityResult" ADD COLUMN "criteria" JSONB;
ALTER TABLE "ContinuityResult" ADD COLUMN "judgeVersion" TEXT;
