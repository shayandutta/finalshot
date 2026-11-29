import { z } from "zod";

/**
 * Harness 1129 item 2 (PROMPT_RETAKE=1, off by default; docs/HARNESS_1129.md): the VISTA-style retake. When a clip
 * fails its judge, the rewriter gets the judge's faults and the shot's plan and returns a revised MOTION description
 * (the shot_video node's editable `motionPrompt`) plus a few things to avoid. It never writes a model prompt itself:
 * the revised action goes back through the same per-model builders as every take (packages/shared modelPrompts.ts
 * compileKlingPrompt / compileSeedancePrompt, compileVideoPrompt for Wan, compileVeoPrompt), so each model's own prompt
 * rules hold, and the avoid terms join the spec's negatives (Kling's negative field, Seedance's inline "No ...").
 * Changing the text? Bump the version (stored on the take's record).
 */
export const PROMPT_REWRITE_VERSION = "prompt-rewrite-v1";

/** What the rewriter is told about the model its words go to (the builder still shapes the final prompt). */
export const REWRITE_FAMILY_NOTES: Record<string, string> = {
  kling: "Kling (image-to-video): the image IS the scene; write only the subject and its movement, then the background's movement, in 2-5 short simple sentences. No scene, wardrobe or lens description.",
  seedance: "Seedance: subject and action first, in plain sentences; describe only the motion. No sound or camera lines (they are added for you).",
  veo: "Veo: one clear sentence or two about what happens, physical and concrete.",
  wan: "Wan: one or two plain sentences about what happens, physical and concrete; short beats in time order.",
};

export const PROMPT_REWRITE_SYSTEM = `You rewrite the ACTION line of one shot of a film so the next video take avoids the faults
a judge found in the last take. The action line says what happens in the shot; code turns it into the video model's
prompt (camera words, pace, negatives and the model's own form are added for you).

Rules:
- Keep the SAME shot: the same people and things, the same place, the same story beat and the same end state.
  Do not add people, animals, objects or camera moves; do not drop what the plan needs to happen.
- Steer away from each fault with concrete physical wording: who moves which body part, how far, how fast, where the
  hands and feet are, what stays still. Prefer fewer, simpler motions to complex ones (fewer chances to break).
- For a body that changed or split: keep it whole and in view, slow its turns, avoid it crossing behind others.
- For a missing action: state it first, plainly, with its start and end positions.
- No names that are not in the plan. No quality words ("cinematic", "4k", "masterpiece"). No camera instructions.
- avoid: at most 4 short things that must not appear (each at most 6 words), e.g. "extra fingers", "hand through
  the table". Only things the faults show.
- action at most 60 words. why: one sentence, at most 25 words, naming the faults addressed.
Reply with JSON only: {"action": "...", "avoid": ["..."], "why": "..."}`;

export interface RewriteInput {
  /** the action line the last take was made from (the node's motionPrompt, else the plan's action) */
  action: string;
  cameraMove?: string;
  intensity?: string;
  durationSec?: number;
  /** the model family the prompt is built for (kling, seedance, veo, wan) */
  family?: string;
  /** the judge's faults (timestamped when VIDEO_JUDGE=1), else its problem lines */
  faults: { type?: string; start?: number; end?: number; severity?: string; what: string; fix?: string }[];
}

export function promptRewritePrompt(input: RewriteInput): string {
  const note = input.family ? REWRITE_FAMILY_NOTES[input.family] : undefined;
  const faults = input.faults.slice(0, 12).map((f, i) => {
    const t = f.start !== undefined ? ` at ${f.start.toFixed(1)}${f.end !== undefined && f.end - f.start >= 0.05 ? `-${f.end.toFixed(1)}` : ""} s` : "";
    return `${i + 1}. ${f.type ? `${f.type.replace(/_/g, " ")}` : "problem"}${f.severity ? ` (${f.severity})` : ""}${t}: ${f.what}${f.fix ? ` Judge's hint: ${f.fix}` : ""}`;
  });
  return [
    `The action line of the last take: ${input.action.trim().slice(0, 600)}`,
    ...(input.cameraMove ? [`Planned camera move (kept, do not write it): ${input.cameraMove.replace(/_/g, " ")}.`] : []),
    ...(input.intensity ? [`Planned pace: ${input.intensity}.`] : []),
    ...(input.durationSec ? [`The clip is ${input.durationSec} s long.`] : []),
    ...(note ? [`The video model: ${note}`] : []),
    "Faults the judge found in the last take:",
    ...(faults.length ? faults : ["1. problem: the take failed its check (no details)"]),
  ].join("\n");
}

export const PromptRewriteReplySchema = z.object({
  action: z.string().min(1).max(500),
  avoid: z.array(z.string().min(1).max(60)).max(4),
  why: z.string().min(1).max(250),
});
export type PromptRewriteReply = z.infer<typeof PromptRewriteReplySchema>;

/** Repair-loop rule: a real rewrite (not the same line back), no quality words. */
export function checkPromptRewrite(reply: PromptRewriteReply, previous: string): string[] {
  const norm = (t: string) => t.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
  const out: string[] = [];
  if (norm(reply.action) === norm(previous)) out.push(`"action" is the same as the last take's line; rewrite it to avoid the faults`);
  if (/\b(cinematic|masterpiece|4k|8k|ultra[- ]?realistic|award[- ]winning)\b/i.test(reply.action)) out.push(`"action" has quality words; describe only what happens`);
  if (reply.action.split(/\s+/).length > 70) out.push(`"action" is over 60 words`);
  return out;
}

/**
 * The pairwise pick between two takes of one clip (VISTA's pairwise tournament, best of 2): the judge sees take A and
 * take B (whole videos, or frames of each when video cannot go) and the plan, and says which one a viewer would keep.
 */
export const CLIP_PICK_VERSION = "clip-pick-v1";
export const CLIP_PICK_SYSTEM = `You compare TWO generated takes of the same shot and pick the one to keep in the film.
Judge, in this order: broken bodies (a body that changes kind, splits, merges, gains or loses limbs), a face or
outfit that changes, physics breaks (passing through things, floating, sliding), the planned action happening,
visual artifacts, then how natural the motion looks. A take with a broken body always loses to one without.
Describe each take in at most 25 words first, then pick. Reply with JSON only:
{"a": "...", "b": "...", "pick": "A", "reason": "..."}`;

export function clipPickPrompt(input: { action: string; known?: { a: string[]; b: string[] }; framesPerTake?: number }): string {
  const how = input.framesPerTake ? `Images 1-${input.framesPerTake} are frames of take A in time order; images ${input.framesPerTake + 1}-${2 * input.framesPerTake} are frames of take B.` : "The first video is take A, the second video is take B.";
  const known = input.known ? [`Problems already found in take A: ${input.known.a.join("; ") || "none"}.`, `Problems already found in take B: ${input.known.b.join("; ") || "none"}.`] : [];
  return [how, `Planned action: ${input.action.trim().slice(0, 400)}.`, ...known].join("\n");
}

export const ClipPickReplySchema = z.object({
  a: z.string().min(1).max(300),
  b: z.string().min(1).max(300),
  pick: z.enum(["A", "B"]),
  reason: z.string().min(1).max(200),
});
export type ClipPickReply = z.infer<typeof ClipPickReplySchema>;
