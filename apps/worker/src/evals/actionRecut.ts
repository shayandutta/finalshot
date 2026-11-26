/**
 * Action motion item R: re-cut an existing film with the action edit (contact-aware cuts + the hit sound in file mode), $0.
 *   pnpm action:recut <projectId>
 *   pnpm action:recut --files a.mp4 b.mp4 ...   (any clips on disk; no DB / storage; before.mp4 + after.mp4)
 * Needs Postgres + MinIO up (it never starts them); reads only, writes out/action/<projectId>/ (film.mp4,
 * film.edl.txt, edl.json, report.json, contacts.png). No jobs, no nodes, no paid call.
 */
import { createPrisma, createStorage, loadEnv } from "@frameloop/db";
import { parseRecutArgs, recut, recutFiles } from "./recut";

async function main() {
  const argv = process.argv.slice(2);
  const at = argv.indexOf("--files");
  if (at >= 0) {
    const r = await recutFiles(argv.slice(at + 1).filter((a) => !a.startsWith("--")));
    console.log(`contacts: ${r.contacts.length ? r.contacts.map((c) => `${c.shotId} @ ${c.filmSec.toFixed(2)} s${c.hero ? " (hero)" : ""}`).join(", ") : "none"}`);
    console.log(`wrote:\n${r.files.map((f) => `  ${f}`).join("\n")}`);
    return;
  }
  const { projectId } = parseRecutArgs(process.argv.slice(2));
  loadEnv();
  const env = process.env as Record<string, string | undefined>;
  const need = ["DATABASE_URL", "S3_ENDPOINT", "S3_BUCKET", "S3_ACCESS_KEY", "S3_SECRET_KEY"].filter((k) => !env[k]);
  if (need.length) throw new Error(`missing env: ${need.join(", ")} (the recut reads the project from Postgres and MinIO)`);
  const prisma = createPrisma();
  try {
    const r = await recut({ prisma, storage: createStorage(env as never) }, projectId);
    console.log(`contacts: ${r.contacts.length ? r.contacts.map((c) => `${c.shotId} @ ${c.filmSec.toFixed(2)} s${c.hero ? " (hero)" : ""}`).join(", ") : "none"}`);
    console.log(`wrote:\n${r.files.map((f) => `  ${f}`).join("\n")}`);
  } finally {
    await prisma.$disconnect().catch(() => undefined);
  }
}
main().catch((e) => { console.error(`action:recut failed: ${(e as Error).message}`); process.exit(1); });
