import { z } from "zod";
import { surrealAppears, surrealText, type Surreal } from "./world";

/**
 * Gap #17 (docs/GAPS_1126_PLAN.md): the clip-level check that a planned mid-shot impossible event (`surrealAppears`:
 * wings sprout, the box turns into a bird, a door appears in the wall) actually happens in the clip. The keyframe is the
 * instant BEFORE it (the keyframe prompts leave it out), so only the clip can show it. The judge sees frames before and
 * after the planned moment and says, per frame, whether the described thing has happened in that frame (blind: it is
 * never told when it should happen); code decides (surrealVerdict). A "missing" event is one SOFT problem for the
 * retake / best-of decision, never a failed film. Pure.
 */

/** Where in the clip the event is planned (no planned time exists on the shot: the middle). NOT MEASURED: a start value. */
export const SURREAL_PLANNED_AT = 0.5;
/** The frames the judge sees, as fractions of the clip: two before the planned moment, two after. NOT MEASURED. */
export const SURREAL_FRAME_FRACTIONS = [0.1, 0.3, 0.7, 0.9] as const;

/** The planned events of a shot (its spec's surreal elements that HAPPEN during the shot), or [] (a living still: none). */
export function surrealEventsToCheck(plan: { motion?: string; spec?: { surreal?: Surreal[] } }): Surreal[] {
  if (plan.motion === "ambient") return [];
  return (plan.spec?.surreal ?? []).filter(surrealAppears);
}

/** E1, E2, ... with the judge's label ("wings: sprout from her back"). */
export const surrealItems = (events: readonly Surreal[]) => events.map((s, i) => ({ id: `E${i + 1}`, label: surrealText(s) }));

const yn = z.enum(["yes", "no", "unclear"]);
export const SurrealCheckReplySchema = z.object({
  frames: z.array(z.object({ note: z.string() })).min(1),
  items: z.array(z.object({ id: z.string(), happened: z.array(yn).min(1), reason: z.string() })),
});
export type SurrealCheckReply = z.infer<typeof SurrealCheckReplySchema>;

/** Repair check: one entry per frame, one item per event, one answer per frame per item. */
export function checkSurrealReply(reply: SurrealCheckReply, items: readonly { id: string }[], frames: number): string[] {
  const out: string[] = [];
  if (reply.frames.length !== frames) out.push(`"frames" needs exactly ${frames} entries, one per image`);
  for (const it of items) {
    const r = reply.items.find((x) => x.id === it.id);
    if (!r) out.push(`"items" is missing "${it.id}": answer every item`);
    else if (r.happened.length !== frames) out.push(`item "${it.id}": "happened" needs exactly ${frames} entries, one per image`);
  }
  return out;
}

export type SurrealEventVerdict = "happened" | "missing" | "already_there" | "unclear";

/**
 * Pure: one event's verdict from its per-frame answers. `before` = how many of the frames come before the planned
 * moment. happened = shown after the moment and not already in the first frame; already_there = shown in every frame
 * from the first (the keyframe drew it: the event never happens, recorded only); missing = every frame after the moment
 * reads "no"; anything else unclear.
 */
export function surrealVerdict(happened: readonly ("yes" | "no" | "unclear")[], before: number): SurrealEventVerdict {
  const pre = happened.slice(0, before), post = happened.slice(before);
  if (happened.length && happened.every((h) => h === "yes")) return "already_there";
  if (post.some((h) => h === "yes") && pre[0] !== "yes") return "happened";
  if (post.length && post.every((h) => h === "no")) return "missing";
  return "unclear";
}
