import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { appearanceText, assignDurations, characterDescription, checkShotList, checkTargetLength, deliveredSeconds, identityIds, ShotListSchema, type ShotList } from "./shotList";

const base = (): ShotList =>
  ShotListSchema.parse(JSON.parse(readFileSync(join(__dirname, "../../../fixtures/llm/shotlist/default.json"), "utf8")));

const withAction = (action: string, shotIndex = 0, characterIds?: string[]): ShotList => {
  const list = base();
  list.shots[shotIndex] = { ...list.shots[shotIndex]!, action, ...(characterIds ? { characterIds } : {}) };
  return list;
};

describe("locked character appearance", () => {
  it("the fixture plan is valid and every character has an appearance", () => {
    expect(checkShotList(base())).toEqual([]);
    for (const c of base().characters) expect(appearanceText(c.appearance)).toContain("Footwear:");
  });

  it("requires the appearance (schema), so the repair loop asks for it", () => {
    const raw = JSON.parse(JSON.stringify(base())) as { characters: { appearance?: unknown }[] };
    delete raw.characters[0]!.appearance;
    expect(ShotListSchema.safeParse(raw).success).toBe(false);
  });

  it("flags bare feet when the character wears boots", () => {
    const errors = checkShotList(withAction("Mara walks bare feet across the wet rocks."));
    expect(errors).toHaveLength(1);
    expect(errors[0]).toMatch(/bare feet.*Mara.*dark brown leather boots/);
  });

  it("flags shoes when the character is barefoot", () => {
    const list = withAction("Mara laces her sneakers by the door.");
    list.characters[0]!.appearance.footwear = "barefoot";
    expect(checkShotList(list)[0]).toMatch(/sneakers.*barefoot/);
  });

  it("flags outfit changes and wrong hair colour", () => {
    expect(checkShotList(withAction("Mara takes off her coat and hangs it up."))[0]).toMatch(/outfits are locked/);
    expect(checkShotList(withAction("Mara shakes out her blonde hair."))[0]).toMatch(/blonde hair.*short black hair/);
  });

  it("checks only the character the action names in a two-character shot", () => {
    // shot 3 has both; Tomas has white hair, so "white hair" about Tomas is fine
    expect(checkShotList(withAction("Tomas brushes rain from his white hair.", 2, ["c1", "c2"]))).toEqual([]);
    expect(checkShotList(withAction("Mara brushes rain from her white hair.", 2, ["c1", "c2"]))[0]).toMatch(/Mara/);
  });

  it("puts the appearance into the character sheet description", () => {
    const c = base().characters[0]!;
    expect(characterDescription(c)).toContain(`Outfit: ${c.appearance.outfit}`);
  });
});

describe("target length and delivered length", () => {
  it("the planner only picks the shot count; code assigns lengths that sum exactly (R7)", async () => {
    expect(checkTargetLength(base(), 20)).toEqual([]); // 4 shots, 20s: 3..6 shots allowed
    expect(checkTargetLength(base(), 10)[0]).toMatch(/between 2 and 3 shots/); // 4 shots can't be 3s+ each in 10s
    expect(checkTargetLength(base(), 60)[0]).toMatch(/between 8 and 20 shots/);
    // Wan with editor handles (2026-11-22): every shot <= 4 s except the payoff (5 s)
    expect(checkTargetLength(base(), 20, 5)[0]).toMatch(/between 5 and 6 shots/); // 4 shots can't fill 20 s at <= 4 s + one 5 s payoff
    expect(checkTargetLength(base(), 10, 5)[0]).toMatch(/plan exactly 3 shots/); // 4 + ... + 5 needs 3; 4 shots can't be 3 s+ each
    expect(checkTargetLength(base(), 30, 5)[0]).toMatch(/between 8 and 10 shots/);
    const timed = assignDurations(base(), 20);
    expect(timed.shots.reduce((t, x) => t + x.durationSec, 0)).toBe(20);
    expect(timed.shots.every((x) => x.durationSec >= 3 && x.durationSec <= 8)).toBe(true);
    const weighted = assignDurations({ ...base(), shots: base().shots.map((x, i) => ({ ...x, weight: i === 0 ? 3 : 1 })) }, 20);
    expect(weighted.shots.find((x) => x.order === 1)!.durationSec).toBeGreaterThan(weighted.shots.find((x) => x.order === 2)!.durationSec);
    // 5 shots for 20 s on Wan: 4 s each, only the payoff (last) may run the whole 5 s clip
    const five = { ...base(), shots: [...base().shots, { ...base().shots[0]!, id: "s5", order: 5 }] };
    const { payoffShotId } = await import("./shotList");
    const wan = assignDurations(five, 20, 5).shots;
    expect(wan.reduce((a, x) => a + x.durationSec, 0)).toBe(20);
    expect(wan.filter((x) => x.durationSec > 4).map((x) => x.id).every((id) => id === payoffShotId(five))).toBe(true);
  });
  it("reports what the provider really delivers", () => {
    expect(deliveredSeconds(base(), { mode: "free", maxClipSec: 3, smokeClipSec: null, minClipSec: 0 })).toBe(12);
    expect(deliveredSeconds(base(), { mode: "free", maxClipSec: 3, smokeClipSec: 17 / 24, minClipSec: 0 })).toBe(2.8);
    expect(deliveredSeconds(base(), { mode: "paid", maxClipSec: null, smokeClipSec: null, minClipSec: 4 })).toBe(20);
  });

  it("free tier: 20s chosen, 4 shots capped at 3s -> the plan card can say ~12s before approve", () => {
    const four = { shots: [5, 5, 5, 5].map((d, i) => ({ ...base().shots[0]!, id: `s${i}`, order: i + 1, durationSec: d })) };
    const free = { mode: "free" as const, maxClipSec: 3, smokeClipSec: null, minClipSec: 0 };
    expect(deliveredSeconds(four, free)).toBe(12); // PlanCard: "Planned 20s, but the film will be about 12s"
    expect(20 - deliveredSeconds(four, free)).toBeGreaterThanOrEqual(1); // shortBy -> the warning shows
  });

  it("ambient shots are video clips too now (no living stills in films): the clip cap applies to every shot", () => {
    const shots = [5, 5, 5, 5].map((d, i) => ({ ...base().shots[0]!, id: `s${i}`, order: i + 1, durationSec: d, motion: i < 2 ? ("ambient" as const) : ("live" as const) }));
    expect(deliveredSeconds({ shots }, { mode: "free", maxClipSec: 3, smokeClipSec: null, minClipSec: 0 })).toBe(12); // 3 + 3 + 3 + 3
  });
});


describe("A2 planner rules (ROADMAP R2, R6, R7)", () => {
  const base = () => ({
    title: "t", realPeople: [],
    characters: [{ id: "c1", name: "Mara", description: "a hiker", appearance: { face: "oval", hair: "dark brown ponytail", build: "slim", outfit: "grey hooded jacket", footwear: "brown boots" } }],
    locations: [{ id: "l1", name: "Cliff", description: "a rock ledge over a misty canyon", interior: false, light: "soft overcast morning light" }],
    shots: [
      { id: "s1", order: 1, characterIds: ["c1"], locationId: "l1", action: "She stands at the edge and looks around.", firstFrame: "Wide shot, eye level. She stands at the cliff edge in the right third, small, facing away towards the canyon.", camera: "wide" as const, cameraMove: "helical" as const, cameraMoveText: "a helical motion around the subject", durationSec: 5, motion: "live" as const },
      { id: "s2", order: 2, characterIds: ["c1"], locationId: "l1", action: "She turns her head left.", firstFrame: "Medium shot, low angle. She stands in the centre, head turned slightly left, jacket hood down.", camera: "medium" as const, cameraMove: "static" as const, durationSec: 5, motion: "live" as const },
    ],
  });
  it("a person is never an ambient still (R6)", () => {
    const l = base();
    l.shots[0]!.motion = "ambient" as never;
    expect(checkShotList(ShotListSchema.parse(l)).join(" ")).toMatch(/s1 is "ambient" but shows c1/);
    const empty = base();
    Object.assign(empty.shots[0]!, { motion: "ambient", characterIds: [] });
    expect(checkShotList(ShotListSchema.parse(empty))).toEqual([]);
  });
  it("an outdoor place has no indoor words (R2)", () => {
    const l = base();
    l.locations[0]!.light = "warm light from a window";
    expect(checkShotList(ShotListSchema.parse(l)).join(" ")).toMatch(/l1 is outdoors .* "window"/);
  });
  it("live shots at the model's native length (R7)", () => {
    const l = ShotListSchema.parse(base());
    const three = { ...l, shots: [...l.shots, { ...l.shots[1]!, id: "s3", order: 3 }] };
    expect(checkTargetLength(l, 10, 5)[0]).toMatch(/plan exactly 3 shots/); // 2 x 5 s leaves no handle on the first shot
    expect(checkTargetLength(three, 10, 5)).toEqual([]);
    expect(checkTargetLength({ ...l, shots: [l.shots[0]!] }, 10, 5)[0]).toMatch(/plan exactly 3 shots/);
    const lens = assignDurations(three, 10, 5).shots.map((x) => x.durationSec);
    expect(lens.reduce((a, b) => a + b, 0)).toBe(10);
    expect(lens.slice(0, -1).every((x) => x <= 4)).toBe(true); // handles: only the payoff (last) may use the whole clip
  });
});

describe("A2 gate fixes: variety, framing/emotion locks, scene light", () => {
  const base = () => ({
    title: "t", realPeople: [],
    characters: [{ id: "c1", name: "Tom", description: "a man", appearance: { face: "oval", hair: "short dark", build: "slim", outfit: "navy sweater", footwear: "black shoes" } }],
    locations: [{ id: "l1", name: "Study", description: "a small study by a window", interior: true, light: "dusk, cool blue window light" }],
    locks: [] as { kind: "framing" | "emotion"; text: string }[],
    shots: [
      { id: "s1", order: 1, characterIds: ["c1"], locationId: "l1", action: "He reads the letter.", firstFrame: "Medium shot, eye level. He holds a letter in both hands, eyes on the page.", camera: "medium" as const, durationSec: 5 },
      { id: "s2", order: 2, characterIds: ["c1"], locationId: "l1", action: "He tears up.", firstFrame: "Close shot, eye level. His face, eyes wet, a tear on his cheek.", camera: "close" as const, durationSec: 5 },
    ],
  });
  it("back-to-back shots in one place differ in size or angle", () => {
    const l = base();
    l.shots[1]!.camera = "medium" as never;
    expect(checkShotList(ShotListSchema.parse(l)).join(" ")).toMatch(/s1 and s2 follow each other .* same size/);
    expect(checkShotList(ShotListSchema.parse({ ...l, shots: [l.shots[0], { ...l.shots[1], angle: "low" }] }))).toEqual([]);
  });
  it("framing and emotion locks reach a shot verbatim", () => {
    const l = base();
    l.locks = [{ kind: "emotion", text: "tears up" }, { kind: "framing", text: "close-up" }];
    const errs = checkShotList(ShotListSchema.parse(l)).join(" ");
    expect(errs).toMatch(/emotion "tears up"; copy those exact words into "emotion"/);
    expect(errs).toMatch(/"close-up"; copy those exact words into "framingText"/);
    Object.assign(l.shots[1]!, { emotion: "slowly tears up", framingText: "close-up" });
    expect(checkShotList(ShotListSchema.parse(l))).toEqual([]);
  });
  it("time of day comes from the location's light, the same in every shot", () => {
    const l = base();
    l.shots[0]!.firstFrame += " Warm sunset light.";
    expect(checkShotList(ShotListSchema.parse(l)).join(" ")).toMatch(/s1 firstFrame says "sunset"/);
    l.shots[0]!.firstFrame = l.shots[0]!.firstFrame.replace("sunset", "dusk");
    expect(checkShotList(ShotListSchema.parse(l))).toEqual([]);
  });
});

describe("A2.5 story & flow", () => {
  const story = () => ShotListSchema.parse({
    title: "t", realPeople: [],
    characters: [{ id: "c1", name: "Tom", description: "a man", appearance: { face: "oval", hair: "short dark", build: "slim", outfit: "navy sweater", footwear: "black shoes" } }],
    locations: [{ id: "l1", name: "Study", description: "a small study", interior: true, light: "dusk, cool blue window light" }],
    beats: [{ id: "b1", kind: "hook", text: "A letter arrives.", importance: 1 }, { id: "b2", kind: "turn", text: "He reads it.", importance: 2 }, { id: "b3", kind: "payoff", text: "He tears up.", importance: 3 }],
    shots: [
      { id: "s1", order: 1, beatId: "b1", characterIds: ["c1"], locationId: "l1", action: "He opens the envelope.", firstFrame: "Wide shot. He sits at the desk, thumb under the flap.", camera: "wide", change: { kind: "info", text: "A handwritten letter has come." }, endState: "Letter unfolded in both hands." },
      { id: "s2", order: 2, beatId: "b2", characterIds: ["c1"], locationId: "l1", action: "He reads.", firstFrame: "Medium shot. Letter unfolded in both hands, eyes on the page.", camera: "medium", change: { kind: "action", text: "He reads to the last line." }, endState: "Letter lowered to his lap." },
      { id: "s3", order: 3, beatId: "b3", characterIds: ["c1"], locationId: "l1", action: "He tears up.", firstFrame: "Close shot. His face, eyes wet.", camera: "close", change: { kind: "emotion", text: "Grief shows on his face." } },
    ],
  });
  it("a complete beat sheet passes", () => expect(checkShotList(story(), { story: true })).toEqual([]));
  it("beats first: hook first, payoff last, every shot on a beat and changing something", () => {
    const l = story();
    l.beats[0]!.kind = "build";
    l.shots[1]!.change = undefined;
    l.shots[0]!.endState = undefined;
    const errs = checkShotList(l, { story: true }).join(" | ");
    expect(errs).toMatch(/first beat must be the "hook"/);
    expect(errs).toMatch(/s2 needs "change"/);
    expect(errs).toMatch(/s1 needs "endState"/);
    expect(checkShotList(ShotListSchema.parse({ ...story(), beats: [] }), { story: true })[0]).toMatch(/plan the beat sheet first/);
  });
  it("pacing: the longest clips go to the most important beats", () => {
    const l = story();
    expect(assignDurations(l, 13, 5).shots.map((s) => s.durationSec)).toEqual([4, 4, 5]); // the payoff gets the whole 5 s clip; the rest <= 4 s (1 s handle)
  });
  it("coverage: the key moment with 3+ shots runs wide -> medium -> close", () => {
    const l = story();
    for (const s of l.shots) s.beatId = "b3";
    const coverage = () => checkShotList(l, { story: true }).filter((e) => /wide -> medium -> close/.test(e));
    expect(coverage()).toEqual([]);
    l.shots[0]!.camera = "close";
    l.shots[1]!.camera = "close";
    l.shots[2]!.camera = "wide";
    expect(coverage()).toHaveLength(1); // the close-up comes before any wider shot
  });
});

describe("films without people; identity only for recurring subjects (A2 step 2)", () => {
  const candle = () => ShotListSchema.parse({
    title: "Candle", realPeople: [], characters: [],
    subjects: [{ id: "x1", name: "Candle", kind: "object", description: "a white pillar candle on a dark wooden table" }],
    locations: [{ id: "l1", name: "Dark room", description: "a dark room with a wooden table", interior: true, light: "a single candle flame, warm, the rest in shadow" }],
    shots: [{ id: "s1", order: 1, characterIds: [], subjectIds: ["x1"], locationId: "l1", firstFrame: "Close shot, eye level. The candle stands in the centre, flame upright, background in shadow.", action: "The flame flickers.", camera: "close", durationSec: 5, motion: "live" }],
  });
  it("a film with zero people plans and checks clean; the subject is live, never a still", () => {
    expect(checkShotList(candle())).toEqual([]);
    const still = candle();
    still.shots[0]!.motion = "ambient";
    expect(checkShotList(still).join(" ")).toMatch(/ambient" but shows x1/);
  });
  it("an identity reference only for subjects/people in 2+ shots (or with a user photo)", () => {
    const one = candle();
    expect([...identityIds(one)]).toEqual([]);
    const two = { ...one, shots: [...one.shots, { ...one.shots[0]!, id: "s2", order: 2, camera: "wide" as const, firstFrame: "Wide shot, high angle. The table in the lower third with the candle at its far end." }] };
    expect([...identityIds(two)]).toEqual(["x1"]);
  });
});

describe("clip plan: any 4-30 s length in the model's clip lengths (Wan: 4n+1 frames, up to 81)", () => {
  it("splits into full 5 s clips plus at most one shorter clip, summing exactly", async () => {
    const { clipPlan } = await import("./shotList");
    expect(clipPlan(15, 5)).toEqual([5, 5, 5]);
    expect(clipPlan(8, 5)).toEqual([5, 3]);
    expect(clipPlan(12, 5)).toEqual([5, 4, 3]);
    expect(clipPlan(6, 5)).toEqual([3, 3]);
    expect(clipPlan(4, 5)).toEqual([4]);
    expect(clipPlan(30, 5)).toEqual([5, 5, 5, 5, 5, 5]);
    for (let t = 4; t <= 30; t++) {
      const p = clipPlan(t, 5);
      expect(p.reduce((a, b) => a + b, 0)).toBe(t);
      expect(p.every((x) => x >= 3 || p.length === 1)).toBe(true);
      expect(p.every((x) => x <= 5)).toBe(true);
    }
  });
});

describe("A2.5 reference video STRUCTURE: pacing in code", () => {
  it("copies the reference's pacing curve onto the film's length, each shot 1-5 s, summing exactly", async () => {
    const { durationsFromPacing, structureShotCount } = await import("./shotList");
    const ref = [5.4, 2.3, 17, 0.7, 0.7, 0.6, 0.8, 1.8]; // Whacky ideas, before soft cuts
    const n = structureShotCount(ref.length, 30, 5);
    expect(n).toBe(8);
    const lens = durationsFromPacing(ref, 30, 5, n);
    expect(lens.reduce((a, b) => a + b, 0)).toBe(30);
    expect(lens.every((l) => l >= 1 && l <= 5)).toBe(true);
    expect(lens[0]!).toBeGreaterThan(lens[3]!); // long shots stay longer than the quick cuts
    expect(structureShotCount(16, 15, 5)).toBe(15); // never more shots than seconds
    expect(structureShotCount(3, 30, 5)).toBe(8); // never fewer than the handle minimum: payoff 5 s + 4 s shots
  });
});

describe("PHASE 4 continuity fields and checks (EDITOR_PASS §6)", () => {
  const plan = (shots: Record<string, unknown>[]) => ShotListSchema.parse({
    title: "t", realPeople: [],
    characters: [{ id: "c1", name: "Ana", description: "a climber", appearance: { face: "oval", hair: "short dark", build: "slim", outfit: "red jacket", footwear: "hiking boots" } }],
    locations: [{ id: "l1", name: "Ridge", description: "a rocky ridge", interior: false }, { id: "l2", name: "Hut", description: "a stone hut", interior: true }],
    shots: shots.map((s, i) => ({ id: `s${i + 1}`, order: i + 1, characterIds: ["c1"], locationId: "l1", action: "She climbs up the rock.", firstFrame: `Shot ${i + 1}.`, camera: i % 2 ? "close" : "wide", ...s })),
  });
  it("the new fields parse and are optional (old plans stay valid)", async () => {
    const { checkContinuity } = await import("./shotList");
    const p = plan([{}, { continues: true, direction: "ltr" }, { timePasses: true, direction: null }]);
    expect(p.shots.map((s) => [s.continues, s.timePasses, s.direction])).toEqual([[undefined, undefined, undefined], [true, undefined, "ltr"], [undefined, true, null]]);
    expect(checkContinuity(p)).toEqual([]);
    expect(checkContinuity(base())).toEqual([]);
  });
  it("continues needs a shot before it in the same place, and never goes with timePasses", async () => {
    const { checkContinuity } = await import("./shotList");
    expect(checkContinuity(plan([{ continues: true }])).join(" ")).toMatch(/s1 has "continues": true but is the first shot/);
    expect(checkContinuity(plan([{}, { continues: true, locationId: "l2" }])).join(" ")).toMatch(/s2 has "continues": true but shot s1 before it is in another place \(l1 vs l2\)/);
    expect(checkContinuity(plan([{}, { continues: true, timePasses: true }])).join(" ")).toMatch(/s2 has both "continues" and "timePasses"/);
    // checked in story order, not array order
    const shuffled = plan([{}, { continues: true }]);
    shuffled.shots.reverse();
    expect(checkContinuity(shuffled)).toEqual([]);
  });
  it("screen direction: opposite ways back to back in one place need the reversal to be the action", async () => {
    const { checkContinuity } = await import("./shotList");
    expect(checkContinuity(plan([{ direction: "ltr" }, { direction: "rtl", change: { kind: "info", text: "x" } }])).join(" ")).toMatch(/s1 \(ltr\) and s2 \(rtl\) follow each other in the same place moving opposite ways/);
    expect(checkContinuity(plan([{ direction: "rtl" }, { direction: "ltr" }]))).toHaveLength(1);
    expect(checkContinuity(plan([{ direction: "ltr" }, { direction: "rtl", change: { kind: "action", text: "she turns back" } }]))).toEqual([]);
    expect(checkContinuity(plan([{ direction: "ltr" }, { direction: "rtl", locationId: "l2" }]))).toEqual([]); // a new place: a new scene
    expect(checkContinuity(plan([{ direction: "ltr" }, { direction: "toward" }]))).toEqual([]);
  });
  it("free-form direction words are normalised before validation", async () => {
    const { normalizeShotListJson } = await import("./shotList");
    const j = normalizeShotListJson({ shots: [{ direction: "left to right" }, { direction: "Towards camera" }, { direction: "none" }, { direction: "sideways" }] }) as { shots: { direction: unknown }[] };
    expect(j.shots.map((s) => s.direction)).toEqual(["ltr", "toward", null, "sideways"]);
  });
});
