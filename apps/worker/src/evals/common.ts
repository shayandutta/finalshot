import { budgetHooks, createTransport, LlmClient, prismaCallStore, type LlmRequest, type LlmTransport } from "@frameloop/llm";
import { findUp } from "@frameloop/providers";
import { createPrisma } from "@frameloop/db";
import { existsSync } from "node:fs";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { env } from "../env";

let prismaSingleton: ReturnType<typeof createPrisma> | undefined;
const evalPrisma = () => (prismaSingleton ??= createPrisma());

/** Repo-level evals/ folder, wherever the command runs from. */
export const EVALS = findUp("evals") ?? resolve(process.cwd(), "../../evals");

/** An LLM client for evals (no DB, no budget), plus a log of every raw reply per call. */
export function evalLlm() {
  const inner = createTransport(env);
  const replies: { req: LlmRequest; text: string }[] = [];
  const recording: LlmTransport = {
    name: inner.name,
    async complete(req) {
      const res = await inner.complete(req);
      replies.push({ req, text: res.text });
      return res;
    },
  };
  if (inner.name === "fixture") {
    console.warn("⚠  LLM_PROVIDER=fixture: replies are canned, so these numbers say nothing about a real model. Set LLM_PROVIDER=gemini for real results.\n");
  }
  // golden and eval calls count toward the free daily quota too: logged, cached and guarded like the app's
  const store = inner.name === "fixture" ? { spentUsd: async () => 0, record: async () => undefined } : prismaCallStore(evalPrisma() as never);
  return { llm: new LlmClient(recording, budgetHooks(store, Infinity, { dailyCallLimit: inner.name === "fixture" ? undefined : Number(process.env.GEMINI_DAILY_CALLS ?? 500) })), replies };
}

/** --a value style flags. */
export function flag(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

export const pct = (n: number, d: number) => (d === 0 ? "n/a" : `${Math.round((n / d) * 1000) / 10}%`);
export const avg = (xs: number[]) => (xs.length ? Math.round((xs.reduce((a, b) => a + b, 0) / xs.length) * 100) / 100 : null);

/** Save machine-readable results next to the inputs: evals/results/<name>-<timestamp>.json */
export async function saveResults(name: string, data: unknown): Promise<string> {
  const dir = join(EVALS, "results");
  await mkdir(dir, { recursive: true });
  const file = join(dir, `${name}-${new Date().toISOString().replace(/[:.]/g, "-")}.json`);
  await writeFile(file, JSON.stringify(data, null, 2));
  return file;
}

/**
 * A "shot folder": sheet*.png (character sheets), optional location.png, optional
 * meta.json { characters?: string[], location?: string, action?: string }, and
 * either clip.mp4 (one shot) or many *.mp4 (one shot each, sharing the references).
 */
export async function loadShotFolder(dir: string) {
  const files = (await readdir(dir)).sort();
  const sheets = await Promise.all(files.filter((f) => /^sheet.*\.png$/i.test(f)).map((f) => readFile(join(dir, f))));
  if (sheets.length === 0) throw new Error(`${dir}: needs at least one sheet*.png (the character sheet)`);
  const location = existsSync(join(dir, "location.png")) ? await readFile(join(dir, "location.png")) : undefined;
  const meta = existsSync(join(dir, "meta.json")) ? (JSON.parse(await readFile(join(dir, "meta.json"), "utf8")) as { characters?: string[]; location?: string; action?: string }) : {};
  const clips = files.filter((f) => f.toLowerCase().endsWith(".mp4")).map((f) => join(dir, f));
  return { sheets, location, meta, clips };
}
