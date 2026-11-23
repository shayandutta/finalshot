/**
 * Memory M1: human ratings of takes (1-5 "would I post this?") -> ShotRating. The approver's own words go in the note.
 *   pnpm --filter @frameloop/worker exec tsx src/memory/rate.ts <jobId> <1-5> "note"
 *   pnpm --filter @frameloop/worker exec tsx src/memory/rate.ts --seed      # the approver's feedback on The Thaw
 */
import { createPrisma, loadEnv } from "@frameloop/db";

/** The approver's feedback on "The Thaw" (chat, 2026-11-23), quoted or closely paraphrased; one row per take. */
export const THAW_SEED: { jobId: string; rating: number; note: string }[] = [
  { jobId: "cmwtijmz900erun3cjvdeptpu", rating: 5, note: "s4 clip: 'the most real one, i just love it, this is the standard we need to follow'" },
  { jobId: "cmwthot1q0058un3c4p5t73pd", rating: 5, note: "s4 keyframe (birch close-up) behind the standard clip" },
  { jobId: "cmwtijng000f3un3cp5mdwdr2", rating: 2, note: "s2 clip v1: 'looks ai and not natural', camera smooth right-to-left (should be a little jerky), face washed, running clipped" },
  { jobId: "cmwtijm2h00elun3c2l8sxhbf", rating: 2, note: "s3 clip v1: lake appears out of nowhere, face is AI-like" },
  { jobId: "cmwtijnyn00faun3c6u98dhk0", rating: 3, note: "s5 clip v1: 'great' but a cut in the middle and a sudden drone motion" },
  { jobId: "cmwtijnck00exun3c5vmdcog5", rating: 2, note: "s1 clip: 'make the first clip more real'; drone footage gets in" },
  { jobId: "cmwtjueqt00roun3c2mt7z8te", rating: 2, note: "s2 clip v2: 'running isnt happening', make it go away" },
  { jobId: "cmwtjuep800riun3cynzgyjqj", rating: 2, note: "s3 clip v2: 'i dont like' the view" },
  { jobId: "cmwthot2c005eun3c5arg1mde", rating: 2, note: "s1 keyframe v1: 'feels a little ai'" },
  { jobId: "cmwthw9hy007wun3c2bgo99t7", rating: 2, note: "s5 keyframe v1: 'even this last shot looks ai' (postcard look)" },
  { jobId: "cmwtkwb9s013bun3c61kxpljj", rating: 4, note: "s1 clip v3: film accepted ('ok thats cool')" },
  { jobId: "cmwtkwb9h0135un3cydavvn84", rating: 4, note: "s2 clip v3 (boat wide): film accepted ('ok thats cool')" },
  { jobId: "cmwtkwb8m012zun3cpp1cbv0r", rating: 4, note: "s3 clip v3 (boat side): film accepted ('ok thats cool')" },
];

async function main() {
  loadEnv();
  const prisma = createPrisma();
  const args = process.argv.slice(2);
  const rows = args[0] === "--seed" ? THAW_SEED : [{ jobId: args[0] ?? "", rating: Number(args[1]), note: args.slice(2).join(" ") }];
  try {
    for (const r of rows) {
      if (!r.jobId || !Number.isInteger(r.rating) || r.rating < 1 || r.rating > 5) throw new Error("usage: rate.ts <jobId> <1-5> \"note\" | --seed");
      const data = { rating: r.rating, note: r.note.slice(0, 500), by: "approver" };
      await prisma.shotRating.upsert({ where: { jobId: r.jobId }, create: { jobId: r.jobId, ...data }, update: data });
    }
    console.log(`rated ${rows.length} take(s)`);
  } finally {
    await prisma.$disconnect();
  }
}

if (process.argv[1]?.endsWith("rate.ts")) main().catch((e) => { console.error(`rate failed: ${String((e as Error).message).slice(0, 300)}`); process.exit(1); });
