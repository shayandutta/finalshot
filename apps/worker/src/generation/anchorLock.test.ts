import { describe, expect, it } from "vitest";
import { continuityPrompt } from "@frameloop/llm";
import { anchorLockedPairs, keyframeGateProblems, resolveSpec, ShotListSchema, type ShotVerdict } from "@frameloop/shared";
import { anchorParent } from "./anchorLock";
import { anchorLockText, isSoftProblem, keyframeJudgeInput } from "./keyframeGate";
import { buildGenInput, buildPrompt } from "./prompt";

/** Portal film item 2 (pure, no DB, no LLM): the anchor-locked keyframe is an EDIT of the previous shot's keyframe. */
const looks = { face: "oval face", hair: "short black bob", build: "slim", outfit: "a long mustard coat", footwear: "brown boots" };
const plan = ShotListSchema.parse({
  title: "Doors", characters: [{ id: "c1", name: "Mira", description: "A woman in her thirties.", appearance: looks }],
  subjects: [{ id: "s1", name: "the blue door", description: "a freestanding weathered blue wooden door", kind: "object" }],
  locations: [{ id: "l1", name: "Salt Flat", description: "A white salt flat." }, { id: "l2", name: "Snow Forest", description: "A snowy pine forest.", light: "blue dusk, soft and cold" }],
  shots: [
    { id: "sh1", order: 1, characterIds: ["c1"], subjectIds: ["s1"], locationId: "l1", camera: "wide", firstFrame: "Mira stands beside the blue door.", action: "She stands still.", spec: { size: "medium_wide", third: "left", facing: "right", move: "static", transitionOut: "world_swap" } },
    { id: "sh2", order: 2, characterIds: ["c1"], subjectIds: ["s1"], locationId: "l2", camera: "close", firstFrame: "Mira beside the blue door in the snow.", action: "Snow falls.", spec: { surreal: [{ element: "a paper moon", behaviour: "hangs low over the pines", scale: "huge" }] } },
  ],
});
const b = resolveSpec(plan, plan.shots[1]!);
const img = Buffer.from("png");

describe("portal film: anchor-locked keyframe", () => {
  it("the graph pairs: only the shot after a world swap edits the shot before", () => {
    expect(anchorLockedPairs(plan.shots)).toEqual([{ from: "sh1", to: "sh2" }]);
    expect(anchorLockedPairs([plan.shots[1]!, { ...plan.shots[0]!, spec: {} }])).toEqual([]);
  });
  it("the anchor is the keyframe's own succeeded shot_keyframe parent (videos never get one)", () => {
    const kfA = { type: "shot_keyframe", status: "succeeded", outputKey: "a.png" };
    expect(anchorParent("shot_keyframe", [{ type: "character_sheet", status: "succeeded", outputKey: "c.png" }, kfA])).toBe(kfA);
    expect(anchorParent("shot_video", [kfA])).toBeUndefined();
    expect(anchorParent("shot_keyframe", [{ ...kfA, status: "running" }])).toBeUndefined();
  });
  it("prompt: Image 1 is A's keyframe with the keep-and-replace instruction, then the references", () => {
    const kf = { type: "shot_keyframe", seed: 1, params: { spec: b, people: 1 } };
    const sheet = { type: "character_sheet", seed: 1, params: { description: "Mira: a woman", kind: "person" } };
    const loc = { type: "location_ref", seed: 1, params: { description: "A snowy pine forest." } };
    const p = buildPrompt(kf, [sheet, loc], { anchor: true });
    expect(p).toContain("Image 1 is the previous shot's frame: keep the blue door and Mira exactly as in Image 1 — same position, size, pose, clothes, light direction on them — and replace everything else with: Snow Forest: A snowy pine forest; the light: blue dusk, soft and cold;");
    expect(p).toContain("paper moon");
    expect(p).toContain("Image 2 is a face reference for identity only: Mira");
    expect(p).toContain("Image 3 is the place");
    expect(p).toContain("World swap: the blue door and Mira stay exactly as at the previous shot's last instant");
    expect(buildGenInput(kf, [sheet, loc], [img, img, img], undefined, { anchor: true }).refImages).toHaveLength(3);
    // without the anchor image the first reference is Image 1 as before
    expect(buildPrompt(kf, [sheet, loc])).toContain("Image 1 is a face reference");
  });
  it("judge: the anchor shot is attached and anchorLock asked; soft on the first try, hard after", () => {
    const { input } = keyframeJudgeInput({ image: img, anchor: Buffer.from("anchor"), params: { action: "a", camera: "wide", people: 1, spec: b }, sheets: [] });
    expect(input.anchorShot?.toString()).toBe("anchor");
    expect(input.anchorLock).toBe(anchorLockText(b));
    expect(input.anchorLock).toMatch(/^the blue door; Mira: the same position in the frame, size, pose and clothes/);
    expect(keyframeJudgeInput({ image: img, params: { action: "a", camera: "wide", people: 1, spec: resolveSpec(plan, plan.shots[0]!) }, sheets: [] }).input.anchorLock).toBeUndefined();
    const prompt = continuityPrompt({ characters: [], action: "a", frames: 1, anchorShot: true, anchorLock: input.anchorLock });
    expect(prompt).toContain("Image 1: the ANCHOR SHOT");
    expect(prompt).toContain('ANCHOR LOCK (answer "anchorLock" against the ANCHOR SHOT image)');
    const v = { score: "amber", medium: "photograph", people: 1, samePersonRepeated: false, reason: "r", checks: { anchorLock: { answer: "no", reason: "the door moved to the right third" } } } as unknown as ShotVerdict;
    const first = keyframeGateProblems(v, 1, { attempt: 1 }), second = keyframeGateProblems(v, 1, { attempt: 2 });
    expect(first).toEqual(["anchorLock doesn't match the plan: the door moved to the right third"]);
    expect(isSoftProblem(first[0]!)).toBe(true);
    expect(isSoftProblem(second[0]!)).toBe(false);
  });
  it("turn reveal: the judge expects the person TURNED, the door unchanged", () => {
    const t = ShotListSchema.parse({ ...plan, shots: [{ ...plan.shots[0]!, action: "She turns around.", spec: { ...plan.shots[0]!.spec, transitionOut: "turn_reveal", facing: "away" } }, plan.shots[1]!] });
    const tb = resolveSpec(t, t.shots[1]!);
    expect(anchorLockText(tb)).toBe("the blue door: the same position in the frame and size as in the ANCHOR SHOT | Mira: the same position in the frame, size and clothes as in the ANCHOR SHOT, but THEY TURNED AROUND (now three-quarter); only the world around them is new");
  });
});
