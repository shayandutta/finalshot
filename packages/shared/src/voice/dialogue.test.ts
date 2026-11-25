import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { ShotListSchema, normalizePlan, type ShotList } from "../shotList";
import { checkTransition } from "../transitionFilm";
import { assignLines, checkDialogue, isTalkingShot, lipSyncSegments, linesFromWords, MIN_TALKING_SHOT_SEC, shotSpans, type DialogueLine } from "./dialogue";

const tokyo = (): ShotList => normalizePlan({ ...ShotListSchema.parse(JSON.parse(readFileSync(join(__dirname, "../../../../fixtures/llm/shotlist/transition-tokyo.json"), "utf8"))), style: "transition", specVersion: 2 });
/** lengths as code sets them: sh1 4 s, sh2 3 s, sh3 5 s, sh4 4 s, sh5 2 s, sh6 5 s (film 23 s) */
const timed = (): ShotList => { const l = tokyo(); [4, 3, 5, 4, 2, 5].forEach((d, i) => { l.shots[i]!.durationSec = d; }); return l; };
const w = (text: string, startSec: number, endSec: number) => ({ text, startSec, endSec });

describe("lines from word timings", () => {
  it("a new line after a sentence end or a pause of 0.6 s", () => {
    const lines = linesFromWords([w("Okay", 0.2, 0.5), w("guys.", 0.55, 0.9), w("Watch", 1.0, 1.3), w("this", 1.35, 1.6), w("one", 2.4, 2.6), w("more", 2.65, 2.9)]);
    expect(lines.map((l) => l.text)).toEqual(["Okay guys.", "Watch this", "one more"]);
    expect(lines[0]).toMatchObject({ startSec: 0.2, endSec: 0.9 });
  });
  it("no words: no lines", () => expect(linesFromWords([])).toEqual([]));
});

describe("lines on shots (the switch keeps the voice)", () => {
  it("shot spans run end to end on the film timeline (cutSec wins)", () => {
    const l = timed();
    l.shots[4]!.spec = { ...l.shots[4]!.spec, cutSec: 1 };
    expect(shotSpans(l).map((s) => [s.id, s.startSec, s.endSec])).toEqual([["sh1", 0, 4], ["sh2", 4, 7], ["sh3", 7, 12], ["sh4", 12, 16], ["sh5", 16, 17], ["sh6", 17, 22]]);
  });
  it("a line lands on the shot it starts in; the wide reveal and the insert carry voice-over; close/medium faces lip-sync", () => {
    const l = timed();
    const d = assignLines(l, [{ text: "So I'm here in my room.", startSec: 0.5, endSec: 2.5 }, { text: "Watch this.", startSec: 5, endSec: 6 }, { text: "No way, this is Tokyo!", startSec: 7.5, endSec: 9 }, { text: "It's real.", startSec: 18.5, endSec: 19.5 }]);
    expect(d.map((x) => [x.shotId, !!x.voiceOver])).toEqual([["sh1", false], ["sh2", false], ["sh3", true], ["sh6", false]]);
  });
  it("a line may run across the switch cut (starts in A's sh2, ends in B's sh3)", () => {
    const l = timed();
    const d: DialogueLine[] = [{ shotId: "sh2", text: "And now I snap and", startSec: 5.5, endSec: 8 }];
    expect(checkDialogue({ ...l, dialogue: d })).toEqual([]);
  });
  it("talking shot: medium or closer, the face not turned away, not small", () => {
    const l = timed();
    expect(l.shots.map((s) => isTalkingShot(l, s))).toEqual([true, true, false, true, false, true]);
  });
});

describe("checkDialogue (§4e-2)", () => {
  const d = (o: Partial<DialogueLine> = {}): DialogueLine => ({ shotId: "sh2", text: "Watch this.", startSec: 5, endSec: 6, ...o });
  it("a clean dialogue passes", () => expect(checkDialogue({ ...timed(), dialogue: [d(), d({ shotId: "sh6", text: "It's real.", startSec: 17.5, endSec: 18.5 })] })).toEqual([]));
  it("a lip-synced line on the wide reveal fails; as voice-over it passes", () => {
    expect(checkDialogue({ ...timed(), dialogue: [d({ shotId: "sh3", startSec: 7.5, endSec: 9 })] }).join(" ")).toMatch(/shot sh3 carries the line .* with lip sync but the mouth is not readable/);
    expect(checkDialogue({ ...timed(), dialogue: [d({ shotId: "sh3", startSec: 7.5, endSec: 9, voiceOver: true })] })).toEqual([]);
  });
  it(`a lip-synced shot shorter than ${MIN_TALKING_SHOT_SEC} s fails (once lengths are set)`, () => {
    const l = timed(); l.shots[1]!.durationSec = 1;
    expect(checkDialogue({ ...l, dialogue: [d()] }).join(" ")).toMatch(/only 1 s on screen; a talking shot runs at least 1.2 s/);
    expect(checkDialogue({ ...l, dialogue: [d()] }, { durations: false })).toEqual([]);
  });
  it("unknown shot, backwards line, overlapping lines", () => {
    expect(checkDialogue({ ...timed(), dialogue: [d({ shotId: "sh9" })] })[0]).toMatch(/not in the plan/);
    expect(checkDialogue({ ...timed(), dialogue: [d({ startSec: 6, endSec: 5 })] })[0]).toMatch(/ends before it starts/);
    expect(checkDialogue({ ...timed(), dialogue: [d(), d({ startSec: 5.5, endSec: 6.5 })] }).join(" ")).toMatch(/overlap/);
  });
  it("checkTransition runs it on the transition film", () => {
    expect(checkTransition({ ...timed(), dialogue: [d({ shotId: "sh3", startSec: 7.5, endSec: 9 })] }).join(" ")).toMatch(/transition film: shot sh3 carries the line/);
  });
});

describe("lipSyncSegments", () => {
  it("one job per talking shot with its own lines; voice-over lines get none", () => {
    const segs = lipSyncSegments({ ...timed(), dialogue: [{ shotId: "sh2", text: "Watch this.", startSec: 5, endSec: 6 }, { shotId: "sh3", text: "Wow.", startSec: 8, endSec: 9, voiceOver: true }, { shotId: "sh6", text: "It's real.", startSec: 17.5, endSec: 18.5 }] });
    expect(segs).toEqual([{ shotId: "sh2", startSec: 4, endSec: 7, lines: ["Watch this."] }, { shotId: "sh6", startSec: 18, endSec: 23, lines: ["It's real."] }]);
  });
});
