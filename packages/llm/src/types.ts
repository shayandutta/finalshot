/** One raw model call. Transports (Gemini, fixture) only do this. */
export interface LlmRequest {
  purpose: string; // "shotlist", "continuity", "fixplan": also the fixture folder
  system: string; // stable system prompt, sent first (cache friendly)
  prompt: string;
  images?: { mimeType: string; data: Buffer }[];
  jsonSchema?: unknown; // JSON Schema the reply must follow
  attempt: number; // 0 = first try, 1..2 = repairs
}

export interface LlmResponse {
  text: string;
  inputTokens: number;
  outputTokens: number;
  model: string;
}

export interface LlmTransport {
  readonly name: string;
  complete(req: LlmRequest): Promise<LlmResponse>;
}

/** The free tier said "too many requests" even after backing off. */
export class QuotaExceededError extends Error {
  constructor(message = "Free daily limit reached, resumes after reset") {
    super(message);
    this.name = "QuotaExceededError";
  }
}

/** The project hit MAX_LLM_SPEND_USD. */
export class BudgetExceededError extends Error {
  constructor(spentUsd: number, maxUsd: number) {
    super(`LLM budget reached for this project: $${spentUsd.toFixed(4)} of $${maxUsd} spent`);
    this.name = "BudgetExceededError";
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
