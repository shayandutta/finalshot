import { afterAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { Redis } from "ioredis";
import { createNeuronBudget, estimateNeurons, nextUtcReset } from "./neurons";

const redis = new Redis(process.env.REDIS_URL ?? "redis://localhost:6379");
const prefix = `frameloop:test:neurons:${randomUUID()}`;
afterAll(async () => {
  const keys = await redis.keys(`${prefix}:*`);
  if (keys.length) await redis.del(...keys);
  await redis.quit();
});

describe("neuron estimate", () => {
  it("832x480 = 2 output tiles; each ref = 1 input tile", () => {
    expect(estimateNeurons(832, 480, 0)).toBe(52.1);
    expect(estimateNeurons(832, 480, 3)).toBe(68.21);
  });

  it("next reset is 00:05 UTC tomorrow", () => {
    expect(nextUtcReset(new Date("2026-11-19T22:00:00Z")).toISOString()).toBe("2026-11-20T00:05:00.000Z");
  });
});

describe("daily neuron budget (Redis)", () => {
  it("parallel reservations never go over the cap", async () => {
    const budget = createNeuronBudget(redis, 100, prefix);
    const results = await Promise.all(Array.from({ length: 6 }, () => budget.reserve(30)));
    expect(results.filter(Boolean)).toHaveLength(3);
    expect(await budget.usedToday()).toBe(90);
    expect(await budget.reserve(10)).toBe(true); // exactly 100 is allowed
    expect(await budget.reserve(0.01)).toBe(false);
  });
});
