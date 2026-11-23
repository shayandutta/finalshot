import { describe, expect, it, vi } from "vitest";
import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import type { FilmFinisher } from "@frameloop/providers";
import { ModalFinishAdapter } from "@frameloop/providers";
import { assembleFilm } from "./assemble";
import { clipTiming, edlSegments, filmSegments, finishEnabled, finishFilm, finishOptions, placeLook, rawFilmKey, shotLook, withLooks } from "./finish";

const run = promisify(execFile);

const clip = async (size: string, fps: number, frames: number) => {
  const dir = await mkdtemp(join(tmpdir(), "fl-finish-test-"));
  try {
    const out = join(dir, "c.mp4");
    await run("ffmpeg", ["-hide_banner", "-loglevel", "error", "-f", "lavfi", "-i", `testsrc=s=${size}:r=${fps}`, "-frames:v", String(frames), "-pix_fmt", "yuv420p", out]);
    return await readFile(out);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
};

const fakeFinisher = (impl: FilmFinisher["finish"]): FilmFinisher => ({ id: "fake:finish", finish: vi.fn(impl) });

describe("finish step (A7)", () => {
  it("is off by default and only an explicit flag or film option turns it on", () => {
    expect(finishEnabled({})).toBe(false);
    expect(finishEnabled({ FINISH_ENABLED: "0" })).toBe(false);
    expect(finishEnabled({ FINISH_ENABLED: "1" })).toBe(true);
    expect(finishEnabled({}, true)).toBe(true);
    expect(finishEnabled({ FINISH_ENABLED: "1" }, false)).toBe(false);
  });

  it("off: the assembled film comes back byte-for-byte, the finisher is never called, nothing is recorded", async () => {
    const film = await assembleFilm([await clip("320x240", 16, 17), await clip("320x240", 24, 12)], { width: 320, height: 240 });
    const finisher = fakeFinisher(async () => { throw new Error("must not be called"); });
    const out = await finishFilm(film, [], { enabled: finishEnabled({}), finisher });
    expect(out.film).toBe(film);
    expect(Buffer.compare(out.film, film)).toBe(0);
    expect(out.record).toBeUndefined();
    expect(finisher.finish).not.toHaveBeenCalled();
  }, 60_000);

  it("on: calls the finisher with the film and its per-shot segments and returns the finished film", async () => {
    const a = await clip("320x240", 16, 49), b = await clip("320x240", 24, 24);
    const film = await assembleFilm([a, b], { width: 320, height: 240 });
    const segments = filmSegments(await Promise.all([a, b].map(clipTiming)));
    expect(segments).toEqual([{ frames: 74, srcFps: 16, srcFrames: 49 }, { frames: 24, srcFps: 24, srcFrames: 24 }]);
    const finished = Buffer.from("finished film");
    const finisher = fakeFinisher(async () => ({ bytes: finished, seconds: { total: 12 }, size: [1920, 1080], interpolatedFrames: 25, cold: false, usd: 0.004 }));
    const out = await finishFilm(film, segments, { enabled: finishEnabled({ FINISH_ENABLED: "1" }), finisher });
    expect(finisher.finish).toHaveBeenCalledWith(film, segments, { upscale: false }); // smoothing + grade only by default
    expect(out.film).toBe(finished);
    expect(out.record).toMatchObject({ applied: true, provider: "fake:finish", size: [1920, 1080], usd: 0.004 });
  }, 60_000);

  it("upscaling is its own switch, off by default", () => {
    expect(finishOptions({})).toEqual({ upscale: false });
    expect(finishOptions({ FINISH_ENABLED: "1" })).toEqual({ upscale: false });
    // FINISH_RESIZE_1080 is a plain lanczos resize, never AI upscaling (parked after the face A/B)
    expect(finishOptions({ FINISH_RESIZE_1080: "1" })).toEqual({ upscale: true, upscaler: "lanczos", unsharp: 0.35 });
    expect(finishOptions({ FINISH_UPSCALE: "1", FINISH_UPSCALER: "x2plus" })).toEqual({ upscale: false });
    expect(rawFilmKey("projects/p/nodes/n/j.mp4")).toBe("projects/p/nodes/n/j.raw.mp4");
  });

  it("motion blur is its own switch, off by default", () => {
    expect(finishOptions({}).motionBlur).toBeUndefined();
    expect(finishOptions({ FINISH_MOTION_BLUR: "0" }).motionBlur).toBeUndefined();
    expect(finishOptions({ FINISH_MOTION_BLUR: "1" })).toEqual({ upscale: false, motionBlur: true });
    expect(finishOptions({ FINISH_MOTION_BLUR: "1", FINISH_RESIZE_1080: "1" })).toEqual({ upscale: true, upscaler: "lanczos", unsharp: 0.35, motionBlur: true });
  });

  it("speed: an 81-frame 16 fps clip plays 81/16 = 5.0625 s after assembly (no retime), within half a film frame", async () => {
    const c = await clip("320x240", 16, 81);
    const timing = await clipTiming(c);
    const film = await assembleFilm([c], { width: 320, height: 240 });
    const dir = await mkdtemp(join(tmpdir(), "fl-finish-speed-"));
    try {
      const f = join(dir, "film.mp4");
      await (await import("node:fs/promises")).writeFile(f, film);
      const { stdout } = await run("ffprobe", ["-v", "error", "-count_frames", "-select_streams", "v:0", "-show_entries", "stream=nb_read_frames,r_frame_rate", "-of", "json", f]);
      const st = JSON.parse(stdout).streams[0] as { nb_read_frames: string; r_frame_rate: string };
      const seconds = Number(st.nb_read_frames) / 24;
      console.log(`[speed] clip ${timing.frames} frames @ ${timing.fps} fps = ${timing.duration} s -> film ${st.nb_read_frames} frames @ ${st.r_frame_rate} = ${seconds.toFixed(4)} s`);
      expect(st.r_frame_rate).toBe("24/1");
      expect(Math.abs(seconds - 81 / 16)).toBeLessThanOrEqual(0.5 / 24 + 1e-9);
      // what the finisher is told: the same frame count, the clip's own fps and all 81 source frames
      expect(filmSegments([timing])).toEqual([{ frames: Number(st.nb_read_frames), srcFps: 16, srcFrames: 81 }]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }, 60_000);

  it("failure falls back to the un-finished film and records why", async () => {
    const film = Buffer.from("assembled film");
    const finisher = fakeFinisher(async () => { throw new Error("Modal 500: CUDA out of memory"); });
    const out = await finishFilm(film, [{ frames: 24, srcFps: 24 }], { enabled: true, finisher });
    expect(out.film).toBe(film);
    expect(out.record).toEqual({ applied: false, provider: "fake:finish", reason: "Modal 500: CUDA out of memory" });
  });

  it("on without a configured endpoint falls back and says so", async () => {
    const film = Buffer.from("assembled film");
    const out = await finishFilm(film, [], { enabled: true, finisher: null });
    expect(out.film).toBe(film);
    expect(out.record?.applied).toBe(false);
    expect(out.record?.reason).toMatch(/MODAL_FINISH_URL/);
  });

  it("Modal adapter: submit, poll, decode; a failed call becomes a fallback reason", async () => {
    const calls: string[] = [];
    let polls = 0;
    const fetchFn = (async (url: string, init?: RequestInit) => {
      calls.push(`${init?.method ?? "GET"} ${url}`);
      if (init?.body) expect(JSON.parse(String(init.body))).toMatchObject({ upscale: false, segments: [{ frames: 74, src_fps: 16, src_frames: 49 }] });
      if (url.endsWith("/submit")) return new Response(JSON.stringify({ call_id: "fc-1" }));
      polls++;
      return new Response(JSON.stringify(polls < 2 ? { state: "running" } : { state: "succeeded", video_b64: Buffer.from("mp4").toString("base64"), seconds: { total: 30 }, size: [1920, 1080], interpolated_frames: 50, cold: true, usd_total: 0.02 }));
    }) as typeof fetch;
    const a = new ModalFinishAdapter({ url: "https://x.modal.run", proxyKey: "k", proxySecret: "s", fetchFn, pollMs: 1 });
    const r = await a.finish(Buffer.from("film"), [{ frames: 74, srcFps: 16, srcFrames: 49 }]);
    expect(r.bytes.toString()).toBe("mp4");
    expect(r).toMatchObject({ size: [1920, 1080], interpolatedFrames: 50, usd: 0.02, cold: true });
    expect(calls).toEqual(["POST https://x.modal.run/submit", "GET https://x.modal.run/result/fc-1", "GET https://x.modal.run/result/fc-1"]);

    const failing = new ModalFinishAdapter({ url: "https://x.modal.run", proxyKey: "k", proxySecret: "s", pollMs: 1,
      fetchFn: (async (url: string) => new Response(JSON.stringify(url.endsWith("/submit") ? { call_id: "fc-2" } : { state: "failed", error: "boom" }))) as typeof fetch });
    const out = await finishFilm(Buffer.from("film"), [], { enabled: true, finisher: failing });
    expect(out.record).toMatchObject({ applied: false, reason: "finish failed: boom" });
  });
});

// Real Modal call (spends credit): LIVE_TESTS=1 with MODAL_FINISH_URL, MODAL_PROXY_KEY, MODAL_PROXY_SECRET set.
describe.skipIf(process.env.LIVE_TESTS !== "1" || !process.env.MODAL_FINISH_URL)("finish step, live Modal", () => {
  it("finishes a 2 s test film to 1080p 24 fps", async () => {
    const film = await assembleFilm([await clip("832x480", 16, 33)], { width: 832, height: 480 });
    const a = new ModalFinishAdapter({ url: process.env.MODAL_FINISH_URL!, proxyKey: process.env.MODAL_PROXY_KEY!, proxySecret: process.env.MODAL_PROXY_SECRET! });
    const r = await a.finish(film, [{ frames: 50, srcFps: 16, srcFrames: 33 }]);
    expect(r.size).toEqual([1920, 1080]);
    expect(r.bytes.length).toBeGreaterThan(1000);
  }, 15 * 60_000);
});

describe("GRADE_V3: each place gets its own look", () => {
  it("is off unless GRADE_V3=1", () => {
    expect(finishOptions({}).gradeV3).toBeUndefined();
    expect(finishOptions({ GRADE_V3: "1" }).gradeV3).toBe(true);
  });
  it("reads the look from the place's light and time of day", () => {
    expect(placeLook("low golden sun raking across the dunes", "late afternoon")).toBe("golden");
    expect(placeLook("warm lantern light", "night")).toBe("golden");
    expect(placeLook("cool blue light after sunset", "dusk")).toBe("blue_dusk");
    expect(placeLook("moonlight on the water")).toBe("blue_dusk");
    expect(placeLook("soft flat light under a grey sky", "overcast morning")).toBe("overcast");
    expect(placeLook("pink and cyan neon signs reflected in wet asphalt", "night")).toBe("neon_night");
    expect(placeLook("bright midday sun")).toBe("neutral");
    expect(placeLook(undefined, undefined)).toBe("neutral");
  });
  it("a shot's look comes from its spec (v2) or its older params", () => {
    expect(shotLook({ spec: { light: "blue hour", time: "dusk" } })).toBe("blue_dusk");
    expect(shotLook({ light: "candles on the table" })).toBe("golden");
    expect(shotLook(null)).toBe("neutral");
  });
  it("segments carry their shot's look, in the EDL path and the plain stitch", () => {
    const segs = withLooks(filmSegments([{ duration: 2, fps: 16 }, { duration: 1, fps: 16 }]), ["golden", "overcast"]);
    expect(segs.map((s) => s.look)).toEqual(["golden", "overcast"]);
    const edl = { entries: [{ shotId: "a", inSec: 0, outSec: 2 }, { shotId: "b", inSec: 0, outSec: 1 }] } as never;
    const out = edlSegments(edl, new Map([["a", 16], ["b", 16]]), new Map([["a", "golden" as const], ["b", "blue_dusk" as const]]));
    expect(out?.map((s) => s.look)).toEqual(["golden", "blue_dusk"]);
    expect(edlSegments(edl, new Map([["a", 16], ["b", 16]]))?.every((s) => s.look === undefined)).toBe(true);
  });
});
