/** One raw model call. Transports (Gemini, fixture) only do this. */
export interface LlmRequest {
  purpose: string; // "shotlist", "continuity", "fixplan": also the fixture folder
  system: string; // stable system prompt, sent first (cache friendly)
  prompt: string;
  images?: { mimeType: string; data: Buffer }[];
  jsonSchema?: unknown; // JSON Schema the reply must follow
  attempt: number; // 0 = first try, 1..2 = repairs
  model?: string; // pin the model (no fallback): golden runs judge with one fixed model
  /** a fallback transport is waiting: on quota or 503, fail at once instead of backing off for minutes */
  quickFail?: boolean;
  /** planning only (Part E, Shayan 2026-11-22): "idea" plans are never made on flash-lite; "script" plans may fall back to it */
  planMode?: "idea" | "script";
}

export interface LlmResponse {
  text: string;
  inputTokens: number;
  outputTokens: number;
  model: string;
  /** a paid transport reports its own $ (Claude: from the API's usage); free ones leave it out */
  costUsd?: number;
}

export interface LlmTransport {
  readonly name: string;
  complete(req: LlmRequest): Promise<LlmResponse>;
}

/** The free tier said "too many requests" even after backing off. retryAfterMs = what the provider asked for, if it said. */
export class QuotaExceededError extends Error {
  constructor(message = "Free daily limit reached, resumes after reset", readonly retryAfterMs?: number) {
    super(message);
    this.name = "QuotaExceededError";
  }
}

/** One failed model call (every retry and the final failure), for logs. Never contains the API key. */
export interface LlmErrorEvent {
  purpose: string;
  projectId?: string;
  model?: string;
  attempt: number;
  status?: number; // HTTP status when known
  message: string; // the provider's full error text
  retryInMs?: number; // set when we will retry
  final: boolean; // true = the call gave up and the error goes to the caller
}

/** A spend cap was hit: the project's MAX_LLM_SPEND_USD, or (scope given) another cap such as Claude's daily cap. */
export class BudgetExceededError extends Error {
  constructor(spentUsd: number, maxUsd: number, scope = "LLM budget reached for this project") {
    super(`${scope}: $${spentUsd.toFixed(4)} of $${maxUsd} spent`);
    this.name = "BudgetExceededError";
  }
}

/**
 * Harness 1129 (VIDEO_JUDGE): the transport cannot take this input (Claude takes images only, not video). Thrown
 * BEFORE any call is made (no spend); the judge chain passes it straight to the caller, which falls back to frames.
 */
export class UnsupportedInputError extends Error {
  constructor(readonly model: string, readonly mimeType: string) {
    super(`${model} cannot take ${mimeType} input`);
    this.name = "UnsupportedInputError";
  }
}

/** The model kept returning invalid output after all repairs. */
export class LlmOutputError extends Error {
  constructor(
    message: string,
    readonly errors: string[],
  ) {
    super(message);
    this.name = "LlmOutputError";
  }
}
