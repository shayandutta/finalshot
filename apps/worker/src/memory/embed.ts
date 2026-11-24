/**
 * Memory M2: embed every labelled ShotMemory row that has no vector yet (recipe text = craft fields + the action).
 * Vertex gemini-embedding-001, one ledger line per batch of 100. ~$0.15 per 1M tokens: the whole corpus is cents.
 *   pnpm --filter @frameloop/worker exec tsx src/memory/embed.ts [--dry]
 */
import { createPrisma, loadEnv } from "@frameloop/db";
import { createEmbedApi, EMBED_MODEL, embedCostUsd, embedTexts, ledgerPath, vertexFromEnv } from "@frameloop/llm";
import { recipeText, type ShotLook } from "@frameloop/shared";

async function main() {
  loadEnv();
  const dry = process.argv.includes("--dry");
  const prisma = createPrisma();
  const rows = await prisma.shotMemory.findMany({ where: { embedModel: null, label: { in: ["good", "bad"] } }, select: { jobId: true, look: true, spec: true } });
  const all = rows.map((r) => ({ r, text: recipeText(r.look as unknown as ShotLook, String(((r.spec ?? {}) as Record<string, unknown>).actionStart ?? "") || null) }));
  // a shot with no saved craft fields has no recipe to compare: it stays unembedded (and out of retrieval)
  const todo = all.filter((x) => x.text.trim());
  const texts = todo.map((x) => x.text);
  console.log(`${todo.length} rows to embed (${all.length - todo.length} skipped: no craft fields), estimate $${embedCostUsd(texts).toFixed(4)}`);
  if (dry || !todo.length) return prisma.$disconnect();
  const v = vertexFromEnv();
  if (!v) throw new Error("GEMINI_BACKEND is not vertex");
  const vecs = await embedTexts(await createEmbedApi(v), texts, { ledger: process.env.LEDGER ?? ledgerPath(), purpose: "memory_embed" });
  for (let i = 0; i < todo.length; i++) await prisma.shotMemory.update({ where: { jobId: todo[i]!.r.jobId }, data: { embedding: vecs[i]!, embedModel: EMBED_MODEL } });
  console.log(`embedded ${todo.length}`);
  await prisma.$disconnect();
}

main().catch((e) => { console.error(`embed failed: ${String((e as Error).message).slice(0, 300)}`); process.exit(1); });
