/**
 * Gap #7: the fal adapters send the per-model prompt (shared modelPrompts.ts) for planned shot clips, through a fake fal
 * queue ($0, no network). Fictional people only.
 */
import { describe, expect, it } from "vitest";
import { compileH3Prompt, compileKlingPrompt, compileSeedancePrompt, compileVideoPrompt, H3_SOUND_LINE, resolveSpec, ShotListSchema, SPEAKING_LINE, type ResolvedSpec } from "@frameloop/shared";
import { H3Adapter, H3_MAX_R2V_MODEL, H3_TURBO_I2V_MODEL } from "./h3";
import { SEEDANCE_REFERENCE_MODEL } from "../registry";
import type { GenInput } from "../types";
import { KlingAdapter } from "./kling";
import { FalMixAdapter } from "./mix";
import { SeedanceAdapter } from "./seedance";

const KLING = "fal-ai/kling-video/v3/pro/image-to-video";
const SEEDANCE = "bytedance/seedance-2.0/image-to-video";

function fakeFal() {
  const sent: Record<string, unknown>[] = [];
  const fetchFn = (async (_url: string, init?: RequestInit) => {
    sent.push(JSON.parse(String(init?.body ?? "{}")));
    return new Response(JSON.stringify({ request_id: "req-1" }), { status: 200 });
  }) as unknown as typeof fetch;
  return { sent, auth: { key: "test-key", fetchFn } };
}

const spec: ResolvedSpec = (() => {
  const l = ShotListSchema.parse({
    title: "Kitchen", subjects: [],
    characters: ["Mira", "Jon"].map((name, i) => ({ id: `c${i + 1}`, name, description: `${name}, a fictional person`, appearance: { face: "oval face", hair: "short dark hair", build: "average", outfit: i ? "a navy work jacket" : "a long green coat", footwear: "trainers", accessories: [] } })),
    locations: [{ id: "l1", name: "Kitchen", description: "a small lived-in kitchen, morning", interior: true, light: "morning window light from the left" }],
    shots: [{ id: "r1", order: 1, characterIds: ["c1", "c2"], subjectIds: [], locationId: "l1", firstFrame: "frame", action: "Jon hands Mira a mug of tea", camera: "medium", angle: "eye_level", facing: "side", cameraMove: "static", weight: 2, durationSec: 5, motion: "live", spec: { size: "medium", move: "push_in" } }],
    specVersion: 2,
  });
  return resolveSpec(l, l.shots[0]!);
})();
const wan = compileVideoPrompt(spec);
const input = (over: Partial<GenInput> = {}): GenInput => ({ nodeType: "shot_video", prompt: wan, seed: 1, width: 1280, height: 720, durationSec: 5, refImages: [Buffer.from("keyframe")], params: { spec }, ...over });

describe("Kling gets the Kling-shaped prompt and negative prompt", () => {
  it("planned shot clip", async () => {
    const fal = fakeFal();
    await new KlingAdapter(KLING, fal.auth).submit(input());
    const k = compileKlingPrompt(spec);
    expect(fal.sent[0]!.prompt).toBe(k.prompt);
    expect(fal.sent[0]!.negative_prompt).toBe(k.negative);
    expect(fal.sent[0]!.prompt).not.toBe(wan);
  });
  it("the edited motion prompt, retake note and speaking line ride along, as on Wan", () => {
    const r = new KlingAdapter(KLING, fakeFal().auth).describeRequest(input({ params: { spec, motionPrompt: "Mira laughs and takes the mug", retakeNote: "less camera shake", speech: { assetId: "a", inSec: 0, outSec: 3 } } }));
    expect(r.prompt).toMatch(/^Mira laughs and takes the mug\./);
    expect(r.prompt).toMatch(new RegExp(`less camera shake\\. ${SPEAKING_LINE.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`));
  });
  it("without a full spec, a bridge or a job's own negative: the worker's prompt / negative stay", () => {
    const a = new KlingAdapter(KLING, fakeFal().auth);
    expect(a.describeRequest(input({ params: {} })).prompt).toBe(wan);
    expect(a.describeRequest(input({ params: {} })).negative_prompt).toBeUndefined();
    expect(a.describeRequest(input({ params: { spec: { hero: true } } })).prompt).toBe(wan);
    expect(a.describeRequest(input({ params: { spec, bridge: true } })).prompt).toBe(wan);
    expect(a.describeRequest(input({ params: { spec, negativePrompt: "rain" } })).negative_prompt).toBe("rain");
  });
});

describe("Seedance gets the Seedance-shaped prompt", () => {
  it("image-to-video: motion only, sound line unless the shot is spoken", async () => {
    const fal = fakeFal();
    const a = new SeedanceAdapter(SEEDANCE, "720p", fal.auth);
    await a.submit(input());
    expect(fal.sent[0]!.prompt).toBe(compileSeedancePrompt(spec, { audio: true }));
    expect(fal.sent[0]!.negative_prompt).toBeUndefined(); // no such field on Seedance
    const spoken = a.describeRequest(input({ params: { spec, speech: { assetId: "a", inSec: 0, outSec: 3 } } }));
    expect(spoken.prompt).not.toMatch(/Sound:/);
    expect(spoken.generate_audio).toBe(false);
  });
  it("reference-to-video with 2 character images: each @Image named by role, then the scene written out", async () => {
    const fal = fakeFal();
    await new SeedanceAdapter(SEEDANCE_REFERENCE_MODEL, "720p", fal.auth).submit(input({
      refImages: [Buffer.from("mira"), Buffer.from("jon"), Buffer.from("keyframe")],
      refLabels: [{ kind: "person", name: "Mira" }, { kind: "person", name: "Jon" }],
    }));
    const p = String(fal.sent[0]!.prompt);
    expect(p.startsWith("@Image1 is Mira: keep this person's face, hair, build and clothes exactly. @Image2 is Jon: keep this person's face, hair, build and clothes exactly. @Image3 is this shot's planned first frame")).toBe(true);
    expect(p).toContain(`\n\n${compileSeedancePrompt(spec, { reference: true, audio: true })}`);
    expect(p).toContain("The place: Kitchen");
  });
  it("labels that do not line up with the images fall back to the generic legend", () => {
    const r = new SeedanceAdapter(SEEDANCE_REFERENCE_MODEL, "720p", fakeFal().auth).describeRequest(input({ refImages: [Buffer.from("a"), Buffer.from("b"), Buffer.from("keyframe")], refLabels: [{ kind: "person", name: "Mira" }] }));
    expect(r.prompt).toMatch(/^@Image1 to @Image2 show the people/);
  });
  it("over the image cap, the labels drop with their images (the keyframe stays last)", () => {
    const refs = Array.from({ length: 10 }, (_, i) => Buffer.from(`r${i}`));
    const r = new SeedanceAdapter(SEEDANCE_REFERENCE_MODEL, "720p", fakeFal().auth).describeRequest(input({ refImages: [...refs, Buffer.from("keyframe")], refLabels: refs.map((_, i) => ({ kind: "person", name: `P${i}` })) }));
    expect(r.prompt).toMatch(/^@Image1 is P2: /);
    expect(r.prompt).toMatch(/@Image9 is this shot's planned first frame/);
  });
});

describe("fal:mix sends each model its own form", () => {
  it("hero shot -> Seedance prompt, value shot -> Kling prompt", async () => {
    const fal = fakeFal();
    const mix = new FalMixAdapter(new SeedanceAdapter(SEEDANCE, "720p", fal.auth), new KlingAdapter(KLING, fal.auth));
    await mix.submit(input({ params: { spec: { ...spec, hero: true } } }));
    await mix.submit(input());
    expect(fal.sent[0]!.prompt).toBe(compileSeedancePrompt({ ...spec, hero: true }, { audio: true }));
    expect(fal.sent[1]!.prompt).toBe(compileKlingPrompt(spec).prompt);
  });
});

describe("H3 gets the H3-shaped prompt (UNVERIFIED wording, fal H3 guide 2026-11-29)", () => {
  it("Turbo i2v: the motion, then what stays as in the still, a Sound line; r2v adds the Image legend", async () => {
    const fal = fakeFal();
    await new H3Adapter(H3_TURBO_I2V_MODEL, fal.auth).submit(input());
    const p = String(fal.sent[0]!.prompt);
    expect(p).toBe(compileH3Prompt(spec));
    expect(p.startsWith("Jon hands Mira a mug of tea.")).toBe(true);
    expect(p).toContain("exactly as they are in the still");
    expect(p).toContain(`${H3_SOUND_LINE}.`);
    expect(p).not.toBe(wan);
    await new H3Adapter(H3_MAX_R2V_MODEL, fal.auth).submit(input({ refImages: [Buffer.from("mira"), Buffer.from("keyframe")], refLabels: [{ kind: "person", name: "Mira" }] }));
    const r = String(fal.sent[1]!.prompt);
    expect(r.startsWith("Image 1 is Mira: keep this person's face")).toBe(true);
    expect(r).toContain("consistent with their reference images");
  });
});
