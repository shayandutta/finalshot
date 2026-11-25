import { PermanentError, TransientError } from "../types";
import type { FalAuth } from "./queue";

/**
 * Upload bytes to fal's CDN and get a public URL a fal model can fetch (zips for face training, audio for lip-sync,
 * clips for lip-sync / references). Same flow as fal's JS client (fal-js libs/client/src/storage.ts, read 2026-11-26):
 * POST https://rest.fal.ai/storage/upload/initiate?storage_type=fal-cdn-v3 {content_type, file_name} -> {upload_url,
 * file_url}; PUT the bytes to upload_url (no auth header); file_url is the public link. Over 90 MB: the multipart flow
 * (10 MB parts, PUT <upload_url path>/<n>, then POST .../complete {parts:[{partNumber, etag}]}).
 * Never logs the key or the signed upload URL.
 */
const REST = "https://rest.fal.ai";
export const FAL_MULTIPART_THRESHOLD = 90 * 1024 * 1024;
const PART = 10 * 1024 * 1024;

async function json(auth: FalAuth, url: string, body: unknown): Promise<Record<string, unknown>> {
  if (!auth.key) throw new PermanentError("FAL_KEY is not set");
  let res: Response;
  try {
    res = await (auth.fetchFn ?? fetch)(url, { method: "POST", headers: { Authorization: `Key ${auth.key}`, Accept: "application/json", "Content-Type": "application/json" }, body: JSON.stringify(body), signal: AbortSignal.timeout(60_000) });
  } catch (err) {
    throw new TransientError(`fal upload request failed: ${(err as Error).message}`);
  }
  const out = (await res.json().catch(() => null)) as Record<string, unknown> | null;
  if (res.status >= 500 || res.status === 429) throw new TransientError(`fal upload ${res.status}`);
  if (!res.ok || !out) throw new PermanentError(`fal upload rejected (${res.status})`);
  return out;
}

async function put(auth: FalAuth, url: string, bytes: Uint8Array, contentType: string): Promise<Response> {
  let res: Response;
  try {
    res = await (auth.fetchFn ?? fetch)(url, { method: "PUT", body: bytes as unknown as BodyInit, headers: { "Content-Type": contentType }, signal: AbortSignal.timeout(300_000) });
  } catch (err) {
    throw new TransientError(`fal upload PUT failed: ${(err as Error).message}`);
  }
  if (!res.ok) throw (res.status >= 500 ? new TransientError(`fal upload PUT ${res.status}`) : new PermanentError(`fal upload PUT rejected (${res.status})`));
  return res;
}

/** Uploads `bytes` and returns the public file URL. */
export async function falUpload(auth: FalAuth, bytes: Buffer, contentType: string, fileName: string): Promise<string> {
  const body = { content_type: contentType, file_name: fileName };
  if (bytes.length <= FAL_MULTIPART_THRESHOLD) {
    const r = await json(auth, `${REST}/storage/upload/initiate?storage_type=fal-cdn-v3`, body);
    if (typeof r.upload_url !== "string" || typeof r.file_url !== "string") throw new PermanentError("fal upload: no upload_url / file_url");
    await put(auth, r.upload_url, bytes, contentType);
    return r.file_url;
  }
  const r = await json(auth, `${REST}/storage/upload/initiate-multipart?storage_type=fal-cdn-v3`, body);
  if (typeof r.upload_url !== "string" || typeof r.file_url !== "string") throw new PermanentError("fal multipart upload: no upload_url / file_url");
  const u = new URL(r.upload_url);
  const parts: { partNumber: number; etag: string }[] = [];
  for (let i = 0, n = 1; i < bytes.length; i += PART, n++) {
    let last: unknown;
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const res = await put(auth, `${u.origin}${u.pathname}/${n}${u.search}`, bytes.subarray(i, i + PART), contentType);
        const etag = ((await res.clone().json().catch(() => null)) as { etag?: string } | null)?.etag ?? res.headers.get("etag");
        if (!etag) throw new PermanentError(`fal multipart part ${n}: no etag`);
        parts.push({ partNumber: n, etag });
        last = undefined;
        break;
      } catch (err) {
        last = err;
      }
    }
    if (last) throw last;
  }
  let res: Response;
  try {
    res = await (auth.fetchFn ?? fetch)(`${u.origin}${u.pathname}/complete${u.search}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ parts }), signal: AbortSignal.timeout(60_000) });
  } catch (err) {
    throw new TransientError(`fal multipart complete failed: ${(err as Error).message}`);
  }
  if (!res.ok) throw new PermanentError(`fal multipart complete rejected (${res.status})`);
  return r.file_url;
}

/** Downloads a fal output file (a LoRA, a clip). */
export async function falDownload(url: string, fetchFn: typeof fetch = fetch): Promise<Buffer> {
  const res = await fetchFn(url, { signal: AbortSignal.timeout(300_000) }).catch((err: Error) => { throw new TransientError(`fal download failed: ${err.message}`); });
  if (!res.ok) throw new TransientError(`fal download ${res.status}`);
  return Buffer.from(await res.arrayBuffer());
}
