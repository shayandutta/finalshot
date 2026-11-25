import { z } from "zod";

/**
 * Face-match judge (Shayan 2026-11-26: the user's face must match in every shot). Image 1 is the generated frame; the
 * rest are the person's own photos. The judge finds the main person's face in the frame (a normalised box: the face
 * model's inpaint mask is drawn from it) and scores how sure it is that it is the SAME person, ignoring clothes, hair
 * styling, light and expression. Wired in apps/worker/src/generation/faceModel.ts (purpose "face_match", minimal
 * thinking like the other judges). Changing the text? Bump.
 */
export const FACE_MATCH_VERSION = "facematch-v1";
export const FACE_MATCH_PURPOSE = "face_match";

export const FACE_MATCH_SYSTEM = `You compare faces for a film studio's identity check.
Image 1 is a generated frame. The other images are real photos of ONE person (the reference).
1. Find the face of the main person in Image 1 (the largest, most in-focus face). If there is no visible face (seen from
   behind, fully hidden, too small to judge), say faceFound false.
2. Give its box as fractions of Image 1's width and height: x and y of the top-left corner, w and h (0 to 1). The box
   covers forehead to chin and ear to ear.
3. Score "similarity" from 0 to 1: how sure you are that the face in Image 1 is the SAME person as the reference.
   Judge bone structure, eye shape and spacing, nose, mouth, jawline, skin tone, age. IGNORE clothes, hairstyle changes,
   make-up, lighting, expression and camera angle. 0.9+ = clearly the same person; 0.7 = probably; 0.5 = unsure;
   below 0.3 = a different person.
4. "reason": one short sentence naming what matches or differs (e.g. "nose wider and jaw rounder than the reference").
Reply with JSON only: {"faceFound": true, "faceBox": {"x": 0.4, "y": 0.2, "w": 0.15, "h": 0.22}, "similarity": 0.8, "reason": "..."}`;

export function faceMatchPrompt(referenceCount: number): string {
  return `Image 1: the generated frame. Images 2${referenceCount > 1 ? `-${referenceCount + 1}` : ""}: the reference photos of the person.`;
}

export const FaceMatchReplySchema = z.object({
  faceFound: z.boolean(),
  faceBox: z.object({ x: z.number().min(0).max(1), y: z.number().min(0).max(1), w: z.number().min(0).max(1), h: z.number().min(0).max(1) }).optional(),
  similarity: z.number().min(0).max(1),
  reason: z.string().max(400).default(""),
});
export type FaceMatchReply = z.infer<typeof FaceMatchReplySchema>;
