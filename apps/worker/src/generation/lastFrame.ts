import { continuityLastFrameOn, LAST_FRAME_DRIFT } from "@frameloop/shared";
import type { Node } from "@frameloop/db";
import type { Deps } from "../deps";
import { editorPassEnabled } from "../assembly/editor";
import { lastSourceFrame, MAX_SHOT_SEC, PAYOFF_MAX_SEC, plainShotSec, shotWindow } from "../assembly/edl";
import { measureClip } from "../assembly/measure";
import { clipFrameAt } from "../media/frames";

/**
 * PHASE 4, the free continuity option (docs/EDITOR_PASS.md §7, behind CONTINUITY_LAST_FRAME=1): a shot that
 * continues the previous one has the edge previous shot_video -> its shot_keyframe (added by the API), and its
 * keyframe is drawn from that clip's TRIMMED last frame, as an extra reference image, plus its own references.
 *
 * "Trimmed" = the frame the cut really shows last:
 * - editor pass on: the end of shot N's editor window, cut on action (the same shotWindow the EDL uses);
 * - editor pass off (the plain stitch keeps the whole clip): the clip's last frame.
 * Graph + plan derived, never a param: params are hashed.
 */
export interface LastFrame {
  png: Buffer;
  shotId: string; // the previous shot (plan id, else node id)
  frame: number | "last"; // the source frame used
  atSec?: number; // the window end (editor pass on)
  source: "editor window end" | "clip last frame";
  reason: string;
}

/** The previous shot's video this keyframe continues from, when the flag is on and the edge is there. */
export function continuedVideo(parents: Pick<Node, "type" | "outputKey" | "status">[], env: Record<string, string | undefined> = process.env) {
  if (!continuityLastFrameOn(env)) return undefined;
  return parents.find((p) => p.type === "shot_video" && p.status === "succeeded" && !!p.outputKey);
}

export async function previousShotLastFrame(deps: Pick<Deps, "prisma" | "storage">, node: Pick<Node, "projectId" | "type">, parents: Node[], env: Record<string, string | undefined> = process.env): Promise<LastFrame | undefined> {
  if (node.type !== "shot_keyframe") return undefined;
  const video = continuedVideo(parents, env) as Node | undefined;
  if (!video) return undefined;
  const { prisma, storage } = deps;
  const clip = await storage.get(video.outputKey!);
  const shotId = video.planKey ?? video.id;
  const film = await prisma.node.findFirst({ where: { projectId: node.projectId, type: "final_film" }, select: { params: true } });
  const editorOn = editorPassEnabled(env as NodeJS.ProcessEnv, (film?.params as { editorPass?: boolean } | null)?.editorPass);
  const kf = editorOn ? (await prisma.edge.findFirst({ where: { toNodeId: video.id, from: { type: "shot_keyframe" } }, include: { from: true } }))?.from : undefined;
  if (!editorOn || !kf?.outputKey) {
    return { png: await clipFrameAt(clip, "last"), shotId, frame: "last", source: "clip last frame", reason: editorOn ? "editor pass on but the previous keyframe is missing: the clip's last frame" : "editor pass off: the plain stitch keeps the whole clip, so its last frame" };
  }
  // the same window the EDL will pick for shot N (its next shot continues it: cut on action)
  const check = await prisma.continuityResult.findFirst({ where: { nodeId: video.id }, orderBy: { createdAt: "desc" }, select: { criteria: true } });
  const last = (check?.criteria as { lastFrame?: number } | null)?.lastFrame;
  const m = await measureClip(clip, await storage.get(kf.outputKey), typeof last === "number" && last < LAST_FRAME_DRIFT);
  const clipSec = m.ssim.length / m.fps;
  const plannedSec = Number((video.params as { durationSec?: number }).durationSec ?? 5);
  // a non-hero shot's length is fixed by its own plan; the hero (payoff) takes the film's shortfall, which
  // needs every clip: its length here is an upper bound (PAYOFF_MAX_SEC), not the EDL's exact one
  const hero = plannedSec > MAX_SHOT_SEC;
  const sec = hero ? Math.min(PAYOFF_MAX_SEC, clipSec) : plainShotSec(plannedSec, clipSec);
  const w = shotWindow(m, sec, { cutOnAction: true });
  const frame = lastSourceFrame(w.outSec, m.fps);
  return { png: await clipFrameAt(clip, frame), shotId, frame, atSec: w.outSec, source: "editor window end", reason: `${w.reason}${hero ? "; payoff shot: window length is an upper bound" : ""}` };
}
