import { z } from "zod";

/**
 * Harness 1129 item 1 (VIDEO_JUDGE=1, off by default; docs/HARNESS_1129.md): the NATIVE-VIDEO clip judge. The whole
 * clip (with its sound when it has any) goes to the judge chain as one video part instead of 5 sampled frames, and the
 * judge lists timestamped faults in a strict schema. It replaces only the clip-over-time call (clipCheck.ts, clip-v1);
 * the continuity call against the references stays on frames. Same rule as clip-v1: no reference images and no
 * character names to anchor on; the planned action and camera move are given so a missed action can be named.
 * Changing the text? Bump the version: it is part of the clip check's cache key and stored verdict.
 */
export const VIDEO_JUDGE_VERSION = "video-judge-v1"; // v1: whole clip (+ audio), faults with type, start/end s, severity hard/soft, fix hint

export const VIDEO_FAULT_TYPES = [
  "body_morph", // a body changes kind over time: a head turns into another animal's, a person grows animal legs
  "body_break", // a body splits, merges with another, gains or loses a head or limb
  "identity_drift", // a face, hair or clothes change mid-clip
  "physics", // impossible motion: passing through solid things, floating, sliding feet, objects popping in or out
  "artifact", // warping, smearing, flicker, melting background, garbled writing
  "action_mismatch", // the planned action does not happen, or something else happens
  "camera_mismatch", // the camera does not do the planned move (or moves when it should stay still)
  "frozen", // the clip barely moves while it should
  "audio", // the sound glitches, cuts, or does not match what is seen (only when the clip has sound)
  "other",
] as const;
export type VideoFaultType = (typeof VIDEO_FAULT_TYPES)[number];

export const VideoFaultSchema = z.object({
  type: z.enum(VIDEO_FAULT_TYPES),
  start: z.number().min(0), // seconds into the clip
  end: z.number().min(0),
  severity: z.enum(["hard", "soft"]),
  what: z.string().min(1).max(160), // what is wrong, as seen
  fix: z.string().min(1).max(160), // a short hint for the next take's prompt
});
export const VideoJudgeReplySchema = z.object({
  /** what the clip shows, start to end, in at most 40 words (describe before judging) */
  description: z.string().min(1).max(400),
  hasSound: z.boolean(),
  faults: z.array(VideoFaultSchema).max(12),
});
export type VideoJudgeReply = z.infer<typeof VideoJudgeReplySchema>;

export const VIDEO_JUDGE_SYSTEM = `You check ONE generated video clip for faults. Watch the whole clip, and listen when it has sound.
Video models break things over time: a head slowly turns into another animal's head, one figure splits into two or two
melt into one, a person grows an extra limb, a face or outfit changes mid-clip, a hand passes through a table, feet
slide, things pop in or out, the background melts, the planned action never happens, the camera does something else,
the clip barely moves. Catching these is your job; passing a broken clip is the worst mistake.

Step 1. description: what the clip shows from start to end, in at most 40 words, in your own words.
Step 2. hasSound: true when the clip has a sound track you can hear, else false.
Step 3. faults: one entry per fault you SEE (or hear), in time order:
{"type": "...", "start": 1.2, "end": 2.0, "severity": "hard", "what": "...", "fix": "..."}
- type: body_morph, body_break, identity_drift, physics, artifact, action_mismatch, camera_mismatch, frozen, audio, other.
- start / end: seconds into the clip where the fault is visible (end >= start, within the clip's length).
- severity: "hard" when a viewer would notice it at once and the take should be redone (any body_morph or body_break,
  a changed face, an obvious physics break, the planned action missing); "soft" when it is minor or brief.
- what: what is wrong, as seen, at most 20 words. fix: what the next take's prompt should say to avoid it, at most
  20 words, written as a plain instruction about the motion (no camera jargon beyond the planned move).
- audio faults only when hasSound is true.
Names in the planned action are not evidence: judge only what the clip shows. No faults = an empty list.
Reply with JSON only: {"description": "...", "hasSound": false, "faults": [...]}`;

/** The request: the clip's length, whether it carries audio, and what was planned (action + camera move). */
export function videoJudgePrompt(input: { durationSec: number; audio: boolean; action?: string; cameraMove?: string }): string {
  return [
    `The video is one generated clip, ${input.durationSec.toFixed(2)} s long${input.audio ? ", with a sound track" : ", without sound"}.`,
    ...(input.action ? [`Planned action: ${input.action.trim().slice(0, 300)}.`] : []),
    ...(input.cameraMove ? [`Planned camera move: ${input.cameraMove.replace(/_/g, " ")}.`] : []),
    "Give every fault with its start and end second.",
  ].join("\n");
}

/** Repair-loop rule: every fault sits inside the clip (0.25 s slack) with end >= start; audio faults need sound. */
export function checkVideoJudgeReply(reply: VideoJudgeReply, durationSec: number): string[] {
  const out: string[] = [];
  const max = durationSec + 0.25;
  reply.faults.forEach((f, i) => {
    if (f.end < f.start) out.push(`faults[${i}]: "end" (${f.end}) is before "start" (${f.start})`);
    if (f.start > max || f.end > max) out.push(`faults[${i}]: the clip is ${durationSec.toFixed(2)} s long; "start" and "end" must be within it`);
    if (f.type === "audio" && !reply.hasSound) out.push(`faults[${i}]: an "audio" fault while "hasSound" is false`);
  });
  return out;
}
