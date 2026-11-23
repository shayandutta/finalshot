import { describe, expect, it } from "vitest";
import { CONTINUITY_SYSTEM, continuityPrompt } from "./continuity";

describe("continuity prompt: the planned appearance is the source of truth", () => {
  it("marks a character with a locked appearance as PLANNED APPEARANCE", () => {
    const p = continuityPrompt({
      characters: [{ description: "Leo: a quiet man. Face: glasses. Hair: brown. Build: slim. Outfit: grey t-shirt, dark shorts. Footwear: barefoot." }],
      action: "eats", otherShots: 2,
    });
    expect(p).toContain("Image 1: character reference. PLANNED APPEARANCE (source of truth): Leo");
    expect(p).toContain("Image 2: a frame from ANOTHER shot");
    expect(p).toContain("Image 4: shot frame 1 (start)");
  });

  it("older plans without an appearance fall back to comparing shots", () => {
    expect(continuityPrompt({ characters: [{ description: "Leo: grey t-shirt" }], action: "eats" })).not.toContain("PLANNED APPEARANCE");
    expect(CONTINUITY_SYSTEM).toMatch(/never answer outfit "no" for this shot because another shot differs/);
    expect(CONTINUITY_SYSTEM).toMatch(/the other shots ARE the reference/);
  });
});

describe("continuity prompt v9: gaze and props", () => {
  it("asks gaze and props only when the plan gives them", () => {
    const base = { action: "eats", characters: [], frames: 1 };
    const none = continuityPrompt(base);
    expect(none).not.toMatch(/PLANNED GAZE|EARLIER IN THIS SCENE/);
    const p = continuityPrompt({ ...base, gaze: "nobody looks into the camera", priorState: "the paratha is half eaten" });
    expect(p).toMatch(/PLANNED GAZE \(answer "gaze"\): nobody looks into the camera/);
    expect(p).toMatch(/EARLIER IN THIS SCENE \(answer "props": objects keep this state\): the paratha is half eaten/);
    expect(CONTINUITY_SYSTEM).toMatch(/- gaze:/);
    expect(CONTINUITY_SYSTEM).toMatch(/- props:/);
  });
});

describe("judge v10: same person and same light as the previous shot", () => {
  it("asks both against the previous shot image", async () => {
    const { CONTINUITY_SYSTEM, continuityPrompt } = await import("./continuity");
    expect(CONTINUITY_SYSTEM).toMatch(/samePerson: is the main person the SAME PERSON/);
    expect(CONTINUITY_SYSTEM).toMatch(/sameLight: is it the SAME LIGHT/);
    expect(continuityPrompt({ action: "a", characters: [], previousShot: true, frames: 1 } as never)).toMatch(/"samePerson" and "sameLight" against the PREVIOUS SHOT/);
  });
});

describe("judge v12: onePlace looks at the foreground ground", () => {
  it("a flat paved foreground under a ridge is a no", async () => {
    const { CONTINUITY_SYSTEM } = await import("./continuity");
    expect(CONTINUITY_SYSTEM).toMatch(/INCLUDING THE\s+GROUND IN THE FOREGROUND/);
    expect(CONTINUITY_SYSTEM).toMatch(/a road, a car park, a lookout platform/);
  });
});

describe("editor pass: the cut prompt (§8)", () => {
  it("names both frames, the end state and whether time passes", async () => {
    const { CUT_SYSTEM, cutPrompt } = await import("./continuity");
    const p = cutPrompt({ from: { id: "s2", action: "climbs the ridge", camera: "medium", endState: "one hand on the top ledge" }, to: { id: "s3", action: "reaches the top", camera: "close_up" } });
    expect(p).toContain("Image 1 = the last frame of shot s2, medium: climbs the ridge (it ends: one hand on the top ledge)");
    expect(p).toContain("Image 2 = the first frame of shot s3, close_up: reaches the top");
    expect(p).toContain("No time passes");
    expect(cutPrompt({ from: { id: "a", action: "x" }, to: { id: "b", action: "y" }, timePasses: true })).toContain("time passes between these shots");
    for (const k of ["person", "place", "light", "direction"]) expect(CUT_SYSTEM).toContain(`- ${k}:`);
  });
});

describe("judge v13: lens (wide-angle distortion / low-angle close face)", () => {
  it("asks it only when told the shot is a close/medium of a person", async () => {
    const { CONTINUITY_SYSTEM, continuityPrompt } = await import("./continuity");
    expect(CONTINUITY_SYSTEM).toMatch(/lens: does a close or medium shot of a person look shot on a NATURAL portrait lens/);
    expect(continuityPrompt({ action: "a", characters: [], frames: 1, lens: true } as never)).toMatch(/answer "lens"/);
    expect(continuityPrompt({ action: "a", characters: [], frames: 1 } as never)).not.toMatch(/answer "lens"/);
  });
});

describe("judge v14: gaze at the pupils, hero objects counted, ground on wide keyframes, sameLight", () => {
  it("bumps the version (it is part of the cache key)", async () => {
    const { CONTINUITY_PROMPT_VERSION } = await import("./continuity");
    expect(CONTINUITY_PROMPT_VERSION).toBe("continuity-v24");
    // v15: gaze from the image, not the plan (Red Door sh7: a plan said "embracing the view", the face stared into the lens)
    expect(CONTINUITY_SYSTEM).toMatch(/from the IMAGE, never from the plan/);
    // general wording only: no example from a regression case (doors) in the prompt
    expect(CONTINUITY_SYSTEM).not.toMatch(/\bdoors?\b/i);
  });
  it("gaze: any eye contact with the lens or a smile at the camera is a no; facing the camera is not looking into it", async () => {
    const { CONTINUITY_SYSTEM } = await import("./continuity");
    expect(CONTINUITY_SYSTEM).toMatch(/Look at the PUPILS of every visible face/);
    expect(CONTINUITY_SYSTEM).toMatch(/eye contact with the camera, even a\s+slight or relaxed one/);
    expect(CONTINUITY_SYSTEM).toMatch(/a smile at the camera/);
    expect(CONTINUITY_SYSTEM).toMatch(/must still look PAST the lens/);
  });
  it("hero objects: listed only when the shot plans some, counted per item", async () => {
    const { CONTINUITY_SYSTEM, continuityPrompt } = await import("./continuity");
    expect(CONTINUITY_SYSTEM).toMatch(/OBJECTS\. When HERO OBJECTS TO COUNT are listed/);
    expect(CONTINUITY_SYSTEM).toMatch(/two identical objects side by side = 2/);
    const base = { action: "she opens the door", characters: [], frames: 1 };
    expect(continuityPrompt(base)).not.toMatch(/HERO OBJECTS/);
    expect(continuityPrompt({ ...base, objects: ["Red Door: a freestanding crimson door"] })).toContain('HERO OBJECTS TO COUNT (one of each is planned; answer "objects"): Red Door: a freestanding crimson door');
  });
  it("onePlace names flat slabs and ice sheets under a rocky place; sameLight names time of day, direction and colour temperature", async () => {
    const { CONTINUITY_SYSTEM } = await import("./continuity");
    expect(CONTINUITY_SYSTEM).toMatch(/a flat slab, an ice sheet, a frozen lake, a salt flat/);
    expect(CONTINUITY_SYSTEM).toMatch(/sameLight: is it the SAME LIGHT as the PREVIOUS SHOT image/);
    expect(CONTINUITY_SYSTEM).toMatch(/colour\s+temperature \(cool blue, neutral, warm golden\)/);
    expect(CONTINUITY_SYSTEM).toMatch(/blue dusk then bright day/);
  });
});

describe("judge v16 (Desert Sunset): animals counted, heads/bodies/legs counted, backdrop on references", () => {
  it("the system prompt counts every animal and each planned body's heads, bodies and legs, with the generic rule", async () => {
    const { CONTINUITY_SYSTEM, CONTINUITY_PAIR_SYSTEM } = await import("./continuity");
    expect(CONTINUITY_SYSTEM).toMatch(/ANIMALS\. When COUNT THE ANIMALS is asked/);
    expect(CONTINUITY_SYSTEM).toMatch(/Look at BOTH ends of the body/);
    expect(CONTINUITY_SYSTEM).toMatch(/an animal the plan does not mention still counts/);
    expect(CONTINUITY_SYSTEM).toMatch(/BODIES TO COUNT\. When BODIES TO COUNT are listed/);
    expect(CONTINUITY_SYSTEM).toMatch(/The general rule for a person or an animal: count its heads, legs and bodies/);
    expect(CONTINUITY_SYSTEM).toMatch(/a reference image with the same defect does not make it right/);
    expect(CONTINUITY_SYSTEM).toMatch(/- backdrop: is the background PLAIN/);
    expect(CONTINUITY_SYSTEM).toMatch(/"creatures": \[\{"item": "\.\.\.", "count": 1, "heads": 1, "bodies": 1, "legs": 2, "expectedLegs": 2, "whole": true/);
    expect(CONTINUITY_PAIR_SYSTEM).toMatch(/BODIES TO COUNT/);
  });
  it("general wording only: no animal, place or costume from a regression case is named in the prompt", async () => {
    const { CONTINUITY_SYSTEM, CONTINUITY_PAIR_SYSTEM } = await import("./continuity");
    for (const p of [CONTINUITY_SYSTEM, CONTINUITY_PAIR_SYSTEM]) {
      expect(p).not.toMatch(/camel|hump|dromedar|horse|dog|cat\b|turban|desert|dune|sand|\bdoors?\b/i);
    }
  });
  it("the keyframe body count sees one image and no plan; it counts heads at both ends, bodies and legs; general wording", async () => {
    const { COUNT_SYSTEM, COUNT_PROMPT_VERSION, countPrompt } = await import("./continuity");
    expect(COUNT_PROMPT_VERSION).toBe("count-v1");
    expect(COUNT_SYSTEM).toMatch(/You get no\s+story and no plan/);
    expect(COUNT_SYSTEM).toMatch(/The general rule for an animal: count its heads, legs and bodies/);
    expect(COUNT_SYSTEM).toMatch(/Look at BOTH ends of the body/);
    expect(COUNT_SYSTEM).toMatch(/"animals": \[\{"kind": "<what animal>", "heads": 1, "bodies": 1, "legs": 4, "expectedLegs": 4, "whole": true/);
    expect(COUNT_SYSTEM).not.toMatch(/camel|hump|dromedar|horse|dog|cat\b|turban|desert|dune|sand|\bdoors?\b/i);
    expect(countPrompt()).toBe("Image 1: the photograph. Count the people and every animal, with each animal's heads, bodies and legs.");
  });
  it("asks animals, bodies and backdrop only when given", async () => {
    const { continuityPrompt } = await import("./continuity");
    const base = { action: "a", characters: [], frames: 1 };
    const none = continuityPrompt(base);
    expect(none).not.toMatch(/ANIMALS|BODIES TO COUNT|backdrop/);
    expect(continuityPrompt({ ...base, animalsPlanned: 0 })).toContain('COUNT THE ANIMALS (answer "animals"): every animal the shot frame shows, planned or not.');
    // the planned number is never shown: "PLANNED NUMBER OF ANIMALS: 0" anchored the count (an empty plan's animal counted 0)
    expect(continuityPrompt({ ...base, animalsPlanned: 2 })).not.toMatch(/ANIMALS[^\n]*\b2\b/);
    expect(continuityPrompt({ ...base, creatures: ["Beast: a grey beast"] })).toContain('BODIES TO COUNT (one of each is planned; answer "creatures"): Beast: a grey beast');
    expect(continuityPrompt({ ...base, backdrop: true })).toMatch(/answer "backdrop"/);
  });
});

describe("judge v20 (batch 2, A2): a place with everyday life", () => {
  it("background people and vehicles are expected; only the main people count; a copy of a main person still fails", async () => {
    const { CONTINUITY_SYSTEM, continuityPrompt } = await import("./continuity");
    expect(CONTINUITY_SYSTEM).toMatch(/samePersonRepeated is about a MAIN person/);
    const p = continuityPrompt({ action: "a", characters: [], frames: 1, plannedPeople: 1, crowd: true, life: "pedestrians walking past, cars passing" });
    expect(p).toContain("PLANNED NUMBER OF MAIN PEOPLE: 1. This place has everyday life in the background (pedestrians walking past, cars passing): background people and vehicles are expected.");
    expect(p).toContain("A second copy of a main person (the same face, hair and outfit) is still samePersonRepeated.");
    expect(continuityPrompt({ action: "a", characters: [], frames: 1, plannedPeople: 1 })).toContain("PLANNED NUMBER OF PEOPLE: 1");
  });
});

describe("judge v21 (batch 2): reacting background people", () => {
  it("are planned, never main people; gaze is on the main people", async () => {
    const { continuityPrompt } = await import("./continuity");
    const p = continuityPrompt({ action: "a", characters: [], frames: 1, plannedPeople: 1, crowd: true, reacts: true });
    expect(p).toContain("BACKGROUND PEOPLE REACT as planned");
    expect(p).toContain("the gaze check is about the main people only");
    expect(continuityPrompt({ action: "a", characters: [], frames: 1 })).not.toContain("REACT");
  });
});

describe("judge v22 (batch 2, F): background extras", () => {
  it("are listed as planned and never counted as main people", async () => {
    const { continuityPrompt } = await import("./continuity");
    expect(continuityPrompt({ action: "a", characters: [], frames: 1, plannedPeople: 1, crowd: true, extras: ["an old man in a flat cap", "a woman reading"] })).toContain("BACKGROUND EXTRAS of this place (planned, allowed; never main people, never counted in peopleCount, never samePersonRepeated): an old man in a flat cap; a woman reading");
  });
});

describe("judge v23 (batch 2, E): the surreal layer", () => {
  it("declared elements are allowed and checked present + lit; undeclared impossible elements fail placeTruth", async () => {
    const { CONTINUITY_SYSTEM, continuityPrompt } = await import("./continuity");
    expect(CONTINUITY_SYSTEM).toMatch(/- surreal: for each element under SURREAL ELEMENTS/);
    expect(CONTINUITY_SYSTEM).toMatch(/an impossible element the plan does NOT declare/);
    expect(continuityPrompt({ action: "a", characters: [], frames: 1, surreal: ["a humpback whale: floats in the sky (huge)"] })).toContain('SURREAL ELEMENTS (declared by the plan: they are correct and never an unplanned animal, object or place; answer "surreal"): a humpback whale: floats in the sky (huge)');
  });
});

describe("judge v24 (batch 3, B3): identity lock", () => {
  it("lists the people to compare with their sheets and explains none / slight / different", async () => {
    const { CONTINUITY_SYSTEM, continuityPrompt } = await import("./continuity");
    expect(CONTINUITY_SYSTEM).toMatch(/IDENTITY LOCK \(only when IDENTITY LOCK is listed below\)/);
    expect(CONTINUITY_SYSTEM).toMatch(/"different" \(a\s+stranger/);
    expect(continuityPrompt({ action: "a", characters: [{ description: "Mira" }], frames: 5, identityLock: ["Mira, 30s"] })).toContain('IDENTITY LOCK (answer "identityDrift", one entry each, against their character reference images): Mira, 30s');
    expect(continuityPrompt({ action: "a", characters: [], frames: 1 })).not.toContain("IDENTITY LOCK");
  });
});
