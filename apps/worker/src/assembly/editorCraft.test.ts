import { describe, expect, it } from "vitest";
import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { buildEdl, entryFrames, type ClipMeasure, type Edl } from "./edl";
import { cutFilm, editFilm } from "./editor";
import { rasterizeWordmark } from "./endCard";

/** Parts 2 + 3 editor pieces on tiny generated clips (ffmpeg lavfi, 320x180, 16 fps like Wan). $0, no model, no LLM. */
const run = promisify(execFile);
async function withTemp<T>(fn: (dir: string) => Promise<T>): Promise<T> {
  const dir = await mkdtemp(join(tmpdir(), "fl-craft-test-"));
  try { return await fn(dir); } finally { await rm(dir, { recursive: true, force: true }); }
}
const clip = (src: string, seconds = 3) => withTemp(async (dir) => {
  const out = join(dir, "c.mp4"), kf = join(dir, "k.png");
  await run("ffmpeg", ["-hide_banner", "-loglevel", "error", "-f", "lavfi", "-i", `${src}=s=320x180:r=16`, "-t", String(seconds), "-pix_fmt", "yuv420p", out]);
  await run("ffmpeg", ["-hide_banner", "-loglevel", "error", "-i", out, "-frames:v", "1", kf]);
  return { clip: await readFile(out), keyframe: await readFile(kf) };
});
const frameCount = (video: Buffer) => withTemp(async (dir) => {
  const f = join(dir, "f.mp4");
  await writeFile(f, video);
  const { stdout } = await run("ffprobe", ["-v", "error", "-select_streams", "v:0", "-count_frames", "-show_entries", "stream=nb_read_frames", "-of", "csv=p=0", f]);
  return Number(stdout.trim());
});
/** mean luma and mean |x-gradient| of film frame n (a motion-blurred frame has a small horizontal gradient) */
const frameStats = (video: Buffer, n: number) => withTemp(async (dir) => {
  const f = join(dir, "f.mp4");
  await writeFile(f, video);
  const { stdout } = await run("ffmpeg", ["-hide_banner", "-loglevel", "error", "-i", f, "-vf", `select=eq(n\\,${n}),scale=160:90,format=gray`, "-frames:v", "1", "-f", "rawvideo", "-"], { encoding: "buffer", maxBuffer: 1 << 20 });
  let luma = 0, grad = 0;
  for (let y = 0; y < 90; y++) for (let x = 0; x < 160; x++) { const v = stdout[y * 160 + x]!; luma += v; if (x) grad += Math.abs(v - stdout[y * 160 + x - 1]!); }
  return { luma: luma / (160 * 90), grad: grad / (159 * 90) };
});
/** a flat measure: every frame passes (SSIM 0.9, motion in band) */
const flat = (sec: number, fps = 16): ClipMeasure => ({ fps, ssim: Array(Math.round(sec * fps)).fill(0.9), motion: Array(Math.round(sec * fps)).fill(1) });
const size = { width: 320, height: 180 };

describe("Part 2 pacing: the EDL never trims a shot below planned - 0.5 s", () => {
  it("calm-wide 5 s holds on 5 s clips keep >= 4.5 s; a flash burst is cut to exactly 0.5 s; speed changes the on-screen length", () => {
    const edl = buildEdl([
      { id: "a", plannedSec: 5, clipSec: 81 / 16, measure: flat(81 / 16) },
      { id: "b", plannedSec: 3, cutSec: 0.5, clipSec: 3.0625, measure: flat(3.0625) },
      { id: "c", plannedSec: 4, speed: 0.5, clipSec: 81 / 16, measure: flat(81 / 16) },
      { id: "d", plannedSec: 5, clipSec: 81 / 16, measure: flat(81 / 16), payoff: true },
    ]);
    const { frames } = entryFrames(edl);
    expect(frames[0]).toBeGreaterThanOrEqual(108); // 4.5 s
    expect(frames[1]).toBe(12); // 0.5 s flash
    expect(frames[2]).toBe(96); // 4 s on screen from 2 s of source at half speed
    expect(edl.entries[2]).toMatchObject({ speed: 0.5 });
    expect(edl.entries[2]!.outSec - edl.entries[2]!.inSec).toBeCloseTo(2, 3);
    expect(frames[3]).toBeGreaterThanOrEqual(108);
  });
});

describe("Part 2 structure + Part 3 transitions in the EDL", () => {
  const shots = () => [
    { id: "s1", plannedSec: 3, clipSec: 3.0625, measure: flat(3.0625), transitionOut: "whip_pan" as const },
    { id: "s2", plannedSec: 3, clipSec: 3.0625, measure: flat(3.0625), transitionOut: "object_wipe" as const, wipe: "curtain" as const },
    { id: "s3", plannedSec: 3, clipSec: 3.0625, measure: flat(3.0625), transitionOut: "morph" as const },
    { id: "s4", plannedSec: 3, clipSec: 3.0625, measure: flat(3.0625), payoff: true },
  ];
  it("whip pan 0.3 s, object wipe 0.5 s, morph without a bridge = hard cut (Wan FLF NOT deployed), said in the reason", () => {
    const edl = buildEdl(shots());
    expect(edl.entries.map((e) => [e.cutIn, e.cutInSec])).toEqual([["fade_in", 0.5], ["whip_pan", 7 / 24], ["object_wipe", 0.5], ["hard", undefined]]);
    expect(edl.entries[2]!.wipe).toBe("curtain");
    expect(edl.entries[3]!.reason).toMatch(/morph bridge not made \(bridges off or failed\): hard cut/);
  });
  it("cold open (0.5 s of a later shot first), a morph bridge between its shots, and the end card", () => {
    const edl = buildEdl(shots(), {}, { coldOpen: { shotId: "s4" }, endCard: { text: "Every journey ends at home" }, bridges: new Map([["s3", { clip: 4, sec: 1.5 }]]) });
    expect(edl.entries.map((e) => [e.shotId, e.kind ?? "shot", e.clip, e.cutIn])).toEqual([
      ["s4", "cold_open", 3, "hard"], ["s1", "shot", 0, "hard"], ["s2", "shot", 1, "whip_pan"], ["s3", "shot", 2, "object_wipe"],
      ["s3>s4", "bridge", 4, "hard"], ["s4", "shot", 3, "hard"], ["end_card", "end_card", undefined, "dissolve"],
    ]);
    expect(edl.entries.at(-1)!.card).toEqual({ text: "Every journey ends at home" });
    expect(edl.filmSec).toBeCloseTo(entryFrames(edl).total / 24, 6);
  });
});

describe("portal film: world swap in the EDL", () => {
  const shots = () => [
    { id: "s1", plannedSec: 3, clipSec: 3.0625, measure: flat(3.0625), transitionOut: "world_swap" as const, timePasses: false },
    { id: "s2", plannedSec: 3, clipSec: 3.0625, measure: flat(3.0625), payoff: true, timePasses: true },
  ];
  it("without its bridge: a hard cut on the beat (never a dissolve), said in the reason", () => {
    const edl = buildEdl(shots());
    expect(edl.entries[1]!.cutIn).toBe("hard");
    expect(edl.entries[1]!.reason).toMatch(/world swap bridge not made/);
  });
  it("with its bridge: up to 4 s of the Veo clip between the shots (a morph keeps 2 s)", () => {
    const edl = buildEdl(shots(), {}, { bridges: new Map([["s1", { clip: 2, sec: 4 }]]) });
    const b = edl.entries.find((e) => e.kind === "bridge")!;
    expect([b.shotId, b.outSec, b.cutIn]).toEqual(["s1>s2", 4, "hard"]);
    expect(b.reason).toMatch(/^world swap bridge s1 -> s2/);
    const m = buildEdl([{ ...shots()[0]!, transitionOut: "morph" as const }, shots()[1]!], {}, { bridges: new Map([["s1", { clip: 2, sec: 4 }]]) });
    expect(m.entries.find((e) => e.kind === "bridge")!.outSec).toBe(2);
  });
});

describe("Part 2 + 3 cutting with ffmpeg (tiny lavfi clips)", () => {
  it("cuts cold open + whip pan + object wipe + flash + end card to exactly the EDL's frames", async () => {
    const a = await clip("testsrc2"), b = await clip("smptebars"), c = await clip("testsrc"), d = await clip("mandelbrot");
    const edl: Edl = {
      entries: [
        { shotId: "d", clip: 3, kind: "cold_open", inSec: 1, outSec: 1.5, cutIn: "hard", reason: "t" },
        { shotId: "a", clip: 0, inSec: 0, outSec: 2, cutIn: "hard", reason: "t" },
        { shotId: "b", clip: 1, inSec: 0, outSec: 2, cutIn: "whip_pan", cutInSec: 7 / 24, reason: "t" },
        { shotId: "c", clip: 2, inSec: 0, outSec: 2, cutIn: "object_wipe", cutInSec: 0.5, wipe: "page", reason: "t", silence: true },
        { shotId: "d", clip: 3, inSec: 0, outSec: 0.5, cutIn: "hard", reason: "t" },
        { shotId: "end_card", kind: "end_card", inSec: 0, outSec: 2, cutIn: "dissolve", cutInSec: 0.5, card: { text: "farsight" }, reason: "t" },
      ],
      fadeOutSec: 0.5,
      look: { heroShotId: "d", grade: "none", grain: 0 },
    };
    let skipped: string | undefined = "not called";
    const film = await cutFilm([a.clip, b.clip, c.clip, d.clip], edl, { size, cardText: (s) => { skipped = s; } });
    const want = entryFrames(edl).total;
    expect(want).toBe(12 + 48 + 48 + 48 + 12 + 48 - 7 - 12 - 12);
    expect(await frameCount(film)).toBe(want);
    // the end card: brand black with the logo AND its line (rasterised in TS from the brand font: no drawtext needed)
    expect(skipped).toBeUndefined();
    const card = await frameStats(film, want - 20);
    expect(card.luma).toBeGreaterThan(2); // the logo is drawn
    expect(card.luma).toBeLessThan(60); // on black
    // the whip pan's middle frame is motion-blurred: much smoother horizontally than the clean frames either side
    const whipMid = 12 + 48 - 4;
    const [before, mid] = [await frameStats(film, 12 + 20), await frameStats(film, whipMid)];
    expect(mid.grad).toBeLessThan(before.grad * 0.7);
  }, 120_000);

  it("editFilm: a 4:3 film with a cold open and an end card; morph bridge clip spliced in", async () => {
    const shots = await Promise.all(["testsrc2", "smptebars", "testsrc"].map((src) => clip(src, 3)));
    const bridge = (await clip("rgbtestsrc", 1.5)).clip;
    const { film, edl } = await editFilm(shots.map((x, i) => ({ id: `s${i + 1}`, plannedSec: 3, payoff: i === 2, ...(i === 1 ? { transitionOut: "morph" as const, bridgeAfter: bridge } : {}), ...x })),
      { size: { width: 320, height: 240 }, structure: { coldOpen: { shotId: "s3" }, endCard: {} } });
    expect(edl.entries.map((e) => e.kind ?? "shot")).toEqual(["cold_open", "shot", "shot", "bridge", "shot", "end_card"]);
    expect(await frameCount(film)).toBe(entryFrames(edl).total);
    const v = await withTemp(async (dir) => { const f = join(dir, "f.mp4"); await writeFile(f, film); return (await run("ffprobe", ["-v", "error", "-select_streams", "v:0", "-show_entries", "stream=width,height", "-of", "csv=p=0", f])).stdout.trim(); });
    expect(v).toBe("320,240");
  }, 120_000);
});

describe("end card logo", () => {
  it("rasterises the wordmark: bone letters plus the saffron-rose bindu, about a third of the box inked", () => {
    const r = rasterizeWordmark(480);
    expect([r.width, r.height]).toEqual([480, 123]);
    let inked = 0, warm = 0;
    for (let i = 0; i < r.width * r.height; i++) {
      if (r.rgba[i * 4 + 3]! > 128) { inked++; if (r.rgba[i * 4]! > 200 && r.rgba[i * 4 + 2]! < 120) warm++; }
    }
    expect(inked / (r.width * r.height)).toBeGreaterThan(0.25);
    expect(inked / (r.width * r.height)).toBeLessThan(0.45);
    expect(warm).toBeGreaterThan(150); // the bindu (~270 px at this size)
  });
});

describe("assembly wiring (pure)", () => {
  it("takes rhythm + transitions from the plan's spec, the cold open only for a later shot, the end card", async () => {
    const { editFields, structureOf } = await import("./processor");
    expect(editFields({ cutSec: 0.5, speed: 1, silence: true, transitionOut: "cut" })).toEqual({ cutSec: 0.5, silence: true });
    expect(editFields({ transitionOut: "object_wipe", wipe: "shape", speed: 0.5 })).toEqual({ transitionOut: "object_wipe", wipe: "shape", speed: 0.5 });
    expect(structureOf({ coldOpen: { shotId: "s3" }, endCard: { text: "Home" } }, ["s1", "s2", "s3"])).toEqual({ coldOpen: { shotId: "s3" }, endCard: { text: "Home" } });
    expect(structureOf({ coldOpen: { shotId: "s1" } }, ["s1", "s2"])).toEqual({});
  });
  it("finisher segments: the end card at 24 fps, a speed change shown longer than its source", async () => {
    const { edlSegments } = await import("./finish");
    const edl: Edl = { entries: [{ shotId: "a", inSec: 0, outSec: 2, cutIn: "fade_in", speed: 0.5, reason: "" }, { shotId: "end_card", kind: "end_card", inSec: 0, outSec: 2.5, cutIn: "dissolve", cutInSec: 0.5, reason: "" }], fadeOutSec: 0.8, look: { heroShotId: "a", grade: "none", grain: 0 } };
    expect(edlSegments(edl, new Map([["a", 16]]))).toEqual([{ frames: 84, speed: 0.5, srcFps: 16, srcFrames: 32 }, { frames: 12, srcFps: 24, srcFrames: 12 }, { frames: 48, offset: 12, srcFps: 24, srcFrames: 60 }]);
  });
});

describe("Part 3 morph plumbing (no paid call: Wan FLF NOT deployed)", () => {
  it("bridges are optional film inputs, placed after the shot they start from", async () => {
    const { splitBridges, withBridges } = await import("./processor");
    const v = (id: string, bridge?: { from: string; to: string }) => ({ id, params: { motionPrompt: "m", durationSec: 2, ...(bridge ? { bridge } : {}) } });
    const { shots, bridges } = splitBridges([v("a"), v("b", { from: "s1", to: "s2" }), v("c")]);
    expect([shots.map((x) => x.id), bridges.map((x) => x.id)]).toEqual([["a", "c"], ["b"]]);
    const clipBuf = Buffer.from("bridge");
    const edit = withBridges({ shots: [{ id: "s1", plannedSec: 3, clip: Buffer.from(""), keyframe: Buffer.from("") }, { id: "s2", plannedSec: 3, clip: Buffer.from(""), keyframe: Buffer.from("") }], structure: {} }, [{ from: "s1", clip: clipBuf }]);
    expect(edit.shots.map((s) => s.bridgeAfter)).toEqual([clipBuf, undefined]);
  });
  it("the Wan first-last-frame bridge posts both frames to the deployed /submit_flf (Shayan 2026-11-23: deploy approved)", async () => {
    const { ModalVideoAdapter } = await import("@frameloop/providers");
    const calls: { url: string; body: string }[] = [];
    const fetchFn = (async (url: string, init: { body: string }) => { calls.push({ url, body: init.body }); return new Response(JSON.stringify({ call_id: "fc-1" }), { status: 200 }); }) as never;
    const a = new ModalVideoAdapter({ url: "https://example.invalid", proxyKey: "k", proxySecret: "s", model: "wan", fetchFn } as never);
    const input = { nodeType: "shot_video" as const, prompt: "p", seed: 1, width: 1280, height: 720, refImages: [], params: {}, first: Buffer.from("A"), last: Buffer.from("B") };
    expect(await a.submitFirstLastFrame(input)).toEqual({ providerJobId: "fc-1" });
    expect(calls[0]!.url).toMatch(/\/submit_flf$/);
    expect(JSON.parse(calls[0]!.body)).toMatchObject({ first_b64: "QQ==", last_b64: "Qg==", seconds: 1.5 });
    expect(a.describeFirstLastFrame(input)).toMatchObject({ model: "wan2.2-flf2v", seconds: 1.5 });
  });
  it("the plan's morph shots give the bridge list; the flag is off by default", async () => {
    const { morphBridges, morphBridgesOn } = await import("@frameloop/shared");
    const shot = (id: string, order: number, t?: "morph") => ({ id, order, characterIds: [], subjectIds: [], locationId: null, firstFrame: "f", action: "a", camera: "wide" as const, angle: "eye_level" as const, facing: "side" as const, cameraMove: "static" as const, weight: 1, durationSec: 3, motion: "live" as const, ...(t ? { spec: { transitionOut: t } } : {}) });
    expect(morphBridges({ shots: [shot("s1", 1, "morph"), shot("s2", 2), shot("s3", 3, "morph")] })).toEqual([{ from: "s1", to: "s2", sec: 1.5, kind: "morph" }]);
    expect([morphBridgesOn({}), morphBridgesOn({ MORPH_BRIDGES: "1" })]).toEqual([false, true]);
  });
});
