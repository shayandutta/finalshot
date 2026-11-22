import { z } from "zod";
import type { ShotList } from "./shotList";

/**
 * Part D, Director mode (Shayan 2026-11-22): the keyframe storyboard is approved BEFORE any video.
 * Every shot's keyframe gets Approve / Redo; a shot video is only ever queued when its keyframe is approved
 * (Node.approved === true on the shot_keyframe node, an output that is current). "Animate approved shots" is
 * the only path to video. Approval is not part of the content hash, so approving never makes anything stale;
 * any new keyframe job clears it (a new image needs a new yes).
 */

/** The job error (and the UI's word) for jobs stopped by "Cancel film". */
export const CANCELLED_BY_USER = "cancelled by user";

type GateNode = { id?: string; type: string; status?: string; approved?: boolean | null };

/**
 * Why this node may not be queued (or run) yet because of the storyboard gate; null = it may.
 * Only shot videos are gated: each shot_keyframe input must be approved.
 */
export function keyframeGateReason(nodeType: string, parents: GateNode[]): string | null {
  if (nodeType !== "shot_video") return null;
  const keyframes = parents.filter((p) => p.type === "shot_keyframe");
  const open = keyframes.find((k) => k.approved !== true);
  return open ? "approve this shot's keyframe first (storyboard)" : null;
}

/** A keyframe the user may approve: it has a current image. */
export const canApproveKeyframe = (n: { type: string; status: string; outputKey?: string | null }) =>
  n.type === "shot_keyframe" && n.status === "succeeded" && !!n.outputKey;

/** A keyframe counts as approved only with a current image and the user's yes (a stale image needs a redo). */
export const keyframeApproved = (n: { status: string; approved?: boolean | null; outputKey?: string | null }) =>
  n.approved === true && n.status === "succeeded" && !!n.outputKey;

const IN_FLIGHT = new Set(["queued", "running", "waiting_quota"]);

export interface StoryboardNode { id: string; type: string; status: string; approved?: boolean | null; outputKey?: string | null; outputUrl?: string | null; planKey?: string | null }
export interface StoryboardShot {
  shotId: string;
  order: number;
  keyframe: StoryboardNode | null;
  video: StoryboardNode | null;
  /** approved with a current image */
  approved: boolean;
  /** Approve is offered (a current image, not yet approved) */
  canApprove: boolean;
  /** Redo is offered (nothing in flight for this keyframe) */
  canRedo: boolean;
  /** the image is being made */
  working: boolean;
  /** Animate would queue this shot's video now */
  animatable: boolean;
}

/**
 * The storyboard: plan shots in order, each with its keyframe and video node (matched by planKey, the plan's
 * shot id). Pure, so the card only renders it.
 */
export function storyboardView(plan: Pick<ShotList, "shots">, nodes: StoryboardNode[]) {
  const shots: StoryboardShot[] = [...plan.shots].sort((a, b) => a.order - b.order).map((s) => {
    const keyframe = nodes.find((n) => n.type === "shot_keyframe" && n.planKey === s.id) ?? null;
    const video = nodes.find((n) => n.type === "shot_video" && n.planKey === s.id) ?? null;
    const approved = !!keyframe && keyframeApproved(keyframe);
    const working = !!keyframe && IN_FLIGHT.has(keyframe.status);
    const videoBusyOrDone = !!video && (IN_FLIGHT.has(video.status) || video.status === "succeeded");
    return {
      shotId: s.id, order: s.order, keyframe, video, approved, working,
      canApprove: !!keyframe && canApproveKeyframe({ type: keyframe.type, status: keyframe.status, outputKey: keyframe.outputKey }) && keyframe.approved !== true,
      canRedo: !!keyframe && !working,
      animatable: approved && !!video && !videoBusyOrDone,
    };
  });
  const anyInFlight = nodes.some((n) => IN_FLIGHT.has(n.status));
  return {
    shots,
    approved: shots.filter((s) => s.approved).length,
    animatable: shots.filter((s) => s.animatable).length,
    total: shots.length,
    /** something of this project is queued or running: "Cancel film" is offered */
    anyInFlight,
  };
}

/** "Add location" on a shot card: the new place's fields (validated by the shared schema). */
export const NewLocationSchema = z.object({
  name: z.string().trim().min(1).max(80),
  description: z.string().trim().min(1).max(500),
  light: z.string().trim().max(300).optional(),
  interior: z.boolean().optional(),
});
export type NewLocation = z.infer<typeof NewLocationSchema>;

/**
 * A new location in the plan (its own id, l1, l2, ...), and `shotId` (if given) moved to it. The graph sync gives
 * it its own location_ref node, so it gets its own plate and goes through the same reference judge as every plate.
 */
export function addLocation<T extends Pick<ShotList, "locations" | "shots">>(plan: T, input: NewLocation, shotId?: string): { plan: T; locationId: string } {
  const loc = NewLocationSchema.parse(input);
  const ids = new Set(plan.locations.map((l) => l.id));
  let n = plan.locations.length + 1;
  while (ids.has(`l${n}`)) n++;
  const id = `l${n}`;
  const name = loc.name.replace(/:/g, " ").trim(); // ":" separates name and description in node params
  const location = { id, name, description: loc.description, ...(loc.light ? { light: loc.light } : {}), ...(loc.interior !== undefined ? { interior: loc.interior } : {}) };
  return {
    locationId: id,
    plan: { ...plan, locations: [...plan.locations, location], shots: plan.shots.map((s) => (s.id === shotId ? { ...s, locationId: id } : s)) },
  };
}
