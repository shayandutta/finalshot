import type { RedisLike } from "../cloudflare/neurons";

export interface RedisLockLike extends RedisLike {
  set(key: string, value: string, px: "PX", ms: number, nx: "NX"): Promise<unknown>;
  incrbyfloat(key: string, by: number): Promise<unknown>;
  expire(key: string, seconds: number): Promise<unknown>;
}

/** ISO week, e.g. 2026-W47 (Kaggle's GPU quota is weekly). */
export function isoWeek(d = new Date()): string {
  const t = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
  const day = t.getUTCDay() || 7;
  t.setUTCDate(t.getUTCDate() + 4 - day);
  const week = Math.ceil(((t.getTime() - Date.UTC(t.getUTCFullYear(), 0, 1)) / 86_400_000 + 1) / 7);
  return `${t.getUTCFullYear()}-W${String(week).padStart(2, "0")}`;
}

const RELEASE = `if redis.call('GET', KEYS[1]) == ARGV[1] then return redis.call('DEL', KEYS[1]) end return 0`;

/**
 * GPU minutes per week + the "one Kaggle run at a time" lock (SPEC_ADDENDUM A5).
 * The lock has a long expiry (13h, > Kaggle's 12h limit) so a crashed worker
 * cannot block runs forever, and is released only by its owner.
 */
export function createKaggleBudget(redis: RedisLockLike, weeklyMinutes: number, prefix = "frameloop:kaggle") {
  const minutesKey = () => `${prefix}:gpu-minutes:${isoWeek()}`;
  const lockKey = `${prefix}:run-lock`;
  return {
    weeklyMinutes,
    async usedThisWeek(): Promise<number> {
      return Number((await redis.get(minutesKey())) ?? 0);
    },
    async addMinutes(minutes: number): Promise<void> {
      await redis.incrbyfloat(minutesKey(), minutes);
      await redis.expire(minutesKey(), 15 * 86_400);
    },
    async acquire(owner: string): Promise<boolean> {
      return (await redis.set(lockKey, owner, "PX", 13 * 3_600_000, "NX")) === "OK";
    },
    async release(owner: string): Promise<void> {
      await redis.eval(RELEASE, 1, lockKey, owner);
    },
    async holder(): Promise<string | null> {
      return redis.get(lockKey);
    },
  };
}
export type KaggleBudget = ReturnType<typeof createKaggleBudget>;
