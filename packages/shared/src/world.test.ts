import { describe, expect, it } from "vitest";
import { ShotListSchema } from "./shotList";
import { resolveSpec } from "./shotSpec";
import { compileKeyframePrompt, compileVeoPrompt, compileVideoPrompt } from "./compilePrompt";
import { clipPlanFor, clipProblems, type ClipReply } from "./clipCheck";
import { defaultLife, lifeBackground, lifeMotion, placeLife } from "./world";

/** Quality batch 2 (world): constructed fixtures, no LLM. */
const plan = (loc: Record<string, unknown>, extra: Record<string, unknown> = {}) => ShotListSchema.parse({
  title: "World", characters: [{ id: "c1", name: "Mira", description: "a woman in her thirties", appearance: { face: "oval", hair: "black bob", build: "slim", outfit: "green raincoat", footwear: "boots" } }], subjects: [],
  locations: [{ id: "l1", ...loc }],
  shots: [
    { id: "s1", order: 1, characterIds: ["c1"], locationId: "l1", camera: "wide", firstFrame: "Mira at the kerb, left third.", action: "She walks to the corner." },
    { id: "s2", order: 2, characterIds: ["c1"], locationId: "l1", camera: "medium", firstFrame: "Mira at the corner, three-quarter view.", action: "She looks up the street." },
  ],
  ...extra,
});

describe("A2: real-world life per place", () => {
  it("public places get a default life by kind; busy/quiet words set the density", () => {
    expect(defaultLife({ name: "High Street", description: "A wet city street with shops." })).toEqual({ items: ["pedestrians walking past", "a cyclist", "cars and a bus passing", "cars parked along the kerb", "lit shop windows"], density: "lively" });
    expect(defaultLife({ name: "Night market", description: "A bustling market under strings of bulbs." })?.density).toBe("busy");
    expect(defaultLife({ name: "Village square", description: "A small square by the church." })?.density).toBe("quiet");
    expect(defaultLife({ name: "The 42 bus", description: "The top deck of a city bus." })?.items[0]).toBe("seated passengers");
  });
  it("is off for places that are not public, and for a place whose words say empty / deserted", () => {
    expect(defaultLife({ name: "Ridge", description: "A rocky mountain ridge." })).toBeUndefined();
    expect(defaultLife({ name: "Main street", description: "A deserted main street at dawn." })).toBeUndefined();
    expect(defaultLife({ name: "Platform", description: "An empty station platform." })).toBeUndefined();
    // a non-public place the plan marked "crowd" still gets life
    expect(defaultLife({ name: "Hall", description: "A wedding hall.", crowd: true })?.items).toEqual(["passers-by going about their day"]);
  });
  it("the plan's own life wins; items [] = the user asked for it empty", () => {
    expect(placeLife({ name: "Street", description: "A street.", life: { items: ["taxis with wet headlights"], density: "busy" } })).toEqual({ items: ["taxis with wet headlights"], density: "busy" });
    expect(placeLife({ name: "Street", description: "A street.", life: { items: [], density: "quiet" } })).toBeUndefined();
  });
  it("compiles into the keyframe (setting), the Wan prompt and the Veo prompt with background motion", () => {
    const l = plan({ name: "High Street", description: "A wet city street with shops.", interior: false });
    const spec = resolveSpec(l, l.shots[0]!);
    expect(spec.place?.life?.density).toBe("lively");
    const kf = compileKeyframePrompt(spec);
    expect(kf).toContain("Real-world life in the background (the everyday life of the place going on around): pedestrians walking past, a cyclist, cars and a bus passing");
    expect(kf).toContain("the main people stay the focus");
    const wan = compileVideoPrompt(spec), veo = compileVeoPrompt(spec);
    for (const p of [wan, veo]) {
      expect(p).toContain("Background life keeps moving: people walk past in the background at an everyday pace; cars and traffic pass by behind them; a cyclist rides through.");
    }
  });
  it("a place without life compiles as before (no life line), and its spec has no life (older hashes kept)", () => {
    const l = plan({ name: "Ridge", description: "A rocky mountain ridge.", interior: false });
    const spec = resolveSpec(l, l.shots[0]!);
    expect(spec.place).not.toHaveProperty("life");
    expect(compileKeyframePrompt(spec)).not.toMatch(/Real-world life/);
    expect(compileVideoPrompt(spec)).not.toMatch(/Background life/);
  });
  it("quiet life: someone now and then; birds", () => {
    expect(lifeMotion({ items: ["a dog walker", "pigeons on the grass"], density: "quiet" })).toBe("Background life keeps moving: now and then someone walks past in the background; birds hop and take off");
  });
  it("clip check: passers-by coming and going is not a body defect in a place with life; it still is elsewhere", () => {
    const reply: ClipReply = { frames: [1, 3, 2, 4, 2].map((people) => ({ people, animals: [], note: "" })), sameKind: { answer: "yes", reason: "ok" }, bodiesIntact: { answer: "yes", reason: "ok" } };
    const sheets = [{ description: "Mira: a woman", kind: "person" }];
    expect(clipProblems(reply, clipPlanFor(sheets, 1, 5)).hard[0]).toMatch(/people per frame 1,3,2,4,2/);
    const bg = lifeBackground({ items: ["pedestrians walking past", "pigeons"], density: "lively" });
    expect(bg).toEqual({ people: true, animals: true });
    expect(clipProblems(reply, clipPlanFor(sheets, 1, 5, bg)).hard).toEqual([]);
    // a broken body is still caught
    expect(clipProblems({ ...reply, bodiesIntact: { answer: "no", reason: "two bodies merge" } }, clipPlanFor(sheets, 1, 5, bg)).hard).toEqual(["bodies merge or split: two bodies merge"]);
    expect(lifeBackground(undefined)).toBeUndefined();
  });
});

describe("batch 2: the hero moves THROUGH the life (spec.crowd + action tracking)", () => {
  const street = { name: "High Street", description: "A wet city street with shops.", interior: false };
  it("crowd 'reacts' compiles into the keyframe, Wan and Veo prompts; 'none' or unset adds nothing", () => {
    const l = plan(street);
    const shots = l.shots.map((s, i) => ({ ...s, action: "She sprints between the people.", spec: i === 0 ? { crowd: "reacts" as const, move: "track_behind" as const } : { crowd: "none" as const } }));
    const r = resolveSpec({ ...l, shots }, shots[0]!);
    expect(r.crowd).toBe("reacts");
    expect(r.intensity).toBe("fast");
    expect(compileKeyframePrompt(r)).toContain("Mira moving through the people and traffic of the place; the people nearest react: one turns their head, one steps aside");
    for (const p of [compileVideoPrompt(r), compileVeoPrompt(r)]) expect(p).toContain("Mira weaves between the people and vehicles; the background people react as Mira passes: heads turn, someone steps aside, a cyclist swerves, a car brakes; people pass close to the lens in the foreground (foreground parallax).");
    expect(compileVeoPrompt(r)).toContain("Camera: Tracking shot: the camera tracks with the subject from close behind, keeping pace with them (running speed when they run), handheld energy, foreground people passing close to the lens.");
    expect(compileVideoPrompt(r)).toContain("Camera: The camera follows close behind the subject, keeping pace with them, handheld energy");
    const none = resolveSpec({ ...l, shots }, shots[1]!);
    expect(none).not.toHaveProperty("crowd");
    expect(compileVideoPrompt(none)).not.toMatch(/weaves between/);
  });
  it("crowd 'passes': people walk past close to the lens", () => {
    const l = plan(street);
    const shots = l.shots.map((s) => ({ ...s, spec: { crowd: "passes" as const } }));
    expect(compileVideoPrompt(resolveSpec({ ...l, shots }, shots[0]!))).toContain("Background people walk past, some close to the lens in the foreground");
  });
});

describe("F: ensemble extras + era", () => {
  const bus = { name: "The night bus", description: "The lower deck of a city bus.", interior: true, extras: ["an old man in a flat cap by the window", "a woman in a brown coat reading a paperback"] };
  it("the same extras go into every shot at the place (keyframe + Wan + Veo); the era into every prompt", () => {
    const l = plan(bus, { era: "1970s" });
    const specs = l.shots.map((s) => resolveSpec(l, s));
    for (const spec of specs) {
      expect(spec.place?.extras).toEqual(bus.extras);
      expect(spec.era).toBe("1970s");
      const kf = compileKeyframePrompt(spec);
      expect(kf).toContain("Background extras, the same people in every shot of this place, each in the same spot and clothes: an old man in a flat cap by the window; a woman in a brown coat reading a paperback; they are background, never the main people");
      expect(kf).toContain("Period: 1970s: every garment, hairstyle, vehicle, sign, shopfront and prop belongs to that era");
      for (const p of [compileVideoPrompt(spec), compileVeoPrompt(spec)]) {
        expect(p).toContain("The same background extras stay in their places, each keeping to their small activity: an old man in a flat cap by the window; a woman in a brown coat reading a paperback.");
        expect(p).toContain("Period: 1970s");
      }
    }
  });
  it("a location's own era wins over the film's; no era / no extras = nothing added", () => {
    const l = plan({ ...bus, era: "1920s" }, { era: "1970s" });
    expect(resolveSpec(l, l.shots[0]!).era).toBe("1920s");
    const plain = plan({ name: "Ridge", description: "A rocky ridge." });
    const spec = resolveSpec(plain, plain.shots[0]!);
    expect(spec).not.toHaveProperty("era");
    expect(spec.place).not.toHaveProperty("extras");
    expect(compileKeyframePrompt(spec)).not.toMatch(/Period:|Background extras/);
  });
});

describe("E: the surreal layer", () => {
  const whale = { element: "a humpback whale", behaviour: "floats slowly in the sky above her", scale: "huge, 30x her height" };
  it("compiles with physics wording into the keyframe and moves in the Wan + Veo prompts; unplanned = nothing", () => {
    const l = plan({ name: "Ridge", description: "A rocky ridge.", interior: false });
    const shots = l.shots.map((s, i) => ({ ...s, spec: i === 0 ? { surreal: [whale] } : {} }));
    const r = resolveSpec({ ...l, shots }, shots[0]!);
    expect(r.surreal).toEqual([whale]);
    const kf = compileKeyframePrompt(r);
    expect(kf).toContain("Surreal element, photographed for real: a humpback whale floats slowly in the sky above her (huge, 30x her height); it casts a real shadow on the ground");
    expect(kf).toMatch(/lit by the scene's own light with a rim of light from the sun/);
    expect(kf).toMatch(/atmospheric perspective and haze with its distance, with photoreal texture/);
    for (const p of [compileVideoPrompt(r), compileVeoPrompt(r)]) expect(p).toContain("The surreal element moves as planned: a humpback whale floats slowly in the sky above her (huge, 30x her height); its shadow and reflections move with it");
    const plain = resolveSpec({ ...l, shots }, shots[1]!);
    expect(plain).not.toHaveProperty("surreal");
    expect(compileKeyframePrompt(plain)).not.toMatch(/Surreal element/);
  });
  it("an empty landscape with a declared creature keeps only people out of the negatives", () => {
    const l = ShotListSchema.parse({ title: "t", locations: [{ id: "l1", name: "Dunes", description: "Sand dunes." }], shots: [{ id: "s1", order: 1, characterIds: [], locationId: "l1", camera: "wide", firstFrame: "Dunes.", action: "Wind.", spec: { surreal: [whale] } }] });
    expect(resolveSpec(l, l.shots[0]!).negatives).toEqual(["people"]);
  });
  it("clip check: a declared surreal creature is not an extra animal", () => {
    const reply: ClipReply = { frames: [0, 1, 2, 3, 4].map(() => ({ people: 1, animals: [{ looksLike: "whale", head: "grey", body: "grey", headMatchesBody: "yes" as const }], note: "" })), sameKind: { answer: "yes", reason: "ok" }, bodiesIntact: { answer: "yes", reason: "ok" } };
    const sheets = [{ description: "Mira: a woman", kind: "person" }];
    expect(clipProblems(reply, clipPlanFor(sheets, 1, 5)).soft).toEqual(["1 animals in every frame, 0 planned"]);
    expect(clipProblems(reply, { ...clipPlanFor(sheets, 1, 5), surreal: 1 }).soft).toEqual([]);
  });
});

describe("G: place fingerprints, anti-repeat, variety inside one place", () => {
  it("a generic place fails the fingerprint check; a specific one passes", async () => {
    const { checkPlaceFingerprints, placeSpecifics } = await import("./world");
    expect(checkPlaceFingerprints({ locations: [{ id: "l1", name: "Street", description: "A city street." }] })[0]).toMatch(/location l1 \("Street"\) is described too generically \(no concrete specifics\)/);
    expect(checkPlaceFingerprints({ locations: [{ id: "l1", name: "Street", description: "A wet cobblestone street." }] })[0]).toMatch(/only: wet, cobblestone/);
    const alfama = { id: "l2", name: "Alfama lane", description: "A steep lane in Lisbon's Alfama, ochre and blue azulejo facades, tram tracks curving past laundry lines between iron balconies, light drizzle." };
    expect(checkPlaceFingerprints({ locations: [alfama] })).toEqual([]);
    expect(placeSpecifics(alfama.description)).toEqual(expect.arrayContaining(["Lisbon", "Alfama", "ochre", "azulejo", "tram tracks", "drizzle"]));
  });
  it("notes of the owner's recent films' places: newest first, deduped, capped; junk plans skipped", async () => {
    const { pastPlaceNotes } = await import("./world");
    const plans = [
      { locations: [{ name: "Alfama lane", description: "Lisbon, ochre azulejo facades, tram tracks, drizzle." }, { name: "Ridge", description: "A ridge." }] },
      null, { title: "no locations" },
      { locations: [{ name: "alfama lane", description: "again" }, { name: "Night market", description: "Taipei, neon signs, steam, lanterns." }] },
    ];
    expect(pastPlaceNotes(plans)).toEqual(["Alfama lane: Alfama, Lisbon, ochre, azulejo, tram tracks", "Ridge", "Night market: night, Taipei, neon, signs, steam"]);
    expect(pastPlaceNotes(plans, 2)).toHaveLength(2);
  });
  it("inside one place: the same size, camera height and background twice in a row is flagged; a new background or height passes", async () => {
    const { checkComposition } = await import("./shotSpec");
    const mk = (specs: Record<string, unknown>[]) => { const l = plan({ name: "Lane", description: "A lane." }); return { ...l, shots: l.shots.map((s, i) => ({ ...s, camera: "medium" as const, spec: { size: "medium", third: i ? "right" : "left", ...specs[i] } })) } as typeof l; };
    const same = checkComposition(mk([{}, {}]));
    expect(same.some((e) => /same size, camera height \(eye\) and background; move the camera for s2/.test(e))).toBe(true);
    expect(checkComposition(mk([{ background: "the bakery awning" }, { background: "the river wall" }])).filter((e) => /camera height/.test(e))).toEqual([]);
    expect(checkComposition(mk([{}, { cameraHeight: "high" }])).filter((e) => /camera height/.test(e))).toEqual([]);
  });
  it("the background compiles into the keyframe", () => {
    const l = plan({ name: "Lane", description: "A lane." });
    const shots = l.shots.map((s) => ({ ...s, spec: { background: "the bakery's striped awning and the tram stop" } }));
    expect(compileKeyframePrompt(resolveSpec({ ...l, shots }, shots[0]!))).toContain("Behind Mira: the bakery's striped awning and the tram stop");
  });
});
