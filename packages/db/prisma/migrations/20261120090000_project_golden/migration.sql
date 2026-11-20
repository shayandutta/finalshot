-- golden test films (pnpm golden) stay out of Recent projects and Films lists
ALTER TABLE "Project" ADD COLUMN "golden" BOOLEAN NOT NULL DEFAULT false;
