import { HttpException, HttpStatus } from "@nestjs/common";
import type { Redis } from "ioredis";

const WINDOW_SEC = 15 * 60;
const MAX_PER_IP = 20;
const MAX_PER_EMAIL = 5;

/**
 * Login rate limit in Redis, per IP and per email (SPEC_ADDENDUM_2 §3.1).
 * Counts every attempt; a successful login clears the email counter.
 */
export async function checkLoginRate(redis: Redis, ip: string, email: string): Promise<void> {
  const keys = [`frameloop:login:ip:${ip}`, `frameloop:login:email:${email.toLowerCase()}`];
  const counts = await Promise.all(keys.map(async (k) => {
    const n = await redis.incr(k);
    if (n === 1) await redis.expire(k, WINDOW_SEC);
    return n;
  }));
  if (counts[0]! > MAX_PER_IP || counts[1]! > MAX_PER_EMAIL) {
    throw new HttpException("too many sign-in attempts, try again in 15 minutes", HttpStatus.TOO_MANY_REQUESTS);
  }
}

export const clearLoginRate = (redis: Redis, email: string) => redis.del(`frameloop:login:email:${email.toLowerCase()}`);
