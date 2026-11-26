import { describe, expect, it } from "vitest";
import { ShotListSchema, type ShotList } from "@frameloop/shared";
import { klingElementsEstimate } from "./estimate";

/** gap #14: the estimate counts the Kling shots that carry identity elements (priced at fal's stated $0 per element). */
const looks = { face: "f", hair: "h", build: "b", outfit: "o", footwear: "w" };
const plan = (): ShotList => ShotListSchema.parse({
  title: "Run",
  characters: [{ id: "c1", name: "Mira", description: "A woman.", appearance: looks }, { id: "c2", name: "Joe", description: "A man.", appearance: looks }],
  subjects: [],
  locations: [{ id: "l1", name: "Lisbon street", description: "A Lisbon tram street." }],
  beats: [{ id: "b1", kind: "hook", text: "x", importance: 1 }, { id: "b2", kind: "payoff", text: "y", importance: 3 }],
  references: [{ assetId: "m0", assetKey: "uploads/m0.png", role: "character", targetId: "c1" }, { assetId: "j0", assetKey: "uploads/j0.png", role: "character", targetId: "c2" }],
  shots: [
    { id: "sh1", order: 1, beatId: "b1", characterIds: ["c1", "c2"], locationId: "l1", camera: "wide", firstFrame: "Mira walks.", action: "She walks.", durationSec: 5 },
    { id: "sh2", order: 2, beatId: "b2", characterIds: ["c2"], locationId: "l1", camera: "medium", firstFrame: "Joe waits.", action: "He waits.", durationSec: 5 },
  ],
});

/** Mira: an actor with 3 consented photos; Joe: an actor whose only extra photo has no consent. */
function db() {
  const items = [{ userId: "u1", kind: "actor", assetId: "m0", photos: [{ assetId: "m1", angle: "profile_left", expression: "neutral" }, { assetId: "m2", angle: "front", expression: "neutral" }] }, { userId: "u1", kind: "actor", assetId: "j0", photos: [{ assetId: "j1", angle: "profile_left", expression: "neutral" }] }];
  const consented = new Set(["m0", "m1", "m2", "j0"]);
  return {
    libraryItem: { findFirst: async ({ where }: { where: { assetId: string } }) => items.find((i) => i.assetId === where.assetId) ?? null },
    userAsset: { findMany: async ({ where }: { where: { id: { in: string[] } } }) => where.id.in.filter((id) => consented.has(id)).map((id) => ({ id })) },
  } as never;
}

const KLING = "fal:fal-ai/kling-video/v3/pro/image-to-video";

describe("Kling Elements in the estimate (gap #14)", () => {
  it("counts the Kling shots with a consented Library actor; $0 per element (fal states no charge)", async () => {
    const r = await klingElementsEstimate(db(), plan(), KLING, { FAL_KEY: "k" });
    expect(r).toEqual({ shots: 1, elements: 1, usd: 0 }); // sh1: Mira only (Joe has 1 consented photo); sh2: Joe only -> none
  });
  it("off without FAL_KEY, with KLING_ELEMENTS=0, on Seedance or v2.6", async () => {
    expect((await klingElementsEstimate(db(), plan(), KLING, {})).elements).toBe(0);
    expect((await klingElementsEstimate(db(), plan(), KLING, { FAL_KEY: "k", KLING_ELEMENTS: "0" })).elements).toBe(0);
    expect((await klingElementsEstimate(db(), plan(), "fal:bytedance/seedance-2.0/image-to-video", { FAL_KEY: "k" })).elements).toBe(0);
    expect((await klingElementsEstimate(db(), plan(), "fal:fal-ai/kling-video/v2.6/pro/image-to-video", { FAL_KEY: "k" })).elements).toBe(0);
  });
  it("fal:mix: only the value (Kling) shots count", async () => {
    const p = plan();
    expect((await klingElementsEstimate(db(), p, "fal:mix", { FAL_KEY: "k" })).shots).toBe(1);
  });
  it("a db error never breaks the estimate", async () => {
    const broken = { libraryItem: { findFirst: async () => { throw new Error("down"); } }, userAsset: { findMany: async () => [] } } as never;
    expect(await klingElementsEstimate(broken, plan(), KLING, { FAL_KEY: "k" })).toEqual({ shots: 0, elements: 0, usd: 0 });
  });
});
