import { describe, expect, it } from "vitest";
import { modalBreaker } from "./breaker";
import { ModalAudioAdapter } from "./modalAudio";

const json = (o: unknown) => new Response(JSON.stringify(o), { status: 200 });
function fake(steps: Response[]) {
  const seen: { what: string; body?: unknown }[] = [];
  const fn = (async (url: string, init?: RequestInit) => {
    seen.push({ what: `${init?.method ?? "GET"} ${new URL(url).pathname}`, ...(init?.body ? { body: JSON.parse(String(init.body)) } : {}) });
    return steps.shift()!;
  }) as unknown as typeof fetch;
  return { fn, seen };
}
const adapter = (fetchFn: typeof fetch) =>
  new ModalAudioAdapter({ url: "https://ws--frameloop-audio-api.modal.run", proxyKey: "k", proxySecret: "s", fetchFn, pollMs: 0, breaker: modalBreaker("test-audio") } as never);
const done = { state: "succeeded", audio_b64: Buffer.from("flac").toString("base64"), duration: 12.5, bpm: 90.4, beats: [0.2, 0.86, 1.53], downbeats: [0.2], confidence: 4.2, seconds: { total: 9 }, cold: true, usd_total: 0.012 };

describe("ModalAudioAdapter", () => {
  it("submit sends caption, duration, bpm and seed; getStatus maps running / succeeded", async () => {
    const f = fake([json({ call_id: "fc-9" }), json({ state: "running" }), json(done)]);
    const a = adapter(f.fn);
    const id = await a.submit({ caption: "instrumental, warm piano", durationSec: 12.504, bpm: 90 });
    expect(id).toBe("fc-9");
    expect(f.seen[0]).toEqual({ what: "POST /submit", body: { caption: "instrumental, warm piano", duration: 12.5, bpm: 90, seed: 7 } });
    expect(await a.getStatus(id)).toEqual({ state: "running" });
    const s = await a.getStatus(id);
    expect(s).toMatchObject({ state: "succeeded", durationSec: 12.5, bpm: 90.4, beats: [0.2, 0.86, 1.53], downbeats: [0.2], usd: 0.012, cold: true });
    expect(s.state === "succeeded" && s.bytes.toString()).toBe("flac");
  });

  it("compose polls until done; a failed call throws with Modal's error", async () => {
    const ok = fake([json({ call_id: "a" }), json({ state: "running" }), json(done)]);
    expect((await adapter(ok.fn).compose({ caption: "x", durationSec: 10, bpm: 88 })).beats).toHaveLength(3);
    expect(ok.seen.map((s) => s.what)).toEqual(["POST /submit", "GET /result/a", "GET /result/a"]);
    const bad = fake([json({ call_id: "b" }), json({ state: "failed", error: "model not loaded" })]);
    await expect(adapter(bad.fn).compose({ caption: "x", durationSec: 10, bpm: 88 })).rejects.toThrow(/music failed: model not loaded/);
  });
});
