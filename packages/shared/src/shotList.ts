import { z } from "zod";
import { CAMERAS } from "./nodeTypes";

/** Quickstart output (SPEC §6.2): what the LLM must return for a script. */
const Entity = z.object({
  id: z.string().min(1).max(40),
  name: z.string().min(1).max(80),
  description: z.string().min(1).max(600),
});

export const ShotSchema = z.object({
  id: z.string().min(1).max(40),
  order: z.number().int().min(1),
  characterIds: z.array(z.string()),
  locationId: z.string().nullable(),
  action: z.string().min(1).max(600),
  camera: z.enum(CAMERAS),
  durationSec: z.number().int().min(3).max(8),
});

export const ShotListSchema = z.object({
  title: z.string().min(1).max(200),
  logline: z.string().max(500).optional(), // one or two sentences for the plan card
  characters: z.array(Entity).min(1).max(4),
  locations: z.array(Entity).min(1).max(3),
  shots: z.array(ShotSchema).min(3).max(10),
});

export type ShotList = z.infer<typeof ShotListSchema>;
export type Shot = z.infer<typeof ShotSchema>;

export const MAX_FILM_SECONDS = 60;

/**
 * Checks Zod cannot express (SPEC §6.2). Returns a list of problems; empty
 * means valid. These messages are fed back to the LLM in the repair loop,
 * so they are written as instructions it can act on.
 */
export function checkShotList(list: ShotList): string[] {
  const errors: string[] = [];
  const charIds = new Set(list.characters.map((c) => c.id));
  const locIds = new Set(list.locations.map((l) => l.id));

  const dupes = (ids: string[]) => ids.filter((id, i) => ids.indexOf(id) !== i);
  for (const [what, ids] of [["character", list.characters.map((c) => c.id)], ["location", list.locations.map((l) => l.id)], ["shot", list.shots.map((s) => s.id)]] as const) {
    for (const d of new Set(dupes([...ids]))) errors.push(`${what} id "${d}" is used more than once; ids must be unique`);
  }

  for (const shot of list.shots) {
    if (shot.characterIds.length === 0) errors.push(`shot ${shot.id} has no characters; every shot needs at least one character id`);
    for (const c of shot.characterIds) {
      if (!charIds.has(c)) errors.push(`shot ${shot.id} uses character id "${c}" which is not in characters`);
    }
    if (shot.locationId !== null && !locIds.has(shot.locationId)) {
      errors.push(`shot ${shot.id} uses location id "${shot.locationId}" which is not in locations (use null for none)`);
    }
  }

  const orders = list.shots.map((s) => s.order).sort((a, b) => a - b);
  if (orders.some((o, i) => o !== i + 1)) {
    errors.push(`shot "order" values must be unique and run 1..${list.shots.length} with no gaps (got ${orders.join(", ")})`);
  }

  const total = list.shots.reduce((sum, s) => sum + s.durationSec, 0);
  if (total > MAX_FILM_SECONDS) errors.push(`total duration is ${total}s; it must be at most ${MAX_FILM_SECONDS}s`);
  return errors;
}

/** HTTP bodies for Quickstart. The checkbox is required (SPEC_ADDENDUM A6). */
export const QuickstartBody = z.object({
  script: z.string().min(20, "write at least a couple of sentences").max(8000),
  fictional: z.literal(true, { error: "confirm that these characters are fictional" }),
});
export const ApproveBody = z.object({ shotList: ShotListSchema });
