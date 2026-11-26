/**
 * Gap #10: the multi-shot request shape on fal (fake fal queue, $0, no network). Fictional people only.
 */
import { describe, expect, it } from "vitest";
import { compileKlingPrompt, compileSeedancePrompt, resolveSpec, seedanceDims, seedanceUsd, ShotListSchema } from "@frameloop/shared";
import { SEEDANCE_REFERENCE_MODEL } from "../registry";
import type { GenInput } from "../types";
import { KlingAdapter, klingUsd } from "./kling";
import { describeMultiShot, multiShotAdapter, multiShotUsd, submitMultiShot } from "./multiShot";
import { SeedanceAdapter } from "./seedance";
import { FalPausedError } from "./spend";

const KLING = "fal-ai/kling-video/v3/pro/image-to-video";
const SEEDANCE = "bytedance/seedance-2.0/image-to-video";

function fakeFal() {
  const sent: { url: string; body: Record<string, unknown> }[] = [];
  const fetchFn = (async (url: string, init?: RequestInit) => {
    sent.push({ url, body: JSON.parse(String(init?.body ?? "{}")) });
    return new Response(JSON.stringify({ request_id: "req-ms" }), { status: 200 });
  }) as unknown as typeof fetch;
  return { sent, auth: { key: "test-key", fetchFn } };
}

const list = ShotListSchema.parse({
  title: "Kitchen", subjects: [],
  characters: [{ id: "c1", name: "Mira", description: "Mira, a fictional person", appearance: { face: "oval face", hair: "short dark hair", build: "average", outfit: "a long green coat", footwear: "trainers", accessories: [] } }],
  locations: [{ id: "l1", name: "Kitchen", description: "a small kitchen, morning", interior: true, light: "morning window light" }],
  shots: [
    { id: "s1", order: 1, characterIds: ["c1"], subjectIds: [], locationId: "l1", firstFrame: "frame", action: "Mira lifts the kettle", camera: "medium", durationSec: 3, spec: { size: "medium", move: "static" } },
    { id: "s2", order: 2, characterIds: ["c1"], subjectIds: [], locationId: "l1", firstFrame: "frame", action: "Mira pours the water into a mug", camera: "close", durationSec: 4, continues: true, spec: { size: "close", move: "push_in" } },
  ],
  specVersion: 2,
});
const specs = list.shots.map((s) => resolveSpec(list, s));
const inputs = (): GenInput[] => specs.map((spec, i) => ({ nodeType: "shot_video", prompt: "wan", seed: 1, width: 1280, height: 720, durationSec: list.shots[i]!.durationSec, refImages: i === 0 ? [Buffer.from("keyframe-1")] : [], params: { spec } }));

describe("multi-shot on Kling 3 (multi_prompt)", () => {
  it("one call: multi_prompt per shot with its seconds, shot_type customize, the total, the first keyframe as start image", async () => {
    const fal = fakeFal();
    const a = new KlingAdapter(KLING, fal.auth);
    const r = await submitMultiShot(a, inputs());
    expect(fal.sent).toHaveLength(1);
    expect(fal.sent[0]!.url).toBe(`https://queue.fal.run/${KLING}`);
    const body = fal.sent[0]!.body;
    expect(body.multi_prompt).toEqual([
      { prompt: compileKlingPrompt(specs[0]!).prompt, duration: "3" },
      { prompt: compileKlingPrompt(specs[1]!).prompt, duration: "4" },
    ]);
    expect(body.prompt).toBeUndefined(); // "Either prompt or multi_prompt ... not both"
    expect(body.shot_type).toBe("customize");
    expect(body.duration).toBe("7");
    expect(body.generate_audio).toBe(false);
    expect(body.start_image_url).toBe(`data:image/png;base64,${Buffer.from("keyframe-1").toString("base64")}`);
    expect(String(body.negative_prompt)).toContain("blur");
    expect(r.providerJobId).toBe(`req-ms@${KLING}`);
    expect(r.usd).toBeCloseTo(klingUsd(KLING, 7), 6); // ONE call, billed on the requested 7 s
    expect(r.request).not.toHaveProperty("start_image_url"); // the record never holds the image bytes
  });
  it("refuses Kling 2.6 (no multi_prompt), a group past 15 s or of one shot", () => {
    const fal = fakeFal();
    expect(multiShotAdapter(new KlingAdapter("fal-ai/kling-video/v2.6/pro/image-to-video", fal.auth))).toBe(false);
    const a = new KlingAdapter(KLING, fal.auth);
    expect(multiShotAdapter(a)).toBe(true);
    expect(() => describeMultiShot(a, inputs().map((i) => ({ ...i, durationSec: 8 })))).toThrow(/3-15 s/);
    expect(() => describeMultiShot(a, inputs().slice(0, 1))).toThrow(/2-3 shots/);
  });
  it("FAL_MAX_USD applies to the group's $: nothing is sent past the cap", async () => {
    const fal = fakeFal();
    const a = new KlingAdapter(KLING, fal.auth, { capUsd: 1, spentUsd: () => 0.5 }); // 7 s x $0.112 = $0.784 > $0.5 left
    await expect(submitMultiShot(a, inputs())).rejects.toBeInstanceOf(FalPausedError);
    expect(fal.sent).toHaveLength(0);
  });
});

describe("multi-shot on Seedance 2.0 (Shot N labels)", () => {
  it("one prompt with a label per shot, duration = the sum, image_url = the first keyframe", async () => {
    const fal = fakeFal();
    const a = new SeedanceAdapter(SEEDANCE, "720p", fal.auth);
    const r = await submitMultiShot(a, inputs());
    const body = fal.sent[0]!.body;
    const lines = String(body.prompt).split("\n");
    expect(lines[0]).toMatch(/^7-second sequence of 2 shots in the same place/);
    expect(lines[1]).toBe(`Shot 1 (about 3 seconds): ${compileSeedancePrompt(specs[0]!, { audio: true })}`);
    expect(lines[2]).toBe(`Shot 2 (about 4 seconds): ${compileSeedancePrompt(specs[1]!, { audio: true })}`);
    expect(body.duration).toBe("7");
    expect(body.image_url).toBe(`data:image/png;base64,${Buffer.from("keyframe-1").toString("base64")}`);
    expect(body.multi_prompt).toBeUndefined();
    const d = seedanceDims("720p", "16:9");
    expect(r.usd).toBeCloseTo(seedanceUsd(SEEDANCE, d.width, d.height, 7), 6);
    expect(multiShotUsd(a, inputs())).toBe(r.usd);
  });
  it("never on reference-to-video or mini (no documented multi-shot)", () => {
    const fal = fakeFal();
    expect(multiShotAdapter(new SeedanceAdapter(SEEDANCE_REFERENCE_MODEL, "720p", fal.auth))).toBe(false);
    expect(multiShotAdapter(new SeedanceAdapter("bytedance/seedance-2.0/mini/image-to-video", "720p", fal.auth))).toBe(false);
    expect(multiShotAdapter(new SeedanceAdapter("bytedance/seedance-2.0/fast/image-to-video", "480p", fal.auth))).toBe(true);
  });
  it("the single-shot request is unchanged (multi-shot code is a separate path)", () => {
    const fal = fakeFal();
    const a = new SeedanceAdapter(SEEDANCE, "720p", fal.auth);
    const one = a.describeRequest(inputs()[0]!);
    expect(one).toEqual({ model: SEEDANCE, resolution: "720p", duration: "4", aspect_ratio: "16:9", generate_audio: true, prompt: compileSeedancePrompt(specs[0]!, { audio: true }) });
  });
});
