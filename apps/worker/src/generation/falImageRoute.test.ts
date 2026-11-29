import { describe, expect, it } from "vitest";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { falImageAdapterFromEnv, falImageRoute } from "./falImageRoute";

/** Cheap setup: which film's stills go to fal (fakes only; no fal call). */
const job = (type: string, over: { modelId?: string; providerJobId?: string | null } = {}) => ({ node: { type, modelId: over.modelId ?? "modal:flux2-klein-4b" }, providerJobId: over.providerJobId ?? null });
const budget = { capUsd: 10, spentUsd: () => 0 };

describe("fal image route (worker)", () => {
  it("portraits, plates and keyframes of an H3 / mix film go to fal", () => {
    for (const t of ["shot_keyframe", "location_ref", "character_sheet"]) {
      expect(falImageRoute(job(t), "fal:h3", true)).toBe(true);
      expect(falImageRoute(job(t), "fal:mix", true)).toBe(true);
    }
  });

  it("everything else is unchanged", () => {
    expect(falImageRoute(job("shot_keyframe"), "modal:wan22", true)).toBe(false); // other video route
    expect(falImageRoute(job("shot_keyframe"), null, true)).toBe(false); // the default (Wan)
    expect(falImageRoute(job("shot_keyframe"), "fal:h3", false)).toBe(false); // adapter off (no FAL_KEY)
    expect(falImageRoute(job("shot_video"), "fal:h3", true)).toBe(false);
    expect(falImageRoute(job("location_ref", { modelId: "upload:reference" }), "fal:h3", true)).toBe(false); // the user's photo
    expect(falImageRoute(job("shot_keyframe", { providerJobId: "gimg:gemini-3-pro-image:0.1:/tmp/x.png" }), "fal:h3", true)).toBe(false); // already on Gemini
    expect(falImageRoute(job("shot_keyframe", { providerJobId: "fimg:req@fal-ai/kling-image/o1" }), "fal:h3", true)).toBe(true); // a re-entry stays
  });

  it("availability: no FAL_KEY or mock -> no adapter (stills stay on today's engine)", () => {
    expect(falImageAdapterFromEnv({ PROVIDER_MODE: "free" }, budget)).toBeUndefined();
    expect(falImageAdapterFromEnv({ PROVIDER_MODE: "mock", FAL_KEY: "k" }, budget)).toBeUndefined();
    expect(falImageAdapterFromEnv({ PROVIDER_MODE: "free", FAL_KEY: "k", FAL_KEYFRAMES: "0" }, budget)).toBeUndefined();
    expect(falImageAdapterFromEnv({ PROVIDER_MODE: "free", FAL_KEY: "k" }, budget)?.id).toBe("falimg:seedream5-lite");
    expect(falImageAdapterFromEnv({ PROVIDER_MODE: "free", FAL_KEY: "k", FAL_IMAGE_MODEL: "kling-o1" }, budget)?.id).toBe("falimg:kling-o1");
  });

  it("a finished image writes one 'fal' line to the ledger (it feeds the FAL_MAX_USD cap)", async () => {
    const file = join(mkdtempSync(join(tmpdir(), "falimg-")), "ledger.jsonl");
    const fetchFn = (async (url: string) => new Response(JSON.stringify(url.endsWith("/status") ? { status: "COMPLETED" } : { images: [{ url: "https://v3.fal.media/files/o.png" }] }), { status: 200 })) as unknown as typeof fetch;
    const a = falImageAdapterFromEnv({ PROVIDER_MODE: "free", FAL_KEY: "k" }, budget, () => file)!;
    (a as unknown as { auth: { fetchFn: typeof fetch } }).auth.fetchFn = fetchFn;
    await a.getStatus("fimg:req-2@fal-ai/bytedance/seedream/v5/lite/text-to-image");
    const lines = readFileSync(file, "utf8").trim().split("\n").map((l) => JSON.parse(l) as { app: string; jobUsd: number; source: string });
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({ app: "fal", jobUsd: 0.035 });
    expect(lines[0]!.source).toMatch(/llms\.txt/);
  });
});
