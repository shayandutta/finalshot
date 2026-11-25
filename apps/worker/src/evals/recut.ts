/**
 * Action motion item R (docs/ACTION_MOTION_PLAN.md): re-cut an existing film's clips with the action edit at $0.
 * Reads ONLY: the project's final_film node and its shot videos (same order rules as the assembly job), each shot's
 * keyframe and the latest plan (editShots), the clips from storage. Then editFilm with the impact effects on, no music,
 * no finisher, no judge. Never creates jobs, nodes or spend; writes only under out/action/<projectId>/.
 * The CLI is actionRecut.ts (`pnpm action:recut <projectId>`); this file holds its testable parts.
 */
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { promisify } from "node:util";
import type { PrismaClient, Storage } from "@frameloop/db";
import { findUp } from "@frameloop/providers";
import { type FilmContact, videoSizeFor } from "@frameloop/shared";
import { entryFrames, FILM_FPS, formatEdl, type Edl } from "../assembly/edl";
import { editFilm } from "../assembly/editor";
import { filmFramesAt } from "../assembly/measure";
import { editShots, splitBridges, withBridges } from "../assembly/processor";
import { soundMix } from "../assembly/sound";
import { probeVideo } from "../media/frames";

const run = promisify(execFile);

/** `<projectId>` (the first argument that is not a flag). Throws a usage line when missing. Pure. */
export function parseRecutArgs(argv: string[]): { projectId: string } {
  const projectId = argv.find((a) => !a.startsWith("-"));
  if (!projectId) throw new Error("usage: pnpm action:recut <projectId>");
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(projectId)) throw new Error(`not a project id: ${projectId}`);
  return { projectId };
}

/** out/action/<projectId> at the repo root (where pnpm-workspace.yaml is). */
export function recutDir(projectId: string, cwd = process.env.INIT_CWD ?? process.cwd()): string {
  const ws = findUp("pnpm-workspace.yaml", cwd);
  return join(ws ? dirname(ws) : resolve(cwd), "out", "action", projectId);
}

/** Contact-sheet frame offsets around each contact, in film frames (24 fps): the wind-up, the hit, the hold, the after. */
export const SHEET_OFFSETS = [-6, -3, -1, 0, 1, 3, 6] as const;

/** One row of film frame indices per contact (clamped to the film). Pure. */
export function sheetFrames(contacts: Pick<FilmContact, "filmSec">[], totalFrames: number, offsets: readonly number[] = SHEET_OFFSETS): number[][] {
  return contacts.map((c) => {
    const at = Math.round(c.filmSec * FILM_FPS);
    return offsets.map((o) => Math.max(0, Math.min(totalFrames - 1, at + o)));
  });
}

/** The shot videos in film order, as the assembly job orders them (params.shotOrder first, then by creation). Pure. */
export function orderShots<N extends { id: string; createdAt: Date; params: unknown }>(inputs: N[], filmParams: { shotOrder?: string[]; onlyOrdered?: boolean }): { shots: N[]; bridges: N[] } {
  const { shots: all, bridges } = splitBridges(inputs);
  const shots = all.filter((s) => !filmParams.onlyOrdered || (filmParams.shotOrder ?? []).includes(s.id)).sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
  const order = (filmParams.shotOrder ?? []).filter((id) => shots.some((s) => s.id === id));
  return { shots: [...order.map((id) => shots.find((s) => s.id === id)!), ...shots.filter((s) => !order.includes(s.id))], bridges };
}

/** A clear message when a service is down (the recut needs Postgres and MinIO; it never starts them). */
export function serviceDown(service: "database (Postgres)" | "storage (MinIO)", err: unknown): Error {
  const msg = (err as Error)?.message?.split("\n").find((l) => l.trim()) ?? String(err);
  return new Error(`${service} not reachable: ${msg.slice(0, 200)}. Start the stack (pnpm dev:supervised, or the docker services) and run the recut again; nothing was written.`);
}

async function withTimeout<T>(p: Promise<T>, ms: number, what: string): Promise<T> {
  let t: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([p, new Promise<T>((_, rej) => { t = setTimeout(() => rej(new Error(`${what} timed out after ${ms / 1000} s`)), ms); })]);
  } finally { if (t) clearTimeout(t); }
}

export interface RecutResult { dir: string; edl: Edl; files: string[]; contacts: FilmContact[] }

/** The re-cut itself (read-only on the DB and storage). */
export async function recut(deps: { prisma: PrismaClient; storage: Storage }, projectId: string, log: (s: string) => void = console.log): Promise<RecutResult> {
  const { prisma, storage } = deps;
  await withTimeout(prisma.$queryRaw`SELECT 1`, 10_000, "database check").catch((err) => { throw serviceDown("database (Postgres)", err); });
  const project = await prisma.project.findUnique({ where: { id: projectId }, select: { aspect: true } });
  if (!project) throw new Error(`no project ${projectId}`);
  const node = await prisma.node.findFirst({ where: { projectId, type: "final_film" }, orderBy: { createdAt: "desc" } });
  if (!node) throw new Error(`project ${projectId} has no final film node: make the film first`);
  const inputs = (await prisma.edge.findMany({ where: { toNodeId: node.id }, include: { from: true } })).map((e) => e.from);
  const { shots, bridges } = orderShots(inputs, node.params as { shotOrder?: string[]; onlyOrdered?: boolean });
  if (!shots.length) throw new Error("the final film has no shot videos connected");
  const missing = shots.find((s) => s.status !== "succeeded" || !s.outputKey);
  if (missing) throw new Error(`shot video ${missing.planKey ?? missing.id} is ${missing.status}${missing.outputKey ? "" : " (no clip)"}: the recut only uses finished clips`);
  const clips = await Promise.all(shots.map((s) => storage.get(s.outputKey!))).catch((err) => { throw serviceDown("storage (MinIO)", err); });
  const probes = await Promise.all(clips.map(probeVideo));
  const edit = await editShots(deps, projectId, shots, clips, probes.map((p) => p.audio));
  if ("skipped" in edit) throw new Error(`cannot re-cut: ${edit.skipped}`);
  const made = await Promise.all(bridges.filter((b) => b.status === "succeeded" && b.outputKey).map(async (b) => ({ from: (b.params as { bridge: { from: string } }).bridge.from, clip: await storage.get(b.outputKey!) })));
  const live = shots.find((s) => s.modelId !== "still:ffmpeg");
  const size = videoSizeFor(project.aspect, live?.modelId);
  log(`re-cutting ${shots.length} shots (${size.width}x${size.height}), ACTION_FX on, no music / finisher / judge: $0`);
  const r = await editFilm(withBridges(edit, made).shots, { size, structure: edit.structure, actionFx: true });
  const dir = recutDir(projectId);
  await mkdir(dir, { recursive: true });
  const files = [join(dir, "film.mp4"), join(dir, "film.edl.txt"), join(dir, "edl.json"), join(dir, "report.json")];
  await writeFile(files[0]!, r.film);
  await writeFile(files[1]!, formatEdl(r.edl) + "\n");
  await writeFile(files[2]!, JSON.stringify(r.edl, null, 2));
  const contacts = r.edl.contacts ?? [];
  await writeFile(files[3]!, JSON.stringify({ projectId, at: new Date().toISOString(), shots: shots.map((s) => s.planKey ?? s.id), contacts, photosensitivity: r.photosensitivity ?? null, actionShots: edit.shots.filter((s) => s.contact).map((s) => s.id) }, null, 2));
  if (contacts.length) {
    const sheet = join(dir, "contacts.png");
    await contactSheet(r.film, sheetFrames(contacts, entryFrames(r.edl).total), sheet);
    files.push(sheet);
  } else log("no contacts in this film (no planned contact and no fast shot): no contact sheet");
  return { dir, edl: r.edl, files, contacts };
}

/** One row per contact (SHEET_OFFSETS frames around it), 320 px per frame. */
export async function contactSheet(film: Buffer, rows: number[][], out: string): Promise<void> {
  const tmp = await mkdtemp(join(tmpdir(), "frameloop-sheet-"));
  try {
    const pngs = await filmFramesAt(film, rows.flat());
    for (const [k, png] of pngs.entries()) await writeFile(join(tmp, `f${String(k).padStart(4, "0")}.png`), png);
    await run("ffmpeg", ["-hide_banner", "-loglevel", "error", "-y", "-framerate", "1", "-i", join(tmp, "f%04d.png"), "-vf", `scale=320:-2,tile=${rows[0]!.length}x${rows.length}:padding=4:color=black`, "-frames:v", "1", out]);
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
}

/**
 * File mode (`pnpm action:recut --files a.mp4 b.mp4 ...`): re-cut any clips on disk (Wan, Veo, a downloaded take), no
 * DB or storage. Pass ACTION clips only: each clip is one shot in the given order, treated as a contact shot (the
 * contact time is measured), its keyframe = its first frame. Writes a BEFORE cut (today's edit: no contact, no effects) and
 * an AFTER cut (contact cuts + impact effects + contact hit sound) side by side under out/action/files-<stamp>/. $0.
 */
export async function recutFiles(paths: string[], opts: { shotSec?: number; outDir?: string; log?: (s: string) => void } = {}): Promise<{ dir: string; files: string[]; contacts: FilmContact[] }> {
  const log = opts.log ?? console.log;
  if (!paths.length) throw new Error("usage: pnpm action:recut --files <clip.mp4> [<clip.mp4> ...]");
  const clips = await Promise.all(paths.map((p) => readFile(resolve(p))));
  const probes = await Promise.all(clips.map(probeVideo));
  const keyframes = await Promise.all(clips.map((c) => filmFramesAt(c, [0]).then((f) => f[0]!)));
  const first = probes[0]!;
  const size = { width: first.width - (first.width % 2), height: first.height - (first.height % 2) };
  const shotSec = opts.shotSec ?? 3;
  const shots = (action: boolean) => clips.map((clip, i) => ({ id: `s${i + 1}`, plannedSec: Math.min(shotSec, Math.max(1, Math.floor(probes[i]!.duration * 2) / 2 - 0.5)),
    clip, keyframe: keyframes[i]!, hasAudio: probes[i]!.audio, ...(i === clips.length - 1 ? { payoff: true } : {}), ...(action ? { intensity: "fast" as const, contact: { what: "the hit" } } : {}) }));
  const dir = opts.outDir ?? recutDir(`files-${new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19)}`);
  await mkdir(dir, { recursive: true });
  const env = { ...process.env, AMBIENCE_FALLBACK: process.env.AMBIENCE_FALLBACK ?? "silence" };
  const mix = (film: Buffer, edl: Edl) => soundMix(film, edl, { plan: null, keyOf: () => null, env }).then((m) => m.film, (err: Error) => { log(`sound mix skipped: ${err.message.slice(0, 200)}`); return film; });
  log(`BEFORE: today's edit of ${clips.length} clips (${size.width}x${size.height}), $0`);
  const before = await editFilm(shots(false), { size });
  log("AFTER: contact cuts + impact effects + contact hit sound, $0");
  const after = await editFilm(shots(true), { size, actionFx: true });
  const files = [join(dir, "before.mp4"), join(dir, "after.mp4"), join(dir, "after.edl.txt"), join(dir, "report.json")];
  await writeFile(files[0]!, await mix(before.film, before.edl));
  await writeFile(files[1]!, await mix(after.film, after.edl));
  await writeFile(files[2]!, formatEdl(after.edl) + "\n");
  const contacts = after.edl.contacts ?? [];
  await writeFile(files[3]!, JSON.stringify({ clips: paths, at: new Date().toISOString(), contacts, photosensitivity: after.photosensitivity ?? null }, null, 2));
  if (contacts.length) {
    const sheet = join(dir, "contacts.png");
    await contactSheet(after.film, sheetFrames(contacts, entryFrames(after.edl).total), sheet);
    files.push(sheet);
  } else log("no contact found in these clips: no contact sheet");
  return { dir, files, contacts };
}
