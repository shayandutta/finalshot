import { z } from "zod";
import { PermanentError, ProviderQuotaError, TransientError } from "../types";

/**
 * fal.ai queue API over plain fetch (no SDK): submit -> status -> result.
 * The app id (first two path segments, e.g. "bytedance/seedance-2.0") hosts the
 * request URLs for every sub-endpoint of that app.
 */
const QUEUE = "https://queue.fal.run";
const Submitted = z.object({ request_id: z.string() });
const Status = z.object({ status: z.enum(["IN_QUEUE", "IN_PROGRESS", "COMPLETED"]), error: z.string().nullish() }).passthrough();

export interface FalAuth { key: string; fetchFn?: typeof fetch; webhookUrl?: string }

const appId = (model: string) => model.split("/").slice(0, 2).join("/");

async function call(auth: FalAuth, url: string, init: RequestInit = {}): Promise<unknown> {
  if (!auth.key) throw new PermanentError("FAL_KEY is not set");
  let res: Response;
  try {
    res = await (auth.fetchFn ?? fetch)(url, { ...init, headers: { Authorization: `Key ${auth.key}`, "Content-Type": "application/json", ...init.headers }, signal: AbortSignal.timeout(60_000) });
  } catch (err) {
    throw new TransientError(`fal request failed: ${(err as Error).message}`);
  }
  const body = await res.json().catch(() => null);
  const detail = (body as { detail?: unknown } | null)?.detail;
  const message = typeof detail === "string" ? detail : detail ? JSON.stringify(detail).slice(0, 300) : `HTTP ${res.status}`;
  if (res.status === 429) throw new ProviderQuotaError(`fal rate limit: ${message}`);
  if (res.status >= 500) throw new TransientError(`fal ${res.status}: ${message}`);
  if (!res.ok) throw new PermanentError(`fal rejected the request (${res.status}): ${message}`);
  return body;
}

/** Submit; returns a provider job id "<request_id>@<model>" (all we need to poll later, even after a restart). */
export async function falSubmit(auth: FalAuth, model: string, input: Record<string, unknown>): Promise<string> {
  const hook = auth.webhookUrl ? `?fal_webhook=${encodeURIComponent(auth.webhookUrl)}` : "";
  const { request_id } = Submitted.parse(await call(auth, `${QUEUE}/${model}${hook}`, { method: "POST", body: JSON.stringify(input) }));
  return `${request_id}@${model}`;
}

export function parseFalJobId(id: string): { requestId: string; model: string } {
  const at = id.indexOf("@");
  if (at < 0) throw new PermanentError(`not a fal job id: ${id}`);
  return { requestId: id.slice(0, at), model: id.slice(at + 1) };
}

export async function falStatus(auth: FalAuth, jobId: string) {
  const { requestId, model } = parseFalJobId(jobId);
  return Status.parse(await call(auth, `${QUEUE}/${appId(model)}/requests/${requestId}/status`));
}

export async function falResult(auth: FalAuth, jobId: string): Promise<unknown> {
  const { requestId, model } = parseFalJobId(jobId);
  return call(auth, `${QUEUE}/${appId(model)}/requests/${requestId}`);
}
