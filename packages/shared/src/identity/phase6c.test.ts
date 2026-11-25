import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { ActorPhotosSchema, identityDecision, IDENTITY_MAX_REDRAWS, IDENTITY_THRESHOLD, MAX_ACTOR_PHOTOS } from "./actor";
import { normalizePlan, ShotListSchema, type ShotList } from "../shotList";
import { costumeFor, resolveSpec } from "../shotSpec";
import { compileKeyframePrompt } from "../compilePrompt";
import { checkTransition } from "../transitionFilm";
import { PlacePackSchema } from "../places";

const root = join(__dirname, "../../../..");
const tokyo = (): ShotList => normalizePlan({ ...ShotListSchema.parse(JSON.parse(readFileSync(join(root, "fixtures/llm/shotlist/transition-tokyo.json"), "utf8"))), style: "transition", specVersion: 2 });

describe("identity decision (§4g-2)", () => {
  it("pass at or above the threshold; redraw up to 2 times; then the consented face-refine", () => {
    expect(identityDecision({ faceFound: true, similarity: IDENTITY_THRESHOLD }, 0)).toEqual({ verdict: "pass" });
    expect(identityDecision({ faceFound: true, similarity: 0.4 }, 0).verdict).toBe("redraw");
    expect(identityDecision({ faceFound: true, similarity: 0.4 }, IDENTITY_MAX_REDRAWS, { refineConsented: true }).verdict).toBe("refine");
    expect(identityDecision({ faceFound: true, similarity: 0.4 }, IDENTITY_MAX_REDRAWS).verdict).toBe("redraw"); // no consent: never refine
    expect(identityDecision({ faceFound: false, similarity: 0 }, 0).verdict).toBe("no_face");
  });
  it("actor photos: angle + expression tags, at most 10", () => {
    const p = { assetId: "a1", angle: "profile_left", expression: "talking" };
    expect(ActorPhotosSchema.safeParse([p]).success).toBe(true);
    expect(ActorPhotosSchema.safeParse([{ ...p, angle: "upside_down" }]).success).toBe(false);
    expect(ActorPhotosSchema.safeParse(Array.from({ length: MAX_ACTOR_PHOTOS + 1 }, (_, i) => ({ ...p, assetId: `a${i}` }))).success).toBe(false);
  });
});

describe("costume per world (§4g-6)", () => {
  const withCostume = (fromShotId = "sh3"): ShotList => ({ ...tokyo(), costumes: [{ characterId: "c1", fromShotId, outfit: "a black samurai kimono with a grey hakama", footwear: "straw sandals" }] });
  it("from its first shot on, the outfit is the costume; before it, the own clothes; the face never changes", () => {
    const l = withCostume();
    const room = resolveSpec(l, l.shots[1]!), tokyoShot = resolveSpec(l, l.shots[3]!);
    expect(room.wardrobe[0]!.outfit).toMatch(/grey zip hoodie/);
    expect(tokyoShot.wardrobe[0]!.outfit).toMatch(/samurai kimono.*straw sandals/);
    expect(tokyoShot.wardrobe[0]!.look).toBe(room.wardrobe[0]!.look); // face, hair, build: the same
    expect(costumeFor(l, l.shots[0]!, "c1")).toBeUndefined();
  });
  it("checkTransition: a costume cannot cross an anchor-locked switch; it starts in world B", () => {
    const swap = withCostume(); swap.shots[1]!.spec!.transitionOut = "world_swap"; swap.shots[1]!.spec!.move = "static"; swap.shots[1]!.cameraMove = "static";
    expect(checkTransition(swap, { durations: false }).join(" ")).toMatch(/costume change across a world swap is impossible/);
    expect(checkTransition(withCostume("sh2"), { durations: false }).join(" ")).toMatch(/costume for c1 starts on sh2, which is not in world B/);
    expect(checkTransition(withCostume(), { durations: false })).toEqual([]);
  });
  it("plans without costumes are unchanged (no new field in the spec)", () => {
    const l = tokyo();
    expect(resolveSpec(l, l.shots[3]!).wardrobe[0]!.outfit).toMatch(/grey zip hoodie/);
  });
});

describe("expressions from the real clip (§4g-5)", () => {
  it("a talking line's expression becomes the shot's emotion in the keyframe prompt; voice-over lines do not", () => {
    const l: ShotList = { ...tokyo(), dialogue: [{ shotId: "sh2", text: "Watch this.", startSec: 5, endSec: 6, expression: "smiling, eyebrows raised" }, { shotId: "sh3", text: "Wow.", startSec: 8, endSec: 9, voiceOver: true, expression: "mouth open in awe" }] };
    expect(compileKeyframePrompt(resolveSpec(l, l.shots[1]!))).toMatch(/Expression: smiling, eyebrows raised/);
    expect(resolveSpec(l, l.shots[2]!).emotion).toBeUndefined();
  });
  it("a planned emotion wins over the line's expression", () => {
    const l: ShotList = { ...tokyo(), dialogue: [{ shotId: "sh2", text: "Hi.", startSec: 5, endSec: 6, expression: "neutral" }] };
    l.shots[1]!.emotion = "laughs";
    expect(resolveSpec(l, l.shots[1]!).emotion).toBe("laughs");
  });
});

describe("generated place packs (placeResearch fixture)", () => {
  it("the fixture reply is a valid pack in the Tokyo pack's shape, marked generated, with no road traffic", () => {
    const p = PlacePackSchema.parse(JSON.parse(readFileSync(join(root, "fixtures/llm/place_research/default.json"), "utf8")));
    expect(p.source).toBe("generated");
    expect(p.traffic.side).toBeNull();
    expect(p.placeTypes.length).toBeGreaterThanOrEqual(3);
  });
});
