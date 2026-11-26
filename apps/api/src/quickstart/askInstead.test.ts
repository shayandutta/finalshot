import { describe, expect, it } from "vitest";
import { DEV_USER_ID } from "@frameloop/db";
import type { ShotList } from "@frameloop/shared";
import { aiVoiceQuestion, capFromError, fixPlanQuestion, headroom, isOwner, modelQuestion, moneyQuestion, planFailedQuestion, plannerQuestions, premiumCount, realPeopleQuestion, shorterToFit, SpendCapError, withFewerPremium } from "./askInstead";

/** Round 2c: every former approve / animate refusal is a question with ways in (no DB, no server). */
describe("ask instead of refusing (approve / animate)", () => {
  it("over the preset cap: the estimate vs the cap, [Shorter film] [Fewer premium shots] [Draft quality] [Raise the cap] (owner)", () => {
    const q = moneyQuestion({ cap: "preset", estimateUsd: 12, capUsd: 6, durationSec: 30, stage: "approve", presetLabel: "Short film", premium: 3, draft: { id: null, label: "Seedance fast" } });
    expect(q.text).toBe("This comes to ~$12.00, above the $6.00 cap for a 30 s short film.");
    expect(q.options.map((o) => o.label)).toEqual(["Shorter film (15 s)", "Fewer premium shots", "Draft quality (Seedance fast)", "Raise the cap"]);
    expect(q.options[0]!.patch.replan).toMatch(/15 s long/);
    expect(q.options[2]!.patch).toEqual({ videoModel: "default" });
    expect(q.options[3]).toMatchObject({ owner: true, patch: { approve: "cap" } });
  });

  it("FILM_BUDGET_USD / DAILY_SPEND_USD (a 402 today) -> the same question; raising it is the owner's .env line with +30%", () => {
    const err = new SpendCapError("film", 14.2, 12, "x");
    expect(err.getStatus()).toBe(402); // the canvas path still gets its 402
    const c = capFromError(err)!;
    const q = moneyQuestion({ cap: c.cap, estimateUsd: c.totalUsd, capUsd: c.capUsd, durationSec: 30, stage: "animate" });
    expect(q.text).toMatch(/~\$14\.20, above this film's \$12\.00 budget \(FILM_BUDGET_USD\)/);
    expect(q.options).toEqual([{ label: "Raise the cap", owner: true, patch: { info: "Add this line to .env and restart the API: FILM_BUDGET_USD=18.46" } }]);
    expect(moneyQuestion({ cap: "day", estimateUsd: 30, capUsd: 25, durationSec: 30, stage: "approve" }).options.map((o) => o.label)).toEqual(["Shorter film (25 s)", "Raise the cap"]);
    expect(capFromError(new Error("other"))).toBeUndefined();
    expect(headroom(10)).toBe(13);
  });

  it("the ElevenLabs cap (a 402 today): go without the voice, or the owner raises ELEVENLABS_MAX_USD", () => {
    const q = moneyQuestion({ cap: "elevenlabs", estimateUsd: 0, capUsd: 5, durationSec: 30, stage: "approve" });
    expect(q.options.map((o) => o.label)).toEqual(["Go without the voice", "Raise the cap"]);
    expect(q.options[q.default!]!.patch).toEqual({ approve: "noAiVoice" });
  });

  it("an unavailable video model (a 422 today) -> switch to one that can run, the film goes on", () => {
    const q = modelQuestion("fal:mix", "needs FAL_KEY", [{ id: "fal:mix", label: "Best value", note: "", available: false, reason: "needs FAL_KEY" }, { id: "modal:wan22", label: "Wan2.2", note: "", available: true }])!;
    expect(q.text).toBe("Best value (Kling + Seedance) can't run here (needs FAL_KEY). Use another video model?");
    expect(q.options).toEqual([{ label: "Use Wan2.2", patch: { videoModel: "modal:wan22" } }]);
    expect(modelQuestion("fal:mix", "x", [])).toBeUndefined();
  });

  it("a real person named (a 422 today): own photo with permission, or an invented character", () => {
    const without = realPeopleQuestion(["A Famous Actor"], false);
    expect(without.options.map((o) => o.label)).toEqual(["Use my own photo of them, with their permission", "Make an invented character instead"]);
    expect(without.options[0]!.patch).toEqual({ client: "attach" });
    expect(realPeopleQuestion(["A Famous Actor"], true).options[0]!.patch).toEqual({ approve: "realPeople" });
  });

  it("the AI voice without its key, a TTS error, a plan problem, a failed plan: never a dead end", () => {
    expect(aiVoiceQuestion("needs ELEVENLABS_API_KEY", false).options.map((o) => o.label)).toEqual(["Go without the voice", "Add a recording"]);
    expect(aiVoiceQuestion("timeout", true).options[1]!.patch).toEqual({ ack: "retry" });
    expect(fixPlanQuestion("shot s2 references c9").options[0]!.patch.replan).toMatch(/shot s2 references c9/);
    expect(planFailedQuestion("bad", "my idea").options[0]!.patch).toEqual({ replan: "my idea" });
  });

  it("the planner's own questions: each answer re-plans, the default keeps the plan", () => {
    const [q] = plannerQuestions([{ text: "Night or bright daylight?", options: ["Night", "Daylight"] }]);
    expect(q!.options.map((o) => o.label)).toEqual(["Night", "Daylight", "Keep the plan"]);
    expect(q!.options[q!.default!]!.patch).toEqual({ ack: "planner:0" });
    expect(q!.options[0]!.patch.replan).toBe("Night or bright daylight? Night.");
  });

  it("fewer premium shots keeps one hero and drops performance clips; the owner is the operator", () => {
    const plan = { shots: [{ id: "a", order: 1, spec: { hero: true } }, { id: "b", order: 2, spec: { hero: true } }, { id: "c", order: 3, spec: { performance: { assetId: "x" } } }] } as unknown as ShotList;
    expect(premiumCount(plan)).toBe(3);
    const fewer = withFewerPremium(plan);
    expect(premiumCount(fewer)).toBe(1);
    expect((fewer.shots[0]!.spec as { hero?: boolean }).hero).toBe(true);
    expect(shorterToFit(30, 6, 6)).toBeUndefined();
    expect(isOwner(DEV_USER_ID, "")).toBe(true);
    expect(isOwner("someone-else", "")).toBe(false);
    expect(isOwner("u2", "u1, u2")).toBe(true);
  });

  it("owner = the explicit OWNER_USER_IDS list; DEV_USER_ID only when it is unset in local dev", () => {
    expect(isOwner("u1", "u1,u2", "production")).toBe(true);
    expect(isOwner(DEV_USER_ID, "u1,u2", "development")).toBe(false); // a list set: only the list
    expect(isOwner(DEV_USER_ID, undefined, "development")).toBe(true);
    expect(isOwner(DEV_USER_ID, undefined, undefined)).toBe(true); // local dev runs without NODE_ENV
    expect(isOwner(DEV_USER_ID, " ", "production")).toBe(false); // unset in production: nobody
    expect(isOwner(DEV_USER_ID, undefined, "production")).toBe(false);
  });
});
