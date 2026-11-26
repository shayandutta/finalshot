/**
 * Ads gap #9: the plan hook. `plan.graphics` = [{ afterShotId | atEnd, scene, transition }] (set by code / the planner
 * later) puts motion-graphics segments into the cut film: after a shot's cut (film time from the editor's EDL) or at the
 * end (before an editor end card; brand finishing adds the packshot / brand card after it). A plan without graphics:
 * nothing is read beyond the plan, the film Buffer is returned as is. Never fails the film: a failure is recorded on
 * job.request.graphics and the film goes on without the graphics.
 */
import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { planGraphicsOf, type BrandKit, type PlanGraphic } from "@frameloop/shared";
import type { Deps } from "../deps";
import { brandKitFor, type KitPrisma } from "./brand";
import type { Edl } from "./edl";
import { insertGraphicsTimed, probeMotionFilm, renderScene, type GraphicsInsert, type MotionRecord } from "./motion";
import { entrySpans } from "./sound";

const run = promisify(execFile);

/** outSec: where the segment sits in the film after insertion (before the title card / packshot are joined). */
export interface GraphicsRecord { inserted: (MotionRecord & { atSec: number; transition: PlanGraphic["transition"]; outSec?: [number, number] })[]; problems: string[]; kit?: string; sound?: string }

/** Film times of the plan's graphics (pure, tested). afterShotId needs the editor's EDL; atEnd goes before an end card. */
export function graphicsInserts(graphics: PlanGraphic[], edl: Pick<Edl, "entries"> | undefined, filmSec: number): { at: { atSec: number; graphic: PlanGraphic }[]; problems: string[] } {
  const at: { atSec: number; graphic: PlanGraphic }[] = [];
  const problems: string[] = [];
  const spans = edl ? entrySpans(edl as Edl) : [];
  for (const g of graphics) {
    if (g.atEnd) {
      const last = edl?.entries.length ? edl.entries.length - 1 : -1;
      const beforeCard = last > 0 && edl!.entries[last]!.kind === "end_card" ? spans[last - 1]!.cutAfter ?? spans[last]!.start : undefined;
      at.push({ atSec: Math.min(filmSec, beforeCard ?? filmSec), graphic: g });
      continue;
    }
    if (!edl) { problems.push(`graphic after ${g.afterShotId}: needs the editor's cut (EDITOR_PASS) to know where the shot ends; left out`); continue; }
    let i = -1;
    edl.entries.forEach((e, k) => { if (e.shotId === g.afterShotId && (!e.kind || e.kind === "bridge")) i = k; });
    if (i < 0) { problems.push(`graphic after ${g.afterShotId}: that shot is not in the cut; left out`); continue; }
    at.push({ atSec: Math.min(filmSec, spans[i]!.cutAfter ?? spans[i]!.end), graphic: g });
  }
  return { at, problems };
}

/** One frame of the film at `sec`, as PNG (the split scene's live footage: the shot the graphic follows). */
async function frameAt(film: string, sec: number, dir: string): Promise<Buffer> {
  const out = join(dir, `f${sec.toFixed(2)}.png`);
  await run("ffmpeg", ["-v", "error", "-y", "-ss", Math.max(0, sec).toFixed(3), "-i", film, "-frames:v", "1", out]);
  return readFile(out);
}

/** The film with the plan's graphics (none -> the same Buffer and a null record). */
export async function applyPlanGraphics(film: Buffer, plan: unknown, ctx: { edl?: Pick<Edl, "entries">; kit?: Pick<BrandKit, "colours" | "font"> | null; logo?: Buffer; bed?: Buffer } = {}): Promise<{ film: Buffer; record: GraphicsRecord | null }> {
  const { graphics, invalid } = planGraphicsOf(plan);
  if (!graphics.length) return { film, record: invalid ? { inserted: [], problems: [`plan.graphics invalid: ${invalid}`] } : null };
  const dir = await mkdtemp(join(tmpdir(), "graphics-"));
  try {
    const f = join(dir, "film.mp4");
    await writeFile(f, film);
    const m = await probeMotionFilm(f);
    const { at, problems } = graphicsInserts(graphics, ctx.edl, m.duration);
    const record: GraphicsRecord = { inserted: [], problems };
    const inserts: GraphicsInsert[] = [];
    for (const { atSec, graphic } of at) {
      // the split's live footage, and what a blur / liquid glass card (gap #13, glass v2) or a glass UI scene sits on: the shot the graphic follows
      const wantsFootage = graphic.scene.kind === "split" || graphic.scene.kind === "glass_ui" || (graphic.scene.kind === "card" && (graphic.scene.glass === "blur" || graphic.scene.glass === "liquid"));
      const footage = wantsFootage ? { file: await frameAt(f, atSec - 0.3, dir), still: true } : undefined;
      const r = await renderScene(graphic.scene, { width: m.width, height: m.height, fps: m.fps, audio: m.audio, kit: ctx.kit ?? null, ...(ctx.logo ? { logo: ctx.logo } : {}), ...(footage ? { footage } : {}) });
      inserts.push({ atSec, clip: r.clip, sec: r.record.sec, transition: graphic.transition });
      record.inserted.push({ ...r.record, atSec: Math.round(atSec * 1000) / 1000, transition: graphic.transition });
    }
    if (inserts.length && m.audio) record.sound = ctx.bed ? "music bed carried on" : "film's own sound before the insert, looped";
    if (!inserts.length) return { film, record };
    const done = await insertGraphicsTimed(film, inserts, ctx.bed ? { bed: ctx.bed } : {});
    done.ranges.forEach((r, i) => { record.inserted[i]!.outSec = r; });
    return { film: done.film, record };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/**
 * The processor's hook (after the finish / loudness / fps steps, before brand finishing): reads the plan; no graphics ->
 * the film untouched (one plan read, nothing else). Records what it did on job.request.graphics.
 */
export async function planGraphicsStep(deps: Pick<Deps, "prisma" | "storage" | "logger">, job: { id: string; projectId: string; request: unknown }, film: Buffer, edl: Edl | undefined, log: Pick<Deps["logger"], "info" | "warn">, bed?: Buffer): Promise<Buffer> {
  const session = await deps.prisma.quickstartSession.findFirst({ where: { projectId: job.projectId }, orderBy: { createdAt: "desc" }, select: { plan: true } });
  const plan = session?.plan ?? null;
  if (!planGraphicsOf(plan).graphics.length && !planGraphicsOf(plan).invalid) return film;
  let out = film;
  let record: GraphicsRecord;
  try {
    const brand = await brandKitFor(deps.prisma as unknown as KitPrisma, job.projectId);
    const logoKey = (plan as { brand?: { logoKey?: string } } | null)?.brand?.logoKey ?? brand?.logoKey;
    const logo = logoKey ? await deps.storage.get(logoKey) : undefined;
    const r = await applyPlanGraphics(film, plan, { ...(edl ? { edl } : {}), kit: brand?.kit ?? null, ...(logo ? { logo } : {}), ...(bed ? { bed } : {}) });
    out = r.film;
    record = { ...(r.record ?? { inserted: [], problems: [] }), ...(brand ? { kit: brand.kit.name } : {}) };
    log.info({ graphics: record.inserted.map((g) => `${g.kind}@${g.atSec}s`), problems: record.problems }, "motion graphics inserted");
  } catch (err) {
    record = { inserted: [], problems: [`graphics failed: ${(err as Error).message.slice(0, 300)}`] };
    log.warn({ reason: record.problems[0] }, "film goes on without its graphics");
  }
  const request = (job.request && typeof job.request === "object" && !Array.isArray(job.request) ? job.request : {}) as Record<string, unknown>;
  const next = { ...request, graphics: record };
  await deps.prisma.job.update({ where: { id: job.id }, data: { request: next as object } });
  job.request = next;
  return out;
}
