/**
 * Place packs (docs/WORKFLOWS_PLAN.md §4d): what makes a place read as THAT place within one second, as data. The
 * planner gets the pack's rules (transitionBlock), keyframe prompts get the fingerprint + realism rules, and the
 * realism checks (Phase 6: trafficSide, signageText, crowdSanity) read their rules FROM the pack, never from hardcoded
 * Tokyo values. Hand-written packs (tokyo.ts) are the gold examples; Phase 6c generates packs for any place in the same
 * shape (placeResearch) and a hand-written pack wins when present.
 */
import { z } from "zod";

export const PlaceTypeSchema = z.object({
  id: z.string().min(1).max(40),
  name: z.string().min(1).max(80),
  /** words in the user's text that pick this place type ("crossing", "alley", "shibuya") */
  keywords: z.array(z.string().min(1).max(40)).max(16),
  /** the place fingerprint: one prompt fragment (architecture, layout, the 2-3 specifics, the life) */
  fingerprint: z.string().min(20).max(600),
  /** the light this place type has at its default time */
  light: z.string().max(240).optional(),
  /** a wide is how this place is revealed (the planner's establishing shot) */
  revealShot: z.string().max(240).optional(),
});
export type PlaceType = z.infer<typeof PlaceTypeSchema>;

export const PlacePackSchema = z.object({
  id: z.string().min(1).max(40),
  /** "Tokyo", "a Moroccan souk", "the Moon" */
  name: z.string().min(1).max(80),
  /** words that select this pack ("tokyo", "shibuya", "japan") */
  keywords: z.array(z.string().min(1).max(40)).min(1).max(24),
  /** "photo" (a real place) or "cgi" (an impossible one: the Moon, a fantasy city) */
  medium: z.enum(["photo", "cgi"]).default("photo"),
  placeTypes: z.array(PlaceTypeSchema).min(1).max(8),
  traffic: z.object({
    /** the side of the road traffic drives on; null = no road traffic (a souk, the Moon) */
    side: z.enum(["left", "right"]).nullable(),
    vehicles: z.array(z.string().max(120)).max(8),
    rules: z.array(z.string().max(200)).max(6).default([]),
  }),
  signage: z.object({
    /** the writing system of the signs ("Japanese (kanji, kana)") */
    script: z.string().max(80),
    /** generic shop words the signs may say: never brands */
    words: z.array(z.string().max(40)).max(16),
    rules: z.array(z.string().max(200)).max(6).default([]),
  }),
  crowd: z.object({ who: z.string().max(240), movement: z.string().max(240), clothing: z.string().max(240) }),
  light: z.array(z.string().max(200)).max(6),
  streetFurniture: z.array(z.string().max(80)).max(12),
  weatherVariants: z.array(z.object({ id: z.string().max(30), text: z.string().max(240) })).max(4).default([]),
  camera: z.array(z.string().max(200)).max(6),
  /** what would look wrong here (the realism checks and the negative prompt read it) */
  negatives: z.array(z.string().max(120)).max(16),
  /** "hand" = a gold pack written by a person; "generated" = placeResearch (Phase 6c) */
  source: z.enum(["hand", "generated"]).default("hand"),
});
export type PlacePack = z.infer<typeof PlacePackSchema>;
