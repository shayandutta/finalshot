import { describe, expect, it } from "vitest";
import { join } from "node:path";
import { FixtureTransport, LlmClient, QuotaExceededError, type LlmTransport } from "@frameloop/llm";
import type { PlannedText } from "@frameloop/shared";
import { isSoftProblem } from "./keyframeGate";
import { checkInPictureText, keepTextFlagged, llmTextJudge, textRetryLine, TEXT_PROBLEM_PREFIX } from "./textGate";

const fixtures = join(process.cwd(), "../../fixtures/llm");
/** The fixture transport, answering with fixtures/llm/text_read/<name>.json (the read prompt carries no shot text). */
function judgeFrom(name: string) {
  const inner = new FixtureTransport(fixtures);
  const calls: { purpose: string; prompt: string; images: number }[] = [];
  const t: LlmTransport = { name: "fixture", complete: (req) => { calls.push({ purpose: req.purpose, prompt: req.prompt, images: req.images?.length ?? 0 }); return inner.complete({ ...req, prompt: `${req.prompt} [fixture:${name}]` }); } };
  return { llm: new LlmClient(t), calls };
}
const sign: PlannedText = { text: "EXCHANGE YOUR WEIGHT", where: "sign", mustRead: true };
const frame = Buffer.from("frame");

describe("ads gap #8: in-picture text read-back in the keyframe gate", () => {
  it("pass: the read words match, no problems; one blind call with the frame only", async () => {
    const { llm, calls } = judgeFrom("default");
    const r = await checkInPictureText(llmTextJudge(llm), frame, [sign]);
    expect(r.problems).toEqual([]);
    expect(calls).toHaveLength(1);
    expect(calls[0]!.purpose).toBe("text_read");
    expect(calls[0]!.images).toBe(1);
    expect(calls[0]!.prompt).not.toMatch(/EXCHANGE/); // the judge is never told the words
  });
  it("misspelled: a soft gate problem naming the wrong word (redraw, not a hard fail)", async () => {
    const { llm } = judgeFrom("misspelled");
    const r = await checkInPictureText(llmTextJudge(llm), frame, [sign]);
    expect(r.problems).toHaveLength(1);
    expect(r.problems[0]).toMatch(/misspelled.*"WIEGHT" for "WEIGHT"/);
    expect(isSoftProblem(r.problems[0]!)).toBe(true);
  });
  it("missing: the must-read words are not readable -> a soft problem", async () => {
    const { llm } = judgeFrom("missing");
    const r = await checkInPictureText(llmTextJudge(llm), frame, [sign]);
    expect(r.problems[0]).toMatch(/not readable/);
    expect(isSoftProblem(r.problems[0]!)).toBe(true);
  });
  it("set dressing only: no judge call; misspelled dressing next to a must-read line is a warning", async () => {
    const none = judgeFrom("missing");
    expect(await checkInPictureText(llmTextJudge(none.llm), frame, [{ ...sign, mustRead: false }])).toEqual({ problems: [], warnings: [] });
    expect(none.calls).toHaveLength(0);
    const { llm } = judgeFrom("misspelled");
    const r = await checkInPictureText(llmTextJudge(llm), frame, [{ text: "OPEN", where: "label", mustRead: true }, { ...sign, mustRead: false }]);
    expect(r.warnings.join(" ")).toMatch(/set dressing.*misspelled/);
  });
  it("after the last try: text-only problems keep the frame, flagged; any other problem is unchanged", () => {
    const g = { ok: false, problems: [`${TEXT_PROBLEM_PREFIX}the sign text is misspelled`], warnings: [] as string[] };
    const kept = keepTextFlagged(g, 2);
    expect(kept.ok).toBe(true);
    expect(kept.warnings[0]).toMatch(/in-picture text still wrong after 2 tries: kept, flagged \(the sign text is misspelled\)/);
    const mixed = { ...g, problems: [...g.problems, "people in frame: 2, planned 1"] };
    expect(keepTextFlagged(mixed, 2)).toBe(mixed);
  });
  it("the redraw spells the must-read words again", () => {
    expect(textRetryLine([sign, { text: "OPEN", where: "label", mustRead: false }])).toMatch(/"EXCHANGE YOUR WEIGHT" is printed exactly letter for letter/);
    expect(textRetryLine(undefined)).toBe("");
  });
  it("gap #4: a judge out of quota passes through (the gate turns it into JudgeQuotaError: the job waits)", async () => {
    const out: LlmTransport = { name: "chain", complete: async () => { throw new QuotaExceededError("waiting for judge quota: flash, flash-lite are all out", 60_000); } };
    await expect(checkInPictureText(llmTextJudge(new LlmClient(out)), frame, [sign])).rejects.toBeInstanceOf(QuotaExceededError);
  });
  it("gap #4: a reply that stays invalid after the repairs is recorded raw each time and the text counts as unchecked (a warning)", async () => {
    const raw: { purpose: string; text: string }[] = [];
    const bad: LlmTransport = { name: "fake", complete: async () => ({ text: '{"items":"EXCHANGE"}', inputTokens: 0, outputTokens: 0, model: "flash" }) };
    const r = await checkInPictureText(llmTextJudge(new LlmClient(bad, { onInvalid: (x) => raw.push(x) })), frame, [sign]);
    expect(r.problems).toEqual([]);
    expect(r.unchecked).toBe(true);
    expect(r.warnings[0]).toMatch(/could not be read back/);
    expect(raw).toHaveLength(3);
    expect(raw[0]).toMatchObject({ purpose: "text_read", text: '{"items":"EXCHANGE"}' });
  });
});
