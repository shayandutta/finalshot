import { describe, expect, it } from "vitest";
import { FilmInputsSchema, type FilmInputs } from "./inputs/filmInputs";
import { applyPreflightPatch, patchInputs, peopleNamed, placePhotoMismatch, preflight, scriptFitNote, spokenWords, type PreflightInput } from "./preflight";

const base: PreflightInput = { text: "A keeper relights an old lighthouse at dusk.", aspect: "16:9", durationSec: 30, workflow: "cinematic" };
const ids = (i: PreflightInput) => preflight(i).map((q) => q.id);
const inp = (x: Partial<FilmInputs>) => FilmInputsSchema.parse({ photos: ["p1"], ...x });

describe("preflight (Round 2c): code only, [] when everything fits", () => {
  it("all fine = [] (and it is pure: no network, no LLM; the module imports no client)", async () => {
    expect(preflight(base)).toEqual([]);
    expect(preflight({ ...base, inputs: inp({ script: "Hi, I'm in my room." }), library: [], attachments: [{ id: "a", hasFace: true, consent: true }], videoModel: "modal:wan22", videoModelOff: { "fal:mix": "needs FAL_KEY" } })).toEqual([]);
    const src = await import("node:fs").then((fs) => fs.readFileSync(new URL("./preflight.ts", import.meta.url), "utf8"));
    expect(src).not.toMatch(/@frameloop\/llm|fetch\(/);
  });

  it("every former checkInputs refusal is a question with one-tap fixes", () => {
    const two = preflight({ ...base, inputs: inp({ video: { assetId: "v", use: "full", durationSec: 20 }, audio: { mode: "continuous", assetId: "a" } }) });
    expect(two.map((q) => q.id)).toContain("inputs:two_voices");
    const q = two.find((x) => x.id === "inputs:two_voices")!;
    expect(q.options.map((o) => o.label)).toEqual(["The video's voice", "The recording", "Mix both"]);
    // each fix clears the question
    for (const o of q.options) expect(ids(applyPreflightPatch({ ...base, inputs: two.length ? inp({ video: { assetId: "v", use: "full", durationSec: 20 }, audio: { mode: "continuous", assetId: "a" } }) : undefined }, o.patch))).not.toContain("inputs:two_voices");

    const rec = { ...base, inputs: inp({ audio: { mode: "continuous", assetId: "a" }, voice: { kind: "stock", voiceId: "v" } }) };
    expect(ids(rec)).toContain("inputs:recording_and_ai");
    expect(ids(applyPreflightPatch(rec, preflight(rec).find((x) => x.id === "inputs:recording_and_ai")!.options[0]!.patch))).toEqual([]);

    const who = { ...base, inputs: FilmInputsSchema.parse({ script: "I talk." }) };
    const w = preflight(who).find((x) => x.id === "inputs:who")!;
    expect(w.options[w.default!]!.label).toBe("Invent a character");
    expect(ids(applyPreflightPatch(who, w.options[w.default!]!.patch))).toEqual([]);

    const words = { ...base, inputs: inp({}) };
    expect(ids(words)).toEqual(["inputs:words"]);
    expect(ids(applyPreflightPatch(words, { ack: "inputs:words" }))).toEqual([]);

    const short = { ...base, inputs: inp({ video: { assetId: "v", use: "full", durationSec: 4 } }) };
    const s = preflight(short).find((x) => x.id === "inputs:short_video")!;
    expect(s.options.map((o) => o.label)).toEqual(["The start", "The end", "Just a reference"]);
    expect(applyPreflightPatch(short, s.options[1]!.patch).inputs!.video!.use).toBe("final");
  });

  it("a script longer than the film: make it N s / tighten / keep the length and use the best parts", () => {
    const script = Array.from({ length: 120 }, (_, k) => `word${k}`).join(" "); // 120 words = 48 s spoken
    const i = { ...base, durationSec: 30, inputs: inp({ script }) };
    const q = preflight(i).find((x) => x.id === "script:too_long")!;
    expect(q.text).toMatch(/about 48 s to say, but the film is 30 s/);
    expect(q.options.map((o) => o.label)).toEqual(["Make it 50 s", "Tighten the script to fit", "Keep 30 s, use the best parts"]);
    expect(ids(applyPreflightPatch(i, q.options[0]!.patch))).toEqual([]);
    expect(ids(applyPreflightPatch(i, q.options[1]!.patch))).toEqual([]);
    expect(scriptFitNote("best_parts", 30)).toMatch(/KEEP 30 s/);
    // a screenplay counts its dialogue only
    expect(spokenWords("INT. KITCHEN - NIGHT\nShe pours coffee slowly into a chipped mug.\nMAYA: I never left.\nShe says \"not once\" again.", false)).toBe(5);
    // an idea is never timed as a script
    expect(ids({ ...base, text: script })).toEqual([]);
  });

  it("people named vs photos given; @handle not in the Library; a product without label text", () => {
    expect(peopleNamed("Two old friends meet at a station")).toBe(2);
    expect(peopleNamed("a friend and two dogs")).toBe(0);
    const p = { ...base, text: "Three sisters bake bread together.", attachments: [{ id: "a", hasFace: true, consent: true }] };
    expect(preflight(p).find((q) => q.id === "people:count")!.text).toMatch(/3 people, but you gave a photo of 1/);
    expect(ids({ ...p, attachments: [] })).toEqual([]); // no photos at all: nothing to compare

    const lib = [{ handle: "maya", kind: "actor", name: "Maya" }, { handle: "brewco", kind: "product", name: "Brew Co", labelText: null }];
    const m = { ...base, text: "@maya drinks @brewco with @sam", library: lib };
    expect(ids(m)).toEqual(["label:brewco", "mention:sam"]);
    const fixed = applyPreflightPatch(m, preflight(m)[1]!.options[0]!.patch);
    expect(fixed.text).toBe("@maya drinks @brewco with sam");
    expect(ids({ ...m, library: undefined })).toEqual([]); // the Library is not known: never guessed
  });

  it("the preset can't do this aspect / length: switch, never silently", () => {
    const q = preflight({ ...base, workflow: "social", aspect: "16:9", durationSec: 60 });
    expect(q.map((x) => x.id)).toEqual(["preset:aspect", "preset:length"]);
    expect(q[0]!.options[0]!.patch).toEqual({ aspect: "9:16" });
    expect(q[1]!.options.map((o) => o.label)).toEqual(["Make it 35 s", "Make it a Short film instead"]);
    const switched = applyPreflightPatch({ ...base, workflow: "social", aspect: "9:16", durationSec: 60 }, q[1]!.options[1]!.patch);
    expect(ids(switched)).toEqual([]);
  });

  it("self-contradictions in one sentence, and only those (sequences are fine)", () => {
    expect(ids({ ...base, text: "She walks home at night under bright sunlight." })).toEqual(["text:night_day"]);
    expect(ids({ ...base, text: "Heavy rain falls from a clear blue sky." })).toEqual(["text:rain_clear"]);
    expect(ids({ ...base, text: "He eats all alone, together with his friends." })).toEqual(["text:alone_together"]);
    expect(ids({ ...base, text: "They train indoors and outdoors every day." })).toEqual(["text:indoors_outdoors"]);
    // sequences, separate sentences, ordinary words: no question
    expect(ids({ ...base, text: "She walks at night until daylight comes." })).toEqual([]);
    expect(ids({ ...base, text: "It rains at night. In the morning, a clear sky." })).toEqual([]);
    expect(ids({ ...base, text: "A rainy night in the city; neon on wet streets." })).toEqual([]);
    expect(ids({ ...base, text: "She feels alone in a crowd." })).toEqual([]);
    const q = preflight({ ...base, text: "At night the beach is sunny." })[0]!;
    expect(q.options[q.default!]!.label).toBe("Keep both");
    expect(applyPreflightPatch({ ...base, text: "At night the beach is sunny." }, q.options[0]!.patch).text).toBe("At night the beach is sunny. (It is night, not bright daylight.)");
  });

  it("our side: an unavailable model -> switch; no AI voice -> go without; a face photo -> consent inline", () => {
    const m = preflight({ ...base, videoModel: "fal:mix", videoModelOff: { "fal:mix": "needs FAL_KEY", "fal:fal-ai/kling-video/v3/pro/image-to-video": "needs FAL_KEY" } });
    expect(m[0]!.id).toBe("model:unavailable");
    expect(m[0]!.options[0]!.patch).toEqual({ videoModel: "modal:wan22" });
    const v = { ...base, inputs: inp({ script: "Hello there.", voice: { kind: "stock", voiceId: "x" } }), aiVoiceOff: "needs ELEVENLABS_API_KEY" };
    expect(ids(v)).toEqual(["voice:ai_off"]);
    expect(ids(applyPreflightPatch(v, preflight(v)[0]!.options[0]!.patch))).toEqual([]);
    const f = { ...base, attachments: [{ id: "a1", hasFace: true }] };
    const c = preflight(f)[0]!;
    expect(c.id).toBe("consent:a1");
    expect(c.default).toBeUndefined(); // consent is never a default
    expect(ids(applyPreflightPatch(f, c.options[0]!.patch))).toEqual([]);
    expect(applyPreflightPatch(f, c.options[1]!.patch).attachments).toEqual([]);
  });

  it("accepted questions are never asked again; a clone's consent becomes the answer time", () => {
    const i = { ...base, text: "At night the beach is sunny.", acks: ["text:night_day"] };
    expect(preflight(i)).toEqual([]);
    expect(patchInputs(inp({}), { voice: { kind: "clone", sampleAssetId: "s", consentAt: "now" } }, "2026-11-26T00:00:00Z").voice).toEqual({ kind: "clone", sampleAssetId: "s", consentAt: "2026-11-26T00:00:00Z" });
  });

  it("place photo vs text (from the reference-reading call's interior flag, no new call)", () => {
    expect(placePhotoMismatch("They surf at the beach", [{ role: "location", interior: true }])!.text).toMatch(/looks indoors, but your text says "beach"/);
    expect(placePhotoMismatch("She cooks in her kitchen", [{ role: "location", interior: false }])!.options[1]!.patch.replan).toMatch(/kitchen/);
    expect(placePhotoMismatch("They surf at the beach", [{ role: "location", interior: false }])).toBeUndefined();
    expect(placePhotoMismatch("They surf at the beach", [{ role: "character" }])).toBeUndefined();
  });
});
