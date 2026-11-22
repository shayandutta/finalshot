/**
 * Re-finish a film whose finishing failed, from what is stored (the assembled film + the editor's EDL + the
 * clips' frame rates). Paid: one Modal finish call (cents); the caller appends the spend ledger line.
 *   pnpm --filter @frameloop/worker exec tsx src/golden/refinishFilm.ts --project <id> [--copy <dir>]
 * Refuses when the film was already finished. The un-finished film is kept at rawFilmKey (as assembly does).
 */
import { mkdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { createPrisma, createStorage, loadEnv } from "@frameloop/db";
import { clipTiming, edlSegments, finishFilm, finishOptions, finisherFromEnv, rawFilmKey } from "../assembly/finish";
import type { Edl } from "../assembly/edl";
import { logger } from "../logger";

const argv = process.argv.slice(2);
const flag = (n: string) => { const i = argv.indexOf(`--${n}`); return i >= 0 ? argv[i + 1] : undefined; };

async function main() {
  loadEnv();
  const prisma = createPrisma();
  const storage = createStorage(process.env as never);
  const projectId = flag("project")!;
  const node = await prisma.node.findFirst({ where: { projectId, type: "final_film", outputKey: { not: null } } });
  if (!node) throw new Error("no finished final_film node");
  const job = await prisma.job.findFirst({ where: { nodeId: node.id, status: "succeeded" }, orderBy: { createdAt: "desc" } });
  const request = (job?.request ?? {}) as { edl?: Edl; finish?: { applied?: boolean } };
  if (request.finish?.applied) throw new Error("this film is already finished");
  if (!request.edl) throw new Error("no EDL on the film's job: cannot rebuild the segments");
  const shots = (await prisma.edge.findMany({ where: { toNodeId: node.id }, include: { from: true } })).map((e) => e.from);
  const fps = new Map<string, number>();
  for (const s of shots) fps.set(s.planKey ?? s.id, (await clipTiming(await storage.get(s.outputKey!))).fps);
  const segments = edlSegments(request.edl, fps);
  if (!segments) throw new Error("a shot in the EDL has no clip");
  const film = await storage.get(node.outputKey!);
  console.log(`film ${film.length} bytes, ${segments.length} segments, ${segments.reduce((n, s) => n + s.frames, 0)} frames`);
  const t0 = Date.now();
  const r = await finishFilm(film, segments, { enabled: true, finisher: finisherFromEnv(process.env), logger, options: finishOptions(process.env) });
  if (!r.record?.applied) throw new Error(`finishing failed again: ${r.record?.reason}`);
  const rawKey = rawFilmKey(node.outputKey!);
  await storage.put(rawKey, film, "video/mp4");
  await storage.put(node.outputKey!, r.film, "video/mp4");
  await prisma.job.update({ where: { id: job!.id }, data: { request: { ...(job!.request as object), finish: { ...r.record, rawKey, refinishedAt: new Date().toISOString() } } as object } });
  const dir = flag("copy");
  if (dir) {
    const out = resolve(process.env.INIT_CWD ?? process.cwd(), dir);
    await mkdir(out, { recursive: true });
    await writeFile(join(out, "film-finished.mp4"), r.film);
  }
  console.log(JSON.stringify({ usd: r.record.usd, seconds: r.record.seconds, size: r.record.size, wallSec: Math.round((Date.now() - t0) / 1000), rawKey }));
  await prisma.$disconnect();
}
main().catch((e) => { console.error((e as Error).message); process.exit(1); });
