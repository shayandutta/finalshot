-- WORKFLOWS_PLAN Phase 6c: an actor's extra reference photos (angle + expression tags), 5-10 per actor (§4g-1)
ALTER TABLE "LibraryItem" ADD COLUMN "photos" JSONB NOT NULL DEFAULT '[]';
