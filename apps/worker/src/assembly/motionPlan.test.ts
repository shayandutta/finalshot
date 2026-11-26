import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { PlanGraphics } from "@frameloop/shared";
import type { Edl, EdlEntry } from "./edl";
import { applyPlanGraphics, graphicsInserts, planGraphicsStep } from "./motionPlan";

/** Ads gap #9, the plan hook, on generated media (lavfi test pattern, no people). $0. */
const dir = mkdtempSync(join(tmpdir(), "motionplan-test-"));
const synth = (sec: number) => {
  const f = join(dir, `s${sec}.mp4`);
  execFileSync("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", `testsrc2=s=640x360:r=24:d=${sec}`, "-f", "lavfi", "-i", `sine=f=440:d=${sec}`, "-c:a", "aac", "-shortest", "-c:v", "libx264", "-pix_fmt", "yuv420p", f]);
  return readFileSync(f);
};
const duration = (b: Buffer) => {
  const f = join(dir, `p${Math.random()}.mp4`);
  writeFileSync(f, b);
  return Number(execFileSync("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", f]).toString());
};
const entry = (shotId: string, sec: number, extra: Partial<EdlEntry> = {}): EdlEntry => ({ shotId, inSec: 0, outSec: sec, cutIn: "cut", reason: "", ...extra });
const edl = (entries: EdlEntry[]) => ({ entries, fadeOutSec: 0, look: { heroShotId: "a", grade: "", grain: 0 } }) as Edl;
const g = (x: unknown) => PlanGraphics.parse(x);

describe("gap #9 plan.graphics hook", () => {
  it("film times: after a shot's cut (EDL), at the end before an editor end card; problems for unknown shots / no EDL", () => {
    const e = edl([entry("a", 2), entry("b", 3), entry("end", 2, { kind: "end_card" })]);
    const r = graphicsInserts(g([{ afterShotId: "a", scene: { kind: "headline", lines: ["x"] } }, { atEnd: true, scene: { kind: "logo_sting" } }, { afterShotId: "zz", scene: { kind: "logo_sting" } }]), e, 7);
    expect(r.at.map((x) => x.atSec)).toEqual([2, 5]);
    expect(r.problems[0]).toMatch(/zz.*not in the cut/);
    const plain = graphicsInserts(g([{ afterShotId: "a", scene: { kind: "logo_sting" } }, { atEnd: true, scene: { kind: "logo_sting" } }]), undefined, 6);
    expect(plain.at.map((x) => x.atSec)).toEqual([6]);
    expect(plain.problems[0]).toMatch(/EDITOR_PASS/);
  });

  it("a plan without graphics: the very same film Buffer, no record; an invalid list is recorded, the film untouched", async () => {
    const film = Buffer.from("not even a video: never read");
    for (const plan of [null, {}, { graphics: [] }, { shots: [] }]) {
      const r = await applyPlanGraphics(film, plan);
      expect(r.film).toBe(film);
      expect(r.record).toBeNull();
    }
    const bad = await applyPlanGraphics(film, { graphics: [{ scene: { kind: "headline", lines: ["x"] } }] });
    expect(bad.film).toBe(film);
    expect(bad.record?.problems[0]).toMatch(/invalid/);
  });

  it("processor step: no graphics -> one plan read, no kit lookup, no job write, same Buffer", async () => {
    const calls: string[] = [];
    const prisma = {
      quickstartSession: { findFirst: async () => { calls.push("plan"); return { plan: { shots: [] } }; } },
      job: { update: async () => { calls.push("job"); return {}; } },
      project: { findUnique: async () => { calls.push("kit"); return null; } },
    };
    const film = Buffer.from("film");
    const log = { info: () => undefined, warn: () => undefined };
    const out = await planGraphicsStep({ prisma, storage: {}, logger: log } as never, { id: "j", projectId: "p", request: {} }, film, undefined, log as never);
    expect(out).toBe(film);
    expect(calls).toEqual(["plan"]);
  });

  it("with graphics: inserted after the shot and at the end, the job records it, the film grows", async () => {
    const film = synth(4);
    const plan = { graphics: [{ afterShotId: "a", scene: { kind: "card", title: "This week", rows: [{ text: "12 hours saved" }], sec: 1.5 } }, { atEnd: true, transition: "push", scene: { kind: "split", lines: ["Made for teams"], sec: 1.5 } }] };
    let written: Record<string, unknown> | undefined;
    const prisma = {
      quickstartSession: { findFirst: async () => ({ plan }) },
      job: { update: async (a: { data: { request: Record<string, unknown> } }) => { written = a.data.request; return {}; } },
      project: { findUnique: async () => null }, // no brand kit: default palette
    };
    const log = { info: () => undefined, warn: () => undefined };
    const job = { id: "j", projectId: "p", request: { edl: "kept" } as unknown };
    const out = await planGraphicsStep({ prisma, storage: {}, logger: log } as never, job, film, edl([entry("a", 2), entry("b", 2)]), log as never);
    const rec = written!.graphics as { inserted: { kind: string; atSec: number }[]; problems: string[] };
    expect(rec.problems).toEqual([]);
    expect(rec.inserted.map((x) => [x.kind, x.atSec])).toEqual([["card", 2], ["split", 4]]);
    expect(written!.edl).toBe("kept");
    // 4 + 1.5 + 1.5 - 3 joins x 0.4 s
    expect(duration(out)).toBeGreaterThan(5.6 - 0.15);
    expect(duration(out)).toBeLessThan(5.8 + 0.15);
  }, 120_000);

  it("gap #13: a blur-glass card frosts the shot before it (the hook hands it the frame); a solid card does not get it", async () => {
    const film = synth(3);
    const r = await applyPlanGraphics(film, { graphics: [
      { afterShotId: "a", scene: { kind: "card", title: "Frosted", glass: "blur", depth: true, sec: 1.5 } },
      { atEnd: true, scene: { kind: "card", title: "Solid", sec: 1.5 } },
    ] }, { edl: edl([entry("a", 1.5), entry("b", 1.5)]) });
    expect(r.record?.problems).toEqual([]);
    expect(r.record?.inserted.map((x) => x.effects)).toEqual([["blur_glass", "depth", "footage_backdrop"], undefined]);
  }, 120_000);

  it("glass v2: a liquid card and a glass UI scene sit on the shot before them (the hook hands them the frame)", async () => {
    const film = synth(3);
    const r = await applyPlanGraphics(film, { graphics: [
      { afterShotId: "a", scene: { kind: "card", title: "Liquid", glass: "liquid", sec: 1.5 } },
      { atEnd: true, scene: { kind: "glass_ui", items: [{ type: "toggle", label: "Wi-Fi" }, { type: "badge", count: 68 }], sec: 1.5 } },
    ] }, { edl: edl([entry("a", 1.5), entry("b", 1.5)]) });
    expect(r.record?.problems).toEqual([]);
    expect(r.record?.inserted.map((x) => x.effects)).toEqual([["liquid_glass", "footage_backdrop"], ["glass_ui", "liquid_glass", "footage_backdrop"]]);
  }, 120_000);
});
