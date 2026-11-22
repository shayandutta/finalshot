import { describe, expect, it } from "vitest";
import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import type { LlmClient } from "@frameloop/llm";
import { assembleFilm } from "../assembly/assemble";
import { cutFrameIndices } from "../assembly/edl";
import { cutCheckRecord } from "../assembly/processor";
import { cutCheckEnabled, cutInputs, plainEdl } from "./cuts";

const run = promisify(execFile);
const yes = { answer: "yes", reason: "ok" };
const reply = (light = yes) => ({ person: yes, place: yes, light, direction: { answer: "n/a", reason: "static" }, reason: "flows" });

/** A fake judge client: records each call's prompt + image count, answers from `replies` in order. No LLM call. */
function fakeLlm(replies: unknown[]) {
  const calls: { prompt: string; images: number; model?: string }[] = [];
  const llm = { structured: async (_s: unknown, req: { prompt: string; images: unknown[]; model?: string }) => { calls.push({ prompt: req.prompt, images: req.images.length, model: req.model }); return { value: replies[calls.length - 1], repairs: 0, model: "fake" }; } } as unknown as LlmClient;
  return { llm, calls };
}
async function clip(seconds: number, color: string): Promise<Buffer> {
  const dir = await mkdtemp(join(tmpdir(), "fl-cuts-"));
  try {
    const out = join(dir, "c.mp4");
    await run("ffmpeg", ["-hide_banner", "-loglevel", "error", "-f", "lavfi", "-i", `color=c=${color}:s=320x180:r=16`, "-t", String(seconds), "-pix_fmt", "yuv420p", out]);
    return await readFile(out);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
const plan = [
  { id: "s1", action: "She reaches for the ledge.", camera: "wide", endState: "right hand rising toward the ledge" },
  { id: "s2", action: "Her hand closes on the ledge.", camera: "close", timePasses: false },
  { id: "s3", action: "Dawn over the range.", camera: "wide", timePasses: true },
];

describe("cut check (editor pass §8), wired behind CUT_CHECK=1", () => {
  it("is off by default", () => {
    expect(cutCheckEnabled({})).toBe(false);
    expect(cutCheckEnabled({ CUT_CHECK: "1" })).toBe(true);
  });

  it("the plain stitch as an EDL: whole clips, hard cuts, cut frames at the clip boundaries", () => {
    const edl = plainEdl([{ id: "s1", durationSec: 5.0625 }, { id: "s2", durationSec: 3 }]);
    expect(edl.entries.map((e) => [e.shotId, e.inSec, e.outSec, e.cutIn])).toEqual([["s1", 0, 122 / 24, "hard"], ["s2", 0, 3, "hard"]]);
    expect(cutFrameIndices(edl)).toEqual([{ from: "s1", to: "s2", last: 121, first: 122 }]);
  });

  it("one judge input per cut with the plan's words, the frames in order and the pinned model", () => {
    const edl = plainEdl([{ id: "s1", durationSec: 2 }, { id: "s2", durationSec: 2 }, { id: "s3", durationSec: 2 }]);
    const f = ["a", "b", "c", "d"].map((x) => Buffer.from(x));
    const inputs = cutInputs(edl, plan, f, { model: "judge-x", projectId: "p" });
    expect(inputs.map((i) => [i.from.id, i.to.id, i.last.toString(), i.first.toString(), i.timePasses ?? false])).toEqual([["s1", "s2", "a", "b", false], ["s2", "s3", "c", "d", true]]);
    expect(inputs[0]!.from).toEqual({ id: "s1", action: "She reaches for the ledge.", camera: "wide", endState: "right hand rising toward the ledge" });
    expect(inputs[0]).toMatchObject({ model: "judge-x", projectId: "p" });
    expect(() => cutInputs(edl, plan, f.slice(0, 3))).toThrow(/expected 4 cut frames/);
  });

  it("the assembly job record: off -> null; on -> one call per cut on the film's own frames, 'cuts continuous: k/n'", async () => {
    const clips = await Promise.all([clip(2, "red"), clip(2, "green"), clip(2, "blue")]);
    const film = await assembleFilm(clips);
    const prisma = {
      quickstartSession: { findFirst: async () => ({ plan: { shots: plan } }) },
      project: { findUnique: async () => ({ judgeModel: "gemini-pinned" }) },
    };
    const shots = plan.map((s) => ({ id: s.id, durationSec: 2 }));
    const off = fakeLlm([]);
    expect(await cutCheckRecord({ prisma, llm: off.llm } as never, {}, { projectId: "p", film, shots })).toBeNull();
    expect(off.calls).toHaveLength(0);

    const on = fakeLlm([reply(), reply({ answer: "no", reason: "night jumps to dawn" })]);
    const rec = await cutCheckRecord({ prisma, llm: on.llm } as never, { CUT_CHECK: "1" }, { projectId: "p", film, shots });
    expect(rec && "cuts" in rec).toBe(true);
    const cuts = (rec as { cuts: { verdicts: { from: string; to: string; continuous: boolean; problems: string[] }[]; summary: string; cutFrom: string } }).cuts;
    expect(cuts.cutFrom).toBe("plain");
    expect(cuts.summary).toBe("cuts continuous: 1/2");
    expect(cuts.verdicts.map((v) => [v.from, v.to, v.continuous, v.problems])).toEqual([["s1", "s2", true, []], ["s2", "s3", false, ["light: night jumps to dawn"]]]);
    expect(on.calls.map((c) => [c.images, c.model])).toEqual([[2, "gemini-pinned"], [2, "gemini-pinned"]]);
    expect(on.calls[0]!.prompt).toContain("(it ends: right hand rising toward the ledge)");
  }, 60_000);

  it("a failing judge never fails the film: the record says skipped", async () => {
    const film = await assembleFilm([await clip(1, "red"), await clip(1, "blue")]);
    const prisma = { quickstartSession: { findFirst: async () => null }, project: { findUnique: async () => null } };
    const llm = { structured: async () => { throw new Error("quota exhausted"); } } as unknown as LlmClient;
    const rec = await cutCheckRecord({ prisma, llm } as never, { CUT_CHECK: "1" }, { projectId: "p", film, shots: [{ id: "a", durationSec: 1 }, { id: "b", durationSec: 1 }] });
    expect(rec).toEqual({ cutsSkipped: "cut check failed: quota exhausted" });
  }, 60_000);
});
