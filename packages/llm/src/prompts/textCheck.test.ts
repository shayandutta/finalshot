import { describe, expect, it } from "vitest";
import { TEXT_PLACES } from "@frameloop/shared";
import { agentPlanPrompt, IN_PICTURE_TEXT } from "./shotlist";
import { TEXT_READ_SYSTEM, TEXT_READ_VERSION, textReadPrompt } from "./textCheck";

describe("planned in-picture text prompts (ads gap #8)", () => {
  const base = { text: "an ad", durationSec: 30, aspect: "16:9", references: [] };
  it("the planner block is sent with blocking or on its own flag, never by default", () => {
    expect(agentPlanPrompt({ ...base, blocking: true })).toContain(IN_PICTURE_TEXT);
    expect(agentPlanPrompt({ ...base, plannedText: true })).toContain(IN_PICTURE_TEXT);
    expect(agentPlanPrompt(base)).not.toContain("<IN_PICTURE_TEXT>");
    for (const w of TEXT_PLACES) expect(IN_PICTURE_TEXT).toContain(`"${w}"`);
  });
  it("the read-back judge is never told the words and leaves hidden letters out", () => {
    expect(TEXT_READ_VERSION).toBe("textread-v2");
    expect(TEXT_READ_SYSTEM).toMatch(/"box": where the writing sits, \[ymin, xmin, ymax, xmax\] on a 0-1000 scale/);
    expect(TEXT_READ_SYSTEM).toMatch(/LEAVE THEM OUT: never fill in a word you expect/);
    expect(textReadPrompt(["sign", "label"])).toBe("Image 1: the frame. Read every piece of writing in it (look closely at any sign, label).");
  });
});
