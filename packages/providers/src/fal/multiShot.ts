import { aspectOf, klingMultiPrompt, multiShotSupport, seedanceDims, seedanceMultiShotPrompt, seedanceUsd } from "@frameloop/shared";
import { PermanentError, type GenInput, type ProviderAdapter } from "../types";
import { FalMixAdapter } from "./mix";
import { KlingAdapter, klingUsd } from "./kling";
import { SeedanceAdapter } from "./seedance";

/**
 * GAPS_1126 #10 (MULTI_SHOT=1, off by default): ONE fal call for a group of 2-3 shots (packages/shared/src/multiShot.ts
 * decides the groups). The inputs are the members' own GenInputs in plan order (each with its spec, motion prompt,
 * retake note and planned seconds); only the FIRST input's keyframe is sent (the start image). Per model
 * (docs/research/PROMPTS_KLING_SEEDANCE.md §5):
 * - Kling 3 pro i2v: `multi_prompt` [{ prompt, duration }] from each shot's Kling-shaped prompt, `shot_type: "customize"`,
 *   `duration` = the sum (UNVERIFIED that fal needs it to match), one negative prompt (the members' terms merged);
 *   billed as Kling bills: the requested seconds.
 * - Seedance 2.0 i2v: one prompt with "Shot N:" labels from each shot's Seedance-shaped prompt, `duration` = the sum;
 *   billed from the real clip (pixels x seconds), estimated from the planned sum.
 * The single-shot request of every adapter is unchanged: this file is only reached with MULTI_SHOT=1.
 */
export type MultiShotAdapter = KlingAdapter | SeedanceAdapter;

/** The adapter can make this group in one call: a documented multi-shot model (Seedance reference-to-video: never). */
export function multiShotAdapter(a: unknown): a is MultiShotAdapter {
  if (a instanceof KlingAdapter) return !!multiShotSupport(a.model);
  if (a instanceof SeedanceAdapter) return !a.reference && !!multiShotSupport(a.model);
  return false;
}

/**
 * The adapter that would make this shot_video node's clip as part of a group, or undefined (never grouped): a bridge, a
 * speaking shot (its own voice + lip sync), reference media (reference-to-video) or real footage never are; fal:mix picks
 * the shot's side first. One rule for the worker (job time) and the API (the job estimate). Pure.
 */
export function multiShotTarget(a: ProviderAdapter, node: { type: string; params: unknown }): MultiShotAdapter | undefined {
  if (node.type !== "shot_video") return undefined;
  const p = (node.params ?? {}) as Record<string, unknown>;
  if (p.bridge || p.speech || p.refMedia || p.realFootage) return undefined;
  const t = a instanceof FalMixAdapter ? a.pick({ params: p }) : a;
  return multiShotAdapter(t) ? t : undefined;
}

const secondsOf = (inputs: GenInput[]) => inputs.map((i) => Math.max(1, Math.round(i.durationSec ?? 5)));
const totalOf = (inputs: GenInput[]) => secondsOf(inputs).reduce((t, d) => t + d, 0);

function check(a: MultiShotAdapter, inputs: GenInput[]): number {
  const m = multiShotSupport(a.model);
  if (!m) throw new PermanentError(`${a.model} has no documented multi-shot input`);
  if (inputs.length < 2 || inputs.length > 3) throw new PermanentError(`a multi-shot group is 2-3 shots (got ${inputs.length})`);
  const total = totalOf(inputs);
  if (total < m.minSec || total > m.maxSec) throw new PermanentError(`a ${a.model} multi-shot group is ${m.minSec}-${m.maxSec} s (got ${total} s)`);
  return total;
}

/** The group call's $ (one call): Kling = requested seconds x rate; Seedance = planned seconds x the clip's pixels x rate. */
export function multiShotUsd(a: MultiShotAdapter, inputs: GenInput[]): number {
  const total = totalOf(inputs);
  if (a instanceof KlingAdapter) return klingUsd(a.model, Math.min(15, Math.max(3, total)), a.describeRequest(inputs[0]!).generate_audio === true);
  const first = inputs[0]!;
  const d = seedanceDims(a.resolution, aspectOf(first.width, first.height));
  return seedanceUsd(a.model, d.width, d.height, Math.min(15, Math.max(4, total)));
}

/** The exact multi-shot request (minus the image bytes), stored on the job (`request.multiShot.request`). */
export function describeMultiShot(a: MultiShotAdapter, inputs: GenInput[]): Record<string, unknown> {
  const total = check(a, inputs);
  const seconds = secondsOf(inputs);
  if (a instanceof KlingAdapter) {
    const shaped = inputs.map((i) => a.shaped(i));
    const terms = shaped.flatMap((s) => (s.negative ?? "").split(",").map((t) => t.trim()).filter(Boolean));
    const negative = [...new Set(terms)].join(", ");
    const audio = a.describeRequest(inputs[0]!).generate_audio === true && !inputs.some((i) => i.params.speech);
    return { model: a.model, multi_prompt: klingMultiPrompt(shaped.map((s) => s.prompt), seconds), shot_type: "customize", duration: String(total), generate_audio: audio, ...(negative ? { negative_prompt: negative } : {}) };
  }
  const first = inputs[0]!;
  return {
    model: a.model, resolution: a.resolution, duration: String(total), aspect_ratio: aspectOf(first.width, first.height), generate_audio: !inputs.some((i) => i.params.speech),
    prompt: seedanceMultiShotPrompt(inputs.map((i) => a.shapedPrompt(i)), seconds),
  };
}

/** Submit the group: the first shot's keyframe is the start image; the fal cap (FAL_MAX_USD) is checked on the group's $. */
export async function submitMultiShot(a: MultiShotAdapter, inputs: GenInput[]): Promise<{ providerJobId: string; usd: number; request: Record<string, unknown> }> {
  const { model: _m, ...request } = describeMultiShot(a, inputs);
  const first = inputs[0]!;
  const keyframe = a instanceof KlingAdapter ? first.refImages.filter((b) => b.length > 0).at(-1) : first.refImages[0];
  if (!keyframe?.length) throw new PermanentError("a multi-shot group needs the first shot's keyframe");
  const image = `data:image/png;base64,${keyframe.toString("base64")}`;
  const body = a instanceof KlingAdapter ? { ...request, start_image_url: image } : { ...request, image_url: image };
  const usd = multiShotUsd(a, inputs);
  const { providerJobId } = await a.submitPrepared(body, usd);
  return { providerJobId, usd, request: { model: a.model, ...request } };
}
