import { z } from "zod";

/**
 * A2.5 video reference input: what the analyzer extracts from a reference video, and the role the
 * user gives it. STRUCTURE copies shot count, sizes, durations, pacing and camera moves onto the
 * user's idea; STYLE copies the look (palette, light, lens feel) as locks; MOTION copies each
 * shot's camera move. Never people's likeness, logos, brand names or on-screen text.
 */
// WORKFLOWS_PLAN §4e-2: "world_a" = the user's own real clip of world A (the transition film): its audio is the voice track
export const REF_VIDEO_ROLES = ["structure", "style", "motion", "world_a"] as const;
export type RefVideoRole = (typeof REF_VIDEO_ROLES)[number];
export const REF_VIDEO_MAX_SEC = 120;
export const REF_VIDEO_MAX_BYTES = 200 * 1024 * 1024;

export const RefVideoShotSchema = z.object({
  index: z.number().int().min(0),
  start: z.number(), end: z.number(), durationSec: z.number(),
  cameraMove: z.enum(["static", "pan", "tilt", "dolly_in", "dolly_out", "handheld"]),
  motion: z.object({ dx: z.number(), dy: z.number(), zoom: z.number(), jitter: z.number() }),
  size: z.enum(["wide", "medium", "close", "over_shoulder"]).optional(),
  subject: z.string().max(200).optional(), // generic ("a young woman", "a red car"): never a name, logo or text
  action: z.string().max(300).optional(),
  light: z.string().max(200).optional(),
});
export type RefVideoShot = z.infer<typeof RefVideoShotSchema>;

export const ReferenceVideoAnalysisSchema = z.object({
  version: z.literal(1),
  durationSec: z.number(), width: z.number(), height: z.number(),
  shots: z.array(RefVideoShotSchema),
  pacing: z.array(z.number()), // each shot's length / the mean length
  palette: z.array(z.string()), // hex
  look: z.object({ palette: z.string(), light: z.string(), lens: z.string() }).optional(),
});
export type ReferenceVideoAnalysis = z.infer<typeof ReferenceVideoAnalysisSchema>;

/** What the vision model returns for a batch of shots (first + last frame each). */
export const RefShotDescriptionsSchema = z.object({
  shots: z.array(z.object({
    index: z.number().int().min(0),
    size: z.enum(["wide", "medium", "close", "over_shoulder"]),
    subject: z.string().min(1).max(200),
    action: z.string().min(1).max(300),
    light: z.string().min(1).max(200),
  })),
});
export const RefLookSchema = z.object({ palette: z.string().min(1).max(200), light: z.string().min(1).max(200), lens: z.string().min(1).max(200) });

/** The planner's view of a reference video in its role (a <REFERENCE_VIDEO> block). */
export function referenceVideoBrief(a: ReferenceVideoAnalysis, role: RefVideoRole): string {
  if (role === "world_a") return `The user's own REAL clip of world A (${a.durationSec.toFixed(0)} s): world A is this real footage, not generated. Plan ONE world-A shot that is this clip (the person talking to the camera or phone in their real room; describe the room exactly as the clip shows it), ending on the switch; every later shot is world B. Their voice in the clip is the film's voice track: it carries on across the switch.`;
  const shots = a.shots.map((s) => `${s.index + 1}. ${s.durationSec.toFixed(1)} s, ${s.size ?? "?"}${s.cameraMove !== "static" ? `, camera ${s.cameraMove.replace("_", " ")}` : ""}${role === "structure" && s.action ? `: ${s.action}` : ""}`);
  if (role === "structure") return [`A reference video for STRUCTURE (${a.shots.length} shots in ${a.durationSec.toFixed(0)} s). Copy its shot count, shot sizes, the order of short and long shots (pacing) and its camera moves onto the user's idea, shot for shot. Never copy its people, logos, brands or on-screen text; the content comes from the user's idea.`, ...shots].join("\n");
  if (role === "motion") return [`A reference video for MOTION: give the user's shots these camera moves, in this order (cameraMove).`, ...a.shots.map((s) => `${s.index + 1}. ${s.cameraMove.replace("_", " ")}`)].join("\n");
  return `A reference video for STYLE: match its look as locks (kind "style"): palette ${a.look?.palette ?? a.palette.join(", ")}; light ${a.look?.light ?? "as in the reference"}; lens ${a.look?.lens ?? "as in the reference"}. Never copy its people, logos, brands or on-screen text.`;
}
