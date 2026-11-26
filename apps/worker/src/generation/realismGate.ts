/**
 * WORKFLOWS_PLAN Phase 6: the realism checks in the keyframe gate, for presets that list them (the transition film):
 * crowdSanity, trafficSide, signageText. One blind vision read per check, then code decides from the place pack
 * (packages/shared realismCheck.ts). A malformed judge reply never crashes the job: it becomes a SOFT problem (the frame
 * may be redrawn once, and can still be picked as the last resort). Quota errors pass through (the job waits).
 * Cost: one Flash judge call per check, ~$0.003-0.005 each (NOT MEASURED).
 * Gap #17: the shot's planned surreal elements (`surreal`) take out of a reading what they explain (planned clones, wings,
 * a ghost through a wall, a flying bus); recorded as `planned`. The judge itself stays blind to the plan.
 */
import { z } from "zod";
import { CROWD_CHECK_SYSTEM, crowdCheckPrompt, LlmOutputError, SIGNAGE_CHECK_SYSTEM, signageCheckPrompt, TRAFFIC_CHECK_SYSTEM, trafficCheckPrompt, type LlmClient } from "@frameloop/llm";
import { crowdProblems, plannedCrowdReading, plannedTrafficReading, signageProblems, trafficProblems, type CrowdReading, type PlacePack, type RealismCheckId, type SignageReading, type SurrealLike, type TrafficReading } from "@frameloop/shared";

const n = z.number().int().min(0).max(1000);
export const CrowdReadingSchema = z.object({ people: n, mergedBodies: n, extraLimbs: n, smearedFaces: n, clones: n, intersecting: n });
export const TrafficReadingSchema = z.object({ roadVisible: z.boolean(), movingVehicles: n, drivingSide: z.enum(["left", "right", "mixed", "unclear", "none"]), vehicles: z.array(z.string().max(120)).max(8) });
export const SignageReadingSchema = z.object({ signs: z.array(z.object({
  text: z.string().max(200), script: z.enum(["latin", "japanese", "chinese", "korean", "arabic", "devanagari", "cyrillic", "other"]),
  nearCamera: z.boolean(), readsAsWords: z.boolean(), brand: z.string().max(80).nullable(),
})).max(30) });

export const REALISM_PURPOSE: Record<RealismCheckId, string> = { crowdSanity: "crowd_check", trafficSide: "traffic_check", signageText: "signage_check" };

export type RealismResult = {
  check: RealismCheckId;
  problems: string[];
  reading?: CrowdReading | TrafficReading | SignageReading;
  model?: string;
  /** the judge's reply could not be read (soft problem raised instead) */
  unreadable?: true;
  /** gap #17: what the shot's planned impossible elements explained in the reading (taken out before deciding) */
  planned?: string[];
}

/** A soft problem for a reply the gate could not read (matches isSoftProblem: "<check> doesn't match the plan"). */
export const unreadableProblem = (c: RealismCheckId) => `${c === "signageText" ? "signage" : c === "crowdSanity" ? "crowd check" : "traffic check"} doesn't match the plan: the ${c} check could not read this frame (malformed judge reply); redraw once`;

export async function runRealismCheck(llm: LlmClient, check: RealismCheckId, args: { frame: Buffer; pack?: PlacePack; projectId?: string; model?: string; surreal?: readonly SurrealLike[] }): Promise<RealismResult> {
  const common = { purpose: REALISM_PURPOSE[check], images: [{ mimeType: "image/png", data: args.frame }], ...(args.projectId ? { projectId: args.projectId } : {}), ...(args.model ? { model: args.model } : {}) };
  try {
    if (check === "crowdSanity") {
      const { value, model } = await llm.structured(CrowdReadingSchema, { ...common, system: CROWD_CHECK_SYSTEM, prompt: crowdCheckPrompt() });
      const p = plannedCrowdReading(value, args.surreal ?? []);
      return { check, reading: value, model, problems: crowdProblems(p.reading), ...(p.planned.length ? { planned: p.planned } : {}) };
    }
    if (check === "trafficSide") {
      const { value, model } = await llm.structured(TrafficReadingSchema, { ...common, system: TRAFFIC_CHECK_SYSTEM, prompt: trafficCheckPrompt() });
      const p = plannedTrafficReading(value, args.surreal ?? []);
      return { check, reading: value, model, problems: args.pack ? trafficProblems(p.reading, args.pack) : [], ...(p.planned.length ? { planned: p.planned } : {}) };
    }
    const { value, model } = await llm.structured(SignageReadingSchema, { ...common, system: SIGNAGE_CHECK_SYSTEM, prompt: signageCheckPrompt() });
    return { check, reading: value, model, problems: signageProblems(value, args.pack) };
  } catch (err) {
    // a reply that never parsed (after the repair loop): soft, never a crash; anything else (quota, network) passes through
    if (err instanceof LlmOutputError) return { check, problems: [unreadableProblem(check)], unreadable: true };
    throw err;
  }
}

/** The shot's realism checks, in parallel. */
export async function checkRealism(llm: LlmClient, checks: RealismCheckId[], args: { frame: Buffer; pack?: PlacePack; projectId?: string; model?: string; surreal?: readonly SurrealLike[] }): Promise<RealismResult[]> {
  return Promise.all(checks.map((c) => runRealismCheck(llm, c, args)));
}
