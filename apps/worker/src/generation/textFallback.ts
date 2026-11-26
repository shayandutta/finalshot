/**
 * Gap #12 (2026-11-26): in-picture text that is still wrong after the keyframe redraws never ships garbled. Only for
 * shots with a must-read line in spec.text whose read-back (textGate.ts) still fails after the last try; every other
 * shot is untouched (no record, no call, no ffmpeg). Deterministic: the choice depends on the plan and measurements only.
 *
 *  (a) composite: a near-static shot (planned camera move "static", no second move, not fast, no planned contact) whose
 *      wrong words were found by the read-back with a box: the planned words are composited in that box (a plate in the
 *      sign's own colour, the text in a contrast-checked colour, brand font) on the keyframe now and on the clip's frames
 *      at assembly (assembly/textFallback.ts), where the box's own motion is measured first; a box that moves falls
 *      back to (b).
 *  (b) caption: any other shot: ONE redraw that shows no legible writing (the planned text is dropped from the keyframe
 *      and video prompts), and the planned words go into a designed caption over the shot in the edit. A caption alone
 *      would still leave the garbled letters in the picture, so (b) includes the redraw.
 *  (c) no_text: the last resort, decided at assembly when the caption cannot be drawn (no font): the no-writing redraw
 *      only, noted on the job.
 * The decision is recorded on the keyframe job (request.textFallback) and what was applied on the film job
 * (request.textFallbacks).
 */
import { editDistance, labelMatch, type PlannedText, type ResolvedSpec, type TextPlace, type TextReading } from "@frameloop/shared";
import type { Deps } from "../deps";
import { isTextProblem, type TextGateResult } from "./textGate";

export type TextFallbackKind = "composite" | "caption" | "no_text";
/** A box as fractions (0-1) of the frame. */
export type FrameBox = { x: number; y: number; w: number; h: number };

export interface TextFallbackRecord {
  kind: TextFallbackKind;
  /** the must-read words that stayed wrong (what the composite / caption shows) */
  text: string[];
  where: TextPlace[];
  reason: string;
  /** composite: one box per wrong line, as the read-back gave it (drawn padded: padBox) */
  regions?: { text: string; box: FrameBox }[];
  plannedMove: string;
  intensity: string;
  tries: number;
  /** composite: the planned words were drawn onto the kept keyframe too */
  keyframeComposited?: boolean;
  /** caption: the redraw with no legible writing (kept only when its only problems are text) */
  noTextRedraw?: { kept: boolean; why: string; legibleLeft?: string[] };
  /** composite failed on the keyframe, or the no-text redraw was not kept: the garbled words may still show */
  garbledMayShow?: boolean;
}

/** The redraw line that asks for no legible writing at all (caption / no_text). */
export const NO_TEXT_LINE = " No legible writing anywhere in the picture: signs, labels and screens are blank, plain or turned away from the camera; no letters, no numbers, no logos.";

/**
 * The kept keyframe's text read-back still fails after the last try: kept (keepTextFlagged, or a best-of-2 / last-try
 * pick that passed) with a must-read text problem left. Pure.
 */
export const textStillWrong = (g: { ok: boolean; problems: string[] }): boolean => g.ok && g.problems.some(isTextProblem);

/** The planned camera says the frame holds still: composite is possible (the clip's box motion decides later). Pure. */
export function plannedNearStatic(spec: Pick<ResolvedSpec, "move" | "move2" | "intensity" | "contact">): boolean {
  return spec.move === "static" && !spec.move2 && spec.intensity !== "fast" && !spec.contact;
}

/** A read-back box [ymin, xmin, ymax, xmax] (0-1000) as a frame box, or undefined when it is not a usable box. Pure. */
export function textBox(box: readonly number[] | undefined): FrameBox | undefined {
  if (!box || box.length !== 4 || box.some((v) => !Number.isFinite(v))) return undefined;
  const [y0, x0, y1, x1] = box.map((v) => Math.min(1000, Math.max(0, v)) / 1000) as [number, number, number, number];
  if (x1 - x0 < 0.01 || y1 - y0 < 0.005) return undefined;
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

/** The box padded (the garbled letters' edges and the sign around them are covered), clamped to the frame. Pure. */
export function padBox(b: FrameBox, padX = 0.12, padY = 0.3): FrameBox {
  const dx = b.w * padX, dy = b.h * padY;
  const x = Math.max(0, b.x - dx), y = Math.max(0, b.y - dy);
  return { x, y, w: Math.min(1, b.x + b.w + dx) - x, h: Math.min(1, b.y + b.h + dy) - y };
}

const norm = (t: string) => t.toUpperCase().replace(/[^A-Z0-9]+/g, " ").trim();

/** The must-read lines the reading gets wrong (labelMatch not exact). Pure. */
export function wrongMustRead(planned: readonly PlannedText[], reading: TextReading | undefined): PlannedText[] {
  const read = (reading?.items ?? []).map((i) => i.text).join(" ");
  return planned.filter((t) => t.mustRead && labelMatch(t.text, read).status !== "exact");
}

/** Where the read-back saw the wrong version of a planned line: the closest read item (by letters) that has a box (unpadded). Pure. */
export function regionOf(planned: PlannedText, reading: TextReading | undefined): FrameBox | undefined {
  const want = norm(planned.text);
  let best: { d: number; box: FrameBox } | undefined;
  for (const item of reading?.items ?? []) {
    const box = textBox(item.box);
    if (!box) continue;
    const d = editDistance(want, norm(item.text));
    // close enough to be the same line misspelled (at most half its letters off)
    if (d <= Math.max(2, Math.floor(want.length / 2)) && (!best || d < best.d)) best = { d, box };
  }
  return best?.box;
}

/** Choose the fallback for a keyframe whose must-read text stayed wrong (no I/O). Pure. */
export function chooseTextFallback(spec: Pick<ResolvedSpec, "text" | "move" | "move2" | "intensity" | "contact">, reading: TextReading | undefined, tries: number): TextFallbackRecord | undefined {
  const wrong = wrongMustRead(spec.text ?? [], reading);
  if (!wrong.length) return undefined;
  const base = { text: wrong.map((t) => t.text), where: [...new Set(wrong.map((t) => t.where))], plannedMove: spec.move2 ? `${spec.move}+${spec.move2}` : spec.move, intensity: spec.intensity, tries };
  const regions = wrong.map((t) => ({ text: t.text, box: regionOf(t, reading) }));
  if (plannedNearStatic(spec) && regions.every((r) => r.box)) {
    return { kind: "composite", ...base, regions: regions.map((r) => ({ text: r.text, box: r.box! })), reason: "near-static shot (planned static camera) and the read-back found the wrong words: the planned words are composited in their place" };
  }
  const why = !plannedNearStatic(spec) ? `the camera moves (planned ${base.plannedMove}, ${spec.intensity})` : "the read-back could not place the wrong words (no box)";
  return { kind: "caption", ...base, reason: `${why}: redrawn with no legible writing, the planned words go in a designed caption in the edit` };
}

/** The node with its planned text taken out of the prompts (the keyframe redraw and the video of a caption shot). */
export function withoutPlannedText<N extends { params: unknown }>(node: N): N {
  const p = (node.params ?? {}) as { spec?: ResolvedSpec };
  if (!p.spec?.text?.length) return node;
  return { ...node, params: { ...p, spec: { ...p.spec, text: [] } } };
}

/** The video of a caption shot is made without the planned words when its keyframe was redrawn with no writing. Pure. */
export const textDroppedBy = (rec: TextFallbackRecord | undefined): boolean => !!rec && rec.kind !== "composite" && !!rec.noTextRedraw?.kept;

type StepGate = { ok: boolean; hard: boolean; problems: string[]; warnings: string[]; text?: TextGateResult };

/**
 * The keyframe step after the last try (generation/processor.ts): nothing unless the must-read text is still wrong.
 * composite -> the planned words drawn on the kept keyframe; caption -> one redraw with no legible writing, kept when its
 * only problems are text. Never throws for its own work (a failed composite keeps the frame, noted); quota and network
 * errors from the redraw pass through (the job waits, as for any redraw).
 */
export async function keyframeTextFallback<O extends { bytes: Buffer }, G extends StepGate>(x: {
  spec: ResolvedSpec | undefined;
  picked: { out: O; gate: G };
  tries: number;
  redrawWithoutText: () => Promise<{ out: O; gate: G }>;
  composite: (frame: Buffer, regions: NonNullable<TextFallbackRecord["regions"]>) => Promise<Buffer>;
}): Promise<{ out: O; gate: G; record?: TextFallbackRecord }> {
  const { spec, picked } = x;
  if (!spec?.text?.some((t) => t.mustRead) || !textStillWrong(picked.gate) || picked.gate.text?.unchecked) return picked;
  const rec = chooseTextFallback(spec, picked.gate.text?.reading, x.tries);
  if (!rec) return picked;
  if (rec.kind === "composite") {
    try {
      const bytes = await x.composite(picked.out.bytes, rec.regions!);
      rec.keyframeComposited = true;
      return { out: { ...picked.out, bytes }, gate: { ...picked.gate, warnings: [...picked.gate.warnings, `in-picture text: the planned words composited in place (${rec.text.join(", ")})`] }, record: rec };
    } catch (err) {
      rec.keyframeComposited = false;
      rec.garbledMayShow = true;
      rec.reason += `; the keyframe composite failed (${(err as Error).message.slice(0, 160)}): the clip is composited at assembly`;
      return { ...picked, record: rec };
    }
  }
  const redraw = await x.redrawWithoutText();
  const onlyText = !redraw.gate.hard && redraw.gate.problems.every(isTextProblem);
  const legibleLeft = (redraw.gate.text?.reading?.items ?? []).map((i) => i.text).filter(Boolean);
  if (redraw.gate.ok || onlyText) {
    rec.noTextRedraw = { kept: true, why: "redrawn with no legible writing", ...(legibleLeft.length ? { legibleLeft } : {}) };
    if (legibleLeft.length) rec.garbledMayShow = true;
    return { out: redraw.out, gate: { ...redraw.gate, ok: true, problems: [], warnings: [...redraw.gate.warnings.filter((w) => !/^in-picture text/.test(w)), `in-picture text: redrawn with no legible writing; "${rec.text.join('", "')}" goes in a caption in the edit`] }, record: rec };
  }
  rec.noTextRedraw = { kept: false, why: `the no-writing redraw failed its check: ${redraw.gate.problems.filter((p) => !isTextProblem(p)).join("; ").slice(0, 300)}` };
  rec.garbledMayShow = true;
  return { ...picked, record: rec };
}

type FallbackPrisma = Pick<Deps["prisma"], "edge" | "job">;

/** The text fallback recorded on a shot's keyframe job (the latest succeeded one), for its video and the film. */
export async function keyframeTextFallbackOf(prisma: FallbackPrisma, videoNodeId: string): Promise<TextFallbackRecord | undefined> {
  const kf = (await prisma.edge.findFirst({ where: { toNodeId: videoNodeId, from: { type: "shot_keyframe" } }, select: { fromNodeId: true } }))?.fromNodeId;
  if (!kf) return undefined;
  const job = await prisma.job.findFirst({ where: { nodeId: kf, status: "succeeded" }, orderBy: { createdAt: "desc" }, select: { request: true } });
  const rec = (job?.request as { textFallback?: TextFallbackRecord } | null)?.textFallback;
  return rec && typeof rec === "object" && typeof rec.kind === "string" ? rec : undefined;
}

/** request.textFallback on the keyframe job (merged into what is there). */
export async function recordTextFallback(prisma: FallbackPrisma, jobId: string, rec: TextFallbackRecord): Promise<void> {
  const cur = (await prisma.job.findUnique({ where: { id: jobId }, select: { request: true } }))?.request as Record<string, unknown> | null;
  await prisma.job.update({ where: { id: jobId }, data: { request: { ...(cur ?? {}), textFallback: rec } as never } });
}
