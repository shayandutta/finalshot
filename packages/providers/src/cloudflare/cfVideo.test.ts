import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import type { GenInput } from "../types";
import { CloudflareVideoAdapter } from "./cfVideo";

const input = (durationSec: number): GenInput => ({ nodeType: "shot_video", prompt: "he turns", seed: 7, width: 832, height: 480, durationSec, refImages: [Buffer.from("png")], params: {} });
const wait = async (a: CloudflareVideoAdapter, id: string) => { for (let i = 0; i < 50; i++) { const s = await a.getStatus(id); if (s.state !== "running") return s; await new Promise((r) => setTimeout(r, 20)); } throw new Error("timeout"); };

describe("Cloudflare AI video (Budget)", () => {
  it("Seedance: unified /ai/run with {model, input}, data-URI image, 480p, duration rounded to the allowed set, cost per second", async () => {
    const calls: { url: string; body?: unknown }[] = [];
    const fetchFn = (async (url: string, init?: RequestInit) => {
      calls.push({ url, body: init?.body ? JSON.parse(String(init.body)) : undefined });
      if (url.endsWith("/ai/run")) return new Response(JSON.stringify({ state: "Completed", result: { video: "https://cdn.example/v.mp4" } }), { status: 200 });
      return new Response(Buffer.from("mp4-bytes"));
    }) as typeof fetch;
    const a = new CloudflareVideoAdapter({ accountId: "acct", apiToken: "tok", model: "bytedance/seedance-2.0", fetchFn });
    expect(a.estimateUsd(input(3))).toBe(0.28); // 3s -> 4s minimum x $0.07
    const { providerJobId } = await a.submit(input(3));
    const s = await wait(a, providerJobId);
    expect(s.state).toBe("succeeded");
    expect(await readFile(fileURLToPath(s.outputUrl!), "utf8")).toBe("mp4-bytes");
    expect(s.costUsd).toBe(0.28);
    const body = calls[0]!.body as { model: string; input: Record<string, unknown> };
    expect(calls[0]!.url).toBe("https://api.cloudflare.com/client/v4/accounts/acct/ai/run");
    expect(body.model).toBe("bytedance/seedance-2.0");
    expect(body.input).toMatchObject({ duration: 4, resolution: "480p", generate_audio: true, seed: 7 });
    expect(String(body.input.image)).toMatch(/^data:image\/png;base64,/);
    expect(body.input).not.toHaveProperty("model"); // the real API rejects it: "Unsupported field passed: model"
  });

  it("LTX-2.5 needs an HTTPS image link (R2); without it the shot fails with a clear message", async () => {
    const a = new CloudflareVideoAdapter({ accountId: "acct", apiToken: "tok", model: "lightricks/ltx-2-5-fast" });
    await expect(a.submit(input(5))).rejects.toThrow(/needs an HTTPS image link: set the R2_\* lines/);
    expect(a.describeRequest(input(7))).toMatchObject({ duration: 8, resolution: "1280x720" });
  });

  it("a billing error says to enable billing", async () => {
    const fetchFn = (async () => new Response(JSON.stringify({ errors: [{ message: "This model requires a paid plan" }] }), { status: 403 })) as unknown as typeof fetch;
    const a = new CloudflareVideoAdapter({ accountId: "acct", apiToken: "tok", model: "bytedance/seedance-2.0", fetchFn });
    const s = await wait(a, (await a.submit(input(5))).providerJobId);
    expect(s.state).toBe("failed");
    expect(s.error).toMatch(/enable billing/);
  });
});
