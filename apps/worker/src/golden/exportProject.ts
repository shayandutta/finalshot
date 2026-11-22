/**
 * Export one project's references, keyframes and clips (+ frames at 0/25/50/75/100%) for review and for
 * regression fixtures. Reads storage only; no model calls, $0.
 *   pnpm --filter @frameloop/worker exec tsx src/golden/exportProject.ts --project <id> --out <dir>
 */
import { execFile } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { createPrisma, createStorage, loadEnv } from "@frameloop/db";

const run = promisify(execFile);
const argv = process.argv.slice(2);
const flag = (n: string) => { const i = argv.indexOf(`--${n}`); return i >= 0 ? argv[i + 1] : undefined; };

async function main() {
  loadEnv();
  const prisma = createPrisma();
  const storage = createStorage(process.env as never);
  const out = resolve(process.env.INIT_CWD ?? process.cwd(), flag("out")!);
  await mkdir(out, { recursive: true });
  const nodes = await prisma.node.findMany({ where: { projectId: flag("project")!, outputKey: { not: null } }, orderBy: { createdAt: "asc" } });
  const count: Record<string, number> = {};
  for (const n of nodes) {
    const p = n.params as { shotId?: string } | null;
    const idx = (count[n.type] = (count[n.type] ?? 0) + 1);
    const base = `${n.type}-${p?.shotId ?? `sh${idx}`}`.replace(/^character_sheet-sh/, "ref-").replace(/^location_ref-sh/, "place-").replace(/^shot_keyframe-/, "kf-").replace(/^shot_video-/, "clip-").replace(/^final_film-sh1/, "film");
    const bytes = await storage.get(n.outputKey!);
    const ext = n.outputKey!.split(".").pop();
    const file = join(out, `${base}.${ext}`);
    await writeFile(file, bytes);
    if (n.type === "shot_video") {
      const { stdout } = await run("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", file]);
      const d = Number(stdout.trim());
      for (const pct of [0, 25, 50, 75, 100]) {
        const t = Math.max(0, Math.min(d - 0.05, (d * pct) / 100));
        await run("ffmpeg", ["-y", "-v", "error", "-ss", String(t), "-i", file, "-frames:v", "1", join(out, `${base}-f${pct}.png`)]);
      }
    }
    console.log(base, n.id, bytes.length);
  }
  await prisma.$disconnect();
}
void main();
