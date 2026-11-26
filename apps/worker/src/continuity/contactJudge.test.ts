import { CONTACT_CHECK_SYSTEM, LlmClient, QuotaExceededError, type LlmRequest, type LlmTransport } from "@frameloop/llm";
import type { ContactMoment } from "@frameloop/shared";
import { describe, expect, it } from "vitest";
import { checkClipContact, contactFrameSec, contactSoftProblem, contactToCheck, type ContactCheckRecord } from "./contactJudge";
import { takeCheckOf, type ClipCheck } from "./processor";
import { betterTake } from "./retake";

/** Gap #6: the "did the hit land" check, with a fake judge (fixture replies, no network, $0). */

const reply = (o: { made?: "yes" | "no" | "unclear"; through?: "yes" | "no"; reaction?: "yes" | "no" | "none"; frames?: number }) => ({
  frames: Array.from({ length: o.frames ?? 5 }, (_, i) => ({ note: `frame ${i + 1}` })),
  contactMade: { answer: o.made ?? "yes", reason: "the glove meets the pad" },
  passesThrough: { answer: o.through ?? "no", reason: "nothing overlaps" },
  reaction: { answer: o.reaction ?? "yes", reason: "the pad snaps back" },
  contactFrame: (o.made ?? "yes") === "yes" ? 3 : null,
});

function fakeLlm(answer: (req: LlmRequest) => unknown) {
  const calls: LlmRequest[] = [];
  const transport = {
    name: "fake",
    complete: async (req: LlmRequest) => {
      calls.push(req);
      const a = answer(req);
      if (a instanceof Error) throw a;
      return { text: typeof a === "string" ? a : JSON.stringify(a), inputTokens: 0, outputTokens: 0, model: "gemini-3.5-flash-lite" };
    },
  } as LlmTransport;
  return { llm: new LlmClient(transport), calls };
}

const frames = async (_v: Buffer, fr: number[]) => fr.map((f) => Buffer.from(`frame@${f.toFixed(3)}`));
const duration = async () => 5;
const opts = { frames, duration, projectId: "p1" };
const video = Buffer.from("video");
const flowHit: ContactMoment = { shotId: "s3", clipSec: 2.1, source: "flow", strength: 0.9, hit: "punch" };
const punchPlan = { spec: { contact: { what: "her fist meets the pad", hit: "punch" as const } } };

describe("contactToCheck: contact shots only, never speed alone", () => {
  it("a planned spec.contact: its line", () => {
    expect(contactToCheck(punchPlan)).toBe("her fist meets the pad");
  });
  it("hit words in the action: the whole action line", () => {
    expect(contactToCheck({ action: "Mira throws a punch at the bag" })).toBe("Mira throws a punch at the bag");
    expect(contactToCheck({ spec: { action: "he tackles the runner" } })).toBe("he tackles the runner");
  });
  it("Leftovers L1: a shot_video node's motionPrompt (the plan shot's action) is read for hit words; still never speed alone", () => {
    expect(contactToCheck({ motionPrompt: "Mira punches the heavy bag" })).toBe("Mira punches the heavy bag");
    expect(contactToCheck({ motionPrompt: "she sprints down the alley", spec: {} })).toBeUndefined();
    expect(contactToCheck({ action: "she runs", motionPrompt: "Mira punches the bag" })).toBeUndefined(); // the action line wins when both exist
  });
  it("speed alone, no hit words, or a living still: not a contact shot", () => {
    expect(contactToCheck({ action: "she sprints down the alley", spec: { action: "fast skating" } })).toBeUndefined();
    expect(contactToCheck({ ...punchPlan, motion: "ambient" })).toBeUndefined();
    expect(contactToCheck({})).toBeUndefined();
  });
});

describe("contactFrameSec", () => {
  it("5 frames centred on the contact", () => {
    expect(contactFrameSec(2.1, 5)).toEqual([1.85, 1.975, 2.1, 2.225, 2.35]);
  });
  it("shifted (not cut) at the clip's start and end", () => {
    expect(contactFrameSec(0.05, 5)).toEqual([0, 0.125, 0.25, 0.375, 0.5]);
    expect(contactFrameSec(5, 5)).toEqual([4.4, 4.525, 4.65, 4.775, 4.9]);
  });
  it("a very short clip: fewer, distinct frames", () => {
    const s = contactFrameSec(0.1, 0.2);
    expect(s.length).toBeLessThan(5);
    expect(new Set(s).size).toBe(s.length);
    expect(Math.max(...s)).toBeLessThanOrEqual(0.1);
  });
});

describe("checkClipContact", () => {
  it("a landed hit: one judge call with the frames around the measured contact, recorded", async () => {
    const { llm, calls } = fakeLlm(() => reply({}));
    const r = await checkClipContact(llm, video, punchPlan, flowHit, opts);
    expect(calls).toHaveLength(1);
    expect(calls[0]!.system).toBe(CONTACT_CHECK_SYSTEM);
    expect(calls[0]!.purpose).toBe("continuity"); // the free judge chain, like the clip check
    expect(calls[0]!.images).toHaveLength(5);
    expect(calls[0]!.prompt).toContain("What should make contact: her fist meets the pad.");
    expect(calls[0]!.prompt).toContain("at 2.10 s (the motion peak)");
    expect(r).toMatchObject({ version: "contact-v1", contactSec: 2.1, source: "flow", frameSec: [1.85, 1.975, 2.1, 2.225, 2.35], verdict: { landed: true }, judgedBy: "gemini-3.5-flash-lite" });
    expect(contactSoftProblem(r)).toBe(false);
  });

  it("missed / passes through: a soft problem; no reaction / unclear: recorded only", async () => {
    const run = async (o: Parameters<typeof reply>[0]) => checkClipContact(fakeLlm(() => reply(o)).llm, video, punchPlan, flowHit, opts);
    const missed = await run({ made: "no" });
    expect(missed?.verdict).toMatchObject({ landed: false, problem: "missed" });
    expect(contactSoftProblem(missed)).toBe(true);
    const through = await run({ through: "yes" });
    expect(through?.verdict?.problem).toBe("passes_through");
    expect(contactSoftProblem(through)).toBe(true);
    expect(contactSoftProblem(await run({ reaction: "no" }))).toBe(false);
    expect(contactSoftProblem(await run({ made: "unclear" }))).toBe(false);
  });

  it("a planned point (no flow peak) is not called the motion peak", async () => {
    const { llm, calls } = fakeLlm(() => reply({}));
    await checkClipContact(llm, video, punchPlan, { ...flowHit, source: "plan", clipSec: 2.5, strength: 0 }, opts);
    expect(calls[0]!.prompt).not.toContain("motion peak");
  });

  it("not a contact shot, or no motion reading: no call, nothing recorded", async () => {
    const { llm, calls } = fakeLlm(() => reply({}));
    expect(await checkClipContact(llm, video, { action: "she runs fast across the roof" }, flowHit, opts)).toBeUndefined();
    expect(await checkClipContact(llm, video, punchPlan, undefined, opts)).toBeUndefined();
    expect(calls).toHaveLength(0);
  });

  it("Leftovers L1: hit words only in the node's motionPrompt: checked (one call), the whole action line asked", async () => {
    const { llm, calls } = fakeLlm(() => reply({}));
    const r = await checkClipContact(llm, video, { motionPrompt: "Mira punches the heavy bag" }, flowHit, opts);
    expect(r?.what).toBe("Mira punches the heavy bag");
    expect(r?.verdict?.landed).toBe(true);
    expect(calls).toHaveLength(1);
  });

  it("quota exhaustion: no verdict, the reason recorded, never throws", async () => {
    const { llm } = fakeLlm(() => new QuotaExceededError("waiting for judge quota: all out", 60_000));
    const r = await checkClipContact(llm, video, punchPlan, flowHit, opts);
    expect(r?.verdict).toBeUndefined();
    expect(r?.error).toMatch(/^quota: waiting for judge quota/);
    expect(contactSoftProblem(r)).toBe(false);
  });

  it("an invalid reply (wrong frame count) is repaired; still invalid after the repairs = no verdict", async () => {
    const fixed = fakeLlm((req) => (req.attempt === 0 ? reply({ frames: 3 }) : reply({ made: "no" })));
    expect((await checkClipContact(fixed.llm, video, punchPlan, flowHit, opts))?.verdict?.problem).toBe("missed");
    expect(fixed.calls[1]!.prompt).toContain(`"frames" needs exactly 5 entries`);
    const bad = fakeLlm(() => ({ nope: true }));
    const r = await checkClipContact(bad.llm, video, punchPlan, flowHit, opts);
    expect(r?.verdict).toBeUndefined();
    expect(r?.error).toMatch(/invalid/);
  });

  it("a frame grab error: no verdict, no call", async () => {
    const { llm, calls } = fakeLlm(() => reply({}));
    const r = await checkClipContact(llm, video, punchPlan, flowHit, { ...opts, frames: async () => { throw new Error("ffmpeg died"); } });
    expect(r).toMatchObject({ error: "ffmpeg died" });
    expect(calls).toHaveLength(0);
  });
});

describe("the retake / best-of decision", () => {
  const green = { verdict: { score: "green", sameFace: true, outfitMatches: true, settingConsistent: true, reason: "ok", criteria: {} }, motion: null, judgedBy: "gemini-3.5-flash-lite" } as unknown as ClipCheck;
  const rec = (problem?: "missed" | "passes_through" | "no_reaction"): ContactCheckRecord => ({
    version: "contact-v1", what: "fist meets pad", contactSec: 2, source: "flow", frameSec: [2],
    verdict: { landed: !problem, ...(problem ? { problem } : {}), reason: "r", contactFrame: null },
  });

  it("a missed hit is one soft problem; it never fails the clip", () => {
    const t = takeCheckOf({ ...green, contact: rec("missed") });
    expect(t).toMatchObject({ failed: false, soft: 1, contact: { landed: false, problem: "missed" } });
    expect(takeCheckOf({ ...green, contact: rec() })).toMatchObject({ failed: false, soft: 0, contact: { landed: true } });
    expect(takeCheckOf({ ...green, contact: rec("no_reaction") }).soft).toBe(0);
    expect(takeCheckOf({ ...green, contact: { ...rec(), verdict: undefined, error: "quota: out" } })).not.toHaveProperty("contact");
  });

  it("a take where the hit lands beats one where it misses (and one where it passes through)", () => {
    const landed = takeCheckOf({ ...green, contact: rec() });
    expect(betterTake(takeCheckOf({ ...green, contact: rec("missed") }), landed)).toBe(2);
    expect(betterTake(landed, takeCheckOf({ ...green, contact: rec("passes_through") }))).toBe(1);
  });
});
