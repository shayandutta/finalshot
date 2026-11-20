-- A2.5: "flow ok?" y/n per golden idea; a flow rating may exist before the 1-5 rating
ALTER TABLE "GoldenRating" ALTER COLUMN "rating" DROP NOT NULL;
ALTER TABLE "GoldenRating" ADD COLUMN "flowOk" BOOLEAN;
