import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { LlmRequest, LlmResponse, LlmTransport } from "./types";

/**
 * LLM_PROVIDER=fixture: replays saved JSON from fixtures/llm/<purpose>/,
 * zero API calls (SPEC_ADDENDUM A2). Used while building UI and in tests.
 *
 * - Picks `<name>.json` when the prompt contains [fixture:<name>], else `default.json`.
 * - A file shaped `{ "sequence": [a, b] }` returns a for the first try and b for
 *   the first repair, which is how the repair loop is tested.
 * - A string value is returned as-is (to simulate non-JSON replies).
 */
export class FixtureTransport implements LlmTransport {
  readonly name = "fixture";

  constructor(private readonly dir: string) {}

  async complete(req: LlmRequest): Promise<LlmResponse> {
    const name = /\[fixture:([\w-]+)\]/.exec(req.prompt)?.[1] ?? "default";
    const file = join(this.dir, req.purpose, `${name}.json`);
    let raw: unknown;
    try {
      raw = JSON.parse(await readFile(file, "utf8"));
    } catch {
      throw new Error(`no LLM fixture at ${file}`);
    }
    // one fixture can answer several system prompts of the same purpose (e.g. the continuity judge and its body
    // count, which share purpose "continuity" but have different reply schemas): "bySystem" entries win when their
    // "match" text is in the system prompt
    const bySystem = (raw as { bySystem?: { match: string; reply: unknown }[] })?.bySystem;
    const hit = Array.isArray(bySystem) ? bySystem.find((b) => req.system.includes(b.match)) : undefined;
    if (hit) raw = hit.reply;
    const seq = (raw as { sequence?: unknown[] })?.sequence;
    const value = Array.isArray(seq) ? seq[Math.min(req.attempt, seq.length - 1)] : raw;
    return {
      text: typeof value === "string" ? value : JSON.stringify(value),
      inputTokens: 0,
      outputTokens: 0,
      model: `fixture:${name}`,
    };
  }
}
