/**
 * Cloudflare Workers AI bills "neurons"; the free plan gives 10,000 per day
 * (reset 00:00 UTC). Rates for @cf/black-forest-labs/flux-2-klein-4b from
 * Cloudflare's pricing page: 26.05 per output 512x512 tile, 5.37 per input tile.
 */
export const KLEIN_4B_RATES = { outputTile: 26.05, inputTile: 5.37 };

const tiles = (w: number, h: number) => Math.ceil(w / 512) * Math.ceil(h / 512);

/** Reference images are shrunk to <= 512x512 first, so each is one input tile. */
export function estimateNeurons(width: number, height: number, refCount: number, rates = KLEIN_4B_RATES): number {
  return Math.round((tiles(width, height) * rates.outputTile + refCount * rates.inputTile) * 100) / 100;
}

/**
 * Per model, from Cloudflare's pricing page (2026-11-20):
 * - klein-9b: 1363.64 for the first megapixel, 181.82 per further output MP and per input-image MP
 * - flux-2-dev: per STEP: 37.50 per output 512 tile, 18.75 per input 512 tile (we assume 25 steps)
 */
export const FLUX2_DEV_STEPS = 25;
export function estimateNeuronsFor(model: string, width: number, height: number, refCount: number): number {
  const mp = (width * height) / 1_048_576;
  const refMp = refCount * (512 * 512) / 1_048_576;
  let n: number;
  if (model.endsWith("flux-2-klein-9b")) n = 1363.64 + Math.max(0, mp - 1) * 181.82 + refMp * 181.82;
  else if (model.endsWith("flux-2-dev")) n = FLUX2_DEV_STEPS * (tiles(width, height) * 37.5 + refCount * 18.75);
  else return estimateNeurons(width, height, refCount);
  return Math.round(n * 100) / 100;
}

/** The two ioredis calls we need (keeps ioredis out of this package's runtime deps). */
export interface RedisLike {
  eval(script: string, numKeys: number, ...args: (string | number)[]): Promise<unknown>;
  get(key: string): Promise<string | null>;
}

export interface NeuronBudget {
  /** Reserve neurons for one call. false = it would go over today's budget. */
  reserve(neurons: number): Promise<boolean>;
  usedToday(): Promise<number>;
  readonly dailyBudget: number;
}

// Check and add in ONE atomic step, so parallel jobs cannot both squeeze under the cap.
const RESERVE = `
local used = tonumber(redis.call('GET', KEYS[1]) or '0')
if used + tonumber(ARGV[1]) > tonumber(ARGV[2]) then return 0 end
redis.call('INCRBYFLOAT', KEYS[1], ARGV[1])
redis.call('EXPIRE', KEYS[1], 172800)
return 1`;

export const utcDay = (d = new Date()) => d.toISOString().slice(0, 10);

/** Daily counter in Redis, key per UTC day (SPEC_ADDENDUM A4). */
export function createNeuronBudget(redis: RedisLike, dailyBudget: number, keyPrefix = "frameloop:cf:neurons"): NeuronBudget {
  const key = () => `${keyPrefix}:${utcDay()}`;
  return {
    dailyBudget,
    async reserve(neurons) {
      return (await redis.eval(RESERVE, 1, key(), neurons, dailyBudget)) === 1;
    },
    async usedToday() {
      return Number((await redis.get(key())) ?? 0);
    },
  };
}

/** Next 00:00 UTC (+5 min margin): when a "waiting_quota" job should try again. */
export function nextUtcReset(now = new Date()): Date {
  const next = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1, 0, 5));
  return next;
}
