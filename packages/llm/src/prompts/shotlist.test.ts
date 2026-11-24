import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parseScript } from "@frameloop/shared";
import { agentPlanPrompt, SHOTLIST_PROMPT_VERSION, SHOTLIST_SYSTEM } from "./shotlist";

describe("planner prompt v14: PHASE 4 continuity rules", () => {
  it("is versioned and states the continuity fields and rules", () => {
    expect(SHOTLIST_PROMPT_VERSION).toBe("shotlist-v31");
    expect(SHOTLIST_SYSTEM).toMatch(/"life" \(optional/);
    expect(SHOTLIST_SYSTEM).toMatch(/Never invent emptiness/);
    expect(SHOTLIST_SYSTEM).toMatch(/three-quarter view or profile/);
    // v15 (Desert Sunset items 5-6): pair lock + no human-animal touching, general wording (no case animals)
    expect(SHOTLIST_SYSTEM).toMatch(/"carries"/);
    expect(SHOTLIST_SYSTEM).toMatch(/People and animals do not touch on screen/);
    expect(SHOTLIST_SYSTEM).not.toMatch(/camel/i);
    expect(SHOTLIST_SYSTEM).toMatch(/"continues": true when this shot picks up the previous shot's action/);
    expect(SHOTLIST_SYSTEM).toMatch(/Its firstFrame starts from the previous shot's\s+endState pose/);
    expect(SHOTLIST_SYSTEM).toMatch(/this shot ENDS MID-MOTION/); // cut on action
    expect(SHOTLIST_SYSTEM).toMatch(/"timePasses": true when time passes before this shot/);
    expect(SHOTLIST_SYSTEM).toMatch(/"direction": the screen direction of the main movement: "ltr"/);
    expect(SHOTLIST_SYSTEM).toMatch(/screen direction is kept across every cut/);
  });
});

describe("planner prompt v18: Script mode parses, never rewrites (Part C)", () => {
  const script = readFileSync(join(__dirname, "../../../../evals/judge/regressions/lantern/script.txt"), "utf8");
  it("the Lantern script reaches the planner as its 5 scenes, verbatim, with each scene's shot allowance", () => {
    const scenes = parseScript(script);
    const p = agentPlanPrompt({ text: script, durationSec: 20, aspect: "16:9", references: [], clipSec: 5, shots: { min: 5, max: 6 }, scriptScenes: scenes });
    expect(p).toMatch(/<USER_SCRIPT>/);
    expect(p).not.toMatch(/<IDEA>|screenwriter/);
    for (const sc of scenes) expect(p).toContain(sc.text);
    expect(p).toMatch(/Scene 5 \(EXT\. STONE HOUSE - BLUE DUSK\), place: stone house, 1 to 2 shots/);
    expect(p).toMatch(/Scene 1 \(EXT\. SALT FLAT - BLUE DUSK\), place: salt flat, 1 shot:/);
    expect(SHOTLIST_SYSTEM).toMatch(/parse it, never rewrite it/);
    expect(SHOTLIST_SYSTEM).toMatch(/"seen from behind" = "facing": "away"/);
  });
});

describe("planner prompt v19 (Part B): Shot Spec v2", () => {
  it("asks for the spec fields, composition variety and one screen direction per place; the script still wins", () => {
    for (const f of ['"size"', '"third"', '"facing"', '"headroom"', '"cameraHeight"', '"lensMm"', '"move"', '"actionEnd"', '"eyeLine"', '"mood"', '"negatives"', '"anchors"', '"lightChange"']) expect(SHOTLIST_SYSTEM).toContain(f);
    expect(SHOTLIST_SYSTEM).toMatch(/never share the same size \+ third \+ facing/);
    expect(SHOTLIST_SYSTEM).toMatch(/Screen direction is kept within a place/);
    expect(SHOTLIST_SYSTEM).toMatch(/In a <USER_SCRIPT>, every size, view, framing and place the script states wins/);
  });
  it("the calm-wide style block only when picked", () => {
    const base = { text: "an old woman with a lantern", durationSec: 20, aspect: "16:9", references: [] };
    expect(agentPlanPrompt({ ...base, style: "calm_wide" })).toMatch(/<STYLE>\nCalm wide: .*Exactly ONE close-up/);
    expect(agentPlanPrompt(base)).not.toMatch(/<STYLE>/);
  });
});

describe("planner prompt v23: Part 8 kinetic camera + social", () => {
  it("lists the presets, the compound move, the restraint rule (one big move per 10 s on the emotional peak) and the social style", () => {
    expect(SHOTLIST_SYSTEM).toMatch(/crash_zoom_in, crash_zoom_out, dolly_zoom, whip_pan, hyperlapse, fpv or\s+bullet_time/);
    expect(SHOTLIST_SYSTEM).toMatch(/"move2" \(optional, rare\)/);
    expect(SHOTLIST_SYSTEM).toMatch(/at most ONE per 10 seconds of film/);
    expect(SHOTLIST_SYSTEM).toMatch(/emotional peak/);
    const p = agentPlanPrompt({ text: "a ferry crossing", durationSec: 30, aspect: "9:16", references: [], style: "social" });
    expect(p).toMatch(/<STYLE>\nSocial \(vertical 9:16, at most 35 seconds/);
    expect(p).toMatch(/HOOK the viewer in the first 2 seconds/);
  });
});

describe("planner v29 (batch 2, G): place fingerprints + places used before", () => {
  it("asks for a fingerprint and passes the owner's recent places on new plans only", () => {
    expect(SHOTLIST_SYSTEM).toMatch(/a FINGERPRINT of this exact place/);
    expect(SHOTLIST_SYSTEM).toMatch(/"spec.background"/);
    const p = agentPlanPrompt({ text: "a chase", durationSec: 20, aspect: "16:9", references: [], avoidPlaces: ["Alfama lane: Lisbon, tram tracks"] });
    expect(p).toContain("<PLACES_USED_BEFORE>\n- Alfama lane: Lisbon, tram tracks\nMake new places visibly different from these");
    expect(agentPlanPrompt({ text: "x", durationSec: 20, aspect: "16:9", references: [], avoidPlaces: ["a"], previousPlan: { shots: [] } })).not.toContain("PLACES_USED_BEFORE");
  });
});

describe("shotlist v30 (portal film)", () => {
  it("explains world_swap / turn_reveal and keeps a recurring anchor object as one subject", () => {
    expect(SHOTLIST_SYSTEM).toContain('"world_swap": the anchor object and the person stay EXACTLY where they are in the frame');
    expect(SHOTLIST_SYSTEM).toContain('"turn_reveal": this shot ends with the person turning around');
    expect(SHOTLIST_SYSTEM).toMatch(/A recurring anchor object that appears in different worlds .* is ONE\s+subject/);
  });
});

describe("E3 ad style block", () => {
  it("only an ad session gets the ad rules, with its look", async () => {
    const { agentPlanPrompt } = await import("./shotlist");
    const ad = agentPlanPrompt({ text: "x", durationSec: 30, aspect: "9:16", references: [], style: "ad", adLook: "ugc-phone" });
    expect(ad).toMatch(/<STYLE>\nAd \(a brand ad/);
    expect(ad).toMatch(/PACKSHOT/);
    expect(ad).toMatch(/phone video \(UGC\)/);
    expect(agentPlanPrompt({ text: "x", durationSec: 30, aspect: "16:9", references: [] })).not.toMatch(/PACKSHOT/);
  });
});
