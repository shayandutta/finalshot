import { checkPromptRewrite, CLIP_PICK_SYSTEM, CLIP_PICK_VERSION, ClipPickReplySchema, clipPickPrompt, PROMPT_REWRITE_SYSTEM, PROMPT_REWRITE_VERSION, PromptRewriteReplySchema, promptRewritePrompt, UnsupportedInputError, type LlmClient, type PromptRewriteReply, type RewriteInput } from "@frameloop/llm";
import { falVideoFamily } from "@frameloop/shared";
import type { ClipCheck } from "./processor";
import { faultLine } from "./videoJudge";

/**
 * Harness 1129 item 2 (docs/HARNESS_1129.md): PROMPT_RETAKE=1 (off by default), the VISTA-style retake. Today a failed
 * clip's retake changes only the seed. With the flag: the judge's faults (timestamped with VIDEO_JUDGE=1, else its
 * problem lines) and the shot's plan go to an LLM rewriter (prompt-rewrite-v1) that returns a revised ACTION line and
 * a few things to avoid; the retake is built from them through the SAME per-model prompt builders as every take
 * (the node's motionPrompt wins over the spec's action in compileKlingPrompt / compileSeedancePrompt /
 * compileVideoPrompt / compileVeoPrompt; the avoid terms join spec.negatives), so no model's prompt rules are copied
 * here. When two takes are both failed (retake) or tie on pass/fail (best-of-2), a pairwise judge (clip-pick-v1)
 * picks; its error falls back to the rule (betterTake). Never an extra take: the retake budget is unchanged.
 * A rewriter that fails (quota, invalid reply) leaves the retake as it is today (another seed, same prompt).
 */

export const promptRetakeOn = (env: Record<string, string | undefined> = process.env) => env.PROMPT_RETAKE === "1";

/** Max negatives kept on the spec after the rewriter's avoid terms are added (the plan allows 8; +4 at most). */
export const RETAKE_NEGATIVES_MAX = 12;

/** The model family a video adapter's prompt is built for (the rewriter's one-line hint). */
export function rewriteFamily(modelId: string): "kling" | "seedance" | "veo" | "wan" {
  return falVideoFamily(modelId) ?? (/veo/i.test(modelId) ? "veo" : "wan");
}

/** Pure: what the rewriter is told about the failed take: the video judge's faults, else every problem line. */
export function faultsOf(c: Pick<ClipCheck, "verdict" | "motion" | "motionJudge" | "contact" | "surreal">): RewriteInput["faults"] {
  const v = c.verdict;
  if (v.clip?.faults?.length) return v.clip.faults.map((f) => ({ type: f.type, start: f.start, end: f.end, severity: f.severity, what: f.what, fix: f.fix }));
  const out: RewriteInput["faults"] = [
    ...(v.clip?.hard ?? []).map((what) => ({ severity: "hard", what })),
    ...(v.clip?.soft ?? []).map((what) => ({ severity: "soft", what })),
  ];
  if (c.motion?.fail && c.motion.reason) out.push({ type: "frozen", severity: "hard", what: c.motion.reason });
  for (const n of c.motionJudge?.notes ?? []) out.push({ severity: "soft", what: n });
  if (c.contact?.verdict && !c.contact.verdict.landed) out.push({ type: "action_mismatch", severity: "soft", what: `the hit did not land: ${c.contact.verdict.reason}` });
  // red for another reason (identity, first frame, anatomy...): the verdict's own reason
  if (!out.length || (v.score === "red" && !(v.clip?.hard.length))) out.unshift({ severity: v.score === "red" ? "hard" : "soft", what: v.reason });
  return out.slice(0, 12);
}

/** What the rewriter needs from the shot_video node's params. */
export interface RetakePlan { motionPrompt?: string; action?: string; cameraMove?: string; durationSec?: number; spec?: { action?: string; move?: string; intensity?: string; negatives?: string[] } }

/** The action line the last take was made from: the node's editable motion prompt, else the plan's action. */
export const actionOf = (p: RetakePlan) => String(p.motionPrompt || p.spec?.action || p.action || "");

export async function rewriteVideoPrompt(llm: LlmClient, input: { plan: RetakePlan; faults: RewriteInput["faults"]; family?: string; projectId?: string }): Promise<{ reply: PromptRewriteReply; model: string }> {
  const action = actionOf(input.plan);
  const { value, model } = await llm.structured(PromptRewriteReplySchema, {
    purpose: "prompt_rewrite",
    system: PROMPT_REWRITE_SYSTEM,
    prompt: promptRewritePrompt({
      action, faults: input.faults,
      ...(input.plan.spec?.move ?? input.plan.cameraMove ? { cameraMove: input.plan.spec?.move ?? input.plan.cameraMove } : {}),
      ...(input.plan.spec?.intensity ? { intensity: input.plan.spec.intensity } : {}),
      ...(typeof input.plan.durationSec === "number" ? { durationSec: input.plan.durationSec } : {}),
      ...(input.family ? { family: input.family } : {}),
    }),
    projectId: input.projectId,
    check: (v) => checkPromptRewrite(v, action),
  });
  return { reply: value, model };
}

/**
 * Pure: the node params a rewritten take is built from: motionPrompt = the revised action (it wins over the spec's
 * action in every per-model builder), the avoid terms added to spec.negatives (deduped, capped). Nothing else changes.
 */
export function rewrittenParams(params: Record<string, unknown>, reply: Pick<PromptRewriteReply, "action" | "avoid">): Record<string, unknown> {
  const spec = params.spec as { negatives?: string[] } | undefined;
  const negatives = spec ? [...new Set([...(spec.negatives ?? []), ...reply.avoid.map((a) => a.trim()).filter(Boolean)])].slice(0, RETAKE_NEGATIVES_MAX) : undefined;
  return { ...params, motionPrompt: reply.action.trim(), ...(spec ? { spec: { ...spec, negatives } } : {}) };
}

/** What a take's record keeps about the prompt that made it (clipKept.prompts). */
export interface TakePrompt { take: 1 | 2; source: "plan" | "rewrite"; motionPrompt: string; avoid?: string[]; why?: string; model?: string; version?: string; error?: string }

/** The rewrite for the retake, or why there is none (the retake then changes only the seed, as today). Never throws. */
export async function retakePrompt(llm: LlmClient, input: { params: Record<string, unknown>; clip?: Pick<ClipCheck, "verdict" | "motion" | "motionJudge" | "contact" | "surreal">; fallbackReason: string; modelId: string; projectId?: string }): Promise<{ params?: Record<string, unknown>; record: TakePrompt }> {
  const plan = input.params as RetakePlan;
  const faults = input.clip ? faultsOf(input.clip) : [{ severity: "hard", what: input.fallbackReason }];
  try {
    const { reply, model } = await rewriteVideoPrompt(llm, { plan, faults, family: rewriteFamily(input.modelId), ...(input.projectId ? { projectId: input.projectId } : {}) });
    return { params: rewrittenParams(input.params, reply), record: { take: 2, source: "rewrite", motionPrompt: reply.action.trim(), avoid: reply.avoid, why: reply.why, model, version: PROMPT_REWRITE_VERSION } };
  } catch (err) {
    return { record: { take: 2, source: "plan", motionPrompt: actionOf(plan), error: `rewriter failed, seed-only retake: ${String((err as Error)?.message ?? err).slice(0, 200)}` } };
  }
}

/** Frames of each take for the pick when the video cannot go (start-ish, middle, end-ish). */
export const PICK_FRAMES = [0.2, 0.5, 0.85];

export interface ClipPick { take: 1 | 2; reason: string; model: string; path: "video" | "frames"; version: typeof CLIP_PICK_VERSION }

/**
 * The pairwise judge: take A (1) vs take B (2) on the judge chain (purpose "continuity"). Both whole videos when
 * VIDEO_JUDGE=1 and both fit the size cap, else PICK_FRAMES of each; a model that cannot take video -> frames.
 */
export async function pickClipTake(llm: LlmClient, input: {
  a: Buffer; b: Buffer; action: string; known?: { a: string[]; b: string[] }; projectId?: string; model?: string;
  video: boolean; maxBytes: number; frames: (video: Buffer, fractions: number[]) => Promise<Buffer[]>;
}): Promise<ClipPick> {
  const ask = async (images: { mimeType: string; data: Buffer }[], framesPerTake?: number) => llm.structured(ClipPickReplySchema, {
    purpose: "continuity",
    system: CLIP_PICK_SYSTEM,
    prompt: clipPickPrompt({ action: input.action, ...(input.known ? { known: input.known } : {}), ...(framesPerTake ? { framesPerTake } : {}) }),
    images,
    projectId: input.projectId,
    ...(input.model ? { model: input.model } : {}),
  });
  const done = (r: Awaited<ReturnType<typeof ask>>, path: ClipPick["path"]): ClipPick => ({ take: r.value.pick === "A" ? 1 : 2, reason: r.value.reason, model: r.model, path, version: CLIP_PICK_VERSION });
  if (input.video && input.a.length <= input.maxBytes && input.b.length <= input.maxBytes) {
    try {
      return done(await ask([{ mimeType: "video/mp4", data: input.a }, { mimeType: "video/mp4", data: input.b }]), "video");
    } catch (err) {
      if (!(err instanceof UnsupportedInputError)) throw err;
    }
  }
  const [fa, fb] = await Promise.all([input.frames(input.a, PICK_FRAMES), input.frames(input.b, PICK_FRAMES)]);
  return done(await ask([...fa, ...fb].map((data) => ({ mimeType: "image/png", data })), PICK_FRAMES.length), "frames");
}

/** Pure: a take's known problems for the pick prompt (the judge's lines, timestamped with VIDEO_JUDGE=1). */
export function knownProblems(c?: Pick<ClipCheck, "verdict">): string[] {
  if (!c) return [];
  const f = c.verdict.clip?.faults;
  return (f?.length ? f.map(faultLine) : [...(c.verdict.clip?.hard ?? []), ...(c.verdict.clip?.soft ?? [])]).slice(0, 6);
}
