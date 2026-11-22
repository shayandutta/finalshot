import type { LlmClient } from "@frameloop/llm";
import { cutsSummary, type CutVerdict } from "@frameloop/shared";
import { cutFrameIndices, FILM_FPS, type Edl } from "../assembly/edl";
import { filmFramesAt } from "../assembly/measure";
import { judgeCuts, type CutInput } from "./judge";

/**
 * Editor pass §8 wired in (PHASE 4): "do the cuts feel continuous?", one judge call per cut on the last frame
 * of shot N and the first frame of shot N+1 as cut. OFF by default: CUT_CHECK=1 turns it on (it runs on the
 * judge client, Gemini, when enabled). Never fails a film: a failed check is recorded as skipped.
 */
export function cutCheckEnabled(env: Record<string, string | undefined>): boolean {
  return env.CUT_CHECK === "1";
}

/** What the plan says about each shot (from the session's plan, by plan id). */
export interface CutPlanShot { id: string; action?: string; camera?: string; endState?: string; timePasses?: boolean }

/**
 * The plain stitch as an EDL (every clip whole, hard cuts, no fades): the cut frames of a film the editor
 * pass did not cut. Each clip is round(duration × 24) film frames, as assembleFilm cuts it.
 */
export function plainEdl(shots: { id: string; durationSec: number }[]): Edl {
  return {
    entries: shots.map((s, i) => ({ shotId: s.id, inSec: 0, outSec: Math.max(1, Math.round(s.durationSec * FILM_FPS)) / FILM_FPS, cutIn: "hard" as const, reason: i === 0 ? "plain stitch" : "plain stitch: hard cut" })),
    fadeOutSec: 0,
    look: { heroShotId: shots.at(-1)?.id ?? "", grade: "none", grain: 0 },
  };
}

/** One judge input per cut: the plan's words for both shots + the two frames (pure). */
export function cutInputs(edl: Edl, plan: CutPlanShot[], frames: Buffer[], opts: { projectId?: string; model?: string } = {}): CutInput[] {
  const cuts = cutFrameIndices(edl);
  if (frames.length !== cuts.length * 2) throw new Error(`expected ${cuts.length * 2} cut frames, got ${frames.length}`);
  const shot = (id: string) => plan.find((s) => s.id === id);
  return cuts.map((c, i) => {
    const a = shot(c.from), b = shot(c.to);
    return {
      from: { id: c.from, action: a?.action ?? "", ...(a?.camera ? { camera: a.camera } : {}), ...(a?.endState ? { endState: a.endState } : {}) },
      to: { id: c.to, action: b?.action ?? "", ...(b?.camera ? { camera: b.camera } : {}) },
      ...(b?.timePasses ? { timePasses: true } : {}),
      last: frames[i * 2]!, first: frames[i * 2 + 1]!,
      ...(opts.projectId ? { projectId: opts.projectId } : {}),
      ...(opts.model ? { model: opts.model } : {}),
    };
  });
}

export interface CutCheckRecord {
  verdicts: CutVerdict[];
  summary: string; // "cuts continuous: k/n"
  cutFrom: "editor" | "plain"; // which cut was judged: the editor's EDL or the plain stitch
}

/** Judge every cut of a film (frames from the film itself, at cutFrameIndices). A 1-shot film has no cut: no call. */
export async function checkFilmCuts(llm: LlmClient, args: { film: Buffer; edl: Edl; plan: CutPlanShot[]; cutFrom: "editor" | "plain"; projectId?: string; model?: string }): Promise<CutCheckRecord> {
  const idx = cutFrameIndices(args.edl);
  if (!idx.length) return { verdicts: [], summary: cutsSummary([]).label, cutFrom: args.cutFrom };
  const frames = await filmFramesAt(args.film, idx.flatMap((c) => [c.last, c.first]));
  const verdicts = await judgeCuts(llm, cutInputs(args.edl, args.plan, frames, { projectId: args.projectId, model: args.model }));
  return { verdicts, summary: cutsSummary(verdicts).label, cutFrom: args.cutFrom };
}
