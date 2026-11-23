import { describe, expect, it } from "vitest";
import { TransientError } from "../types";
import { modalBreaker } from "./breaker";
import { ModalFinishAdapter } from "./modalFinish";

/**
 * Desert Sunset, 2026-11-22 17:09 IST: the worker logged "Modal request failed: fetch failed" while Modal logged
 * `POST /submit -> 400 Bad Request` 2 s later: the upload dropped mid-body (Mac overloaded), Modal got a truncated
 * JSON, no finish job started, and the film shipped unfinished. A finish submit is sent once more after a network drop.
 */
const netErr = (code: string) => Object.assign(new TypeError("fetch failed"), { cause: { code } });
const json = (o: unknown) => new Response(JSON.stringify(o), { status: 200 });

function fake(steps: Array<Error | Response>) {
  const seen: string[] = [];
  const fn = (async (url: string, init?: RequestInit) => {
    seen.push(`${init?.method ?? "GET"} ${new URL(url).pathname}`);
    const s = steps.shift()!;
    if (s instanceof Error) throw s;
    return s;
  }) as unknown as typeof fetch;
  return { fn, seen };
}
const done = () => json({ state: "succeeded", video_b64: Buffer.from("film").toString("base64"), seconds: { total: 1 }, size: [1920, 1080], usd_total: 0.01 });
const adapter = (fetchFn: typeof fetch) =>
  new ModalFinishAdapter({ url: "https://ws--frameloop-finish-api.modal.run", proxyKey: "k", proxySecret: "s", fetchFn, pollMs: 0, submitRetryMs: 0, breaker: modalBreaker("test-finish") } as never);

describe("finish submit survives a dropped upload", () => {
  it("a submit that drops mid-upload (ECONNRESET) is sent once more and the film is finished", async () => {
    const f = fake([netErr("ECONNRESET"), json({ call_id: "fc-1" }), done()]);
    const r = await adapter(f.fn).finish(Buffer.from("raw"), [{ frames: 24, srcFps: 16 }]);
    expect(r.bytes.toString()).toBe("film");
    expect(f.seen).toEqual(["POST /submit", "POST /submit", "GET /result/fc-1"]);
  });

  it("only once: a second drop fails, and the error names the network code", async () => {
    const f = fake([netErr("UND_ERR_SOCKET"), netErr("UND_ERR_SOCKET"), json({ call_id: "x" })]);
    const err = await adapter(f.fn).finish(Buffer.from("raw"), [{ frames: 24, srcFps: 16 }]).catch((e) => e);
    expect(err).toBeInstanceOf(TransientError);
    expect(err.message).toMatch(/fetch failed \(UND_ERR_SOCKET\)/);
    expect(f.seen).toEqual(["POST /submit", "POST /submit"]);
  });
});

describe("finish request carries motion blur and the editor's timing", () => {
  it("motion_blur, speed and offset are sent only when set", async () => {
    const bodies: Record<string, unknown>[] = [];
    const steps = [json({ call_id: "fc-2" }), done()];
    const fn = (async (_url: string, init?: RequestInit) => {
      if (init?.body) bodies.push(JSON.parse(String(init.body)));
      return steps.shift()!;
    }) as unknown as typeof fetch;
    await adapter(fn).finish(Buffer.from("raw"), [{ frames: 24, srcFps: 16 }, { frames: 40, srcFps: 16, srcFrames: 14, speed: 0.5, offset: 12 }], { motionBlur: true });
    expect(bodies[0]).toMatchObject({ motion_blur: true, segments: [{ frames: 24, src_fps: 16, src_frames: null }, { frames: 40, src_fps: 16, src_frames: 14, speed: 0.5, offset: 12 }] });
    expect(bodies[0]!.segments).toEqual([{ frames: 24, src_fps: 16, src_frames: null }, { frames: 40, src_fps: 16, src_frames: 14, speed: 0.5, offset: 12 }]);
  });
  it("grade_v3 and each segment's look are sent only with GRADE_V3", async () => {
    const bodies: Record<string, unknown>[] = [];
    const steps = [json({ call_id: "a" }), done(), json({ call_id: "b" }), done()];
    const fn = (async (_url: string, init?: RequestInit) => {
      if (init?.body) bodies.push(JSON.parse(String(init.body)));
      return steps.shift()!;
    }) as unknown as typeof fetch;
    const segs = [{ frames: 24, srcFps: 16, look: "golden" as const }, { frames: 24, srcFps: 16, look: "blue_dusk" as const }];
    await adapter(fn).finish(Buffer.from("raw"), segs, { gradeV3: true });
    await adapter(fn).finish(Buffer.from("raw"), segs, {});
    expect(bodies[0]).toMatchObject({ grade_v3: true, segments: [{ look: "golden" }, { look: "blue_dusk" }] });
    expect(bodies[1]!.grade_v3).toBeUndefined();
    expect(bodies[1]!.segments).toEqual([{ frames: 24, src_fps: 16, src_frames: null }, { frames: 24, src_fps: 16, src_frames: null }]);
  });
});
