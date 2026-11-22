import { describe, expect, it } from "vitest";
import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import type { Node } from "@frameloop/db";
import { buildGenInput, buildPrompt, lastFrameLine } from "./prompt";
import { continuedVideo, previousShotLastFrame } from "./lastFrame";
import { clipFrameAt } from "../media/frames";

const run = promisify(execFile);
const ON = { CONTINUITY_LAST_FRAME: "1" };

/** A 5 s, 16 fps clip whose brightness ramps frame by frame (+1.5 luma per frame over a half-contrast test pattern): frames are told apart by luma. */
async function rampClip(): Promise<{ clip: Buffer; keyframe: Buffer }> {
  const dir = await mkdtemp(join(tmpdir(), "fl-lastframe-"));
  try {
    const out = join(dir, "c.mp4"), kf = join(dir, "k.png");
    await run("ffmpeg", ["-hide_banner", "-loglevel", "error", "-f", "lavfi", "-i", "testsrc2=s=320x180:r=16", "-t", "5", "-vf", "geq=lum='min(255,0.5*lum(X,Y)+1.5*N)':cb=128:cr=128", "-pix_fmt", "yuv420p", "-qp", "0", "-c:v", "libx264", out]);
    await run("ffmpeg", ["-hide_banner", "-loglevel", "error", "-i", out, "-frames:v", "1", kf]);
    return { clip: await readFile(out), keyframe: await readFile(kf) };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
const luma = async (png: Buffer) => {
  const dir = await mkdtemp(join(tmpdir(), "fl-luma-"));
  try {
    const f = join(dir, "f.png");
    await (await import("node:fs/promises")).writeFile(f, png);
    const { stdout } = await run("ffmpeg", ["-hide_banner", "-loglevel", "error", "-i", f, "-vf", "scale=8:8,format=gray", "-f", "rawvideo", "-"], { encoding: "buffer" });
    return [...stdout].reduce((a, b) => a + b, 0) / stdout.length;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
};

const node = (o: Partial<Node>): Node => ({ id: "n", projectId: "p", type: "shot_keyframe", params: {}, status: "succeeded", outputKey: null, planKey: null, ...o }) as Node;

/** Fake deps: the previous shot's clip + keyframe in "storage", the film node's params, no clip-check result. */
function fakeDeps(files: Record<string, Buffer>, filmParams: Record<string, unknown> = {}) {
  return {
    storage: { get: async (k: string) => files[k]! },
    prisma: {
      node: { findFirst: async () => ({ params: filmParams }) },
      edge: { findFirst: async () => ({ from: node({ id: "kf1", outputKey: "kf1.png" }) }) },
      continuityResult: { findFirst: async () => null },
    },
  } as never;
}

describe("PHASE 4 free continuity option: the keyframe prompt", () => {
  it("names the previous shot's last frame as Image 1 and shifts the other references", () => {
    const sheet = { type: "character_sheet", params: { description: "Ana: a climber", kind: "person" }, seed: 1 };
    const loc = { type: "location_ref", params: { description: "Ridge: a rocky ridge" }, seed: 1 };
    const kf = { type: "shot_keyframe", params: { camera: "close", people: 1, firstFrame: "Close shot. Her hand closes on the ledge." }, seed: 1 };
    const p = buildPrompt(kf, [sheet, loc], { lastFrame: true });
    expect(p).toContain("Image 1 is the last frame of the previous shot: continue from this exact moment, same place, same light, same person");
    expect(p).toMatch(/Image 2 is a face reference for identity only: Ana/);
    expect(p).toMatch(/Image 3 is the place/);
    expect(lastFrameLine(4)).toMatch(/^Image 4 is the last frame of the previous shot/);
    // off: unchanged numbering, no line
    const off = buildPrompt(kf, [sheet, loc]);
    expect(off).not.toContain("last frame of the previous shot");
    expect(off).toMatch(/Image 1 is a face reference/);
    expect(buildGenInput(kf, [sheet, loc], [Buffer.from("a"), Buffer.from("b"), Buffer.from("c")], undefined, { lastFrame: true }).refImages).toHaveLength(3);
  });
});

describe("PHASE 4 free continuity option: which frame", () => {
  it("only with CONTINUITY_LAST_FRAME=1 and a finished previous-shot video edge", () => {
    const v = node({ type: "shot_video", outputKey: "v1.mp4" });
    expect(continuedVideo([v], {})).toBeUndefined(); // off by default
    expect(continuedVideo([v], ON)).toBe(v);
    expect(continuedVideo([node({ type: "location_ref", outputKey: "l.png" })], ON)).toBeUndefined();
    expect(continuedVideo([{ ...v, status: "running" }], ON)).toBeUndefined();
  });

  it("clipFrameAt: a frame by index, or the clip's very last frame", async () => {
    const { clip } = await rampClip();
    const [f0, f40, last] = await Promise.all([clipFrameAt(clip, 0), clipFrameAt(clip, 40), clipFrameAt(clip, "last")]);
    expect(f0.subarray(1, 4).toString()).toBe("PNG");
    expect(await luma(f40)).toBeGreaterThan(await luma(f0));
    expect(await luma(last)).toBeGreaterThan(await luma(f40)); // frame 79 of 80: brightest
  }, 30_000);

  it("editor pass off: the clip's last frame; on: the editor window end (cut on action), recorded with the reason", async () => {
    const { clip, keyframe } = await rampClip();
    const files = { "v1.mp4": clip, "kf1.png": keyframe };
    const parents = [node({ id: "v1", type: "shot_video", outputKey: "v1.mp4", planKey: "s1", params: { durationSec: 3 } }), node({ id: "c", type: "character_sheet", outputKey: "c.png" })];
    const me = node({ id: "kf2", type: "shot_keyframe" });

    expect(await previousShotLastFrame(fakeDeps(files), me, parents, {})).toBeUndefined(); // flag off: nothing

    const plain = (await previousShotLastFrame(fakeDeps(files), me, parents, ON))!;
    expect(plain).toMatchObject({ shotId: "s1", frame: "last", source: "clip last frame" });
    expect(plain.reason).toMatch(/editor pass off/);

    const edited = (await previousShotLastFrame(fakeDeps(files, { editorPass: true }), me, parents, ON))!;
    expect(edited.source).toBe("editor window end");
    expect(typeof edited.frame).toBe("number");
    expect(edited.atSec).toBeLessThanOrEqual(5);
    // a 3 s shot inside a 5 s clip: the cut ends within one handle (1 s) of the default 3 s window end
    expect(edited.frame as number).toBeLessThan(80);
    expect(edited.reason).toMatch(/cut on action at \d\.\d\d s/);
    // the PNG really is that source frame (luma ramps with the frame index)
    expect(Math.abs((await luma(edited.png)) - (await luma(await clipFrameAt(clip, edited.frame as number))))).toBeLessThan(0.5);
    expect(await luma(edited.png)).toBeLessThan(await luma(plain.png));
  }, 60_000);
});
