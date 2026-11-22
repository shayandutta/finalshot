import { describe, expect, it } from "vitest";
import { ProviderQuotaError, TransientError, type GenInput } from "../types";
import { ModalAppStoppedError, ModalBreaker, cliStopApp, modalAppNameFromUrl } from "./breaker";
import { ModalFinishAdapter } from "./modalFinish";
import { ModalImageAdapter } from "./modalImage";
import { ModalVideoAdapter } from "./modalVideo";

const quiet = () => {};
function fakeBreaker(app = "frameloop-video") {
  const stops: string[] = [];
  const b = new ModalBreaker(app, async (a) => { stops.push(a); }, 2, quiet);
  return { b, stops };
}

/** A fetch that answers from a queue of (status, body) or throws network errors. */
function fetchSeq(...steps: Array<[number, unknown] | Error>) {
  let n = 0;
  const fn = (async () => {
    const s = steps[Math.min(n++, steps.length - 1)]!;
    if (s instanceof Error) throw s;
    return new Response(JSON.stringify(s[1]), { status: s[0] });
  }) as unknown as typeof fetch;
  return { fn, calls: () => n };
}
const netErr = (code: string) => Object.assign(new TypeError("fetch failed"), { cause: { code } });
const base = { url: "https://ws--frameloop-video-api.modal.run", proxyKey: "k", proxySecret: "s", retryDelaysMs: [1, 1] };
const input: GenInput = { nodeType: "shot_video", prompt: "p", seed: 1, width: 1280, height: 720, durationSec: 5, refImages: [Buffer.from("kf")], params: {} };

describe("Modal breaker: 2 provider-side failures in a row stop the app", () => {
  it("two failed jobs in a row stop the app once, then every call fails fast without a request", async () => {
    const { b, stops } = fakeBreaker();
    const f = fetchSeq([200, { state: "failed", error: "CUDA error" }]);
    const a = new ModalVideoAdapter({ ...base, model: "wan22", fetchFn: f.fn, breaker: b });
    await expect(a.getStatus("fc-1")).resolves.toMatchObject({ state: "failed" });
    expect(stops).toEqual([]);
    await expect(a.getStatus("fc-2")).resolves.toMatchObject({ state: "failed" });
    expect(stops).toEqual(["frameloop-video"]);
    const before = f.calls();
    await expect(a.submit(input)).rejects.toBeInstanceOf(ModalAppStoppedError);
    await expect(a.getStatus("fc-3")).rejects.toThrow(/stopped by the worker's budget guard.*2 failed calls in a row/);
    expect(f.calls()).toBe(before); // no request reached Modal
    // a third failure after the trip does not stop again
    await b.failure("x");
    expect(stops).toEqual(["frameloop-video"]);
  });

  it("5xx from the endpoint counts; a success in between resets the run", async () => {
    const { b, stops } = fakeBreaker();
    const ok = { state: "succeeded", video_b64: Buffer.from("mp4").toString("base64"), usd_total: 0.1 };
    const f = fetchSeq([500, { detail: "boom" }], [200, ok], [503, "x"], [200, ok]);
    const a = new ModalVideoAdapter({ ...base, model: "wan22", fetchFn: f.fn, breaker: b });
    await expect(a.getStatus("1")).rejects.toBeInstanceOf(TransientError);
    expect(b.consecutiveFailures).toBe(1);
    await expect(a.getStatus("2")).resolves.toMatchObject({ state: "succeeded" });
    expect(b.consecutiveFailures).toBe(0);
    await expect(a.getStatus("3")).rejects.toBeInstanceOf(TransientError);
    await expect(a.getStatus("4")).resolves.toMatchObject({ state: "succeeded" });
    expect(stops).toEqual([]);
    expect(b.isTripped).toBe(false);
  });

  it("our own network errors (fetch failed / DNS / connect timeout) never count", async () => {
    const { b, stops } = fakeBreaker();
    const f = fetchSeq(netErr("ENOTFOUND"), netErr("UND_ERR_CONNECT_TIMEOUT"), netErr("EAI_AGAIN"));
    const a = new ModalVideoAdapter({ ...base, model: "wan22", fetchFn: f.fn, breaker: b });
    for (let i = 0; i < 3; i++) await expect(a.getStatus(String(i))).rejects.toThrow(/Modal request failed/);
    await expect(a.submit(input)).rejects.toThrow(/Modal request failed/);
    expect(b.consecutiveFailures).toBe(0);
    expect(stops).toEqual([]);
  });

  it("out of credit (402) is a quota error, not a failed call", async () => {
    const { b, stops } = fakeBreaker();
    const f = fetchSeq([402, "insufficient credit"], [200, { state: "failed", error: "spend limit reached" }]);
    const a = new ModalVideoAdapter({ ...base, model: "wan22", fetchFn: f.fn, breaker: b });
    await expect(a.getStatus("1")).rejects.toBeInstanceOf(ProviderQuotaError);
    await expect(a.getStatus("2")).rejects.toBeInstanceOf(ProviderQuotaError);
    expect(b.consecutiveFailures).toBe(0);
    expect(stops).toEqual([]);
  });

  it("video and image share one count per app; reset re-enables calls", async () => {
    const { b, stops } = fakeBreaker();
    const f = fetchSeq([200, { state: "failed", error: "model not loaded" }]);
    const v = new ModalVideoAdapter({ ...base, model: "wan22", fetchFn: f.fn, breaker: b });
    const img = new ModalImageAdapter({ ...base, fetchFn: f.fn, breaker: b });
    await v.getStatus("1");
    await img.getStatus("2");
    expect(stops).toEqual(["frameloop-video"]);
    await expect(img.submit({ ...input, nodeType: "shot_keyframe", refImages: [] })).rejects.toBeInstanceOf(ModalAppStoppedError);
    b.reset();
    expect(b.isTripped).toBe(false);
  });

  it("the finisher counts failed finishes for its own app", async () => {
    const { b, stops } = fakeBreaker("frameloop-finish");
    const fetchFn = (async (url: string) => new Response(JSON.stringify(url.endsWith("/submit") ? { call_id: "fc" } : { state: "failed", error: "OOM" }))) as unknown as typeof fetch;
    const fin = new ModalFinishAdapter({ url: "https://ws--frameloop-finish-api.modal.run", proxyKey: "k", proxySecret: "s", pollMs: 1, fetchFn, breaker: b });
    await expect(fin.finish(Buffer.from("x"), [])).rejects.toThrow(/finish failed: OOM/);
    await expect(fin.finish(Buffer.from("x"), [])).rejects.toThrow(/finish failed: OOM/);
    expect(stops).toEqual(["frameloop-finish"]);
    await expect(fin.finish(Buffer.from("x"), [])).rejects.toBeInstanceOf(ModalAppStoppedError);
  });

  it("a failing stop command still trips the breaker (calls stay refused)", async () => {
    const b = new ModalBreaker("frameloop-video", async () => { throw new Error("cli missing"); }, 2, quiet);
    await b.failure("a");
    await b.failure("b");
    expect(() => b.check()).toThrow(ModalAppStoppedError);
  });

  it("the CLI stop runs `<MODAL_CLI> app stop -y <app>` but never from unit tests", async () => {
    await expect(cliStopApp("/nonexistent/modal")("frameloop-video")).rejects.toThrow(/unit tests/);
  });

  it("app name from the endpoint URL", () => {
    expect(modalAppNameFromUrl("https://ws--frameloop-video-api.modal.run")).toBe("frameloop-video");
    expect(modalAppNameFromUrl("https://ws--frameloop-finish-api.modal.run/")).toBe("frameloop-finish");
    expect(modalAppNameFromUrl("https://x.modal.run")).toBeNull();
  });
});
