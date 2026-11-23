/**
 * Memory M1c detail study (Shayan 2026-11-24 "do 1"): his M1b notes asked for "more character detailing" on 15 of 23
 * images; on the brand hero the face itself lacked detail ("too much masked"). Two levers, on the A (social) and B
 * (brand hero) baselines, nothing else changed:
 *   detail-2K = baseline prompt + a character-detail sentence, 2K output (does the prompt fix it?)
 *   detail-4K = the same prompt at 4K (do more pixels add on top?)
 * The M1b baselines (2K, no detail sentence) are re-shown in the blind sheet as the control.
 * Gemini 3 Pro Image; every call in the spend ledger; cap M1C_CAP_USD (default 0.85).
 *   LEDGER=<main repo>/out/spend/ledger.jsonl M1B=<m1b dir> OUT=<dir> DEST=<blind folder> PORTRAIT=<fictional portrait> \
 *   pnpm --filter @frameloop/worker exec tsx src/golden/m1cDetail.ts
 * Re-runnable: finished images are skipped.
 */
import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { loadEnv } from "@frameloop/db";
import { appendGeminiImageSpend, createGeminiImageApi, GeminiImageClient, ledgerPath, vertexCap, vertexFromEnv, vertexSpentUsd } from "@frameloop/llm";
import { A_BASE, aPrompt, B_BASE, bPrompt, shuffled } from "./m1bStudy";

const MODEL = "gemini-3-pro-image";
const DETAIL_CORE = "Character detail: real skin with pores, fine lines and slight unevenness; natural eyebrows with individual hairs; clear catchlights in the eyes; individual strands of hair and a few flyaways; visible fabric weave, seams and creases on her clothes; one small personal detail such as a thin ring or a hair tie on her wrist.";
const DETAIL_A = DETAIL_CORE;
const DETAIL_B = `${DETAIL_CORE} Her face stays sharp and fully detailed even though she is small in the wide frame; nothing about her is smoothed or blurred.`;

/** The detail sentence goes right after the scene/framing lines, before the REAL line at the end. */
const withDetail = (prompt: string, detail: string) => prompt.replace(/ Real exposure as a camera records it/, ` ${detail} Real exposure as a camera records it`);

interface Item { id: string; uc: "A" | "B"; variant: "detail-2K" | "detail-4K"; size: "2K" | "4K"; aspect: "9:16" | "16:9"; prompt: string }

export function detailItems(): Item[] {
  const a = withDetail(aPrompt(A_BASE), DETAIL_A);
  const b = withDetail(bPrompt(B_BASE), DETAIL_B);
  return [
    { id: "A-detail-2K", uc: "A", variant: "detail-2K", size: "2K", aspect: "9:16", prompt: a },
    { id: "A-detail-4K", uc: "A", variant: "detail-4K", size: "4K", aspect: "9:16", prompt: a },
    { id: "B-detail-2K", uc: "B", variant: "detail-2K", size: "2K", aspect: "16:9", prompt: b },
    { id: "B-detail-4K", uc: "B", variant: "detail-4K", size: "4K", aspect: "16:9", prompt: b },
  ];
}

async function main() {
  loadEnv();
  const v = vertexFromEnv();
  if (!v) throw new Error("GEMINI_BACKEND is not vertex");
  const ledger = process.env.LEDGER ?? ledgerPath();
  const m1b = process.env.M1B ?? "";
  const out = process.env.OUT ?? "";
  const dest = process.env.DEST ?? "";
  const cap = Number(process.env.M1C_CAP_USD ?? 0.85);
  const portrait = process.env.PORTRAIT ?? "";
  for (const [k, p] of [["M1B", join(m1b, "img", "product.png")], ["PORTRAIT", portrait]] as const) if (!existsSync(p)) throw new Error(`${k} not found`);
  if (!out || !dest) throw new Error("OUT and DEST are required");
  mkdirSync(join(out, "img"), { recursive: true });
  const start = vertexSpentUsd(ledger);
  const client = new GeminiImageClient({
    factory: () => createGeminiImageApi(v),
    budget: { capUsd: Math.min(vertexCap(), start + cap), spentUsd: () => vertexSpentUsd(ledger), onSpend: (s) => appendGeminiImageSpend(ledger, { item: `memory M1c ${s.item}`, costUsd: s.costUsd }) },
  });
  console.log(`vertex spent before $${start.toFixed(2)} | study cap $${cap} | global cap $${vertexCap()}`);
  const refs = [readFileSync(portrait), readFileSync(join(m1b, "img", "product.png"))].map((bytes) => ({ bytes }));
  const items = detailItems();
  writeFileSync(join(out, "prompts.json"), JSON.stringify(items, null, 2));
  for (const it of items) {
    const file = join(out, "img", `${it.id}.png`);
    if (existsSync(file)) continue;
    for (let attempt = 1; ; attempt++) {
      try {
        const r = await client.generate({ model: MODEL, prompt: it.prompt, refs, aspectRatio: it.aspect, imageSize: it.size, item: it.id });
        writeFileSync(file, r.image);
        console.log(`${it.id} $${r.costUsd.toFixed(3)}`);
        break;
      } catch (e) {
        const msg = String((e as Error).message);
        if (attempt < 4 && /429|RESOURCE_EXHAUSTED|transient|503|500/i.test(msg)) { console.log(`${it.id} busy, retry ${attempt} in ${20 * attempt}s`); await new Promise((r) => setTimeout(r, 20_000 * attempt)); continue; }
        console.error(`${it.id} FAILED: ${msg.slice(0, 200)}`);
        break;
      }
    }
  }
  // blind: per use case, the M1b baseline + the two detail images, shuffled; key kept apart
  mkdirSync(join(dest, "single"), { recursive: true });
  const key: Record<string, { id: string; variant: string }> = {};
  const lines: string[] = [];
  for (const uc of ["A", "B"] as const) {
    const pool = [{ id: `${uc}-base`, variant: "baseline-2K (M1b)", src: join(m1b, "img", `${uc}-base.png`) }, ...items.filter((i) => i.uc === uc).map((i) => ({ id: i.id, variant: i.variant, src: join(out, "img", `${i.id}.png`) }))].filter((x) => existsSync(x.src));
    const files: string[] = [];
    shuffled(pool, 20261125 + uc.charCodeAt(0)).forEach((x, n) => {
      const code = `${uc}${n + 1}`;
      key[code] = { id: x.id, variant: x.variant };
      const f = join(dest, "single", `${code}.png`);
      copyFileSync(x.src, f);
      files.push(f);
      lines.push(code);
    });
    const w = uc === "A" ? 720 : 1280;
    const scaled = files.map((_, i) => `[${i}:v]scale=${w}:-2,setsar=1[s${i}]`).join(";");
    execFileSync("ffmpeg", ["-hide_banner", "-loglevel", "error", "-y", ...files.flatMap((f) => ["-i", f]), "-filter_complex", `${scaled};${files.map((_, i) => `[s${i}]`).join("")}${uc === "A" ? "hstack" : "vstack"}=inputs=${files.length}[o]`, "-map", "[o]", "-frames:v", "1", "-q:v", "2", join(dest, `sheet-${uc}.jpg`)]);
  }
  writeFileSync(join(out, "KEY-do-not-open.json"), JSON.stringify(key, null, 2));
  writeFileSync(join(dest, "RATE-ME.txt"), [
    "Detail check. Rate each image 1-5 on CHARACTER DETAIL (face, skin, eyes, hair, clothes). Reply like: A1 4, A2 5, ...",
    "Zoom into the faces in single/ (full size). sheet-A: left to right A1..A3. sheet-B: top to bottom B1..B3.",
    "", ...lines,
  ].join("\n"));
  console.log(`spent this run $${(vertexSpentUsd(ledger) - start).toFixed(3)}`);
}

if (process.argv[1]?.endsWith("m1cDetail.ts")) main().catch((e) => { console.error(`m1c failed: ${String((e as Error).message).slice(0, 300)}`); process.exit(1); });
