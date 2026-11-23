import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { PermanentError, type GenInput } from "../types";
import { ModalAppStoppedError, ModalBreaker } from "./breaker";
import { ModalWanCamAdapter, wanCamSize, WANCAM_MOVES } from "./modalWanCam";

const json = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status });
function fake(steps: Response[]) {
  const seen: { what: string; body?: Record<string, unknown> }[] = [];
  const fn = (async (url: string, init?: RequestInit) => {
    seen.push({ what: `${init?.method ?? "GET"} ${new URL(url).pathname}`, ...(init?.body ? { body: JSON.parse(String(init.body)) } : {}) });
    return steps.shift()!;
  }) as unknown as typeof fetch;
  return { fn, seen };
}
function breaker() {
  const stops: string[] = [];
  return { b: new ModalBreaker("frameloop-wancam", async (a) => { stops.push(a); }, 2, () => {}), stops };
}
const url = "https://ws--frameloop-wancam-api.modal.run";
const input = (move?: string, extra: Partial<GenInput> = {}): GenInput => ({ nodeType: "shot_video", prompt: "Camera: The camera pushes in. A man reads.", seed: 7, width: 1280, height: 720, durationSec: 3, refImages: [Buffer.from("kf")], params: move ? { wanCamMove: move } : {}, ...extra });

describe("ModalWanCamAdapter", () => {
  it("submit sends image, prompt, seconds, 480p size, seed and move; getStatus maps running / succeeded with Modal's $", async () => {
    const { b } = breaker();
    const f = fake([json({ call_id: "fc-1" }), json({ state: "running" }), json({ state: "succeeded", video_b64: Buffer.from("mp4").toString("base64"), usd_total: 0.41 })]);
    const a = new ModalWanCamAdapter({ url, proxyKey: "k", proxySecret: "s", fetchFn: f.fn, breaker: b });
    expect(a.id).toBe("modal:wancam");
    expect(await a.submit(input("push_in"))).toEqual({ providerJobId: "fc-1" });
    expect(f.seen[0]).toEqual({ what: "POST /submit", body: { image_b64: Buffer.from("kf").toString("base64"), prompt: "Camera: The camera pushes in. A man reads.", seconds: 3, width: 848, height: 480, seed: 7, move: "push_in" } });
    expect(await a.getStatus("fc-1")).toEqual({ state: "running" });
    const s = await a.getStatus("fc-1");
    expect(s).toMatchObject({ state: "succeeded", costUsd: 0.41 });
    expect((await readFile(fileURLToPath(s.outputUrl!))).toString()).toBe("mp4");
    expect(f.seen.map((x) => x.what)).toEqual(["POST /submit", "GET /result/fc-1", "GET /result/fc-1"]);
  });

  it("720p sends the film size; seconds capped at 5", () => {
    const a = new ModalWanCamAdapter({ url, proxyKey: "k", proxySecret: "s", size: "720p", fetchFn: fake([]).fn, breaker: breaker().b });
    expect(a.describeRequest(input("pan_left", { durationSec: 8 }))).toMatchObject({ width: 1280, height: 720, seconds: 5, move: "pan_left" });
  });

  it("a shot without a supported move is refused before any request", async () => {
    const f = fake([]);
    const a = new ModalWanCamAdapter({ url, proxyKey: "k", proxySecret: "s", fetchFn: f.fn, breaker: breaker().b });
    await expect(a.submit(input())).rejects.toBeInstanceOf(PermanentError);
    await expect(a.submit(input("static"))).rejects.toThrow(/no pose file for move "static"/);
    await expect(a.submit(input("push_in", { refImages: [] }))).rejects.toThrow(/needs the keyframe/);
    expect(f.seen).toEqual([]);
  });

  it("two failed calls stop the app (its own breaker); then calls fail fast", async () => {
    const { b, stops } = breaker();
    const f = fake([json({ state: "failed", error: "CUDA out of memory" }), json({ state: "failed", error: "CUDA out of memory" })]);
    const a = new ModalWanCamAdapter({ url, proxyKey: "k", proxySecret: "s", fetchFn: f.fn, breaker: b });
    await expect(a.getStatus("a")).resolves.toMatchObject({ state: "failed", error: "CUDA out of memory" });
    await expect(a.getStatus("b")).resolves.toMatchObject({ state: "failed" });
    expect(stops).toEqual(["frameloop-wancam"]);
    await expect(a.submit(input("push_in"))).rejects.toBeInstanceOf(ModalAppStoppedError);
  });

  it("cancel posts /cancel and never throws", async () => {
    const ok = fake([json({ cancelled: true })]);
    expect(await new ModalWanCamAdapter({ url, proxyKey: "k", proxySecret: "s", fetchFn: ok.fn, breaker: breaker().b }).cancel("fc-9")).toBe(true);
    expect(ok.seen[0]!.what).toBe("POST /cancel/fc-9");
    const gone = fake([json({ detail: "Not Found" }, 404)]);
    expect(await new ModalWanCamAdapter({ url, proxyKey: "k", proxySecret: "s", fetchFn: gone.fn, breaker: breaker().b }).cancel("x")).toBe(false);
  });

  it("estimate: 480p ~57 gen s per clip s at the H100 container rate (NOT MEASURED); 720p more", () => {
    const a = new ModalWanCamAdapter({ url, proxyKey: "k", proxySecret: "s", fetchFn: fake([]).fn, breaker: breaker().b });
    expect(a.estimateUsd(input("push_in"))).toBeCloseTo(3 * 57 * 0.00123, 3);
    const hd = new ModalWanCamAdapter({ url, proxyKey: "k", proxySecret: "s", size: "720p", fetchFn: fake([]).fn, breaker: breaker().b });
    expect(hd.estimateUsd(input("push_in"))).toBeGreaterThan(a.estimateUsd(input("push_in")));
  });

  it("sizes keep the film's aspect at ~480p, multiples of 16", () => {
    expect(wanCamSize(1280, 720)).toEqual({ width: 848, height: 480 });
    expect(wanCamSize(720, 1280)).toEqual({ width: 464, height: 848 });
    for (const [w, h] of [[1280, 720], [720, 1280], [960, 720], [960, 960]] as const) {
      const s = wanCamSize(w, h);
      expect(s.width % 16 + s.height % 16).toBe(0);
      expect(s.width * s.height).toBeLessThan(420_000);
    }
    expect(WANCAM_MOVES).not.toContain("static");
  });
});
