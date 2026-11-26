/**
 * Gap #7: per-model prompts for Kling 3 and Seedance 2.0 (modelPrompts.ts). Five representative shots, built as plans
 * (fictional people, no model call, $0). The Wan and Veo prompts of the same shots are pinned too: this gap must leave
 * them byte-identical (the snapshots were written before modelPrompts.ts was wired anywhere).
 */
import { describe, expect, it } from "vitest";
import { compileNegative, compileVeoPrompt, compileVideoPrompt } from "./compilePrompt";
import { compileKlingPrompt, compileSeedancePrompt, falVideoFamily, KLING_PROMPT_SOFT_MAX, SEEDANCE_PROMPT_SOFT_MAX, seedanceReferenceLegend } from "./modelPrompts";
import { resolveSpec } from "./shotSpec";
import { ShotListSchema, type ShotList } from "./shotList";

const person = (id: string, name: string, outfit: string) => ({ id, name, description: `${name}, a fictional person`, appearance: { face: "oval face", hair: "short dark hair", build: "average", outfit, footwear: "white trainers", accessories: [] } });
type Shot = ShotList["shots"][number];
const plan = (shot: Partial<Shot> & { id: string }, extra: Partial<ShotList> = {}): ShotList => ShotListSchema.parse({
  title: "Fixtures",
  characters: [person("c1", "Mira", "a long green coat over a cream jumper"), person("c2", "Jon", "a navy work jacket and jeans")],
  subjects: [],
  locations: [
    { id: "l1", name: "Dawn Beach", description: "a wide empty beach at dawn, wet sand, low waves", interior: false, light: "soft pink dawn light, low sun behind thin cloud" },
    { id: "l2", name: "Rooftop", description: "a wet city rooftop at night, water tanks, neon signs below", interior: false, light: "night, magenta neon from the signs below" },
    { id: "l3", name: "Kitchen", description: "a small lived-in kitchen, morning", interior: true, light: "morning window light from the left" },
  ],
  shots: [{ order: 1, characterIds: ["c1"], subjectIds: [], locationId: "l1", firstFrame: "frame", action: "she walks", camera: "medium", angle: "eye_level", facing: "side", cameraMove: "static", weight: 2, durationSec: 5, motion: "live", ...shot }],
  specVersion: 2,
  ...extra,
});
const specOf = (l: ShotList) => resolveSpec(l, l.shots[0]!);

const SHOTS = {
  calmWide: specOf(plan({ id: "w1", camera: "wide", action: "Mira walks slowly along the waterline", spec: { size: "wide", move: "pull_out" } })),
  trackingAction: specOf(plan({ id: "t1", locationId: "l2", action: "Mira sprints across the rooftop, jumping a low pipe", spec: { size: "medium_wide", move: "track_behind", intensity: "fast" } }, { style: "action", workflow: "action" })),
  realHit: specOf(plan({ id: "h1", locationId: "l2", characterIds: ["c1", "c2"], action: "Mira punches Jon in the jaw", spec: { size: "medium", move: "push_in", intensity: "fast", beat: "impact", contact: { what: "Mira's fist meets Jon's jaw", at: 0.5, hit: "punch" } } }, { style: "action", workflow: "action" })),
  talkingClose: specOf(plan({ id: "c1", locationId: "l3", camera: "close", action: "Mira talks quietly across the table, then smiles", emotion: "warm, a little nervous", spec: { size: "close", move: "static" } })),
  twoCharacters: specOf(plan({ id: "r1", locationId: "l3", characterIds: ["c1", "c2"], action: "Jon hands Mira a mug of tea and she takes it with both hands", spec: { size: "medium", move: "push_in" } })),
};

describe("Wan and Veo prompts stay byte-identical (gap #7 must not touch them)", () => {
  for (const [name, spec] of Object.entries(SHOTS)) {
    it(name, () => {
      expect(compileVideoPrompt(spec)).toMatchSnapshot("wan");
      expect(compileVeoPrompt(spec)).toMatchSnapshot("veo");
      expect(compileNegative(spec)).toMatchSnapshot("negative");
    });
  }
});

describe("falVideoFamily", () => {
  it("names the shaping per fal model id", () => {
    expect(falVideoFamily("fal-ai/kling-video/v3/pro/image-to-video")).toBe("kling");
    expect(falVideoFamily("bytedance/seedance-2.0/image-to-video")).toBe("seedance");
    expect(falVideoFamily("bytedance/seedance-2.0/reference-to-video")).toBe("seedance");
    expect(falVideoFamily("wan2.2")).toBeUndefined();
  });
});

describe("Kling 3 image-to-video prompts", () => {
  for (const [name, spec] of Object.entries(SHOTS)) {
    it(`${name} (snapshot)`, () => {
      const k = compileKlingPrompt(spec);
      expect(k).toMatchSnapshot();
      expect(k.prompt.length).toBeLessThanOrEqual(KLING_PROMPT_SOFT_MAX);
      // the image is the scene: no lens / film-stock / wardrobe / aesthetic piles
      expect(k.prompt).not.toMatch(/\bmm lens\b|Live-action footage|wears exactly|Light, the same|cinematic/i);
      expect(k.negative).toMatch(/^blur, distort, low quality/);
    });
  }
  it("subject + movement first, then background, then one camera move tied to the subject", () => {
    const k = compileKlingPrompt(SHOTS.twoCharacters).prompt;
    expect(k).toMatch(/^Jon hands Mira a mug of tea/);
    expect(k).toContain("The camera slowly pushes in on Mira and Jon.");
    expect(k.indexOf("Behind them")).toBeLessThan(k.indexOf("The camera"));
  });
  it("speed alone: full-speed pace, no slow words, no impact (real-hit-only); 'slow motion' is a negative", () => {
    const k = compileKlingPrompt(SHOTS.trackingAction);
    expect(k.prompt).toContain("The camera tracks forward close behind Mira, keeping pace with them.");
    expect(k.prompt).toMatch(/Quick, committed movement at full real-world speed/);
    expect(k.prompt).not.toMatch(/\b(slowly|slow|gently|dreamy)\b/i);
    expect(k.prompt).not.toMatch(/Impact:/);
    expect(k.negative).toMatch(/slow motion/);
  });
  it("a real hit gets the impact sentence and a camera without 'slowly'", () => {
    const k = compileKlingPrompt(SHOTS.realHit).prompt;
    expect(k).toMatch(/Impact: Mira's fist meets Jon's jaw, a hard moment of contact/);
    expect(k).toContain("The camera pushes in on Mira and Jon.");
    expect(k).not.toMatch(/\bslow(ly)?\b/i);
  });
  it("calm shots keep Kling's slow, smooth wording", () => {
    const k = compileKlingPrompt(SHOTS.calmWide).prompt;
    expect(k).toContain("The camera slowly pulls back from Mira, revealing more of the place.");
    expect(k).toMatch(/Slow, smooth, natural movement\.$/);
    expect(compileKlingPrompt(SHOTS.calmWide).negative).not.toMatch(/slow motion/);
  });
  it("the user's own camera words win verbatim, slow words included, on a fast shot", () => {
    const k = compileKlingPrompt({ ...SHOTS.realHit, moveText: "a slow push in on the fist" }).prompt;
    expect(k).toContain("Camera: a slow push in on the fist.");
  });
  it("the node's edited motion prompt wins over the spec's action", () => {
    expect(compileKlingPrompt(SHOTS.calmWide, { action: "Mira stops and looks out to sea" }).prompt).toMatch(/^Mira stops and looks out to sea\./);
  });
  it("the spec's negatives go to the negative prompt, not the prompt", () => {
    const k = compileKlingPrompt({ ...SHOTS.calmWide, negatives: ["other people", "boats"] });
    expect(k.negative).toBe("blur, distort, low quality, other people, boats, eye contact with the camera");
    expect(k.prompt).not.toMatch(/boats/);
  });
  it("drops optional lines (mood, background) first when long, never the action or camera", () => {
    const long = { ...SHOTS.twoCharacters, action: `${"Jon slides a mug across the table. ".repeat(25)}`.trim(), mood: "quiet, tender" };
    const k = compileKlingPrompt(long).prompt;
    expect(k).not.toMatch(/Mood:/);
    expect(k).toContain("The camera slowly pushes in on Mira and Jon.");
  });
});

describe("Seedance 2.0 prompts", () => {
  for (const [name, spec] of Object.entries(SHOTS)) {
    it(`${name}: image-to-video (snapshot)`, () => {
      const p = compileSeedancePrompt(spec, { audio: true });
      expect(p).toMatchSnapshot();
      expect(p.length).toBeLessThanOrEqual(SEEDANCE_PROMPT_SOFT_MAX);
      // describe only the motion: no scene, wardrobe or lens lines; exclusions inline (no negative field)
      expect(p).not.toMatch(/The place:|\bwears\b|\bmm lens\b|cinematic/i);
      expect(p).toMatch(/no music, no voiceover\.$/);
    });
  }
  it("cinematography camera terms, one move", () => {
    expect(compileSeedancePrompt(SHOTS.twoCharacters)).toContain("Slow dolly push-in on Mira and Jon.");
    expect(compileSeedancePrompt(SHOTS.talkingClose)).toContain("Locked-off camera, the frame does not move.");
    expect(compileSeedancePrompt(SHOTS.realHit)).toContain("Dolly push-in on Mira and Jon.");
  });
  it("real hit: impact sentence; speed alone: none; no slow words on either", () => {
    const hit = compileSeedancePrompt(SHOTS.realHit);
    const run = compileSeedancePrompt(SHOTS.trackingAction);
    expect(hit).toMatch(/Impact: Mira's fist meets Jon's jaw/);
    expect(run).not.toMatch(/Impact:/);
    for (const p of [hit, run]) {
      expect(p).toMatch(/full real-world speed, never slowed down/);
      expect(p).not.toMatch(/\b(slowly|slow|gently|dreamy)\b/i);
    }
  });
  it("no sound line when Seedance makes no sound (a speaking shot: the user's voice is lip-synced in)", () => {
    expect(compileSeedancePrompt(SHOTS.talkingClose, { audio: false })).not.toMatch(/Sound:/);
  });
  it("reference-to-video with 2 character images: role legend + the scene written out (no first-frame lock)", () => {
    const legend = seedanceReferenceLegend(4, [{ kind: "person", name: "Mira" }, { kind: "person", name: "Jon" }, { kind: "place", name: "Kitchen" }]);
    const body = compileSeedancePrompt({ ...SHOTS.twoCharacters, negatives: ["other people"] }, { reference: true, audio: true });
    expect(`${legend}\n\n${body}`).toMatchSnapshot();
    expect(legend).toBe("@Image1 is Mira: keep this person's face, hair, build and clothes exactly. @Image2 is Jon: keep this person's face, hair, build and clothes exactly. @Image3 is the place (Kitchen): set the scene there, with its layout and light. @Image4 is this shot's planned first frame: start from its framing, positions and light.");
    expect(body).toMatch(/^Jon hands Mira a mug of tea/);
    expect(body).toContain("Mira wears a long green coat over a cream jumper; white trainers.");
    expect(body).toContain("The place: Kitchen, a small lived-in kitchen, morning.");
    expect(body).toContain("Light: morning window light from the left.");
    expect(body).toContain("No other people in the frame.");
  });
  it("an unknown role list falls back to the generic legend", () => {
    expect(seedanceReferenceLegend(3)).toMatch(/^@Image1 to @Image2 show the people, products and places in this shot/);
    expect(seedanceReferenceLegend(1, [], { videos: 1, audios: 2 })).toBe("@Image1 is this shot's planned first frame: start from its framing, positions and light. @Video1: follow the motion and performance shown. @Audio1 to @Audio2: use this voice and sound.");
  });
});
