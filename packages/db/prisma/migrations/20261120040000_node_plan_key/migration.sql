-- Quickstart plan id per node (follow-ups match shots/characters by it); not part of the content hash
ALTER TABLE "Node" ADD COLUMN "planKey" TEXT;
