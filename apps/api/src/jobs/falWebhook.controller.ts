import { createHash, createPublicKey, verify, type KeyObject } from "node:crypto";
import { Controller, ForbiddenException, Headers, HttpCode, NotFoundException, Post, Req, type RawBodyRequest } from "@nestjs/common";
import type { Request } from "express";
import { Redis } from "ioredis";
import { Public } from "../common/public.decorator";
import { env } from "../env";
import { logger } from "../logger";

const JWKS_URL = "https://rest.alpha.fal.ai/.well-known/jwks.json";
export const FAL_WEBHOOK_CHANNEL = "fal:webhook";
let keys: { at: number; list: KeyObject[] } | null = null;

async function falKeys(): Promise<KeyObject[]> {
  if (keys && Date.now() - keys.at < 24 * 3600_000) return keys.list;
  const res = await fetch(JWKS_URL);
  if (!res.ok) throw new Error(`fal JWKS ${res.status}`);
  const body = (await res.json()) as { keys: { kty: string; crv: string; x: string }[] };
  keys = { at: Date.now(), list: body.keys.map((k) => createPublicKey({ key: { kty: k.kty, crv: k.crv, x: k.x }, format: "jwk" })) };
  return keys.list;
}

/** fal signs "request_id \n user_id \n timestamp \n sha256(body)" with ed25519; we accept a 5-minute clock skew. */
export function verifyFalSignature(h: { requestId: string; userId: string; timestamp: string; signature: string }, body: Buffer, list: KeyObject[], now = Date.now()): boolean {
  const ts = Number(h.timestamp);
  if (!Number.isFinite(ts) || Math.abs(now / 1000 - ts) > 300) return false;
  const msg = Buffer.from([h.requestId, h.userId, h.timestamp, createHash("sha256").update(body).digest("hex")].join("\n"));
  let sig: Buffer;
  try {
    sig = Buffer.from(h.signature, "hex");
  } catch {
    return false;
  }
  return list.some((k) => verify(null, msg, k, sig));
}

/**
 * POST /webhooks/fal. OFF unless FAL_WEBHOOK_URL is set (laptops have no public URL;
 * the worker polls 5s -> 10s -> 15s anyway). A verified, first-seen delivery wakes the
 * worker's poll for that request; it never writes results itself, so polling stays the
 * single source of truth.
 */
@Controller("webhooks")
export class FalWebhookController {
  private redis: Redis | null = null;

  @Public()
  @Post("fal")
  @HttpCode(200)
  async fal(
    @Req() req: RawBodyRequest<Request>,
    @Headers("x-fal-webhook-request-id") requestId = "",
    @Headers("x-fal-webhook-user-id") userId = "",
    @Headers("x-fal-webhook-timestamp") timestamp = "",
    @Headers("x-fal-webhook-signature") signature = "",
  ) {
    if (!env.FAL_WEBHOOK_URL) throw new NotFoundException();
    if (!req.rawBody || !verifyFalSignature({ requestId, userId, timestamp, signature }, req.rawBody, await falKeys())) {
      throw new ForbiddenException("bad fal webhook signature");
    }
    this.redis ??= new Redis(env.REDIS_URL);
    // fal retries deliveries: only the first one for a request id counts
    const first = await this.redis.set(`fal:webhook:${requestId}`, "1", "EX", 86_400, "NX");
    if (first) await this.redis.publish(FAL_WEBHOOK_CHANNEL, requestId);
    else logger.info({ requestId }, "duplicate fal webhook ignored");
    return { ok: true };
  }
}
