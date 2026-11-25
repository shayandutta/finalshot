/** Ads gap #8: planned in-picture text: plan checks, the exact words in the prompts, read-back with a FAKE judge. $0. */
import { describe, expect, it } from "vitest";
import { compileGeminiKeyframePrompt, compileKeyframePrompt, compileNegative, compileVeoPrompt, compileVideoPrompt } from "./compilePrompt";
import { checkPlannedText, readBackText, textProblems, type PlannedText, type TextJudge } from "./inPictureText";
import { checkShotList, ShotListSchema, type ShotList } from "./shotList";
import { resolveSpec } from "./shotSpec";

const SIGN: PlannedText = { text: "EXCHANGE YOUR WEIGHT", where: "sign", mustRead: true };
const BOX: PlannedText = { text: "HUSBAND", where: "label", mustRead: true };
const DRESSING: PlannedText = { text: "OPEN 9-5", where: "sign", mustRead: false };

const plan = (text: PlannedText[] | undefined, extra: Partial<ShotList> = {}, negatives: string[] = []): ShotList => ShotListSchema.parse({
  title: "Return Policy", characters: [], subjects: [],
  locations: [{ id: "l1", name: "Pastel returns shop", description: "a symmetrical pastel shop", interior: true }],
  shots: [{ id: "s1", order: 1, characterIds: [], subjectIds: [], locationId: "l1", firstFrame: "the counter with the box on it", action: "the box sits on the counter", camera: "medium", spec: { ...(text ? { text } : {}), negatives } }],
  specVersion: 2, ...extra,
});
const blocking = [{ locationId: "l1", positions: [{ id: "x", where: "nowhere" }], eyeLines: [], props: [], signage: [{ text: "EXCHANGE YOUR WEIGHT", where: "painted on the back wall" }] }];

describe("checkPlannedText", () => {
  it("good text passes; plans without text are untouched", () => {
    expect(checkPlannedText(plan([SIGN, BOX]))).toEqual([]);
    expect(checkPlannedText(plan(undefined))).toEqual([]);
  });
  it("a must-read line is short; no line twice", () => {
    expect(checkPlannedText(plan([{ text: "RETURNS ACCEPTED ONLY WITH A VALID RECEIPT", where: "sign", mustRead: true }])).join("\n")).toMatch(/has 7 words; at most 5/);
    expect(checkPlannedText(plan([{ text: "RETURNS ACCEPTED ONLY WITH A VALID RECEIPT", where: "sign", mustRead: false }]))).toEqual([]);
    expect(checkPlannedText(plan([BOX, { ...BOX, text: "husband" }])).join("\n")).toMatch(/same text twice/);
  });
  it("a sign in a blocked set says one of the set's signs (the same words in every angle)", () => {
    const shots = plan([{ ...SIGN, text: "EXCHANGE YOUR WAIT" }]).shots;
    const e = checkPlannedText({ blocking: blocking as never, shots });
    expect(e.join("\n")).toMatch(/the sign "EXCHANGE YOUR WAIT" is not one of its set's signs/);
    expect(checkPlannedText({ blocking: blocking as never, shots: plan([SIGN]).shots })).toEqual([]);
  });
  it("runs inside checkShotList", () => {
    expect(checkShotList(plan([{ text: "ONE TWO THREE FOUR FIVE SIX", where: "title", mustRead: true }]), { durations: false }).join("\n")).toMatch(/at most 5/);
  });
});

describe("the exact words reach the prompts", () => {
  const spec = (text?: PlannedText[], negatives: string[] = []) => { const p = plan(text, {}, negatives); return resolveSpec(p, p.shots[0]!); };
  it("keyframes carry the words letter for letter; the Gemini footer allows them", () => {
    const s = spec([SIGN, BOX]);
    expect(compileGeminiKeyframePrompt(s)).toContain(`Readable text on the sign: "EXCHANGE YOUR WEIGHT", spelled exactly letter for letter`);
    expect(compileGeminiKeyframePrompt(s)).toContain(`Readable text on the label: "HUSBAND"`);
    expect(compileGeminiKeyframePrompt(s)).toMatch(/No other text, captions or watermarks\.$/);
    expect(compileKeyframePrompt(s)).toContain(`"EXCHANGE YOUR WEIGHT"`);
  });
  it("a 'no text on signs' negative is dropped when text is planned (it would fight the plan)", () => {
    const s = spec([SIGN], ["text on signs", "a second box"]);
    expect(compileNegative(s)).toBe("a second box, people, animals"); // an empty place keeps its derived negatives
    expect(compileGeminiKeyframePrompt(s)).toContain("No second box, people or animals in the frame");
    expect(compileGeminiKeyframePrompt(s)).not.toContain("text on signs");
  });
  it("videos keep the writing still; without text nothing changes", () => {
    expect(compileVideoPrompt(spec([BOX]))).toContain(`The writing "HUSBAND" stays exactly as printed`);
    expect(compileVeoPrompt(spec([BOX]))).toMatch(/No subtitles or captions, no cuts\.$/);
    const none = spec(undefined, ["text on signs"]);
    expect(compileVeoPrompt(none)).toMatch(/No text, no subtitles, no cuts\.$/);
    expect(compileGeminiKeyframePrompt(none)).toMatch(/No text, captions or watermarks\.$/);
    expect(compileNegative(none)).toBe("text on signs, people, animals");
  });
});

describe("read-back (a fake judge; no live call)", () => {
  const judge = (...texts: string[]): TextJudge & { calls: number } => {
    const f = Object.assign(async () => { f.calls++; return { items: texts.map((text) => ({ text })) }; }, { calls: 0 });
    return f;
  };
  it("exact text passes", async () => {
    expect(await readBackText(judge("EXCHANGE YOUR WEIGHT", "HUSBAND"), Buffer.from("png"), [SIGN, BOX])).toEqual({ hard: [], soft: [] });
  });
  it("a misspelled must-read line is a hard fail (redraw); misspelled set dressing is soft", () => {
    const r = textProblems([SIGN, DRESSING], { items: [{ text: "EXCHANGE YOUR WIEGHT" }, { text: "OPFN 9-5" }] });
    expect(r.hard).toEqual([`the sign text is misspelled ("WIEGHT" for "WEIGHT"): print exactly "EXCHANGE YOUR WEIGHT"`]);
    expect(r.soft).toEqual([`the sign text is misspelled ("OPFN" for "OPEN"): print exactly "OPEN 9-5"`]);
  });
  it("cut-off or unreadable must-read text is hard; unreadable dressing is ignored", () => {
    expect(textProblems([BOX], { items: [{ text: "HUSB" }] }).hard[0]).toMatch(/partly missing \(HUSBAND not visible\)/);
    expect(textProblems([BOX], { items: [] }).hard[0]).toMatch(/is not readable/);
    expect(textProblems([DRESSING], { items: [] })).toEqual({ hard: [], soft: [] });
  });
  it("no planned text = no judge call", async () => {
    const j = judge("x");
    expect(await readBackText(j, Buffer.from("png"), undefined)).toEqual({ hard: [], soft: [] });
    expect(j.calls).toBe(0);
  });
});
